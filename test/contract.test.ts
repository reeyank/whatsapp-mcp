import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { TOOL_CONTRACTS } from '../src/contract/tools.js';

describe('tool contract', () => {
  it('has unique snake_case whatsapp_ names', () => {
    const names = TOOL_CONTRACTS.map((t) => t.name);
    expect(new Set(names).size).toBe(names.length);
    for (const name of names) expect(name).toMatch(/^whatsapp_[a-z]+(_[a-z]+)*$/);
  });

  it('is documented in docs/contract.md', () => {
    const doc = readFileSync(new URL('../docs/contract.md', import.meta.url), 'utf8');
    for (const t of TOOL_CONTRACTS) expect(doc).toContain(`\`${t.name}\``);
  });

  it('marks every send tool as open-world and non-read-only', () => {
    for (const t of TOOL_CONTRACTS.filter((c) => c.access === 'send')) {
      expect(t.annotations).toMatchObject({ readOnlyHint: false, openWorldHint: true });
    }
  });
});
