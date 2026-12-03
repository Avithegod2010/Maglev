--------------------------- MODULE TransferRules ---------------------------
(* Models how governance rules hold and release a transfer across Kotlin and Rust:
     - EngineHost.kt (evaluateGovernance, startup hold, active blocks)
     - scheduler.rs (EXEMPTABLE_TAGS, tag_blocks, plan)
     - engine.rs (pause, resume, resume_anyway, set_transfers_allowed, tick, apply_action)

   Rules are plain strings pushed by Kotlin into Rust's `blocked` set. Some rules
   can be overridden per transfer ("Resume anyway"), safety and physical rules
   never can, `seed_metered` applies only while seeding, `storage_full` applies
   only while downloading, and a user pause always wins over rule changes.

   The scheduler tick is split in three steps, because the user's pause and resume
   don't wait for it: TickPlans (snapshot and plan under the tick lock),
   TickApplies (write paused_by) and TickFinishes (the awaited librqbit pause or
   unpause returns). Anything you or Kotlin do can land between them.

   A second torrent can be moving its files to another folder. do_move takes the
   tick lock to pause it (MovePauses), copies without the lock (MoveCopies), and
   takes the lock again to point the torrent at the new folder (MoveSwaps). While
   it copies, other callers can take the lock: the free-space poll clearing
   storage_full (HealthCheckedBeforeLock, then ClearHealth) and the file scan's
   recheck (ScanCheckedBeforeLock, then ScanRechecks). Each checked for the move
   before waiting for the lock, and must check again once it has the lock. *)

CONSTANTS
  DESIGN, \* "shipped", "overrideBypassesAll", "overrideLeaksToSeeding",
          \* "userPauseOverwritten", "noGenGuard", "noTickLoop",
          \* "maintenanceNoRecheck", "moveHoldsTickLock" or "noMoveRecheck"
  CALLERS \* TRUE: model the callers that take the tick lock during a move's copy (set_health
          \* and the file scan's recheck). Their steps are single steps under the lock, so they
          \* never hold off a tick; the temporal check leaves them out to stay fast, and
          \* MoveCallers.cfg checks the rules with them.

Exemptable    == {"wifi_only", "battery", "schedule", "seed_metered"}
NonExemptable == {"vpn_required", "storage_full", "startup"}
AllBlocks     == Exemptable \cup NonExemptable

VARIABLES
  phase,                \* "downloading" or "seeding"
  running,              \* TRUE while librqbit is actively transferring
  userPaused,           \* ground truth: the user paused this transfer and has not resumed it
  pausedBy,             \* persisted meta.paused_by: "none", "user", or a tag in AllBlocks
  allowedAnyway,        \* persisted meta.allowed_anyway ("Resume anyway")
  allowedAnywaySeeding, \* persisted meta.allowed_anyway_seeding (override granted while already seeding)
  blocks,               \* active governance tags in Rust's Engine.blocked
  tick,                 \* the scheduler tick: "idle", "planned" (snapshot taken, plan made) or
                        \* "applying" (paused_by written, librqbit call in flight)
  owed,                 \* something changed that only the next tick acts on (in code, tick_soon
                        \* waits on the tick lock, and the loop ticks every second)
  touched,              \* the user paused or resumed since the tick's snapshot
                        \* (in code: TorrentMeta.user_gen moved on)
  planAct,              \* the plan has an action for this transfer
  planRun,              \* the plan's running value
  planBy,               \* the plan's paused_by value
  kick,                 \* noTickLoop only: a caller is waiting to start a tick (always FALSE otherwise)
  maint,                \* TRUE while the engine holds the tick lock with the torrent briefly paused
                        \* (remove files, find more peers, forget files' data)
  move,                 \* the second torrent's move: "none", "copying" (MovePauses done, files being
                        \* copied) or "copied" (waiting for the lock to swap); state MOVING
  movedRunning,         \* the second torrent: librqbit is running it or checking its files
  waiting               \* the second torrent: a caller that found no move before it waited for the
                        \* tick lock: "none", "health" (set_health) or "scan" (scan_one)

MoveVars == <<move, movedRunning, waiting>>

