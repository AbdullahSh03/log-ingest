import type { LogLevel } from '../db/types';
import { parseLogQuery, type AttributeFilter } from './log.query';

export const BUCKET_INTERVALS = {
  '1m': '1 minute',
  '5m': '5 minutes',
  '1h': '1 hour',
  '1d': '1 day',
} as const;

export type Bucket = keyof typeof BUCKET_INTERVALS;
export type GroupBy = 'service' | 'level';

export type AggregateQuery = {
  bucket: Bucket;
  since: Date;
  until: Date;
  groupBy?: GroupBy;
  service?: string;
  level?: LogLevel;
  q?: string;
  attributes: AttributeFilter[];
};

export type AggregateBucket = {
  timestamp: Date;
  count: number;
  group?: string;
};

export function parseAggregateQuery(
  input: unknown,
): { ok: true; value: AggregateQuery } | { ok: false; reason: string } {
  if (input === undefined || input === null || typeof input !== 'object' || Array.isArray(input)) {
    return { ok: false, reason: 'invalid query parameters' };
  }

  const raw = { ...(input as Record<string, unknown>) };
  const bucketResult = parseBucket(raw.bucket);
  if (!bucketResult.ok) {
    return bucketResult;
  }

  const groupByResult = parseGroupBy(raw.group_by);
  if (!groupByResult.ok) {
    return groupByResult;
  }

  delete raw.bucket;
  delete raw.group_by;

  if ('limit' in raw) {
    return { ok: false, reason: 'unknown query parameter: limit' };
  }

  if ('cursor' in raw) {
    return { ok: false, reason: 'unknown query parameter: cursor' };
  }

  const filters = parseLogQuery(raw);
  if (!filters.ok) {
    return filters;
  }

  if (!filters.value.since || !filters.value.until) {
    return { ok: false, reason: 'since and until are required' };
  }

  return {
    ok: true,
    value: {
      bucket: bucketResult.value,
      since: filters.value.since,
      until: filters.value.until,
      groupBy: groupByResult.value,
      service: filters.value.service,
      level: filters.value.level,
      q: filters.value.q,
      attributes: filters.value.attributes,
    },
  };
}

function parseBucket(value: unknown): { ok: true; value: Bucket } | { ok: false; reason: string } {
  if (typeof value !== 'string' || !(value in BUCKET_INTERVALS)) {
    return { ok: false, reason: 'invalid bucket' };
  }

  return { ok: true, value: value as Bucket };
}

function parseGroupBy(
  value: unknown,
): { ok: true; value: GroupBy | undefined } | { ok: false; reason: string } {
  if (value === undefined) {
    return { ok: true, value: undefined };
  }

  if (value !== 'service' && value !== 'level') {
    return { ok: false, reason: 'invalid group_by' };
  }

  return { ok: true, value };
}
