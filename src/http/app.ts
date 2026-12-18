import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { hostHeaderValidation, originValidation, toNodeHandler } from '@modelcontextprotocol/node';
import { createMcpHandler, type AuthInfo } from '@modelcontextprotocol/server';
import type { Config } from '../config.js';
import { createMcpServer } from '../mcp/server.js';
import type { WhatsAppTransport } from '../transport/types.js';
import { SERVER_NAME, SERVER_VERSION } from '../version.js';
import { createBearerVerifier, rejectUnauthorized } from './auth.js';

export const MCP_PATH = '/mcp';
export const HEALTH_PATH = '/healthz';

const LOCAL_HOSTNAMES = ['localhost', '127.0.0.1', '[::1]'];

export interface HttpApp {
  server: Server;
  listen(): Promise<AddressInfo>;
  close(): Promise<void>;
}

export interface HttpAppDeps {
  config: Pick<Config, 'token' | 'host' | 'port' | 'allowedHosts' | 'readOnly'>;
  transport: WhatsAppTransport;
  log?: (message: string) => void;
}

export function createHttpApp({ config, transport, log = () => {} }: HttpAppDeps): HttpApp {
  const allowed = [...new Set([...LOCAL_HOSTNAMES, ...config.allowedHosts])];
  const validateHost = hostHeaderValidation(allowed);
  const validateOrigin = originValidation(allowed);
  const verify = createBearerVerifier(config.token);

  const mcp = createMcpHandler(() => createMcpServer({ config, transport }), {
    onerror: (error) => log(`mcp error: ${error.message}`),
  });
  const handleMcp = toNodeHandler(mcp, { onerror: (error) => log(`mcp adapter error: ${error.message}`) });

  const server = createServer((req, res) => {
    void route(req, res).catch((error: unknown) => {
      log(`request failed: ${error instanceof Error ? error.message : String(error)}`);
      if (!res.headersSent) res.writeHead(500, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'internal_error' }));
    });
  });

  async function route(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const path = new URL(req.url ?? '/', 'http://local').pathname;
    if (!validateHost(req, res)) return;

    if (path === HEALTH_PATH && (req.method === 'GET' || req.method === 'HEAD')) {
      const status = transport.status();
      res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
      res.end(
        req.method === 'HEAD'
          ? undefined
          : JSON.stringify({
              ok: true,
              name: SERVER_NAME,
              version: SERVER_VERSION,
              transport: transport.kind,
              whatsapp: status.state,
            }),
      );
      return;
    }

    if (path === MCP_PATH) {
      if (!validateOrigin(req, res)) return;
      if (!verify(req.headers.authorization)) {
        rejectUnauthorized(req, res);
        return;
      }
      const auth: AuthInfo = { token: '[redacted]', clientId: 'owner', scopes: ['whatsapp'] };
      Object.assign(req, { auth });
      await handleMcp(req, res);
      return;
    }

    res.writeHead(404, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ error: 'not_found' }));
  }

  return {
    server,
    listen: () =>
      new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(config.port, config.host, () => {
          server.off('error', reject);
          resolve(server.address() as AddressInfo);
        });
      }),
    close: async () => {
      await mcp.close();
      await new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
        server.closeAllConnections();
      });
    },
  };
}
