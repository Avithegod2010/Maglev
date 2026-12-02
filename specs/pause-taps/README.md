# Quick Pause and Resume taps

You can tap Pause and Resume on a torrent as fast as you like, on its Transfers row or on its own screen. The last tap wins: when the taps stop, the torrent ends up the way your last tap asked, and the button always offers the opposite of your last tap.

Before this model, four taps 0.6 s apart that started on a paused torrent and ended on Pause left it downloading. The torrent screen read Pause or Resume from its own poll, which runs once a second, so a tap could land on a button that still showed the old state and send the same action again. A tap that came in while the previous one waited for the engine was also dropped. The engine side, how a tick and your taps share a torrent, is in [`transfer-rules/`](../transfer-rules/).

Check it:

```bash
node scripts/check-models.js specs/pause-taps
```

## States

The chart shows the shipped design (`PauseTaps.cfg`) for one torrent.

```mermaid
stateDiagram-v2
  state "Idle" as Idle
  state "Call running" as Running
  state "Call running, newer tap waits" as Waiting
  state "Waiting for telemetry to agree" as Held

  [*] --> Idle
  Idle --> Running: you tap (the button flips at once)
  Running --> Waiting: you tap again
  Waiting --> Waiting: you tap again (the newest tap replaces the waiting one)
  Waiting --> Running: the call returns, the waiting tap differs: send it
  Waiting --> Held: the call returns, the waiting tap is the same: nothing to send
  Running --> Held: the call returns
  Held --> Running: you tap
  Held --> Idle: telemetry agrees with the last tap
```

## Rules

| Rule | In plain words |
|---|---|
| `LastTapWins` | Once no call is running and no tap waits, the torrent is running if your last tap was Resume and stopped if it was Pause. |
| `ShowsLastTap` | From the moment you tap, the button offers the opposite of your last tap, so your next tap undoes it. |
| `TypeOK` | Every variable holds the kind of value its comment promises. |

The person in the model taps up to four times. The first tap means what the button shows; each later tap means the opposite of the one before, because that is what the button showed (or should have).

## Designs tried

| Design | What it did | Result |
|---|---|---|
| `PauseTaps.cfg` | Shipped. The row button and the torrent screen's button read the list row with the pending tap applied (`useTapView`). No tap is dropped: one call runs per torrent, the newest tap that comes in meanwhile waits and is sent when the call returns, unless the engine already got the same thing. A pending tap ends only when its call returned and telemetry agrees. | Both rules hold in all 100 reachable states. |
| `BeforeFix.cfg` | The code before this fix: the torrent screen's button read its own one-second poll, a tap was dropped while the previous one was pending (the row's button was disabled, and `pauseTorrent`/`resumeTorrent` returned early), and a pending tap ended as soon as telemetry agreed. | `LastTapWins` breaks in 3 steps: the torrent is paused, you tap Resume, you tap Pause while the resume runs (dropped), and the resume returns. It downloads although your last tap was Pause. |
| `DropWhilePending.cfg` | The button follows the tap at once, but a tap that comes in while one is pending is dropped. | `LastTapWins` breaks in 3 steps, the same way. |
| `StaleDetailButton.cfg` | No tap is dropped, but the torrent screen's button reads its own poll. | `LastTapWins` breaks in 3 steps: you tap Resume, then tap again meaning Pause, but the button still says Resume (the poll hasn't caught up), so a second resume is sent. The torrent downloads. |
| `SettleEarly.cfg` | No tap is dropped and the button follows the tap, but a pending tap ends as soon as telemetry agrees, even before its call returned. | `LastTapWins` breaks in 7 steps: you tap Resume, then Pause while it runs. Telemetry from before the resume still says paused, so the Pause entry ends. The resume returns, telemetry says running, and the button offers Pause again although your last tap was Pause. Your next tap, meant as Resume, sends a pause. |

## Actions and the code they stand for

| Action | Code |
|---|---|
| `YouTap` | `TransferCard.tsx` Pause/Resume button (a pending resume shows Pause; the button only waits for the saved list) and `app/torrent/[id].tsx` `handlePlayPause` (reads `useTapView`). Both call `EngineContext.tsx` `pauseTorrent`/`resumeTorrent` → `sendTap`: `beginTap` records the entry, then the call is sent, or stored as the torrent's waiting tap when one is running. |
| `CallReturns` | `sendTap`'s loop: `maglevEngine.pause`/`resume` → `MaglevEngineModule.kt` `engine(...)`, which runs every call on the single `maglev-control` thread, in order. When the waiting tap differs from what was sent, it is sent next; otherwise `endTap` confirms the newest entry. |
| `Telemetry` | `EngineContext.tsx` `ingest` → `settlePending` (`utils/optimistic.ts`): a pause or resume entry ends when telemetry agrees and its call returned. |
| `DetailPoll` | `components/detail/useTorrentDetail.ts`: `getDetail` once a second. The button no longer reads it. |

## What the model leaves out

- **The engine.** A call's effect is atomic here. How a resume goes through the tick, and why a tick can't undo a later pause, is the `transfer-rules` model.
- **The five-second fallback.** A pending tap whose confirmation never comes is dropped after five seconds (`OVERRIDE_TIMEOUT_MS`) and the row shows telemetry again. Calls return in milliseconds, so the model has no clock.
- **Pause all, Resume all and Play.** They use the same pending entries but not the per-torrent queue. Pause all and Resume all skip torrents with a pending tap.
- **A failed call.** The newest entry is dropped and the row shows the engine's state again, with one notice.
- **Rules holding the torrent.** A resume on a torrent a rule holds stays paused by the rule; the button then offers Resume anyway or the setting, as before.

## On a phone

1. On a downloading torrent capped at 256 KB/s, open its screen and tap Pause/Resume four times, 0.6 s apart, starting from Paused. The last tap is Pause. After 10 s it is Paused with no download speed. Do it three times.
2. The same, starting from Downloading: the last tap is Resume, so after 10 s it downloads.
3. Repeat 1 and 2 on the Transfers row's button.
4. Tap five times about a second apart: the state matches the last tap.
5. No "Couldn't change the torrent state" notice appears during any burst.
