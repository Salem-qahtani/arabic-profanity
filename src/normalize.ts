// Text normalization for the profanity matcher (see filter.ts). Pure — no I/O,
// no lists — so it unit-tests in isolation. Two layers:
//   1. preNormalize  — a SHARED pre-pass run on ALL text before either matcher, so
//      seam-evasion (e.g. a zero-width char splitting an English word) can't slip
//      past by only being handled on the Arabic side.
//   2. normalizeArabic — Arabic-only folding, applied after the shared pre-pass.
//
// The invisible/combining character classes are built via `new RegExp` from ASCII
// escape strings on purpose: literal zero-width/combining chars in a regex literal
// are invisible in source and trivially corrupted by editors.

// Zero-width + join + bidi controls (ZWSP U+200B, ZWNJ U+200C, ZWJ U+200D,
// LRM U+200E, RLM U+200F — the 200B–200F run), the BOM/ZWNBSP (U+FEFF), and the
// Arabic tatweel/kashida (U+0640) — all invisible, all pure evasion. Stripped for
// BOTH scripts: obscenity does NOT strip these itself (verified — `f<ZWJ>uck` is
// not matched until the ZWJ is removed), and a bidi mark (LRM/RLM) sprinkled into
// an Arabic word would otherwise split the token and slip a blocked word past the
// whole-word match.
const INVISIBLE = new RegExp("[\\u200B-\\u200F\\uFEFF\\u0640]", "gu");

/** Shared pre-pass: NFKC fold → strip invisibles (incl. tatweel). No repeat-collapse
 *  anywhere — stretch handling lives in the matchers (see filter.ts): Latin/Arabizi
 *  use stretch-tolerant `{n,}` regexes, Arabic uses a parity rule that needs the TRUE
 *  run lengths, so tokens are never collapsed. */
export function preNormalize(text: string): string {
  return text.normalize("NFKC").replace(INVISIBLE, "");
}

// Arabic diacritics/harakat: U+0610–U+061A + U+064B–U+065F (tanwin, shadda,
// sukun…) + U+0670 (superscript alef) + U+06D6–U+06ED (Quranic marks). Removed so
// a diacritic sprinkled into a word can't hide it.
const HARAKAT = new RegExp("[\\u0610-\\u061A\\u064B-\\u065F\\u0670\\u06D6-\\u06ED]", "gu");

// Interchangeable Arabic letter forms → a single canonical form. Visible letters,
// so these stay as plain literals.
const ALEF_FORMS = /[أإآٱ]/gu; // hamza/madda alefs → bare alef
const TAA_MARBUTA = /ة/gu; // → haa
const ALEF_MAQSURA = /ى/gu; // → yaa

/** Arabic-only folding: drop harakat, then unify interchangeable letter forms. */
export function normalizeArabic(text: string): string {
  return text
    .replace(HARAKAT, "")
    .replace(ALEF_FORMS, "ا")
    .replace(TAA_MARBUTA, "ه")
    .replace(ALEF_MAQSURA, "ي");
}

// Non-(Latin letter/digit) run — the split delimiter for Latin/Arabizi tokens.
const NON_LATIN = /[^a-z0-9]+/u;
// Non-(Arabic base letter U+0621–U+064A) run — the split delimiter for Arabic
// tokens. Splitting on non-letters IS the word boundary; matching is never substring.
const NON_ARABIC = new RegExp("[^\\u0621-\\u064A]+", "u");

/** Latin+digit tokens (lowercased) — digits kept for Arabizi (`t7an`, `5ara`). */
export function latinTokens(pre: string): string[] {
  return pre.toLowerCase().split(NON_LATIN).filter(Boolean);
}

/** Arabic-letter tokens after folding. Runs are NOT collapsed — the Arabic parity
 *  matcher (filter.ts) reads true run lengths to tell a genuine double (exactly 2)
 *  from a stretch (3+). */
export function arabicTokens(pre: string): string[] {
  return normalizeArabic(pre).split(NON_ARABIC).filter(Boolean);
}

// A "unit" for the separator-join = a maximal run of same-script letters. Latin/digit
// or Arabic-base-letter; the two never merge (a script change ends a unit).
const LETTER_UNIT = new RegExp("[a-z0-9]+|[\\u0621-\\u064A]+", "gu");
const isArabicUnit = (u: string) => u.charCodeAt(0) >= 0x0621 && u.charCodeAt(0) <= 0x064a;

/**
 * Separator-join candidates: for each maximal run of ≥ `minRun` consecutive
 * SINGLE-character units of one script (separated only by non-letters), the joined
 * string. Defeats spaced-out evasion (`f u c k`, `ك س ي`) for the Tier-2 matchers.
 *
 * A run breaks on any intervening unit — a multi-char word OR an other-script letter —
 * so `ك abc س` / `ك a س` / `a word b` never join (the middle unit isn't length-1
 * same-script). This is why we walk source units, not the per-script token arrays: those
 * discard the other script as separators and would wrongly fuse `ك abc س` → `كس`.
 * Latin lowercased, Arabic folded (mirrors latinTokens/arabicTokens).
 */
export function spacedCandidates(pre: string, minRun: number): { latin: string[]; arabic: string[] } {
  const prepared = normalizeArabic(pre).toLowerCase();
  const latin: string[] = [];
  const arabic: string[] = [];
  let run: string[] = [];
  let runArabic = false;

  const flush = () => {
    if (run.length >= minRun) (runArabic ? arabic : latin).push(run.join(""));
    run = [];
  };

  for (const m of prepared.matchAll(LETTER_UNIT)) {
    const unit = m[0];
    if (unit.length !== 1) {
      flush(); // a multi-char word ends the run
      continue;
    }
    const ara = isArabicUnit(unit);
    if (run.length > 0 && ara !== runArabic) flush(); // script change ends the run…
    runArabic = ara; // …then this single letter starts a fresh run
    run.push(unit);
  }
  flush();
  return { latin, arabic };
}
