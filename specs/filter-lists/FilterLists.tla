---------------------------- MODULE FilterLists ----------------------------
(* The filter lists behind the in-app browser's ad blocker, and the engine
   built from them.

   The APK carries the text of every default list. On the phone, the list
   texts and the engine compiled from them form one generation: a folder with
   the texts and engine.bin, named by one "current" pointer. An update fetches
   changed lists into a staging folder, checks each one, compiles a new engine
   beside the one in use, runs the canaries on it, and then promotes texts and
   engine together with one atomic rename of the pointer. Pages read the
   engine through one pointer in Rust, so a swap is one store.

   Every compile can fail: a text that breaks the parser, a set of lists too
   big for the compile's time and memory budget on this phone, or the process
   killed while it compiles. A failed compile never leaves pages waiting:
   after a switch, the switches go back to the lists the engine in use was
   built from; at start, Maglev falls back to the texts in the APK, which CI
   compiled with this exact adblock-rust. A page waits at most one compile
   budget, and a start that keeps getting killed while it compiles goes to
   the APK's texts after two tries.

   A compile in Rust can't be stopped half way. A job that was given up (a
   switch came in, or a page stopped waiting) still finishes, as a "zombie".
   Each job carries the epoch it started in, and the rename of "current" and
   the pointer swap happen under one lock only when the epoch still matches,
   so a zombie is always refused.

   Two lists are enough:
     "ads"   bundled in the APK and on by default (stands for all seven);
     "hosts" not bundled and off by default (StevenBlack, or an address you
             added).
   Versions: 0 is the text that came with the app; 1 and 2 are newer upstream
   texts, so an update on top of an update is explored. *)

EXTENDS Naturals

CONSTANT
  DESIGN      \* "generation" (FilterLists.cfg) or a rejected design named by its .cfg

Lists    == {"ads", "hosts"}
Bundled  == {"ads"}
Zero     == [l \in Lists |-> 0]
MaxVer   == 2
MaxTries == 2   \* compiles at start that may end with the process killed before the APK's texts are used
MaxKills == 1   \* times Android closes Maglev for reasons of its own (bounded so "eventually" can be checked)

\* A set of lists that needs more time or memory than the compile's budget on
\* this phone. Any smaller set fits, and so does the APK's set alone (CI proves
\* that one compiles, and phase 1 measures it on a slow phone).
TooBig(ls) == ls = Lists

VARIABLES
  proc,       \* the app process: "down" or "up"
  enabled,    \* lists switched on in Settings (saved, so it survives a restart)
  have,       \* lists whose text is in the current generation
  ver,        \* the version of each list's text in the current generation
  bad,        \* lists whose text in the current generation failed its checks (ghost; only a rejected design writes one)
  shown,      \* for each list, the version whose swap last set its "Updated" line
  disk,       \* the current generation's engine.bin: [st |-> "none" | "whole" | "broken", lists, vers, dud]
  active,     \* the engine pages read: [st |-> "none" | "partial" | "whole", lists, vers, dud]
              \* dud: built from a text that passed its shape checks but stopped blocking known ads
  job,        \* the job of the current epoch: "idle", "fetch", "compile" or "test"
  todo,       \* lists the running update still has to fetch
  staged,     \* lists with a new text in the staging folder (each one version newer than the stored one)
  stagedDud,  \* TRUE when a staged text stopped blocking known ads (only the canaries can tell)
  want,       \* the lists the running compile builds from
  fresh,      \* the engine the running job has built, not yet in use
  zombie,     \* a job of an older epoch that is still compiling: [on, eng, staged]
  tries,      \* compiles started at Maglev's start since the last one that went live (saved)
  kills,      \* ghost: how many times Android closed Maglev for its own reasons
  page,       \* the example page: "none", "waiting" (its main-frame request waits), "loading", or "held"
              \* ("Blocking couldn't start" with Try again: never a page without blocking)
  pageEng,    \* what the page started with: "none" (no engine), "partial" or "whole"
  pageLists,  \* the lists in the engine the page started with
  pageOff     \* lists that were switched off when the page started

vars == <<proc, enabled, have, ver, bad, shown, disk, active, job, todo, staged, stagedDud, want, fresh,
          zombie, tries, kills, page, pageEng, pageLists, pageOff>>

NoEngine == [st |-> "none", lists |-> {}, vers |-> Zero, dud |-> FALSE]
NoZombie == [on |-> FALSE, eng |-> NoEngine, staged |-> {}]

