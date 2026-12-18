import { createHash, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';

const digest = (value: string) => createHash('sha256').update(value, 'utf8').digest();

/** Static bearer-token check. Hashing first keeps the comparison constant-time regardless of length. */
export function createBearerVerifier(expectedToken: string): (header: string | undefined) => boolean {
  const expected = digest(expectedToken);
  return (header) => {
    const match = /^Bearer[ \t]+(\S+)[ \t]*$/i.exec(header ?? '');
    if (!match?.[1]) return false;
    return timingSafeEqual(digest(match[1]), expected);
  };
}

/** RFC 6750 challenge: no error code when credentials are absent, invalid_token when they are wrong. */
export function rejectUnauthorized(req: IncomingMessage, res: ServerResponse): void {
  const challenge = req.headers.authorization
    ? 'Bearer realm="whatsapp-mcp", error="invalid_token"'
    : 'Bearer realm="whatsapp-mcp"';
  res.writeHead(401, { 'content-type': 'application/json', 'www-authenticate': challenge });
  res.end(JSON.stringify({ jsonrpc: '2.0', error: { code: -32001, message: 'Unauthorized' }, id: null }));
}
