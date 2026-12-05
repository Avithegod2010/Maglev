----------------------------- MODULE StatsRollup -----------------------------
(* Stats keeps one row per finished download for a year, then folds whole old
   months into monthly totals. The same stats database also takes the
   recorder's finish writes, a backup restore and Forget history, and Android
   can close Maglev at any moment, even halfway through a write.

   The rules worth checking:
   - a finished download is counted at most once, across the detail rows and
     the monthly totals, whatever order things happen in;
   - a finish the recorder has marked as written is never lost;
   - the day totals agree with the detail rows and the monthly totals.

   Downloads are abstract ids. Time is a month counter; a month is old enough
   to fold when it is at least 2 behind "now" (standing in for "more than a
   year ago"). Sums are modelled as per-download counts so that double
   counting is visible. *)

EXTENDS Naturals, FiniteSets

CONSTANTS
  D,        \* example downloads, e.g. {"a", "b"}
  MaxNow,   \* last month the model reaches, e.g. 3
  DESIGN    \* "queued" (chosen), "shared", "importById", "splitFinish" or "staleForget"

VARIABLES
  up,       \* Maglev is running
  now,      \* the current month
  fmonth,   \* month each download finished in, 0 = not finished yet
  done,     \* downloads the engine reports as finished
  base,     \* finishes the recorder has marked as written (its saved baseline)
  rec,      \* detail rows (committed)
  daily,    \* per download: times it was added to a day's finished count
  fold,     \* per download: times it was added to a monthly total
  fmonths,  \* months that have a monthly total (committed)
  txn,      \* the open fold transaction: "none" or "fold"
  cap,      \* rows the open fold transaction is folding
  joined,   \* finish writes that ran inside the open fold transaction ("shared" only)
  stepOf,   \* "splitFinish" only: how far a finish write got
  owed,     \* finishes that must be counted (cleared by Forget)
  planned,  \* finishes the recorder has put in a plan it has not committed yet (memory)
  gone,     \* downloads Forget history removed
  imported, \* downloads that arrived from a backup (their day rows are not per download)
  bak       \* the last backup taken, or the empty record

vars == <<up, now, fmonth, done, base, rec, daily, fold, fmonths, txn, cap, joined, stepOf, owed, planned, gone, imported, bak>>

NoBak == [has |-> FALSE, rec |-> {}, folded |-> {}, fmonths |-> {}]

Months == 1..MaxNow

TypeOK ==
  /\ up \in BOOLEAN
  /\ now \in Months
  /\ fmonth \in [D -> 0..MaxNow]
  /\ done \subseteq D /\ base \subseteq D /\ rec \subseteq D
  /\ daily \in [D -> 0..3] /\ fold \in [D -> 0..3]
  /\ fmonths \subseteq Months
  /\ txn \in {"none", "fold"}
  /\ cap \subseteq D /\ joined \subseteq D
  /\ stepOf \in [D -> {"idle", "inserted"}]
  /\ owed \subseteq D /\ planned \subseteq D /\ gone \subseteq D /\ imported \subseteq D

Init ==
  /\ up = TRUE /\ now = 1
  /\ fmonth = [d \in D |-> 0]
  /\ done = {} /\ base = {} /\ rec = {}
  /\ daily = [d \in D |-> 0] /\ fold = [d \in D |-> 0]
  /\ fmonths = {} /\ txn = "none" /\ cap = {} /\ joined = {}
  /\ stepOf = [d \in D |-> "idle"]
  /\ owed = {} /\ planned = {} /\ gone = {} /\ imported = {} /\ bak = NoBak

Count(d) == (IF d \in rec THEN 1 ELSE 0) + fold[d]

\* Writes wait for an open fold transaction, except in the "shared" design,
\* where they run on the same connection and land inside it.
WriteMayRun == txn = "none" \/ DESIGN = "shared"

Inc(f, S) == [d \in DOMAIN f |-> IF d \in S THEN f[d] + 1 ELSE f[d]]

EngineFinishes(d) ==
  /\ fmonth[d] = 0
  /\ fmonth' = [fmonth EXCEPT ![d] = now]
  /\ done' = done \cup {d}
  /\ UNCHANGED <<up, now, base, rec, daily, fold, fmonths, txn, cap, joined, stepOf, owed, planned, gone, imported, bak>>

\* The recorder compares a snapshot with its baseline and plans a write. The
\* plan lives in memory until the write runs.
RecorderPlans(d) ==
  /\ up /\ d \in done \ base /\ d \notin planned
  /\ planned' = planned \cup {d}
  /\ UNCHANGED <<up, now, fmonth, done, base, rec, daily, fold, fmonths, txn, cap, joined, stepOf, owed, gone, imported, bak>>

\* Chosen: the row, the day's +1 and the baseline in one transaction. The row
\* is skipped when the id is already a row. A late finish in a month that is
\* already folded is still written as a row; the next rollup adds it.
RecordFinish(d) ==
  /\ DESIGN # "splitFinish"
  /\ up /\ d \in planned /\ WriteMayRun
  /\ planned' = planned \ {d}
  /\ LET fresh == d \notin rec /\ d \notin joined IN
     IF txn = "fold"
     THEN /\ joined' = IF fresh THEN joined \cup {d} ELSE joined
          /\ UNCHANGED <<rec, daily>>
     ELSE /\ rec' = IF fresh THEN rec \cup {d} ELSE rec
          /\ daily' = IF fresh THEN [daily EXCEPT ![d] = @ + 1] ELSE daily
          /\ UNCHANGED joined
  \* "shared" keeps today's baseline in the kv store: saved as soon as the
  \* write returns, even when the write sits in an uncommitted transaction.
  /\ base' = base \cup {d}
  /\ owed' = owed \cup {d}
  /\ UNCHANGED <<up, now, fmonth, done, fold, fmonths, txn, cap, stepOf, gone, imported, bak>>

\* Today's code: insert the row, then add the day's +1 only if the insert was
\* new, then save the baseline. Three separate writes.
SplitInsert(d) ==
  /\ DESIGN = "splitFinish"
  /\ up /\ txn = "none" /\ d \in planned /\ stepOf[d] = "idle"
  /\ IF d \notin rec
     THEN /\ rec' = rec \cup {d} /\ stepOf' = [stepOf EXCEPT ![d] = "inserted"]
          /\ UNCHANGED <<base, owed, planned>>
     ELSE /\ base' = base \cup {d} /\ owed' = owed \cup {d} /\ planned' = planned \ {d}
          /\ UNCHANGED <<rec, stepOf>>
  /\ UNCHANGED <<up, now, fmonth, done, daily, fold, fmonths, txn, cap, joined, gone, imported, bak>>

SplitDailyAndBase(d) ==
  /\ DESIGN = "splitFinish"
  /\ up /\ txn = "none" /\ stepOf[d] = "inserted"
  /\ daily' = [daily EXCEPT ![d] = @ + 1]
  /\ base' = base \cup {d} /\ owed' = owed \cup {d}
  /\ stepOf' = [stepOf EXCEPT ![d] = "idle"]
  /\ planned' = planned \ {d}
  /\ UNCHANGED <<up, now, fmonth, done, rec, fold, fmonths, txn, cap, joined, gone, imported, bak>>

\* The rollup: one whole month at least 2 behind now per transaction.
FoldBegin ==
  /\ up /\ txn = "none"
  /\ \E m \in Months :
       /\ m + 2 <= now
       /\ cap' = {d \in rec : fmonth[d] = m}
       /\ cap' # {}
  /\ txn' = "fold"
  /\ UNCHANGED <<up, now, fmonth, done, base, rec, daily, fold, fmonths, joined, stepOf, owed, planned, gone, imported, bak>>

FoldCommit ==
  /\ up /\ txn = "fold"
  /\ rec' = (rec \ cap) \cup joined
  /\ daily' = Inc(daily, joined)
  /\ fold' = Inc(fold, cap)
  /\ fmonths' = fmonths \cup {fmonth[d] : d \in cap}
  /\ txn' = "none" /\ cap' = {} /\ joined' = {}
  /\ UNCHANGED <<up, now, fmonth, done, base, stepOf, owed, planned, gone, imported, bak>>

\* Android closes Maglev. An open transaction rolls back; memory is gone.
Crash ==
  /\ up
  /\ up' = FALSE
  /\ txn' = "none" /\ cap' = {} /\ joined' = {}
  /\ stepOf' = [d \in D |-> "idle"]
  /\ planned' = {}
  /\ UNCHANGED <<now, fmonth, done, base, rec, daily, fold, fmonths, owed, gone, imported, bak>>

Restart ==
  /\ ~up /\ up' = TRUE
  /\ UNCHANGED <<now, fmonth, done, base, rec, daily, fold, fmonths, txn, cap, joined, stepOf, owed, planned, gone, imported, bak>>

MonthPasses ==
  /\ now < MaxNow /\ now' = now + 1
  /\ UNCHANGED <<up, fmonth, done, base, rec, daily, fold, fmonths, txn, cap, joined, stepOf, owed, planned, gone, imported, bak>>

Export ==
  /\ up /\ txn = "none"
  /\ bak' = [has |-> TRUE, rec |-> rec, folded |-> {d \in D : fold[d] > 0}, fmonths |-> fmonths]
  /\ UNCHANGED <<up, now, fmonth, done, base, rec, daily, fold, fmonths, txn, cap, joined, stepOf, owed, planned, gone, imported>>

\* Restore, one transaction.
\* Chosen: a row is added only when its id is not a row here and its month is
\* not folded here (a folded month is closed to restores); a
\* month's total is added only when this phone has no total and no rows for
\* that month (the phone wins a month both have).
\* "importById" is today's rule: rows by id only, months by month only.
Import ==
  /\ up /\ txn = "none" /\ bak.has
  /\ LET newRec == IF DESIGN = "importById" THEN {d \in bak.rec : d \notin rec}
                   ELSE {d \in bak.rec : d \notin rec /\ fmonth[d] \notin fmonths}
         phoneRowMonths == {fmonth[d] : d \in rec}
         newMonths == IF DESIGN = "importById" THEN bak.fmonths \ fmonths
                      ELSE {m \in bak.fmonths : m \notin fmonths /\ m \notin phoneRowMonths}
         newFold == {d \in bak.folded : fmonth[d] \in newMonths}
     IN /\ rec' = rec \cup newRec
        /\ fold' = Inc(fold, newFold)
        /\ fmonths' = fmonths \cup newMonths
        /\ imported' = imported \cup newRec \cup newFold
  /\ UNCHANGED <<up, now, fmonth, done, base, daily, txn, cap, joined, stepOf, owed, planned, gone, bak>>

\* Forget history: every table and the baseline, in one transaction. The
\* recorder then treats everything the engine lists as already seen.
\* Chosen: it runs on the recorder's own queue and drops the plans not yet
\* written. "staleForget" leaves them, and a stale plan writes old history back.
Forget ==
  /\ up /\ txn = "none"
  /\ rec' = {} /\ fmonths' = {}
  /\ daily' = [d \in D |-> 0] /\ fold' = [d \in D |-> 0]
  /\ base' = done
  /\ owed' = {} /\ imported' = {}
  /\ stepOf' = [d \in D |-> "idle"]
  /\ planned' = IF DESIGN = "staleForget" THEN planned ELSE {}
  /\ gone' = done
  /\ UNCHANGED <<up, now, fmonth, done, txn, cap, joined, bak>>

Next ==
  \/ \E d \in D : EngineFinishes(d) \/ RecorderPlans(d) \/ RecordFinish(d) \/ SplitInsert(d) \/ SplitDailyAndBase(d)
  \/ FoldBegin \/ FoldCommit
  \/ Crash \/ Restart \/ MonthPasses
  \/ Export \/ Import \/ Forget

Spec == Init /\ [][Next]_vars

Quiet == txn = "none" /\ \A d \in D : stepOf[d] = "idle"

\* Rules.

\* No download is counted twice across detail rows and monthly totals.
NeverTwice == \A d \in D : Count(d) <= 1

\* A finish the recorder marked as written is counted.
NoneLost == Quiet => \A d \in owed : Count(d) = 1

\* Day totals agree with rows plus monthly totals (restored downloads aside:
\* their day rows arrive per day, not per download).
DailyMatches == Quiet => \A d \in D \ imported : daily[d] = Count(d)

\* After Forget history, nothing it removed comes back, unless you restore it.
ForgetHolds == \A d \in gone \ imported : Count(d) = 0
=============================================================================