vars == <<phase, running, userPaused, pausedBy, allowedAnyway, allowedAnywaySeeding, blocks,
          tick, owed, touched, planAct, planRun, planBy, kick, maint, MoveVars>>

TypeOK ==
  /\ phase \in {"downloading", "seeding"}
  /\ running \in BOOLEAN
  /\ userPaused \in BOOLEAN
  /\ pausedBy \in ({"none", "user"} \cup AllBlocks)
  /\ allowedAnyway \in BOOLEAN
  /\ allowedAnywaySeeding \in BOOLEAN
  /\ blocks \subseteq AllBlocks
  /\ tick \in {"idle", "planned", "applying"}
  /\ owed \in BOOLEAN
  /\ touched \in BOOLEAN
  /\ planAct \in BOOLEAN
  /\ planRun \in BOOLEAN
  /\ planBy \in ({"none", "user"} \cup AllBlocks)
  /\ kick \in BOOLEAN
  /\ maint \in BOOLEAN
  /\ move \in {"none", "copying", "copied"}
  /\ movedRunning \in BOOLEAN
  /\ waiting \in {"none", "health", "scan"}

\* Exact Rust tag_blocks(tag, facts) logic from scheduler.rs.
TagBlocks(tag, ph, exempt) ==
  IF tag = "seed_metered" /\ ph /= "seeding" THEN FALSE
  ELSE IF tag = "storage_full" /\ ph /= "downloading" THEN FALSE
  ELSE IF DESIGN = "overrideBypassesAll" THEN ~exempt
  ELSE ~(exempt /\ tag \in Exemptable)

\* Pick one blocking tag from bset that applies to (ph, exempt), or "none".
BlockingTag(bset, ph, exempt) ==
  LET matching == {t \in bset : TagBlocks(t, ph, exempt)}
  IN IF matching = {} THEN "none" ELSE CHOOSE t \in matching : TRUE

\* What scheduler.rs plan() wants for (running, paused_by).
Reconcile(curPausedBy, bset, ph, exempt) ==
  IF curPausedBy = "user" /\ DESIGN /= "userPauseOverwritten" THEN
    [run |-> FALSE, by |-> "user"]
  ELSE
    LET blocker == BlockingTag(bset, ph, exempt)
    IN IF blocker /= "none" THEN
         [run |-> FALSE, by |-> blocker]
       ELSE IF curPausedBy = "user" THEN
         [run |-> FALSE, by |-> "user"]
       ELSE
         [run |-> TRUE, by |-> "none"]

\* The apply step checks that the user didn't pause or resume since the snapshot (user_gen), and
\* after an unpause the tick pauses again if the user paused meanwhile. noGenGuard (the tick
\* before this fix) does neither.
ChecksUser == DESIGN /= "noGenGuard"

Init ==
  /\ phase = "downloading"
  /\ running = TRUE
  /\ userPaused = FALSE
  /\ pausedBy = "none"
  /\ allowedAnyway = FALSE
  /\ allowedAnywaySeeding = FALSE
  /\ blocks = {}
  /\ tick = "idle"
  /\ owed = FALSE
  /\ touched = FALSE
  /\ planAct = FALSE
  /\ planRun = FALSE
  /\ planBy = "none"
  /\ kick = FALSE
  /\ maint = FALSE
  /\ move = "none"
  /\ movedRunning = FALSE
  /\ waiting = "none"

\* The shipped engine ticks every second (start_tick_loop), so an owed tick always starts.
\* noTickLoop is a rejected design with no loop: only tick_soon starts a tick, and it gives up
\* when a tick is already in flight instead of waiting for the lock.
NoLoop == DESIGN = "noTickLoop"
MoveEnabled == DESIGN \in {"shipped", "moveHoldsTickLock", "noMoveRecheck"}
MoveBlocksTick == DESIGN = "moveHoldsTickLock"
\* Callers that take the tick lock and then touch the torrent check for a move again once they hold it.
RechecksMoveAfterLock == DESIGN /= "noMoveRecheck"
\* The tick lock is free: no tick, maintenance or (moveHoldsTickLock only) move holds it.
LockFree == tick = "idle" /\ ~maint /\ ~(MoveBlocksTick /\ move /= "none")
\* kick' for an action that calls tick_soon.
KickAfter(inFlightGivesUp) == NoLoop /\ ~(inFlightGivesUp /\ tick /= "idle")

