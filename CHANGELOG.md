# Changelog

## 0.1.0 — unreleased

- Initial release: an Arabic + English + Arabizi profanity classifier behind a
  `createFilter(config)` factory. Verdicts are `allow` / `block` / `flag` and never carry
  the matched term.
- Consumers supply every word list; nothing ships by default. obscenity is the default
  English Tier-2 matcher and can be replaced or disabled.
- `moderate(text)` returns the verdict plus a masked copy of the input: every matched
  region becomes a fixed `****` (length not revealed), spaced-out words mask as one
  region including their separators, and `mask: "block" | "flag" | "both"` picks the tiers.
  Positions are mapped back through every normalization step per grapheme cluster, so a
  mask never splits an emoji or leaves a lone surrogate. The verdict is never affected.
- List entries are normalized exactly like input text, and an entry that could never match
  (a phrase, a symbol, the wrong script) throws at construction instead of silently doing
  nothing.
- Every Unicode default-ignorable code point (bidi controls, the Arabic Letter Mark, soft
  hyphen, word joiner, variation selectors, tag characters...) is stripped along with tatweel,
  so none of them can split a word to evade a list.
- Grapheme segmentation runs in chunks split at guaranteed cluster boundaries. Some
  engines segment in quadratic time (Node 20: 17s for 200k characters); chunking keeps
  `moderate` linear on every runtime.
- Masking fails safe: an English hit whose location is unknown or invalid masks the whole
  input instead of leaving the match visible.
- A golden-verdict test (30,600 seeded inputs) pins current behaviour so later changes to
  verdicts are always deliberate and counted.
