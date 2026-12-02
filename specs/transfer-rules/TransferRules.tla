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
   unpause returns). Anything you or Kotlin do can land between them. *)

CONSTANTS
  DESIGN  \* "shipped", "overrideBypassesAll", "overrideLeaksToSeeding",
          \* "userPauseOverwritten", "noGenGuard", "noTickLoop",
          \* "maintenanceNoRecheck" or "moveHoldsTickLock"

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
  moving                \* TRUE while another torrent is copying/moving its files in do_move

vars == <<phase, running, userPaused, pausedBy, allowedAnyway, allowedAnywaySeeding, blocks,
          tick, owed, touched, planAct, planRun, planBy, kick, maint, moving>>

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
  /\ moving \in BOOLEAN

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
  /\ moving = FALSE

\* The shipped engine ticks every second (start_tick_loop), so an owed tick always starts.
\* noTickLoop is a rejected design with no loop: only tick_soon starts a tick, and it gives up
\* when a tick is already in flight instead of waiting for the lock.
NoLoop == DESIGN = "noTickLoop"
MoveEnabled == DESIGN \in {"shipped", "moveHoldsTickLock"}
MoveBlocksTick == DESIGN = "moveHoldsTickLock"
\* kick' for an action that calls tick_soon.
KickAfter(inFlightGivesUp) == NoLoop /\ ~(inFlightGivesUp /\ tick /= "idle")

TickVars == <<tick, touched, planAct, planRun, planBy>>

\* Kotlin pushes a rule block (e.g. mobile data, VPN dropped, low battery, schedule, low storage).
\* Rust stores it and asks for a tick; the tick does the pausing.
RuleTurnsOn(t) ==
  /\ t \in (AllBlocks \ {"startup"})
  /\ t \notin blocks
  /\ blocks' = blocks \cup {t}
  /\ owed' = TRUE
  /\ kick' = (kick \/ KickAfter(TRUE))
  /\ UNCHANGED <<phase, running, userPaused, pausedBy, allowedAnyway, allowedAnywaySeeding, TickVars, maint, moving>>

\* Kotlin lifts a rule block when the condition clears.
RuleTurnsOff(t) ==
  /\ t \in blocks
  /\ blocks' = blocks \ {t}
  /\ owed' = TRUE
  /\ kick' = (kick \/ KickAfter(TRUE))
  /\ UNCHANGED <<phase, running, userPaused, pausedBy, allowedAnyway, allowedAnywaySeeding, TickVars, maint, moving>>

\* The user pauses the transfer: sets paused_by = "user", clears allowed_anyway and pauses
\* librqbit right away, without waiting for the tick.
YouPause ==
  /\ ~userPaused
  /\ userPaused' = TRUE
  /\ pausedBy' = "user"
  /\ running' = FALSE
  /\ allowedAnyway' = FALSE
  /\ allowedAnywaySeeding' = FALSE
  /\ touched' = TRUE
  /\ UNCHANGED <<phase, blocks, owed, tick, planAct, planRun, planBy, kick, maint, moving>>

\* The user taps Resume (without override): clears paused_by, and the next tick decides.
YouResume ==
  /\ userPaused
  /\ userPaused' = FALSE
  /\ pausedBy' = "none"
  /\ owed' = TRUE
  /\ touched' = TRUE
  /\ kick' = (kick \/ KickAfter(FALSE))
  /\ UNCHANGED <<phase, running, allowedAnyway, allowedAnywaySeeding, blocks, tick, planAct, planRun, planBy, maint, moving>>

\* The user taps "Resume anyway": sets allowed_anyway (and remembers if already seeding), and the next tick decides.
YouResumeAnyway ==
  /\ ~running
  /\ userPaused' = FALSE
  /\ pausedBy' = "none"
  /\ allowedAnyway' = TRUE
  /\ allowedAnywaySeeding' = (phase = "seeding")
  /\ owed' = TRUE
  /\ touched' = TRUE
  /\ kick' = (kick \/ KickAfter(FALSE))
  /\ UNCHANGED <<phase, running, blocks, tick, planAct, planRun, planBy, maint, moving>>

