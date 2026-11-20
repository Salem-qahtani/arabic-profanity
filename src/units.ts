// Index mapping from normalized text back to the original input, for masking.
//
// Every transform the matchers see (NFKC, invisible stripping, lowercasing, harakat
// stripping, Arabic letter folding) can change length: NFKC expands "ﬁ" to "fi" and "ﷺ"
// to a whole phrase, composes "e" + U+0301 into "é", strips ZWJ to nothing; lowercasing
// turns "İ" into two code units. So positions are never translated by offset arithmetic.
//
// Instead the input is cut into SEGMENTS (extended grapheme clusters, via Intl.Segmenter)
// and every transform is applied per segment. A projection is the concatenation of the
// transformed segments plus, for each of its code units, the index of the segment that
// produced it. A match [s, e) in a projection therefore resolves to the ORIGINAL range from
// the start of the segment owning s to the end of the segment owning e - 1. A match that
// covers only part of an expanded segment masks that whole segment: masking can be
// slightly wider than the match, never narrower, and never splits a grapheme (so never
// emits a lone surrogate or a broken emoji).
//
// Per-segment transforms must concatenate to EXACTLY the whole-string transform the
// classifier uses, or a mapped position could point at the wrong text. Canonical
// composition only ever combines characters inside one grapheme cluster, so this holds in
// practice; it is still CHECKED on every call, and a projection that fails the check falls
// back to a single segment spanning the whole input (coarse but correct: any hit masks
// everything). Verdicts never depend on this module: they are computed from the
// whole-string transforms in every case.

import { normalizeArabic, preNormalize } from "./normalize";

export interface Projection {
  /** The transformed text. Always identical to the whole-string transform. */
  readonly text: string;
  /** True when the per-segment check failed and every position maps to the whole input. */
  readonly coarse: boolean;
  /** Map a non-empty [start, end) range in `text` to a [start, end) range in the input. */
  toOriginal(start: number, end: number): [number, number];
}

export interface Projections {
  /** NFKC + invisible strip: what the English matcher sees. */
  pre: Projection;
  /** lowercase(pre): Latin / Arabizi tokens. */
  latin: Projection;
  /** normalizeArabic(pre): Arabic tokens. */
  arabic: Projection;
  /** lowercase(normalizeArabic(pre)): separator-join candidates. */
  spaced: Projection;
}

// Built on first use, never at import: `classify` needs no segmentation, so a runtime
// without Intl.Segmenter must still be able to load the package and classify. Grapheme
// rules do not depend on locale; "en" is pinned only so the result can't vary with the
// host's default locale.
let segmenter: Intl.Segmenter | null | undefined;
function getSegmenter(): Intl.Segmenter | null {
  if (segmenter === undefined) {
    segmenter = typeof Intl !== "undefined" && typeof Intl.Segmenter === "function" ? new Intl.Segmenter("en", { granularity: "grapheme" }) : null;
  }
  return segmenter;
}

/**
 * Original [start, end) bounds of each grapheme cluster, in input order. Without
 * Intl.Segmenter it falls back to code points: still never splits a surrogate pair, and
 * any transform that then fails the per-segment check (a composition across a combining
 * mark) is caught by `project` and mapped coarsely rather than wrongly.
 */
export function segmentBounds(input: string): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  const seg = getSegmenter();
  if (seg) {
    // Segment in chunks: some engines' grapheme segmenter is QUADRATIC in the length of
    // the string it is given (Node 20 measured at 17s for 200k characters, against 50ms
    // on Node 22), which would make one long input with a single match a CPU denial of
    // service. Chunks keep every call short, so the total is linear everywhere.
    for (const [start, end] of chunks(input)) {
      for (const { index, segment } of seg.segment(input.slice(start, end))) {
        out.push([start + index, start + index + segment.length]);
      }
    }
    return out;
  }
  let i = 0;
  for (const cp of input) {
    const last = out[out.length - 1];
    // Approximate grapheme clusters: a combining mark, ZWJ, variation selector or emoji
    // skin-tone modifier never starts a segment. Anything this misses (e.g. conjoining
    // Hangul jamo) can only fail the per-segment check, i.e. mask coarsely.
    if (last && ATTACHES.test(cp)) last[1] += cp.length;
    else out.push([i, i + cp.length]);
    i += cp.length;
  }
  return out;
}

