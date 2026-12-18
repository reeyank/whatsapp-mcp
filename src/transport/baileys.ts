import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import {
  BufferJSON,
  DisconnectReason,
  WAMessageStatus,
  WAMessageStubType,
  downloadMediaMessage,
  getContentType,
  isHostedLidUser,
  isHostedPnUser,
  isJidBroadcast,
  isJidGroup,
  isJidNewsletter,
  isLidUser,
  isPnUser,
  jidNormalizedUser,
  makeWASocket,
  normalizeMessageContent,
  toNumber,
  useMultiFileAuthState,
  type AnyMessageContent,
  type AuthenticationState,
  type BaileysEventMap,
  type Chat as BaileysChat,
  type ChatUpdate as BaileysChatUpdate,
  type ConnectionState as BaileysConnectionState,
  type Contact as BaileysContact,
  type LIDMapping,
  type UserFacingSocketConfig,
  type WAMessage,
  type WAMessageContent,
  type WAMessageKey,
  type WAMessageUpdate,
  type WASocket,
  type proto,
} from 'baileys';
import type {
  Chat,
  ChatKind,
  ConnectionState,
  ConnectionStatus,
  Contact,
  DeliveryStatus,
  MediaInfo,
  MediaKind,
  Message,
  MessageKind,
  MessageRef,
  PairingChallenge,
} from '../contract/models.js';
import {
  TransportError,
  type DownloadMediaInput,
  type DownloadedMedia,
  type OutgoingMedia,
  type SendMediaInput,
  type SendTextInput,
  type TransportEvent,
  type TransportListener,
  type TransportMessage,
  type WhatsAppTransport,
} from './types.js';

/** The slice of a Baileys socket the adapter uses. Tests inject a fake with this shape. */
export type BaileysSocket = Pick<
  WASocket,
  'ev' | 'user' | 'requestPairingCode' | 'sendMessage' | 'logout' | 'end' | 'updateMediaMessage' | 'signalRepository'
>;

export type BaileysSocketFactory = (config: UserFacingSocketConfig) => BaileysSocket;

export interface BaileysAuthHandle {
  state: AuthenticationState;
  saveCreds: () => Promise<void>;
}

export type BaileysAuthFactory = (folder: string) => Promise<BaileysAuthHandle>;

export type BaileysMediaDownloader = (
  message: WAMessage,
  reupload: ((message: WAMessage) => Promise<WAMessage>) | null,
) => Promise<Uint8Array>;

export interface BaileysTransportOptions {
  /** Data directory; credentials live in `<dataDir>/auth`. */
  dataDir: string;
  logger?: ILogger;
  now?: () => Date;
  /** Delay before reconnect attempt N (1-based) after a transient close. */
  reconnectDelayMs?: (attempt: number) => number;
  /** How long `requestPairingCode` waits for the socket to be ready for pairing. */
  pairingReadyTimeoutMs?: number;
  /** Lifetime reported for a phone pairing code. */
  phoneCodeTtlMs?: number;
  /**
   * Look up a persisted message (its `TransportMessage.raw`) so replies can quote
   * it and Baileys can answer retry requests. Wire this to the store.
   */
  loadMessage?: (ref: MessageRef) => string | null | undefined | Promise<string | null | undefined>;
  /** Extra Baileys socket options (merged over the adapter defaults). */
  socketConfig?: Partial<UserFacingSocketConfig>;
  socketFactory?: BaileysSocketFactory;
  authFactory?: BaileysAuthFactory;
  mediaDownloader?: BaileysMediaDownloader;
}

type ILogger = NonNullable<UserFacingSocketConfig['logger']>;

const FIRST_QR_TTL_MS = 60_000;
const NEXT_QR_TTL_MS = 20_000;
const RECENT_MESSAGE_CAP = 1_000;
const FOREVER = '9999-12-31T23:59:59.000Z';

// ---------------------------------------------------------------------------
// JIDs and identity (LID <-> phone number)
// ---------------------------------------------------------------------------

export function isLidJid(jid: string | null | undefined): boolean {
  return !!jid && (!!isLidUser(jid) || !!isHostedLidUser(jid));
}

export function isPhoneJid(jid: string | null | undefined): boolean {
  return !!jid && (!!isPnUser(jid) || !!isHostedPnUser(jid));
}

export function isUserJid(jid: string | null | undefined): boolean {
  return isLidJid(jid) || isPhoneJid(jid);
}

/** Strip device and agent parts: `1555:3@s.whatsapp.net` -> `1555@s.whatsapp.net`. */
export function normalizeJid(jid: string | null | undefined): string | null {
  if (!jid) return null;
  return jidNormalizedUser(jid) || jid;
}

export function chatKindOf(jid: string): ChatKind {
  if (isJidGroup(jid)) return 'group';
  if (isJidNewsletter(jid)) return 'newsletter';
  if (isJidBroadcast(jid)) return 'broadcast';
  return 'direct';
}

/**
 * Baileys 7 addresses people by LID (`<id>@lid`) and/or phone-number JID
 * (`<digits>@s.whatsapp.net`). This map remembers every pairing it is told about
 * and picks one canonical id per person: the phone JID when known, else the LID.
 */
export class JidIdentityMap {
  private readonly lidToPn = new Map<string, string>();
  private readonly pnToLid = new Map<string, string>();

  /** Record that two JIDs name the same person. Returns true when the pairing is new. */
  learn(a: string | null | undefined, b: string | null | undefined): boolean {
    const x = normalizeJid(a);
    const y = normalizeJid(b);
    if (!x || !y || x === y) return false;
    const lid = isLidJid(x) ? x : isLidJid(y) ? y : null;
    const pn = isPhoneJid(x) ? x : isPhoneJid(y) ? y : null;
    if (!lid || !pn) return false;
    if (this.lidToPn.get(lid) === pn && this.pnToLid.get(pn) === lid) return false;
    this.lidToPn.set(lid, pn);
    this.pnToLid.set(pn, lid);
    return true;
  }

  learnAll(mappings: Iterable<LIDMapping>): string[] {
    const fresh: string[] = [];
    for (const { lid, pn } of mappings) if (this.learn(lid, pn)) fresh.push(normalizeJid(lid)!);
    return fresh;
  }

  phoneFor(jid: string | null | undefined): string | null {
    const n = normalizeJid(jid);
    if (!n) return null;
    if (isPhoneJid(n)) return n;
    return this.lidToPn.get(n) ?? null;
  }

  lidFor(jid: string | null | undefined): string | null {
    const n = normalizeJid(jid);
    if (!n) return null;
    if (isLidJid(n)) return n;
    return this.pnToLid.get(n) ?? null;
  }

  /** Canonical id for a JID: phone JID when known for user JIDs, the normalized JID otherwise. */
  canonical(jid: string): string {
    const n = normalizeJid(jid) ?? jid;
    if (!isUserJid(n)) return n;
    return this.phoneFor(n) ?? n;
  }

  get size(): number {
    return this.lidToPn.size;
  }
}

/** Learn the LID/PN pairs a message key carries (`remoteJidAlt`, `participantAlt`). */
export function learnFromKey(identity: JidIdentityMap, key: WAMessageKey | null | undefined): void {
  if (!key) return;
  identity.learn(key.remoteJid, key.remoteJidAlt);
  identity.learn(key.participant, key.participantAlt);
}