\* A running download finishes. The next tick sees it.
DownloadFinishes ==
  /\ phase = "downloading"
  /\ running
  /\ phase' = "seeding"
  /\ owed' = TRUE
  /\ kick' = (kick \/ KickAfter(FALSE))
  /\ UNCHANGED <<running, userPaused, pausedBy, allowedAnyway, allowedAnywaySeeding, blocks, TickVars, maint, moving>>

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
  /\ moving' = FALSE
  /\ UNCHANGED <<phase, running, userPaused, pausedBy, allowedAnyway, allowedAnywaySeeding,
                 planAct, planRun, planBy>>

\* The tick takes the tick lock, snapshots the facts under the meta lock and runs plan().
\* The snapshot drops a download's "Resume anyway" once it has finished.
TickPlans ==
  /\ tick = "idle"
  /\ ~maint
  /\ ~(MoveBlocksTick /\ moving)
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
  /\ UNCHANGED <<phase, running, userPaused, pausedBy, allowedAnywaySeeding, blocks, maint, moving>>

\* apply_action writes paused_by under the meta lock, then starts the librqbit call.
\* The shipped design skips the action when the user paused or resumed since the snapshot.
TickApplies ==
  /\ tick = "planned"
  /\ IF planAct /\ ~(ChecksUser /\ touched)
       THEN /\ pausedBy' = planBy
            /\ tick' = "applying"
       ELSE /\ tick' = "idle"
            /\ UNCHANGED pausedBy
  /\ UNCHANGED <<phase, running, userPaused, allowedAnyway, allowedAnywaySeeding, blocks,
                 owed, touched, planAct, planRun, planBy, kick, maint, moving>>

\* The awaited librqbit pause or unpause returns. The shipped design pauses again when the
\* user paused while the unpause was in flight (their own pause found it still paused).
TickFinishes ==
  /\ tick = "applying"
  /\ running' = IF ChecksUser /\ pausedBy = "user" THEN FALSE ELSE planRun
  /\ tick' = "idle"
  /\ UNCHANGED <<phase, userPaused, pausedBy, allowedAnyway, allowedAnywaySeeding, blocks,
                 owed, touched, planAct, planRun, planBy, kick, maint, moving>>

\* Remove files, Find more peers or forget files' data on a live torrent: take the tick lock
\* (no tick in flight), pause librqbit, do the work. paused_by is not touched.
MaintenancePauses ==
  /\ tick = "idle"
  /\ ~maint
  /\ ~(MoveBlocksTick /\ moving)
  /\ running
  /\ maint' = TRUE
  /\ running' = FALSE
  /\ UNCHANGED <<phase, userPaused, pausedBy, allowedAnyway, allowedAnywaySeeding, blocks,
                 tick, owed, touched, planAct, planRun, planBy, kick, moving>>

\* ...then unpause and release the lock. The shipped design pauses again if you paused meanwhile
\* (your pause found librqbit already paused and did nothing).
MaintenanceUnpauses ==
  /\ maint
  /\ maint' = FALSE
  /\ running' = ~(DESIGN /= "maintenanceNoRecheck" /\ pausedBy = "user")
  /\ UNCHANGED <<phase, userPaused, pausedBy, allowedAnyway, allowedAnywaySeeding, blocks,
                 tick, owed, touched, planAct, planRun, planBy, kick, moving>>

\* Another torrent starts moving its files to another folder. In the shipped design, do_move
\* releases tick_lock before copying files so rule ticks keep running. Under moveHoldsTickLock,
\* do_move takes tick_lock and holds it until MoveFinishes. No fairness on MoveFinishes: a long
\* copy can take minutes, and rules for other torrents must apply without waiting for it.
MoveStarts ==
  /\ MoveEnabled
  /\ ~moving
  /\ MoveBlocksTick => (tick = "idle" /\ ~maint)
  /\ moving' = TRUE
  /\ UNCHANGED <<phase, running, userPaused, pausedBy, allowedAnyway, allowedAnywaySeeding, blocks,
                 tick, owed, touched, planAct, planRun, planBy, kick, maint>>

MoveFinishes ==
  /\ moving
  /\ moving' = FALSE
  /\ UNCHANGED <<phase, running, userPaused, pausedBy, allowedAnyway, allowedAnywaySeeding, blocks,
                 tick, owed, touched, planAct, planRun, planBy, kick, maint>>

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
  \/ MoveStarts
  \/ MoveFinishes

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
Settled == tick = "idle" /\ ~owed /\ ~maint /\ ~(MoveBlocksTick /\ moving)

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
