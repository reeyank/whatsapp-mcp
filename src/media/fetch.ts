import { lookup as dnsLookup, type LookupAddress } from 'node:dns';
import { request as httpRequest, type IncomingMessage } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { BlockList, isIP, type LookupFunction } from 'node:net';

/** Why a URL fetch was refused or failed. Tool handlers surface `code: message`. */
export class MediaFetchError extends Error {
  constructor(
    readonly code: 'blocked_url' | 'too_large' | 'fetch_failed',
    message: string,
  ) {
    super(message);
    this.name = 'MediaFetchError';
  }
}

export interface FetchedMedia {
  data: Uint8Array;
  /** Content-Type header of the final response, or null. */
  contentType: string | null;
  /** Final URL after redirects. */
  url: URL;
}

export type MediaFetcher = (url: string, options?: { signal?: AbortSignal }) => Promise<FetchedMedia>;

export interface MediaFetcherOptions {
  maxBytes: number;
  /** Whole-request deadline (connect, redirects, body). Default 30 s. */
  timeoutMs?: number;
  maxRedirects?: number;
  /** Address policy; defaults to {@link isPublicAddress}. Tests may widen it. */
  isAllowedAddress?: (address: string) => boolean;
  /** DNS resolver; defaults to `dns.lookup`. */
  resolve?: (hostname: string) => Promise<LookupAddress[]>;
}

// Separate lists: Node checks IPv4 addresses against IPv6 rules via their
// ::ffff: mapping, so one list holding ::ffff:0:0/96 would refuse every IPv4.
const BLOCKED_V4 = new BlockList();
const BLOCKED_V6 = new BlockList();
for (const [net, prefix] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.88.99.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
] as const) {
  BLOCKED_V4.addSubnet(net, prefix, 'ipv4');
}
for (const [net, prefix] of [
  ['::', 128],
  ['::1', 128],
  ['::ffff:0:0', 96],
  ['::', 96],
  ['64:ff9b::', 96],
  ['64:ff9b:1::', 48],
  ['100::', 64],
  ['2001::', 23],
  ['2001:db8::', 32],
  ['2002::', 16],
  ['fc00::', 7],
  ['fe80::', 10],
  ['fec0::', 10],
  ['ff00::', 8],
] as const) {
  BLOCKED_V6.addSubnet(net, prefix, 'ipv6');
}

/**
 * True only for globally routable unicast addresses. Loopback, private,
 * CGNAT, link-local (incl. cloud metadata 169.254.169.254), multicast,
 * documentation, IPv4-mapped/compatible, NAT64, 6to4 and Teredo ranges are refused.
 */
export function isPublicAddress(address: string): boolean {
  const bare = address.replace(/^\[|\]$/g, '').replace(/%.*$/, '');
  const family = isIP(bare);
  if (family === 4) return !BLOCKED_V4.check(bare, 'ipv4');
  if (family === 6) return !BLOCKED_V6.check(bare, 'ipv6');
  return false;
}

const defaultResolve = (hostname: string) =>
  new Promise<LookupAddress[]>((resolve, reject) => {
    dnsLookup(hostname, { all: true, verbatim: true }, (error, addresses) => (error ? reject(error) : resolve(addresses)));
  });

/**
 * Downloads media from an http(s) URL for whatsapp_send_media with SSRF guards:
 * every hop (including redirects) is resolved once, every resolved address must
 * pass the address policy, and the socket connects to exactly the vetted address
 * (so a DNS answer cannot change between check and connect). Bodies are capped
 * at `maxBytes` and the whole fetch at `timeoutMs`.
 */
export function createMediaFetcher(options: MediaFetcherOptions): MediaFetcher {
  const timeoutMs = options.timeoutMs ?? 30_000;
  const maxRedirects = options.maxRedirects ?? 5;
  const allowed = options.isAllowedAddress ?? isPublicAddress;
  const resolve = options.resolve ?? defaultResolve;

  return async (input, { signal } = {}) => {
    const deadline = AbortSignal.timeout(timeoutMs);
    const abort = signal ? AbortSignal.any([signal, deadline]) : deadline;
    let url = parseHttpUrl(input);
    for (let hop = 0; ; hop++) {
      const address = await vet(url, allowed, resolve);
      const response = await get(url, address, abort, timeoutMs);
      const status = response.statusCode ?? 0;
      if (status >= 300 && status < 400 && response.headers.location) {
        response.resume();
        if (hop >= maxRedirects) throw new MediaFetchError('fetch_failed', `Too many redirects (>${maxRedirects})`);
        let next: URL;
        try {
          next = new URL(response.headers.location, url);
        } catch {
          throw new MediaFetchError('fetch_failed', 'Redirect to an invalid URL');
        }
        url = parseHttpUrl(next.href);
        continue;
      }
      if (status < 200 || status >= 300) {
        response.resume();
        throw new MediaFetchError('fetch_failed', `${url.origin} answered HTTP ${status}`);
      }
      const declared = Number(response.headers['content-length']);
      if (Number.isFinite(declared) && declared > options.maxBytes) {
        response.destroy();
        throw new MediaFetchError('too_large', `Media is ${declared} bytes; the limit is ${options.maxBytes}`);
      }
      const data = await readCapped(response, options.maxBytes, abort, timeoutMs);
      const type = response.headers['content-type'];
      return { data, contentType: typeof type === 'string' && type.trim() ? type.trim() : null, url };
    }
  };
}

