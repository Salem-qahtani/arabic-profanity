import { describe, expect, it, vi } from "vitest";
import { createFilter, MASK, type FilterConfig } from "../src";
import { buildProjections, segmentBounds } from "../src/units";
import { preNormalize, normalizeArabic } from "../src/normalize";
import { GOLDEN_CONFIG, goldenInputs } from "./golden/corpus";

const LISTS: FilterConfig = {
  enBlock: ["fuck", "badword", "fiat", "kg"],
  arBlock: ["زفت"],
  arFlag: ["الف", "قطه", "عليه"],
  arabiziFlag: ["5ara"],
  tokenWhitelist: ["badword"],
};
const { moderate, classify } = createFilter(LISTS);
const m = (t: string) => moderate(t).masked;

// No lone surrogate: with the u flag a valid pair is ONE code point, so only an unpaired
// half matches the class. (String.prototype.isWellFormed is ES2024; this stays portable.)
const wellFormed = (s: string) => !/[\uD800-\uDFFF]/u.test(s);

describe("moderate — basics", () => {
  it("masks a matched word with a fixed-length mask", () => {
    expect(m("what a fuck day")).toBe("what a **** day");
    expect(m("fuuuuuuuuuck")).toBe(MASK); // length of the word is not revealed
  });

  it("masks separate matches separately", () => {
    expect(m("fuck this shit")).toBe("**** this ****");
  });

  it("leaves clean text byte-identical", () => {
    const t = "a perfectly ordinary sentence, هذا جميل 😀";
    expect(moderate(t)).toEqual({ verdict: { action: "allow" }, masked: t });
  });

  it("returns exactly { verdict, masked } and the verdict matches classify", () => {
    const r = moderate("what a fuck day");
    expect(Object.keys(r).sort()).toEqual(["masked", "verdict"]);
    expect(r.verdict).toEqual(classify("what a fuck day"));
    expect(Object.keys(r.verdict)).toEqual(["action"]);
  });

  it("never masks a whitelisted token", () => {
    expect(m("that badword there")).toBe("that badword there");
  });
});

describe("moderate — separator join masks the separators too", () => {
  it("a spaced word becomes ONE mask, not one per letter", () => {
    expect(m("f u c k")).toBe(MASK);
    expect(m("what f.u.c.k day")).toBe("what **** day");
    expect(m("say f - u / c _ k now")).toBe("say **** now");
  });

  it("spaced Arabic", () => {
    expect(m("ز ف ت")).toBe(MASK);
    expect(m("هذا ق ط ة هنا")).toBe("هذا **** هنا");
  });

  it("invisible characters used as separators are inside the masked region", () => {
    expect(m("f​ u‏ c k day")).toBe("**** day");
  });
});

describe("moderate — index map through each transform (hand-checked ranges)", () => {
  it("NFKC, same length: fullwidth letters", () => {
    expect(m("ｆｕｃｋ day")).toBe("**** day");
  });

  it("NFKC, expanding: the ﬁ ligature (1 code unit → 2)", () => {
    expect(m("ﬁat now")).toBe("**** now");
  });

  it("NFKC, expanding: ㎏ (1 → 2), with text after it still mapped correctly", () => {
    expect(m("5 ㎏ x fuck")).toBe("5 **** x ****");
  });

  it("NFKC, expanding into a phrase: a partial match masks the whole source character", () => {
    // U+FDFA expands to an 18-character phrase containing the arFlag word عليه; the match
    // covers only part of the expansion, so the single source character is masked.
    expect(m("قال ﷺ هنا")).toBe("قال **** هنا");
  });

  it("NFKC, composing: a combining hamza is part of the masked word", () => {
    // ا + U+0654 composes to أ, which folds to ا → الف (arFlag).
    expect(m("ألف!")).toBe("****!");
  });

  it("a composed character next to a match is not swallowed", () => {
    expect(m("café fuck")).toBe("café ****");
    expect(m("café shit")).toBe("café ****"); // English projection, precise with graphemes
  });

  it("invisibles inside a word are inside the mask", () => {
    expect(m("f‍uck")).toBe(MASK);
    expect(m("ز‏فت")).toBe(MASK);
    expect(m("fu﻿ck")).toBe(MASK);
  });

  it("invisibles at the edges of a word stay outside the mask", () => {
    expect(m("​fuck​")).toBe("​****​");
  });

  it("tatweel and harakat inside an Arabic word", () => {
    expect(m("زـفت")).toBe(MASK);
    expect(m("زَفْت")).toBe(MASK);
  });

  it("Arabic letter folding (ة → ه, أ → ا)", () => {
    expect(m("قطة")).toBe(MASK);
    expect(m("x ألف y")).toBe("x **** y");
  });

  it("lowercasing that changes length (İ → i + U+0307) does not shift later positions", () => {
    expect(m("İ fuck")).toBe("İ ****");
    expect(m("İİİ ok fuck ok")).toBe("İİİ ok **** ok");
  });
});

