import { describe, expect, it } from 'vitest';
import { WAMessageStatus, WAMessageStubType, proto, type WAMessage } from 'baileys';
import {
  ContactBook,
  JidIdentityMap,
  chatKindOf,
  deserializeWAMessage,
  mapChat,
  mapChatUpdate,
  mapDeliveryStatus,
  mapMessageUpdate,
  mapWAMessage,
  outgoingMediaContent,
  resolveChatJid,
  serializeWAMessage,
  toTransportError,
  type MappingContext,
} from '../src/transport/baileys.js';
import { Message as MessageSchema } from '../src/contract/models.js';
import { TransportError } from '../src/transport/types.js';

const NOW = new Date('2026-12-18T12:00:00.000Z');
const PN = '15550001111@s.whatsapp.net';
const LID = '987654321012345@lid';
const ME = '15559990000@s.whatsapp.net';
const GROUP = '120363000000000001@g.us';
const TS = 1_766_000_000;
const TS_ISO = new Date(TS * 1000).toISOString();

function ctx(identity = new JidIdentityMap()): MappingContext {
  return { identity, accountId: ME, accountName: 'Me', now: () => NOW };
}

function wa(partial: Partial<WAMessage> & { message?: WAMessage['message'] }): WAMessage {
  return {
    key: { remoteJid: PN, fromMe: false, id: 'MSG1' },
    messageTimestamp: TS,
    pushName: 'Alice',
    ...partial,
  } as WAMessage;
}

function mapped(msg: WAMessage, c = ctx()) {
  const out = mapWAMessage(msg, c);
  expect(out).not.toBeNull();
  expect(() => MessageSchema.parse(out!.message)).not.toThrow();
  return out!;
}

describe('JidIdentityMap', () => {
  it('pairs LIDs with phone JIDs, strips devices, and prefers the phone JID', () => {
    const identity = new JidIdentityMap();
    expect(identity.canonical(LID)).toBe(LID);
    expect(identity.learn('987654321012345:7@lid', '15550001111:2@s.whatsapp.net')).toBe(true);
    expect(identity.learn(LID, PN)).toBe(false);
    expect(identity.canonical(LID)).toBe(PN);
    expect(identity.canonical('15550001111:3@s.whatsapp.net')).toBe(PN);
    expect(identity.phoneFor(LID)).toBe(PN);
    expect(identity.lidFor(PN)).toBe(LID);
    expect(identity.canonical(GROUP)).toBe(GROUP);
  });

  it('ignores pairs that are not one LID and one phone JID', () => {
    const identity = new JidIdentityMap();
    expect(identity.learn(PN, ME)).toBe(false);
    expect(identity.learn(GROUP, LID)).toBe(false);
    expect(identity.learn(undefined, LID)).toBe(false);
    expect(identity.size).toBe(0);
  });

  it('classifies chat kinds', () => {
    expect(chatKindOf(PN)).toBe('direct');
    expect(chatKindOf(LID)).toBe('direct');
    expect(chatKindOf(GROUP)).toBe('group');
    expect(chatKindOf('status@broadcast')).toBe('broadcast');
    expect(chatKindOf('1203630@newsletter')).toBe('newsletter');
  });
});