// ---------------------------------------------------------------------------
// Value helpers
// ---------------------------------------------------------------------------

type LongLike = number | { low: number; high: number; unsigned?: boolean; toNumber?: () => number } | null | undefined;

export function toIsoFromSeconds(value: LongLike): string | null {
  const seconds = toNumber(value as Parameters<typeof toNumber>[0]);
  if (!Number.isFinite(seconds) || seconds <= 0) return null;
  return new Date(seconds * 1000).toISOString();
}

function toIsoFromMillisOrSeconds(value: LongLike): string | null {
  const n = toNumber(value as Parameters<typeof toNumber>[0]);
  if (!Number.isFinite(n) || n === 0) return null;
  if (n < 0) return FOREVER;
  return new Date(n > 1e11 ? n : n * 1000).toISOString();
}

function positiveInt(value: number | null | undefined): number | null {
  return typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : null;
}

function nonNegative(value: LongLike): number | null {
  if (value === null || value === undefined) return null;
  const n = toNumber(value as Parameters<typeof toNumber>[0]);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

function bytesToHex(value: unknown): string | null {
  if (value instanceof Uint8Array && value.byteLength > 0) return Buffer.from(value).toString('hex');
  return null;
}

function nonEmpty(value: string | null | undefined): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

export function mapDeliveryStatus(status: number | null | undefined): DeliveryStatus | null {
  switch (status) {
    case WAMessageStatus.ERROR:
      return 'failed';
    case WAMessageStatus.PENDING:
      return 'pending';
    case WAMessageStatus.SERVER_ACK:
      return 'sent';
    case WAMessageStatus.DELIVERY_ACK:
      return 'delivered';
    case WAMessageStatus.READ:
      return 'read';
    case WAMessageStatus.PLAYED:
      return 'played';
    default:
      return null;
  }
}

// ---------------------------------------------------------------------------
// Raw payload (WAMessage <-> JSON)
// ---------------------------------------------------------------------------

function isLong(value: object): value is { low: number; high: number; unsigned: boolean } {
  const v = value as Record<string, unknown>;
  return typeof v.low === 'number' && typeof v.high === 'number' && typeof v.unsigned === 'boolean';
}

function toPlain(value: unknown, seen: WeakSet<object>): unknown {
  if (value === null) return null;
  switch (typeof value) {
    case 'string':
    case 'boolean':
      return value;
    case 'number':
      return Number.isFinite(value) ? value : null;
    case 'bigint':
      return Number.isSafeInteger(Number(value)) ? Number(value) : value.toString();
    case 'object':
      break;
    default:
      return undefined;
  }
  const obj = value as object;
  if (obj instanceof Uint8Array) return { type: 'Buffer', data: Buffer.from(obj).toString('base64') };
  if (obj instanceof Date) return obj.toISOString();
  if (isLong(obj)) return toNumber(obj as Parameters<typeof toNumber>[0]);
  if (seen.has(obj)) return undefined;
  seen.add(obj);
  try {
    if (Array.isArray(obj)) return obj.map((item) => toPlain(item, seen) ?? null);
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(obj)) {
      const plain = toPlain((obj as Record<string, unknown>)[key], seen);
      if (plain !== undefined) out[key] = plain;
    }
    return out;
  } finally {
    seen.delete(obj);
  }
}

/**
 * Serialise a WAMessage to JSON. Byte fields use Baileys' BufferJSON shape,
 * Longs become numbers, and non-JSON values (functions, cycles) are dropped.
 * protobufjs `toJSON` is bypassed on purpose: it would turn bytes into plain
 * base64 strings and enums into names, which Baileys cannot read back.
 */
export function serializeWAMessage(message: WAMessage): string {
  return JSON.stringify(toPlain(message, new WeakSet()));
}

export function deserializeWAMessage(raw: string): WAMessage {
  const parsed = JSON.parse(raw, BufferJSON.reviver) as WAMessage;
  if (!parsed || typeof parsed !== 'object' || !parsed.key) throw new Error('raw payload is not a WAMessage');
  return parsed;
}

// ---------------------------------------------------------------------------
// Inbound mapping
// ---------------------------------------------------------------------------

export interface MappingContext {
  identity: JidIdentityMap;
  /** Account JID (phone JID preferred) used as senderId for own messages. */
  accountId: string | null;
  accountName: string | null;
  now: () => Date;
  /** Fallback display name for a sender JID. */
  nameFor?: (jid: string) => string | null;
}

type MediaContent =
  | proto.Message.IImageMessage
  | proto.Message.IVideoMessage
  | proto.Message.IAudioMessage
  | proto.Message.IDocumentMessage
  | proto.Message.IStickerMessage;

const DEFAULT_MIME: Record<MediaKind, string> = {
  image: 'image/jpeg',
  video: 'video/mp4',
  audio: 'audio/mpeg',
  voice: 'audio/ogg; codecs=opus',
  document: 'application/octet-stream',
  sticker: 'image/webp',
};

export function mediaInfoFrom(kind: MediaKind, media: MediaContent): MediaInfo {
  const m = media as proto.Message.IImageMessage &
    proto.Message.IVideoMessage &
    proto.Message.IAudioMessage &
    proto.Message.IDocumentMessage;
  return {
    kind,
    mimeType: nonEmpty(m.mimetype) ?? DEFAULT_MIME[kind],
    fileName: nonEmpty(m.fileName) ?? null,
    sizeBytes: nonNegative(m.fileLength as LongLike),
    sha256: bytesToHex(m.fileSha256),
    durationSeconds: typeof m.seconds === 'number' && m.seconds >= 0 ? m.seconds : null,
    width: positiveInt(m.width),
    height: positiveInt(m.height),
    downloadable: !!m.mediaKey && !!(m.directPath || m.url),
  };
}

interface ContentSummary {
  kind: MessageKind;
  text: string | null;
  media: MediaInfo | null;
  quotedMessageId: string | null;
}

function contextOf(value: unknown): proto.IContextInfo | null {
  if (value && typeof value === 'object' && 'contextInfo' in value) {
    return ((value as { contextInfo?: proto.IContextInfo | null }).contextInfo ?? null) as proto.IContextInfo | null;
  }
  return null;
}

function pollText(poll: proto.Message.IPollCreationMessage): string | null {
  const name = nonEmpty(poll.name);
  const options = (poll.options ?? []).map((o) => o.optionName).filter((o): o is string => !!o);
  if (!name && options.length === 0) return null;
  return [name ?? 'Poll', ...options.map((o) => '- ' + o)].join('\n');
}

function locationText(loc: proto.Message.ILocationMessage | proto.Message.ILiveLocationMessage): string | null {
  const l = loc as proto.Message.ILocationMessage;
  const label = [nonEmpty(l.name), nonEmpty(l.address)].filter(Boolean).join(', ');
  const coords =
    typeof loc.degreesLatitude === 'number' && typeof loc.degreesLongitude === 'number'
      ? loc.degreesLatitude + ',' + loc.degreesLongitude
      : null;
  if (label && coords) return label + ' (' + coords + ')';
  return label || coords || null;
}

