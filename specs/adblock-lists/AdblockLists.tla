---------------------------- MODULE AdblockLists ----------------------------
(* The filter lists behind the in-app browser's ad blocker: how the phone
   keeps them current on its own, compiles them into an engine, and swaps that
   engine in while pages load.

   Self-serving: every list is fetched straight from its own upstream (the
   list authors' servers and the mirrors they publish), tried in a fixed
   order. No Maglev server, release, CI run or maintainer is in the update
   path, so installed apps keep updating if the maintainer disappears.

   Pages read one compiled engine. It starts as the engine compiled on the
   phone from the lists bundled in the APK, or the last engine the phone saved.
   An update (the background job, Update now, or a list switched on or off)
   fetches the lists that need it, checks each one, compiles a new engine
   beside the one in use, saves it, and only then swaps it in. A list that
   fails its checks, or a mirror that is down, never replaces the last good
   copy. Android may kill the process at any step.

   Two lists are enough: one on by default and bundled ("easylist"), one off
   by default and not bundled ("regional"). Two mirrors are enough to show the
   fallback order. One site is enough for the per-site switch. *)

EXTENDS Naturals

CONSTANTS
  DESIGN      \* "selfServing" (AdblockLists.cfg) or a rejected design: "today" (Today.cfg, hosts list
              \* in 1.1), "replaceInPlace", "swapAnyway", "skipsOn304", "needsRestart", "trustMirror",
              \* "checkAfterWrite", "silentWhenDead", "maglevBundle" (each in the .cfg of the same name)

Lists    == {"easylist", "regional"}
Defaults == {"easylist"}
Mirrors  == <<"m1", "m2">>     \* a list's addresses, in the order they are tried
DeadAfter == 2                 \* failed checks in a row before Settings says "Not updating"

VARIABLES
  proc,       \* the app process: "down" or "up" (a screen or the background job is running)
  active,     \* the engine pages read: [st |-> "none" | "partial" | "whole", lists |-> the lists in it,
              \* junk |-> TRUE if built from a text that did not pass its checks]
  disk,       \* the engine saved on the phone: [st |-> "none" | "whole" | "unreadable", lists, junk]
  have,       \* lists whose text is on the phone (bundled in the APK, or fetched and stored)
  junk,       \* TRUE when a stored list text did not pass its checks
  everHad,    \* ghost: every list whose good text was ever on the phone (for RejectKeepsLastGood)
  enabled,    \* lists the user has on (Settings > Browser > Filter lists)
  blocking,   \* the Ad blocking switch
  allowed,    \* TRUE when the user turned blocking off for the example site
  job,        \* the one update job: "idle", "fetching" or "compiling"
  want,       \* the lists the running job builds an engine from
  src,        \* the address the job is fetching from: "none", "m1", "m2" (upstream) or "maglev"
  up,         \* which addresses answer at all; upstream mirrors come and go, and "maglev" goes away
              \* for good when the maintainer does
  misses,     \* failed checks in a row since the last good fetch, capped at DeadAfter
  status,     \* what Settings says about the lists: "ok" or "notUpdating" (with the last good time)
  page,       \* the example page: "none" or "loading"
  used,       \* what filtered the page's requests: "none", "off", "allowed", "whole", "partial", "unfiltered"
  result      \* the last update: "never", "updated", "unchanged" or "failed"

vars == <<proc, active, disk, have, junk, everHad, enabled, blocking, allowed, job, want, src, up,
          misses, status, page, used, result>>

\* The lists an engine can be built from right now: switched on and on the phone.
Target == enabled \cap have

NoEngine == [st |-> "none", lists |-> {}, junk |-> FALSE]
Bundled  == [st |-> "whole", lists |-> Defaults, junk |-> FALSE]
Whole(ls) == [st |-> "whole", lists |-> ls, junk |-> junk]

\* Where an update starts fetching. Only the rejected design asks a Maglev-hosted copy.
FirstSource == IF DESIGN = "maglevBundle" THEN "maglev" ELSE Mirrors[1]
NextSource(s) == IF s = Mirrors[1] THEN Mirrors[2] ELSE "none"

TypeOK ==
  /\ proc \in {"down", "up"}
  /\ active.st \in {"none", "partial", "whole"} /\ active.lists \subseteq Lists /\ active.junk \in BOOLEAN
  /\ disk.st \in {"none", "whole", "unreadable"} /\ disk.lists \subseteq Lists /\ disk.junk \in BOOLEAN
  /\ have \subseteq Lists /\ everHad \subseteq Lists
  /\ junk \in BOOLEAN
  /\ enabled \subseteq Lists
  /\ blocking \in BOOLEAN /\ allowed \in BOOLEAN
  /\ job \in {"idle", "fetching", "compiling"}
  /\ want \subseteq Lists
  /\ src \in {"none", "m1", "m2", "maglev"}
  /\ up \subseteq {"m1", "m2", "maglev"}
  /\ misses \in 0..DeadAfter
  /\ status \in {"ok", "notUpdating"}
  /\ page \in {"none", "loading"}
  /\ used \in {"none", "off", "allowed", "whole", "partial", "unfiltered"}
  /\ result \in {"never", "updated", "unchanged", "failed"}

Init ==
  /\ proc = "down"
  /\ active = NoEngine
  /\ disk = NoEngine
  /\ have = Defaults
  /\ junk = FALSE
  /\ everHad = Defaults
  /\ enabled = Defaults
  /\ blocking = TRUE
  /\ allowed = FALSE
  /\ job = "idle"
  /\ want = {}
  /\ src = "none"
  /\ up = {"m1", "m2", "maglev"}
  /\ misses = 0
  /\ status = "ok"
  /\ page = "none"
  /\ used = "none"
  /\ result = "never"

\* A rebuild to start when the engine doesn't hold the lists the user has on.
Rebuild ==
  /\ job' = IF enabled \subseteq have THEN "compiling" ELSE "fetching"
  /\ want' = enabled
  /\ src' = IF enabled \subseteq have THEN "none" ELSE FirstSource

\* The process starts: the user opens Maglev, or Android runs the background job.
Start ==
  /\ proc = "down"
  /\ proc' = "up"
  /\ UNCHANGED <<active, disk, have, junk, everHad, enabled, blocking, allowed, job, want, src, up,
                 misses, status, page, used, result>>

\* The engine is read from the phone, or compiled from the APK's list texts when
\* there is no saved engine or it can't be read. If it doesn't hold exactly the
\* lists the user has on, a rebuild starts at once. 1.1 and the restart design
\* keep whatever they loaded.
LoadEngine ==
  /\ proc = "up"
  /\ active.st = "none"
  /\ LET e == IF disk.st = "whole" THEN disk ELSE Bundled IN
       /\ active' = e
       /\ IF DESIGN \in {"today", "needsRestart"} \/ e.lists = enabled \/ job # "idle"
            THEN UNCHANGED <<job, want, src>>
            ELSE Rebuild
  /\ UNCHANGED <<proc, disk, have, junk, everHad, enabled, blocking, allowed, up, misses, status,
                 page, used, result>>

\* Android kills the process. Memory is gone; what is on the phone stays.
Die ==
  /\ proc = "up"
  /\ proc' = "down"
  /\ active' = NoEngine
  /\ job' = "idle"
  /\ want' = {}
  /\ src' = "none"
  /\ page' = "none"
  /\ used' = "none"
  /\ UNCHANGED <<disk, have, junk, everHad, enabled, blocking, allowed, up, misses, status, result>>

\* An app update changes the engine format, or the saved file is damaged.
DiskBreaks ==
  /\ proc = "down"
  /\ disk.st = "whole"
  /\ disk' = [st |-> "unreadable", lists |-> {}, junk |-> FALSE]
  /\ UNCHANGED <<proc, active, have, junk, everHad, enabled, blocking, allowed, job, want, src, up,
                 misses, status, page, used, result>>

\* Upstream mirrors go down and come back. The maintainer's server, in the
\* rejected design, goes away and never comes back.
MirrorDown(m) ==
  /\ m \in up
  /\ up' = up \ {m}
  /\ UNCHANGED <<proc, active, disk, have, junk, everHad, enabled, blocking, allowed, job, want, src,
                 misses, status, page, used, result>>

MirrorBack(m) ==
  /\ m \in {"m1", "m2"} \ up
  /\ up' = up \cup {m}
  /\ UNCHANGED <<proc, active, disk, have, junk, everHad, enabled, blocking, allowed, job, want, src,
                 misses, status, page, used, result>>

\* The user opens a page. Its requests are checked against what is in place at
\* that moment. Only Maglev 1.1 lets a page start before the engine is loaded.
OpenPage ==
  /\ proc = "up"
  /\ page = "none"
  /\ (DESIGN = "today" \/ ~blocking \/ allowed \/ active.st # "none")
  /\ page' = "loading"
  /\ used' = CASE ~blocking            -> "off"
               [] allowed              -> "allowed"
               [] active.st = "none"   -> "unfiltered"
               [] OTHER                -> active.st
  /\ UNCHANGED <<proc, active, disk, have, junk, everHad, enabled, blocking, allowed, job, want, src,
                 up, misses, status, result>>

PageDone ==
  /\ page = "loading"
  /\ page' = "none"
  /\ used' = "none"
  /\ UNCHANGED <<proc, active, disk, have, junk, everHad, enabled, blocking, allowed, job, want, src,
                 up, misses, status, result>>

\* An update starts: a list is due (its own "! Expires:"), Update now, the
\* overdue check at app start, or a list switched on that isn't on the phone.
StartUpdate ==
  /\ proc = "up"
  /\ job = "idle"
  /\ job' = "fetching"
  /\ want' = enabled
  /\ src' = FirstSource
  /\ UNCHANGED <<proc, active, disk, have, junk, everHad, enabled, blocking, allowed, up, misses,
                 status, page, used, result>>

\* Every list answered "not changed" (304, or an empty patch) and the engine
\* already holds exactly these lists, and nothing was switched meanwhile.
NotChanged ==
  /\ job = "fetching"
  /\ src \in up
  /\ want \subseteq have
  /\ want = active.lists
  /\ active.st = "whole"
  /\ (DESIGN = "skipsOn304" \/ want = enabled)
  /\ job' = "idle"
  /\ want' = {}
  /\ src' = "none"
  /\ misses' = 0
  /\ status' = "ok"
  /\ result' = "unchanged"
  /\ UNCHANGED <<proc, active, disk, have, junk, everHad, enabled, blocking, allowed, up, page, used>>

\* The address answered and every list passed its checks (pinned host, not
\* HTML, title, size and line count against the last good copy, parse ratio,
\* patch checksum). The texts are stored and compiling starts. The rejected
\* in-place design adds the rules to the live engine.
FetchGood ==
  /\ job = "fetching"
  /\ src \in up
  /\ job' = "compiling"
  /\ src' = "none"
  /\ have' = have \cup want
  /\ everHad' = everHad \cup want
  /\ misses' = 0
  /\ status' = "ok"
  /\ active' = IF DESIGN = "replaceInPlace" THEN [st |-> "partial", lists |-> want, junk |-> junk] ELSE active
  /\ UNCHANGED <<proc, disk, junk, enabled, blocking, allowed, want, up, page, used, result>>

\* The job's last address failed: no network, all down, or every answer failed
\* its checks. Nothing it fetched is used, the last good copies stay, and the
\* engine in use stays. A switched-off list is still dropped, from the texts
\* already on the phone. After DeadAfter failures in a row Settings says
\* "Not updating" with the time of the last good copy.
GiveUp ==
  /\ result' = "failed"
  /\ misses' = IF misses < DeadAfter THEN misses + 1 ELSE misses
  /\ status' = IF misses' >= DeadAfter /\ DESIGN # "silentWhenDead" THEN "notUpdating" ELSE status
  /\ src' = "none"
  /\ IF DESIGN \notin {"today", "needsRestart"} /\ active.st = "whole" /\ active.lists # Target
       THEN job' = "compiling" /\ want' = Target
       ELSE job' = "idle" /\ want' = {}

\* An address that is down: try the next one in order, or give up.
FetchDown ==
  /\ job = "fetching"
  /\ src # "none"
  /\ src \notin up
  /\ IF NextSource(src) # "none"
       THEN /\ src' = NextSource(src)
            /\ UNCHANGED <<job, want, misses, status, result>>
       ELSE GiveUp
  /\ UNCHANGED <<proc, active, disk, have, junk, everHad, enabled, blocking, allowed, up, page, used>>

\* An address answered with something that fails its checks: an HTML error
\* page, a file cut short, an older copy, a patch whose checksum doesn't match.
\* It is refused and the next address is tried. Two rejected designs differ
\* here: one trusts the answer, one writes it over the stored copy before
\* checking and deletes it when the check fails.
FetchBad ==
  /\ job = "fetching"
  /\ src \in up
  /\ IF DESIGN = "trustMirror"
       THEN /\ job' = "compiling"
            /\ src' = "none"
            /\ have' = have \cup want
            /\ junk' = TRUE
            /\ UNCHANGED <<want, misses, status, result, everHad>>
       ELSE /\ have' = IF DESIGN = "checkAfterWrite" THEN have \ want ELSE have
            /\ UNCHANGED <<junk, everHad>>
            /\ IF NextSource(src) # "none"
                 THEN /\ src' = NextSource(src)
                      /\ UNCHANGED <<job, want, misses, status, result>>
                 ELSE GiveUp
  /\ UNCHANGED <<proc, active, disk, enabled, blocking, allowed, up, page, used>>

\* The new engine is compiled on the phone. It is written to a temp file,
\* synced and renamed over the saved one, then swapped in for the next
\* requests. If the lists changed while it compiled, it is built again from
\* the texts on the phone. The rejected design swaps it in anyway.
Compiled ==
  /\ job = "compiling"
  /\ IF DESIGN # "swapAnyway" /\ want # Target
       THEN /\ want' = Target
            /\ UNCHANGED <<job, active, disk, result>>
       ELSE /\ active' = Whole(want)
            /\ disk' = Whole(want)
            /\ job' = "idle"
            /\ want' = {}
            /\ result' = "updated"
  /\ UNCHANGED <<proc, have, junk, everHad, enabled, blocking, allowed, src, up, misses, status, page, used>>

\* The user switches a list on or off. The rejected design only saves the choice.
ToggleList(l) ==
  /\ enabled' = IF l \in enabled THEN enabled \ {l} ELSE enabled \cup {l}
  /\ IF DESIGN = "needsRestart" \/ job # "idle" \/ proc = "down"
       THEN UNCHANGED <<job, want, src>>
       ELSE /\ job' = IF enabled' \subseteq have THEN "compiling" ELSE "fetching"
            /\ want' = enabled'
            /\ src' = IF enabled' \subseteq have THEN "none" ELSE FirstSource
  /\ UNCHANGED <<proc, active, disk, have, junk, everHad, blocking, allowed, up, misses, status,
                 page, used, result>>

ToggleBlocking ==
  /\ blocking' = ~blocking
  /\ UNCHANGED <<proc, active, disk, have, junk, everHad, enabled, allowed, job, want, src, up,
                 misses, status, page, used, result>>

ToggleSite ==
  /\ allowed' = ~allowed
  /\ UNCHANGED <<proc, active, disk, have, junk, everHad, enabled, blocking, job, want, src, up,
                 misses, status, page, used, result>>

Next ==
  \/ Start \/ LoadEngine \/ Die \/ DiskBreaks
  \/ \E m \in {"m1", "m2", "maglev"} : MirrorDown(m)
  \/ \E m \in {"m1", "m2"} : MirrorBack(m)
  \/ OpenPage \/ PageDone
  \/ StartUpdate \/ NotChanged \/ FetchGood \/ FetchDown \/ FetchBad \/ Compiled
  \/ \E l \in Lists : ToggleList(l)
  \/ ToggleBlocking \/ ToggleSite

Spec == Init /\ [][Next]_vars

\* Rules: each one is an invariant, true in every state TLC can reach.

\* A page is never loaded unfiltered because an engine is loading, compiling or
\* failed to update. Only the Ad blocking switch or the site switch lets it through.
AlwaysFiltered == page = "loading" => used \in {"off", "allowed", "whole"}

\* Pages only ever read a complete engine.
OnlyWholeEngines == active.st \in {"none", "whole"}

\* An engine is only ever built from list texts that passed their checks.
CheckedListsOnly == (active.st = "whole" => ~active.junk) /\ (disk.st = "whole" => ~disk.junk)

\* A refused or failed update never costs a good copy the phone already had.
RejectKeepsLastGood == everHad \subseteq have

\* Once nothing is being built, a list the user switched off is not in the engine.
ListOffHonoured == (proc = "up" /\ job = "idle" /\ active.st = "whole") => active.lists \subseteq enabled

\* Settings says "Not updating" exactly when the last DeadAfter checks all failed.
HonestStatus == (status = "notUpdating") <=> (misses >= DeadAfter)

\* No update ever fetches from a Maglev-hosted address: the lists keep
\* updating from their own upstreams if the maintainer disappears.
NoMaintainerPath == src # "maglev"
=============================================================================
