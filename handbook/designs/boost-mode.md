# Boost: use Wi-Fi and mobile data together

Issue: #515. Links and video sites (units 1 to 4) and torrents (unit 5) are being built. This page is the design the code follows. Where it says "must", a pull request that breaks it will not be merged.

The rules that involve Android, Kotlin and Rust acting at once (a VPN coming up, the data limit across Android closing Maglev, a part refused on mobile data) are modelled in [specs/boost-mode/](../../specs/boost-mode/README.md).

## Contents

1. [The problem](#the-problem)
2. [What it does](#what-it-does)
3. [What it does not do](#what-it-does-not-do)
4. [The setting and the limit](#the-setting-and-the-limit)
5. [How mobile data is held and released](#how-mobile-data-is-held-and-released)
6. [Link downloads](#link-downloads)
7. [Video sites](#video-sites)
8. [Torrents](#torrents)
9. [States](#states)
10. [Counting mobile data](#counting-mobile-data)
11. [Battery and heat](#battery-and-heat)
12. [What Transfers and the notification show](#what-transfers-and-the-notification-show)
13. [Failures](#failures)
14. [Android closing Maglev](#android-closing-maglev)
15. [Is a model worth it](#is-a-model-worth-it)
16. [Ten ways it breaks](#ten-ways-it-breaks)
17. [Screens and the proposed wording](#screens-and-the-proposed-wording)
18. [Boundary changes and where the code goes](#boundary-changes-and-where-the-code-goes)
19. [Acceptance rules](#acceptance-rules)
20. [Phone checks](#phone-checks)
21. [Open questions](#open-questions)
22. [The connector spike](#the-connector-spike)
23. [Work split](#work-split)

## The problem

On a slow Wi-Fi line, a phone with good mobile signal has a second connection sitting idle. Apps like Ketch and Plexo show the two speeds add up: 12 MB/s on Wi-Fi plus 12 MB/s on mobile data is about 24 MB/s for one file, as long as the file comes in parts. Maglev already downloads files in up to 32 parts, so it can send some of them over mobile data.

One connection always stays on one network. A download in one piece, or a server that allows one connection, gets nothing from Boost.

## What it does

With **Boost** on, while the phone is on Wi-Fi and something is downloading:

- Maglev asks Android to keep mobile data up next to Wi-Fi (`ConnectivityManager.requestNetwork` for a cellular network).
- **Link downloads** fetch some of their parts over mobile data. Each network gets its own connections, so Wi-Fi keeps every connection it had.
- **Video sites** do the same, for files and for streams that come in pieces. A link that works from one address only falls back to Wi-Fi for that download.
- **Torrents** open some extra peer connections over mobile data, for downloading only. Nothing is ever uploaded over mobile data.
- Mobile data Boost uses is counted against a limit, which is on by default. At the limit Boost pauses and Wi-Fi carries on.
- Boost is off while a VPN is on, while roaming, while a proxy is set, with Data Saver or battery saver on, and when the phone is hot.
- When downloads finish or pause, Maglev lets mobile data go after 30 seconds.

## What it does not do

- It does not speed up one connection. A download in one part, or a site that allows only one connection, gets no faster.
- It does nothing on mobile data alone. Boost adds mobile data to Wi-Fi; without Wi-Fi there is nothing to add to.
- It does not upload over mobile data, accept incoming peers on mobile data, or announce the mobile address to trackers.
- It does not touch the browser, search, the yt-dlp read of a video page, feeds or updates. Only the bytes of a download.
- It does not replace **Wi-Fi only**. With Wi-Fi gone, downloads follow the Wi-Fi only setting as they do today, and Boost stops.

## The setting and the limit

Settings › Speed and sharing, a **Boost** section under the speed limits. (Boost mode first sat on the Network page and moved here before 1.5 shipped.)

| Setting | Saved as | Default | Reaches |
|---|---|---|---|
| Boost | `network.boost.enabled` | off | Kotlin `BoostController` through `setNetworkPrefs` |
| Mobile data limit | `network.boost.limitMb`: any whole MB from 50 to 1,000,000, or 0 (No limit) | 1000 | Rust `boost::set_limit` through Kotlin |
| Count per | `network.boost.period`: `'day'` or `'month'` | `'day'` | Rust `boost::set_limit` |

- Boost is off by default, as #515 asks. The limit is on by default. The limit is a typed amount with an MB / GB / TB unit button and an on/off switch. Off is "No limit" (saved as 0, like speed and seeding limits), for plans with unlimited mobile data: Boost never stops for data used, the count still runs so a limit can be chosen again, and the Per day / Per month rows and the progress bar are hidden. Rust treats `limit_bytes` 0 as no cap and reports it back as 0.
- A day starts at local midnight. A month starts on the 1st. The count is kept per period (see [Counting mobile data](#counting-mobile-data)).
- **Used** shows what Boost used this period: "312 MB of 1 GB used today". A **Reset count** text button sets it to 0, for someone whose plan just renewed.
- With **Only download over a VPN** on, Boost can never run (it is off while a VPN is on, and nothing downloads without one). The Boost toggle is then disabled, with the caption "Boost can't run while Only download over a VPN is on."
- With the SOCKS5 proxy on (Network › Advanced), the toggle is disabled with "Boost can't run while a proxy is set." Boost would send some parts around the proxy.
- Turning Boost on shows a one-time sheet (a `Sheet`, not a dialog) that says what it costs: "Boost uses your mobile data and more battery while it runs. It stops at your limit, while roaming, and while a VPN is on." Buttons: **Turn on** (primary) and **Cancel**. The sheet shows once per install; later toggles do not ask again.
- Backup and restore carry all three. A backup without them reads as off, 1 GB, a day.

**Search entries** in `utils/settingsIndex.ts`:

| Entry id | Title | Keywords | Subtitle |
|---|---|---|---|
| `speed-boost` | Boost | boost, speed up, faster, wifi and mobile data, both networks, combine, dual, bonding, download booster | Speed and sharing |
| `speed-boost-limit` | Mobile data limit | data cap, limit, mobile data, cellular, per day, per month, used | Speed and sharing › Boost |

## How mobile data is held and released

A new Kotlin class, `KT/network/BoostController.kt`, owns the decision. It runs `evaluate()` under one lock whenever any input changes, and nowhere else.

Boost wants mobile data when **all** of these hold:

| Input | Where it comes from |
|---|---|
| The Boost setting is on | settings push |
| Something is downloading: a link download, a video download or a torrent that is not finished, not seeding only, not paused | the engine's transfer summary, already sent to the service for the notification |
| The default network is Wi-Fi or Ethernet, validated, not a VPN | `NetworkGovernanceManager` (already tracks `vpn`, `validated`, `captivePortal`) |
| No VPN was on in the last 60 seconds | `BoostController`'s own clock |
| No proxy is set | settings push |
| Data Saver is off for Maglev (`ConnectivityManager.getRestrictBackgroundStatus()` is not `ENABLED`) | read on each evaluate, and on `ACTION_RESTRICT_BACKGROUND_CHANGED` |
| Battery saver is off (`PowerManager.isPowerSaveMode`) | `ACTION_POWER_SAVE_MODE_CHANGED` |
| The phone is not hot (thermal status below `THERMAL_STATUS_SEVERE`) | `PowerManager.addThermalStatusListener` |
| The limit is not reached | the engine's `boost` event |

When it wants mobile data and holds no request, it calls:

```kotlin
cm.requestNetwork(
    NetworkRequest.Builder()
        .addTransportType(NetworkCapabilities.TRANSPORT_CELLULAR)
        .addCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)
        .addCapability(NetworkCapabilities.NET_CAPABILITY_NOT_ROAMING)
        .build(),
    callback,
)
```

- `NOT_ROAMING` in the request means Android never hands Maglev a roaming network. If the phone starts roaming, the network stops matching and the callback gets `onLost`.
- `onAvailable` alone is not enough. Maglev uses the network only once `onCapabilitiesChanged` says `NET_CAPABILITY_VALIDATED` (the carrier's network reaches the internet, not a top-up portal) and `NOT_ROAMING`. Then it calls `NativeCore.setBoostNetwork(network.networkHandle)`.
- `onLost`, a capability change that drops `VALIDATED` or `NOT_ROAMING`, or any input above turning false: `NativeCore.setBoostNetwork(0)` first, then `unregisterNetworkCallback`. Setting the handle to 0 stops every mobile connection (see the registry below) before the call returns.
- Release when idle: when "something is downloading" turns false, Maglev waits 30 seconds before it lets go, so a queue that starts the next download a moment later does not drop and re-request mobile data. Any other input turning false releases at once.
- At most one request is held at a time. Android allows 100 per app; requesting and releasing at most once per 10 seconds (the 30-second idle wait, plus a 10-second floor between a release and the next request) keeps far below it.
- New permission: `CHANGE_NETWORK_STATE`. It is granted at install, with no prompt, and is allowed on F-Droid.

### The registry in Rust

A new module, `native/maglev-core/src/boost.rs`:

- `HANDLE`: the mobile network handle, 0 for none.
- A **registry** of every live mobile connection, each with a cancel token.
- `connect_on(addr)`: under the registry lock, read `HANDLE`; if it is 0, refuse; otherwise add an entry to the registry. Only then make the socket (`socket2`), call `android_setsocknetwork(handle, fd)` and connect. The entry is removed when the connection ends.
- `set_network(0)`: under the registry lock, set `HANDLE` to 0 and cancel every entry, including connections still connecting. A cancelled task drops its socket at its next await.
- Names are looked up on mobile data with `android_getaddrinfofornetwork`, so DNS goes the same way as the bytes.

The order matters. The model shows two shortcuts fail: clearing the handle without cancelling (open sockets keep going around a new VPN), and registering a connection only once it is open (a connect in flight when the VPN comes up misses the cancel). See [Is a model worth it](#is-a-model-worth-it).

`SO_BINDTODEVICE` and binding to a source address are not used: on Android a network can have more than one interface (464xlat on IPv6-only carriers), and the system picks the network from a socket mark that `android_setsocknetwork` sets.

## Link downloads

The split machinery already exists (`http_dl/driver/segments.rs`): a file of 8 MiB or more, from a server that answers a range request with 206 and has a strong validator, is cut into parts, and each part writes at its own offsets.

### Connections per network

- Wi-Fi keeps the number of connections it has today (the Parts setting, `downloadParts`).
- Mobile data gets its own connections on top: half the Wi-Fi number, at least 1, at most 4. A download set to 8 parts runs 8 on Wi-Fi and 4 on mobile data.
- Servers that limit connections per address see two addresses, so they allow both. The 429/503 connection cap the code already learns is kept **per network**: a refusal on mobile data lowers the mobile cap only.

### Which part goes where

Today a download plans one part per connection. With Boost on, a download that is split plans up to twice as many parts as it has connections (still at most 32, each at least 1 MiB), and keeps them in a queue. Each free connection takes the next part from the queue, whichever network it is on. So the faster network simply takes more parts.

Two rules stop the slower network from holding up the end:

- A mobile connection does not take a part when fewer parts are waiting than mobile connections are running.
- When Wi-Fi has nothing left to take and a mobile part has more than 4 seconds of work left at its current speed, the mobile part stops at the byte it reached, and the rest becomes a new part in the queue. The sidecar's `{start, end, pos}` list already describes this: the old part's `end` becomes its `pos`, and the new part starts there.

### A download that does not split

A file under 8 MiB, a server without ranges or validators, or `split_off` set from an earlier refusal: nothing goes over mobile data. The download behaves exactly as today.

### Parts the server refuses on mobile data

Today any 401, 403, 416, mismatched range or changed validator on a part sets `split_off` and the download continues on one connection. With Boost, the same answers **on a mobile part** mean "this server treats the two addresses differently", not "this server can't do parts":

1. The download's new `boost_off` flag is set and written to its sidecar.
2. Every mobile task of that download is cancelled.
3. Each of its parts goes back to the queue once its task has ended, and Wi-Fi continues them from the byte they reached.
4. `split_off` is not set. The download keeps all its Wi-Fi connections.
5. If Wi-Fi then gets the same answer for the same part, it is today's path: `split_off`, or the existing expired-link handling.

A body of the wrong length, a 200 instead of 206, or a 302 to another host on a mobile part (a carrier portal, a data top-up page) counts the same as a 403.

The part must never get a Wi-Fi task while its mobile task is still running. Step 3 waits for the task to end; the model's `HandOverAtOnce` design shows what goes wrong without the wait.

### Downloads Boost skips from the start

| Download | Why |
|---|---|
| A debrid download (`source.kind = debrid`) | Debrid services watch for one account used from two addresses at once and may lock it. |
| Any download with a cookie or `Authorization` header (sign-in sites, links from the browser with cookies) | A session seen from two addresses can be signed out or flagged. |
| A host on the skip list in `boost.rs`: `googlevideo.com`, `*.googleusercontent.com` (signed per address with `ip=`) | Would 403 on every mobile part. |
| A download whose sidecar has `boost_off` | Already refused once. |

## Video sites

yt-dlp only reads the page; Maglev's Rust downloader fetches the bytes. So:

- **A single file** (progressive MP4, WebM, an audio file): exactly as link downloads.
- **Streams that come in pieces** (HLS, DASH): the stream runner fetches 1 to 12 pieces at once. With Boost, the same rule as parts: each network has its own fetch slots (mobile: half, at least 1, at most 4), and each free slot takes the next piece. A piece refused on mobile data is fetched again on Wi-Fi and the stream download gets `boost_off`.
- **YouTube** links are signed for one address and are on the skip list, so YouTube downloads never use mobile data. Many other sites work.
- The page read stays on the default network. Reading through mobile data would only move the address problem to Wi-Fi.

The Transfers line can tell people "This site works on one connection", see [What Transfers and the notification show](#what-transfers-and-the-notification-show).

## Torrents

A patch to the vendored librqbit (`src/maglev_mobile.rs`, the peer adder and peer handler in `src/torrent_state/live/mod.rs`, `stream_connect.rs`, `peer_connection.rs`, `listen.rs`), listed in `MAGLEV_PATCH.md` (hunks M1-M8). The app side is `native/maglev-core/src/boost_torrent.rs`.

- **Through the relay, outgoing only, TCP only.** A mobile peer is a SOCKS5 connection to Boost's relay (`relay_url`), whose upstream socket comes from `connect_on`. So a torrent peer registers, is cancelled by `setNetwork(0)` and is counted against the limit (both ways, before the bytes move) in exactly the same place as a link part. uTP stays on Wi-Fi (it would need a second UDP socket bound to mobile data).
- **Extra, not instead.** Each torrent has its own mobile slots: a quarter of its peer limit, 1 to 8, and at most 20 across the session, outside the per-torrent peer limit. An address goes to a mobile slot only when Wi-Fi has no room for it right now (its peer limit or half-open cap is full), so Wi-Fi never ends up with fewer peers.
- **Seeds first.** A mobile peer that is not a seed and keeps us choked for 60 seconds is dropped, and its slot goes to the next address (the dropped peer may come back later over Wi-Fi). Peers that are not seeds share mostly with peers that upload to them, and a mobile peer never uploads, so seeds are where the gain is.
- **Never upload.** Each peer connection is tagged with its network (`ConnectionKind::Mobile`). A mobile peer is never sent an unchoke, its piece requests are dropped (and counted), piece data is never written to it, it is offered no metadata (`ut_metadata` id 0) and is sent no PEX. Messages we need (interested, requests, have, our bitfield) still go out; they are small and counted.
- **No incoming peers on mobile data.** While Boost holds mobile data, an accepted TCP connection whose socket mark carries the mobile network's id is closed at once: Android marks incoming packets with their network's id, and an accepted socket takes that mark.
- **Listener, DHT, trackers, LSD and PEX stay on Wi-Fi.** Trackers only learn the Wi-Fi address; our listen port is not advertised in the extended handshake.
- **Private torrents are skipped** (the `private` flag). A private tracker may treat a second address it was never told about as account sharing.
- **Seeding only** does not count as "something is downloading". A torrent that has finished never uses mobile data.
- `set_network(0)` cancels mobile peers through the same registry as link parts (the relay closes the socket). Pieces in flight on them are re-requested from other peers; a piece is only kept after its hash checks out, so nothing half-written is kept. A finished torrent lets its mobile peers go within 5 seconds.
- **Counts.** The torrent page shows **Peers** as `48/120`, with `6 on mobile data` on a small line under it. Piece bytes from mobile peers go to the mobile side of the timing row whatever the default network is, counted when their piece passes its check (a piece can arrive over several engine passes).

Gains vary more than for links. A torrent limited by the swarm (few seeds, slow peers) gains nothing from a second line; a well-seeded torrent on slow Wi-Fi gains the most.

## States

What Boost is doing, as `BoostController` sees it. One state at a time, shown in Transfers and the notification (next sections).

| State | When | Mobile data |
|---|---|---|
| **Off** | Boost setting off | not requested |
| **Idle** | On, but nothing to boost: nothing downloading, or not on Wi-Fi | released (after 30 s if downloads just stopped) |
| **Waiting for mobile data** | Wants it; Android has not handed over a validated, not-roaming network yet | requested |
| **Boosting** | Handle set in Rust | in use |
| **Paused: limit reached** | The count reached the limit for this period | released |
| **Off: VPN** | The default network is a VPN, or one was in the last 60 s | released |
| **Off: roaming** | `TelephonyManager.isNetworkRoaming()`, or the request lost `NOT_ROAMING` | released |
| **Paused: battery saver**, **Paused: phone is hot**, **Off: Data Saver**, **Off: proxy** | the matching input | released |

| From | Event | To |
|---|---|---|
| Off | setting turned on | Idle |
| any | setting turned off | Off |
| Idle | a download runs on Wi-Fi | Waiting for mobile data |
| Waiting | validated, not-roaming mobile network available | Boosting |
| Waiting | 20 s with no network | Waiting (the text changes to "Mobile data isn't available", see below); the request stays |
| Boosting | mobile network lost | Waiting |
| Boosting, Waiting | nothing downloading for 30 s, or Wi-Fi gone | Idle |
| Boosting, Waiting | limit reached | Paused: limit reached |
| Paused: limit reached | new day or month, Reset count, or a higher limit chosen | Idle, then on as usual |
| Boosting, Waiting, Idle | a VPN becomes the default | Off: VPN |
| Off: VPN | no VPN for 60 s | Idle |
| Boosting, Waiting, Idle | roaming | Off: roaming |
| Off: roaming | roaming ends | Idle |
| Boosting, Waiting | battery saver, heat, Data Saver, proxy | the matching state |
| the matching state | that input clears (heat: below `THERMAL_STATUS_MODERATE`) | Idle |
| any | Android closes Maglev | gone; on restart, evaluated from scratch |

Every move out of Boosting calls `setNetwork(0)` first.

## Counting mobile data

- **What counts.** Every byte read from or written to a socket opened by `connect_on`, both ways, for links, video pieces and torrent peers, plus 3% for packet headers the carrier also counts. TLS and HTTP headers are inside those bytes already. Mobile data Maglev uses because Wi-Fi is gone (the normal behaviour without Wi-Fi only) is **not** counted: the limit is Boost's own.
- **Where it lives.** `boost.json` in the engine's state folder: `{"period": "2026-12-05", "used": 327155712}` (the period is the local date, or `"2026-12"` for a month).
- **Written before it is spent.** Tasks spend from a lease. When the lease runs out, `boost.rs` writes `used + 16 MiB` (or up to the limit, if less is left) to `boost.json` with fsync and rename, and only then hands out the 16 MiB. A task without lease waits for one; at the limit it stops. So if Android closes Maglev, the count on disk is never lower than what was used: at worst up to 16 MiB of an unspent lease is counted as used. The model's `CountAfterSpend` design shows the opposite order passes the limit.
- **Shown.** The count shown in Settings and Transfers is the lease-free number in memory (what was really used) while Maglev runs, and the number on disk after a restart.
- **New period.** On each lease and once a minute, the period key is compared with today's. If today's is later, the count starts again at 0. If the clock went back (today's key is earlier), the count is kept: a clock change never hands out a fresh limit.
- **Limit lowered below what was used.** Boost pauses at once.
- **Reset count** writes 0 for the current period.

Android's own data usage screen shows Maglev's mobile data too. It will show more than Boost's count when downloads also ran on mobile data without Wi-Fi.

## Battery and heat

The mobile radio stays in its high-power state while bytes move on it, and the phone downloads on two radios. So:

- Boost releases mobile data 30 seconds after downloads go idle, and at once on every other reason to stop.
- Battery saver pauses Boost. The existing battery cut-off rule pauses all transfers below its level, so Boost with them.
- Heat: at `THERMAL_STATUS_SEVERE` Boost pauses; it comes back below `THERMAL_STATUS_MODERATE`, so it does not flap at the edge.
- The Settings caption says it uses more battery, and the first-time sheet says it once.

Charging-only Boost is not in this design (see [Open questions](#open-questions)).

## What Transfers and the notification show

### Transfers

A strip above the transfer list, under the rule banners (`BlockBanner`), only while Boost is on **and** something is downloading on Wi-Fi. When nothing is downloading the strip is gone; Boost has nothing to say.

It is one row on `colors.surface` with a 1px `colors.border` hairline and `radius.lg`, like a card: a 20 dp Pixelarticons icon, a title, one muted line in `type.mono` where it carries numbers, and at most one text button. No coloured edge, no dot, no animation.

| State | Icon | Title | Line | Button |
|---|---|---|---|---|
| Boosting | `boost` (zap) | Boost on | `↓ 6.1 MB/s on mobile data · 312 MB of 1 GB today` | Stop |
| Waiting, first 20 s | `boost` | Boost is starting | Waiting for mobile data | Stop |
| Waiting, after 20 s | `boostOff` (zap-off) | Mobile data isn't available | Turn on mobile data to boost. | (none) |
| Paused: limit reached | `boostOff` | Boost paused | You've used today's 1 GB. Wi-Fi carries on. | Change limit |
| Off: VPN | `boostOff` | Boost is off while a VPN is on | Your VPN keeps your address hidden. | (none) |
| Off: roaming | `boostOff` | Boost is off while roaming | (none) | (none) |
| Paused: battery saver | `boostOff` | Boost paused | Battery saver is on. | (none) |
| Paused: phone is hot | `boostOff` | Boost paused | Your phone is warm. Boost comes back when it cools. | (none) |
| Off: Data Saver | `boostOff` | Boost is off | Data Saver is on for Maglev. | Open settings |

- **Stop** turns Boost off for the downloads running now. It comes back on its own the next time downloads start from idle. To turn it off for good, use Settings. (See [Open questions](#open-questions).)
- **Change limit** opens Settings › Network with the limit in view.
- The month wording replaces "today's" with "this month's", and "today" with "this month".

On a transfer:

- The status line stays as it is. A card does not change height or gain a badge for Boost.
- A link download's page shows **Connections** as `12`, with `4 on mobile data` on a small line under it (the cell is too narrow for both on one line). Its timing row already splits Wi-Fi and mobile bytes (`bytesWifi`, `bytesMobile`), and Boost's bytes are added to the mobile side.
- A torrent's page shows **Peers** as `48`, with `6 on mobile data` on a small line under it.
- A download Boost skipped or that was refused on mobile data shows, on its page under Connections, one muted line: "This site works on one connection, so it stays on Wi-Fi." Nothing on the card.

### The notification

The ongoing Transfers notification (`Notifications.ongoing`) gets two additions while Boost is on and something downloads:

- **Sub-text** (`setSubText`, shown in the notification's header line): `Boost · 312 MB of 1 GB today`; `Boost paused · limit reached`; `Boost off · VPN on`; `Boost off · roaming`; `Boost paused · battery saver`; `Boost paused · phone is warm`; `Boost · waiting for mobile data`.
- **Stop boost** action while Boosting or Waiting, the same as Stop in Transfers. The notification already has Pause all and Shut down; Resume all and Pause all never show together, so there are at most three actions.

The title, the content text (percent, speed, time left) and the progress bar do not change. The speed shown is the total of both networks.

No new channel and no alert. Reaching the limit is not a problem to report; the sub-text and the Transfers strip say it.

## Failures

| What happens | What Boost does | What the person sees |
|---|---|---|
| A mobile part gets 401, 403, 410, a changed validator, a wrong length, a 200 for a range, or a redirect to another host | The download gets `boost_off` (on disk), its mobile tasks stop, the parts continue on Wi-Fi from where they were | The download page line "This site works on one connection, so it stays on Wi-Fi." The download is not slowed beyond losing the mobile part. |
| The same part then fails on Wi-Fi too | Today's handling: `split_off`, expired link, Change link | As today |
| A 429 or 503 on a mobile part | Lowers the mobile connection cap for that download only, as the code does today per download | Nothing |
| Mobile data drops (signal, airplane mode, data turned off) | The mobile sockets break; their parts go back to the queue; Wi-Fi takes them; state Waiting | Strip "Boost is starting" then, after 20 s, "Mobile data isn't available" |
| Wi-Fi drops while boosting | Android makes mobile data the default. Boost stops (not on Wi-Fi). Downloads follow Wi-Fi only as today | Strip goes; the usual "Waiting for Wi-Fi" if Wi-Fi only is on |
| `requestNetwork` throws (`SecurityException` on a build without the permission, or the per-app request limit) | Boost stays Idle, logs once, tries again on the next evaluate after 60 s | Strip "Mobile data isn't available" |
| `android_setsocknetwork` fails on a socket (`EPERM` under a VPN that does not allow bypass, `ENONET`) | That connection is not opened; the part stays on Wi-Fi. Three failures in a row: `setNetwork(0)` and Waiting | Strip "Mobile data isn't available" |
| The mobile network is up but not validated (top-up portal, no credit) | Never used; Waiting | Strip "Mobile data isn't available" after 20 s |
| Mobile data is much slower than Wi-Fi | The queue gives it fewer parts; the tail rule hands its remainder back | Nothing; the download is not slower than without Boost |
| A torrent mobile peer chokes us for 60 s | Dropped, another tried | Nothing |

## Android closing Maglev

- **Mobile sockets** die with the process. **The request** for mobile data is dropped by Android when the process dies (its binder goes away), so mobile data is not held by a dead Maglev.
- **Parts** are already saved in the sidecar as `{start, end, pos}`. Which network a part was on is in memory only, and does not need to be saved: after the restart every part is in the queue, and each network takes parts as usual.
- **`boost_off`** is in the sidecar, so a download refused on mobile data stays on Wi-Fi after a restart.
- **The count** is on disk before it is spent (see [Counting mobile data](#counting-mobile-data)), so a restart never allows more than the limit.
- **The state** is not saved. On restart, `BoostController` evaluates from scratch, after the engine is up, with a fresh request if Boost is wanted.
- **Force stop** or **Shut down**: the same, and nothing restarts until Maglev is opened.

## Is a model worth it

Yes. Three actors move at once: Android (VPN, roaming, mobile data, closing Maglev), Kotlin (hearing about it on a callback thread a moment later) and Rust (each part a task). Four of the rules depend on which order their steps land in:

1. A VPN coming up while a part is connecting on mobile data. A socket bound to mobile data goes around the VPN.
2. The limit across Android closing Maglev between spending bytes and writing the count.
3. A 403 on mobile data handing the part to Wi-Fi while the mobile task still writes.
4. Mobile data held when nothing downloads, or at the limit.

The model is [specs/boost-mode/BoostMode.tla](../../specs/boost-mode/BoostMode.tla), with one design that passes and four that were rejected:

| Design | Result |
|---|---|
| `BoostMode.cfg` (this design) | All rules hold in all 73,008 states. |
| `ClearOnly.cfg`: on a VPN, only forget the handle | `NothingOnMobileWhenUnsafe` breaks in 4 steps. |
| `RegisterAfterConnect.cfg`: a connection joins the cancel list once open | `NothingOnMobileWhenUnsafe` breaks in 4 steps. |
| `CountAfterSpend.cfg`: count in memory, write it every few seconds | `UnderLimit` breaks in 11 steps. |
| `HandOverAtOnce.cfg`: Wi-Fi takes a refused part at once | `OneWriter` breaks in 4 steps. |
| `UnchokeMobile.cfg`: a torrent peer on mobile data is treated like any other (unchoked, requests served) | `NoUploadOnMobile` breaks in 2 steps. |

The model has one torrent with one mobile peer next to the link parts: it registers, spends and is killed like a part, may be private, finishes, and is asked to upload (`NoUploadOnMobile`, `PrivateStaysOnWifi`). The speed share between networks, the tail rule, torrents' seed preference and the strip's wording do not change what is allowed, so they stay out of the model.

## Ten ways it breaks

A nemesis pass over the first draft. Each row says how it breaks and what this design does about it. The fixes are already folded into the sections above.

| # | How it breaks | What the design does |
|---|---|---|
| 1 | **The VPN leak.** A VPN comes up while parts run on mobile data. Sockets bound to mobile data keep going around the VPN and show your real address. A part still connecting at that moment slips through a cancel that only covers open sockets. | `setNetwork(0)` cancels every registered connection, and a connection registers under the same lock that reads the handle, before it connects (`ClearOnly` and `RegisterAfterConnect` show both shortcuts fail). Boost also waits 60 s after a VPN drops before it starts, so an always-on VPN reconnecting does not open a gap. The moment between the VPN coming up and Android telling Maglev cannot be closed by any app; it is milliseconds, and the design says so rather than claim otherwise. With Only download over a VPN on, Boost is disabled outright. |
| 2 | **The limit passed after Android closes Maglev.** Counted in memory, written later: the restart reads an older count and spends again. | Leases written to disk before they are spent (`CountAfterSpend` fails, the shipped design holds). The cost is counting up to 16 MiB too much once per restart. |
| 3 | **The limit counts less than the carrier.** Payload-only counting misses headers and upload, so a 1 GB limit costs 1.06 GB on the bill. | Both directions are counted, at the socket, plus 3% for packet headers. |
| 4 | **IP-locked links.** A link signed for the Wi-Fi address answers 403 on mobile data, and today's code would set `split_off` and drop the whole download to one connection. | A refusal on a mobile part sets `boost_off` instead, keeps every Wi-Fi connection, and hands the parts back only after their mobile tasks end (`HandOverAtOnce` fails). YouTube and other per-address hosts are skipped up front. |
| 5 | **Wrong bytes on mobile data.** A carrier top-up page, a portal redirect, or a CDN that serves another version of the file to another region answers with 200 or a different body, and its bytes are written into the file. | Mobile data is used only once Android validates it. Every part answer is checked against the range and the strong validator the download started with (the split already requires one); anything that does not match is treated like a 403, and its bytes are not written. |
| 6 | **Accounts flagged for sharing.** Debrid services and signed-in sites see one account from two addresses at once and lock it. | Debrid downloads, and any download with a cookie or `Authorization` header, skip Boost entirely. Private torrents are skipped too. |
| 7 | **Roaming abroad.** The phone crosses a border mid-download, and mobile data now costs per megabyte. | `NOT_ROAMING` is part of the request, so Android drops the network for Maglev the moment it roams, which cancels everything through `setNetwork(0)`. `isNetworkRoaming()` is checked before requesting, too. |
| 8 | **Battery drain and heat.** Two radios on for a long download, the phone gets hot, and mobile data is held up after the downloads end. | Released 30 s after idle and at once for any other reason. Battery saver and `THERMAL_STATUS_SEVERE` pause it, with a gap before it comes back. |
| 9 | **Slower, not faster.** Mobile data is slower than Wi-Fi and holds the last part, so the file finishes later than without Boost. Or the mobile connections take Wi-Fi's place. | Mobile gets extra connections on top of Wi-Fi's, never instead. Parts come from a queue, the faster network takes more, mobile does not take the last parts, and a slow mobile part's remainder is handed back. A torrent's mobile peers are extra too, and prefer seeds. |
| 10 | **Other apps using Maglev's mobile line.** A local relay on 127.0.0.1 that sends traffic out on mobile data would let any app on the phone use it to get around its own limits, or around a VPN. | No relay. Link parts connect through `connect_on` directly, using reqwest's connector hook (see [How link parts reach mobile data](#how-link-parts-reach-mobile-data) for the fallback). If the fallback relay is ever needed, it takes a random user name and password per run (SOCKS5 with RFC 1929), so no other app can use it. |

Also checked and handled above: Wi-Fi dropping mid-boost (Boost stops, Wi-Fi only behaves as today), mobile data turned off (Waiting, then "Mobile data isn't available"), Data Saver (off), a proxy (off), dual SIM (Android hands over the default data SIM), the clock going back (the count is kept), and the 100-request limit (one request, at most one change every 10 s).

## Screens and the proposed wording

All strings go in `constants/copy.ts` (`networkCopy.boost`) and the Kotlin mirror for the notification (`Notifications.kt`, `BoostText`). Wording below is proposed for the owner's review. The mockups are in the pull request.

### Settings › Speed and sharing, Boost card

| Element | Text |
|---|---|
| Row title | Boost |
| Row subtitle | Use Wi-Fi and mobile data together for faster downloads. |
| Caption under the card (on) | Some parts of each download come over mobile data. It uses more battery, and stops at your limit, while roaming and while a VPN is on. |
| Chip group label | Mobile data limit |
| Chips | 250 MB, 500 MB, 1 GB, 2 GB, 5 GB |
| Chip group label | Count it |
| Chips | Per day, Per month |
| Used row | Used today: 312 MB of 1 GB |
| Text button on the used row | Reset count |
| Disabled caption, VPN only | Boost can't run while Only download over a VPN is on. |
| Disabled caption, proxy | Boost can't run while a proxy is set. |

### The first-time sheet

| Element | Text |
|---|---|
| Title | Turn on Boost? |
| Body | Boost uses your mobile data and more battery while it runs. It stops at your limit, while roaming, and while a VPN is on. |
| Body, second line | Some sites only work on one connection. Those stay on Wi-Fi. |
| Primary | Turn on |
| Secondary | Cancel |

### Transfers strip and notification

As in the tables under [What Transfers and the notification show](#what-transfers-and-the-notification-show).

### Icons

Two new names in `scripts/gen-icons.js`: `boost: 'zap'` and `boostOff: 'zap-off'`, both Pixelarticons.

## Boundary changes and where the code goes

Change [engine-boundary.md](../engine-boundary.md) first, as the handbook asks.

| Change | Shape |
|---|---|
| `setNetworkPrefs` | Takes `boost: { enabled, limitMb, period }`. |
| `NativeCore.setBoostNetwork(handle: Long)` | New JNI. 0 turns it off and cancels every mobile connection before it returns. |
| `NativeCore.setBoostLimit(limitBytes: Long, period: String)` | New JNI. |
| `NativeCore.resetBoostCount()` | New JNI. |
| `boost` engine event | `{ state: 'cap' \| 'locked' \| 'idle' }` so Kotlin re-evaluates. |
| `BoostStatus` in the telemetry snapshot | `{ state, mobileBps, usedBytes, limitBytes, period }`. `state` is one of the states above. |
| `DownloadSnapshot`, `TorrentSnapshot` | `segmentsMobile`, `peersMobile`, `boostOff: boolean`. |
| `boostStop()` | New. Stop for the running downloads (the Stop button and the notification action). |

Where the code goes (`KT/` is `modules/maglev-engine/android/src/main/java/com/maglev/engine/`):

- **Kotlin:** `KT/network/BoostController.kt` (new: inputs, request, evaluate, timers), `KT/network/NetworkGovernanceManager.kt` (VPN and Wi-Fi to the controller), `KT/service/MaglevTorrentService.kt` (owns the controller's life), `KT/service/Notifications.kt` (sub-text, Stop boost), `KT/NativeCore.kt` (JNI), the module that receives `setNetworkPrefs`, `AndroidManifest.xml` and `app.json` (`CHANGE_NETWORK_STATE`).
- **Rust:** `native/maglev-core/src/boost.rs` (new: handle, registry, `connect_on`, DNS, count and leases, skip list), `src/jni.rs`, `src/http_dl/driver.rs` (mobile client), `src/http_dl/driver/segments.rs` (queue, per-network slots and caps, tail rule, `boost_off`), `src/http_dl/sidecar.rs` (`boost_off`), `src/http_dl/stream/` (per-network fetch slots), `vendor/librqbit/src/stream_connect.rs`, `peer_connection.rs` and the choker (mobile peers), `vendor/librqbit/MAGLEV_PATCH.md`, `src/engine.rs` (snapshots).
- **TypeScript:** `app/settings/speed.tsx`, `components/settings/BoostCard.tsx` (new), `components/transfers/BoostStrip.tsx` (new), `app/(tabs)/index.tsx`, `components/transfers/DownloadStats.tsx`, the torrent detail peers stat, `utils/settingsIndex.ts`, `constants/copy.ts`, `modules/maglev-engine/src/MaglevSettings.types.ts`, `MaglevEngine.types.ts`, `MaglevNativeBridge.ts`, `MaglevMockEngine.ts`, `scripts/gen-icons.js`.
- **Model:** `specs/boost-mode/` (this pull request).

### How link parts reach mobile data

reqwest makes its own sockets, and Boost has to call `android_setsocknetwork` on each one before it connects. Two ways:

| Option | For | Against |
|---|---|---|
| **A second reqwest client with its own connector (recommended)**: reqwest's `connector_layer` wraps the connector with a tower layer whose TCP step is `connect_on`, then hands the stream to reqwest's TLS. | No local port, so no other app can use it. DNS through `android_getaddrinfofornetwork` in the same place. | Ties Maglev to reqwest's connector API, which may move between versions. Needs a spike to confirm the layer sees the TCP step and not only the finished TLS stream. |
| A SOCKS5 relay on 127.0.0.1 whose upstream sockets use `connect_on`; the mobile client points at it with `socks5h` | Uses only reqwest's public proxy option, already compiled in. The research notes it as the simplest. | A port on the phone that other apps can reach: it needs a random user name and password per run. One more hop for every byte. |

Unit 1 starts with a one-day spike on the first option. If the layer cannot reach the TCP step, the relay with credentials is the fallback.

## Acceptance rules

A pull request for this feature must keep these. Name the ones it touches in the PR body.

1. Boost is off by default, for new installs and after an update.
2. The limit is always on. The count is written to disk before the bytes are spent, and never passes the limit, also after Android closes Maglev (`UnderLimit`).
3. Once Maglev hears that a VPN is on or the phone is roaming, nothing of Maglev's stays on mobile data and no request is held (`NothingOnMobileWhenUnsafe`). Boost never runs with Only download over a VPN on, or with a proxy set.
4. A mobile connection registers under the registry lock before it connects; turning the handle off cancels every registered one.
5. Nothing is uploaded over mobile data. No incoming connection, tracker announce, DHT or LSD traffic uses it.
6. A part refused on mobile data sets `boost_off`, keeps the Wi-Fi connections, and goes to Wi-Fi only after its mobile task ended (`OneWriter`, `LockedStaysOnWifi`).
7. No byte from a mobile answer that fails the range and validator check is written.
8. Debrid downloads, downloads with cookies or an `Authorization` header, private torrents and hosts on the skip list never use mobile data.
9. Mobile data is released 30 s after downloads go idle, and at once at the limit and for every other stop reason (`ReleasedWhenIdle`, `ReleasedAtLimit`).
10. Wi-Fi never has fewer connections or peers because of Boost.
11. The Transfers card does not change height or gain a badge. The strip shows only while Boost is on and something downloads on Wi-Fi.
12. Every new string is in `constants/copy.ts` and its Kotlin mirror, and the copy checks pass. Icons are Pixelarticons. Every button is at least 44 × 44 dp. No dot, no animation on the strip, no coloured edge.
13. The settings have search entries and round-trip through backup.
14. `node scripts/check-models.js specs/boost-mode` passes, and the five rejected designs fail as expected.

## Phone checks

Android 16, a PR build (`com.maglev.pr`), a SIM with mobile data, home Wi-Fi limited to a few MB/s on the router if possible.

1. Turn Boost on. The sheet shows once. Toggle it off and on again: no sheet.
2. Download a large file from a server with ranges (a Linux ISO mirror). The strip shows "Boost on" with a mobile speed; the total speed is higher than Wi-Fi alone. Android's data usage for Maglev grows on mobile.
3. Let it finish. 30 s later Android's status bar no longer shows mobile data active for Maglev (check with `dumpsys connectivity` that the request is gone).
4. Set the limit to 250 MB and download until it is reached. The strip says "Boost paused", the notification sub-text says "limit reached", the download carries on over Wi-Fi. Android's mobile data usage for Maglev stops growing within 16 MB of the limit (plus what other apps used).
5. While boosting, kill Maglev from adb (`am kill`, not force stop). After the restart, the used count is not lower than before.
6. Turn on a VPN app mid-download. Within a second, no Maglev socket is on mobile data (`ss`/`dumpsys netstats` per network), the strip says "Boost is off while a VPN is on". Turn the VPN off: Boost comes back after about 60 s.
7. Turn on Only download over a VPN. The Boost toggle is disabled with its caption.
8. Turn mobile data off in quick settings while boosting. The download continues on Wi-Fi without errors; the strip goes to "Mobile data isn't available" after 20 s.
9. Download a YouTube video. No mobile bytes; the download page says it stays on Wi-Fi.
10. Download a file from a host that signs links per address (find one in the browser). The first mobile part gets 403; the download continues on Wi-Fi at full Wi-Fi speed, and the page line shows.
11. Download a well-seeded public torrent. The torrent page shows peers on mobile data, and Android's data usage shows no upload of note on mobile data. A private torrent shows none.
12. Turn on battery saver while boosting: "Boost paused". Turn it off: Boost resumes.
13. Turn Wi-Fi off while boosting: the strip goes; with Wi-Fi only on, downloads wait for Wi-Fi as today.
14. Tap Stop boost in the notification. Boost stops for this download; pause and resume all: Boost comes back.
15. Search Settings for "data cap" and "combine". Both find the Boost card.

## Open questions

The owner decided each one (December 2026). Where a decision differs from a section above, the decision wins.

1. **A "No limit" choice?** No. The limit is always on: 250 MB, 500 MB, 1 GB, 2 GB or 5 GB.
2. **Default limit.** 1 GB a day.
3. **When a month starts.** The person picks the day the month restarts, 1 to 31, default 1. A day past the end of a month counts as that month's last day.
4. **What Stop does.** It pauses Boost for the downloads running now. The setting stays on, and Boost comes back the next time downloads start from idle.
5. **Boost only while charging.** An extra switch in the Boost card, **Only while charging**, off by default. With it on and the phone not charging, Boost pauses.
6. **Torrents in the first version?** Links and video sites came first (units 1 to 4), torrents as unit 5. A torrent that is downloading and not private now counts as something Boost may help, and opens a few extra download-only peers over mobile data (see [Torrents](#torrents)).
7. **Where the setting lives.** Settings › Network.
8. **Wi-Fi only and Boost both on.** Not allowed: with Wi-Fi only on, Boost can't run. The toggle is disabled with a short caption saying why, the same as for Only download over a VPN and a proxy.

## The connector spike

Unit 1 started with the spike [How link parts reach mobile data](#how-link-parts-reach-mobile-data) asked for. Result: **the connector hook can't do it; the relay is used.**

- reqwest 0.13's `ClientBuilder::connector_layer` takes a tower layer whose service must answer with reqwest's own `Conn`. That type is sealed: its fields are private to reqwest and there is no public constructor, so a layer can wrap the whole connect (TCP and TLS together) but can't hand reqwest a socket Maglev made and marked for mobile data.
- So the mobile client uses the fallback: a SOCKS5 relay on 127.0.0.1 (`socks5h`, so names are looked up on mobile data by the relay through `android_getaddrinfofornetwork`). It takes a random user name and password per run (RFC 1929, compared in constant time), and refuses targets on the phone or a local network. Its outgoing sockets come from `connect_on`, so they are in the registry before they connect, and their bytes are counted against the limit before they are read.
- The cost is one more local hop per byte. The registry, the lease order and the model's steps are the same as with the connector.

## Work split

Each unit is one contract and one pull request, in this order.

| # | Unit | Files | Effort | Done when |
|---|---|---|---|---|
| 0 | **Design and model** (this pull request) | `handbook/designs/boost-mode.md`, `specs/boost-mode/` | done | Owner approves the mockups. |
| 1 | **Plumbing.** `BoostController` (inputs, request with `NOT_ROAMING`, validated check, 30 s idle release, 60 s after a VPN, battery saver, heat, Data Saver), `CHANGE_NETWORK_STATE`, JNI, `boost.rs` (handle, registry, `connect_on`, DNS on the network, leases and `boost.json`, period keys), engine event and `BoostStatus`, the connector spike. A debug-log line per state change. | Kotlin `network/`, `service/`, `NativeCore.kt`; Rust `boost.rs`, `jni.rs`, `engine.rs`; manifest; `handbook/engine-boundary.md` | M, 3-4 days | Rust tests for the lease order, the period roll and the registry cancel; the model's actions map one to one. |
| 2 | **Link downloads.** Mobile client, the part queue (twice the parts), per-network slots and 429 caps, the tail rule, `boost_off` and the refusal path, the skip list, counting. | `http_dl/driver.rs`, `segments.rs`, `sidecar.rs`, `boost.rs` | M, 4-5 days | Existing and extended Rust tests pass: a refused mobile part keeps the Wi-Fi connections and no part has two writers. |
| 3 | **Settings, Transfers and notification.** Boost card, limit chips, used row, Reset count, first-time sheet, disabled captions, search entries, backup, strip, notification sub-text and Stop boost, Connections and Peers counts, icons. | TypeScript files above, `Notifications.kt`, `constants/copy.ts`, `utils/settingsIndex.ts`, `scripts/gen-icons.js` | M, 3 days | Copy, design-system and settings-coverage checks pass; phone checks 1 to 9 and 12 to 15. Can start in parallel with unit 2 against the mock engine. |
| 4 | **Video streams.** Per-network fetch slots for HLS and DASH pieces, the refusal path for pieces. | `http_dl/stream/` | S, 1-2 days | Phone checks 9 and 10. |
| 5 | **Torrents.** Connector patch, mobile peer budget, never unchoke, seeds first, drop choking non-seeds, private torrents skipped, cancel through the registry, peer counts. | `vendor/librqbit/` (`stream_connect.rs`, `peer_connection.rs`, the choker), `MAGLEV_PATCH.md`, `engine.rs` | M-L, 5-8 days | Phone check 11; a desktop client sees no upload from the mobile address. |

Units 2 and 3 need unit 1. Unit 4 needs unit 2. Unit 5 needs unit 1 and can come in a later release.
