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

const SEGMENTER = new Intl.Segmenter(undefined, { granularity: "grapheme" });

/** Original [start, end) bounds of each grapheme cluster, in input order. */
export function segmentBounds(input: string): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  for (const { index, segment } of SEGMENTER.segment(input)) out.push([index, index + segment.length]);
  return out;
}

function project(
  inputLength: number,
  bounds: ReadonlyArray<[number, number]>,
  pieces: readonly string[],
  whole: string,
): Projection {
  if (pieces.join("") !== whole) {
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
