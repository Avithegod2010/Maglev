------------------------------ MODULE SignInFiles ------------------------------
(* Sign-in for video sites: the cookies file a yt-dlp read gets, and how
   cookies from private browsing are kept away from it.

   A read that uses your sign-in from Maglev's browser checks the private
   marker, reads the site's cookies from the browser's cookie jar, records a
   file name in a ledger, writes the cookies to that file (only Maglev can open
   it), hands its path to yt-dlp, and deletes it when the read ends. Android may
   close Maglev at any moment, so a file can be left behind, and a yt-dlp
   process that outlives its read can write the file again after Maglev deleted
   it. A sweep (at every start and before every new file) deletes every file in
   the folder that is not a live record of this run.

   Private browsing, the main design ("profiles"): each private WebView gets its
   own WebView profile before it loads anything, so its cookies never reach the
   Default profile's jar, which is the only jar a read looks at. Profiles of
   ended private sessions are deleted at the next start.

   Private browsing on a WebView without profiles ("marker"): there is one jar.
   A marker on disk says "the jar may hold private cookies"; it is set when a
   private view opens. A read checks it before reading the jar and again, with
   the epoch it saw, before writing. Only a full cleanup (every cookie removed)
   clears it, and only when no private view was open when the cleanup began,
   none is open now, and no private view opened meanwhile.

   Each action is one code function under at most one lock. The lock is
   SignInFiles.lock, shared by PrivateMarker; no CookieManager call is made
   while holding it. See README.md for the table. *)

EXTENDS Integers

CONSTANTS
  Paths,       \* cookies files reads may write; each path is used once, e.g. {"p1", "p2"}
  MaxKills,    \* how many times Android may close Maglev
  MaxEpoch,    \* how many private views may open
  MaxViews,    \* how many private views may be open at once
  MaxCookies,  \* how many cookies private pages may set
  DESIGN       \* "profiles" or "marker" (both pass); the rejected designs are listed in README.md

Profiles == DESIGN = "profiles"

