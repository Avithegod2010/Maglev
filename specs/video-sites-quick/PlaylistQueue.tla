---------------------------- MODULE PlaylistQueue ----------------------------
(* The playlist queue and the "Add multiple links" batch.

   Choose videos (a playlist) and Add multiple links (a list of links) both
   write a queue to disk. The queue runs in Kotlin under the foreground
   service, one entry at a time, and each step below is one call in
   PlaylistQueue.kt under one lock (VideoWork.lock) at most.

   An entry has a kind. A video page is read with yt-dlp, a file link is
   probed, a torrent is handed to the engine with no read. Every entry that
   isn't a video goes first, then the videos. For each entry the runner checks
   for a storage_full pause, reads it (with its own time limit), checks free
   space, looks it up in Transfers (found: "already in Transfers", never added
   or removed by this queue), marks it "adding", then adds it and writes the
   result under the lock.

   The engine never refuses an add for space: on a full disk addDownload
   answers Ok and the download waits, paused with storage_full. So the queue
   checks before it adds, and stops once it sees that pause.

   You can stop it, or undo it (stop, then remove what it added). Wi-Fi can
   go and come back. The same link can be added from elsewhere. The disk can
   fill. Android can close Maglev at any step, including between the engine
   taking an add and the result reaching disk, and between the removes of an
   undo. TLC tries every order.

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
  VideosA,      \* video pages on site A
  VideosB,      \* video pages on site B
  Files,        \* file links (probed, added with addDownload and the batch's origin mark)
  Torrents      \* magnets and .torrent links (addTorrent; the core refuses a second copy of a hash)

VARIABLES
  picker,     \* the review list (Choose videos for a playlist): "closed" or "open"
  picked,     \* the entries ticked in it
  queue,      \* "none", "running", "waitingNetwork" (Wi-Fi only, no Wi-Fi), "stopped" (you tapped
              \* Stop adding), "full" (storage full), "done", "undoing", "undone", "dismissed", or
              \* "lost" (rejected design: the queue lived in memory and Android closed Maglev)
  result,     \* each entry's result: "none" (not picked), "waiting", "reading", "found" and "spaceOk"
              \* (the runner holds the answer in memory; on disk the entry still says "waiting"),
              \* "adding", then one of the endings in Final
  preexisting,\* the entries found in Transfers by the check before the add; saved on the entry
  current,    \* the entry the runner thread works on, or "none"; in memory
  checked,    \* TRUE once the runner looked for a storage_full pause before its next entry; in memory
  readProc,   \* the read (or probe) for the current entry: "none", "running", or "killing" (Stop's
              \* kill, retried until the process is gone); in memory
  removing,   \* the entry whose download Undo just removed, before "removed" is written; in memory
  hangs,      \* the entries whose host never answers (TLC tries with and without one)
  tx,         \* what Transfers holds for each entry's link: "none", "ours" (this queue added it) or
              \* "other" (it was there before, or someone added it from elsewhere)
  adds,       \* how many times the queue added each entry to the engine
  frozen,     \* what the queue had added when it stopped, filled up or started undoing
  disk,       \* free space: "ok" or "full"
  pausedFull, \* TRUE once the engine holds a download paused with storage_full
  fullAdds,   \* how many entries were added while the disk was full
  wifi,       \* "on" or "off" (Wi-Fi only is on)
  alive,      \* FALSE while Android has Maglev closed
  deaths,     \* how many times Android closed Maglev
  stoppedSites, \* per site, why its entries stopped themselves: "none", "account" (SIGN_IN_MISSING)
              \* or "other" (rate limit, private browsing, the cookies file, a browser that can't
              \* share its sign-in); kept with the queue on disk
  removedOther, \* TRUE once an undo removed a download the queue didn't add
  held,       \* TRUE while the queue adds every download paused (a restore sets it; "paused" in the saved
              \* queue); kept with the queue on disk, so Android closing Maglev keeps it
  started     \* the added entries that are running, not paused

vars == <<picker, picked, queue, result, preexisting, current, checked, readProc, removing, hangs, tx,
          adds, frozen, disk, pausedFull, fullAdds, wifi, alive, deaths, stoppedSites, removedOther, held, started>>

Videos == VideosA \cup VideosB
Entries == Videos \cup Files \cup Torrents
Sites == {"A", "B"}
Kind(e) == IF e \in Videos THEN "video" ELSE IF e \in Files THEN "file" ELSE "torrent"
SiteOf(e) == IF e \in VideosA THEN "A" ELSE IF e \in VideosB THEN "B" ELSE "none"

Final == {"added", "duplicate", "readFailed", "tooLong", "noSpace", "stopped", "listStopped", "removed"}
InFlight == {"waiting", "reading", "found", "spaceOk", "adding"}
Ours == {e \in Entries : tx[e] = "ours"}
Ended == {"stopped", "full", "done", "undone", "dismissed", "lost"}

TypeOK ==
  /\ picker \in {"closed", "open"}
  /\ picked \subseteq Entries
  /\ queue \in {"none", "running", "waitingNetwork", "undoing"} \cup Ended
  /\ result \in [Entries -> {"none"} \cup InFlight \cup Final]
  /\ preexisting \subseteq Entries
  /\ current \in Entries \cup {"none"}
  /\ checked \in BOOLEAN
  /\ readProc \in {"none", "running", "killing"}
  /\ removing \in Entries \cup {"none"}
  /\ hangs \subseteq Entries
  /\ tx \in [Entries -> {"none", "ours", "other"}]
  /\ adds \in [Entries -> 0..2]
  /\ frozen \subseteq Entries
  /\ disk \in {"ok", "full"}
  /\ pausedFull \in BOOLEAN
  /\ fullAdds \in 0..3
  /\ wifi \in {"on", "off"}
  /\ alive \in BOOLEAN
  /\ deaths \in 0..1
  /\ stoppedSites \in [Sites -> {"none", "account", "other"}]
  /\ removedOther \in BOOLEAN
  /\ held \in BOOLEAN
  /\ started \subseteq Entries

Init ==
  /\ picker = "closed"
  /\ picked = {}
  /\ queue = "none"
  /\ result = [e \in Entries |-> "none"]
  /\ preexisting = {}
  /\ current = "none"
  /\ checked = FALSE
  /\ readProc = "none"
  /\ removing = "none"
  /\ hangs \in {{}} \cup {{e} : e \in Videos \cup Files}
  /\ tx = [e \in Entries |-> "none"]
  /\ adds = [e \in Entries |-> 0]
  /\ frozen = {}
  /\ disk = "ok"
  /\ pausedFull = FALSE
  /\ fullAdds = 0
  /\ wifi = "on"
  /\ alive = TRUE
  /\ deaths = 0
  /\ stoppedSites = [s \in Sites |-> "none"]
  /\ removedOther = FALSE
  /\ held \in BOOLEAN  \* a restore holds its queue; Choose videos and a batch the user did not hold never do
  /\ started = {}

\* Every entry still waiting or being read gets this ending. An entry at
\* "adding" is looked up in Transfers first: the engine call runs under the
\* same lock, so none is in flight, and found means it went in.
EndAll(r, why) ==
  [e \in Entries |-> IF r[e] = "adding" THEN (IF tx[e] = "ours" THEN "added" ELSE why)
                     ELSE IF r[e] \in InFlight THEN why ELSE r[e]]

\* The queue still takes steps. Every write checks this under the lock; the
\* rejected "queueAfterStop" design lets the entry in hand finish after Stop.
Going == queue = "running" \/ (DESIGN = "queueAfterStop" /\ queue = "stopped")

\* storageFull(): under the lock, while the queue runs, every entry left is
\* "not added: storage full" and the queue ends.
StorageFull ==
  /\ queue' = "full"
  /\ result' = EndAll(result, "noSpace")
  /\ frozen' = Ours

\* ---- You ------------------------------------------------------------------

\* The review list opens with every link ticked, except the ones already in
\* Transfers, which you can tick by hand.
YouOpenPicker ==
  /\ alive
  /\ picker = "closed" /\ queue = "none"
  /\ picker' = "open"
  /\ picked' = {e \in Entries : tx[e] = "none"}
  /\ UNCHANGED <<queue, result, preexisting, current, checked, readProc, removing, hangs, tx, adds, frozen,
                 disk, pausedFull, fullAdds, wifi, alive, deaths, stoppedSites, removedOther, held, started>>

YouToggle(e) ==
  /\ alive
  /\ picker = "open"
  /\ picked' = IF e \in picked THEN picked \ {e} ELSE picked \cup {e}
  /\ UNCHANGED <<picker, queue, result, preexisting, current, checked, readProc, removing, hangs, tx, adds,
                 frozen, disk, pausedFull, fullAdds, wifi, alive, deaths, stoppedSites, removedOther, held, started>>

\* Add (Download N videos): start writes the queue and every picked entry to
\* disk, synced, under the lock.
YouTapAdd ==
  /\ alive
  /\ picker = "open"
  /\ picked # {}
  /\ picker' = "closed"
  /\ queue' = "running"
  /\ result' = [e \in Entries |-> IF e \in picked THEN "waiting" ELSE "none"]
  /\ frozen' = Ours
  /\ UNCHANGED <<picked, preexisting, current, checked, readProc, removing, hangs, tx, adds, disk,
                 pausedFull, fullAdds, wifi, alive, deaths, stoppedSites, removedOther, held, started>>

\* Stop adding: under the lock, every entry left is "stopped" and the queue
\* ends; then (outside the lock) the read in flight is killed. The rejected
\* "queueAfterStop" design marks what's waiting but lets the entry in hand
\* finish and add.
YouStop ==
  /\ alive
  /\ queue \in {"running", "waitingNetwork"}
  /\ queue' = "stopped"
  /\ frozen' = Ours
  /\ IF DESIGN = "queueAfterStop"
       THEN /\ result' = [e \in Entries |-> IF result[e] = "waiting" THEN "stopped" ELSE result[e]]
            /\ UNCHANGED readProc
       ELSE /\ result' = EndAll(result, "stopped")
            /\ readProc' = IF readProc = "running" THEN "killing" ELSE readProc
  /\ UNCHANGED <<picker, picked, preexisting, current, checked, removing, hangs, tx, adds, disk, pausedFull,
                 fullAdds, wifi, alive, deaths, stoppedSites, removedOther, held, started>>

\* Undo (linkQueueUndo), offered for a few seconds after Add: under the lock,
\* "undoing" is written (synced) before any remove, every entry left is
\* "stopped" (one at "adding" is looked up, as for Stop), and the read in
\* flight is killed. The removes come after, one by one. The rejected
\* "undoInMemory" design keeps the list of what to remove in the screen and
\* writes only Stop adding.
YouUndo ==
  /\ alive
  /\ queue \in {"running", "waitingNetwork", "stopped", "full", "done"}
  /\ queue' = "undoing"
  /\ frozen' = Ours
  /\ result' = EndAll(result, "stopped")
  /\ readProc' = IF readProc = "running" THEN "killing" ELSE readProc
  /\ UNCHANGED <<picker, picked, preexisting, current, checked, removing, hangs, tx, adds, disk, pausedFull,
                 fullAdds, wifi, alive, deaths, stoppedSites, removedOther, held, started>>

\* Dismiss on the Transfers line: refused while undoing.
YouDismiss ==
  /\ alive
  /\ queue \in {"stopped", "full", "done", "undone"}
  /\ queue' = "dismissed"
  /\ UNCHANGED <<picker, picked, result, preexisting, current, checked, readProc, removing, hangs, tx, adds,
                 frozen, disk, pausedFull, fullAdds, wifi, alive, deaths, stoppedSites, removedOther, held, started>>

\* Try these with my account, for one site: on a queue that is done, that
\* site's entries whose read failed and the ones it stopped go back to
\* waiting and the queue runs again. Not offered when the site stopped itself
\* for any reason but a missing account: running it again at once would fail
\* the same way. The account's grant is modelled in
\* specs/video-sites-cookies/QueueAccount.tla; here any failed read stands in.
YouRetryWithAccount(s) ==
  /\ alive
  /\ queue = "done"
  /\ stoppedSites[s] # "other"
  /\ LET again == {e \in Entries : SiteOf(e) = s /\ result[e] \in {"readFailed", "listStopped"}}
     IN /\ again # {}
        /\ result' = [e \in Entries |-> IF e \in again THEN "waiting" ELSE result[e]]
  /\ queue' = "running"
  /\ frozen' = Ours
  /\ checked' = FALSE
  /\ stoppedSites' = [stoppedSites EXCEPT ![s] = "none"]
  /\ UNCHANGED <<picker, picked, preexisting, current, readProc, removing, hangs, tx, adds, disk, pausedFull,
                 fullAdds, wifi, alive, deaths, removedOther, held, started>>

\* Start all on the restore screen (videoQueueStartAll): under the lock the queue's flag goes, so every later add runs
\* at once, and the downloads it already added are taken; they are resumed right after. Android closing Maglev
\* between the two leaves some paused with the flag gone: still in Transfers, and each can be resumed by hand.
YouStartAll ==
  /\ alive /\ held
  /\ held' = FALSE
  /\ started' = started \cup Ours
  /\ UNCHANGED <<picker, picked, queue, result, preexisting, current, checked, readProc, removing, hangs, tx, adds,
                 frozen, disk, pausedFull, fullAdds, wifi, alive, deaths, stoppedSites, removedOther>>

\* ---- The queue ------------------------------------------------------------

\* At the top of each round the runner asks the engine for a download paused
\* with storage_full (diskFull()). One there ends the queue. The rejected
\* "trustsRefusal" design waits for addDownload to refuse instead, which it never does.
QueueChecksPause ==
  /\ alive /\ queue = "running" /\ current = "none" /\ ~checked
  /\ \E e \in Entries : result[e] \in {"waiting", "adding"}
  /\ IF pausedFull /\ DESIGN # "trustsRefusal"
       THEN StorageFull /\ UNCHANGED checked
       ELSE checked' = TRUE /\ UNCHANGED <<queue, result, frozen>>
  /\ UNCHANGED <<picker, picked, preexisting, current, readProc, removing, hangs, tx, adds, disk, pausedFull,
                 fullAdds, wifi, alive, deaths, stoppedSites, removedOther, held, started>>

\* The next waiting entry: every entry that isn't a video comes first. A video
\* or a file link is read (or probed); a torrent needs no read.
NextEntry(e) ==
  /\ alive /\ queue = "running" /\ current = "none" /\ checked /\ wifi = "on"
  /\ result[e] = "waiting"
  /\ \A x \in Entries : result[x] # "adding"
  /\ Kind(e) = "video" => \A x \in Entries \ Videos : result[x] # "waiting"
  /\ current' = e
  /\ checked' = FALSE
  /\ IF Kind(e) = "torrent"
       THEN result' = [result EXCEPT ![e] = "spaceOk"] /\ UNCHANGED readProc
       ELSE result' = [result EXCEPT ![e] = "reading"] /\ readProc' = "running"
  /\ UNCHANGED <<picker, picked, queue, preexisting, removing, hangs, tx, adds, frozen, disk, pausedFull,
                 fullAdds, wifi, alive, deaths, stoppedSites, removedOther, held, started>>

\* Wi-Fi only, no Wi-Fi, an entry still to read (or one cut off at "adding",
\* which is read again when its add isn't found): the queue waits, not busy, so
\* the service can stop. Stop adding and Undo still work.
QueueWaitsNetwork ==
  /\ alive /\ queue = "running" /\ current = "none" /\ checked /\ wifi = "off"
  /\ \E e \in Entries : result[e] \in {"waiting", "adding"}
  /\ queue' = "waitingNetwork"
  /\ checked' = FALSE
  /\ UNCHANGED <<picker, picked, result, preexisting, current, readProc, removing, hangs, tx, adds, frozen,
                 disk, pausedFull, fullAdds, wifi, alive, deaths, stoppedSites, removedOther, held, started>>

\* The network callback the transfer rules use kicks the queue when Wi-Fi is back.
NetworkKick ==
  /\ alive /\ queue = "waitingNetwork" /\ wifi = "on"
  /\ queue' = "running"
  /\ UNCHANGED <<picker, picked, result, preexisting, current, checked, readProc, removing, hangs, tx, adds,
                 frozen, disk, pausedFull, fullAdds, wifi, alive, deaths, stoppedSites, removedOther, held, started>>

\* After a restart, an entry left at "adding" is settled before anything else.
\* A video page is looked up by its page link (compared the way the engine
\* saves it), a file link by its origin mark ("<queue>:<entry>"): found, it's
\* added; not found, it's read again. A torrent is simply added again: the core
\* answers DUPLICATE for a hash it holds, which here means added. Anything that
\* was in Transfers before was caught as "already in Transfers" before
\* "adding", so a match is this queue's own add. The rejected "resumeBlind"
\* design never looks: it calls the add again, which is safe for a torrent
\* only.
\* In the rejected "sharedPageLink" design every entry (every photo of one
\* post) has the same page link, so the look finds any entry this queue added.
LookFinds(e) == IF DESIGN = "sharedPageLink" THEN \E x \in Entries : tx[x] = "ours" ELSE tx[e] = "ours"
ResumeAdding(e) ==
  /\ alive /\ queue = "running" /\ current = "none" /\ checked /\ wifi = "on"
  /\ result[e] = "adding"
  /\ checked' = FALSE
  /\ IF Kind(e) = "torrent"
       THEN /\ result' = [result EXCEPT ![e] = "added"]
            /\ IF tx[e] = "none"
                 THEN /\ tx' = [tx EXCEPT ![e] = "ours"]
                      /\ adds' = [adds EXCEPT ![e] = @ + 1]
                      /\ pausedFull' = (pausedFull \/ disk = "full")
                      /\ fullAdds' = IF disk = "full" THEN fullAdds + 1 ELSE fullAdds
                      \* The add reads the queue's flag under the lock, and a held queue adds paused.
                      /\ started' = IF held /\ DESIGN # "ignoresHold" THEN started ELSE started \cup {e}
                 ELSE UNCHANGED <<tx, adds, pausedFull, fullAdds, started>>
            /\ UNCHANGED <<current, readProc>>
       ELSE /\ UNCHANGED <<tx, adds, pausedFull, fullAdds, started>>
            /\ CASE DESIGN = "resumeBlind" ->
                      result' = result /\ current' = e /\ UNCHANGED readProc
                 [] LookFinds(e) ->
                      result' = [result EXCEPT ![e] = "added"] /\ UNCHANGED <<current, readProc>>
                 [] OTHER ->
                      /\ result' = [result EXCEPT ![e] = "reading"]
                      /\ current' = e
                      /\ readProc' = "running"
  /\ UNCHANGED <<picker, picked, queue, preexisting, removing, hangs, frozen, disk, wifi, alive, deaths,
                 stoppedSites, removedOther, held>>

\* The entry's read answers: found (held in memory) or failed (written). A host
\* that hangs never answers. After Stop or Undo, the write is refused and the
\* runner moves on.
EntryReadAnswers(ok) ==
  /\ alive /\ readProc = "running"
  /\ current \notin hangs
  /\ readProc' = "none"
  /\ IF ~Going
       THEN current' = "none" /\ UNCHANGED result
       ELSE IF ok
              THEN result' = [result EXCEPT ![current] = "found"] /\ UNCHANGED current
              ELSE result' = [result EXCEPT ![current] = "readFailed"] /\ current' = "none"
  /\ UNCHANGED <<picker, picked, queue, preexisting, checked, removing, hangs, tx, adds, frozen, disk,
                 pausedFull, fullAdds, wifi, alive, deaths, stoppedSites, removedOther, held, started>>

\* A video's read answers with a code every later entry on that site would
\* get too (SITE_RATE_LIMITED, SIGN_IN_PRIVATE, SIGN_IN_MISSING,
\* SIGN_IN_FILE_UNREADABLE, SIGN_IN_BROWSER_UNSUPPORTED). stopItself, under the
\* lock while the queue runs: the entry gets its failure, every entry left on
\* the same site (taken from the entry's own link, since a rate limit names no
\* site) gets "listStopped", the reason is kept for that site, and the runner
\* carries on with the rest. A playlist is one site, so it ends there. The
\* rejected "wholeListStops" design (the playlist rule as it was) stops every
\* entry left and ends the queue.
ListStopsItself(why) ==
  /\ alive /\ readProc = "running"
  /\ current \notin hangs /\ Kind(current) = "video"
  /\ readProc' = "none"
  /\ current' = "none"
  /\ IF queue = "running"
       THEN /\ result' = [e \in Entries |->
                            IF e = current THEN "readFailed"
                            ELSE IF result[e] \in InFlight
                                    /\ (DESIGN = "wholeListStops" \/ SiteOf(e) = SiteOf(current))
                                 THEN "listStopped"
                            ELSE result[e]]
            /\ stoppedSites' = [stoppedSites EXCEPT ![SiteOf(current)] = why]
            /\ queue' = IF DESIGN = "wholeListStops" THEN "done" ELSE queue
       ELSE UNCHANGED <<result, queue, stoppedSites>>
  /\ UNCHANGED <<picker, picked, preexisting, checked, removing, hangs, tx, adds, frozen, disk, pausedFull,
                 fullAdds, wifi, alive, deaths, removedOther, held, started>>

\* The entry's read hits its time limit (90 s for a video, 30 s for a probe) and
\* is killed. The rejected "noItemLimit" design has no limit, so one stuck entry
\* holds the queue for ever.
EntryTimeLimit ==
  /\ alive /\ readProc = "running"
  /\ DESIGN # "noItemLimit"
  /\ readProc' = "none"
  /\ current' = "none"
  /\ result' = IF Going THEN [result EXCEPT ![current] = "tooLong"] ELSE result
  /\ UNCHANGED <<picker, picked, queue, preexisting, checked, removing, hangs, tx, adds, frozen, disk,
                 pausedFull, fullAdds, wifi, alive, deaths, stoppedSites, removedOther, held, started>>

\* Stop's kill lands: the read throws CANCELLED, and the runner moves on.
KillLands ==
  /\ alive /\ readProc = "killing"
  /\ readProc' = "none"
  /\ current' = "none"
  /\ UNCHANGED <<picker, picked, queue, result, preexisting, checked, removing, hangs, tx, adds, frozen,
                 disk, pausedFull, fullAdds, wifi, alive, deaths, stoppedSites, removedOther, held, started>>

\* After Stop or Undo, the runner's next write for the entry in hand is refused
\* (the queue no longer runs), so it drops the entry and goes back to the top.
RunnerSeesStop ==
  /\ alive /\ current # "none" /\ readProc = "none" /\ ~Going
  /\ current' = "none"
  /\ UNCHANGED <<picker, picked, queue, result, preexisting, checked, readProc, removing, hangs, tx, adds,
                 frozen, disk, pausedFull, fullAdds, wifi, alive, deaths, stoppedSites, removedOther, held, started>>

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
  /\ UNCHANGED <<picker, picked, preexisting, checked, readProc, removing, hangs, tx, adds, disk, pausedFull,
                 fullAdds, wifi, alive, deaths, stoppedSites, removedOther, held, started>>

\* Under the lock, while the queue runs: the entry is looked up in Transfers
\* (a torrent by its hash, a file by its full link, a video by its page link).
\* Found: "already in Transfers", marked preexisting, never added or removed by
\* this queue. Not found: marked "adding" on disk.
MarkAdding ==
  /\ alive /\ current # "none" /\ result[current] = "spaceOk"
  /\ IF ~Going
       THEN current' = "none" /\ UNCHANGED <<result, preexisting>>
       ELSE IF tx[current] # "none"
              THEN /\ result' = [result EXCEPT ![current] = "duplicate"]
                   /\ preexisting' = preexisting \cup {current}
                   /\ current' = "none"
              ELSE result' = [result EXCEPT ![current] = "adding"] /\ UNCHANGED <<current, preexisting>>
  /\ UNCHANGED <<picker, picked, queue, checked, readProc, removing, hangs, tx, adds, frozen, disk,
                 pausedFull, fullAdds, wifi, alive, deaths, stoppedSites, removedOther, held, started>>

\* Under the lock: the queue still runs, the add (addDownload with the origin
\* mark, or addTorrent), the result written. On a full disk the download is
\* added paused with storage_full. The core refuses a torrent it already holds.
EngineAdds ==
  /\ alive
  /\ current # "none" /\ result[current] = "adding" /\ readProc = "none"
  /\ current' = "none"
  /\ IF ~Going
       THEN UNCHANGED <<tx, adds, result, pausedFull, fullAdds, started>>
       ELSE IF Kind(current) = "torrent" /\ tx[current] # "none"
              THEN /\ result' = [result EXCEPT ![current] = "duplicate"]
                   /\ UNCHANGED <<tx, adds, pausedFull, fullAdds, started>>
              ELSE /\ tx' = [tx EXCEPT ![current] = IF @ = "none" THEN "ours" ELSE @]
                   \* The add reads the queue's flag under the lock, and a held queue adds the download paused.
                   /\ started' = IF held /\ DESIGN # "ignoresHold" THEN started ELSE started \cup {current}
                   /\ adds' = [adds EXCEPT ![current] = @ + 1]
                   /\ result' = [result EXCEPT ![current] = "added"]
                   /\ pausedFull' = (pausedFull \/ disk = "full")
                   /\ fullAdds' = IF disk = "full" THEN fullAdds + 1 ELSE fullAdds
  /\ UNCHANGED <<picker, picked, queue, preexisting, checked, readProc, removing, hangs, frozen, disk, wifi,
                 alive, deaths, stoppedSites, removedOther, held>>

\* Every picked entry has a result: the queue is done.
QueueEnds ==
  /\ alive /\ queue = "running" /\ current = "none"
  /\ \A e \in Entries : result[e] \notin InFlight
  /\ queue' = "done"
  /\ UNCHANGED <<picker, picked, result, preexisting, current, checked, readProc, removing, hangs, tx, adds,
                 frozen, disk, pausedFull, fullAdds, wifi, alive, deaths, stoppedSites, removedOther, held, started>>

\* ---- Undo's removes --------------------------------------------------------
\* VideoWork.busy and nextRunning treat "undoing" as live, so after a restart
\* the runner finishes them. Each remove is idempotent: a missing id is fine.

\* Under the lock: an entry this queue added (not preexisting) is removed from
\* Transfers by its key. "removed" is written in the next step.
UndoRemove(e) ==
  /\ alive /\ queue = "undoing" /\ removing = "none"
  /\ result[e] = "added" /\ e \notin preexisting
  /\ removedOther' = (removedOther \/ tx[e] = "other")
  /\ tx' = [tx EXCEPT ![e] = "none"]
  /\ started' = started \ {e}
  /\ removing' = e
  /\ UNCHANGED <<picker, picked, queue, result, preexisting, current, checked, readProc, hangs, adds, frozen,
                 disk, pausedFull, fullAdds, wifi, alive, deaths, stoppedSites, held>>

UndoMarkRemoved ==
  /\ alive /\ queue = "undoing" /\ removing # "none"
  /\ result' = [result EXCEPT ![removing] = "removed"]
  /\ removing' = "none"
  /\ UNCHANGED <<picker, picked, queue, preexisting, current, checked, readProc, hangs, tx, adds, frozen,
                 disk, pausedFull, fullAdds, wifi, alive, deaths, stoppedSites, removedOther, held, started>>

\* Nothing this queue added is left: "undone" is written.
UndoEnds ==
  /\ alive /\ queue = "undoing" /\ removing = "none"
  /\ \A e \in Entries : result[e] # "added" \/ e \in preexisting
  /\ queue' = "undone"
  /\ UNCHANGED <<picker, picked, result, preexisting, current, checked, readProc, removing, hangs, tx, adds,
                 frozen, disk, pausedFull, fullAdds, wifi, alive, deaths, stoppedSites, removedOther, held, started>>

\* ---- The world ------------------------------------------------------------

\* The same link is added from elsewhere (Add a link, a share), before the
\* review list or while the entry waits or is read. The check before the add
\* finds it. One such add per run is enough to show it.
SomeoneElseAdds(e) ==
  /\ alive
  /\ tx[e] = "none"
  /\ \A x \in Entries : tx[x] # "other"
  /\ result[e] \notin {"adding", "added"}
  /\ tx' = [tx EXCEPT ![e] = "other"]
  /\ UNCHANGED <<picker, picked, queue, result, preexisting, current, checked, readProc, removing, hangs,
                 adds, frozen, disk, pausedFull, fullAdds, wifi, alive, deaths, stoppedSites, removedOther, held, started>>

\* The disk fills (another app, or a download already running). A download that
\* was running may be paused with storage_full now, or not.
DiskFills ==
  /\ queue \in {"running", "waitingNetwork"}
  /\ disk = "ok"
  /\ disk' = "full"
  /\ \E p \in BOOLEAN : pausedFull' = p
  /\ UNCHANGED <<picker, picked, queue, result, preexisting, current, checked, readProc, removing, hangs, tx,
                 adds, frozen, fullAdds, wifi, alive, deaths, stoppedSites, removedOther, held, started>>

\* Wi-Fi goes or comes back while the queue has work. No promise that it comes back.
WifiFlips ==
  /\ queue \in {"running", "waitingNetwork"}
  /\ wifi' = IF wifi = "on" THEN "off" ELSE "on"
  /\ UNCHANGED <<picker, picked, queue, result, preexisting, current, checked, readProc, removing, hangs, tx,
                 adds, frozen, disk, pausedFull, fullAdds, alive, deaths, stoppedSites, removedOther, held, started>>

\* Android closes Maglev. The read dies, and so does what the runner and Undo
\* held in memory. An entry at "adding" may or may not have reached the engine
\* first. The rejected "memoryQueue" design (a loop in a screen) keeps the
\* queue in memory and loses it; the rejected "undoInMemory" design loses the
\* list of removes and is left with the Stop adding it wrote.
AndroidKillsMaglev ==
  /\ alive /\ deaths = 0
  /\ alive' = FALSE
  /\ deaths' = 1
  /\ readProc' = "none"
  /\ current' = "none"
  /\ removing' = "none"
  /\ checked' = FALSE
  /\ picker' = "closed"
  /\ \E reached \in BOOLEAN :
       LET e == current
           got == reached /\ e # "none" /\ result[e] = "adding" /\ Going /\ tx[e] = "none"
       IN /\ tx' = IF got THEN [tx EXCEPT ![e] = "ours"] ELSE tx
          /\ adds' = IF got THEN [adds EXCEPT ![e] = @ + 1] ELSE adds
          /\ pausedFull' = (pausedFull \/ (got /\ disk = "full"))
          /\ fullAdds' = IF got /\ disk = "full" THEN fullAdds + 1 ELSE fullAdds
          /\ started' = IF got /\ (~held \/ DESIGN = "ignoresHold") THEN started \cup {e} ELSE started
  /\ CASE DESIGN = "memoryQueue" /\ queue \in {"running", "waitingNetwork"} ->
            queue' = "lost" /\ UNCHANGED result
       [] DESIGN = "undoInMemory" /\ queue = "undoing" ->
            queue' = "stopped" /\ UNCHANGED result
       [] OTHER ->
            /\ result' = [e \in Entries |-> IF result[e] \in {"reading", "found", "spaceOk"} THEN "waiting" ELSE result[e]]
            /\ UNCHANGED queue
  /\ UNCHANGED <<picked, preexisting, hangs, frozen, disk, wifi, stoppedSites, removedOther, held>>

\* The service restarts (RestartPolicy) and VideoWork.resume starts the runner,
\* which picks the queue up from disk.
MaglevRestarts ==
  /\ ~alive
  /\ alive' = TRUE
  /\ UNCHANGED <<picker, picked, queue, result, preexisting, current, checked, readProc, removing, hangs, tx,
                 adds, frozen, disk, pausedFull, fullAdds, wifi, deaths, stoppedSites, removedOther, held, started>>

\* Nothing more happens.
Done ==
  /\ alive
  /\ queue \in {"none"} \cup Ended
  /\ readProc = "none"
  /\ current = "none"
  /\ UNCHANGED vars

Next ==
  \/ YouOpenPicker \/ \E e \in Entries : YouToggle(e)
  \/ YouTapAdd \/ YouStop \/ YouUndo \/ YouDismiss
  \/ \E s \in Sites : YouRetryWithAccount(s)
  \/ YouStartAll
  \/ QueueChecksPause \/ QueueWaitsNetwork \/ NetworkKick
  \/ \E e \in Entries : NextEntry(e) \/ ResumeAdding(e)
  \/ \E ok \in BOOLEAN : EntryReadAnswers(ok)
  \/ \E why \in {"account", "other"} : ListStopsItself(why)
  \/ EntryTimeLimit \/ KillLands \/ RunnerSeesStop
  \/ \E known \in BOOLEAN : SpaceCheck(known)
  \/ MarkAdding \/ EngineAdds \/ QueueEnds
  \/ \E e \in Entries : UndoRemove(e)
  \/ UndoMarkRemoved \/ UndoEnds
  \/ \E e \in Entries : SomeoneElseAdds(e)
  \/ DiskFills \/ WifiFlips
  \/ AndroidKillsMaglev \/ MaglevRestarts
  \/ Done

Spec == Init /\ [][Next]_vars

\* The queue's own steps happen once they can; the network callback fires
\* while Wi-Fi is on; the service restarts after Android closes Maglev. Your
\* taps, Wi-Fi, other adds, a full disk and Android get no such promise. The
\* top of a round (take the next entry, or wait for Wi-Fi) is one fair step:
\* whichever Wi-Fi allows is taken.
FairSpec ==
  /\ Spec
  /\ WF_vars(QueueChecksPause)
  /\ WF_vars(QueueWaitsNetwork \/ \E e \in Entries : NextEntry(e) \/ ResumeAdding(e))
  /\ WF_vars(NetworkKick)
  /\ WF_vars(\E ok \in BOOLEAN : EntryReadAnswers(ok))
  /\ WF_vars(EntryTimeLimit)
  /\ WF_vars(KillLands)
  /\ WF_vars(RunnerSeesStop)
  /\ WF_vars(\E known \in BOOLEAN : SpaceCheck(known))
  /\ WF_vars(MarkAdding)
  /\ WF_vars(EngineAdds)
  /\ WF_vars(QueueEnds)
  /\ WF_vars(\E e \in Entries : UndoRemove(e))
  /\ WF_vars(UndoMarkRemoved)
  /\ WF_vars(UndoEnds)
  /\ WF_vars(MaglevRestarts)

\* ---- Rules ------------------------------------------------------------------

\* No entry you didn't tick is ever added.
OnlyPickedAdded == Ours \subseteq picked

\* After Stop adding, nothing more is added.
StopMeansNoMoreAdds == queue = "stopped" => Ours \subseteq frozen

\* After Undo, nothing more is added.
NoAddAfterUndo == queue \in {"undoing", "undone"} => Ours \subseteq frozen

\* A full disk costs at most the one entry already past its checks (added, and
\* waiting in Transfers as "Storage full"); then the queue stops, and adds
\* nothing more.
StorageFullStopsQueue ==
  /\ fullAdds <= 1
  /\ queue = "full" => Ours \subseteq frozen

\* Android closing Maglev mid-add never adds an entry twice, whatever its kind.
ProcessDeathMidAdd == \A e \in Entries : adds[e] <= 1

\* An entry the list stopped was never added: its site stopped before its turn.
ListStoppedNeverAdded == \A e \in Entries : result[e] = "listStopped" => tx[e] # "ours"

\* A site that stops itself stops only its own entries: an entry on another
\* site, or one that isn't a video, is never "listStopped".
OtherSitesUnaffected ==
  \A e \in Entries : result[e] = "listStopped" => Kind(e) = "video" /\ stoppedSites[SiteOf(e)] # "none"

\* Undo never removes a download the queue didn't add: not one that was in
\* Transfers before, not one added from elsewhere, also after a kill at
\* "adding".
UndoRemovesOnlyOwn == ~removedOther

\* An entry that says "added" is in Transfers: a photo is never counted as saved
\* because another photo of the same post was. While an undo runs, a removed
\* entry says "added" until "removed" is written, so the rule holds outside it.
\* A restored queue never starts a download by itself: while it is held, nothing it added runs.
HeldMeansNothingRuns == held => started = {}

\* Only entries the queue added (and has not removed) can be running.
StartedWereAdded == started \subseteq Ours

AddedIsInTransfers == queue # "undoing" => \A e \in Entries : result[e] = "added" => tx[e] # "none"

\* When the queue ends, for whatever reason, every picked entry has a result.
AllPickedAccountedFor ==
  queue \in Ended => \A e \in picked : result[e] \in Final

\* ---- Liveness (checked with FairSpec) ---------------------------------------

\* A running queue always ends (done, stopped, full, or undone) or waits for Wi-Fi.
QueueFinishes ==
  (queue = "running") ~> (queue \in {"done", "stopped", "full", "undoing", "undone", "waitingNetwork"})

\* An undo always finishes, even when Android closes Maglev between removes:
\* the queue ends undone with nothing it added left in Transfers.
UndoCompletes == (queue = "undoing") ~> (queue = "undone" /\ Ours = {})
=============================================================================
