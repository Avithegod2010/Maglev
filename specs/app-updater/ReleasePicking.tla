---------------------------- MODULE ReleasePicking ----------------------------
(* Which release the updater offers, across many releases published over
   time. UpdateLifecycle.tla follows one release from the check to the
   install; UpdateTrust.tla covers tampered and replayed metadata; this model
   covers the choice itself, so that no installed copy of Maglev is ever
   stranded: left with nothing offered while GitHub holds a release this
   phone can install, or offered one that will never install, every day.

   The maintainer publishes releases one after another. Each release is
   normal, or has up to MaxTraits of these traits (TRAITS says which ones a
   run may use):
     "pre"           a prerelease (a beta or nightly);
     "newTag"        a tag in a shape 1.1.2 doesn't read (v2.0.0.1, 2.0,
                     v2027.1.0);
     "newerAndroid"  needs a newer Android than this phone has (minSdk
                     raised);
     "codeSame"      its versionCode did not go up (1.100 and 2.0 both get
                     20000 under major*10000 + minor*100 + patch);
     "over150"       its APK is over 150 MB, the cap baked into every
                     updater up to 1.1.2;
     "refusedHere"   Android refuses it on this phone for a reason no
                     metadata shows (Play Protect, a phone maker's policy,
                     a missing native library).
   Any release can later be pulled because it is broken ("yanked").

   Two pickers read the list: the app's and the daily background job's.

   DESIGN picks which version to check:
     "proposed"     every release is read (signed feed, else the paged API
                    list), through the manifest's numbers, never the tag. A
                    release is offered only when this phone's Android and
                    versionCode allow it, it isn't pulled, and it hasn't
                    already been refused on this phone. A saved find is
                    checked again before it installs. One picker for both.
     "today"        Maglev 1.1.2: the 20 newest releases, v1.2 or v1.2.3
                    tags only, no minSdk check, newer by tag, a 150 MB cap
                    in the download, no memory of a failed install, and a
                    saved find installs without checking again.
     "latestOnly"   Maglev 0.23 to 1.0: GitHub's latest release only, plus
                    everything "today" lacks.
     "strictTags"   proposed, but only tags shaped v1.2 or v1.2.3 are read.
     "window"       proposed, but only the newest WINDOW releases are read.
     "noSdkCheck"   proposed, but the release's minSdk is not compared.
     "tagOrder"     proposed, but newer means a higher tag.
     "trustSaved"   proposed, but a saved find installs without a recheck.
     "drift"        the app's picker proposed, the job's as today.
     "cap150"       proposed, but the download keeps the 150 MB cap.
     "noMemory"     proposed, but a release Android refused here is offered
                    again at the next check.
     "rememberTransient"  proposed, but a release whose install was cancelled
                    or failed for a passing reason is never offered again.
     "feedOnly"     proposed, but with no fallback when the feed is gone.

   GUARD: the release workflow refuses releases that would strand the
   updaters already shipped (new tag shape, versionCode not up, over 150 MB,
   WINDOW releases in a row that 1.1.2 can't read) and refuses to pull the
   newest normal release. A minSdk raise is still allowed: one day it has to
   happen.

   OUTAGES: the network and the two sources (feed, API) come and go. Only
   the liveness check turns it on; the safety checks keep both up.          *)

EXTENDS Naturals, Sequences, FiniteSets

CONSTANTS
  DESIGN,       \* see above
  MaxReleases,  \* how many releases the maintainer publishes in one run
  WINDOW,       \* how many of the newest releases a windowed reader sees
  TRAITS,       \* the traits releases may have in this run
  MaxTraits,    \* how many traits one release may have at once
  GUARD,        \* TRUE: the release workflow guards described above
  OUTAGES       \* TRUE: the network and the sources can go down

AllTraits == {"pre", "newTag", "newerAndroid", "codeSame", "over150", "refusedHere"}
Sources == {"feed", "api"}

