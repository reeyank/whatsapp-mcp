import type { JSONRPCMessage, Transport } from '@modelcontextprotocol/server';

export interface Bridge {
  closed: Promise<void>;
  close(): Promise<void>;
}

/**
 * Pipes JSON-RPC between a local transport (stdio, facing the MCP client) and
 * a remote one (Streamable HTTP, facing the running server). The server holds
 * the single WhatsApp session; the bridge holds no state of its own.
 */
export async function bridgeTransports(
  local: Transport,
  remote: Transport,
  onError: (error: Error) => void = () => {},
): Promise<Bridge> {
  let resolveClosed!: () => void;
  const closed = new Promise<void>((resolve) => (resolveClosed = resolve));
  let closing = false;

  const close = async () => {
    if (closing) return closed;
    closing = true;
    await Promise.allSettled([local.close(), remote.close()]);
    resolveClosed();
  };

  const forward = (to: Transport, message: JSONRPCMessage) => {
    to.send(message).catch((error: unknown) => {
      const err = error instanceof Error ? error : new Error(String(error));
      onError(err);
      if (to === remote && 'id' in message && 'method' in message) {
        void local
          .send({ jsonrpc: '2.0', id: message.id, error: { code: -32000, message: `Bridge: ${err.message}` } })
          .catch(onError);
      }
    });
  };

  local.onmessage = (message) => forward(remote, message);
  remote.onmessage = (message) => {
    const result = 'result' in message ? (message.result as { protocolVersion?: unknown }) : undefined;
    if (typeof result?.protocolVersion === 'string') remote.setProtocolVersion?.(result.protocolVersion);
    forward(local, message);
  };
  local.onerror = onError;
  remote.onerror = onError;
  local.onclose = () => void close();
  remote.onclose = () => void close();

  await remote.start();
  await local.start();
  return { closed, close };
}
