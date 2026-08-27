import type { Product } from "../domain/types";

/**
 * Fuzzy product matching so the bot copes with a big menu typed loosely —
 * typos ("vanila"), partial/reordered names ("belgian choco"), and near
 * misses. Pure string maths, no dependencies. Used to (a) confidently resolve
 * an order line and (b) offer "did you mean…" suggestions otherwise.
 */

export function normalize(s: string): string {
  return s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function tokens(s: string): string[] {
  return normalize(s).split(" ").filter(Boolean);
}

/** Levenshtein edit distance. */
function lev(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  if (!m) return n;
  if (!n) return m;
  let prev = Array.from({ length: n + 1 }, (_, i) => i);
  let cur = new Array<number>(n + 1);
  for (let i = 1; i <= m; i++) {
    cur[0] = i;
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost);
    }
    [prev, cur] = [cur, prev];
  }
  return prev[n];
}

function sim(a: string, b: string): number {
  const max = Math.max(a.length, b.length);
  return max === 0 ? 1 : 1 - lev(a, b) / max;
}

/** True when every meaningful query token is present in the name (safe to auto-add). */
export function allTokensPresent(query: string, name: string): boolean {
  const qt = tokens(query).filter((t) => t.length >= 3);
  if (qt.length === 0) return false;
  const nt = tokens(name);
  return qt.every((t) => nt.some((x) => x.includes(t) || t.includes(x)));
}

/** 0..1 relevance score of a query against a product name (for suggestions). */
export function scoreProduct(query: string, product: Product): number {
  const q = normalize(query);
  const n = normalize(product.name);
  if (!q) return 0;
  if (n === q) return 1;
  if (n.includes(q)) return 0.95;

  const qt = tokens(q).filter((t) => t.length >= 3);
  const nt = tokens(n);
  if (qt.length === 0) {
    return sim(q, n) >= 0.8 ? 0.75 : n.includes(q) ? 0.55 : 0;
  }
  let matched = 0;
  for (const t of qt) {
    if (nt.some((x) => x.includes(t) || t.includes(x) || sim(t, x) >= 0.82)) matched += 1;
  }
  return (matched / qt.length) * 0.9;
}

/** Top fuzzy matches for a free-text phrase, best first. */
export function bestMatches(query: string, catalogue: Product[], limit = 4, min = 0.4): Product[] {
  return catalogue
    .map((p) => ({ p, s: scoreProduct(query, p) }))
    .filter((x) => x.s >= min)
    .sort((a, b) => b.s - a.s)
    .slice(0, limit)
    .map((x) => x.p);
}
