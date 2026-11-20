import { describe, expect, it } from "vitest";
import { createFilter } from "../src";

// Gap-fill suite with its OWN fixtures. enBlock is chosen so that
// two entries (nigger/faggot) carry a legitimately doubled letter,
// which matters for the stretch tests below.
const { classify: classifyText } = createFilter({
  enBlock: ["fuck", "cunt", "nigger", "faggot"],
  arBlock: ["زفت", "خرا"],
  arFlag: ["مستشفي", "قطه"],
  arabiziFlag: ["5ara", "t7an"],
  tokenWhitelist: ["badword", "زفتي"],
  enWhitelist: ["cockpit"],
});

describe("classifyText — mixed-script input", () => {
  it("an English Tier-1 term embedded in an otherwise-Arabic sentence still blocks", () => {
    expect(classifyText("هذا اليوم fuck رائع جدا")).toEqual({ action: "block" });
  });

  it("an Arabic Tier-1 term embedded in an otherwise-English sentence still blocks", () => {
    expect(classifyText("what a زفت day")).toEqual({ action: "block" });
  });

  it("an Arabic Tier-2 term embedded in clean English still flags", () => {
    expect(classifyText("great مستشفى day, loved it")).toEqual({
      action: "flag",
      source: "ar",
    });
  });

  it("clean mixed-script text (no hits in either script) allows", () => {
    expect(classifyText("هذا اليوم رائع, a wonderful day").action).toBe("allow");
  });
});

describe("classifyText — directional marks (RLM/LRM) cannot split an Arabic Tier-1 word", () => {
  it("an RLM injected mid-word still blocks (the mark is stripped, so the token stays whole)", () => {
    const RLM = "\u200F";
    expect(classifyText("ز" + RLM + "فت")).toEqual({ action: "block" });
  });
});

describe("classifyText — whitelist co-occurring with a genuine hit", () => {
  it("a whitelisted English token next to a Tier-1 term still blocks the term", () => {
    // 'badword' is whitelisted and must be skipped, but 'fuck' is not — block wins.
    expect(classifyText("that badword day was fuck")).toEqual({ action: "block" });
  });

  it("a whitelisted Arabic token next to a Tier-1 Arabic term still blocks", () => {
    expect(classifyText("زفتي و خرا")).toEqual({ action: "block" });
  });

  it("a whitelisted Arabic token alone allows (sanity check)", () => {
    expect(classifyText("زفتي جدا").action).toBe("allow");
  });

  it("whitelisting one Arabic token does not blanket-allow a different flagged token in the same text", () => {
    // 'زفتي' is whitelisted; 'قطه' is a distinct ar-flag token — must still flag.
    expect(classifyText("زفتي و قطه").action).toBe("flag");
  });
});

describe("classifyText — stretched Latin Tier-1 matching (letter-run regex)", () => {
  it("a doubled-letter Tier-1 term stretched to 3+ still blocks", () => {
    // 'faggot'/'nigger' carry a legit double; the letter-run regex (/^f+a+g+g+o+t+$/,
    // /^n+i+g+g+e+r+$/) matches any stretch of every letter, so these block.
    expect(classifyText("you fagggot")).toEqual({ action: "block" });
    expect(classifyText("you niggggger")).toEqual({ action: "block" });
  });

  it("a non-doubled Tier-1 term stretched past 2 also blocks (the fixed bug)", () => {
    // 'fuck' has no doubled letter; the old 3+→2 collapse left 'fuuck' (unmatched).
    // The letter-run regex /^f+u+c+k+$/ blocks any stretch → 'fuuuck' now blocks.
    expect(classifyText("you fuuuck")).toEqual({ action: "block" });
    expect(classifyText("you fuckkk")).toEqual({ action: "block" });
  });

  it("the regex does NOT over-match a legit word one letter short of a block term", () => {
    // 'niger' (the country/river) collapses to nothing under our rules and needs two
    // g's to hit /^n+i+g+g+e+r+$/ — so it must stay clean, unlike a collapse-to-1 fix.
    expect(classifyText("travelled to niger").action).not.toBe("block");
    expect(classifyText("niger").action).not.toBe("block");
  });
});

describe("classifyText — NFKC evasion via fullwidth digits (Arabizi)", () => {
  it("a fullwidth-digit Arabizi spelling folds to the ASCII digit and still flags", () => {
    // U+FF15 (fullwidth '5') NFKC-folds to ASCII '5' before tokenizing.
    expect(classifyText("５ara").action).toBe("flag");
  });
});