/** Text carried by a message content (body, caption, or a short description). */
export function textOf(content: WAMessageContent | null | undefined): string | null {
  return summarizeContent(normalizeMessageContent(content))?.text ?? null;
}

/**
 * Classify one (already normalised) message content. Returns null for content
 * that is not a user-visible message: protocol traffic (edits, revokes, key
 * shares, history notifications), poll votes, and empty envelopes.
 */
export function summarizeContent(content: WAMessageContent | null | undefined): ContentSummary | null {
  if (!content) return null;
  const type = getContentType(content);
  if (!type) return null;
  const body = content[type];
  const quotedMessageId = nonEmpty(contextOf(body)?.stanzaId) ?? null;
  const base = { quotedMessageId, media: null };
  switch (type) {
    case 'conversation':
      return { ...base, kind: 'text', text: nonEmpty(content.conversation) };
    case 'extendedTextMessage':
      return { ...base, kind: 'text', text: nonEmpty(content.extendedTextMessage?.text) };
    case 'imageMessage':
    case 'instantImageMessage': {
      const m = (content.imageMessage ?? content.instantImageMessage)!;
      return { ...base, kind: 'image', text: nonEmpty(m.caption), media: mediaInfoFrom('image', m) };
    }
    case 'videoMessage':
    case 'ptvMessage':
    case 'instantVideoMessage': {
      const m = (content.videoMessage ?? content.ptvMessage ?? content.instantVideoMessage)!;
      return { ...base, kind: 'video', text: nonEmpty(m.caption), media: mediaInfoFrom('video', m) };
    }
    case 'audioMessage': {
      const m = content.audioMessage!;
      const kind = m.ptt ? 'voice' : 'audio';
      return { ...base, kind, text: nonEmpty(m.caption), media: mediaInfoFrom(kind, m) };
    }
    case 'documentMessage': {
      const m = content.documentMessage!;
      return { ...base, kind: 'document', text: nonEmpty(m.caption), media: mediaInfoFrom('document', m) };
    }
    case 'stickerMessage': {
      const m = content.stickerMessage!;
      return { ...base, kind: 'sticker', text: null, media: mediaInfoFrom('sticker', m) };
    }
    case 'locationMessage':
      return { ...base, kind: 'location', text: locationText(content.locationMessage!) };
    case 'liveLocationMessage':
      return {
        ...base,
        kind: 'location',
        text: nonEmpty(content.liveLocationMessage?.caption) ?? locationText(content.liveLocationMessage!),
      };
    case 'contactMessage':
      return { ...base, kind: 'contact', text: nonEmpty(content.contactMessage?.displayName) };
    case 'contactsArrayMessage': {
      const names = (content.contactsArrayMessage?.contacts ?? []).map((c) => c.displayName).filter((n): n is string => !!n);
      return {
        ...base,
        kind: 'contact',
        text: nonEmpty(content.contactsArrayMessage?.displayName) ?? (names.length ? names.join(', ') : null),
      };
    }
    case 'reactionMessage':
      return {
        ...base,
        kind: 'reaction',
        text: nonEmpty(content.reactionMessage?.text),
        quotedMessageId: nonEmpty(content.reactionMessage?.key?.id),
      };
    case 'pollCreationMessage':
    case 'pollCreationMessageV2':
    case 'pollCreationMessageV3':
    case 'pollCreationMessageV5':
    case 'pollCreationMessageV6': {
      const poll = content[type] as proto.Message.IPollCreationMessage;
      return { ...base, kind: 'poll', text: pollText(poll) };
    }
    case 'protocolMessage':
    case 'pollUpdateMessage':
    case 'encReactionMessage':
    case 'encEventResponseMessage':
    case 'keepInChatMessage':
    case 'messageHistoryBundle':
    case 'messageHistoryNotice':
      return null;
    case 'buttonsResponseMessage':
      return { ...base, kind: 'text', text: nonEmpty(content.buttonsResponseMessage?.selectedDisplayText) };
    case 'templateButtonReplyMessage':
      return { ...base, kind: 'text', text: nonEmpty(content.templateButtonReplyMessage?.selectedDisplayText) };
    case 'listResponseMessage':
      return { ...base, kind: 'text', text: nonEmpty(content.listResponseMessage?.title) };
    case 'groupInviteMessage':
      return { ...base, kind: 'unknown', text: nonEmpty(content.groupInviteMessage?.caption) ?? nonEmpty(content.groupInviteMessage?.groupName) };
    case 'eventMessage':
      return { ...base, kind: 'unknown', text: nonEmpty(content.eventMessage?.name) };
    default:
      return { ...base, kind: 'unknown', text: null };
  }
}

function stubText(stubType: number, params: unknown): string {
  const name = (WAMessageStubType as unknown as Record<number, string | undefined>)[stubType] ?? 'STUB_' + stubType;
  const list = Array.isArray(params) ? params.filter((p): p is string => typeof p === 'string') : [];
  return list.length ? name + ': ' + list.join(', ') : name;
}

/** Map a Baileys WAMessage to the contract model, or null when it is not a user-visible message. */
export function mapWAMessage(msg: WAMessage, ctx: MappingContext): TransportMessage | null {
  const key = msg.key;
  if (!key?.remoteJid || !key.id) return null;
  learnFromKey(ctx.identity, key);
  const chatId = ctx.identity.canonical(key.remoteJid);
  const fromMe = !!key.fromMe;
  const stubType = msg.messageStubType ?? null;
  const content = normalizeMessageContent(msg.message);

  let summary: ContentSummary | null;
  let deleted = false;
  if (stubType === WAMessageStubType.REVOKE) {
    summary = { kind: 'unknown', text: null, media: null, quotedMessageId: null };
    deleted = true;
  } else if (content) {
    summary = summarizeContent(content);
    if (!summary) return null;
  } else if (stubType === WAMessageStubType.CIPHERTEXT) {
    summary = { kind: 'unknown', text: null, media: null, quotedMessageId: null };
  } else if (stubType) {
    summary = { kind: 'system', text: stubText(stubType, msg.messageStubParameters), media: null, quotedMessageId: null };
  } else {
    return null;
  }

  const kind = chatKindOf(chatId);
  const participant = key.participant ?? key.participantAlt ?? msg.participant ?? null;
  let senderId: string;
  if (fromMe) senderId = ctx.accountId ?? chatId;
  else if (kind === 'direct') senderId = chatId;
  else senderId = participant ? ctx.identity.canonical(participant) : chatId;

  const senderName = fromMe
    ? ctx.accountName
    : nonEmpty(msg.pushName) ?? nonEmpty(msg.verifiedBizName) ?? ctx.nameFor?.(senderId) ?? null;

  const message: Message = {
    id: key.id,
    chatId,
    senderId,
    senderName,
    fromMe,
    timestamp: toIsoFromSeconds(msg.messageTimestamp as LongLike) ?? ctx.now().toISOString(),
    kind: summary.kind,
    text: summary.text,
    media: summary.media,
    quotedMessageId: summary.quotedMessageId,
    status: fromMe ? mapDeliveryStatus(msg.status) : null,
    editedAt: null,
    deleted,
  };
  return { message, raw: serializeWAMessage(msg) };
}

