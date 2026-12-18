import { z } from 'zod';
import {
  Chat,
  ChatKind,
  ConnectionStatus,
  Contact,
  IsoTimestamp,
  Jid,
  MediaInfo,
  MediaKind,
  Message,
  MessageId,
  PairingChallenge,
} from './models.js';

const Limit = (max: number, fallback: number) =>
  z.number().int().min(1).max(max).default(fallback).describe(`Page size, 1-${max} (default ${fallback})`);
const Cursor = z.string().max(512).optional().describe('Opaque cursor from a previous page');
const NextCursor = z.string().nullable().describe('Pass as cursor to fetch the next page; null when done');

const ReplyTo = MessageId.optional().describe('Message id in the same chat to quote-reply to');

export const MediaSource = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('base64'),
    data: z.base64().describe('File bytes, base64-encoded'),
    mimeType: z.string().min(3),
    fileName: z.string().max(255).optional(),
  }),
  z.object({
    type: z.literal('url'),
    url: z.url({ protocol: /^https?$/ }).describe('http(s) URL the server downloads'),
    mimeType: z.string().min(3).optional().describe('Overrides the Content-Type the URL returns'),
    fileName: z.string().max(255).optional(),
  }),
]);
export type MediaSource = z.infer<typeof MediaSource>;

/**
 * `access` drives exposure: `send` tools are hidden when the server runs
 * read-only. `wave` marks which tools the current build implements; the rest
 * are registered with their final schemas and return a not-implemented error.
 */
export interface ToolContract<I extends z.ZodObject = z.ZodObject, O extends z.ZodObject = z.ZodObject> {
  name: string;
  title: string;
  description: string;
  access: 'read' | 'send' | 'admin';
  implementedInWave: 1 | 2;
  inputSchema: I;
  outputSchema: O;
  annotations: {
    readOnlyHint: boolean;
    destructiveHint: boolean;
    idempotentHint: boolean;
    openWorldHint: boolean;
  };
}

const READ = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };
const SEND = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true };

function tool<I extends z.ZodObject, O extends z.ZodObject>(contract: ToolContract<I, O>): ToolContract<I, O> {
  return contract;
}

export const getStatus = tool({
  name: 'whatsapp_get_status',
  title: 'WhatsApp connection status',
  description:
    'Report whether the server is linked to a WhatsApp account and connected, plus any active pairing challenge.',
  access: 'read',
  implementedInWave: 1,
  inputSchema: z.object({}),
  outputSchema: z.object({ status: ConnectionStatus }),
  annotations: READ,
});

export const startPairing = tool({
  name: 'whatsapp_start_pairing',
  title: 'Link a WhatsApp account',
  description:
    'Start linking this server as a WhatsApp linked device. method=qr returns a QR payload (and a QR image when supported) ' +
    'to scan in WhatsApp > Settings > Linked devices; method=phone_code returns an 8-character code to enter on the phone instead. ' +
    'Poll whatsapp_get_status until state is connected.',
  access: 'admin',
  implementedInWave: 1,
  inputSchema: z.object({
    method: z.enum(['qr', 'phone_code']).default('qr'),
    phoneNumber: z
      .string()
      .regex(/^\d{6,15}$/)
      .optional()
      .describe('Required for phone_code: digits only, with country code, no +'),
  }),
  outputSchema: z.object({ status: ConnectionStatus, challenge: PairingChallenge.nullable() }),
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
});

export const logout = tool({
  name: 'whatsapp_logout',
  title: 'Unlink WhatsApp account',
  description: 'Unlink this server from the WhatsApp account and delete its session credentials. Requires re-pairing afterwards.',
  access: 'admin',
  implementedInWave: 2,
  inputSchema: z.object({ confirm: z.literal(true).describe('Must be true') }),
  outputSchema: z.object({ status: ConnectionStatus }),
  annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true },
});

export const listChats = tool({
  name: 'whatsapp_list_chats',
  title: 'List chats',
  description: 'List chats ordered by most recent activity. Filter by name substring, kind, unread, or archived.',
  access: 'read',
  implementedInWave: 2,
  inputSchema: z.object({
    query: z.string().max(200).optional().describe('Case-insensitive substring of the chat name or JID'),
    kind: ChatKind.optional(),
    unreadOnly: z.boolean().default(false),
    includeArchived: z.boolean().default(false),
    limit: Limit(100, 20),
    cursor: Cursor,
  }),
  outputSchema: z.object({ chats: z.array(Chat), nextCursor: NextCursor }),
  annotations: READ,
});

