# Boost: Wi-Fi and mobile data together

Planned (issue #515). With Boost on, a link download on Wi-Fi also fetches some of its parts over mobile data, so the two speeds add up. The full design is [handbook/designs/boost-mode.md](../../handbook/designs/boost-mode.md).

Three things move on their own: Android (a VPN comes up, the phone starts roaming, mobile data drops, Maglev is closed), Kotlin (it hears about each change a moment later and requests or releases mobile data), and Rust (each part is a task that connects, downloads, finishes or is refused). Four things can go wrong between them:

- A socket bound to mobile data goes around a VPN. If a VPN comes up while parts run on mobile data, those parts must stop, including one that is still connecting.
- The mobile data limit is counted in memory and Android closes Maglev before the count reaches the disk, so the restart allows more than the limit.
- A server answers 403 on mobile data (the link works from one address only), and Wi-Fi takes the part over while the mobile task is still writing it.
- Nothing is downloading, or the limit is reached, and Maglev still holds mobile data up.

Check it:

```bash
node scripts/check-models.js specs/boost-mode
```

## States

What Boost shows, for the design that passes (`BoostMode.cfg`). "Something to boost" means a download is running and the phone is on Wi-Fi. Android closing Maglev drops everything in memory and the request for mobile data; Boost starts again from Off once the service is back.

```mermaid
stateDiagram-v2
  state "Off (nothing to boost)" as Idle
  state "Waiting for mobile data" as Waiting
  state "Boosting" as Boosting
  state "Paused: limit reached" as Cap
  state "Off while a VPN is on" as Vpn
  state "Off while roaming" as Roaming
  [*] --> Idle
  Idle --> Waiting: something to boost
  Waiting --> Boosting: mobile data is up
  Boosting --> Waiting: mobile data lost
  Boosting --> Idle: downloads finish or pause (release after 30 s)
  Boosting --> Cap: limit reached
  Cap --> Idle: new day or month, or a higher limit
  Boosting --> Vpn: a VPN comes up (mobile parts stopped)
  Waiting --> Vpn: a VPN comes up
  Vpn --> Idle: the VPN goes down (after 60 s)
  Boosting --> Roaming: roaming starts (mobile parts stopped)
  Roaming --> Idle: roaming ends
```

## Rules

| Rule | In plain words |
|---|---|
| `NothingOnMobileWhenUnsafe` | Once Kotlin has heard that a VPN is on or that the phone is roaming, and the stops it asked for are done, no part is on mobile data, none is connecting there, and Maglev holds no request for mobile data. |
| `UnderLimit` | The mobile data Boost uses never passes the limit, even when Android closes Maglev between using bytes and writing the count down. |
| `OneWriter` | A part is never written by a Wi-Fi task and a mobile task at the same time. |
| `LockedStaysOnWifi` | A download that answered 403 on mobile data never starts a part there again, also after a restart. |
| `ReleasedWhenIdle` | With nothing left to download, once settled, Maglev holds no request for mobile data and no handle. |
| `ReleasedAtLimit` | With the limit reached, once settled, no request is held and nothing runs on mobile data. |
| `TypeOK` | Every variable holds the kind of value its comment promises. |

"Settled" is `Settled` in the model: Maglev is running, Kotlin has acted on the latest change, the engine has nothing left to report (limit reached, download locked to Wi-Fi, nothing to download), and every stop it asked for has happened. Android tells an app about a VPN a moment after it comes up; no app can close that gap, so the rule is checked once Kotlin has heard.

## Designs tried

| Design | What it did | Result |
|---|---|---|
| `BoostMode.cfg` | A mobile task reads the handle and registers itself in one step under the registry lock, before it connects. Turning the handle off (VPN, roaming, limit, mobile data lost, nothing to boost) stops every registered task. Units are written to disk as used before any task spends them (a lease). A 403 locks the download to Wi-Fi on disk and stops its mobile tasks; the part goes back to the queue only once its task stopped. | All rules hold in all 9,516 reachable states (seconds). |
| `ClearOnly.cfg` | On a VPN, Rust only forgets the handle, so no new part starts on mobile data, but open sockets carry on. | `NothingOnMobileWhenUnsafe` breaks in 4 steps: Kotlin turns Boost on, a part starts on mobile data, a VPN comes up, Kotlin clears the handle, and the part keeps going around the VPN. |
| `RegisterAfterConnect.cfg` | A mobile task joins the kill list once its socket is open. | `NothingOnMobileWhenUnsafe` breaks in 4 steps: a part starts connecting on mobile data, a VPN comes up, the kill misses the part because it is not on the list yet, and it opens around the VPN. |
| `CountAfterSpend.cfg` | The count is kept in memory and written to disk every few seconds. | `UnderLimit` breaks in 11 steps: Boost uses the whole limit, Android closes Maglev before the count is written, the restart reads the older count, and Boost uses more. |
| `HandOverAtOnce.cfg` | After a 403, Wi-Fi takes the part at once. | `OneWriter` breaks in 4 steps: the mobile task is still stopping when the Wi-Fi task starts writing the same part. |

## Actions and the code they stand for

`KT/` is `modules/maglev-engine/android/src/main/java/com/maglev/engine/`. Torrents are not built yet; the rest is.

| Action | Code |
|---|---|
| `VpnChanges`, `RoamingChanges`, `CellChanges`, `CellSocketBreaks` | Android. Maglev hears through `NetworkGovernanceManager` (default network: VPN) and the request's own callback (`onLost`, `onCapabilitiesChanged` without `NOT_ROAMING`). |
| `AndroidKills`, `Restart` | Android. The service is `START_STICKY`; Android drops a dead process's network requests by itself. |
| `KotlinActs` | `KT/network/BoostController.kt` `evaluate()`: under its lock, works out the state, calls `requestNetwork` or `unregisterNetworkCallback`, then `NativeCore.setBoostNetwork(handle)` (0 to turn off). |
| `EngineAsks` | The engine's `boost` event (limit reached, a download locked to Wi-Fi, nothing to boost), which makes Kotlin run `evaluate()` again. |
| `CellStart` | `native/maglev-core/src/boost.rs` `register()` (called first by `connect_on()`): under the registry lock, read the handle, refuse when it is 0 or the limit is used up, add the connection to the registry; only then resolve and connect. |
| `CellOpens` | The connect returning. |
| `Reserve` | `boost.rs` `lease()`: write the new used count (`boost.json`, fsync, rename) before handing units to tasks. |
| `CellSpends` | Each chunk read on a mobile socket takes from the lease; a task with no lease waits for one or stops at the limit. |
| `Cell403`, `CellStops` | `http_dl/driver/segments.rs`: a mobile part answered 403, 401, 410, a changed validator or a body that does not match. The download's `boost_off` is written to its sidecar, its mobile tasks are cancelled, and each part goes back to the queue when its task ends. |
| `WifiStart`, `WifiFinishes`, `CellFinishes` | `segments.rs` slot scheduler. |
| `SaveCount` | Only in the rejected `CountAfterSpend` design. |

## What the model leaves out

- Torrents. Mobile peers follow the same registry and kill as link parts, and never upload. The part-ownership rule has no torrent twin, because a torrent piece is checked by hash before it is kept.
- The day or month rolling over. It only resets the count to 0 in a new period, which cannot push it past the limit.
- Battery saver, heat, Data Saver and a proxy. Each one is another reason `want` is false in `KotlinActs`, the same as roaming.
- Speeds and the share of parts each network gets. They change how fast, not what is allowed.
- The 60-second wait after a VPN goes down and the 30-second release when idle. Timers only delay a step the model already has.
