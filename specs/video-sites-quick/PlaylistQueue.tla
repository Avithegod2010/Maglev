---------------------------- MODULE PlaylistQueue ----------------------------
(* Choose videos and the playlist queue (Maglev 1.3).

   A playlist link always opens Choose videos with every available video
   ticked. Download N videos writes a queue to disk. The queue runs in Kotlin
   under the foreground service, one entry at a time: read the entry (with its
   own time limit), mark it "adding" on disk, add it, mark the result.

   You can stop it. The disk can fill. Android can close Maglev at any step,
   including between "adding" on disk and the engine's answer, so the add may
   or may not have reached the engine. TLC tries both. *)

EXTENDS Naturals

CONSTANTS
  DESIGN,       \* "shipped" (PlaylistQueue.cfg) or one of the rejected designs named in README.md
  Entries,      \* a few playlist entries, e.g. {"e1", "e2", "e3"}
  Unavailable   \* entries the site marks private or removed: shown, never tickable

VARIABLES
  picker,     \* Choose videos: "closed" or "open"
  picked,     \* the entries ticked in Choose videos
  queue,      \* "none", "running", "stopped" (you tapped Stop adding), "full" (storage full),
              \* "done", or "lost" (rejected design: the queue lived in memory and Android closed Maglev)
  result,     \* each entry's result, saved on disk with the queue: "none" (not picked),
              \* "waiting", "reading", "adding", then one of the endings in Final
  current,    \* the entry being read or added, or "none"; in memory
  readProc,   \* the yt-dlp read for the current entry: "none" or "running"; in memory
  hangs,      \* the entries whose site never answers (TLC tries with and without one)
  engine,     \* the entries the queue added to Transfers
  adds,       \* how many times each entry was added to the engine
  frozen,     \* what Transfers held when the queue stopped or filled up
  disk,       \* "ok" or "full"
  alive,      \* FALSE while Android has Maglev closed
  deaths      \* how many times Android closed Maglev

vars == <<picker, picked, queue, result, current, readProc, hangs, engine, adds, frozen, disk, alive, deaths>>

Available == Entries \ Unavailable
Final == {"added", "duplicate", "readFailed", "tooLong", "noSpace", "stopped"}
InFlight == {"waiting", "reading", "adding"}

TypeOK ==
  /\ picker \in {"closed", "open"}
  /\ picked \subseteq Available
  /\ queue \in {"none", "running", "stopped", "full", "done", "lost"}
  /\ result \in [Entries -> {"none"} \cup InFlight \cup Final]
  /\ current \in Entries \cup {"none"}
  /\ readProc \in {"none", "running"}
  /\ hangs \subseteq Entries
  /\ engine \subseteq Entries
  /\ adds \in [Entries -> 0..2]
  /\ frozen \subseteq Entries
  /\ disk \in {"ok", "full"}
  /\ alive \in BOOLEAN
  /\ deaths \in 0..1

Init ==
  /\ picker = "closed"
  /\ picked = {}
  /\ queue = "none"
  /\ result = [e \in Entries |-> "none"]
  /\ current = "none"
  /\ readProc = "none"
  /\ hangs \in {{}} \cup {{e} : e \in Available}
  /\ engine = {}
  /\ adds = [e \in Entries |-> 0]
  /\ frozen = {}
  /\ disk = "ok"
  /\ alive = TRUE
  /\ deaths = 0

\* Every entry still waiting, being read or about to be added gets this ending.
EndAll(r, why) == [e \in Entries |-> IF r[e] \in InFlight THEN why ELSE r[e]]

\* ---- You ------------------------------------------------------------------

\* Choose videos opens with every available entry ticked.
YouOpenPicker ==
  /\ alive
  /\ picker = "closed" /\ queue = "none"
  /\ picker' = "open"
  /\ picked' = Available
  /\ UNCHANGED <<queue, result, current, readProc, hangs, engine, adds, frozen, disk, alive, deaths>>

\* You tick or untick an entry (Select all, Clear and Pick a range are several of these).
YouToggle(e) ==
  /\ alive
  /\ picker = "open"
  /\ e \in Available
  /\ picked' = IF e \in picked THEN picked \ {e} ELSE picked \cup {e}
  /\ UNCHANGED <<picker, queue, result, current, readProc, hangs, engine, adds, frozen, disk, alive, deaths>>

\* Download N videos: the queue and every picked entry are written to disk.
YouTapDownload ==
  /\ alive
  /\ picker = "open"
  /\ picked # {}
  /\ picker' = "closed"
  /\ IF disk = "full" /\ DESIGN # "fullKeepsGoing"
       THEN \* Storage is already full: the queue ends at once and says so.
            /\ queue' = "full"
            /\ result' = [e \in Entries |-> IF e \in picked THEN "noSpace" ELSE "none"]
       ELSE /\ queue' = "running"
            /\ result' = [e \in Entries |-> IF e \in picked THEN "waiting" ELSE "none"]
  /\ frozen' = engine
  /\ UNCHANGED <<picked, current, readProc, hangs, engine, adds, disk, alive, deaths>>