\* A release. Its version is its place in the list: release 3 is newer than
\* release 2. Version 0 is the one installed at the start.
Release == [traits : SUBSET AllTraits, code : 0..MaxReleases]

VARIABLES
  rels,            \* the releases on GitHub, oldest first
  marked,          \* releases published with GitHub's latest mark
  yanked,          \* releases the maintainer pulled
  installed,       \* the version on the phone (0 = the one it started with)
  offeredApp,      \* what the app's picker offers; 0 = nothing. Saved on disk.
  offeredJob,      \* what the background job's picker offers; 0 = nothing. Saved on disk.
  fresh,           \* nothing was published, pulled or installed since the last check
  remembered,      \* saved on disk: releases this phone won't be offered again ("can't install here")
  failedOn,        \* history: releases that failed for good on this phone after a download
  installedYanked, \* history: a pulled release was installed
  net,             \* the phone has a network
  down             \* the sources that are unreachable: a subset of {"feed", "api"}

vars == <<rels, marked, yanked, installed, offeredApp, offeredJob, fresh,
          remembered, failedOn, installedYanked, net, down>>

N == Len(rels)
Max(S) == CHOOSE x \in S : \A y \in S : x >= y
CodeOf(v) == IF v = 0 THEN 0 ELSE rels[v].code
Has(v, t) == t \in rels[v].traits

TypeOK ==
  /\ rels \in Seq(Release) /\ N <= MaxReleases
  /\ marked \subseteq 1..N /\ yanked \subseteq 1..N
  /\ installed \in 0..N
  /\ offeredApp \in 0..N /\ offeredJob \in 0..N
  /\ fresh \in BOOLEAN
  /\ remembered \subseteq 1..N /\ failedOn \subseteq 1..N
  /\ installedYanked \in BOOLEAN
  /\ net \in BOOLEAN /\ down \subseteq Sources

\* What the metadata says this phone can install: newer, a normal release,
\* not pulled, an Android this phone has, and a higher versionCode.
MetaOk ==
  {v \in 1..N : /\ v > installed
                /\ ~Has(v, "pre")
                /\ v \notin yanked
                /\ ~Has(v, "newerAndroid")
                /\ rels[v].code > CodeOf(installed)}

\* What Android will really install on this phone, whatever the updater does.
Installable == {v \in MetaOk : ~Has(v, "refusedHere")}
Best == IF Installable = {} THEN 0 ELSE Max(Installable)

\* ---- The pickers -----------------------------------------------------------

Old(rules) == rules \in {"today", "latestOnly"}

\* The download refuses anything over 150 MB.
Capped == DESIGN \in {"today", "latestOnly", "cap150"}

\* What happens when an install is tried: Android (or the updater's own
\* download cap) refuses it for good on this phone.
RefusedForGood(v) ==
  \/ Has(v, "newerAndroid")
  \/ rels[v].code <= CodeOf(installed)
  \/ Has(v, "refusedHere")
  \/ (Has(v, "over150") /\ Capped)

\* GitHub's latest release: the newest one published with the mark that isn't pulled.
Latest == IF marked \ yanked = {} THEN 0 ELSE Max(marked \ yanked)

Pick(rules) ==
  LET seen ==
        IF rules = "latestOnly" THEN (IF Latest = 0 THEN {} ELSE {Latest})
        ELSE IF rules \in {"today", "window"} THEN {v \in 1..N : v > N - WINDOW}
        ELSE 1..N
      reads(v)  == IF rules \in {"today", "latestOnly", "strictTags"} THEN ~Has(v, "newTag") ELSE TRUE
      sdkOk(v)  == IF rules \in {"today", "latestOnly", "noSdkCheck"} THEN TRUE ELSE ~Has(v, "newerAndroid")
      codeOk(v) == IF rules \in {"today", "latestOnly", "tagOrder"} THEN TRUE ELSE rels[v].code > CodeOf(installed)
      memOk(v)  == IF rules \in {"today", "latestOnly", "noMemory"} THEN TRUE ELSE v \notin remembered
      \* A pulled release is marked a prerelease (today) or yanked in the
      \* signed feed (proposed); either way the picker skips it.
      cands == {v \in seen : /\ v > installed
                             /\ ~Has(v, "pre")
                             /\ v \notin yanked
                             /\ reads(v) /\ sdkOk(v) /\ codeOk(v) /\ memOk(v)}
  IN IF cands = {} THEN 0 ELSE Max(cands)

