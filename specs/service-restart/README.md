# Background service and restart

Maglev keeps downloads running in a foreground service (`MaglevTorrentService`) after you leave the app. Android can kill the process in the background and restart the service later (`START_STICKY`), or a schedule alarm can wake it up, while you tap **Pause all** or **Shut down** on the notification.

The model checks that **Pause all** holds every transfer until **Resume all**, including ones a rule (Wi-Fi only, battery, metered seeding, ...) or the schedule had already paused, and that a headless restart never brings back transfers you stopped, never starts the engine after **Pause all** and process death, never keeps the foreground service running while the schedule holds transfers, and never leaves a foreground notification up with no engine behind it.

Check it:

```bash
node scripts/check-models.js specs/service-restart
```

## States

The chart shows the design that passes (`ServiceRestart.cfg`).

```mermaid
stateDiagram-v2
  state "App open, idle" as Idle
  state "Downloading (service up)" as Running
  state "Paused by a rule (service up)" as RulePaused
  state "Paused from notification (hold)" as PausedHold
  state "Held by schedule (service down)" as SchedHeld
  state "Shut down by user" as ShutDown
  state "Process killed by Android" as Dead
  state "Headless restart check" as Checking

  [*] --> Idle
  Idle --> Running: you add a transfer
  Running --> Idle: all transfers finish
  Running --> PausedHold: you tap Pause all
  Running --> RulePaused: a rule pauses transfers
  RulePaused --> Running: the rule clears
  RulePaused --> PausedHold: you tap Pause all (the rule's transfers are held too)
  PausedHold --> Running: you tap Resume all
  PausedHold --> RulePaused: you tap Resume all while the SD card is gone or the disk is full
  PausedHold --> Idle: you open Maglev
  Running --> SchedHeld: schedule pauses transfers
  SchedHeld --> Checking: schedule window opens
  Running --> ShutDown: you tap Shut down
  PausedHold --> ShutDown: you tap Shut down
  ShutDown --> Idle: you open Maglev
  Running --> Dead: Android kills process
  PausedHold --> Dead: Android kills process
  SchedHeld --> Dead: Android kills process
  ShutDown --> Dead: Android kills process
  Dead --> Checking: Android sticky-restarts service
  Dead --> Idle: you open Maglev
  Checking --> Running: wanted and no stop flag
  Checking --> ShutDown: user_shutdown or stale epoch
  Checking --> Dead: user_paused_all or scheduleHeld (service stops)
```

## Rules

Each rule is an invariant in `ServiceRestart.tla`. TLC checks it in every state it can reach.

| Rule | In plain words |
|---|---|
| `ShutdownStaysStopped` | After you tap **Shut down**, nothing starts headlessly until you start work again (opening Maglev starts the engine in foreground without clearing `user_shutdown`). |
| `PauseAllHoldsEverything` | After you tap **Pause all**, nothing runs until you tap **Resume all** or add work. A transfer that a rule or the schedule had paused before does not start when that rule clears or the schedule window opens. |
| `PausedAllStaysStopped` | After you tap **Pause all**, once the notification hold is gone (for example after Android kills the process), `service_wanted` stays false, the service stays stopped, and a headless restart never starts the engine. Transfers a rule or the schedule had paused do not lift this. |
| `ScheduleHoldStopsService` | While the schedule holds transfers (and no active, rule-paused or notification-held work keeps the service up), the foreground service does not stay running. |
| `NoOrphanService` | Once any pending headless check has finished, the foreground service never stays up without a running engine. |
| `MemoryDiesWithProcess` | In-memory flags and queued coroutines are cleared whenever Android kills the process. |
| `TypeOK` | Every variable holds the kind of value its comment promises. |

## Designs tried

Each design is a `.cfg` that sets `DESIGN`. The rejected ones stay, with the rule they break, so `check-models.js` keeps proving why they were rejected.

| Design | What it did | Result |
|---|---|---|
| `ServiceRestart.cfg` | `lifecycleLock` + `shutdownEpoch` guard queued headless starts, `RestartPolicy.decide` honours `user_shutdown` / `user_paused_all` / `scheduleHeld`, `holdForPaused` keeps the notification visible without setting `service_wanted` or clearing `user_paused_all`, and **Pause all** marks rule-paused and schedule-paused torrents as paused by the user. | All rules hold in all 611 reachable states. |
| `SkipRulePaused.cfg` | **Pause all** paused only downloading, seeding, queued and starting torrents, and left rule-paused and schedule-paused ones under their rule tag. | `PauseAllHoldsEverything` breaks in 5 steps: you add a transfer, a rule pauses it, you add another, you tap Pause all, and the rule clears, so the first transfer runs again. While it waits, the poll also counts it as work, sets `service_wanted` and clears `user_paused_all`, so a sticky restart would pass `RestartPolicy`. |
| `HoldClearsPaused.cfg` | `driveService` included `holdForPaused && pausedByUser > 0` in `setWanted(true)`, which cleared `user_paused_all` right after notification **Pause all**. | `PausedAllStaysStopped` breaks in 5 steps: you add a transfer, tap Pause all on the notification, the next poll sets `service_wanted = true` and clears `user_paused_all`, you go home, and Android kills the process with `service_wanted` still true (so a sticky restart would spin the engine back up headlessly). |
| `NoEpochGuard.cfg` | A `headlessStart` queued before **Shut down** runs without checking `shutdownEpoch`. | `ShutdownStaysStopped` breaks in 5 steps: the schedule pauses and re-opens (queuing `headlessStart`), you tap Shut down, and the stale coroutine starts the engine anyway. |
| `NoIntentFlags.cfg` | `headlessStart` restarts whenever saved transfers exist, ignoring `user_shutdown`, `user_paused_all` and `scheduleHeld`. | `ScheduleHoldStopsService` breaks in 5 steps: the schedule pauses, re-opens, pauses again before the queued `headlessStart` runs, and the restart ignores `scheduleHeld` and keeps the foreground service running. |

