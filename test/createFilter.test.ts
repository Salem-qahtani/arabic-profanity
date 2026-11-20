import { describe, expect, it } from "vitest";
import { createFilter, defaultEnglishMatcher, normalizeArabic } from "../src";

describe("createFilter — defaults", () => {
  it("with no config, English Tier-2 works out of the box via obscenity", () => {
    const f = createFilter();
    expect(f.classify("this is shit")).toEqual({ action: "flag", source: "en" });
    expect(f.classify("Scunthorpe").action).toBe("allow");
  });

  it("ships NO block lists: nothing blocks without consumer lists", () => {
    const f = createFilter();
    expect(f.classify("fuck").action).not.toBe("block");
  });

  it("ships NO Arabic lists: Arabic text is allowed by default", () => {
    expect(createFilter().classify("زفت قطه").action).toBe("allow");
  });
});

describe("createFilter — English matcher option", () => {
  it("english: false disables the English tier entirely", () => {
    const f = createFilter({ english: false });
    expect(f.classify("this is shit").action).toBe("allow");
    expect(f.classify("s h i t").action).toBe("allow"); // the separator-join English path too
  });

  it("a custom matcher replaces obscenity", () => {
    const f = createFilter({ english: { hasMatch: (t) => t.includes("zonk") } });
    expect(f.classify("a zonk here")).toEqual({ action: "flag", source: "en" });
    expect(f.classify("this is shit").action).toBe("allow");
  });

  it("enWhitelist feeds the default matcher", () => {
    expect(createFilter().classify("the cockpit was small").action).toBe("flag");
    expect(createFilter({ enWhitelist: ["cockpit"] }).classify("the cockpit was small").action).toBe("allow");
  });

  it("enWhitelist is ignored when a custom matcher is supplied (documented)", () => {
    const f = createFilter({ english: { hasMatch: (t) => t.includes("cockpit") }, enWhitelist: ["cockpit"] });
    expect(f.classify("cockpit").action).toBe("flag");
  });

  it("defaultEnglishMatcher can be wrapped by a consumer", () => {
    const base = defaultEnglishMatcher();
    const f = createFilter({ english: { hasMatch: (t) => !t.includes("allowme") && base.hasMatch(t) } });
    expect(f.classify("shit").action).toBe("flag");
    expect(f.classify("shit allowme").action).toBe("allow");
  });
});

describe("createFilter — isolation and compile-once", () => {
  it("two filters in one process do not share lists", () => {
    const a = createFilter({ enBlock: ["zonk"], english: false });
    const b = createFilter({ enBlock: ["blorp"], english: false });
    expect(a.classify("zonk").action).toBe("block");
    expect(a.classify("blorp").action).toBe("allow");
    expect(b.classify("blorp").action).toBe("block");
    expect(b.classify("zonk").action).toBe("allow");
  });

  it("mutating the input list after construction does not change the filter", () => {
    const list = ["zonk"];
    const f = createFilter({ enBlock: list, english: false });
    list.push("blorp");
    expect(f.classify("blorp").action).toBe("allow");
  });

  it("list entries are normalized internally (uppercase Latin, unfolded Arabic)", () => {
    const f = createFilter({ enBlock: ["ZONK"], arBlock: ["قطة"], english: false });
    expect(f.classify("zonk").action).toBe("block");
    expect(f.classify("قطه").action).toBe("block");
    expect(normalizeArabic("قطة")).toBe("قطه");
  });
});

describe("createFilter — config validation", () => {
  it.each([0, 1, 2.5, Number.NaN, -3])("rejects spacedMinRun=%s", (n) => {
    expect(() => createFilter({ spacedMinRun: n })).toThrow(RangeError);
  });

  it("spacedMinRun is honoured", () => {
    const f = createFilter({ arFlag: ["قط"], english: false });
    expect(f.classify("ق ط").action).toBe("allow");
    expect(createFilter({ arFlag: ["قط"], english: false, spacedMinRun: 2 }).classify("ق ط").action).toBe("flag");
  });

  it("rejects a non-array or non-string list", () => {
    expect(() => createFilter({ enBlock: "fuck" as unknown as string[] })).toThrow(TypeError);
    expect(() => createFilter({ arFlag: [1] as unknown as string[] })).toThrow(TypeError);
  });

  it("rejects an english option that is not false or a matcher", () => {
    expect(() => createFilter({ english: {} as never })).toThrow(TypeError);
    expect(() => createFilter({ english: true as never })).toThrow(TypeError);
  });
});

describe("createFilter — list entries are normalized like input", () => {
  it("tatweel, invisibles, diacritics, presentation forms and fullwidth letters in entries still match", () => {
    const f = createFilter({
      arBlock: ["زـفت", "ق\u200Cطة"], // tatweel; ZWNJ + taa marbuta
      arFlag: ["ﻛﺳ"], // Arabic presentation forms of كس
      enBlock: ["ＺＯＮＫ"], // fullwidth
      english: false,
    });
    expect(f.classify("زفت").action).toBe("block");
    expect(f.classify("قطه").action).toBe("block");
    expect(f.classify("كس").action).toBe("flag");
    expect(f.classify("zonk").action).toBe("block");
  });

  it("the token whitelist is normalized too", () => {
    const f = createFilter({ enBlock: ["zonk"], tokenWhitelist: ["ＺＯＮＫ"], english: false });
    expect(f.classify("zonk").action).toBe("allow");
  });
});

describe("createFilter — entries that can never match are rejected", () => {
  const cases: Array<[string, FilterConfigKey, string]> = [
    ["a phrase (tokens never contain spaces)", "enBlock", "moby dick"],
    ["a symbol substitution", "enBlock", "f*ck"],
    ["a Latin letter with an accent", "enBlock", "fück"],
    ["a non-Latin script in a Latin list", "arabiziFlag", "σας"],
    ["Latin in an Arabic list", "arBlock", "abc"],
    ["mixed scripts in an Arabic list", "arFlag", "كسabc"],
    ["an empty entry", "arFlag", ""],
    ["only invisible characters", "enBlock", "\u200B"],
    ["mixed scripts in the token whitelist", "tokenWhitelist", "abcكس"],
  ];
  it.each(cases)("%s", (_label, list, entry) => {
    expect(() => createFilter({ [list]: [entry] })).toThrow(RangeError);
  });

  it("the error names the list and index but never echoes the entry", () => {
    try {
      createFilter({ enBlock: ["zonk", "secret phrase"] });
      expect.unreachable();
    } catch (e) {
      expect((e as Error).message).toContain("enBlock[1]");
      expect((e as Error).message).not.toContain("secret");
    }
  });
});

type FilterConfigKey = "enBlock" | "arBlock" | "arFlag" | "arabiziFlag" | "tokenWhitelist";