TickVars == <<tick, touched, planAct, planRun, planBy>>

\* The plan and the touched flag are read only while a tick is in flight, so they are cleared when it
\* ends. Keeping old values in an idle state changes nothing that can happen next, but it multiplies
\* the states TLC has to walk, and the temporal check walks each one many times.
ClearPlan == planAct' = FALSE /\ planRun' = FALSE /\ planBy' = "none"
\* touched' for a pause or resume: it matters only to a tick that has planned and not yet applied.
TouchedAfterTap == touched' = (tick = "planned")

\* Kotlin pushes a rule block (e.g. mobile data, VPN dropped, low battery, schedule, low storage).
\* Rust stores it and asks for a tick; the tick does the pausing.
RuleTurnsOn(t) ==
  /\ t \in (AllBlocks \ {"startup"})
  /\ t \notin blocks
  /\ blocks' = blocks \cup {t}
  /\ owed' = TRUE
  /\ kick' = (kick \/ KickAfter(TRUE))
  /\ UNCHANGED <<phase, running, userPaused, pausedBy, allowedAnyway, allowedAnywaySeeding, TickVars, maint, MoveVars>>

\* Kotlin lifts a rule block when the condition clears.
RuleTurnsOff(t) ==
  /\ t \in blocks
  /\ blocks' = blocks \ {t}
  /\ owed' = TRUE
  /\ kick' = (kick \/ KickAfter(TRUE))
  /\ UNCHANGED <<phase, running, userPaused, pausedBy, allowedAnyway, allowedAnywaySeeding, TickVars, maint, MoveVars>>

\* The user pauses the transfer: sets paused_by = "user", clears allowed_anyway and pauses
\* librqbit right away, without waiting for the tick.
YouPause ==
  /\ ~userPaused
  /\ userPaused' = TRUE
  /\ pausedBy' = "user"
  /\ running' = FALSE
  /\ allowedAnyway' = FALSE
  /\ allowedAnywaySeeding' = FALSE
  /\ TouchedAfterTap
  /\ UNCHANGED <<phase, blocks, owed, tick, planAct, planRun, planBy, kick, maint, MoveVars>>

\* The user taps Resume (without override): clears paused_by, and the next tick decides.
YouResume ==
  /\ userPaused
  /\ userPaused' = FALSE
  /\ pausedBy' = "none"
  /\ owed' = TRUE
  /\ TouchedAfterTap
  /\ kick' = (kick \/ KickAfter(FALSE))
  /\ UNCHANGED <<phase, running, allowedAnyway, allowedAnywaySeeding, blocks, tick, planAct, planRun, planBy, maint, MoveVars>>

\* The user taps "Resume anyway": sets allowed_anyway (and remembers if already seeding), and the next tick decides.
YouResumeAnyway ==
  /\ ~running
  /\ userPaused' = FALSE
  /\ pausedBy' = "none"
  /\ allowedAnyway' = TRUE
  /\ allowedAnywaySeeding' = (phase = "seeding")
  /\ owed' = TRUE
  /\ TouchedAfterTap
  /\ kick' = (kick \/ KickAfter(FALSE))
  /\ UNCHANGED <<phase, running, blocks, tick, planAct, planRun, planBy, maint, MoveVars>>

\* A running download finishes. The next tick sees it.
DownloadFinishes ==
  /\ phase = "downloading"
  /\ running
  /\ phase' = "seeding"
  /\ owed' = TRUE
  /\ kick' = (kick \/ KickAfter(FALSE))
  /\ UNCHANGED <<running, userPaused, pausedBy, allowedAnyway, allowedAnywaySeeding, blocks, TickVars, maint, MoveVars>>

\* Engine restarts: nativeInit holds every transfer with "startup" until Kotlin evaluates governance.
\* A tick or move that was running is gone.
EngineRestarts ==
  /\ "startup" \notin blocks
  /\ blocks' = blocks \cup {"startup"}
  /\ owed' = TRUE
  /\ tick' = "idle"
  /\ touched' = FALSE
  /\ kick' = NoLoop
  /\ maint' = FALSE
  /\ move' = "none"
  /\ movedRunning' = FALSE
  /\ waiting' = "none"
  /\ ClearPlan
  /\ UNCHANGED <<phase, running, userPaused, pausedBy, allowedAnyway, allowedAnywaySeeding>>