/** Translate a Baileys `messages.update` entry into a contract patch, or null when nothing maps. */
export function mapMessageUpdate(
  update: WAMessageUpdate,
  ctx: Pick<MappingContext, 'identity' | 'now'>,
): Extract<TransportEvent, { type: 'message_update' }> | null {
  const { key } = update;
  if (!key?.remoteJid || !key.id) return null;
  learnFromKey(ctx.identity, key);
  const patch: Extract<TransportEvent, { type: 'message_update' }>['patch'] = {};
  const u = update.update;
  if (typeof u.status === 'number') {
    const status = mapDeliveryStatus(u.status);
    if (status) patch.status = status;
  }
  if (u.messageStubType === WAMessageStubType.REVOKE && (u.message === null || u.message === undefined)) {
    patch.deleted = true;
    patch.text = null;
  }
  const edited = u.message?.editedMessage?.message;
  if (edited) {
    patch.text = textOf(edited);
    patch.editedAt = toIsoFromSeconds(u.messageTimestamp as LongLike) ?? ctx.now().toISOString();
  }
  if (Object.keys(patch).length === 0) return null;
  return { type: 'message_update', ref: { chatId: ctx.identity.canonical(key.remoteJid), messageId: key.id }, patch };
}

export function mapChat(chat: BaileysChat, identity: JidIdentityMap, nameFor?: (jid: string) => string | null): Chat | null {
  if (!chat.id) return null;
  identity.learn(chat.id, chat.pnJid);
  identity.learn(chat.id, chat.lidJid);
  const id = identity.canonical(chat.id);
  const last = chat.conversationTimestamp ?? chat.lastMsgTimestamp ?? chat.lastMessageRecvTimestamp;
  return {
    id,
    kind: chatKindOf(id),
    name: nonEmpty(chat.name) ?? nonEmpty(chat.displayName) ?? nameFor?.(id) ?? null,
    unreadCount: Math.max(0, chat.unreadCount ?? 0),
    lastMessageAt: toIsoFromSeconds(last as LongLike),
    archived: !!chat.archived,
    pinned: !!chat.pinned,
    mutedUntil: toIsoFromMillisOrSeconds(chat.muteEndTime as LongLike),
  };
}

export function mapChatUpdate(
  update: BaileysChatUpdate,
  identity: JidIdentityMap,
): Extract<TransportEvent, { type: 'chat_update' }> | null {
  if (!update.id) return null;
  identity.learn(update.id, update.pnJid);
  identity.learn(update.id, update.lidJid);
  const patch: Partial<Omit<Chat, 'id'>> = {};
  if ('name' in update && update.name !== undefined) patch.name = nonEmpty(update.name);
  if (typeof update.unreadCount === 'number') patch.unreadCount = Math.max(0, update.unreadCount);
  if ('archived' in update && update.archived !== undefined) patch.archived = !!update.archived;
  if ('pinned' in update && update.pinned !== undefined) patch.pinned = !!update.pinned;
  if ('muteEndTime' in update && update.muteEndTime !== undefined) {
    patch.mutedUntil = toIsoFromMillisOrSeconds(update.muteEndTime as LongLike);
  }
  const last = update.conversationTimestamp ?? update.lastMessageRecvTimestamp;
  if (last !== undefined && last !== null) {
    const iso = toIsoFromSeconds(last as LongLike);
    if (iso) patch.lastMessageAt = iso;
  }
  if (Object.keys(patch).length === 0) return null;
  return { type: 'chat_update', chatId: identity.canonical(update.id), patch };
}

interface ContactRecord {
  phoneJid: string | null;
  lid: string | null;
  name: string | null;
  pushName: string | null;
  isBusiness: boolean;
}

/**
 * Merges partial contact information from Baileys into full contract Contacts,
 * keyed by canonical id (phone JID when known, else LID).
 */
export class ContactBook {
  private readonly records = new Map<string, ContactRecord>();

  constructor(private readonly identity: JidIdentityMap) {}

  get(jid: string): Contact | null {
    const found = this.find(jid);
    return found ? this.toContact(found.id, found.record) : null;
  }

  nameFor(jid: string): string | null {
    const found = this.find(jid);
    return found ? found.record.name ?? found.record.pushName : null;
  }

  /** Merge a (partial) Baileys contact. Returns the merged Contact when anything changed. */
  merge(input: Partial<BaileysContact> & { id?: string | null }): Contact | null {
    const ids = [input.id, input.lid, input.phoneNumber].map(normalizeJid).filter((j): j is string => !!j && isUserJid(j));
    if (ids.length === 0) return null;
    for (const other of ids.slice(1)) this.identity.learn(ids[0], other);
    for (const jid of ids) this.identity.learn(jid, input.lid);
    const anchor = ids[0]!;
    const found = this.find(anchor);
    const id = this.identity.canonical(anchor);
    const prev: ContactRecord = found?.record ?? { phoneJid: null, lid: null, name: null, pushName: null, isBusiness: false };
    const next: ContactRecord = {
      phoneJid: this.identity.phoneFor(anchor) ?? prev.phoneJid,
      lid: this.identity.lidFor(anchor) ?? prev.lid,
      name: 'name' in input && input.name !== undefined ? nonEmpty(input.name) : prev.name,
      pushName: 'notify' in input && input.notify !== undefined ? nonEmpty(input.notify) : prev.pushName,
      isBusiness: 'verifiedName' in input && input.verifiedName !== undefined ? !!input.verifiedName : prev.isBusiness,
    };
    const moved = !!found && found.id !== id;
    if (moved) this.records.delete(found.id);
    this.records.set(id, next);
    const changed =
      !found ||
      moved ||
      prev.phoneJid !== next.phoneJid ||
      prev.lid !== next.lid ||
      prev.name !== next.name ||
      prev.pushName !== next.pushName ||
      prev.isBusiness !== next.isBusiness;
    return changed ? this.toContact(id, next) : null;
  }

  /** Re-key records after new LID mappings were learned. Returns contacts whose identity changed. */
  refresh(lids: Iterable<string>): Contact[] {
    const out: Contact[] = [];
    for (const lid of lids) {
      const changed = this.merge({ id: lid });
      if (changed) out.push(changed);
    }
    return out;
  }

  private find(jid: string): { id: string; record: ContactRecord } | null {
    const candidates = [this.identity.canonical(jid), this.identity.lidFor(jid), this.identity.phoneFor(jid), normalizeJid(jid)];
    for (const id of candidates) {
      if (!id) continue;
      const record = this.records.get(id);
      if (record) return { id, record };
    }
    return null;
  }

  private toContact(id: string, r: ContactRecord): Contact {
    return { id, phoneJid: r.phoneJid, lid: r.lid, name: r.name, pushName: r.pushName, isBusiness: r.isBusiness };
  }
}

// ---------------------------------------------------------------------------
// Outbound helpers
// ---------------------------------------------------------------------------

