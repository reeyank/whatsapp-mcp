import { SNIPPET_CLOSE, SNIPPET_ELLIPSIS, SNIPPET_OPEN } from '../store/sqlite.js';

const SNIPPET_TOKENS = 16;
const TOKEN_PATTERN = /[\p{L}\p{N}\p{So}][\p{L}\p{N}\p{M}\p{So}]*/gu;

export function foldToken(token: string): string {
  return token.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase();
}

export interface TextToken {
  text: string;
  folded: string;
  start: number;
  end: number;
}

export function iterateTokens(text: string): TextToken[] {
  const tokens: TextToken[] = [];
  for (const match of text.matchAll(TOKEN_PATTERN)) {
    const raw = match[0];
    const start = match.index ?? 0;
    const folded = foldToken(raw);
    if (!folded) continue;
    tokens.push({ text: raw, folded, start, end: start + raw.length });
  }
  return tokens;
}

export function foldedTokens(text: string): string[] {
  return iterateTokens(text).map((token) => token.folded);
}

export function uniqueFoldedTokens(text: string): string[] {
  return [...new Set(foldedTokens(text))];
}

export interface ParsedSearchItem {
  /** Folded tokens of one whitespace/quote-delimited query term (a phrase when more than one). */
  tokens: string[];
  /** FTS trailing `*`: the last token matches by prefix. */
  prefix: boolean;
}

/**
 * Parse free text with the same supported syntax as the SQLite store's FTS5
 * wrapper: bare words, "quoted phrases", and a trailing * for prefix matching.
 * Every term is quoted internally, so FTS operators and quotes are inert.
 */
export function parseSearchQuery(input: string): ParsedSearchItem[] | null {
  const text = input.replace(/\u0000/g, ' ');
  const items: ParsedSearchItem[] = [];
  const pattern = /"([^"]*)("?)(\*?)|([^\s"]+)/g;
  for (const match of text.matchAll(pattern)) {
    let term: string;
    let prefix: boolean;
    if (match[4] !== undefined) {
      const bare = match[4];
      prefix = bare.endsWith('*');
      term = bare.replace(/\*+$/, '');
    } else {
      term = match[1] ?? '';
      prefix = match[3] === '*';
    }
    term = term.replace(/\*/g, ' ').trim();
    if (!/[\p{L}\p{N}\p{So}]/u.test(term)) continue;
    const tokens = foldedTokens(term);
    if (tokens.length === 0) continue;
    items.push({ tokens, prefix });
  }
  return items.length > 0 ? items : null;
}

function itemMatchesAt(tokens: string[], item: ParsedSearchItem, at: number): boolean {
  if (at < 0 || at + item.tokens.length > tokens.length) return false;
  for (let i = 0; i < item.tokens.length; i += 1) {
    const actual = tokens[at + i]!;
    const expected = item.tokens[i]!;
    const isLast = i === item.tokens.length - 1;
    if (isLast && item.prefix) {
      if (!actual.startsWith(expected)) return false;
    } else if (actual !== expected) {
      return false;
    }
  }
  return true;
}

export function messageMatchesItems(tokens: string[], items: ParsedSearchItem[]): boolean {
  for (const item of items) {
    let found = false;
    for (let i = 0; i <= tokens.length - item.tokens.length; i += 1) {
      if (itemMatchesAt(tokens, item, i)) {
        found = true;
        break;
      }
    }
    if (!found) return false;
  }
  return true;
}

/** Candidate folded tokens for the blind index; prefix terms are verified in JS after decryption. */
export function exactQueryTokens(items: ParsedSearchItem[]): string[] | null {
  const out = new Set<string>();
  for (const item of items) {
    if (item.prefix) return null;
    for (const token of item.tokens) out.add(token);
  }
  return [...out];
}

export function hasPrefixTerm(items: ParsedSearchItem[]): boolean {
  return items.some((item) => item.prefix);
}

export function buildSnippet(original: string, items: ParsedSearchItem[]): string {
  const tokens = iterateTokens(original);
  if (tokens.length === 0) return '';
  const folded = tokens.map((t) => t.folded);
  const matched = new Set<number>();
  for (const item of items) {
    for (let i = 0; i <= folded.length - item.tokens.length; i += 1) {
      if (itemMatchesAt(folded, item, i)) {
        for (let j = 0; j < item.tokens.length; j += 1) matched.add(i + j);
      }
    }
  }
  // Highlight individual matching query words too (FTS snippet marks every matched token).
  if (matched.size === 0) {
    for (let i = 0; i < folded.length; i += 1) {
      for (const item of items) {
        for (let j = 0; j < item.tokens.length; j += 1) {
          const expected = item.tokens[j]!;
          const isLast = j === item.tokens.length - 1;
          if (isLast && item.prefix ? folded[i]!.startsWith(expected) : folded[i] === expected) matched.add(i);
        }
      }
    }
  }
  const first = matched.size > 0 ? Math.min(...matched) : 0;
  let startToken = 0;
  let endToken = tokens.length;
  if (tokens.length > SNIPPET_TOKENS) {
    startToken = Math.min(Math.max(0, first - 4), tokens.length - SNIPPET_TOKENS);
    endToken = startToken + SNIPPET_TOKENS;
  }
  const startChar = tokens[startToken]!.start;
  const endChar = tokens[endToken - 1]!.end;
  let out = '';
  if (startToken > 0) out += SNIPPET_ELLIPSIS;
  let cursor = startChar;
  for (let i = startToken; i < endToken; i += 1) {
    const token = tokens[i]!;
    out += original.slice(cursor, token.start);
    out += matched.has(i) ? `${SNIPPET_OPEN}${token.text}${SNIPPET_CLOSE}` : token.text;
    cursor = token.end;
  }
  out += original.slice(cursor, endChar);
  if (endToken < tokens.length) out += SNIPPET_ELLIPSIS;
  return out;
}