\* The tick takes the tick lock, snapshots the facts under the meta lock and runs plan().
\* The snapshot drops a download's "Resume anyway" once it has finished.
TickPlans ==
  /\ LockFree
  /\ NoLoop => kick
  /\ kick' = FALSE
  /\ LET exempt == IF DESIGN = "overrideLeaksToSeeding" THEN allowedAnyway
                   ELSE IF phase = "seeding" /\ allowedAnyway /\ ~allowedAnywaySeeding THEN FALSE
                   ELSE allowedAnyway
         res == Reconcile(pausedBy, blocks, phase, exempt)
     IN /\ allowedAnyway' = exempt
        /\ planAct' = (res.run /= running \/ res.by /= pausedBy)
        /\ planRun' = res.run
        /\ planBy' = res.by
  /\ tick' = "planned"
  /\ owed' = FALSE
  /\ touched' = FALSE
  /\ UNCHANGED <<phase, running, userPaused, pausedBy, allowedAnywaySeeding, blocks, maint, MoveVars>>

\* apply_action writes paused_by under the meta lock, then starts the librqbit call.
\* The shipped design skips the action when the user paused or resumed since the snapshot.
TickApplies ==
  /\ tick = "planned"
  /\ IF planAct /\ ~(ChecksUser /\ touched)
       THEN /\ pausedBy' = planBy
            /\ tick' = "applying"
            /\ UNCHANGED <<touched, planAct, planRun, planBy>>
       ELSE /\ tick' = "idle"
            /\ UNCHANGED pausedBy
            /\ touched' = FALSE
            /\ ClearPlan
  /\ UNCHANGED <<phase, running, userPaused, allowedAnyway, allowedAnywaySeeding, blocks,
                 owed, kick, maint, MoveVars>>

\* The awaited librqbit pause or unpause returns. The shipped design pauses again when the
\* user paused while the unpause was in flight (their own pause found it still paused).
TickFinishes ==
  /\ tick = "applying"
  /\ running' = IF ChecksUser /\ pausedBy = "user" THEN FALSE ELSE planRun
  /\ tick' = "idle"
  /\ touched' = FALSE
  /\ ClearPlan
  /\ UNCHANGED <<phase, userPaused, pausedBy, allowedAnyway, allowedAnywaySeeding, blocks,
                 owed, kick, maint, MoveVars>>

\* Remove files, Find more peers or forget files' data on a live torrent: take the tick lock
\* (no tick in flight), pause librqbit, do the work. paused_by is not touched.
MaintenancePauses ==
  /\ LockFree
  /\ running
  /\ maint' = TRUE
  /\ running' = FALSE
  /\ UNCHANGED <<phase, userPaused, pausedBy, allowedAnyway, allowedAnywaySeeding, blocks,
                 tick, owed, touched, planAct, planRun, planBy, kick, MoveVars>>

\* ...then unpause and release the lock. The shipped design pauses again if you paused meanwhile
\* (your pause found librqbit already paused and did nothing).
MaintenanceUnpauses ==
  /\ maint
  /\ maint' = FALSE
  /\ running' = ~(DESIGN /= "maintenanceNoRecheck" /\ pausedBy = "user")
  /\ UNCHANGED <<phase, userPaused, pausedBy, allowedAnyway, allowedAnywaySeeding, blocks,
                 tick, owed, touched, planAct, planRun, planBy, kick, MoveVars>>

\* do_move's first locked step: take the tick lock and pause the second torrent's handle (the one
\* the session holds now). Its `moves` entry is added just before, without the lock; a caller that
\* takes the lock in between sees no move and does its work before this pause, so the two are one
\* step here. Under moveHoldsTickLock the lock stays held until MoveSwaps.
MovePauses ==
  /\ MoveEnabled
  /\ move = "none"
  /\ LockFree
  /\ move' = "copying"
  /\ movedRunning' = FALSE
  /\ UNCHANGED <<phase, running, userPaused, pausedBy, allowedAnyway, allowedAnywaySeeding, blocks,
                 tick, owed, touched, planAct, planRun, planBy, kick, maint, waiting>>

