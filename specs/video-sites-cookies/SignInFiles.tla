------------------------------ MODULE SignInFiles ------------------------------
(* Sign-in for video sites: the cookies file a yt-dlp read gets, and the
   private-browsing marker that keeps a private session's cookies away from it.

   A read that uses your sign-in writes the site's cookies to a file only
   Maglev can open, hands its path to yt-dlp, and deletes it when the read
   ends. Android may close Maglev at any moment, so a file can be left behind.
   A sweep at the next start deletes what an older run left, but a background
   read may already be running in the new process before the sweep, and its
   file must survive.

   Android has one cookie jar for the whole app, so cookies a private browsing
   session set sit in the same jar until Maglev wipes them. A marker on disk
   says "the jar may hold private cookies"; while it is set, no cookies file is
   written. The wipe clears the marker only when no private session started
   after the wipe looked at it.

   Each action is one function under one lock (SignInFiles.lock, which the
   marker functions share). See README.md for the table. *)

EXTENDS Integers

CONSTANTS
  Paths,     \* cookies files reads may write; each path is used once, e.g. {"p1", "p2"}
  MaxKills,  \* how many times Android may close Maglev
  MaxEpoch,  \* how many private sessions may start
  DESIGN     \* "shipped", "fileFirst", "sweepAll", "memoryMarker" or "clearAlways"

VARIABLES
  st,       \* each path: "new", "reserved", "written" (fileFirst only), "running", "refused", "done" or "dead"
  ledger,   \* <<path, run>> records in signin/run.json, on disk
  disk,     \* cookies files on disk
  run,      \* which run of Maglev this is (0, then 1 after a kill ...)
  kills,
  swept,    \* this run's start sweep has happened
  privOn,   \* a private tab is open in Maglev's browser (memory only)
  epoch,    \* private sessions started so far; saved with the marker
  dirty,    \* the private marker file: the jar may hold private cookies
  jar,      \* private sessions whose cookies are still in the jar (the jar is on disk)
  snap,     \* the epoch a running wipe read when it started, or -1
  leaked    \* a cookies file was written while the jar held private cookies

vars == <<st, ledger, disk, run, kills, swept, privOn, epoch, dirty, jar, snap, leaked>>

Runs == 0..MaxKills
Live == {"reserved", "written", "running", "refused"}

TypeOK ==
  /\ st \in [Paths -> {"new", "reserved", "written", "running", "refused", "done", "dead"}]
  /\ ledger \subseteq (Paths \X Runs)
  /\ disk \subseteq Paths
  /\ run \in Runs /\ kills \in 0..MaxKills
  /\ swept \in BOOLEAN /\ privOn \in BOOLEAN /\ dirty \in BOOLEAN /\ leaked \in BOOLEAN
  /\ epoch \in 0..MaxEpoch
  /\ jar \subseteq 1..MaxEpoch
  /\ snap \in -1..MaxEpoch

Init ==
  /\ st = [p \in Paths |-> "new"]
  /\ ledger = {} /\ disk = {}
  /\ run = 0 /\ kills = 0 /\ swept = FALSE
  /\ privOn = FALSE /\ epoch = 0 /\ dirty = FALSE /\ jar = {} /\ snap = -1
  /\ leaked = FALSE

PrivVars == <<privOn, epoch, dirty, jar, snap>>

(* ---- The cookies file of one read ---- *)

\* SignInFiles.reserve: the path goes into the ledger (written and synced) before any file exists.
\* The rejected fileFirst design writes the file first and records it after.
Reserve(p) ==
  /\ st[p] = (IF DESIGN = "fileFirst" THEN "written" ELSE "new")
  /\ ledger' = ledger \cup {<<p, run>>}
  /\ st' = [st EXCEPT ![p] = IF DESIGN = "fileFirst" THEN "running" ELSE "reserved"]
  /\ UNCHANGED <<disk, run, kills, swept, leaked>> /\ UNCHANGED PrivVars

\* SignInFiles.write: checks the marker, then writes the site's cookies (0600).
\* With the marker set it writes nothing, and the read ends on SIGN_IN_PRIVATE.
Write(p) ==
  /\ st[p] = (IF DESIGN = "fileFirst" THEN "new" ELSE "reserved")
  /\ IF dirty
       THEN /\ st' = [st EXCEPT ![p] = "refused"]
            /\ UNCHANGED <<disk, leaked>>
       ELSE /\ disk' = disk \cup {p}
            /\ leaked' = (leaked \/ jar # {})
            /\ st' = [st EXCEPT ![p] = IF DESIGN = "fileFirst" THEN "written" ELSE "running"]
  /\ UNCHANGED <<ledger, run, kills, swept>> /\ UNCHANGED PrivVars

