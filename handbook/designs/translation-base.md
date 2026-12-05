# Translation base (phase 1)

Issues: #222 (Korean), #223 (Spanish). Not built yet. This page is the design the code will follow. Where it says "must", a pull request that breaks it will not be merged.

Phase 1 ships **no language**. It makes Maglev ready for translation, and it makes every string added from now on ready without anyone thinking about it. Phase 2 is the first real language.

Maglev never ships machine translation. Each language needs a native translator and a native reviewer before it ships.

## Contents

1. [What there is today](#what-there-is-today)
2. [Options](#options)
3. [The recommendation](#the-recommendation)
4. [How it works](#how-it-works)
5. [Phase 1 scope](#phase-1-scope)
6. [The guardrail](#the-guardrail)
7. [Formatting numbers, sizes and dates](#formatting-numbers-sizes-and-dates)
8. [Plurals](#plurals)
9. [Kotlin text](#kotlin-text)
10. [Engine text from Rust and Kotlin](#engine-text-from-rust-and-kotlin)
11. [Translation platform](#translation-platform)
12. [How to add a string (contributor text)](#how-to-add-a-string-contributor-text)
13. [Build units](#build-units)
14. [Acceptance rules](#acceptance-rules)
15. [Phone checks](#phone-checks)
16. [Phase 2: the first real language](#phase-2-the-first-real-language)
17. [Owner answers](#owner-answers)
18. [Sources](#sources)

## What there is today

Counted on `origin/dev` on 2026-12-05 with plain `grep`. The numbers are rough. The guardrail's baseline (below) is the exact count.

| Where | What | Size |
|---|---|---|
| `constants/copy.ts` | Nested objects and functions, linted by `scripts/test-copy-voice.js` | 1,643 lines, about 800 strings, about 150 functions |
| Other copy files: `constants/{about,bookmark,browserSettings,clipboard,debridAdd,debridSettings,filterLists,selfUpdate,tips}Copy.ts`, `utils/{debrid,download}Copy.ts`, `utils/subtitles/copy.ts` | Same style, most of them not linted | about 360 strings, about 150 functions |
| `.tsx` under `app/`, `components/`, `context/` | `<Text>` with a literal child | 111 lines in 50 files |
| same | Literal `title=`, `label=`, `accessibilityLabel=`, `subtitle=`, `placeholder=`, `actionLabel=`, `accessibilityHint=`, `description=` | about 600 |
| `.ts`/`.tsx` outside the copy files | Object literals like `message: 'Storage full.'`, `title: 'Already in your list'` | about 440 (52 in the assistant glossary) |
| everywhere | Plural ternaries (`n === 1 ? 'video' : 'videos'`) | 144 |
| everywhere | `toLocaleString('en-US')`, `toLocaleDateString(undefined, …)`, `Intl.*` | 23 |
| Kotlin `modules/maglev-engine/android/src/main/java` | `QuickShareText`, `SpeedText`, `VideoNotices`, `UpdateNotices`, `DebridAlerts`, `Notifications`, `WatchNotifier`, `DebridWaitWorker`, `QuickShareActivity` | about 210 user-visible strings in those files, 41 notification title/text/channel calls; `res/values/` holds only `quick_share.xml` (a style, no strings) |
| Rust `native/maglev-core/src/error.rs` | `EngineError { code, message }`; the message is plain English | shown on screen in about 20 places through `debugMessage` (see [Engine text](#engine-text-from-rust-and-kotlin)) |
| `plugins/withShareIntents.js:82` | `PROCESS_TEXT_LABEL = 'Download with Maglev'`, the text-selection menu entry | 1; moves to `@string/maglev_process_text` in U6 |
| Manifest and `app.json` | `android:label="Maglev"`, `name: "Maglev"`, `@string/app_name` | brand name, never translated (exempt) |
| `Share.share(...)` | 6 calls | all share a URL or magnet, not text (exempt) |
| `Alert.alert` | none | 0 |
| `utils/settingsIndex.ts` | 3,220 lines: settings search titles and keywords | moves in U5d; search matching on translated words is phase 2 |
| `scripts/test-*.js` reading copy | 43 scripts import or grep `constants/copy` | rewriting copy functions breaks some; U3 repairs them |

So the "about 50 hardcoded strings" estimate covered `<Text>` children only. With props and object literals, about **1,100 strings** in `.ts`/`.tsx` still sit outside the copy files. That decides the size of phase 1: moving them is the largest unit, and it is split by screen area.

Two more facts shape the design:

- **Hermes has no `Intl.PluralRules`** on Android (nor `RelativeTimeFormat`, `ListFormat`, `Locale`). It has `NumberFormat` and `DateTimeFormat`, backed by the phone's ICU, so their output differs between Android versions. Sources disagree on PluralRules for the newest Hermes; a phone check settles it for RN 0.88 (see [Phone checks](#phone-checks)). The design must not depend on it.
- **minSdk is 24** (Android 7). `Intl.NumberFormat` with `style: 'unit'` does not exist there, so byte sizes cannot lean on it.

## Options

| | A. copy.ts stays the source, thin locale layer | B. i18next + react-i18next | C. Lingui (or FormatJS / react-intl) |
|---|---|---|---|
| **How** | Copy files keep their shape and types. Leaf strings stay plain English. Functions become `msg()` / `plural()` templates. A script exports them to a JSON catalog. At start-up the copy objects are filled from the active catalog, falling back to English. | JSON catalogs are the source. Call sites use `t('notices.inline.clipboardEmpty')` or a hook. | Messages are written in the source with macros (`` t`…` ``, `<Trans>`); a CLI extracts PO catalogs. FormatJS: ICU messages with `<FormattedMessage>`. |
| **Pros** | No call site changes for the 99 files that import copy. The copy voice lint keeps working. Types stay exactly as they are. Smallest bundle (about 2 kB of our own code). No new dependency. | Widely used. Typed keys through `CustomTypeOptions`. Plural keys (`_one`, `_other`) map straight onto Weblate's plural UI. | Lingui core is tiny (2.5 kB gz) and its extraction is automatic. ICU handles nested plurals and selects. |
| **Cons** | We own about 200 lines: key paths, interpolation, plural pick, export script. Every one of the ~300 copy functions is rewritten once into a template. | 16 kB + 10.5 kB gz (upper bound). Every copy import becomes a `t()` call or the copy files become a façade over it, so either 99 files change or we write layer A anyway. Its plurals need `Intl.PluralRules`, which Hermes lacks, so a polyfill is needed regardless. | A rewrite of every copy file into macros. Needs a Babel macro and a Metro transformer. Lingui and FormatJS both tell Hermes apps to add `intl-pluralrules` and `@formatjs/intl-locale` polyfills. react-intl is 15 kB gz plus polyfills. |
| **Fit** | High. Copy already lives in typed objects grouped by screen, linted by our own script. | Medium. It fights the copy-file pattern the voice lint depends on. | Low. Moves text back into components, the opposite of what `copy.ts` and `test-copy-voice.js` enforce. |
| **Risk** | Our code to maintain. Mitigated by keeping it small and testing it in the existing copy lint. | Low library risk. Migration risk across 99 files. | Highest migration cost; build tooling (macro, transformer) is one more thing that can break on an Expo upgrade. |
| **Catalog format** | Our choice. We pick i18next JSON v4 (below), so a later move to B costs only the runtime. | i18next JSON v4 | PO (Lingui) or ICU JSON (FormatJS) |
| **Weblate (free, libre plan)** | i18next JSON: yes, with CLDR plural forms | yes | PO: yes. ICU JSON: as plain JSON; translators edit ICU syntax by hand. |

typesafe-i18n (about 1 kB, typed, plural-aware) was looked at as prior art for A. It lists no React Native support and its author died in 2023, so it is not a dependency, only a reference for the shape.

## The recommendation

**A**, with **i18next JSON v4** as the catalog file format.

- The copy files are already the single English source, typed and linted. Option A keeps that and adds the one thing missing: a way to swap the words. B and C both move text out of the place where the voice lint can see it, or force us to write A's façade anyway.
- Hermes has no `PluralRules`, so every option needs a plural rule source that we choose. A lets that be a small table for the languages we ship (CLDR rules for English, Spanish and Korean are a few lines each) instead of a polyfill with locale data.
- i18next JSON v4 is the format Weblate handles best for plurals: it shows one field per CLDR plural form of the target language (Korean: one field; Spanish: three). The same file would drop into i18next if we ever change runtime, so the format choice is not locked to our code.
- Phase 1 changes nothing a user can see. The English catalog is generated from the copy files, and the acceptance check is that every English string renders exactly as before.

Doubts worth saying out loud: our layer is code we own, and the export script must give every string a stable key. The [key rules](#keys) below are what keeps that safe.

## How it works

### Files

| File | What |
|---|---|
| `utils/i18n/messages.ts` | `msg(template)` and `plural(forms)`: typed message builders used inside copy files. Pure. |
| `utils/i18n/format.ts` | Interpolation (`{{name}}`) and plural pick (`key_one`, `key_other`, …). Pure. |
| `utils/i18n/pluralRules.ts` | Plural category per language, from a table of CLDR rules. Never `Intl.PluralRules`: it exists on some Hermes builds and not others, and a plural must not depend on the phone. Phase 1 table: English only. |
| `utils/i18n/locale.ts` | `uiLocale()`: the catalog in use. `formatLocale()`: the locale for numbers and dates. Phase 1: `uiLocale()` is always `'en'`. Imports nothing from `constants/`. |
| `utils/i18n/units.ts` | Size, speed, percent and time-left templates (`'{{n}} MB'`). Imports only `utils/i18n/*`, so `constants/format.ts` can use it without reaching back into `constants/copy.ts` (which imports `format.ts`). |
| `utils/i18n/defineCopy.ts` | `defineCopy(namespace, tree)`: walks a copy tree once at module load, gives every leaf its key, and returns the tree with each leaf taken from the active catalog (English when the key is missing). |
| `locales/en.json` | Generated English catalog, i18next JSON v4, nested by namespace. Committed, because the platform reads it from the repo. |
| `locales/<lang>.json` | Written by the translation platform through pull requests. None in phase 1. |
| `scripts/export-catalog.js` | Builds `locales/en.json` from the copy files. `--check` fails when the committed file is stale. |

### What a copy file looks like after phase 1

```ts
export const notices = defineCopy('notices', {
  inline: {
    clipboardEmpty: 'Your clipboard is empty.',
  },
});

export const PLAYLIST_COPY = defineCopy('playlist', {
  download: plural({ one: 'Download {{count}} video', other: 'Download {{count}} videos' }),
  adding: msg<{ at: number; total: number }>('Adding {{at}} of {{total}}…'),
});
```

Call sites keep their shape. `notices.inline.clipboardEmpty` is still a string. `PLAYLIST_COPY.download(n)` still takes a number. A function with more than one argument takes one object (`adding({ at, total })`), because positional arguments have no names a translator can see; those call sites change once.

### What `defineCopy` does with each kind of value

| Leaf | Catalog entry? | What happens |
|---|---|---|
| Plain string | yes | Replaced by the catalog string for its key, English when missing. |
| `msg(...)`, `plural(...)` | yes | Bound to its key; called like a function. |
| Number, boolean, `null` (`addLimit: 500`) | no | Passed through untouched. |
| Array of objects with a `value` field | each text field inside is | Keyed by `value`. |
| Array of strings | each string is | Must become an object first (key rule below), unless it is not text. |
| Hand-written function | no | Allowed only when it returns other entries of a copy tree (logic, no sentences). |

Not wrapped at all, because they are not shown to people: `glossary`, `ACRONYMS`, `PROPER_WORDS`, error-code tables keyed by code. Top-level text exports (`SEARCH_TURN_ON_MORE`, `offSourcesSentence`, the constants in `utils/subtitles/copy.ts`) move into a `defineCopy` tree of their file; a bare `export const X = 'text'` keeps working as `export const X = tree.x` so callers don't change.

Types: `defineCopy<const T>(ns: string, tree: T): T`, and `msg`/`plural` return typed functions, so `as const`, `satisfies` and `keyof typeof X` (for example `STREAM_BANNERS[res.code as keyof typeof STREAM_BANNERS]` in `components/browser/StreamSheet.tsx`) keep the same types. `npx tsc --noEmit` passing without touching those call sites is part of U2's acceptance.

Load order: `defineCopy` reads the catalog from `utils/i18n/`, which never imports a copy file, so there is no import cycle and no half-filled tree.

A copy function may still hold logic (`mobileDataLine` picks one of two sentences), as long as every sentence it returns is a `msg()` or `plural()` entry of a copy tree. It must not build a sentence with a template literal or `+`.

### Keys

- A key is the namespace plus the object path: `notices.inline.clipboardEmpty`, `playlist.download`.
- Arrays are keyed by an item's `value` field when it has one (`fontStyle.options.clean.description`), never by index, so reordering does not move translations. An array of strings without a `value` must become an object.
- Renaming a key loses its translations. Change the English text and keep the key when the meaning is the same; the platform then marks the translations as needing a check. Use a new key when the meaning changes.
- The exporter fails on a duplicate key, a key with a dot inside a segment, and two plural forms with different placeholders.
- `export-catalog.js --check` prints every key that disappeared from `locales/en.json`. A pull request that removes or renames keys names them in its description, so a rename is a choice and not an accident.

### Placeholders

`{{name}}` only. No HTML, no markdown, no nested messages. A value that is itself text (a size, a service name) is formatted before it goes in. Plurals use `{{count}}`, which i18next JSON and Weblate both treat as the plural number.

### Locale at start-up

`uiLocale()` is resolved once, synchronously, before the first copy file loads, from `Intl.DateTimeFormat().resolvedOptions().locale` (already used in three places, works on Hermes, no new dependency; `expo-localization` is not installed and would add a native module). The tag is normalised first: `_` becomes `-`, any `-u-…` extension is dropped, an empty or unreadable value reads as `'en'`. It then picks the first catalog that matches the language part, else `'en'`. Phase 1 has only `'en'`, so the result is always `'en'`.

Copy is resolved at module load, so changing language needs a JS reload. That is a phase 2 problem (see [Phase 2](#phase-2-the-first-real-language)).

## Phase 1 scope

In:

1. The locale layer and the generated English catalog.
2. Every copy file moved onto `defineCopy`, `msg` and `plural`; every copy function rewritten into templates.
3. The remaining hardcoded `.ts`/`.tsx` strings moved into copy files.
4. Kotlin text moved to `res/values/strings.xml` (with `<plurals>`).
5. Locale-aware number, size, speed, time-left and date formatting, all through one module, with output unchanged in English.
6. Plurals done properly in TS and Kotlin.
7. The guardrail: CI fails when a new hardcoded user-visible string appears in `.tsx`/`.ts` or Kotlin.
8. A short "How to add a string" section in `CONTRIBUTING.md`.

Out (phase 2 or later):

- A language picker in Settings, and Android 13's per-app language list (`locales_config`).
- Right-to-left layout.
- Any translated catalog.
- Translating engine messages from Rust and Kotlin (phase 1 only stops new ones, see [Engine text](#engine-text-from-rust-and-kotlin)).
- The assistant: its system prompt, its glossary (`utils/assistant/glossary.ts`) and its replies stay English. Its screen chrome (buttons, labels) is in scope like any other screen.
- Release notes (`constants/releaseNotes.generated.ts`), licences, filter list names, site names and other generated or proper-noun data.
- Store listings (F-Droid metadata) and the website.

## The guardrail

The existing `scripts/test-copy-voice.js` gets a new section, "hardcoded text". (Extending an existing script, not a new test file.) It reads a baseline from `scripts/i18n-baseline.json`.

### What counts as hardcoded text

The TS check parses each file with the TypeScript compiler API (`typescript` is already a dev dependency), not regexes, so line wrapping and formatting don't change what it finds. It is a speed bump, not proof: `const t = 'Speed limit'; <Text>{t}</Text>` gets past it. Review and the contributor section cover the rest.

In `.tsx` and `.ts` under `app/`, `components/`, `context/` and `utils/`, except the copy files, `utils/i18n/`, `utils/assistant/` (English by design, see scope), `*.generated.ts` and the dev-only mock engine:

| Rule | Example that fails |
|---|---|
| JSX text with two or more letters in a row | `<Text>Seeding</Text>`, `<Text>{n} files</Text>` |
| A string or template literal with a word (two or more letters) in a JSX prop that is always text: `title`, `label`, `subtitle`, `caption`, `description`, `placeholder`, `accessibilityLabel`, `accessibilityHint`, `actionLabel`, `confirmLabel`, `cancelLabel` | `title="Speed limit"`, ``accessibilityLabel={`Speed limit, ${x}`}`` |
| The generic props `message`, `text`, `body`, `hint`, `value` only on the components that render them as text: `showNotice`, `Banner`, `EmptyBlock`, `ListRow`, `Sheet`, `Dialog` (the list lives in the script) | `<ListRow value="Off" />` |
| An object literal key `title`, `label`, `subtitle`, `description`, `message`, `body` whose value is a string with a space or ending in `.` (a code like `'mkv'` or `'DISK_FULL'` has neither) | `{ message: 'Storage full.' }` |
| A conditional (`? :`) whose two branches are string literals with words, where the condition compares to 1 | `n === 1 ? 'peer' : 'peers'` |
| A locale hardcoded in formatting, or `toLocale*` / `new Intl.*` outside `utils/i18n/` and `constants/format.ts` | `toLocaleString('en-US')` |

Inside the copy files:

| Rule | Example that fails |
|---|---|
| A sentence built with a template literal or `+` | `` (n) => `${n} more sources are off.` `` |
| A copy tree not wrapped in `defineCopy` | `export const fooCopy = { … }` |

In Kotlin under `modules/maglev-engine/android/src/main/java`:

| Rule | Example that fails |
|---|---|
| A string literal with a word, or a string template, passed to `setContentTitle`, `setContentText`, `setSubText`, `setTicker`, `bigText`, `setBigContentTitle`, `addAction`, `NotificationChannel(…)`, `.description =`, `Toast.makeText`, `setText`, `setContentDescription` | `setContentTitle("Scheduled pause")` |
| Any string literal with a space-separated word in a file that imports `NotificationCompat`, extends an `Activity`, or declares an `object` named `*Text`, `*Notices`, `*Messages`, `*Copy` or `*Strings` | `const val ADDING = "Adding…"` |
| `String.format(...)` or a string template with words, as the argument of any call in the first row | `setContentText(String.format("%d left", n))` |

Log calls, exception messages and `when` keys (codes) are not text and do not count. Kotlin has no parser here, so this part is regex-based and narrower; it is a speed bump too.

Also checked: `strings.xml` is well formed, every `R.string.maglev_*` / `R.plurals.maglev_*` used in Kotlin exists in it, and every string's `%1$s`-style arguments match across `<string>` and each `<plurals>` item. (Parsed in the same Node script; the JUnit tests only see fakes.)

### Escape hatch

A line ending in `// i18n-ok: <reason>` (Kotlin: same) is skipped. It is for things that are never translated: the brand name, a sample file name in the font preview, format names like `720p`, unit symbols inside the formatter. The reason is required; an empty reason fails. Reviewers check each new one.

### Baseline

`scripts/i18n-baseline.json` maps each file to its count of hardcoded strings, for example `{ "app/settings/storage.tsx": 7 }`. It is data read by the existing script, not a new test.

- A file not in the baseline must have 0.
- A file's count must be **at most** its baseline. Higher fails with "new hardcoded text" and the file, line and text. Lower passes and prints "baseline for this file can drop to N". (Exact match was considered: it would stop a swap of one string for another in the same file, but it makes every unrelated fix, and every contributor pull request touching a baselined file, fail on someone else's count.)
- `node scripts/test-copy-voice.js --write-baseline` rewrites the file. It refuses to raise any count. Each migration unit runs it at the end, so the baseline drops as files are cleaned and the headroom a swap could use stays small.
- A merge conflict in the baseline is resolved by taking either side and running `--write-baseline` again.
- When every count is 0, the baseline file is deleted and the check runs with no baseline.

The counting is by syntax node (TS) and by call (Kotlin), so wrapping a line does not change a count.

### Catalog checks (same script)

- `locales/en.json` equals what `scripts/export-catalog.js` builds now.
- The voice rules run on the English catalog (as today on the copy objects). They are English rules and never run on other languages.
- Every `plural()` has `one` and `other`, and both use `{{count}}`.
- Every placeholder in a `msg()` type parameter appears in the template, and the other way round.
- English output is unchanged, through a frozen snapshot:
  - U2 first writes `scripts/fixtures/copy-en-before.json` from `origin/dev`'s copy files (a data file the existing script reads, deleted after U5).
  - Every plain string is stored by its path. Every function is called with a generated set of arguments: the script reads each parameter's type with the TypeScript compiler API and tries boundary values (numbers 0, 1, 2, 5, 1024, 1e12; booleans both; `null`/`undefined` where the type allows; strings `'3'`). Functions it cannot sample (an object parameter) get a hand-written row in the fixture.
  - After each unit, the same calls on the new copy must give the same text.
  - For U5, where text moves out of screens instead: `export-catalog.js --moved-from origin/dev` lists every literal the pull request removed from a screen and fails unless each one appears in `locales/en.json` (exactly, or as a template that renders to it).

## Formatting numbers, sizes and dates

All of it goes through `constants/format.ts` (sizes, speed, percent, time left) and `utils/i18n/locale.ts` (`formatLocale()`), plus `utils/stats/format.ts` for Stats. Nothing else formats a number or a date.

| What | Phase 1 rule |
|---|---|
| Plain counts (`1,234 seeding`) | `formatCount(n)`: `Intl.NumberFormat(formatLocale())`. Replaces every `toLocaleString('en-US')`. |
| Sizes (`3.2 MB`), speeds (`62.5 MB/s`) | Keep our own unit choice and digit rules (the 9-character speed slot depends on them). The decimal separator comes from `Intl.NumberFormat(formatLocale()).formatToParts`; the unit labels (`B`, `KB`, `MB`, `GB`, `TB`, `/s`) and the order of number and unit come from `utils/i18n/units.ts` (`units.mb: '{{n}} MB'`), exported into the catalog like any copy, so a translator can write `Mo` or put the unit first. Not `style: 'unit'`: Android 7 lacks it and its output changes with the Android version. |
| Percent (`42.0%`) | Catalog template `units.percent: '{{n}}%'` with a locale decimal. |
| Time left (`5m 3s`, `12 min left`) | Catalog templates for each shape. |
| Dates and times (browser history, Stats) | `Intl.DateTimeFormat(formatLocale(), options)`. |
| Relative time, lists | No `RelativeTimeFormat` or `ListFormat` on Hermes: write them as catalog messages. |
| Kotlin `SpeedText` | Same unit labels from `strings.xml`, separator from the app locale instead of `Locale.US`. `scripts/test-copy-voice.js` keeps the two twins equal in English. |

`formatLocale()` in phase 1 returns what each call site uses today, so output does not move: `'en-US'` for numbers, the device default for dates. Phase 2 points it at the UI language (see [Owner answers](#owner-answers)).

## Plurals

- TS: `plural({ zero?, one, two?, few?, many?, other })`. English uses `one` and `other`. The category always comes from the table in `pluralRules.ts`. A language is not shippable until its CLDR rule is in the table.
- Exported as i18next v4 keys: `playlist.download_one`, `playlist.download_other`. Weblate shows the target language's forms.
- Never `n === 1 ? … : …` for words. The guardrail rejects it outside copy files, and the export rejects a copy function that does it.
- A sentence with two counts ("Added 3 of 5 files") is one `plural()` on the count that changes the noun, with the other as a plain placeholder.
- Kotlin: `<plurals>` and `getQuantityString(R.plurals.x, n, n)`. Every `<plurals>` has `one` and `other`, and `one` contains `%d` (Android's docs: some languages use `one` for numbers other than 1).

## Kotlin text

- One file: `modules/maglev-engine/android/src/main/res/values/strings.xml`. Every name starts with `maglev_` (`maglev_notif_scheduled_pause`), because the library's resources merge into the app and a clash silently picks one.
- `QuickShareText`, `VideoNotices`, `UpdateNotices`, `DebridAlerts`, `Notifications`, `WatchNotifier`, `DebridWaitWorker` read from resources. Their functions take a `Resources` (or a small `Texts` interface with `str(id, vararg args)` and `plural(id, n, vararg args)`), so the JVM tests in `src/test` (plain JUnit, no Robolectric) pass a fake map instead of an Android context.
- Text that mirrors a copy.ts string (the Quick card mirrors `quickShareCopy`, update notices mirror `updateCopy`) stays two strings, one per side. The existing twin checks (`scripts/test-quick-share.js`, `scripts/test-update-native.js`, `scripts/test-video-sites.js`, rule C in `test-copy-voice.js`) read `strings.xml` instead of the `.kt` source. Translators translate both; the platform's translation memory fills the second from the first.
- Text functions take a `Context` (every caller today is a service, worker, receiver or activity, which has one) or the `Texts` interface. They stay `object`s; only their parameters change.
- Library `R` ids are not constants in AGP 8, so never use `R.string.*` as a `when` branch; map codes to ids with `when (code) { "X" -> R.string.maglev_x }`.
- The app module has no strings of its own beyond `app_name`; the `maglev_` prefix keeps it that way without a clash.
- Notification channel names and descriptions move too (users see them in Android's settings).
- The text-selection menu label in `plugins/withShareIntents.js` becomes `@string/maglev_process_text`, defined in the module's `strings.xml`.
- The brand name (`android:label="Maglev"`, `app_name`) stays as is.
- Placeholders: `%1$s`, `%1$d`, never bare `%s` when there are two or more.

## Engine text from Rust and Kotlin

Rule T already names the engine's sentence `debugMessage` and limits who may read it to 20 files. In those files it is shown on screen as a fallback (`res.debugMessage || notices.detail.priorityFailed`), so a Spanish user would see English from Rust.

Phase 1 does not translate Rust. It does two things:

1. The `DEBUG_MESSAGE_ALLOWED` list is frozen: no file joins it (it is already a check; the guardrail section states it).
2. The design doc records the phase 2 fix: when `uiLocale()` is not English, those 20 places show the copy for the error **code** (`errorActions.ts` and `debridCopy.ts` already have a table) and never `debugMessage`. Rust and Kotlin keep English messages for logs and the debug report.

## Translation platform

Free only. The project is GPL-3.0 and public, which every free plan below needs.

| Platform | Free for Maglev? | Formats from this design | Machine translation | Review |
|---|---|---|---|---|
| **Hosted Weblate, Libre plan** | Yes: libre projects, unlimited languages and translators, 160,000 hosted strings as weblate.org/en/hosting stated on 2026-12-05 (source strings × (languages + 1)). Maglev's ~3,000 strings × 3 = 9,000. | i18next JSON v4 (with CLDR plurals), Android `strings.xml` (with plurals), PO, ARB | Services are installed per project; install none. Check the project's list after setup. | Reviews mode: a reviewer approves each string; set the component to commit only approved strings. |
| Crowdin for open source | Yes, with conditions (OSI licence, active project). Its terms bring the project into Crowdin's Global TM and Neural MT programme. | JSON, Android XML (format page not verified) | Can be hidden per project, but the programme terms push MT. | Proofreading step. |
| Transifex open source | Appears active (OSI licence, no revenue). Owned by XTM since 2025. | Not verified | Not verified | Not verified |
| Tolgee Cloud | Free business plan for open source on request; self-hosting is free. | Not verified | Not verified | Not verified |

**Recommendation: Hosted Weblate (Libre).** It reads both our formats from the repo, opens pull requests with translations, has a real reviewer approval step, and nothing about its free plan ties us to machine translation. Setting it up is phase 2 (it needs the owner's account and a first language).

## How to add a string (contributor text)

This goes into `CONTRIBUTING.md` under "Before you open a pull request", and `handbook/contributing-well.md` links to it.

> ### Adding text people see
>
> Maglev will be translated, so no text a person can see is written in a screen or a Kotlin class.
>
> - **Screens (TypeScript):** add the words to the copy file for that area (`constants/copy.ts` or a `constants/*Copy.ts`), inside its `defineCopy(…)` tree, and read them from there. A sentence with a value uses `msg('Added {{name}}.')`. A sentence with a count uses `plural({ one: '{{count}} file', other: '{{count}} files' })`, never `n === 1 ? … : …`. Then run `node scripts/export-catalog.js` and commit `locales/en.json`.
> - **Kotlin (notifications, the Quick card):** add a `<string>` or `<plurals>` named `maglev_…` to `res/values/strings.xml` and read it with `getString` / `getQuantityString`.
> - **Numbers, sizes and dates:** use `formatBytes`, `formatSpeed`, `formatCount` and the date helpers. Never `toLocaleString('en-US')`.
> - **Not text:** a brand name or a format like `720p` may stay inline with `// i18n-ok: <why>`.
>
> `npm test` fails with "new hardcoded text" and the file and line if you miss one. Only write English; never add a translated file by hand or with a translation tool. Translations come from native speakers through the translation platform.

## Build units

Each unit is one pull request into `dev`. "After" means it needs that unit merged first.

| # | Unit | Files | Acceptance | After | Parallel with |
|---|---|---|---|---|---|
**One owner per file.** After U2, only U3 edits `constants/copy.ts` and the other existing copy files. Each U5 area puts its strings in its **own new** copy file (`constants/transfersCopy.ts`, `addCopy.ts`, `browserCopy.ts`, `settingsCopy.ts`, `screensCopy.ts`) and never edits an existing one. U4 never edits a copy file (the one `toLocaleString('en-US')` inside `copy.ts` is U3's). The only file several units share is the baseline; its conflicts are resolved by re-running `--write-baseline`.

| # | Unit | Files | Acceptance | After | Parallel with |
|---|---|---|---|---|---|
| U1 | **Guardrail with baseline** | `scripts/test-copy-voice.js`, `scripts/i18n-baseline.json` | Adding `<Text>Hello there</Text>` to any screen fails `npm test` naming file, line and text; `setContentTitle("Hi there")` in a notification file fails; `title="Speed limit"` wrapped over two lines counts once; `{ label: 'mkv' }` does not count; `// i18n-ok:` without a reason fails; `--write-baseline` refuses to raise a count. | none | U2, U6 |
| U2 | **Locale layer and English catalog** | `utils/i18n/*`, `scripts/export-catalog.js`, `scripts/fixtures/copy-en-before.json`, `locales/en.json`, `constants/copy.ts` (wrapped in `defineCopy`, no text changes) | Snapshot written from `origin/dev` and matched; `export-catalog.js --check` passes; key rules enforced; `npx tsc --noEmit` clean with no call-site edits. | none | U1, U6 |
| U3 | **Other copy files onto the layer, copy functions into templates** | the 13 other copy files, function entries in `constants/copy.ts`, call sites of functions with two or more arguments, and the `scripts/test-*.js` that read copy source and break (`grep -l "constants/copy" scripts/test-*.js`: 43 today) | Snapshot matches; no template-literal sentence left in a copy file; every repaired script passes. | U2 | U4 |
| U4 | **Formatting** | `utils/i18n/units.ts`, `utils/i18n/locale.ts`, `constants/format.ts`, `utils/stats/format.ts`, the `toLocale*`/`Intl` call sites outside copy files | `scripts/test-format.js` passes unchanged; no `'en-US'` outside `utils/i18n/`; snapshot matches. | U2 | U3 |
| U5a–e | **Move hardcoded TS strings, by area.** a: Transfers and torrent/download detail; b: Add flows, Quick card JS, video sites; c: Browser; d: Settings and `utils/settingsIndex.ts`; e: Search, Feeds, Stats, onboarding, assistant screen chrome, the rest | the area's screens, the area's new copy file, `scripts/i18n-baseline.json` | The area's counts reach 0; `export-catalog.js --moved-from origin/dev` passes (every removed literal is in `en.json`); plural ternaries replaced by `plural()`. | U1, U3 (U3 changes some of the same call sites) | each other |
| U6 | **Kotlin to strings.xml** | `res/values/strings.xml`, the Kotlin text files, `SpeedText.kt`, their JVM tests, `plugins/withShareIntents.js`, `scripts/test-quick-share.js`, `scripts/test-update-native.js`, `scripts/test-video-sites.js`, rule C in `test-copy-voice.js` | Kotlin counts reach 0; twin checks parse `strings.xml`; the strings.xml checks pass; CI phone build passes; notification text unchanged on the phone. | none (U1 for the count) | U1–U5 |
| U7 | **Contributor docs** | `CONTRIBUTING.md`, `handbook/contributing-well.md` | The section above, with real names as built. | U1, U2 | U3–U6 |

Order of value: U1, U2 and U7 are the base. Once they are in, every new string complies, which is the goal for new work. U3 to U6 migrate what exists (about 1,400 strings plus 300 functions) and can run while translators are found. U5's five pull requests are the bulk; split one further if it passes 300 strings.

## Acceptance rules

1. Phase 1 shows the same English text everywhere as before it. The snapshot check and the existing render tests prove it for TS; the phone checks for Kotlin.
2. After U5 and U6, the guardrail baseline is empty and deleted.
3. `npm test && npm run test:assistant` and `npx tsc --noEmit` pass on each unit.
4. No new dependency in phase 1.
5. No translated file in the repo.
6. `locales/en.json` is always in sync with the copy files.

## Phone checks

On a PR build (`com.maglev.pr`), Android 16 and one Android 7 or 8 emulator if available:

- `typeof Intl.PluralRules` and `new Intl.NumberFormat('es').formatToParts(1234.5)` in a debug log line, to settle the Hermes question for RN 0.88.
- The ongoing download notification, scheduled pause, seeding, the Quick card, an update notice and a debrid alert read exactly as before (U6).
- Transfers, a torrent detail, Add download, the browser and Settings read exactly as before (U5 units, spot checks).

## Phase 2: the first real language

Needed before any language ships:

1. **People:** a native translator and a separate native reviewer for the language. The volunteer in #223 is the first candidate for Spanish; a reviewer is still needed.
2. **Weblate:** project on Hosted Weblate Libre with two components (`locales/*.json` as i18next JSON v4, `res/values-*/strings.xml` as Android strings), no machine translation services installed, reviews on, commits only of approved strings, pull requests into `dev`.
3. **Plural rules** for the language in `pluralRules.ts` (Spanish: `one`, `many`, `other`; Korean: `other`).
4. **Locale resolution** in `uiLocale()` picks the catalog; `formatLocale()` follows the UI language.
5. **Language picker** in Settings › Interface, with "Phone's language" first. Android 13+: the per-app language list through `expo-localization`'s `supportedLocales` plugin option or AGP's `generateLocaleConfig` (one, not both). Changing language reloads the JS bundle, because copy is resolved at load; this flow needs a decision on how to reload.
6. **Engine text:** the 20 `debugMessage` readers show code copy when the UI is not English.
7. **Fonts:** Korean needs Hangul. Inter and Space Mono have none; check the system fallback renders cleanly in every font style. Never subset fonts.
8. **Layout:** check long Spanish strings against fixed slots (the 9-character speed slot, tab labels, buttons). Korean has no plural forms and different word order; templates must allow it.
9. **Voice rules** for the language: a short style note per language written by its reviewer (formal or informal "you", how to write "torrent"). The English lint never runs on it.
10. **RTL** only when an RTL language is wanted.
11. **Release:** a language ships when 100% of strings are approved by its reviewer. A partly translated language does not ship.

## Owner answers

Answered by the owner on 2026-12-05.

- **Approach:** A, `copy.ts` stays the typed English source with a thin layer, catalogs exported as i18next JSON v4.
- **Build now:** the base only, U1, U2 and U7. U3 to U6 migrate existing text later, in small pull requests, while translators are found.
- **Numbers and dates** follow the app's language, not the phone's region. An English UI shows `1,234.5 MB`. Each language formats its own way once it ships.
- **Shipping a language** needs the native reviewer's full approval in Weblate **and** a phone screenshot pass in that language, to catch cut-off buttons and overflowing text.

## Sources

- Expo localization guide and `expo-localization` API: https://docs.expo.dev/guides/localization/ , https://docs.expo.dev/versions/latest/sdk/localization/ , plugin source: https://github.com/expo/expo/blob/main/packages/expo-localization/plugin/src/withExpoLocalization.ts
- Hermes Intl: https://github.com/facebook/hermes/blob/main/doc/IntlAPIs.md , https://github.com/facebook/hermes/issues/1539 , https://github.com/facebook/hermes/discussions/1211 , https://formatjs.github.io/docs/guides/react-native-hermes
- i18next: https://www.i18next.com/overview/typescript , https://www.i18next.com/translation-function/plurals
- Lingui on React Native: https://lingui.dev/tutorials/react-native
- Bundle sizes: https://bundlephobia.com (i18next 27.2.11, react-i18next 18.0.3, react-intl 12.2.3, @lingui/core 6.12.0)
- typesafe-i18n: https://github.com/ivanhofer/typesafe-i18n
- Android: https://developer.android.com/guide/topics/resources/app-languages , https://developer.android.com/guide/topics/resources/string-resource , https://googlesamples.github.io/android-custom-lint-rules/checks/SetTextI18n.md.html
- Weblate: https://weblate.org/en/hosting/ , https://docs.weblate.org/en/latest/formats/i18next.html , https://docs.weblate.org/en/latest/workflows.html , https://docs.weblate.org/en/latest/admin/machine.html
- Crowdin: https://crowdin.com/page/open-source-project-setup-request , https://support.crowdin.com/project-settings/machine-translation/
- Transifex: https://transifex.com/open-source/ ; Tolgee: https://docs.tolgee.io/blog/launching-tolgee-pricing
