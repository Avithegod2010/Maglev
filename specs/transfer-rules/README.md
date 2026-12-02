# Rules that hold transfers

Maglev pauses transfers automatically when a user rule or safety condition blocks them: **Wi-Fi only** (`wifi_only`), **VPN only** (`vpn_required`), **Battery cut-off** (`battery`), **Charging only** (`charging_only`), **Schedule** (`schedule`), **Storage full** (`storage_full`), **Seeding on mobile data** (`seed_metered`), and the **startup** hold (`startup`) while the engine boots.

Kotlin evaluates device state and pushes active tags into Rust (`Engine.blocked`). Rust's planner (`scheduler.rs`) decides whether each transfer runs or pauses, while the user can pause, resume, or tap **Resume anyway** on a single item. The model checks that user pauses always win, safety rules (`vpn_required`, `storage_full`, `startup`) can never be bypassed, a download's **Resume anyway** never leaks into seeding on mobile data, and no rule tag ever gets stuck once all applicable blocks clear.

Rules don't pause or resume anything themselves. They change `blocked` and ask for a scheduler tick, and the tick does the work in three steps: it plans from a snapshot, writes `paused_by`, then waits for librqbit's pause or unpause. Your pause and resume don't wait for the tick, so they can land between any two of those steps. The model lets them.

Check it:

```bash
node scripts/check-models.js specs/transfer-rules
```

## States

The chart shows the shipped design (`TransferRules.cfg`).

```mermaid
stateDiagram-v2
  state "Downloading" as Downloading
  state "Paused by rule" as RulePaused
  state "Paused by user" as UserPaused
  state "Downloading (Resume anyway)" as ExemptDl
  state "Seeding" as Seeding
  state "Seeding (paused by rule)" as SeedPaused

  [*] --> Downloading
  Downloading --> RulePaused: rule or startup hold turns on (next tick)
  RulePaused --> Downloading: all blocking rules clear (next tick)
  RulePaused --> ExemptDl: you tap Resume anyway [no safety rule on]
  ExemptDl --> RulePaused: VPN, storage full or startup turns on
  Downloading --> UserPaused: you pause (at once, even mid-tick)
  RulePaused --> UserPaused: you pause
  ExemptDl --> UserPaused: you pause (clears override)
  UserPaused --> Downloading: you resume [no rule on]
  UserPaused --> RulePaused: you resume [rule on]
  Downloading --> Seeding: download finishes [no seed rule on]
  ExemptDl --> SeedPaused: download finishes (override dropped, metered)
  ExemptDl --> Seeding: download finishes (override dropped, Wi-Fi)
  Seeding --> SeedPaused: seed_metered or rule turns on
  SeedPaused --> Seeding: blocking rules clear
```

## Rules

Each rule is an invariant in `TransferRules.tla`. TLC checks it in every state it can reach. "Once the tick has acted" is `Settled` in the model: no tick in flight and none owed. A rule change takes effect at the next tick, about a second later at most, so the three rule-driven rules are checked there. `RulesEventuallyHold` checks that this next tick does come.

