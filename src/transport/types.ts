import type { Chat, ConnectionStatus, Contact, MediaKind, Message, MessageRef } from '../contract/models.js';

/**
 * A message as observed by a transport. `raw` is an adapter-specific,
 * JSON-serialised payload (for Baileys: the WAMessage proto as JSON) that the
 * store persists so media can be downloaded or messages re-decoded later.
 * It never leaves the server through MCP.
 */
export interface TransportMessage {
  message: Message;
  raw: string | null;
}

export type TransportEvent =
  | { type: 'connection'; status: ConnectionStatus }
  | { type: 'messages'; source: 'live' | 'history'; items: TransportMessage[] }
  | {
      type: 'message_update';
      ref: MessageRef;
      patch: Partial<Pick<Message, 'status' | 'text' | 'editedAt' | 'deleted'>>;
    }
  | { type: 'chats'; chats: Chat[] }
  | { type: 'chat_update'; chatId: string; patch: Partial<Omit<Chat, 'id'>> }
  | { type: 'contacts'; contacts: Contact[] };

export type TransportListener = (event: TransportEvent) => void;

export interface OutgoingMedia {
  kind: MediaKind;
  mimeType: string;
  fileName: string | null;
  data: Uint8Array;
}

export interface SendTextInput {
  chatId: string;
  text: string;
  replyTo: MessageRef | null;
}

export interface SendMediaInput {
  chatId: string;
  media: OutgoingMedia;
  caption: string | null;
  replyTo: MessageRef | null;
}

export interface DownloadMediaInput {
  message: Message;
  raw: string | null;
}

export interface DownloadedMedia {
  mimeType: string;
  fileName: string | null;
  data: Uint8Array;
}

/**
 * The only seam between the server and WhatsApp. Baileys implements it in
 * production; FakeWhatsAppTransport implements it for tests and local dev.
 *
 * Adapters own the socket and session credentials (under the data dir) and
 * translate wire events into the contract models. They do not persist
 * messages: the store subscribes to events and owns history and search.
 */
export interface WhatsAppTransport {
  readonly kind: string;

  /** Current connection snapshot. Cheap and synchronous. */
  status(): ConnectionStatus;

  /**
   * Open the socket using stored credentials. Without credentials the adapter
   * moves to `awaiting_pairing` and publishes a QR challenge via a
   * `connection` event. Resolves once the attempt has started.
   */
  connect(): Promise<void>;

  /**
   * Switch an unpaired connection to phone-number pairing and return the
   * 8-character code. `phoneNumber` is digits only with country code.
   */
  requestPairingCode(phoneNumber: string): Promise<string>;

  /** Close the socket but keep credentials. */
  disconnect(): Promise<void>;

  /** Unlink this device from the account and delete stored credentials. */
  logout(): Promise<void>;

  sendText(input: SendTextInput): Promise<TransportMessage>;
  sendMedia(input: SendMediaInput): Promise<TransportMessage>;
  downloadMedia(input: DownloadMediaInput): Promise<DownloadedMedia>;

  /** Register a listener; returns an unsubscribe function. */
  subscribe(listener: TransportListener): () => void;
}

export class TransportError extends Error {
  constructor(
    readonly code:
      | 'not_connected'
      | 'not_paired'
      | 'already_paired'
      | 'not_found'
      | 'media_unavailable'
      | 'rate_limited'
      | 'unsupported'
      | 'internal',
    message: string,
  ) {
    super(message);
    this.name = 'TransportError';
  }
}
