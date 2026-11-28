---------------------------- MODULE AdblockLists ----------------------------
(* The filter lists behind the in-app browser's ad blocker: how the phone
   keeps them current on its own, compiles them into an engine, and swaps that
   engine in while pages load.

   Self-serving: every list is fetched straight from its own upstream
   addresses, tried in a fixed order. No Maglev server, release, CI run or
   maintainer is in the update path. (Only the engine for the lists bundled in
   the APK is compiled by CI, in the same build as the app; it is the first-run
   and after-app-update engine and never part of an update.)

   On the phone, the lists and the engine compiled from them form one
   generation. An update stages new texts as pending, compiles the engine from
   them, and only then promotes texts and engine together with one atomic
   switch. A kill at any step leaves the previous generation whole.

   Two lists are enough: one on by default and bundled ("easylist"), one off by
   default and not bundled ("extra", standing for an optional or custom list).
   Two upstream addresses show the fallback order. Versions are 0 (older) and 1
   (newer). *)

EXTENDS Naturals

CONSTANTS
  DESIGN,     \* "selfServing" (AdblockLists.cfg, Converges.cfg) or a rejected design named by its .cfg
  LIVE        \* TRUE in the liveness .cfgs: drops the actions a liveness check doesn't need (pages,
              \* days, reset, broken disk), so the check stays fast

Lists    == {"easylist", "extra"}
Defaults == {"easylist"}
Zero     == [l \in Lists |-> 0]

