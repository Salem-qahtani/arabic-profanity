import { RegExpMatcher, englishDataset, englishRecommendedTransformers } from "obscenity";
import { preNormalize, normalizeArabic, latinTokenSpans, arabicTokenSpans, spacedCandidateSpans, type Span } from "./normalize";
import { letterRunPattern, parityRunPattern } from "./patterns";
import { buildProjections, type Projections } from "./units";

/**
 * The classifier's verdict. One pass, three outcomes, by precedence:
 *   block → Tier 1: an unambiguous list hit (exact Arabic token, stretch-tolerant Latin)
 *   flag  → Tier 2: broader / fuzzier / heuristic hits — e.g. accept, but hold for human review
 *   allow → clean
 * It deliberately carries NO matched term, span, or offset: a caller can't echo the
 * word back to the user (no list leak, no coaching evasion). `source` names the tier-2
 * matcher that fired, for routing/review only.
 */
export type ModerationVerdict =
  | { action: "allow" }
  | { action: "block" }
  | { action: "flag"; source: FlagSource };

export type FlagSource = "en" | "ar" | "arabizi";

/** Anything that can say whether a string contains English profanity. */
export interface EnglishMatcher {
  hasMatch(text: string): boolean;
  /**
   * Optional: the [start, end) UTF-16 ranges of every match in `text`. Without it, an
   * English hit still decides the verdict but `moderate` cannot mask it.
   */
  spans?(text: string): Array<{ start: number; end: number }>;
}

/** Which tiers' matches `moderate` replaces with the mask. */
export type MaskTiers = "block" | "flag" | "both";

export interface FilterConfig {
  /** Latin Tier-1 (block). Whole-token, stretch-tolerant (`fuck` matches `fuuuck`). */
  enBlock?: readonly string[];
  /** Arabic Tier-1 (block). EXACT folded token — no heuristic can silently block. */
  arBlock?: readonly string[];
  /** Arabic Tier-2 (flag). Parity rule; compiled over arBlock ∪ arFlag. */
  arFlag?: readonly string[];
  /** Arabizi Tier-2 (flag). Latin+digit spellings, stretch-tolerant. */
  arabiziFlag?: readonly string[];
  /**
   * Exact normalized tokens (lowercase Latin, folded Arabic) skipped by every TOKEN-based
   * check in both tiers. It does NOT reach the English matcher, which sees the whole text
   * rather than tokens; exempt English false positives there with `enWhitelist`.
   */
  tokenWhitelist?: readonly string[];
  /** Phrases merged into the DEFAULT English matcher's whitelist. Ignored when `english` is supplied. */
  enWhitelist?: readonly string[];
  /** English Tier-2 matcher. Default: obscenity's English dataset. `false` disables it. */
  english?: EnglishMatcher | false;
  /**
   * Minimum run of spaced single letters ("f u c k") that is joined and re-tested at
   * Tier 2. Default 3, the conservative choice for a general library: at 2, any pair of
   * isolated letters ("a b", "ك س") becomes a candidate, so the false-positive rate
   * depends heavily on how many short entries your lists contain. Lower it only after
   * measuring against your own lists and traffic.
   */
  spacedMinRun?: number;
  /**
   * Which matches `moderate` masks. Default "both". A masked region takes the HIGHEST
   * tier of anything that matched inside it, so with "flag" a word that is on a block
   * list is left visible even though a flag-tier pattern also matched it.
   */
  mask?: MaskTiers;
}

export interface ModerationResult {
  verdict: ModerationVerdict;
  /**
   * The input with every matched region of the selected tiers replaced by exactly
   * `MASK` ("****", fixed length, so the word's length is not revealed). Equal to the
   * input when nothing in a selected tier matched.
   */
  masked: string;
}

export interface Filter {
  /** Verdict only. Cheapest path: stops at the first hit and builds no index map. */
  classify(text: string): ModerationVerdict;
  /** Verdict plus a masked copy of the input. The verdict is always identical to `classify`. */
  moderate(text: string): ModerationResult;
}

/** The fixed replacement for every masked region. */
export const MASK = "****";

const DEFAULT_SPACED_MIN_RUN = 3;
const DEFAULT_MASK: MaskTiers = "both";

