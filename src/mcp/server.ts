import { McpServer, type CallToolResult } from '@modelcontextprotocol/server';
import QRCode from 'qrcode';
import type { z } from 'zod';
import type { Config } from '../config.js';
import type { ConnectionStatus, MediaKind, MessageRef } from '../contract/models.js';
import type { MessageStore } from '../contract/store.js';
import {
  TOOL_CONTRACTS,
  downloadMedia,
  getMessage,
  getStatus,
  listChats,
  listMessages,
  logout,
  searchContacts,
  searchMessages,
  sendMedia,
  sendText,
  startPairing,
  type MediaSource,
  type ToolContract,
} from '../contract/tools.js';
import { baseMimeType, saveMediaFile } from '../media/files.js';
import { MediaFetchError, type MediaFetcher } from '../media/fetch.js';
import { StoreError } from '../store/sqlite.js';
import { TransportError, type OutgoingMedia, type WhatsAppTransport } from '../transport/types.js';
import { SERVER_NAME, SERVER_VERSION } from '../version.js';

export interface ServerDeps {
  config: Pick<Config, 'readOnly' | 'dataDir' | 'mediaMaxBytes'>;
  transport: WhatsAppTransport;
  store: MessageStore;
  /** Downloads `source.type = "url"` media for whatsapp_send_media (SSRF-guarded in production). */
  fetchMedia: MediaFetcher;
  pairingWaitMs?: number;
  /**
   * Write media larger than `maxInlineBytes` under `<dataDir>/media` and return its path (default).
   * Multi-tenant hosts set this to false: a server path means nothing to a remote client.
   */
  saveMediaToDisk?: boolean;
  log?: (message: string) => void;
}

/** Largest image returned as an MCP `image` content block (clients commonly cap images near 5 MB). */
export const IMAGE_BLOCK_MAX_BYTES = 5 * 1024 * 1024;
const IMAGE_BLOCK_TYPES = new Set(['image/jpeg', 'image/png', 'image/gif', 'image/webp']);

type ExtraContent = Extract<CallToolResult['content'][number], { type: 'image' }>;

interface ToolContext {
  /** Add a content block after the JSON text block (e.g. a QR or media image). */
  addContent(block: ExtraContent): void;
}

type Handler<C extends ToolContract> = (
  input: z.output<C['inputSchema']>,
  ctx: ToolContext,
) => Promise<z.input<C['outputSchema']>>;

/** A handler-level failure surfaced to the client as `code: message`. */
export class ToolFailure extends Error {
  constructor(
    readonly code: 'invalid_argument' | 'not_found' | 'media_unavailable',
    message: string,
  ) {
    super(message);
    this.name = 'ToolFailure';
  }
}

