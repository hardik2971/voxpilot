import crypto from 'node:crypto';
import { EMBEDDING_DIMENSIONS } from '../../db/schema';

/**
 * Offline fallbacks used when no OpenAI key is configured. They make the platform fully
 * explorable without external accounts. Results are clearly marked with model "local-*".
 */

const STOP = new Set('a an the and or but if of to in on for with at by from is are was were be been am i you he she it we they me my your our their this that these those do does did have has had not no yes so as can could would should will just about into than then there here what which who whom when where why how all any some more most very too also'.split(' '));

export function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9\s']/g, ' ')
    .split(/\s+/)
    .filter((t) => t.length > 1 && !STOP.has(t));
}

function stem(t: string) {
  return t.replace(/(ing|ed|es|s|ly)$/, '');
}

/** Deterministic hashed bag-of-words embedding (unigrams + bigrams), L2-normalized. */
export function localEmbed(text: string): number[] {
  const v = new Float64Array(EMBEDDING_DIMENSIONS);
  const toks = tokenize(text).map(stem);
  const feats = [...toks, ...toks.slice(1).map((t, i) => `${toks[i]}_${t}`)];
  for (const f of feats) {
    const h = crypto.createHash('md5').update(f).digest();
    const idx = h.readUInt32LE(0) % EMBEDDING_DIMENSIONS;
    const sign = h[4]! & 1 ? 1 : -1;
    v[idx] = v[idx]! + sign * (f.includes('_') ? 0.6 : 1);
  }
  let norm = 0;
  for (const x of v) norm += x * x;
  norm = Math.sqrt(norm) || 1;
  return Array.from(v, (x) => Number((x / norm).toFixed(6)));
}

const POS = ['great', 'perfect', 'interested', 'love', 'sounds good', 'yes', 'sure', 'thanks', 'thank you', 'excellent', 'awesome', 'definitely', 'absolutely', 'happy', 'helpful', 'works for me', 'book', 'appreciate'];
const NEG = ['not interested', 'stop calling', 'busy', 'no thanks', 'annoying', 'expensive', 'too much', "don't", 'never', 'remove', 'angry', 'waste', 'scam', 'unhappy', 'complaint', 'cancel'];

export function localSentiment(text: string): { sentiment: 'positive' | 'neutral' | 'negative'; score: number } {
  const t = text.toLowerCase();
  const p = POS.reduce((n, w) => n + (t.split(w).length - 1), 0);
  const n = NEG.reduce((acc, w) => acc + (t.split(w).length - 1), 0);
  const raw = (p - n * 1.3) / Math.max(4, p + n);
  const score = Math.max(-1, Math.min(1, raw));
  return { sentiment: score > 0.15 ? 'positive' : score < -0.15 ? 'negative' : 'neutral', score: Number(score.toFixed(2)) };
}

export function topKeywords(text: string, n = 6): string[] {
  const counts = new Map<string, number>();
  for (const t of tokenize(text)) if (t.length > 3) counts.set(t, (counts.get(t) ?? 0) + 1);
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, n)
    .map(([k]) => k);
}

/**
 * Pick answer sentences from retrieved context that best match the question. FAQ-style
 * content ("Q? A.") is understood: a sentence that follows a matching question gets a
 * strong boost, and question sentences themselves are never returned as answers.
 */
export function bestSentences(question: string, contexts: string[], max = 2): string[] {
  const q = new Set(tokenize(question).map(stem));
  const overlap = (s: string) => tokenize(s).map(stem).filter((t) => q.has(t)).length;
  const candidates: { s: string; score: number }[] = [];
  for (const ctx of contexts) {
    const raw = ctx.split(/(?<=[.!?])\s+/).map((s) => s.trim()).filter(Boolean);
    // Merge very short fragments ("Yes.") into the following sentence.
    const sentences: string[] = [];
    for (let i = 0; i < raw.length; i++) {
      if (raw[i]!.length < 20 && !raw[i]!.endsWith('?') && i + 1 < raw.length) {
        raw[i + 1] = `${raw[i]} ${raw[i + 1]}`;
        continue;
      }
      sentences.push(raw[i]!);
    }
    sentences.forEach((s, i) => {
      if (s.endsWith('?') || s.length < 20 || s.length > 400) return;
      const prev = sentences[i - 1];
      const qBoost = prev?.endsWith('?') ? overlap(prev) * 2 : 0;
      const score = overlap(s) + qBoost;
      if (score > 0) candidates.push({ s, score });
    });
  }
  return candidates
    .sort((a, b) => b.score - a.score)
    .slice(0, max)
    .map((x) => x.s);
}