## Actions and the code they stand for

| Action | Code |
|---|---|
| `YouAddWork`, `WorkFinishes` | `EngineHost.kt` `addTorrent` / `pollLocked` (`summarize` + `driveService`). |
| `RulePausesWork`, `RuleClearsWork` | `EngineHost.kt` `evaluateGovernance` (transfers paused by Wi-Fi / VPN / battery / offline still count as real work in `driveService`). |
| `YouOpenApp` | `EngineHost.kt` `init` + `onForeground` (starts engine and clears `holdForPaused`, without clearing `user_shutdown`). |
| `YouPauseAllFromNotification` | `MaglevTorrentService.kt` `ACTION_PAUSE_ALL` / `MaglevTileService.kt` → `EngineHost.kt` `pauseAllFromNotification` → `engineReadyForAction` + `pauseAll` (starts engine if dead, sets `user_paused_all`, clears `service_wanted`, pauses active torrents and the ones `heldByRule` picks as paused by the user, sets `holdForPaused = true`). The in-app **Pause all** calls the same `pauseAll`. |
| `YouResumeAllFromNotification` | `MaglevTorrentService.kt` `ACTION_RESUME_ALL` / `MaglevTileService.kt` → `EngineHost.kt` `resumeAllFromNotification` → `engineReadyForAction` + `resumeAll` (starts engine if dead, clears `holdForPaused`). A rule that still blocks pauses the released torrents again on Rust's next tick; the model leaves that step to `RulePausesWork`. A torrent whose SD card is still gone or whose disk is still full is handed back to its storage tag by `nativeReleaseToHealth` instead of resumed, so in the model Resume all can also leave rule-paused work. |
| `PollAndDriveService` | `EngineHost.kt` `driveService` + `setWanted`. |
| `SchedulePauses` | `EngineHost.kt` `driveService` (`SCHEDULE_STOP_DELAY_MS` → `ScheduleManager.setHeld(c, true)` + `stopService`). |
| `ScheduleWindowOpens` | `ScheduleReceiver.kt` → `MaglevTorrentService.kt` `ACTION_SCHEDULE_RESUME` → `EngineHost.kt` `scheduleResume`. |
| `YouShutdown` | `MaglevTorrentService.kt` `ACTION_SHUTDOWN` → `EngineHost.kt` `shutdownFromNotification` → `shutdownEngineLocked` + `finishAppTasks` (increments `shutdownEpoch`, sets `user_shutdown`). |
| `RunQueuedHeadless` | `EngineHost.kt` `headlessStartLocked` + `RestartPolicy.kt` `RestartPolicy.decide`. |
| `YouGoHome`, `AndroidKillsProcess`, `AndroidStickyRestart` | Android does these (`START_STICKY` null-intent restart in `MaglevTorrentService.onStartCommand`). |

## What the model leaves out

- **Boot and package-replaced receivers (`BootReceiver.kt`, `RestartEntryPolicy.plan`):** they feed the same `RestartPolicy.decide` flags and `ACTION_RESTART` → `headlessStart(countKill = false)`. The Android 15 `dataSync` boot restriction only decides whether to post a "Tap to continue" reminder instead of calling `startForegroundService`.
- **Android 15 `dataSync` 6-hour timeout (`onTimeout` / `KEY_FGS_TIMEOUT`):** stops the service unconditionally until the user opens the app.
- **Per-transfer counts:** the model tracks whether any active, rule-paused, user-paused, or schedule-paused transfer exists (`hasActive`, `hasRulePaused`, `hasUserPaused`, `hasSchedPaused`) rather than exact counts. One transfer of each kind exercises mixed states and every restart race.
- **Health tags that wait for you:** torrents with changed or missing files, or no peers, never resume by themselves, so **Pause all** leaves their tag alone. A seed-limit pause is left alone for the same reason. Storage tags (SD card gone, disk full) do clear by themselves, so **Pause all** holds those torrents too, and **Resume all** gives them back their storage tag.
- **Timers and throttles:** the 10 s schedule grace, 10 s service retry throttle, and 2 s notification throttle affect timing, not which states are reachable.

## On a phone

The `SkipRulePaused` path. The **Pause all** button only shows while something runs, so one torrent runs and one waits for a rule:

1. In Settings, set a schedule that pauses transfers now. Two torrents show as paused by your schedule.
2. Tap **Resume anyway** on one of them. It starts; the other stays paused by your schedule.
3. Tap **Pause all** (in the app header with speed totals on, or on the notification). Both torrents show as plain **Paused**.
4. Turn the schedule off and wait 10 seconds. With the fix, both stay paused.
5. Tap **Resume all**. Both start.
6. Repeat steps 1 to 3, then tap **Resume all** while the schedule still pauses. Both go back to paused by your schedule (the **Resume anyway** one lost its exemption when Pause all paused it).
7. On a phone with an SD card: download to the card and start a second torrent on internal storage. Unmount the card in Settings so the first shows the SD card is missing. Tap **Pause all**, mount the card again: it stays paused. Unmount it, tap **Resume all**: it shows the SD card is missing again (not paused by you), and starts by itself once the card is back.

The `HoldClearsPaused` path reproduces the bug fixed alongside this model:

1. Start a download and go home so the foreground notification is visible.
2. Tap **Pause all** on the notification (the notification stays up showing **Resume all** and **Shut down**).
3. Wait 2 seconds for a telemetry poll, then run `adb shell am kill com.maglev`.
4. With the fix, `user_paused_all` stays `true` and `service_wanted` stays `false`, so Android's sticky restart stops the service immediately without starting the engine.