\* SignInFiles.release, in the read's finally, after yt-dlp's process has exited:
\* deletes the file, then the ledger record.
Release(p) ==
  /\ st[p] \in {"running", "refused"}
  /\ disk' = disk \ {p}
  /\ ledger' = {r \in ledger : r[1] # p}
  /\ st' = [st EXCEPT ![p] = "done"]
  /\ UNCHANGED <<run, kills, swept, leaked>> /\ UNCHANGED PrivVars

\* SignInFiles.sweep, once per run: deletes every file the ledger records for an older run,
\* then those records. The rejected sweepAll design deletes every recorded file.
Sweep ==
  /\ ~swept
  /\ LET old == IF DESIGN = "sweepAll" THEN ledger ELSE {r \in ledger : r[2] # run}
     IN /\ disk' = disk \ {r[1] : r \in old}
        /\ ledger' = ledger \ old
  /\ swept' = TRUE
  /\ UNCHANGED <<st, run, kills, leaked>> /\ UNCHANGED PrivVars

(* ---- Private browsing ---- *)

\* MaglevBrowserView.setPrivateMode(true) -> PrivateMarker.mark: epoch + 1 and the marker, before any page loads.
PrivateOn ==
  /\ ~privOn /\ epoch < MaxEpoch
  /\ privOn' = TRUE /\ epoch' = epoch + 1 /\ dirty' = TRUE
  /\ UNCHANGED <<jar, snap>>
  /\ UNCHANGED <<st, ledger, disk, run, kills, swept, leaked>>

\* A private page sets cookies in the shared jar (the WebView, not Maglev's code).
PrivatePage ==
  /\ privOn
  /\ jar' = jar \cup {epoch}
  /\ UNCHANGED <<privOn, epoch, dirty, snap>>
  /\ UNCHANGED <<st, ledger, disk, run, kills, swept, leaked>>

\* You leave the browser (the private tab closes).
PrivateOff ==
  /\ privOn
  /\ privOn' = FALSE
  /\ UNCHANGED <<epoch, dirty, jar, snap>>
  /\ UNCHANGED <<st, ledger, disk, run, kills, swept, leaked>>

\* privateSession.wipe starts: signInPrivateEpoch() reads the epoch, then the host list is snapshotted.
WipeBegin ==
  /\ snap = -1 /\ ~privOn
  /\ (jar # {} \/ dirty)
  /\ snap' = epoch
  /\ UNCHANGED <<privOn, epoch, dirty, jar>>
  /\ UNCHANGED <<st, ledger, disk, run, kills, swept, leaked>>

\* The wipe expired the snapshotted hosts, then calls signInPrivateCleared(epoch): the marker is cleared
\* only when the epoch is still the one the wipe read. The rejected clearAlways design clears it anyway.
WipeEnd ==
  /\ snap # -1
  /\ jar' = {e \in jar : e > snap}
  /\ dirty' = IF DESIGN = "clearAlways" \/ epoch = snap THEN FALSE ELSE dirty
  /\ snap' = -1
  /\ UNCHANGED <<privOn, epoch>>
  /\ UNCHANGED <<st, ledger, disk, run, kills, swept, leaked>>

(* ---- Android ---- *)

\* Android closes Maglev. Memory is lost; files, the ledger, the jar and the marker stay.
\* The rejected memoryMarker design keeps the marker in memory, so it is lost too.
AndroidKills ==
  /\ kills < MaxKills
  /\ kills' = kills + 1 /\ run' = run + 1
  /\ st' = [p \in Paths |-> IF st[p] \in Live THEN "dead" ELSE st[p]]
  /\ swept' = FALSE
  /\ privOn' = FALSE /\ snap' = -1
  /\ dirty' = IF DESIGN = "memoryMarker" THEN FALSE ELSE dirty
  /\ UNCHANGED <<ledger, disk, epoch, jar, leaked>>

\* Every read has ended, the bounds are used up and nothing is left to wipe: nothing more happens.
Done ==
  /\ \A p \in Paths : st[p] \in {"done", "dead"}
  /\ UNCHANGED vars

Next ==
  \/ \E p \in Paths : Reserve(p) \/ Write(p) \/ Release(p)
  \/ Sweep
  \/ PrivateOn \/ PrivatePage \/ PrivateOff \/ WipeBegin \/ WipeEnd
  \/ AndroidKills
  \/ Done

Spec == Init /\ [][Next]_vars

(* ---- Rules ---- *)

\* No cookies file is ever written while a private session's cookies are in the jar.
NoPrivateCookiesUsed == ~leaked

\* Every cookies file on disk is in the ledger, so a sweep can always find it.
NoStrayFile == \A p \in disk : \E r \in ledger : r[1] = p

\* A running read's file is never deleted under it.
LiveFileKept == \A p \in Paths : st[p] = "running" => p \in disk

\* After this run's sweep, every file on disk belongs to a read of this run that hasn't ended.
CleanAfterSweep == swept => \A p \in disk : st[p] \in Live
=============================================================================
