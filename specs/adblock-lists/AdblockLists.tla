---------------------------- MODULE AdblockLists ----------------------------
(* The filter lists behind the in-app browser's ad blocker: how a compiled
   filter engine gets built, updated and swapped while pages load.

   Pages read one compiled engine. It starts as the engine built from the
   lists bundled in the APK, or the last engine Maglev saved to disk. An
   update (the daily background job, Update now, or a list switched on or off)
   downloads the lists that need it, compiles a new engine beside the one in
   use, saves it, and only then swaps it in. A download that fails changes
   nothing. Android may kill the process at any step.

   Two lists are enough: one on by default and bundled ("easylist"), one off
   by default and not bundled ("regional"). One site is enough for the
   per-site switch. *)

CONSTANTS
  DESIGN      \* "swapWhenDone" (AdblockLists.cfg), "today" (Today.cfg, hosts list in 1.1),
              \* "replaceInPlace" (ReplaceInPlace.cfg), "swapAnyway" (SwapAnyway.cfg)
              \* "needsRestart" (NeedsRestart.cfg) or "skipsOn304" (SkipsOn304.cfg)

Lists    == {"easylist", "regional"}
Defaults == {"easylist"}

VARIABLES
  proc,       \* the app process: "down" or "up" (a screen or the background job is running)
  active,     \* the engine pages read: [st |-> "none" | "partial" | "whole", lists |-> the lists in it].
              \* "none" before it is loaded; "partial" only in a design that edits it while compiling
  disk,       \* the engine saved on disk: [st |-> "none" | "whole" | "unreadable", lists |-> ...].
              \* "unreadable" after an app update changed the engine format, or a damaged file
  have,       \* lists whose text is on the phone (bundled in the APK, or downloaded and checked)
  enabled,    \* lists the user has on (Settings > Browser > Filter lists)
  blocking,   \* the Ad blocking switch
  allowed,    \* TRUE when the user turned blocking off for the example site
  job,        \* the one update job: "idle", "downloading" or "compiling"
  want,       \* the lists the running job builds an engine from
  page,       \* the example page: "none" or "loading"
  used,       \* what filtered the page's requests: "none", "off" (Ad blocking off), "allowed" (site
              \* switch), "whole" (a complete engine), "partial" (a half-built one) or "unfiltered"
  result      \* what Settings shows for the last update: "never", "updated", "unchanged" or "failed"

vars == <<proc, active, disk, have, enabled, blocking, allowed, job, want, page, used, result>>

\* The lists an engine can be built from right now: switched on and on the phone.
Target == enabled \cap have

NoEngine == [st |-> "none", lists |-> {}]
Bundled  == [st |-> "whole", lists |-> Defaults]
Whole(ls) == [st |-> "whole", lists |-> ls]

TypeOK ==
  /\ proc \in {"down", "up"}
  /\ active.st \in {"none", "partial", "whole"} /\ active.lists \subseteq Lists
  /\ disk.st \in {"none", "whole", "unreadable"} /\ disk.lists \subseteq Lists
  /\ have \subseteq Lists
  /\ enabled \subseteq Lists
  /\ blocking \in BOOLEAN
  /\ allowed \in BOOLEAN
  /\ job \in {"idle", "downloading", "compiling"}
  /\ want \subseteq Lists
  /\ page \in {"none", "loading"}
  /\ used \in {"none", "off", "allowed", "whole", "partial", "unfiltered"}
  /\ result \in {"never", "updated", "unchanged", "failed"}

Init ==
  /\ proc = "down"
  /\ active = NoEngine
  /\ disk = [st |-> "none", lists |-> {}]
  /\ have = Defaults
  /\ enabled = Defaults
  /\ blocking = TRUE
  /\ allowed = FALSE
  /\ job = "idle"
  /\ want = {}
  /\ page = "none"
  /\ used = "none"
  /\ result = "never"

