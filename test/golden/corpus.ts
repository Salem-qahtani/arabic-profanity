// Deterministic corpus for the golden-verdict regression test. Inputs are regenerated
// from a seed on every run, so only their verdicts are stored (test/golden/verdicts.txt).
// Changing anything here invalidates the golden file: regenerate it deliberately with
//   GOLDEN_UPDATE=1 npx vitest run test/golden
// and review the diff it reports before committing.
import type { FilterConfig } from "../../src";

export const GOLDEN_CONFIG: FilterConfig = {
  enBlock: ["fuck", "cunt", "nigger", "faggot", "badword"],
  arBlock: ["زفت", "خرا"],
  arFlag: ["الف", "قطه", "مستشفي", "مل", "كس"],
  arabiziFlag: ["5ara", "koss", "t7an"],
  tokenWhitelist: ["badword", "زفتي"],
  enWhitelist: ["cockpit"],
};

/** mulberry32: a tiny seeded PRNG (public-domain algorithm). */
function rng(seed: number): { next(): number; int(lo: number, hi: number): number } {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return { next, int: (lo, hi) => lo + Math.floor(next() * (hi - lo + 1)) };
}

const INVISIBLES = ["\u200B", "\u200C", "\u200D", "\u200E", "\u200F", "\uFEFF", "ـ", "\u061C"];
const HARAKAT = ["َ", "ّ", "ْ", "ٰ"];

function variants(e: string): string[] {
  const cps = [...e];
  const last = cps.length - 1;
  const fullwidth = cps.map((c) => (/[a-z0-9]/.test(c) ? String.fromCodePoint(c.codePointAt(0)! + 0xfee0) : c)).join("");
  return [
    e,
    e.toUpperCase(),
    `the ${e} here`,
    `هذا ${e} هنا`,
    `${e}${e}`,
    `x${e}`,
    `${e}x`,
    `ال${e}`,
    cps.map((c, i) => (i === last ? c.repeat(3) : c)).join(""),
    cps.map((c) => c.repeat(2)).join(""),
    cps.map((c) => c.repeat(3)).join(""),
    cps.join(" "),
    cps.join("."),
    cps.join(" , "),
    ...INVISIBLES.map((z) => cps.join(z)),
    ...HARAKAT.map((h) => cps.join(h)),
    cps.slice(0, 1).join("") + " " + cps.slice(1).join(""),
    fullwidth,
    e.replace(/a/g, "4").replace(/i/g, "1").replace(/s/g, "$").replace(/o/g, "0"),
    e.replace(/ا/g, "أ").replace(/ه$/u, "ة").replace(/ي$/u, "ى"),
  ];
}

function fuzz(n: number, seed: number): string[] {
  const r = rng(seed);
  const c = GOLDEN_CONFIG;
  const words = [...c.enBlock!, ...c.arBlock!, ...c.arFlag!, ...c.arabiziFlag!, ...c.tokenWhitelist!, "shit", "hello", "اليوم", "great"];
  const pool = [
    ...new Set(words.join("")),
    " ", " ", " ", ".", "-", "_", "!", "5", "7", "3",
    ...INVISIBLES, ...HARAKAT,
    "أ", "إ", "آ", "ة", "ى", "ک", "ی", "ü", "é", "İ", "ﬁ", "ﷺ", "Ａ", "😀", "👨\u200D👩\u200D👧", "🇸🇦",
  ];
  const out: string[] = [];
  for (let i = 0; i < n; i++) {
    const len = r.int(1, 40);
    let s = "";
    for (let j = 0; j < len; j++) s += r.next() < 0.15 ? words[r.int(0, words.length - 1)] + " " : pool[r.int(0, pool.length - 1)];
    out.push(s);
  }
  return out;
}

export function goldenInputs(): string[] {
  const c = GOLDEN_CONFIG;
  const entries = [...c.enBlock!, ...c.arBlock!, ...c.arFlag!, ...c.arabiziFlag!, ...c.tokenWhitelist!, ...c.enWhitelist!, "shit", "cockpit"];
  return [...entries.flatMap(variants), ...fuzz(30_000, 20261120)];
}
