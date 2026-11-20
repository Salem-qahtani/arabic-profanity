// Pattern builders for the token-based tiers. Every pattern is anchored, built from a
// run-length encoding of the entry (adjacent groups always differ), and uses only
// fixed or `{n,}` quantifiers per group — no ambiguous splits, so matching is linear in
// the token length regardless of input (ReDoS-safe).

export const esc = (c: string): string => c.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");

/** Run-length-encode a word into runs of identical chars (by code point). */
export function runs(word: string): Array<{ ch: string; len: number }> {
  const out: Array<{ ch: string; len: number }> = [];
  const chars = [...word];
  for (let i = 0; i < chars.length; ) {
    let j = i + 1;
    while (j < chars.length && chars[j] === chars[i]) j++;
    out.push({ ch: chars[i] as string, len: j - i });
    i = j;
  }
  return out;
}

/**
 * Stretch-tolerant Latin pattern: each RUN of n identical letters becomes `c{n,}`.
 * "fuck" → /^f{1,}u{1,}c{1,}k{1,}$/ matches "fuuuck"; "nigger" keeps `g{2,}` so the
 * one-g "niger" is NOT matched. The word is lowercased to match the Latin tokens.
 */
export function letterRunPattern(word: string): RegExp {
  const body = runs(word.toLowerCase())
    .map((r) => esc(r.ch) + "{" + r.len + ",}")
    .join("");
  return new RegExp("^" + body + "$", "u");
}

/**
 * Arabic parity pattern on the un-collapsed token: each RUN of char c with entry length
 * n → `c{n}(?:c{2,})?`, i.e. "exactly n, or ≥ n+2". Premise: genuine gemination is
 * exactly 2, a stretch is 3+. So a single-letter entry never matches a real double
 * (`مل` does not match `ممل`) while a 3+ stretch is caught. Callers pass entries that
 * are already folded (normalizeArabic).
 */
export function parityRunPattern(word: string): RegExp {
  const body = runs(word)
    .map((r) => {
      const c = esc(r.ch);
      return c + "{" + r.len + "}(?:" + c + "{2,})?";
    })
    .join("");
  return new RegExp("^" + body + "$", "u");
}
