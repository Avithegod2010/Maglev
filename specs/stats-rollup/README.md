# Stats: yearly rollup, finish writes, restore and Forget

Planned (issue #503). Design: [handbook/designs/stats-revamp.md](../../handbook/designs/stats-revamp.md).

Stats keeps one row per finished download for a year. After that, whole months are folded into monthly totals. The same database also takes the recorder's finish writes, a backup restore and **Forget history**. Android can close Maglev at any moment, even halfway through a write. The model checks three things whatever the order of events:

- no download is counted twice;
- no finish the recorder has marked as written is lost;
- the day totals still agree with the detail rows plus the monthly totals;
- nothing **Forget history** removed comes back, unless you restore it.

Check it:

```bash
node scripts/check-models.js specs/stats-rollup
```

## States of one finished download

```mermaid
stateDiagram-v2
  state "Finished, not written" as Seen
  state "Detail row" as Row
  state "In a monthly total" as Folded
  [*] --> Seen: the engine reports it finished
  Seen --> Row: the recorder writes row, day +1 and baseline in one transaction
  Seen --> Seen: Android closes Maglev (nothing written)
  Row --> Folded: the rollup folds its whole month, in one transaction
  Row --> Row: Android closes Maglev mid-rollup (rolled back)
  Row --> [*]: Forget history
  Folded --> [*]: Forget history
```

## Rules

| Rule | In plain words |
|---|---|
| `NeverTwice` | A download is never counted twice across detail rows and monthly totals, even after a restore. |
| `NoneLost` | Once the recorder has marked a finish as written, the finish is counted. |
| `DailyMatches` | For every download that did not come from a backup, the day totals agree with detail rows plus monthly totals. |
| `ForgetHolds` | After Forget history, no download it removed is counted again unless a restore brings it back. |
| `TypeOK` | Every variable holds the kind of value its comment promises. |

## Designs tried

| Design | What it did | Result |
|---|---|---|
| `Queued.cfg` (chosen) | Every write goes through one queue on the stats connection. Forget runs on the recorder's queue and drops plans not yet written. A finish writes its row, its day's +1 and the recorder baseline in one transaction. The rollup is one transaction per month. A restore skips a row whose id is already a row here or whose month is already folded here, and adds a month's total only when this phone has neither a total nor rows for that month. | All rules hold in all 2,022 reachable states. |
| `Shared.cfg` | Today's connection use: the recorder writes while the rollup's `BEGIN` is open, and the baseline sits in the kv store. | `NoneLost` breaks in 10 steps. A finish lands inside the open rollup transaction and its baseline is saved. Android then closes Maglev, the rollback removes the row, and the baseline says it was written. |
| `ImportById.cfg` | Today's restore rule: rows by id only, months by month only. | `NeverTwice` breaks in 9 steps. You export a backup, the rollup folds a row, then you restore that backup, and the row comes back while its month total still counts it. |
| `StaleForget.cfg` | Forget clears the tables but leaves a plan the recorder made just before. | `ForgetHolds` breaks in 4 steps. A download finishes and the recorder plans its write. You tap Forget history, then the stale plan writes the row back. |
| `SplitFinish.cfg` | Today's finish write: insert the row, then the day's +1, then save the baseline, as three writes. | `DailyMatches` breaks in 4 steps. Android closes Maglev between the insert and the +1. On the next start the insert is ignored, so the day never gets its +1. |

## Actions and the code they stand for

| Action | Code |
|---|---|
| `EngineFinishes` | The engine sets `finishedAt` on a snapshot (`utils/stats/recorder.ts` `toItems`). |
| `RecorderPlans` | `createRecorder().run` → `planWrites` (`recorder.ts:275`): the plan waits in memory (`latest`). |
| `RecordFinish` | `createRecorder().commit` → `store.commitPlan` (new): rows, day counts and baseline in one transaction. |
| `SplitInsert`, `SplitDailyAndBase` | Today's `store.recordFinished`, then `addDaily`, then `baselineIO.save` (rejected). |
| `FoldBegin`, `FoldCommit` | `store.foldOld`: one transaction per month, inside `store.serial`. |
| `Export`, `Import` | `store.exportSection`, `store.importSection`. |
| `Forget` | `recorder.forget` → `store.forget` (Forget history): on the recorder's queue, then `serial`; drops `latest` and pending counts. |
| `Export` | One read transaction inside `serial`, so it never sees half a fold. |
| `Crash`, `Restart`, `MonthPasses` | Android and the calendar do these. No Maglev code runs. |

## What the model leaves out

- **Byte counts.** They ride in the same transaction as the finish, so they break the same way and are fixed by the same design.
- **Day rows in a restore.** They merge per day, not per download, so restored downloads are left out of `DailyMatches`.
- **The month a row is folded into.** It is the month the download finished in. A timezone change can move a row across a month edge, but that doesn't change how many times it is counted.
- **Moving the baseline from the kv store into the database.** It is a copy and then a delete, and running it twice is harmless; see the spec.
- **Milestones, month parts and records.** They are written in the same transactions as the rows they come from.
- **Ad-block counters.** They are plain day sums, written from memory once a minute. Losing up to a minute of counts when Android closes Maglev is accepted.