AppRules == IF DESIGN = "drift" THEN "proposed" ELSE DESIGN
JobRules == IF DESIGN = "drift" THEN "today" ELSE DESIGN

\* Which sources a picker can read the list from.
CanRead(rules) ==
  IF rules = "feedOnly" THEN "feed" \notin down
  ELSE IF Old(rules) THEN "api" \notin down
  ELSE down # Sources            \* the feed, else the paged API list

\* A saved find is checked again before it installs.
RechecksBeforeInstall == DESIGN \notin {"today", "trustSaved", "latestOnly"}

\* Releases are remembered as "can't install here" after a failure for good.
Remembers == DESIGN \notin {"today", "latestOnly", "noMemory"}

\* ---- Actions ---------------------------------------------------------------

Init ==
  /\ rels = <<>>
  /\ marked = {} /\ yanked = {}
  /\ installed = 0
  /\ offeredApp = 0 /\ offeredJob = 0
  /\ fresh = FALSE
  /\ remembered = {} /\ failedOn = {}
  /\ installedYanked = FALSE
  /\ net = TRUE /\ down = {}

\* What the release workflow lets through when GUARD is on.
GuardAllows(t) ==
  /\ t \cap {"newTag", "codeSame", "over150"} = {}
  \* 1.1.2 reads the newest 20: never WINDOW releases in a row it can't use.
  /\ "pre" \in t => \E j \in (N - WINDOW + 2)..N : j >= 1 /\ ~Has(j, "pre") /\ j \notin yanked

\* The maintainer publishes a release. Only the latestOnly design reads the
\* latest mark, so the others don't try both values of it.
ReleasePublished ==
  /\ N < MaxReleases
  /\ \E t \in SUBSET TRAITS, m \in BOOLEAN :
       /\ Cardinality(t) <= MaxTraits
       /\ GUARD => GuardAllows(t)
       /\ m => ("pre" \notin t /\ DESIGN = "latestOnly")
       /\ LET prev == IF N = 0 THEN 0 ELSE rels[N].code
          IN rels' = Append(rels, [traits |-> t, code |-> IF "codeSame" \in t THEN prev ELSE prev + 1])
       /\ marked' = IF m THEN marked \cup {N + 1} ELSE marked
  /\ fresh' = FALSE
  /\ UNCHANGED <<yanked, installed, offeredApp, offeredJob, remembered, failedOn, installedYanked, net, down>>

\* The maintainer pulls a broken release. With GUARD, the "pull a release"
\* run refuses to pull the newest normal release until a newer one is out.
ReleasePulled ==
  /\ \E v \in (1..N) \ yanked :
       /\ GUARD => \E w \in (v + 1)..N : ~Has(w, "pre") /\ w \notin yanked
       /\ yanked' = yanked \cup {v}
  /\ fresh' = FALSE
  /\ UNCHANGED <<rels, marked, installed, offeredApp, offeredJob, remembered, failedOn, installedYanked, net, down>>

\* The app and the background job each check, on the same list. When a
\* picker can't reach any source it reads, the check fails and what was saved
\* stays as it was.
MaglevChecks ==
  /\ net
  /\ IF CanRead(AppRules) /\ CanRead(JobRules)
       THEN /\ offeredApp' = Pick(AppRules)
            /\ offeredJob' = Pick(JobRules)
            /\ fresh' = TRUE
       ELSE UNCHANGED <<offeredApp, offeredJob, fresh>>
  /\ UNCHANGED <<rels, marked, yanked, installed, remembered, failedOn, installedYanked, net, down>>

