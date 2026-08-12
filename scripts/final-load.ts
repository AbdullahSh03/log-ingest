/**
 * Phase 17 final load test.
 *
 * 1. Truncate and load ~1M rows (burst HTTP ingest).
 * 2. Sustain ~15k logs/sec for a fixed window while queries + aggregate run.
 * 3. Print p50/p95/p99, error counts, and a docker stats snapshot.
 *
 *   npx tsx scripts/final-load.ts
 *   npx tsx scripts/final-load.ts --target-rows 1000000 --rate 15000 --duration-sec 30
 */

import { execFileSync } from 'node:child_process';

const SERVICES = ['checkout', 'auth', 'payments', 'orders'] as const;
const LEVELS = ['debug', 'info', 'warn', 'error'] as const;
const MESSAGES = [
  'payment declined',
  'user logged in',
  'order created',
  'card rejected',
  'database connection failed',
] as const;

type Args = {
  baseUrl: string;
  targetRows: number;
  batchSize: number;
  concurrency: number;
  rate: number;
  durationSec: number;
  querySamples: number;
  skipSeed: boolean;
};

type Sample = { ok: boolean; ms: number };

const QUERY_PATHS: Array<[string, string]> = [
  ['GET /logs', '/logs?limit=100'],
  ['GET /logs service+level', '/logs?service=checkout&level=debug&limit=100'],
  ['GET /logs q=declined', '/logs?q=declined&limit=100'],
  ['GET /logs attr.user_id=42', '/logs?attr.user_id=42&limit=100'],
  [
    'GET /logs/aggregate 1m',
    '/logs/aggregate?bucket=1m&since=2026-07-20T14:00:00.000Z&until=2026-07-20T14:02:00.000Z',
  ],
  [
    'GET /logs/aggregate group_by=service',
    '/logs/aggregate?bucket=1h&since=2026-07-20T00:00:00.000Z&until=2026-07-21T00:00:00.000Z&group_by=service',
  ],
];

function parseArgs(argv: string[]): Args {
  const args: Args = {
    baseUrl: 'http://127.0.0.1:8080',
    targetRows: 1_000_000,
    batchSize: 500,
    concurrency: 4,
    rate: 15_000,
    durationSec: 30,
    querySamples: 60,
    skipSeed: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const key = argv[i];
    const value = argv[i + 1];
    if (key === '--base-url') args.baseUrl = value;
    if (key === '--target-rows') args.targetRows = Number(value);
    if (key === '--batch-size') args.batchSize = Number(value);
    if (key === '--concurrency') args.concurrency = Number(value);
    if (key === '--rate') args.rate = Number(value);
    if (key === '--duration-sec') args.durationSec = Number(value);
    if (key === '--query-samples') args.querySamples = Number(value);
    if (key === '--skip-seed') args.skipSeed = true;
  }

  return args;
}

function makeLog(index: number): Record<string, unknown> {
  const timestamp = new Date(Date.UTC(2026, 6, 20, 14, 0, 0, index % 60_000));
  return {
    timestamp: timestamp.toISOString(),
    level: LEVELS[index % LEVELS.length],
    service: SERVICES[index % SERVICES.length],
    message: MESSAGES[index % MESSAGES.length],
    attributes: {
      user_id: String(index % 1000),
      region: index % 2 === 0 ? 'eu-west' : 'us-east',
      retries: index % 5,
    },
  };
}

function percentile(values: number[], p: number): number {
  if (values.length === 0) {
    return 0;
  }
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[index] ?? 0;
}

function summarize(label: string, samples: Sample[]): void {
  const ok = samples.filter((s) => s.ok);
  const errors = samples.length - ok.length;
  const latencies = ok.map((s) => s.ms);
  const round = (value: number) => Math.round(value * 10) / 10;
  console.log(
    `${label.padEnd(42)} n=${samples.length} errors=${errors}  p50=${round(percentile(latencies, 50))}ms  p95=${round(percentile(latencies, 95))}ms  p99=${round(percentile(latencies, 99))}ms`,
  );
}

async function postBatch(
  baseUrl: string,
  logs: Record<string, unknown>[],
): Promise<{ accepted: number; rejected: number; status: number }> {
  const response = await fetch(`${baseUrl}/logs`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ logs }),
  });
  if (!response.ok) {
    return { accepted: 0, rejected: logs.length, status: response.status };
  }
  const body = (await response.json()) as { accepted: number; rejected: unknown[] };
  return { accepted: body.accepted, rejected: body.rejected.length, status: response.status };
}

async function seed(args: Args): Promise<{ accepted: number; rejected: number; elapsedMs: number; errors: number }> {
  execFileSync(
    'docker',
    [
      'compose',
      'exec',
      '-T',
      'postgres',
      'psql',
      '-U',
      'logingest',
      '-d',
      'logingest',
      '-c',
      'TRUNCATE logs RESTART IDENTITY;',
    ],
    { stdio: 'inherit', cwd: process.cwd() },
  );

  const batches: Record<string, unknown>[][] = [];
  for (let offset = 0; offset < args.targetRows; offset += args.batchSize) {
    const size = Math.min(args.batchSize, args.targetRows - offset);
    batches.push(Array.from({ length: size }, (_, index) => makeLog(offset + index)));
  }

  let accepted = 0;
  let rejected = 0;
  let errors = 0;
  let next = 0;
  const started = performance.now();

  const workers = Array.from({ length: Math.min(args.concurrency, batches.length) }, async () => {
    for (;;) {
      const current = next;
      next += 1;
      if (current >= batches.length) {
        return;
      }
      const result = await postBatch(args.baseUrl, batches[current] ?? []);
      if (result.status !== 200) {
        errors += 1;
      }
      accepted += result.accepted;
      rejected += result.rejected;
    }
  });

  await Promise.all(workers);
  return { accepted, rejected, elapsedMs: performance.now() - started, errors };
}