\* The process starts: the user opens Maglev, or Android runs the daily job.
Start ==
  /\ proc = "down"
  /\ proc' = "up"
  /\ UNCHANGED <<active, disk, have, enabled, blocking, allowed, job, want, page, used, result>>

\* The engine is read from disk, or from the APK when there is no saved engine
\* or it can't be read. When the engine loaded doesn't hold exactly the lists
\* the user has on (an app update made the saved one unreadable, or lists were
\* switched while the process was down), a rebuild starts at once: from the
\* list texts on the phone, or after downloading a list that isn't there yet.
\* The 1.1 design and the restart design keep whatever they loaded.
LoadEngine ==
  /\ proc = "up"
  /\ active.st = "none"
  /\ LET e == IF disk.st = "whole" THEN disk ELSE Bundled IN
       /\ active' = e
       /\ IF DESIGN \in {"today", "needsRestart"} \/ e.lists = enabled \/ job # "idle"
            THEN UNCHANGED <<job, want>>
            ELSE /\ job' = IF enabled \subseteq have THEN "compiling" ELSE "downloading"
                 /\ want' = enabled
  /\ UNCHANGED <<proc, disk, have, enabled, blocking, allowed, page, used, result>>

\* Android kills the process. Memory is gone; the disk stays.
Die ==
  /\ proc = "up"
  /\ proc' = "down"
  /\ active' = NoEngine
  /\ job' = "idle"
  /\ want' = {}
  /\ page' = "none"
  /\ used' = "none"
  /\ UNCHANGED <<disk, have, enabled, blocking, allowed, result>>

\* An app update changes the engine format, or the saved file is damaged.
DiskBreaks ==
  /\ proc = "down"
  /\ disk.st = "whole"
  /\ disk' = [st |-> "unreadable", lists |-> {}]
  /\ UNCHANGED <<proc, active, have, enabled, blocking, allowed, job, want, page, used, result>>

