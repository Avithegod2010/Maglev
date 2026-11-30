<p align="center">
  <img src="assets/brand/readme-header.svg" alt="Maglev, an open-source Android app that downloads almost any link: videos, files and torrents" width="100%">
</p>

<p align="center">
  <a href="https://github.com/Kaos599/Maglev/actions/workflows/ci.yml"><img alt="CI" src="https://img.shields.io/github/actions/workflow/status/Kaos599/Maglev/ci.yml?style=flat-square&label=CI&labelColor=05070A"></a>
  <a href="https://github.com/Kaos599/Maglev/releases"><img alt="Release" src="https://img.shields.io/github/v/release/Kaos599/Maglev?include_prereleases&style=flat-square&label=release&labelColor=05070A&color=CCFF00"></a>
  <a href="https://github.com/Kaos599/Maglev/releases"><img alt="Downloads" src="https://img.shields.io/github/downloads/Kaos599/Maglev/total?style=flat-square&label=downloads&labelColor=05070A&color=CCFF00"></a>
  <img alt="Status: stable" src="https://img.shields.io/badge/status-stable-CCFF00?style=flat-square&labelColor=05070A">
  <img alt="Android 7+" src="https://img.shields.io/badge/Android-7%2B-00E5FF?style=flat-square&labelColor=05070A">
  <img alt="Engine: Rust + librqbit" src="https://img.shields.io/badge/engine-Rust%20%C2%B7%20librqbit-E8ECEF?style=flat-square&labelColor=05070A">
</p>

<p align="center">
  <a href="https://www.saashub.com/maglev-downloader"><img src="https://cdn-b.saashub.com/img/badges/approved-dark.png" alt="Maglev on SaaSHub" height="40"></a>
  <a href="https://www.opensourcealternatives.to"><img src="https://www.opensourcealternatives.to/badge-osa.svg" alt="As seen on Open Source Alternatives" height="40"></a>
</p>

<h3 align="center">Maglev: download YouTube, Instagram and X videos, files and torrents on Android. Free, open source, no ads.</h3>

## Table of contents

