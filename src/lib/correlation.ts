const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export const CORRELATION_HEADER = "x-correlation-id";

export function getCorrelationId(req: Request): string {
  const incoming = req.headers.get(CORRELATION_HEADER)?.trim();
  if (incoming && UUID_RE.test(incoming)) {
    return incoming.toLowerCase();
  }
  return crypto.randomUUID();
}