export const searchContacts = tool({
  name: 'whatsapp_search_contacts',
  title: 'Search contacts',
  description: 'Find contacts by name, push name, or phone digits to resolve a JID before sending.',
  access: 'read',
  implementedInWave: 2,
  inputSchema: z.object({ query: z.string().min(1).max(200), limit: Limit(50, 10) }),
  outputSchema: z.object({ contacts: z.array(Contact) }),
  annotations: READ,
});

export const listMessages = tool({
  name: 'whatsapp_list_messages',
  title: 'List messages in a chat',
  description: 'Page through one chat newest-first, optionally bounded by time.',
  access: 'read',
  implementedInWave: 2,
  inputSchema: z.object({
    chatId: Jid,
    before: IsoTimestamp.optional(),
    after: IsoTimestamp.optional(),
    limit: Limit(200, 50),
    cursor: Cursor,
  }),
  outputSchema: z.object({ messages: z.array(Message), nextCursor: NextCursor }),
  annotations: READ,
});

export const searchMessages = tool({
  name: 'whatsapp_search_messages',
  title: 'Search messages',
  description:
    'Full-text search over stored message text and captions across all chats or one chat. Supports quoted phrases and prefix*.',
  access: 'read',
  implementedInWave: 2,
  inputSchema: z.object({
    query: z.string().min(1).max(500),
    chatId: Jid.optional(),
    senderId: Jid.optional(),
    after: IsoTimestamp.optional(),
    before: IsoTimestamp.optional(),
    hasMedia: z.boolean().optional(),
    limit: Limit(100, 20),
    cursor: Cursor,
  }),
  outputSchema: z.object({
    results: z.array(z.object({ message: Message, snippet: z.string() })),
    nextCursor: NextCursor,
  }),
  annotations: READ,
});

export const getMessage = tool({
  name: 'whatsapp_get_message',
  title: 'Read a message in context',
  description:
    'Read one message with surrounding conversation (contextBefore/contextAfter messages) and the message it quotes, if any.',
  access: 'read',
  implementedInWave: 2,
  inputSchema: z.object({
    chatId: Jid,
    messageId: MessageId,
    contextBefore: z.number().int().min(0).max(50).default(5),
    contextAfter: z.number().int().min(0).max(50).default(5),
  }),
  outputSchema: z.object({
    message: Message,
    quoted: Message.nullable(),
    before: z.array(Message).describe('Oldest first'),
    after: z.array(Message).describe('Oldest first'),
  }),
  annotations: READ,
});

export const sendText = tool({
  name: 'whatsapp_send_text',
  title: 'Send a text message',
  description: 'Send a text message to a chat from the linked account. This is visible to real people.',
  access: 'send',
  implementedInWave: 2,
  inputSchema: z.object({ chatId: Jid, text: z.string().min(1).max(65_536), replyTo: ReplyTo }),
  outputSchema: z.object({ message: Message }),
  annotations: SEND,
});

export const sendMedia = tool({
  name: 'whatsapp_send_media',
  title: 'Send media',
  description:
    'Send an image, video, audio, voice note, document, or sticker to a chat, from base64 bytes or an http(s) URL. This is visible to real people.',
  access: 'send',
  implementedInWave: 2,
  inputSchema: z.object({
    chatId: Jid,
    kind: MediaKind,
    source: MediaSource,
    caption: z.string().max(4096).optional(),
    replyTo: ReplyTo,
  }),
  outputSchema: z.object({ message: Message }),
  annotations: SEND,
});

export const downloadMedia = tool({
  name: 'whatsapp_download_media',
  title: 'Download media',
  description:
    'Download the media attached to a message. Small files are returned inline (base64, and as image content for images); ' +
    'larger ones are saved under the server media directory and returned as a path.',
  access: 'read',
  implementedInWave: 2,
  inputSchema: z.object({
    chatId: Jid,
    messageId: MessageId,
    maxInlineBytes: z.number().int().min(0).max(10_000_000).default(2_000_000),
  }),
  outputSchema: z.object({
    media: MediaInfo,
    inline: z.boolean(),
    dataBase64: z.string().nullable(),
    savedPath: z.string().nullable().describe('Server-side path when not inline'),
  }),
  annotations: { ...READ, openWorldHint: true },
});

export const TOOL_CONTRACTS = [
  getStatus,
  startPairing,
  logout,
  listChats,
  searchContacts,
  listMessages,
  searchMessages,
  getMessage,
  sendText,
  sendMedia,
  downloadMedia,
] as const satisfies readonly ToolContract[];

export type ToolName = (typeof TOOL_CONTRACTS)[number]['name'];