/** Builds a fresh McpServer. Called per HTTP request (stateless) or per stdio connection. */
export function createMcpServer(deps: ServerDeps): McpServer {
  const { transport, store, config } = deps;
  const server = new McpServer(
    { name: SERVER_NAME, version: SERVER_VERSION },
    {
      instructions:
        'Tools for the WhatsApp account linked to this self-hosted server. Call whatsapp_get_status first; ' +
        'if not connected, use whatsapp_start_pairing. Find chats with whatsapp_list_chats or whatsapp_search_contacts, ' +
        'read with whatsapp_list_messages / whatsapp_search_messages / whatsapp_get_message. Send tools post as the ' +
        'account owner to real people: confirm recipients and content with the user before sending.',
    },
  );

  const handlers = new Map<string, Handler<ToolContract>>();
  const implement = <C extends ToolContract>(contract: C, handler: Handler<C>) => {
    handlers.set(contract.name, handler as unknown as Handler<ToolContract>);
  };

  implement(getStatus, async () => ({ status: transport.status() }));

  implement(startPairing, async (input, ctx) => {
    if (transport.status().state === 'connected') {
      return { status: transport.status(), challenge: null };
    }
    if (input.method === 'phone_code') {
      if (!input.phoneNumber) throw new ToolFailure('invalid_argument', 'phoneNumber is required for method=phone_code');
      await transport.requestPairingCode(input.phoneNumber);
    } else if (transport.status().state !== 'awaiting_pairing') {
      // An unpaired socket gives up after its QR codes run out (~160 s) and goes
      // to `disconnected`; calling connect() again starts a fresh QR session.
      await transport.connect();
    }
    const status = await waitForPairing(transport, deps.pairingWaitMs ?? 20_000);
    const challenge = status.state === 'connected' ? null : status.pairing;
    if (challenge?.method === 'qr') {
      const png = await QRCode.toBuffer(challenge.qr, { type: 'png', errorCorrectionLevel: 'M', margin: 2, scale: 8 });
      ctx.addContent({ type: 'image', data: png.toString('base64'), mimeType: 'image/png' });
    }
    return { status, challenge };
  });

  implement(logout, async () => {
    await transport.logout();
    return { status: transport.status() };
  });

  implement(listChats, async (input) => {
    const page = store.listChats(input);
    return { chats: page.items, nextCursor: page.nextCursor };
  });

  implement(searchContacts, async (input) => ({ contacts: store.searchContacts(input.query, input.limit) }));

  implement(listMessages, async (input) => {
    const page = store.listMessages(input);
    return { messages: page.items, nextCursor: page.nextCursor };
  });

  implement(searchMessages, async (input) => {
    const page = store.searchMessages(input);
    return { results: page.items, nextCursor: page.nextCursor };
  });

  implement(getMessage, async (input) => {
    const ref: MessageRef = { chatId: input.chatId, messageId: input.messageId };
    const found = requireMessage(store, ref);
    const quotedId = found.message.quotedMessageId;
    const quoted = quotedId ? (store.getMessage({ chatId: ref.chatId, messageId: quotedId })?.message ?? null) : null;
    const context = store.getContext(ref, input.contextBefore, input.contextAfter);
    return { message: found.message, quoted, before: context.before, after: context.after };
  });

  implement(sendText, async (input) => {
    const sent = await transport.sendText({
      chatId: input.chatId,
      text: input.text,
      replyTo: input.replyTo ? { chatId: input.chatId, messageId: input.replyTo } : null,
    });
    return { message: sent.message };
  });

  implement(sendMedia, async (input) => {
    const media = await resolveOutgoingMedia(input.kind, input.source, deps);
    const sent = await transport.sendMedia({
      chatId: input.chatId,
      media,
      caption: input.caption ?? null,
      replyTo: input.replyTo ? { chatId: input.chatId, messageId: input.replyTo } : null,
    });
    return { message: sent.message };
  });

  implement(downloadMedia, async (input, ctx) => {
    const ref: MessageRef = { chatId: input.chatId, messageId: input.messageId };
    const found = requireMessage(store, ref);
    const info = found.message.media;
    if (!info) throw new ToolFailure('media_unavailable', `Message ${ref.messageId} in ${ref.chatId} has no media`);
    const file = await transport.downloadMedia({ message: found.message, raw: found.raw });
    const mimeType = file.mimeType || info.mimeType;
    const media = { ...info, mimeType, sizeBytes: file.data.byteLength };
    if (file.data.byteLength <= input.maxInlineBytes) {
      const dataBase64 = Buffer.from(file.data.buffer, file.data.byteOffset, file.data.byteLength).toString('base64');
      const essence = baseMimeType(mimeType);
      if (IMAGE_BLOCK_TYPES.has(essence) && file.data.byteLength <= IMAGE_BLOCK_MAX_BYTES) {
        ctx.addContent({ type: 'image', data: dataBase64, mimeType: essence });
      }
      return { media, inline: true, dataBase64, savedPath: null };
    }
    if (deps.saveMediaToDisk === false) {
      throw new ToolFailure(
        'media_unavailable',
        `Media is ${file.data.byteLength} bytes, above maxInlineBytes (${input.maxInlineBytes}); retry with a larger maxInlineBytes`,
      );
    }
    const savedPath = await saveMediaFile(config.dataDir, ref, mimeType, file.fileName ?? info.fileName, file.data);
    return { media, inline: false, dataBase64: null, savedPath };
  });

  for (const contract of TOOL_CONTRACTS as readonly ToolContract[]) {
    if (contract.access === 'send' && config.readOnly) continue;
    const handler = handlers.get(contract.name);
    if (!handler) throw new Error(`No handler for ${contract.name}`);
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
        const extra: ExtraContent[] = [];
        try {
          const output = (await handler(args as never, { addContent: (block) => extra.push(block) })) as Record<
            string,
            unknown
          >;
          return { content: [{ type: 'text', text: JSON.stringify(output) }, ...extra], structuredContent: output };
        } catch (error) {
          return toolError(error, contract.name, deps.log);
        }
      },
    );
  }

  return server;
}

