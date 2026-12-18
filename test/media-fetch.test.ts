import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createMediaFetcher, isPublicAddress, MediaFetchError } from '../src/media/fetch.js';

describe('isPublicAddress', () => {
  it.each([
    '127.0.0.1',
    '127.9.9.9',
    '10.1.2.3',
    '172.16.0.1',
    '172.31.255.255',
    '192.168.1.1',
    '169.254.169.254',
    '100.64.0.1',
    '100.100.100.200',
    '0.0.0.0',
    '224.0.0.1',
    '255.255.255.255',
    '198.18.0.1',
    '::',
    '::1',
    '[::1]',
    '::ffff:127.0.0.1',
    '::ffff:7f00:1',
    '::ffff:169.254.169.254',
    '::127.0.0.1',
    '64:ff9b::a9fe:a9fe',
    'fc00::1',
    'fd00:ec2::254',
    'fe80::1',
    'fe80::1%lo0',
    'ff02::1',
    '2001:db8::1',
    '2002:7f00:1::1',
    '2001:0:4136:e378:8000:63bf:3fff:fdd2',
    'not-an-ip',
  ])('refuses %s', (address) => {
    expect(isPublicAddress(address)).toBe(false);
  });

  it.each(['1.1.1.1', '8.8.8.8', '157.240.1.1', '172.32.0.1', '2606:4700:4700::1111', '2a03:2880:f12f::1'])(
    'allows %s',
    (address) => {
      expect(isPublicAddress(address)).toBe(true);
    },
  );
});

describe('createMediaFetcher guards (default policy)', () => {
  const fetchMedia = createMediaFetcher({ maxBytes: 1024, timeoutMs: 2000 });
  const code = async (url: string) => {
    try {
      await fetchMedia(url);
      return 'ok';
    } catch (error) {
      expect(error).toBeInstanceOf(MediaFetchError);
      return (error as MediaFetchError).code;
    }
  };

  it.each([
    'http://127.0.0.1/',
    'http://127.0.0.1:8787/healthz',
    'http://localhost:8787/mcp',
    'http://[::1]/',
    'http://[::ffff:127.0.0.1]/',
    'http://169.254.169.254/latest/meta-data/',
    'http://10.0.0.1/',
    'http://0/',
    'http://2130706433/',
    'http://0x7f.1/',
  ])('blocks %s before connecting', async (url) => {
    expect(await code(url)).toBe('blocked_url');
  });

  it('only accepts http(s) URLs without credentials', async () => {
    expect(await code('file:///etc/passwd')).toBe('blocked_url');
    expect(await code('ftp://example.com/x')).toBe('blocked_url');
    expect(await code('https://user:pass@example.com/x')).toBe('blocked_url');
    expect(await code('not a url')).toBe('blocked_url');
  });

  it('blocks hostnames whose DNS answer includes any private address', async () => {
    const lookups: string[] = [];
    const guarded = createMediaFetcher({
      maxBytes: 1024,
      resolve: async (host) => {
        lookups.push(host);
        return [
          { address: '93.184.216.34', family: 4 },
          { address: '192.168.0.10', family: 4 },
        ];
      },
    });
    await expect(guarded('https://rebind.example/x.png')).rejects.toMatchObject({ code: 'blocked_url' });
    expect(lookups).toEqual(['rebind.example']);
  });
});