\* The user opens a page. Its requests are checked against what is in place at
\* that moment. Only Maglev 1.1 lets a page start before the engine is loaded:
\* its request threads wait 3 s for the first load, then go on with an empty list.
OpenPage ==
  /\ proc = "up"
  /\ page = "none"
  /\ (DESIGN = "today" \/ ~blocking \/ allowed \/ active.st # "none")
  /\ page' = "loading"
  /\ used' = CASE ~blocking            -> "off"
               [] allowed              -> "allowed"
               [] active.st = "none"   -> "unfiltered"
               [] OTHER                -> active.st
  /\ UNCHANGED <<proc, active, disk, have, enabled, blocking, allowed, job, want, result>>

PageDone ==
  /\ page = "loading"
  /\ page' = "none"
  /\ used' = "none"
  /\ UNCHANGED <<proc, active, disk, have, enabled, blocking, allowed, job, want, result>>

\* An update starts: the daily job, Update now, or a list switched on that isn't on the phone yet.
StartUpdate ==
  /\ proc = "up"
  /\ job = "idle"
  /\ job' = "downloading"
  /\ want' = enabled
  /\ UNCHANGED <<proc, active, disk, have, enabled, blocking, allowed, page, used, result>>

\* Every list answered "not changed" (304) and the engine already holds exactly
\* these lists. The job stops without compiling, but only if the user didn't
\* switch a list while it downloaded; otherwise Compiled rebuilds. The rejected
\* design trusts the 304s alone.
NotChanged ==
  /\ job = "downloading"
  /\ want \subseteq have
  /\ want = active.lists
  /\ (DESIGN = "skipsOn304" \/ want = enabled)
  /\ active.st = "whole"
  /\ job' = "idle"
  /\ want' = {}
  /\ result' = "unchanged"
  /\ UNCHANGED <<proc, active, disk, have, enabled, blocking, allowed, page, used>>

\* The lists arrived and passed their checks (https, size cap, enough rules).
\* Compiling starts. The rejected in-place design adds the rules to the live engine.
DownloadOk ==
  /\ job = "downloading"
  /\ job' = "compiling"
  /\ have' = have \cup want
  /\ active' = IF DESIGN = "replaceInPlace" THEN [st |-> "partial", lists |-> want] ELSE active
  /\ UNCHANGED <<proc, disk, enabled, blocking, allowed, want, page, used, result>>

\* No network, a server error, a list that fails its checks. Nothing that was
\* downloaded is used, and the engine in use stays. If the user switched a list
\* off meanwhile, the engine is still rebuilt from the texts already on the
\* phone, since that needs no download. The rejected designs stop here.
DownloadFails ==
  /\ job = "downloading"
  /\ result' = "failed"
  /\ IF DESIGN = "swapWhenDone" /\ active.st = "whole" /\ active.lists # Target
       THEN job' = "compiling" /\ want' = Target
       ELSE job' = "idle" /\ want' = {}
  /\ UNCHANGED <<proc, active, disk, have, enabled, blocking, allowed, page, used>>

\* The new engine is compiled. It is written to a temp file, synced and renamed
\* over the saved one, then swapped in for the next requests. If the lists
\* changed while it compiled, it is thrown away and built again from the texts
\* on the phone. The rejected design swaps it in anyway.
Compiled ==
  /\ job = "compiling"
  /\ IF DESIGN # "swapAnyway" /\ want # Target
       THEN /\ job' = "compiling"
            /\ want' = Target
            /\ UNCHANGED <<active, disk, result>>
       ELSE /\ active' = Whole(want)
            /\ disk' = Whole(want)
            /\ job' = "idle"
            /\ want' = {}
            /\ result' = "updated"
  /\ UNCHANGED <<proc, have, enabled, blocking, allowed, page, used>>

\* The user switches a list on or off. The rejected design only saves the
\* choice; the engine follows at the next start or daily update.
ToggleList(l) ==
  /\ enabled' = IF l \in enabled THEN enabled \ {l} ELSE enabled \cup {l}
  /\ IF DESIGN = "needsRestart" \/ job # "idle" \/ proc = "down"
       THEN UNCHANGED <<job, want>>
       ELSE IF enabled' \subseteq have
              THEN job' = "compiling" /\ want' = enabled'
              ELSE job' = "downloading" /\ want' = enabled'
  /\ UNCHANGED <<proc, active, disk, have, blocking, allowed, page, used, result>>

ToggleBlocking ==
  /\ blocking' = ~blocking
  /\ UNCHANGED <<proc, active, disk, have, enabled, allowed, job, want, page, used, result>>

ToggleSite ==
  /\ allowed' = ~allowed
  /\ UNCHANGED <<proc, active, disk, have, enabled, blocking, job, want, page, used, result>>

Next ==
  \/ Start \/ LoadEngine \/ Die \/ DiskBreaks
  \/ OpenPage \/ PageDone
  \/ StartUpdate \/ NotChanged \/ DownloadOk \/ DownloadFails \/ Compiled
  \/ \E l \in Lists : ToggleList(l)
  \/ ToggleBlocking \/ ToggleSite

Spec == Init /\ [][Next]_vars

\* Rules: each one is an invariant, true in every state TLC can reach.

\* A page is never loaded unfiltered because an engine is loading, compiling or
\* failed to update. Only the Ad blocking switch or the site switch lets it through.
AlwaysFiltered == page = "loading" => used \in {"off", "allowed", "whole"}

\* Pages only ever read a complete engine, and the disk only ever holds one.
OnlyWholeEngines == active.st \in {"none", "whole"} /\ disk.st \in {"none", "whole", "unreadable"}

\* An engine is only ever built from list texts that passed their checks (or came in the APK).
CheckedListsOnly == active.st = "whole" => active.lists \subseteq have

\* Once nothing is being built, a list the user switched off is not in the engine.
\* No restart is needed.
ListOffHonoured == (proc = "up" /\ job = "idle" /\ active.st = "whole") => active.lists \subseteq enabled
=============================================================================
