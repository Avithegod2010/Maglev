# Debrid services: TorBox, AllDebrid, Real-Debrid and Offcloud

Status: design, not built. Issue [#286](https://github.com/Kaos599/Maglev/issues/286). The state model is [specs/debrid/](../../specs/debrid/README.md) (9 of 9 designs give their expected result). This page is the spec an implementer builds from and a reviewer checks against. It replaces the design in the first draft of PR #299; [What changed from the first draft](#what-changed-from-the-first-draft) lists the differences and why.

Sources are marked **[V]** when read in the service's own docs or terms, **[C]** when they come from other open-source clients or community pages, and **[U]** when they are still unverified and need a real account to check. Research was done on 2026-12-02.

## Contents

1. [How debrid works](#how-debrid-works)
2. [What users asked for](#what-users-asked-for)
3. [What we promise in the first release](#what-we-promise-in-the-first-release)
4. [What the services offer](#what-the-services-offer)
5. [How it fits Maglev](#how-it-fits-maglev)
6. [Settings](#settings)
7. [Adding a torrent](#adding-a-torrent)
8. [Transfers and the detail screen](#transfers-and-the-detail-screen)
9. [Talking to the services](#talking-to-the-services)
10. [Errors and edge cases](#errors-and-edge-cases)
11. [Privacy, security and policy](#privacy-security-and-policy)
12. [Engine boundary changes](#engine-boundary-changes)
13. [Acceptance rules](#acceptance-rules)
14. [Phone test plan](#phone-test-plan)
15. [Work breakdown](#work-breakdown)
16. [Later](#later)
17. [Open questions and prerequisites](#open-questions-and-prerequisites)
18. [What changed from the first draft](#what-changed-from-the-first-draft)
19. [What other clients taught us](#what-other-clients-taught-us)

## How debrid works

A debrid service is a paid company with fast servers. You give it a magnet link or a .torrent file. Its servers download the torrent from peers, keep the files, and give you a direct HTTPS link to each file. Your phone then downloads the files from the service the way it downloads any file from a website: at the speed of your connection, with pause and resume, and without talking to peers.

Two things make it useful:

- **Many torrents are already there.** Popular torrents were fetched before by someone else, so the service has them already ("cached"). You get the file at once.
- **Peers never see you.** For that torrent, the peers see the service's servers, not your phone.

The cost: you pay the service, the service sees what you download, and each service has its own limits on how many torrents it fetches at once and how big they can be.

In Maglev, debrid is a second way to download a torrent. On Add torrent you pick **Direct** (as today) or a service you connected, such as **TorBox**. If the service has the torrent, Maglev gets links and the files arrive through Maglev's existing link downloader: parts, pause, resume, the Wi-Fi and VPN rules, all of it. If the service doesn't have it yet, Maglev asks whether to let the service fetch it (which takes one of your account's active slots) or download it with Maglev from peers instead.

## What users asked for

Issue #286 asks for "your own debrid account" for magnets, torrents and file-host links. Its two comments both say TorBox. The owner reports that most requests elsewhere are for **TorBox** and **AllDebrid**, with Real-Debrid third. The issue promises that debrid stays optional and changes nothing for anyone who doesn't use it.

## What we promise in the first release

| In the first release | Later |
|---|---|
| TorBox and AllDebrid accounts | Real-Debrid (see [Later](#later) for why it waits) |
| Sign in on the service's site with a short code (TorBox device code, AllDebrid PIN), or paste an API key | Several accounts on one service |
| Magnet links and .torrent files, sent from Add torrent, a share, the clipboard chip, Search and Feeds results that open Add torrent | File-host links (AllDebrid "unlock", TorBox web downloads) |
| "Ready on TorBox" before you add (TorBox only, which can check without adding) | "Ready on TorBox" marks in Search results |
| Choosing files in a torrent with several files | Watches and Auto-download sending to a service |
| Files arrive as link downloads: parts, pause, resume, fresh links fetched by themselves | Playing a file while it downloads |
| Plain-English errors with a way out, always including "Download directly" | Usenet |
| Jobs survive Android closing Maglev, and a waiting job is checked while Maglev is closed | |

What we can honestly say in release notes: "Connect your TorBox or AllDebrid account and send a torrent to it from Add torrent. Maglev downloads the files from the service with pause and resume." Nothing more until it is proven on a phone.

## What the services offer

### TorBox

| | |
|---|---|
| API | `https://api.torbox.app/v1/api/...`, envelope `{success, error, detail, data}`; `detail` is safe to show **[V]** [docs](https://api-docs.torbox.app/) |
| Sign in | Device code: `GET /user/auth/device/start?app=Maglev` returns `device_code`, a 6-digit `code`, `verification_url`, `friendly_verification_url`; poll `POST /user/auth/device/token {device_code}`. Code lives 10 minutes. `DEVICE_CODE_NOT_USED` means keep polling **[V]** [start](https://api-docs.torbox.app/operations/start_device_code_authorization_process), [token](https://api-docs.torbox.app/operations/get_token_from_device_code_process). The token it returns is the API key: no expiry, no refresh; resetting the key on torbox.app revokes it **[V]** [auth](https://api-docs.torbox.app/docs/authentication). Poll interval field name **[U]**: poll every 5 s if none is given. |
| API key | torbox.app → Settings → API key **[V]** [auth](https://api-docs.torbox.app/docs/authentication) |
| Auth header | `Authorization: Bearer <key>`, except `requestdl`, which takes the key as a `token` query parameter **[V]** |
| Cache check | `GET /torrents/checkcached?hash=<h>&format=list&list_files=true`. Answers are cached for an hour by TorBox **[V]** [checkcached](https://api-docs.torbox.app/operations/get_torrent_cached_availability). It gives no torrent or file ids, and its file order can differ from `mylist` **[C]** |
| Add | `POST /torrents/createtorrent` (multipart: `magnet` or `file`, `seed`, `allow_zip`, `name`, `as_queued`, `add_only_if_cached`) **[V]** [create](https://api-docs.torbox.app/operations/create_torrent) |
| Status | `GET /torrents/mylist?id=<id>&bypass_cache=true`. Without `bypass_cache` the list can be 10 minutes old **[V]** [mylist](https://api-docs.torbox.app/operations/get_torrent_list). Ready means `download_present: true`; `download_finished` alone can be true for 10 to 17 s before files exist **[C]** [DMM notes](https://notes.debridmediamanager.com/internals/torrent-lifecycle). Exact fields **[U]** |
| Link | `GET /torrents/requestdl?token=&torrent_id=&file_id=&redirect=false` returns a CDN link. The link must be started within 1 to 3 hours (the docs say both); a started download has no time limit **[V]** [requestdl](https://api-docs.torbox.app/operations/request_torrent_download_link). Range support **[U]** |
| Remove | `POST /torrents/controltorrent {"operation":"delete","torrent_id":<id>}` **[V]** [control](https://api-docs.torbox.app/operations/control_torrent) |
| Account | `GET /user/me`: plan 0 Free, 1 Essential, 2 Pro, 3 Standard **[V]** [me](https://api-docs.torbox.app/operations/get_user_data); expiry field name **[U]** |
| Limits | 300 calls a minute per key; `createtorrent` also 60 uncached adds an hour (adds with `add_only_if_cached` don't count). 429 carries `Retry-After` **[V]** [rate limits](https://api-docs.torbox.app/docs/rate-limits) |
| Plans | Free: 1 active download, 24-hour cooldown, 10 a month, 10 GB per download **[V]** [pricing](https://torbox.app/pricing). Essential $3 a month **[V]** (plan id in [me](https://api-docs.torbox.app/operations/get_user_data)); its limits (3 slots, 200 GB) **[C]** |
| Errors | `BAD_TOKEN`, `NO_AUTH`, `AUTH_ERROR`, `PLAN_RESTRICTED_FEATURE`, `ACTIVE_LIMIT`, `MONTHLY_LIMIT`, `COOLDOWN_LIMIT`, `RATE_LIMIT_EXCEEDED`, `DAILY_BANDWIDTH_LIMIT_EXCEEDED`, `DOWNLOAD_LIMIT_REACHED`, `DOWNLOAD_TOO_LARGE`, `DOWNLOAD_NOT_CACHED`, `BOZO_TORRENT`, `DUPLICATE_ITEM`, `ITEM_NOT_FOUND`, `DOWNLOAD_SERVER_OFFLINE`, `NO_SERVERS_AVAILABLE_ERROR`, `AUTH_UNAVAILABLE` **[V]** [errors](https://api-docs.torbox.app/docs/errors) |
| Terms | The user is responsible for what they download; resale and abuse are banned **[V]** [terms](https://www.torbox.app/terms). No IP rule found. |

### AllDebrid

| | |
|---|---|
| API | `https://api.alldebrid.com/v4/...` and `/v4.1/...`, envelope `{status, data}` or `{status:"error", error:{code, message}}` **[V]** [docs](https://docs.alldebrid.com/) |
| `agent` | No longer required since 15 Jan 2025 **[V]** (docs changelog). Maglev sends `agent=Maglev` anyway; it is harmless and tells AllDebrid which app called. |
| Sign in | PIN: `GET /v4.1/pin/get` returns `pin`, `check`, `user_url`, `expires_in` (600); poll `POST /v4/pin/check {check, pin}` until `activated: true` with `apikey`. `PIN_EXPIRED`, `PIN_INVALID` **[V]** |
| API key | alldebrid.com/apikeys **[V]** |
| Auth header | `Authorization: Bearer <apikey>` **[V]** |
| Cache check | None. `magnet/instant` was withdrawn and answers 404 **[C]** [DMM](https://raw.githubusercontent.com/debridmediamanager/debrid-media-manager/main/src/services/allDebrid.ts). The only signal is `ready` on `magnet/upload`, so looking means adding **[V]** |
| Add | `POST /v4/magnet/upload magnets[]=`; `POST /v4/magnet/upload/file files[]=` for a .torrent **[V]** |
| Status | `POST /v4.1/magnet/status id=`: `statusCode` 0 to 3 working, 4 ready, 5 to 15 failed (7: not fetched in 20 min, 8: too big, 10: over 72 h, 15: no peers) **[V]**. Files: `POST /v4/magnet/files id[]=` gives a tree whose `l` links still need unlocking **[V]**. Ready only when status is 4 **and** every file has a link **[C]** [decypharr #449](https://github.com/sirrobot01/decypharr/issues/449) |
| Link | `POST /v4/link/unlock link=` returns the direct link, or `delayed` to poll at `/v4/link/delayed` every 5 s or more **[V]**. Lifetime and Range **[U]** |
| Remove | `POST /v4/magnet/delete id=` **[V]** |
| Account | `GET /v4/user`: `username`, `isPremium`, `isTrial`, `premiumUntil`, `remainingTrialQuota` **[V]** |
| Limits | 12 calls a second, 600 a minute; 30 active magnets (`MAGNET_TOO_MANY_ACTIVE`), 1000 in total **[V]** |
| Plans | No free plan. About €3 for 30 days **[C]**. A trial may exist (`isTrial`, "7 days // 25GB" in the error text) but reports disagree on whether it still does **[C]** |
| Errors | `AUTH_BAD_APIKEY`, `AUTH_BLOCKED` (a new location to confirm by email, or a blocked IP), `AUTH_USER_BANNED`, `MAGNET_MUST_BE_PREMIUM`, `MAGNET_TOO_MANY_ACTIVE`, `MAGNET_TOO_LARGE`, `MAGNET_INVALID_URI`, `MAGNET_NO_SERVER` and `NO_SERVER` (VPN or server address), `MAINTENANCE`, `FREE_TRIAL_LIMIT_REACHED` **[V]** |
| Terms | Servers and VPN addresses are refused for some calls: "Server are not allowed to use this feature" **[V]** (error text). The terms page didn't load **[U]**. |

### Real-Debrid: background

Device sign-in for open-source apps with the shared client id `X245A4XAIBGVM`, a refresh token that lasts until revoked **[V]** [API](https://api.real-debrid.com/), used by [DMM](https://github.com/debridmediamanager/debrid-media-manager) and [ResolveURL](https://github.com/Gujal00/ResolveURL) **[C]**. No cache check since November 2024 **[C]**. Files must be chosen on the service (`selectFiles`) before it fetches **[V]**. Error 35 ("infringing file") exists **[V]**; since May 2026 it refuses many torrents by name, and a November 2026 test found most fresh torrents refused at add time **[C]** [corelab](https://corelab.tech/real-debrid-infringing-file-test-results). Personal use only; connections are recorded to catch sharing; servers and VPSes are not allowed **[V]** [terms](https://real-debrid.com/terms). No free plan; €3 for 15 days **[C]**.

### Experimental services

All four services are marked **Experimental** in Settings → Debrid services, in the account sheet and in the service list of Add torrent, and each needs a paid plan with that service. TorBox is on the list because a real Free account showed that its API refuses apps (below). AllDebrid, Real-Debrid and Offcloud are built from their public docs. "Use debrid" stays off by default, so nobody sees any service until they turn it on. Each one keeps the same job model, error codes, backoff and lock rules as TorBox.

### TorBox Free: the plan gate

Since March 2025 a TorBox Free account can't use the API from apps (pricing page: "Not included: API Access, 3rd Party Apps"). A Free key still answers `/user/me` and `/torrents/checkcached`, but `createtorrent`, `mylist` and `requestdl` answer 403 `PLAN_RESTRICTED_FEATURE`. Without a gate Add torrent showed "Ready on TorBox" (the cache check worked) and Start then failed.

- **Plan source.** `/user/me` `plan`: 0 Free, 1 Essential, 2 Pro, 3 Standard. Rust maps it to `Plan::Free` or `Plan::Paid`. Kotlin saves it with the account, and `debridAccounts()` reports it.
- **TS gate.** `usableServices` skips a connected TorBox account whose plan is `free`. Add torrent, Search, Feeds and Settings → Default for new torrents only list usable services, so with TorBox as the only connected service the Direct/Debrid choice is hidden and the add goes Direct, with no cache check and no "Ready on TorBox". The Kotlin share card skips it the same way.
- **Settings.** The account stays connected. Under the Services card, and in the account sheet, one line says: "TorBox Free accounts can't be used from apps. TorBox's website still works. A paid TorBox plan lets Maglev use it."
- **Rust gate (defence in depth).** `DebridJobs` keeps the last plan per service (a leaf lock, in memory). `add` refuses a TorBox job with `DEBRID_PLAN_NO_APPS` while the plan is Free. Before the first `createtorrent`, `step_add` reads `/user/me` again when the plan is not known to be paid, and refuses if it is Free, so no add leaves the phone. No lock is held across that call.
- **Plan changes.** After a job gets `DEBRID_PLAN`, `DEBRID_PLAN_NO_APPS` or `DEBRID_TOO_LARGE` from TorBox, Rust reads `/user/me` again and stores the plan. `account_states` carries it in the snapshot and Kotlin updates its saved copy, so a lapsed paid plan gets the gate from then on. Opening Settings → Debrid services refreshes a Free TorBox account every time (other accounts at most every 10 minutes), and the refresh feeds Rust the new plan, so an upgrade lifts the gate on the next open.

### Real-Debrid

| | |
|---|---|
| API | `https://api.real-debrid.com/rest/1.0/...`; success is bare JSON (201 for an add, 204 with no body for `selectFiles` and `delete`); failure is `{error, error_code}` **[V]** [API](https://api.real-debrid.com/) |
| Sign in | Device flow for open-source apps with the shared client id `X245A4XAIBGVM`: `GET /oauth/v2/device/code?client_id=&new_credentials=yes` gives `device_code`, `user_code`, `interval` (5), `expires_in` (1800), `verification_url`; poll `GET /oauth/v2/device/credentials?client_id=&code=` until it answers the user's own `client_id` and `client_secret`; then `POST /oauth/v2/token` with `code=<device_code>` and `grant_type=http://oauth.net/grant_type/device/1.0` gives `access_token`, `expires_in`, `refresh_token` **[V]**. What `device/credentials` answers while waiting is not documented, so any 4xx counts as "waiting" until the code runs out **[U]**. `direct_verification_url` is read when present **[C]** (FenLight) |
| Stored key | One text per account: `rdoauth1:<client_id>:<client_secret>:<refresh_token>` from the device flow, or the private API token the user pasted (real-debrid.com/apitoken). Rust trades the refresh token for an access token in memory and fetches a new one when the service refuses it; the refresh token lasts until the user revokes the app **[V]** |
| Cache check | None. `torrents/instantAvailability` was turned off in November 2024 **[C]** ([ElfHosted](https://store.elfhosted.com/blog/2024/11/22/stremio-after-realdebrid/)); error 37 "Disabled endpoint" **[V]**. Looking means adding: `addMagnet`, `selectFiles files=all`, then `torrents/info`; a cached torrent is `downloaded` at once **[C]** |
| Add | `POST /torrents/addMagnet magnet=` or `PUT /torrents/addTorrent` with the .torrent as the body, both `{id, uri}` **[V]**; error 33 ("torrent already active") means the copy is there |
| Status | `GET /torrents/info/{id}`: `status` is `magnet_error`, `magnet_conversion`, `waiting_files_selection`, `queued`, `downloading`, `downloaded`, `error`, `virus`, `compressing`, `uploading` or `dead`; `progress` 0 to 100; `files[]` with `selected`; `links[]` in the order of the selected files **[V]**. One link for many files is an archive and is offered as one file **[C]** |
| Link | `POST /unrestrict/link link=` gives `download` **[V]** |
| Remove | `DELETE /torrents/delete/{id}` **[V]** |
| Account | `GET /user`: `id`, `username`, `type` (`premium` or `free`), `expiration` **[V]** |
| Limits | 250 calls a minute; a refused call still counts **[V]** |
| Errors | `error_code` 8 bad token, 9 permission denied, 14 account locked, 20 not for free users, 21 too many active, 22 IP not allowed, 23 traffic used, 29 torrent too big, 30 bad torrent file, 34 too many requests, 35 infringing file, 36 fair use **[V]** |
| Plans | Premium is needed to add torrents (403 otherwise) **[V]** |

### Offcloud

| | |
|---|---|
| API | `https://offcloud.com/api/...`. The published reference ([Offcloud/offcloud-api](https://github.com/Offcloud/offcloud-api)) uses `?key=` and forms **[V]**; current clients use `Authorization: Bearer` and JSON **[C]** ([node-offcloud](https://github.com/TheBeastLT/node-offcloud), [StremThru](https://github.com/MunifTanjim/stremthru)). Maglev sends both the header and `key=` |
| Sign in | API key only, pasted (offcloud.com, Account). No device or PIN flow, so the sheet shows only "Paste API key" |
| Cache check | `cache/info` exists **[C]** but its shape is not documented; Maglev does not use it, so looking means adding, as for AllDebrid |
| Add | `POST /cloud {url: <magnet>}` gives `requestId`, `fileName`, `status`, `originalLink` **[V]**. A .torrent is sent as a magnet of its info-hash. A plan limit answers `{not_available: "premium" \| "links" \| "cloud" \| ...}` **[V]** |
| Status | Read from `GET /cloud/history`, a list of requests with `status` (`created`, `downloaded`, `error` **[V]**; `queued`, `downloading`, `canceled` **[C]**). The same list finds a copy by the hash in `originalLink` |
| Files | `GET /cloud/explore/{requestId}`: a list of direct links **[V]**, or `{files: [...]}` **[C]**. A single file has no folder; its link is built from the request's server and name **[C]** |
| Link | The explored links are direct; no unlock step |
| Remove | `GET /cloud/remove/{requestId}` **[C]** |
| Account | `GET /account/info`: `user_id`, `is_premium`, `expiration_date` **[C]** |
| Limits | None published. Maglev keeps to 10 calls a second and 60 a minute |
| Errors | `{error: "..."}` text: "User not authorized", "Purchase a premium downloading addon", "IP address needs to be registered", "exceeded your daily quota" **[C]** |
| Plans | A free account has a few links and some cloud space **[C]** |

## How it fits Maglev

### The flow

```mermaid
flowchart TD
  A[Add torrent: Download with TorBox] --> B{TorBox has it?}
  B -- yes --> C[Add to TorBox only if cached]
  B -- no --> D[Ask: Fetch it on TorBox / Download directly]
  D -- Fetch --> E[Add to TorBox] --> F[TorBox fetching · 42%] --> G
  C --> G[Ready on TorBox]
  G --> H{More than one file and none chosen?}
  H -- yes --> I[Choose files] --> J
  H -- no --> J[Get a link per file]
  J --> K[Link downloads: parts, pause, resume]
  K -- link expired, network changed, Maglev restarted --> J
  K --> L[Remove from TorBox, if on] --> M[Downloaded]
  D -- Maglev --> N[Torrent engine, as today]
```

AllDebrid has no "do you have it" call, so its first box is "Add to AllDebrid and read `ready`". When it isn't ready and you haven't agreed to wait, Maglev deletes that copy before asking ([AskLeavesNothing](../../specs/debrid/README.md#rules)).

### Where each part lives

| Layer | Owns | Why here |
|---|---|---|
| Rust `native/maglev-core/src/debrid/` | Every call to a service (sign-in included), the job store, its state machine, polling, rate limits, and starting the link downloads | The job feeds `http_dl` and must survive a headless start, which runs Rust without JS. One HTTP client (`reqwest`, already used) means one place for timeouts, rate limits and log redaction. The torrent engine and the job live in one process under one lock, so "Download directly" can cancel one and start the other in one call. |
| Kotlin `modules/maglev-engine/android/.../debrid/` | Token storage (Android Keystore), handing tokens to Rust at every start, sign-in sessions called from the screen, the wait worker, notifications | The Keystore is a Kotlin API. `EngineHost.headlessStart` already lives here. |
| TS | Settings page, account sheet, the choice on Add torrent, the Transfers row, the detail screen, copy | Same as every feature. JS never holds a token, except a pasted key on its way to Kotlin once. |

Rejected: **all calls in Kotlin** (OkHttp, or the official [TorBox Kotlin SDK](https://github.com/TorBox-App/torbox-sdk-kotlin)). Simpler to write, but the job would live away from the downloads it starts, every state change would cross JNI twice, and the job and the torrent engine couldn't be switched in one locked call. It would also add a second HTTP stack and a dependency for one service.

### Files in

Rust:

```
native/maglev-core/src/debrid/
  mod.rs        DebridJobs (the store), set_token, load, add, actions
  machine.rs    pure step(job, event) -> (job, effects), one arm per model action
  store.rs      maglev-debrid.json read/write (atomic rename, corrupt file kept, like maglev-downloads.json)
  client.rs     trait ServiceClient + shared HTTP (timeouts, limiter, Retry-After, redaction)
  torbox.rs     TorBox client
  alldebrid.rs  AllDebrid client
  poll.rs       the poller task
  signin.rs     device code / PIN sessions (in memory only)
```

The job record (`maglev-debrid.json` in the session folder, already kept out of Android backup by `plugins/withBackupRules.js`) holds: `id`, `service`, `accountId` (the service's user id or name, to notice another account), `source` (magnet text, or the path of a copied .torrent file in the session folder), `infohash`, `name`, `phase`, `sent`, `serviceId`, `addedByMaglev`, `approved`, `chosenFiles` (by path and size, or `all`), `folder`, `children` (`{fileKey, downloadId}`), `error`, `retryAtMs`, `addedAt`. **Never** a token, a direct link, or a `requestdl` URL.

`addedByMaglev` is false when the lookup found the torrent already on your account (you added it on the website). Maglev never deletes a copy it didn't add.

### Link downloads it starts

Each chosen file becomes an ordinary link download (`DownloadManager::add`) with:

- the direct link, marked secret: the record saves `needs_login`-style "secret link" so the URL is never written to `maglev-downloads.json` or the `.maglev-dl.json` sidecar. After a restart the download goes to `needs_link` through `SecretsLost` (`http_dl/machine.rs`), and the job fetches a fresh link without asking you;
- `debridJobId` and `fileKey` on the record and in `DownloadSnapshot`;
- the job's folder; a torrent with several files keeps its folders under a folder named after the torrent, as the torrent engine does;
- parts: the user's "Parts per download" setting, capped at 4 for TorBox (TorBox advises at most 4 connections **[V]** [support](https://support.torbox.app/en/articles/15315517-why-are-my-download-links-not-working)) and 4 for AllDebrid until a phone test shows more is fine **[U]**. `http_dl` already asks for bounded ranges (`bytes=held-end`), which matters because TorBox counts the range you ask for against the daily allowance, not the bytes sent **[C]** [decypharr #472](https://github.com/sirrobot01/decypharr/issues/472).

A fresh link goes through `DownloadManager::refresh_url`, which already checks size and validator (`link_matches`) and keeps the `.part` only when they match. On dev it accepts only `needs_link`. When #379 ("Update link") lands it also accepts a paused download, and the job uses that for "Get a fresh link" (see [Transfers](#transfers-and-the-detail-screen)). Debrid does not wait for #379.

## Settings

### Where

Settings → **Transfers** section → new row after "Adding and finishing":

| Icon | Title | Value |
|---|---|---|
| `cloud` (Pixelarticons, add with `node scripts/gen-icons.js`) | Debrid services | "Off", "TorBox", "TorBox, AllDebrid", or "Sign in again" when an account is marked bad |

It opens `app/settings/debrid.tsx`.

### The page

`SettingsPage` with these cards:

**Intro** (body text, no title):
"A debrid service downloads torrents on its own servers, then sends you the files over a fast direct link. It's a paid service you sign up for yourself. Maglev works the same without one."

**Services** (`SectionHeader` "Services"), one `ListRow` per service, icon `cloud`, chevron:

| State | Subtitle |
|---|---|
| Not connected | Not connected |
| Connected | Connected as `<name>` · Premium until 3 Jan 2027 (or "Free plan", "Trial") |
| Marked bad | Signed out · Sign in again (subtitle in `danger`) |

Tapping opens the account sheet (below).

The page opens with a **Use debrid** switch (`ListRow` + `Toggle`, off by default). While it is off the page shows only the intro and the switch, and nothing debrid shows anywhere else (Add torrent, Quick Share and Search act as direct, no default row); jobs already running stay in Transfers. A build from before the switch turns it on for anyone who already had a service connected.

**Adding torrents** (`SectionHeader` "Adding torrents"), shown only while the switch is on and at least one service is connected:

| Row | Control | Values | Reaches |
|---|---|---|---|
| Default for new torrents | `ChipGroup` holding the one-line Direct / Debrid · service control (the same control as Add torrent; the chevron opens a sheet of connected services) | Direct (default), or a connected service. Caption: "Add torrent starts on this choice. You can change it each time." | The Add torrent screen (UI only); Kotlin as `debridDefault` |
| If the service doesn't have it | `ChipGroup` | Ask (default), Fetch it there, Download directly. Caption: "Fetching uses one of your account's active downloads." | Rust, `toNativeConfig` → `debrid_not_cached: ask, fetch, maglev`, proved by `nativeGetEffectiveConfig` |
| Remove from the service after download | `ListRow` + `Toggle`, on by default. Subtitle: "Frees your account's space once the files are on your phone." | | Rust, `debrid_remove_done` |

**What the service sees** (body text):
"The service sees each torrent you send it and your IP address. Peers see the service, not you."

Settings save as they change, as everywhere else.

### Account sheet

A `Sheet` per service. Copy for TorBox; AllDebrid swaps the name, "code" for "PIN", and the key page.

Not connected:

| Element | Copy |
|---|---|
| Title | Connect TorBox |
| Body | Sign in on TorBox's website, or paste your API key. |
| Primary button | Sign in with TorBox |
| Secondary button | Paste API key |

After "Sign in with TorBox" (`debridConnectStart`):

| Element | Copy |
|---|---|
| Body | Open TorBox and enter this code. |
| Code | `123456` in `type.mono`, large, selectable |
| Buttons | Open TorBox (opens `friendly_verification_url`, or AllDebrid's `user_url`, which already holds the PIN), Copy code |
| Footer | The code works for 10 minutes. |
| On success | The sheet shows the connected state; notice "Connected to TorBox." |
| Expired | That code expired. [Get a new code] |
| Refused on the site | Sign-in was cancelled on TorBox. [Try again] |
| No network | Couldn't reach TorBox. Check your connection. [Try again] |

The sheet polls `debridConnectPoll` at the service's interval (5 s if none) while open. Closing it calls `debridConnectCancel`, which drops the session in Rust. Nothing is saved until the service answers with a key.

Paste API key: `TextField` with `mono`, `secureTextEntry`, label "API key", help "Find it on TorBox under Settings, API key." (AllDebrid: "Find it at alldebrid.com/apikeys."). Button **Connect** calls `debridSaveKey`, which checks the key against the account call before saving. Errors: "TorBox didn't accept this key." and "Couldn't reach TorBox. Check your connection."

Connected:

| Element | Copy |
|---|---|
| Title | TorBox |
| Lines | Connected as `<name>` · Plan: Essential · Premium until 3 Jan 2027 |
| Button | Disconnect (`danger`) |

Disconnect asks first, in a `Sheet` with the `warn` haptic:

- Title: "Disconnect TorBox?"
- Body: "Maglev forgets your key. Torrents already on TorBox stay in your TorBox account." When jobs run, add: "2 transfers using TorBox will stop. Their unfinished files stay in your downloads and nothing is deleted."
- Buttons: Disconnect (`danger`), Cancel.

Marked bad: the subtitle and a `Banner` on the page, "TorBox signed you out", body "Sign in again to keep your transfers going.", action "Sign in again". Signing in with a **different** account on the same service is allowed; jobs added with the old account stop with "This was sent with another TorBox account" (see [errors](#errors-and-edge-cases)).

Account details (`debridRefreshAccount`) refresh when the page opens, at most once every 10 minutes.

### Search entries (`utils/settingsIndex.ts`)

| id | Title | Section | Keywords |
|---|---|---|---|
| `debrid-services` | Debrid services | (hub row, page `debrid`) | debrid, torbox, alldebrid, all debrid, real-debrid, realdebrid, premium, cloud, cached, cache, debrid account |
| `debrid-torbox` | TorBox | Services | torbox, connect, sign in, api key, account, disconnect, code |
| `debrid-alldebrid` | AllDebrid | Services | alldebrid, all debrid, pin, connect, sign in, api key, account, disconnect |
| `debrid-use` | Use debrid | (page top) | use debrid, debrid, turn on, turn off |
| `debrid-default` | Default for new torrents | Adding torrents | default, debrid, torbox, alldebrid, maglev, service |
| `debrid-not-cached` | If the service doesn't have it | Adding torrents | not cached, uncached, cache, fetch, slot, wait, fallback |
| `debrid-remove-done` | Remove from the service after download | Adding torrents | delete, clean up, remove, space, slot, cloud |

Rows hidden until a service is connected still need entries (`scripts/test-settings-coverage.js` checks titles against the source). If the coverage check can't see conditionally rendered rows, the page renders them disabled with the caption "Connect a service first." instead of hiding them.

## Adding a torrent

### Where the choice appears

`app/add-torrent.tsx` gets one 44 dp line, a `SegmentedControl` of **Direct** and **Debrid · TorBox** (a cloud on the Debrid segment only), when "Use debrid" is on and at least one service is connected and not marked bad. Tapping a segment picks it; the 44 dp chevron inside the Debrid segment opens a sheet of connected services (the assistant model picker's pattern) with a check on the chosen one. One muted caption under it follows the choice: "From people sharing it" or "Fetched by TorBox, then saved to your phone". It sits above the file list on the preview, and on the input step above **Get info**. It starts on "Default for new torrents". With the switch off, Add torrent has no choice at all.

**The choice comes before Maglev asks peers for anything.** Today a magnet is resolved through peers (`resolveMetadata`) before the preview. With a service chosen, a magnet is never resolved through peers: the file list comes from the service. Share hand-offs and `takePrefetchedMetadata` must not prefetch a magnet from peers while the default is a service. A .torrent file is read locally and needs no peers either way.

### What each path shows

| Source and choice | What happens | Button |
|---|---|---|
| Any, Maglev | As today. | Add |
| Magnet or .torrent, TorBox | `debridCheck` calls `checkcached` with `list_files`. Status line under the chips while it runs: "Checking TorBox". | |
| … TorBox has it | Status line "Ready on TorBox" (`accent`, `check` icon). The preview shows TorBox's file list (names and sizes), folder row, space strip. | Download |
| … TorBox doesn't | Card: "TorBox doesn't have this yet" / "TorBox can fetch it for you, which uses one of your active downloads there. Or download it directly from people sharing it." | Fetch it on TorBox, Download directly |
| … check failed | Status line "Couldn't check TorBox". The add goes ahead as "doesn't have it" with the user's setting deciding. | Send to TorBox |
| Magnet or .torrent, AllDebrid | No check is possible before adding. Status line: "AllDebrid will check whether it has this." A magnet shows its name (from `dn`) and no file list; a .torrent shows its files. | Send to AllDebrid |

"Download directly" on the card switches the choice to Direct and runs today's flow. "Fetch it on TorBox" adds with `approved` set. The setting "Fetch it there" skips the card; "Download directly" switches to Maglev with the notice "TorBox doesn't have this. Downloading directly."

The space strip uses the service's sizes when known and is hidden when they aren't ("Size unknown until TorBox has it"). The subtitles row is hidden for a service download in the first release.

After the tap, Add torrent closes like today with the notice "Sent to TorBox." and the row appears in Transfers.

Quick Share (`QuickShareAdd.kt`, "add without asking") sends to the default from "Default for new torrents" (Direct while "Use debrid" is off). If that service is marked bad it falls back to opening Add torrent.

### Choosing files

- If the add screen had a file list (TorBox cached, or a .torrent), the user picks there with the usual `AddFileRow` list and All/None. The pick is saved by path and size, because TorBox's `checkcached` order can differ from its `mylist` order.
- Otherwise, when the service has the files and there is more than one, the job stops at "Choose files" (phase `choose` in the snapshot; a guard on getting links in the model). The row says "Ready on TorBox · Choose files", the detail screen opens the same file list, and a notification says so if Maglev is in the background. "Download all" is one tap.
- A single file never asks.

## Transfers and the detail screen

### One row per torrent

`components/transfers/model.ts` gets a third `TransferItem` kind, `{kind: 'debrid'}` with key `b:<jobId>`, merged by `mergeTransfers`. The link downloads a job starts carry `debridJobId` and are **not** shown as their own rows; the job's row sums their progress. A new `components/transfers/DebridCard.tsx` reuses `TransferCard`'s layout: name, status line, progress bar (`ProgressBar` with `resetKey`), and a source line "via TorBox" where torrents show peers. The row never offers seeding.
A debrid row keeps its file-type icon and starts its status line with a 16 dp cloud ("[cloud] 3 min left · via TorBox"); the detail screen puts the cloud before "via TorBox" in its subtitle. The one button at the right of a row is Pause (Resume when paused) while downloading, Choose files when a choice is due, and Open folder (Open for a single file) when done; a stopped row has none, and its actions live in the long-press menu and on its page. A job paused for lack of internet reads "Waiting for a connection". While the service fetches, the bar uses the normal download colour. The Remove sheet says "It stays on TorBox, because it was there before you sent it." for a torrent Maglev did not add.


| Phase | Status line | Bar | Row actions (swipe and long-press) |
|---|---|---|---|
| `checking`, `adding`, `removing` before a question | Checking TorBox / Sending to TorBox | indeterminate | Remove |
| `ask` | TorBox doesn't have this yet | none | Fetch it on TorBox, Download directly, Remove |
| `limit` | Your TorBox account is full | none | Try again, Download directly |
| `cloud` | TorBox is fetching it · 42% (`accent2` while it moves). "TorBox can't find anyone sharing this yet" when TorBox reports no seeds | service progress | Download directly, Remove |
| `choose` | Ready on TorBox · Choose files | none | Choose files, Download all |
| `ready` | Getting a link from TorBox | indeterminate | Remove |
| `downloading` | Same telemetry as a link download, e.g. "12.3 MB/s · 3 min left" | summed bytes | Pause, Remove |
| `sign_in` | Sign in to TorBox again | none | Sign in again, Download directly |
| `failed` | TorBox couldn't fetch this | none | Download directly, Remove |
| `removing` after a cancel or after the files | Removing from TorBox | none | none |
| `done` | Downloaded | full | Open, Share, Remove |

A waiting status line is plain text. No pulsing dot, no spinner next to it.

Pause on a debrid row pauses its link downloads. It doesn't pause the service.

### Detail screen

`app/debrid/[id].tsx`, opened from the row:

- Header: the name, "via TorBox".
- Banner for any stopped phase, from `utils/debridCopy.ts` (title, body, actions as in the error table).
- The file list: one line per chosen file with its own state and progress. Tapping a file opens `app/download/[id].tsx` for its link download, where today's actions apply.
- The ⋮ menu: Choose files (before links), Copy magnet link (the only place a hash appears), Remove.
- Remove asks in `DeleteSheet` as for other transfers. "Remove" also removes the torrent from the service when Maglev added it; the sheet says "It's also removed from TorBox." Deleting the files is the existing checkbox.

### Expiring links and #379

A link download that belongs to a job never shows "Paste new link". In `utils/downloadCopy.ts`, `needsNewLink` and `downloadActions` return the job's own wording for `needs_link` on a debrid child: "Getting a fresh link from TorBox" while the job is fetching one, and the job's banner otherwise. When #379's "Update link" menu exists, a debrid child shows **Get a fresh link from TorBox** in its place, which calls `debridRefreshLink(jobId, downloadId)`. `RelinkChoice`'s "Start over with this link" is offered only when the service's link is a different file (`FILE_CHANGED`).

### Notifications

The file downloads use the existing download notifications. One new kind, on the existing alerts channel: a job that stops and needs you (Choose files, account full, signed out, couldn't fetch) while Maglev is in the background posts "TorBox: `<name>`" / the status line. Tapping it opens the detail screen. A job that finishes fetching on the service starts downloading by itself and posts nothing extra.

## Talking to the services

### Calls per job

| Step | TorBox | AllDebrid | Real-Debrid | Offcloud |
|---|---|---|---|---|
| Look | `checkcached?hash=&format=list&list_files=true` | (none) | (none) | (none) |
| Find a copy by hash | `mylist` (paged, `limit=1000`) matching `hash` | `v4.1/magnet/status` list matching `hash` | `torrents` (paged, 100 a page) matching `hash` | `cloud/history` matching the hash in `originalLink` |
| Add | `createtorrent` with `seed=1`, `allow_zip=false`, and `add_only_if_cached=true` unless `approved` or the setting is "Fetch it there"; `DOWNLOAD_NOT_CACHED` then counts as "doesn't have it" with nothing added | `magnet/upload` (or `upload/file`); `ready: false` without approval → delete, then ask | `addMagnet` (or `addTorrent`), `selectFiles all`, `torrents/info`; not `downloaded` without approval → delete, then ask | `cloud`; not `downloaded` without approval → remove, then ask |
| Status | `mylist?id=&bypass_cache=true`; ready when `download_present` | `v4.1/magnet/status id=`; ready when `statusCode` 4 and every file has a link | `torrents/info/{id}`; picks every file when it waits for a choice; ready when `downloaded` | `cloud/history`; ready when `downloaded` |
| Files | from `mylist` `files[]` (`id`, `name`, `size`) | `magnet/files` tree, flattened | selected `files[]` paired with `links[]` | `cloud/explore/{id}` |
| Link | `requestdl?token=&torrent_id=&file_id=&redirect=false` | `link/unlock` (and `link/delayed`) | `unrestrict/link` | the explored link itself |
| Remove | `controltorrent` delete | `magnet/delete` | `torrents/delete` | `cloud/remove` |

Before any add, the job runs "find a copy by hash" once. If the torrent is already on the account, the job uses that copy and marks it `addedByMaglev: false`. `DUPLICATE_ITEM` and "Download already queued" count as found, not as errors ([rdt-client #1043](https://github.com/rogerfar/rdt-client/issues/1043)).

An add is never retried blind. `begin_add` saves `sent` before the request; a lost answer (timeout, Android closing Maglev) leads to "find a copy by hash" before another add ([OneCopy](../../specs/debrid/README.md#rules)).

### How often

| What | When |
|---|---|
| Waiting on the service (`cloud`) | Every 15 s while the row or its detail screen is on screen; every 60 s while Maglev runs otherwise; every 5 min after an hour with no change in progress |
| While Maglev is closed | `DebridWaitWorker.kt` (WorkManager, every 15 minutes, needs a network) starts the engine headless the way `ResolveRetryWorker` does, only while some job is in `cloud`. The engine runs one round of checks; a job that became ready starts its downloads, and the foreground service runs as for any download. Waiting alone never keeps the foreground service on. |
| Getting a link | At once when a job reaches `ready`, one file at a time per job, at most 4 links a minute per job |
| A file whose link stopped | At once, then no more than once every 10 minutes per file; after 3 refusals in a row the file stops with "TorBox won't give a link for this file" and **Retry** |
| Account details | When the Settings page opens, at most every 10 minutes |
| Sign-in polling | The service's interval, else 5 s, only while the sheet is open |

### Limits Maglev keeps below

One token bucket per service in `client.rs`:

| Service | Maglev's cap | The service's limit |
|---|---|---|
| TorBox | 120 calls a minute; `createtorrent` 20 a minute and 40 uncached an hour | 300 a minute; 60 uncached adds an hour **[V]** |
| AllDebrid | 5 a second, 300 a minute | 12 a second, 600 a minute **[V]** |
| Real-Debrid | 200 a minute (no per-second cap: one add is five quick calls) | 250 a minute **[V]** |
| Offcloud | 10 a second, 60 a minute | none published |

A 429, 503 or 5xx: wait `Retry-After` (seconds; capped at 10 minutes, as `rules::parse_retry_after` does), else 5 s, 15 s, 60 s, 5 min, then every 5 min, with jitter. The job keeps its phase and shows "TorBox isn't answering. Trying again in 2 min." after the second failure. `MAINTENANCE` and `AUTH_UNAVAILABLE` are treated the same way; they say nothing about the token.

Timeouts: connect 10 s, a whole call 30 s, a .torrent upload 60 s.

### Network rules, offline, battery

- Wi-Fi only and VPN only hold the file downloads, not the small service calls (checking, adding, polling, removing a copy): an owner decision, so a cancel on mobile data still takes the copy off the service. The link downloads hold themselves like any blocked download ("Waiting for Wi-Fi"). A refresh that is blocked or fails on the network is not counted as a refused link.
- Offline: nothing is sent; the poller sleeps until the network is back.
- The schedule and battery rules pause the link downloads as today. The poller also stops while a schedule or Pause all holds.

### Process death and restart

The job store is written before each locked function returns. On start (app or headless), `DebridJobs::load` reads it, a `downloading` job becomes `ready`, and Kotlin hands every saved token to Rust (`DebridAccounts.handTokensToEngine`). Sign-in sessions in progress are lost; the sheet starts again. This is the `AndroidKillsMaglev` / `MaglevStarts` pair in the model.

### Tokens

- `DebridTokenStore.kt`: an AES-GCM key in the Android Keystore (alias `maglev_debrid`), ciphertext in SharedPreferences `maglev_debrid`. The bad-token mark is saved next to it. Not `androidx.security:security-crypto` (deprecated). Not `expo-secure-store`, because a headless start has no JS to read it.
- `maglev_debrid.xml` is added to `plugins/withBackupRules.js` `EXCLUDES`, so Android backup never copies it. Maglev's own backup (`utils/backup/`) never sees it (it lives in Kotlin).
- Rust keeps tokens in memory only. A token reaches JS only as the key the user pastes, once, on its way to Kotlin.
- Real-Debrid keeps its refresh token and per-user client id and secret in the same store, as one text (`rdoauth1:...`). The short-lived access token lives only in Rust's memory.

## Errors and edge cases

Rust picks a code and an English message; TS shows the words below (`utils/debridCopy.ts`, `components/detail/errorActions.ts`). Every case has a way out, and every stopped job offers **Download directly** unless the torrent is already downloaded.

| Case | Service answer | Code | Message (title / body) | Actions |
|---|---|---|---|---|
| Key revoked, reset or expired | TorBox `BAD_TOKEN`, `NO_AUTH`; AllDebrid `AUTH_BAD_APIKEY`; RD error 8 after one refused refresh | `DEBRID_SIGN_IN` | TorBox signed you out / Sign in again to keep going. | Sign in again, Download directly |
| AllDebrid wants to confirm a new place | `AUTH_BLOCKED` (first time) | `DEBRID_CONFIRM` | AllDebrid wants to confirm this sign-in / Open the email AllDebrid sent you, then try again. | Try again, Download directly |
| Account closed | `AUTH_USER_BANNED` | `DEBRID_ACCOUNT_CLOSED` | AllDebrid has closed this account. | Disconnect, Download directly |
| Plan can't be used from apps | TorBox `PLAN_RESTRICTED_FEATURE`, `UPGRADE_REQUIRED` (403) | `DEBRID_PLAN_NO_APPS` | Your TorBox plan can't be used from apps / Download it directly, or switch to a paid TorBox plan. | Download directly, Remove |
| Plan doesn't allow it, premium ended | `MAGNET_MUST_BE_PREMIUM`, `FREE_TRIAL_LIMIT_REACHED` | `DEBRID_PLAN` | Your AllDebrid plan doesn't allow this. | Download directly, Remove |
| Too big for the plan | TorBox `DOWNLOAD_TOO_LARGE` (400) | `DEBRID_TOO_LARGE` | Too big for your TorBox plan / On a Free plan: "TorBox Free accounts take torrents up to 10 GB." Otherwise: over the plan's size limit. | Download directly, Remove |
| Too big for the plan (other services) | `MAGNET_TOO_LARGE`, AllDebrid status 8 | `DEBRID_PLAN` | Your AllDebrid plan doesn't allow this. | Download directly, Remove |
| Active slots full | `ACTIVE_LIMIT`, `MAGNET_TOO_MANY_ACTIVE` | `DEBRID_LIMIT` | Your TorBox account is full / All its active downloads are in use. Try again when one finishes. | Try again, Download directly |
| Daily or monthly adds used | `COOLDOWN_LIMIT`, `MONTHLY_LIMIT` | `DEBRID_LIMIT` | You've used your TorBox adds for now. | Try again, Download directly |
| Download allowance used | `DAILY_BANDWIDTH_LIMIT_EXCEEDED`, `DOWNLOAD_LIMIT_REACHED`; RD 23, 36 | `DEBRID_QUOTA` | You've used today's TorBox download allowance. | Try again, Download directly |
| Service down or busy | 5xx, 503, 429, `MAINTENANCE`, `AUTH_UNAVAILABLE`, `DOWNLOAD_SERVER_OFFLINE` | `DEBRID_UNAVAILABLE` | Status line: TorBox isn't answering. Trying again in 2 min. | (automatic) Download directly in the detail screen |
| Magnet rejected | `MAGNET_INVALID_URI`, `BOZO_TORRENT`, RD 30 | `INVALID_SOURCE` (existing) | This magnet link isn't valid. | Remove |
| Uncached and slow | TorBox `stalled (no seeds)`, AllDebrid status 0 or 1 for hours | (none, still `cloud`) | Status line: TorBox can't find anyone sharing this yet. | Download directly, Remove |
| Service gave up | AllDebrid status 5 to 15 (7: nothing in 20 min, 10: over 72 h, 15: no peers); TorBox error state | `DEBRID_FAILED` | TorBox couldn't fetch this torrent / It may have no one sharing it. | Download directly, Remove |
| Refused by name | RD 35 or HTTP 451 (later); any service's "not allowed" | `DEBRID_REFUSED` | AllDebrid refused this torrent. | Download directly, Remove |
| VPN, server or region refused | `NO_SERVER`, `MAGNET_NO_SERVER`, repeat `AUTH_BLOCKED`; RD 22 | `DEBRID_NETWORK_REFUSED` | AllDebrid doesn't allow this network / Turn off your VPN or try another network. | Retry, Download directly. With "VPN only" on, the body says: "Maglev's VPN only setting keeps you on a VPN. Download directly instead." |
| Partial files | Some files flagged (`infected`) or missing links | (per file) | Detail line: TorBox held back 1 file. | (the rest download) |
| Archives | Files are .rar or .zip | (none) | Detail line on finish: Saved as they came: 3 .rar files. | Open folder |
| Link expired mid-download | file server 403, 404, 410; `LINK_EXPIRED` | (automatic) | Status line: Getting a fresh link from TorBox. | none |
| Fresh link is a different file | `refresh_url` answers `FILE_CHANGED` | `FILE_CHANGED` (existing) | TorBox's copy of this file changed. | Start over, Remove |
| Removed on the website | `ITEM_NOT_FOUND`, `MAGNET_INVALID_ID` | `DEBRID_GONE` | This torrent is no longer on TorBox. | Send again, Download directly, Remove |
| Duplicate add in Maglev | same hash already a torrent or a job | `DUPLICATE` (existing) | Already in Transfers. | Open it |
| Already on the service | found by hash before the add | (none) | Uses that copy; never removes it afterwards. | none |
| Removed in Maglev | | | (removes the service copy only if Maglev added it) | |
| Account switched mid-job | `accountId` differs after a new sign-in | `DEBRID_OTHER_ACCOUNT` | This was sent with another TorBox account. | Send again, Remove |
| Disconnected mid-job | | (job cancelled) | Notice: Stopped 2 transfers on TorBox. | (Undo is not offered; the token is gone) |
| Couldn't remove from the service | bad token or network while removing | (none) | Detail line: It's still on TorBox. | Open TorBox |
| Unknown answer or new error code | parse failure, unknown code | `DEBRID_UNKNOWN` | TorBox answered in a way Maglev doesn't understand / Update Maglev, or download with Maglev for now. | Download directly, Copy details |
| File-host link pasted | | | Not in the first release: it stays an ordinary link download. | |

`Copy details` copies the code, the service, the HTTP status and Maglev's version. Never the token, the link or the hash.

The new codes go into `EngineErrorCode` (`MaglevEngine.types.ts`) and the boundary page's tables.

## Privacy, security and policy

### What leaves the phone

| To | What | When |
|---|---|---|
| The service | Your API key (in a header; for TorBox `requestdl`, in the URL query, which is how TorBox's API works), the magnet link or .torrent file, which files you picked, your IP address | Only for a torrent you send to it, and for sign-in and account details |
| The service's file servers | Your IP address, the direct link | While downloading |
| Peers | Nothing about this torrent, as long as you chose the service before Maglev asked peers for its info | |
| Anyone else | Nothing | |

The services see each torrent you send and the address you send it from. Real-Debrid records connections to catch account sharing **[V]**. AllDebrid refuses VPN and server addresses for some calls **[V]**.

### Logs and exports

- Rust logs a debrid call as service, endpoint name, job id, HTTP status and error code. Never the token, a URL with a query, a direct link, a magnet, a hash or a file name.
- `DebugLogRedactor` already removes queries, `Authorization` and `Bearer` values and magnets. Add: `apikey=`, `token=` and `check=` values anywhere in a line, and any saved debrid token's exact text (the redactor gets the current tokens from `DebridTokenStore` and replaces them with `[key]`).
- `Copy details` and crash reports follow the same rule.
- The job store and `maglev-downloads.json` never hold a token or a link (rule in [Link downloads it starts](#link-downloads-it-starts)).

### Policy

- In-app copy says it plainly: the service is the user's own, paid, and sees what they send. No marketing ("unlimited", "anonymous") in the app, release notes or About.
- Maglev never buys, upgrades or links to a pricing page. A plan limit is shown in plain words.
- F-Droid will likely add the **NonFreeNet** anti-feature for an app that talks to paid services (Unchained for Android has NonFreeNet and Tracking on [F-Droid](https://f-droid.org/en/packages/com.github.livingwithhippos.unchained)). See [open questions](#open-questions-and-prerequisites).
- The first draft's stance stands: a debrid service is an optional download source the user owns. The user is responsible for what they send it, as every service's terms say.

## Engine boundary changes

[handbook/engine-boundary.md](../engine-boundary.md) changes **first**, in the first code PR.

### TS bridge (`maglevEngine`)

| Method | Goes to | Returns |
|---|---|---|
| `debridAccounts()` | Kotlin | `[{service, connected, state: 'ok' \| 'sign_in', name, plan, premiumUntil \| null, isTrial}]` |
| `debridConnectStart(service)` | Kotlin → `nativeDebridSignInStart` | `{userCode, verifyUrl, expiresInSec, intervalSec}` |
| `debridConnectPoll(service)` | Kotlin → `nativeDebridSignInPoll` | `{state: 'waiting' \| 'connected' \| 'expired' \| 'denied'}`. Kotlin saves the key and strips it before answering. |
| `debridConnectCancel(service)` | Kotlin → `nativeDebridSignInCancel` | |
| `debridSaveKey(service, key)` | Kotlin → `nativeDebridCheckKey`, then save | `{name}` or `DEBRID_SIGN_IN` |
| `debridDisconnect(service)` | Kotlin | |
| `debridRefreshAccount(service)` | Kotlin → `nativeDebridAccount` | as one entry of `debridAccounts` |
| `debridCheck(service, source)` | `nativeDebridCheck` | `{cached: 'yes' \| 'no' \| 'unknown', files: [{path, size}] \| null}`. AllDebrid always answers `unknown` without a call. |
| `addDebridTorrent(source, {service, onlyFiles, folder, approved})` | `nativeAddDebridTorrent` | `{jobId}`; `DUPLICATE` with `id` |
| `debridJobAction(jobId, action)` | `nativeDebridJobAction` | `action`: `fetch`, `retry`, `cancel`, `resend` |
| `debridChooseFiles(jobId, files \| 'all')` | `nativeDebridChooseFiles` | |
| `debridToTorrent(jobId)` | `nativeDebridToTorrent` | `{torrentId}` |
| `debridRefreshLink(jobId, downloadId)` | `nativeDebridRefreshLink` | |

### JNI (Kotlin to Rust only)

`nativeSetDebridToken(service, token)` (empty string forgets it and cancels that service's jobs in the same call), `nativeDebridSignInStart`, `nativeDebridSignInPoll` (the only export whose answer holds a token; Kotlin never forwards it), `nativeDebridSignInCancel`, `nativeDebridCheckKey`, `nativeDebridAccount`, plus one export per Rust method in the table above. Rust tells Kotlin about a bad token through the snapshot (`debridAccounts[].state`), and Kotlin saves the mark.

### Snapshot

`listTorrents()` and `onTelemetry` gain `debridJobs: DebridJobSnapshot[]`:

```ts
interface DebridJobSnapshot {
  id: string;
  service: 'torbox' | 'alldebrid';
  name: string;
  phase: 'checking' | 'adding' | 'ask' | 'limit' | 'cloud' | 'choose' | 'ready'
       | 'downloading' | 'sign_in' | 'failed' | 'removing' | 'done';
  cloudProgress: number | null;   // 0..1 while the service fetches; null when unknown
  noPeers: boolean;               // the service reports nobody sharing
  files: { key: string; path: string; size: number | null; chosen: boolean; downloadId: string | null }[];
  totalSize: number | null;
  error: { code: string; message: string } | null;
  retryAtMs: number | null;
  stillOnService: boolean;        // a copy Maglev couldn't remove
  addedAt: number;
}
```

`DownloadSnapshot` gains `debridJobId?: string`. `listTorrents` also returns `debridAccounts: [{service, state}]` so Kotlin learns about a bad token without a separate call.

### Config

`NativeConfig` gains `debrid_not_cached: 'ask' | 'fetch' | 'maglev'` and `debrid_remove_done: bool`, both returned by `nativeGetEffectiveConfig`. "Download torrents with" is UI only.

### Error codes

`DEBRID_SIGN_IN`, `DEBRID_CONFIRM`, `DEBRID_ACCOUNT_CLOSED`, `DEBRID_PLAN`, `DEBRID_PLAN_NO_APPS`, `DEBRID_TOO_LARGE`, `DEBRID_LIMIT`, `DEBRID_QUOTA`, `DEBRID_UNAVAILABLE`, `DEBRID_FAILED`, `DEBRID_REFUSED`, `DEBRID_NETWORK_REFUSED`, `DEBRID_GONE`, `DEBRID_OTHER_ACCOUNT`, `DEBRID_UNKNOWN`. Sent by Rust (`debrid/`).

## Acceptance rules

The model's rules ([specs/debrid](../../specs/debrid/README.md#rules)) are the acceptance rules for the state logic. A PR that changes any action in the table there updates the model in the same PR, and `npm run models` stays green. The rest, each checkable on a phone or in the code:

1. **Off means off.** With no account connected, Maglev makes no call to any debrid host (check with a network log), shows no "Download with" choice, and the Settings row says "Off".
2. **No token outside Kotlin's store and Rust's memory.** After connecting both services, adding, downloading and restarting: the exported debug log, `Copy details`, Maglev's backup file, `maglev-debrid.json`, `maglev-downloads.json` and every `.maglev-dl.json` contain neither token, no `requestdl` URL and no direct link. (Search them for the token text.)
3. **Peers first only by choice.** With TorBox as the default, sharing a magnet to Maglev opens Add torrent without Maglev contacting any peer or tracker for it (check: no DHT or tracker traffic for that hash before the tap).
4. **Every setting reaches its code.** `debrid_not_cached` and `debrid_remove_done` show in `getEffectiveConfig()` after each change; each settings row has a `settingsIndex.ts` entry; `npm run check` passes.
5. **Every stopped job has a way out.** Each code in the error table maps to the message and actions given there, and an unknown code falls back to `DEBRID_UNKNOWN`'s.
6. **Links never shown as "Paste new link".** A debrid child download in `needs_link` never offers Paste new link.
7. **Resumes keep bytes.** A file paused for longer than the link's life resumes from its bytes when the server supports Range.
8. **Never removes what it didn't add.** A torrent already on the account before it was sent stays there after the job finishes or is removed.
9. **Limits respected.** No more than the caps in [Limits Maglev keeps below](#limits-maglev-keeps-below), checked by counting calls in a debug build's log during the phone test.
10. **Disconnect forgets.** After Disconnect, `DebridTokenStore` is empty, Rust holds no token (`debridAccounts` shows not connected after a restart), and no call reaches the service.
11. **Copy passes the voice check.** All new strings live in `constants/copy.ts` or `utils/debridCopy.ts` and pass `scripts/test-copy-voice.js`; icons are Pixelarticons through `PixelIcon`; colours come from `useTheme()`.
12. **Process death is survived.** `adb shell am kill com.maglev` in each phase brings the job back in the same phase (a downloading one in "Getting a link"), and no second copy appears on the service.

## Phone test plan

Needs a TorBox account (free covers 1 to 6) and an AllDebrid account (paid or trial; see the owner setup notes). Use only legal torrents (Linux ISOs, Blender's open movies, Internet Archive items). Test on a release-signed build. Run the device steps through the usual phone-testing setup; public notes say "Android 16", never the phone model.

| # | Steps | Expect |
|---|---|---|
| 1 | Settings → Debrid services → TorBox → Sign in with TorBox. Open TorBox, enter the code. | Row says "Connected as `<name>` · Free plan". Debug log has no key. |
| 2 | Add a popular magnet (e.g. a current Ubuntu ISO). Choose TorBox. | "Ready on TorBox" before the tap; after Download, the row goes from "Getting a link" to downloading at full speed. torbox.app shows the torrent. When done, it's gone from torbox.app ("Remove after download" on). |
| 3 | Add a rare magnet with "Ask". | Card "TorBox doesn't have this yet". torbox.app list stays empty. Tap Download directly: torrent engine starts. |
| 4 | Same rare magnet, tap Fetch it on TorBox. | Row "TorBox is fetching it · %"; Maglev closed with `adb shell am kill com.maglev`; within ~15 minutes after TorBox finishes, the download starts by itself. |
| 5 | During a TorBox download: airplane mode 2 min, then off. Then pause 3 hours, resume. | Continues from its bytes both times; no new row; status shows "Getting a fresh link from TorBox" briefly. |
| 6 | Reset the TorBox key on torbox.app while a file downloads. Add another torrent. Restart Maglev twice. | The running file finishes. The new one stops at "Sign in to TorBox again". The debug log shows one "bad token" answer. |
| 7 | Settings → AllDebrid → Sign in with AllDebrid (PIN). | Connected. |
| 8 | Send a popular magnet to AllDebrid. | Downloads; one copy on alldebrid.com while it runs; gone after. |
| 9 | Send a rare magnet to AllDebrid with "Ask". | Card asks; alldebrid.com's magnet list is already empty when it does. |
| 10 | Send a magnet to AllDebrid and turn on airplane mode the moment you tap; off after 30 s. Repeat with `am kill` right after the tap. | One copy on alldebrid.com, never two. |
| 11 | Turn on a VPN and "VPN only", send to AllDebrid. | If AllDebrid refuses: "AllDebrid doesn't allow this network" with the VPN-only body. |
| 12 | Add a torrent on torbox.app first, then send the same magnet from Maglev and remove it in Maglev afterwards. | Maglev uses it and leaves it on torbox.app. |
| 13 | A torrent with several files (e.g. a Blender open-movie pack) sent to AllDebrid. | "Ready on AllDebrid · Choose files"; pick two; only two download, into a folder named after the torrent. |
| 14 | Disconnect TorBox while a job waits on TorBox. | Confirm sheet with the count. Row removed with "Stopped 1 transfer on TorBox." No further calls (network log). |
| 15 | Export the debug log after all of the above. | No token text, no `token=`, no `apikey=`, no direct links. |
| 16 | Search the settings for "torbox", "debrid", "cache". | Each lands on its row. |

The eight counterexample checks in [specs/debrid](../../specs/debrid/README.md#on-a-phone) are part of this plan (steps 3, 4, 5, 6, 9, 10, 14, and step 2's removal).

## Work breakdown

Each step is one PR against `dev`, in order. Each leaves the app shippable; nothing appears in the UI until step 4.

| # | PR | Files | Done when |
|---|---|---|---|
| 1 | `docs(engine): debrid boundary` + Rust core and TorBox | `handbook/engine-boundary.md` (first), `native/maglev-core/src/debrid/{mod,machine,store,client,torbox,poll,signin}.rs`, `src/lib.rs`, `src/engine.rs` (snapshot, config, `hand_to_torrent`), `src/http_dl/driver.rs` (`debrid_job_id` on the record, secret-link flag, child callbacks), `src/jni.rs`, `src/config.rs`, `src/error.rs` | `machine.rs` has one arm per model action, named as in the README table; Rust builds in CI; snapshot carries `debridJobs: []` |
| 2 | Kotlin accounts and tokens | `debrid/DebridTokenStore.kt`, `debrid/DebridAccounts.kt`, `debrid/DebridWaitWorker.kt`, `NativeCore.kt`, `EngineHost.kt` (token hand-off in `headlessStart` and init, bad-token mark from the snapshot), `MaglevEngineModule.kt`, `DebugLogRedactor.kt`, notifications, `plugins/withBackupRules.js` | Sign-in works from a debug screen or adb; token survives restart; redactor test from acceptance rule 2 |
| 3 | TS bridge and types | `modules/maglev-engine/src/MaglevNativeBridge.ts`, `MaglevEngine.types.ts` (types, codes), `MaglevMockEngine.ts` (returns `debridJobs: []` and "not connected"; no fake services), `toNativeConfig.ts`, `MaglevSettingsStore.ts` | `npx tsc --noEmit` |
| 4 | Settings page and account sheet | `app/settings/debrid.tsx`, `app/(tabs)/settings.tsx` (row), `components/settings/DebridAccountSheet.tsx`, `utils/settingsIndex.ts`, `constants/copy.ts`, `components/icons.generated.ts` (`cloud`) | Steps 1, 7, 14, 16 of the phone plan |
| 5 | Add torrent, Transfers, detail | `app/add-torrent.tsx`, `components/add/DebridChoice.tsx`, `components/transfers/{model.ts,DebridCard.tsx}`, `app/(tabs)/index.tsx`, `app/debrid/[id].tsx`, `utils/debridCopy.ts`, `utils/downloadCopy.ts`, `components/detail/errorActions.ts`, share prefetch guard (`utils/shareHandoff.ts` / Kotlin prefetch) | Steps 2 to 6, 12, 15 |
| 6 | AllDebrid | `native/maglev-core/src/debrid/alldebrid.rs`, sign-in PIN in `signin.rs`, copy | Steps 7 to 11, 13 |
| 7 | Release | `handbook/feature-map.md`, `handbook/architecture.md` (the job store in "what survives"), About/README lines, release notes, a Maestro flow for the settings page and the "Off means off" check | Full phone plan on a release build |

Effort, roughly: step 1 one week, step 2 three to four days, steps 3 to 5 one and a half weeks, step 6 three days, step 7 two days. About four weeks in all.

Rules for the implementer: write the model's action names into `machine.rs` comments; keep `Debrid.tla` in step with any change; check each API call against the doc URL in [What the services offer](#what-the-services-offer) and against a real account before relying on an **[U]** field; stage files by name.

## Later

Ranked by value for effort:

| Rank | Feature | Value | Effort | Notes |
|---|---|---|---|---|
| 1 | File-host links through AllDebrid (`link/unlock`) and TorBox (`webdl`) | High: #286 names it | Medium | A job with no torrent: unlock, then the same child downloads. Add-download gets the same "Download with" choice. |
| 2 | Real-Debrid | High historically, lower now | Medium | Device sign-in with refresh, `selectFiles` before fetching (so the file pick must happen before the add), error 35 handled at add and at unrestrict. Wait for owner's call given its filtering. |
| 3 | "Ready on TorBox" marks in Search, and Watches/Auto-download sending to a service | Medium | Low to medium | TorBox `checkcached` takes 100 hashes per call. Sends every search's hashes to TorBox, so it needs its own setting, off by default. |
| 4 | Play while downloading | Medium | Low | Open the file in a player as it downloads, as for torrents (`streamUrl`). Never hand the service's link to another app. |
| 5 | Several accounts per service | Low | Medium | |
| 6 | Usenet through TorBox | Low for Maglev's users | Medium | |
| 7 | Premiumize and others | Low | Medium each | Premiumize's OAuth needs a registered client id. |

## Open questions and prerequisites

Decide before step 1:

1. **Services:** TorBox and AllDebrid in the first release, Real-Debrid later. Agree?
2. **F-Droid:** accept the likely NonFreeNet label on the one build, or keep a build without debrid for F-Droid?
3. **Defaults:** "If the service doesn't have it" = Ask, and "Remove from the service after download" = on?
4. **Closed-app checks:** check a waiting job every 15 minutes with WorkManager while Maglev is closed, or only while it runs?
5. **Disconnect:** delete unfinished files of stopped jobs (this spec), or keep the `.part` files and turn them into plain "needs link" downloads?
6. **Wi-Fi only:** should it also hold the small service calls (this spec, because it reuses the existing block), or only the file downloads?
7. **Release slot:** after the 1.4 ad-block work?

Prerequisites:

- Accounts: a TorBox Free account only tests sign-in and the cache check (it can't be used from apps); a paid TorBox plan is needed for the rest; AllDebrid needs a paid month or a trial (see the owner setup notes).
- Check the **[U]** items on a real account before step 1 merges: TorBox `mylist` and `user/me` field names, device-code poll interval, `requestdl` link life and Range support on TorBox's CDN, AllDebrid link Range support and lifetime, whether AllDebrid's trial exists.
- Not blocking: #379 ("Update link") gives "Get a fresh link from TorBox" in the menu; without it, the automatic refresh still works.

## What changed from the first draft

| First draft (PR #299) | Now | Why |
|---|---|---|
| TorBox, then Real-Debrid, then AllDebrid | TorBox and AllDebrid first, Real-Debrid later | Requests are mostly TorBox and AllDebrid; Real-Debrid now refuses many torrents by name, and needs file choice before fetching and a refresh flow. |
| Kotlin runs sign-in calls | Rust makes every service call; Kotlin stores tokens | One HTTP stack, one redactor, one rate limiter. |
| "Add" for AllDebrid and Real-Debrid was the check, with the slot used before asking | Add to look, then remove the copy before asking (`AskLeavesNothing`) | Asking while the service keeps fetching a torrent you said no to is a surprise and uses your slot. |
| No process death in the model | `AndroidKillsMaglev` / `MaglevStarts`, `sent` saved before an add (`OneCopy`) | rdt-client's duplicate-add bug; an add's answer can be lost. |
| Torrent never removed from the service | "Remove from the service after download" (on), only after the files are done (`KeepUntilDone`), and only copies Maglev added | TorBox free has one slot; removing early breaks fresh links. |
| Bad-token mark in memory | Saved with the token | Without it a restart calls again with a dead token. |
| `DEBRID_*` codes | Same idea, extended (confirm by email, quota, gone, other account, unknown) | AllDebrid's `AUTH_BLOCKED`, TorBox's bandwidth allowance, account switches, API changes. |
| Magnet resolved through peers before choosing | The choice comes first; a service download never asks peers | Otherwise peers see you anyway, which defeats one reason to use a service. |
| "Download directly instead" from a cancelled job | Rows removed on Disconnect with a notice | The token is gone, so the job can't do anything else. |

## What other clients taught us

From reading [Debrid Media Manager](https://github.com/debridmediamanager/debrid-media-manager), [rdt-client](https://github.com/rogerfar/rdt-client), [decypharr](https://github.com/sirrobot01/decypharr), [ResolveURL](https://github.com/Gujal00/ResolveURL), [Torrentio](https://github.com/TheBeastLT/torrentio-scraper) and [MediaFusion](https://github.com/mhdzumair/MediaFusion):

Copy:

- Device code and PIN first, key paste second (ResolveURL does PIN with a countdown).
- TorBox `checkcached`; treat "no answer" as unknown, never as "not cached" (DMM `torboxCache.ts`).
- AllDebrid: add, read `ready`, delete a miss (ResolveURL, DMM).
- Look up by hash before adding (MediaFusion); treat TorBox "already queued" as found ([rdt-client #1043](https://github.com/rogerfar/rdt-client/issues/1043)).
- AllDebrid ready only when every file has a link ([decypharr #449](https://github.com/sirrobot01/decypharr/issues/449)).
- Show plain messages, never the service's raw text, which can hold credentials (DMM `allDebridApiError.ts`).
- Remove finished items so slots free up ([rdt-client #987](https://github.com/rogerfar/rdt-client/issues/987)).
- `allow_zip=false` on TorBox so files come one by one ([decypharr #515](https://github.com/sirrobot01/decypharr/issues/515)).

Avoid:

- Blind add retries ([rdt-client #905](https://github.com/rogerfar/rdt-client/issues/905)).
- Open-ended Range requests on TorBox ([decypharr #472](https://github.com/sirrobot01/decypharr/issues/472)).
- Whole-list `bypass_cache` sweeps on TorBox ([decypharr #415](https://github.com/sirrobot01/decypharr/issues/415)).
- Trusting fixed link lifetimes; fetch a fresh link on failure instead.
- Strict parsing: Real-Debrid has changed response shapes before ([rdt-client #545](https://github.com/rogerfar/rdt-client/issues/545)).

## Owner decisions (2026-12-02)

All recommendations approved:

1. TorBox and AllDebrid first; Real-Debrid later.
2. F-Droid's NonFreeNet label is accepted; there is no separate build without debrid.
3. Defaults: "Ask" when the service doesn't have the torrent; "Remove from the service after download" on.
4. While Maglev is closed, a waiting job is checked every 15 minutes (WorkManager), only while a job waits.
5. On Disconnect, unfinished files are kept and Maglev asks; nothing is deleted silently.
6. Wi-Fi only holds the downloads, not the small calls to the service.
7. Release: after 1.4.