- [Intro](#intro)
- [Download YouTube, Instagram Reels and X videos on Android](#download-youtube-instagram-reels-and-x-videos-on-android)
- [Screenshots](#screenshots)
- [Download](#download)
  - [Check the APK is genuine](#check-the-apk-is-genuine)
- [Features](#features)
- [Comparison with other apps](#comparison-with-other-apps)
  - [A 1DM, ADM and IDM+ alternative](#a-1dm-adm-and-idm-alternative)
  - [A LibreTorrent and Flud alternative](#a-libretorrent-and-flud-alternative)
- [What's next](#whats-next)
- [Building from source](#building-from-source)
- [Contributing](#contributing)
- [Disclaimer](#disclaimer)
- [FAQ](#faq)
- [License](#license)
- [Star History](#star-history)

## Intro

Maglev is a free, open-source Android app that downloads YouTube, Instagram and X videos, files, magnets and torrents from any link you paste or share. Videos get a quality picker, and everything gets pause and resume. It also has a browser that finds videos on a page, search across torrent sources, feeds and subtitles. No ads, no tracking, no account. Android 7 and later, GPL-3.0.

## Download YouTube, Instagram Reels and X videos on Android

Maglev is a free YouTube, Instagram Reels and X (Twitter) video downloader for Android. Share or paste the video's link, and Maglev reads it with yt-dlp on your phone and shows up to 6 qualities. Pick one and it downloads, with pause and resume, into `Download/Maglev`. Other sites may work when yt-dlp can read them without signing in; Vimeo and Reddit now ask for an account, so Maglev says so and offers to open the page.

1. Share the link to Maglev from YouTube, X or Instagram, or copy it and tap **+** in Maglev to paste it.
2. Pick a quality.
3. Watch it download. The file lands in `Download/Maglev`.

In Maglev's browser you can also long-press a video on YouTube, X or Instagram and choose **Download this video**. Guides: [YouTube downloader for Android](https://harshdayal.dev/maglev/youtube-downloader-android), [Instagram Reels downloader](https://harshdayal.dev/maglev/instagram-reels-downloader) and [X (Twitter) video downloader](https://harshdayal.dev/maglev/twitter-video-downloader).

What to expect:

- A video behind a sign-in (private accounts, many Instagram posts, age-gated videos) may not download. Maglev says "needs sign-in". Public Reels and posts are the ones that can work.
- Live streams and protected video can't be saved, and Maglev never gets around DRM.
- yt-dlp updates itself once a day on Wi-Fi (Settings › Updates › Video sites). You can turn that off or allow mobile data.
- The arm64 APK is about 43 MB because Python and yt-dlp are bundled.
- Download only what you have the right to.

## Screenshots

<p align="center">
  <img src="store/images/canon/browser.png" alt="Video downloader for Android: the videos and files Maglev found on a web page" width="32%">
  <img src="store/images/canon/stream-sheet.png" alt="HLS and m3u8 downloader for Android: choosing a stream's quality and audio" width="32%">
  <img src="store/images/canon/search.png" alt="Torrent search for Android: results from several sources in one list" width="32%">
</p>
<p align="center">
  <img src="store/images/canon/transfers.png" alt="Android download manager: torrents and links with speed and time left" width="32%">
  <img src="store/images/canon/feeds.png" alt="RSS torrent auto-download on Android: feeds with download rules" width="32%">
  <img src="store/images/canon/assistant.png" alt="An assistant that asks first: a proposed download waiting for confirmation" width="32%">
</p>

## Download

> [!NOTE]
> Maglev needs Android 7.0 or later. It isn't on Google Play yet, so you install it from GitHub, from Orion Store, or with Obtainium to get updates automatically. It isn't on F-Droid yet either.

[<img src="https://raw.githubusercontent.com/machiav3lli/oandbackupx/034b226cea5c1b30eb4f6a6f313e4dadcbb0ece4/badge_github.png" alt="Download the Maglev APK from GitHub" height="80">](https://github.com/Kaos599/Maglev/releases/latest)
[<img src="https://raw.githubusercontent.com/ImranR98/Obtainium/main/assets/graphics/badge_obtainium.png" alt="Add Maglev to Obtainium for automatic updates" height="80">](https://apps.obtainium.imranr.dev/redirect?r=obtainium://add/https://github.com/Kaos599/Maglev)
[<img src="assets/readme/orion-badge.png" alt="Get Maglev on Orion Store" height="80">](https://rookieenough.github.io/Orion-Data/redirect.html?id=maglev)

Each release has four APKs. Pick the one for your phone:

| File | Choose it if |
|---|---|
| `Maglev-<version>-arm64-v8a.apk` | your phone is from the last six years. Most people want this one. |
| `Maglev-<version>-armeabi-v7a.apk` | you have an older 32-bit phone. |
| `Maglev-<version>-x86_64.apk` | you use an emulator or a Chromebook. |
| `Maglev-<version>-universal.apk` | you aren't sure. It runs on every device. |

### Check the APK is genuine

Release APKs are built by GitHub Actions from this repository, and every one is signed with the same key. Its SHA-256 certificate fingerprint is:

```
c8e15bd47fb39fb2248d8b501a677e61be564d52ba535e31a1608564e35df3c4
```

To check a file before you install it, run `apksigner verify --print-certs` on it (apksigner comes with the Android SDK build tools) and compare the `SHA-256 digest` line with the fingerprint above.

Each release also has a `SHA256SUMS` file listing the SHA-256 hash of every APK in it. Download it next to the APK and run:

```
sha256sum -c --ignore-missing SHA256SUMS
```

It prints `OK` for each file that matches. On Windows, `Get-FileHash <file> -Algorithm SHA256` gives the same hash to compare by hand. The hashes change with every release; the certificate fingerprint above never does.

### Beta builds

> [!WARNING]
> Beta builds are built from unfinished code every night. They may break, lose their own data or fail to start. Keep using the normal Maglev for anything you care about.

Maglev Beta is a separate app, "Maglev Beta" with the Night Train icon (amber train on indigo), that installs next to the normal Maglev. It has its own downloads (in `Download/Maglev Beta`), settings and history, and uninstalling it leaves the normal app as it was. It carries a nightly build of the code in progress and, before a release, the release candidate. The newest build is always on the [`beta` release](https://github.com/Kaos599/Maglev/releases/tag/beta), with its own signing certificate fingerprint in the notes.

To get updates with Obtainium, add `https://github.com/Kaos599/Maglev` as a new app, turn on "Include prereleases", set "Filter release titles by regular expression" to `^Maglev Beta `, and turn on "Use release title as version string". For release candidates only, use `^Maglev Beta .*-rc\.` instead.

Maglev keeps a record of its own crashes on the phone. Beta builds will keep a more detailed log. Neither is ever sent anywhere; you share it yourself if you want to.

## Features

### Torrents and magnet links
- Open magnet links and `.torrent` files from any app.
- Pick which files to download before you start.
- Keeps going with the screen off, and picks up again if Android closes the app.
- Stop seeding at a ratio or time you choose.

### Video sites
- Share or paste a YouTube, X, Instagram or other video link, then pick a quality.
- Maglev keeps its video-site support up to date by itself (Settings › Updates › Video sites).
- A video behind a sign-in may not download. Maglev shows a "needs sign-in" message when that happens.

### Any link
- Paste or share a link. A video page gets a quality picker, a file starts at once, and a magnet link or `.torrent` file opens Add torrent.
- Pause, resume and retry, even after a restart.
- Split a file into several parts that download at once (Parts per download), where the server allows it.
- An expired link asks for a fresh one and carries on where it stopped.

### A browser that finds videos on a page
- Blocks ads and trackers before they load.
- Play a video and Maglev lists it, along with the page's other files.
- Saves streaming video (HLS and DASH) as one file, at the quality you pick.
- Tabs (swipe the address bar to switch), history and pop-up blocking.
- Downloads that start without a tap go to the tray, pages can't fill your Back history, known crypto-mining scripts are blocked, and pages open over HTTPS when the site supports it.
- Doesn't get around DRM. Netflix-style video and live streams can't be saved, and Maglev says so.

### Subtitles for your videos
- Find subtitles for a video you've downloaded, from 21 free sources, with no account.
- Open a finished link download's menu in Transfers, a torrent's options, or the ⋯ next to a video in its Files tab, then tap **Find subtitles**.
- Results are grouped as "Fits this file", "Probably fits" and "May be out of sync".
- The subtitle is saved next to the video as `<video name>.<lang>.srt` (or `.ass` or `.vtt`), so players pick it up. If one is already there, you choose Replace or Keep both.
- In Settings > Finding things > Subtitles you pick and order languages, set a hearing-impaired preference and turn each source on or off. The source list updates itself from Maglev's signed list.
- Two sources match by file fingerprint: Subtis for Spanish and Napisy24 for Polish. The rest match by name.
- Maglev sends the video's name to the sources you turn on, and for those two a fingerprint of the file (its size and a hash of its first and last 64 KB). Nothing else, and nothing until you tap Find subtitles.

### Torrent search
- One search box across 40+ public sources, with duplicate results merged.
- A warning on sources known for fake uploads.
- A size range slider hides results that are too small or too big.
- Add your own Jackett or Prowlarr indexer.

### RSS feeds with auto-download
- Follow a show or add any RSS feed, and new episodes download by your rules.

### Assistant (optional)
- Ask in plain words, like "why is this stuck?" or "what's eating my storage?".
- It shows what it wants to do and waits for you to confirm.
- Runs on your own [OpenRouter](https://openrouter.ai) key. Turn it off and the tab disappears.

### You stay in control
- Wi-Fi only, VPN only or charging only, and a pause when the battery runs low.
- Transfers says why a download is held, with a button to change that setting.
- Speed limits and a schedule for when downloads run.
- Files go to `Download/Maglev`, or any folder you choose.
- Swipe a row in Transfers to pause, resume or remove it, and see a file type icon on each card (a torrent's comes from its biggest file).
- Backup and restore: your settings, search sources, torrents and downloads in one file, and your stats if you tick Include stats. API keys are never included.
- Search your settings from the top of Settings. After an update, a short sheet shows the main new feature.
- OLED, Dim and Light themes.

Everything else is on the [Maglev website](https://harshdayal.dev/maglev#features).

## Comparison with other apps

The [full comparison](https://harshdayal.dev/maglev/compare) covers ten Android apps, row by row, with a source for every answer.

### A 1DM, ADM and IDM+ alternative

Looking for a 1DM alternative, an IDM-style download manager for Android, or an ADM (Advanced Download Manager) alternative? Maglev covers the same everyday jobs, and its code is open.

What carries over:

- Download links in several parts at once, with pause, resume and retry, even after a restart.
- A built-in browser that finds the videos and files on a page.
- Torrents and magnet links in the same app.
- Wi-Fi only, speed limits, a schedule and a pause on low battery.

What differs:

- Maglev is open source (GPL-3.0). Its browser blocks ads and trackers, and the app has no ads and no analytics.
- It saves streaming video (HLS and DASH) as one file at the quality you pick.
- It searches torrent sites from one box.
- It finds subtitles for videos you've downloaded, from 21 free sources.

Side-by-side guides, with what is the same, what is different and when the other app is the better pick:

- [Maglev vs 1DM+](https://harshdayal.dev/maglev/1dm-alternative)
- [Maglev vs ADM](https://harshdayal.dev/maglev/adm-alternative)

### A LibreTorrent and Flud alternative

Looking for an open-source torrent client for Android? Maglev opens magnet links and `.torrent` files, lets you pick files, follows RSS feeds and runs in the background, like LibreTorrent and Flud.

What carries over:

- Magnet links, `.torrent` files and file selection.
- RSS feeds with download rules.
- A Wi-Fi only option.

What differs:

- Maglev also downloads video links and files, so you don't need a second app.
- Search runs across 40+ public sources with duplicates merged. You can add your own Jackett or Prowlarr indexer.
- It finds subtitles for the videos you download, from 21 free sources.
- It has no ads and no tracking. Maglev is open source, as LibreTorrent is. Flud's source isn't published.

Side-by-side guides:

- [Maglev vs LibreTorrent](https://harshdayal.dev/maglev/libretorrent-alternative)
- [Maglev vs Flud](https://harshdayal.dev/maglev/flud-alternative)

## What's next

- Sign-in prompts for routers and NAS pages. (The rest of Browser basics, from 0.25, has shipped: bookmarks, a new-tab page, file upload on web forms, and site dialogs.)
- Search inside the browser's found files, and keeping a page's file list after you leave it.
- Choosing which ad-block lists to combine, and per-site rules beyond "allow ads here".
- A Google Play build.

## Building from source

**Requirements:**

- Node 22
- The Android SDK
- A phone or emulator

You don't need Rust. CI compiles the engine (`libmaglev_core.so`) on every push.

```bash
git clone https://github.com/Kaos599/Maglev.git && cd Maglev
npm install --legacy-peer-deps
npx expo run:android
```

Debug builds use a mock engine until the native library is present. For the real engine, download the `jniLibs-<abi>` artifact from a CI run and unpack it into `modules/maglev-engine/android/src/main/jniLibs/`. Maglev ships its own native module, so it runs as a development build (`expo run:android`), not in Expo Go.

**Tests:**

```bash
npm test                 # ABI-split plugin + contract suite
npm run test:contracts   # contract suite on its own
npm run test:search      # search providers against offline fixtures
node scripts/test-plugins.js
```

CI also runs the Rust unit tests and checks every engine build for librqbit symbols and 16 KB page alignment.

Subtitle sources are ported from the [Bazarr+](https://github.com/LavX/bazarr-provider-catalog) provider catalog (MIT). Icons are [Pixelarticons](https://github.com/halfmage/pixelarticons) by Gerrit Halfmann (MIT). The browser's built-in block list comes from the [StevenBlack/hosts](https://github.com/StevenBlack/hosts) base list (MIT); rebuild it with `node scripts/build-blocklist.js`.

## Contributing

Bug reports, fixes and ideas are welcome. Read [CONTRIBUTING.md](CONTRIBUTING.md) before you open a pull request; the [handbook](handbook/README.md) explains how Maglev works, how to test it, and how features are modelled as state machines. For a new screen, follow [DESIGN.md](DESIGN.md). To report a bug, use **About → Report a bug** in the app, or the [bug report form](https://github.com/Kaos599/Maglev/issues/new?template=bug.yml). Security problems go through [private reporting](https://github.com/Kaos599/Maglev/security/advisories/new) (see [SECURITY.md](SECURITY.md)). Everyone taking part follows the [code of conduct](CODE_OF_CONDUCT.md).

Much of Maglev's code is written by AI agents from my specs. I review every change, and contract tests decide what ships.

## Disclaimer

Maglev **does not host, store or distribute any content**. Search sends your query to public indexes run by third parties, and the browser talks only to the sites you open and the block-list addresses in Settings. The assistant sends your messages to OpenRouter only when you use it.

What you download, and following the law where you live, is up to you.

## FAQ

### Is Maglev a 1DM alternative?

Yes. Like 1DM+, Maglev downloads links and torrents and has a browser that finds videos on a page. Maglev is open source and has no ads. See [Maglev vs 1DM+](https://harshdayal.dev/maglev/1dm-alternative).

### Can Maglev download Instagram Reels?

Public Reels and posts, often yes. Paste or share the link, pick a quality, and Maglev saves the video. Instagram asks many posts for a sign-in, and those may not download. Maglev says "needs sign-in" when that happens. See [Instagram Reels downloader for Android](https://harshdayal.dev/maglev/instagram-reels-downloader).

### Can Maglev download X (Twitter) videos?

Public videos, often yes. Paste or share the post's link and pick a quality. A video behind a sign-in may not download, and Maglev says so. See [X (Twitter) video downloader for Android](https://harshdayal.dev/maglev/twitter-video-downloader).

### Can Maglev download YouTube Shorts?

Yes. Share or paste a Shorts link like any YouTube link and pick a quality. See [YouTube downloader for Android](https://harshdayal.dev/maglev/youtube-downloader-android).

### Can Maglev download YouTube videos?

Yes. Paste or share a YouTube link, pick a quality, and Maglev saves the video. X, Instagram and other video links work the same way. Maglev keeps its video-site support up to date by itself (Settings › Updates › Video sites). A video behind a sign-in may not download, and Maglev says so. It can't save live streams or DRM-protected video.

### Is there an open-source download manager for Android?

Maglev is one. It is free software under the GPL-3.0, and the code is in this repository.

### Can Maglev download m3u8 or HLS videos?

Yes, on-demand HLS (`.m3u8`) and DASH streams, including HLS with standard AES-128 encryption. Maglev lists the pieces, lets you pick quality and audio, and joins them into one video file. It refuses DRM-protected video and live streams, and says why.

### Can Maglev download subtitles?

Yes, for videos you have already downloaded. Tap **Find subtitles** on a finished download, or on a video in a torrent's Files tab. Maglev searches 21 free sources, with no account, and groups the results by how well they fit the file. The subtitle is saved next to the video, so players pick it up. Two sources match by file fingerprint (Subtis for Spanish, Napisy24 for Polish). The rest match by name, so check the fit. To fetch subtitles automatically when you add a video, turn on **Get subtitles for new videos** in Settings → Subtitles.

### Can Maglev download torrents and magnet links?

Yes. Open a magnet link or `.torrent` file from any app, pick the files you want, and Maglev downloads them in the background. It can also search public torrent sources and follow RSS feeds.

### Does Maglev have ads or tracking?

No. The app has no ads, no analytics SDKs and no account. The built-in browser blocks ads and trackers on the pages you open.

### Can I back up Maglev and restore it on a new phone?

Yes. In Settings > Backup and restore, export one file with your settings, search sources, torrents and downloads, and your stats if you tick Include stats. API keys are never included. On the new phone, open the file in Settings > Backup and restore and choose what to restore.

### Which Android versions does Maglev support?

Android 7.0 and later.

## License

Maglev is free software under the [GNU General Public License v3.0](LICENSE). You can use, study, change and share it. If you distribute a changed version, its source must stay available under the same licence.

It includes a modified copy of [librqbit](https://github.com/ikatson/rqbit) by Igor Katson, under the [Apache License 2.0](native/maglev-core/vendor/librqbit/LICENSE). The changes are listed in [`MAGLEV_PATCH.md`](native/maglev-core/vendor/librqbit/MAGLEV_PATCH.md).

## Star History

<a href="https://www.star-history.com/?repos=kaos599%2Fmaglev&type=date&legend=bottom-right">
 <picture>
   <source media="(prefers-color-scheme: dark)" srcset="https://api.star-history.com/chart?repos=kaos599/maglev&type=date&theme=dark&legend=bottom-right" />
   <source media="(prefers-color-scheme: light)" srcset="https://api.star-history.com/chart?repos=kaos599/maglev&type=date&legend=bottom-right" />
   <img alt="Star History Chart" src="https://api.star-history.com/chart?repos=kaos599/maglev&type=date&legend=bottom-right" />
 </picture>
</a>