\* execute_moves copies the files, without the tick lock (moveHoldsTickLock: still holding it). A
\* copy can take minutes, so this step has no fairness: rules for the first torrent must not wait
\* for it. A failed copy rolls the files back and the move ends here (run_move records the error,
\* the torrent stays paused and the MOVING marker goes).
MoveCopies ==
  /\ move = "copying"
  /\ move' \in {"copied", "none"}
  /\ UNCHANGED <<phase, running, userPaused, pausedBy, allowedAnyway, allowedAnywaySeeding, blocks,
                 tick, owed, touched, planAct, planRun, planBy, kick, maint, movedRunning, waiting>>

\* do_move's second locked step: forget the torrent and add it back, paused, at the new folder (or
\* at the old one when the re-add fails, after the files are moved back). The MOVING marker goes
\* when the move task ends, after the lock is let go; callers still refuse until then, so ending
\* the move here only lets them act a little earlier on a torrent that no longer moves.
MoveSwaps ==
  /\ move = "copied"
  /\ tick = "idle" /\ ~maint
  /\ move' = "none"
  /\ movedRunning' = FALSE
  /\ UNCHANGED <<phase, running, userPaused, pausedBy, allowedAnyway, allowedAnywaySeeding, blocks,
                 tick, owed, touched, planAct, planRun, planBy, kick, maint, waiting>>

\* Kotlin's free-space poll (StorageHealthDriver.pollFreeSpace) calls set_health(id, "") on the second
\* torrent, tagged storage_full and stopped by librqbit's write error. set_health refuses a moving
\* torrent first (reject_if_moving), then waits for the tick lock.
HealthCheckedBeforeLock ==
  /\ CALLERS
  /\ waiting = "none"
  /\ move = "none"
  /\ waiting' = "health"
  /\ UNCHANGED <<phase, running, userPaused, pausedBy, allowedAnyway, allowedAnywaySeeding, blocks,
                 tick, owed, touched, planAct, planRun, planBy, kick, maint, move, movedRunning>>

\* ...then, holding the lock, it clears the tag and restarts the torrent (restart_after_disk_full).
\* The shipped design checks for a move again first and refuses.
ClearHealth ==
  /\ waiting = "health"
  /\ LockFree
  /\ waiting' = "none"
  /\ movedRunning' = IF RechecksMoveAfterLock /\ move /= "none" THEN movedRunning ELSE TRUE
  /\ UNCHANGED <<phase, running, userPaused, pausedBy, allowedAnyway, allowedAnywaySeeding, blocks,
                 tick, owed, touched, planAct, planRun, planBy, kick, maint, move>>

\* The file scan (scan_one) skips a moving torrent, then finds every missing file is back...
ScanCheckedBeforeLock ==
  /\ CALLERS
  /\ waiting = "none"
  /\ move = "none"
  /\ waiting' = "scan"
  /\ UNCHANGED <<phase, running, userPaused, pausedBy, allowedAnyway, allowedAnywaySeeding, blocks,
                 tick, owed, touched, planAct, planRun, planBy, kick, maint, move, movedRunning>>

\* ...and rechecks it (recheck_async): under the tick lock it forgets the torrent and adds it back,
\* and librqbit reads every piece of its files. The shipped design checks for a move again first.
ScanRechecks ==
  /\ waiting = "scan"
  /\ LockFree
  /\ waiting' = "none"
  /\ movedRunning' = IF RechecksMoveAfterLock /\ move /= "none" THEN movedRunning ELSE TRUE
  /\ UNCHANGED <<phase, running, userPaused, pausedBy, allowedAnyway, allowedAnywaySeeding, blocks,
                 tick, owed, touched, planAct, planRun, planBy, kick, maint, move>>

