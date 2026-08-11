/**
 * Phase 10 baseline harness. Does not change the service.
 *
 *   npx tsx scripts/bench.ts 10000
 *   npx tsx scripts/bench.ts 1000000 --skip-ingest
 */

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
  count: number;
  baseUrl: string;
  batchSize: number;
  concurrency: number;
  querySamples: number;
  skipIngest: boolean;
};

function parseArgs(argv: string[]): Args {
  const args: Args = {
    count: 10_000,
    baseUrl: 'http://127.0.0.1:8080',
    batchSize: 500,
    concurrency: 4,
    querySamples: 30,
    skipIngest: false,
  };

  if (argv[0] && !argv[0].startsWith('--') && !Number.isNaN(Number(argv[0]))) {
    args.count = Number(argv[0]);
  }

  for (let i = 0; i < argv.length; i += 1) {
    const key = argv[i];
    const value = argv[i + 1];
    if (key === '--count') args.count = Number(value);
    if (key === '--base-url') args.baseUrl = value;
    if (key === '--batch-size') args.batchSize = Number(value);
    if (key === '--concurrency') args.concurrency = Number(value);
    if (key === '--query-samples') args.querySamples = Number(value);
    if (key === '--skip-ingest') args.skipIngest = true;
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

async function timed(fn: () => Promise<void>): Promise<number> {
  const started = performance.now();
  await fn();
  return performance.now() - started;
}

async function ingest(args: Args): Promise<{ accepted: number; rejected: number; elapsedMs: number }> {
  const batches: Record<string, unknown>[][] = [];
  for (let offset = 0; offset < args.count; offset += args.batchSize) {
    const size = Math.min(args.batchSize, args.count - offset);
    batches.push(Array.from({ length: size }, (_, index) => makeLog(offset + index)));
  }

  let accepted = 0;
  let rejected = 0;
  let next = 0;

  const started = performance.now();
  const workers = Array.from({ length: Math.min(args.concurrency, batches.length) }, async () => {
    for (;;) {
      const current = next;
      next += 1;
      if (current >= batches.length) {
        return;
      }

      const response = await fetch(`${args.baseUrl}/logs`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ logs: batches[current] }),
      });

      if (!response.ok) {
        throw new Error(`ingest failed: ${response.status} ${await response.text()}`);
      }

      const body = (await response.json()) as { accepted: number; rejected: unknown[] };
      accepted += body.accepted;
      rejected += body.rejected.length;
    }
  });

  await Promise.all(workers);
  return { accepted, rejected, elapsedMs: performance.now() - started };
}

async function measureQuery(args: Args, path: string): Promise<number[]> {
  const samples: number[] = [];

  for (let i = 0; i < args.querySamples; i += 1) {
    samples.push(
      await timed(async () => {
        const response = await fetch(`${args.baseUrl}${path}`);
        if (!response.ok) {
          throw new Error(`query failed ${path}: ${response.status} ${await response.text()}`);
        }
        await response.json();
      }),
    );
  }

  return samples;
}

function summarize(label: string, samples: number[]): void {
  const rounded = (value: number) => Math.round(value * 10) / 10;
  console.log(
    `${label.padEnd(42)} p50=${rounded(percentile(samples, 50))}ms  p95=${rounded(percentile(samples, 95))}ms  p99=${rounded(percentile(samples, 99))}ms`,
  );
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const health = await fetch(`${args.baseUrl}/health`);
  if (!health.ok) {
    throw new Error(`service is not healthy: ${health.status}`);
  }

  console.log(
    `baseline count=${args.count} batch=${args.batchSize} concurrency=${args.concurrency} skipIngest=${args.skipIngest}`,
  );

  if (!args.skipIngest) {
    const ingestResult = await ingest(args);
    const ingestPerSec = (ingestResult.accepted / ingestResult.elapsedMs) * 1000;
    console.log(
      `ingest  accepted=${ingestResult.accepted} rejected=${ingestResult.rejected} elapsed=${Math.round(ingestResult.elapsedMs)}ms  ${ingestPerSec.toFixed(0)} logs/sec`,
    );
  }

  const queries: Array<[string, string]> = [
    ['GET /logs', '/logs?limit=100'],
    ['GET /logs service+level', '/logs?service=checkout&level=error&limit=100'],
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

  for (const [label, path] of queries) {
    summarize(label, await measureQuery(args, path));
  }
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
