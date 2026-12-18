import type { Config } from '../config.js';
import type { MessageRef } from '../contract/models.js';
import { BaileysTransport } from './baileys.js';
import { FakeWhatsAppTransport } from './fake.js';
import type { WhatsAppTransport } from './types.js';

export interface CreateTransportOptions {
  /**
   * Resolve a persisted message's raw payload (the store's `raw` column) so the
   * Baileys adapter can quote replies and answer retry requests for messages
   * outside its in-memory cache.
   */
  loadMessage?: (ref: MessageRef) => string | null | undefined;
}

export function createTransport(
  config: Pick<Config, 'transport' | 'dataDir'>,
  options: CreateTransportOptions = {},
): WhatsAppTransport {
  switch (config.transport) {
    case 'fake':
      return new FakeWhatsAppTransport({ paired: true });
    case 'baileys':
      return new BaileysTransport({ dataDir: config.dataDir, loadMessage: options.loadMessage });
  }
}

export { BaileysTransport, type BaileysTransportOptions } from './baileys.js';
export { FakeWhatsAppTransport } from './fake.js';
export * from './types.js';
