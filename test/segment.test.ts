import { describe, expect, it } from "vitest";
import { createFilter } from "../src";
import { segmentBounds } from "../src/units";
import { goldenInputs } from "./golden/corpus";

const cp = (n: number) => String.fromCodePoint(n);
const whole = (s: string) => [...new Intl.Segmenter("en", { granularity: "grapheme" }).segment(s)].map(({ index, segment }) => [index, index + segment.length]);

function assertContiguous(input: string, bounds: Array<[number, number]>) {
  expect(bounds[0]?.[0]).toBe(0);
  expect(bounds[bounds.length - 1]?.[1]).toBe(input.length);
  for (let i = 1; i < bounds.length; i++) expect(bounds[i]![0]).toBe(bounds[i - 1]![1]);
  for (const [s, e] of bounds) {
    expect(e).toBeGreaterThan(s);
    const lo = input.charCodeAt(s);
    expect(lo >= 0xdc00 && lo <= 0xdfff, "segment starts on a low surrogate").toBe(false);
  }
}

describe("segmentBounds — chunked segmentation", () => {
  it("is identical to segmenting the whole string when plain-character boundaries exist", () => {
    // Long mixed inputs: every chunk boundary must fall between two plain characters, so
    // the result can't differ from an unchunked segmentation at all.
    const inputs = goldenInputs();
    for (let i = 0; i < inputs.length; i += 200) {
      const long = inputs.slice(i, i + 200).join(" plain text ");
      expect(segmentBounds(long), `batch at ${i}`).toEqual(whole(long));
    }
  });

  it("splits long plain text into many chunks without changing a single cluster", () => {
    const long = ("hello world مرحبا 你好 ").repeat(2000) + "e" + cp(0x301) + "👨" + cp(0x200d) + "👩";
    expect(segmentBounds(long)).toEqual(whole(long));
  });

  it("input crafted to have no plain pair is cut at code points: contiguous, no split surrogates", () => {
    const crafted = ("a" + cp(0x301)).repeat(20_000) + ("😀" + cp(0x301)).repeat(5_000);
    assertContiguous(crafted, segmentBounds(crafted));
  });

  it("stays linear: long inputs, plain or crafted, segment quickly", () => {
    for (const t of ["a".repeat(400_000), ("a" + cp(0x301)).repeat(100_000), "ك".repeat(400_000)]) {
      const start = performance.now();
      segmentBounds(t);
      expect(performance.now() - start).toBeLessThan(3000);
    }
  });

  it("masking stays correct across chunk boundaries", () => {
    const f = createFilter({ enBlock: ["zonk"], english: false });
    const pad = "x".repeat(1021); // puts the word across the first 1024-unit chunk target
    expect(f.moderate(pad + " zonk ok").masked).toBe(pad + " **** ok");
    const crafted = ("a" + cp(0x301)).repeat(3000);
    expect(f.moderate(crafted + " zonk").masked).toBe(crafted + " ****");
  });
});
