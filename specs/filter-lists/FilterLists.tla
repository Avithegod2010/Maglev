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

   Two lists are enough:
     "ads"   bundled in the APK and on by default (stands for all seven);
     "hosts" not bundled and off by default (the optional StevenBlack list,
             or a list you add).
   Versions: 0 is the text that came with the app, 1 is a newer upstream
   text. *)

EXTENDS Naturals

CONSTANT
  DESIGN      \* "generation" (FilterLists.cfg) or a rejected design named by its .cfg

Lists   == {"ads", "hosts"}
Bundled == {"ads"}
Zero    == [l \in Lists |-> 0]

VARIABLES
  proc,       \* the app process: "down" or "up"
  enabled,    \* lists switched on in Settings
  have,       \* lists whose text is in the current generation
  ver,        \* the version of each list's text in the current generation
  bad,        \* lists whose text in the current generation failed its checks (ghost; only a rejected design writes one)
  shown,      \* for each list, the version whose swap last set its "Updated" line
  disk,       \* the current generation's engine.bin: [st |-> "none" | "whole" | "broken", lists, vers, dud]
  active,     \* the engine pages read: [st |-> "none" | "partial" | "whole", lists, vers, dud]
              \* dud: built from a text that passed its shape checks but stopped blocking known ads
  job,        \* "idle", "fetch", "compile" or "test"
  todo,       \* lists the running update still has to fetch
  staged,     \* lists with a new text in the staging folder (all version 1)
  stagedDud,  \* TRUE when a staged text stopped blocking known ads (only the canaries can tell)
  want,       \* the lists the running compile builds from
  fresh,      \* the engine the running job has built, not yet in use
  page,       \* the example page: "none" or "loading"
  pageEng,    \* what the page started with: "none" (no engine), "partial" or "whole"
  pageLists,  \* the lists in the engine the page started with
  pageOff     \* lists that were switched off when the page started

vars == <<proc, enabled, have, ver, bad, shown, disk, active, job, todo, staged, stagedDud, want, fresh,
          page, pageEng, pageLists, pageOff>>

NoEngine == [st |-> "none", lists |-> {}, vers |-> Zero, dud |-> FALSE]

\* The lists that came with the app: in the APK, so on the phone from the
\* first launch. "downloadFirst" ships no list text and fetches at first launch.
FirstHave == IF DESIGN = "downloadFirst" THEN {} ELSE Bundled

TypeOK ==
  /\ proc \in {"down", "up"}
  /\ enabled \subseteq Lists /\ have \subseteq Lists /\ bad \subseteq Lists
  /\ ver \in [Lists -> 0..1] /\ shown \in [Lists -> 0..1]
  /\ disk.st \in {"none", "whole", "broken"} /\ active.st \in {"none", "partial", "whole"}
  /\ fresh.st \in {"none", "whole"}
  /\ disk.lists \subseteq Lists /\ active.lists \subseteq Lists /\ fresh.lists \subseteq Lists
  /\ job \in {"idle", "fetch", "compile", "test"}
  /\ todo \subseteq Lists /\ staged \subseteq Lists /\ want \subseteq Lists
  /\ stagedDud \in BOOLEAN
  /\ page \in {"none", "loading"} /\ pageEng \in {"none", "partial", "whole"}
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
  /\ page = "none"
  /\ pageEng = "none"
  /\ pageLists = {}
  /\ pageOff = {}

\* The text version a compile uses for a list: the staged one if there is one.
TextVer(l) == IF l \in staged THEN 1 ELSE ver[l]

