import { z } from 'zod';
import { LOG_LEVELS, type LogAttributes, type LogLevel } from '../db/types';

const ISO_DATE_TIME =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/;

const MAX_SERVICE_LENGTH = 128;
const MAX_MESSAGE_LENGTH = 8192;
const MAX_ATTRIBUTE_DEPTH = 8;
const MAX_ATTRIBUTE_KEYS = 50;

export type ValidatedLog = {
  timestamp: Date;
  level: LogLevel;
  service: string;
  message: string;
  attributes: LogAttributes;
};

export type RejectedLog = {
  index: number;
  reason: string;
};

export type LogValidationResult =
  | { ok: true; value: ValidatedLog }
  | { ok: false; reason: string };

export type BatchValidationResult = {
  accepted: ValidatedLog[];
  rejected: RejectedLog[];
};

const logObjectSchema = z
  .object({
    timestamp: z.unknown().optional(),
    level: z.unknown().optional(),
    service: z.unknown().optional(),
    message: z.unknown().optional(),
    attributes: z.unknown().optional(),
  })
  .passthrough();

export function validateLog(input: unknown, now: Date = new Date()): LogValidationResult {
  const parsed = logObjectSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false, reason: 'log must be an object' };
  }

  const timestampResult = parseTimestamp(parsed.data.timestamp, now);
  if (!timestampResult.ok) {
    return timestampResult;
  }

  const levelResult = parseLevel(parsed.data.level);
  if (!levelResult.ok) {
    return levelResult;
  }

  const serviceResult = parseRequiredText(parsed.data.service, 'service', MAX_SERVICE_LENGTH);
  if (!serviceResult.ok) {
    return serviceResult;
  }

  const messageResult = parseRequiredText(parsed.data.message, 'message', MAX_MESSAGE_LENGTH);
  if (!messageResult.ok) {
    return messageResult;
  }

  const attributesResult = parseAttributes(parsed.data.attributes);
  if (!attributesResult.ok) {
    return attributesResult;
  }

  return {
    ok: true,
    value: {
      timestamp: timestampResult.value,
      level: levelResult.value,
      service: serviceResult.value,
      message: messageResult.value,
      attributes: attributesResult.value,
    },
  };
}

export function validateLogBatch(logs: unknown[], now: Date = new Date()): BatchValidationResult {
  const accepted: ValidatedLog[] = [];
  const rejected: RejectedLog[] = [];

  logs.forEach((entry, index) => {
    const result = validateLog(entry, now);

    if (result.ok) {
      accepted.push(result.value);
      return;
    }

    rejected.push({ index, reason: result.reason });
  });

  return { accepted, rejected };
}

function parseTimestamp(
  value: unknown,
  now: Date,
): { ok: true; value: Date } | { ok: false; reason: string } {
  if (typeof value !== 'string' || !ISO_DATE_TIME.test(value)) {
    return { ok: false, reason: 'invalid timestamp' };
  }

  const timestamp = new Date(value);
  if (Number.isNaN(timestamp.getTime())) {
    return { ok: false, reason: 'invalid timestamp' };
  }

  if (timestamp.getTime() > now.getTime()) {
    return { ok: false, reason: 'timestamp is in the future' };
  }

  return { ok: true, value: timestamp };
}

function parseLevel(value: unknown): { ok: true; value: LogLevel } | { ok: false; reason: string } {
  if (typeof value !== 'string' || !LOG_LEVELS.includes(value as LogLevel)) {
    return { ok: false, reason: 'invalid level' };
  }

  return { ok: true, value: value as LogLevel };
}

function parseRequiredText(
  value: unknown,
  field: 'service' | 'message',
  maxLength: number,
): { ok: true; value: string } | { ok: false; reason: string } {
  if (typeof value !== 'string' || value.trim().length === 0) {
    return { ok: false, reason: `empty ${field}` };
  }

  const trimmed = value.trim();
  if (trimmed.length > maxLength) {
    return { ok: false, reason: `invalid ${field}` };
  }

  return { ok: true, value: trimmed };
}

function parseAttributes(
  value: unknown,
): { ok: true; value: LogAttributes } | { ok: false; reason: string } {
  if (value === undefined) {
    return { ok: true, value: {} };
  }

  const reason = assertAttributeObject(value, 0);
  if (reason) {
    return { ok: false, reason };
  }

  return { ok: true, value: value as LogAttributes };
}

function assertAttributeObject(value: unknown, depth: number): string | null {
  if (Array.isArray(value)) {
    return 'attributes must not contain arrays';
  }

  if (value === null || typeof value !== 'object') {
    return 'attributes must be an object';
  }

  if (depth > MAX_ATTRIBUTE_DEPTH) {
    return 'invalid attribute values';
  }

  const entries = Object.entries(value);
  if (entries.length > MAX_ATTRIBUTE_KEYS) {
    return 'invalid attribute values';
  }

  for (const [key, child] of entries) {
    if (key.trim().length === 0) {
      return 'invalid attribute values';
    }

    if (Array.isArray(child)) {
      return 'attributes must not contain arrays';
    }

    if (child !== null && typeof child === 'object') {
      const nestedReason = assertAttributeObject(child, depth + 1);
      if (nestedReason) {
        return nestedReason;
      }
      continue;
    }

    if (child !== null && !isScalarAttribute(child)) {
      return 'invalid attribute values';
    }
  }

  return null;
}

function isScalarAttribute(value: unknown): boolean {
  if (typeof value === 'string' || typeof value === 'boolean') {
    return true;
  }

  return typeof value === 'number' && Number.isFinite(value);
}
