# Engine boundary

The exact line between the three layers: what TypeScript can call, what Kotlin passes to Rust, what comes back, and what the app tells the user when something fails.

**Change this page first when the boundary changes.** A new bridge method, a new field in a snapshot, a new error code or a new state goes here in the same PR as the code, before or with the code, never after. Reviewers check the PR against this page.

## The path of one call

```
TypeScript                      Kotlin                                    Rust
──────────                      ──────                                    ────
maglevEngine.pause(id)
  MaglevNativeBridge.ts  ─────▶ MaglevEngineModule.kt  AsyncFunction("pause")
                                  EngineHost.call { NativeCore.nativePause(id) }, then EngineHost.pollNow()
                                    NativeCore.nativePause(id)  ─JNI─▶  jni.rs  Java_com_maglev_engine_NativeCore_nativePause
                                                                          MaglevEngine::pause (engine.rs)
                                                                       ◀─ '{"ok":true}'
                                  Json.parseObject → Json.camelize
  Promise resolves ◀──────────── promise.resolve(map)
```

| File | Role |
|---|---|
| `modules/maglev-engine/src/MaglevEngine.types.ts` | Every type that crosses the boundary, and the `MaglevEngineApi` interface. |
| `modules/maglev-engine/src/MaglevNativeBridge.ts` | The `maglevEngine` singleton. Picks native or the dev simulator, starts the engine, fans events out to listeners. |
| `modules/maglev-engine/android/src/main/java/com/maglev/engine/MaglevEngineModule.kt` | The Expo module `MaglevEngine`: one `AsyncFunction` per bridge method, plus the events and the browser view. |
| `modules/maglev-engine/android/src/main/java/com/maglev/engine/EngineHost.kt` | Engine lifecycle, the poll loop, governance, the service, completions. Everything Kotlin does between JS and JNI. |
| `modules/maglev-engine/android/src/main/java/com/maglev/engine/NativeCore.kt` | The `external fun` declarations. Loads `libmaglev_core.so`. |
| `native/maglev-core/src/jni.rs` | The JNI exports. Each one reads its arguments, runs the engine call inside `catch_unwind` and returns a JSON string. |
| `native/maglev-core/src/engine.rs` | `MaglevEngine`: the librqbit session, link downloads, the stream server. |

## Rules

| Rule | Where it holds |
|---|---|
| **JSON over JNI.** Every export takes and returns UTF-8 JSON strings. The two exceptions are `nativeGetPieceBitfield`, which fills a direct 256-byte buffer, and `nativeFiltersCheck`, which returns an `Int` because it runs for every request a page makes. | `jni.rs` |
| **Every call returns a result envelope.** Success is `{"ok":true, …payload}`. Failure is `{"ok":false,"code":"…","message":"…"}`. In TS (`EngineResult`, from sign-in for video sites on) the failure's text is named `debugMessage`, so every screen that reads it is a type error first and a reviewed exception after (see [Error codes](#error-codes)). | `error.rs` (`EngineError::to_json`), `Json.failure` in Kotlin |
| **Nothing throws across the boundary.** Rust wraps each export in `catch_unwind`; a panic becomes an `INTERNAL` envelope. Kotlin catches every `Throwable` and resolves an `INTERNAL` envelope. JS promises resolve; they don't reject for engine errors. The four wrappers `engine`, `io`, `native` and `filters` all resolve `INTERNAL`. Subtitle calls are the exception: they reject (see Subtitles below). | `jni.rs` `guarded`, `MaglevEngineModule.kt` `engine` / `io` / `native` / `filters` |
| **snake_case in Rust, camelCase in TS.** Kotlin converts on the way out (`Json.camelize`) and on the way in (`Json.snakeify`). `toNativeConfig` emits snake_case on purpose, because Rust reads it as-is. | `util/Json.kt`, `snapshotMapping.ts` |
| **Units.** Bytes are integers, speeds are bytes per second, times are seconds unless the name ends in `Ms`. `-1` means unknown (`etaSecs`, `eta`); the UI shows it as "—". | everywhere |
| **Calls never run on the JS thread.** Short calls run one at a time on the `maglev-control` thread. Calls that can block for a long time (resolve, add, probe, move, export) run on `Dispatchers.IO`. The poll loop has its own `maglev-poll` thread. | `EngineHost.kt` |
| **No simulator in release.** If the module or the library is missing, a release build shows `engineStatus.kind = 'unavailable'`. Only `__DEV__` and web fall back to `MaglevMockEngine.ts`, and Metro strips it from release bundles. | `MaglevNativeBridge.ts` `simulatorIfAllowed` |
| **No made-up values.** The bridge never fills in files, peers, sizes or speeds. Unknown stays unknown. | review rule |

## Bridge API

`maglevEngine` (from `maglev-engine`) implements `MaglevEngineApi`. Every method resolves an `EngineResult<T>` unless the table says otherwise. The JNI column names the Rust export a call reaches; "Kotlin" means Kotlin answers it without Rust.

These methods resolve plain values, not an `EngineResult`: `getStorageStatus`, `pickFolder`, `pickDownloadFolder` and `useDefaultDownloadFolder`, `getAppIcon`, `openBatterySettings`, `openNotificationSettings` and `openLiveUpdateSettings`, `getPlaybackSupport`, `getScheduleStatus`, `getFeedAutomationStatus`, `getInstallSource`, `getPermissionStatus`, `verifyListSignature`, `videoSitesVersion`, `videoSitesStatus`, `videoSitesConfigure` and `videoSitesReport`, `listsConfigure`, and `getActiveBlocks`. `setFollowed` and `getFollowed` are plain too. `getPieceBitfield`, `version` and `sortPreview` are plain too (see their rows).

### Engine and torrents

| Method | JNI export | Notes |
|---|---|---|
| `init(config)` | `nativeInit` | Idempotent. Result carries `streamPort`, `torrents` (how many torrents were loaded, a count) and, when the config was bad or the port was busy, `configWarning`. |
| `shutdown()` | `nativeShutdown` | Flushes persistence, stops the session. |
| `stopMaglev()` | `nativeShutdown` | The Stop Maglev row: the same path as the notification's Shut down (`shutdownFromNotification()`): stops the engine, remembers the stop, tells JS, closes the app's tasks. |
| `restartEngine()` | `nativeShutdown` + `nativeInit` | `INVALID_STATE` while a restart is already running. |
| `resolveMetadata(source, timeoutMs)` | `nativeResolveMetadata` | Magnet, `.torrent` URL, path, or a `file://` / `content://` address (Kotlin turns it into a path first; `addTorrent` takes the same). Doesn't add. `INVALID_SOURCE`, `METADATA_TIMEOUT`, `NETWORK`, `CANCELLED`. |
| `getResolveActivity(infoHash)` | `nativeResolveActivity` | `{peersFound, dht, elapsedMs}` while a magnet resolves; `NOT_FOUND` otherwise. |
| `cancelResolve(infoHash)` | `nativeCancelResolve` | The pending resolve returns `CANCELLED`. |
| `addTorrent(source, options)` | `nativeAddTorrent` | `{id, infoHash, needsChoice?}`. `DUPLICATE` carries the existing `id` and changes nothing. `options` accepts `sort` (boolean) and `category` (category id string or null); Kotlin sets `sort` from `sort_by_type.enabled` only when the caller gave no explicit `outputFolder`. `needsChoice: 'files_foreign'` when the torrent's folder already holds its files from an earlier install, or a file of the same name there is bigger than the torrent's file (adding it would cut that file): the torrent waits in Needs your choice (below) and nothing on disk is opened, created or moved. `holdReason: 'longer'` goes with `needsChoice` in the second case only; it is absent for an earlier install's files. |
| `listTorrents()` | `nativeListTorrents` | `{torrents: Snapshot[], downloads?: DownloadSnapshot[]}`. Cheap; the poll loop calls it. |
| `getDetail(id)` | `nativeGetDetail` | `Detail`. |
| `pause(id)`, `resume(id)`, `recheck(id)` | `nativePause`, `nativeResume`, `nativeRecheck` | User actions. Resume clears a rule's `pausedBy`. |
| `resumeAnyway(id)` | `nativeResumeAnyway` | Resumes and exempts this torrent from the rules a user may override until it finishes, is removed or is paused. |
| `pauseAll()`, `resumeAll()` | Kotlin, looping `nativePause` / `nativeResume` | Pause all is saved, so a restart after process death doesn't undo it. Resume all skips torrents held by a file-health tag and torrents that need your choice. Pause all saves the keys it stopped; Resume all on the notification or the tile starts only those, so a download you paused by hand stays paused. The in-app Resume all starts everything you paused. |
| `delete(id, deleteFiles)` | `nativeDelete` | |
| `setIncludedFiles(id, indices)` | `nativeSetIncludedFiles` | |
| `setFilePriorities(id, entries)` | `nativeSetFilePriorities` | `FilePriority` is `first`, `normal` or `skip`. |
| `removeFiles(id, indices)` | `nativeRemoveFiles` | `{freedBytes}`. |
| `setHealth(id, tag)` | `nativeSetHealth` | `''` clears the tag. |
| `scanFileHealth()`, `fileHealth(id)` | `nativeScanFileHealth`, `nativeFileHealth` | File states `ok`, `missing`, `changed`. `scanFileHealth` also has Kotlin look at the file of every finished link download (`fileMissing`, below). |
| `resolveFiles(id, action, indices, dir)` | `nativeResolveFiles` | `action` is `stop`, `again`, `folder`, `recheck`, `skip_mismatch` or `replace_mismatch`. These are the Needs your choice answers: `again` is Use same folder for deleted files, `folder` is Pick a folder (see Needs your choice below), `skip_mismatch` and `replace_mismatch` answer `files_mismatch` (Skip them leaves the files that match nothing as they are and downloads the rest; Replace deletes them and downloads them again; `indices` is ignored, the engine knows which files). A `files_foreign` torrent takes only `folder`. |
| `reannounce(id)` | `nativeReannounce` | May fail with `retryAfterSecs`. |
| `addTrackers(id, urls)`, `removeTracker(id, url)` | `nativeAddTrackers`, `nativeRemoveTracker` | |
| `exportTorrent(id)` | `nativeExportTorrent` | Kotlin picks the destination path. `shareExportedTorrent(path)` is Kotlin. |
| `setTorrentLimits(id, {downBps, upBps})` | `nativeSetTorrentLimits` | 0 means no limit. |
| `moveStorage(id, target)` | `nativeMoveStorage` | `target` is `{kind:'default'}` or `{kind:'tree', uri}`. The state is `MOVING` while it runs. |
| `setGlobalLimits(down, up)` | `nativeSetGlobalLimits` | Applies live. |
| `applyConfig(config)` | `nativeApplyConfig` | `{restartRequired}`. |
| `getEffectiveConfig()` | `nativeGetEffectiveConfig` | `EffectiveConfig`: the saved config plus `restartPending` and `blocklist`. |
| `getPieceBitfield(id)` | `nativeGetPieceBitfield` | Resolves a plain 256-number array (16×16 grid; 0 missing, 1 have, 2 partial). Not an envelope. |
| `streamUrl(id, fileIndex)` | `nativeStreamUrl` | `{url, mime}`, a loopback URL with a per-session token. |
| `version()` | `nativeVersion` | `{engine, version}`. Not an envelope. About shows it. |
| `sortPreview({name?, contentType?, files?})` | `nativeSortPreview` | `{folder, known}` (`folder` uses configured `sort_by_type.folders` or defaults before init, or `null`). Not an envelope. |

### Link downloads

