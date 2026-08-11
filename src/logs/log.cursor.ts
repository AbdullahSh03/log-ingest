const ISO_DATE_TIME =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/;
const POSITIVE_ID = /^\d+$/;

export type LogCursor = {
  timestamp: Date;
  id: string;
};

export function encodeCursor(cursor: LogCursor): string {
  const payload = JSON.stringify({
    t: cursor.timestamp.toISOString(),
    i: cursor.id,
  });

  return Buffer.from(payload, 'utf8').toString('base64url');
}

export function decodeCursor(
  value: string,
): { ok: true; value: LogCursor } | { ok: false; reason: string } {
  let parsed: unknown;

  try {
    parsed = JSON.parse(Buffer.from(value, 'base64url').toString('utf8'));
  } catch {
    return { ok: false, reason: 'invalid cursor' };
  }

  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ok: false, reason: 'invalid cursor' };
  }

  const { t, i } = parsed as { t?: unknown; i?: unknown };

  if (typeof t !== 'string' || !ISO_DATE_TIME.test(t) || typeof i !== 'string' || !POSITIVE_ID.test(i)) {
    return { ok: false, reason: 'invalid cursor' };
  }

  const timestamp = new Date(t);
  if (Number.isNaN(timestamp.getTime())) {
    return { ok: false, reason: 'invalid cursor' };
  }

  return { ok: true, value: { timestamp, id: i } };
}