VARIABLES
  proc,       \* the app process: "down" or "up"
  active,     \* the engine pages read: [st |-> "none" | "partial" | "whole", lists, vers |-> the version of
              \* each list's text compiled in, junk |-> built from an unchecked text, priv |-> can inject
              \* a privileged scriptlet]
  disk,       \* the engine of the current generation on the phone: same shape, st "none" | "whole" | "unreadable"
  have,       \* lists whose text is in the current generation
  ver,        \* the version of each list's text in the current generation
  seen,       \* ghost: the highest version of each list ever promoted (for NoRollback)
  pend,       \* lists whose new text is staged as pending (fetched, checked, not yet promoted)
  junk,       \* TRUE when a stored or pending text did not pass its checks
  hostile,    \* an untrusted stored or pending text that calls a privileged scriptlet and passed every
              \* other check: "no", "name" (a list named like uBO's own but fetched from outside the
              \* pinned uBO prefixes, e.g. a custom address) or "other" (any other list: EasyList, a
              \* custom list). The first kind seen is kept. A uBO list fetched from a pinned uBO
              \* prefix may call privileged scriptlets; that is allowed and not tracked here.
  everHad,    \* ghost: every list whose good text was ever promoted (for RejectKeepsLastGood)
  enabled,    \* lists the user has on
  bypass,     \* TRUE when Ad blocking is off, or off for the example site
  job,        \* the one update job: "idle", "fetching" or "compiling"
  want,       \* the lists the running job builds an engine from
  src,        \* the address being fetched: "none", "m1", "m2" (upstream) or "maglev"
  up,         \* which addresses answer
  stamp,      \* the date stored with the current texts: "ok", or "future" (later than the server's clock)
  genAge,     \* days since the current generation was confirmed current, capped at 2 ("over 14 days")
  shownAge,   \* the age Settings shows ("Last updated N days ago")
  page,       \* the example page: "none" or "loading"
  used,       \* what filtered it: "none", "bypass", "whole", "partial" or "unfiltered"
  result      \* the last update: "never", "updated", "unchanged" or "failed"

vars == <<proc, active, disk, have, ver, seen, pend, junk, hostile, everHad, enabled, bypass, job,
          want, src, up, stamp, genAge, shownAge, page, used, result>>

NoEngine == [st |-> "none", lists |-> {}, vers |-> Zero, junk |-> FALSE, priv |-> FALSE]
\* CI compiles this from the bundled texts in the same build as the .so.
Bundled  == [st |-> "whole", lists |-> Defaults, vers |-> Zero, junk |-> FALSE, priv |-> FALSE]

Avail  == have \cup pend
Target == enabled \cap Avail
TextVer(l) == IF l \in pend THEN 1 ELSE ver[l]
\* Privileged scriptlets get a non-default permission when resources are
\* assembled. Only a uBO list whose copy came from a pinned uBO prefix (or the
\* bundled copy of that list) compiles with the trusted mask; every other list
\* compiles with the default mask. `priv` marks an engine that can inject a
\* privileged scriptlet from an untrusted text. "allScriptsTrusted" keeps
\* adblock-rust's default (every resource injectable by every list);
\* "trustByName" trusts a uBO list by its name, wherever the copy came from.
Build(ls) == [st |-> "whole", lists |-> ls, vers |-> [l \in Lists |-> IF l \in ls THEN TextVer(l) ELSE 0],
              junk |-> junk,
              priv |-> \/ (DESIGN = "allScriptsTrusted" /\ hostile # "no")
                       \/ (DESIGN = "trustByName" /\ hostile = "name")]

FirstSource == IF DESIGN = "maglevBundle" THEN "maglev" ELSE "m1"
NextSource(s) == IF s = "m1" THEN "m2" ELSE "none"

\* The engine a generation needs rebuilt: wrong lists, or older texts than stored.
\* The rejected "textsFirst" design (the earlier draft) checks the lists only.
Stale(e) == IF DESIGN = "textsFirst" THEN e.lists # enabled
            ELSE e.lists # enabled \/ \E l \in e.lists : e.vers[l] # ver[l]

\* An engine that isn't built from exactly `ls` at the stored versions.
StaleFor(e, ls) == e.lists # ls \/ \E l \in e.lists : e.vers[l] # ver[l]

TypeOK ==
  /\ proc \in {"down", "up"}
  /\ active.st \in {"none", "partial", "whole"} /\ disk.st \in {"none", "whole", "unreadable"}
  /\ active.lists \subseteq Lists /\ disk.lists \subseteq Lists
  /\ have \subseteq Lists /\ pend \subseteq Lists /\ everHad \subseteq Lists /\ enabled \subseteq Lists
  /\ ver \in [Lists -> 0..1] /\ seen \in [Lists -> 0..1]
  /\ junk \in BOOLEAN /\ hostile \in {"no", "name", "other"} /\ bypass \in BOOLEAN
  /\ job \in {"idle", "fetching", "compiling"}
  /\ want \subseteq Lists
  /\ src \in {"none", "m1", "m2", "maglev"}
  /\ up \subseteq {"m1", "m2", "maglev"}
  /\ stamp \in {"ok", "future"}
  /\ genAge \in 0..2 /\ shownAge \in 0..2
  /\ page \in {"none", "loading"}
  /\ used \in {"none", "bypass", "whole", "partial", "unfiltered"}
  /\ result \in {"never", "updated", "unchanged", "failed"}

Init ==
  /\ proc = "down"
  /\ active = NoEngine
  /\ disk = NoEngine
  /\ have = Defaults
  /\ ver = Zero
  /\ seen = Zero
  /\ pend = {}
  /\ junk = FALSE
  /\ hostile = "no"
  /\ everHad = Defaults
  /\ enabled = Defaults
  /\ bypass = FALSE
  /\ job = "idle"
  /\ want = {}
  /\ src = "none"
  /\ up = {"m1", "m2", "maglev"}
  /\ stamp = "ok"
  /\ genAge = 2
  /\ shownAge = 2
  /\ page = "none"
  /\ used = "none"
  /\ result = "never"

\* Start fetching what is switched on, or compile from what is on the phone.
BeginJob(ls) ==
  /\ job' = IF ls \subseteq Avail THEN "compiling" ELSE "fetching"
  /\ want' = IF ls \subseteq Avail THEN ls \cap Avail ELSE ls
  /\ src' = IF ls \subseteq Avail THEN "none" ELSE FirstSource

Generation == <<have, ver, seen, everHad, stamp>>

Start ==
  /\ proc = "down"
  /\ proc' = "up"
  /\ UNCHANGED <<active, disk, pend, junk, hostile, enabled, bypass, job, want, src, up, genAge,
                 shownAge, page, used, result>> /\ UNCHANGED Generation

\* The current generation's engine loads, or the CI-built engine for the
\* bundled lists when it can't be read. If it doesn't match the stored texts
\* and switched-on lists, a rebuild from the phone's texts starts at once.
LoadEngine ==
  /\ proc = "up"
  /\ active.st = "none"
  /\ LET e == IF disk.st = "whole" THEN disk ELSE Bundled IN
       /\ active' = e
       /\ IF DESIGN \in {"today", "needsRestart"} \/ ~Stale(e) \/ job # "idle"
            THEN UNCHANGED <<job, want, src>>
            ELSE BeginJob(enabled)
  /\ UNCHANGED <<proc, disk, pend, junk, hostile, enabled, bypass, up, genAge, shownAge, page, used,
                 result>> /\ UNCHANGED Generation

\* Android kills the process. Pending texts are discarded at the next start
\* (the "compiling" marker is found); the current generation stays.
Die ==
  /\ proc = "up"
  /\ proc' = "down"
  /\ active' = NoEngine
  /\ job' = "idle"
  /\ want' = {}
  /\ src' = "none"
  /\ pend' = {}
  /\ junk' = disk.junk
  /\ page' = "none"
  /\ used' = "none"
  /\ UNCHANGED <<disk, hostile, enabled, bypass, up, genAge, shownAge, result>> /\ UNCHANGED Generation

\* An app update changes the engine format, or the engine file fails its checksum.
DiskBreaks ==
  /\ ~LIVE
  /\ proc = "down"
  /\ disk.st = "whole"
  /\ disk' = [NoEngine EXCEPT !.st = "unreadable"]
  /\ UNCHANGED <<proc, active, pend, junk, hostile, enabled, bypass, job, want, src, up, genAge,
                 shownAge, page, used, result>> /\ UNCHANGED Generation

MirrorDown(m) ==
  /\ m \in up
  /\ up' = up \ {m}
  /\ UNCHANGED <<proc, active, disk, pend, junk, hostile, enabled, bypass, job, want, src, genAge,
                 shownAge, page, used, result>> /\ UNCHANGED Generation

MirrorBack(m) ==
  /\ m \in {"m1", "m2"} \ up
  /\ up' = up \cup {m}
  /\ UNCHANGED <<proc, active, disk, pend, junk, hostile, enabled, bypass, job, want, src, genAge,
                 shownAge, page, used, result>> /\ UNCHANGED Generation

DayPasses ==
  /\ ~LIVE
  /\ genAge' = IF genAge < 2 THEN genAge + 1 ELSE 2
  /\ shownAge' = IF shownAge < 2 THEN shownAge + 1 ELSE 2
  /\ UNCHANGED <<proc, active, disk, pend, junk, hostile, enabled, bypass, job, want, src, up, page,
                 used, result>> /\ UNCHANGED Generation

\* A page opens. Requests wait for the first engine (at most 8 s; see README).
OpenPage ==
  /\ ~LIVE
  /\ proc = "up"
  /\ page = "none"
  /\ (DESIGN = "today" \/ bypass \/ active.st # "none")
  /\ page' = "loading"
  /\ used' = CASE bypass             -> "bypass"
               [] active.st = "none" -> "unfiltered"
               [] OTHER              -> active.st
  /\ UNCHANGED <<proc, active, disk, pend, junk, hostile, enabled, bypass, job, want, src, up,
                 genAge, shownAge, result>> /\ UNCHANGED Generation

PageDone ==
  /\ page = "loading"
  /\ page' = "none"
  /\ used' = "none"
  /\ UNCHANGED <<proc, active, disk, pend, junk, hostile, enabled, bypass, job, want, src, up,
                 genAge, shownAge, result>> /\ UNCHANGED Generation

\* A list is due, Update now, overdue at start, or a retry after backoff.
StartUpdate ==
  /\ proc = "up"
  /\ job = "idle"
  /\ job' = "fetching"
  /\ want' = enabled
  /\ src' = FirstSource
  /\ UNCHANGED <<proc, active, disk, pend, junk, hostile, enabled, bypass, up, genAge, shownAge,
                 page, used, result>> /\ UNCHANGED Generation

\* The retry the backoff schedules when a switched-on list isn't in the engine.
Retry ==
  /\ job = "idle"
  /\ active.st = "whole"
  /\ ~(enabled \subseteq active.lists)
  /\ StartUpdate

\* Every list answered 304 or an empty patch; nothing to compile. The
\* confirmation time is written into the current generation.
NotChanged ==
  /\ job = "fetching"
  /\ src \in up
  /\ want \subseteq have
  /\ active.st = "whole"
  /\ want = active.lists
  /\ (DESIGN = "skipsOn304" \/ (want = enabled /\ ~Stale(active)))
  /\ job' = "idle"
  /\ want' = {}
  /\ src' = "none"
  /\ genAge' = 0
  /\ shownAge' = 0
  /\ result' = "unchanged"
  /\ UNCHANGED <<proc, active, disk, pend, junk, hostile, enabled, bypass, up, page, used>>
  /\ UNCHANGED Generation

\* Texts that passed every check are staged as pending. In the rejected
\* "textsFirst" design they replace the current texts at once. In
\* "timeAtDownload" Settings resets its time now. In "replaceInPlace" the
\* rules go into the live engine. `h` is "name" or "other" for an untrusted
\* text that passed every check but calls privileged scriptlets. `fut` is TRUE when the list's
\* own date is later than the server's Date header.
Accept(h, fut) ==
  /\ job' = "compiling"
  /\ src' = "none"
  /\ hostile' = IF h = "no" \/ hostile # "no" THEN hostile ELSE h
  /\ IF DESIGN = "textsFirst"
       THEN /\ have' = have \cup want
            /\ ver' = [l \in Lists |-> IF l \in want THEN 1 ELSE ver[l]]
            /\ seen' = [l \in Lists |-> IF l \in want THEN 1 ELSE seen[l]]
            /\ everHad' = everHad \cup want
            /\ UNCHANGED pend
       ELSE /\ pend' = want
            /\ UNCHANGED <<have, ver, seen, everHad>>
  /\ stamp' = IF fut /\ DESIGN = "trustsListDate" THEN "future" ELSE stamp
  /\ shownAge' = IF DESIGN = "timeAtDownload" THEN 0 ELSE shownAge
  /\ active' = IF DESIGN = "replaceInPlace" THEN [active EXCEPT !.st = "partial", !.lists = want] ELSE active
  /\ UNCHANGED <<proc, disk, junk, enabled, bypass, want, up, genAge, page, used, result>>

\* A good new copy. The rejected "trustsListDate" design refuses every copy
\* once a future-dated one was stored, because each looks older.
FetchGood ==
  /\ job = "fetching"
  /\ src \in up
  /\ ~(DESIGN = "trustsListDate" /\ stamp = "future")
  /\ Accept("no", FALSE)

FetchHostile(h) ==
  /\ job = "fetching"
  /\ src \in up
  /\ Accept(h, FALSE)

\* A copy dated in the future. It passes, with its date capped at the server's Date.
FetchFuture ==
  /\ job = "fetching"
  /\ src \in up
  /\ Accept("no", TRUE)

\* No address left. The current generation stays. A switched-off list is still
\* dropped, from the texts already on the phone.
GiveUp ==
  /\ result' = "failed"
  /\ src' = "none"
  /\ IF DESIGN \notin {"today", "needsRestart"} /\ active.st = "whole" /\ StaleFor(active, Target)
       THEN job' = "compiling" /\ want' = Target
       ELSE job' = "idle" /\ want' = {}

Next1(s) ==
  IF NextSource(s) # "none"
    THEN /\ src' = NextSource(s)
         /\ UNCHANGED <<job, want, result>>
    ELSE GiveUp

FetchDown ==
  /\ job = "fetching"
  /\ src # "none"
  /\ src \notin up
  /\ Next1(src)
  /\ UNCHANGED <<proc, active, disk, pend, junk, hostile, enabled, bypass, up, genAge, shownAge,
                 page, used>> /\ UNCHANGED Generation

\* An answer that fails a check (HTML, cut short, wrong title, parse
\* regression, bad patch). Refused; next address. "trustMirror" accepts it;
\* "checkAfterWrite" overwrites the stored copy first and deletes it.
FetchBad ==
  /\ job = "fetching"
  /\ src \in up
  /\ IF DESIGN = "trustMirror"
       THEN /\ job' = "compiling" /\ src' = "none" /\ pend' = want /\ junk' = TRUE
            /\ UNCHANGED <<want, result, have, everHad>>
       ELSE /\ have' = IF DESIGN = "checkAfterWrite" THEN have \ want ELSE have
            /\ UNCHANGED <<pend, junk, everHad>>
            /\ Next1(src)
  /\ UNCHANGED <<proc, active, disk, hostile, enabled, bypass, up, ver, seen, stamp, genAge, shownAge,
                 page, used>>

\* A copy older than the stored one (a lagging CDN). Refused as not newer;
\* "acceptsOlder" promotes it.
FetchStale ==
  /\ job = "fetching"
  /\ src \in up
  /\ \E l \in want : l \in have /\ ver[l] = 1
  /\ IF DESIGN = "acceptsOlder"
       THEN /\ ver' = [l \in Lists |-> IF l \in want /\ l \in have THEN 0 ELSE ver[l]]
            /\ UNCHANGED <<job, want, src, result>>
       ELSE /\ UNCHANGED ver
            /\ Next1(src)
  /\ UNCHANGED <<proc, active, disk, have, seen, pend, junk, hostile, everHad, enabled, bypass, up,
                 stamp, genAge, shownAge, page, used>>

\* The compile ends. If the lists changed meanwhile, compile again. Otherwise
\* the engine is written into the pending generation (payload checksum), then
\* one atomic switch promotes texts and engine together, and it is swapped in.
\* If a switched-on list still isn't on the phone, fetch it now.
Compiled ==
  /\ job = "compiling"
  /\ IF DESIGN # "swapAnyway" /\ want # Target
       THEN /\ want' = Target
            /\ UNCHANGED <<job, src, active, disk, pend, have, ver, seen, everHad, genAge, shownAge, result>>
       ELSE LET e == Build(want) IN
            /\ active' = e
            /\ disk' = e
            /\ have' = have \cup pend
            /\ ver' = [l \in Lists |-> IF l \in pend THEN 1 ELSE ver[l]]
            /\ seen' = [l \in Lists |-> IF l \in pend THEN 1 ELSE seen[l]]
            /\ everHad' = everHad \cup pend
            /\ pend' = {}
            /\ genAge' = 0
            /\ shownAge' = 0
            /\ result' = "updated"
            /\ IF DESIGN # "forgetsSwitchedOn" /\ ~(enabled \subseteq have \cup pend)
                 THEN job' = "fetching" /\ want' = enabled /\ src' = FirstSource
                 ELSE job' = "idle" /\ want' = {} /\ src' = "none"
  /\ UNCHANGED <<proc, junk, hostile, enabled, bypass, up, stamp, page, used>>

\* The compile runs out of its time or item budget, or a pending text breaks
\* it. Pending texts are discarded and the list is held back until upstream
\* changes it; a switched-off list is still dropped from the stored texts.
CompileFails ==
  /\ job = "compiling"
  /\ pend # {}
  /\ pend' = {}
  /\ junk' = disk.junk
  /\ result' = "failed"
  /\ IF active.st = "whole" /\ StaleFor(active, enabled \cap have)
       THEN job' = "compiling" /\ want' = enabled \cap have
       ELSE job' = "idle" /\ want' = {}
  /\ UNCHANGED <<proc, active, disk, hostile, enabled, bypass, src, up, genAge, shownAge, page, used>>
  /\ UNCHANGED Generation

\* Settings > Filter lists > Reset to the lists that came with the app.
ResetToBundled ==
  /\ ~LIVE
  /\ proc = "up"
  /\ job = "idle"
  /\ active' = Bundled
  /\ disk' = Bundled
  /\ have' = Defaults
  /\ ver' = Zero
  /\ seen' = Zero
  /\ everHad' = Defaults
  /\ pend' = {}
  /\ junk' = FALSE
  /\ hostile' = "no"
  /\ stamp' = "ok"
  /\ genAge' = 2
  /\ shownAge' = 2
  /\ IF enabled = Defaults THEN UNCHANGED <<job, want, src>> ELSE BeginJob(enabled)
  /\ UNCHANGED <<proc, enabled, bypass, up, page, used, result>>

ToggleList(l) ==
  /\ enabled' = IF l \in enabled THEN enabled \ {l} ELSE enabled \cup {l}
  /\ IF DESIGN = "needsRestart" \/ job # "idle" \/ proc = "down"
       THEN UNCHANGED <<job, want, src>>
       ELSE /\ job' = IF enabled' \subseteq Avail THEN "compiling" ELSE "fetching"
            /\ want' = IF enabled' \subseteq Avail THEN enabled' ELSE enabled'
            /\ src' = IF enabled' \subseteq Avail THEN "none" ELSE FirstSource
  /\ UNCHANGED <<proc, active, disk, pend, junk, hostile, bypass, up, genAge, shownAge, page, used,
                 result>> /\ UNCHANGED Generation

ToggleBypass ==
  /\ ~LIVE
  /\ bypass' = ~bypass
  /\ UNCHANGED <<proc, active, disk, pend, junk, hostile, enabled, job, want, src, up, genAge,
                 shownAge, page, used, result>> /\ UNCHANGED Generation

Next ==
  \/ Start \/ LoadEngine \/ Die \/ DiskBreaks
  \/ \E m \in {"m1", "m2", "maglev"} : MirrorDown(m)
  \/ \E m \in {"m1", "m2"} : MirrorBack(m)
  \/ DayPasses \/ OpenPage \/ PageDone
  \/ StartUpdate \/ NotChanged \/ FetchGood \/ (\E h \in {"name", "other"} : FetchHostile(h)) \/ FetchFuture \/ FetchDown \/ FetchBad
  \/ FetchStale \/ Compiled \/ CompileFails \/ ResetToBundled
  \/ \E l \in Lists : ToggleList(l)
  \/ ToggleBypass

Spec == Init /\ [][Next]_vars

\* For the liveness check: the app's own steps happen when they can. A good
\* copy is eventually served by an address that is up, and a compile doesn't
\* fail forever.
FairSpec == Spec /\ WF_vars(LoadEngine) /\ WF_vars(Retry) /\ WF_vars(FetchDown)
                 /\ SF_vars(FetchGood) /\ SF_vars(Compiled)

\* Rules: each one is an invariant, true in every state TLC can reach.

\* A page never loads unfiltered because the engine is loading, compiling or
\* failed to update. Only the user's switches let it through.
AlwaysFiltered == page = "loading" => used \in {"bypass", "whole"}

\* Pages only ever read a complete engine.
OnlyWholeEngines == active.st \in {"none", "whole"}

\* No engine is built from a text that failed its checks.
CheckedListsOnly == ~active.junk /\ ~disk.junk

\* Only a trusted list (a uBO list from a pinned uBO source) ever yields a
\* privileged (requiresTrust) scriptlet: no engine can inject one from any other text.
NoPrivilegedScriptlet == ~active.priv /\ ~disk.priv

\* A refused or failed update never costs a good copy the phone had.
RejectKeepsLastGood == everHad \subseteq have

\* A list never goes back to an older version than one already promoted.
NoRollback == \A l \in Lists : ver[l] >= seen[l]

\* When nothing is running, the engine in use holds exactly the stored texts'
\* versions: never older rules than the phone has.
EngineMatchesTexts ==
  (proc = "up" /\ job = "idle" /\ active.st = "whole") => \A l \in active.lists : active.vers[l] = ver[l]

\* When nothing is running, a switched-off list is not in the engine.
ListOffHonoured == (proc = "up" /\ job = "idle" /\ active.st = "whole") => active.lists \subseteq enabled

\* When nothing is running, every switched-on list is in the engine, unless the
\* last update failed (then the backoff retries).
NoForgottenList ==
  (proc = "up" /\ job = "idle" /\ active.st = "whole" /\ result # "failed") => enabled \subseteq active.lists

\* Settings' "Last updated" is the age of the generation pages are using.
HonestAge == shownAge = genAge

\* A stored list date is never later than the server's clock said.
DatesBounded == stamp = "ok"

\* Liveness: if the lists stop changing, the process stays up and the first
\* upstream address stays up, the engine ends up holding exactly those lists.
\* Needs no Maglev address to be up.
Converges ==
  \A E \in SUBSET Lists :
    (<>[](enabled = E /\ proc = "up" /\ "m1" \in up)) => <>[](active.st = "whole" /\ active.lists = E)
=============================================================================