function checkList(name: string, list: unknown): readonly string[] {
  if (list === undefined) return [];
  if (!Array.isArray(list) || list.some((e) => typeof e !== "string")) {
    throw new TypeError(`createFilter: ${name} must be an array of strings`);
  }
  return list as readonly string[];
}

const LATIN_TOKEN = /^[a-z0-9]+$/u;
const ARABIC_TOKEN = new RegExp("^[\\u0621-\\u064A]+$", "u");

/**
 * Normalize every list entry exactly as input text is normalized, then reject any entry
 * that could never equal a token: a silent dead entry is a filter that quietly catches
 * less. Errors name the list and index, never the entry, so a misconfigured list doesn't
 * end up verbatim in logs.
 */
function prepareList(name: string, list: unknown, kind: "latin" | "arabic" | "token"): readonly string[] {
  return checkList(name, list).map((raw, i) => {
    const pre = preNormalize(raw);
    const entry = kind === "latin" ? pre.toLowerCase() : kind === "arabic" ? normalizeArabic(pre) : normalizeArabic(pre.toLowerCase());
    const ok =
      kind === "latin" ? LATIN_TOKEN.test(entry) : kind === "arabic" ? ARABIC_TOKEN.test(entry) : LATIN_TOKEN.test(entry) || ARABIC_TOKEN.test(entry);
    if (!ok) {
      const allowed =
        kind === "latin" ? "letters a-z and digits" : kind === "arabic" ? "Arabic letters (U+0621-U+064A)" : "only a-z/0-9 or only Arabic letters";
      throw new RangeError(`createFilter: ${name}[${i}] can never match: after normalization a single word must contain ${allowed}`);
    }
    return entry;
  });
}

/** The default English Tier-2 matcher: obscenity's dataset + recommended transformers. */
export function defaultEnglishMatcher(extraWhitelist: readonly string[] = []): EnglishMatcher {
  const base = englishDataset.build();
  const matcher = new RegExpMatcher({
    blacklistedTerms: base.blacklistedTerms,
    whitelistedTerms: [...(base.whitelistedTerms ?? []), ...extraWhitelist],
    ...englishRecommendedTransformers,
  });
  return {
    hasMatch: (text) => matcher.hasMatch(text),
    // obscenity reports UTF-16 indices into the string it was given, end INCLUSIVE.
    spans: (text) => matcher.getAllMatches(text).map((m) => ({ start: m.startIndex, end: m.endIndex + 1 })),
  };
}

type Tier = "block" | "flag";
type ProjectionName = keyof Projections;

/** One match found by the scan. `at` is absent when the matcher can't say where. */
interface Hit {
  verdict: Exclude<ModerationVerdict, { action: "allow" }>;
  tier: Tier;
  at?: { projection: ProjectionName; start: number; end: number };
}

const BLOCK = { action: "block" } as const;
const FLAG_EN = { action: "flag", source: "en" } as const;
const FLAG_AR = { action: "flag", source: "ar" } as const;
const FLAG_ARABIZI = { action: "flag", source: "arabizi" } as const;

/**
 * Build a classifier. All matchers are compiled here, once; the returned functions are
 * pure and synchronous. Construct it on the server: lists bundled into client code are
 * published to anyone who opens devtools.
 *
 * There is no input-length cap. Every pattern is anchored and run-length encoded, so
 * matching is linear in the input (the test suite drives 200k-character inputs); still,
 * cap untrusted input to whatever your field allows before calling.
 */