Next ==
  \/ \E t \in (AllBlocks \ {"startup"}) : RuleTurnsOn(t)
  \/ \E t \in AllBlocks : RuleTurnsOff(t)
  \/ YouPause
  \/ YouResume
  \/ YouResumeAnyway
  \/ DownloadFinishes
  \/ EngineRestarts
  \/ TickPlans
  \/ TickApplies
  \/ TickFinishes
  \/ MaintenancePauses
  \/ MaintenanceUnpauses
  \/ MovePauses
  \/ MoveCopies
  \/ MoveSwaps
  \/ HealthCheckedBeforeLock
  \/ ClearHealth
  \/ ScanCheckedBeforeLock
  \/ ScanRechecks

\* A tick that is owed starts: the loop's next pass, or a waiting tick_soon.
OwedTickStarts == owed /\ TickPlans

\* Only the engine's own tick steps are fair. You, Kotlin and librqbit finishing a download may
\* stop doing anything at any point. The fairness is strong, not weak: an engine restart drops the
\* tick in flight, so with weak fairness an endless run of restarts could hold every tick off.
\* Strong fairness says a tick step that keeps becoming possible does happen.
Spec == Init /\ [][Next]_vars
        /\ SF_vars(OwedTickStarts) /\ SF_vars(TickApplies) /\ SF_vars(TickFinishes)
        /\ SF_vars(MaintenanceUnpauses)

\* No tick is in flight and none is owed: rule changes have been acted on.
Settled == LockFree /\ ~owed

\* --- Rules (invariants) ---

\* A transfer the user paused never runs, stays marked as paused by the user, and never keeps an
\* old "Resume anyway" override. This holds in every state, mid-tick too: a pause takes effect at once.
UserPauseStaysPaused ==
  userPaused => (~running /\ pausedBy = "user" /\ ~allowedAnyway)

\* Safety and physical rules (VPN, low storage while downloading, startup hold) always stop
\* the transfer once the tick has acted, even if the user tapped "Resume anyway".
SafetyRulesAlwaysHold ==
  ( Settled
    /\ ( "vpn_required" \in blocks
         \/ ("storage_full" \in blocks /\ phase = "downloading")
         \/ "startup" \in blocks ) ) => ~running

\* A "Resume anyway" tapped during a download never leaks into seeding on a metered link.
NoSeedLeak ==
  (Settled /\ phase = "seeding" /\ ~allowedAnywaySeeding
   /\ ("seed_metered" \in blocks \/ "wifi_only" \in blocks))
    => ~running

\* When the user didn't pause it and no active rule applies, the transfer is never stuck with a stale tag.
NoStuckRuleTag ==
  (Settled /\ ~userPaused /\ BlockingTag(blocks, phase, allowedAnyway) = "none")
    => (running /\ pausedBy = "none")

\* While the second torrent's files are being copied, nothing starts it or makes librqbit read
\* its files: they are half in the old folder and half in the new one.
MoveCopying == move /= "none"
MoveStaysStopped == MoveCopying => ~movedRunning

\* --- Rule that something eventually happens (temporal property) ---

SafetyRuleOn ==
  \/ "vpn_required" \in blocks
  \/ ("storage_full" \in blocks /\ phase = "downloading")
  \/ "startup" \in blocks

SeedRuleOn ==
  phase = "seeding" /\ ~allowedAnywaySeeding /\ ("seed_metered" \in blocks \/ "wifi_only" \in blocks)

RulesCleared == ~userPaused /\ BlockingTag(blocks, phase, allowedAnyway) = "none"

\* MaintenancePauses counts as a tap: it is you removing files or asking for more peers.
UserTaps == YouPause \/ YouResume \/ YouResumeAnyway \/ MaintenancePauses

\* The rules checked only once the tick has acted do come true. If a safety or seeding rule
\* keeps applying, the transfer ends up stopped for good. If nothing blocks a transfer you didn't
\* pause, and you eventually stop tapping, it ends up running with no tag. (Rules may flip and you
\* may tap forever; each tap skips the tick in flight, so without the second condition a stream of
\* taps could hold it off.) A tick that is owed but never runs breaks this.
RulesEventuallyHold ==
  /\ (<>[]SafetyRuleOn) => <>[](~running)
  /\ (<>[]SeedRuleOn) => <>[](~running)
  /\ ((<>[]RulesCleared) /\ <>[][~UserTaps]_vars) => <>[](running /\ pausedBy = "none")
=============================================================================
