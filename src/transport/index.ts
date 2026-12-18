import type { Config } from '../config.js';
import { BaileysTransport } from './baileys.js';
import { FakeWhatsAppTransport } from './fake.js';
import type { WhatsAppTransport } from './types.js';

export function createTransport(config: Config): WhatsAppTransport {
  switch (config.transport) {
    case 'fake':
      return new FakeWhatsAppTransport({ paired: true });
    case 'baileys':
      return new BaileysTransport({ dataDir: config.dataDir });
  }
}

export { BaileysTransport, type BaileysTransportOptions } from './baileys.js';
export { FakeWhatsAppTransport } from './fake.js';
export * from './types.js';