export function createFilter(config: FilterConfig = {}): Filter {
  const enBlock = prepareList("enBlock", config.enBlock, "latin");
  const arBlockList = prepareList("arBlock", config.arBlock, "arabic");
  const arFlag = prepareList("arFlag", config.arFlag, "arabic");
  const arabiziFlag = prepareList("arabiziFlag", config.arabiziFlag, "latin");
  const tokenWhitelistList = prepareList("tokenWhitelist", config.tokenWhitelist, "token");
  const enWhitelist = checkList("enWhitelist", config.enWhitelist);

  const spacedMinRun = config.spacedMinRun ?? DEFAULT_SPACED_MIN_RUN;
  if (!Number.isInteger(spacedMinRun) || spacedMinRun < 2) {
    throw new RangeError("createFilter: spacedMinRun must be an integer >= 2");
  }

  const maskTiers = config.mask ?? DEFAULT_MASK;
  if (maskTiers !== "block" && maskTiers !== "flag" && maskTiers !== "both") {
    throw new RangeError('createFilter: mask must be "block", "flag" or "both"');
  }

  let englishMatcher: EnglishMatcher | null;
  if (config.english === false) englishMatcher = null;
  else if (config.english === undefined) englishMatcher = defaultEnglishMatcher(enWhitelist);
  else if (typeof config.english.hasMatch === "function") englishMatcher = config.english;
  else throw new TypeError("createFilter: english must be false or an object with hasMatch(text)");

  const tokenWhitelist = new Set(tokenWhitelistList);
  // Arabic block is EXACT on folded tokens: premise-free, so it can never silently
  // block an innocent word. A stretched block word misses here and is caught by the
  // flag parity below (→ flag, never a silent block).
  const arBlock = new Set(arBlockList.map(normalizeArabic));
  const enBlockPatterns = enBlock.map(letterRunPattern);
  const arabiziPatterns = arabiziFlag.map(letterRunPattern);
  // Dedupe on the folded form so a word present in both lists doesn't compile twice.
  const arFlagPatterns = [...new Set([...arBlockList, ...arFlag].map(normalizeArabic))].map(parityRunPattern);

  const anyMatch = (patterns: readonly RegExp[], s: string) => patterns.some((re) => re.test(s));
  const notWhitelisted = (t: Span) => !tokenWhitelist.has(t.text);

  /**
   * Every hit, in PRECEDENCE order: the first hit yielded is the verdict. `classify`
   * stops there; `moderate` drains the generator to find every region to mask. Keeping
   * a single scan means the verdict and the mask can never disagree about what matched.
   */
  function* scan(pre: string, wantSpans: boolean): Generator<Hit> {
    const lowered = pre.toLowerCase();
    const folded = normalizeArabic(pre);
    const latin = latinTokenSpans(lowered).filter(notWhitelisted);
    const arabic = arabicTokenSpans(folded).filter(notWhitelisted);

    // Tier 1 first — a text hitting both tiers is blocked.
    for (const t of latin) if (anyMatch(enBlockPatterns, t.text)) yield { verdict: BLOCK, tier: "block", at: { projection: "latin", ...t } };
    for (const t of arabic) if (arBlock.has(t.text)) yield { verdict: BLOCK, tier: "block", at: { projection: "arabic", ...t } };

    // Tier 2 — English (fuzzy), Arabic (parity), Arabizi (letter-run).
    if (englishMatcher !== null && englishMatcher.hasMatch(pre)) {
      // null = the matcher can't (or won't validly) say where: an unlocated hit, which
      // moderate masks as the WHOLE input rather than leave the match visible.
      const spans = wantSpans ? englishSpans(englishMatcher, pre) : null;
      if (spans === null) yield { verdict: FLAG_EN, tier: "flag" };
      else for (const s of spans) yield { verdict: FLAG_EN, tier: "flag", at: { projection: "pre", start: s.start, end: s.end } };
    }
    for (const t of arabic) if (anyMatch(arFlagPatterns, t.text)) yield { verdict: FLAG_AR, tier: "flag", at: { projection: "arabic", ...t } };
    for (const t of latin) if (anyMatch(arabiziPatterns, t.text)) yield { verdict: FLAG_ARABIZI, tier: "flag", at: { projection: "latin", ...t } };

    // Separator-join: joined spaced-letter runs are re-tested against Tier-2 matchers
    // ONLY. It is a heuristic, so it must never reach the block branch; a joined Tier-1
    // word still lands here as a flag. The span covers the letters AND the separators.
    const joined = spacedCandidateSpans(folded.toLowerCase(), spacedMinRun);
    for (const c of joined.latin) {
      if (tokenWhitelist.has(c.text)) continue;
      const at = { projection: "spaced" as const, start: c.start, end: c.end };
      if (anyMatch(enBlockPatterns, c.text) || (englishMatcher !== null && englishMatcher.hasMatch(c.text))) {
        yield { verdict: FLAG_EN, tier: "flag", at };
      } else if (anyMatch(arabiziPatterns, c.text)) {
        yield { verdict: FLAG_ARABIZI, tier: "flag", at };
      }
    }
    for (const c of joined.arabic) {
      if (tokenWhitelist.has(c.text)) continue;
      if (anyMatch(arFlagPatterns, c.text)) yield { verdict: FLAG_AR, tier: "flag", at: { projection: "spaced", start: c.start, end: c.end } };
    }
  }

  function classify(text: string): ModerationVerdict {
    for (const hit of scan(preNormalize(text), false)) return hit.verdict;
    return { action: "allow" };
  }

  function moderate(text: string): ModerationResult {
    const pre = preNormalize(text);
    const hits = [...scan(pre, true)];
    const verdict: ModerationVerdict = hits[0]?.verdict ?? { action: "allow" };

    if (hits.length === 0) return { verdict, masked: text };

    // Projections are only built when some hit has a location to map.
    let projections: Projections | null = null;
    const ranges: Region[] = hits.map((h) => {
      if (h.at === undefined) return { start: 0, end: text.length, tier: h.tier }; // fail safe: mask everything
      if (projections === null) {
        const folded = normalizeArabic(pre);
        projections = buildProjections(text, { pre, latin: pre.toLowerCase(), arabic: folded, spaced: folded.toLowerCase() });
      }
      const [start, end] = projections[h.at.projection].toOriginal(h.at.start, h.at.end);
      return { start, end, tier: h.tier };
    });

    // 1. Regions that OVERLAP are one match seen by two matchers: merge, highest tier wins.
    // 2. Keep the selected tiers. 3. Merge what now TOUCHES, so adjacent matches show as one
    //    mask. Selecting before step 3 keeps a block word from swallowing a flag word that
    //    merely touches it (and vice versa).
    const tiered = mergeRegions(ranges, false);
    const selected = tiered.filter((r) => maskTiers === "both" || r.tier === maskTiers);
    return { verdict, masked: applyMask(text, mergeRegions(selected, true)) };
  }

  return { classify, moderate };
}

