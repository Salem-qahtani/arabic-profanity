# Changelog

## 0.1.0 — unreleased

- Initial release: an Arabic + English + Arabizi profanity classifier behind a
  `createFilter(config)` factory. Verdicts are `allow` / `block` / `flag` and never carry
  the matched term.
- Consumers supply every word list; nothing ships by default. obscenity is the default
  English Tier-2 matcher and can be replaced or disabled.
- A golden-verdict test (30,600 seeded inputs) pins current behaviour so later changes to
  verdicts are always deliberate and counted.