| Method | JNI export | Notes |
|---|---|---|
| `probeUrl(url, options, timeoutMs)` | `nativeProbeUrl` | `{name, size, resumable, urlDisplay, contentType}`. Size is `null` when the server doesn't say. `contentType` is the server's `Content-Type` (`null` when absent); the add sheets use it to give a name with no extension one. A link whose answer is an HLS or DASH playlist (by its `Content-Type`, or `.m3u8` / `.mpd` at the end of the link's path) rejects with `IS_STREAM`: Add a link and the browser's save sheet then open the stream sheet for it instead of saving the playlist text. |
| `probeStream(url, options, timeoutMs)` | `nativeProbeStream` | HLS or DASH. Adds `STREAM_PROTECTED`, `STREAM_LIVE`, `STREAM_UNSUPPORTED`. |
| `resolveFreshStreamLink(frameUrl, foundUrl, userAgent, {cookie, referer}, timeoutMs)` | Kotlin (`StreamLinkRefresh`) | Reads the player page once with the one `userAgent` (read timeout at least 10 s, local-network pages refused, redirects checked), then up to 3 of its iframes on the player's site, and returns `{url, userAgent}`: a link whose path equals `foundUrl`'s, from the HTML or from a p.a.c.k.e.r-packed script. When `frameUrl` is only an origin (a cross-site request's Referer under the default referrer policy) and `referer` (the tab's page) is given, it reads the tab's page instead, since the origin's root is the home page. No host is named. `NOT_FOUND` when the page holds none, `NETWORK`, `INVALID_SOURCE`. Skips the engine and its restart rule. The stream sheet calls it once per round, only after every candidate User-Agent was refused. |
| `addDownload(url, options)` | `nativeAddDownload` | `{id}`. Kotlin fills `folder` with the active download folder when the caller didn't, fills `segments` with the Parts setting (1 to 32, default 8; JS pushes it in `setGovernance` as `downloadParts`) when the caller gave none and the add is not a stream or a joined pair, fills `stream_chunks` with the Video stream chunks setting (3, 6, 9 or 12, default 6; pushed as `streamChunks`; the engine pulls any value into 1 to 12, and the in-flight byte cap is 16 MiB a chunk up to 192 MiB) when the add is a stream or a joined pair and the caller gave none, and sets `sort` from `sort_by_type.enabled` only when the caller gave no explicit `folder` (`options.category` carries the preview category id). `options.extractAudio` (`extract_audio` in Rust, mutually exclusive with `parts` and `stream`) saves a single video file and keeps it in `verifying` (`muxNeeded: true`, `extractAudio: true`) until Kotlin copies its audio track into `<name>` and calls `nativeFinishMux`. |
| `pauseDownload`, `resumeDownload`, `resumeDownloadAnyway`, `retryDownload`, `removeDownload(id, deleteFiles)` | same names with `native` prefix | `retryDownload` after `FILE_CHANGED` starts over from zero. On a `finished` download it is **Download again** (`specs/download-files`): Kotlin looks at the file first and answers `INVALID_STATE` when it is there and `STORAGE_UNAVAILABLE` when it can't look; otherwise it forgets the copy in the chosen folder and Rust drops every byte the record held and starts from 0 under the same name. Rust also answers `INVALID_STATE` when the file is still at its path. |
| `refreshDownloadUrl(id, url, options)` | `nativeRefreshDownloadUrl` | A new link for a `needs_link` or a paused download (`specs/link-downloads`). Rust probes it and compares size and validator (`link_matches`, used as before by `needs_link`). `needs_link`, as before: the same file goes back in the queue; another file moves it to the `FILE_CHANGED` error, whose Restart starts over. Paused plain file: the same file takes the link, keeps its bytes and stays paused (the app resumes it when Change link paused it). Bytes are kept only when the record has a size, the new link has the same size, and the server can continue (a range answer, and an ETag or date of its own unless the bytes vouch for the link). Then the ETag or date must agree, or the overlap check must pass: validators belong to one server, so for a mirror on another host (or a record with no validator) Maglev fetches up to six 64 KiB slices of the new link with `Range` (just before the resume offset, then evenly spaced over the written bytes starting at the start, at most 384 KiB in all, fewer when less is on disk) and compares them byte for byte with the part file; a split download compares only bytes already written. A slice that differs, a short read or a non-206 answer counts as a different file. A new link with no ETag or date that answers the range probe with a 206 and the same size keeps the progress when the slices are equal: the record is then stored with no validator (the resume record too) and resumes with a plain `Range` and no `If-Range`. Because nothing else proves "still the same file" for such a record, every later resume or reconnect first fetches the same spread of slices (each 206 must carry the saved total size and equal bytes to the part file), and the 206 of the continuing request must carry the saved total too; a difference, a longer or shorter file, or other bytes ends in `FILE_CHANGED` before a byte is written, with the part file kept. Once every byte is in, the spread is fetched again over the whole file; a difference ends in `CHANGED_WHILE_DOWNLOADING` with the part kept and the download never reported finished (`retry` starts from 0). Such a link never starts a split, but a split layout it already holds is kept and finished with plain ranges. Slices prove only the bytes they cover: a change that falls between them is not seen. A record with no size, holding bytes, is treated as a different file and nothing is fetched. The slices are read while nothing writes, outside the lock; the decision, the swap (the resume record is rewritten with the new link's validator) and the state change run under one lock that first checks the record and the part file are as they were when the slices were read, so a download resumed meanwhile changes nothing. The LAN permission carries over when the new host is the old host or one already allowed. Another file, or a server that can't continue from the bytes held, changes nothing and answers `FILE_CHANGED` ("That link points to a different file" or "That link can't continue from where this download stopped"). `options.restart: true` (paused only) is **Start over with this link**: the part file goes, the stored name is cleared (a name the user typed is kept), the link is bound, and it probes from 0 (also after a rule that held it clears). The headers and `pageUrl` in `options` replace the old ones. `INVALID_STATE` for any other state, for a paused stream, and when the download left its pause while the link was checked. |
| `setDownloadLimits(id, {downLimitBps})` | `nativeSetDownloadLimits` | |
| `allowLanHost(id)` | `nativeAllowLanHost` | Allows a host on the user's own network. Call `retryDownload` next. |
| `openDownload`, `shareDownload` | Kotlin | `NO_APP` when nothing can open the file. |
| `getNetworkState()` | Kotlin | `{connected, metered}`. |
| `videoSitesResolve(url, readId?, fresh?, signIn?)` | Kotlin (yt-dlp) | `{json, signIn}`: the page's formats as trimmed yt-dlp JSON (see [Video links](#video-links)). Maglev's own downloader fetches the files. Every read runs under its own process id. With a `readId` the caller can kill it with `videoSitesCancel`; the killed read resolves `CANCELLED`, which no screen shows. The id is registered before the call returns to JS, so a cancel that comes before the read started still stops it. A read of the same link that is still running is joined, and an answer from the read cache less than 10 minutes old is returned without a second read; `fresh: true` skips the cache (the link refresh of an expired download, and Try again). Installing a new yt-dlp empties the cache. Refuses a private or local address (`LAN_ADDRESS`); there is no setting to allow one. `signIn` is `auto` (default: your account only for a site in Sites that use your account, or one a playlist queue has a grant for, and only after the site asks), `on` (Try again with my account; Maglev picks the source) or `off`; see [Sign-in for video sites](#sign-in-for-video-sites). A running read is joined only when the link, the requested `signIn` and the source decided at start all match; the cache is keyed on the link and the source actually used, so reads with and without a sign-in are never joined or cached together. A sign-in error carries `details.site`, the site of the extractor that asked, and `SIGN_IN_MISSING` also `details.source`. |
| `videoSitesOptions(url, readId, takeOver?, fresh?, since?, signIn?)` | Kotlin (yt-dlp) | `{json, readAt, signIn}`: Download options' read. It works like `videoSitesResolve` and also takes `takeOver`, the holder id the Quick card's More options handed its running read to (`maglev://download-options?url=&holder=`): the hold moves to `readId` in the same step that claims `readId` and reads the cache, all under one lock, so the read is never left without a holder, is never read twice, and a cancel can only land before the step (the read never starts) or after it (the read dies). `since` is when the card began the read (epoch ms): the 3-minute limit counts from it, and the engine itself kills the read at that limit (`CANCELLED`). `readAt` is when the answer was read (epoch ms); the screen reads again with `fresh` once it is 10 minutes old, and never downloads from an older one. The screen kills the read with `videoSitesCancel(readId)` when it is left, and after 3 minutes. |
| `videoSitesSubtitles(url, languages, downloadId, signIn?)` | Kotlin (yt-dlp) | `{}`, at once. Fetches the site's subtitles for those language codes into `files/subs-staging/<downloadId>/` in the background (a second short yt-dlp call, because the read's links expire). When the video finishes they are written next to it under its final name, `<name>.<language>.vtt` (a folder picked with the system picker gets them the same way as the video). Removing the download deletes the staging folder. A failure never touches the video: its finished notice is posted again as "Saved the video. Couldn't get the subtitles." |
| `videoSitesCancel(readId)` | Kotlin | `{killed}`. Kills the read: `YoutubeDL.destroyProcessById`, repeated every 200 ms until the read's `execute` returns, so a process that hadn't started yet when the first call came still dies. A read cancelled before it started never starts. `killed` is false when no read has that id. |
| `videoSitesResolvePlaylist(url, start?, readId?, signIn?)` | Kotlin (yt-dlp) | `{json, signIn}`: a YouTube playlist's entries, up to 100 at a time from position `start` (1-based, default 1), read flat (`--flat-playlist --playlist-items`). See [Video links](#video-links). `PLAYLIST_EMPTY` when it has no entries or every entry is private or removed. `readId` works as for `videoSitesResolve`. |
| `videoQueueStart(queue)` | Kotlin (`PlaylistQueue`) | `{id}`. Writes the playlist queue to disk (fsync) before it answers, then runs it under the foreground service, one entry at a time ([model](../specs/video-sites-quick/)). `queue` is `{title, pageUrl, quality, folder?, paused?, signIn?, usedSite?, useAccount?, entries: [{id, title, url, kind?}]}` (`quality` is `photo` for a queue of one post's photos, otherwise `best`, `2160p`, `1440p`, `1080p`, `720p`, `480p`, `360p` or `audio` (`VideoQueueQuality`; a number is the tallest picture accepted, and an entry with nothing that tall takes the next lower height it has), and an entry's `kind` is what an entry of a post's photos and videos (All) is: `photo` is saved as the photo whatever `quality` says, so a photo entry overrides the queue's quality, and `video` is saved under its own `title`, which carries the typed name and its place in the post, where an entry with no `kind` follows `quality` and the site's title; the entry's `url` carries its place as `img_index`; `paused`: every download the queue adds waits paused (a restore sets it); it is saved with the queue and cleared by `videoQueueStartAll`; `signIn`: `auto` or `off`, kept with the queue; `useAccount`: Choose videos' "Use my account for these N videos", which writes a grant for this queue and `usedSite` to `signin/grants.json` before the queue is written; each entry checks the site list and the grant when it reads and again when the cookies file is written); only the picked entries are sent, at most 500 (Choose videos sends the first 500 and says so under the picks; the engine drops any beyond that). `INVALID_ARGUMENT` for an empty list, and for `useAccount` without a `usedSite` (nothing is written). |
| `videoQueueRetryWithAccount(id)` | Kotlin | `{}`. Transfers' **Try these with my account** on a queue that is done: writes one grant per site the entries need (each entry that ended on `SITE_NEEDS_LOGIN` or `SIGN_IN_MISSING` keeps its error's `details.site`; one without uses the playlist page's site), sets the queue's `signIn` to `auto`, then sets those entries, and the entries the list stopped after `SIGN_IN_MISSING`, back to waiting and runs the queue again ([models](../specs/video-sites-cookies/)). `INVALID_STATE` when the queue isn't done, was stopped by you, filled the disk, stopped itself for another reason, or has no entry to run. Screens show "Couldn't run these again." for any refusal. |
| `videoQueueStopAccount(id)` | Kotlin | `{}`. **Stop using my account** on a running queue's card: removes that queue's grants (`SignInGrants.revokeQueue`); the site list is untouched. `INVALID_STATE` when the queue isn't running or has no grant. |
| `videoQueueStartAll(id)` | Kotlin | `{started}`. Start all after a restore: under the queue lock the saved `paused` flag is cleared (the add step reads it under the same lock, so a later add runs at once) and the ids of the downloads the queue already added are taken; they are then resumed, and `started` counts the resumes that took. Harmless for a queue that isn't held or is gone ([model](../specs/video-sites-quick/): `YouStartAll`). |
| `videoQueueStop(id)` | Kotlin | `{}`. Stop adding: the entry being read is killed and every entry left gets `stopped`; then the queue's grants are removed (`SignInGrants.revokeQueue`). Also the queue notification's **Stop adding**. A queue that ends by itself (done, including a list that stopped itself) has its grants removed the same way. |
| `linkQueueStart(req)` | Kotlin (`PlaylistQueue.startLinks`) | `{id}`. Add multiple links. Writes a batch to disk (fsync) before it answers; `DISK_FULL` when it can't be saved, `INVALID_ARGUMENT` when no entry fits its kind, `NOT_INITIALIZED` (nothing saved) when the downloader can't be started, so the screen offers Start the downloader. `req` is `{title, quality, audio?, folder?, paused, entries: [{kind, url, title?}]}`: `kind` is `video`, `torrent`, `file`, `stream` or `link` (a bare info hash is sent as a magnet; a kind that does not fit its link is left out, and entry ids stay index-based, `e0`, `e1`…); `title` is the name the review row showed (the details list shows it); at most 500 entries; `audio` is the Audio settings at Add and is used for video pages and for streams (a stream only changes for MP3, converted at that bitrate); `paused` adds every download paused. Every add carries `origin` = `<batchId>:<entryId>`. Torrents and files go in first, video pages one at a time. |
| `linkQueueUndo(id)` | Kotlin | `{}`. Stops the batch and removes what it added: under the lock the batch becomes `undoing` and each entry left `stopped`, then each entry that is `added` and not `preexisting` is removed and marked `removed`; the batch becomes `undone` only when every remove went through, so a remove the engine refused (a torrent whose files are moving) leaves it `undoing` and the next Undo or start retries. Idempotent: a batch that is `undoing` or `undone`, or an unknown id, answers ok and does nothing. `INVALID_STATE` for a playlist queue. |
| `linkQueueGet(id)` | Kotlin | `{queue}`: one batch with every entry (the list from `videoWorkList` carries `counts` only, `entries` empty). |
| `linkShareTake(id)` | Kotlin (`LinkShare`) | `{text}`. Reads and deletes the text a share left for the review screen (`maglev://add-links?file=<id>`); the id may only hold letters, digits, `-` and `_`. `NOT_FOUND` for an id that isn't ours or is gone. A share with two or more links, or any shared text file with a link, is written there by the Quick card. |
| `videoWorkList()` | Kotlin | `{queues, jobs}`: every playlist queue that still has something to show (see [Video links](#video-links)). Transfers shows a line for each until it's dismissed. `jobs` lists the Quick card's background jobs that are still working or failed (see [Video links](#video-links)). |
| `videoWorkCancel(id)` | Kotlin | `{}` once the job is gone, or was already. `VideoJobs.cancel`: under `VideoWork.lock` the job file is deleted at any state (`waiting`, `reading`, `adding`, `failed`), or, for a job that added its video in the last 30 s, that download's id is taken from an in-memory record; then the read is killed (`VideoSites.cancel`), the job's notification goes, and that download is removed with its partial files. Undo on the share's bar and Cancel on a live job's banner in Transfers call it. A queue's id answers `INVALID_STATE`. |
| `videoWorkDismiss(id)` | Kotlin | `{}`. Forgets a finished queue or a failed job (its line on Transfers goes, and so does its notification), and removes any grant the queue still has (`SignInGrants.revokeQueue`). A running queue or a job still working is refused with `INVALID_STATE`. |
| `videoSitesUpdate`, `videoSitesVersion`, `videoSitesStatus`, `videoSitesConfigure` | Kotlin | yt-dlp self-update from yt-dlp's release files, checked against `SHA2-256SUMS`, swapped under a read/write lock and test-run, rolled back on failure ([model](../specs/self-updating-parts/)). `videoSitesUpdate` answers `updated`, `current` or `failed`; `failed` is a normal answer. |
| `videoSitesReport()` | Kotlin | `{version, lastCheckAt, result, error, builtIn}` for Settings: `result` is `updated`, `current`, `failed`, `blocked` or `rolledBack`; `builtIn` is true while the copy that came with the app runs. Called from `utils/videoSitesStatus.ts`; null without the native module. |
| `listsConfigure(enabled)` | Kotlin | Turns the daily background filter list job (WorkManager, unmetered) on or off. The job reads which lists are on from `FilterStore`, not from this call. Called from `utils/lists/native.ts`. |

### Sign-in for video sites

Design, copy and file lifecycle: [specs/video-sites-cookies](../specs/video-sites-cookies/README.md). No function here returns a cookie name or value. The site list and the imported file live in Kotlin (`noBackupFilesDir/signin/`), so headless reads use them with no JS.

| Function | Owner | Returns |
|---|---|---|
| `signInStatus(siteOrUrl)` | Kotlin | `{site, listed, declined, known, status, browser: {available, found, signedIn, here}, file: {covers, unreadable}, privateActive, stale}`. `known` is "Maglev knows you're signed in": `youtube.com` passes yt-dlp's auth-cookie check (`LOGIN_INFO` plus a `SAPISID` cookie) and isn't stale; another site was recorded by `signInRecordTab` (only when a new cookie for the site appeared while the sign-in tab was open) and the jar still has cookies for it; or the readable cookies file covers the site. `found` (the jar has some cookie for the site) never counts on its own. `status` is one of `signedIn`, `notSignedIn` (YouTube), `signedInHere`, `notSignedInYet` (other sites), `file`, `private` (the fallback marker is set and the file doesn't cover the site). `available` is false without `GET_COOKIE_INFO`. `stale` is YouTube's only. `SIGN_IN_BAD_SITE` when there is no site, or it is a shared hosting suffix (`github.io` …). |
| `signInSites()` | Kotlin | `{sites: [{site, status, addedAt}], file: {importedAt, sites, cookies, unreadable} \| null}`. |
| `signInAddSite(siteOrUrl)` | Kotlin | `{site}`. Adds the site to Sites that use your account (one mode: when a video needs it; no source to pick), or does nothing if listed; takes it off the declined list. Empties the read cache of reads with your account. `SIGN_IN_BAD_SITE`. |
| `signInDeclineSite(site)` | Kotlin | `{}`. **No** to "Use your account on {site} automatically next time?": the question never shows for that site again (kept in `signin/sites.json`). `SIGN_IN_BAD_SITE`. |
| `signInBeginTab(site)` | Kotlin | `{tabToken}`. The sign-in tab's first page has loaded: notes, in memory, the domain and name of each cookie the Default jar holds for the site. Opening the tab again replaces the note. `SIGN_IN_BAD_SITE`, `SIGN_IN_BROWSER_UNSUPPORTED`. |
| `signInRecordTab(site, tabToken)` | Kotlin | `{recorded}`. Maglev's sign-in tab's **Signed in? Back to the video**: records "signed in here" for the site (and clears YouTube's stale flag) only when the jar now has a cookie for the site that the note didn't; an unknown token (Android closed Maglev) records nothing. `SignInCookies.expire` (`clearCookies`, Stop and sign out, the private wipe) drops the record of each site it touches, `BrowserData.clear` drops them all, and a read that used the browser for the site and ended on `SITE_SIGN_IN_REFUSED` or `SIGN_IN_MISSING` drops that site's. `SIGN_IN_BAD_SITE`. |
| `signInTakeTicket(ticket)` | Kotlin | `{site}` or `{site: null}`. Download options opened by the Quick card's **Sign in to {site}** (`maglev://download-options?url=&signInTicket=`): the site the card's one-shot ticket was issued for (128 random bits, in memory, 2 minutes), deleted on use. A `maglev://` link from anywhere else has no ticket Kotlin issued, so it can't open the sign-in tab. |
| `signInRemoveSite(site, signOut)` | Kotlin | `{signedOut}`. Removes the site and every queue grant for it in one `SignInFiles.lock` section. With `signOut`, also expires the cookies of the site and of its auth domains (for `youtube.com`: `google.com`, `accounts.google.com`, `accounts.youtube.com`) in the browser's Default jar through `SignInCookies.expire`, which `clearCookies` uses too and which drops the "signed in here" record of each site it touches. |
| `signInImportCookies(contentUri)` | Kotlin | `{sites, cookies, skipped}`. Reads a Netscape `cookies.txt` through the content resolver (only `content://`), keeps the valid unexpired lines encrypted with a Keystore key (AES-256-GCM, no user authentication, no unlocked-device requirement), and replaces any earlier file. `COOKIES_FILE_UNREADABLE`, `COOKIES_FILE_TOO_BIG`, `COOKIES_FILE_JSON`, `COOKIES_FILE_NOT_NETSCAPE`, `COOKIES_FILE_EMPTY`, `SIGN_IN_UNAVAILABLE`. |
| `signInRemoveCookies()` | Kotlin | `{}`. Removes the whole imported file. `SIGN_IN_UNAVAILABLE`. |
| `browserPrivateIsolation()` | Kotlin | `{profiles}`: true when private browser views get their own WebView profile (`WebViewFeature.MULTI_PROFILE`). The private-session wipe skips its per-host wipe when true. Without profiles, Kotlin keeps a private marker and a live count of private views, and only a full cleanup (every cookie removed, when the last private view closes) clears the marker; while it is set, a read with the browser's sign-in ends on `SIGN_IN_PRIVATE`. |

A read with your account picks its source itself (Maglev's browser when it's signed in to the site, else the imported file when it covers the site, else whatever the browser has for the site), takes the site's cookies (only cookies whose domain is the site or a subdomain), writes them to an app-private 0600 file recorded in a ledger first, passes it with `--cookies`, and deletes it when the read ends; every start and every new file sweeps `run/`, deleting each file that is not a live record of this run (a yt-dlp process can write its file back late) ([model](../specs/video-sites-cookies/)).

### Storage, files, permissions

All Kotlin, no JNI: `pickDownloadFolder`, `useDefaultDownloadFolder` (forgets the picked folder so new downloads use the default; saved files stay), `pickFolder(initialPath | null)`, `openOldFolder(id)`, `getStorageStatus` (`typeFolders` probes existing type folders inside the active folder: `{id, name, usable}`), `getFreeSpace`, `openFile`, `shareFile`, `openFolder`, `openDownloadFolder`, `getPermissionStatus`, `requestNotifications`, `requestLegacyStorage`, `openBatterySettings`, `openNotificationSettings`, `openLiveUpdateSettings`, `getAppIcon`, `setAppIcon`, `exportDebugLog`, `shareDebugLog`, `getPlaybackSupport`, `openStream`.

`pickFolder(initialPath)` opens Android's folder picker at that folder (`EXTRA_INITIAL_URI`, a document URI on the volume that holds the path, API 26+) when one is given; with `null` the picker opens wherever Android likes. The person can still walk anywhere, and the folder they choose is the answer. The argument is always passed, `null` included. `openOldFolder(id)` opens the torrent's `oldFolder` in a file manager; `NOT_FOUND` when it is gone.

### Needs your choice

A torrent needs your choice when its `health` is `files_missing` (files with verified pieces were deleted outside Maglev) or `files_foreign` (its folder holds its files from an earlier install, which this install can't open for writing). It is stopped, and nothing in its folder is moved, created or deleted until the person answers. The model is [`specs/torrent-folder/`](../specs/torrent-folder/).

| Found by | Cause |
|---|---|
| `addTorrent`, a magnet's metadata arriving, and a debrid job handed back to a direct torrent (`add_resolved`) | `files_foreign`. The torrent is not added to the session; it waits as a pending entry (state `PAUSED`, `pausedBy: files_foreign`) with a copy of its `.torrent` in `<sessionDir>/held/`. Nothing is numbered any more: there is no `<name> (1)` folder. |
| `resume` | `files_missing`, answered with `FILES_MISSING`. |
| The file scan (`scanFileHealth`: the engine's own pass, when Maglev comes to the front, and every 45 s while Maglev is on screen) | `files_missing`. |
| Engine start, before librqbit restores any torrent | `files_missing`, for each torrent with verified pieces (its saved bitfield) in an included file that is gone. librqbit then adds it paused and does not make the missing files again (vendored patch, hunk 27). The engine remembers those files (`lost_files` in `maglev_meta.json`), because librqbit's own count of them is gone after the check. |

| Answer | Bridge call | Result |
|---|---|---|
| Use same folder (deleted files only) | `resolveFiles(id, 'again', missing, '')` | The missing files download again in the same folder; the other files keep their pieces. |
| Pick a folder | `pickFolder(<the torrent's folder>)`, then `resolveFiles(id, 'folder', [], uri)` | Kotlin turns the tree URI into a path. Rust uses the chosen folder as the torrent's folder when it already holds some of its files, else `<folder>/<name>` for a torrent with several files. An earlier install's files there, or the held torrent's own folder again, answer `PERMISSION`; a folder Maglev can't write answers `PERMISSION`; the same folder with the files still gone answers `FILES_MISSING`. Otherwise the torrent switches and is checked again, so pieces already in the new folder are kept. A held (`files_foreign`) torrent is added to the session there. The old files stay where they are, and `oldFolder` says where. While a debrid job still fetches the torrent itself, the answer is `INVALID_STATE` and nothing changes; a job that handed the torrent over (Download directly) no longer counts. A second `folder` answer for a held torrent whose first answer is still being added is `INVALID_STATE` "This torrent already has a folder." Files skipped with per-file choices never count in these checks. |
| Cancel | none | Nothing changes. The row keeps its Choose folder button. |

For `files_foreign` there is no Use same folder: Android doesn't let this install write to an earlier install's files by their path, even with the folder granted, so the only ways out are Pick a folder and Cancel. A `files_foreign` torrent takes only `resolveFiles(id, 'folder', …)`.

### Rules, schedule, feeds

| Method | Notes |
|---|---|
| `setGovernance(config)` | Wi-Fi only, allowed Wi-Fi names, charging only, battery cut-off, VPN only, seeding on mobile data, resume after restart. Kotlin watches the network and battery and tells Rust through `nativeSetTransfersAllowed`. |
| `getBoostStatus()` | Kotlin (`BoostController`), with Rust's numbers from `nativeBoostStatus`. Plain `BoostStatus`: `{ state, downloading, mobileBps, usedBytes, limitBytes, period, mobileConnections }`. `state` is one of `off`, `idle`, `waiting`, `unavailable`, `boosting`, `limit`, `vpn`, `roaming`, `batterySaver`, `hot`, `dataSaver`, `proxy`, `wifiOnly`, `vpnOnly`, `charging`, `stopped`. `downloading` is true while a link or video download Boost may help runs and the default network is Wi-Fi or Ethernet. Never throws. |
| `boostStop()` | Kotlin. Stops Boost for the downloads running now (`stopped`); it comes back when downloads next start from idle. |
| `resetBoostCount()` | `nativeResetBoostCount`. The mobile data count of this period goes to 0. |
| `getActiveBlocks()`, `addBlocksListener(fn)` | Every rule holding transfers right now (`ActiveBlock[]`). Never throws. |
| `setFollowed(key, on)`, `getFollowed()` | Kotlin. Gives an unfinished download its own notification (`t:<id>` torrent, `d:<id>` link download), kept in SharedPreferences so it survives a restart. `getFollowed()` is the effective set, the big-download rule included. Plain values; neither throws. |
| `setSchedule`, `getScheduleStatus` | Kotlin alarms. |
| `setFeedAutomation`, `getFeedAutomationStatus`, `runFeedCheckNow` | Kotlin WorkManager job. |

### Updates and lists

Kotlin only: `getInstallSource`, `checkUpdate(appVersion)`, `checkUpdateUnsigned(appVersion)`, `updateMemory`, `downloadUpdate(url, sha256, size, requireVpn)`, `getUpdateNetwork`, `cancelUpdateDownload`, `installUpdate(path, silent, sha256)`, `openInstallPermissionSettings`, `cleanupUpdates`, `postUpdateNotice`, `clearUpdateNotice`, `configureUpdates(config, waitForWifi)`, `fetchReleases(appVersion)`, `takeBackgroundUpdate`, `installStatus`, `recordUpdateEvent(trigger, event, from, to, code)`, `verifyListSignature(body, sigB64)`.

- `checkUpdate` is the picker the app and the background check share (`update/UpdatePicker.kt`): GitHub's paged release list by repository id, each release's `maglev-update.json` verified with a pinned update key (`update/UpdateKeys.kt`), the pulled lists added to a saved union. It returns `{ ok: true, info, reason, newerAndroid, pulled }`: `info` is the offer (the `UpdateInfo` fields plus `versionCode`, `minSdk` and `mode`: `signed`, or `backup` when the signed check threw and 1.1.2's list reader ran instead); `reason` is `found`, `none`, `unverified` (the newest release has no manifest that checks out) or `noKey` (the build pins no update key, so nothing is offered); `newerAndroid` is `{ version, minSdk }` of the newest release this phone's Android is too old for, or null; `pulled` lists the base versionCodes known to be pulled; `source` is `api` or `github` (see the next point). Errors: `NETWORK`, `HTTP_STATUS`, `RATE_LIMITED`; a failure carries `retryAt` (epoch ms) when GitHub's wait is known, so the app can say when to try again.
- When `api.github.com` can't answer (rate limited, a network or HTTP error, or the remembered rate-limit wait is still open), `checkUpdate` reads the latest release's `maglev-update.json` and `.sig` from `https://github.com/<owner>/<repo>/releases/latest/download/` instead (`UpdatePicker.REPO_SLUG`), follows redirects only to `github.com` and `*.githubusercontent.com`, verifies them with the same pinned keys, adds its `pulled` list to the saved union, and builds the offer's download address as `https://github.com/<owner>/<repo>/releases/download/<tag>/<asset name>`. The offer is `signed` with empty notes, and `source` is `github`. If that fails too, the check fails with the API's code and `retryAt`. Every download address, on every hop, must be `https` on `github.com` or a host ending in `.githubusercontent.com`.
- `checkUpdateUnsigned` is Settings > Updates > "Check for updates another way": the same answer, read from tags and GitHub's digests (`mode: 'manual'`). It writes nothing to the saved pulled list or "can't install here".
- `updateMemory` returns `{ ok: true, pulled, cantInstall }`: pulled base versionCodes, and APK versionCodes that Android or the checks refused for good on this phone (cleared when Maglev is updated).
- `downloadUpdate` and `installUpdate` hold the file to the offer the picker remembered for that SHA-256: the signed size (the download stops there, needs 2.5 times it free, and resumes with `Range` and `If-Range`), versionCode, minSdk, ABI, and the signer lineage. `installUpdate` runs a fresh check first: the API, then the github.com manifest if the API is out of reach. A release either verified list names as pulled never installs. A file that fails its size or hash is remembered by SHA-256 for a day, and neither the app nor the background job downloads that exact file again by itself. On the github.com manifest, which a pull doesn't change (pulling only flips the prerelease flag and moves the latest mark), the install goes ahead only when the latest release is the very release being installed; a newer latest supersedes it, and anything else waits. If neither source settles it, the install waits: there is no grace period for a file that passed its checks earlier. Extra errors: `CANT_INSTALL_HERE` (refused for good here; remembered), `UPDATE_PULLED` and `UPDATE_SUPERSEDED` (no longer the pick; the file is deleted), `CHECK_FIRST` (no fresh check could be made, neither the API nor the github.com manifest settled it: try later; carries `retryAt` when known), `INSTALL_BLOCKED` (Android's `FAILURE_BLOCKED`; "Install automatically" stops after two, a tap still installs).

- `getInstallSource` also returns `signer`: `release` when the installed copy is signed with the release certificate (`update/ReleaseSigner.kt`), `foreign` for any other key, `unknown` when unreadable. A foreign copy never downloads: `downloadUpdate` refuses it with `FOREIGN_BUILD`, and the app shows "built by someone else" with a link to the GitHub release.
- `configureUpdates({ autoCheck, mode, skippedVersion, wifiOnly, vpnOnly }, waitForWifi)` schedules or cancels the daily background check (`update/UpdateCheckWorker.kt`), and one extra run on the next unmetered network while the app waits for Wi-Fi.
- `fetchReleases` returns `{ ok: true, body }`, 1.1.2's 20-release list as text, which the app reads only where `checkUpdate` is unsupported (dev, web). It keeps the ETag and GitHub's rate-limit wait for the app and the background check alike. Errors: `NETWORK`, `HTTP_STATUS`, `RATE_LIMITED` (with `retryAt`, epoch ms).
- `takeBackgroundUpdate` returns `{ ok: true, info, path }`: what the background check found since the last call (the same fields as `UpdateInfo`), and the downloaded, checked APK or null. Then it forgets it.
- `postUpdateNotice` posts each notice once per version, shared with the background check.
- `installStatus(consumeId)` returns `{ ok: true, live, result }` (`installUpdate` also answers `sessionId`, and every `onUpdateResult` names its `sessionId`; the app drops events for any other session, and Kotlin ignores a status about a session other than the install in flight, such as the one `installUpdate` abandoned before opening a new one) for an install the app thinks is running: `live` is true while PackageInstaller still holds the committed session, and `result` is an `onUpdateResult` body that arrived while JS wasn't listening (stored with its session id, returned only for the install in flight (or, for `CANT_INSTALL_HERE`, after the receiver itself forgot that install), with a `resultId`, and forgotten only when the app asks again with that id after applying it). The app asks on every resume and every two minutes while it stays in front: with no live session and no result, or after thirty minutes with no answer while the session stays live (two minutes when the session can't be read), it returns to Ready with "The install didn't finish. Tap Install to try again."
- `recordUpdateEvent(trigger, event, from, to, code)` appends to the audit trail of the last 40 update events, kept in memory and in a small saved file (`update/UpdateAudit.kt`) and written into the "Updates" section of the exported debug log. `trigger` is `tap`, `auto`, `restore`, `worker`, `notification` or `system` (Android's own answers and native rechecks). Fields hold codes and state names only; Kotlin strips anything else.

### Browser filter lists

The browser's ad blocker: Brave's adblock-rust in Rust, the lists and the update pipeline in Kotlin (`browser/filters/FilterStore.kt`), the screens in TS. The design is [designs/filter-engine.md](designs/filter-engine.md) and the states are [specs/filter-lists/](../specs/filter-lists/). All four calls are in `modules/maglev-engine/src/MaglevBrowser.tsx` and resolve an envelope; they never reject.

| Method | JNI | Notes |
|---|---|---|
| `filtersConfigure({enabled, custom})` | Kotlin, then `nativeFiltersCompile` | The lists switched on (`enabled`: list ids) and the list addresses added before 1.4 (`custom`: `{id, url}`, hosts format). Kotlin saves both (so the daily job and the first page after a cold start read them without JS) and applies them 500 ms after the last call: one rebuild from the texts on the phone, or a download first for a list that isn't on the phone. Resolves `FilterStatus` at once. JS sends it at every start and on every switch. |
| `filtersStatus()` | Kotlin | `FilterStatus` (below). |
| `filtersUpdateNow()` | Kotlin, then `nativeFiltersInspect`, `nativeFiltersCompile`, `nativeFiltersLoad` | Update now: every list that is on, with conditional requests, the checks, one compile and the canaries. Resolves `{ok: true, result}` with the `UpdateResult` below when it ends. Wi-Fi only and VPN only apply (`BLOCKED`). |
| `addFilterStatusListener(fn)` | Kotlin event `onFilterStatus` | Every change of `FilterStatus`: a rebuild starts or ends, a download starts or ends, switches go back, an update ends. |

`FilterStatus`:

```jsonc
{ "ok": true,
  "state": "starting" | "ready" | "applying" | "updating",   // starting: no engine yet; applying: a rebuild for a switch
  "lists": [ { "id": "easylist", "on": true, "onPhone": true,
               "updatedAt": 1764633600000,   // epoch ms of the text in use, or null; moves only when an engine built from a new text goes live
               "downloading": false,          // a list switched on that is being fetched for the first time
               "failed": "download" | "refused" | "update" | "waiting" | null } ],   // download: the last first download failed (a host didn't answer); refused: its text failed a check; update: the last update failed; waiting: switched on but its first download is held by Wi-Fi only, VPN only or "Update lists automatically" off, and comes with the next update
  "reverted": ["ubo-badware"] | null,   // a rebuild failed or ran out of time: these switches went back ("Couldn't apply that change")
  "lastUpdate": UpdateResult | null }   // the last Update now or daily run, not stored across restarts
```

`UpdateResult`: `{kind, lists, hosts}`. `kind` is `upToDate` (every list answered 304), `updated` (at least one list went live; the new `updatedAt` times are the answer), `failed` (a host didn't answer: `hosts` names them, `lists` the lists) or `refused` (a list failed a check or a canary: `lists` names them; a change held by the change cap is not reported). A run that both refused and failed reports `failed`.

The view `MaglevBrowserView` has these for blocking:

| Kind | Name | Notes |
|---|---|---|
| Prop | `adBlock` | The main switch. Off: no list check and no wait; the miner list still applies. |
| Prop | `allowAdsHosts` | Allowed sites (`allowAdsHosts` in the browser prefs, a host matches itself and its subdomains): blocking is off on these pages. |
| Command | `setVisitExempt(on)` | "Reload without blocking" (true) or "Reload with blocking" (false) for this tab, then reloads. The exemption ends by itself when the tab's page moves to another site. It never touches Allowed sites. |
| Command | `openAnyway(url)` | The blocked page's Open anyway: loads `url` once without the `$document` check. The next visit is blocked again. |
| Event | `onBlockedPage` | `{url, reason, list}`. `reason` is `list` (a `$document` rule matched a GET main-frame load; `list` is the id of the list that has the rule, or null when Maglev can't tell) or `couldntStart` (the first engine didn't come within two compile budgets). The page under it is empty. |
| Event | `onPage` | Adds `visitExempt` (boolean): this tab's visit is exempt. |

### Page script bridge (`MaglevFilters`, element hiding, phase 2)

Element hiding reaches a page in two parts. Both are registered once per WebView (`browser/filters/CosmeticBridge.kt`) and need `androidx.webkit` 1.16 or later (the app uses 1.18.0, the newest stable on [Google Maven](https://dl.google.com/android/maven2/androidx/webkit/webkit/maven-metadata.xml)).

| Part | What it is | Notes |
|---|---|---|
| Start script | `WebViewCompat.addDocumentStartJavaScript(webView, script, setOf("*"))` (feature `DOCUMENT_START_SCRIPT`), in the page's world, every frame, before the page's own scripts. | Calls `MaglevFilters.forUrl(location.href, top)` synchronously, puts `display:none!important` rules in a `<style>` and returns. WebView waits for it. Without the feature, the same script runs through `evaluateJavascript` in `onPageStarted` (main frame only, late). If a later registration step throws, the start script that did register is removed again, so a page never gets both. |
| JavaScript interface | `addJavascriptInterface(MaglevFilters)`, visible to every frame's page script. | Pages can tell Maglev is there; it returns only public list data (accepted in the design). |
| Isolated world | `addJavaScriptOnEvent(.., INJECTION_EVENT_DOCUMENT_START, setOf("*"), world)` and `addWebMessageListener("maglevHider", setOf("*"), world, listener)` with `world = getExecutionWorld(webView, "maglev")` (feature `JS_INJECTION_IN_FRAME_AND_WORLD`). | Holds the generic hider and the procedural runner, so the page can't tamper with them. It asks for its data through the message listener and gets the answer on the reply proxy. Without the feature, the same code runs in the page's world and calls `MaglevFilters` directly. |

| Call | Arguments | Answer |
|---|---|---|
| `MaglevFilters.forUrl` | `url`, `top` (boolean) | JSON `{css: [selector...], procedural: [json...], exceptions: [...], generichide}`. The top frame is judged by its own address; any other frame by the page the WebView shows, so an ad iframe on a site you switched off gets `{}`. Blocking off for the page, no engine yet, or a cap hit: `{}`. Caps: replies are cached by address (at most 64, about 4 MB in all) and a cached reply is free; engine lookups are counted per host the address names, 200 per 10 s, so one page can't use up the budget of another host's frames. |
| `MaglevFilters.hiddenIds` | `classesJson`, `idsJson`, `exceptionsJson` | JSON `{selectors: [...]}`, or `{}` on the same conditions. |
| message `{t:"init", url, top}` / `{t:"ids", classes, ids, exceptions}` | on `maglevHider` | Same answers as the two calls, posted back as a string. |

Phase 3 adds to the same bridge:

| Call | Arguments | Answer |
|---|---|---|
| `forUrl` reply | | Adds `script`: the scriptlet code. The start script runs it in the page's world before the page's own scripts (`(0, eval)(script)`, with a `<script>` element as the fallback). A page whose Content-Security-Policy forbids both runs without scriptlets. Only for the top frame and frames of a page with blocking on, like the CSS. |
| `MaglevFilters.blockSocket` | `url`, `pageUrl` | `true` when a `$websocket` rule blocks this socket. The start script wraps `window.WebSocket` so a blocked socket throws a `SecurityError` before any connection; a WebView never shows sockets to `shouldInterceptRequest`. Judged by the page's switch. No call cap: a cap would have to answer something once spent, and "allow" would let a page through a blocked socket. |

Resources (`filter-resources.json` in the APK assets, built in CI by `scripts/build-filter-resources.js` from the pinned uBO release's redirect resources and brave/adblock-resources, listed in `scripts/filter-resources.lock.json`) change only with an app update or the signed sources file; a list host never supplies them. Scriptlets that need the trusted permission run only from the five uBO lists Maglev ships, by list id (`FilterCatalog`); a list the user adds never gets it. Those five lists are fetched at run time from uBO's own hosts over HTTPS and are not pinned, so the build converts only a reviewed allowlist of privileged scriptlets (`TRUSTED_ALLOWED`: cookies, storage items, JSON constants, clicks, `trusted-prevent-dom-bypass`); the ones that write markup, rewrite responses or bodies, set arbitrary attributes or evaluate strings are not in the APK at all. The injected script starts with uBO's GPL-3.0 notice (once per script) and runs in strict mode.

`$redirect` and `$redirect-rule`: a request the engine blocks with a loaded resource is answered with that body and the headers `Access-Control-Allow-Origin: *` and `Cross-Origin-Resource-Policy: cross-origin`, so a cross-origin `fetch` or a `crossorigin` script gets the harmless body instead of a CORS error. Without the resource it is a plain block, as before.

Main-frame `$removeparam`: `shouldOverrideUrlLoading` asks `nativeFiltersRewrite` for a GET navigation to http(s) on a page with blocking on, and loads the stripped address instead. Subresources are never rewritten (a WebView can't send them elsewhere).

Caps: a reply holds at most 4000 selectors and 2000 procedural filters and 256 KB of text; an argument over 64 KB, more than 200 `forUrl` calls or 120 `hiddenIds` calls in 10 seconds for one WebView, is answered `{}`. Replies for the top-level and frame addresses are cached per `origin + path` in an LRU of 64 entries, emptied each time a new engine goes live. An empty "no engine" reply is never cached.

A page's switch decides: the main switch, Allowed sites and "Reload without blocking" all go through the same `blockingOn` the network check uses. `$generichide` is honoured by the engine (`generichide`). adblock-rust 0.13.6 doesn't parse `$elemhide` or `$specifichide` (the options aren't in `NetworkFilterOption`), so those rules count as bad lines and do nothing.

Removed in 1.4: `updateBlocklist`, `getBlocklistInfo` and `resetBlocklist` (the StevenBlack-only list). The signed `sources.json` field `blocklistUrls` is still accepted by the schema but no longer read.

### Subtitles

Kotlin only: `subtitleHash(pathOrUri)`, `saveSubtitle(video, fileName, base64, replace)`, `unzipSubtitles(base64)`. These throw a `SubtitleError` with a `SubtitleErrorCode` instead of resolving an envelope.

### Other native modules

| Module | Functions | Used by |
|---|---|---|
| `MaglevWatch` | `getNetwork`, `notify`, `cancel` | Watches (`utils/watch/`) |
| `MaglevQuickShare` | `open`, `setOpenLinks`, `openLinksState` | Quick share card; Settings › Browser › Open links from other apps (`SettingsContext`, `app/settings/browser-general.tsx`) |
| `MaglevBrowserView` (view inside `MaglevEngine`) | Commands `goBack`, `goForward`, `reload`, `stop`, `loadUrl`, `scan`, `findInPage`, … Events `onPage`, `onFound`, `onDownloadRequest`, `onMagnet`, `onNewWindow`, `onPopupRequest`, `onPopupBlocked`, `onMediaHit`, `onBlockedCount`, … `onBlockedCount` is `{page, total, view}`: `page` is the count for this page load, `total` the count since this view was made, and `view` a random id made once per `MaglevBrowserView`, so the app can tell a remounted view (which starts again at 0) from the same one. `onNewWindow` and a window's `onPopupRequest` carry `openerTabId` (this view's tab id), and `onPopupRequest` also `gesture` (the page's own `isUserGesture`), so a sign-in tab's tapped pop-up can open as a child tab that inherits the sign-in bar. | `modules/maglev-engine/src/MaglevBrowser.tsx` |

`MaglevQuickShare.setOpenLinks(on: boolean): boolean` switches the `com.maglev.OpenWebLink` manifest alias that lists Maglev under "Open with" for web links (`share/OpenLinks.kt`): on goes back to the manifest value (enabled), off disables the alias with `DONT_KILL_APP`. It skips the call when the state already matches and returns `true` when the state now matches `on`. It never throws: Android refusing, a missing alias or no app context gives `false`, and the settings screen then leaves the switch where it was and shows "Couldn't change this. Try again." With no native module (web, mock) the TypeScript wrapper returns `true`, since there is nothing to switch. `openLinksState(): {on, isDefault} | null` reads the alias state and whether Maglev holds the default browser role (`isDefault` is `false` below Android 10); the wrapper gives `null` when it can't be read. The app calls `setOpenLinks` at start and on every change of `browserPrefs.openLinksFromApps`.

`MaglevBrowserView` also sends `onRefused` `{url, reason}` when it stops something the page asked for. `reason` is `popup`, `scheme`, `ssl`, `permission`, `local`, `notFound` or `redirectNotFound`. The last two are for a main-frame load whose host name does not exist (a failed lookup, not a certificate problem): `notFound` when the address was typed or tapped, `redirectNotFound` when a server redirect led there. The page the view already shows stays, and the app says why in plain words. A name that is missing on a redirect hop never falls back from https to http, since http cannot fix it.

### Saving sound as MP3 (`Mp3Converter.kt`, `Mp3Route.kt`, `native/maglev-core/src/mp3.rs`)

`addDownload` takes `audioFormat: 'mp3'` (with `mp3Bitrate`, `audioTitle`, `audioArtist`, `audioCoverPath`). Rust treats it as `extractAudio` with a conversion recorded in the download (`audioConvert`, saved), so the one downloaded file waits in `verifying` with `muxNeeded` like any extraction. Kotlin then decodes the sound with `MediaCodec` (AAC, Opus, whatever Android decodes) in chunks and passes each chunk to `nativeMp3Encode`; Rust encodes with LAME (static, LGPL-2.0-or-later, linked through `mp3lame-sys`, LGPL-3.0; both texts are in `assets/licenses`) and writes it at once. Memory is one chunk, not the track; sound with more than two channels is mixed down to stereo in Kotlin, and one conversion runs at a time. The output name always ends in `.mp3` (Rust replaces any other extension). The ID3v2.3 tag (title and artist as UTF-16, cover as APIC) is written by Rust itself, first in the file, because LAME's own writer gives version 2.4 frames plain instead of synchsafe sizes; LAME's length header replaces the first frame after the tag at the end. `nativeMp3Open` returns 0 on failure and -1 when the storage is full; `nativeMp3Encode` and `nativeMp3Finish` return 0 done, 1 storage full (shown as "Not enough space"), 2 anything else. Progress covers the whole conversion: decode and encode fill 0 to 900 permille, copying the work file out of app storage fills 900 to 990, and 1000 is reported once the file is renamed. The row says "Making MP3…" ("Making the Opus file…" for an Opus rewrap, which reports the same way: the rewrap 0 to 900, the copy 900 to 990, 1000 after the rename) for all of it (with the percent once one is known) and "Finishing" only at 1000. A decoder that gives nothing for 30 seconds fails the conversion. The cover is copied at add time to a file of the download's own under `noBackupFilesDir/covers` and deleted when the conversion finishes or the download is removed. The file is written to a temp file (`<name>.mux.tmp` in the save folder, or a work file in app storage that is then copied) and renamed, the same route as a join, so a kill mid-conversion leaves no `<name>.mp3`; the next start converts again from the kept source. A removed download cancels the conversion (the poll stops listing it). Failure copy: "Couldn't make the MP3. Try again." Quality tiers, both variable bit rate so the file follows the sound: `mp3Bitrate: 0` is Normal (LAME VBR quality 2, up to about 190 kbps on music) and `mp3Bitrate: 128` is Small (VBR quality 5, about 130 kbps on music). Small is always the smaller file for the same source; it is not a constant 128 kbps. Any other value is refused as a bad setting.

### Audio formats and the sound ladder (#453)

An Audio download lists every sound-only file the site offers for the chosen sound track, not only AAC, and saves it in the format the person picks. Video downloads are unchanged: they keep joining AAC with the Small/Normal tiers.

**Sources.** `buildVideoSiteInfo` (`utils/videoSites.ts`) fills `audioSources` and `VideoSiteInfo.build` (Kotlin) fills `Info.audioSources`, row for row the same: every sound-only plain file of the chosen track whose codec is Opus (`acodec: opus`, in WebM or Ogg), AAC (`mp4a…`/`aac`, or ext `m4a`), MP3, FLAC or WAV (`pcm…` or ext `wav`), skipping `-drc` format ids and `has_drm`, stereo preferred when the track has stereo. Its bit rate is `abr`, else `tbr`, rounded. A read with no sound-only plain file keeps today's stream rule (the best AAC playlist), and a site with no sound-only file at all keeps today's Audio only taken out of a video, with M4A and MP3 only.

**Ladder** (`utils/audioLadder.ts`, `videosites/AudioLadder.kt`, pure). For a format, the sources it can save (Original and MP3: all; Opus: Opus; M4A: AAC) are grouped by bit rate from the top: a source joins the current row when it is within `max(8, 10%)` kbps of the row's highest, so Opus 128 and AAC 128 are one "128 kbps" row. FLAC and WAV make one "Lossless" row on top; sources with no bit rate share one row at the end. Inside a row a plain file beats a playlist, then FLAC, WAV, Opus, AAC, MP3, then the higher bit rate. The first row is Best and the last Smallest. The Audio quality setting picks Best, Smallest, or the highest row at or under its cap (Up to 160, 128, 96 or 64 kbps; else the last row; a cap never picks Lossless).

**Formats.** Best quality (the default) takes the top row of the whole ladder, every codec together, as the Audio quality setting picks it (a cap still applies; Lossless is taken only when the quality is Best), and saves that file in its natural form: Opus as an Opus file (the rewrap below, with title, artist and cover), AAC as an `.m4a` (a playlist is copied into one), and MP3, FLAC or WAV as they are. Where Opus and AAC share a row, Opus wins. On YouTube that is Opus 251 as `.opus`, not AAC. `resolvedFormat(source, format)` in both ladders names the format a pick is saved as, and `audioSaveOf` / `saveOf` use it. Original saves the site's file as it is (`.webm`, `.m4a`, `.mp3`, `.flac`, `.wav`, …; an AAC playlist is copied into `.m4a` as today). M4A saves AAC as today. Opus rewraps the Opus packets into an Ogg Opus `.opus` without re-encoding (`audioFormat: 'opus'`, below). MP3 converts (`audioFormat: 'mp3'`, above). Offered: Best quality, Original and MP3 whenever there is a source, Opus when an Opus source exists, M4A when an AAC source exists. With no sound-only file (X, Instagram) the Audio only row is taken out of a video and saved as M4A, or as MP3 for MP3. A setting the video can't meet falls back: Opus to M4A (else Original), M4A to MP3, and the screen says so ("No Opus sound here, so M4A is picked.").

**Settings** (`utils/prefs/browser.ts`, in backup with the browser prefs): `audioQuality` (`best`, `160`, `128`, `96`, `64`, `smallest`; default `best`), `audioFormat` (`best`, `original`, `opus`, `m4a`, `mp3`; default `best`; a saved `m4a`, `opus`, `original` or `mp3` stays, an unknown or missing value reads as `best`), `mp3Bitrate` (`variable`, `320`, `256`, `192`, `128`, `96`; default `variable`). `setVideoSitePrefs` sends them to Kotlin with the other Video sites defaults; `QuickSharePrefs` keeps them for the Quick card, its background job and the playlist queue (a queue keeps the values it started with in its `audio` field). Download options starts on them.

**Saving as Opus** (`OpusRoute.kt`, `native/maglev-core/src/ogg_opus.rs`). `addDownload` takes `audioFormat: 'opus'` (with `audioTitle`, `audioArtist`, `audioCoverPath`). Rust treats it as `extractAudio` with `audioConvert.format: "opus"` (saved, so a restart rewraps again), and the name's extension becomes `.opus`. Kotlin reads the downloaded file with Media3's `MediaExtractorCompat`, takes the Opus track's `csd-0` as the OpusHead, and hands each packet to Rust, which writes the Ogg pages (RFC 3533) and the Opus headers (RFC 7845): OpusHead alone on the first page, then OpusTags (vendor, `TITLE`, `ARTIST`, `METADATA_BLOCK_PICTURE` holding the cover as a base64 FLAC picture block), then the packets with granule positions counted from each packet's TOC (RFC 6716 §3.1) at 48 kHz. Same temp-file-then-rename routes, progress and cover handling as MP3. Failure copy: "Couldn't make the Opus file. Try again."

### Joining video and audio (`StreamMuxer.kt`, behind `nativeFinishMux`)

Kotlin joins a download's video part and audio part into one mp4, or copies a video's sound into an `.m4a`, without re-encoding. It reads the parts with Media3's extractors (`MediaExtractorCompat`, so MPEG-TS, MP4, fragmented MP4 and WebM all open) and writes with Media3's `Mp4Muxer`, pinned at `androidx.media3` 1.11.1. The platform `MediaMuxer` is no longer used. Nothing changes across the boundary: the same `muxNeeded` wait, the same `nativeFinishMux` report, the same temp-file-then-rename rule.

What goes into an mp4 (`StreamMuxer.canJoin`, checked before any writing):

| Video | AAC | Opus |
|---|---|---|
| H.264 | yes | not yet |
| H.265 (HEVC) | yes | not yet |
| VP9 | yes | not yet |
| AV1 | yes | not yet |

Opus is off (`StreamMuxer.OPUS_IN_MP4`) because Media3 1.11 writes its `dOps` box with the wrong byte order; turn it on when the dependency moves to a 1.12 release. Everything else (VP8, Dolby Vision, Vorbis, AC-3) is refused: the join fails at once with "This video and sound can't be joined into one file." and Retry cannot help. VP9 from WebM files has no setup data, so Kotlin fills in profile 0 (or profile 2 for 10-bit HDR), the bit depth, 4:2:0 and a level taken from the picture size. The bit depth is what the extractor states, else 10 when the picture's transfer is PQ or HLG. VP9 profile 2 at 10 bit (`StreamMuxer.vp9Joinable`) joins like profile 0; every other profile or depth is refused.

HDR video: Media3 1.11.1's `Mp4Muxer` writes a `colr` box (`nclx`: colour primaries, transfer, matrix, range) for any track that has colour info, so an HDR10 or HLG picture stays flagged BT.2020 PQ/HLG in the mp4. It writes VP9's `SmDm` mastering-display box when the WebM carried one, but no `mdcv`/`clli` boxes for any codec; AV1 keeps its own HDR metadata inside the bitstream. The Download options list (`utils/videoSites.ts`, `hdrPictureJoins`) offers up to three "HDR" rows at 1080p and taller when the site calls the picture HDR10 or HLG and it is VP9 profile 2 or 10-bit AV1 (VP9 first). Those rows are never what a quality setting picks, and the Kotlin list the Quick card uses stays SDR-only.

A format picker should offer a video and audio pair only when `StreamMuxer.canJoinCodecs(vcodec, acodec)` (yt-dlp codec names, such as `avc1.640028`, `vp09.00.40.08`, `av01.0.08M.08`, `mp4a.40.2`, `opus`) is true, and should prefer AAC whenever a site has it: Opus in an mp4 also plays only from Android 10. Pictures other than H.264 add decode cost on phones without hardware support, which is a picker decision, not a join one.

Failures reach Rust as plain English in `errorMessage`: "Couldn't join the video and audio. Try again." and "Couldn't take the sound from this video. Try again.". A platform exception's class name and message stay in the log.

### Browser redirect rules

The browser view takes an optional `redirectBlockHosts: string[]` prop, defaulting to an empty list. The values are site keys derived from the configured addresses. The browser stores the keys in its own preferences and sends the current list to every open tab. A redirect sent by a subdomain uses the same rule as its site.

For top-level HTTP and HTTPS navigations reported by Android WebView, the switch blocks a move to another site when the configured site sends an HTTP redirect or starts the navigation without a trusted tap. The existing browser rules handle direct taps, same-site moves, and unlisted sites. An automatic main-frame jump to another app is also checked. A deliberate app link follows the existing pop-up decision, and its HTTP(S) fallback gets its own redirect check. When the switch stops a navigation, the view emits `onPopupBlocked` with `kind: redirect` for web addresses or `kind: app` for app links, the sending page as its source, and `siteRedirect: { canOpenOnce: boolean }`. For a blocked web GET, the browser can call `followRedirect(url)` for that destination. When an explicit `openApp(url)` request has a blocked web fallback, it returns `{ opened: false, fallbackUrl: null, fallbackBlocked: true }` and emits the same site event. Later hops are evaluated independently. A private tab holds the event only in memory. Turning the switch off returns that site to the existing rules immediately.

The optional `redirectAllowPairs: [string, string][]` prop lets an opted-in site keep redirects between the two saved hosts. The pair is directional, "www." counts as the same host on either side while every other subdomain must match exactly, and each later hop is evaluated independently. The browser removes stored pairs for a site when its redirect switch is off. An allowed pair also skips the cross-site hold for an untapped script navigation between those two hosts, since the person chose that destination. Private browsing applies existing pairs and offers Open once for blocked GETs. If a private tab temporarily changes a site rule, the browser restores that rule and its saved pairs together when the session ends.

## Events

| Event | Payload | When |
|---|---|---|
| `onTelemetry` | `{torrents: Snapshot[], downloads: DownloadSnapshot[], serviceBlocked}` | Every poll while the app is in front. At most every 5 s in the background, and once right away on return. |
| `onTorrentCompleted` | `{id, name}` | On a torrent's `finished` false → true edge. |
| `onNotificationAction` | `{action}`: `pause_all`, `resume_all`, `shutdown`, or `stopped_by_android` with a `message` | A notification or tile button, or the app opening after Android killed it mid-transfer. |
| `onStorageStatus` | `{path, fallback, safLost, mode, uri, displayName, copyError?, typeFolders?: [{id, name, usable}]}` | The download folder changed or became unreachable. |
| `onBlocksChanged` | `{blocks: ActiveBlock[]}` | The set of rules holding transfers changed. |
| `onUpdateProgress` | `{bytes, total}` | While an update downloads. `total` is 0 when the server didn't say. |
| `onUpdateResult` | `{ok:true, status:'needs_user'|'installed'}` or `{ok:false, code, message}` | The install session ended. |
| `onNetworkChanged` | `{connected, metered}` | The default network changed. Sent only while JS listens. Lands with PR #229. |
| `onFilterStatus` | `FilterStatus` (see Browser filter lists) | The filter engine or a list changed state. |

Kotlin sends a few fields the TS types don't include yet: `serviceBlocked` on `onTelemetry` (telemetry), and `mode`, `uri`, `displayName` and `copyError` on `onStorageStatus` (storage status). `MaglevEngine.types.ts` is the reference, so read the Kotlin when you need these.

### Debrid services

TorBox, AllDebrid, Real-Debrid and Offcloud (the last three marked Experimental in the app), designed in [designs/debrid.md](designs/debrid.md) and modelled in [specs/debrid/](../specs/debrid/README.md). Rust (`native/maglev-core/src/debrid/`) makes every call to a service; Kotlin stores the keys (`debrid/DebridTokenStore.kt`, AES-GCM with an Android Keystore key) and hands them to Rust at every start; TS never holds a key except a pasted one on its way to Kotlin once. The Rust and Kotlin sides of every method below exist (part 2). The `maglevEngine` functions that call them are in `MaglevNativeBridge.ts` and registered as `AsyncFunction`s in `MaglevEngineModule.kt`; the dev and web mock (`MaglevMockDebrid.ts`) answers the same shapes with pretend accounts. The Transfers row (`components/transfers/DebridCard.tsx`), the job's page (`app/debrid/[id].tsx`) and the notification for a stopped job use them.

| Method | Goes to | Returns | Built in |
|---|---|---|---|
| `debridAccounts()` | Kotlin | `[{service, connected, state: 'ok' \| 'sign_in', name, plan, premiumUntil \| null, isTrial}]` | Kotlin: part 2, TS: part 3 |
| `debridConnectStart(service)`, `debridConnectPoll(service)`, `debridConnectCancel(service)` | Kotlin, then Rust | Sign-in by device code (TorBox, Real-Debrid) or PIN (AllDebrid); Offcloud has none (`Start` fails, the app offers only a pasted key). `Start` answers `{userCode, verifyUrl, expiresInSec, intervalSec}`; `Poll` answers `{state: 'waiting' \| 'connected' \| 'expired' \| 'denied'}`. Kotlin saves the key and strips it before answering. | Kotlin `DebridAccounts.connect*`, TS part 3 |
| `debridSaveKey(service, key)`, `debridDisconnect(service)`, `debridRefreshAccount(service)` | Kotlin, then Rust | `{name}` or `DEBRID_SIGN_IN`; nothing; one entry of `debridAccounts`. A refused key is marked bad. | Kotlin `DebridAccounts`, TS part 3 |
| `debridCheck(service, source)` | Rust | `{cached: 'yes' \| 'no' \| 'unknown', files: [{path, size}] \| null}`. Only TorBox can say; the others always answer `unknown` without a call. | Rust part 2, TS part 3 |
| `addDebridTorrent(source, {service, onlyFiles, folder, approved})`, `debridJobAction(jobId, action)`, `debridChooseFiles(jobId, files \| 'all')`, `debridToTorrent(jobId)`, `debridRefreshLink(jobId)` | Rust | `{jobId}` (or `DUPLICATE` with `id`); nothing; nothing; `{torrentId}`; nothing. `action` is `fetch`, `retry`, `cancel`, `resend` (only for a job whose copy is gone), `forget` (takes a finished or cancelled job out of the list; INVALID_STATE for one that is still going; the files are the app's to keep or delete, and Rust clears `debrid_job_id` and `file_key` on them, so each is an ordinary link download again; a download whose job is missing at start-up is cleared the same way) or `magnet`, which answers `{magnet}` and is the only way a hash reaches the screen (Copy magnet link). Only `magnet` has an answer. A file choice is `'all'` or a list of file keys (the file's path). A pick made on the add screen (`onlyFiles`, by path) is matched to the service's own list by exact path, else by the one file whose path ends with it after a `/` (the two lists may differ only by the torrent's folder in front). If any pick fits two files or none, the whole pick is dropped and the job stops at Choose files: a partial set is never downloaded silently. | Rust part 2, TS part 3 |

JNI exports for debrid:

| Export | Arguments | Built in |
|---|---|---|
| `nativeSetDebridToken` | `service` (`torbox`, `alldebrid`, `realdebrid` or `offcloud`), `token`. A Real-Debrid device-flow sign-in is one text, `rdoauth1:<client_id>:<client_secret>:<refresh_token>`; Rust gets the access token itself. An empty token forgets the key (a later part also cancels that service's jobs in the same call). Process-wide: it works before `nativeInit` and an engine restart keeps the keys. Answers `{ok:true}`, never the key. | part 1 |
| `nativeDebridSignInStart`, `nativeDebridSignInPoll`, `nativeDebridSignInCancel` | `service` | part 2 |
| `nativeDebridCheckKey` | `service`, `key`. A pasted key: asks the service, saves nothing, answers the account (no key). | part 2 |
| `nativeDebridAccount` | `service`. The held key's account. A `DEBRID_SIGN_IN` answer also marks the service signed out in `debridAccounts`. | part 2 |
| `nativeAddDebridTorrent` | `source`, `optionsJson` (`service`, `only_files`, `folder`, `approved`). Magnet links only until a later part reads a .torrent file's hash. | part 2 |
| `nativeDebridJobAction` | `id`, `action` (`fetch`, `retry`, `cancel`, `resend`, `forget`, `magnet`). Answers `{ok:true}`, or `{ok:true, magnet}` for `magnet`. | part 2, `forget` and `magnet` part 5 |
| `nativeDebridChooseFiles` | `id`, `filesJson` | part 2 |
| `nativeDebridToTorrent`, `nativeDebridRefreshLink` | `id` | part 2 |
| `nativeDebridCheck` | `service`, `source` | part 2 |

`nativeDebridSignInPoll` is the only export whose answer holds a key; Kotlin saves it and never forwards it to JS.

Snapshot: `nativeListTorrents` answers `debrid_jobs` (shape in the design; `phase` is one of `checking`, `adding`, `ask`, `limit`, `cloud`, `choose`, `ready`, `downloading`, `sign_in`, `failed`, `removing`, `done`, and `cancelled` for a job that was removed or disconnected) and `debrid_accounts: [{service, state: 'ok' | 'sign_in'}]`, which is how Kotlin learns a key was refused and saves the mark (`DebridAccounts.syncBadMarks`). Each job also carries `added_by_maglev` (Remove takes the copy off the service only when it is true). `addTorrent` answers `DUPLICATE` (message "already downloading through a debrid service") for a magnet, a .torrent file or a web address whose info-hash a debrid job that is not over holds; for a file or address the check runs once its metainfo is read. Each link download gains `debrid_job_id` and `file_key`; the link downloads of a job that has a row are not rows of their own in Transfers, and a download of a cancelled or missing job is an ordinary row again. `onTelemetry` carries the same fields (`debridJobs`, `debridAccounts`), camelized by Kotlin; each download gains `debridJobId` and `fileKey`. Config: `NativeConfig` has `debrid_not_cached` (`ask`, `fetch`, `maglev`; default `ask`) and `debrid_remove_done` (bool; default true), both live (no restart) and returned by `nativeGetEffectiveConfig`. `toNativeConfig` sends them from `settings.debrid` (`notCached`, `removeDone`), so every settings change reaches Rust through the usual `applyConfig`. The settings rows arrive with the settings page.

While a job waits on a service (`cloud`), `DebridWaitWorker` (Kotlin, WorkManager, unique work `maglev-debrid-wait`, every 15 minutes, network required) runs while Maglev is closed. It is enqueued by `DebridWait.sync` from the poll that sees a `cloud` job and cancelled by the poll that sees none. A round starts the engine headless the way `ResolveRetryWorker` does (`ACTION_DEBRID_WAIT`), lets Rust's own 5 second poller ask the service, then reads the result; waiting never counts as real work, so the foreground service stops by itself when nothing else runs. A job that stops and needs the user (`ask`, `limit`, `choose`, `sign_in`, `failed`) posts one notification on the Completed (alerts) channel while the app is in the background, "TorBox: <name>" with the status line, opening `maglev://debrid/<id>` (an allowlisted route); the phases already told are kept in SharedPreferences `maglev_debrid_alerts`. A needs-link download that belongs to a job never raises the "needs a new link" notification.

A link download started by a job is added through the existing link-download path with `secret_link: true`, `debrid_job_id` and `file_key`. Its saved record keeps only the link's scheme and host (an AllDebrid link carries its secret in the path), so after a restart it waits in `needs_link` and the job fetches a fresh link without asking the user. Rust's service errors reach callers as `DEBRID_*` codes (see the design's error table); `INVALID_SOURCE` stays the existing code.

The Add torrent screen and Quick Share share one rule: a magnet is never read from peers before the user chose where it downloads. "Default for new torrents" (`settings.debrid.downloadWith`: `maglev`, which the UI calls Direct, `torbox`, `alldebrid`) is UI only for Rust, behind the "Use debrid" switch (`settings.debrid.enabled`: `null` until the app has read the accounts once, then on for anyone who already had a service connected, else off). `setGovernance` carries the effective default as `debridDefault`, which is `maglev` while the switch is not on, and Kotlin saves it in `QuickSharePrefs`, so the Quick card sends a shared magnet to the default service (with Add without asking), or opens Add torrent, without reading peers (`share/ShareDebrid.kt`). With the switch off Add torrent, Quick Share and Search act as direct; jobs already running still show in Transfers. AllDebrid stays hidden in the UI until it is checked against a real account: `DEBRID_SHOW_ALLDEBRID` (TS) and `ShareDebrid.ALLDEBRID_SHOWN` (Kotlin) are the two places to turn on. Only magnets go to a service; a .torrent file keeps its local read; with a service chosen Add torrent keeps the choice, says the service can't take the file yet, turns Send off and offers Download directly.

What leaves the phone, and never does: a key goes only to its own service (in an `Authorization` header; for TorBox `requestdl`, in the URL query, as TorBox's API requires). Rust logs a call as service, endpoint label, HTTP status and error code, and nothing else. `DebugLogRedactor` also removes `token=`, `apikey=` and `check=` values and the exact text of any saved key. `plugins/withBackupRules.js` keeps `maglev_debrid.xml` out of Android backup.

## JNI exports

All live in `native/maglev-core/src/jni.rs` (the filter exports in `native/maglev-core/src/filters/jni.rs`) and are declared in `NativeCore.kt` as `@JvmStatic external fun`. Symbols are `Java_com_maglev_engine_NativeCore_<name>`. Every one returns a JSON string except `nativeGetPieceBitfield` (`Int`, the count written) and `nativeFiltersCheck` (`Int`, the verdict).

| Export | Arguments |
|---|---|
| `nativeInit` | `configJson`, `sessionDir`, `defaultDownloadDir`. An empty config means "use the last saved one" (headless restarts rely on this). |
| `nativeShutdown`, `nativeListTorrents`, `nativeGetEffectiveConfig`, `nativeScanFileHealth`, `nativeNetworkChanged`, `nativeVersion` | none |
| `nativeSetBoostNetwork` | `handle: Long`: the mobile network Kotlin holds for Boost, 0 for none. Any change cancels every mobile connection, those still connecting too, before it returns. Process-wide, works before `nativeInit`. |
| `nativeSetBoostLimit` | `json`: `{"enabled", "limit_bytes" (0 = no limit), "period": "day"\|"month", "month_start_day": 1-31}`. Process-wide. |
| `nativeResetBoostCount` | none |
| `nativeBoostStatus` | none. Answers `{handle_set, wanted, cap_hit, used_bytes, limit_bytes, period, mobile_bps, mobile_conns, bind_failed}`. `wanted`: a link or video download Boost may help is running, or a torrent is downloading that is not private (seeding only does not count). `bind_failed`: Rust dropped the handle after 3 failed socket binds in a row. |
| `nativeResolveMetadata` | `source`, `timeoutMs` |
| `nativeResolveActivity`, `nativeCancelResolve` | `infoHash` |
| `nativeAddTorrent` | `source`, `optionsJson` |
| `nativeGetDetail`, `nativePause`, `nativeResume`, `nativeResumeAnyway`, `nativeRecheck`, `nativeReannounce`, `nativeFileHealth` | `id` |
| `nativeDelete` | `id`, `deleteFiles` |
| `nativeSetIncludedFiles`, `nativeRemoveFiles` | `id`, `indicesJson` |
| `nativeSetFilePriorities`, `nativeSetTorrentLimits` | `id`, `json` |
| `nativeAddTrackers` | `id`, `urlsJson` |
| `nativeRemoveTracker` | `id`, `url` |
| `nativeExportTorrent` | `id`, `destPath` |
| `nativeSetGlobalLimits` | `downBps`, `upBps` |
| `nativeApplyConfig` | `configJson` |
| `nativeSetTransfersAllowed` | `allowed`, `reason` (a rule tag). Kotlin governance only. |
| `nativeSetNetworkMetered`, `nativeSetNetworkOff` | `metered` / `off`. Kotlin governance only. |
| `nativeGetPieceBitfield` | `id`, a direct 256-byte `ByteBuffer` |
| `nativeMoveStorage` | `id`, `destDir` |
| `nativeSetHealth` | `id`, `tag` |
| `nativeReleaseToHealth` | `id`. Kotlin Resume all only: gives a user-paused torrent with a storage health tag back to that tag without starting it. `{value}` says whether it did. |
| `nativeResolveFiles` | `id`, `action`, `indicesJson`, `dir` |
| `nativeStreamUrl` | `id`, `fileIndex` |
| `nativeProbeUrl`, `nativeProbeStream` | `url`, `optionsJson`, `timeoutMs` |
| `nativeAddDownload` | `url`, `optionsJson` |
| `nativePauseDownload`, `nativeResumeDownload`, `nativeResumeDownloadAnyway`, `nativeRetryDownload`, `nativeAllowLanHost` | `id` |
| `nativeRemoveDownload` | `id`, `deleteFiles` |
| `nativeCancelDownload` | `id`. Cancel on a download's own notification: removes it with its partial file; `INVALID_STATE` when it has finished, so the finished file stays. |
| `nativeRefreshDownloadUrl` | `id`, `url`, `optionsJson` |
| `nativeSetDownloadLimits` | `id`, `json` |
| `nativeFinishMux` | `id`, `ok`, `errorMessage`. Kotlin reports the result of joining a video and an audio file or extracting a video's audio track. |
| `nativeMuxProgress` | `id`, `permille` (0 to 1000, negative = unknown). Kotlin reports how far a sound conversion has come; the snapshot shows it as `muxProgress` while the download waits in `verifying`. Not saved: a restart converts again from the start. |
| `nativeMp3Open` | `path` (must not exist), `sampleRate`, `channels` (1 or 2), `kbps` (0 = variable), `title`, `artist` (may be empty), `cover` (picture bytes, may be empty, at most 128 KB). Returns a handle: 0 when it failed (bad settings or an unwritable folder), -1 when the storage is full. Not JSON. |
| `nativeMp3Encode` | `handle`, `pcm` (16-bit samples, interleaved), `count`. Encodes and writes at once. Returns an int: 0 done, 1 the storage is full, 2 anything else (the caller aborts). |
| `nativeMp3Finish` | `handle`. Writes the last frames and the length header, closes the file. Returns the same int as `nativeMp3Encode`. The handle is gone either way. |
| `nativeMp3Abort` | `handle`. Drops the encoder; Kotlin deletes the half file. Safe to call twice. |
| `nativeOpusOpen` | `path` (must not exist), `head` (the OpusHead packet), `title`, `artist` (may be empty), `cover` (picture bytes, may be empty, at most 128 KB), `coverMime`. Writes the two header pages. Returns a handle: 0 when it failed (a bad head or an unwritable folder), -1 when the storage is full. Not JSON. |
| `nativeOpusWrite` | `handle`, `packet` (one Opus packet). Returns 0 done, 1 the storage is full, 2 anything else (the caller aborts). |
| `nativeOpusFinish` | `handle`. Writes the last page (end of stream) and closes the file. Same codes. The handle is gone either way. |
| `nativeOpusAbort` | `handle`. Drops the writer; Kotlin deletes the half file. Safe to call twice. |
| `nativeSortPreview` | `requestJson` (`{name?, content_type?, files?}`). Returns plain JSON `{folder, known}`. |
| `nativeSetDebridToken` | `service`, `token`. See [Debrid services](#debrid-services). |
| `nativeFiltersCompile` | `epoch`, `listsJson` (`[{id, path, format, trusted}]`, `format` is `standard` or `hosts`; `trusted` is true only for the uBO lists Maglev ships, and is the only way a list may inject a scriptlet that needs the trusted permission), `outPath`. Reads each text, evaluates `!#if` for Android Chromium, parses network and cosmetic rules (`RuleTypes::All`; scriptlet rules are parsed too and inject through `nativeFiltersCosmetic`; `$redirect` blocks without a resource), builds the engine, writes it to `outPath` (temp file, fsync, rename), reads it back, deserializes it and runs the canaries for the lists in it. The verified engine is kept, not used, until `nativeFiltersLoad` with the same epoch. Answers `{epoch, bytes, ms}`. Errors `FILTERS_UNREADABLE`, `FILTERS_WRITE`, `FILTERS_CANARY`. Blocking; never on a request thread. |
| `nativeFiltersLoad` | `path`, `epoch`. Puts an engine in use with one pointer swap: the one the compile of `epoch` kept, or else the file at `path`, after checking Maglev's header, the adblock-rust version with the build tag (`ENGINE_BUILD`, bumped when a crate feature such as `css-validation` changes how rules parse) and the file's checksum. Checks in flight finish on the engine they started with. Kotlin calls it under the swap lock, only for the current epoch. Answers `{bytes}`. Error `FILTERS_FORMAT`. |
| `nativeFiltersCheck` | `url`, `sourceUrl` (the top page), `type` (`document`, `subdocument`, `script`, `stylesheet`, `image`, `font`, `media`, `xmlhttprequest`, `other`), `method`. Returns an `Int`, not JSON, because it runs for every request: `1` block, `0` allow (no rule matched), `2` allow because an exception overrode a block (`@@` rule), `-1` no engine in use, `-2` an address the engine can't read (allowed). Callers that test one type treat anything but `1` as allow. `MaglevBrowserView.blocksAll`, which tries every candidate type of a request whose type is a guess, blocks when at least one candidate answers `1` and none answers `2`: an exception for one type wins, while a type no rule matched (`0`) doesn't undo another type's block. |
| `nativeFiltersInspect` | `path`, `format`, `oldPath` (`""` for none). Counts one list text after `!#if`: `{rules, bad_lines, added, removed}`, where `added` and `removed` compare its rules with the text at `oldPath`. Used by the update checks. Error `FILTERS_UNREADABLE`. |
| `nativeFiltersDrop` | `epoch`. Frees the engine a compile of `epoch` kept, when that job was given up. |
| `nativeFiltersCosmetic` | `url` (the frame's address). Answers `{ok, ready, hide, procedural, exceptions, generichide, script}` from adblock-rust's `Engine::url_cosmetic_resources`. `hide`: CSS selectors to hide on this address (hostname-specific, plus the generic ones too complex for `hidden_class_id_selectors`); `procedural`: JSON strings, each `{selector: [{type, arg}], action?: {type, arg?}}`; `exceptions`: class and id selectors the page must pass back to `nativeFiltersHiddenIds`; `generichide`: a `$generichide` exception matches, so the generic hider stays off; `script`: the scriptlets for this address as one piece of JavaScript for the page's world (empty when none match or their resources aren't loaded). `ready: false` with empty lists when no engine is in use yet (the caller must not cache that answer). Pure read of the engine in use; safe on any thread. |
| `nativeFiltersHiddenIds` | `classesJson` and `idsJson` (JSON arrays of strings), `exceptionsJson` (JSON array, as `nativeFiltersCosmetic` answered). Answers `{ok, selectors}` from `Engine::hidden_class_id_selectors`: the generic selectors whose class or id the page now has. Same engine and thread rules as above. |
| `nativeFiltersResources` | `path`. Reads `[Resource]` JSON (adblock-rust's shape: `name`, `aliases`, `kind` (`{mime}` or `"template"`), base64 `content`, `dependencies`, `permission`; uBO's `.js` redirect files have the mime `application/x-maglev-redirect-javascript`, which adblock-rust treats as a redirect body only, so `+js(noop.js)` injects nothing), keeps it, and gives it to every engine built or loaded afterwards (an engine file doesn't hold resources). Kotlin calls it before the first engine load, with the APK's `filter-resources.json`. Answers `{count}`. Error `FILTERS_UNREADABLE` (the ones already kept stay). |
| `nativeFiltersRedirect` | `url`, `sourceUrl`, `type`, `method`. For a request the engine blocks with a `$redirect` or `$redirect-rule` whose resource is loaded: `{redirect: "data:<mime>;base64,…"}` (a `.js` redirect file comes back as `application/javascript`); otherwise `{redirect: null}` (a plain block). Kotlin asks only after `nativeFiltersCheck` said block, once for each candidate type the request may be (`RequestType.candidates`), taking the first replacement. |
| `nativeFiltersRewrite` | `url`, `sourceUrl`. For a main-frame GET: `{url: "<the address with `$removeparam` parameters stripped>"}`, or `{url: null}` when nothing changes or the address is blocked. |

81 exports in all. A new one needs a matching `external fun` in `NativeCore.kt`; nothing checks the pair automatically, and a missing export throws `UnsatisfiedLinkError` on the first call.

## JSON shapes

Rust sends snake_case; TS sees the camelCase names below. The TS types in `MaglevEngine.types.ts` are the reference.

### Result envelope

```jsonc
{ "ok": true, ...payload }
{ "ok": false, "code": "DISK_FULL", "message": "plain English",
  "id": "…",              // DUPLICATE: the torrent that already exists
  "retryAfterSecs": 30,   // reannounce too soon
  "httpStatus": 404 }     // HTTP_STATUS, AUTH_REQUIRED, LINK_REFUSED
```

### NativeConfig (TS → Rust, snake_case on purpose)

```jsonc
{ "listen_port": 0, "enable_upnp": true, "enable_dht": true, "enable_lsd": true, "enable_pex": true,
  "encryption": "prefer",                 // prefer | require | disable
  "max_active_downloads": 3, "max_active_seeds": 3, "max_connections_per_torrent": 50,
  "download_limit_bps": 0, "upload_limit_bps": 0,      // 0 = no limit
  "seed_ratio_limit": 0, "seed_time_limit_mins": 0,     // 0 = none
  "peer_timeout_secs": 600,                             // seconds to wait for peers before no_peers; 0 = never give up
  "proxy_url": null,                                    // socks5h://user:pass@host:port or null
  "ip_filter_path": null,
  "sort_by_type": {                                     // live, no restart
    "enabled": false,
    "folders": { "videos": "Videos", "music": "Music", "documents": "Documents",
                 "archives": "Archives", "apps": "Apps", "images": "Images", "other": "Other" }
  } }
```

### Snapshot (one torrent)

| Field | Meaning |
|---|---|
| `id` | Lower-case 40-hex info hash. Only Detail → "Copy magnet" shows it to the user. |
| `name` | The torrent's name, or "Unnamed torrent" until metadata arrives. |
| `state` | `TorrentState` (below). |
| `pausedBy` | `null`, `user`, `seed_limit`, a rule tag, or a health tag. |
| `finished` | Every included piece is present. Completion keys off this flag's false → true edge, never off `state`. |
| `progressBytes`, `totalBytes`, `includedBytes`, `heldBytes`, `uploadedBytes` | Bytes. |
| `downBps`, `upBps`, `peersLive`, `webSeeds` | Live numbers. |
| `peersSeen` | Peer addresses found so far, or `null` when nothing measured it (a pending add that is not a magnet lookup). Never a made-up 0. |
| `seedsLive` | Connected peers that have the whole torrent, or `null` or missing when the engine did not say. |
| `peersMobile` | Of `peersLive`, the extra download-only peers Boost reached over mobile data. Missing means 0. Their piece bytes count in `bytesMobile`. |
| `etaSecs` | `-1` when unknown. |
| `ratio`, `seedingSecs`, `addedAt`, `outputFolder` | |
| `error` | `null` or `{code, message}` with `code` one of `DISK_FULL`, `PERMISSION`, `FILES_MISSING`, `TRACKER`, `INTERNAL` (a failed move can leave its own code: `DISK_FULL`, `PERMISSION` or `INTERNAL`). |
| `downLimitBps`, `upLimitBps` | Per-torrent limits, 0 = none. |
| `moveProgress` | 0 to 1 while `MOVING`, else `null`. |
| `health` | `null` or a `HealthTag`. |
| `oldFolder` | `null`, or the folder a Pick a folder answer left files in, while that folder still exists. The torrent page says "The old files are still in <folder>." with Open folder. |
| `existing` | While a `files_foreign` torrent is held (also in the `addTorrent` answer): what its folder holds, from names and sizes alone, `{files, of, bytes, ofBytes, foreign, longer}`. The "N files already here" sheet reads it. Absent otherwise, and for a hold saved before it existed. |
| `readyFiles` | `{ready, of}` once the check of files that were already Maglev's has ended: how many are whole, out of the files the torrent downloads. The card says "5 ready · 7 to go" for the first minute. `null` when none were there. |
| `mismatchFiles` | While `files_mismatch` holds the torrent: indices of the files that were there and match no piece. |
| `checkingFiles` | While the check of files that were already Maglev's hasn't ended: their indices, for the checking page. Empty otherwise. |
| `holdReason` | `'longer'` while a `files_foreign` torrent is held because a file of the same name in its folder is bigger than the torrent's file; `null` or absent for an earlier install's files and for every torrent that is not held. The torrent page says a bigger file with that name is there and nothing was changed. |
| `mainFile` | Largest included file, `null` until metadata. |
| `resolvingSecs`, `stalledSecs` | How long a magnet has looked for metadata; how long a torrent has waited with no peer. |
| `allowedAnyway` | "Resume anyway" is active. |
| `activeSecs`, `finishedAt`, `sessionBytes`, `bytesWifi`, `bytesMobile` | Timing and byte counts for Stats. `0` on items from before these existed. |
| `sortedInto`, `sortFallback` | Configured type folder name when sorted (or `null`), and `true` when sorting fell back to the root download folder because the type folder was unwritable. |
| `stats` | The `StatsTag` the add carried, as given (see "The Stats tag"), or absent when none was given or the torrent was added before the tag existed. |

### DownloadSnapshot (one link download)

`id`, `urlDisplay` (scheme, host and path; never a user name, password or query), `name`, `state` (`DownloadState`), `pausedBy`, `size` (`null` until the server says), `downloaded`, `downBps`, `eta` (`-1` unknown), `segmentsActive`, `downLimitBps`, `resumable`, `folder`, `addedAt`, `error` (`{code, message, httpStatus?}` or `null`), `notice`, `stalled`, `stream` (HLS/DASH progress), `muxNeeded`, `extractAudio`, `remuxToMp4`, `pageUrl`, `origin` (the mark a batch add carried, or `null`), `fromRead`, `stats` (the `StatsTag` the add carried, or `null`), `allowedAnyway`, `fileMissing`, `sortedInto`, `sortFallback`, `segmentsMobile` (parts running over mobile data for Boost now), `boostOff` (`true` when the download stays on Wi-Fi: refused on mobile data, or skipped by Boost's rules: debrid, cookies or a sign-in, a host that signs links for one address), and the same timing fields as a torrent. Bytes Boost fetched over mobile data count in `bytesMobile`.

**MP4 from a single MPEG-TS stream.** There is no switch. When the first probe of an HLS video stream finds one MPEG-TS track (`Resolved::remuxable_ts`: what used to end as `.ts`), Rust names it `.mp4` and saves `remux_to_mp4` on the record (`remuxToMp4` in the snapshot; a record from before the field loads as false and still finishes as `.ts`). An audio save (`extractAudio`) never sets it, and an fMP4 stream or separate video and audio don't need it. When its bytes are in, it waits in `verifying` with `muxNeeded: true` like a join. Kotlin (`MuxJob.remux`) rewraps `<name>.part` into `<name>` with `StreamMuxer.remux`: the join's `writeJoin` with the one file as both inputs, no re-encoding, the same temp-file-then-rename routes. It takes H.264 or H.265 with AAC or no sound (`canRewrap`) and stops when a track's clock steps back more than a second or ahead more than ten (`timeJumps`, an ad break spliced in at an `#EXT-X-DISCONTINUITY`). A rewrap that fails for any reason is reported as `nativeFinishMux(id, false, …)`, and Rust then finishes the download as the `.ts` it is (`keep_as_ts`): the wait is cleared and `<name>.part` is renamed to the `.ts` name (a free one if taken) under one lock, state `finished`, no error, so Retry has nothing to repeat. Only a rewrap whose `<name>.part` is gone ends `MUX_FAILED`. Killed mid-rewrap, the next start finds the same wait and rewraps again; an `<name>` already in place is reported as done, as for a join.

`fileMissing` is `true` on a `finished` download whose file the latest check found absent: deleted or moved outside Maglev. Kotlin adds it (Rust doesn't send it), to `onTelemetry` and `listTorrents` alike. It looks where the finished file lives: the path in `folder` for the default folder and a direct custom folder, else the document Maglev's copy created in the chosen folder. A check that can't look (storage unmounted, SD card out, the folder's permission revoked, the folder itself gone) leaves the field as it was, so "can't check" never reads as missing. Kotlin checks when the app comes to the front and on every `scanFileHealth`, on every 30th poll while the app is on screen, and right before Download again. The field lives in memory only; the first check after a restart sets it again.

### FoundItem (`MaglevBrowserView` `onFound` event)

`id` (stable hash of normalized `url`), `url`, `kind` (`video` | `audio` | `image` | `document` | `other`), `mime` (`string | null`), `ext` (`string | null`), `name`, `size` (`number | null`), `width` (`number | null`), `height` (`number | null`), `source` (`network` | `page` | `download` | `stream-sniff`; `stream-sniff` is a playlist a frame fetched, found by its response type in the isolated world, with the Referer and User-Agent its own request carried, or the frame's origin when the request wasn't seen), `stream` (`null` | `hls` | `dash`), `pageUrl`, `pageTitle`, `referer` (`string | null`, optional), `userAgent` (`string | null`, optional), `userAgents` (`string[]`, optional, at most 3).

`referer` and `userAgent` are captured from `shouldInterceptRequest` headers (falling back to the cached WebView user agent for `userAgent`) so cross-origin iframe players send their own `Referer` and derived `Origin` rather than the outer page's.

`userAgents` lists every User-Agent worth trying, best first: the page's own `navigator.userAgent` (reported once per page by the scan script), then each distinct one the item's requests carried in arrival order, then the WebView setting; deduped and capped at 3. `userAgent` is the first of them. Some hosts tie a playlist link to the exact User-Agent their player page was served to, and the playlist request does not always carry it. The stream sheet probes with each in turn on a 401 or 403 (keeping Referer, Origin and cookies), stops at the first that answers, and starts the download with that same link and User-Agent. If all are refused it calls `resolveFreshStreamLink` once and probes the fresh link; Try again starts a new round.

### Detail

`{snapshot, files, peers, trackers, pieceCount, pieceLength}`. Each file has `index`, `path`, `length`, `progressBytes`, `onDiskBytes`, `included`, `priority`, `streamReadyBytes`, `tailReady`. Tracker `status` is always `unknown` because librqbit doesn't report it; the UI shows the URL only. Peer `progress` is always 0 for the same reason and isn't shown.

### ActiveBlock

`{tag, cause?, thresholdPct?, levelPct?, resumesAtMs?, sinceMs}`. `tag` is one of `wifi_only`, `battery`, `charging_only`, `network_unvalidated`, `vpn_required`, `offline`, `schedule`, `storage_full`, `seed_metered`.

### Video links

**The read (`videoSitesResolve`).** yt-dlp's JSON trimmed to what Maglev uses. Top level: `id`, `title`, `thumbnail`, `duration`, `extractor_key`, `webpage_url`, `is_live`, `live_status`, `_type`, `playlist_count`, `formats`, and `subtitles` and `automatic_captions` as `{<language>: [<ext>, …]}` (no subtitle links: they expire, so the subtitles are fetched again at add time). Each format: `format_id`, `url`, `ext`, `vcodec`, `acodec`, `height`, `width`, `filesize`, `filesize_approx`, `tbr`, `abr`, `audio_channels`, `protocol`, `http_headers`, `language`, `language_preference`, `format_note`, `has_drm`, `dynamic_range`, `manifest_url` (a DASH format's playlist; its `url` is a fragment base). A page with several videos keeps its first and says how many in `playlist_count`. yt-dlp's per-format `cookies` field is never kept. Next to `json`, every read answer has `signIn: {used, site, source, stale}`: whether the read used your account, the site, the source Maglev picked (`browser` or `file`, null when unused), and, for `youtube.com` only, whether yt-dlp said the account cookies were rotated. TS builds the quality list from it (`utils/videoSites.ts` `buildVideoSiteInfo`); the Quick card, its background job and the playlist queue use the same pick in Kotlin (`videosites/VideoSiteInfo.kt`).

**The Stats tag (`stats`).** `addDownload` and `addTorrent` take an optional `stats: {via?, format?, durationSec?, batch?, site?, noSite?}` that says where the add came from. `via` is `video`, `browser`, `link`, `share`, `debrid` or `torrent`; `format` is the saved quality (`1080p`, `mp3`, `m4a`, `opus`, `original`); `durationSec` is the video's length; `batch` is 12 hex characters shared by every entry of one playlist run; `site` is a host or service name; `noSite` asks Stats to store no host. Rust keeps the tag as given on the saved download record (`maglev-downloads.json`) and in the torrent's metadata (`maglev_meta.json`), and echoes it as `stats` on both snapshots. At the boundary a text longer than 24 characters (`site`: 253) and a `durationSec` outside 1 to 172,800 are dropped, and a tag with nothing left is not stored. Every field is optional and serde defaults it, so older files load without a tag and an older build ignores the field. Kotlin tags every add it makes itself: `VideoSiteInfo.addOptions` (`via: video`, `format`, `durationSec`, and `batch` from `PlaylistQueue`, which derives it from the queue's id) covers `VideoStreams`, `AudioLadder` (the converted format) and `AudioAdd`; `QuickShareAdd` sends `via: share` for a file link and a torrent. The debrid host sets `via: debrid` and `site` to the service's name when it starts a file's download, so a job forgotten before the finish keeps its name. Adds that carry no tag (the feed drain, and anything added by a build before the tag) are guessed by the app at finish time.

**The read mark (`fromRead`).** `addDownload` takes `fromRead: true` when the download is started from a video-site read: Download options, Add a link (file and stream rows, `startVideoSiteStream`), the Quick card's background job (`VideoJobs`), a playlist queue (`PlaylistQueue`) and `VideoStreams.add`; all of them build their options with `VideoSiteInfo.addOptions`. The browser's found-file and found-stream adds, a plain link, a torrent and `refreshDownloadUrl` never set it, and `refreshDownloadUrl` ignores it, so the mark does not change after the add. The engine keeps it as `from_read` on the saved record (serde default false, so records from older builds load unmarked, and an older build ignores the field on a newer record) and only when the add also carries a `pageUrl`. The download snapshot shows it as `fromRead`. The app refreshes an expired link by reading `pageUrl` again when `fromRead` is true or when the page is on a listed video site; a download without the mark and off the list shows "Paste new link". A refresh of an unlisted page reads with `signIn: 'off'`, since only listed sites have an account. Change link (`refreshDownloadUrl` with a pasted link) leaves `pageUrl` and `fromRead` as they were, the same way.

**The sound mark (`sound`).** `VideoSiteInfo.addOptions` sets `sound: true` on a row that saves sound only (an Audio only row, or one with `extractAudio`); the engine keeps it as `sound` on the saved record and lists it on the download (`null` when unmarked: older records and adds that did not say load as unknown, never as false). The background job's duplicate check (`VideoJobs.inTransfers`) reads it to tell a saved sound from a saved video of the same page, since an original sound file can have a video's extension (`.webm`); a record without the field falls back to its extension.

**Sites that only stream (SoundCloud, some Twitch videos).** When a read has no plain file for a kind, `buildVideoSiteInfo` (`utils/videoSites.ts`) and `VideoSiteInfo.build` (Kotlin, row for row the same) list the best playlist of that kind instead; a plain file always wins, and a read that has plain files for both kinds is listed exactly as before. A playlist is `m3u8` or `m3u8_native` (its `url`) or `http_dash_segments` (its `manifest_url`), `https`, with no `has_drm`. A picture row is one playlist with picture and sound together (tallest first, one per height); a picture-only playlist is never listed, since a media playlist can't be joined with a sound. The Audio only row takes the highest-bitrate playlist with AAC sound (`vcodec: none`); Opus and MP3 playlists are left out, since only AAC is copied into an `.m4a` as it is. The row carries `stream: 'hls' | 'dash'` (`Option.stream` in Kotlin) and `video.url` is the playlist. Its size is `tbr` (or `abr`) times the length, an estimate, or unknown (shown as "—" on the row and "size unknown" in "You'll get"). Starting such a row is not an `addDownload` of a file: the app calls `probeStream` on the playlist, picks the variant (the one variant `v0` of a media playlist; for a master playlist the picture at the row's height, or the sound-only variant for Audio only; the first track when a variant's sound is separate), then calls `addDownload(playlist, {stream: {kind, variantId, audioId?}, headers, pageUrl, name, folder})`, the same call the browser's stream sheet makes. `startVideoSiteStream` (`utils/videoSiteStream.ts`) does this for the Download options and Add download screens; `VideoStreams.add` does it for the Quick card's background job and the playlist queue. A playlist the engine refuses comes back as its own error: on the screens its message, in the background job `STREAM_PROTECTED` as `SITE_PROTECTED`, `STREAM_UNSUPPORTED` (or no variant) as `SITE_NO_FORMAT`, `STREAM_LIVE` as is. An Audio only row is added with `extractAudio: true` (the screens and `startVideoSiteStream`; `VideoStreams.add` for the background paths), and the Download options screen's M4A or MP3 choice works on it as on a file row (`audioFormat: 'mp3'`, `mp3Bitrate`, title, artist, cover). `extractAudio` is refused only together with `parts`. The engine then reads the playlist as usual but keeps only the sound: a stream with a separate sound track drops its picture track (`Resolved::audio_only`, the sound becoming the one `<name>.part`), the name has no height, and the size estimate is dropped. When the sound is saved the download waits in `verifying` with `muxNeeded: true` and `extractAudio: true`, exactly like a plain file's audio extraction: Kotlin copies the AAC into `<name>` as an `.m4a` without re-encoding (`StreamMuxer.extractAudio`, which reads MPEG-TS, ADTS and fMP4 alike), or, with `audioConvert`, encodes it as MP3 (`Mp3Route`), then calls `nativeFinishMux`. The name's extension is `m4a`, or `mp3` for an MP3, whatever the row's name says; a picture row keeps the engine's (`mp4`, or `ts` when a single MPEG-TS stream couldn't be rewrapped). An expired playlist link refreshes like a browser stream's: `refreshVideoSiteDownload` reads the page again, picks the same row from the name (height, Audio only, `.m4a` or `.mp3`), needs it to be a playlist row too (a file row never refreshes a stream download), and calls `refreshDownloadUrl(id, playlist, {headers, pageUrl})` with no `stream` (the engine keeps the saved quality, sound track and audio choice). The engine's own rule applies: the same segment count goes on from the next missing segment, otherwise the download starts over under the same name. The hook refreshes only pages of listed video sites (`constants/videoHosts.json`); an unlisted site's expired link still asks for "Paste new link".

Phone checks for a stream-only sound: SoundCloud Audio only as M4A gives a `.m4a` that plays and shows its length; as MP3 gives a `.mp3` with title, artist and cover tags; a YouTube video, an Audio only row and an MP3 still save exactly as before.

**The playlist (`videoSitesResolvePlaylist`).** `{id, title, extractor_key, webpage_url, playlist_count, start, next, truncated, entries: [{id, title, url, duration, availability, live_status}]}`. Private, removed and other unavailable entries (an `availability` of `private`, `premium_only`, `subscriber_only`, `needs_auth` or `removed`, or the title `[Private video]`, `[Deleted video]` or `[Unavailable video]`) are left out before the page is counted, and so is an entry with neither a link nor a YouTube id. `next` is the position the next page starts at; `truncated` is true when the playlist may go on after it. `playlist_count` is the site's own count, unavailable entries included.

**A playlist queue (`videoWorkList().queues[]`).** `{id, title, pageUrl, state, total, done, entries: [{id, title, url, result, code, site, source}], listStoppedBy, listStoppedSite, stoppedWhy, usedSite, usesAccount, quality, signIn, folder}` (`quality`, `signIn` (`auto` or `off`) and `folder` are what the queue was started with, so a plain Try again on the queue screen starts the left-over entries the same way; `folder` is absent when none was set; `code` is null unless the entry `failed`; `site` and `source` are that error's `details`, so **Try these with my account** knows which site each entry needs; `usesAccount` is true on a running queue that has a grant, which is when its card offers **Stop using my account**). `state` is `running`, `stopped`, `full` or `done`. `result` is `waiting`, `reading`, `adding`, `added`, `duplicate`, `failed` (with `code`, the read's error code), `timeout` (the 90 s limit), `no_space`, `stopped`, or `listStopped` (the list stopped itself before this entry ran: the entry whose read ended on `SITE_RATE_LIMITED`, `SIGN_IN_PRIVATE`, `SIGN_IN_MISSING`, `SIGN_IN_FILE_UNREADABLE` or `SIGN_IN_BROWSER_UNSUPPORTED` keeps its own `failed` and code, every entry left becomes `listStopped`, the queue ends as `done`, and `listStoppedBy` holds that code and `listStoppedSite` its site; `stoppedWhy` is `account` for `SIGN_IN_MISSING`, else `other`, and a queue with `other` is not offered the retry). `addDownload` never refuses for space (on a full disk it adds the download paused with `storage_full`), so the queue looks for a `storage_full` pause before each entry and checks the free space before adding one whose size is known; either ends the queue as `full`. A queue entry at `adding` when Android closed Maglev is looked up in Transfers by its page link on restart, compared the way the engine saves it (a secret-looking query cut off), so it's never added twice.

**A link batch (`videoWorkList().queues[]` with `batch: true`).** The playlist queue's shape plus `batch`, `createdAt` (epoch ms; Transfers offers Undo until this plus the undo window, at least 8 s), `counts: {added, duplicate, failed, timeout, noSpace, stopped, listStopped, removed, waiting}` and `stoppedSites` (site to the code that stopped it); `entries` is empty in the list and filled by `linkQueueGet`. A batch entry also has `kind` and `preexisting`: a `duplicate` that was already in Transfers (or an add the engine answered with a download that carries another `origin`, which it refreshed rather than created); Undo never removes it. Entry `result` adds `removed` (Undo took it out). Undo removes a torrent with its files only when the torrent's `files_were_there` (on `nativeListTorrents`, set when the add looked at its folder before opening any file) is `false`; `true` or unknown removes it and keeps the files, so files that were on disk before the add are never deleted. `state` adds `waitingNetwork` (the batch waits for Wi-Fi, and `networkBack` carries it on), `undoing` and `undone`. The Audio settings are kept with the batch (`audio`).

**`origin`.** `addDownload` takes `origin`, a mark the engine saves with the download and returns as `origin` on `DownloadSnapshot`; a batch sets `<batchId>:<entryId>` so a restart can find its own add and Undo removes only downloads it made.

**A background job (`videoWorkList().jobs[]`).** `{id, url, title, state, code, message, action, site, source}` (`site` and `source` are the error's `details`). The Quick card's Download writes one to `files/video-work/` (synced) before the card closes; the foreground service runs while one is `waiting`, `reading` or `adding` (`videosites/VideoJobs.kt`). `state` is `waiting` (no read yet: the card's answer was 10 minutes old, or Try again), `reading` (the card's running read is handed over, or a new one; 3-minute limit), `adding`, or `failed`. An added job is deleted: its download has its own row and notification. A `failed` job posts a notification on the "Problems" channel with the reason and one action, and keeps its Transfers line until dismissed. `code` is a read error code, `READ_TIMEOUT` (the 3-minute limit), `PLAYLIST` (the link is a playlist), `NO_SPACE`, `DUPLICATE` or `ENGINE_UNAVAILABLE`; `message` is the body the notification shows. `action` is `choose_videos`, `open_browser`, `try_again`, `free_space`, `update`, `show` or `open` (Download options for the link, for every sign-in code except `SITE_RATE_LIMITED`), from the code's main step (`videoSiteErrorAction`; its second step when the main one is Close), or null when nothing but Close helps. The notification's Try again goes to the service (`ACTION_RETRY_JOB`), which puts the job back to `waiting`. A job at `adding` when Android closed Maglev is looked up in Transfers by its page link first, the same way as a queue entry.

**Planned for 1.3, not in the code yet.** The `subtitleLanguages` governance key (Download options passes the languages itself for now). Each gets its row here when its code lands.

## States

| Type | Values | Decided by |
|---|---|---|
| `TorrentState` | `INITIALIZING`, `QUEUED`, `DOWNLOADING`, `SEEDING`, `PAUSED`, `CHECKING`, `ERROR`, `COMPLETED`, `MOVING` | Rust. `scheduler.rs` plans queue, seed limits and rule pauses; `engine.rs` sets `MOVING`. |
| `PausedBy` | `user`, `seed_limit` (set when the ratio or time limit is reached); rule tags `wifi_only`, `battery`, `charging_only`, `schedule`, `network_unvalidated`, `vpn_required`, `seed_metered`, `fgs_timeout`; health tags | Rust stores it. Kotlin decides the rule tags. |
| `HealthTag` | `files_missing`, `files_foreign`, `files_mismatch`, `files_changed`, `storage_full`, `storage_unavailable`, `no_peers` | Rust (`file_health.rs`, `storage_guard.rs`, the folder check in `engine.rs`, the gate in `engine/gate.rs`), Kotlin storage health. `files_missing`, `files_foreign` and `files_mismatch` are Needs your choice. `files_mismatch`: files of Maglev's own were in the folder before the add, librqbit's check has ended, and some match no piece while holding data (a file of zeros is not one). Set before anything is written: until the check ends, and while the tag holds, the planner doesn't start the torrent. Model: [`specs/continue-existing-files/`](../specs/continue-existing-files/). |
| `DownloadState` | `resolving`, `queued`, `downloading`, `paused`, `verifying`, `finished`, `needs_link`, `error` | Rust, `http_dl/machine.rs`: a pure `step(state, event)` with a unit test per transition. A finished download whose file is gone stays `finished` with `fileMissing` (Kotlin). |
| `EngineStatus.kind` | `starting`, `ready`, `unavailable` | TS bridge. |

State rules Rust enforces:

- At most `max_active_downloads` torrents are `DOWNLOADING`; the rest wait as `QUEUED` and start in `addedAt` order. `0` means no limit. The same holds for seeds.
- A finished torrent with no free seed slot becomes `COMPLETED`, never `QUEUED`. `QUEUED` is only for unfinished torrents.
- Reaching the ratio or time limit pauses with `pausedBy: seed_limit`, and the state shows `COMPLETED`. A user resume waives the limit for that torrent.
- A rule pause never overrides a user pause. Lifting a rule resumes only the torrents that carry that rule's tag.
- `storage_full` never stops a finished torrent (seeding writes nothing). `seed_metered` only touches finished torrents.
- "Resume anyway" can override `wifi_only`, `battery`, `charging_only`, `schedule` and `seed_metered`. It never overrides storage, VPN, offline or unvalidated-network blocks.
- Torrents, their states, `pausedBy`, `addedAt` and the config survive process death.
- A torrent never switches folders and never starts over from zero without the person choosing it. Files deleted while Maglev was closed are not made again on the next start (see Needs your choice).

## Error codes

Rust picks the code and writes a plain-English `message`. For Rust's torrent and link codes, the app shows that message unless the tables below give it its own words and buttons. For video-site and sign-in results (Kotlin, yt-dlp) screens never show `message` (`debugMessage` in TS): it can hold yt-dlp's text, which can hold cookie values and account names. Each such code shows the copy Maglev holds for it (`VIDEO_SITE_MESSAGES`, `signInCopy`, `QuickShareText`), and a code without copy shows the fixed fallback ([spec](../specs/video-sites-cookies/README.md#copy-only-from-codes)). A code the app doesn't know falls back to "Something went wrong." with Retry.

### Codes and who sends them

| Code | Sent by | Meaning |
|---|---|---|
| `INVALID_SOURCE` | Rust | Not a magnet, `.torrent` or readable file. |
| `DUPLICATE` | Rust | Already in the list; `id` names it. |
| `METADATA_TIMEOUT` | Rust | No one shared the torrent's info in time. |
| `CANCELLED` | Rust | The user stopped a resolve. |
| `NETWORK` | Rust | Can't reach the server or peers. |
| `NOT_FOUND` | Rust, Kotlin | No such torrent, download or resolve. |
| `DISK_FULL`, `PERMISSION`, `FILES_MISSING` | Rust | Storage full; can't write the folder; files gone on resume. |
| `TRACKER` | Rust | Only in `Snapshot.error`. |
| `NOT_INITIALIZED` | Rust | The engine isn't running. |
| `ENGINE_UNAVAILABLE` | Rust, Kotlin | The native library didn't load or the module isn't attached. |
| `UNSUPPORTED`, `INVALID_ARGUMENT`, `INVALID_STATE`, `NOT_READY`, `INTERNAL` | Rust, Kotlin | Programming or timing errors. `INTERNAL` also covers a Rust panic. |
| `HTTP_STATUS`, `AUTH_REQUIRED`, `LINK_REFUSED`, `LINK_EXPIRED`, `FILE_CHANGED`, `NOT_A_FILE`, `CHECKSUM_MISMATCH`, `STALLED`, `LAN_ADDRESS`, `LOCAL_REDIRECT`, `BLOCKED` | Rust (`http_dl`); Kotlin sends `BLOCKED` too, for updates and filter lists | Link download failures. |
| `IS_STREAM` | Rust (`http_dl`) | `probeUrl` only: the link is a video playlist, so the caller opens the stream sheet. A download already in the list that meets a playlist still fails with `NOT_A_FILE`. |
| `STORAGE_UNAVAILABLE`, `FILE_TOO_LARGE` | Rust (`http_dl`) | Folder gone (SD card out); file over the 4 GB FAT32 limit. |
| `COPY_FAILED` | Kotlin (`exportTorrent`) | Saving into the chosen folder didn't finish (a folder is in the way, the provider refused the write or the rename). The message says which; saving again is safe. A folder that can't be opened at all stays `PERMISSION`. |
| `STREAM_PROTECTED`, `STREAM_LIVE`, `STREAM_UNSUPPORTED`, `MUX_FAILED` | Rust | HLS/DASH: DRM or unknown encryption; a live stream; an unreadable stream; joining video and audio failed. |
| `NO_APP` | Kotlin | No app on the phone opens the file. |
| `DEBRID_SIGN_IN`, `DEBRID_CONFIRM`, `DEBRID_ACCOUNT_CLOSED`, `DEBRID_PLAN`, `DEBRID_PLAN_NO_APPS`, `DEBRID_TOO_LARGE`, `DEBRID_LIMIT`, `DEBRID_QUOTA`, `DEBRID_UNAVAILABLE`, `DEBRID_FAILED`, `DEBRID_REFUSED`, `DEBRID_NETWORK_REFUSED`, `DEBRID_GONE`, `DEBRID_OTHER_ACCOUNT`, `DEBRID_UNKNOWN` | Rust (`debrid/`) | A debrid service said no, or couldn't be reached. Each maps to a plain-English title and actions in the design's error table; `DEBRID_UNAVAILABLE` is retried by itself. A bad magnet from a service is the existing `INVALID_SOURCE`. They reach TS inside a debrid job's `error` object, or as the `code` of a failed call. `EngineErrorCode` lists them as `DebridCode`; `utils/debridCopy.ts` holds the words and buttons per code, and an unknown code reads as `DEBRID_UNKNOWN`. |
| `FILTERS_UNREADABLE`, `FILTERS_WRITE`, `FILTERS_FORMAT`, `FILTERS_CANARY` | Rust (`filters`) | A list text on the phone can't be read; the engine file can't be written; `engine.bin` is damaged or from another adblock-rust version (Kotlin compiles the texts again); a new engine stopped blocking a known ad or blocked a plain page (the update or switch is refused). Never shown as they are: see "Filter lists" below. |
| `LIST_INVALID`, `LIST_TOO_LARGE`, `LIST_CHANGED_TOO_MUCH` | Kotlin (`FilterStore`) | Filter list updates: not a filter list (HTML, too few rules, over 5% bad lines, under half the rules of the copy in use); over 10 MB; adds or removes more of its rules in one update than the copy in use's age explains (5% plus 1% for every day since that copy was updated; the APK's own copies are exempt, since they are as old as the build). A change over the cap is held and shown as nothing: no red row, no "refused" line. The copy in use stays. |
| `SITE_NOT_SUPPORTED`, `SITE_NEEDS_LOGIN`, `SITE_NO_VIDEO`, `SITE_FAILED`, `VIDEO_SITES_UNAVAILABLE`, `VIDEO_SITES_OUTDATED` | Kotlin (yt-dlp) | Video-site reads. `VIDEO_SITES_OUTDATED` replaces `SITE_FAILED` while the copy that came with the app still runs; the add screen offers Update now. TS adds `SITE_NO_FORMAT` itself when a page has video but none Maglev can save. |
| `SITE_STREAM_ONLY`, `SITE_PROTECTED`, `SITE_UNAVAILABLE`, `SITE_UPCOMING`, `STREAM_LIVE`, `PLAYLIST_EMPTY`, `READ_TIMEOUT`, `LAN_ADDRESS` | Kotlin (yt-dlp) | Video-site reads, 1.3. Stream only: formats exist, none a plain `https`/`http` file, some `m3u8*` or `http_dash_segments`, none locked, and none the stream path can save (see "Sites that only stream" below); a read with a savable playlist is an ordinary read. Protected: every format has `has_drm`, or the error says DRM. Unavailable: private, removed or blocked where you are (checked before the sign-in hints; yt-dlp's "Requested format is not available" is not this one). Upcoming: `live_status` `is_upcoming`. Live: `is_live` or `live_status` `is_live`. Playlist empty: no entry, or every entry private or removed. Read timeout: the 3-minute hard limit killed the read, on the Quick card (`share/QuickVideoFlow.kt`) or in a background job. LAN address: the page is on the phone's own network. Messages and actions are in the table below. |
| `SITE_SIGN_IN_REFUSED`, `SITE_BLOCKED_WITH_SIGN_IN`, `SITE_RATE_LIMITED`, `SIGN_IN_PRIVATE`, `SIGN_IN_BROWSER_UNSUPPORTED`, `SIGN_IN_MISSING`, `SIGN_IN_FILE_UNREADABLE`, `SIGN_IN_UNAVAILABLE`, `SIGN_IN_BAD_SITE` | Kotlin | Sign-in for video sites. Refused: a read with your account still asked for one and the account looks stale or can't watch this video. Browser unsupported (permanent): this phone's WebView has no `GET_COOKIE_INFO`, so Maglev's browser can't share its sign-in; every Sign in to {site} button is hidden and the error points to Use a cookies file. Blocked: YouTube still blocked a read whose sign-in looks valid (never "sign in again"; PO tokens and the n-challenge are not sent). Rate limited: YouTube says the account or connection is rate-limited. Private: the browser's sign-in can't be used while the fallback private marker is set. Missing: no cookies for the site in the place Maglev picked (`details.source`). File unreadable: the imported file can't be decrypted any more. Unavailable (temporary only): a Keystore error that can pass, a site over the cookie cap, or an unexpected failure while collecting. Bad site: no site in what was typed, or a shared hosting suffix. `classify` reads only yt-dlp's `ERROR:` lines and the rotation check only its `WARNING:` lines. A yt-dlp message with its `--cookies` hint counts as a sign-in request even when it also says private, so a private video offers your sign-in. |
| `COOKIES_FILE_UNREADABLE`, `COOKIES_FILE_TOO_BIG`, `COOKIES_FILE_JSON`, `COOKIES_FILE_NOT_NETSCAPE`, `COOKIES_FILE_EMPTY` | Kotlin | Importing a cookies file. Each has its own line in `signInCopy` (`importErr…`), shown in red under the Import button. |
| `CANCELLED` | Kotlin | Also a video-site read killed by `videoSitesCancel`, a closed card or a stopped queue. Never shown. |

`TRACKER`, `LOCAL_REDIRECT`, `BLOCKED`, `STORAGE_UNAVAILABLE` and `FILE_TOO_LARGE` reach TS but are missing from the `EngineErrorCode` union; the copy code matches them as strings. `TRACKER` is typed on `SnapshotError.code`, and `DownloadError.code` lists `LOCAL_REDIRECT` and `BLOCKED` in an `Extract` over the union, which drops them. `STORAGE_UNAVAILABLE` and `FILE_TOO_LARGE` are typed nowhere. Add them to the union when you next touch it.

### Torrent detail banner (`components/detail/errorActions.ts`)

| Code or pause | Message | Buttons |
|---|---|---|
| `DISK_FULL`, or `pausedBy: storage_full` | Storage full. | Free up space, Move |
| `PERMISSION` | Maglev can't write to this folder. | Pick folder again |
| `FILES_MISSING` | Some files are missing. | Recheck |
| `pausedBy: storage_unavailable` | The SD card isn't there. | Move |
| `NETWORK`, any code containing `TRACKER` | Can't reach anyone right now. | Retry |
| `INTERNAL` and anything else (the fallback) | Something went wrong. | Retry, Recheck |

A torrent that needs your choice (`health` `files_missing`, `files_foreign` or `files_mismatch`) shows the file-health banner (`components/detail/fileHealthMachine.ts`) instead, and its row says "Needs your choice" with a Choose folder button. The dialog (Use same folder for deleted files only, Pick a folder, Cancel) opens only for something the person did on screen: adding the torrent from Add torrent, tapping Resume on its page, opening the torrent or tapping Choose folder. A watch, a feed, a magnet's metadata, a debrid job's Download directly, the scan and the engine starting never open it.

### Adding a torrent (`app/add-torrent.tsx`, `constants/copy.ts`)

| Code | What the user sees |
|---|---|
| `DUPLICATE` | "Already in Transfers" and "This torrent is already added.", with **Open it** and Back. |
| `INVALID_SOURCE`, or a source the screen rejects before calling the engine | "That isn't a link, magnet link or torrent file." |
| `METADATA_TIMEOUT` | "Couldn't find torrent info" with **Retry** and, for a magnet link, **Add anyway**. For a file, Back replaces Add anyway. |
| `CANCELLED` | Nothing. The user already moved on. |
| `NOT_INITIALIZED`, or a failed automatic restart | The engine's own reason, with **Start the downloader**. |
| anything else | "Couldn't read this torrent" with **Retry** and Back. |

### Adding from Search and Feeds (`utils/addErrorNotice.ts`)

Search and Feeds use a short notice instead of a screen.

| Code | What the user sees |
|---|---|
| `DUPLICATE` | "Already in your list". |
| `INVALID_SOURCE` | "That link is not a valid torrent". |
| `NOT_INITIALIZED`, or a failed automatic restart | The engine's own reason, with **Start the downloader**. |
| anything else | "Could not add the torrent" and the engine's message. |

### Link downloads (`utils/downloadCopy.ts`)

| Code | Card line | Buttons |
|---|---|---|
| `FILE_CHANGED` | That link points to a different file · Start over | Start over (`retry`: drops the part and starts from 0) |
| `CHANGED_WHILE_DOWNLOADING` | The file changed on the server while downloading · Download again | Download again (`retry`: drops the part and starts from 0) |
| `NOT_A_FILE` | This link opens a web page, not a file | Remove |
| `CHECKSUM_MISMATCH` | File doesn't match the checksum | Remove |
| `HTTP_STATUS` (final 4xx) | the server's message | Remove |
| `HTTP_STATUS` (other), `NETWORK` | the server's message | Retry |
| `PERMISSION` | Maglev can't write to that folder. | Pick folder again, Retry |
| `STORAGE_UNAVAILABLE` | Folder not available (the card line; the sheet and screen readers get "The folder isn't available. Is the SD card in?") | Pick folder again |
| `FILE_TOO_LARGE` | This file is bigger than the card's format allows (4 GB). Use phone storage. | Pick folder again |
| `LOCAL_REDIRECT` | A redirect tried to send Maglev to a device on your network, so it stopped. | Remove |
| `LAN_ADDRESS` | This address points to a device on your network. | Allow this device, Remove |
| `BLOCKED` | Blocked by your Wi-Fi-only or VPN setting. | Open settings, Retry |
| `AUTH_REQUIRED` | This link needs you to sign in again. Paste the link again. | Paste new link |
| `LINK_REFUSED` (state `error`) | The site refused this link. Open its page again, then retry. | Paste new link |
| `STALLED` | The server stopped sending data. | Retry |
| `fileMissing` (state `finished`) | File deleted outside Maglev | Download again, Remove from list. Open, Share and Find subtitles are hidden. |
| state `needs_link` | One of: "Needs sign-in · Paste new link" (`AUTH_REQUIRED`), "Site refused · Paste new link" (`LINK_REFUSED`), "Link expired · Paste new link", and for a video site that can fetch a fresh link, "Video sites need an update" (`LINK_REFUSED`) or "Link expired · Update" | **Update** then **Paste new link** for a video site with a known page; **Paste new link** alone otherwise |
| `NO_APP` (on Open) | No app on this phone can open this file. | none |

A 429 or 503 on the check says "The server is busy right now. Try again in a moment." and keeps Retry. The quick share card asks the same way and sorts the answer: a file gets the file card, `NOT_A_FILE` gets the page card, 429 or 503 gets "The server is busy", and any other failure or no answer in 5 seconds gets "Couldn't check this link". The last two cards have Try again (`specs/share-card`).

### Filter lists (`app/settings/browser-blocklists.tsx`, `constants/browserSettingsCopy.ts`)

No filter error is ever a dead end: blocking always keeps the engine and texts in use.

| What failed | What the screen says | Action |
|---|---|---|
| A host didn't answer (`NETWORK`, `HTTP_STATUS`) | "Couldn't update 2 lists" with the host, and "Blocking still uses the copies on your phone." | Try again |
| A list was refused (`LIST_*`, `FILTERS_CANARY`) | "Didn't use the new version of EasyList. Blocking still uses the copy on your phone." | Update now |
| Wi-Fi only or VPN only (`BLOCKED`) | The rule's own message. | Open settings |
| A rebuild after a switch failed or ran out of time | "Couldn't apply that change" with the list named; the switch moves back. | The switch |
| A first download is held by Wi-Fi only, VPN only or "Update lists automatically" off | On its row: "Not on your phone yet. It comes with the next update." The switch stays on. | Update now |
| A first download of a list failed | On its row: "Couldn't download it. Turn it on to try again." The switch moves back when you tapped it. A list that came with the migration stays on and says "Maglev tries again with the next update." A file that failed a check says "Couldn't use the file it sent." instead. | The switch |
| The first engine didn't come (`onBlockedPage` `couldntStart`) | "Blocking couldn't start" in place of the page. | Try again, Go back |

### Video-site reads (`utils/videoSites.ts`)

A link on a listed host (`constants/videoHosts.json`) goes straight to the read. Any other http(s) link is checked like a file link first (`probeUrl`; no boundary change). A file stays a file. When the check says the link is a web page (`NOT_A_FILE`) or refuses a plain request (HTTP 403), Maglev reads the page for a video, with "Looking for a video on this page…" and a Cancel, and gives up after 20 seconds. A 429 or 503 is never read. The read accepts any http(s) address that isn't on the phone's own network, and yt-dlp's generic reader finds a video on pages no site-specific reader knows. If it finds formats or a playlist, the usual card or Download options shows, named from the page address the read settled on ("Snapchat"), or the host when only the generic reader matched. Anything else (no video, unsupported, a failed read) ends where a page link always ended: Add a link shows "This link opens a web page, not a file" with Open in browser, and the quick card shows "No video Maglev can read here" with Open in Maglev's browser. Only sign-in, a locked video and an old reader keep their own message. A link opened from a web page (a BROWSABLE open) is never read on its own.

Add a link shows these after a read. The message is `VIDEO_SITE_MESSAGES` for the code, never the native `message` (unknown codes get `SITE_FAILED`'s text; no code string or yt-dlp text ever reaches a screen, toast, notification, Copy details or accessibility label); the buttons come from `videoSiteErrorAction`. Try again reads with `fresh`, past the read cache.

| Code | Message | Buttons |
|---|---|---|
| `SITE_NOT_SUPPORTED` | No video Maglev can read here. Open it in Maglev's browser to find the video. | Open in browser, Paste another link |
| `SITE_NEEDS_LOGIN` | This video needs your account: {site} only shows this video to people who are signed in. | When Maglev can't tell you're signed in: Sign in to {site} (Maglev's sign-in tab), Try again with my account (and Paste another link on Add a link). When it knows (YouTube's check, or back through the sign-in tab): Try again with my account, Sign in with another account. After a read with your account works: "Use your account on {site} automatically next time?" Yes / No. Without `GET_COOKIE_INFO`: Use a cookies file instead of Sign in to {site}. |
| `SITE_SIGN_IN_REFUSED` | Your account can't watch this: your {site} account can't watch this video. It may be for members only or private. | Close, Sign in with another account |
| `SITE_BLOCKED_WITH_SIGN_IN` | YouTube blocked it: YouTube blocked this video even with your account. Signing in again won't help. Try again later. | Close, Try again |
| `SITE_RATE_LIMITED` | Too many videos for now: YouTube is limiting your account or connection for up to an hour. Try again later. | Close |
| `SIGN_IN_PRIVATE` | Private browsing is on: turn off private browsing to use your account. On this phone, turning it off also signs you out of every site in Maglev's browser. | Open settings (Privacy and site data), Close |
| `SIGN_IN_BROWSER_UNSUPPORTED` | Can't use Maglev's browser: Maglev's browser can't share its sign-in on this phone. | Use a cookies file, Close |
| `SIGN_IN_MISSING` | File: Not in your cookies file: the cookies file you imported has nothing for {site}. Browser: as `SITE_NEEDS_LOGIN`. | File: Open cookies file, Close. Browser: as `SITE_NEEDS_LOGIN` |
| `SIGN_IN_FILE_UNREADABLE` | Import your cookies file again: Maglev can't open the cookies file you imported any more. | Open cookies file, Close |
| `SIGN_IN_UNAVAILABLE` | Couldn't use your account: Maglev couldn't use your account just now. Try again. | Try again, Close |
| `SITE_NO_FORMAT` | The site offers it in a way Maglev can't save yet. Open it in Maglev's browser to look for another copy. | Open in browser, Paste another link |
| `SITE_STREAM_ONLY` | This site sends the video in small pieces. Open it in Maglev's browser, play it, then tap the video in Find videos. | Open in browser, Paste another link |
| `SITE_UNAVAILABLE` | It may be private, removed or blocked where you are. | Open in browser, Paste another link |
| `PLAYLIST_EMPTY` (Choose videos) | It's empty, or every video in it is private or removed. | Open in browser, Close |
| `SITE_PROTECTED` | The site locks this video, so Maglev can't save it. | Back |
| `SITE_UPCOMING` | Try again once it's out. | Back |
| `STREAM_LIVE` | Maglev can save it once the stream has ended. | Back, Open in Maglev's browser |
| `SITE_NO_VIDEO` | There's no video in this post. Open it in Maglev's browser to see it. | Open in browser, Close |
| `LAN_ADDRESS` | Maglev doesn't read video from addresses on your own network. | Back |
| `VIDEO_SITES_OUTDATED` | Video support still runs the version that came with the app, and sites refuse it. … | Update now, Back |
| `SITE_FAILED`, `READ_TIMEOUT`, any other code | Couldn't read this video. Try again. / The site didn't answer in time. Try again. | Try again, Open in Maglev's browser |

The Quick card (`share/QuickVideoFlow.kt`, native) shows the same codes with a banner-style title (`QuickShareText.errorTitle`, mirrored in `quickShareCopy.video.errorTitles`) and the same steps (`VideoErrorSteps`, a mirror of `videoSiteErrorAction`): the main step as the filled button, the second one under it, and Close in the corner. A background job's notification offers the main step, or the second one when the main one is Close. For every sign-in code except `SITE_RATE_LIMITED` the notification and the Transfers job banner offer **Open** (`ErrorStep.OPEN`), which opens Download options for the link, where the sign-in block is; the card's Sign in to {site} opens `maglev://download-options?url=&signInTicket=` with a one-shot ticket (`signInTakeTicket`), which puts Maglev's sign-in tab on top of Download options. `redirectSystemPath` drops every other `signIn…` parameter from a `maglev://` link.

### Engine start failure (`app/engine-error.tsx`)

`PERMISSION`, `DISK_FULL` and `STORAGE_UNAVAILABLE` offer **Pick folder again**. Everything else offers **Start the downloader**. The screen shows the engine's message; a release build never falls back to fake data.

## Settings round trip

Every user-facing setting is saved, reaches the layer that uses it, and can be read back.

```
Settings screen
  └─ settingsStore.updateSettings(…)          MaglevSettingsStore.ts, saved to expo-sqlite kv-store
       └─ subscribers → maglevEngine.applySettings(settings)     SettingsContext.tsx
            ├─ toNativeConfig(settings) → applyConfig → nativeApplyConfig        Rust settings
            ├─ toGovernance(settings)   → setGovernance                          Kotlin rules
            └─ setGlobalLimits(down, up) → nativeSetGlobalLimits
getEffectiveConfig() → nativeGetEffectiveConfig → {…NativeConfig, restartPending, blocklist}
```

- `toNativeConfig` (`modules/maglev-engine/src/toNativeConfig.ts`) is pure. It maps UI names to Rust names: speed presets to bytes per second, minutes to the units Rust wants, the proxy to a `socks5h://` URL (other proxy types aren't sent).
- `toGovernance` carries the settings only Kotlin uses: Wi-Fi only, allowed Wi-Fi names, charging only, battery cut-off, VPN only, seeding on mobile data, Boost (`boost: { enabled, limitMb, period, monthStartDay, chargingOnly, proxySet }`; Kotlin saves it and sends Rust the limit with `nativeSetBoostLimit`), resume after restart, exit when done (`autoExitOnComplete`), quick add, appearance mode (`appearanceMode`), hide from gallery, automatic retry, retry delay (`autoRetryDelayMin`), retry always (`autoRetryAlways`), and for the Quick card the Video sites defaults, saved by `QuickSharePrefs`: the video quality (`videoQuality`: `2160p`, `1440p`, `1080p`, `720p`, `480p`, `360p` or `ask`; a `best` saved by an older build reads as `1080p`), what the card starts on (`videoType`: `video` or `audio`) and the sound language (`soundLanguage`: `original` or `phone`, which Kotlin turns into the phone's language code and uses when the video has a track in it), and the audio defaults (`audioQuality`, `audioFormat`, `mp3Bitrate`, values as in "Audio formats and the sound ladder"), and what sharing one video link does (`shareAction`: `card` for the Quick card, `download` to start at once with these defaults; saved as `share_action`, and anything else or nothing reads as `card`). They live with the browser prefs in JS (`streamQuality`, `videoType`, `soundLanguage`, `shareAction`) and are sent by `setVideoSitePrefs`, whose options object carries the audio defaults and `shareAction`.
- Listening port, DHT, UPnP, local peer discovery, proxy, blocklist and connections per torrent need an engine restart. `applyConfig` answers `restartRequired`, and `getEffectiveConfig().restartPending` stays true until the running session matches the saved config. Settings → Network shows a restart banner while it's true.
- `nativeInit` with a bad config never leaves the engine down. It falls back to the last saved config or the defaults and returns `configWarning`. A busy port gets one retry with a random port and a warning; the saved port doesn't change.
- A toggle that changes nothing must not ship. Every settings row also needs an entry in `utils/settingsIndex.ts` so Settings search finds it.

## Checks that guard this page

| Check | What it proves |
|---|---|
| `npm run test:contracts` | The reality rules: no simulator in release, the settings keys reach the bridge, the service and notification wiring exist. |
| `node scripts/test-error-actions.js` | The torrent banner table above. |
| `node scripts/test-download-native.js`, `node scripts/test-url-download.js` | Link-download states and copy. |
| `node scripts/test-engine-restart-apply.js`, `node scripts/test-peer-timeout.js` | Restart-required settings and `peer_timeout_secs`. |
| `cargo test` in `native/maglev-core` (CI job "Rust tests (no JNI feature)") | `http_dl/machine.rs`, `scheduler.rs`, `error.rs` and the other pure modules. |
| CI job "Rust Android" | The `.so` is over 3 MB, carries librqbit symbols and has 16 KB page alignment. |
| `cargo test filters` with `MAGLEV_FILTER_LISTS` set (CI job "Rust tests") | The seven bundled lists, as the APK carries them, compile with this adblock-rust and pass the canaries. |
| `.maestro/settings-roundtrip.yaml` | Three settings survive a kill and relaunch on a real device. |

See [testing.md](testing.md) for every check and [architecture.md](architecture.md) for what each layer owns.