Build(ls) == [st |-> "whole", lists |-> ls,
              vers |-> [l \in Lists |-> IF l \in ls THEN TextVer(l) ELSE 0],
              dud |-> stagedDud /\ (ls \cap staged # {})]

\* The lists the engine should hold right now: switched on and on the phone.
Target == enabled \cap have

\* An engine that isn't built from exactly the target lists at the stored versions.
\* "textsFirst" (an earlier draft) compares the lists only, not their versions.
Stale(e) == IF DESIGN = "textsFirst" THEN e.lists # Target
            ELSE e.lists # Target \/ \E l \in e.lists : e.vers[l] # ver[l]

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

PageVars == <<page, pageEng, pageLists, pageOff>>

Start ==
  /\ proc = "down"
  /\ proc' = "up"
  /\ UNCHANGED <<enabled, have, ver, bad, shown, disk, active, job, todo, staged, stagedDud, want, fresh>>
  /\ UNCHANGED PageVars

\* Maglev starts: engine.bin of the current generation loads (about 1 ms). If it
\* is missing (first launch), unreadable (an app update changed the format, or
\* a damaged file) or out of date, the stored texts are compiled instead, and
\* pages wait for it.
Load ==
  /\ proc = "up"
  /\ active.st = "none"
  /\ job = "idle"
  /\ IF disk.st = "whole" /\ ~Stale(disk)
       THEN /\ active' = disk
            /\ UNCHANGED <<job, want, staged, stagedDud, todo, fresh>>
       ELSE /\ have # {}
            /\ UNCHANGED active
            /\ Rebuild
  /\ UNCHANGED <<proc, enabled, have, ver, bad, shown, disk>>
  /\ UNCHANGED PageVars

\* "downloadFirst": nothing on the phone yet, so the first start fetches.
FirstFetch ==
  /\ DESIGN = "downloadFirst"
  /\ proc = "up"
  /\ have = {}
  /\ job = "idle"
  /\ job' = "fetch"
  /\ todo' = enabled
  /\ UNCHANGED <<proc, enabled, have, ver, bad, shown, disk, active, staged, stagedDud, want, fresh>>
  /\ UNCHANGED PageVars

\* Android kills the process. The staging folder is deleted at the next start.
Die ==
  /\ proc = "up"
  /\ proc' = "down"
  /\ active' = NoEngine
  /\ Idle
  /\ page' = "none"
  /\ pageEng' = "none"
  /\ pageLists' = {}
  /\ pageOff' = {}
  /\ UNCHANGED <<enabled, have, ver, bad, shown, disk>>

\* An app update brings an adblock-rust whose format differs, or the file is
\* damaged. Its checksum or version check fails at the next load.
EngineFileBreaks ==
  /\ proc = "down"
  /\ disk.st = "whole"
  /\ disk' = [disk EXCEPT !.st = "broken"]
  /\ UNCHANGED <<proc, enabled, have, ver, bad, shown, active, job, todo, staged, stagedDud, want, fresh>>
  /\ UNCHANGED PageVars

\* The daily job (Maglev open or closed), or Update now.
StartUpdate ==
  /\ proc = "up"
  /\ job = "idle"
  /\ active.st = "whole"
  /\ job' = "fetch"
  /\ todo' = enabled
  /\ UNCHANGED <<proc, enabled, have, ver, bad, shown, disk, active, staged, stagedDud, want, fresh>>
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
\* canaries catch it). "corrupt" is cut short, HTML, too small or under half
\* the one in use: refused. "saveThenCheck" writes it over the stored text
\* before checking it.
Fetch(l, outcome) ==
  /\ job = "fetch"
  /\ l \in todo
  /\ outcome = "good" => (l \notin have \/ ver[l] = 0)
  /\ CASE outcome = "same" ->
            /\ AfterFetch(staged, todo \ {l})
            /\ UNCHANGED <<stagedDud, have, ver, bad, shown>>
       [] outcome \in {"good", "dud"} ->
            /\ AfterFetch(staged \cup {l}, todo \ {l})
            /\ stagedDud' = (stagedDud \/ outcome = "dud")
            /\ IF DESIGN = "textsFirst"
                 THEN /\ have' = have \cup {l} /\ ver' = [ver EXCEPT ![l] = 1]
                      /\ shown' = [shown EXCEPT ![l] = 1]
                 ELSE IF DESIGN = "timeAtDownload"
                 THEN /\ shown' = [shown EXCEPT ![l] = 1] /\ UNCHANGED <<have, ver>>
                 ELSE UNCHANGED <<have, ver, shown>>
            /\ UNCHANGED bad
       [] outcome = "corrupt" ->
            /\ AfterFetch(staged, todo \ {l})
            /\ IF DESIGN = "saveThenCheck"
                 THEN /\ have' = have \cup {l} /\ bad' = bad \cup {l} /\ ver' = [ver EXCEPT ![l] = 1]
                 ELSE UNCHANGED <<have, ver, bad>>
            /\ UNCHANGED <<stagedDud, shown>>
  /\ UNCHANGED <<proc, enabled, disk, active>>
  /\ UNCHANGED PageVars

\* "saveThenCheck": the check after the write finds the text bad and deletes it.
DeleteBad(l) ==
  /\ DESIGN = "saveThenCheck"
  /\ l \in bad
  /\ bad' = bad \ {l}
  /\ have' = have \ {l}
  /\ UNCHANGED <<proc, enabled, ver, shown, disk, active, job, todo, staged, stagedDud, want, fresh>>
  /\ UNCHANGED PageVars

\* The compile ends, into engine.new.bin beside the one in use. "buildInPlace"
\* loads the new rules into the engine pages are reading, so it is half built
\* until the compile ends.
CompileStep ==
  /\ job = "compile"
  /\ fresh.st = "none"
  /\ IF DESIGN = "buildInPlace" /\ active.st = "whole"
       THEN active' = [active EXCEPT !.st = "partial"]
       ELSE UNCHANGED active
  /\ fresh' = Build(want)
  /\ job' = "test"
  /\ UNCHANGED <<proc, enabled, have, ver, bad, shown, disk, todo, staged, stagedDud, want>>
  /\ UNCHANGED PageVars

\* A new text breaks the compile, or it runs past its time or memory budget.
\* The staged texts are dropped; the generation in use stays.
CompileFails ==
  /\ job = "compile"
  /\ staged # {}
  /\ EndJob
  /\ UNCHANGED <<proc, enabled, have, ver, bad, shown, disk, active>>
  /\ UNCHANGED PageVars

\* The stored texts no longer compile on this adblock-rust (after an app
\* update). Reset to the texts in the APK, which CI compiled with this exact
\* crate, and compile those. The daily job fetches newer ones again.
StoredFailsToCompile ==
  /\ job = "compile"
  /\ active.st = "none"
  /\ staged = {}
  /\ fresh.st = "none"
  /\ have # FirstHave \/ ver # Zero
  /\ have' = FirstHave
  /\ ver' = Zero
  /\ shown' = Zero
  /\ bad' = {}
  /\ want' = enabled \cap FirstHave
  /\ UNCHANGED <<proc, enabled, disk, active, job, todo, staged, stagedDud, fresh>>
  /\ UNCHANGED PageVars

\* The new engine is written, synced, read back, and checked against the
\* canaries: it still blocks known ad URLs and lets plain pages through.
\* Then one atomic rename of the generation pointer promotes texts and engine
\* together, and Rust swaps its pointer. "noCanary" skips the canaries. If a
\* switch changed the lists during the compile, compile again first.
Swap ==
  /\ job = "test"
  /\ fresh.st = "whole"
  /\ (DESIGN = "noCanary" \/ ~fresh.dud)
  /\ IF want # enabled \cap (have \cup staged) /\ DESIGN # "needsRestart"
       THEN /\ job' = "compile" /\ want' = enabled \cap (have \cup staged) /\ fresh' = NoEngine
            /\ IF DESIGN = "buildInPlace" /\ active.st = "partial"
                 THEN active' = [active EXCEPT !.st = "whole"] ELSE UNCHANGED active
            /\ UNCHANGED <<have, ver, shown, disk, staged, stagedDud, todo>>
       ELSE /\ active' = fresh
            /\ disk' = fresh
            /\ have' = have \cup staged
            /\ ver' = [l \in Lists |-> IF l \in staged THEN 1 ELSE ver[l]]
            /\ shown' = [l \in Lists |-> IF l \in staged THEN 1 ELSE shown[l]]
            /\ staged' = {} /\ stagedDud' = FALSE /\ fresh' = NoEngine
            \* A list switched on that isn't on the phone yet is fetched now.
            /\ IF enabled \ (have \cup staged) # {}
                 THEN /\ job' = "fetch" /\ todo' = enabled \ (have \cup staged) /\ want' = {}
                 ELSE /\ job' = "idle" /\ todo' = {} /\ want' = {}
  /\ UNCHANGED <<proc, enabled, bad>>
  /\ UNCHANGED PageVars

\* A canary fails: the new engine is deleted with the staged texts.
CanaryFails ==
  /\ job = "test"
  /\ DESIGN # "noCanary"
  /\ fresh.dud
  /\ IF DESIGN = "buildInPlace" /\ active.st = "partial"
       THEN active' = [active EXCEPT !.st = "whole"] ELSE UNCHANGED active
  /\ EndJob
  /\ UNCHANGED <<proc, enabled, have, ver, bad, shown, disk>>
  /\ UNCHANGED PageVars

\* You switch a list in Settings. The engine is rebuilt from the texts on the
\* phone at once (no download), and any running update is dropped. A list
\* switched on that isn't on the phone is fetched. "needsRestart" only saves
\* the choice; the engine follows at the next start.
Toggle(l) ==
  /\ proc = "up"
  /\ active.st = "whole"
  /\ enabled' = IF l \in enabled THEN enabled \ {l} ELSE enabled \cup {l}
  /\ IF DESIGN = "needsRestart"
       THEN UNCHANGED <<job, want, staged, stagedDud, todo, fresh>>
       ELSE IF l \notin enabled /\ l \notin have /\ job = "idle"
       THEN /\ job' = "fetch" /\ todo' = {l}
            /\ UNCHANGED <<want, staged, stagedDud, fresh>>
       ELSE /\ job' = "compile"
            /\ want' = enabled' \cap have
            /\ staged' = {} /\ stagedDud' = FALSE /\ todo' = {} /\ fresh' = NoEngine
  /\ IF DESIGN = "buildInPlace" /\ active.st = "partial"
       THEN active' = [active EXCEPT !.st = "whole"] ELSE UNCHANGED active
  /\ UNCHANGED <<proc, have, ver, bad, shown, disk>>
  /\ UNCHANGED PageVars

\* A page starts (its main-frame request reaches shouldInterceptRequest). It
\* waits until the engine in use is built from the lists switched on now.
\* "today" waits at most 3 s, then loads with whatever is there, even nothing.
\* "downloadFirst" has nothing to wait for offline, so it loads. "noWait"
\* starts on the engine in use while a rebuild runs.
CanOpen ==
  CASE DESIGN \in {"today", "downloadFirst"} -> TRUE
    [] DESIGN \in {"noWait", "needsRestart", "buildInPlace"} -> active.st # "none"
    [] OTHER -> active.st = "whole" /\ ~Stale(active)

OpenPage ==
  /\ proc = "up"
  /\ page = "none"
  /\ CanOpen
  /\ page' = "loading"
  /\ pageEng' = active.st
  /\ pageLists' = active.lists
  /\ pageOff' = Lists \ enabled
  /\ UNCHANGED <<proc, enabled, have, ver, bad, shown, disk, active, job, todo, staged, stagedDud, want, fresh>>

PageDone ==
  /\ page = "loading"
  /\ page' = "none"
  /\ pageEng' = "none"
  /\ pageLists' = {}
  /\ pageOff' = {}
  /\ UNCHANGED <<proc, enabled, have, ver, bad, shown, disk, active, job, todo, staged, stagedDud, want, fresh>>

Next ==
  \/ Start \/ Load \/ FirstFetch \/ Die \/ EngineFileBreaks \/ StartUpdate
  \/ \E l \in Lists, o \in {"same", "good", "dud", "corrupt"} : Fetch(l, o)
  \/ \E l \in Lists : DeleteBad(l)
  \/ CompileStep \/ CompileFails \/ StoredFailsToCompile \/ Swap \/ CanaryFails
  \/ \E l \in Lists : Toggle(l)
  \/ OpenPage \/ PageDone

Spec == Init /\ [][Next]_vars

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

\* A page that starts after a list is switched off never uses that list.
ListOffNextPage == page = "loading" => pageLists \cap pageOff = {}
=============================================================================
