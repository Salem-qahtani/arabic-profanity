import { describe, expect, it } from "vitest";
import { createFilter } from "../src";

// Deterministic list fixtures — benign real-word Arabic tokens (زفت "tar", قطة "cat",
// ألف "thousand", مل) used purely as strings, so the Arabic mechanics are proven without
// shipping a real list. English Tier-1 is a fixture too.
const { classify: classifyText } = createFilter({
  enBlock: ["fuck", "badword"],
  arBlock: ["زفت"],
  arFlag: ["الف", "قطه", "مستشفي", "مل", "كس"],
  arabiziFlag: ["5ara", "koss"],
  tokenWhitelist: ["badword"],
  enWhitelist: [],
});

const ZWJ = "\u200D";
const TATWEEL = "ـ";
const FATHA = "َ";

describe("classifyText — English", () => {
  it("Tier-1 exact term → block", () => {
    expect(classifyText("what a fuck")).toEqual({ action: "block" });
  });

  it("Tier-1 stretched term (letter-run regex) → block", () => {
    // Single-letter stretch of 'fuck'. The per-word letter-run
    // regex (/^f+u+c+k+$/) blocks these; a collapse rule could not without corrupting
    // the block list.
    expect(classifyText("fuckkk")).toEqual({ action: "block" });
    expect(classifyText("fuuuuck")).toEqual({ action: "block" });
    expect(classifyText("what a fuuuuuuck")).toEqual({ action: "block" });
  });

  it("Tier-2 obscenity (not in Tier-1) → flag", () => {
    expect(classifyText("this is shit").action).toBe("flag");
    expect(classifyText("sh!t").action).toBe("flag"); // symbol substitution
    expect(classifyText("a$$").action).toBe("flag");
  });

  it("a stretched Tier-2 word still flags (obscenity collapses duplicates itself)", () => {
    // Load-bearing for dropping the shared 3+→2 pre-pass: preNormalize no longer
    // collapses, so a stretched non-Tier-1 profanity reaches the matcher un-collapsed
    // and must still flag via obscenity's own duplicate-collapse transformer.
    expect(classifyText("this is shiiiiit").action).toBe("flag");
  });

  it("zero-width inside an English word is defused by the shared pre-pass", () => {
    // f<ZWJ>uck → 'fuck' → matches Tier-1 exactly → block (proves the pre-pass
    // runs before the English matcher, not only on the Arabic path).
    expect(classifyText("f" + ZWJ + "uck")).toEqual({ action: "block" });
  });

  it("obscenity false positives stay clean (its built-in whitelist)", () => {
    expect(classifyText("Scunthorpe").action).toBe("allow");
    expect(classifyText("assassin").action).toBe("allow");
    expect(classifyText("this is a classic novel").action).toBe("allow");
  });
});

describe("classifyText — Arabic", () => {
  it("Tier-1 term → block; Tier-2 term → flag", () => {
    expect(classifyText("زفت")).toEqual({ action: "block" });
    expect(classifyText("قطه").action).toBe("flag");
  });

  it("harakat and tatweel are stripped before matching", () => {
    expect(classifyText("ز" + FATHA + "فت")).toEqual({ action: "block" });
    expect(classifyText("ز" + TATWEEL + "فت")).toEqual({ action: "block" });
  });

  it("zero-width injected mid-word still matches", () => {
    expect(classifyText("ز" + ZWJ + "فت")).toEqual({ action: "block" });
  });

  it("letter-form evasion is folded (alef hamza, taa marbuta, alef maqsura)", () => {
    expect(classifyText("ألف").action).toBe("flag"); // أ→ا → الف
    expect(classifyText("قطة").action).toBe("flag"); // ة→ه → قطه
    expect(classifyText("مستشفى").action).toBe("flag"); // ى→ي → مستشفي
  });

  it("matches whole words only, never substrings", () => {
    // 'مل' is flagged, but it appears inside 'الكامل' / 'جميل' — must NOT match.
    expect(classifyText("جميل جدا").action).toBe("allow");
  });

  it("a clean doubled-letter word is not matched by a single-letter entry (parity excludes exactly-2)", () => {
    // 'مل' → /^م(?:م{2,})?ل(?:ل{2,})?$/ : a single-م entry accepts 1 or ≥3 م, never
    // exactly 2 — so the genuine double 'ممل' does not match. This is the guarantee.
    expect(classifyText("اليوم ممل").action).toBe("allow");
  });

  it("a 3+ stretched flag word is caught (parity)", () => {
    expect(classifyText("كسسسس").action).toBe("flag"); // كس stretched → flag
    expect(classifyText("what a كسسس day").action).toBe("flag");
  });

  it("a 3+ stretched BLOCK word is flagged, not blocked (flag parity over AR_BLOCK ∪ AR_FLAG)", () => {
    // 'زفت' is block-only (exact); stretched 'زفتتت' misses exact-block and is caught
    // by the flag parity → flag, never a silent block.
    expect(classifyText("زفتتت").action).toBe("flag");
    expect(classifyText("زفت").action).toBe("block"); // clean form still hard-blocks
  });

  it("an exactly-2 stretch of a single-letter word is a documented miss (parity excludes 2)", () => {
    // 'كسس' (exactly 2 س) is the known residual gap — treated as a genuine double, so it
    // is NOT flagged. No worse than before the fix (all stretches missed then).
    expect(classifyText("كسس").action).toBe("allow");
  });

  it("clean Arabic incl. nationality/identity words → allow (no identity matching)", () => {
    expect(classifyText("الطعام السعودي رائع والشاي الهندي ممتاز").action).toBe("allow");
  });
});

