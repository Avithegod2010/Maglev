# Store screenshots

The store, README and website screenshots are rendered here from the app's own code, so a change to the
app's words, colours or icons is one command away from new pictures.

```bash
node --no-warnings store/render/render.mjs --sheet /tmp/store-screens.html   # every frame
python3 -I store/render/encode-site.py                                       # website images
SITE_DATE=YYYY-MM-DD node site/build/build-site.mjs && node site/build/verify.mjs
```

`render.mjs <id> [<id> ...]` renders single frames (and skips the fastlane copy and the site screens).
Needs Node 22.18 or newer (it imports the app's `.ts` files directly), the repo's `node_modules` (fonts),
and `playwright-core` with its headless Chromium, found the same way as `site/build/verify.mjs` does
(`npx --yes playwright-core@1.58.2 --version` once, or set `PLAYWRIGHT_CORE`). `encode-site.py` needs
Pillow 11.2 or newer; `sharp` is not in the app's dependencies.

## What it writes

| Output | What |
|---|---|
| `store/images/canon/<id>.png` | Every frame, 1080 x 1920. The first six names stay fixed: other listings link to them. |
| `fastlane/metadata/android/en-US/images/phoneScreenshots/1.png`..`8.png` | The frames in `FASTLANE` (`frames.mjs`), in that order. Released features only. |
| `store/render/out/screens/<site id>.png` | Bare 1080 x 2400 screens for frames with a `site` id. `encode-site.py` turns them into `site/assets/screens/<id>-{540,1080}.{webp,avif}`, and `site/build/content.json` refers to them by id. |

`store/render/out/` is scratch (the generated HTML pages and the bare screens) and is not committed.

## Where things come from

| Piece | Source |
|---|---|
| Words | `constants/copy.ts`, `constants/debridAddCopy.ts`, `utils/subtitles/copy.ts`, `utils/browser/hardening.ts`, `components/transfers/model.ts`. Words written inline in a component are checked with `inline(file, text)` in `lib/app.mjs`: the render stops if the app no longer says them. |
| Colours | `buildColors()` from `constants/theme.ts`, the default OLED theme with the lime accent |
| Fonts | Inter and Silkscreen from `node_modules/@expo-google-fonts` (the Clean font style) |
| Icons | `components/icons.generated.ts` (Pixelarticons) and the tab glyphs in `components/tabs/tabGlyphs.ts` |
| Tab bar | `defaultTabPrefs()` and `visibleTabs()` from `components/tabs/tabPrefs.ts`, labels from `app/(tabs)/_layout.tsx` |
| Sizes, speeds, time left | `constants/format.ts` and `utils/rates.ts`, from the bytes and seconds in `data.json` |
| Sample content | `data.json`: Blender open movies and Linux releases, no real people and no private data |
| Film stills | `assets/`: *Big Buck Bunny* and *Sintel* © Blender Foundation, CC BY 3.0 |

`data.json` → `pending` holds the words of features that are still on a branch (Boost, photo choice,
share and download, streams saved as MP4). Each template uses the app's string as soon as dev has it.
Frames marked `unreleased` in `frames.mjs` stay out of fastlane and the website.

## Layout

One layout for every frame (`render.mjs`): a 1080 x 1920 canvas with a dot grid and one lime glow, a
two-line headline (Inter Bold 88, the second line lime), one sub-line, a phone with an 840 px screen
(the app's 434 dp width, so the UI is drawn at its final size and never resampled), the mark's cyan
speed lines at the phone's left edge, and one callout: an enlarged copy of the key element, cut from a
sharper render of the same screen, in a 3 px lime ring. Screens whose key control sits at the bottom
(`pinned`) render at a shorter height so the control lands inside the canvas.

To add a frame: write the screen in `screens/` (a function from `data.json` to `{ css, body }`), add
its sample data, and add an entry to `FRAMES`. Keep headlines short and plain.