\* You install what one of the pickers offered (the card, or the job's
\* notification). The download and Android decide what happens next.
YouInstall ==
  /\ \E o \in {offeredApp, offeredJob} \ {0} :
       /\ RechecksBeforeInstall => (fresh /\ o \notin yanked)
       /\ IF RefusedForGood(o)
            THEN \* refused for good: the next check must not offer it again
                 /\ failedOn' = failedOn \cup {o}
                 /\ remembered' = IF Remembers THEN remembered \cup {o} ELSE remembered
                 /\ UNCHANGED <<installed, installedYanked>>
            ELSE \E works \in BOOLEAN :
                   IF works
                     THEN /\ installed' = o
                          /\ installedYanked' = (installedYanked \/ o \in yanked)
                          /\ UNCHANGED <<failedOn, remembered>>
                     ELSE \* you cancelled, or storage ran out: worth another try
                          /\ remembered' = IF DESIGN = "rememberTransient" THEN remembered \cup {o} ELSE remembered
                          /\ UNCHANGED <<installed, installedYanked, failedOn>>
  /\ offeredApp' = 0 /\ offeredJob' = 0
  /\ fresh' = FALSE
  /\ UNCHANGED <<rels, marked, yanked, net, down>>

\* The phone loses or finds its network. A source goes away and, at worst,
\* never comes back: the feed file deleted, GitHub's API blocked.
NetworkChanges ==
  /\ OUTAGES
  /\ net' = ~net
  /\ UNCHANGED <<rels, marked, yanked, installed, offeredApp, offeredJob, fresh, remembered, failedOn, installedYanked, down>>

SourcesChange ==
  /\ OUTAGES
  /\ \E s \in Sources \ down : down' = down \cup {s}
  /\ UNCHANGED <<rels, marked, yanked, installed, offeredApp, offeredJob, fresh, remembered, failedOn, installedYanked, net>>

Next == ReleasePublished \/ ReleasePulled \/ MaglevChecks \/ YouInstall \/ NetworkChanges \/ SourcesChange

Spec == Init /\ [][Next]_vars

\* Fairness for the daily background job only: when a check can happen, it
\* eventually does. Nothing makes you open Maglev, tap anything, or publish.
CheckerFairSpec == Spec /\ WF_vars(MaglevChecks)

\* ---- Rules -----------------------------------------------------------------

\* The app and the background job offer the same release.
PickersAgree == fresh => offeredApp = offeredJob

\* When GitHub holds a release this phone can install, a check offers one at
\* least as new as the newest of them.
NeverStranded ==
  (fresh /\ Best # 0) => (offeredApp >= Best /\ offeredJob >= Best)

\* A check never offers a release the metadata already says Android would
\* refuse: one that needs a newer Android, or whose versionCode isn't higher.
NeverOfferUninstallable ==
  fresh => \A o \in {offeredApp, offeredJob} \ {0} : o \in MetaOk

\* A release that failed for good on this phone is not offered again, so it
\* is not downloaded again every day.
NoDailyLoop == fresh => ({offeredApp, offeredJob} \cap failedOn = {})

\* Nothing older than the installed version is ever offered.
NeverDowngrade == \A o \in {offeredApp, offeredJob} \ {0} : o > installed

\* A check never offers a pulled release.
YankedNeverOffered == fresh => ({offeredApp, offeredJob} \cap yanked = {})

\* A pulled release never installs, even from a find saved before it was pulled.
NeverInstallYanked == ~installedYanked

\* Liveness: whenever a release this phone can install is out, the network is
\* up and some source is reachable, a check eventually offers it (or a newer
\* one). Only the background job's daily check is assumed to keep running.
EventuallyOffered ==
  []<>(\/ Best = 0
       \/ ~net
       \/ down = Sources
       \/ (fresh /\ offeredApp >= Best /\ offeredJob >= Best))
=============================================================================