describe("moderate — Greek capital sigma (context-dependent lowercasing)", () => {
  it("a word-final Σ does not force the whole input to be masked", () => {
    // "ΟΔΥΣΣΕΥΣ".toLowerCase() ends in final ς, but one segment alone lowercases Σ to σ.
    expect(m("ΟΔΥΣΣΕΥΣ fuck")).toBe("ΟΔΥΣΣΕΥΣ ****");
    expect(m("ΣΑΣ fuck ΑΣ")).toBe("ΣΑΣ **** ΑΣ");
    expect(m("f u c k ΑΣ")).toBe("**** ΑΣ"); // the spaced projection lowercases too
  });

  it("the σ/ς tolerance keeps the projection precise, not coarse", () => {
    const input = "ΟΔΥΣΣΕΥΣ fuck";
    const pre = preNormalize(input);
    const p = buildProjections(input, { pre, latin: pre.toLowerCase(), arabic: normalizeArabic(pre), spaced: normalizeArabic(pre).toLowerCase() });
    expect(p.latin.coarse).toBe(false);
    expect(p.spaced.coarse).toBe(false);
  });
});

describe("moderate — touching regions", () => {
  it("matches that touch with nothing between them merge into one mask", () => {
    // obscenity finds two adjacent spans here; one mask hides how many words there were.
    expect(m("shitshit")).toBe(MASK);
    expect(m("x shitshit y")).toBe("x **** y");
  });

  it("a character between matches keeps them separate, and is preserved", () => {
    expect(m("shit​shit")).toBe("****​****");
  });
});

describe("moderate — combinations", () => {
  it("harakat + tatweel + ZWJ in one Arabic word", () => {
    expect(m("اليوم زَـ‍فت جدا")).toBe("اليوم **** جدا");
  });

  it("a fullwidth stretched word", () => {
    expect(m("ｆｕｕｕｃｋ!")).toBe("****!");
  });

  it("mixed-script sentences", () => {
    expect(m("هذا اليوم fuck رائع")).toBe("هذا اليوم **** رائع");
    expect(m("great قطة day, 5ara")).toBe("great **** day, ****");
  });

  it("the English matcher's own spans (leetspeak, stretching)", () => {
    expect(m("sh!t and a$$")).toBe("**** and ****");
    expect(m("shiiiit")).toBe(MASK);
  });
});

describe("moderate — emoji and surrogate pairs", () => {
  it("emoji around a match are preserved", () => {
    expect(m("👍👍fuck👍👍")).toBe("👍👍****👍👍");
    expect(m("🇸🇦fuck🇸🇦")).toBe("🇸🇦****🇸🇦");
    expect(m("👨‍👩‍👧 fuck")).toBe("👨‍👩‍👧 ****");
  });

  it("astral characters before a match do not shift it", () => {
    expect(m("𝔸𝔹 😀😀 fuck")).toBe("𝔸𝔹 😀😀 ****");
  });

  it("never emits a lone surrogate", () => {
    for (const t of ["😀fuck😀", "f😀u c k", "\uD83D fuck", "fuck\uDE00", "𝒻𝓊𝒸𝓀"]) {
      const out = m(t);
      if (wellFormed(t)) expect(wellFormed(out), JSON.stringify(t)).toBe(true);
    }
  });
});