\* Stop adding: the entry being read is killed, and nothing more is added. The
\* rejected "queueAfterStop" design marks what's waiting but lets the current
\* entry finish and add.
YouStop ==
  /\ alive
  /\ queue = "running"
  /\ queue' = "stopped"
  /\ frozen' = engine
  /\ IF DESIGN = "queueAfterStop"
       THEN /\ result' = [e \in Entries |-> IF result[e] = "waiting" THEN "stopped" ELSE result[e]]
            /\ UNCHANGED <<current, readProc>>
       ELSE /\ result' = EndAll(result, "stopped")
            /\ current' = "none"
            /\ readProc' = "none"
  /\ UNCHANGED <<picker, picked, hangs, engine, adds, disk, alive, deaths>>

\* ---- The queue ------------------------------------------------------------

\* The next waiting entry is read.
NextEntry(e) ==
  /\ alive /\ queue = "running" /\ current = "none"
  /\ result[e] = "waiting"
  /\ current' = e
  /\ readProc' = "running"
  /\ result' = [result EXCEPT ![e] = "reading"]
  /\ UNCHANGED <<picker, picked, queue, hangs, engine, adds, frozen, disk, alive, deaths>>

\* The entry's read answers: found (it's marked "adding" on disk) or failed. A
\* site that hangs never answers.
EntryReadAnswers(ok) ==
  /\ alive /\ readProc = "running"
  /\ current \notin hangs
  /\ readProc' = "none"
  /\ IF ok
       THEN result' = [result EXCEPT ![current] = "adding"] /\ UNCHANGED current
       ELSE result' = [result EXCEPT ![current] = "readFailed"] /\ current' = "none"
  /\ UNCHANGED <<picker, picked, queue, hangs, engine, adds, frozen, disk, alive, deaths>>

\* The entry's read hits its 90 s limit and is killed. The rejected "noItemLimit"
\* design has no limit, so one stuck entry holds the queue for ever.
EntryTimeLimit ==
  /\ alive /\ readProc = "running"
  /\ DESIGN # "noItemLimit"
  /\ readProc' = "none"
  /\ result' = [result EXCEPT ![current] = "tooLong"]
  /\ current' = "none"
  /\ UNCHANGED <<picker, picked, queue, hangs, engine, adds, frozen, disk, alive, deaths>>

\* The queue adds the entry. The engine takes it, says it's already in Maglev,
\* or refuses it for space. A refusal for space stops the queue: everything left
\* is "not added: storage full". The rejected "fullKeepsGoing" design marks only
\* this entry and carries on.
EngineAdds(o) ==
  /\ alive
  /\ current # "none" /\ result[current] = "adding" /\ readProc = "none"
  /\ queue = "running" \/ (DESIGN = "queueAfterStop" /\ queue = "stopped")
  /\ disk = "full" => o = "noSpace"
  /\ current' = "none"
  /\ CASE o = "ok" ->
            /\ engine' = engine \cup {current}
            /\ adds' = [adds EXCEPT ![current] = @ + 1]
            /\ result' = [result EXCEPT ![current] = "added"]
            /\ UNCHANGED <<queue, frozen, disk>>
       [] o = "dup" ->
            /\ result' = [result EXCEPT ![current] = "duplicate"]
            /\ UNCHANGED <<engine, adds, queue, frozen, disk>>
       [] o = "noSpace" ->
            /\ disk' = "full"
            /\ UNCHANGED <<engine, adds>>
            /\ IF DESIGN = "fullKeepsGoing"
                 THEN /\ result' = [result EXCEPT ![current] = "noSpace"]
                      /\ UNCHANGED <<queue, frozen>>
                 ELSE /\ result' = EndAll([result EXCEPT ![current] = "noSpace"], "noSpace")
                      /\ queue' = "full"
                      /\ frozen' = engine
  /\ UNCHANGED <<picker, picked, readProc, hangs, alive, deaths>>

\* The disk fills while the queue runs (another app, or a download already
\* added). The engine pauses with storage_full and the queue hears it and stops.
\* The rejected "fullKeepsGoing" design doesn't listen.
DiskFills ==
  /\ disk = "ok"
  /\ disk' = "full"
  /\ IF queue = "running" /\ DESIGN # "fullKeepsGoing"
       THEN /\ queue' = "full"
            /\ frozen' = engine
            /\ result' = EndAll(result, "noSpace")
            /\ current' = "none"
            /\ readProc' = "none"
       ELSE UNCHANGED <<queue, frozen, result, current, readProc>>
  /\ UNCHANGED <<picker, picked, hangs, engine, adds, alive, deaths>>

\* Every picked entry has a result: the queue is done.
QueueEnds ==
  /\ alive /\ queue = "running"
  /\ \A e \in Entries : result[e] \notin InFlight
  /\ queue' = "done"
  /\ UNCHANGED <<picker, picked, result, current, readProc, hangs, engine, adds, frozen, disk, alive, deaths>>

\* ---- Android ----------------------------------------------------------------

