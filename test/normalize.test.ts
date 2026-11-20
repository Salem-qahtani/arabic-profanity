import { describe, expect, it } from "vitest";
import { preNormalize, normalizeArabic, latinTokens, arabicTokens, spacedCandidates } from "../src/normalize";

// Invisible / combining chars used as fixtures (literal code points; the trailing
// // comment on each names it since it renders blank).
const ZWJ = "\u200D";
const ZWSP = "\u200B";
const TATWEEL = "ـ";
const FATHA = "َ";
const SUKUN = "ْ";
const SHADDA = "ّ";
const SUPERSCRIPT_ALEF = "ٰ";

describe("preNormalize", () => {
  it("strips zero-width joiners/spaces and the tatweel", () => {
    expect(preNormalize("f" + ZWJ + "u" + ZWSP + "ck")).toBe("fuck");
    expect(preNormalize("ز" + TATWEEL + "ف" + TATWEEL + "ت")).toBe("زفت");
  });

  it("does NOT collapse repeats (that is per-script, applied in arabicTokens)", () => {
    expect(preNormalize("saaaame")).toBe("saaaame");
    expect(preNormalize("fuuuuck")).toBe("fuuuuck"); // Latin stretch handled by the Tier-1 regex, not here
    expect(preNormalize("cool")).toBe("cool");
    expect(preNormalize("aa")).toBe("aa");
  });

  it("applies NFKC folding (fullwidth compatibility forms → plain ASCII)", () => {
    expect(preNormalize("ｆｕｃｋ")).toBe("fuck"); // ｆｕｃｋ
  });
});

describe("normalizeArabic", () => {
  it("drops harakat (fatha, sukun, shadda, superscript alef)", () => {
    expect(normalizeArabic("ز" + FATHA + "فت")).toBe("زفت");
    expect(normalizeArabic("زف" + SUKUN + "ت")).toBe("زفت");
    expect(normalizeArabic("زفت" + SHADDA)).toBe("زفت");
    expect(normalizeArabic("ز" + SUPERSCRIPT_ALEF + "فت")).toBe("زفت");
  });

  it("unifies alef hamza/madda forms → bare alef", () => {
    expect(normalizeArabic("ألف")).toBe("الف");
    expect(normalizeArabic("إلف")).toBe("الف");
    expect(normalizeArabic("آلف")).toBe("الف");
  });

  it("folds taa marbuta → haa and alef maqsura → yaa", () => {
    expect(normalizeArabic("قطة")).toBe("قطه");
    expect(normalizeArabic("مستشفى")).toBe("مستشفي");
  });
});

describe("tokenizers", () => {
  it("latinTokens lowercases, splits on non-alphanumeric, keeps digits", () => {
    expect(latinTokens("Hello, World! 5ara")).toEqual(["hello", "world", "5ara"]);
  });

  it("arabicTokens folds then splits on non-Arabic-letters (word boundary)", () => {
    expect(arabicTokens("قطة اليوم")).toEqual(["قطه", "اليوم"]);
    expect(arabicTokens("hello world")).toEqual([]); // Latin is not an Arabic token
  });

  it("arabicTokens preserves true run lengths (no collapse — parity matcher needs them)", () => {
    expect(arabicTokens("كسسس")).toEqual(["كسسس"]); // stretch kept intact
    expect(arabicTokens("ممل")).toEqual(["ممل"]); // genuine double kept intact
  });
});

describe("spacedCandidates", () => {
  it("joins a run of ≥ minRun single letters, per script", () => {
    expect(spacedCandidates("f u c k", 3).latin).toEqual(["fuck"]);
    expect(spacedCandidates("ك س ي", 3).arabic).toEqual(["كسي"]);
  });

  it("joins across any separator (punctuation, digits, mixed)", () => {
    expect(spacedCandidates("f.u.c.k", 3).latin).toEqual(["fuck"]);
    expect(spacedCandidates("f-u/c_k", 3).latin).toEqual(["fuck"]);
    expect(spacedCandidates("k 5 s s", 3).latin).toEqual(["k5ss"]); // digits ride Latin
  });

  it("respects the threshold (a run below minRun does not join)", () => {
    expect(spacedCandidates("f u", 3)).toEqual({ latin: [], arabic: [] });
    expect(spacedCandidates("ك س", 3)).toEqual({ latin: [], arabic: [] });
    expect(spacedCandidates("f u", 2).latin).toEqual(["fu"]); // threshold is a param
  });

  it("a multi-char word or a cross-script letter breaks the run (no false fuse)", () => {
    expect(spacedCandidates("a word b", 3)).toEqual({ latin: [], arabic: [] });
    expect(spacedCandidates("ك abc س", 3)).toEqual({ latin: [], arabic: [] }); // Latin word between
    expect(spacedCandidates("ك a س", 3)).toEqual({ latin: [], arabic: [] }); // single Latin between
  });

  it("normalizes like the tokenizers (lowercase Latin, fold Arabic)", () => {
    expect(spacedCandidates("F U C K", 3).latin).toEqual(["fuck"]);
    expect(spacedCandidates("ق ط ة", 3).arabic).toEqual(["قطه"]); // ة folded → ه
  });

  it("collects multiple independent runs", () => {
    expect(spacedCandidates("f u c k and ك س ي", 3)).toEqual({ latin: ["fuck"], arabic: ["كسي"] });
  });
});
