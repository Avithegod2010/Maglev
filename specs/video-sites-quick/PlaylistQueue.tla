---------------------------- MODULE PlaylistQueue ----------------------------
(* Choose videos and the playlist queue (Maglev 1.3).

   A playlist link always opens Choose videos with every available video
   ticked. Download N videos writes a queue to disk. The queue runs in Kotlin
   under the foreground service, one entry at a time, and each step below is
   one call in PlaylistQueue.kt under one lock (VideoWork.lock) at most:

     check for a storage_full pause, mark the entry "reading", read it (with
     its own time limit), check free space, mark it "adding", then add it and
     write the result under the lock.

   The engine never refuses an add for space: on a full disk addDownload
   answers Ok and the download waits, paused with storage_full. So the queue
   checks before it adds, and stops once it sees that pause.

   You can stop it. The disk can fill. Android can close Maglev at any step,
   including between the engine taking an add and the result reaching disk.
   TLC tries every order.

   The photos of one Instagram post (a carousel) run through the same queue:
   each photo is an entry that reads the post (the read cache answers all but
   the first) and adds the photo at its place in the post. All of them come
   from one post, so each entry's page link carries its place (?img_index=N);
   the rejected "sharedPageLink" design gives them the post's link alone.
   "All" on a post of photos and videos is the same queue: a video entry reads
   its own place and adds that video, with the same steps as a photo entry. *)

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
  result,     \* each entry's result: "none" (not picked), "waiting", "reading", "found" and "spaceOk"
              \* (the runner holds the answer in memory; on disk the entry still says "reading"),
              \* "adding", then one of the endings in Final
  current,    \* the entry the runner thread works on, or "none"; in memory
  checked,    \* TRUE once the runner looked for a storage_full pause before its next entry; in memory
  readProc,   \* the yt-dlp read for the current entry: "none", "running", or "killing" (Stop's kill,
              \* retried until the process is gone); in memory
  hangs,      \* the entries whose site never answers (TLC tries with and without one)
  engine,     \* the entries the queue added to Transfers
  adds,       \* how many times each entry was added to the engine
  frozen,     \* what Transfers held when the queue stopped or filled up
  disk,       \* free space: "ok" or "full"
  pausedFull, \* TRUE once the engine holds a download paused with storage_full
  fullAdds,   \* how many entries were added while the disk was full
  alive,      \* FALSE while Android has Maglev closed
  deaths,     \* how many times Android closed Maglev
  stopWhy,    \* why the list last stopped itself: "none", "account" (SIGN_IN_MISSING: Maglev has no
              \* account for the site) or "other" (rate limit, private browsing, the cookies file, the
              \* browser can't share its sign-in); kept with the queue on disk
  held,       \* TRUE while the queue adds every download paused (a restore sets it; "paused" in the saved
              \* queue); kept with the queue on disk, so Android closing Maglev keeps it
  started     \* the added entries that are running, not paused

vars == <<picker, picked, queue, result, current, checked, readProc, hangs, engine, adds, frozen, disk,
          pausedFull, fullAdds, alive, deaths, stopWhy, held, started>>

Available == Entries \ Unavailable
Final == {"added", "duplicate", "readFailed", "tooLong", "noSpace", "stopped", "listStopped"}
InFlight == {"waiting", "reading", "found", "spaceOk", "adding"}

TypeOK ==
  /\ picker \in {"closed", "open"}
  /\ picked \subseteq Available
  /\ queue \in {"none", "running", "stopped", "full", "done", "lost"}
  /\ result \in [Entries -> {"none"} \cup InFlight \cup Final]
  /\ current \in Entries \cup {"none"}
  /\ checked \in BOOLEAN
  /\ readProc \in {"none", "running", "killing"}
  /\ hangs \subseteq Entries
  /\ engine \subseteq Entries
  /\ adds \in [Entries -> 0..2]
  /\ frozen \subseteq Entries
  /\ disk \in {"ok", "full"}
  /\ pausedFull \in BOOLEAN
  /\ fullAdds \in 0..3
  /\ alive \in BOOLEAN
  /\ deaths \in 0..1
  /\ stopWhy \in {"none", "account", "other"}
  /\ held \in BOOLEAN
  /\ started \subseteq Entries

Init ==
  /\ picker = "closed"
  /\ picked = {}
  /\ queue = "none"
  /\ result = [e \in Entries |-> "none"]
  /\ current = "none"
  /\ checked = FALSE
  /\ readProc = "none"
  /\ hangs \in {{}} \cup {{e} : e \in Available}
  /\ engine = {}
  /\ adds = [e \in Entries |-> 0]
  /\ frozen = {}
  /\ disk = "ok"
  /\ pausedFull = FALSE
  /\ fullAdds = 0
  /\ alive = TRUE
  /\ deaths = 0
  /\ stopWhy = "none"
  /\ held \in BOOLEAN  \* a restore holds its queue; Choose videos never does
  /\ started = {}

\* Every entry still waiting, being read or about to be added gets this ending.
EndAll(r, why) == [e \in Entries |-> IF r[e] \in InFlight THEN why ELSE r[e]]

\* The queue still takes steps. Every write checks this under the lock; the
\* rejected "queueAfterStop" design lets the entry in hand finish after Stop.
Going == queue = "running" \/ (DESIGN = "queueAfterStop" /\ queue = "stopped")

\* storageFull(): under the lock, while the queue runs, every entry left is
\* "not added: storage full" and the queue ends.
StorageFull ==
  /\ queue' = "full"
  /\ result' = EndAll(result, "noSpace")
  /\ frozen' = engine

\* ---- You ------------------------------------------------------------------

\* Choose videos opens with every available entry ticked.
YouOpenPicker ==
  /\ alive
  /\ picker = "closed" /\ queue = "none"
  /\ picker' = "open"
  /\ picked' = Available
  /\ UNCHANGED <<queue, result, current, checked, readProc, hangs, engine, adds, frozen, disk, pausedFull,
                 fullAdds, alive, deaths, stopWhy, held, started>>

\* You tick or untick an entry (Select all, Clear and Pick a range are several of these).
YouToggle(e) ==
  /\ alive
  /\ picker = "open"
  /\ e \in Available
  /\ picked' = IF e \in picked THEN picked \ {e} ELSE picked \cup {e}
  /\ UNCHANGED <<picker, queue, result, current, checked, readProc, hangs, engine, adds, frozen, disk,
                 pausedFull, fullAdds, alive, deaths, stopWhy, held, started>>

\* Download N videos: PlaylistQueue.start writes the queue and every picked entry
\* to disk under the lock.
YouTapDownload ==
  /\ alive
  /\ picker = "open"
  /\ picked # {}
  /\ picker' = "closed"
  /\ queue' = "running"
  /\ result' = [e \in Entries |-> IF e \in picked THEN "waiting" ELSE "none"]
  /\ frozen' = engine
  /\ UNCHANGED <<picked, current, checked, readProc, hangs, engine, adds, disk, pausedFull, fullAdds,
                 alive, deaths, stopWhy, held, started>>

\* Stop adding: PlaylistQueue.stop, under the lock, gives every entry left
\* "stopped" and ends the queue; then (outside the lock) it starts killing the
\* entry's read. The rejected "queueAfterStop" design marks what's waiting but
\* lets the entry in hand finish and add.
YouStop ==
  /\ alive
  /\ queue = "running"
  /\ queue' = "stopped"
  /\ frozen' = engine
  /\ IF DESIGN = "queueAfterStop"
       THEN /\ result' = [e \in Entries |-> IF result[e] = "waiting" THEN "stopped" ELSE result[e]]
            /\ UNCHANGED readProc
       ELSE /\ result' = EndAll(result, "stopped")
            /\ readProc' = IF readProc = "running" THEN "killing" ELSE readProc
  /\ UNCHANGED <<picker, picked, current, checked, hangs, engine, adds, disk, pausedFull, fullAdds, alive,
                 deaths, stopWhy, held, started>>

\* Try these with my account (videoQueueRetryWithAccount, sign-in for video
\* sites): on a queue that is done, the entries whose read failed because they
\* need your account, and the entries the list stopped for want of an account,
\* go back to waiting and the queue runs again. It is not offered when the list
\* stopped itself for any other reason (a rate limit, private browsing, the
\* cookies file, a browser that can't share its sign-in): running it again at
\* once would fail the same way. Which entries need your account, and the
\* account's grant, are modelled in specs/video-sites-cookies/QueueAccount.tla;
\* here any failed read stands in.
YouRetryWithAccount ==
  /\ alive
  /\ queue = "done"
  /\ stopWhy # "other"
  /\ LET again == {e \in Entries : result[e] \in {"readFailed", "listStopped"}}
     IN /\ again # {}
        /\ result' = [e \in Entries |-> IF e \in again THEN "waiting" ELSE result[e]]
  /\ queue' = "running"
  /\ frozen' = engine
  /\ checked' = FALSE
  /\ stopWhy' = "none"
  /\ UNCHANGED <<picker, picked, current, readProc, hangs, engine, adds, disk, pausedFull, fullAdds,
                 alive, deaths, held, started>>

\* Start all on the restore screen (videoQueueStartAll): under the lock the queue's flag goes, so every later add runs
\* at once, and the downloads it already added are taken; they are resumed right after. Android closing Maglev
\* between the two leaves some paused with the flag gone: still in Transfers, and each can be resumed by hand.
YouStartAll ==
  /\ alive /\ held
  /\ held' = FALSE
  /\ started' = started \cup engine
  /\ UNCHANGED <<picker, picked, queue, result, current, checked, readProc, hangs, engine, adds, frozen, disk,
                 pausedFull, fullAdds, alive, deaths, stopWhy>>

\* ---- The queue ------------------------------------------------------------

\* At the top of each round the runner asks the engine for a download paused
\* with storage_full (diskFull()). One there ends the queue. The rejected
\* "trustsRefusal" design waits for addDownload to refuse instead, which it never does.
QueueChecksPause ==
  /\ alive /\ queue = "running" /\ current = "none" /\ ~checked
  /\ \E e \in Entries : result[e] \in {"waiting", "reading", "adding"}
  /\ IF pausedFull /\ DESIGN # "trustsRefusal"
       THEN StorageFull /\ UNCHANGED checked
       ELSE checked' = TRUE /\ UNCHANGED <<queue, result, frozen>>
  /\ UNCHANGED <<picker, picked, current, readProc, hangs, engine, adds, disk, pausedFull, fullAdds,
                 alive, deaths, stopWhy, held, started>>

\* The next waiting entry is marked "reading" on disk and its read starts.
NextEntry(e) ==
  /\ alive /\ queue = "running" /\ current = "none" /\ checked
  /\ result[e] = "waiting"
  /\ \A x \in Entries : result[x] # "adding"
  /\ current' = e
  /\ checked' = FALSE
  /\ readProc' = "running"
  /\ result' = [result EXCEPT ![e] = "reading"]
  /\ UNCHANGED <<picker, picked, queue, hangs, engine, adds, frozen, disk, pausedFull, fullAdds, alive,
                 deaths, stopWhy, held, started>>

\* After a restart, an entry left at "adding" is looked up in Transfers by its
\* page link (compared the way the engine saves it: a secret-looking query cut
\* off) before anything else. There, it's added; otherwise it's read again. Only
\* this runner adds this entry, so the answer can't change between the look and
\* the write. The rejected "resumeBlind" design never looks. In the rejected
\* "sharedPageLink" design every entry (every photo of one post) has the same
\* page link, so the look finds any entry already in Transfers.
InTransfers(e) == IF DESIGN = "sharedPageLink" THEN engine # {} ELSE e \in engine

ResumeAdding(e) ==
  /\ alive /\ queue = "running" /\ current = "none" /\ checked
  /\ result[e] = "adding"
  /\ checked' = FALSE
  /\ IF InTransfers(e) /\ DESIGN # "resumeBlind"
       THEN /\ result' = [result EXCEPT ![e] = "added"]
            /\ UNCHANGED <<current, readProc>>
       ELSE /\ result' = [result EXCEPT ![e] = "reading"]
            /\ current' = e
            /\ readProc' = "running"
  /\ UNCHANGED <<picker, picked, queue, hangs, engine, adds, frozen, disk, pausedFull, fullAdds, alive,
                 deaths, stopWhy, held, started>>

\* The entry's read answers: found (held in memory) or failed (written). A site
\* that hangs never answers. After Stop, the write is refused and the runner moves on.
EntryReadAnswers(ok) ==
  /\ alive /\ readProc = "running"
  /\ current \notin hangs
  /\ readProc' = "none"
  /\ IF ~Going
       THEN current' = "none" /\ UNCHANGED result
       ELSE IF ok
              THEN result' = [result EXCEPT ![current] = "found"] /\ UNCHANGED current
              ELSE result' = [result EXCEPT ![current] = "readFailed"] /\ current' = "none"
  /\ UNCHANGED <<picker, picked, queue, checked, hangs, engine, adds, frozen, disk, pausedFull, fullAdds,
                 alive, deaths, stopWhy, held, started>>

\* The entry's read answers with a code that every later entry would get too
\* (SITE_RATE_LIMITED, SIGN_IN_PRIVATE, SIGN_IN_MISSING, SIGN_IN_FILE_UNREADABLE,
\* SIGN_IN_BROWSER_UNSUPPORTED). PlaylistQueue.stopItself, under the lock while
\* the queue runs: the entry gets its failure, every entry left gets
\* "listStopped", the reason is kept, and the queue ends as done (not as stopped
\* by you). After your Stop the write is refused, as for any answer.
ListStopsItself(why) ==
  /\ alive /\ readProc = "running"
  /\ current \notin hangs
  /\ readProc' = "none"
  /\ current' = "none"
  /\ IF queue = "running"
       THEN /\ result' = [e \in Entries |-> IF e = current THEN "readFailed"
                                           ELSE IF result[e] \in InFlight THEN "listStopped"
                                           ELSE result[e]]
            /\ queue' = "done"
            /\ stopWhy' = why
       ELSE UNCHANGED <<result, queue, stopWhy>>
  /\ UNCHANGED <<picker, picked, checked, hangs, engine, adds, frozen, disk, pausedFull, fullAdds,
                 alive, deaths, held, started>>

\* The entry's read hits its 90 s limit and is killed. The rejected "noItemLimit"
\* design has no limit, so one stuck entry holds the queue for ever.
EntryTimeLimit ==
  /\ alive /\ readProc = "running"
  /\ DESIGN # "noItemLimit"
  /\ readProc' = "none"
  /\ current' = "none"
  /\ result' = IF Going THEN [result EXCEPT ![current] = "tooLong"] ELSE result
  /\ UNCHANGED <<picker, picked, queue, checked, hangs, engine, adds, frozen, disk, pausedFull, fullAdds,
                 alive, deaths, stopWhy, held, started>>

\* Stop's kill lands: the read throws CANCELLED, and the runner moves on.
KillLands ==
  /\ alive /\ readProc = "killing"
  /\ readProc' = "none"
  /\ current' = "none"
  /\ UNCHANGED <<picker, picked, queue, result, checked, hangs, engine, adds, frozen, disk, pausedFull,
                 fullAdds, alive, deaths, stopWhy, held, started>>

\* After Stop, the runner's next write for the entry in hand is refused (the
\* queue no longer runs), so it drops the entry and goes back to the top.
RunnerSeesStop ==
  /\ alive /\ current # "none" /\ readProc = "none" /\ ~Going
  /\ current' = "none"
  /\ UNCHANGED <<picker, picked, queue, result, checked, readProc, hangs, engine, adds, frozen, disk,
                 pausedFull, fullAdds, alive, deaths, stopWhy, held, started>>