\* Android closes Maglev. The read dies. An entry marked "adding" may or may not
\* have reached the engine first. The rejected "memoryQueue" design (#367's loop
\* in a screen) keeps the queue in memory and loses it.
AndroidKillsMaglev ==
  /\ alive /\ deaths = 0
  /\ alive' = FALSE
  /\ deaths' = 1
  /\ readProc' = "none"
  /\ current' = "none"
  /\ picker' = "closed"
  /\ \E reached \in BOOLEAN :
       LET e == current
           got == reached /\ e # "none" /\ result[e] = "adding" /\ disk = "ok"
       IN /\ engine' = IF got THEN engine \cup {e} ELSE engine
          /\ adds' = IF got THEN [adds EXCEPT ![e] = @ + 1] ELSE adds
  /\ IF DESIGN = "memoryQueue" /\ queue = "running"
       THEN queue' = "lost" /\ UNCHANGED result
       ELSE /\ result' = [e \in Entries |-> IF result[e] = "reading" THEN "waiting" ELSE result[e]]
            /\ UNCHANGED queue
  /\ UNCHANGED <<picked, hangs, frozen, disk>>

\* The service restarts and the queue picks up from disk. An entry marked
\* "adding" is looked up in Transfers first, so it is never added twice. The
\* rejected "resumeBlind" design adds it again.
MaglevRestarts ==
  /\ ~alive
  /\ alive' = TRUE
  /\ LET stuck == {e \in Entries : result[e] = "adding"}
     IN IF DESIGN = "resumeBlind" \/ stuck = {}
          THEN UNCHANGED <<result, current>>
          ELSE \E e \in stuck :
                 IF e \in engine
                   THEN result' = [result EXCEPT ![e] = "added"] /\ UNCHANGED current
                   ELSE current' = e /\ UNCHANGED result
  /\ UNCHANGED <<picker, picked, queue, readProc, hangs, engine, adds, frozen, disk, deaths>>

\* After a restart, an entry left at "adding" with nothing current is taken up
\* again (shipped: only if Transfers doesn't have it yet).
ResumeAdding(e) ==
  /\ alive /\ queue = "running" /\ current = "none"
  /\ result[e] = "adding"
  /\ IF e \in engine /\ DESIGN # "resumeBlind"
       THEN result' = [result EXCEPT ![e] = "added"] /\ UNCHANGED current
       ELSE current' = e /\ UNCHANGED result
  /\ UNCHANGED <<picker, picked, queue, readProc, hangs, engine, adds, frozen, disk, alive, deaths>>

\* Nothing more happens.
Done ==
  /\ alive
  /\ queue \in {"none", "stopped", "full", "done", "lost"}
  /\ readProc = "none"
  /\ UNCHANGED vars

Next ==
  \/ YouOpenPicker \/ \E e \in Entries : YouToggle(e)
  \/ YouTapDownload \/ YouStop
  \/ \E e \in Entries : NextEntry(e) \/ ResumeAdding(e)
  \/ \E ok \in BOOLEAN : EntryReadAnswers(ok)
  \/ EntryTimeLimit
  \/ \E o \in {"ok", "dup", "noSpace"} : EngineAdds(o)
  \/ DiskFills \/ QueueEnds
  \/ AndroidKillsMaglev \/ MaglevRestarts
  \/ Done

Spec == Init /\ [][Next]_vars

\* The queue's own steps happen once they can; the service restarts after
\* Android closes Maglev. Your taps, a full disk and Android get no such promise.
FairSpec ==
  /\ Spec
  /\ WF_vars(\E e \in Entries : NextEntry(e) \/ ResumeAdding(e))
  /\ WF_vars(\E ok \in BOOLEAN : EntryReadAnswers(ok))
  /\ WF_vars(EntryTimeLimit)
  /\ WF_vars(\E o \in {"ok", "dup", "noSpace"} : EngineAdds(o))
  /\ WF_vars(QueueEnds)
  /\ WF_vars(MaglevRestarts)

\* ---- Rules ------------------------------------------------------------------

\* No entry you didn't tick is ever added.
OnlyPickedAdded == engine \subseteq picked

\* After Stop adding, nothing more is added.
StopMeansNoMoreAdds == queue = "stopped" => engine = frozen

\* Once the disk is full, the queue reads and adds nothing more, and every entry
\* it didn't get to says "not added: storage full".
StorageFullStopsQueue ==
  (disk = "full" /\ queue \notin {"none", "done", "lost"}) =>
     /\ queue \in {"stopped", "full"}
     /\ readProc = "none"
     /\ queue = "full" => engine = frozen

\* Android closing Maglev mid-add never adds an entry twice.
ProcessDeathMidAdd == \A e \in Entries : adds[e] <= 1

\* When the queue ends, for whatever reason, every picked entry has a result.
AllPickedAccountedFor ==
  queue \in {"stopped", "full", "done", "lost"} => \A e \in picked : result[e] \in Final

\* ---- Liveness (checked with FairSpec) ---------------------------------------

\* A running queue always finishes: done, stopped or full.
QueueFinishes == (queue = "running") ~> (queue \in {"done", "stopped", "full"})
=============================================================================
