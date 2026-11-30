---------------------------- MODULE ReleasePicking ----------------------------
(* Which release the updater offers, across many releases published over
   time. AppUpdater.tla covers one newer version and what happens to its file;
   this model covers the choice itself, so that no installed copy of Maglev is
   ever stranded: left with nothing offered while GitHub holds a release this
   phone can install, or offered one that Android will refuse, every day.

   The maintainer publishes releases one after another. Each one may:
     - have a tag in the shape 1.1 to 1.1.2 apps read ("plain", v1.2 or
       v1.2.3), or in a shape they don't ("future": v2.0.0.1, 2.0, v2027.1.0);
     - be a prerelease (a beta or nightly) instead of a normal release;
     - need a newer Android than this phone has (minSdk raised);
     - have a versionCode that did not go up (a scheme change: 1.100 and 2.0
       both get 20000 under major*10000 + minor*100 + patch);
     - later be pulled because it is broken ("yanked").
   Two pickers read the list: the app's (check.ts) and the daily background
   job's Kotlin copy (ReleasePicker.kt).

   DESIGN picks which version to check:
     "proposed"    every release is read (paged, or from a manifest), any tag
                   shape is read through the manifest's numbers, and a release
                   is offered only when this phone's Android and versionCode
                   allow it and it isn't yanked. A saved find is checked again
                   before it installs. Both pickers run the same rules.
     "today"       Maglev 1.1.2: the 20 newest releases, tags v1.2 or v1.2.3
                   only, no minSdk check, compared by tag not versionCode, and a
                   saved find installs without checking again.
     "strictTags"  as proposed, but only tags shaped v1.2 or v1.2.3 are read,
                   as the 1.1.2 parser does.
     "window"      as proposed, but only the newest WINDOW releases are read.
     "noSdkCheck"  as proposed, but the release's minSdk is not compared.
     "tagOrder"    as proposed, but newer means a higher tag, not a higher
                   versionCode.
     "trustSaved"  as proposed, but a find saved before a release was pulled
                   installs without checking again.
     "drift"       the app's picker as proposed, the background job's as today.
     "latestOnly"  Maglev 0.23 to 1.0: only GitHub's latest release is read.  *)

EXTENDS Naturals, Sequences, FiniteSets

CONSTANTS
  DESIGN,        \* see above
  MaxReleases,   \* how many releases the maintainer publishes in one run
  WINDOW         \* how many of the newest releases a windowed reader sees

Fmts == {"plain", "future"}
Kinds == {"stable", "pre"}
\* "low": this phone's Android is new enough. "high": the release needs a newer one.
Sdks == {"low", "high"}

\* A release. Its version is its place in the list: release 3 is newer than
\* release 2. Version 0 is the one installed at the start.
Release == [fmt : Fmts, kind : Kinds, sdk : Sdks, code : 0..MaxReleases]

VARIABLES
  rels,            \* the releases on GitHub, oldest first
  marked,          \* releases published with GitHub's latest mark
  yanked,          \* releases the maintainer pulled
  installed,       \* the version on the phone (0 = the one it started with)
  offeredApp,      \* what the app's picker offers; 0 = nothing. Saved on disk.
  offeredJob,      \* what the background job's picker offers; 0 = nothing. Saved on disk.
  fresh,           \* no release was published or pulled since the last check
  installedYanked  \* history: a pulled release was installed

vars == <<rels, marked, yanked, installed, offeredApp, offeredJob, fresh, installedYanked>>

N == Len(rels)
Max(S) == CHOOSE x \in S : \A y \in S : x >= y
CodeOf(v) == IF v = 0 THEN 0 ELSE rels[v].code

TypeOK ==
  /\ rels \in Seq(Release) /\ N <= MaxReleases
  /\ marked \subseteq 1..N /\ yanked \subseteq 1..N
  /\ installed \in 0..N
  /\ offeredApp \in 0..N /\ offeredJob \in 0..N
  /\ fresh \in BOOLEAN /\ installedYanked \in BOOLEAN

\* What Android will install over the installed version on this phone, and what
\* the maintainer wants installed: newer, a normal release, not pulled, an
\* Android this phone has, and a higher versionCode (Android refuses anything else).
Installable ==
  {v \in 1..N : /\ v > installed
                /\ rels[v].kind = "stable"
                /\ v \notin yanked
                /\ rels[v].sdk = "low"
                /\ rels[v].code > CodeOf(installed)}

\* ---- The pickers -----------------------------------------------------------

\* GitHub's latest release: the newest one published with the mark that isn't pulled.
Latest == IF marked \ yanked = {} THEN 0 ELSE Max(marked \ yanked)

\* A picker's rules. "today" is 1.1.2's picker; everything else is the proposed
\* picker with one part changed by DESIGN.
Pick(rules) ==
  LET today     == rules = "today"
      latestOnly == rules = "latestOnly"
      seen ==
        IF latestOnly THEN (IF Latest = 0 THEN {} ELSE {Latest})
        ELSE IF today \/ rules = "window" THEN {v \in 1..N : v > N - WINDOW}
        ELSE 1..N
      reads(v)   == IF today \/ latestOnly \/ rules = "strictTags" THEN rels[v].fmt = "plain" ELSE TRUE
      sdkOk(v)   == IF today \/ latestOnly \/ rules = "noSdkCheck" THEN TRUE ELSE rels[v].sdk = "low"
      codeOk(v)  == IF today \/ latestOnly \/ rules = "tagOrder" THEN TRUE ELSE rels[v].code > CodeOf(installed)
      \* A pulled release is marked a prerelease (today) or yanked in the manifest
      \* (proposed); either way the picker skips it.
      cands == {v \in seen : /\ v > installed
                             /\ rels[v].kind = "stable"
                             /\ v \notin yanked
                             /\ reads(v) /\ sdkOk(v) /\ codeOk(v)}
  IN IF cands = {} THEN 0 ELSE Max(cands)

AppRules == IF DESIGN = "drift" THEN "proposed" ELSE DESIGN
JobRules == IF DESIGN = "drift" THEN "today" ELSE DESIGN

\* A saved find is checked against GitHub again before it installs.
RechecksBeforeInstall == DESIGN \notin {"today", "trustSaved", "latestOnly"}

\* ---- Actions ---------------------------------------------------------------

Init ==
  /\ rels = <<>>
  /\ marked = {} /\ yanked = {}
  /\ installed = 0
  /\ offeredApp = 0 /\ offeredJob = 0
  /\ fresh = FALSE
  /\ installedYanked = FALSE

\* The maintainer publishes a release. Only the latestOnly design reads the
\* latest mark, so the others don't try both values of it.
ReleasePublished ==
  /\ N < MaxReleases
  /\ \E f \in Fmts, k \in Kinds, s \in Sdks, up \in BOOLEAN, m \in BOOLEAN :
       /\ m => (k = "stable" /\ DESIGN = "latestOnly")
       /\ LET prev == IF N = 0 THEN 0 ELSE rels[N].code
          IN rels' = Append(rels, [fmt |-> f, kind |-> k, sdk |-> s, code |-> IF up THEN prev + 1 ELSE prev])
       /\ marked' = IF m THEN marked \cup {N + 1} ELSE marked
  /\ fresh' = FALSE
  /\ UNCHANGED <<yanked, installed, offeredApp, offeredJob, installedYanked>>

\* The maintainer pulls a broken release.
ReleasePulled ==
  /\ \E v \in (1..N) \ yanked : yanked' = yanked \cup {v}
  /\ fresh' = FALSE
  /\ UNCHANGED <<rels, marked, installed, offeredApp, offeredJob, installedYanked>>

\* The app and the background job each check. Both run on the same list.
MaglevChecks ==
  /\ offeredApp' = Pick(AppRules)
  /\ offeredJob' = Pick(JobRules)
  /\ fresh' = TRUE
  /\ UNCHANGED <<rels, marked, yanked, installed, installedYanked>>

\* You install what one of the pickers offered (the card, or the job's
\* notification). Android installs it only when its minSdk and versionCode
\* allow; otherwise nothing changes and the next check offers it again.
YouInstall ==
  /\ \E o \in {offeredApp, offeredJob} \ {0} :
       /\ RechecksBeforeInstall => (fresh /\ o \notin yanked)
       /\ rels[o].sdk = "low" /\ rels[o].code > CodeOf(installed)
       /\ installed' = o
       /\ installedYanked' = (installedYanked \/ o \in yanked)
  /\ offeredApp' = 0 /\ offeredJob' = 0
  /\ fresh' = FALSE
  /\ UNCHANGED <<rels, marked, yanked>>

Next == ReleasePublished \/ ReleasePulled \/ MaglevChecks \/ YouInstall

Spec == Init /\ [][Next]_vars

\* ---- Rules -----------------------------------------------------------------

\* The app and the background job offer the same release.
PickersAgree == fresh => offeredApp = offeredJob

\* When GitHub holds a release this phone can install, a check offers one.
NeverStranded ==
  (fresh /\ Installable # {}) => (offeredApp \in Installable /\ offeredJob \in Installable)

\* A check never offers a release Android would refuse (too new an Android, a
\* versionCode that isn't higher). Offering one means a full download every day
\* that never installs.
NeverOfferUninstallable ==
  fresh => \A o \in {offeredApp, offeredJob} \ {0} : o \in Installable

\* Nothing older than the installed version is ever offered.
NeverDowngrade == \A o \in {offeredApp, offeredJob} \ {0} : o > installed

\* A check never offers a pulled release.
YankedNeverOffered == fresh => ({offeredApp, offeredJob} \cap yanked = {})

\* A pulled release never installs, even from a find saved before it was pulled.
NeverInstallYanked == ~installedYanked
=============================================================================
