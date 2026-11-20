import { describe, expect, it } from "vitest";
import { createFilter, MASK, type FilterConfig } from "../src";
import { segmentBounds } from "../src/units";

const LISTS: FilterConfig = {
  enBlock: ["fuck", "fiat", "kg", "km", "xii", "ab"],
  arBlock: ["زفت"],
  arFlag: ["الف", "قطه", "عليه"],
  arabiziFlag: ["5ara"],
};
const f = createFilter(LISTS);
const m = (t: string) => f.moderate(t).masked;
const wellFormed = (s: string) => !/[\uD800-\uDFFF]/u.test(s);

/** Check structural invariants; returns an error string or null. */
function check(filter: ReturnType<typeof createFilter>, input: string): string | null {
  const r = filter.moderate(input);
  const c = filter.classify(input);
  if (JSON.stringify(r.verdict) !== JSON.stringify(c)) return "verdict!=classify";
  if (r.verdict.action === "allow" && r.masked !== input) return "allow but masked";
  if (wellFormed(input) && !wellFormed(r.masked)) return "lone surrogate";
  if (r.masked === input) return null;
  if (input.includes("*")) return null;
  const pieces = r.masked.split(MASK);
  if (pieces.length < 2) return "changed without MASK";
  const first = pieces[0]!;
  const last = pieces[pieces.length - 1]!;
  if (!input.startsWith(first)) return "prefix not preserved";
  if (!input.endsWith(last) || first.length + last.length > input.length) return "suffix not preserved";
  const bounds = new Set<number>([0, input.length]);
  for (const [s, e] of segmentBounds(input)) {
    bounds.add(s);
    bounds.add(e);
  }
  if (!bounds.has(first.length)) return "start of first region splits a grapheme";
  if (!bounds.has(input.length - last.length)) return "end of last region splits a grapheme";
  let at = first.length;
  const end = input.length - last.length;
  for (const p of pieces.slice(1, -1)) {
    const i = input.indexOf(p, at);
    if (i < 0 || i + p.length > end) return "middle piece not found in order";
    at = i + p.length;
  }
  return null;
}

describe("adversarial: hand-picked positions", () => {
  const cases: Array<[string, string, string]> = [
    ["match at index 0", "fuck day", "**** day"],
    ["match at very end", "day fuck", "day ****"],
    ["entire input", "fuck", "****"],
    ["adjacent matches via spaces", "fuck fuck fuck", "**** **** ****"],
    ["CRLF around match", "a\r\nfuck\r\nb", "a\r\n****\r\nb"],
    ["fi ligature then match", "ﬁ fuck", "ﬁ ****"],
    ["match then ligature", "fuck ﬁ", "**** ﬁ"],
    ["half before match", "½ fuck", "½ ****"],
    ["superscript before and after", "x² fuck ²y", "x² **** ²y"],
    ["circled digit adjacent (NFKC gives 1fuck1; English matcher spans the substring)", "①fuck①", "①****①"],
    ["kg expansion exact word", "㎏", "****"],
    ["km expansion", "a ㎞ b", "a **** b"],
    ["Roman numeral XII", "Ⅻ ok", "**** ok"],
    ["base + acute composes, outside match", "é fuck", "é ****"],
    ["Greek capital sigma is tolerated (σ/ς swap only): masked precisely", "ΣΑΣ fuck ΑΣ", "ΣΑΣ **** ΑΣ"],
    ["Greek lowercase (no mismatch) maps precisely", "σας fuck ας", "σας **** ας"],
    ["Hangul jamo neighbours", "한 fuck", "한 ****"],
    ["dotted I before", "İ fuck", "İ ****"],
    ["dotted I after", "fuck İ", "**** İ"],
    ["ZWJ emoji before", "\u{1F468}\u200D\u{1F469}\u200D\u{1F467} fuck", "\u{1F468}\u200D\u{1F469}\u200D\u{1F467} ****"],
    ["flag emoji after", "fuck \u{1F1F8}\u{1F1E6}", "**** \u{1F1F8}\u{1F1E6}"],
    ["harakat zift", "زَفْت", "****"],
    ["arabic letter + harakat neighbour kept", "سَ زفت", "سَ ****"],
    ["spaced latin with dots", "f.u.c.k", "****"],
    ["spaced arabic", "ز ف ت", "****"],
    ["two matches separated only by ZWSP stay two regions, ZWSP preserved", "fuck\u200Bfuck", "****\u200B****"],
    ["empty", "", ""],
  ];
  for (const [name, input, expected] of cases) {
    it(name, () => {
      expect(check(f, input)).toBeNull();
      expect(m(input)).toBe(expected);
    });
  }
});

describe("adversarial: grapheme integrity", () => {
  it("never splits a match that shares a cluster with a combining mark / modifier", () => {
    for (const s of ["fucḱ", "́fuck", "fuck⃣", "x fuck️ y", "fuck\u{1F3FD}", "\u{1F44D}\u{1F3FD}fuck"]) {
      expect(check(f, s), JSON.stringify(s)).toBeNull();
    }
  });
  it("Arabic base + harakat + trailing mark is one unit", () => {
    for (const s of ["زفتَ", "َزفت", "زفتّ ok", "ok زَّفَّتُ"]) {
      expect(check(f, s), JSON.stringify(s)).toBeNull();
    }
  });
  it("a lone surrogate in the INPUT does not crash", () => {
    for (const s of ["\uD83D fuck", "fuck \uDE00", "😀\uD83D"]) {
      expect(() => f.moderate(s)).not.toThrow();
      expect(f.moderate(s).verdict).toEqual(f.classify(s));
    }
  });
});