VARIABLES
  st,       \* each path: "new", "checked", "got", "reserved", "written" (fileFirst only), "running", "refused", "done", "dead"
  seen,     \* each path: the private epoch its read saw when it checked the marker
  got,      \* each path: the cookies its read took from the jar included private ones
  ledger,   \* <<path, run>> records in signin/run.json, on disk
  disk,     \* cookies files on disk
  handed,   \* paths yt-dlp was given (its process may write them back once)
  wb,       \* paths yt-dlp has written back
  late,     \* paths written back since the last sweep
  run,      \* which run of Maglev this is (0, then 1 after a kill ...)
  kills,
  views,    \* private views open now (Kotlin's live count, memory only)
  epoch,    \* private views opened so far; saved with the marker
  dirty,    \* the private marker file: the Default jar may hold private cookies
  jar,      \* ids of private cookies in the Default profile's jar (on disk)
  noted,    \* ids of private cookies whose host the per-host wipe knows about
  pjar,     \* ids of cookies in private profiles not yet deleted (on disk)
  nc,       \* cookies set so far, for fresh ids
  wipe,     \* the full cleanup: "idle", "begun" or "removed"
  token,    \* the epoch the cleanup's token holds, or -1 when it got none
  sjar,     \* the cookies present when the cleanup's removal took its snapshot
  leaked    \* a cookies file was written with private cookies in it

vars == <<st, seen, got, ledger, disk, handed, wb, late, run, kills,
          views, epoch, dirty, jar, noted, pjar, nc, wipe, token, sjar, leaked>>
FileVars == <<ledger, disk, handed, wb, late>>
ReadVars == <<st, seen, got>>
PrivVars == <<views, epoch, dirty, jar, noted, pjar, nc, wipe, token, sjar>>

Runs == 0..MaxKills
Ids == 1..MaxCookies
Live == {"checked", "got", "reserved", "written", "running", "refused"}

TypeOK ==
  /\ st \in [Paths -> {"new", "checked", "got", "reserved", "written", "running", "refused", "done", "dead"}]
  /\ seen \in [Paths -> 0..MaxEpoch]
  /\ got \in [Paths -> BOOLEAN]
  /\ ledger \subseteq (Paths \X Runs)
  /\ disk \subseteq Paths /\ handed \subseteq Paths /\ wb \subseteq Paths /\ late \subseteq Paths
  /\ run \in Runs /\ kills \in 0..MaxKills
  /\ views \in 0..MaxViews /\ epoch \in 0..MaxEpoch /\ dirty \in BOOLEAN
  /\ jar \subseteq Ids /\ noted \subseteq Ids /\ pjar \subseteq Ids /\ nc \in 0..MaxCookies
  /\ wipe \in {"idle", "begun", "removed"} /\ token \in -1..MaxEpoch /\ sjar \subseteq Ids
  /\ leaked \in BOOLEAN

Init ==
  /\ st = [p \in Paths |-> "new"] /\ seen = [p \in Paths |-> 0] /\ got = [p \in Paths |-> FALSE]
  /\ ledger = {} /\ disk = {} /\ handed = {} /\ wb = {} /\ late = {}
  /\ run = 0 /\ kills = 0
  /\ views = 0 /\ epoch = 0 /\ dirty = FALSE /\ jar = {} /\ noted = {} /\ pjar = {} /\ nc = 0
  /\ wipe = "idle" /\ token = -1 /\ sjar = {}
  /\ leaked = FALSE

(* ---- One read with your sign-in from Maglev's browser ---- *)

\* PrivateMarker.forRead, under the lock: reads {epoch, dirty} from private.json. With the marker set the
\* read ends at once on SIGN_IN_PRIVATE. The rejected checkOnWrite design skips this and checks only in Write.
ForRead(p) ==
  /\ st[p] = "new"
  /\ IF dirty /\ DESIGN # "checkOnWrite"
       THEN st' = [st EXCEPT ![p] = "done"] /\ UNCHANGED seen
       ELSE st' = [st EXCEPT ![p] = "checked"] /\ seen' = [seen EXCEPT ![p] = epoch]
  /\ UNCHANGED got /\ UNCHANGED FileVars /\ UNCHANGED <<run, kills, leaked>> /\ UNCHANGED PrivVars

\* SignInCookies.collect, holding no lock: CookieManagerCompat.getCookieInfo on the Default profile's
\* CookieManager. It sees whatever private cookies the Default jar holds right now.
JarRead(p) ==
  /\ st[p] = "checked"
  /\ got' = [got EXCEPT ![p] = (jar # {})]
  /\ st' = [st EXCEPT ![p] = "got"]
  /\ UNCHANGED seen /\ UNCHANGED FileVars /\ UNCHANGED <<run, kills, leaked>> /\ UNCHANGED PrivVars

\* SignInFiles.reserve, under the lock: sweeps (see Sweep), then the path goes into the ledger (written and
\* synced) before any file exists. The rejected fileFirst design writes the file first and records it after.
Reserve(p) ==
  /\ st[p] = (IF DESIGN = "fileFirst" THEN "written" ELSE "got")
  /\ ledger' = ledger \cup {<<p, run>>}
  /\ st' = [st EXCEPT ![p] = IF DESIGN = "fileFirst" THEN "running" ELSE "reserved"]
  /\ handed' = IF DESIGN = "fileFirst" THEN handed \cup {p} ELSE handed
  /\ UNCHANGED <<seen, got, disk, wb, late, run, kills, leaked>> /\ UNCHANGED PrivVars

\* SignInFiles.write, under the lock: reads private.json again and writes only if the marker is still clear
\* and the epoch is the one ForRead saw; otherwise nothing is written and the read ends on SIGN_IN_PRIVATE.
\* Then the file is created 0600 and yt-dlp gets its path.
Write(p) ==
  /\ st[p] = (IF DESIGN = "fileFirst" THEN "got" ELSE "reserved")
  /\ LET ok == ~dirty /\ (epoch = seen[p] \/ DESIGN = "checkOnWrite")
     IN IF ~ok
          THEN /\ st' = [st EXCEPT ![p] = IF DESIGN = "fileFirst" THEN "done" ELSE "refused"]
               /\ UNCHANGED <<disk, handed, leaked>>
          ELSE /\ disk' = disk \cup {p}
               /\ leaked' = (leaked \/ got[p])
               /\ st' = [st EXCEPT ![p] = IF DESIGN = "fileFirst" THEN "written" ELSE "running"]
               /\ handed' = IF DESIGN = "fileFirst" THEN handed ELSE handed \cup {p}
  /\ UNCHANGED <<seen, got, ledger, wb, late, run, kills>> /\ UNCHANGED PrivVars

\* SignInFiles.release, in the read's finally: deletes the file, then the ledger record.
Release(p) ==
  /\ st[p] \in {"running", "refused"}
  /\ disk' = disk \ {p}
  /\ ledger' = {r \in ledger : r[1] # p}
  /\ st' = [st EXCEPT ![p] = "done"]
  /\ UNCHANGED <<seen, got, handed, wb, late, run, kills, leaked>> /\ UNCHANGED PrivVars

\* yt-dlp saves its cookie jar to the --cookies path when it closes, creating the file again if it was
\* deleted. A process that outlived its read (Android closed Maglev, or a cancelled read whose kill came
\* while it was closing) can do that once, at any later time. No Maglev code.
YtDlpWriteBack(p) ==
  /\ p \in handed /\ p \notin wb
  /\ st[p] \in {"done", "dead"}
  /\ disk' = disk \cup {p} /\ wb' = wb \cup {p} /\ late' = late \cup {p}
  /\ UNCHANGED <<ledger, handed, run, kills, leaked>> /\ UNCHANGED ReadVars /\ UNCHANGED PrivVars

\* SignInFiles.sweep, under the lock, at EngineHost's start and at the start of every reserve: lists run/
\* and deletes every file that is not a live record of this run, then drops older runs' records.
\* The rejected ledgerSweep design deletes only the files older runs recorded; sweepAll deletes every file.
Sweep ==
  /\ LET mine == {r[1] : r \in {q \in ledger : q[2] = run}}
         old == {q \in ledger : q[2] # run}
     IN /\ disk' = CASE DESIGN = "ledgerSweep" -> disk \ {q[1] : q \in old}
                     [] DESIGN = "sweepAll"    -> {}
                     [] OTHER                  -> disk \cap mine
        /\ ledger' = ledger \ old
  /\ late' = {}
  /\ UNCHANGED <<handed, wb, run, kills, leaked>> /\ UNCHANGED ReadVars /\ UNCHANGED PrivVars

(* ---- Private browsing ---- *)

\* A private view opens, before its first page. profiles: WebViewCompat.setProfile(view, "private-<n>").
\* marker: PrivateMarker.mark, under the lock: count + 1, epoch + 1, marker set, synced.
PrivateOn ==
  /\ views < MaxViews /\ epoch < MaxEpoch
  /\ views' = views + 1 /\ epoch' = epoch + 1
  /\ dirty' = IF Profiles THEN dirty ELSE TRUE
  /\ UNCHANGED <<jar, noted, pjar, nc, wipe, token, sjar>>
  /\ UNCHANGED ReadVars /\ UNCHANGED FileVars /\ UNCHANGED <<run, kills, leaked>>

\* A private page sets a cookie (the WebView, not Maglev's code). profiles: in the view's own profile.
\* marker: in the one shared jar; the per-host wipe learns its host only if the page event came first.
PrivatePage ==
  /\ views > 0 /\ nc < MaxCookies
  /\ nc' = nc + 1
  /\ IF Profiles
       THEN pjar' = pjar \cup {nc + 1} /\ UNCHANGED <<jar, noted>>
       ELSE /\ jar' = jar \cup {nc + 1}
            /\ \E n \in BOOLEAN : noted' = IF n THEN noted \cup {nc + 1} ELSE noted
            /\ UNCHANGED pjar
  /\ UNCHANGED <<views, epoch, dirty, wipe, token, sjar>>
  /\ UNCHANGED ReadVars /\ UNCHANGED FileVars /\ UNCHANGED <<run, kills, leaked>>

\* A private view closes or leaves private mode: PrivateMarker.unmark, under the lock: count - 1.
PrivateOff ==
  /\ views > 0
  /\ views' = views - 1
  /\ UNCHANGED <<epoch, dirty, jar, noted, pjar, nc, wipe, token, sjar>>
  /\ UNCHANGED ReadVars /\ UNCHANGED FileVars /\ UNCHANGED <<run, kills, leaked>>

\* profiles: PrivateProfiles.sweep at process start, before any WebView exists in the process:
\* ProfileStore.deleteProfile for every "private-*" name. Nothing of an ended private session is left.
ProfileDelete ==
  /\ Profiles /\ views = 0 /\ pjar # {}
  /\ pjar' = {}
  /\ UNCHANGED <<views, epoch, dirty, jar, noted, nc, wipe, token, sjar>>
  /\ UNCHANGED ReadVars /\ UNCHANGED FileVars /\ UNCHANGED <<run, kills, leaked>>

\* marker: PrivateMarker.beginCleanup, under the lock. It can be called at any time; it hands out a token
\* (the epoch) only when no private view is open. The rejected noViewCount design always hands one out.
WipeBegin ==
  /\ ~Profiles /\ wipe = "idle" /\ (jar # {} \/ dirty)
  /\ wipe' = "begun"
  /\ token' = IF views = 0 \/ DESIGN = "noViewCount" THEN epoch ELSE -1
  /\ UNCHANGED <<views, epoch, dirty, jar, noted, pjar, nc, sjar>>
  /\ UNCHANGED ReadVars /\ UNCHANGED FileVars /\ UNCHANGED <<run, kills, leaked>>

\* marker: CookieManager.removeAllCookies on the main thread (BrowserData.clear), holding no lock. It removes
\* the cookies present when it runs. The rejected hostWipe design is today's per-host wipe: it removes only
\* the cookies of hosts it noted.
WipeEnd ==
  /\ wipe = "begun"
  /\ LET gone == IF DESIGN = "hostWipe" THEN jar \cap noted ELSE jar
     IN /\ jar' = jar \ gone /\ noted' = noted \ gone /\ sjar' = gone
  /\ wipe' = "removed"
  /\ UNCHANGED <<views, epoch, dirty, pjar, nc, token>>
  /\ UNCHANGED ReadVars /\ UNCHANGED FileVars /\ UNCHANGED <<run, kills, leaked>>

\* marker: PrivateMarker.clear(token), under the lock, in removeAllCookies' callback after flush: the
\* marker is cleared only with a token, while no private view is open, and when no view opened since the
\* token was handed out. clearAlways ignores the epoch; noViewCount ignores the count.
WipeClear ==
  /\ wipe = "removed"
  /\ LET ok == /\ token # -1
               /\ (views = 0 \/ DESIGN = "noViewCount")
               /\ (epoch = token \/ DESIGN = "clearAlways")
     IN dirty' = IF ok THEN FALSE ELSE dirty
  /\ wipe' = "idle" /\ token' = -1 /\ sjar' = {}
  /\ UNCHANGED <<views, epoch, jar, noted, pjar, nc>>
  /\ UNCHANGED ReadVars /\ UNCHANGED FileVars /\ UNCHANGED <<run, kills, leaked>>

(* ---- Android ---- *)

\* Android closes Maglev. Memory is lost (the view count, a cleanup in progress, running reads); files, the
\* ledger, the jars and the marker stay. The rejected memoryMarker design keeps the marker in memory.
AndroidKills ==
  /\ kills < MaxKills
  /\ kills' = kills + 1 /\ run' = run + 1
  /\ st' = [p \in Paths |-> IF st[p] \in Live THEN "dead" ELSE st[p]]
  /\ views' = 0 /\ wipe' = "idle" /\ token' = -1 /\ sjar' = {}
  /\ dirty' = IF DESIGN = "memoryMarker" THEN FALSE ELSE dirty
  /\ UNCHANGED <<seen, got, epoch, jar, noted, pjar, nc>> /\ UNCHANGED FileVars /\ UNCHANGED leaked

\* Every read has ended: nothing more needs to happen.
Done ==
  /\ \A p \in Paths : st[p] \in {"done", "dead"}
  /\ UNCHANGED vars

Next ==
  \/ \E p \in Paths : ForRead(p) \/ JarRead(p) \/ Reserve(p) \/ Write(p) \/ Release(p) \/ YtDlpWriteBack(p)
  \/ Sweep
  \/ PrivateOn \/ PrivatePage \/ PrivateOff \/ ProfileDelete
  \/ WipeBegin \/ WipeEnd \/ WipeClear
  \/ AndroidKills
  \/ Done

Spec == Init /\ [][Next]_vars

(* ---- Rules ---- *)

\* No cookies file ever holds a private session's cookies.
NoPrivateCookiesUsed == ~leaked

\* Every cookies file on disk is recorded in the ledger, or was written back by yt-dlp since the last sweep;
\* so the next sweep always deletes what a closed or ended read left.
SweepFindsEveryFile == \A p \in disk : (\E r \in ledger : r[1] = p) \/ p \in late

\* A running read's file is never deleted under it.
LiveFileKept == \A p \in Paths : st[p] = "running" => p \in disk

\* The marker tells the truth: while it is clear, the Default jar holds no private cookies.
MarkerTruthful == ~dirty => jar = {}
=============================================================================
