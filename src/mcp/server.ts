import { McpServer, type CallToolResult } from '@modelcontextprotocol/server';
import type { z } from 'zod';
import type { Config } from '../config.js';
import { TOOL_CONTRACTS, getStatus, startPairing, type ToolContract } from '../contract/tools.js';
import type { ConnectionStatus } from '../contract/models.js';
import { TransportError, type WhatsAppTransport } from '../transport/types.js';
import { SERVER_NAME, SERVER_VERSION } from '../version.js';

export interface ServerDeps {
  config: Pick<Config, 'readOnly'>;
  transport: WhatsAppTransport;
  pairingWaitMs?: number;
}

type Handler<C extends ToolContract> = (input: z.output<C['inputSchema']>) => Promise<z.input<C['outputSchema']>>;

/** Builds a fresh McpServer. Called per HTTP request (stateless) or per stdio connection. */
export function createMcpServer(deps: ServerDeps): McpServer {
  const server = new McpServer(
    { name: SERVER_NAME, version: SERVER_VERSION },
    {
      instructions:
        'Tools for the WhatsApp account linked to this self-hosted server. Call whatsapp_get_status first; ' +
        'if not connected, use whatsapp_start_pairing. Send tools post as the account owner to real people: ' +
        'confirm recipients and content with the user before sending.',
    },
  );

  const implemented = new Map<string, Handler<ToolContract>>();
  const implement = <C extends ToolContract>(contract: C, handler: Handler<C>) => {
    implemented.set(contract.name, handler as unknown as Handler<ToolContract>);
  };

  implement(getStatus, async () => ({ status: deps.transport.status() }));

  implement(startPairing, async (input) => {
    const { transport } = deps;
    if (transport.status().state === 'connected') {
      return { status: transport.status(), challenge: null };
    }
    if (input.method === 'phone_code') {
      if (!input.phoneNumber) throw new TransportError('unsupported', 'phoneNumber is required for method=phone_code');
      await transport.requestPairingCode(input.phoneNumber);
    } else if (transport.status().state !== 'awaiting_pairing') {
      await transport.connect();
    }
    const status = await waitForPairing(transport, deps.pairingWaitMs ?? 20_000);
    return { status, challenge: status.pairing };
  });

  for (const contract of TOOL_CONTRACTS as readonly ToolContract[]) {
    if (contract.access === 'send' && deps.config.readOnly) continue;
    const handler = implemented.get(contract.name);
    server.registerTool(
      contract.name,
      {
        title: contract.title,
        description: contract.description,
        inputSchema: contract.inputSchema,
        outputSchema: contract.outputSchema,
        annotations: { title: contract.title, ...contract.annotations },
      },
      async (args: unknown): Promise<CallToolResult> => {
        if (!handler) return toolError(`${contract.name} is not implemented yet in this build.`);
        try {
          const output = (await handler(args as never)) as Record<string, unknown>;
          return { content: [{ type: 'text', text: JSON.stringify(output) }], structuredContent: output };
        } catch (error) {
          if (error instanceof TransportError) return toolError(`${error.code}: ${error.message}`);
          throw error;
        }
      },
    );
  }

  return server;
}

function toolError(text: string): CallToolResult {
  return { isError: true, content: [{ type: 'text', text }] };
}

function waitForPairing(transport: WhatsAppTransport, timeoutMs: number): Promise<ConnectionStatus> {
  const settled = (s: ConnectionStatus) => s.state === 'connected' || s.pairing !== null || s.state === 'logged_out';
  const initial = transport.status();
  if (settled(initial)) return Promise.resolve(initial);
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      unsubscribe();
      resolve(transport.status());
    }, timeoutMs);
    const unsubscribe = transport.subscribe((event) => {
      if (event.type === 'connection' && settled(event.status)) {
        clearTimeout(timer);
        unsubscribe();
        resolve(event.status);
      }
    });
  });
}