describe("adversarial: whole-string vs per-segment lowercasing (Greek sigma)", () => {
  it("Greek final sigma: invariants hold", () => {
    const g = createFilter({ enBlock: ["fuck"], english: false }); // Greek list entries are rejected: tokens are a-z0-9
    for (const s of ["ΑΣ", "ΟΔΥΣΣΕΑΣ", "ΑΣ ΑΣ", "ΑΣ́", "Σ", "ΑΣΑΣ", "xΑΣ"]) {
      expect(check(g, s), JSON.stringify(s)).toBeNull();
    }
  });
  it("capital sigma near a match keeps the verdict identical and masks precisely", () => {
    const inp = "hi ΣΑΣ fuck 😀";
    const r = f.moderate(inp);
    expect(r.verdict).toEqual(f.classify(inp));
    expect(r.masked).toBe("hi ΣΑΣ **** 😀");
  });
});

describe("adversarial: mask tiers", () => {
  const mk = (mask: "block" | "flag" | "both") => createFilter({ ...LISTS, mask });
  it("block-only / flag-only / both", () => {
    const s = "fuck and 5ara and قطه";
    expect(mk("block").moderate(s).masked).toBe("**** and 5ara and قطه");
    expect(mk("flag").moderate(s).masked).toBe("fuck and **** and ****");
    expect(mk("both").moderate(s).masked).toBe("**** and **** and ****");
  });
  it("verdict independent of tier", () => {
    for (const s of ["fuck", "5ara", "x", "قطه", "fuck 5ara"]) {
      expect(mk("flag").moderate(s).verdict).toEqual(mk("block").moderate(s).verdict);
      expect(mk("both").moderate(s).verdict).toEqual(mk("both").classify(s));
    }
  });
  it("flag-only mode never reveals-by-omission a block word inside a spaced flag region", () => {
    // 'fuck' alone is block; the spaced-join candidate over "f u c k" is flag.
    const flagOnly = mk("flag").moderate("f u c k");
    expect(flagOnly.masked).toBe(MASK);
    expect(mk("block").moderate("f u c k").masked).toBe("f u c k");
  });
});

describe("adversarial: long and degenerate inputs", () => {
  it("long clean and long dirty", () => {
    const clean = "hello world ".repeat(20000);
    expect(m(clean)).toBe(clean);
    const dirty = "xx fuck ".repeat(20000);
    expect(m(dirty)).toBe("xx **** ".repeat(20000));
  });
  it("thousands of combining marks inside a match", () => {
    const s = "f" + "́".repeat(5000) + "uck";
    expect(check(f, s)).toBeNull();
  });
  it("only invisibles / separators", () => {
    for (const s of ["\u200B\u200B", "\uFEFF", "ــ", " ", "\r\n"]) expect(m(s)).toBe(s);
  });
});

describe("fuzz: seeded invariants", () => {
  const ALPHA = [
    "f", "u", "c", "k", "F", "U", " ", ".", "-", "a", "b", "x", "ﬁ", "ﬀ", "㎏", "㎞", "½", "ﷺ", "Ⅻ", "²", "①",
    "́", "ٔ", "ٕ", "ٓ", "\u200B", "\u200D", "\u200F", "\uFEFF", "ـ",
    "İ", "Σ", "ς", "σ", "ᄒ", "ᅡ", "ᆫ", "\r", "\n",
    "\u{1F468}", "\u{1F469}", "\u{1F1F8}", "\u{1F1E6}", "\u{1F3FD}", "️",
    "ز", "ف", "ت", "أ", "ا", "ل", "ق", "ط", "ة", "ه", "ى", "ي", "ع", "َ", "ّ", "5", "r",
  ];
  function rng(seed: number) {
    let s = seed >>> 0;
    return () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 2 ** 32);
  }
  const filters: Array<[string, ReturnType<typeof createFilter>]> = [
    ["both", createFilter(LISTS)],
    ["block", createFilter({ ...LISTS, mask: "block" })],
    ["flag", createFilter({ ...LISTS, mask: "flag", spacedMinRun: 2 })],
    ["noEnglish", createFilter({ ...LISTS, english: false })],
  ];
  it("random strings", () => {
    const rand = rng(12345);
    const failures: string[] = [];
    for (const [name, filt] of filters) {
      for (let i = 0; i < 15000; i++) {
        const len = 1 + Math.floor(rand() * 14);
        let s = "";
        for (let j = 0; j < len; j++) s += ALPHA[Math.floor(rand() * ALPHA.length)];
        const err = check(filt, s);
        if (err && failures.length < 10) failures.push(`${name} ${JSON.stringify(s)} -> ${err}`);
      }
    }
    expect(failures).toEqual([]);
  });
  it("profane words embedded in noise", () => {
    const rand = rng(777);
    const words = ["fuck", "f u c k", "f.u.c.k", "زفت", "ز ف ت", "قطه", "قطة", "5ara", "fiat", "ﬁat", "㎏"];
    const noise = ["ﬁ", "㎏", "½", "ﷺ", "Ⅻ", "é", "İ", "\u{1F468}\u200D\u{1F469}\u200D\u{1F467}", "\u{1F1F8}\u{1F1E6}", "\u200B", "ـ", "َ", "\r\n", " ", "ΑΣ", "ٔ"];
    const failures: string[] = [];
    for (let i = 0; i < 30000; i++) {
      let s = "";
      const n = 1 + Math.floor(rand() * 5);
      for (let j = 0; j < n; j++) {
        s += rand() < 0.5 ? noise[Math.floor(rand() * noise.length)] : words[Math.floor(rand() * words.length)];
        if (rand() < 0.5) s += " ";
      }
      const err = check(f, s);
      if (err && failures.length < 10) failures.push(`${JSON.stringify(s)} -> ${err}`);
    }
    expect(failures).toEqual([]);
  });
});
