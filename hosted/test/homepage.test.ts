import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const landing = readFileSync(new URL('../components/site/Landing.tsx', import.meta.url), 'utf8');
const layout = readFileSync(new URL('../app/layout.tsx', import.meta.url), 'utf8');

describe('homepage', () => {
  it('does not mention Capy on the landing page or in its metadata', () => {
    expect(landing).not.toMatch(/capy/i);
    expect(layout).not.toMatch(/capy/i);
  });

  it('keeps every client tab wired to a matching tabpanel', () => {
    const keys = [...landing.matchAll(/\{ key: '([a-z]+)', label: '[^']+' \}/g)].map((match) => match[1]);
    expect(keys).toEqual(['cc', 'cl', 'cx', 'oc', 'any']);
    for (const key of keys) {
      expect(landing).toContain(`id="p-${key}"`);
      expect(landing).toContain(`aria-labelledby="t-${key}"`);
      expect(landing).toContain(`hidden={tab !== '${key}'}`);
    }
    expect(landing).not.toContain('p-cy');
    expect(landing).not.toContain('t-cy');
  });
});