/** Accept a JID or bare digits (treated as a phone number). */
export function resolveChatJid(chatId: string): string {
  const trimmed = chatId.trim();
  if (/^\+?\d{6,15}$/.test(trimmed)) return trimmed.replace(/^\+/, '') + '@s.whatsapp.net';
  if (!trimmed.includes('@')) throw new TransportError('not_found', 'Not a WhatsApp JID: ' + chatId);
  return trimmed;
}

export function outgoingMediaContent(media: OutgoingMedia, caption: string | null): AnyMessageContent {
  const data = Buffer.from(media.data.buffer, media.data.byteOffset, media.data.byteLength);
  const mimetype = media.mimeType;
  const cap = caption ?? undefined;
  switch (media.kind) {
    case 'image':
      return { image: data, mimetype, caption: cap };
    case 'video':
      return { video: data, mimetype, caption: cap };
    case 'document':
      return { document: data, mimetype, fileName: media.fileName ?? 'file', caption: cap };
    case 'audio':
    case 'voice':
    case 'sticker':
      if (caption) throw new TransportError('unsupported', 'WhatsApp does not support captions on ' + media.kind + ' messages');
      if (media.kind === 'sticker') return { sticker: data, mimetype };
      return { audio: data, mimetype, ptt: media.kind === 'voice' };
  }
}

function statusCodeOf(error: unknown): number | undefined {
  const e = error as { output?: { statusCode?: unknown }; statusCode?: unknown; status?: unknown } | null | undefined;
  const code = e?.output?.statusCode ?? e?.statusCode ?? e?.status;
  return typeof code === 'number' ? code : undefined;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Map any error thrown by Baileys to a TransportError. */
export function toTransportError(error: unknown, context: 'send' | 'download' | 'pairing' = 'send'): TransportError {
  if (error instanceof TransportError) return error;
  const status = statusCodeOf(error);
  const text = messageOf(error);
  if (status === 429 || /rate.?over.?limit|rate limit|too many/i.test(text)) return new TransportError('rate_limited', text);
  if (context === 'download' && (status === 404 || status === 410 || /not a media message|no message present|media key/i.test(text))) {
    return new TransportError('media_unavailable', text);
  }
  if (status === DisconnectReason.loggedOut) return new TransportError('not_paired', text);
  if (
    status === DisconnectReason.connectionClosed ||
    status === DisconnectReason.connectionLost ||
    status === DisconnectReason.connectionReplaced ||
    /connection (closed|lost)/i.test(text)
  ) {
    return new TransportError('not_connected', text);
  }
  if (status === 404) return new TransportError('not_found', text);
  return new TransportError('internal', text);
}

function describeClose(code: number | undefined, error: unknown): string {
  const text = error ? messageOf(error) : 'connection closed';
  return code ? text + ' (' + code + ')' : text;
}

/** Exponential backoff: 1s, 2s, 4s ... capped at 30s, plus up to 250ms jitter. */
export function defaultReconnectDelayMs(attempt: number): number {
  return Math.min(30_000, 1_000 * 2 ** Math.max(0, attempt - 1)) + Math.floor(Math.random() * 250);
}

/** Minimal ILogger that writes warnings and errors as JSON lines to stderr. */
export function createStderrLogger(level: 'trace' | 'debug' | 'info' | 'warn' | 'error' | 'silent' = 'warn', bindings: Record<string, unknown> = {}): ILogger {
  const order = ['trace', 'debug', 'info', 'warn', 'error', 'silent'];
  const threshold = order.indexOf(level);
  const write = (lvl: string) => (obj: unknown, msg?: string) => {
    if (order.indexOf(lvl) < threshold) return;
    const payload = obj instanceof Error ? { err: obj.message } : typeof obj === 'object' && obj !== null ? obj : { msg: obj };
    let line: string;
    try {
      line = JSON.stringify({ level: lvl, component: 'baileys', ...bindings, ...(payload as object), ...(msg ? { msg } : {}) });
    } catch {
      line = JSON.stringify({ level: lvl, component: 'baileys', msg: msg ?? String(obj) });
    }
    process.stderr.write(line + '\n');
  };
  return {
    level,
    child: (obj: Record<string, unknown>) => createStderrLogger(level, { ...bindings, ...obj }),
    trace: write('trace'),
    debug: write('debug'),
    info: write('info'),
    warn: write('warn'),
    error: write('error'),
  };
}

const defaultMediaDownloader: BaileysMediaDownloader = async (message, reupload) => {
  const buffer = await downloadMediaMessage(
    message,
    'buffer',
    {},
    reupload ? { reuploadRequest: reupload, logger: createStderrLogger('silent') } : undefined,
  );
  return new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength);
};

/** protobufjs puts `url` on the prototype; Baileys checks `'url' in media`, so restore the key after JSON. */
function ensureMediaUrlKey(message: WAMessage): void {
  const content = normalizeMessageContent(message.message);
  const type = getContentType(content);
  const media = type && content ? (content[type] as Record<string, unknown> | null | undefined) : null;
  if (media && typeof media === 'object' && !('url' in media) && media.directPath) media.url = null;
}

function refKey(chatId: string, id: string): string {
  return chatId + '\u0000' + id;
}

// ---------------------------------------------------------------------------
// Adapter
// ---------------------------------------------------------------------------

type BaileysEvents = Partial<BaileysEventMap>;

export class BaileysTransport implements WhatsAppTransport {
  readonly kind = 'baileys';

  readonly identity = new JidIdentityMap();
  readonly contacts = new ContactBook(this.identity);

  private readonly authDir: string;
  private readonly logger: ILogger;
  private readonly now: () => Date;
  private readonly reconnectDelayMs: (attempt: number) => number;
  private readonly pairingReadyTimeoutMs: number;
  private readonly phoneCodeTtlMs: number;
  private readonly socketFactory: BaileysSocketFactory;
  private readonly authFactory: BaileysAuthFactory;
  private readonly mediaDownloader: BaileysMediaDownloader;
  private readonly options: BaileysTransportOptions;

  private readonly listeners = new Set<TransportListener>();
  private readonly stateWaiters = new Set<() => void>();
  private readonly recent = new Map<string, WAMessage>();

  private current: ConnectionStatus;
  private socket: BaileysSocket | null = null;
  private unbind: (() => void) | null = null;
  private generation = 0;
  private auth: BaileysAuthHandle | null = null;
  private opening: Promise<void> | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private attempts = 0;
  private qrCount = 0;
  private queue: Promise<void> = Promise.resolve();

  constructor(options: BaileysTransportOptions) {
    this.options = options;
    this.authDir = join(options.dataDir, 'auth');
    this.logger = options.logger ?? createStderrLogger('warn');
    this.now = options.now ?? (() => new Date());
    this.reconnectDelayMs = options.reconnectDelayMs ?? defaultReconnectDelayMs;
    this.pairingReadyTimeoutMs = options.pairingReadyTimeoutMs ?? 30_000;
    this.phoneCodeTtlMs = options.phoneCodeTtlMs ?? 180_000;
    this.socketFactory = options.socketFactory ?? ((config) => makeWASocket(config));
    this.authFactory = options.authFactory ?? useMultiFileAuthState;
    this.mediaDownloader = options.mediaDownloader ?? defaultMediaDownloader;
    this.current = {
      state: 'disconnected',
      transport: this.kind,
      account: null,
      pairing: null,
      lastError: null,
      since: this.now().toISOString(),
    };
  }