\* With the entry's size known, the runner checks free space (lowSpace); too
\* little ends the queue (storageFull). With the size unknown there's nothing to
\* check. The rejected "trustsRefusal" design never checks.
SpaceCheck(known) ==
  /\ alive /\ current # "none" /\ result[current] = "found"
  /\ IF ~Going
       THEN current' = "none" /\ UNCHANGED <<queue, result, frozen>>
       ELSE IF known /\ disk = "full" /\ DESIGN # "trustsRefusal"
              THEN StorageFull /\ current' = "none"
              ELSE result' = [result EXCEPT ![current] = "spaceOk"] /\ UNCHANGED <<queue, frozen, current>>
  /\ UNCHANGED <<picker, picked, checked, readProc, hangs, engine, adds, disk, pausedFull, fullAdds,
                 alive, deaths, stopWhy, held, started>>

\* The entry is marked "adding" on disk, under the lock, while the queue runs.
MarkAdding ==
  /\ alive /\ current # "none" /\ result[current] = "spaceOk"
  /\ IF Going
       THEN result' = [result EXCEPT ![current] = "adding"] /\ UNCHANGED current
       ELSE current' = "none" /\ UNCHANGED result
  /\ UNCHANGED <<picker, picked, queue, checked, readProc, hangs, engine, adds, frozen, disk, pausedFull,
                 fullAdds, alive, deaths, stopWhy, held, started>>