describe("moderate — which tiers are masked", () => {
  const both = createFilter({ ...LISTS, mask: "both" });
  const blockOnly = createFilter({ ...LISTS, mask: "block" });
  const flagOnly = createFilter({ ...LISTS, mask: "flag" });

  it('"both" is the default', () => {
    expect(m("fuck this shit")).toBe(both.moderate("fuck this shit").masked);
  });

  it('"block" masks block-list words only', () => {
    expect(blockOnly.moderate("fuck this shit").masked).toBe("**** this shit");
  });

  it('"flag" masks flag-tier matches only', () => {
    expect(flagOnly.moderate("fuck this shit").masked).toBe("fuck this ****");
  });

  it('a block word that ALSO matches a flag pattern is a block region, so "flag" leaves it', () => {
    // زفت is in arBlock, and arBlock is compiled into the flag parity patterns too.
    expect(flagOnly.moderate("هذا زفت").masked).toBe("هذا زفت");
    expect(blockOnly.moderate("هذا زفت").masked).toBe("هذا ****");
  });

  it("overlapping regions merge, and the merged region takes the highest tier", () => {
    // A flag-tier span that STARTS BEFORE and overlaps a block word: one region, tier block.
    const english = { hasMatch: (t: string) => t.includes("zz"), spans: () => [{ start: 0, end: 7 }] };
    const flagMask = createFilter({ enBlock: ["fuck"], english, mask: "flag" });
    const blockMask = createFilter({ enBlock: ["fuck"], english, mask: "block" });
    expect(flagMask.moderate("zz fuck ok").masked).toBe("zz fuck ok");
    expect(blockMask.moderate("zz fuck ok").masked).toBe("**** ok");
  });

  it("the verdict does not depend on the mask setting", () => {
    for (const f of [both, blockOnly, flagOnly]) expect(f.moderate("fuck this shit").verdict).toEqual({ action: "block" });
  });

  it("rejects an unknown mask setting", () => {
    expect(() => createFilter({ mask: "all" as never })).toThrow(RangeError);
  });
});

describe("moderate — English matchers", () => {
  it("a custom matcher without spans still flags, but nothing is masked", () => {
    const f = createFilter({ english: { hasMatch: (t) => t.includes("zonk") } });
    expect(f.moderate("a zonk here")).toEqual({ verdict: { action: "flag", source: "en" }, masked: "a zonk here" });
  });

  it("bad spans from a custom matcher are dropped; moderate never crashes or disagrees with classify", () => {
    const hasMatch = (t: string) => t.includes("zonk");
    const bad: Array<() => unknown> = [
      () => [{ start: -1, end: 2 }],
      () => [{ start: 0, end: 999 }],
      () => [{ start: Number.NaN, end: 3 }],
      () => [{ start: 3, end: 3 }],
      () => [{ start: 1.5, end: 3 }],
      () => [null, "x", { start: "0", end: "4" }],
      () => "not an array",
      () => {
        throw new Error("matcher bug");
      },
    ];
    for (const spans of bad) {
      const f = createFilter({ english: { hasMatch, spans: spans as never } });
      const r = f.moderate("a zonk here");
      expect(r.verdict).toEqual(f.classify("a zonk here"));
      expect(r.masked).toBe("a zonk here");
    }
  });

  it("valid spans survive alongside invalid ones", () => {
    const f = createFilter({
      english: { hasMatch: (t) => t.includes("zonk"), spans: () => [{ start: -5, end: 1 }, { start: 2, end: 6 }] },
    });
    expect(f.moderate("a zonk here").masked).toBe("a **** here");
  });

  it("a custom matcher with spans is masked through the index map", () => {
    const f = createFilter({
      english: {
        hasMatch: (t) => t.includes("zonk"),
        spans: (t) => [...t.matchAll(/zonk/g)].map((x) => ({ start: x.index, end: x.index + 4 })),
      },
    });
    expect(f.moderate("ｚｏｎｋ​ zonk").masked).toBe("****​ ****");
  });
});