describe('mapWAMessage', () => {
  it('maps a LID-addressed text message to the phone JID chat and keeps raw JSON', () => {
    const identity = new JidIdentityMap();
    const out = mapped(
      wa({ key: { remoteJid: LID, remoteJidAlt: PN, fromMe: false, id: 'T1' }, message: { conversation: 'hello' } }),
      ctx(identity),
    );
    expect(out.message).toEqual({
      id: 'T1',
      chatId: PN,
      senderId: PN,
      senderName: 'Alice',
      fromMe: false,
      timestamp: TS_ISO,
      kind: 'text',
      text: 'hello',
      media: null,
      quotedMessageId: null,
      status: null,
      editedAt: null,
      deleted: false,
    });
    expect(identity.phoneFor(LID)).toBe(PN);
    expect(JSON.parse(out.raw!).key.remoteJid).toBe(LID);
  });

  it('maps replies, own messages and delivery status', () => {
    const out = mapped(
      wa({
        key: { remoteJid: PN, fromMe: true, id: 'T2' },
        status: WAMessageStatus.DELIVERY_ACK,
        message: { extendedTextMessage: { text: 're', contextInfo: { stanzaId: 'ORIG' } } },
      }),
    );
    expect(out.message).toMatchObject({ fromMe: true, senderId: ME, senderName: 'Me', quotedMessageId: 'ORIG', status: 'delivered' });
  });

  it('resolves group senders through LID mappings', () => {
    const identity = new JidIdentityMap();
    identity.learn(LID, PN);
    const out = mapped(
      wa({ key: { remoteJid: GROUP, participant: LID, fromMe: false, id: 'G1' }, message: { conversation: 'hi all' } }),
      ctx(identity),
    );
    expect(out.message).toMatchObject({ chatId: GROUP, senderId: PN });
  });

  it('maps media kinds with media info', () => {
    const sha = new Uint8Array([0xab, 0xcd]);
    const image = mapped(
      wa({
        message: {
          imageMessage: {
            mimetype: 'image/png',
            caption: 'look',
            fileSha256: sha,
            fileLength: { low: 2048, high: 0, unsigned: true, toNumber: () => 2048 } as never,
            width: 640,
            height: 480,
            mediaKey: new Uint8Array([1]),
            directPath: '/v/t62/abc',
          },
        },
      }),
    );
    expect(image.message.kind).toBe('image');
    expect(image.message.text).toBe('look');
    expect(image.message.media).toEqual({
      kind: 'image',
      mimeType: 'image/png',
      fileName: null,
      sizeBytes: 2048,
      sha256: 'abcd',
      durationSeconds: null,
      width: 640,
      height: 480,
      downloadable: true,
    });

    const voice = mapped(wa({ message: { audioMessage: { mimetype: 'audio/ogg; codecs=opus', ptt: true, seconds: 7 } } }));
    expect(voice.message.kind).toBe('voice');
    expect(voice.message.media).toMatchObject({ kind: 'voice', durationSeconds: 7, downloadable: false });

    const audio = mapped(wa({ message: { audioMessage: { mimetype: 'audio/mpeg' } } }));
    expect(audio.message.kind).toBe('audio');

    const video = mapped(wa({ message: { videoMessage: { caption: 'clip', seconds: 3 } } }));
    expect(video.message).toMatchObject({ kind: 'video', text: 'clip', media: { mimeType: 'video/mp4', durationSeconds: 3 } });

    const doc = mapped(wa({ message: { documentMessage: { mimetype: 'application/pdf', fileName: 'a.pdf', caption: 'doc' } } }));
    expect(doc.message).toMatchObject({ kind: 'document', text: 'doc', media: { fileName: 'a.pdf', mimeType: 'application/pdf' } });

    const sticker = mapped(wa({ message: { stickerMessage: { mimetype: 'image/webp' } } }));
    expect(sticker.message).toMatchObject({ kind: 'sticker', text: null, media: { kind: 'sticker' } });
  });

  it('unwraps ephemeral and view-once envelopes', () => {
    const out = mapped(wa({ message: { ephemeralMessage: { message: { viewOnceMessageV2: { message: { imageMessage: { caption: 'once' } } } } } } }));
    expect(out.message).toMatchObject({ kind: 'image', text: 'once' });
  });

  it('maps location, contact, reaction and poll', () => {
    expect(
      mapped(wa({ message: { locationMessage: { degreesLatitude: 40.7, degreesLongitude: -74, name: 'Office' } } })).message,
    ).toMatchObject({ kind: 'location', text: 'Office (40.7,-74)' });
    expect(mapped(wa({ message: { contactMessage: { displayName: 'Bob', vcard: 'BEGIN:VCARD' } } })).message).toMatchObject({
      kind: 'contact',
      text: 'Bob',
    });
    expect(
      mapped(wa({ message: { reactionMessage: { text: '👍', key: { remoteJid: PN, id: 'TARGET' } } } })).message,
    ).toMatchObject({ kind: 'reaction', text: '👍', quotedMessageId: 'TARGET' });
    expect(
      mapped(wa({ message: { pollCreationMessageV3: { name: 'Lunch?', options: [{ optionName: 'Yes' }, { optionName: 'No' }] } } }))
        .message,
    ).toMatchObject({ kind: 'poll', text: 'Lunch?\n- Yes\n- No' });
  });

  it('maps stubs: revoked, system and undecryptable', () => {
    expect(mapped(wa({ messageStubType: WAMessageStubType.REVOKE })).message).toMatchObject({ deleted: true, text: null });
    expect(
      mapped(wa({ key: { remoteJid: GROUP, id: 'S1', fromMe: false }, messageStubType: WAMessageStubType.GROUP_CREATE, messageStubParameters: ['Team'] }))
        .message,
    ).toMatchObject({ kind: 'system', text: 'GROUP_CREATE: Team' });
    expect(mapped(wa({ messageStubType: WAMessageStubType.CIPHERTEXT })).message).toMatchObject({ kind: 'unknown', text: null });
  });

  it('drops protocol traffic and empty envelopes', () => {
    expect(mapWAMessage(wa({ message: { protocolMessage: { type: 0, key: { id: 'X' } } } }), ctx())).toBeNull();
    expect(mapWAMessage(wa({ message: { senderKeyDistributionMessage: { groupId: GROUP } } }), ctx())).toBeNull();
    expect(mapWAMessage(wa({ message: undefined }), ctx())).toBeNull();
    expect(mapWAMessage(wa({ key: { remoteJid: PN } } as Partial<WAMessage>), ctx())).toBeNull();
  });

  it('falls back to now when the timestamp is missing', () => {
    expect(mapped(wa({ messageTimestamp: undefined, message: { conversation: 'x' } })).message.timestamp).toBe(NOW.toISOString());
  });
});