async function sustained(args: Args): Promise<{
  accepted: number;
  rejected: number;
  httpErrors: number;
  elapsedMs: number;
  querySamples: Map<string, Sample[]>;
}> {
  const intervalMs = (args.batchSize / args.rate) * 1000;
  const endAt = performance.now() + args.durationSec * 1000;
  let nextLogIndex = args.targetRows;
  let accepted = 0;
  let rejected = 0;
  let httpErrors = 0;
  let nextSendAt = performance.now();

  const querySamples = new Map<string, Sample[]>(QUERY_PATHS.map(([label]) => [label, []]));
  let queryCursor = 0;
  let queriesRunning = 0;
  const maxQueryConcurrency = 2;

  const started = performance.now();

  while (performance.now() < endAt) {
    const now = performance.now();
    if (now >= nextSendAt) {
      const batch = Array.from({ length: args.batchSize }, (_, index) => makeLog(nextLogIndex + index));
      nextLogIndex += args.batchSize;
      const result = await postBatch(args.baseUrl, batch);
      if (result.status !== 200) {
        httpErrors += 1;
      }
      accepted += result.accepted;
      rejected += result.rejected;
      nextSendAt += intervalMs;
      if (nextSendAt < performance.now() - intervalMs) {
        nextSendAt = performance.now();
      }
    }

    while (queriesRunning < maxQueryConcurrency) {
      const [label, path] = QUERY_PATHS[queryCursor % QUERY_PATHS.length] ?? QUERY_PATHS[0];
      queryCursor += 1;
      const bucket = querySamples.get(label);
      if (!bucket || bucket.length >= args.querySamples) {
        if ([...querySamples.values()].every((samples) => samples.length >= args.querySamples)) {
          break;
        }
        continue;
      }
      queriesRunning += 1;
      void (async () => {
        const t0 = performance.now();
        try {
          const response = await fetch(`${args.baseUrl}${path}`);
          bucket.push({ ok: response.ok, ms: performance.now() - t0 });
          if (response.ok) {
            await response.json();
          }
        } catch {
          bucket.push({ ok: false, ms: performance.now() - t0 });
        } finally {
          queriesRunning -= 1;
        }
      })();
    }

    await new Promise((resolve) => setTimeout(resolve, 5));
  }

  while (queriesRunning > 0) {
    await new Promise((resolve) => setTimeout(resolve, 25));
  }

  return {
    accepted,
    rejected,
    httpErrors,
    elapsedMs: performance.now() - started,
    querySamples,
  };
}

function dockerStatsSnapshot(): string {
  try {
    return execFileSync(
      'docker',
      ['stats', '--no-stream', '--format', '{{.Name}}\tCPU={{.CPUPerc}}\tMEM={{.MemUsage}}'],
      { encoding: 'utf8' },
    ).trim();
  } catch {
    return '(docker stats unavailable)';
  }
}

async function rowCount(): Promise<string> {
  try {
    const out = execFileSync(
      'docker',
      [
        'compose',
        'exec',
        '-T',
        'postgres',
        'psql',
        '-U',
        'logingest',
        '-d',
        'logingest',
        '-tAc',
        'SELECT count(*) FROM logs;',
      ],
      { encoding: 'utf8' },
    );
    return out.trim();
  } catch {
    return '?';
  }
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const health = await fetch(`${args.baseUrl}/health`);
  if (!health.ok) {
    throw new Error(`service is not healthy: ${health.status}`);
  }

  console.log(
    `final-load targetRows=${args.targetRows} rate=${args.rate}/s duration=${args.durationSec}s batch=${args.batchSize} concurrency=${args.concurrency}`,
  );

  if (!args.skipSeed) {
    const seedResult = await seed(args);
    const perSec = (seedResult.accepted / seedResult.elapsedMs) * 1000;
    console.log(
      `seed     accepted=${seedResult.accepted} rejected=${seedResult.rejected} httpErrors=${seedResult.errors} elapsed=${Math.round(seedResult.elapsedMs)}ms  ${perSec.toFixed(0)} logs/sec`,
    );
  }

  console.log(`rows before sustained=${await rowCount()}`);
  console.log('resources before sustained:');
  console.log(dockerStatsSnapshot());

  const load = await sustained(args);
  const sustainedPerSec = (load.accepted / load.elapsedMs) * 1000;
  console.log(
    `sustain  accepted=${load.accepted} rejected=${load.rejected} httpErrors=${load.httpErrors} elapsed=${Math.round(load.elapsedMs)}ms  ${sustainedPerSec.toFixed(0)} logs/sec (target ${args.rate})`,
  );

  for (const [label] of QUERY_PATHS) {
    summarize(label, load.querySamples.get(label) ?? []);
  }

  console.log(`rows after sustained=${await rowCount()}`);
  console.log('resources after sustained:');
  console.log(dockerStatsSnapshot());
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