describe("units — projections and the fallback", () => {
  it("segments are grapheme clusters, so emoji sequences are never split", () => {
    expect(segmentBounds("a👨‍👩b")).toEqual([[0, 1], [1, 6], [6, 7]]);
  });

  it("each projection's text equals the whole-string transform", () => {
    const input = "Ａ ﷺ ة İ‍ َ 😀";
    const pre = preNormalize(input);
    const whole = { pre, latin: pre.toLowerCase(), arabic: normalizeArabic(pre), spaced: normalizeArabic(pre).toLowerCase() };
    const p = buildProjections(input, whole);
    for (const k of ["pre", "latin", "arabic", "spaced"] as const) {
      expect(p[k].text).toBe(whole[k]);
      expect(p[k].coarse).toBe(false);
    }
  });

  it("falls back to a coarse whole-input mapping when per-segment transforms do not concatenate", () => {
    const input = "abc def";
    const p = buildProjections(input, { pre: "DIFFERENT", latin: "x", arabic: "y", spaced: "z" });
    expect(p.pre.coarse).toBe(true);
    expect(p.pre.toOriginal(2, 4)).toEqual([0, input.length]);
  });
});

describe("runtimes without Intl.Segmenter", () => {
  it("the package still loads and classifies; moderate falls back to code points", async () => {
    vi.resetModules();
    vi.stubGlobal("Intl", { ...Intl, Segmenter: undefined });
    try {
      const fresh = await import("../src");
      const f = fresh.createFilter(LISTS);
      expect(f.classify("what a fuck day")).toEqual({ action: "block" });
      expect(f.moderate("what a fuck day 😀").masked).toBe("what a **** day 😀"); // no split surrogate
      expect(f.moderate("زَفت!").masked).toBe("****!"); // harakat transform stays per code point
      // A combining hamza is stripped as harakat per code point, so this still aligns precisely.
      expect(f.moderate("x ألف").masked).toBe("x ****");
      // e + U+0301 composes to é only across two code points: the English projection fails
      // the per-segment check, so its hit masks coarsely (everything), never a wrong range.
      expect(f.moderate("café shit").masked).toBe(MASK);
      // With graphemes available the same input is precise (asserted outside this block too).
    } finally {
      vi.unstubAllGlobals();
      vi.resetModules();
    }
  });
});

describe("moderate — properties over the seeded corpus", () => {
  const f = createFilter(GOLDEN_CONFIG);
  const inputs = goldenInputs();

  it("verdict is identical to classify for every input", () => {
    let diffs = 0;
    for (const t of inputs) if (JSON.stringify(f.moderate(t).verdict) !== JSON.stringify(f.classify(t))) diffs++;
    expect(diffs).toBe(0);
  });

  it("allow ⇒ masked is the input; masked is well-formed; only MASK is inserted, in order", () => {
    for (const t of inputs) {
      const { verdict, masked } = f.moderate(t);
      if (verdict.action === "allow") {
        expect(masked).toBe(t);
        continue;
      }
      if (wellFormed(t)) expect(wellFormed(masked)).toBe(true);
      // Every piece between masks is copied from the input, in order, with nothing invented.
      const pieces = masked.split(MASK);
      let cursor = 0;
      pieces.forEach((piece, i) => {
        const at = i === 0 ? 0 : t.indexOf(piece, cursor);
        expect(at, JSON.stringify(t)).toBeGreaterThanOrEqual(cursor);
        if (i === 0) expect(t.startsWith(piece)).toBe(true);
        if (i === pieces.length - 1) expect(t.endsWith(piece)).toBe(true);
        cursor = at + piece.length;
      });
    }
  });

  it("a fully masked text no longer contains anything a token-based check matched", () => {
    // English is excluded here: obscenity is fuzzy and may legitimately read a match
    // across the mask's boundary. Everything token-based must be gone.
    const tokenOnly = createFilter({ ...GOLDEN_CONFIG, english: false });
    let leaks = 0;
    for (const t of inputs) {
      const { verdict, masked } = tokenOnly.moderate(t);
      if (verdict.action !== "allow" && tokenOnly.classify(masked).action !== "allow") leaks++;
    }
    expect(leaks).toBe(0);
  });

  it("stays linear on 200k-character inputs", () => {
    for (const t of ["a".repeat(200_000), "ك".repeat(200_000), "a ".repeat(100_000), "fuck ".repeat(40_000)]) {
      const start = performance.now();
      f.moderate(t);
      expect(performance.now() - start).toBeLessThan(3000);
    }
  });
});
