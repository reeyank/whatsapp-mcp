import { randomUUID } from 'node:crypto';
import type { Chat, ConnectionState, ConnectionStatus, Message, PairingChallenge } from '../contract/models.js';
import {
  TransportError,
  type DownloadMediaInput,
  type DownloadedMedia,
  type SendMediaInput,
  type SendTextInput,
  type TransportEvent,
  type TransportListener,
  type TransportMessage,
  type WhatsAppTransport,
} from './types.js';

export interface FakeTransportOptions {
  /** Start already paired so `connect()` goes straight to `connected`. */
  paired?: boolean;
  accountId?: string;
  accountName?: string;
  now?: () => Date;
}

/**
 * In-memory WhatsApp stand-in. Never touches the network. Tests drive it with
 * `completePairing()`, `receive()` and inspect `sent`.
 */
export class FakeWhatsAppTransport implements WhatsAppTransport {
  readonly kind = 'fake';
  readonly sent: TransportMessage[] = [];

  private readonly listeners = new Set<TransportListener>();
  private readonly media = new Map<string, DownloadedMedia>();
  private readonly now: () => Date;
  private readonly accountId: string;
  private readonly accountName: string;
  private paired: boolean;
  private current: ConnectionStatus;

  constructor(options: FakeTransportOptions = {}) {
    this.now = options.now ?? (() => new Date());
    this.paired = options.paired ?? false;
    this.accountId = options.accountId ?? '10000000000@s.whatsapp.net';
    this.accountName = options.accountName ?? 'Fake Account';
    this.current = this.snapshot('disconnected');
  }

  status(): ConnectionStatus {
    return structuredClone(this.current);
  }

  async connect(): Promise<void> {
    if (this.current.state === 'connected') return;
    this.transition('connecting');
    if (this.paired) {
      this.transition('connected');
      return;
    }
    this.transition('awaiting_pairing', {
      method: 'qr',
      qr: `FAKE-QR-${randomUUID()}`,
      expiresAt: new Date(this.now().getTime() + 60_000).toISOString(),
    });
  }

  async requestPairingCode(phoneNumber: string): Promise<string> {
    if (this.paired) throw new TransportError('already_paired', 'Account is already linked');
    if (!/^\d{6,15}$/.test(phoneNumber)) throw new TransportError('unsupported', 'phoneNumber must be 6-15 digits');
    if (this.current.state !== 'awaiting_pairing') await this.connect();
    const code = 'FAKE1234';
    this.transition('awaiting_pairing', {
      method: 'phone_code',
      code,
      expiresAt: new Date(this.now().getTime() + 180_000).toISOString(),
    });
    return code;
  }

  /** Simulate the user scanning the QR / entering the code on their phone. */
  completePairing(): void {
    if (this.current.state !== 'awaiting_pairing') {
      throw new TransportError('not_connected', 'No pairing in progress');
    }
    this.paired = true;
    this.transition('connected');
  }

  async disconnect(): Promise<void> {
    this.transition('disconnected');
  }

  async logout(): Promise<void> {
    this.paired = false;
    this.transition('logged_out');
  }

  async sendText(input: SendTextInput): Promise<TransportMessage> {
    this.assertConnected();
    return this.recordOutgoing({
      kind: 'text',
      chatId: input.chatId,
      text: input.text,
      media: null,
      quotedMessageId: input.replyTo?.messageId ?? null,
    });
  }

  async sendMedia(input: SendMediaInput): Promise<TransportMessage> {
    this.assertConnected();
    const sent = this.recordOutgoing({
      kind: input.media.kind,
      chatId: input.chatId,
      text: input.caption,
      quotedMessageId: input.replyTo?.messageId ?? null,
      media: {
        kind: input.media.kind,
        mimeType: input.media.mimeType,
        fileName: input.media.fileName,
        sizeBytes: input.media.data.byteLength,
        sha256: null,
        durationSeconds: null,
        width: null,
        height: null,
        downloadable: true,
      },
    });
    this.media.set(mediaKey(sent.message), {
      mimeType: input.media.mimeType,
      fileName: input.media.fileName,
      data: input.media.data,
    });
    return sent;
  }

  async downloadMedia(input: DownloadMediaInput): Promise<DownloadedMedia> {
    const found = this.media.get(mediaKey(input.message));
    if (!found) throw new TransportError('media_unavailable', 'No media stored for this message');
    return found;
  }

  subscribe(listener: TransportListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Inject inbound traffic as if it arrived from WhatsApp. */
  receive(messages: Message[], options: { source?: 'live' | 'history'; media?: DownloadedMedia[] } = {}): void {
    messages.forEach((message, index) => {
      const media = options.media?.[index];
      if (media) this.media.set(mediaKey(message), media);
    });
    this.emit({
      type: 'messages',
      source: options.source ?? 'live',
      items: messages.map((message) => ({ message, raw: null })),
    });
  }

  upsertChats(chats: Chat[]): void {
    this.emit({ type: 'chats', chats });
  }

  private recordOutgoing(fields: Pick<Message, 'kind' | 'chatId' | 'text' | 'media' | 'quotedMessageId'>): TransportMessage {
    const message: Message = {
      ...fields,
      id: `FAKE${randomUUID().replaceAll('-', '').slice(0, 16).toUpperCase()}`,
      senderId: this.accountId,
      senderName: this.accountName,
      fromMe: true,
      timestamp: this.now().toISOString(),
      status: 'sent',
      editedAt: null,
      deleted: false,
    };
    const item: TransportMessage = { message, raw: null };
    this.sent.push(item);
    this.emit({ type: 'messages', source: 'live', items: [item] });
    return item;
  }

  private assertConnected(): void {
    if (this.current.state !== 'connected') {
      throw new TransportError('not_connected', `Transport is ${this.current.state}`);
    }
  }

  private transition(state: ConnectionState, pairing: PairingChallenge | null = null): void {
    this.current = this.snapshot(state, pairing);
    this.emit({ type: 'connection', status: this.status() });
  }

  private snapshot(state: ConnectionState, pairing: PairingChallenge | null = null): ConnectionStatus {
    return {
      state,
      transport: this.kind,
      account: state === 'connected' ? { id: this.accountId, name: this.accountName } : null,
      pairing,
      lastError: null,
      since: this.now().toISOString(),
    };
  }

  private emit(event: TransportEvent): void {
    for (const listener of this.listeners) listener(event);
  }
}

function mediaKey(message: Pick<Message, 'chatId' | 'id'>): string {
  return `${message.chatId}\u0000${message.id}`;
}
