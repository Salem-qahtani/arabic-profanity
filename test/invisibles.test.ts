import { describe, expect, it } from "vitest";
import { createFilter, MASK } from "../src";
import { preNormalize } from "../src/normalize";

// Characters are built from code points on purpose: invisible characters typed literally
// into source are easy to lose or corrupt in an editor.
const cp = (n: number) => String.fromCodePoint(n);

// One representative per class of Unicode Default_Ignorable_Code_Point the filter strips.
const IGNORABLES: Array<[string, number]> = [
  ["SOFT HYPHEN", 0x00ad],
  ["COMBINING GRAPHEME JOINER", 0x034f],
  ["ARABIC LETTER MARK", 0x061c],
  ["HANGUL CHOSEONG FILLER", 0x115f],
  ["MONGOLIAN FREE VARIATION SELECTOR ONE", 0x180b],
  ["ZERO WIDTH SPACE", 0x200b],
  ["ZERO WIDTH NON-JOINER", 0x200c],
  ["ZERO WIDTH JOINER", 0x200d],
  ["LEFT-TO-RIGHT MARK", 0x200e],
  ["RIGHT-TO-LEFT MARK", 0x200f],
  ["LEFT-TO-RIGHT EMBEDDING", 0x202a],
  ["RIGHT-TO-LEFT OVERRIDE", 0x202e],
  ["WORD JOINER", 0x2060],
  ["INVISIBLE TIMES", 0x2062],
  ["LEFT-TO-RIGHT ISOLATE", 0x2066],
  ["POP DIRECTIONAL ISOLATE", 0x2069],
  ["VARIATION SELECTOR-16", 0xfe0f],
  ["ZERO WIDTH NO-BREAK SPACE / BOM", 0xfeff],
  ["TAG LATIN CAPITAL LETTER A", 0xe0041],
  ["VARIATION SELECTOR-17", 0xe0100],
];

const f = createFilter({ enBlock: ["zonk"], arBlock: ["زفت"], arFlag: ["قطه"], english: false });

describe("default-ignorable characters are stripped everywhere", () => {
  it.each(IGNORABLES)("%s inside a word", (_name, code) => {
    const z = cp(code);
    expect(preNormalize("a" + z + "b")).toBe("ab");
    // Inside a word they can no longer split it to evade a whole-word list...
    expect(f.classify("z" + z + "onk")).toEqual({ action: "block" });
    expect(f.classify("ز" + z + "فت")).toEqual({ action: "block" });
    expect(f.classify("ق" + z + "ط" + z + "ه")).toEqual({ action: "flag", source: "ar" });
    // ...and masking covers them as part of the word, leaving the text around it intact.
    expect(f.moderate("ok z" + z + "onk ok").masked).toBe("ok " + MASK + " ok");
    expect(f.moderate("هذا ز" + z + "فت هنا").masked).toBe("هذا " + MASK + " هنا");
  });

  it("tatweel is stripped too", () => {
    expect(f.classify("زـفت")).toEqual({ action: "block" });
  });

  it("an ignorable used as a word separator no longer separates: text is matched as it is seen", () => {
    // "zonk" + ALM + "x" renders as "zonkx", one word, so the whole-word list doesn't match it,
    // exactly as if the reader's view had been typed.
    expect(f.classify("zonk" + cp(0x061c) + "x").action).toBe("allow");
    expect(f.classify("zonkx").action).toBe("allow");
  });

  it("list entries containing ignorables are stripped the same way", () => {
    const g = createFilter({ arBlock: ["ز" + cp(0x061c) + "فت"], english: false });
    expect(g.classify("زفت")).toEqual({ action: "block" });
  });

  it("visible characters are untouched", () => {
    const visible = "abc ABC 123 ابت ـ ؟ ! 😀 é";
    expect(preNormalize(visible)).toBe(visible.normalize("NFKC").replace("ـ", ""));
  });
});
