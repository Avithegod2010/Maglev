# Add multiple links at once

Issue: #552. Not built yet. This page is the design the code will follow. Where it says "must", a pull request that breaks it will not be merged.

The batch reuses the 1.3 playlist queue, which is modelled in [specs/video-sites-quick/](../../specs/video-sites-quick/README.md) (`PlaylistQueue.tla`). Read that README's queue section first.

## Contents

1. [The problem](#the-problem)
2. [What exists today](#what-exists-today)
3. [Options considered](#options-considered)
4. [The recommendation](#the-recommendation)
5. [The flow](#the-flow)
6. [Finding links in text](#finding-links-in-text)
7. [The review list](#the-review-list)
8. [Options for the batch](#options-for-the-batch)
9. [How links are resolved](#how-links-are-resolved)
10. [After Add](#after-add)
11. [Limits and errors](#limits-and-errors)
12. [Android closing Maglev](#android-closing-maglev)
13. [Is a model worth it](#is-a-model-worth-it)
14. [Copy](#copy)
15. [Data flow and where the code goes](#data-flow-and-where-the-code-goes)
16. [Edge cases](#edge-cases)
17. [Build units](#build-units)
18. [Phone checks](#phone-checks)
19. [Owner answers (2026-12-05)](#owner-answers-2026-12-05)

Mockup: [add-many-links.html](add-many-links.html) (the + menu on Transfers, paste box, review list, options sheet, toast with Undo, .txt import, a 534-link list, the review list for a share).

## The problem

Each link has to be pasted and added on its own. People with a list (a chat message with ten links, a .txt of mirrors, a page of magnets) paste, tap Get info, Start, go back, and repeat. #552 asks for one paste, one review, one tap.

## What exists today

| Piece | Where | What it does now | What this design needs |
|---|---|---|---|
| Add a link | `app/add-download.tsx` | One link: `normalizeIncoming`, then magnet or `.torrent` → Add torrent, playlist → Choose videos, video page → read, `.m3u8`/`.mpd` → stream sheet, else probe (and a 20 s page guess on `NOT_A_FILE`/`LINK_REFUSED`). Paste keeps the whole clipboard as one link. | The field counts links. Two or more open the review screen. |
| Link recognised line | PR #533 (`utils/linkRecognised.ts`, `recognisedCopy`), open, not merged | "Recognised: YouTube video" under the field. | Its classifier names each row in the review list. If #533 is not merged first, the batch unit brings `recognisedLink` in. |
| Choose videos | `app/choose-videos.tsx`, `KT/videosites/PlaylistQueue.kt` | Picked videos go to a queue on disk (`videoQueueStart`), cap `MAX_ENTRIES = 500`, read one at a time with a 90 s limit, Stop adding, results, survives Android closing Maglev. Transfers shows it through `VideoWorkBanners`. | The batch is a queue of this kind, with more entry kinds. |
| Share | `KT/share/QuickShareActivity.kt`, `ShareClassify.classifyFirst` | Takes one link from shared text and drops the rest: a magnet first wherever it sits, then a `.torrent` link, then the first web link. Its trailing-punctuation rule always strips `)`. `SEND_MULTIPLE` takes torrent files only. A `.txt` sent as a file is not read. | Text with 2+ links goes to the review screen. |
| Clipboard offer | `EngineContext.checkClipboard`, `utils/addableLink.ts` | Offers a copied link only when the whole clipboard is one link. | A clipboard with several links offers "Review N copied links". |
| Duplicates | Torrents: infohash = torrent id (`DUPLICATE` from the core). Files: `QuickShareAdd.findExisting` on `url_display`. Video pages: `VideoWork.pageLinkMatches`. Browser: `transferKey` (drops the query). | Each check is one kind only. | One function that checks a found link against Transfers per kind. `transferKey` must not be used for video pages: it drops `?v=`, so every YouTube watch link would match every other. |
| Mobile data | `settings.network.wifiOnly`, `mobileDataLine(onMetered, wifiOnly, size)` | No "ask before a big add" prompt exists. Wi-Fi only holds transfers; otherwise a line says the size. | The line, with a count instead of a size. No new prompt (see [owner answers](#owner-answers-2026-12-05)). |
| Read slot | none | No limit on reads at once. The playlist queue runs one entry at a time, and one queue at a time (`nextRunning`). | The batch's video entries go through that one runner, which is the read slot. |
| Notice with Undo | `showNotice({message, actionLabel, onAction}, ms)`, `NoticeHost` | Remove uses Undo with the engine's timeout. | One notice after Add. |

## Options considered

**A. Read everything first.** Probe every file link and read every video page before the review list shows, so each row has a real name and size.
- Pros: the list shows sizes; problems show before Add.
- Cons: 500 links means 500 probes and up to 500 yt-dlp reads before anything happens. Minutes of waiting, rate limits from YouTube, and a screen that dies with the work if Android closes Maglev. Breaks the "lazy reads" ask.

**B. Review from the text alone, add through a queue on disk (recommended).** The list is built with no network: kind from the link's shape, name from the link (file name, magnet `dn`, site name). Add writes one batch to disk and a background runner works through it: torrents and files quickly, video pages one at a time.
- Pros: the list opens at once for any size. Reads are lazy and one at a time. Survives Android closing Maglev because it is the playlist queue, which already does. One code path for paste, .txt and share.
- Cons: sizes and real titles only appear in Transfers. A link that turns out to be a web page with no file fails after Add, not before (it gets a result line).

**C. Loop over the one-link flow.** Add a link calls `startDownload` / `addTorrent` for each link from the screen.
- Pros: least new code.
- Cons: the loop lives in the screen, so leaving or Android closing Maglev drops the rest (the model already rejects this as `MemoryQueue.cfg`: `AllPickedAccountedFor` breaks in 3 steps). No video reads without blocking the screen.

**D. Probe lazily in the review list.** As B, but file links are probed while visible, to show sizes.
- Pros: sizes for files before Add.
- Cons: a paste of 500 links fires probes as you scroll, before you have said yes, and the result is stale by the time you tap Add. The owner decided against it: no probing before Add.

## The recommendation

**B.** The review list is built from the text alone, off the screen's thread. Add hands one batch to a generalised playlist queue (`LinkQueue`, the same file and lock as `PlaylistQueue`), which adds torrents and file links straight away and reads video pages one at a time. One notice with Undo, one line on Transfers, a result per link.

## The flow

1. **In.** Any of:
   - Add a link: type or paste text. The line under the field says "Found 12 links" and the button becomes **Review 12 links**. One link keeps Get info and the recognised line, exactly as today.
   - Add a link: **Import a .txt file** opens the system picker (`expo-document-picker`, `type: ['text/plain']`).
   - Transfers: the **+** button's menu gets **Add multiple links**, right after Type a link. It opens the same Add a link screen with the field focused, and Import a .txt file is on that screen. No second screen.
   - Share text with 2+ links from another app, or share a `.txt` file. The review list opens in the app, not on the Quick card (one link still uses the Quick card).
   - The clipboard offer on Transfers, when the clipboard holds 2+ links: "Review 12 copied links".
2. **Review** (`app/add-links.tsx`): each link with a tick box, its kind, a name, a line saying why when it isn't ticked. Options row. **Add N links**.
3. **Add**: the batch is written to disk, the screen closes to Transfers, a notice says "Adding 9 links." with **Undo**.
4. **Runs**: torrents and file links appear in Transfers in a second or two; video pages appear as each is read. The Transfers line says "Adding links: 3 of 9" with **Stop adding**.
5. **Ends**: "Added 7 of 9 links. 2 couldn't be added." with **Show details** (a result per link) and **Dismiss**.

## Finding links in text

A pure function `extractLinks(text): FoundLink[]` in `utils/linkBatch.ts`, runnable in plain node like `utils/linkRecognised.ts`.

- Matches, in one pass, in text order: `magnet:?` links, `http://` and `https://` links, and a bare 40-hex or 32-base32 info hash only when it is alone on its line (a hash inside a sentence is far more often a commit id). A bare hash row starts **unticked** with "Info hash. Tick it to add it as a torrent.": a list of commit ids must never join the torrent network on one tap.
- Also matches `ftp://`, `file://`, `content://`, `intent:` so they can be shown as "can't be added" instead of vanishing.
- Trailing punctuation is trimmed (`.,;:!?'"`, closing quotes) and a closing `)` only when the link has more `)` than `(` (Wikipedia links keep theirs; Markdown `[x](url)` loses it).
- Each link goes through `normalizeIncoming`, the same as one pasted link.
- **Key** for merging and for the Transfers check:
  - magnet or hash: `btih:` + the info hash in lower-case hex (`parseSource` in `modules/maglev-engine/src/magnet.ts`).
  - web link: lower-case scheme and host, `www.` and `m.` dropped, fragment dropped, default port dropped, a trailing `/` dropped, percent-escapes upper-cased, query parameters sorted, and the tracking parameters the browser already strips (the list in `utils/browser/`, imported, not copied) dropped. The rest of the query stays: `?v=` and `?id=` are what make two links different.
  - YouTube's short form `youtu.be/x` becomes `youtube.com/watch?v=x`, so both spellings merge.
- **One fixture for both parsers.** Kotlin needs the same answer for "how many links are in this share" (below). The cases live in one JSON fixture read by `scripts/test-add-flow.js` and by the Kotlin unit test, as `shareClassify.fixture.json` already is for the share classifier. "Two or more" always means two or more distinct keys.
- Text over 2 MB is refused before parsing ("This file is too big to read. Split it and try again."). 2 MB is about 20,000 links, far past the cap.
- Runs in the JS thread inside `InteractionManager.runAfterInteractions` in chunks of 200 lines with a yield between chunks, so typing and scrolling stay smooth. 500 links take well under 50 ms in node; the chunking is a guard for 20,000-line files.

## The review list

Each row: tick box (the whole row is the target, at least 64 dp tall), a type icon (Pixelarticons), a name in mono, and one line under it.

| Kind | How it's decided | Icon | Name | Line | Ticked |
|---|---|---|---|---|---|
| Torrent (magnet) | `isTorrentSource` | `magnet` | `dn=` if any, else "Magnet link" | "Magnet link" | yes |
| Bare info hash | `infoHashToMagnet`, alone on its line | `magnet` | the first 12 characters | "Info hash. Tick it to add it as a torrent." | no, can tick |
| Torrent file link | path ends `.torrent` | `magnet` | file name | "Torrent file · host" | yes |
| Video page | `isVideoLink`, not a playlist | `file-video` | `recognisedLink`: "YouTube video", "Instagram post" | host + path | yes |
| Stream | path ends `.m3u8` or `.mpd` | `stream` | file name or host | "Stream · host" | yes |
| File | path's last part has an extension | `file` | file name | "File · host" | yes |
| Other web link | anything else `http(s)` | `link` | host + path | "Link · checked when added" | yes |
| Playlist | `isPlaylistUrl` | `queue` | "YouTube playlist" | "A playlist. Add it on its own to pick videos." | no, can't tick |
| Own network | host is a private or loopback address | `network` | host | "On your own network. Add it on its own." | no, can't tick |
| Not a web link | `ftp:`, `file:`, `content:`, `intent:` | `warning` | the link | "Not a web link. Maglev can't add it." | no, can't tick |
| Already in Transfers | [the check below](#already-in-transfers) | its kind | its name | "Already in Transfers" | no, can tick |
| Over the cap | the 501st ticked link and after | its kind | its name | "Over the limit for one add" | no, can't tick until another is unticked |

The icon names are all in `components/icons.generated.ts` today (`magnet`, `file-video`, `stream`, `file`, `link`, `queue`, `network`, `warning`).

- **Merged duplicates.** Links with the same key show once, at the first place they appear, with a "2×" tag. Only the first spelling is added.
- **Playlists are never added from a batch.** The playlist rule from 1.3 (`PlaylistAlwaysPicked`: never added without Choose videos) holds. A `watch?v=…&list=…` link is a video, not a playlist, as in the one-link flow.
- **Own-network links** need the "Allow this device" answer the one-link flow asks for; a list from a file or a share must not get it silently.
- Above the list: "7 ticked · 2 already in Transfers · 3 can't be added" (not a live region: TalkBack hears each row's own checked state; the counts are announced only after Select all and Clear), then chips (each with a 44 dp target) **All**, **Ticked**, **Not ticked**, **Select all**, **Clear**. Select all ticks every row that can be ticked except "Already in Transfers" ones, so it never re-adds by accident. You can still tick one of those by hand.
- The list is a `FlashList` (as Transfers), so 500 rows draw only what is on screen. Rows are two lines with a minimum height of 64 dp and grow with the font size; the name is one line with an ellipsis in the middle, the reason wraps.
- The screen title is "Review links". The counts line says how many were found; the button says how many go in.

### Already in Transfers

`matchTransfers(found, telemetry)` in `utils/linkBatch.ts`, per kind:

- Torrent: info hash equals a torrent's id.
- File, stream, other link: the key equals the key of the download's full saved link (`url`), never `url_display`: the display form drops the query, so `/dl?id=5` and `/dl?id=6` would look the same.
- Video page: `VideoWork.pageLinkMatches`'s rule, ported to TS (same normalisation the engine uses for `page_url`), against downloads' `page_url`.

Finished downloads count as "Already in Transfers" too (it matches `findFinishedDownload` in the one-link flow, which warns and still allows another copy). The row can be ticked by hand for that reason.

## Options for the batch

One row above Add: "Options · Download/Maglev · Videos 720p · Start now". It opens a sheet:

| Option | Choices | Default | Applies to |
|---|---|---|---|
| Save to | the folder line and **Change** (`pickFolderForThisDownload`) | your download folder, sorted by type if Sort by type is on | every link; torrents get it as `outputFolder` |
| Video pages | Best, 720p, 480p, Audio only (`PLAYLIST_QUALITIES`) | `defaultPlaylistQuality(prefs)`, as Choose videos | video pages only. Shown only when a ticked row is a video page. Audio only uses your Audio settings, snapshotted at Add. |
| When added | Start now, Add paused | Start now | every link (`paused: true` on `addTorrent` and `addDownload`) |

What is left out, on purpose: per-row options, Parts (uses the Settings value), file renaming, subtitles (Auto from Settings applies as for any add), a per-batch network choice.

**Mobile data.** No new setting. The existing rule holds: with Wi-Fi only on, every transfer waits for Wi-Fi as it does today; the sheet says "Follows Settings › Network." On mobile data with Wi-Fi only off, a line above Add says "You're on mobile data. 9 links. Each size is known once it's checked." Sizes aren't known before Add (nothing is probed before you tap it), so `mobileDataLine` gets a count form. There is no per-batch Wait for Wi-Fi choice; see [owner answers](#owner-answers-2026-12-05).

## How links are resolved

The runner is `PlaylistQueue`'s loop, generalised (`LinkQueue`; the file can keep its name). An entry has a `kind`: `video`, `torrent`, `file`, `stream`, `link`.

- **Two passes.** The runner takes every non-video entry first (they are quick: no yt-dlp), then the video entries. So the batch shows progress at once and a slow site never holds back a magnet.
- `start` becomes kind-aware: today it drops every entry that isn't `http(s)` (`PlaylistQueue.kt`, the `^https?://` check), which would drop magnets. Entry ids stay index-based (`e0`, `e1`…), not taken from keys.
- **torrent**: `EngineHost.addTorrent(source, {paused, outputFolder})`. A `.torrent` link is fetched by the engine as today. No metadata wait: the torrent shows "Getting the file list" in Transfers, all files picked, as with Add without asking. `DUPLICATE` → `duplicate`.
- **file / link**: probe (`probeUrl`, no `allowLan`), then `addDownload` with the probe's name. `NOT_A_FILE` or `LINK_REFUSED` → a quiet read of the page with the same 20 s give-up as the one-link flow; a video found there is added with the batch quality, otherwise `failed` with "Not a file, and no video on the page." `IS_STREAM` → handled as **stream**.
- **stream**: `probeStream`, then the variant picked by the batch quality with the 1.3 rule (tallest at or below, else shortest above), through `startVideoSiteStream`.
- **video**: exactly `runEntry` today: reserve, read with the 90 s limit, `VideoSiteInfo.pick` by quality or `AudioAdd.choose`, space check, `adding`, add under `VideoWork.lock`.
- **One read at a time.** No two yt-dlp reads from one batch run together, and batches and playlist queues share the one runner (`nextRunning` picks one queue). That is the read slot: there is no other limit in the app today, and this design does not add a global one.
- **Everything is one at a time**, probes included. The runner's recovery rule is "an entry at `reading` or `adding` was cut off, so redo it", which only holds when one entry is in flight. Torrents and files are quick, so pass 1 is still seconds for dozens of links.
- **Every step has a time limit**, so one stuck host can't hold the batch (the model's `NoItemLimit.cfg` is why): a probe or a stream probe 30 s, a video read 90 s as today, a page guess 20 s. Past it the entry is `timeout`.
- **Wi-Fi only.** Probes and reads use data. With Wi-Fi only on and no Wi-Fi, the batch is set to `waitingNetwork` (not busy, so the foreground service can stop) and the network callback the transfer rules already use kicks it when Wi-Fi is back. Its line says "Waiting for Wi-Fi".
- **A list that stops itself.** Today a rate limit or a sign-in problem on one entry stops the whole playlist (`STOPS_LIST`), which is right when every entry is on one site. In a batch it must stop only the entries **on the same site**; entries on other sites and non-video entries carry on. The site comes from the entry's own link (`VideoHosts.siteOf(entry.url)`), because a rate-limit error carries no site. The queue's single `listStoppedBy` / `listStoppedSite` / `usedSite` become a map `stoppedSites: {site: code}`, and **Try these with my account** and its grant work per site. This changes a modelled flow (see [Is a model worth it](#is-a-model-worth-it)).
- **Ownership is decided before the add.** Just before an entry is marked `adding`, the runner looks it up in Transfers (torrent by info hash, file by full link, video page by page link). Found → `duplicate` with `preexisting: true`, and it is never added or removed by this batch. Only after that check is it marked `adding`. So a match found at recovery can only be this batch's own add.
- **File links carry the batch's mark.** `addDownload` gets an `origin` of `<batchId>:<entryId>`, which the engine saves with the download. Recovery looks for that mark, so two links that differ only in their query are never mixed up.
- **A `.torrent` link** has no known hash before it is fetched. The runner fetches it (`resolveMetadata`), records the hash on the entry, then checks and adds as for a magnet.

## After Add

- The batch is written to disk (fsync) before the screen closes. If the write fails: the screen stays, "Couldn't save the list of links. Try again." Nothing is added.
- `router.dismissTo('/')`, then `showNotice({ message: 'Adding 9 links.', actionLabel: 'Undo', onAction }, batchUndoWindowMs())`: about 8 s, twice Remove's (about 4 s), and longer when Android's accessibility timeout asks for it.
- The notice has one slot and another notice can replace it. So the batch's line on Transfers also shows **Undo** until the same window ends. Undo is never lost to an error notice.
- **Undo** = Stop adding + remove what this batch added: under the lock, the batch state becomes `undoing`, every entry left is `stopped`, the read in flight is killed, and every entry at `added` that is not `preexisting` is removed (torrents with only the data this batch fetched; downloads with their partial files). `duplicate` and `preexisting` entries are never touched. Each remove is written on the entry (`removed`) through a write path that works outside `running`, and the batch ends as `undone` when all are done. Then the notice says "Removed the links you just added."
- An entry at `adding` when Undo lands (the engine call in flight) is looked up after the call returns, under the lock, and removed if it went in.
- Undo after the 8 s window: not offered. Stop adding on the Transfers line stops the rest; what was added stays, and is removed the normal way.
- Transfers: one `VideoWorkBanners` line for the batch, as for a playlist queue: "Adding links: 3 of 9" + Stop adding, then the summary + Show details + Dismiss. Show details opens `app/choose-videos.tsx?queue=<id>` (the results view already works for any queue; its title becomes "Links" for a batch).

## Limits and errors

| Case | What happens |
|---|---|
| More than 500 links found | The first 500 that can be added are ticked; the rest show "Over the limit for one add". A note above the list: "Only the first 500 are added. The list has 534 links. Add the rest afterwards." 500 is `PlaylistQueue.MAX_ENTRIES`, already the engine's cap. |
| Nothing found | The field's line says "No links found in this text." and the button stays Get info, disabled. |
| .txt not text (binary, UTF-16 without BOM detection fails) | "This file has no links Maglev can read." |
| .txt over 2 MB | "This file is too big to read. Split it and try again." |
| Engine stopped at Add | The screen stays with the engine-stopped banner and **Start engine**, as Add a link does today. Nothing is written. |
| One link fails | Its entry gets `failed` with a code; the batch carries on. The summary counts it; Show details names why (the one-link messages: `probeErrorView`, `videoSiteErrorMessage`). |
| Storage full | The 1.3 rule: before each entry the runner checks for a `storage_full` pause and, when the size is known, the free space. Either stops the batch: every entry left is "Not added: storage full". |
| Rate limit or sign-in on one site | Entries on that site stop with the reason; others carry on. **Try these with my account** works as for a playlist, for that site. |
| A link added from elsewhere while the batch waits | The check before the add finds it: `duplicate`, counted as "already in Transfers" in the summary, not as a failure. |
| Wi-Fi only on, no Wi-Fi | The batch waits (`waitingNetwork`) with "Waiting for Wi-Fi" and carries on when Wi-Fi is back. Stop adding and Undo work while it waits. |
| A step hangs | Its time limit ends it as `timeout`; the batch moves on. |

## Android closing Maglev

The batch is the playlist queue's file under `VideoWork`, so the 1.3 guarantees carry over:

- **Written before it answers.** `start` saves the batch synced before the screen closes. A batch is either all on disk or not there.
- **No double add.** An entry left at `adding` is looked up before it runs again: a video page by `page_url` (as today), a torrent by its recorded info hash, a file link by its `origin` mark. Found → `added` (it is ours: anything that was there before was caught as `duplicate` before `adding`). Not found → it runs again. For a torrent at `adding`, a `DUPLICATE` from the core also means `added`, for the same reason.
- **Undo across death.** `undoing` is written under the lock before any remove. `VideoWork.busy` and `nextRunning` treat `undoing` as live, so the service restarts and the runner finishes the removes (each is idempotent: a missing id is fine), then writes `undone`. Dismiss is refused while `undoing`. So Undo is never half done.
- **Writes.** The file is written at `adding` and at each result, not at `reading`, so a 500-entry batch costs about 1,000 synced writes, not 1,500. `videoWorkList` sends a batch's counts; its entries come only when Show details asks.
- **Restart.** `RestartPolicy` starts the service; `VideoWork.resume` kicks the runner, which picks up the batch.
- **The review screen** itself holds nothing worth saving: if Android closes Maglev before Add, the text is gone, as a half-typed link is today. A share or a .txt can be sent again.

So yes, adds are idempotent: every entry is keyed, looked up before a repeat, and the engine refuses a second torrent with the same hash.

## Is a model worth it

**Yes, but as a change to the existing `PlaylistQueue.tla`, not a new model.** Three things are new and each touches process death or a lock:

1. **Per-site stop.** `ListStopsItself` today ends the whole queue. Now it ends only one site's entries while the runner carries on. A rule `OtherSitesUnaffected`: an entry on another site is never `listStopped`.
2. **Undo with removes.** `undoing` and the removes cross a process death. Rules: `UndoRemovesOnlyOwn` (nothing `preexisting` is ever removed, including after a kill at `adding` for a link you ticked that was already in Transfers), `UndoCompletes` (liveness: an `undone` batch ends with every recorded add removed, even after Android closes Maglev between removes), `NoAddAfterUndo` (as `StopMeansNoMoreAdds`).
3. **Entry kinds with their own look-ups.** `ResumeAdding` per kind; `ProcessDeathMidAdd` must hold for torrents and files too. A torrent's add is idempotent in the core, so it needs one extra action, not a new structure.

4. **The Wi-Fi wait.** `waitingNetwork` is an environment step (Wi-Fi coming back gets no fairness promise), so `QueueFinishes` is checked as "ends, or waits for Wi-Fi".

Constants: three entries (one video on site A, one video on site B, one torrent), one kill. Expect a few thousand states. Two rejected designs kept as `.cfg`: `WholeListStops.cfg` (`OtherSitesUnaffected` breaks) and `UndoInMemory.cfg` (undo list kept in the screen: `UndoCompletes` breaks after a kill).

The parser, the merge keys and the review list are pure functions and are not modelled.

## Copy

New object in `constants/copy.ts`, next to `PLAYLIST_COPY`. The + menu gets two lines in the existing `addMenu` object: `multipleTitle: 'Add multiple links'`, `multipleHint: 'Paste a list or import a .txt file'`. Notices follow the voice rules (past tense or what's true now, at most 12 words, ends with a period).

```ts
/** Add multiple links: the Add a link field's count, the review screen, its options, and the batch's notice and line. */
export const linkBatchCopy = {
  fieldLabel: 'Links',
  found: (n: number) => `Found ${n} ${n === 1 ? 'link' : 'links'}`,
  foundInFile: (file: string, n: number) => `${file}: found ${n} links`,
  noneFound: 'No links found in this text.',
  review: (n: number) => `Review ${n} ${n === 1 ? 'link' : 'links'}`,
  importTxt: 'Import a .txt file',
  fileTooBig: 'This file is too big to read. Split it and try again.',
  fileUnreadable: "This file has no links Maglev can read.",
  title: 'Review links',
  foundCount: (n: number) => `${n} found`,
  counts: { ticked: (n: number) => `${n} ticked`, inTransfers: (n: number) => `${n} already in Transfers`, cantAdd: (n: number) => `${n} can't be added` },
  show: { all: 'All', ticked: 'Ticked', notTicked: 'Not ticked' },
  selectAll: 'Select all',
  clear: 'Clear',
  times: (n: number) => `${n}×`,
  kinds: {
    magnet: 'Magnet link',
    torrentFile: (host: string) => `Torrent file · ${host}`,
    stream: (host: string) => `Stream · ${host}`,
    file: (host: string) => `File · ${host}`,
    link: 'Link · checked when added',
    hash: 'Info hash. Tick it to add it as a torrent.',
  },
  why: {
    inTransfers: 'Already in Transfers',
    playlist: 'A playlist. Add it on its own to pick videos.',
    ownNetwork: 'On your own network. Add it on its own.',
    notWeb: "Not a web link. Maglev can't add it.",
    overCap: 'Over the limit for one add',
  },
  capTitle: (limit: number) => `Only the first ${limit} are added`,
  capBody: (found: number) => `The list has ${found.toLocaleString('en-US')} links. Add the rest afterwards.`,
  options: 'Options',
  optionsTitle: 'Options for these links',
  saveTo: 'Save to',
  videoPages: 'Video pages',
  videoNote: (q: string) => `Each video gets the tallest picture up to ${q}. Sound follows your Audio settings.`,
  audioNote: 'Each video is saved as sound only, in your Audio settings format.',
  whenAdded: 'When added',
  startNow: 'Start now',
  addPaused: 'Add paused',
  network: 'Follows Settings › Network. With Wi-Fi only on, these wait for Wi-Fi.',
  add: (n: number) => `Add ${n} ${n === 1 ? 'link' : 'links'}`,
  tickOne: 'Tick at least one link',
  saveFailed: "Couldn't save the list of links. Try again.",
  /** Notices. */
  adding: (n: number) => `Adding ${n} ${n === 1 ? 'link' : 'links'}.`,
  undone: 'Removed the links you just added.',
  /** The Transfers line. */
  line: (at: number, total: number) => `Adding links: ${at} of ${total}`,
  lineVideos: (n: number) => `${n} video ${n === 1 ? 'page is' : 'pages are'} read one at a time.`,
  waitingWifi: 'Waiting for Wi-Fi',
  waitingTurn: 'Waiting for the list before it',
  results: { added: 'Added', inTransfers: 'Already in Transfers', noSpace: 'Not added: storage full', stopped: 'Not added: you stopped', timeout: 'Took too long', removed: 'Removed' },
  /** `failed` counts only real failures: already in Transfers and stopped by you are not failures. */
  summary: (added: number, total: number, failed: number) =>
    failed > 0 ? `Added ${added} of ${total}. ${failed} couldn't be added.` : `Added ${added} of ${total}.`,
  notAFile: 'Not a file, and no video on the page.',
  siteStopped: (site: string) => `${site} stopped these. The rest carried on.`,
  /** The clipboard offer, when the clipboard holds two or more links. */
  clipboardMany: (n: number) => `Review ${n} copied links`, // only shown for 2 or more
} as const;
```

`mobileDataLine` gets a sibling, `mobileDataCountLine(onMetered, wifiOnly, n)`: "This waits for Wi-Fi." / "You're on mobile data. 9 links. Each size is known once it's checked."

**settingsIndex:** no entry. There is no new setting.

## Data flow and where the code goes

```
text / .txt / share / clipboard
  → utils/linkBatch.ts  extractLinks (chunked)  → FoundLink[] {url, key, kind, name, line, times}
  → matchTransfers(found, telemetry)             → state per row
  → app/add-links.tsx   (FlashList, ticks, options sheet)
  → maglevEngine.linkQueueStart({entries[≤500], quality, audio?, folder?, paused, title})
       KT: LinkQueue.start  (fsync under VideoWork.lock, service start, kick)
  → router.dismissTo('/') + showNotice(adding, Undo → linkQueueUndo(id))
  → runner: pass 1 torrents/files/streams/links, pass 2 video pages (one read)
  → Transfers: telemetry rows + VideoWorkBanners line (videoWorkList)
```

How the text reaches the screen: never through route params (500 links overflow a URL and leak into history). `utils/linkBatchHandoff.ts` keeps the text in memory under a one-time id; the route is `/add-links?batch=<id>`. A share writes the text to the app's files dir under a one-time id first (the share activity runs without JS), and `+native-intent.tsx` maps `maglev://add-links?file=<id>` to it. The id must pass `VideoWork.safeId`; the file is deleted when read and swept after an hour. A shared `.txt` stream is read with the 2 MB cap applied while reading, so a huge stream is never loaded whole. Opening `maglev://add-links` from outside only fills the review list: nothing is fetched until you tap Add, as with `maglev://add-download`.

| File | Change |
|---|---|
| `utils/linkBatch.ts` (new) | `extractLinks`, `keyOf`, `classify`, `matchTransfers`. Plain node can import it. |
| `utils/linkBatchHandoff.ts` (new) | One-time in-memory handoff by id. |
| `app/add-links.tsx` (new) | The review screen and options sheet. |
| `components/add/AddMenuSheet.tsx`, `app/(tabs)/index.tsx` | A sixth row, `Add multiple links` (icon `queue`, a new `onAddMultiple` prop), after Type a link. It navigates to `/add-torrent` with `multiple=1`, the Add a link screen, which focuses the field and titles itself "Add multiple links". Clipboard needs nothing. |
| `app/add-torrent.tsx` (the screen titled Add a link; `add-download.tsx` is the one-file screen) | Field label "Links", count line, **Review N links**, **Import a .txt file**, Paste keeps every link. |
| `app/choose-videos.tsx`, `components/transfers/VideoWorkBanners.tsx` | Show a batch's line and results with the batch copy. |
| `context/EngineContext.tsx`, `utils/addableLink.ts` | Clipboard with 2+ links offers the review. |
| `KT/videosites/PlaylistQueue.kt`, `VideoWork.kt` | Entry `kind` and a kind-aware `start`, two passes, check-before-add with `preexisting`, per-site stop (`stoppedSites`), step time limits, `waitingNetwork` and the network check, `paused`, `undoing`/`undone` (live in `busy`, `nextRunning`, refused by `dismiss`), look-ups per kind, a count-only `videoWorkList`. |
| `native/maglev-core` | Save an `origin` string on a link download and return it in the list. |
| `KT/share/ShareClassify.kt`, `QuickShareActivity.kt`, `plugins/withShareIntents.js` | `countLinks`; 2+ links → write the text, open the app's review; accept a `text/plain` `EXTRA_STREAM`. |
| `modules/maglev-engine/src/*` | `linkQueueStart`, `linkQueueUndo` bridge and types; mock. |
| `constants/copy.ts` | `linkBatchCopy`, `mobileDataCountLine`, and `addMenu.multipleTitle` / `addMenu.multipleHint` ("Add multiple links" / "Paste a list or import a .txt file"). |
| `specs/video-sites-quick/PlaylistQueue.tla` and README | The three changes above. |
| `scripts/test-add-flow.js` (existing) | Cases for `extractLinks` and `matchTransfers`. |

## Edge cases

- Text with one link and lots of prose: one link → the one-link flow.
- The same video as `youtu.be/x` and `youtube.com/watch?v=x`: the key rewrites the short form, so they merge.
- A magnet with and without trackers: same info hash, merged.
- `http` and `https` of the same page: one key, so they merge and the first spelling is added (the key drops the scheme, as the one-link "already downloaded" check does).
- Links inside HTML (`href="…"`): the regex stops at `"`, so they come out clean.
- Non-Latin text around links and IDN hosts: kept as typed; names use the full font (no Latin-only subset).
- A shared `.torrent` file next to text links: the existing torrent-file path takes it; the text part goes to review.
- Two batches at once: the second waits behind the first (one runner). Its line says "Waiting for the list before it".
- A batch running while a playlist queue runs: same, one after another.
- Undo tapped twice: the second tap finds `undoing` or `undone` and does nothing.
- Progress ("3 of 9") counts entries with a result, not the position in the list, so two passes never make it jump back.
- Undo while a video read is in flight: the read is killed; that entry was never added.
- The review screen open when the telemetry changes: the "Already in Transfers" marks refresh, but a tick you set by hand is kept.
- Screen reader: each row is a checkbox with its name and line as the label; the counts line is a live region.

## Build units

1. **Parser and screen** (TS): `utils/linkBatch.ts`, handoff, `app/add-links.tsx`, Add a link changes, the **Add multiple links** row in the Transfers + menu, copy, tests in `scripts/test-add-flow.js`, and the finder's shared fixture (Kotlin `countLinks` and TS `extractLinks` read one file). Sonnet. Its Add button calls the bridge from unit 2, so unit 2 merges first.
   Unit 1 as built: the key reuses `linkKey` (`utils/alreadyDownloaded.ts`), so `http` and `https` of one page merge; Kotlin's `LinkFinder` mirrors it and reads `utils/linkBatch.fixture.json`. Add loops over torrents and file links one at a time; video pages, streams and other web links are listed but wait for the queue.
2. **Queue** (Kotlin + model): `PlaylistQueue` entry kinds, two passes, per-site stop, `paused`, Undo with removes, look-ups per kind; bridge and mock; `PlaylistQueue.tla` changes and TLC on that spec only. Opus for the model, Sonnet for the Kotlin. Merges first.
3. **Ways in** (Kotlin + TS): share with 2+ links and `.txt` shares, the clipboard offer. Sonnet.
4. **Transfers line and results** wording for batches. Haiku.

## Phone checks

On Android 16, with a PR build (`com.maglev.pr`):

1. Paste the mockup's sample text: 12 found, 7 ticked, 2 already in Transfers (add those two first), 3 can't be added, the YouTube link shows "2×".
2. Tap + on Transfers: **Add multiple links** is after Type a link and opens the paste box with the field focused. Then Add: back on Transfers, the notice with Undo (about 8 s); magnets and files appear within 2 s; video pages one at a time.
3. Undo within the 8 s window (also from the Transfers line after an error notice replaced it): every item from the batch is gone; the two that were there before are still there.
4. Import a 534-line `.txt` from Files: the list opens in under a second, scrolls without dropped frames, the cap note shows, 500 ticked.
5. Share a WhatsApp or Notes message with 5 links: the review screen opens with all 5.
6. Add 20 YouTube links, then force-stop Maglev from Settings › Apps while the line says "Adding links: 6 of 20". Reopen: the batch resumes, nothing is added twice.
7. Same, with force-stop right after Undo: after reopening, all removes are done, and Dismiss isn't offered until they are.
8. Wi-Fi only on, Wi-Fi off: the batch waits with "Waiting for Wi-Fi"; turning Wi-Fi on carries on.
9. Fill the disk to under 200 MB, add a batch with a large file first: the batch stops with "Not added: storage full" for the rest.
10. TalkBack: rows read as checkboxes with name and reason; the counts are announced on tick.
11. Light, dim and OLED themes; largest font size: rows grow to fit, nothing clips the tick box or the reason line.
12. Tick a finished "Already in Transfers" row, Add, force-stop while it is being added, reopen, Undo: the old download and its file are still there.

## Owner answers (2026-12-05)

1. **Mobile data.** No per-batch "Wait for Wi-Fi" choice for now. The existing Wi-Fi only setting covers it, and the count line stays.
2. **Undo window.** The batch's Undo stays up about 8 s. Remove's Undo stays about 4 s.
3. **"Already in Transfers" items.** They can still be ticked by hand.
4. **Sizes.** No probing before Add. Sizes show as they arrive after Add.
5. **Share with 2+ links.** The review list opens in the app, not on the Quick card.
6. **New entry point.** The + (add) button on Transfers gets an **Add multiple links** option next to the existing add options. It opens the same paste box and review list, with the .txt import inside it. The mockup's first frame shows the menu.

## Review findings and what changed

An adversarial review of the first draft found these, all fixed above:

| Finding | Fix |
|---|---|
| Undo could remove a download you already had, after a kill at `adding` on a row you ticked by hand. | Check before `adding`; `preexisting` entries are never removed; a match at recovery is always the batch's own. |
| File links looked up by `url_display`, which drops the query. | Full-link key; recovery by an `origin` mark saved with the download. |
| Probes three at a time broke "`reading` means redo". | Everything one at a time. |
| `undone` was invisible to `busy`, `nextRunning` and Dismiss. | `undoing` is live; Dismiss refused while it runs; its own write path. |
| Per-site stop collided with one `listStoppedBy` and one grant. | `stoppedSites` map, per-site retry and grant, site from the entry's link. |
| No time limit on probes; Wi-Fi hold kept the service up. | 30 s step limits; `waitingNetwork` is not busy and is kicked by the network callback. |
| Undo lost when another notice replaces it; fixed 6 s ignored accessibility. | `batchUndoWindowMs()` (about 8 s); the Transfers line keeps Undo for the window. |
| Kotlin and TS parsers could count differently. | One shared fixture; "2+" means 2+ distinct keys; the share precedence described correctly. |
| A list of commit ids would become ticked magnets. | Bare hashes start unticked. |
| `start` drops non-http entries. | Kind-aware `start`. |
| Progress jumped with two passes; 1,500 synced writes; 500 entries per poll. | Count by results; write at `adding` and result only; counts-only list. |
| Copy: ellipsis, missing result strings, "1 links", cap text, duplicates counted as failures, rows clipped at large fonts, chips under 44 dp, a noisy live region. | All fixed in the copy block, the list rules and the mockup. |
