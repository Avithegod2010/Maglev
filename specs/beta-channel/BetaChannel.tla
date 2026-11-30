----------------------------- MODULE BetaChannel -----------------------------
(* Maglev Beta: nightly builds of dev and release candidates, installed next to
   the normal app as a separate app (com.maglev.beta), and published on ONE
   rolling prerelease on Kaos599/Maglev with the tag `beta`.

   Two sides move here:
   - the beta workflow (.github/workflows/beta.yml), which builds a nightly or a
     release candidate (RC) and replaces the files on the one `beta` release,
     one file at a time, because GitHub has no atomic "swap these files";
   - a phone, with the normal Maglev and maybe Maglev Beta, whose beta updater
     reads only the signed feed (feed.json) on the `beta` release.

   Why it needs a model: apps 1.1 to 1.1.2 look at only the 20 newest releases,
   so betas get one place there for good; a nightly must never push a release
   candidate off the one release while it is still the candidate; a tester must
   always be able to install the next build (Android refuses a lower
   versionCode), and must always be able to walk away from the beta. *)

EXTENDS Naturals, FiniteSets

CONSTANTS
  DESIGN,     \* which design to check: "shipped" (BetaChannel.cfg) or a rejected one, see the README
  MaxBuilds,  \* how many beta builds the workflow may make in one behaviour; the .cfg sets it, e.g. 3
  Versions    \* stable versions, as small numbers in release order, e.g. {1, 2, 3}; 1 is out at the start

None == [code |-> 0, ring |-> "none", ver |-> 0]

