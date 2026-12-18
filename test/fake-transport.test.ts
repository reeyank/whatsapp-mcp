import { describe, expect, it } from 'vitest';
import { ConnectionStatus, Message } from '../src/contract/models.js';
import { FakeWhatsAppTransport } from '../src/transport/fake.js';
import { TransportError, type TransportEvent } from '../src/transport/types.js';

const incoming: Message = {
  id: 'MSG1',
  chatId: '15550001111@s.whatsapp.net',
  senderId: '15550001111@s.whatsapp.net',
  senderName: 'Test Sender',
  fromMe: false,
  timestamp: '2026-01-01T00:00:00.000Z',
  kind: 'image',
  text: 'caption',
  media: {
    kind: 'image',
    mimeType: 'image/png',
    fileName: null,
    sizeBytes: 3,
    sha256: null,
    durationSeconds: null,
    width: null,
    height: null,
    downloadable: true,
  },
  quotedMessageId: null,
  status: null,
  editedAt: null,
  deleted: false,
};

describe('FakeWhatsAppTransport', () => {
  it('walks the QR pairing flow and emits contract-valid statuses', async () => {
    const transport = new FakeWhatsAppTransport();
    const events: TransportEvent[] = [];
    transport.subscribe((event) => events.push(event));

    await transport.connect();
    const waiting = transport.status();
    expect(waiting.state).toBe('awaiting_pairing');
    expect(waiting.pairing?.method).toBe('qr');

    transport.completePairing();
    const connected = transport.status();
    expect(connected.state).toBe('connected');
    expect(connected.account?.id).toMatch(/@s\.whatsapp\.net$/);

    const states = events.flatMap((e) => (e.type === 'connection' ? [e.status.state] : []));
    expect(states).toEqual(['connecting', 'awaiting_pairing', 'connected']);
    for (const e of events) if (e.type === 'connection') ConnectionStatus.parse(e.status);
  });

  it('supports phone-code pairing', async () => {
    const transport = new FakeWhatsAppTransport();
    const code = await transport.requestPairingCode('15550001111');
    expect(code).toHaveLength(8);
    expect(transport.status().pairing).toMatchObject({ method: 'phone_code', code });
  });

  it('refuses to send while not connected', async () => {
    const transport = new FakeWhatsAppTransport();
    await expect(transport.sendText({ chatId: 'x@s.whatsapp.net', text: 'hi', replyTo: null })).rejects.toBeInstanceOf(
      TransportError,
    );
    expect(transport.sent).toHaveLength(0);
  });

  it('records sent text and media, emits them, and serves media back', async () => {
    const transport = new FakeWhatsAppTransport({ paired: true });
    await transport.connect();
    const events: TransportEvent[] = [];
    transport.subscribe((event) => events.push(event));

    const text = await transport.sendText({
      chatId: '15550001111@s.whatsapp.net',
      text: 'hello',
      replyTo: { chatId: '15550001111@s.whatsapp.net', messageId: 'MSG0' },
    });
    expect(Message.parse(text.message)).toMatchObject({ fromMe: true, text: 'hello', quotedMessageId: 'MSG0', kind: 'text' });

    const bytes = new Uint8Array([1, 2, 3]);
    const media = await transport.sendMedia({
      chatId: '15550001111@s.whatsapp.net',
      media: { kind: 'document', mimeType: 'application/pdf', fileName: 'a.pdf', data: bytes },
      caption: null,
      replyTo: null,
    });
    expect(Message.parse(media.message).media?.sizeBytes).toBe(3);
    expect((await transport.downloadMedia({ message: media.message, raw: null })).data).toEqual(bytes);

    expect(transport.sent).toHaveLength(2);
    expect(events.filter((e) => e.type === 'messages')).toHaveLength(2);
  });

  it('injects inbound messages with downloadable media', async () => {
    const transport = new FakeWhatsAppTransport({ paired: true });
    const events: TransportEvent[] = [];
    transport.subscribe((event) => events.push(event));
    transport.receive([incoming], { media: [{ mimeType: 'image/png', fileName: null, data: new Uint8Array([9, 9, 9]) }] });

    expect(events).toEqual([{ type: 'messages', source: 'live', items: [{ message: incoming, raw: null }] }]);
    expect((await transport.downloadMedia({ message: incoming, raw: null })).data).toEqual(new Uint8Array([9, 9, 9]));
  });
});