\* The lists that came with the app: in the APK, so on the phone from the
\* first launch. "downloadFirst" ships no list text and fetches at first launch.
FirstHave == IF DESIGN = "downloadFirst" THEN {} ELSE Bundled

TypeOK ==
  /\ proc \in {"down", "up"}
  /\ enabled \subseteq Lists /\ have \subseteq Lists /\ bad \subseteq Lists
  /\ ver \in [Lists -> 0..MaxVer] /\ shown \in [Lists -> 0..MaxVer]
  /\ disk.st \in {"none", "whole", "broken"} /\ active.st \in {"none", "partial", "whole"}
  /\ fresh.st \in {"none", "whole"}
  /\ disk.lists \subseteq Lists /\ active.lists \subseteq Lists /\ fresh.lists \subseteq Lists
  /\ job \in {"idle", "fetch", "compile", "test"}
  /\ todo \subseteq Lists /\ staged \subseteq Lists /\ want \subseteq Lists
  /\ stagedDud \in BOOLEAN
  /\ zombie.on \in BOOLEAN /\ zombie.staged \subseteq Lists
  /\ tries \in 0..MaxTries /\ kills \in 0..MaxKills
  /\ page \in {"none", "waiting", "loading", "held"} /\ pageEng \in {"none", "partial", "whole"}
  /\ pageLists \subseteq Lists /\ pageOff \subseteq Lists

Init ==
  /\ proc = "down"
  /\ enabled = Bundled
  /\ have = FirstHave
  /\ ver = Zero
  /\ bad = {}
  /\ shown = Zero
  /\ disk = NoEngine
  /\ active = NoEngine
  /\ job = "idle"
  /\ todo = {}
  /\ staged = {}
  /\ stagedDud = FALSE
  /\ want = {}
  /\ fresh = NoEngine
  /\ zombie = NoZombie
  /\ tries = 0
  /\ kills = 0
  /\ page = "none"
  /\ pageEng = "none"
  /\ pageLists = {}
  /\ pageOff = {}

\* The text version a compile uses for a list: the staged one if there is one.
TextVer(l) == IF l \in staged THEN ver[l] + 1 ELSE ver[l]