describe('createMediaFetcher transfers (loopback allowed for the test server)', () => {
  let server: Server;
  let port: number;
  let handler: (req: IncomingMessage, res: ServerResponse) => void;
  const local = (path: string, host = '127.0.0.1') => `http://${host}:${port}${path}`;
  const onlyLoopback1 = (address: string) => address === '127.0.0.1';

  beforeEach(async () => {
    server = createServer((req, res) => handler(req, res));
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    port = (server.address() as AddressInfo).port;
  });

  afterEach(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('downloads the body and reports its content type', async () => {
    handler = (_req, res) => {
      res.writeHead(200, { 'content-type': 'image/png' });
      res.end(Buffer.from('PNGDATA'));
    };
    const fetchMedia = createMediaFetcher({ maxBytes: 1024, isAllowedAddress: onlyLoopback1 });
    const got = await fetchMedia(local('/a.png'));
    expect(Buffer.from(got.data).toString()).toBe('PNGDATA');
    expect(got.contentType).toBe('image/png');
    expect(got.url.pathname).toBe('/a.png');
  });

  it('connects to the vetted address, not a second DNS answer', async () => {
    handler = (req, res) => {
      res.writeHead(200, { 'content-type': 'text/plain' });
      res.end(req.headers.host);
    };
    let calls = 0;
    const fetchMedia = createMediaFetcher({
      maxBytes: 1024,
      isAllowedAddress: onlyLoopback1,
      resolve: async () => {
        calls += 1;
        return [{ address: '127.0.0.1', family: 4 }];
      },
    });
    const got = await fetchMedia(local('/x', 'media.invalid'));
    expect(Buffer.from(got.data).toString()).toBe(`media.invalid:${port}`);
    expect(calls).toBe(1);
  });

  it('enforces the byte cap from Content-Length and from the streamed body', async () => {
    const fetchMedia = createMediaFetcher({ maxBytes: 100, isAllowedAddress: onlyLoopback1 });
    handler = (_req, res) => {
      res.writeHead(200, { 'content-length': '5000' });
      res.end(Buffer.alloc(5000));
    };
    await expect(fetchMedia(local('/declared'))).rejects.toMatchObject({ code: 'too_large' });
    handler = (_req, res) => {
      res.writeHead(200);
      for (let i = 0; i < 10; i++) res.write(Buffer.alloc(50));
      res.end();
    };
    await expect(fetchMedia(local('/chunked'))).rejects.toMatchObject({ code: 'too_large' });
  });

  it('follows redirects but re-checks every hop', async () => {
    handler = (req, res) => {
      if (req.url === '/start') res.writeHead(302, { location: '/final' }).end();
      else if (req.url === '/final') res.writeHead(200, { 'content-type': 'image/jpeg' }).end('JPEG');
      else if (req.url === '/to-private') res.writeHead(301, { location: `http://127.0.0.2:${port}/final` }).end();
      else if (req.url === '/to-file') res.writeHead(302, { location: 'file:///etc/passwd' }).end();
      else if (req.url === '/loop') res.writeHead(302, { location: '/loop' }).end();
      else res.writeHead(404).end();
    };
    const fetchMedia = createMediaFetcher({ maxBytes: 1024, isAllowedAddress: onlyLoopback1, maxRedirects: 3 });
    const got = await fetchMedia(local('/start'));
    expect(Buffer.from(got.data).toString()).toBe('JPEG');
    expect(got.url.pathname).toBe('/final');
    await expect(fetchMedia(local('/to-private'))).rejects.toMatchObject({ code: 'blocked_url' });
    await expect(fetchMedia(local('/to-file'))).rejects.toMatchObject({ code: 'blocked_url' });
    await expect(fetchMedia(local('/loop'))).rejects.toMatchObject({ code: 'fetch_failed', message: expect.stringMatching(/redirects/) });
    await expect(fetchMedia(local('/missing'))).rejects.toMatchObject({ code: 'fetch_failed', message: expect.stringMatching(/404/) });
  });

  it('times out slow servers', async () => {
    handler = (_req, res) => {
      res.writeHead(200);
      res.write('partial');
    };
    const fetchMedia = createMediaFetcher({ maxBytes: 1024, timeoutMs: 200, isAllowedAddress: onlyLoopback1 });
    const started = Date.now();
    await expect(fetchMedia(local('/slow'))).rejects.toMatchObject({ code: 'fetch_failed' });
    expect(Date.now() - started).toBeLessThan(2000);
  });
});