const ATTACHES = /^[\p{M}\u200D\u{1F3FB}-\u{1F3FF}]$/u;

const CHUNK = 1024;
const MAX_SCAN = 4096;

/**
 * Characters that are always a grapheme cluster on their own and never join a neighbour:
 * printable ASCII, Arabic base letters (excluding tatweel) and CJK ideographs. Between two
 * of them there is ALWAYS a cluster boundary (no Prepend, Extend, SpacingMark, ZWJ,
 * Regional Indicator, Hangul or Indic-conjunct rule can apply), so splitting there gives
 * exactly the clusters an unsplit segmentation would.
 */
function plain(c: number): boolean {
  return (c >= 0x20 && c <= 0x7e) || (c >= 0x0621 && c <= 0x063a) || (c >= 0x0641 && c <= 0x064a) || (c >= 0x4e00 && c <= 0x9fff);
}

/**
 * Cut `input` into ranges of roughly CHUNK code units, each ending between two plain
 * characters. Input with no such pair within MAX_SCAN units of the target (crafted to
 * avoid one) is cut at a code-point boundary instead: never inside a surrogate pair, at
 * worst separating a cluster, which only makes the mask cosmetically wider or coarse.
 */
function chunks(input: string): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  let start = 0;
  while (start < input.length) {
    let end = start + CHUNK;
    if (end >= input.length) {
      end = input.length;
    } else {
      const limit = Math.min(input.length, end + MAX_SCAN);
      while (end < limit && !(plain(input.charCodeAt(end - 1)) && plain(input.charCodeAt(end)))) end++;
      if (end >= limit && limit < input.length) {
        end = start + CHUNK;
        const hi = input.charCodeAt(end - 1);
        if (hi >= 0xd800 && hi <= 0xdbff) end++; // don't cut a surrogate pair
      } else if (end >= limit) {
        end = input.length;
      }
    }
    out.push([start, end]);
    start = end;
  }
  return out;
}

/**
 * Whether per-segment pieces can index `whole`. Exactly equal is the normal case. The one
 * tolerated difference is Greek capital sigma: toLowerCase maps Σ to final ς or medial σ
 * depending on the NEXT letter, which a single segment cannot see. That swap is one code
 * unit for one code unit, so the positions still line up; without this, any capital Σ at
 * a word end would force coarse masking of the whole input.
 */
function alignable(joined: string, whole: string): boolean {
  if (joined === whole) return true;
  if (joined.length !== whole.length) return false;
  for (let i = 0; i < whole.length; i++) {
    const a = joined.charCodeAt(i);
    const b = whole.charCodeAt(i);
    if (a !== b && !((a === 0x3c3 || a === 0x3c2) && (b === 0x3c3 || b === 0x3c2))) return false;
  }
  return true;
}

function project(
  inputLength: number,
  bounds: ReadonlyArray<[number, number]>,
  pieces: readonly string[],
  whole: string,
): Projection {
  if (!alignable(pieces.join(""), whole)) {
    return { text: whole, coarse: true, toOriginal: () => [0, inputLength] };
  }
  const owner = new Int32Array(whole.length);
  let k = 0;
  pieces.forEach((p, i) => {
    owner.fill(i, k, k + p.length);
    k += p.length;
  });
  return {
    text: whole,
    coarse: false,
    toOriginal(start, end) {
      return [bounds[owner[start]!]![0], bounds[owner[end - 1]!]![1]];
    },
  };
}

/**
 * Build the four projections the matchers read, each with an index map back to `input`.
 * `whole` carries the whole-string transforms the verdict was computed from, so the
 * text a projection exposes is exactly that string.
 */
export function buildProjections(
  input: string,
  whole: { pre: string; latin: string; arabic: string; spaced: string },
): Projections {
  const bounds = segmentBounds(input);
  const pre = bounds.map(([s, e]) => preNormalize(input.slice(s, e)));
  const latin = pre.map((p) => p.toLowerCase());
  const arabic = pre.map(normalizeArabic);
  const spaced = arabic.map((a) => a.toLowerCase());
  const n = input.length;
  return {
    pre: project(n, bounds, pre, whole.pre),
    latin: project(n, bounds, latin, whole.latin),
    arabic: project(n, bounds, arabic, whole.arabic),
    spaced: project(n, bounds, spaced, whole.spaced),
  };
}
