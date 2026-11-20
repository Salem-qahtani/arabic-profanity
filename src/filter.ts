import { RegExpMatcher, englishDataset, englishRecommendedTransformers } from "obscenity";
import { preNormalize, normalizeArabic, latinTokens, arabicTokens, spacedCandidates } from "./normalize";
import { letterRunPattern, parityRunPattern } from "./patterns";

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
}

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
}

export interface Filter {
  classify(text: string): ModerationVerdict;
}

const DEFAULT_SPACED_MIN_RUN = 3;

function checkList(name: string, list: unknown): readonly string[] {
  if (list === undefined) return [];
  if (!Array.isArray(list) || list.some((e) => typeof e !== "string")) {
    throw new TypeError(`createFilter: ${name} must be an array of strings`);
  }
  return list as readonly string[];
}

/** The default English Tier-2 matcher: obscenity's dataset + recommended transformers. */
export function defaultEnglishMatcher(extraWhitelist: readonly string[] = []): EnglishMatcher {
  const base = englishDataset.build();
  return new RegExpMatcher({
    blacklistedTerms: base.blacklistedTerms,
    whitelistedTerms: [...(base.whitelistedTerms ?? []), ...extraWhitelist],
    ...englishRecommendedTransformers,
  });
}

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
  const enBlock = checkList("enBlock", config.enBlock);
  const arBlockList = checkList("arBlock", config.arBlock);
  const arFlag = checkList("arFlag", config.arFlag);
  const arabiziFlag = checkList("arabiziFlag", config.arabiziFlag);
  const tokenWhitelistList = checkList("tokenWhitelist", config.tokenWhitelist);
  const enWhitelist = checkList("enWhitelist", config.enWhitelist);

  const spacedMinRun = config.spacedMinRun ?? DEFAULT_SPACED_MIN_RUN;
  if (!Number.isInteger(spacedMinRun) || spacedMinRun < 2) {
    throw new RangeError("createFilter: spacedMinRun must be an integer >= 2");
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

  const englishHit = (s: string) => englishMatcher !== null && englishMatcher.hasMatch(s);

  function classify(text: string): ModerationVerdict {
    const pre = preNormalize(text);
    const latin = latinTokens(pre).filter((t) => !tokenWhitelist.has(t));
    const arabic = arabicTokens(pre).filter((t) => !tokenWhitelist.has(t));

    // Tier 1 first — a text hitting both tiers is blocked.
    if (latin.some((t) => enBlockPatterns.some((re) => re.test(t))) || arabic.some((t) => arBlock.has(t))) {
      return { action: "block" };
    }

    // Tier 2 — English (fuzzy), Arabic (parity), Arabizi (letter-run).
    if (englishHit(pre)) return { action: "flag", source: "en" };
    if (arabic.some((t) => arFlagPatterns.some((re) => re.test(t)))) return { action: "flag", source: "ar" };
    if (latin.some((t) => arabiziPatterns.some((re) => re.test(t)))) return { action: "flag", source: "arabizi" };

    // Separator-join: joined spaced-letter runs are re-tested against Tier-2 matchers
    // ONLY. It is a heuristic, so it must never reach the block branch; a joined Tier-1
    // word still lands here as a flag.
    const joined = spacedCandidates(pre, spacedMinRun);
    for (const c of joined.latin) {
      if (tokenWhitelist.has(c)) continue;
      if (enBlockPatterns.some((re) => re.test(c)) || englishHit(c)) return { action: "flag", source: "en" };
      if (arabiziPatterns.some((re) => re.test(c))) return { action: "flag", source: "arabizi" };
    }
    for (const c of joined.arabic) {
      if (tokenWhitelist.has(c)) continue;
      if (arFlagPatterns.some((re) => re.test(c))) return { action: "flag", source: "ar" };
    }

    return { action: "allow" };
  }

  return { classify };
}
