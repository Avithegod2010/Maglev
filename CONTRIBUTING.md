# Contributing to Maglev

Bug reports, fixes and ideas are welcome. This page covers what you need to send a pull request that can be merged.

The [handbook](handbook/) goes further:

- [How we build and verify a change](handbook/verifying.md): the whole process, from spec sheet and model to a test on your phone and the evidence in the PR.
- [Contributing well](handbook/contributing-well.md): what makes a pull request easy to merge, what gets one closed, and how to write one a reviewer can check.
- [State machines](handbook/state-machines.md): the small TLA+ models we ask for when a change moves something between states.
- [Testing](handbook/testing.md): every check, what it proves and when to run it.
- [Architecture](handbook/architecture.md) and [the engine boundary](handbook/engine-boundary.md): how the app, the Kotlin module and the Rust core fit together.
- [Feature map](handbook/feature-map.md): every feature, its code, and whether it has a model yet.
- [Labels](handbook/labels.md) and [maintaining](handbook/maintaining.md): how issues are sorted, and how releases are made.

## Open an issue first

For anything other than a small bug fix or a typo, **open an issue before you write code**: a new feature, a change to how something works, a new search source, a new setting, a redesign or a refactor.

1. [Open a feature request](https://github.com/Kaos599/Maglev/issues/new?template=feature.yml) that says what you want to change and why. Screenshots or a rough sketch help.
2. Wait for the maintainer to reply. If the idea fits, the issue gets the `approved` label, sometimes with notes on how it should work. If it also gets `needs-model`, the change moves something between states, and the pull request starts with a model in `specs/` (see [State machines](handbook/state-machines.md)).
3. Then open your pull request against `dev`, and link the issue in it (`Closes #123`).

Pull requests for features or changes that don't have an approved issue may be closed without review, however good the code is. This saves you from building something that can't be merged.

Bug fixes don't need approval first, but please link the bug report if there is one.

## Reporting a bug

Use **About → Report a bug** in the app. It opens a GitHub issue with your Maglev version, Android version and phone filled in. You can also open one directly with the [bug report form](https://github.com/Kaos599/Maglev/issues/new?template=bug.yml).

Security problems go through [private reporting](https://github.com/Kaos599/Maglev/security/advisories/new), not public issues. [SECURITY.md](SECURITY.md) says what to include.

Everyone in issues and pull requests follows the [code of conduct](CODE_OF_CONDUCT.md).

## Setting up

You need Node 22, the Android SDK and a phone or emulator. You don't need Rust: CI builds the engine (`libmaglev_core.so`) on every push.

```bash
git clone -b dev https://github.com/Kaos599/Maglev.git && cd Maglev
npm install --legacy-peer-deps
npx expo run:android
```

Debug builds use a mock engine until the native library is present. For the real engine, download the `jniLibs-<abi>` artifact from a CI run and unpack it into `modules/maglev-engine/android/src/main/jniLibs/`.

## Branches

- `dev` is where work lands. Branch from it as `feature/<area>-<task>` or `fix/<area>-<task>`, and open your pull request against `dev`.
- `main` holds releases only. Release tags (`v0.22`) are cut from it.
- Commit messages follow Conventional Commits: `feat(browser): …`, `fix(search): …`, `test: …`, `docs: …`.

## Before you open a pull request

```bash
npm run check            # every check, one line each, with what it covers
npx tsc --noEmit         # types
npm run models           # when you touched a model or a feature's states (needs Java 11+)
```

CI runs these plus the Rust tests and an APK build. It always runs the models. A pull request needs CI green before it can merge.

[Testing](handbook/testing.md) explains what each check proves, which ones to run for the part of the app you changed, and why a few of them skip on your machine.

In the description, say what you ran and paste the output that matters, and give steps someone else can repeat on a phone. The [pull request template](.github/pull_request_template.md) has a section for each, and [Contributing well](handbook/contributing-well.md#how-to-make-a-pull-request-verifiable) shows a good one.

### Adding text people see

Maglev will be translated, so no text a person can see is written in a screen or a Kotlin class.

- **Screens (TypeScript):** add the words to the copy file for that area (`constants/copy.ts` or a `constants/*Copy.ts`), inside its `defineCopy(…)` tree, and read them from there. A sentence with a value uses `msg('Added {{name}}.')`. A sentence with a count uses `plural({ one: '{{count}} file', other: '{{count}} files' })`, never `n === 1 ? … : …`. Then run `node scripts/export-catalog.js` and commit `locales/en.json`.
- **Kotlin (notifications, the Quick card):** add a `<string>` or `<plurals>` named `maglev_…` to `res/values/strings.xml` and read it with `getString` / `getQuantityString`.
- **Numbers, sizes and dates:** use `formatBytes`, `formatSpeed`, `formatCount` and the date helpers. Never `toLocaleString('en-US')`.
- **Not text:** a brand name or a format like `720p` may stay inline with `// i18n-ok: <why>`.

`npm test` fails with "new hardcoded text" and the file and line if you miss one. Only write English; never add a translated file by hand or with a translation tool. Translations come from native speakers through the translation platform.

## What gets merged

- **No fake data in release builds.** If the engine doesn't know a value, show it as unknown ("—"), never a guess.
- **Plain English in the app.** "Waiting for Wi-Fi", not "Network policy gate". No raw hashes on normal screens.
- **Text people see lives in a copy file,** not in a screen. See [Adding text people see](#adding-text-people-see).
- **Follow [DESIGN.md](DESIGN.md)** for new screens: tokens, components, patterns and a checklist.
- **Colours and fonts come from the theme** (`useTheme()`, `type.heading`, `type.body`, `type.mono`). No hex values outside `constants/`.
- **One icon set:** Pixelarticons, through `components/PixelIcon.tsx`.
- **Touch targets of at least 44 × 44.**
- **No analytics, ads or tracking libraries,** and nothing that sends data anywhere except where the user asked.
- **Every setting has to do something.** It is saved and reaches the code it controls: the Rust engine, the Kotlin side, or the screen itself for a display-only setting such as the font style. A toggle that changes nothing won't be merged.
- **Code goes in the layer that owns it.** Screens and copy in TypeScript, Android and anything that runs with no screen open in Kotlin, transfer decisions in Rust. [Architecture](handbook/architecture.md#the-three-layers) has the table.
- **State changes come with a model.** A new feature, or a change to how something moves between states, needs a small TLA+ model in `specs/<feature>/` that passes `npm run models`. Layout, copy and pure functions don't. [State machines](handbook/state-machines.md) shows how to write one.
- **Comments say the rule, not where it came from.** Explain why the code does what it does in a sentence. Don't point at planning documents that aren't in this repository.

Small, focused pull requests get reviewed fastest. Anything beyond a bug fix needs an approved issue first (see [Open an issue first](#open-an-issue-first)).

## Licence

Maglev is GPL-3.0-only. By sending a pull request you agree that your contribution is released under the same licence.
