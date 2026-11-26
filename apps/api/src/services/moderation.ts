import { unprocessable } from '../lib/errors';
import { getSettings } from './settings';

/**
 * CONTRACT (owned by the Platform Admin workstream). Banned-word moderation for agent content and outbound text.
 *
 * Matching is case-insensitive and whole-word / whole-phrase: "ass" does not match "class", and
 * multi-word phrases tolerate any run of whitespace between words. Regex metacharacters in the
 * configured words are escaped, so entries like "c++" or "$$$" are matched literally.
 */

interface Compiled {
  signature: string;
  regex: RegExp | null;
  /** normalized phrase → configured word */
  lookup: Map<string, string>;
}

let compiled: Compiled | null = null;

// Only syntax characters may be escaped in a `u`-flag regex (escaping "-" would throw).
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
const normalize = (s: string) => s.toLowerCase().replace(/\s+/g, ' ').trim();

/** Builds a single alternation regex with Unicode-aware word boundaries. */
export function compileBannedWords(words: string[]): Compiled {
  const list = [...new Set(words.map(normalize).filter((w) => w.length > 0))].sort((a, b) => b.length - a.length);
  const signature = list.join('\u0000');
  if (!list.length) return { signature, regex: null, lookup: new Map() };
  const body = list.map((w) => w.split(' ').map(escapeRe).join('\\s+')).join('|');
  // Lookarounds instead of \b so entries that start/end with symbols ("c++", "$$$") still match as whole tokens.
  const regex = new RegExp(`(?<![\\p{L}\\p{N}_])(?:${body})(?![\\p{L}\\p{N}_])`, 'giu');
  return { signature, regex, lookup: new Map(list.map((w) => [w, w])) };
}

async function current(): Promise<{ c: Compiled; mode: 'block' | 'mask' }> {
  const s = await getSettings();
  const words = s.moderation.bannedWords ?? [];
  const signature = [...new Set(words.map(normalize).filter(Boolean))].sort((a, b) => b.length - a.length).join('\u0000');
  if (!compiled || compiled.signature !== signature) compiled = compileBannedWords(words);
  return { c: compiled, mode: s.moderation.mode };
}

/** Pure matcher (used by the admin "test text" tool with unsaved word lists). */
export function matchBannedWords(c: Compiled, texts: (string | null | undefined)[]): string[] {
  if (!c.regex) return [];
  const found = new Set<string>();
  for (const t of texts) {
    if (!t) continue;
    for (const m of t.matchAll(c.regex)) found.add(c.lookup.get(normalize(m[0])) ?? normalize(m[0]));
  }
  return [...found];
}

export function maskWith(c: Compiled, text: string): string {
  if (!c.regex || !text) return text;
  return text.replace(c.regex, '***');
}

export async function findBannedWords(texts: (string | null | undefined)[]): Promise<string[]> {
  const { c } = await current();
  return matchBannedWords(c, texts);
}

/** Throws a 422 AppError listing the banned words when any are present and mode = block. */
export async function assertNoBannedWords(texts: (string | null | undefined)[]): Promise<void> {
  const { c, mode } = await current();
  if (mode !== 'block') return;
  const found = matchBannedWords(c, texts);
  if (found.length) throw unprocessable(`Content contains words that are not allowed on this platform: ${found.join(', ')}`, { bannedWords: found });
}

/** Replaces banned words with *** (used on generated replies / outbound messages). Applies in both modes. */
export async function maskBannedWords(text: string): Promise<string> {
  const { c } = await current();
  return maskWith(c, text);
}