\* Time-based codes, as scripts/beta/plan.js makes them: day * PerDay + the build's number that day,
\* where the number comes from the feed (one more than the feed's if the feed is from today, else 0).
\* Two days are enough: a run that can't read the feed starts its count again at 0.
PerDay == MaxBuilds + 1
LastDay == 2

\* Stable versionCodes, far above anything a beta build can reach in this model. Only the
\* rejected same-app-id design ever compares them with beta codes.
StableCode(v) == v * 100

Max(S) == CHOOSE x \in S : \A y \in S : y <= x

VARIABLES
  \* GitHub (Kaos599/Maglev)
  stableTags,   \* stable version tags published so far (v<version>)
  betaReleases, \* ids of the releases that carry beta builds; each costs one place in 1.1 to 1.1.2's window
  files,        \* versionCodes whose APK is attached to the beta release right now
  feed,         \* what feed.json on the beta release names: a build record, or None while it is being replaced
  \* The beta workflow (one run at a time: the workflow's concurrency group)
  built,        \* how many builds the workflow has made; time moves forward with each one
  ringCount,    \* builds per ring, [nightly |-> n, rc |-> m]; only the rejected per-ring code design reads it
  pending,      \* the build this run is publishing, or None when no run is publishing
  stopped,      \* a run that stopped part way (a failed step), which the owner may run again; or None
  day,          \* the UTC day, 1 or 2
  step,         \* where the run is: "idle", "built", "apk", "nofeed", "feed"
  \* A phone
  stableApp,    \* what is installed as com.maglev: [code, kind], kind "stable" or "beta"
  betaApp,      \* the versionCode of Maglev Beta (com.maglev.beta), 0 when not installed
  inBeta,       \* TRUE while you take part in the beta
  ring,         \* the beta app's ring setting: "nightly" (every build) or "rc" (release candidates only)
  offered,      \* the build the beta updater offers right now, or None
  \* History, so rules can talk about what happened
  rcDisplaced,  \* a nightly replaced a release candidate that was still the candidate, without the owner asking
  codesGrew,    \* every build put on the feed had a higher versionCode than every build before it
  maxCode       \* the highest versionCode ever put on the feed

vars == <<stableTags, betaReleases, files, feed, built, ringCount, pending, stopped, day, step,
          stableApp, betaApp, inBeta, ring, offered, rcDisplaced, codesGrew, maxCode>>

Codes == 0..(StableCode(Max(Versions)) + MaxBuilds)
Build == [code : Codes, ring : {"nightly", "rc", "none"}, ver : {0} \cup Versions]
Run == [code : Codes, ring : {"nightly", "rc"}, ver : {0} \cup Versions, displacesRc : BOOLEAN]

\* Every variable holds the kind of value the comments above promise.
TypeOK ==
  /\ stableTags \subseteq Versions
  /\ betaReleases \subseteq 0..MaxBuilds
  /\ files \subseteq Codes
  /\ feed \in Build
  /\ built \in 0..MaxBuilds
  /\ ringCount \in [{"nightly", "rc"} -> 0..MaxBuilds]
  /\ pending \in {None} \cup Run
  /\ stopped \in {None} \cup Run
  /\ day \in 1..LastDay
  /\ step \in {"idle", "built", "apk", "nofeed", "feed"}
  /\ stableApp \in [code : Codes, kind : {"stable", "beta"}]
  /\ betaApp \in Codes
  /\ inBeta \in BOOLEAN
  /\ ring \in {"nightly", "rc"}
  /\ offered \in Build
  /\ rcDisplaced \in BOOLEAN
  /\ codesGrew \in BOOLEAN
  /\ maxCode \in Codes

Init ==
  /\ stableTags = {1}
  /\ betaReleases = {}
  /\ files = {}
  /\ feed = None
  /\ built = 0
  /\ ringCount = [r \in {"nightly", "rc"} |-> 0]
  /\ pending = None
  /\ stopped = None
  /\ day = 1
  /\ step = "idle"
  /\ stableApp = [code |-> StableCode(1), kind |-> "stable"]
  /\ betaApp = 0
  /\ inBeta = FALSE
  /\ ring = "nightly"
  /\ offered = None
  /\ rcDisplaced = FALSE
  /\ codesGrew = TRUE
  /\ maxCode = 0

-----------------------------------------------------------------------------
(* The workflow. *)

\* An RC is "up" while the feed names it and its stable tag doesn't exist yet.
RcUpIn(f) == f.ring = "rc" /\ f.ver \notin stableTags
RcUp == RcUpIn(feed)

\* What a run reads as the feed. shipped: the feed as it is, or the run fails. feedReadFailsOpen
\* (rejected): a failed read (a network error, or no feed.json left by a run that stopped after
\* deleting it) also counts as "no feed yet".
SeenFeeds == IF DESIGN = "feedReadFailsOpen" THEN {feed, None} ELSE {feed}

\* shipped: a release that has files but no feed.json is left by a run that stopped part way. A new run
\* then fails instead of guessing; the owner re-runs the stopped one.
MayStart == DESIGN = "feedReadFailsOpen" \/ ~(feed = None /\ files # {})

\* The versionCode a new build gets.
\*  shipped: time based. Every build gets a higher code than every build before it, whatever its ring.
\*  perRingCodes: a run counter per ring, as two workflows' run numbers would be.
\*  sameAppId: the build must sit above the newest stable code, because it installs over the normal app.
NewCode(r, seen) ==
  CASE DESIGN = "perRingCodes" -> ringCount[r] + 1
    [] DESIGN = "sameAppId"    -> StableCode(Max(stableTags)) + built + 1
    [] OTHER                   -> day * PerDay + (IF seen # None /\ seen.code \div PerDay = day
                                                  THEN (seen.code % PerDay) + 1 ELSE 0)

\* The workflow reads the feed first and refuses a code that isn't higher than the one on it.
\* The rejected per-ring design has no such check, since it trusts the counters.
CodeAccepted(c, seen) == DESIGN = "perRingCodes" \/ seen = None \/ c > seen.code

StartBuild(r, v, forced, seen) ==
  /\ step = "idle"
  /\ MayStart
  /\ built < MaxBuilds
  /\ LET c == NewCode(r, seen) IN
       /\ CodeAccepted(c, seen)
       /\ pending' = [code |-> c, ring |-> r, ver |-> v,
                      displacesRc |-> (r = "nightly" /\ RcUp /\ ~forced)]
  /\ built' = built + 1
  /\ ringCount' = [ringCount EXCEPT ![r] = @ + 1]
  /\ step' = "built"
  /\ UNCHANGED <<stableTags, betaReleases, files, feed, stopped, day, stableApp, betaApp, inBeta, ring, offered,
                 rcDisplaced, codesGrew, maxCode>>

\* The nightly run (schedule, or after CI on dev). While an RC is up it builds nothing,
\* unless the owner runs it by hand with replace_rc (forced), which withdraws the RC.
\* The rejected noRcPause design doesn't look.
NightlyRuns(forced, seen) ==
  /\ ~(RcUpIn(seen) /\ ~forced /\ DESIGN # "noRcPause")
  /\ StartBuild("nightly", 0, forced, seen)

\* The owner starts a release candidate for a version that has no stable tag yet. A newer RC may replace an older one.
RcRuns(v, seen) ==
  /\ v \notin stableTags
  /\ v > Max(stableTags)
  /\ StartBuild("rc", v, FALSE, seen)

\* The order the run touches the release in. shipped: APK first, then the feed, then the old files.
\* feedFirst (rejected): the feed first, then the APK.
Order == IF DESIGN = "feedFirst" THEN <<"built", "nofeed", "feed", "apk">>
         ELSE <<"built", "apk", "nofeed", "feed">>

NextStep(s) == IF s = Order[4] THEN "done"
               ELSE CASE s = Order[1] -> Order[2] [] s = Order[2] -> Order[3] [] OTHER -> Order[4]

\* Upload the new APK. In the shipped design the beta release is created once and edited from then on;
\* the rejected releasePerBuild design makes a new release for every build.
UploadApk ==
  /\ step # "idle" /\ NextStep(step) = "apk"
  /\ files' = files \cup {pending.code}
  /\ betaReleases' = IF DESIGN = "releasePerBuild" THEN betaReleases \cup {built} ELSE {1}
  /\ step' = "apk"
  /\ UNCHANGED <<stableTags, feed, built, ringCount, pending, stopped, day, stableApp, betaApp, inBeta, ring, offered,
                 rcDisplaced, codesGrew, maxCode>>

\* `gh release upload --clobber` deletes the old feed.json before the new one is there.
RemoveFeed ==
  /\ step # "idle" /\ NextStep(step) = "nofeed"
  /\ feed' = None
  /\ step' = "nofeed"
  /\ UNCHANGED <<stableTags, betaReleases, files, built, ringCount, pending, stopped, day, stableApp, betaApp, inBeta, ring,
                 offered, rcDisplaced, codesGrew, maxCode>>

UploadFeed ==
  /\ step # "idle" /\ NextStep(step) = "feed"
  /\ feed' = [code |-> pending.code, ring |-> pending.ring, ver |-> pending.ver]
  /\ rcDisplaced' = (rcDisplaced \/ pending.displacesRc)
  /\ codesGrew' = (codesGrew /\ pending.code > maxCode)
  /\ maxCode' = IF pending.code > maxCode THEN pending.code ELSE maxCode
  /\ step' = "feed"
  /\ UNCHANGED <<stableTags, betaReleases, files, built, ringCount, pending, stopped, day, stableApp, betaApp, inBeta, ring,
                 offered>>

\* Last: delete the previous build's files, set the title and notes. The run is over.
DeleteOldFiles ==
  /\ step # "idle" /\ NextStep(step) = "done"
  /\ files' = {pending.code}
  /\ pending' = None
  /\ step' = "idle"
  /\ UNCHANGED <<stableTags, betaReleases, feed, built, ringCount, stopped, day, stableApp, betaApp, inBeta, ring, offered,
                 rcDisplaced, codesGrew, maxCode>>

\* A step of the run fails (GitHub's API, the network, a runner that dies). Whatever it already did
\* to the release stays as it is: after RemoveFeed, the release has files and no feed.json.
RunStops ==
  /\ step \in {"built", "apk", "nofeed", "feed"}
  /\ stopped' = pending
  /\ pending' = None
  /\ step' = "idle"
  /\ UNCHANGED <<stableTags, betaReleases, files, feed, built, ringCount, day, stableApp, betaApp, inBeta, ring,
                 offered, rcDisplaced, codesGrew, maxCode>>

\* The owner re-runs the stopped run's failed jobs. Its publish job checks the release again first: the
\* planned code must still be above the feed's; with no feed.json, only when this run's own APKs are
\* already on the release (it is the run that deleted it) or the release has no files at all.
RerunStopped(seen) ==
  /\ step = "idle"
  /\ stopped # None
  /\ IF seen = None THEN MayStart \/ stopped.code \in files ELSE stopped.code > seen.code
  /\ pending' = stopped
  /\ stopped' = None
  /\ step' = "built"
  /\ UNCHANGED <<stableTags, betaReleases, files, feed, built, ringCount, day, stableApp, betaApp, inBeta, ring,
                 offered, rcDisplaced, codesGrew, maxCode>>

\* The next UTC day starts.
NewDay ==
  /\ day < LastDay
  /\ day' = day + 1
  /\ UNCHANGED <<stableTags, betaReleases, files, feed, built, ringCount, pending, stopped, step, stableApp, betaApp,
                 inBeta, ring, offered, rcDisplaced, codesGrew, maxCode>>

\* The owner publishes the next stable release (tag v<version>). That ends an RC's pause.
OwnerTagsStable(v) ==
  /\ v \notin stableTags
  /\ v > Max(stableTags)
  /\ stableTags' = stableTags \cup {v}
  /\ UNCHANGED <<betaReleases, files, feed, built, ringCount, pending, stopped, day, step, stableApp, betaApp, inBeta, ring,
                 offered, rcDisplaced, codesGrew, maxCode>>

-----------------------------------------------------------------------------
(* The phone. *)

\* The versionCode the beta updater compares with: Maglev Beta's own, or in the rejected
\* same-app-id design, the normal app's.
Current == IF DESIGN = "sameAppId" THEN stableApp.code ELSE betaApp

YouJoinBeta ==
  /\ ~inBeta
  /\ inBeta' = TRUE
  /\ UNCHANGED <<stableTags, betaReleases, files, feed, built, ringCount, pending, stopped, day, step, stableApp, betaApp, ring,
                 offered, rcDisplaced, codesGrew, maxCode>>

\* The beta updater reads feed.json. A missing feed means "try again later".
\* With the ring set to "rc" it ignores a nightly.
BetaChecks ==
  /\ inBeta
  /\ feed # None
  /\ offered' = IF (ring = "nightly" \/ feed.ring = "rc") /\ feed.code > Current THEN feed ELSE None
  /\ UNCHANGED <<stableTags, betaReleases, files, feed, built, ringCount, pending, stopped, day, step, stableApp, betaApp, inBeta,
                 ring, rcDisplaced, codesGrew, maxCode>>

\* You tap Install. The download works only if the APK the offer names is on the release.
YouInstallBeta ==
  /\ inBeta
  /\ offered # None
  /\ IF offered.code \in files
     THEN IF DESIGN = "sameAppId"
          THEN /\ stableApp' = [code |-> offered.code, kind |-> "beta"]
               /\ UNCHANGED betaApp
          ELSE /\ betaApp' = offered.code
               /\ UNCHANGED stableApp
     ELSE UNCHANGED <<stableApp, betaApp>>
  /\ offered' = None
  /\ UNCHANGED <<stableTags, betaReleases, files, feed, built, ringCount, pending, stopped, day, step, inBeta, ring, rcDisplaced,
                 codesGrew, maxCode>>

\* Settings > Developer: "Get every nightly" or "Release candidates only".
\* The shipped design drops a saved offer on a change; ringSwitchKeepsOffer (rejected) keeps it.
YouSwitchRing ==
  /\ inBeta
  /\ ring' = IF ring = "nightly" THEN "rc" ELSE "nightly"
  /\ offered' = IF DESIGN = "ringSwitchKeepsOffer" THEN offered ELSE None
  /\ UNCHANGED <<stableTags, betaReleases, files, feed, built, ringCount, pending, stopped, day, step, stableApp, betaApp, inBeta,
                 rcDisplaced, codesGrew, maxCode>>

\* You stop testing. With a separate app that is "uninstall Maglev Beta". With the same app id
\* it is "turn the beta switch off", and the installed build stays.
YouLeaveBeta ==
  /\ inBeta
  /\ inBeta' = FALSE
  /\ offered' = None
  /\ betaApp' = IF DESIGN = "sameAppId" THEN betaApp ELSE 0
  /\ UNCHANGED <<stableTags, betaReleases, files, feed, built, ringCount, pending, stopped, day, step, stableApp, ring,
                 rcDisplaced, codesGrew, maxCode>>

\* The normal app's updater installs the newest stable release. It never offers a prerelease,
\* and Android never installs a lower code than the one installed. With the same app id there is
\* one updater for both, so installing a stable build replaces whatever beta it had offered.
StableUpdates ==
  /\ StableCode(Max(stableTags)) > stableApp.code
  /\ stableApp' = [code |-> StableCode(Max(stableTags)), kind |-> "stable"]
  /\ offered' = IF DESIGN = "sameAppId" THEN None ELSE offered
  /\ UNCHANGED <<stableTags, betaReleases, files, feed, built, ringCount, pending, stopped, day, step, betaApp, inBeta, ring,
                 rcDisplaced, codesGrew, maxCode>>

Next ==
  \/ \E forced \in BOOLEAN, seen \in SeenFeeds : NightlyRuns(forced, seen)
  \/ \E v \in Versions : (\E seen \in SeenFeeds : RcRuns(v, seen)) \/ OwnerTagsStable(v)
  \/ UploadApk \/ RemoveFeed \/ UploadFeed \/ DeleteOldFiles
  \/ RunStops \/ (\E seen \in SeenFeeds : RerunStopped(seen)) \/ NewDay
  \/ YouJoinBeta \/ BetaChecks \/ YouInstallBeta \/ YouSwitchRing \/ YouLeaveBeta
  \/ StableUpdates

Spec == Init /\ [][Next]_vars

-----------------------------------------------------------------------------
(* Rules: each one is an invariant, true in every state TLC can reach. *)

\* Betas take exactly one release on Kaos599/Maglev, for good, so 1.1 to 1.1.2 keep 19 of their 20 places.
OneBetaSlot == Cardinality(betaReleases) <= 1

\* Whenever the feed names a build, that build's APK is on the release. A check mid-publish
\* sees the old feed or no feed, never a feed pointing at a missing file.
FeedNamesAFile == feed # None => feed.code \in files

\* A nightly never replaces a release candidate that is still the candidate, unless the owner withdraws it.
NightlyNeverReplacesLiveRc == ~rcDisplaced

\* Every build on the feed has a higher versionCode than every build before it, whatever its ring,
\* so a tester can always install the next one.
CodesAlwaysGrow == codesGrew

\* The beta updater offers only something newer than what is installed.
NeverDowngrade == offered # None => offered.code > Current

\* With "Release candidates only", the beta updater offers only release candidates.
RingRespected == offered # None /\ ring = "rc" => offered.ring = "rc"

\* When you stop testing, the normal app is running a stable build: leaving the beta costs nothing.
LeavingBetaIsFree == ~inBeta => stableApp.kind = "stable"
=============================================================================