describe("classifyText — Arabizi token boundaries with digits", () => {
  it("a digit-bearing Arabizi term embedded with no separator inside a longer token does not match (whole-token only)", () => {
    expect(classifyText("candy5ara").action).toBe("allow");
    expect(classifyText("05ara").action).toBe("allow");
  });

  it("uppercase Arabizi is lowercased before matching", () => {
    expect(classifyText("5ARA").action).toBe("flag");
  });

  it("punctuation at the token edge does not block the match", () => {
    expect(classifyText("what, 5ara! honestly").action).toBe("flag");
  });
});

describe("classifyText — EN_WHITELIST phrase merge (obscenity matcher)", () => {
  it("a term genuinely fuzzy-flagged by obscenity's own dataset (not its built-in whitelist) is exempt once merged into EN_WHITELIST", () => {
    // Verified against the real obscenity dataset (no custom whitelist): "the
    // cockpit was small" fuzzy-matches by default — unlike "Scunthorpe"/"assassin"
    // which obscenity ALREADY whitelists natively (that's what the base suite
    // tests). This proves our own EN_WHITELIST merge path, not obscenity's.
    expect(classifyText("the cockpit was small").action).toBe("allow");
  });
});

describe("classifyText — length / performance", () => {
  it("handles a 2,000-character input without error", () => {
    const long = "great day ".repeat(200).slice(0, 2000); // 2,000 chars, clean
    expect(classifyText(long).action).toBe("allow");
  });

  it("a block term buried in a very long clean text is still found", () => {
    const long = "great day ".repeat(150) + "fuck" + " more words".repeat(150);
    expect(classifyText(long)).toEqual({ action: "block" });
  });

  it("does not hang on a very long single-character-repeat string (repeat-collapse regex)", () => {
    const start = performance.now();
    const long = "a".repeat(200_000);
    const verdict = classifyText(long);
    const elapsed = performance.now() - start;
    expect(verdict.action).toBe("allow");
    expect(elapsed).toBeLessThan(2000);
  });

  it("does not hang on a very long single-character Arabic run (parity regex ReDoS check)", () => {
    const start = performance.now();
    const long = "ك".repeat(200_000); // one giant Arabic token → tested against parity patterns
    const verdict = classifyText(long);
    const elapsed = performance.now() - start;
    expect(verdict.action).toBe("allow");
    expect(elapsed).toBeLessThan(2000);
  });

  it("does not hang on a long run of spaced single characters (separator-join)", () => {
    const start = performance.now();
    const long = "a ".repeat(100_000); // 100k single-char tokens → one big joined candidate
    const verdict = classifyText(long);
    const elapsed = performance.now() - start;
    expect(verdict.action).toBe("allow");
    expect(elapsed).toBeLessThan(2000);
  });

  it("does not hang on a long input with no word boundaries at all (worst case for tokenizers)", () => {
    const start = performance.now();
    const long = "x".repeat(100_000);
    classifyText(long);
    expect(performance.now() - start).toBeLessThan(2000);
  });
});

describe("classifyText — emoji / non-text input", () => {
  it("emoji-only input allows", () => {
    expect(classifyText("😀😀😀").action).toBe("allow");
  });

  it("a multi-codepoint (ZWJ-joined) emoji sequence does not crash or false-positive", () => {
    // Family emoji joined by ZWJ (U+200D) — also exercises the shared invisible
    // stripping pass on a real-world ZWJ use case, not just an evasion fixture.
    expect(classifyText("👨\u200D👩\u200D👧\u200D👦 great family photo").action).toBe("allow");
  });

  it("a block term surrounded by emoji is still caught (emoji act as separators)", () => {
    expect(classifyText("👍👍fuck👍👍")).toEqual({ action: "block" });
  });
});

describe("classifyText — verdict shape completeness", () => {
  it("allow carries only the action field", () => {
    expect(Object.keys(classifyText("a lovely day"))).toEqual(["action"]);
  });

  it("flag carries only action + a known source", () => {
    const verdict = classifyText("مستشفى");
    expect(verdict.action).toBe("flag");
    if (verdict.action === "flag") {
      expect(Object.keys(verdict)).toEqual(["action", "source"]);
      expect(["en", "ar", "arabizi"]).toContain(verdict.source);
    }
  });
});