Build(ls) == [st |-> "whole", lists |-> ls,
              vers |-> [l \in Lists |-> IF l \in ls THEN TextVer(l) ELSE 0],
              dud |-> stagedDud /\ (ls \cap staged # {})]

\* The lists the engine should hold right now: switched on and on the phone.
Target == enabled \cap have

\* An engine that isn't built from exactly the target lists at the stored versions.
\* "textsFirst" (an earlier draft) compares the lists only, not their versions.
Stale(e) == IF DESIGN = "textsFirst" THEN e.lists # Target
            ELSE e.lists # Target \/ \E l \in e.lists : e.vers[l] # ver[l]

\* The compile in progress is of the APK's texts alone, which CI has compiled
\* with this adblock-rust and tested with the canaries.
FloorCompile == staged = {} /\ have = FirstHave /\ ver = Zero

\* A job that is given up but keeps compiling in Rust: it becomes the zombie.
GiveUp == IF job \in {"compile", "test"} /\ DESIGN # "buildInPlace"
            THEN zombie' = [on |-> TRUE, eng |-> IF job = "test" THEN fresh ELSE Build(want), staged |-> staged]
            ELSE UNCHANGED zombie

\* Start a compile of the stored texts for the switched-on lists. Anything
\* staged is dropped: a switch wins over an update, which runs again later.
Rebuild ==
  /\ job' = "compile"
  /\ want' = Target
  /\ staged' = {}
  /\ stagedDud' = FALSE
  /\ todo' = {}
  /\ fresh' = NoEngine

Idle ==
  /\ job' = "idle"
  /\ want' = {}
  /\ staged' = {}
  /\ stagedDud' = FALSE
  /\ todo' = {}
  /\ fresh' = NoEngine

\* When a job ends without a swap: rebuild if a switch left the engine behind.
EndJob == IF active.st = "whole" /\ Stale(active) /\ DESIGN # "needsRestart" THEN Rebuild ELSE Idle

\* Go back to the texts in the APK and compile those (only while no engine is in use).
ToFloor ==
  /\ have' = FirstHave
  /\ ver' = Zero
  /\ shown' = Zero
  /\ bad' = {}
  /\ job' = "compile"
  /\ want' = enabled \cap FirstHave
  /\ staged' = {} /\ stagedDud' = FALSE /\ todo' = {} /\ fresh' = NoEngine

\* After a failed compile with an engine in use: the switches go back to the
\* lists that engine was built from. The screen says "Couldn't apply that
\* change" and names the list. A list switched on that isn't on the phone and
\* wasn't part of this compile stays on, waiting for its download.
Revert == enabled' = active.lists \cup (enabled \ (have \cup want))

PageVars == <<page, pageEng, pageLists, pageOff>>

Start ==
  /\ proc = "down"
  /\ proc' = "up"
  /\ UNCHANGED <<enabled, have, ver, bad, shown, disk, active, job, todo, staged, stagedDud, want, fresh,
                 zombie, tries, kills>>
  /\ UNCHANGED PageVars

\* Maglev starts: engine.bin of the current generation loads (about 1 ms). If it
\* is missing (first launch), unreadable (an app update changed the format, or
\* a damaged file) or out of date, the stored texts are compiled instead, and
\* pages wait for it. The count of tries is saved before the compile starts;
\* after two starts whose compile never finished, the APK's texts are used.
\* "noTries" keeps no count.
Load ==
  /\ proc = "up"
  /\ active.st = "none"
  /\ job = "idle"
  /\ IF disk.st = "whole" /\ ~Stale(disk)
       THEN /\ active' = disk
            /\ tries' = 0
            /\ UNCHANGED <<job, want, staged, stagedDud, todo, fresh, have, ver, shown, bad>>
       ELSE /\ have # {}
            /\ UNCHANGED active
            /\ IF DESIGN # "noTries" /\ tries >= MaxTries /\ ~(have = FirstHave /\ ver = Zero)
                 THEN /\ ToFloor /\ UNCHANGED tries
                 ELSE /\ Rebuild
                      /\ tries' = IF DESIGN = "noTries" THEN tries ELSE IF tries < MaxTries THEN tries + 1 ELSE tries
                      /\ UNCHANGED <<have, ver, shown, bad>>
  /\ UNCHANGED <<proc, enabled, disk, zombie, kills>>
  /\ UNCHANGED PageVars

\* "downloadFirst": nothing on the phone yet, so the first start fetches.
FirstFetch ==
  /\ DESIGN = "downloadFirst"
  /\ proc = "up"
  /\ have = {}
  /\ job = "idle"
  /\ job' = "fetch"
  /\ todo' = enabled
  /\ UNCHANGED <<proc, enabled, have, ver, bad, shown, disk, active, staged, stagedDud, want, fresh,
                 zombie, tries, kills>>
  /\ UNCHANGED PageVars

ProcessEnds ==
  /\ proc' = "down"
  /\ active' = NoEngine
  /\ Idle
  /\ zombie' = NoZombie
  /\ page' = "none"
  /\ pageEng' = "none"
  /\ pageLists' = {}
  /\ pageOff' = {}
  /\ UNCHANGED <<enabled, have, ver, bad, shown, disk, tries>>

\* Android closes Maglev for its own reasons. The staging folder is deleted at
\* the next start.
Die ==
  /\ proc = "up"
  /\ kills < MaxKills
  /\ kills' = kills + 1
  /\ ProcessEnds

\* The compile takes the process down with it (the low-memory killer, or a
\* crash in native code). The APK's texts are assumed to fit: that is what the
\* phase 1 measurement on a slow phone is for.
CompileKilled ==
  /\ proc = "up"
  /\ job = "compile"
  /\ ~FloorCompile
  /\ UNCHANGED kills
  /\ ProcessEnds

\* An app update brings an adblock-rust whose format differs, or the file is
\* damaged. Its checksum or version check fails at the next load.
EngineFileBreaks ==
  /\ proc = "down"
  /\ disk.st = "whole"
  /\ disk' = [disk EXCEPT !.st = "broken"]
  /\ UNCHANGED <<proc, enabled, have, ver, bad, shown, active, job, todo, staged, stagedDud, want, fresh,
                 zombie, tries, kills>>
  /\ UNCHANGED PageVars

\* The daily job (Maglev open or closed), or Update now.
StartUpdate ==
  /\ proc = "up"
  /\ job = "idle"
  /\ active.st = "whole"
  /\ job' = "fetch"
  /\ todo' = enabled
  /\ UNCHANGED <<proc, enabled, have, ver, bad, shown, disk, active, staged, stagedDud, want, fresh,
                 zombie, tries, kills>>
  /\ UNCHANGED PageVars

\* After the last list of a fetch: compile if anything was staged.
AfterFetch(st, todoNext) ==
  IF todoNext # {} THEN /\ job' = "fetch" /\ todo' = todoNext /\ staged' = st
                        /\ UNCHANGED <<want, fresh>>
  ELSE IF st # {} THEN /\ job' = "compile" /\ todo' = {} /\ staged' = st
                       /\ want' = enabled \cap (have \cup st) /\ UNCHANGED fresh
  ELSE /\ staged' = {} /\ IF active.st = "whole" /\ Stale(active) /\ DESIGN # "needsRestart"
                            THEN /\ job' = "compile" /\ want' = Target /\ todo' = {} /\ fresh' = NoEngine
                            ELSE /\ job' = "idle" /\ want' = {} /\ todo' = {} /\ fresh' = NoEngine

\* One list's answer. "same" is a 304 or a network error: the stored text
\* stays and nothing changes. "good" passes every check and is staged. "dud"
\* passes the shape and size checks but no longer blocks known ads (only the
\* canaries catch it). "corrupt" is cut short, HTML, too small, under half the
\* one in use, or changes more rules than the per-update cap: refused.
\* "saveThenCheck" writes it over the stored text before checking it.
Fetch(l, outcome) ==
  /\ job = "fetch"
  /\ l \in todo
  /\ outcome # "same" => ver[l] < MaxVer
  /\ CASE outcome = "same" ->
            /\ AfterFetch(staged, todo \ {l})
            /\ UNCHANGED <<stagedDud, have, ver, bad, shown>>
       [] outcome \in {"good", "dud"} ->
            /\ AfterFetch(staged \cup {l}, todo \ {l})
            /\ stagedDud' = (stagedDud \/ outcome = "dud")
            /\ IF DESIGN = "textsFirst"
                 THEN /\ have' = have \cup {l} /\ ver' = [ver EXCEPT ![l] = ver[l] + 1]
                      /\ shown' = [shown EXCEPT ![l] = ver[l] + 1]
                 ELSE IF DESIGN = "timeAtDownload"
                 THEN /\ shown' = [shown EXCEPT ![l] = ver[l] + 1] /\ UNCHANGED <<have, ver>>
                 ELSE UNCHANGED <<have, ver, shown>>
            /\ UNCHANGED bad
       [] outcome = "corrupt" ->
            /\ AfterFetch(staged, todo \ {l})
            /\ IF DESIGN = "saveThenCheck"
                 THEN /\ have' = have \cup {l} /\ bad' = bad \cup {l} /\ ver' = [ver EXCEPT ![l] = ver[l] + 1]
                 ELSE UNCHANGED <<have, ver, bad>>
            /\ UNCHANGED <<stagedDud, shown>>
  /\ UNCHANGED <<proc, enabled, disk, active, zombie, tries, kills>>
  /\ UNCHANGED PageVars

\* "saveThenCheck": the check after the write finds the text bad and deletes it.
DeleteBad(l) ==
  /\ DESIGN = "saveThenCheck"
  /\ l \in bad
  /\ bad' = bad \ {l}
  /\ have' = have \ {l}
  /\ UNCHANGED <<proc, enabled, ver, shown, disk, active, job, todo, staged, stagedDud, want, fresh,
                 zombie, tries, kills>>
  /\ UNCHANGED PageVars

\* The compile ends, into engine.new.bin beside the one in use. "buildInPlace"
\* loads the new rules into the engine pages are reading, so it is half built
\* until the compile ends. A set too big for the budget never ends this way.
CompileStep ==
  /\ job = "compile"
  /\ fresh.st = "none"
  /\ ~TooBig(want)
  /\ IF DESIGN = "buildInPlace" /\ active.st = "whole"
       THEN active' = [active EXCEPT !.st = "partial"]
       ELSE UNCHANGED active
  /\ fresh' = Build(want)
  /\ job' = "test"
  /\ UNCHANGED <<proc, enabled, have, ver, bad, shown, disk, todo, staged, stagedDud, want, zombie, tries, kills>>
  /\ UNCHANGED PageVars

\* Any compile fails: a text breaks the parser, or the set runs past the time
\* or memory budget. The staged texts are dropped and the generation in use
\* stays. With an engine in use, the switches go back to its lists. With none
\* (at start), Maglev goes back to the APK's texts, which always compile.
\* "noTimeOut" (the first draft) only handled a failed update and a failed
\* start: after a switch it tried the same lists again, and pages waited with
\* no time-out.
RebuildFails ==
  /\ proc = "up"
  /\ job = "compile"
  /\ fresh.st = "none"
  /\ ~FloorCompile
  /\ IF active.st = "none"
       THEN ToFloor /\ UNCHANGED enabled
       ELSE IF DESIGN = "noTimeOut"
       THEN /\ IF staged # {} THEN EndJob ELSE Rebuild
            /\ UNCHANGED <<enabled, have, ver, shown, bad>>
       ELSE /\ Revert /\ Idle
            /\ UNCHANGED <<have, ver, shown, bad>>
  /\ IF DESIGN = "buildInPlace" /\ active.st = "partial"
       THEN active' = [active EXCEPT !.st = "whole"] ELSE UNCHANGED active
  /\ UNCHANGED <<proc, disk, zombie, tries, kills>>
  /\ UNCHANGED PageVars

\* The new engine is written, synced, read back, and checked against the
\* canaries: it still blocks known ad URLs and lets plain pages through.
\* Then, under the swap lock and only if the job's epoch is still the current
\* one, one atomic rename of the generation pointer promotes texts and engine
\* together, and Rust swaps its pointer. "noCanary" skips the canaries. If a
\* switch changed the lists during the compile, compile again first, except
\* at start: with no engine in use, the one just built goes live at once
\* (pages still wait for the one matching the switches).
Swap ==
  /\ job = "test"
  /\ fresh.st = "whole"
  /\ (DESIGN = "noCanary" \/ ~fresh.dud)
  /\ LET behind == want # enabled \cap (have \cup staged) /\ DESIGN # "needsRestart"
         have2  == have \cup staged
     IN IF behind /\ active.st # "none"
       THEN /\ job' = "compile" /\ want' = enabled \cap (have \cup staged) /\ fresh' = NoEngine
            /\ IF DESIGN = "buildInPlace" /\ active.st = "partial"
                 THEN active' = [active EXCEPT !.st = "whole"] ELSE UNCHANGED active
            /\ UNCHANGED <<have, ver, shown, disk, staged, stagedDud, todo, tries>>
       ELSE /\ active' = fresh
            /\ disk' = fresh
            /\ have' = have2
            /\ ver' = [l \in Lists |-> IF l \in staged THEN ver[l] + 1 ELSE ver[l]]
            /\ shown' = [l \in Lists |-> IF l \in staged THEN ver[l] + 1 ELSE shown[l]]
            /\ staged' = {} /\ stagedDud' = FALSE /\ fresh' = NoEngine
            /\ tries' = 0
            \* Switched behind at start: compile the current switches now.
            \* Else a list switched on that isn't on the phone yet is fetched.
            /\ IF behind
                 THEN /\ job' = "compile" /\ want' = enabled \cap have2 /\ todo' = {}
                 ELSE IF enabled \ have2 # {}
                 THEN /\ job' = "fetch" /\ todo' = enabled \ have2 /\ want' = {}
                 ELSE /\ job' = "idle" /\ todo' = {} /\ want' = {}
  /\ UNCHANGED <<proc, enabled, bad, zombie, kills>>
  /\ UNCHANGED PageVars

\* A canary fails: the new engine is deleted with the staged texts.
CanaryFails ==
  /\ job = "test"
  /\ DESIGN # "noCanary"
  /\ fresh.dud
  /\ IF DESIGN = "buildInPlace" /\ active.st = "partial"
       THEN active' = [active EXCEPT !.st = "whole"] ELSE UNCHANGED active
  /\ EndJob
  /\ UNCHANGED <<proc, enabled, have, ver, bad, shown, disk, zombie, tries, kills>>
  /\ UNCHANGED PageVars

\* A job of an older epoch finishes its compile. It is refused: its epoch no
\* longer matches, and its files are deleted. "noEpoch" has no epoch, so a
\* zombie that passes its canaries is renamed in and swapped like any job.
ZombieEnds ==
  /\ proc = "up"
  /\ zombie.on
  /\ zombie' = NoZombie
  /\ IF DESIGN = "noEpoch" /\ ~zombie.eng.dud
       THEN /\ active' = zombie.eng
            /\ disk' = zombie.eng
            /\ have' = have \cup zombie.staged
            /\ ver' = [l \in Lists |-> IF l \in zombie.staged THEN zombie.eng.vers[l] ELSE ver[l]]
            /\ shown' = [l \in Lists |-> IF l \in zombie.staged THEN zombie.eng.vers[l] ELSE shown[l]]
       ELSE UNCHANGED <<active, disk, have, ver, shown>>
  /\ UNCHANGED <<proc, enabled, bad, job, todo, staged, stagedDud, want, fresh, tries, kills>>
  /\ UNCHANGED PageVars

\* You switch a list in Settings, at any time, even while the first engine is
\* being built. With an engine in use, it is rebuilt from the texts on the
\* phone at once (no download), and any running job is given up: its epoch
\* ends. A list
\* switched on that isn't on the phone is fetched. "needsRestart" only saves
\* the choice; the engine follows at the next start. (The screen coalesces
\* quick taps into one rebuild; the model lets each tap through.)
Toggle(l) ==
  /\ proc = "up"
  /\ enabled' = IF l \in enabled THEN enabled \ {l} ELSE enabled \cup {l}
  /\ IF DESIGN = "needsRestart"
       THEN UNCHANGED <<job, want, staged, stagedDud, todo, fresh, zombie>>
       ELSE IF l \notin enabled /\ l \notin have /\ job = "idle" /\ active.st = "whole"
       THEN /\ job' = "fetch" /\ todo' = {l}
            /\ UNCHANGED <<want, staged, stagedDud, fresh, zombie>>
       \* No engine yet: the compile at start goes on, goes live, and the
       \* switches are applied right after it (see Swap).
       ELSE IF active.st = "none"
       THEN UNCHANGED <<job, want, staged, stagedDud, todo, fresh, zombie>>
       ELSE /\ GiveUp
            /\ job' = "compile"
            /\ want' = enabled' \cap have
            /\ staged' = {} /\ stagedDud' = FALSE /\ todo' = {} /\ fresh' = NoEngine
  /\ IF DESIGN = "buildInPlace" /\ active.st = "partial"
       THEN active' = [active EXCEPT !.st = "whole"] ELSE UNCHANGED active
  /\ UNCHANGED <<proc, have, ver, bad, shown, disk, tries, kills>>
  /\ UNCHANGED PageVars

\* A page's main-frame request reaches shouldInterceptRequest.
RequestPage ==
  /\ proc = "up"
  /\ page = "none"
  /\ page' = "waiting"
  /\ UNCHANGED <<proc, enabled, have, ver, bad, shown, disk, active, job, todo, staged, stagedDud, want, fresh,
                 zombie, tries, kills, pageEng, pageLists, pageOff>>

\* The page may start when the engine in use is built from the lists switched
\* on now. "today" waits at most 3 s, then loads with whatever is there, even
\* nothing. "downloadFirst" has nothing to wait for offline, so it loads.
\* "noWait" starts on the engine in use while a rebuild runs.
CanOpen ==
  CASE DESIGN \in {"today", "downloadFirst"} -> TRUE
    [] DESIGN \in {"noWait", "needsRestart", "buildInPlace"} -> active.st # "none"
    [] OTHER -> active.st = "whole" /\ ~Stale(active)

OpenPage ==
  /\ proc = "up"
  /\ page = "waiting"
  /\ CanOpen
  /\ page' = "loading"
  /\ pageEng' = active.st
  /\ pageLists' = active.lists
  /\ pageOff' = Lists \ enabled
  /\ UNCHANGED <<proc, enabled, have, ver, bad, shown, disk, active, job, todo, staged, stagedDud, want, fresh,
                 zombie, tries, kills>>

\* The page has waited one compile budget. With an engine in use, the change
\* being applied is given up (switches go back, "Couldn't apply that change")
\* and the page opens on that engine. With none (at start), Maglev drops to the
\* APK's texts, and if those are already what is compiling, the page shows
\* "Blocking couldn't start" with Try again. It never opens without blocking.
\* "noTimeOut" (the first draft) has no time-out.
PageTimeOut ==
  /\ DESIGN \notin {"noTimeOut", "today", "downloadFirst", "noWait", "needsRestart", "buildInPlace"}
  /\ proc = "up"
  /\ page = "waiting"
  /\ ~CanOpen
  /\ IF active.st = "whole"
       THEN /\ GiveUp
            /\ Revert
            /\ Idle
            /\ page' = "loading"
            /\ pageEng' = active.st
            /\ pageLists' = active.lists
            /\ pageOff' = Lists \ enabled'
            /\ UNCHANGED <<have, ver, shown, bad>>
       ELSE /\ job \in {"compile", "test"}
            /\ IF FloorCompile
                 THEN /\ page' = "held"
                      /\ UNCHANGED <<enabled, have, ver, shown, bad, job, todo, staged, stagedDud, want, fresh, zombie>>
                 ELSE /\ GiveUp /\ ToFloor /\ UNCHANGED <<enabled, page>>
            /\ UNCHANGED <<pageEng, pageLists, pageOff>>
  /\ UNCHANGED <<proc, disk, active, tries, kills>>

PageDone ==
  /\ page \in {"loading", "held"}
  /\ page' = "none"
  /\ pageEng' = "none"
  /\ pageLists' = {}
  /\ pageOff' = {}
  /\ UNCHANGED <<proc, enabled, have, ver, bad, shown, disk, active, job, todo, staged, stagedDud, want, fresh,
                 zombie, tries, kills>>

Next ==
  \/ Start \/ Load \/ FirstFetch \/ Die \/ CompileKilled \/ EngineFileBreaks \/ StartUpdate
  \/ \E l \in Lists, o \in {"same", "good", "dud", "corrupt"} : Fetch(l, o)
  \/ \E l \in Lists : DeleteBad(l)
  \/ CompileStep \/ RebuildFails \/ Swap \/ CanaryFails \/ ZombieEnds
  \/ \E l \in Lists : Toggle(l)
  \/ RequestPage \/ OpenPage \/ PageTimeOut \/ PageDone

Spec == Init /\ [][Next]_vars

\* What Maglev does on its own, eventually: you or Android reopen it, it loads
\* or compiles, fetches finish, every compile ends (it finishes, or its time
\* and memory budget stops it), a tested engine is swapped in or dropped, and
\* a waiting page opens or times out. Nothing here forces a kill or a switch.
Fairness ==
  /\ WF_vars(Start) /\ WF_vars(Load) /\ WF_vars(CompileStep \/ RebuildFails)
  /\ WF_vars(Swap) /\ WF_vars(CanaryFails)
  /\ WF_vars(\E l \in Lists, o \in {"same", "good", "dud", "corrupt"} : Fetch(l, o))
  /\ WF_vars(OpenPage \/ PageTimeOut)

LiveSpec == Spec /\ Fairness

\* Rules: each one is an invariant, true in every state TLC can reach.

\* A page never loads without an engine. From the first launch on there is
\* always one, built from the lists in the APK if nothing newer is there.
NeverEmpty == page = "loading" => pageEng # "none"

\* Pages never read an engine that is still being built.
NoHalfEngine == active.st # "partial" /\ (page = "loading" => pageEng # "partial")

\* A refused, corrupt or cut-short download never replaces a stored list, and
\* the engine in use, or the one a restart would load, always passed the canaries.
KeepLastGood == bad = {} /\ ~active.dud /\ ~disk.dud

\* A list's "Updated" line names the text in use. It moves only when a
\* verified engine built from that text is swapped in.
UpdatedOnSwap == \A l \in have : shown[l] = ver[l]

\* With nothing running, the engine in use is built from the texts on the
\* phone, so the "Updated" line and the rules agree.
EngineMatchesTexts ==
  (proc = "up" /\ job = "idle" /\ active.st = "whole") => \A l \in active.lists : active.vers[l] = ver[l]

\* With nothing running, the engine in use holds exactly the lists the
\* switches show. A job that was given up can't swap its engine in later.
SwitchesHold ==
  (proc = "up" /\ job = "idle" /\ active.st = "whole") => ~Stale(active)

\* A page that starts after a list is switched off never uses that list.
ListOffNextPage == page = "loading" => pageLists \cap pageOff = {}

\* Properties: about what eventually happens, checked under Fairness.

\* A page never waits for ever: it opens, or shows "Blocking couldn't start".
PagesOpen == page = "waiting" ~> page # "waiting"

\* Maglev always gets back to an engine in use, even when a compile keeps
\* taking the process down at start.
EngineComes == []<>(proc = "up" /\ active.st = "whole")
=============================================================================