\* Under the lock: the queue still runs, addDownload, the result written. The
\* engine takes it ("ok"; on a full disk it's added paused with storage_full) or
\* says it's already in Maglev ("dup").
EngineAdds(o) ==
  /\ alive
  /\ current # "none" /\ result[current] = "adding" /\ readProc = "none"
  /\ current' = "none"
  /\ IF ~Going
       THEN UNCHANGED <<engine, adds, result, pausedFull, fullAdds, started>>
       ELSE IF o = "ok"
              THEN /\ engine' = engine \cup {current}
                   \* The add reads the queue's flag under the lock, and a held queue adds the download paused.
                   /\ started' = IF held /\ DESIGN # "ignoresHold" THEN started ELSE started \cup {current}
                   /\ adds' = [adds EXCEPT ![current] = @ + 1]
                   /\ result' = [result EXCEPT ![current] = "added"]
                   /\ pausedFull' = (pausedFull \/ disk = "full")
                   /\ fullAdds' = IF disk = "full" THEN fullAdds + 1 ELSE fullAdds
              ELSE /\ result' = [result EXCEPT ![current] = "duplicate"]
                   /\ UNCHANGED <<engine, adds, pausedFull, fullAdds, started>>
  /\ UNCHANGED <<picker, picked, queue, checked, readProc, hangs, frozen, disk, alive, deaths, stopWhy, held>>

\* The disk fills (another app, or a download already running). A download that
\* was running may be paused with storage_full now, or not.
DiskFills ==
  /\ disk = "ok"
  /\ disk' = "full"
  /\ \E p \in BOOLEAN : pausedFull' = p
  /\ UNCHANGED <<picker, picked, queue, result, current, checked, readProc, hangs, engine, adds, frozen,
                 fullAdds, alive, deaths, stopWhy, held, started>>

\* Every picked entry has a result: the queue is done.
QueueEnds ==
  /\ alive /\ queue = "running" /\ current = "none"
  /\ \A e \in Entries : result[e] \notin InFlight
  /\ queue' = "done"
  /\ UNCHANGED <<picker, picked, result, current, checked, readProc, hangs, engine, adds, frozen, disk,
                 pausedFull, fullAdds, alive, deaths, stopWhy, held, started>>

\* ---- Android ----------------------------------------------------------------

\* Android closes Maglev. The read dies, and so does what the runner held in
\* memory. An entry at "adding" may or may not have reached the engine first.
\* The rejected "memoryQueue" design (#367's loop in a screen) keeps the queue in
\* memory and loses it.
AndroidKillsMaglev ==
  /\ alive /\ deaths = 0
  /\ alive' = FALSE
  /\ deaths' = 1
  /\ readProc' = "none"
  /\ current' = "none"
  /\ checked' = FALSE
  /\ picker' = "closed"
  /\ \E reached \in BOOLEAN :
       LET e == current
           got == reached /\ e # "none" /\ result[e] = "adding" /\ Going
       IN /\ engine' = IF got THEN engine \cup {e} ELSE engine
          /\ adds' = IF got THEN [adds EXCEPT ![e] = @ + 1] ELSE adds
          /\ pausedFull' = (pausedFull \/ (got /\ disk = "full"))
          /\ fullAdds' = IF got /\ disk = "full" THEN fullAdds + 1 ELSE fullAdds
          /\ started' = IF got /\ (~held \/ DESIGN = "ignoresHold") THEN started \cup {e} ELSE started
  /\ IF DESIGN = "memoryQueue" /\ queue = "running"
       THEN queue' = "lost" /\ UNCHANGED result
       ELSE /\ result' = [e \in Entries |-> IF result[e] \in {"reading", "found", "spaceOk"} THEN "waiting" ELSE result[e]]
            /\ UNCHANGED queue
  /\ UNCHANGED <<picked, hangs, frozen, disk, stopWhy, held>>

\* The service restarts (RestartPolicy) and VideoWork.resume starts the runner,
\* which picks the queue up from disk.
MaglevRestarts ==
  /\ ~alive
  /\ alive' = TRUE
  /\ UNCHANGED <<picker, picked, queue, result, current, checked, readProc, hangs, engine, adds, frozen,
                 disk, pausedFull, fullAdds, deaths, stopWhy, held, started>>

\* Nothing more happens.
Done ==
  /\ alive
  /\ queue \in {"none", "stopped", "full", "done", "lost"}
  /\ readProc = "none"
  /\ current = "none"
  /\ UNCHANGED vars

Next ==
  \/ YouOpenPicker \/ \E e \in Entries : YouToggle(e)
  \/ YouTapDownload \/ YouStop \/ YouRetryWithAccount \/ YouStartAll
  \/ QueueChecksPause
  \/ \E e \in Entries : NextEntry(e) \/ ResumeAdding(e)
  \/ \E ok \in BOOLEAN : EntryReadAnswers(ok)
  \/ \E why \in {"account", "other"} : ListStopsItself(why)
  \/ EntryTimeLimit \/ KillLands \/ RunnerSeesStop
  \/ \E known \in BOOLEAN : SpaceCheck(known)
  \/ MarkAdding
  \/ \E o \in {"ok", "dup"} : EngineAdds(o)
  \/ DiskFills \/ QueueEnds
  \/ AndroidKillsMaglev \/ MaglevRestarts
  \/ Done

Spec == Init /\ [][Next]_vars

\* The queue's own steps happen once they can; the service restarts after
\* Android closes Maglev. Your taps, a full disk and Android get no such promise.
FairSpec ==
  /\ Spec
  /\ WF_vars(QueueChecksPause)
  /\ WF_vars(\E e \in Entries : NextEntry(e) \/ ResumeAdding(e))
  /\ WF_vars(\E ok \in BOOLEAN : EntryReadAnswers(ok))
  /\ WF_vars(EntryTimeLimit)
  /\ WF_vars(KillLands)
  /\ WF_vars(RunnerSeesStop)
  /\ WF_vars(\E known \in BOOLEAN : SpaceCheck(known))
  /\ WF_vars(MarkAdding)
  /\ WF_vars(\E o \in {"ok", "dup"} : EngineAdds(o))
  /\ WF_vars(QueueEnds)
  /\ WF_vars(MaglevRestarts)

\* ---- Rules ------------------------------------------------------------------

\* No entry you didn't tick is ever added.
OnlyPickedAdded == engine \subseteq picked

\* After Stop adding, nothing more is added.
StopMeansNoMoreAdds == queue = "stopped" => engine = frozen

\* A full disk costs at most the one entry already past its checks (added, and
\* waiting in Transfers as "Storage full"); then the queue stops, and adds
\* nothing more.
StorageFullStopsQueue ==
  /\ fullAdds <= 1
  /\ queue = "full" => engine = frozen

\* Android closing Maglev mid-add never adds an entry twice.
ProcessDeathMidAdd == \A e \in Entries : adds[e] <= 1

\* A restored queue never starts a download by itself: while it is held, nothing it added runs.
HeldMeansNothingRuns == held => started = {}

\* Only entries the queue added can be running.
StartedWereAdded == started \subseteq engine

\* An entry that says "added" is in Transfers: a photo is never counted as saved
\* because another photo of the same post was.
AddedIsInTransfers == \A e \in Entries : result[e] = "added" => e \in engine

\* An entry the list stopped was never added: the list stopped before its turn.
ListStoppedNeverAdded == \A e \in Entries : result[e] = "listStopped" => e \notin engine

\* When the queue ends, for whatever reason, every picked entry has a result.
AllPickedAccountedFor ==
  queue \in {"stopped", "full", "done", "lost"} => \A e \in picked : result[e] \in Final

\* ---- Liveness (checked with FairSpec) ---------------------------------------

\* A running queue always finishes: done, stopped or full.
QueueFinishes == (queue = "running") ~> (queue \in {"done", "stopped", "full"})
=============================================================================
