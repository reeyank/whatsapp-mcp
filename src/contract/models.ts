import { z } from 'zod';

/**
 * WhatsApp addresses are JIDs: `<user>@s.whatsapp.net` (phone), `<id>@lid`
 * (linked identity, Baileys 7+), `<id>@g.us` (group), `<id>@newsletter`,
 * `status@broadcast`. They are passed through as opaque strings.
 */
export const Jid = z.string().min(3).max(256).describe('WhatsApp JID, e.g. 15551234567@s.whatsapp.net or 1203630@g.us');
export type Jid = z.infer<typeof Jid>;

export const MessageId = z.string().min(1).max(256).describe('Message id, unique within its chat');

export const IsoTimestamp = z.iso.datetime({ offset: true }).describe('ISO-8601 timestamp');

export const ChatKind = z.enum(['direct', 'group', 'broadcast', 'newsletter']);
export type ChatKind = z.infer<typeof ChatKind>;

export const Chat = z.object({
  id: Jid,
  kind: ChatKind,
  name: z.string().nullable().describe('Display name: group subject, saved contact name, or push name'),
  unreadCount: z.number().int().nonnegative(),
  lastMessageAt: IsoTimestamp.nullable(),
  archived: z.boolean(),
  pinned: z.boolean(),
  mutedUntil: IsoTimestamp.nullable(),
});
export type Chat = z.infer<typeof Chat>;

export const Contact = z.object({
  id: Jid.describe('Primary JID for this contact'),
  phoneJid: Jid.nullable().describe('Phone-number JID when known'),
  lid: Jid.nullable().describe('Linked-identity JID when known'),
  name: z.string().nullable().describe('Name saved in the address book'),
  pushName: z.string().nullable().describe('Name the contact set for themselves'),
  isBusiness: z.boolean(),
});
export type Contact = z.infer<typeof Contact>;

export const MessageKind = z.enum([
  'text',
  'image',
  'video',
  'audio',
  'voice',
  'document',
  'sticker',
  'location',
  'contact',
  'reaction',
  'poll',
  'system',
  'unknown',
]);
export type MessageKind = z.infer<typeof MessageKind>;

export const MediaKind = z.enum(['image', 'video', 'audio', 'voice', 'document', 'sticker']);
export type MediaKind = z.infer<typeof MediaKind>;

export const MediaInfo = z.object({
  kind: MediaKind,
  mimeType: z.string(),
  fileName: z.string().nullable(),
  sizeBytes: z.number().int().nonnegative().nullable(),
  sha256: z.string().nullable().describe('Hex SHA-256 of the decrypted file when known'),
  durationSeconds: z.number().nonnegative().nullable(),
  width: z.number().int().positive().nullable(),
  height: z.number().int().positive().nullable(),
  downloadable: z.boolean().describe('False once WhatsApp has expired the media or keys are missing'),
});
export type MediaInfo = z.infer<typeof MediaInfo>;

export const DeliveryStatus = z.enum(['pending', 'sent', 'delivered', 'read', 'played', 'failed']);
export type DeliveryStatus = z.infer<typeof DeliveryStatus>;

export const Message = z.object({
  id: MessageId,
  chatId: Jid,
  senderId: Jid.describe('Author JID; equals the account JID when fromMe'),
  senderName: z.string().nullable(),
  fromMe: z.boolean(),
  timestamp: IsoTimestamp,
  kind: MessageKind,
  text: z.string().nullable().describe('Body text or media caption'),
  media: MediaInfo.nullable(),
  quotedMessageId: MessageId.nullable(),
  status: DeliveryStatus.nullable().describe('Delivery status, tracked for outgoing messages'),
  editedAt: IsoTimestamp.nullable(),
  deleted: z.boolean(),
});
export type Message = z.infer<typeof Message>;

export const MessageRef = z.object({ chatId: Jid, messageId: MessageId });
export type MessageRef = z.infer<typeof MessageRef>;

export const ConnectionState = z.enum([
  'disconnected',
  'connecting',
  'awaiting_pairing',
  'connected',
  'logged_out',
]);
export type ConnectionState = z.infer<typeof ConnectionState>;

export const PairingChallenge = z.discriminatedUnion('method', [
  z.object({
    method: z.literal('qr'),
    qr: z.string().describe('Raw QR payload; render it as a QR code and scan in WhatsApp > Linked devices'),
    expiresAt: IsoTimestamp,
  }),
  z.object({
    method: z.literal('phone_code'),
    code: z.string().describe('8-character code to enter in WhatsApp > Linked devices > Link with phone number'),
    expiresAt: IsoTimestamp,
  }),
]);
export type PairingChallenge = z.infer<typeof PairingChallenge>;

export const ConnectionStatus = z.object({
  state: ConnectionState,
  transport: z.string().describe('Adapter kind, e.g. baileys or fake'),
  account: z
    .object({ id: Jid, name: z.string().nullable() })
    .nullable()
    .describe('The linked account, when paired'),
  pairing: PairingChallenge.nullable().describe('Active pairing challenge while awaiting_pairing'),
  lastError: z.string().nullable(),
  since: IsoTimestamp.describe('When the connection entered this state'),
});
export type ConnectionStatus = z.infer<typeof ConnectionStatus>;
