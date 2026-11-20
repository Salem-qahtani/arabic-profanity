# @salem-qahtani/arabic-profanity

A profanity classifier for **Arabic, English and Arabizi** (Arabic written in Latin letters and digits). It returns a verdict (`allow`, `flag` or `block`) and can mask what it matched. It handles the evasions that defeat naive word lists: stretched letters (`fuuuck`, `كسسس`), invisible characters inside words, Arabic diacritics and tatweel, interchangeable Arabic letter forms, fullwidth and compatibility characters, and words spelled out with spaces (`f u c k`, `ك س ي`).

**You bring the word lists.** The package ships the engine and no word lists. For English, it uses [obscenity](https://github.com/jo3-l/obscenity)'s English dataset as a default flag tier, so English works out of the box; the default can be replaced or turned off. For Arabic, the [word lists](#word-lists) section documents a contributed starting point.

```sh
npm install @salem-qahtani/arabic-profanity
```

Requires Node.js 20 or later (or any modern JavaScript runtime). It ships ESM and CommonJS builds with TypeScript types.

## Quick start

```ts
import { createFilter } from "@salem-qahtani/arabic-profanity";

const filter = createFilter({
  enBlock: ["badword"],         // English words to block outright
  arBlock: ["مثال"],            // Arabic words to block outright (exact word match)
  arFlag: ["تجربة"],            // Arabic words to flag for review (written naturally; folded for you)
  arabiziFlag: ["5ara"],        // Arabizi spellings to flag for review
});

filter.classify("some text");
// → { action: "allow" } | { action: "block" } | { action: "flag", source: "en" | "ar" | "arabizi" }

filter.moderate("that is b a d w o r d");
// → { verdict: { action: "flag", source: "en" }, masked: "that is ****" }
```

Create the filter **once** (at startup or module scope) and reuse it: `createFilter` compiles every list into matchers, and `classify` / `moderate` are then pure, synchronous and fast.

## Verdicts and tiers

| Verdict | Meaning | What typically triggers it |
| --- | --- | --- |
| `block` | Tier 1: an unambiguous list hit. Safe to act on without a human. | A word in `enBlock` or `arBlock`. |
| `flag` | Tier 2: a broader, fuzzier or heuristic hit. Accept it but hold it for review, or mask it. | obscenity's English dataset, `arFlag`, `arabiziFlag`, a spaced-out word, or a stretched Arabic block word. |
| `allow` | Nothing matched. | |

When several things match, the highest tier wins. A flag verdict says which matcher fired (`source: "en" | "ar" | "arabizi"`), so you can route it.

**A verdict never contains the matched word, its position or its length.** That is deliberate: you can't accidentally echo a list entry back to a user, which would leak your list and coach people on how to evade it. If you need to show the user something, use the masked text.

How each list matches:

- **`enBlock` and `arabiziFlag`** match whole Latin tokens and tolerate stretching. `fuck` also matches `fuuuck` and `fuckkk`, and `koss` matches `kossss`. Every run of identical letters must keep at least its listed length, so an entry with a genuine double letter (`nigger`) does **not** match the one-letter `niger`.
- **`arBlock`** matches whole Arabic words **exactly**, after folding (see [Normalization](#normalization)). That is what lets it block without review. Because the match is exact, a stretched form of a block word (`زفتتت`) misses the block tier. It is caught by the flag tier instead, and never silently blocked.
- **`arFlag`** (and every `arBlock` entry) also match Arabic words under a **parity rule**: each run of a letter must have exactly its listed length, or be stretched to at least two more. A genuine doubled letter is exactly two, while a stretch is usually three or more. So a single-letter entry such as `مل` never matches the innocent doubled `ممل`, but `كسسس` does match `كس`. The cost is that a stretch of exactly two (`كسس`) is not caught.
- **Spaced-out words.** A run of at least `spacedMinRun` (default 3) single letters separated only by spaces or punctuation is joined and re-tested at the **flag** tier only. A heuristic never blocks.
- **Matching is always by whole word, never by substring.** Inflected or compound forms need their own entries. The English default (obscenity) is the exception: it does its own fuzzy matching.

## Masking

`moderate(text)` returns `{ verdict, masked }`. In `masked`, every matched region is replaced by exactly `****`, whatever the length of the word, so the length isn't revealed either.

```ts
filter.moderate("fuck this shit");    // masked: "**** this ****"
filter.moderate("f.u.c.k");           // masked: "****"     (separators are part of the region)
filter.moderate("👍👍fuck👍👍");       // masked: "👍👍****👍👍"
filter.moderate("a perfectly fine day");  // masked is the input, unchanged
```

- **Choosing tiers.** `mask: "block" | "flag" | "both"` (default `"both"`) picks which tiers are masked. Overlapping or touching matches merge into one region, and that region takes the highest tier involved. So with `mask: "flag"`, a word on a block list stays visible even if a flag pattern also matched it.
- **Positions are exact.** The matchers see normalized text, but masking maps every position back to your original input, through every normalization step. Masks never split a character, an emoji or a combining sequence. If a match covers only part of a character that normalization expanded (for example `ﷺ`, which expands to a whole phrase), the whole original character is masked.
- **The verdict never changes.** `moderate(text).verdict` is always identical to `classify(text)`. `classify` is cheaper, so use it when you don't need the mask.

### When the whole input comes back as `****`

Masking cuts the input into **grapheme clusters** using `Intl.Segmenter`, and checks on every call that this lines up with the normalized text. If it ever doesn't, the library **masks the entire input** rather than risk masking the wrong characters. Your verdict is unaffected, and nothing is ever left unmasked by mistake, but a user would see their whole comment replaced by `****`.

With `Intl.Segmenter` available, this effectively never happens. It is available in Node.js 20+ (official builds include full ICU), Deno, Bun, Chrome and Edge 87+, Safari 14.1+ and Firefox 125+.

Without it, the library falls back to cutting by code point. That is still safe for emoji and surrogate pairs, but a **base letter followed by a separate combining accent** (for example `e` + `U+0301`, which together normalize to `é`) no longer lines up. If any match then lands in that text, the whole input is masked. Runtimes where this applies:

- Firefox older than 125.
- Node.js built without ICU (`--with-intl=none`).
- Some embedded or mobile JavaScript engines, such as Hermes in React Native, depending on version.

If you target one of these, load an `Intl.Segmenter` polyfill such as [`@formatjs/intl-segmenter`](https://formatjs.github.io/docs/polyfills/intl-segmenter/) before your first `moderate` call. You can check with `typeof Intl.Segmenter === "function"`. `classify` doesn't use segmentation and works the same everywhere.

## Normalization

Before matching, the text goes through these steps:

1. **NFKC.** Folds compatibility characters: fullwidth `ｆｕｃｋ` becomes `fuck`, the ligature `ﬁ` becomes `fi`, and Arabic presentation forms become ordinary letters.
2. **Invisible characters are removed** wherever they appear: zero-width space, non-joiner and joiner, the left-to-right and right-to-left marks, the BOM, and the Arabic tatweel (`ـ`).
3. **Arabic folding.** Diacritics (harakat) are removed. `أ إ آ ٱ` become `ا`, `ة` becomes `ه`, and `ى` becomes `ي`.
4. **Latin lowercasing.** Digits are kept, because Arabizi uses them for letters: `7` for ح, `3` for ع, `5` for خ.

List entries are normalized the same way when the filter is built, so you can write them in their natural spelling.

## Configuration

| Option | Default | Description |
| --- | --- | --- |
| `enBlock` | `[]` | Latin words to block. Whole token, tolerates stretching. |
| `arBlock` | `[]` | Arabic words to block. Exact whole word after folding. Also covered by the flag parity rule, so stretched forms are flagged. |
| `arFlag` | `[]` | Arabic words to flag, using the parity rule. |
| `arabiziFlag` | `[]` | Arabizi spellings to flag. Whole token, tolerates stretching. |
| `tokenWhitelist` | `[]` | Exact normalized words that no **word-list** check will match, in either tier. It does **not** reach the English matcher, which reads whole text rather than words; use `enWhitelist` for English false positives. |
| `enWhitelist` | `[]` | Phrases added to the default English matcher's own whitelist (for example `"cockpit"`). Ignored if you supply `english`. |
| `english` | obscenity | The English flag-tier matcher: `{ hasMatch(text), spans?(text) }`, or `false` to disable it. Without `spans`, English hits still count toward the verdict but are not masked. Invalid spans are ignored. |
| `spacedMinRun` | `3` | Minimum number of spaced single letters that are joined and re-tested. At `2`, any pair of isolated letters becomes a candidate, so lower it only after measuring against your own lists. |
| `mask` | `"both"` | Which tiers `moderate` masks: `"block"`, `"flag"` or `"both"`. |

`defaultEnglishMatcher(extraWhitelist?)` is exported, so you can wrap or extend the default English matcher.

## Security notes

- **Keep your lists on the server.** The engine itself is safe to run anywhere, but any list you bundle into client-side code is public to anyone who opens the developer tools.
- **Cap input length yourself.** There is no built-in length limit. Every pattern is anchored and avoids ambiguous repetition, so matching time grows linearly with input length; the test suite runs 200,000-character inputs. Even so, limit untrusted input to what your field actually allows.
- **What masking reveals.** `masked` shows *where* a match was, though not its length. That reveals no more than calling `classify` on each word separately would, but if you show masked text to the author, assume they can probe your list one word at a time. The same is true of any filter that rejects or masks.
- **This is one layer.** Keyword matching can't understand context, sarcasm or images. Combine it with user reports and human review.

## Known limitations

These are planned for later releases:

- Latin letters with accents split a word into separate tokens: `fück` is seen as `f` + `ck`. English hits may still be caught by the obscenity tier.
- Persian and Urdu letter variants that look like Arabic letters (`ک` for `ك`, `ی` for `ي`) are not yet folded. The same goes for Arabic-Indic digits in Arabizi.
- Not every invisible formatting character is stripped yet.
- Partially spaced words (`fu ck`), and spaced runs shorter than `spacedMinRun`, are not joined.
- A neighbouring one-letter word joins a spaced run: in `what a b a d w o r d`, the word `a` is joined too, giving `abadword`, so the spaced word is missed.

## Word lists

The lists below are contributed by the package author as documentation. **They are not package defaults, and nothing here is loaded unless you copy it into your config.** They were compiled by a native Arabic speaker for one platform's moderation. They lean towards dialect and slang, and are neither exhaustive nor neutral: every community should review and adapt them.

Entries are already in folded form: no diacritics, `ه` instead of `ة`, `ي` instead of `ى`, and no tatweel. The one exception is two stretched spellings that keep `ى` on purpose. They are folded when the filter is built, like any entry. Matching is by whole word, so the forms with the definite article `ال` are separate words. Add them with a helper:

```ts
const withArticle = (words: string[]) => [...words, ...words.map((w) => "ال" + w)];
```

### Starter list: explicit profanity

Explicit sexual, scatological and vulgar terms, with little or no innocent use. They are suitable for `arBlock`, for example `arBlock: withArticle(STARTER_AR_BLOCK)`.

```ts
export const STARTER_AR_BLOCK = [
  "قحبه", "قحبتي", "قحاب", "مقحبه", "قحيب", "قحبون", "قحبتك", "قحبتكم",
  "قحبتنا", "قحبتهم", "قحبتهما", "تتمقحب", "يتمقحب", "اتمقحب", "مقاحيب", "يمقحبهم",
  "يمقحبهن", "متمقحبه", "متمقحب", "عاهره", "عاهرتي", "عواهر", "عاهرات", "عهر",
  "عاهرتنا", "عاهرتهم", "عاهرتك", "عاهرتهما", "يمعهرهم", "يمعهرهن", "معهره", "تتمعهر",
  "يتمعهر", "متمعهر", "متمعهره", "اتمعهر", "شرموطه", "شرموطتي", "شرموطتك", "شرموطتنا",
  "متشرمط", "متشرمطه", "شرموطتهم", "شرومطتكم", "شرموطتهما", "تتشرمط", "يتشرمط", "شرموطهم",
  "شرمطونا", "شرموطني", "اتشرمط", "شرمطه", "يشرمطهم", "يشرمطهن", "متناك", "تتناك",
  "بنيك", "يتناك", "بيتناك", "منيوك", "ناك", "ناكو", "ناكوا", "ينيكون",
  "حينيكون", "سينيكون", "بينيكون", "ناكوهم", "ناكونا", "ناكوني", "ناكوك", "حيتناك",
  "ينيكهن", "ينيكهم", "نيك", "زب", "زبي", "زبه", "زبك", "زبكما",
  "زبكم", "زبنا", "ازباب", "خصاوي", "كس", "كسي", "كسها", "كسهم",
  "كسك", "كسهما", "كسهن", "اكساس", "اكساسهم", "اكساسهن", "اكساسهما", "كسيس",
  "كسم", "كسمك", "كسبوك", "كسختك", "كسخوك", "كسخالتك", "كسجدك", "كسجدتك",
  "كسمها", "كسمي", "كسوجهك", "كسوجهي", "كسختي", "كسخوي", "كسبوي", "ديوث",
  "ديوت", "ديوثه", "دياثه", "ديوته", "دياته", "مديثه", "مديته", "اديث",
  "اديت", "مديث", "مديت", "عرص", "معرص", "نغل", "تجليخ", "جلخ",
  "سكس", "طيز", "طيزه", "اطياز", "طيزها", "طيزهن", "طيزهم", "طيزي",
  "فقحه", "فكحه", "فقحتها", "فكحتها", "فقحتهم", "فكحتهم", "ممحون", "يتمحن",
  "تتمحن", "اتمحن", "ممحونه", "مماحين", "ممحونات", "ممحونين", "ديد", "داعر",
  "داعره", "يمصه", "يلعنكسمك", "كىىىى", "كىىىمك",
];
```

Arabizi spellings, suitable for `arabiziFlag`:

```ts
export const STARTER_ARABIZI = [
  "kos", "87ba", "g7ba", "zby", "zbe", "zbi", "ksmk", "anek",
];
```

### Words with legitimate, non-abusive uses

This platform blocked the words below as well, but each one also has real, everyday or serious use, which is why none of them is in the starter list. Decide per community. Flagging them for human review is the safer choice.

**Exact collisions with everyday words.** `محنه` ("ordeal, tribulation"), `كسكسه` ("couscous") and `ثدي` ("breast", the standard anatomical word) are spelled exactly like a vulgar word and an everyday one. The Arabic block tier matches whole words exactly, so blocking these blocks those exact everyday words too, and nothing beyond them. This platform accepted that trade:

```ts
export const COLLISIONS_AR_BLOCK = [
  "كسكسه", "محنه", "ثدي",
];
```

**Vulgar in slang, standard elsewhere.** `قضيب` also means "rod" or "rail", and `زغب` means "fluff" or "down". `مازوخي` is a clinical term, and `دعاره` is the standard word for prostitution. `اغتصاب` is not slang at all: it is the standard word for rape. It is left out of the starter list because it appears constantly in news, reviews and serious discussion, and blocking it would silence exactly those conversations:

```ts
export const LEGITIMATE_USE_AR_BLOCK = [
  "اغتصاب", "يغتصبني", "يغتصب", "اغتصب", "اغتصبهم", "مغتصب", "اغتصبهما", "اغتصبتهما",
  "اغتصبتهم", "يغتصبهم", "يغتصبهما", "يغتصبهن", "تغتصب", "تغتصبهم", "تغتصبهن", "تغتصبهما",
  "مغتصبه", "قضيب", "قضيبه", "قضيبي", "قضيبنا", "قضيبهم", "اقضبتنا", "مازوخي",
  "مازوخيه", "زغب", "يزغب", "مزغوب", "تزغب", "زاغب", "دعاره",
];
```

**Arabizi spellings with innocent collisions** that this platform flagged. `ks` is a common abbreviation, `m9` is also a pistol and a camera model, and `arkb` means "I ride":

```ts
export const AMBIGUOUS_ARABIZI = [
  "ks", "m9", "arkb",
];
```

### Not published: religious, family and identity terms

The platform these lists come from also flags a broader set covering religious, family and identity terms, because they turn up in compound insults. Whether to match those is a per-platform decision, and keyword matching in these categories produces heavy review-queue volume, because the same words are used innocently all the time. They are not published here: if you want that behaviour, build the set for your own audience and dialect.

## License

MIT. The default English matcher is [obscenity](https://github.com/jo3-l/obscenity) (MIT), installed as a dependency.
