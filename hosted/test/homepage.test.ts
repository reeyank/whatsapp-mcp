import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const landing = readFileSync(new URL('../components/site/Landing.tsx', import.meta.url), 'utf8');
const landingCss = readFileSync(new URL('../components/site/Landing.module.css', import.meta.url), 'utf8');
const sky = readFileSync(new URL('../components/site/DitheredSky.tsx', import.meta.url), 'utf8');
const layout = readFileSync(new URL('../app/layout.tsx', import.meta.url), 'utf8');

describe('homepage', () => {
  it('does not mention Capy on the landing page, its artwork, or its metadata', () => {
    expect(landing).not.toMatch(/capy/i);
    expect(sky).not.toMatch(/capy/i);
    expect(layout).not.toMatch(/capy/i);
  });

  it('does not claim anything about encryption at rest on the homepage', () => {
    expect(landing).not.toMatch(/encryption at rest|encrypted at rest/i);
    expect(sky).not.toMatch(/encryption at rest|encrypted at rest/i);
  });

  it('keeps every client tab wired to a matching tabpanel', () => {
    const keys = [...landing.matchAll(/\{ key: '([a-z]+)', label: '[^']+' \}/g)].map((match) => match[1]);
    expect(keys).toEqual(['cx', 'cc', 'cl', 'oc', 'any']);
    for (const key of keys) {
      expect(landing).toContain(`id="p-${key}"`);
      expect(landing).toContain(`aria-labelledby="t-${key}"`);
      expect(landing).toContain(`hidden={tab !== '${key}'}`);
    }
    expect(landing).not.toContain('p-cy');
    expect(landing).not.toContain('t-cy');
  });

  it('keeps the copyable URL and dynamic Add to Claude connector link', () => {
    expect(landing).toContain('<DitheredSky');
    expect(landing).toContain('CopyButton text={mcpUrl}');
    expect(landing).toContain('buildClaudeConnectorUrl(mcpUrl');
    expect(landing).toContain('Add to Claude');
  });

  it('shows one brand lockup on mobile by hiding the header brand below the collapsed-nav breakpoint', () => {
    expect(landing.match(/id="hero-title"/g)).toHaveLength(1);
    expect(landingCss).toMatch(/@media \(max-width: 860px\) \{[\s\S]*?\.header \.brand \{\s*display: none;/);
  });
});