describe('raw payload serialisation', () => {
  it('round-trips bytes and Longs from decoded protobuf messages', () => {
    const encoded = proto.WebMessageInfo.encode({
      key: { remoteJid: PN, fromMe: false, id: 'R1' },
      messageTimestamp: TS,
      status: WAMessageStatus.READ,
      message: { imageMessage: { mediaKey: new Uint8Array([1, 2, 3]), directPath: '/v/x', fileLength: 99 } },
    }).finish();
    const decoded = proto.WebMessageInfo.decode(encoded) as unknown as WAMessage;
    const cyclic = decoded as unknown as { self?: unknown; fn?: unknown };
    cyclic.self = decoded;
    cyclic.fn = () => 1;
    const raw = serializeWAMessage(decoded);
    const parsed = JSON.parse(raw);
    expect(parsed.messageTimestamp).toBe(TS);
    expect(parsed.status).toBe(WAMessageStatus.READ);
    expect(parsed.self).toBeUndefined();
    expect(parsed.fn).toBeUndefined();
    const revived = deserializeWAMessage(raw);
    expect(Buffer.isBuffer(revived.message?.imageMessage?.mediaKey)).toBe(true);
    expect([...(revived.message!.imageMessage!.mediaKey as Uint8Array)]).toEqual([1, 2, 3]);
    expect(revived.message?.imageMessage?.fileLength).toBe(99);
  });

  it('rejects payloads that are not messages', () => {
    expect(() => deserializeWAMessage('{"foo":1}')).toThrow();
  });
});

describe('updates, chats and contacts', () => {
  it('maps delivery receipts, edits and revokes', () => {
    const identity = new JidIdentityMap();
    identity.learn(LID, PN);
    const c = { identity, now: () => NOW };
    expect(mapMessageUpdate({ key: { remoteJid: LID, id: 'A', fromMe: true }, update: { status: WAMessageStatus.READ } }, c)).toEqual({
      type: 'message_update',
      ref: { chatId: PN, messageId: 'A' },
      patch: { status: 'read' },
    });
    expect(
      mapMessageUpdate(
        { key: { remoteJid: PN, id: 'B' }, update: { message: { editedMessage: { message: { conversation: 'fixed' } } }, messageTimestamp: TS } },
        c,
      )?.patch,
    ).toEqual({ text: 'fixed', editedAt: TS_ISO });
    expect(
      mapMessageUpdate({ key: { remoteJid: PN, id: 'C' }, update: { message: null, messageStubType: WAMessageStubType.REVOKE } }, c)?.patch,
    ).toEqual({ deleted: true, text: null });
    expect(mapMessageUpdate({ key: { remoteJid: PN, id: 'D' }, update: { starred: true } }, c)).toBeNull();
  });

  it('maps conversations to chats', () => {
    const identity = new JidIdentityMap();
    const chat = mapChat(
      {
        id: LID,
        pnJid: PN,
        name: 'Alice',
        unreadCount: 3,
        conversationTimestamp: TS,
        archived: true,
        pinned: 1_700_000_000,
        muteEndTime: TS * 1000,
      },
      identity,
    );
    expect(chat).toEqual({
      id: PN,
      kind: 'direct',
      name: 'Alice',
      unreadCount: 3,
      lastMessageAt: TS_ISO,
      archived: true,
      pinned: true,
      mutedUntil: TS_ISO,
    });
    expect(mapChat({ id: GROUP, muteEndTime: -1, unreadCount: -1 }, identity)).toMatchObject({
      kind: 'group',
      mutedUntil: '9999-12-31T23:59:59.000Z',
      unreadCount: 0,
      lastMessageAt: null,
      name: null,
    });
    expect(mapChatUpdate({ id: GROUP, unreadCount: 0, muteEndTime: null }, identity)).toEqual({
      type: 'chat_update',
      chatId: GROUP,
      patch: { unreadCount: 0, mutedUntil: null },
    });
    expect(mapChatUpdate({ id: GROUP }, identity)).toBeNull();
  });

  it('merges contacts by LID and phone JID', () => {
    const identity = new JidIdentityMap();
    const book = new ContactBook(identity);
    expect(book.merge({ id: LID, notify: 'Ali' })).toEqual({
      id: LID,
      phoneJid: null,
      lid: LID,
      name: null,
      pushName: 'Ali',
      isBusiness: false,
    });
    expect(book.merge({ id: LID, notify: 'Ali' })).toBeNull();
    identity.learn(LID, PN);
    expect(book.refresh([LID])).toEqual([{ id: PN, phoneJid: PN, lid: LID, name: null, pushName: 'Ali', isBusiness: false }]);
    expect(book.merge({ id: PN, name: 'Alice Smith', verifiedName: 'Alice Co' })).toMatchObject({ id: PN, name: 'Alice Smith', isBusiness: true });
    expect(book.nameFor(LID)).toBe('Alice Smith');
    expect(book.merge({ id: GROUP, name: 'not a person' })).toBeNull();
  });

  it('learns pairs from Baileys contacts carrying both ids', () => {
    const identity = new JidIdentityMap();
    const book = new ContactBook(identity);
    expect(book.merge({ id: LID, phoneNumber: PN, name: 'Alice' })).toMatchObject({ id: PN, phoneJid: PN, lid: LID });
    expect(identity.canonical(LID)).toBe(PN);
  });
});