function parseHttpUrl(input: string): URL {
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    throw new MediaFetchError('blocked_url', 'Not a valid URL');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new MediaFetchError('blocked_url', `Only http and https URLs are allowed, not ${url.protocol}`);
  }
  if (url.username || url.password) throw new MediaFetchError('blocked_url', 'URLs with credentials are not allowed');
  return url;
}

async function vet(
  url: URL,
  allowed: (address: string) => boolean,
  resolve: (hostname: string) => Promise<LookupAddress[]>,
): Promise<LookupAddress> {
  const host = url.hostname.replace(/^\[|\]$/g, '');
  const literal = isIP(host);
  let addresses: LookupAddress[];
  if (literal) {
    addresses = [{ address: host, family: literal }];
  } else {
    try {
      addresses = await resolve(host);
    } catch (error) {
      throw new MediaFetchError('fetch_failed', `Could not resolve ${host}: ${(error as Error).message}`);
    }
  }
  if (addresses.length === 0) throw new MediaFetchError('fetch_failed', `${host} has no addresses`);
  const refused = addresses.find((a) => !allowed(a.address));
  if (refused) {
    throw new MediaFetchError('blocked_url', `${host} resolves to a non-public address; local and private networks are not fetched`);
  }
  return addresses[0]!;
}

function get(url: URL, address: LookupAddress, signal: AbortSignal, timeoutMs: number): Promise<IncomingMessage> {
  const pinned: LookupFunction = (_hostname, options, callback) => {
    if ((options as { all?: boolean }).all) callback(null, [address]);
    else callback(null, address.address, address.family);
  };
  const request = url.protocol === 'https:' ? httpsRequest : httpRequest;
  return new Promise((resolve, reject) => {
    const req = request(
      url,
      {
        method: 'GET',
        lookup: pinned,
        agent: false,
        signal,
        timeout: timeoutMs,
        headers: { 'user-agent': 'whatsapp-mcp', accept: '*/*', 'accept-encoding': 'identity' },
      },
      resolve,
    );
    req.on('timeout', () => req.destroy(new Error('timed out')));
    req.on('error', (error) => reject(asFetchError(error, signal)));
    req.end();
  });
}

function readCapped(response: IncomingMessage, maxBytes: number, signal: AbortSignal, timeoutMs: number): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    const onAbort = () => response.destroy(new Error('aborted'));
    signal.addEventListener('abort', onAbort, { once: true });
    const finish = () => signal.removeEventListener('abort', onAbort);
    response.on('data', (chunk: Buffer) => {
      total += chunk.byteLength;
      if (total > maxBytes) {
        finish();
        response.destroy();
        reject(new MediaFetchError('too_large', `Media exceeds the ${maxBytes}-byte limit`));
        return;
      }
      chunks.push(chunk);
    });
    response.on('end', () => {
      finish();
      const body = Buffer.concat(chunks, total);
      resolve(new Uint8Array(body.buffer, body.byteOffset, body.byteLength));
    });
    response.on('error', (error) => {
      finish();
      reject(asFetchError(error, signal, timeoutMs));
    });
  });
}

function asFetchError(error: unknown, signal: AbortSignal, timeoutMs?: number): MediaFetchError {
  if (error instanceof MediaFetchError) return error;
  if (signal.aborted || /timed out|aborted/i.test((error as Error)?.message ?? '')) {
    return new MediaFetchError('fetch_failed', `Download timed out or was aborted${timeoutMs ? ` (limit ${timeoutMs} ms)` : ''}`);
  }
  return new MediaFetchError('fetch_failed', `Download failed: ${(error as Error)?.message ?? String(error)}`);
}