  /** Directory holding the multi-file auth state. */
  get authDirectory(): string {
    return this.authDir;
  }

  status(): ConnectionStatus {
    return structuredClone(this.current);
  }

  subscribe(listener: TransportListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Resolves once queued Baileys events have been translated and emitted. */
  async idle(): Promise<void> {
    let seen: Promise<void>;
    do {
      seen = this.queue;
      await seen;
    } while (seen !== this.queue);
  }

  async connect(): Promise<void> {
    if (this.socket) return;
    if (this.opening) return this.opening;
    this.clearReconnectTimer();
    this.attempts = 0;
    return this.open();
  }

  async requestPairingCode(phoneNumber: string): Promise<string> {
    const digits = phoneNumber.replace(/^\+/, '');
    if (!/^\d{6,15}$/.test(digits)) throw new TransportError('unsupported', 'phoneNumber must be 6-15 digits including country code');
    if (this.current.state === 'connected' || this.isPaired()) throw new TransportError('already_paired', 'Account is already linked');
    if (!this.socket || this.current.state !== 'awaiting_pairing') {
      if (!this.socket) {
        this.clearReconnectTimer();
        await this.connect();
      }
      await this.waitForState(['awaiting_pairing', 'connected', 'disconnected', 'logged_out'], this.pairingReadyTimeoutMs);
      const reached = this.current.state as ConnectionState;
      if (reached === 'connected') throw new TransportError('already_paired', 'Account is already linked');
      if (reached !== 'awaiting_pairing') {
        throw new TransportError('not_connected', this.current.lastError ?? 'Could not reach WhatsApp to start pairing');
      }
    }
    const sock = this.socket;
    if (!sock) throw new TransportError('not_connected', 'Socket closed before pairing started');
    let code: string;
    try {
      code = await sock.requestPairingCode(digits);
    } catch (error) {
      throw toTransportError(error, 'pairing');
    }
    if (sock !== this.socket) throw new TransportError('not_connected', 'Socket closed while requesting a pairing code');
    this.transition('awaiting_pairing', {
      pairing: { method: 'phone_code', code, expiresAt: new Date(this.now().getTime() + this.phoneCodeTtlMs).toISOString() },
      lastError: null,
    });
    return code;
  }

  async disconnect(): Promise<void> {
    this.clearReconnectTimer();
    const sock = this.detachSocket();
    if (sock) await this.endSocket(sock);
    if (this.current.state === 'logged_out' && !sock) return;
    this.transition('disconnected', { lastError: null });
  }

  async logout(): Promise<void> {
    this.clearReconnectTimer();
    const wasConnected = this.current.state === 'connected';
    const sock = this.detachSocket();
    if (sock) {
      if (wasConnected) {
        try {
          await sock.logout();
        } catch (error) {
          this.logger.warn({ err: messageOf(error) }, 'logout request failed; removing local credentials anyway');
        }
      }
      await this.endSocket(sock);
    }
    await this.clearSession();
    this.transition('logged_out', { lastError: null });
  }

  async sendText(input: SendTextInput): Promise<TransportMessage> {
    const sock = this.requireConnected();
    const jid = resolveChatJid(input.chatId);
    const quoted = input.replyTo ? await this.quotedFor(input.replyTo) : undefined;
    return this.send(sock, jid, { text: input.text }, quoted);
  }

  async sendMedia(input: SendMediaInput): Promise<TransportMessage> {
    const sock = this.requireConnected();
    const jid = resolveChatJid(input.chatId);
    const content = outgoingMediaContent(input.media, input.caption);
    const quoted = input.replyTo ? await this.quotedFor(input.replyTo) : undefined;
    const sent = await this.send(sock, jid, content, quoted);
    if (sent.message.media && input.media.fileName && !sent.message.media.fileName) {
      sent.message.media.fileName = input.media.fileName;
    }
    return sent;
  }

  async downloadMedia(input: DownloadMediaInput): Promise<DownloadedMedia> {
    const { message } = input;
    if (!message.media) throw new TransportError('media_unavailable', 'Message has no media');
    let wa: WAMessage | undefined;
    if (input.raw) {
      try {
        wa = deserializeWAMessage(input.raw);
      } catch (error) {
        throw new TransportError('media_unavailable', 'Stored payload is unreadable: ' + messageOf(error));
      }
    } else {
      wa = this.recent.get(refKey(message.chatId, message.id));
    }
    if (!wa) throw new TransportError('media_unavailable', 'No stored payload for this message; media cannot be downloaded');
    ensureMediaUrlKey(wa);
    const sock = this.current.state === 'connected' ? this.socket : null;
    const reupload = sock ? (m: WAMessage) => sock.updateMediaMessage(m) : null;
    let data: Uint8Array;
    try {
      data = await this.mediaDownloader(wa, reupload);
    } catch (error) {
      throw toTransportError(error, 'download');
    }
    return { mimeType: message.media.mimeType, fileName: message.media.fileName, data };
  }

  // -- connection lifecycle ---------------------------------------------------

  private open(): Promise<void> {
    const run = async () => {
      this.transition('connecting', { pairing: null, lastError: this.current.lastError });
      try {
        this.auth ??= await this.authFactory(this.authDir);
      } catch (error) {
        this.transition('disconnected', { lastError: 'Could not load credentials: ' + messageOf(error) });
        throw new TransportError('internal', 'Could not load credentials: ' + messageOf(error));
      }
      const auth = this.auth;
      const gen = ++this.generation;
      this.qrCount = 0;
      let sock: BaileysSocket;
      try {
        sock = this.socketFactory(this.socketConfig(auth.state));
      } catch (error) {
        this.transition('disconnected', { lastError: 'Could not create socket: ' + messageOf(error) });
        throw new TransportError('internal', 'Could not create socket: ' + messageOf(error));
      }
      this.socket = sock;
      this.unbind = sock.ev.process((events) => {
        this.enqueue(() => this.handleEvents(gen, sock, auth, events));
      });
    };
    this.opening = run().finally(() => {
      this.opening = null;
    });
    return this.opening;
  }

  private socketConfig(auth: AuthenticationState): UserFacingSocketConfig {
    return {
      logger: this.logger,
      markOnlineOnConnect: false,
      syncFullHistory: true,
      getMessage: (key) => this.getStoredMessage(key),
      ...this.options.socketConfig,
      auth,
    };
  }

  private isPaired(): boolean {
    const creds = this.auth?.state.creds;
    return !!(creds?.me?.id && creds.account);
  }

  private detachSocket(): BaileysSocket | null {
    const sock = this.socket;
    this.generation++;
    this.socket = null;
    try {
      this.unbind?.();
    } catch {
      // ignore
    }
    this.unbind = null;
    return sock;
  }

  private async endSocket(sock: BaileysSocket): Promise<void> {
    try {
      await sock.end(undefined);
    } catch (error) {
      this.logger.debug({ err: messageOf(error) }, 'socket end failed');
    }
  }

  private async clearSession(): Promise<void> {
    this.auth = null;
    try {
      await rm(this.authDir, { recursive: true, force: true });
    } catch (error) {
      this.logger.error({ err: messageOf(error) }, 'failed to remove auth directory');
    }
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
  }

  private scheduleReconnect(reason: string): void {
    this.attempts += 1;
    const delay = this.reconnectDelayMs(this.attempts);
    this.transition('connecting', { pairing: null, lastError: reason });
    this.clearReconnectTimer();
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (this.socket || this.opening) return;
      this.open().catch((error) => this.logger.error({ err: messageOf(error) }, 'reconnect failed'));
    }, delay);
    this.reconnectTimer.unref?.();
  }

  private async handleConnectionUpdate(gen: number, sock: BaileysSocket, update: Partial<BaileysConnectionState>): Promise<void> {
    if (gen !== this.generation) return;
    if (update.qr) {
      const pairing = this.current.pairing;
      const phoneCodeActive =
        pairing?.method === 'phone_code' && new Date(pairing.expiresAt).getTime() > this.now().getTime();
      const ttl = this.qrCount === 0 ? FIRST_QR_TTL_MS : NEXT_QR_TTL_MS;
      this.qrCount += 1;
      if (!phoneCodeActive) {
        this.transition('awaiting_pairing', {
          pairing: { method: 'qr', qr: update.qr, expiresAt: new Date(this.now().getTime() + ttl).toISOString() },
          lastError: null,
        });
      }
    }
    if (update.connection === 'open') {
      this.attempts = 0;
      const user = sock.user;
      if (user) {
        this.identity.learn(user.id, user.lid);
        this.identity.learn(user.id, user.phoneNumber);
      }
      const id = user?.id ? this.identity.canonical(user.id) : null;
      this.transition('connected', {
        pairing: null,
        lastError: null,
        account: id ? { id, name: nonEmpty(user?.name) ?? nonEmpty(user?.notify) ?? null } : null,
      });
    } else if (update.connection === 'close') {
      await this.handleClose(update.lastDisconnect?.error);
    } else if (update.connection === 'connecting' && this.current.state !== 'awaiting_pairing') {
      this.transition('connecting', { pairing: null, lastError: this.current.lastError });
    }
  }

  private async handleClose(error: unknown): Promise<void> {
    this.detachSocket();
    const code = statusCodeOf(error);
    const reason = describeClose(code, error);
    switch (code) {
      case DisconnectReason.loggedOut:
      case DisconnectReason.multideviceMismatch:
        await this.clearSession();
        this.transition('logged_out', { lastError: reason });
        return;
      case DisconnectReason.connectionReplaced:
        this.transition('disconnected', { lastError: 'Another client opened this WhatsApp session: ' + reason });
        return;
      case DisconnectReason.forbidden:
        this.transition('disconnected', { lastError: 'WhatsApp refused the connection: ' + reason });
        return;
      case DisconnectReason.restartRequired:
        await this.open().catch((err) => this.logger.error({ err: messageOf(err) }, 'restart after pairing failed'));
        return;
      default:
        if (!this.isPaired()) {
          this.transition('disconnected', { lastError: 'Pairing was not completed: ' + reason });
          return;
        }
        this.scheduleReconnect(reason);
    }
  }

  // -- events -------------------------------------------------------------------

  private enqueue(task: () => Promise<void>): void {
    this.queue = this.queue.then(task).catch((error) => {
      this.logger.error({ err: messageOf(error) }, 'failed to process Baileys events');
    });
  }

  private async handleEvents(gen: number, sock: BaileysSocket, auth: BaileysAuthHandle, events: BaileysEvents): Promise<void> {
    if (events['creds.update'] && auth === this.auth) {
      await auth.saveCreds().catch((error) => this.logger.error({ err: messageOf(error) }, 'failed to save credentials'));
    }
    if (events['connection.update']) await this.handleConnectionUpdate(gen, sock, events['connection.update']);
    if (gen !== this.generation) return;

    const freshLids: string[] = [];
    const lidUpdate = events['lid-mapping.update'];
    if (lidUpdate) freshLids.push(...this.identity.learnAll([lidUpdate]));

    const history = events['messaging-history.set'];
    if (history) {
      freshLids.push(...this.identity.learnAll(history.lidPnMappings ?? []));
      this.learnMessages(history.messages);
      await this.resolveUnknownLids(sock, history.messages, history.chats);
      this.emitContacts([...this.contacts.refresh(freshLids), ...this.mergeContacts(history.contacts)]);
      freshLids.length = 0;
      this.emitChats(history.chats);
      this.emitMessages('history', history.messages);
    }

    const contactsUpsert = events['contacts.upsert'];
    const contactsUpdate = events['contacts.update'];
    const changed = [
      ...this.contacts.refresh(freshLids),
      ...this.mergeContacts(contactsUpsert ?? []),
      ...this.mergeContacts(contactsUpdate ?? []),
    ];
    this.emitContacts(changed);

    if (events['chats.upsert']) this.emitChats(events['chats.upsert']);
    for (const update of events['chats.update'] ?? []) {
      const mapped = mapChatUpdate(update, this.identity);
      if (mapped) this.emit(mapped);
    }
    for (const group of [...(events['groups.upsert'] ?? []), ...(events['groups.update'] ?? [])]) {
      if (group.id && typeof group.subject === 'string') {
        this.emit({ type: 'chat_update', chatId: group.id, patch: { name: nonEmpty(group.subject) } });
      }
    }

    const upsert = events['messages.upsert'];
    if (upsert) {
      this.learnMessages(upsert.messages);
      await this.resolveUnknownLids(sock, upsert.messages, []);
      this.emitContacts(this.pushNameContacts(upsert.messages));
      this.emitMessages('live', upsert.messages);
    }

    for (const update of events['messages.update'] ?? []) {
      const mapped = mapMessageUpdate(update, { identity: this.identity, now: this.now });
      if (mapped) this.emit(mapped);
    }
    const deletion = events['messages.delete'];
    if (deletion && 'keys' in deletion) {
      for (const key of deletion.keys) {
        if (!key.remoteJid || !key.id) continue;
        learnFromKey(this.identity, key);
        this.emit({
          type: 'message_update',
          ref: { chatId: this.identity.canonical(key.remoteJid), messageId: key.id },
          patch: { deleted: true, text: null },
        });
      }
    }
  }

  private learnMessages(messages: WAMessage[]): void {
    for (const msg of messages) learnFromKey(this.identity, msg.key);
  }

  /** Ask Baileys' LID store (local key store, no network) for phone numbers of LIDs we have not mapped yet. */
  private async resolveUnknownLids(sock: BaileysSocket, messages: WAMessage[], chats: BaileysChat[]): Promise<void> {
    const store = sock.signalRepository?.lidMapping;
    if (!store) return;
    const unknown = new Set<string>();
    const consider = (jid: string | null | undefined) => {
      const n = normalizeJid(jid);
      if (n && isLidJid(n) && !this.identity.phoneFor(n)) unknown.add(n);
    };
    for (const msg of messages) {
      consider(msg.key?.remoteJid);
      consider(msg.key?.participant);
    }
    for (const chat of chats) consider(chat.id);
    if (unknown.size === 0) return;
    try {
      const found = await store.getPNsForLIDs([...unknown]);
      if (found) this.identity.learnAll(found);
    } catch (error) {
      this.logger.debug({ err: messageOf(error) }, 'LID lookup failed');
    }
  }

  private mergeContacts(list: Partial<BaileysContact>[]): Contact[] {
    const out: Contact[] = [];
    for (const c of list) {
      const merged = this.contacts.merge(c);
      if (merged) out.push(merged);
    }
    return out;
  }

  private pushNameContacts(messages: WAMessage[]): Contact[] {
    const out: Contact[] = [];
    for (const msg of messages) {
      if (msg.key?.fromMe || !msg.pushName) continue;
      const remote = msg.key?.remoteJid;
      const sender = remote && isUserJid(normalizeJid(remote)) ? remote : msg.key?.participant;
      const alt = remote && isUserJid(normalizeJid(remote)) ? msg.key?.remoteJidAlt : msg.key?.participantAlt;
      if (!sender || !isUserJid(normalizeJid(sender))) continue;
      const merged = this.contacts.merge({ id: sender, lid: isLidJid(alt) ? alt ?? undefined : undefined, notify: msg.pushName });
      if (merged) out.push(merged);
    }
    return out;
  }

  private mappingContext(): MappingContext {
    return {
      identity: this.identity,
      accountId: this.current.account?.id ?? this.accountFromCreds(),
      accountName: this.current.account?.name ?? null,
      now: this.now,
      nameFor: (jid) => this.contacts.nameFor(jid),
    };
  }

  private accountFromCreds(): string | null {
    const me = this.auth?.state.creds.me;
    return me?.id ? this.identity.canonical(me.id) : null;
  }

  private emitMessages(source: 'live' | 'history', messages: WAMessage[]): void {
    const ctx = this.mappingContext();
    const items: TransportMessage[] = [];
    for (const msg of messages) {
      const mapped = mapWAMessage(msg, ctx);
      if (!mapped) continue;
      this.remember(mapped.message, msg);
      items.push(mapped);
    }
    if (items.length) this.emit({ type: 'messages', source, items });
  }

  private emitChats(list: BaileysChat[]): void {
    const chats = list
      .map((c) => mapChat(c, this.identity, (jid) => this.contacts.nameFor(jid)))
      .filter((c): c is Chat => !!c);
    if (chats.length) this.emit({ type: 'chats', chats });
  }

  private emitContacts(list: Contact[]): void {
    if (!list.length) return;
    const byId = new Map(list.map((c) => [c.id, c]));
    this.emit({ type: 'contacts', contacts: [...byId.values()] });
  }

  private emit(event: TransportEvent): void {
    for (const listener of this.listeners) {
      try {
        listener(event);
      } catch (error) {
        this.logger.error({ err: messageOf(error) }, 'transport listener threw');
      }
    }
  }

  // -- sending ------------------------------------------------------------------

  private requireConnected(): BaileysSocket {
    if (this.current.state !== 'connected' || !this.socket) {
      const code = this.current.state === 'logged_out' || this.current.state === 'awaiting_pairing' ? 'not_paired' : 'not_connected';
      throw new TransportError(code, 'WhatsApp is ' + this.current.state);
    }
    return this.socket;
  }

  private async send(sock: BaileysSocket, jid: string, content: AnyMessageContent, quoted: WAMessage | undefined): Promise<TransportMessage> {
    let sent: WAMessage | undefined;
    try {
      sent = await sock.sendMessage(jid, content, quoted ? { quoted } : undefined);
    } catch (error) {
      throw toTransportError(error, 'send');
    }
    if (!sent) throw new TransportError('internal', 'Baileys did not return the sent message');
    const mapped = mapWAMessage(sent, this.mappingContext());
    if (!mapped) throw new TransportError('internal', 'Sent message could not be mapped');
    if (!mapped.message.status) mapped.message.status = 'pending';
    this.remember(mapped.message, sent);
    return mapped;
  }

  private remember(message: Message, wa: WAMessage): void {
    const key = refKey(message.chatId, message.id);
    this.recent.delete(key);
    this.recent.set(key, wa);
    if (this.recent.size > RECENT_MESSAGE_CAP) {
      const oldest = this.recent.keys().next().value;
      if (oldest !== undefined) this.recent.delete(oldest);
    }
  }

  private async lookup(ref: MessageRef): Promise<WAMessage | null> {
    const chatId = this.identity.canonical(ref.chatId);
    const cached = this.recent.get(refKey(chatId, ref.messageId)) ?? this.recent.get(refKey(ref.chatId, ref.messageId));
    if (cached) return cached;
    if (!this.options.loadMessage) return null;
    try {
      const raw = await this.options.loadMessage({ chatId, messageId: ref.messageId });
      return raw ? deserializeWAMessage(raw) : null;
    } catch (error) {
      this.logger.debug({ err: messageOf(error) }, 'loadMessage failed');
      return null;
    }
  }

  /** The message a reply quotes. Falls back to a key-only stub so WhatsApp still threads the reply. */
  private async quotedFor(ref: MessageRef): Promise<WAMessage> {
    const found = await this.lookup(ref);
    if (found) return found;
    const remoteJid = resolveChatJid(ref.chatId);
    return {
      key: { remoteJid, id: ref.messageId, fromMe: false },
      message: { conversation: '' },
    };
  }

  private async getStoredMessage(key: WAMessageKey): Promise<WAMessageContent | undefined> {
    if (!key.remoteJid || !key.id) return undefined;
    const found = await this.lookup({ chatId: key.remoteJid, messageId: key.id });
    if (!found?.message) return undefined;
    if (!!found.key.fromMe !== !!key.fromMe) return undefined;
    return found.message;
  }

  // -- state --------------------------------------------------------------------

  private transition(
    state: ConnectionState,
    fields: { pairing?: PairingChallenge | null; lastError?: string | null; account?: ConnectionStatus['account'] } = {},
  ): void {
    const prev = this.current;
    const next: ConnectionStatus = {
      state,
      transport: this.kind,
      account: state === 'connected' ? (fields.account !== undefined ? fields.account : prev.account) : null,
      pairing: state === 'awaiting_pairing' ? (fields.pairing !== undefined ? fields.pairing : prev.pairing) : null,
      lastError: fields.lastError !== undefined ? fields.lastError : prev.lastError,
      since: state === prev.state ? prev.since : this.now().toISOString(),
    };
    if (JSON.stringify(next) === JSON.stringify(prev)) return;
    this.current = next;
    for (const wake of [...this.stateWaiters]) wake();
    this.emit({ type: 'connection', status: this.status() });
  }

  private waitForState(states: ConnectionState[], timeoutMs: number): Promise<void> {
    if (states.includes(this.current.state)) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const done = () => {
        clearTimeout(timer);
        this.stateWaiters.delete(check);
      };
      const check = () => {
        if (states.includes(this.current.state)) {
          done();
          resolve();
        }
      };
      const timer = setTimeout(() => {
        done();
        reject(new TransportError('not_connected', 'Timed out waiting for WhatsApp (state: ' + this.current.state + ')'));
      }, timeoutMs);
      this.stateWaiters.add(check);
    });
  }
}