const MAX_SPANS = 100_000;

/**
 * Spans from a (possibly user-supplied) English matcher, reduced to plain validated
 * numbers. Returns null — "location unknown", which moderate masks as the whole input —
 * when the matcher has no spans(), throws, returns anything malformed (non-integer,
 * out of range, empty), returns nothing at all, or returns an absurd number of items.
 * Each value is read exactly once and copied, so getters, Proxies or a custom filter()
 * method on the returned array cannot pass validation and then change.
 */
function englishSpans(matcher: EnglishMatcher, text: string): Array<{ start: number; end: number }> | null {
  if (typeof matcher.spans !== "function") return null;
  try {
    const raw: unknown = matcher.spans(text);
    if (raw === null || typeof raw !== "object" || !(Symbol.iterator in raw)) return null;
    const out: Array<{ start: number; end: number }> = [];
    for (const item of raw as Iterable<unknown>) {
      if (out.length >= MAX_SPANS || item === null || typeof item !== "object") return null;
      const start = Number((item as { start?: unknown }).start);
      const end = Number((item as { end?: unknown }).end);
      if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || start >= end || end > text.length) return null;
      out.push({ start, end });
    }
    return out.length > 0 ? out : null;
  } catch {
    return null;
  }
}

interface Region {
  start: number;
  end: number;
  tier: Tier;
}

/**
 * Sort and merge ranges that overlap (or, with `touching`, merely touch). A merged region
 * keeps the highest tier among its parts.
 */
function mergeRegions(ranges: readonly Region[], touching: boolean): Region[] {
  const sorted = [...ranges].sort((a, b) => a.start - b.start || a.end - b.end);
  const out: Region[] = [];
  for (const r of sorted) {
    const last = out[out.length - 1];
    if (last && (touching ? r.start <= last.end : r.start < last.end)) {
      last.end = Math.max(last.end, r.end);
      if (r.tier === "block") last.tier = "block";
    } else {
      out.push({ ...r });
    }
  }
  return out;
}

function applyMask(text: string, regions: readonly Region[]): string {
  let out = "";
  let cursor = 0;
  for (const r of regions) {
    out += text.slice(cursor, r.start) + MASK;
    cursor = r.end;
  }
  return out + text.slice(cursor);
}
