import { describe, expect, it } from "vitest";
import { preNormalize, arabicTokens, latinTokens } from "../src/normalize";

// Directional marks — LRM (U+200E) / RLM (U+200F). Invisible, common in real bidi
// Arabic/English text, and once a working evasion: a mark mid-word split the token and
// slipped a blocked word past the whole-word match. They are now in the invisible-strip
// set alongside ZWSP/ZWNJ/ZWJ; these tests pin that fix.
const LRM = "\u200E";
const RLM = "\u200F";

describe("preNormalize — directional marks (LRM/RLM) are stripped", () => {
  it("an RLM injected mid-word is removed", () => {
    expect(preNormalize("ز" + RLM + "فت")).toBe("زفت");
  });

  it("an LRM injected mid-word is removed", () => {
    expect(preNormalize("ز" + LRM + "فت")).toBe("زفت");
  });
});

describe("arabicTokens — RLM/LRM must not split a word once the pre-pass has run", () => {
  it("an RLM-injected word survives as one token through preNormalize → arabicTokens", () => {
    // The tokenizers receive ALREADY-preNormalize'd text. If a bidi mark survived the
    // pre-pass it would split 'زفت' into ['ز','فت'] and evade a whole-word list match.
    expect(arabicTokens(preNormalize("ز" + RLM + "فت"))).toEqual(["زفت"]);
  });
});

describe("latinTokens — directional marks around (not inside) Latin words are harmless", () => {
  it("RLM/LRM adjacent to a Latin word still tokenizes the word correctly", () => {
    expect(latinTokens(LRM + "fuck" + RLM)).toEqual(["fuck"]);
  });
});