function requireMessage(store: MessageStore, ref: MessageRef) {
  const found = store.getMessage(ref);
  if (!found) {
    throw new ToolFailure(
      'not_found',
      `Message ${ref.messageId} is not in the local store for chat ${ref.chatId}. Use whatsapp_list_messages or whatsapp_search_messages to find ids.`,
    );
  }
  return found;
}

const KIND_MIME: Record<MediaKind, (mime: string) => boolean> = {
  image: (m) => m.startsWith('image/'),
  video: (m) => m.startsWith('video/'),
  audio: (m) => m.startsWith('audio/'),
  voice: (m) => m.startsWith('audio/'),
  sticker: (m) => m === 'image/webp',
  document: () => true,
};

async function resolveOutgoingMedia(kind: MediaKind, source: MediaSource, deps: ServerDeps): Promise<OutgoingMedia> {
  const max = deps.config.mediaMaxBytes;
  let data: Uint8Array;
  let mimeType: string | undefined;
  let fileName: string | null = source.fileName ?? null;
  if (source.type === 'base64') {
    const approx = Math.floor((source.data.length * 3) / 4);
    if (approx > max + 2) throw new ToolFailure('invalid_argument', `Media is about ${approx} bytes; the limit is ${max}`);
    const buffer = Buffer.from(source.data, 'base64');
    if (buffer.byteLength > max) throw new ToolFailure('invalid_argument', `Media is ${buffer.byteLength} bytes; the limit is ${max}`);
    if (buffer.byteLength === 0) throw new ToolFailure('invalid_argument', 'Media data is empty');
    data = new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength);
    mimeType = source.mimeType;
  } else {
    const fetched = await deps.fetchMedia(source.url);
    if (fetched.data.byteLength === 0) throw new ToolFailure('invalid_argument', 'The URL returned an empty body');
    data = fetched.data;
    mimeType = source.mimeType ?? fetched.contentType ?? undefined;
    fileName ??= fileNameFromUrl(fetched.url);
  }
  if (!mimeType) {
    throw new ToolFailure('invalid_argument', 'Could not determine the media type; pass source.mimeType');
  }
  mimeType = mimeType.trim();
  const essence = baseMimeType(mimeType);
  if (!/^[a-z0-9.+-]+\/[a-z0-9.+-]+$/.test(essence)) throw new ToolFailure('invalid_argument', `Invalid MIME type: ${mimeType}`);
  if (!KIND_MIME[kind](essence)) {
    throw new ToolFailure(
      'invalid_argument',
      kind === 'sticker' ? 'Stickers must be image/webp' : `MIME type ${essence} does not match kind ${kind}`,
    );
  }
  return { kind, mimeType, fileName, data };
}

function fileNameFromUrl(url: URL): string | null {
  const last = url.pathname.split('/').filter(Boolean).pop();
  if (!last) return null;
  let decoded: string;
  try {
    decoded = decodeURIComponent(last);
  } catch {
    decoded = last;
  }
  const clean = decoded.replace(/[\\/\u0000-\u001f]/g, '').slice(0, 255);
  return clean || null;
}

function toolError(error: unknown, tool: string, log?: (message: string) => void): CallToolResult {
  let text: string;
  if (
    error instanceof TransportError ||
    error instanceof StoreError ||
    error instanceof MediaFetchError ||
    error instanceof ToolFailure
  ) {
    text = `${error.code}: ${error.message}`;
  } else {
    const message = error instanceof Error ? error.message : String(error);
    log?.(`${tool} failed: ${message}`);
    text = `internal: ${message}`;
  }
  return { isError: true, content: [{ type: 'text', text }] };
}

function waitForPairing(transport: WhatsAppTransport, timeoutMs: number): Promise<ConnectionStatus> {
  const settled = (s: ConnectionStatus) =>
    s.state === 'connected' || s.state === 'logged_out' || s.state === 'disconnected' || s.pairing !== null;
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