describe("classifyText — Arabizi", () => {
  it("Latin+digit Arabizi spelling → flag", () => {
    expect(classifyText("5ara").action).toBe("flag");
    expect(classifyText("what 5ara day").action).toBe("flag");
  });

  it("a stretched Arabizi word → flag (rides the English {n,} form)", () => {
    expect(classifyText("kosss").action).toBe("flag"); // koss stretched
    expect(classifyText("kossssss day").action).toBe("flag");
  });
});

describe("classifyText — separator-join (spaced evasion)", () => {
  it("a run of ≥3 spaced letters is joined and flagged", () => {
    expect(classifyText("f u c k").action).toBe("flag"); // was a clean miss before
    expect(classifyText("what f u c k day").action).toBe("flag");
    expect(classifyText("ق ط ه").action).toBe("flag"); // spaced ar-flag word
  });

  it("joins across punctuation separators too", () => {
    expect(classifyText("f.u.c.k").action).toBe("flag");
    expect(classifyText("f-u/c_k").action).toBe("flag");
  });

  it("a spaced Tier-1 word → flag, NOT block (join is Tier-2 only)", () => {
    expect(classifyText("f u c k")).toEqual({ action: "flag", source: "en" });
    expect(classifyText("ز ف ت")).toEqual({ action: "flag", source: "ar" }); // زفت is ar-block
  });

  it("a run below the threshold does not join", () => {
    expect(classifyText("f u").action).toBe("allow");
    expect(classifyText("ك س").action).toBe("allow");
  });

  it("does not fuse across a multi-char word or a cross-script letter", () => {
    expect(classifyText("a word b").action).toBe("allow");
    expect(classifyText("ك abc س").action).toBe("allow"); // Latin word between → no fuse
    expect(classifyText("ك a س").action).toBe("allow");
  });

  it("a joined candidate that is whitelisted does not fire", () => {
    // 'badword' is Tier-1 AND whitelisted → the joined 'badword' is skipped.
    expect(classifyText("b a d w o r d").action).toBe("allow");
  });

  it("a partial split (not fully spaced) is a documented miss", () => {
    // Only fully-spaced runs join. Arabic has no fuzzy tier, so a partially-split flag
    // word slips (كس split كـ+س would need a 2-run anyway; قطه split as قط+ه misses).
    // (English partial splits like 'fu ck' may still be caught by obscenity's own pass.)
    expect(classifyText("قط ه").action).toBe("allow");
  });
});

describe("classifyText — whitelist, precedence, shape", () => {
  it("a whitelisted token is exempt from BOTH tiers", () => {
    // 'badword' is in the Tier-1 list AND the token whitelist → allow.
    expect(classifyText("badword").action).toBe("allow");
  });

  it("Tier-1 wins when a text hits both tiers", () => {
    // 'fuck' (Tier-1) + 'shit' (Tier-2) → block, not flag.
    expect(classifyText("fuck this shit")).toEqual({ action: "block" });
  });

  it("a block verdict carries no matched term / reason / spans", () => {
    expect(classifyText("fuck")).toEqual({ action: "block" });
    expect(Object.keys(classifyText("fuck"))).toEqual(["action"]);
  });

  it("clean English → allow", () => {
    expect(classifyText("This book was a masterpiece.").action).toBe("allow");
  });

  it("empty / whitespace → allow", () => {
    expect(classifyText("").action).toBe("allow");
    expect(classifyText("   ").action).toBe("allow");
  });
});
