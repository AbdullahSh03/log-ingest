import { LOG_LEVELS, type LogLevel } from '../db/types';
import { decodeCursor, type LogCursor } from './log.cursor';

const ISO_DATE_TIME =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/;

const ATTRIBUTE_SEGMENT = /^[A-Za-z0-9_-]+$/;
const DEFAULT_LIMIT = 100;
const MAX_LIMIT = 1000;
const MAX_QUERY_LENGTH = 256;

export type AttributeFilter = {
  path: string[];
  value: string;
};

export type LogQuery = {
  service?: string;
  level?: LogLevel;
  since?: Date;
  until?: Date;
  q?: string;
  attributes: AttributeFilter[];
  limit: number;
  cursor?: LogCursor;
};

export type ParseLogQueryResult =
  | { ok: true; value: LogQuery }
  | { ok: false; reason: string };

export function parseLogQuery(input: unknown): ParseLogQueryResult {
  if (input === undefined || input === null || typeof input !== 'object' || Array.isArray(input)) {
    return { ok: false, reason: 'invalid query parameters' };
  }

  const raw = input as Record<string, unknown>;
  const query: LogQuery = { attributes: [], limit: DEFAULT_LIMIT };

  for (const [key, value] of Object.entries(raw)) {
    if (key.startsWith('attr.')) {
      const attribute = parseAttributeFilter(key, value);
      if (!attribute.ok) {
        return attribute;
      }
      query.attributes.push(attribute.value);
      continue;
    }

    switch (key) {
      case 'service': {
        const service = parseSingleString(value, 'service');
        if (!service.ok) {
          return service;
        }
        query.service = service.value;
        break;
      }
      case 'level': {
        const level = parseLevel(value);
        if (!level.ok) {
          return level;
        }
        query.level = level.value;
        break;
      }
      case 'since': {
        const since = parseTimestamp(value, 'since');
        if (!since.ok) {
          return since;
        }
        query.since = since.value;
        break;
      }
      case 'until': {
        const until = parseTimestamp(value, 'until');
        if (!until.ok) {
          return until;
        }
        query.until = until.value;
        break;
      }
      case 'q': {
        const q = parseSingleString(value, 'q');
        if (!q.ok) {
          return q;
        }
        if (q.value.length > MAX_QUERY_LENGTH) {
          return { ok: false, reason: 'invalid q' };
        }
        query.q = q.value;
        break;
      }
      case 'limit': {
        const limit = parseLimit(value);
        if (!limit.ok) {
          return limit;
        }
        query.limit = limit.value;
        break;
      }
      case 'cursor': {
        const raw = parseSingleString(value, 'cursor');
        if (!raw.ok) {
          return { ok: false, reason: 'invalid cursor' };
        }
        const cursor = decodeCursor(raw.value);
        if (!cursor.ok) {
          return cursor;
        }
        query.cursor = cursor.value;
        break;
      }
      default:
        return { ok: false, reason: `unknown query parameter: ${key}` };
    }
  }

  if (query.since && query.until && query.until.getTime() < query.since.getTime()) {
    return { ok: false, reason: 'until must be after since' };
  }

  return { ok: true, value: query };
}

export function escapeLikePattern(value: string): string {
  return value.replace(/[\\%_]/g, '\\$&');
}

function parseAttributeFilter(
  key: string,
  value: unknown,
): { ok: true; value: AttributeFilter } | { ok: false; reason: string } {
  const path = key.slice('attr.'.length).split('.');

  if (path.length === 0 || path.some((segment) => !ATTRIBUTE_SEGMENT.test(segment))) {
    return { ok: false, reason: 'invalid attribute filter' };
  }

  const parsed = parseSingleString(value, 'attribute');
  if (!parsed.ok) {
    return { ok: false, reason: 'invalid attribute filter' };
  }

  return { ok: true, value: { path, value: parsed.value } };
}

function parseLevel(value: unknown): { ok: true; value: LogLevel } | { ok: false; reason: string } {
  const parsed = parseSingleString(value, 'level');
  if (!parsed.ok) {
    return parsed;
  }

  if (!LOG_LEVELS.includes(parsed.value as LogLevel)) {
    return { ok: false, reason: 'invalid level' };
  }

  return { ok: true, value: parsed.value as LogLevel };
}

function parseTimestamp(
  value: unknown,
  field: 'since' | 'until',
): { ok: true; value: Date } | { ok: false; reason: string } {
  const parsed = parseSingleString(value, field);
  if (!parsed.ok) {
    return { ok: false, reason: `invalid ${field}` };
  }

  if (!ISO_DATE_TIME.test(parsed.value)) {
    return { ok: false, reason: `invalid ${field}` };
  }

  const timestamp = new Date(parsed.value);
  if (Number.isNaN(timestamp.getTime())) {
    return { ok: false, reason: `invalid ${field}` };
  }

  return { ok: true, value: timestamp };
}

function parseLimit(value: unknown): { ok: true; value: number } | { ok: false; reason: string } {
  const raw = Array.isArray(value) ? value[0] : value;
  const parsed = typeof raw === 'number' ? raw : Number(raw);

  if (!Number.isInteger(parsed) || parsed < 1 || parsed > MAX_LIMIT) {
    return { ok: false, reason: 'invalid limit' };
  }

  return { ok: true, value: parsed };
}

function parseSingleString(
  value: unknown,
  field: string,
): { ok: true; value: string } | { ok: false; reason: string } {
  if (Array.isArray(value)) {
    return { ok: false, reason: `invalid ${field}` };
  }

  if (typeof value !== 'string' || value.trim().length === 0) {
    return { ok: false, reason: `invalid ${field}` };
  }

  return { ok: true, value: value.trim() };
}