describe('outbound helpers and errors', () => {
  it('converts outgoing media to Baileys content', () => {
    const data = new Uint8Array([1, 2, 3]);
    const image = outgoingMediaContent({ kind: 'image', mimeType: 'image/png', fileName: null, data }, 'cap') as Record<string, unknown>;
    expect(Buffer.isBuffer(image.image)).toBe(true);
    expect(image).toMatchObject({ mimetype: 'image/png', caption: 'cap' });
    expect(outgoingMediaContent({ kind: 'voice', mimeType: 'audio/ogg; codecs=opus', fileName: null, data }, null)).toMatchObject({ ptt: true });
    expect(outgoingMediaContent({ kind: 'audio', mimeType: 'audio/mpeg', fileName: null, data }, null)).toMatchObject({ ptt: false });
    expect(outgoingMediaContent({ kind: 'document', mimeType: 'application/pdf', fileName: 'r.pdf', data }, null)).toMatchObject({
      fileName: 'r.pdf',
      mimetype: 'application/pdf',
    });
    expect(outgoingMediaContent({ kind: 'video', mimeType: 'video/mp4', fileName: null, data }, null)).toHaveProperty('video');
    expect(outgoingMediaContent({ kind: 'sticker', mimeType: 'image/webp', fileName: null, data }, null)).toHaveProperty('sticker');
    expect(() => outgoingMediaContent({ kind: 'sticker', mimeType: 'image/webp', fileName: null, data }, 'no')).toThrow(TransportError);
  });

  it('resolves chat ids', () => {
    expect(resolveChatJid('+15550001111')).toBe(PN);
    expect(resolveChatJid(GROUP)).toBe(GROUP);
    expect(() => resolveChatJid('alice')).toThrow(TransportError);
  });

  it('maps Baileys errors to transport error codes', () => {
    const boom = (statusCode: number, message = 'boom') => Object.assign(new Error(message), { output: { statusCode } });
    expect(toTransportError(boom(428, 'Connection Closed')).code).toBe('not_connected');
    expect(toTransportError(boom(401)).code).toBe('not_paired');
    expect(toTransportError(boom(429)).code).toBe('rate_limited');
    expect(toTransportError(new Error('rate-overlimit')).code).toBe('rate_limited');
    expect(toTransportError(boom(410), 'download').code).toBe('media_unavailable');
    expect(toTransportError(boom(404)).code).toBe('not_found');
    expect(toTransportError(new Error('weird')).code).toBe('internal');
    const existing = new TransportError('unsupported', 'x');
    expect(toTransportError(existing)).toBe(existing);
  });

  it('maps delivery status codes', () => {
    expect([0, 1, 2, 3, 4, 5, 9].map((s) => mapDeliveryStatus(s))).toEqual(['failed', 'pending', 'sent', 'delivered', 'read', 'played', null]);
  });
});
