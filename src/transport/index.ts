import type { Config } from '../config.js';
import { FakeWhatsAppTransport } from './fake.js';
import type { WhatsAppTransport } from './types.js';

export function createTransport(config: Config): WhatsAppTransport {
  switch (config.transport) {
    case 'fake':
      return new FakeWhatsAppTransport({ paired: true });
    case 'baileys':
      throw new Error('The baileys transport is not implemented yet (Wave 2). Set WHATSAPP_MCP_TRANSPORT=fake.');
  }
}

export { FakeWhatsAppTransport } from './fake.js';
export * from './types.js';
