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

// Every Unicode Default_Ignorable_Code_Point, plus the Arabic tatweel/kashida (U+0640).
// Default-ignorables are the characters Unicode says renderers should not display: the
// zero-width space/joiners, LRM/RLM and the Arabic Letter Mark (U+061C), the bidi
// embedding, override and isolate controls (U+202A–202E, U+2066–2069), the word joiner
// and invisible operators (U+2060–206F), the soft hyphen (U+00AD), the combining
// grapheme joiner (U+034F), variation selectors, Hangul fillers, the BOM and tag
// characters. All of them can sit inside a word without changing how it looks, which
// makes them pure evasion: one of them inside an Arabic word would otherwise split the
// token and slip a blocked word past the whole-word match. Using the Unicode property
// rather than a hand-picked list means newly assigned ignorables are covered too.
// Stripped for BOTH scripts: obscenity does not strip these itself (`f<ZWJ>uck` is not
// matched until the ZWJ is removed).
const INVISIBLE = new RegExp("[\\p{Default_Ignorable_Code_Point}\\u0640]", "gu");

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


/** A token or candidate with its [start, end) position in the string it was found in. */
export interface Span {
  text: string;
  start: number;
  end: number;
}

// Maximal Latin+digit runs, and maximal Arabic-base-letter (U+0621–U+064A) runs. A run
// IS a token: everything else is a word boundary, and matching is never substring.
const LATIN_RUN = /[a-z0-9]+/gu;
const ARABIC_RUN = new RegExp("[\u0621-\u064A]+", "gu");

function runsOf(text: string, re: RegExp): Span[] {
  const out: Span[] = [];
  for (const m of text.matchAll(re)) out.push({ text: m[0], start: m.index, end: m.index + m[0].length });
  return out;
}

/** Latin+digit token spans in an ALREADY-lowercased string (positions are into that string). */
export function latinTokenSpans(lowered: string): Span[] {
  return runsOf(lowered, LATIN_RUN);
}

/** Arabic token spans in an ALREADY-folded string (positions are into that string). */
export function arabicTokenSpans(folded: string): Span[] {
  return runsOf(folded, ARABIC_RUN);
}

/** Latin+digit tokens (lowercased) — digits kept for Arabizi (`t7an`, `5ara`). */
export function latinTokens(pre: string): string[] {
  return latinTokenSpans(pre.toLowerCase()).map((s) => s.text);
}

/** Arabic-letter tokens after folding. Runs are NOT collapsed — the Arabic parity
 *  matcher (filter.ts) reads true run lengths to tell a genuine double (exactly 2)
 *  from a stretch (3+). */
export function arabicTokens(pre: string): string[] {
  return arabicTokenSpans(normalizeArabic(pre)).map((s) => s.text);
}

// A "letter run" for the separator-join = a maximal run of same-script letters. Latin/digit
// or Arabic-base-letter; the two never merge (a script change ends a run).
const LETTER_RUN = new RegExp("[a-z0-9]+|[\u0621-\u064A]+", "gu");
const isArabicRun = (u: string) => u.charCodeAt(0) >= 0x0621 && u.charCodeAt(0) <= 0x064a;

/**
 * Separator-join candidate spans in an ALREADY-prepared string (`normalizeArabic(pre).toLowerCase()`).
 * For each maximal sequence of ≥ `minRun` consecutive SINGLE-character letter runs of one
 * script (separated only by non-letters), the joined letters, spanning from the first
 * letter to the last INCLUDING the separators between them. Defeats spaced-out evasion
 * (`f u c k`, `ك س ي`) for the Tier-2 matchers.
 *
 * A sequence breaks on any intervening run — a multi-char word OR an other-script letter —
 * so `ك abc س` / `ك a س` / `a word b` never join (the middle run isn't length-1
 * same-script). This is why we walk the source, not the per-script token arrays: those
 * discard the other script as separators and would wrongly fuse `ك abc س` → `كس`.
 */
export function spacedCandidateSpans(prepared: string, minRun: number): { latin: Span[]; arabic: Span[] } {
  const latin: Span[] = [];
  const arabic: Span[] = [];
  let run: Span[] = [];
  let runArabic = false;

  const flush = () => {
    if (run.length >= minRun) {
      (runArabic ? arabic : latin).push({
        text: run.map((r) => r.text).join(""),
        start: run[0]!.start,
        end: run[run.length - 1]!.end,
      });
    }
    run = [];
  };

  for (const m of prepared.matchAll(LETTER_RUN)) {
    const letters = m[0];
    if (letters.length !== 1) {
      flush(); // a multi-char word ends the sequence
      continue;
    }
    const ara = isArabicRun(letters);
    if (run.length > 0 && ara !== runArabic) flush(); // script change ends the sequence…
    runArabic = ara; // …then this single letter starts a fresh one
    run.push({ text: letters, start: m.index, end: m.index + 1 });
  }
  flush();
  return { latin, arabic };
}

/** Separator-join candidates as strings. Latin lowercased, Arabic folded (mirrors the tokenizers). */
export function spacedCandidates(pre: string, minRun: number): { latin: string[]; arabic: string[] } {
  const { latin, arabic } = spacedCandidateSpans(normalizeArabic(pre).toLowerCase(), minRun);
  return { latin: latin.map((s) => s.text), arabic: arabic.map((s) => s.text) };
}
