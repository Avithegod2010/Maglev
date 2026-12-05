# Stats revamp

Issue: #503. Not built yet. This page is the build spec. Where it says "must", a pull request that breaks it will not be merged.

The owner approved the look and 11 decisions in the mockup, [stats-revamp.html](stats-revamp.html). Open it in a browser next to this page. The mockup is the source of truth for layout, pictures and wording. This page adds what the mockup can't show: where every number comes from, how the data is kept, and in what order to build it.

The recorder's plans, the rollup, the finish write, restore and Forget history are modelled in [specs/stats-rollup/](../../specs/stats-rollup/README.md).

## Contents

1. [The locked decisions](#the-locked-decisions)
2. [What exists today](#what-exists-today)
3. [Data model](#data-model)
4. [Retention and the rollup](#retention-and-the-rollup)
5. [Backup and restore](#backup-and-restore)
6. [Forget history](#forget-history)
7. [Storage limits](#storage-limits)
8. [Screen structure](#screen-structure)
9. [Every number on every card](#every-number-on-every-card)
10. [Year ticket](#year-ticket)
11. [Copy](#copy)
12. [Is a model worth it](#is-a-model-worth-it)
13. [Build units](#build-units)
14. [Phone checks](#phone-checks)
15. [Open questions](#open-questions)
16. [Nemesis review](#nemesis-review)

## The locked decisions

These come from the mockup and are not reopened here:

1. File names are kept on the phone only. They never go on the shared ticket.
2. Site names are stored as the host only.
3. The ad blocker's data saved and time saved are shown as labelled estimates.
4. There are no ad blocker totals per site, only overall totals.
5. There is an **All** tab.
6. Detail is kept for 1 year, then rolled into monthly totals.
7. The new data goes in backups.
8. The streak card is on.
9. The year ticket is offered in December and January only.
10. Peers and connections are not recorded.
11. Old rows show as "Unknown (before the update)" on the All tab.

## What exists today

| Part | Where |
|---|---|
| Screen | `app/stats.tsx` (370 lines): range tabs, Pixel city, `StatsKit` cards. Strings are inline. |
| Cards | `components/stats/StatsKit.tsx`, `StatCard.tsx`, `PixelCity.tsx`, `pictures.tsx`, `pixels.tsx`, `ink.ts`, `trainMath.ts`, `clockMath.ts` |
| Math | `utils/stats/insights.ts` (`rangeStats` `:567`, `bucketsFor` `:379`, `finishHours` `:475`), `delight.ts` (`SHOW_STREAK_CARD = false` `:16`), `format.ts` |
| Store | `utils/stats/store.ts`: `recordFinished` `:63`, `addDaily` `:50`, `foldOld` `:79` (24 months, `RETENTION_MONTHS` `:9`), `reset` `:126` (nothing calls it), `exportSection`/`importSection` `:131-162` |
| Schema | `utils/stats/schema.ts`: tables `stats`, `stats_daily`, `stats_monthly`; `PRAGMA user_version` migrations `:24-66` |
| Recorder | `utils/stats/recorder.ts`: `toItems` `:57`, `planWrites` `:126`, `createRecorder().commit` `:234`. Baseline in the kv store, `utils/stats/index.ts:13` |
| Origin tags | `utils/stats/source.ts` + `sourceStore.ts`. Only `app/(tabs)/search.tsx:374` calls `noteOrigin` |
| Engine feed | `context/EngineContext.tsx:592,631` `recordSnapshot`; `:913,1159` `noteRemoved` |
| Backup | `utils/stats/backup.ts` (`parseStatsSection`, `v: 1`), `utils/backup/io.ts:53,185`, `utils/backup/statsOption.ts` (off by default) |
| Ad blocker count | `MaglevBrowserView.kt:108-109` (`blockedPage`, `blockedTotal`, per WebView), `:1688-1689` increments, `:1191-1204` flushes `onBlockedCount({page,total})`; JS keeps only `page` (`app/browser.tsx:795`). Nothing is saved |
| Motion | `components/ui/useMotion.ts` follows Android's **Remove animations** (`components/motion/useReduceMotion.ts`). There is no in-app setting |

What the audit found and this spec fixes on the way:

- `foldOld` runs `BEGIN` on the shared connection. On that connection the recorder's writes join the open transaction, and a rollback removes them while the kv baseline says they were written. See the `Shared.cfg` model.
- `recordFinished` inserts the row and adds the day's +1 as two writes. If Android closes Maglev between them, the day never gets its +1. See `SplitFinish.cfg`.
- A restore adds rows by id only. A row this phone already folded comes back and is counted twice. See `ImportById.cfg`.
- The `source` column only knows search provider ids. No add path except search tags its origin.
- Nothing calls `reset`, so there is no way to forget history.

## Data model

Every time below is unix seconds and every size is bytes. Every new column is nullable or has a default, so old rows read back without a rewrite.

### Schema version 3: one migration entry

Add one entry to `MIGRATIONS` in `utils/stats/schema.ts`.

`migrate()` (`schema.ts:57-65`) runs steps with no transaction today. Change it so each version's steps and its `PRAGMA user_version` bump run in one `tx`. Each step must still be safe to run twice: `addColumn` checks first, every `CREATE` says `IF NOT EXISTS`, and every backfill says `WHERE <column> IS NULL`.

An older Maglev opening a version 3 database runs no migrations, because its last version is lower. Its `INSERT`s name their columns, so they still work. Its 24-month `foldOld` only touches rows the new build has already folded. Downgrades are not offered by the updater, and this is only the fallback.

**`stats`: one row per finished download.** New columns:

| Column | Type | Meaning | Old rows |
|---|---|---|---|
| `via` | `TEXT` NULL | One of `torrent`, `video`, `link`, `browser`, `debrid`, `share` | NULL, shown as "Unknown (before the update)" |
| `host` | `TEXT` NULL | Site host (`youtube.com`) or debrid service name (`Real-Debrid`). NULL for torrents, private browsing and unknown | NULL |
| `media` | `TEXT` NULL | `video`, `audio`, `photo` or `file` | Backfilled with the same `mediaOf(name, null)` the recorder uses, so old and new rows agree (`WHERE media IS NULL`) |
| `format` | `TEXT` NULL | Video `2160p`, `1440p`, `1080p`, `720p`, `480p` (any height, as `<h>p`); audio `mp3`, `opus`, `m4a`, `original`; photo `jpeg`, `png`, `webp`, `gif` | Photos backfilled from the extension, else NULL |
| `duration_secs` | `INTEGER` NULL | Media length from the video site's info | NULL |
| `batch` | `TEXT` NULL | Random id shared by the entries of one playlist run, for "albums or playlists" | NULL |
| `boost_mobile_bytes` | `INTEGER NOT NULL DEFAULT 0` | Bytes that came over mobile data while Boost was on | 0 |
| `no_site` | `INTEGER NOT NULL DEFAULT 0` | 1 when the add came from private browsing; `host` is then always NULL | 0 |

The `source` and `category` columns stay as they are. The search source and category still feed nothing new.

**`stats_daily`: one row per local day, kept until Forget history.** New columns:

| Column | Type | Meaning | Old rows |
|---|---|---|---|
| `torrent_downloaded` | `INTEGER NOT NULL DEFAULT 0` | The part of `downloaded` that torrents moved that day, from the same per-item step in `planWrites` (`recorder.ts:143`) | 0, so the torrent share ratio counts from the update |
| `blocked` | `INTEGER NOT NULL DEFAULT 0` | Network requests the browser's ad blocker blocked that day | 0 |
| `blocked_trackers` | `INTEGER NOT NULL DEFAULT 0` | The part of `blocked` that matched a tracker list. Nothing writes it until Q1 is answered | 0 |
| `cookies_hidden` | `INTEGER NOT NULL DEFAULT 0` | Pages where a cookie-notice rule hid something. Nothing writes it until Q1 is answered | 0 |

The two columns exist now so that adding their sources later needs no migration. Until a source writes them, no card reads them (see Blocker).

The `blocked_since` key in `stats_meta` holds the first day the blocker was counted. The card uses it to say "since".

**`stats_monthly`: one row per folded month (exists).** It stays as it is. It still holds bytes, finished, time and retried for a folded month.

**New `stats_monthly_part`: what the cards need from a folded month.**

```sql
CREATE TABLE IF NOT EXISTS stats_monthly_part (
  month TEXT NOT NULL,     -- YYYY-MM
  dim   TEXT NOT NULL,     -- see below
  key   TEXT NOT NULL,     -- '' stands for unknown or "everything else"
  count INTEGER NOT NULL DEFAULT 0,
  bytes INTEGER NOT NULL DEFAULT 0,
  secs  INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (month, dim, key)
)
```

| `dim` | `key` | `count` | `bytes` | `secs` |
|---|---|---|---|---|
| `via` | via or `''` | finished | session bytes | active seconds of rows that pass the speed rule (`activeSecs >= 3` and `sessionBytes > 0`) |
| `viat` | via or `''` | timed rows (pass the speed rule) | their session bytes | — |
| `host` | host; the month's top 50 by count, the rest under `''` | finished | session bytes | — |
| `media` | media or `''` | finished | session bytes | sum of `duration_secs` |
| `format` | format | finished | — | — |
| `wkhr` | `weekday*24+hour` (local, 0 = Sunday) of the finish | finished | — | — |
| `speed` | histogram bucket `0`..`6` (see Speed) | timed rows | — | — |
| `albums` | `''` | distinct `batch` among audio rows | — | — |
| `boost` | `''` | rows with `boost_mobile_bytes > 0` | their `boost_mobile_bytes` | their `sessionBytes` (all bytes, for the Wi-Fi share) |
| `viaboost` | via | boosted timed rows | their session bytes | their active seconds |
| `wait` | `''` | rows with `added_at > 0` | — | sum of `finished_at - added_at` |
| `torrent` | `''` | torrent rows | their session bytes | — |

Two parts are approximate across months, and the cards must not claim more:

- `host` keeps a month's top 50 by count. "Top stations by Size" over folded months is close but can miss a site that was never in a month's top 50.
- `albums` counts distinct playlists per month. A playlist spread over two months counts twice.

The `via` row's `bytes` hold all session bytes, while its `secs` hold only the timed rows' seconds. Average speed must divide `viat.bytes` by `via.secs`, never `via.bytes` by `via.secs`. Writing `viat` is what keeps that honest.

**New `stats_monthly_best`: one record holder per month and kind.**

```sql
CREATE TABLE IF NOT EXISTS stats_monthly_best (
  month TEXT NOT NULL, what TEXT NOT NULL,   -- biggest | fastest | longestVideo | longestWait
  value INTEGER NOT NULL, via TEXT, host TEXT, at INTEGER NOT NULL,
  PRIMARY KEY (month, what)
)
```

An upsert keeps the larger value: `ON CONFLICT DO UPDATE ... WHERE excluded.value > value`. It stores no name. The Records card never shows names, so a folded month needs none.

**New `stats_milestones`: when each milestone was first reached.**

```sql
CREATE TABLE IF NOT EXISTS stats_milestones (key TEXT PRIMARY KEY, at INTEGER NOT NULL, seen INTEGER NOT NULL DEFAULT 0)
```

A milestone is stamped once and never moves, so its date survives the rollup. The longest streak is not a stored milestone. It is worked out from the daily rows, which are kept forever. `seen` turns 1 the first time the Records section is drawn with it; until then it shows the **New** chip. That write goes through `serial` like every other.

**New `stats_meta`: small values that must move with the data.**

```sql
CREATE TABLE IF NOT EXISTS stats_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)
```

| Key | Value |
|---|---|
| `baseline` | The recorder's baseline JSON. It moves here from kv `maglev.stats.baseline.v1`, so it commits in the same transaction as the writes it describes. |
| `blocked_since` | YYYY-MM-DD of the first day with a blocker count |
| `last_fold` | YYYY-MM of the last rollup |

The baseline moves inside `openStatsDb` (`utils/stats/db.ts`), right after `migrate`, before the store is handed out. The recorder is only created after `getStatsStore()` resolves (`utils/stats/index.ts:90`), so it never reads the old key. The steps:

1. If `stats_meta.baseline` is missing and the kv key has a value, copy the value in.
2. Clear the kv key.

A crash between the two leaves both. The next start sees `stats_meta.baseline`, skips the copy and only clears the kv key.

`baselineIO` becomes async (`store.getBaseline` / `store.setBaseline`). The baseline is rewritten only when the recorder flushes, at most once a minute plus once per finish, as today. That cost is accepted.

### Where each new field is captured

The engine gives the recorder no origin for links today. Every add path also hands `startDownload` / `addDownload` a different URL from the page the person was on (`urlDisplay` is the CDN or playlist host). So capture goes through the engine, not through the kv origin map.

**The new engine field.** Add an optional `stats?: { via?: string; format?: string; durationSec?: number; batch?: string; site?: string; noSite?: boolean }` to:

- `DownloadOptions` (`modules/maglev-engine/src/MaglevEngine.types.ts:914`);
- the torrent add options, so the Quick card's Kotlin torrent path can tag a share too.

Rust stores it unchanged in the download record (`native/maglev-core/src/http_dl/driver.rs`, persisted in `maglev-downloads.json`) and in the torrent record. It comes back as `DownloadSnapshot.stats` (`:678`) and `Snapshot.stats` (`:418`).

On the Rust side the field is `#[serde(default, skip_serializing_if = "Option::is_none")]`, so older files read and older builds ignore it. Strings longer than 24 characters (`site`: 253) and durations outside 1 to 172,800 seconds are dropped at the boundary.

**Nothing is attached while Stats are off.** Every JS caller builds the tag through one helper, `statsTag(...)` in `utils/stats/tag.ts`. It returns `undefined` when `keepStats` is off. Kotlin callers read the same pref through the engine's prefs bridge, or skip the tag. A stray tag is harmless anyway, because the recorder writes nothing while Stats are off.

The kv origin map (`utils/stats/source.ts`) keeps only the search `source` and `category`.

| Field | Path | Captured at | Value |
|---|---|---|---|
| `via=video`, `format`, `durationSec` | Download options sheet | `app/download-options.tsx:451` `startDownload(..., { stats })` | `format`: `${picked.height}p` for video. For audio, `convertTo` (`:426`), else `original` when the source is kept, else the output extension (`m4a`, `opus`). `durationSec`: `:188` |
| same | Add screen, video site | `app/add-download.tsx:526` (`startSite`) | same rule, from `site.durationSec` |
| same | Stream helper | `utils/videoSiteStream.ts:55` | passed through from the two callers above |
| same | Quick card job, playlist queue, every Kotlin video add | Every place Kotlin builds video add options: `VideoSiteInfo.addOptions` (`VideoSiteInfo.kt:466`), `VideoStreams.kt:89,125,132,145` and `AudioAdd` (`VideoStreams.kt:105`). Used by `VideoJobs.kt:267` and `PlaylistQueue.kt:471` | `format` from the picked height or audio choice (`QuickVideoFlow.kt:255-259` `q`, `AudioAdd.choose`). `durationSec` from `Info.durationSec` (`VideoSiteInfo.kt:32`). U2 must grep for every `addDownload` in Kotlin and tag each one |
| `batch` | Playlist queue | `PlaylistQueue.kt` when a queue starts (`app/choose-videos.tsx:264` → `videoQueueStart`) | 12 random hex characters per queue run, the same for every entry |
| `via=browser` | Browser found file, batch, found stream | `components/browser/FoundDownload.tsx:219`, `components/browser/startFound.ts:23`, `components/browser/StreamSheet.tsx:169` | `browser`. In private browsing also `noSite: true` |
| `via=video`, `noSite` | Browser video on a video site | `app/browser.tsx:987,1453` opens `/add-download?url=<page>` | add `&private=1` when private browsing is on. The Add screen then tags `video` with `noSite: true`, so no host is stored |
| `via=link` / `share` | Pasted or shared file link | `app/add-download.tsx:464` | `share` when `isShareOpen` (`:331`) is true, else `link` |
| `via=share` | Quick card file link | `QuickShareAdd.kt:205` | `share` |
| `via=share` (torrent) | Shared magnet or .torrent | `app/+native-intent.tsx:47-52` adds `&from=share` to `/add-torrent`; `app/add-torrent.tsx:596,643` pass `stats: { via: 'share' }`. The Quick card's `QuickShareAdd.kt:207` passes the same | `share` |
| `via=debrid`, `site` | Debrid file | Rust `debrid/host.rs:39-49` `start_child` sets `stats.via = "debrid"` and `stats.site` to the job's service display name | Captured at add, so a job forgotten before the finish keeps its name. Fallback for older items: `debridJobId` gives `debrid` with `host` NULL |

**Fallback when `stats` is missing.** Items started before the update and finished after it are guessed at finish time, in this order:

1. `debridJobId` gives `debrid`.
2. `fromRead` gives `video`.
3. `pageUrl` gives `browser`.
4. A torrent gives `torrent`.
5. Anything else gives `link`.

**Precedence when more than one applies:** `debrid` > `video` > `browser` > `share` > `torrent`/`link`. A video link shared from another app counts as `video`. "Shared to Maglev" means a file, magnet or link that came in through Android's share or open-with and is none of the above.

**`host`** comes from `siteHost(url)` in a new `utils/stats/site.ts`:

- Parse the host.
- Lowercase it.
- Drop the userinfo and the port.
- Drop one leading `www.` or `m.`.
- Cap it at 253 characters.

Sources:

- When `noSite` is set: NULL, whatever else is known.
- `video`: the host of `pageUrl`, which is the page the person read, never the CDN.
- `browser`: the host of `pageUrl`.
- `link` and `share`: the host of the add URL.
- `debrid`: `stats.site`.
- `torrent`: NULL.

`siteHost` returns NULL for hosts that only mean something on one network or device. They are never stored:

- private and loopback addresses (`10/8`, `172.16/12`, `192.168/16`, `127/8`, `169.254/16`, `::1`, `fc00::/7`, `fe80::/10`);
- names ending `.local`, `.lan`, `.home`, `.internal` or `.localhost`;
- names with no dot.

Public IP addresses are stored, but never printed on the ticket.

No path, query, title or search words are ever stored.

**`media`** comes from `mediaOf(name, stats.format)` in a new `utils/stats/media.ts`. An audio format gives `audio` and a video height gives `video`. Otherwise the extension of the finished file name decides, from one table:

- Video: `mp4 mkv webm mov avi m4v ts`
- Audio: `mp3 m4a opus ogg flac wav aac`
- Photo: `jpg jpeg png webp gif heic`
- Anything else: `file`

For a torrent, use `Snapshot.mainFile`'s extension when present, else `file`. Photo `format` is the extension (`jpg` becomes `jpeg`).

**`boost_mobile_bytes`.** Boost is not built yet (`handbook/designs/boost-mode.md`, #515). Its design plans per-item mobile counters. This spec reserves the column. The Boost build must add `boostMobileBytes` to both snapshots, and the recorder copies it into the row. Until then the value is 0 and the Boost card stays hidden (see Speed).

**Ad blocker counters.**

- The Kotlin flush (`MaglevBrowserView.kt:1191-1204`) adds `view`, a random id made once per `MaglevBrowserView` instance, to the event. The type becomes `BrowserBlockedCountEvent = { page; total; view }` (`MaglevBrowser.tsx:73`).
- `app/browser.tsx:795` passes `e.total` and `e.view` to `noteBlockedTotal(tabId, view, total)` in the new `utils/stats/blocker.ts`. It keeps the last `{view, total}` per tab id. The delta is `total - last.total` when the view is the same, and `total` when the view is new (a remounted view starts from 0).
- `last` is always updated, whether or not the delta is kept. A delta is kept only when `keepStats` is on and private browsing (`utils/prefs/browser.ts:67`) is off. So blocks made while private, or while Stats were off, are never counted later. Popup counts already skip private browsing, and these match.
- Kept deltas go to a pending in-memory count. The recorder writes it with its next flush, in the same `commitPlan` transaction, into today's `stats_daily.blocked`.
- When Android closes Maglev, up to one flush interval (60 s) of counts is lost. That is accepted.
- Service-worker blocks and main-frame block pages are not counted, as today.

### The finish write: one transaction

`createRecorder().commit` (`recorder.ts:234`) calls one new store method, `commitPlan(plan, pending, baseline)`. Inside one exclusive transaction it:

1. inserts every finished row with `INSERT OR IGNORE`, and adds `finished +1` to the row's day only when the insert changed a row;
2. adds the day deltas, the active seconds and the pending blocker counts;
3. stamps the milestones reached (see Records);
4. writes `stats_meta.baseline`.

`baselineIO.save` and the kv baseline go away. The model's `RecordFinish` is this step, and `SplitFinish.cfg` is what it replaces.

The recorder's other baseline writes also go through the store and `serial`:

- the first look (`recorder.ts:276-279`);
- the Stats-off clear (`recorder.ts:260-263` and `index.ts:84-87`).

Both become `store.setBaseline(b)`.

**Generation.** The recorder keeps a number `gen`, raised by Forget history. A plan records the `gen` it was made under. `commitPlan` drops a plan whose `gen` is old, so a plan made before a Forget can't write old history back (model: `StaleForget.cfg`).

### One queue, exclusive transactions

- `StatsDb` (`schema.ts:6`) gains `tx<T>(fn: (db: StatsDb) => Promise<T>): Promise<T>`. In `db.ts` it is built on expo-sqlite's `withExclusiveTransactionAsync`, which runs on its own connection, so other queries can't join it. Its task returns `void`, so `tx` keeps the result in a closure variable.
- `openStatsDb` sets `PRAGMA journal_mode = WAL` and `PRAGMA busy_timeout = 3000` on the main connection, before `migrate`. With WAL, reads on the main connection don't fail while a transaction commits. The timeout covers the rest.
- That API makes competing writes fail with "database is locked" instead of waiting. So the store also gets `serial(fn)`, a promise chain that every write goes through:
  - `commitPlan`, `setBaseline`, `addDaily`;
  - `foldOld`, `importSection`, `forget`;
  - `markMilestonesSeen`, `setMeta`.

  Nothing else in the app writes the stats database.
- Reads of more than one query go through `serial` too, inside one read transaction (`tx` with only `SELECT`s). That covers `slice(range)`, `exportSection` and the screen's load. Otherwise a fold could commit between the rows query and the parts query, and one month would be counted twice or not at all. A single-query read may skip the queue.
- The model's `Queued.cfg` is this design.

## Retention and the rollup

**Rule:** keep detail rows for the current local month plus the 12 months before it. Fold every row whose local finish month is older. Folding takes whole months only.

Example: on 28 Nov 2026, rows from Nov 2025 to Nov 2026 stay, and Oct 2025 and earlier fold. In January the year ticket covers January to December of the year before, and January of that year is usually still detail.

The ticket must not depend on that. The 20,000-row cap can fold months inside the year. So the ticket, like every card, reads `slice`, and the parts must hold everything the ticket shows. They do: `host`, `media`, `format`, `wkhr` and `albums`.

**When:**

- When the store opens (`utils/stats/index.ts:47`, as today).
- When the app comes back to the foreground and the local month differs from `stats_meta.last_fold`. `last_fold` is written after every run, even one that folded nothing, so this happens once a month.
- After a `commitPlan` that leaves more than 20,000 detail rows. The count comes from `SELECT count(*)` in the same transaction.
- After a restore.

All of these go through `serial`.

**How:** `foldOld(now, tz)` works one month at a time, oldest first. Each month is one exclusive transaction that:

1. reads that month's rows;
2. upserts `stats_monthly` (adding, as today);
3. upserts `stats_monthly_part` (adding);
4. upserts `stats_monthly_best` (keeping the max);
5. deletes the rows;
6. sets `last_fold`.

At most 24 months fold per call, so the first run after the update stays short. The rest fold on the next open.

**Process death:** a month's transaction either commits whole or rolls back whole. On the next start that month is simply folded again from its rows. No row is in a month total and also a row (`NeverTwice`), and no written finish is lost (`NoneLost`).

**A late finish in a folded month** (it finished, Android closed Maglev before the write, and the app wasn't opened for over a year) is written as a row and folded on the next rollup. That adds to the month total. The model covers it.

**The first run after the update** folds months 13 to 24 that the old 24-month rule kept. Their `via` and other new parts land under `''` (Unknown).

**Readers never care whether a month is folded.** A single `slice(range)` in a new `utils/stats/slice.ts` sums detail rows and the parts and best rows of folded months inside the range. Every card reads `slice`, never the tables directly.

## Backup and restore

The stats section version goes from `v: 1` to `v: 2`:

```ts
{ v: 2, records, daily, monthly, parts, best, milestones, meta: { blocked_since } }
```

- Records carry the new fields.
- Daily rows carry `blocked`, `blockedTrackers` and `cookiesHidden`.
- `parseStatsSection` (`utils/stats/backup.ts:53`) reads `v: 1` (new fields default) and `v: 2`. It returns null for anything newer, as today.
- The baseline is not exported. It describes this phone's engine, not history.

New validation:

- `via` must be one of the six words.
- `host` at most 253 characters and `format` at most 16, else NULL.
- `duration_secs` from 1 to 172,800, else NULL.
- `batch` at most 24 characters.
- `dim` from the list above.
- Month `^\d{4}-\d{2}$`.
- Milestone `key` from the milestone list.
- A sanity cap of 200,000 rows per table. A section over it is refused whole with the restore's usual "couldn't read" path. That is far above anything real, so it only stops a damaged or hostile file.
- Rows are not cut to 20,000 at restore. They are all imported, then the rollup runs and folds anything over the cap, oldest first. Nothing is dropped.

**Merge rules** (`importSection`, one exclusive transaction through `serial`):

- **Rows:** skip one whose id is already a row here, or whose finish month already has a `stats_monthly` row here. A folded month is closed to restores. This is the model's chosen `Import`; `ImportById.cfg` shows why the month check is needed.
- **Months** (`stats_monthly`, its parts and its best): add them only when this phone has no `stats_monthly` row for that month and no detail rows in it. The phone wins a month both have.
- **Days:** per column, the larger of this phone's value and the backup's (`ON CONFLICT(day) DO UPDATE SET x = max(x, excluded.x)`). Restoring the same file twice changes nothing, and restoring your own older backup loses nothing. Two different phones' downloads on the same day are not added together. That is accepted: a day can't tell which downloads it holds.
- **Milestones:** keep the earlier `at` for each key. `seen` stays 1 if either side has 1. After the merge, the milestone check runs once, so a milestone that the merged data now reaches is stamped.
- **Meta:** keep the earlier `blocked_since`.
- After a restore, the rollup runs once, so restored rows older than a year fold at once.

Backup UI is unchanged. **Include stats** stays off by default (`statsOption.ts`). The note at `constants/copy.ts:739` changes to "Stats include the names of what you downloaded and the sites they came from."

## Forget history

The entry point is the Stats footer **Privacy** link, which opens the **What Stats keeps** sheet. Its **Forget history** button opens the confirm sheet, whose **Forget history** button does the forget. A Settings search entry opens the same sheet (see Copy).

Forget history starts on the recorder's own queue (`recorder.busy`, `recorder.ts:227`), so it can't land between a plan and its commit. `recorder.forget()`:

1. raises `gen`, so any plan already made is dropped by `commitPlan`;
2. clears `latest`, `pending`, the pending blocker count and `lastFlushAt`;
3. calls `store.forget(items)` with the torrent and download lists it last saw.

`utils/stats/index.ts` keeps `lastTorrents` beside `lastDownloads` (`:17`) for this.

When Stats were never turned on and there is no recorder, `index.ts` calls `store.forget([])` straight through `serial`.

`store.forget(items)` goes through `serial`. In one exclusive transaction it deletes every row of:

- `stats`, `stats_daily`, `stats_monthly`, `stats_monthly_part`, `stats_monthly_best`, `stats_milestones`;
- `stats_meta`, except `baseline`, which is rewritten to "everything listed now is already seen".

That is done by setting the baseline to the current items with their counters, exactly what `planWrites(null, ...)` produces (`recorder.ts:134-137`). After the transaction, the origin map's kv key `maglev.stats.origins.v1` is cleared. The per-tab blocker `last` values are kept, so blocks before the Forget never count afterwards.

Downloaded files and the transfer list are untouched. Afterwards the screen shows the empty state, "Download something and your first building appears here".

## Storage limits

| What | Limit | When it is hit |
|---|---|---|
| Detail rows | 20,000 | Checked at each `commitPlan`. Over it, the rollup folds the oldest whole months, even inside the 12 months, until under the limit |
| `name` | 255 characters | Cut at write time |
| `host` per month in parts | top 50 + `''` | Rest summed under `''` |
| Backup stats section | 200,000 rows per table | Refused whole (a damaged file). Under it, everything is imported and the rollup applies the 20,000 cap |
| `stats_meta.baseline` | Only items the engine lists now | As today |

Rough size: a heavy year is about 5,000 rows at about 300 bytes, which is 1.5 MB, plus about 300 part rows per folded month at 40 bytes, which is 150 KB a year. Daily rows are about 365 a year at 80 bytes. The Stats screen reads the rows of the visible range only (`WHERE finished_at BETWEEN`), not every row as `app/stats.tsx:64` does today.

## Screen structure

From top to bottom, as in the mockup:

1. **App bar:** Back, the title "Stats", and the share icon (only while the year ticket is offered).
2. **Range tabs:** **Week**, **Month**, **Year**, **All** (`SegmentedControl`, 4 options).
3. **Range nav:** previous, title, next. On All, both arrows are hidden and the title reads "All time".
4. **Section bar:** chips **Overview**, **Cargo**, **Saved**, **Speed**, **Blocker**, **Records**. It scrolls sideways and sticks under the app bar while the page scrolls. Only the open section is drawn. Switching sections keeps the range, and switching ranges keeps the section. The screen opens on Week and Overview. Neither is remembered after the screen closes. When the page is scrolled past the bar's place, picking a section scrolls back to the top of the section.
5. **Sections:**

| Section | Cards |
|---|---|
| Overview | Hero (big total, caption, vs line, Pixel city, readout), then 4 tiles: Finished → Saved, Time spent → Speed, Top source → Cargo, Blocked → Blocker |
| Cargo | Cargo by source (Size / Count), Top stations (Count / Size) |
| Saved | What you saved (4 tiles), Records, Quality and format |
| Speed | Speed corner (fastest, average by source), Boost, Busiest day and hour (heatmap), speed histogram |
| Blocker | Ad blocker |
| Records | Streaks and milestones (all time), Year in review, Nerd details (Departure board) |

6. **Footer:** "Stats stay on this phone." and the **Privacy** link.

**Cards that go away and where their numbers went:**

- Average speed moves to the Speed corner.
- Downloads usually finish becomes the heatmap card's sub line.
- Mobile data moves to the board, Platform 2.
- You shared moves to the board, Platform 1.
- Longest streak becomes the streak card, now on: delete `SHOW_STREAK_CARD`.
- What you download (search categories) is dropped. The mockup has no place for it.

**Stats off** (`keepStats` false): the range tabs and section bar are shown but inert, and the hero says "Stats are off" with **Turn on stats**, as today (`app/stats.tsx:302-306`).

**Remove animations.** There is no in-app setting. Everything follows Android's **Remove animations** through `useMotion().disabled`. When it is on:

- numbers show their final value with no count-up;
- the city's buildings appear at once and the train is placed, not driven;
- sections switch with no slide;
- the board's flaps show their final characters with no shuffle;
- range changes swap with no cross-fade (as today, `app/stats.tsx:123`);
- sheets open without their slide (as the `Sheet` component already does).

The `live` cue on the city (a download is running) stays as a static mark. No pulsing dot.

**Touch and access:**

- Every chip, tab, tile, legend row and arrow is at least 44 dp.
- The city, heatmap, histogram and wagons are each one accessible element with a value text, and they also answer taps and drags.
- The legend rows are buttons.
- Every number has an accessibility label that is the formatted text.

## Every number on every card

Notation:

- `R` is the rows of the range from `slice(range)`: detail rows plus folded parts.
- `Dd` is the `stats_daily` rows inside the range, with the live counts merged in (`mergeLive`).
- A "timed" row passes the speed rule (`activeSecs >= 3 && sessionBytes > 0`, `insights.ts:120`).
- Sizes use `fmtSize` (binary units) and speeds use `fmtSpeed`.
- "—" means unknown. An empty card shows its empty line instead of zeros.

**On the All tab:** `Dd` is every daily row, and `R` is every row plus every folded month. For daily figures in months before the first daily row, the folded `stats_monthly` is the source. That only happens for data from before 0.26.

### Overview

| Number | Formula | Source | No data |
|---|---|---|---|
| Big total | `Σ Dd.downloaded` | daily | The section shows the empty state (`app/stats.tsx:202-206` wording, plus the All wording "Nothing downloaded yet") |
| Caption | Week "downloaded this week so far" / "downloaded this week" (a closed week shows its dates in the title). Month "downloaded in November so far". Year "downloaded in 2026 so far". All "downloaded with Maglev" | — | — |
| vs line | Week: as today (`vsLastWeek`). Month and Year: the same rule against the previous month or year. While the range is open it compares the same number of days and says "so far": "4.6 GB less than October so far". Closed: "4.6 GB less than October". All: "Since 2 Dec 2024", the first stats day | daily | Hidden when the previous range has 0 bytes |
| City buildings | Week and Month: one per day. Year: one per week (as today). All: one per month from the first stats month. Over 60 months it groups by quarter | daily (+ `stats_monthly` before the first daily row) | Today's empty city |
| Lit windows | Finished count of the bucket, one window each, up to the windows that fit | daily `finished` | — |
| Busiest mark | Bucket with the most bytes | daily | none |
| Readout | `label · so far · busiest <noun>`, then `bucketReadout` (`format.ts:138`). The noun is day, week or month | daily | "Nothing downloaded" |
| Moon | Drawn when `peakHour` is from 21 to 4 (the same night rule as the ticket's "night train") and `hourReady` | rows (`wkhr`) | No moon |
| Wagons | `min(6, finished)` | daily | Bare engine |
| Tile **Finished** | `Σ Dd.finished`; sub "`Σ Dd.failed` failed" when > 0, else "none failed"; crates as today (`crateUnit`) | daily | "0" and no sub |
| Tile **Time spent** | `activeSecsIn` (`insights.ts:455`), with the hourglass against `mostInOneRange` | daily + rows | "0 min" |
| Tile **Top source** | The `via` with the most session bytes in `R`; sub "`pct`% of finished bytes", using `largestRemainder` over the known vias. Cargo counts finished downloads only, while the hero counts every byte moved, so this tile says "finished" | rows | "—" and "Not enough yet" |
| Tile **Blocked** | `Σ Dd.blocked` (plus `Σ Dd.cookies_hidden` once Q1 gives it a source); sub "ads and trackers" | daily | "0" and sub "Counting from today" before `blocked_since` |

### Cargo

| Number | Formula | Source | No data |
|---|---|---|---|
| Wagons and legend, Size | Per via: `Σ sessionBytes` of finished downloads. `pct` by `largestRemainder` over the vias shown, adding to 100. The header reads "of finished bytes", because it won't equal the hero total, which counts every byte moved | rows, parts `via` | Card: "Nothing finished in this range" |
| Wagons and legend, Count | Per via: count of rows | same | same |
| Unknown row | Rows with `via` NULL, as "Unknown (before the update)". Shown on the All tab only; on other tabs those rows are left out of the percentages and the card adds "Some older downloads aren't counted here" | rows | — |
| "Biggest share" / "Selected" | The top via, or the tapped one | — | — |
| Top stations | Top 7 `host` by count (or by bytes), excluding NULL. Debrid service names carry the "debrid service" tag, and the first row says "main station" | rows, parts `host` | "No sites yet. Torrents have no site." |

### Saved

| Number | Formula | Source | No data |
|---|---|---|---|
| Video | `Σ duration_secs` where `media='video'`, shown "N h M min", sub "of watching saved" | rows, parts `media` secs | "—", sub "Video sites only" |
| Songs | Count of `media='audio'`; sub "in N albums or playlists", N = distinct `batch` among audio rows (parts `albums`); no sub when N = 0 | rows | "0" |
| Photos | Count of `media='photo'`; sub "pictures and posts" | rows | "0" |
| Other files | Count of `media='file'`; sub "apps, archives, documents" | rows | "0" |
| Records: Biggest | Max `size`; line "via · date" (`format.ts` `sourceLabel` gets the new vias) | rows, best `biggest` | Row hidden |
| Records: Longest video | Max `duration_secs` where `media='video'`; "host · date" | rows, best `longestVideo` | Row hidden |
| Records: Longest wait | Max `finished_at - added_at` (`added_at > 0`); "via · date" | rows, best `longestWait` | Row hidden |
| Quality line | "Mostly **X**." where X is the top video format bucket. "You picked 4K N times." only when N > 0 | rows, parts `format` | Card: "No video or audio from sites yet" |
| Video meters | Buckets: 4K (`h >= 2160`), 1440p, 1080p, 720p, 480p or less (`h <= 480`; heights in between round down to the nearest bucket). Percent of video rows with a format; 20 cells each; the top bucket is lime | rows | Group hidden |
| Audio meters | MP3, Opus, M4A, Original | rows | Group hidden |
| Photo meters | JPEG, PNG, WebP, GIF | rows | Group hidden |

### Speed

| Number | Formula | Source | No data |
|---|---|---|---|
| Fastest download | Max `sessionBytes/activeSecs` over timed rows; "via · date"; speedometer against 60 MB/s | rows, best `fastest` | "—" |
| Average by source | Per via: `Σ sessionBytes / Σ activeSecs` over timed rows (`viat.bytes / via.secs` for folded months). A via needs at least 3 timed rows | rows, parts `viat`, `via` | Row hidden |
| Debrid line | "Debrid ran N× faster than your torrents." when both averages exist | — | Hidden |
| Boost card | Downloads with `boost_mobile_bytes > 0`. The bar shows Wi-Fi vs mobile of those rows' `sessionBytes` (parts: `boost.secs`), with mobile = `Σ boost_mobile_bytes` (parts: `boost.bytes`) | rows, parts `boost` | **Card hidden** while no row has Boost bytes. That is every phone until Boost ships |
| Boost sub line | See [Open questions](#open-questions) Q2 | — | — |
| Busiest day and hour | The weekday×hour cell with the most finishes in `R` | rows, parts `wkhr` | Card: "Not enough downloads yet" until 5 finishes (`hourReady`) |
| "Downloads usually finish around HH:00" | `peakHour` (`finishHours`) | rows | Hidden below 5 finishes |
| Heatmap cells | Finishes per cell; 4 shades by `min(3, 1+floor(v/max*3))`. Rows run Monday to Sunday as in the mockup. `wkhr` keys use Sunday = 0 (`time.ts:22`), and the card reorders | rows, parts `wkhr` | All blank |
| Histogram | Timed rows by MB/s: `<1`, `1–2`, `2–5`, `5–10`, `10–20`, `20–50`, `50+` (buckets 0 to 6; MB = 1024²) | rows, parts `speed` | Card hidden |
| Histogram sentence | "Most ran at A to B MB/s." for the tallest bucket | — | — |

The mockup's bucket ranges are the source.

### Blocker

| Number | Formula | Source | No data |
|---|---|---|---|
| Big number | `Σ Dd.blocked` (+ `Σ Dd.cookies_hidden` once it has a source); sub "ads and trackers" until cookie notices are counted, then "ads, trackers and cookie notices" | daily | Empty state (see Copy) |
| Ads / Trackers rows | Shown only once `blocked_trackers` has a source (Q1). Then Ads = `Σ blocked − Σ blocked_trackers` and Trackers = `Σ blocked_trackers`. Until then one row, **Ads and trackers** = `Σ blocked` | daily | — |
| Cookie notices row | Shown only once `cookies_hidden` has a source (Q1) | daily | — |
| Data not loaded | "about" `fmtSize((Σ blocked) × 24 KB)`, chip **Estimate** | daily | "about 0 KB" |
| Time not waited | "about" `fmtDuration((Σ blocked) × 0.3 s)`, chip **Estimate** | daily | "about 0 min" |
| Since | When the range starts before `blocked_since`, the card adds "Counting since 3 Dec 2026" | meta | — |

Cookie notices are left out of both estimates, because hiding one saves no request. The "How the estimates work" text says so.

Until Q1 is answered the card draws the approved layout with one bar instead of three. No row ever shows a number that has no source.

### Records

**Streak:**

- "Days in a row": `computeStreak` (`insights.ts:136`) current, over all daily rows with `finished > 0`. The fire stage comes from `fireStage`.
- "Longest: N days, D1–D2": `longestStreakIn` over all time.
- The strip shows the last 28 days with a finish.
- With no data the card reads "Finish a download to start a streak", with the ember.

**Milestones.** The rules live in one pure helper, `checkMilestones(slice, stamped)` in a new `utils/stats/milestones.ts`, built in U1b. It runs:

- inside `commitPlan` when a finish lands;
- once after the migration;
- once after a restore.

It stamps every milestone the data reaches for the first time. The date is the day it was reached in the data where that is knowable (the running daily sums for `gb100` and `dl1000`, the row's finish for `first4k` and `firstDebrid`). Otherwise it is the day of the check.

`night50` counts finishes from rows plus `wkhr` parts. Months folded before this update have no parts, so it can be reached late. That is accepted. They are shown in this order:

| Key | Ticket | Reached when |
|---|---|---|
| `gb100` | "100 GB" / "First 100 GB" | Running `Σ daily.downloaded` reaches 100 GB |
| `dl1000` | "1,000" / "1,000 downloads" | Running `Σ daily.finished` reaches 1,000 |
| `first4k` | "4K" / "First 4K video" | First row with `format` at or above `2160p` |
| (streak) | "N days" / "Longest streak" | Not stored. Worked out from the daily rows (`longestStreakIn` over all time), with its dates. Shown once it is 2 days or more. It carries no **New** chip |
| `firstDebrid` | "Debrid" / "First debrid download" | First row with `via='debrid'` |
| `night50` | "Night train" / "50 downloads after midnight" | 50 finishes between 00:00 and 04:59 local |
| `tb1` | "1 TB" | Locked with "X of 1,024 GB" until reached |
| `dl5000` | "5,000" | Locked with "X of 5,000" until reached |

- **New** shows until the Records section has been drawn with that milestone. Then `seen` becomes 1.
- Locked tickets show "Not yet". No burst, no pop-up, no notification.
- Without data, only the two locked tickets show, with progress 0.

**Year in review.** See [Year ticket](#year-ticket).

**Departure board** (raw numbers for the range):

| Row | Formula |
|---|---|
| Torrents: Downloaded | `Σ Dd.torrent_downloaded` (counts from the update) |
| Torrents: Uploaded | `Σ Dd.uploaded` (only torrents upload) |
| Torrents: Share ratio | uploaded / downloaded, both from the day rows, 2 decimals; "—" when downloaded is 0 or the range starts before the update |
| Network: Over Wi-Fi | `Σ Dd.wifi` |
| Network: Over mobile data | `Σ Dd.mobile` |
| Network: Boost mobile bytes | `Σ boost_mobile_bytes` (row hidden while 0 everywhere) |
| Network: Through debrid | `Σ sessionBytes` where `via='debrid'` |
| Reliability: Finished first try | rows with `retries = 0` (folded: `finished − retried`) |
| Reliability: Retried | rows with `retries > 0` |
| Reliability: Failed | `Σ Dd.failed` |
| Reliability: Cancelled | `Σ Dd.cancelled` |
| Time: Downloading | `activeSecsIn` |
| Time: Average wait to finish | `Σ (finished_at − added_at) / count` over rows with `added_at > 0` (folded: `wait`) |
| Time: Records kept | Count of detail rows in the range (folded months count 0) |

The mockup's "Data: New/Have" column was a review aid. It is not built.

## Year ticket

**When:**

- From 1 December to 31 January, local date.
- In December it is this year's ticket. In January it is last year's.
- It is offered only when that year has at least 1 finish.
- Outside that window the card shows the teaser "Your 2027 ticket arrives on 1 December" and "It stays here until 31 January".
- The share icon in the app bar shows only while the ticket is offered.

**What is on the image** (each line can be turned off; the choices are remembered in kv `maglev.stats.ticket.v1`, all on by default):

| Option | Line | Source |
|---|---|---|
| Total, downloads, hours and songs | big size (`Σ daily.downloaded` of the year); "N downloads · H h of video · S songs" (a part reading 0 is left out); the stub's "No. N" is the same N downloads (`Σ daily.finished` of the year) and is hidden with this option | year slice |
| Top 3 sites | "Top stations: a, b, c": the top 3 by count among hosts that are names (not IP addresses), and debrid service names | year slice `host` |
| Usual hour | "Usually departs: 22:00", plus ", a night train" when the hour is from 21 to 4 | `peakHour` |
| Longest streak | "Longest run: N days in a row" within that year | `longestStreakIn` |
| Favourite quality | "Favourite quality: 1080p · MP3" (top video bucket · top audio format) | year slice |
| Ads blocked | "Ads blocked: N" | year daily |

Always on the image:

- the band "MAGLEV · 2026";
- "Admit one · 1 Jan to 5 Dec" (today's date in December, "to 31 Dec" in January);
- the Maglev mark;
- the year;
- the barcode.

**Privacy rules** (must):

- No file names, titles, page addresses, search words, account names, device names or exact times besides the usual hour.
- Hosts appear only when **Top 3 sites** is on.
- The barcode is decoration seeded by the year only. It encodes nothing.
- The image is drawn on the phone. Nothing is sent anywhere until the person picks a target in Android's share sheet.
- The PNG has no metadata. It is written to the app's cache folder as `maglev-<year>-ticket.png` and shared through the existing FileProvider path (`FileActions.shareLocalFile`, `FileActions.kt:107`). It is deleted on the next app start.

**Rendering:** draw the ticket view off screen at 1080 px wide in the dark theme and capture it. The capture library is a choice for the build unit (see [Build units](#build-units), U9). The repo has none today.

## Copy

All new strings go in a new `statsCopy` group in `constants/copy.ts`, headed `// ---- stats (Stats screen) ----` and placed after `backupCopy` (`:734`). Strings now inline in `app/stats.tsx` move there too. Voice rules (`copy.ts:1-36`): sentence case, no "!" or "Please".

Empty states and notices must live in the linted groups, not in `statsCopy`:

- Empty states go in the `empty` group as `{ title, body }`: the title has at most 5 words and no period, the body at most 16 words and ends with a period.
- Notices go in `notices`: at most 12 words, ending with a period.

U7 also adds `statsCopy` to `scripts/test-copy-voice.js` (`:66-75`), so its plain strings get the glossary and banned-word checks.

The format names (MP3, Opus, M4A, Original, JPEG, PNG, WebP, GIF) are in the approved mockup. MP3, Opus, M4A and Original already show in the app's format sheet (`constants/copy.ts:1630`), so they are not new codec names.

```ts
export const statsCopy = {
  title: 'Stats',
  ranges: { week: 'Week', month: 'Month', year: 'Year', all: 'All' },
  allTitle: 'All time',
  sections: { overview: 'Overview', cargo: 'Cargo', saved: 'Saved', speed: 'Speed', blocker: 'Blocker', records: 'Records' },
  sectionBarLabel: 'Stats sections',
  hero: {
    week: 'downloaded this week', weekOpen: 'downloaded this week so far',
    month: (m: string) => `downloaded in ${m}`, monthOpen: (m: string) => `downloaded in ${m} so far`,
    year: (y: string) => `downloaded in ${y}`, yearOpen: (y: string) => `downloaded in ${y} so far`,
    all: 'downloaded with Maglev',
    vs: (size: string, more: boolean, what: string, soFar: boolean) => `${size} ${more ? 'more' : 'less'} than ${what}${soFar ? ' so far' : ''}`,
    same: (what: string) => `Same as ${what}`,
    since: (d: string) => `Since ${d}`,
  },
  tiles: {
    finished: 'Finished', failed: (n: string) => `${n} failed`, noneFailed: 'none failed',
    time: 'Time spent', timeSub: 'while downloading',
    topSource: 'Top source', ofBytes: (p: number) => `${p}% of finished bytes`, notEnough: 'Not enough yet',
    blocked: 'Blocked', blockedSub: 'ads and trackers', countingFromToday: 'Counting from today',
  },
  vias: { torrent: 'Torrents', video: 'Video sites', link: 'File links', browser: 'Browser', debrid: 'Debrid', share: 'Shared to Maglev', unknown: 'Unknown (before the update)' },
  viaShort: { torrent: 'torrent', video: 'video site', link: 'file link', browser: 'browser', debrid: 'debrid', share: 'shared' },
  cargo: {
    title: 'Cargo by source', size: 'Size', count: 'Count', measureLabel: 'Measure sources by',
    biggest: 'Biggest share', selected: 'Selected', ofDownloads: 'of all downloads',
    items: (n: string) => `${n} items`,
    olderLeftOut: "Some older downloads aren't counted here",
    ofFinishedBytes: 'of finished bytes',
  },
  sites: {
    title: 'Top stations', rankLabel: 'Rank sites by', lead: 'Where your cargo was loaded. Torrents have no site and are left out.',
    debridTag: 'debrid service', mainTag: 'main station',
  },
  saved: {
    title: 'What you saved',
    video: 'Video', videoSub: 'of watching saved', videoOnly: 'Video sites only',
    songs: 'Songs', albums: (n: string) => `in ${n} albums or playlists`,
    photos: 'Photos', photosSub: 'pictures and posts',
    files: 'Other files', filesSub: 'apps, archives, documents',
    records: 'Records', noNames: 'No names shown',
    biggest: 'Biggest', longestVideo: 'Longest video', longestWait: 'Longest wait',
  },
  quality: {
    title: 'Quality and format',
    mostly: (q: string) => `Mostly ${q}.`, picked4k: (n: string) => ` You picked 4K ${n} times.`,
    video: 'Video', audio: 'Audio only', photo: 'Photos',
    videos: 'videos', tracks: 'tracks', photosUnit: 'photos',
    lowest: '480p or less', original: 'Original',
    favouriteNote: 'Lime squares are your favourite in each group.',
  },
  speed: {
    title: 'Speed corner', scope: 'for the nerds',
    fastest: 'Fastest download', bySource: 'Average speed by source',
    debridFaster: (x: string) => `Debrid ran ${x}× faster than your torrents.`,
    boost: 'Boost', boosted: 'downloads boosted', boostOf: 'Of the bytes in boosted downloads.',
    wifi: 'Wi-Fi', mobile: 'Mobile',
    busiest: 'Busiest day and hour', usually: (h: string) => `Downloads usually finish around ${h}`,
    heatHint: 'Tap or drag across the squares to read them.', heatLabel: 'Downloads finished by weekday and hour',
    heatRead: (d: string, from: string, to: string, n: string, busiest: boolean) => `${d} ${from}–${to} · ${n} finished${busiest ? ' · busiest' : ''}`,
    histTitle: 'How fast your downloads ran, in MB/s',
    histMost: (a: string, b: string) => `Most ran at ${a} to ${b} MB/s. Tap a bar to read it.`,
    histRead: (k: string, n: string) => `${k} MB/s · ${n} downloads`,
  },
  blocker: {
    title: 'Ad blocker', lead: 'Blocked in the browser', sub: 'ads, trackers and cookie notices',
    ads: 'Ads', trackers: 'Trackers', cookies: 'Cookie notices', adsAndTrackers: 'Ads and trackers',
    dataSaved: 'Data not loaded', timeSaved: 'Time not waited', estimate: 'Estimate', about: 'about',
    howTitle: 'How the estimates work',
    how: 'Each blocked request counts as about 24 KB and 0.3 seconds, the average for ad and tracker requests. Hidden cookie notices are not counted. Real numbers vary a lot per site, so these are rounded and always say "about".',
    since: (d: string) => `Counting since ${d}`,
  },
  streak: {
    title: 'Streaks and milestones', scope: 'all time',
    inARow: 'Days in a row', longest: (n: string, span: string) => `Longest: ${n}, ${span}`,
    stripLabel: 'Last 28 days, a filled square is a day something finished',
    today: 'Today',
    quiet: 'A new ticket is stamped quietly here. No bursts, no pop-ups.',
    notYet: 'Not yet', fresh: 'New', ticketsLabel: 'Milestone tickets',
    milestones: {
      gb100: 'First 100 GB', dl1000: '1,000 downloads', first4k: 'First 4K video', streak: 'Longest streak',
      firstDebrid: 'First debrid download', night50: '50 downloads after midnight',
      tb1: (gb: string) => `${gb} of 1,024 GB`, dl5000: (n: string) => `${n} of 5,000`,
    },
  },
  year: {
    title: 'Year in review',
    teaser: (y: string) => `Your ${y} ticket arrives on 1 December`, teaserSub: 'It stays here until 31 January.',
    here: (y: string) => `Your ${y} ticket is here until 31 January. Pick what it shows, then share it.`,
    shareTicket: 'Share ticket', shareLabel: 'Share year ticket', nothing: 'Nothing to put on a ticket yet',
    sheetTitle: (y: string) => `Your ${y} ticket`,
    sheetLead: 'Made on this phone. Nothing leaves it until you share the image.',
    show: 'Show on the ticket',
    options: { total: 'Total, downloads, hours and songs', sites: 'Top 3 sites', hour: 'Usual hour', streak: 'Longest streak', quality: 'Favourite quality', ads: 'Ads blocked' },
    privacy: 'Counts and site names only. Never titles, file names, page addresses or search words.',
    shareImage: 'Share image', close: 'Close',
    admit: (from: string, to: string) => `Admit one · ${from} to ${to}`,
    rows: { sites: 'Top stations', hour: 'Usually departs', nightTrain: ', a night train', streak: 'Longest run', streakValue: (n: string) => `${n} days in a row`, quality: 'Favourite quality', ads: 'Ads blocked' },
    stub: { year: 'Year', no: (n: string) => `No. ${n}` },
  },
  board: {
    title: 'Nerd details', button: 'Departure board', sub: 'Raw numbers for this range',
    head: { platform: 'Platform', number: 'Number' },
    p1: 'Platform 1 · Torrents', p2: 'Platform 2 · Network', p3: 'Platform 3 · Reliability', p4: 'Platform 4 · Time',
    downloaded: 'Downloaded', uploaded: 'Uploaded', ratio: 'Share ratio',
    wifi: 'Over Wi-Fi', mobile: 'Over mobile data', boost: 'Boost mobile bytes', debrid: 'Through debrid',
    firstTry: 'Finished first try', retried: 'Retried', failed: 'Failed', cancelled: 'Cancelled',
    downloading: 'Downloading', avgWait: 'Average wait to finish', kept: 'Records kept',
  },
  footer: 'Stats stay on this phone.', privacyLink: 'Privacy',
  privacy: {
    title: 'What Stats keeps',
    rows: { title: 'One row per finished download', keep: '1 year', what: 'Size, time, Wi-Fi and mobile bytes, retries, kind, file name, source, site name (host only), format, length.' },
    days: { title: 'Daily totals', keep: 'Until you forget them', what: 'Bytes, finished, failed, time spent, ads and trackers blocked (overall only).' },
    months: { title: 'Monthly totals', keep: 'Until you forget them', what: 'Rows older than 1 year are folded in here.' },
    names: 'File names stay on this phone. They never go on the shared ticket.',
    never: 'Never kept: page addresses, page titles, search words.',
    backup: 'Stats, new data included, go in a backup when you tick them.',
    forget: 'Forget history', close: 'Close',
  },
  forget: {
    title: 'Forget Stats history?',
    body: "This removes every recorded download, day and month. Your downloaded files stay. This can't be undone.",
    confirm: 'Forget history', cancel: 'Cancel',
  },
  off: { title: 'Stats are off', body: "Maglev isn't keeping stats right now.", turnOn: 'Turn on stats', card: 'Turn on stats to see your downloads here. Nothing is recorded while they are off.' },
  failedRead: { title: "Stats couldn't be read", body: 'Try again later.' },
} as const;

// In the existing `empty` group:
statsCargo: { title: 'Nothing finished here', body: 'Finished downloads in this range show up here, by where they came from.' },
statsSites: { title: 'No sites yet', body: 'Downloads from video sites, links and the browser show their site here. Torrents have none.' },
statsQuality: { title: 'No site downloads yet', body: 'Pick a quality when you download from a video site and it shows up here.' },
statsSpeed: { title: 'Not enough downloads yet', body: 'After 5 finished downloads, your busiest day and hour show up here.' },
statsBlocker: { title: 'Nothing blocked yet', body: 'Open a page in the browser and blocked ads and trackers show up here.' },
statsStreak: { title: 'No streak yet', body: 'Finish a download today to start one.' },
statsAll: { title: 'Nothing downloaded yet', body: 'Download something and your first building appears here.' },

// In the existing `notices` group:
statsForgotten: 'Stats history forgotten.',
statsForgetFailed: "Stats history couldn't be forgotten. Try again.",
statsTicketFailed: "The ticket couldn't be shared. Try again.",
```

"Mostly 1080p." puts the bucket name in bold. `copy.ts` holds the text, and the component adds the bold.

**settingsIndex** (`utils/settingsIndex.ts`, next to `stats-open` `:2862`):

- `stats-forget`: title "Forget Stats history", route `/stats?sheet=privacy`, keywords `forget stats`, `delete stats`, `clear stats`, `stats history`, `privacy`.
- `stats-year-ticket`: title "Year ticket", route `/stats?section=records`, keywords `year in review`, `wrapped`, `ticket`, `share stats`.

`app/stats.tsx` reads `sheet` and `section` from the route params.

## Is a model worth it

Yes, for the persistence part only. The rollup, the finish write, restore and Forget history all write the same database. The recorder plans in memory before it writes, and Android can close Maglev in the middle of any of it. Three bugs in today's code and one race in this spec's first draft show up in a few steps. That is the case the house rule names.

The model is [specs/stats-rollup/](../../specs/stats-rollup/README.md). The chosen design (`Queued.cfg`) passes in 2,022 states. Each rejected design breaks the rule it should:

| Config | What it tries | Breaks |
|---|---|---|
| `Shared.cfg` | Today's shared connection and kv baseline | `NoneLost` in 10 steps |
| `ImportById.cfg` | Today's restore rule | `NeverTwice` in 9 steps |
| `SplitFinish.cfg` | Today's finish write | `DailyMatches` in 4 steps |
| `StaleForget.cfg` | A Forget that leaves the recorder's plan | `ForgetHolds` in 4 steps |

Run it:

```bash
node scripts/check-models.js specs/stats-rollup
```

The screen, the sections and the year ticket have no concurrency or process-death questions. They get no model.

**Model and code must match, one step for one lock:**

| Model step | Code |
|---|---|
| `RecorderPlans` | `planWrites`, with the plan held in `latest` and tagged with `gen` |
| `RecordFinish` | One `commitPlan` transaction |
| `FoldBegin`/`FoldCommit` | One month's transaction |
| `Export` | One read transaction |
| `Import` | One transaction |
| `Forget` | On the recorder's queue, then one transaction |

All of them go through `serial`. A PR that splits any of them must update the model and rerun TLC on this folder.

The baseline's move from kv into the database is not modelled. It is a copy and then a delete, and running it twice is harmless (see Data model).

## Build units

Each unit is one PR into `dev`, aimed at under 600 changed lines.

Tests are end to end only: no new test files. Units that change pure math must extend the existing scripts:

- `scripts/test-stats.js` (store, recorder, rollup, backup);
- `scripts/test-stats-screen.js` (`slice` and card formulas);
- `scripts/test-stats-delight.js` (milestones, vs lines);
- `scripts/test-copy-voice.js` (copy).

Acceptance is those scripts plus the phone checks below.

To avoid parallel edits of `recorder.ts`, U1a adds every recorder hook once. Those are `deriveStats(item, origin)` in a new `utils/stats/derive.ts` and `takeBlocked()` in a new `utils/stats/blocker.ts`, both as stubs that return unknown and 0. U3 and U4 then fill their own files and never touch `recorder.ts`.

| Unit | What | Files | Depends on | Parallel with |
|---|---|---|---|---|
| **U1a Store core** | Schema v3 and `migrate` in transactions; WAL and busy timeout; `tx` and `serial`; `stats_meta` with the baseline moved from kv; `commitPlan` with `gen`; `setBaseline`; the `derive.ts` and `blocker.ts` stubs and hooks; `media.ts` and its backfill | `utils/stats/schema.ts`, `db.ts`, `store.ts`, `recorder.ts`, `index.ts`, new `media.ts`, `derive.ts`, `blocker.ts` | — | U2, U8 |
| **U1b Rollup, Forget, milestones** | Month-aligned 12-month `foldOld` with parts and best; the 20,000 cap; `last_fold`; foreground trigger; `recorder.forget` and `store.forget`; `milestones.ts` and its runs | `utils/stats/store.ts`, `recorder.ts`, `index.ts`, new `milestones.ts`, `app/_layout.tsx` (foreground hook) | U1a | U2, U3, U4, U8 |
| **U2 Engine field** | `stats` on download and torrent add options, persisted in Rust and echoed on both snapshots; debrid `start_child` sets `via` and `site`; every Kotlin add tagged (video options, audio, streams, Quick card file and torrent, playlist `batch`); `view` id on the blocked-count event | `MaglevEngine.types.ts`, `MaglevBrowser.tsx`, `native/maglev-core/src/http_dl/*`, torrent record, `debrid/host.rs`, `VideoSiteInfo.kt`, `VideoStreams.kt`, `QuickShareAdd.kt`, `PlaylistQueue.kt`, `MaglevBrowserView.kt` (+ a Rust test for the round trip) | — | U1a, U1b, U8 |
| **U3 Capture in JS** | `statsTag` on every JS add path; `siteHost` with its filters; `deriveStats` with the precedence and fallback; `from=share` and `private=1` params | `app/add-download.tsx`, `app/download-options.tsx`, `utils/videoSiteStream.ts`, `components/browser/FoundDownload.tsx`, `startFound.ts`, `StreamSheet.tsx`, `app/browser.tsx` (`:987,1453`), `app/+native-intent.tsx`, `app/add-torrent.tsx`, new `utils/stats/site.ts`, `tag.ts`, `derive.ts` | U1a, U2 | U1b, U4, U5 |
| **U4 Blocker counter** | `noteBlockedTotal` with view ids and the private and off gates; `blocked_since`. Trackers and cookie notices only per Q1 | `app/browser.tsx` (`:795`), `utils/stats/blocker.ts` | U1a, U2 | U1b, U3, U5 |
| **U5 Backup v2** | Section v2 export as one read transaction; parse v1 and v2; sanity cap; merge rules; milestone check and rollup after restore; backup note copy | `utils/stats/backup.ts`, `store.ts` (`exportSection`, `importSection`), `utils/backup/io.ts`, `constants/copy.ts:739` | U1b | U3, U4, U6 |
| **U6 Slice and math** | `slice(range)` over rows and parts in one read transaction; All range; vs month and year; every formula in [Every number](#every-number-on-every-card); ranged reads | new `utils/stats/slice.ts`, `insights.ts`, `delight.ts`, `format.ts` | U1b | U3, U4, U5 |
| **U7 Screen** | All tab, section bar, the six sections, Privacy and Forget sheets, reduce motion, `statsCopy` and the empty and notice entries, settingsIndex entries, route params; delete `SHOW_STREAK_CARD` and the dropped cards | `app/stats.tsx`, `components/stats/*` (one file per section: `OverviewSection.tsx`, `CargoSection.tsx`, `SavedSection.tsx`, `SpeedSection.tsx`, `BlockerSection.tsx`, `RecordsSection.tsx`), `constants/copy.ts`, `utils/settingsIndex.ts`, `scripts/test-copy-voice.js` | U6, U8 | — |
| **U8 Pictures** | New pixel pictures: speedometer, wagons, route line, flap board, ticket stub, milestone tickets, heatmap and histogram, drawn as in the mockup with the existing `pixels.tsx` grid | `components/stats/pictures.tsx`, new `components/stats/charts.tsx` | — | U1a, U1b, U2 |
| **U9 Year ticket** | Ticket view, options sheet, capture to PNG, share, cache cleanup on start, the December and January window | new `components/stats/YearTicket.tsx`, `app/stats.tsx`, the capture path | U7 | — |

**Order:**

1. U1a, U2 and U8 in parallel.
2. Then U1b, U3 and U4 in parallel.
3. Then U5 and U6 in parallel.
4. Then U7.
5. Then U9.

The screen can ship before U3 and U4 have produced data: their cards show their empty states until data arrives. **No unit may reach a release without U1a and U1b in the same release.**

**U9 capture choice:** react-native-view-shot (`captureRef`) is a new native dependency. A small native method avoids one: `View.drawToBitmap` in `MaglevEngineModule.kt`, then `FileActions.shareLocalFile`. The worker researches both, as the house rules ask, and picks one in the PR. Neither costs money.

## Phone checks

Every check runs on a PR build (`com.maglev.pr`), Android 16.

**U1a and U1b:**

1. Install over a build that has stats. Open Stats, and every old number is the same.
2. Force-stop Maglev during a download's last seconds, then reopen. It is counted once.
3. Force-stop Maglev right after first opening the new build, then reopen. Nothing counts twice. That covers the baseline move.
4. Set the phone's date 14 months ahead, open Stats, set it back. The old year's total is unchanged. Restart and nothing changes.
5. Start a download, tap Forget history while it runs, and let it finish. Only that download shows, and nothing from before comes back after a restart.
6. Open Stats while a download is running and switch ranges for a minute. You never see "Stats couldn't be read".
7. On the last day of a month, finish a download at 23:50, then one after midnight. They land in different months on the Month tab.

**U2 and U3:** finish one of each and open Cargo on Week:

- a search torrent;
- a magnet shared from another app, once through the Quick card and once through the Add screen;
- a pasted file link;
- a link shared from another app;
- a YouTube video at 1080p;
- an MP3 from the format sheet;
- a 3-entry playlist;
- a browser page download;
- a browser download in private browsing;
- a YouTube video opened from the browser in private browsing;
- a Quick card video;
- a Quick card audio;
- a debrid file;
- a file from a LAN address.

Each shows under the right source:

- both shared magnets under Shared to Maglev;
- YouTube as `youtube.com`;
- the debrid file as the service name;
- the two private ones with no site;
- the LAN file with no site.

Saved shows the songs "in 1 albums or playlists" for the playlist, and the Quick card audio has a length. Quality shows 1080p and MP3.

**U4:**

- Browse a news site for a minute and wait 60 s. Blocker shows a count.
- Turn on private browsing, browse, turn it off, browse again. Only the blocks after it was turned off count.
- Close and reopen a tab and browse. The count keeps going up and never jumps.
- Turn Stats off and browse. The count does not move.

**U5:**

- Export with stats, then Forget history, then restore. The numbers come back the same.
- Restore the same file again. Nothing doubles.
- Restore a backup made by the previous release (v1). It works.
- Restore while a download is finishing. Nothing doubles and nothing is lost.

**U6:** the extended scripts pass. On the phone, the Week total matches the transfer list for a fresh week of 3 downloads.

**U7:**

- All six sections draw on Week, Month, Year and All.
- Switching sections keeps the range.
- Turn on Android's Remove animations: no count-up, no train drive, no slide.
- TalkBack reads the city value and every legend row.
- Forget history empties the screen and the files stay.
- Search Settings for "forget stats" and it opens the sheet.
- The Blocker card shows one bar while Q1 is open.

**U9:**

- Set the date to 5 December and the ticket shows "1 Jan to 5 Dec". Untick Top 3 sites and the image has no sites. Share it to a messaging app; the image matches the preview.
- On 1 February the teaser shows.
- After a restart the cached PNG is gone.

## Open questions

Only things the owner must answer. The UI and the 11 decisions are settled.

1. **Ads vs trackers vs cookie notices.** The block engine merges every list into one, so a block can't tell which list matched (`native/maglev-core/src/filters/mod.rs:136-145`). Cosmetic hides, cookie notices included, are not counted at all (`CosmeticBridge.kt`). The approved card shows three rows.

   **Proposed:** the first release draws one bar, "Ads and trackers", with the real total. The Trackers and Cookie notices rows are added once the engine can tell them apart (a list tag kept per rule, or a second small engine for the tracker lists, which costs memory). The columns already exist.

   Is one bar acceptable at first, or should the engine work come first?

2. **Boost line.** The mockup's "Boost cut their time by about a third on average" can't be measured, because Maglev never sees the same download without Boost.

   **Proposed:** replace it with "Boosted downloads ran N× faster than your other downloads from the same source.", shown once both sides have at least 5 timed downloads. The card stays hidden until Boost ships anyway.

3. **"Source" in the glossary.** `constants/copy.ts` defines "source" as a place Search looks in. The approved mockup uses it for where a download came from ("Cargo by source", "Top source").

   **Proposed:** keep the mockup's words, and widen the glossary line to cover both.

## Nemesis review

An adversarial review read this spec, the model and the code it touches. Every finding and what was done:

| # | Finding | Severity | What changed |
|---|---|---|---|
| 1 | Forget could land between the recorder's plan and its commit, and old history would come back. The model couldn't see it | High | Forget runs on the recorder's queue, raises `gen`, and drops pending plans. `commitPlan` drops stale plans. The model gained `RecorderPlans`, `ForgetHolds` and `StaleForget.cfg` (fails in 4 steps) |
| 2 | Private browsing leaked a host through the browser-to-video path, and the tag was stored even with Stats off | High | New `noSite` flag and `private=1` param; `statsTag` returns nothing while Stats are off |
| 3 | The Blocker card had three rows but one source | High | Only rows with a source are drawn: one bar until Q1 is answered. Sums no longer add a column nothing writes |
| 4 | Multi-query reads could see half a fold; no WAL or busy timeout; `tx<T>` vs a void task | High | WAL and `busy_timeout`; `slice`, `exportSection` and the screen load read in one transaction through `serial`; closure note for `tx` |
| 5 | Blocker deltas leaked private-mode blocks later, and a remount check by totals undercounted | High | `last` always advances and only the add is gated; remounts are detected by a per-view id from Kotlin |
| 6 | Several writes sat outside `serial` | High | Every write is listed under `serial`, including `setBaseline` for the first-look and Stats-off paths, milestones seen, and meta |
| 7 | Folded months couldn't draw the Boost bar or answer Q2 | Medium | `boost.secs` holds the session bytes; new `viaboost` dim |
| 8 | Restore cut rows, dropped another phone's days, and the backup note was stale | Medium | No cut, only a sanity cap, and the rollup folds the excess; days merge by max; note updated |
| 9 | Milestone rules contradicted each other and sat in the wrong unit | Medium | The streak is derived, not stored; `milestones.ts` lives in U1b and runs on finish, after migration and after restore |
| 10 | Migration claims didn't match `migrate()`; backfill and baseline-move ordering unclear | Medium | `migrate` runs each version in one `tx`; backfills are idempotent and match `mediaOf`; the baseline moves in `openStatsDb` before the recorder exists; downgrade noted |
| 11 | Cargo and the hero used different byte bases; the torrent ratio mixed bases | Medium | "of finished bytes" wording; new `torrent_downloaded` day column; the ratio uses day rows only |
| 12 | Capture gaps: Quick card magnets, Kotlin audio and stream adds, the debrid host join | Medium | Torrent add options carry `stats`; every Kotlin add is tagged; debrid `site` is captured at add |
| 13 | LAN and device-only hosts could reach the ticket | Medium | `siteHost` drops private addresses and local names; the ticket never prints IP addresses |
| 14 | The ticket's "always detail" claim was false under the cap; the cap was only checked at open; `last_fold` reruns | Medium | The ticket reads `slice`; the cap is checked at every `commitPlan`; `last_fold` is written on every run; approximate parts are named |
| 15 | The model's export and fold were coarser than the code | Medium | Folding is one month per step in the model; export is one read transaction in the code; the step-to-lock table is updated |
| 16 | Copy voice: `statsCopy` was never linted, and empty and notice strings broke the rules | Low | Empty states and notices moved to the linted groups and rewritten; `statsCopy` added to the lint; format names checked against existing app text. The "source" glossary clash is Q3 |
| 17 | Ticket: "No." had no source, the example date fell outside the window, two night rules | Low | No. = the year's downloads; example "1 Jan to 5 Dec"; one night rule, 21 to 4 |
| 18 | Weekday order was unstated | Low | Heatmap rows run Monday to Sunday; keys stay Sunday = 0 |
| 19 | U1 was too big, recorder edits would conflict, acceptance checks were missing | Low | U1 split into U1a and U1b; recorder hooks land once in U1a; new phone checks for Forget during a download, restore during a finish, the baseline move, read while write, the month edge, blocker remounts and Quick card magnets; U6 extends the existing stats scripts |

The reviewer's two doubts were checked:

- **Journal mode.** The spec now sets WAL itself, so the default doesn't matter.
- **Units of `addedAt`.** `toItems` (`recorder.ts:65,75`) stores `addedAt` beside `finishedAt` for both kinds, and today's "Longest" record already assumes they share units. U6 must still confirm the units in `scripts/test-stats.js` before using `finished_at - added_at`.
