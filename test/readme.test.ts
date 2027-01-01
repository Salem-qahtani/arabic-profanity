// The README is part of the contract: its examples must produce exactly what it says, and
// its contributed word lists must compile and behave as documented. Lists are parsed out of
// README.md itself, so the published text is what gets tested.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createFilter, normalizeArabic } from "../src";

const README = readFileSync(join(__dirname, "..", "README.md"), "utf8");

function list(name: string): string[] {
  const m = README.match(new RegExp("export const " + name + " = \\[\\n([\\s\\S]*?)\\n\\];"));
  if (!m) throw new Error(`README list ${name} not found`);
  return JSON.parse("[" + m[1]!.trim().replace(/,$/, "") + "]") as string[];
}
const withArticle = (words: string[]) => [...words, ...words.map((w) => "ال" + w)];

const NAMES = [
  "STARTER_AR_BLOCK",
  "STARTER_ARABIZI",
  "COLLISIONS_AR_BLOCK",
  "LEGITIMATE_USE_AR_BLOCK",
  "AMBIGUOUS_ARABIZI",
] as const;

describe("README examples", () => {
  const filter = createFilter({ enBlock: ["badword"], arBlock: ["مثال"], arFlag: ["تجربة"], arabiziFlag: ["5ara"] });

  it("quick start", () => {
    expect(filter.classify("some text")).toEqual({ action: "allow" });
    expect(filter.moderate("that is b a d w o r d")).toEqual({
      verdict: { action: "flag", source: "en" },
      masked: "that is ****",
    });
    expect(filter.classify("هذا مثال")).toEqual({ action: "block" });
    expect(filter.classify("هذه تجربه")).toEqual({ action: "flag", source: "ar" }); // ة written in the list, ه in the text
  });

  it("known limitation: a neighbouring one-letter word joins the spaced run", () => {
    expect(filter.classify("what a b a d w o r d day")).toEqual({ action: "allow" });
  });

  it("masking section", () => {
    const masker = createFilter({ enBlock: ["example"] }); // the README's masking block assumes "example" is on a list
    expect(masker.moderate("example this example").masked).toBe("**** this ****");
    expect(masker.moderate("e.x.a.m.p.l.e").masked).toBe("****");
    expect(masker.moderate("👍👍example👍👍").masked).toBe("👍👍****👍👍");
    expect(masker.moderate("a perfectly fine day").masked).toBe("a perfectly fine day");
  });
});

describe("README word lists", () => {
  it("every list parses, is non-empty, already folded, and free of duplicates", () => {
    for (const name of NAMES) {
      const words = list(name);
      expect(words.length, name).toBeGreaterThan(0);
      expect(new Set(words).size, `${name} has duplicates`).toBe(words.length);
      for (const w of words) {
        expect(w, `${name}: empty or whitespace entry`).toMatch(/^\S+$/);
        // Folded form, except the documented entries that deliberately keep ى (folded at match time).
        if (!name.endsWith("ARABIZI") && !w.includes("ى")) expect(normalizeArabic(w), `${name}: ${w} is not folded`).toBe(w);
      }
    }
  });

  it("no word appears in two lists", () => {
    const seen = new Map<string, string>();
    for (const name of NAMES) {
      for (const w of list(name)) {
        expect(seen.get(w), `${w} is in ${seen.get(w)} and ${name}`).toBeUndefined();
        seen.set(w, name);
      }
    }
  });

  it("the starter block list blocks every entry, with and without the article", () => {
    const words = list("STARTER_AR_BLOCK");
    const f = createFilter({ arBlock: withArticle(words), english: false });
    for (const w of withArticle(words)) expect(f.classify(`قال ${w} هنا`).action, w).toBe("block");
  });

  it("the starter Arabizi list flags every entry", () => {
    const words = list("STARTER_ARABIZI");
    const f = createFilter({ arabiziFlag: words, english: false });
    for (const w of words) expect(f.classify(`ok ${w} ok`), w).toEqual({ action: "flag", source: "arabizi" });
  });

  it("the starter lists leave ordinary text alone", () => {
    const f = createFilter({ arBlock: withArticle(list("STARTER_AR_BLOCK")), arabiziFlag: list("STARTER_ARABIZI"), english: false });
    for (const t of ["السلام عليكم ورحمة الله", "الله يعطيك العافية", "هذا الكتاب جميل جدا", "امي وابي واختي بخير", "ana 7abeet el kitab"]) {
      expect(f.classify(t).action, t).toBe("allow");
    }
  });

  it("publishes exactly the documented lists and nothing else", () => {
    // Guards the decision to keep religious, family and identity terms out of the README:
    // a new list block would have to be added here deliberately.
    const names = [...README.matchAll(/export const (\w+) = \[/g)].map((m) => m[1]);
    expect(names).toEqual([...NAMES]);
    expect(README).toContain("### Not published: religious, family and identity terms");
  });

  it("every documented list compiles in its suggested tier and masks to ****", () => {
    const f = createFilter({
      arBlock: withArticle([...list("STARTER_AR_BLOCK"), ...list("COLLISIONS_AR_BLOCK"), ...list("LEGITIMATE_USE_AR_BLOCK")]),
      arabiziFlag: [...list("STARTER_ARABIZI"), ...list("AMBIGUOUS_ARABIZI")],
      english: false,
    });
    for (const w of [...list("COLLISIONS_AR_BLOCK"), ...list("LEGITIMATE_USE_AR_BLOCK")]) {
      expect(f.moderate(`قال ${w}.`).masked, w).toBe("قال ****.");
    }
    for (const w of list("AMBIGUOUS_ARABIZI")) expect(f.moderate(`ok ${w}.`).masked, w).toBe("ok ****.");
  });
});
