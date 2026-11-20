// Golden-verdict regression gate: every seeded input must keep the verdict recorded in
// verdicts.txt. It exists so that a change which is not MEANT to alter verdicts (masking,
// refactors, dependency bumps) is proven not to, and so that a change which IS meant to
// (a normalization fix) shows exactly how many verdicts moved, and in which direction.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createFilter, type ModerationVerdict } from "../../src";
import { GOLDEN_CONFIG, goldenInputs } from "./corpus";

const FILE = join(__dirname, "verdicts.txt");

// One character per input keeps the golden file small and diffable by count.
function code(v: ModerationVerdict): string {
  if (v.action === "allow") return "a";
  if (v.action === "block") return "b";
  return { en: "e", ar: "r", arabizi: "z" }[v.source];
}

describe("golden verdicts", () => {
  const filter = createFilter(GOLDEN_CONFIG);
  const inputs = goldenInputs();
  const actual = inputs.map((t) => code(filter.classify(t))).join("");

  it("covers every verdict kind", () => {
    for (const c of "aberz") expect(actual.includes(c), `no "${c}" verdicts in the corpus`).toBe(true);
  });

  it(`${inputs.length} inputs keep their recorded verdicts`, () => {
    if (process.env.GOLDEN_UPDATE === "1") {
      writeFileSync(FILE, actual + "\n");
      return;
    }
    const expected = readFileSync(FILE, "utf8").trimEnd();
    expect(actual.length, "corpus size changed: regenerate deliberately").toBe(expected.length);
    const moved: Record<string, number> = {};
    for (let i = 0; i < actual.length; i++) {
      if (actual[i] !== expected[i]) moved[`${expected[i]}→${actual[i]}`] = (moved[`${expected[i]}→${actual[i]}`] ?? 0) + 1;
    }
    expect(moved, "verdicts moved (a=allow b=block e/r/z=flag en/ar/arabizi)").toEqual({});
  });
});