What the code guarantees: `set_transfers_allowed` (`engine.rs`) stores the tag and calls `tick_soon`, which waits on `tick_lock` behind any tick in flight and runs a full pass. `do_move` holds `tick_lock` only while briefly pausing the moving torrent and swapping the old/new session entry — never during the file copy or rollback — and `tick_soon` runs even while a move is in progress (the moving torrent itself is kept out of `facts`). `start_tick_loop` also runs `tick()` every second (`tokio::time::interval(1s)`, each pass in its own task so a panic doesn't stop the loop). So an owed tick never waits on a long file move.

| Rule | In plain words |
|---|---|
| `UserPauseStaysPaused` | A transfer you paused never runs, stays marked as paused by you, and never keeps an old **Resume anyway** override until you resume it. This holds in every state, even halfway through a tick or while the engine briefly pauses the torrent to remove files or find more peers. |
| `SafetyRulesAlwaysHold` | Once the tick has acted, safety and physical rules (`vpn_required`, `storage_full` while downloading, and `startup`) always stop the transfer, even if you tapped **Resume anyway**. |
| `NoSeedLeak` | A **Resume anyway** tapped while downloading is cleared on completion and, once the tick has acted, never lets the finished torrent seed on mobile data. |
| `NoStuckRuleTag` | Once the tick has acted, a transfer you didn't pause that no active rule applies to is running and carries no stale `paused_by` tag. |
| `RulesEventuallyHold` | Temporal property, so the three rules above can't pass just because a tick is owed forever. If a safety or seeding rule keeps applying, the transfer ends up stopped for good. If nothing blocks a transfer you didn't pause and you eventually stop tapping, it ends up running with no tag. Only the tick's own steps are assumed to happen (strong fairness on an owed tick starting, `TickApplies` and `TickFinishes`); you, Kotlin and librqbit may stop at any point. Strong, not weak, because an engine restart drops the tick in flight, and an endless run of restarts would otherwise hold every tick off. "You eventually stop tapping" is there because each tap makes the tick in flight skip its action, so endless taps could hold it off too. |
| `TypeOK` | Every variable holds the kind of value its comment promises. |

## Designs tried

Each design is a `.cfg` that sets `DESIGN`. The rejected ones stay, with the rule they break, so `check-models.js` keeps proving why they were rejected.

| Design | What it did | Result |
|---|---|---|
| `TransferRules.cfg` | Shipped design (`scheduler.rs` + `engine.rs` + `EngineHost.kt`): `EXEMPTABLE_TAGS` limits overrides, `allowed_anyway` clears on user pause and on download completion, the planner never overwrites a user pause, and the tick skips an action for a transfer you paused or resumed after its snapshot (each torrent's `user_gen`). After any unpause (the tick's, the ones in remove files, find more peers and forget files' data, and the restart of a torrent in librqbit's error state when you resume it or the full-disk tag clears) it pauses again if you paused in between. | All rules, and `RulesEventuallyHold`, hold in all 170,132 reachable states (about a minute, most of it the temporal check). |
| `OverrideBypassesAll.cfg` | Treated `allowed_anyway` as bypassing every governance tag, including `vpn_required` and `storage_full`. | `SafetyRulesAlwaysHold` breaks in 6 steps: `vpn_required` turns on, you pause, you tap Resume anyway, and the next tick plans, writes and starts the transfer with no VPN. |
| `OverrideLeaksToSeeding.cfg` | Forgot to clear `allowed_anyway` when an overridden download finished. | `NoSeedLeak` breaks in 7 steps: `wifi_only` turns on, you remove a file (the engine pauses the torrent for it), you tap Resume anyway, the engine starts it again, the download finishes, and the next tick keeps it seeding on mobile data. |
| `UserPauseOverwritten.cfg` | Let the planner replace `paused_by = "user"` with a rule tag that blocks. | `UserPauseStaysPaused` breaks in 4 steps: `wifi_only` turns on, you pause, a tick plans `Pause{wifi_only}` and writes it over your pause. When Wi-Fi comes back the planner would resume it. |
| `NoTickLoop.cfg` | No one-second loop: only `tick_soon` starts a tick, and it gives up (a `try_lock`) when a tick is already in flight. | `RulesEventuallyHold` breaks in 5 steps: `seed_metered` turns on and a tick plans, `storage_full` turns on while it is in flight and the tick it asks for is dropped, the tick applies, and then nothing runs again. The download keeps writing to a full disk. The three rules checked once the tick has acted all pass here, because the tick stays owed, which is why the temporal property is needed. |
| `MoveHoldsTickLock.cfg` | `do_move` holds `tick_lock` for the whole synchronous file copy and `tick_soon` skips during a move. | `RulesEventuallyHold` breaks: another torrent starts moving files, `vpn_required` turns on while the move runs, and no tick can act on other torrents until the move finishes. |
| `MaintenanceNoRecheck.cfg` | Remove files, Find more peers and forget files' data paused and unpaused the torrent under the tick lock, without checking for a user pause afterwards (the code before this fix). | `UserPauseStaysPaused` breaks in 3 steps: the engine pauses the torrent to remove a file, you pause (librqbit is already paused, so your pause does nothing to it), and the engine unpauses it. It runs while marked paused by you, and the planner never touches a user pause, so it stays that way. |
| `StaleTickApply.cfg` | The tick before this fix: `apply_action` wrote `paused_by` without checking whether you paused or resumed since the snapshot (no `user_gen` guard), and never paused again after an unpause that raced your pause. | `UserPauseStaysPaused` breaks in 4 steps: `wifi_only` turns on, a tick plans `Pause{wifi_only}`, you pause, and the apply writes `paused_by = wifi_only` over your pause. When Wi-Fi comes back the planner resumes it. A longer path (5 steps: pause, resume, a tick plans `Resume`, pause, the apply resumes it) breaks it too. |

Dropping only the second check (pause again after an unpause that raced your pause) also breaks `UserPauseStaysPaused`, in 6 steps: you pause, you resume, a tick plans `Resume` and writes `paused_by`, you pause (librqbit is still paused, so your pause does nothing), and the unpause starts the transfer.

## Actions and the code they stand for

| Action | Code |
|---|---|
| `RuleTurnsOn`, `RuleTurnsOff` | `EngineHost.kt` `evaluateGovernance` → `NativeCore.nativeSetTransfersAllowed` → `engine.rs` `set_transfers_allowed` (updates `blocked`, then `tick_soon`, which waits for the tick lock). |
| `YouPause` | `engine.rs` `pause` (sets `paused_by = "user"`, clears `allowed_anyway` and `allowed_anyway_seeding`, bumps the torrent's `user_gen`, then `ensure_paused`). It doesn't take the tick lock. |
| `YouResume` | `engine.rs` `resume` → `resume_with(id, false)` (clears `paused_by`, bumps `user_gen`, then `tick_soon`). |
| `YouResumeAnyway` | `EngineHost.kt` `resumeAnyway` → `engine.rs` `resume_anyway` → `resume_with(id, true)`. |
| `DownloadFinishes` | librqbit finishes the download; the next tick sees `stats.finished`. |
| `MaintenancePauses`, `MaintenanceUnpauses` | `engine.rs` `remove_files`, `restart_peer_sources` (Find more peers, `reannounce`) and `with_paused` (used by `forget_files_data`): take `tick_lock`, `session.pause`, do the work, `session.unpause`, then `repause_if_user_paused`. Restarting a torrent in librqbit's error state (`resume_with`, and `restart_after_disk_full` when the full-disk tag clears) has the same shape: it takes `tick_lock` from clearing the health tag until the restart, then calls `repause_if_user_paused`. |
| `EngineRestarts` | `EngineHost.kt` `startEngine` → `nativeInit` (inserts `"startup"` hold until `evaluateGovernance(force = true)` lifts it). |
| `TickPlans` | `engine.rs` `start_tick_loop` (every second) or `tick_soon`, then `tick`: takes `tick_lock`, builds the facts and copies `user_gen` under one meta lock (dropping a finished download's `allowed_anyway` there), then `scheduler.rs` `plan`. The `touched` flag stands for "`user_gen` moved on since this copy". |
| `TickApplies` | `engine.rs` `apply_action` → `apply_meta_action`: under the meta lock, skips the action if the torrent's `user_gen` (a field of `TorrentMeta`, not saved to disk) moved on, else writes `paused_by` and `queued`. |
| `TickFinishes` | `engine.rs` `apply_action`: the awaited `ensure_paused` or `ensure_running`. After `ensure_running` it re-reads `paused_by` and calls `ensure_paused` if it is `"user"`. |
| `MoveStarts`, `MoveFinishes` | `engine.rs` `move_storage` / `do_move`: another torrent starts moving its files to another folder (`moves` entry added) and finishes when the copy + re-add completes. |

## What the model leaves out

- **librqbit refusing to start for a full disk** (`ensure_running`'s error path). It writes `health` and `paused_by = "storage_full"`, but leaves a user pause that landed during the call alone. The model has no disk-full start failure.
- **Restarting a torrent after a full disk** (`resume_with` and `set_health("")` → `restart_after_disk_full`). Both clear `health = storage_full` and then restart the torrent from librqbit's error state. A tick in between would still see the disk-full error, tag the torrent `storage_full` again, and pause it after the restart, so you would have to resume twice. Both now hold `tick_lock` from clearing the tag until the restart. The model has no `health` or librqbit error state, so this window is not checked. Adding them means new variables for the error, the health tag and a resume halfway through, and a liveness rule for "one resume is enough", which would multiply a state space that already takes about a minute.
- **`charging_only`, `offline`, `network_unvalidated`:** `charging_only` behaves identically to `battery` (exemptable); `network_unvalidated` behaves identically to `vpn_required` (non-exemptable); `offline` is non-exemptable for link downloads and is filtered out for torrents (`engine.rs` `torrent_blocked`). Keeping one representative of each class plus the phase-specific tags (`seed_metered`, `storage_full`, `startup`) exercises every branch of `tag_blocks` without multiplying the state space.
- **Per-torrent queue slots and seed limits:** covered separately by the Torrents model (`scheduler.rs` queue/park logic).
- **Network-off session rebuild debounce (`NETWORK_OFF_DEBOUNCE_MS`):** affects DHT/listener teardown when VPN drops; transfers themselves pause immediately via `vpn_required`.
- **More than one transfer per tick:** the model has one transfer. In code a tick applies actions one after another, so a later action waits on the earlier ones' librqbit calls; each action checks its own torrent's `user_gen`, so the order doesn't change the result.
- **`Queue` and `Park` actions:** they clear `paused_by` like `Resume` but keep the transfer stopped. They go through the same check as the others.

## On a phone

Each step taps right as the tick acts, so try each a few times. The tick runs every second.

1. **Pause as Wi-Fi only kicks in** (`StaleTickApply` path). Turn on Wi-Fi only, start a large torrent on Wi-Fi, then turn Wi-Fi off and pause the torrent within a second. The row shows it as paused by you, not held by the Wi-Fi rule. Turn Wi-Fi back on and wait 10 seconds: it stays Paused until you tap Resume.
2. **Pause right after Resume.** Pause a downloading torrent, tap Resume, then tap Pause again within a second. It stays Paused and its speed drops to 0. Wait 10 seconds: still Paused, no download speed.
3. **Rules still act.** With a torrent downloading on Wi-Fi and Wi-Fi only on, turn Wi-Fi off: within about a second the row shows the Wi-Fi rule holding it. Turn Wi-Fi on: it downloads again.
4. **Pause during Find more peers.** On a downloading torrent, tap Find more peers and then Pause straight away. It stays paused, with no download speed, and stays that way after 10 seconds. Do the same with removing a file from a downloading torrent.
5. `adb shell am kill com.maglev` after steps 1, 2 and 4, then open Maglev: the paused torrents are still paused.
