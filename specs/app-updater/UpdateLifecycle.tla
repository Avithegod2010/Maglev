---------------------------- MODULE UpdateLifecycle ----------------------------
(* One release, from the check to the install and after, in the proposed
   design, which the stepping stone's code builds. AppUpdater.tla is the same journey as Maglev 1.1.2 ships it, with
   the screens; this model drops the screens and adds what the proposal
   changes: the free-space check, resuming a download, the checks before an
   install, every PackageInstaller outcome, pulled releases reaching saved
   finds, and the "can't install here" memory.

   The app's own check (only while Maglev is open) and the daily background
   job (any time) both run. Either may start the download; both go through
   one native download, so a second caller joins the first.

   DESIGN picks which version to check:
     "proposed"           as described.
     "trustSaved"         a file downloaded before the release was pulled
                          still installs: no recheck, and a check that sees
                          the pull leaves the file and the open confirm
                          screen alone.
     "twoWriters"         the background job downloads without the shared lock.
     "noMemory"           a release Android refused on this phone is found
                          and downloaded again by the next check.
     "rememberTransient"  a cancelled or failed-for-now install is
                          remembered as "can't install here" too.
     "noJob"              no background job: only the app checks, when you
                          open it (Maglev 1.1.1).
     "noResume"           a dropped download starts again from zero.
     "blockedForGood"     FAILURE_BLOCKED is treated as a refusal for good.
     "retryForever"       automatic installs keep retrying after
                          FAILURE_BLOCKED, with no limit.
     "flagOnlySkips"      a check that sees the pull only through GitHub's
                          prerelease flag (no signed list names it yet)
                          skips the release but leaves the file and the
                          open confirm screen alone. The recheck before an
                          install still refuses it.

   rel = "pulled" stands for both ways a check learns of a pull: GitHub's
   prerelease flag, set at once, and the signed pulled list of a later
   release. The flag comes first and may be all a phone sees for a while,
   so the model gives the check nothing more than the flag.               *)

EXTENDS Naturals, FiniteSets

CONSTANTS
  DESIGN,  \* see above
  Chunks,     \* how many pieces the download takes
  RetryLimit  \* automatic installs stop after this many FAILURE_BLOCKED answers

VARIABLES
  rel,         \* the newer release on GitHub: "none", "live" or "pulled"
  takesHere,   \* Android installs it on this phone. FALSE: refused for a reason no metadata shows. Never changes.
  mode,        \* "When an update is found": "ask", "download" or "auto". Never changes here.
  net,         \* "unmetered", "metered" or "offline"
  space,       \* enough free space for the manifest's size plus a margin
  app,         \* "open" or "closed"
  found,       \* saved on disk: a check found the release (the app's card or the job's record)
  avoid,       \* saved on disk: "can't install here"
  got,         \* pieces on disk, 0..Chunks; Chunks is the whole file
  bad,         \* the file on disk changed after its checks
  dl,          \* who is writing the file right now: a subset of {"app", "job"}; in memory
  tapped,      \* the running download was started by a tap (mobile data allowed)
  asking,      \* Android's confirm screen is open with this release's session
  installed,   \* the release is installed
  pullSeen,    \* a check (or the recheck before an install) saw the release pulled
  blocks,      \* saved on disk: FAILURE_BLOCKED answers for this release, up to RetryLimit
  \* history
  meteredAuto, overRetry, installedYanked, failedHere, loop

vars == <<rel, takesHere, mode, net, space, app, found, avoid, got, bad, dl, tapped, asking,
          installed, pullSeen, blocks, meteredAuto, overRetry, installedYanked, failedHere, loop>>

Rigid == <<takesHere, mode>>
History == <<meteredAuto, overRetry, installedYanked, failedHere, loop, blocks>>

TypeOK ==
  /\ rel \in {"none", "live", "pulled"}
  /\ takesHere \in BOOLEAN /\ mode \in {"ask", "download", "auto"}
  /\ net \in {"unmetered", "metered", "offline"}
  /\ space \in BOOLEAN /\ app \in {"open", "closed"}
  /\ found \in BOOLEAN /\ avoid \in BOOLEAN
  /\ got \in 0..Chunks /\ bad \in BOOLEAN
  /\ dl \subseteq {"app", "job"} /\ tapped \in BOOLEAN /\ asking \in BOOLEAN
  /\ installed \in BOOLEAN /\ pullSeen \in BOOLEAN
  /\ blocks \in 0..RetryLimit
  /\ meteredAuto \in BOOLEAN /\ overRetry \in BOOLEAN /\ installedYanked \in BOOLEAN
  /\ failedHere \in BOOLEAN /\ loop \in BOOLEAN

Init ==
  /\ rel = "none" /\ takesHere \in BOOLEAN /\ mode \in {"ask", "download", "auto"}
  /\ net \in {"unmetered", "metered", "offline"} /\ space = TRUE /\ app = "closed"
  /\ found = FALSE /\ avoid = FALSE /\ got = 0 /\ bad = FALSE
  /\ dl = {} /\ tapped = FALSE /\ asking = FALSE
  /\ installed = FALSE /\ pullSeen = FALSE
  /\ blocks = 0
  /\ meteredAuto = FALSE /\ overRetry = FALSE /\ installedYanked = FALSE
  /\ failedHere = FALSE /\ loop = FALSE

Remembers == DESIGN # "noMemory"
FileDone == got = Chunks /\ dl = {}

\* ---- The check ---------------------------------------------------------------

\* What a check does, from the app or the job. It finds the release when it
\* is out, not installed and not marked "can't install here". When it sees the
\* release pulled, even by the unsigned flag alone, the proposed design forgets
\* the find, deletes the file and abandons a session waiting on the confirm
\* screen. The flag is never saved: it only takes things away.
CheckSees ==
  /\ found' = (rel = "live" /\ ~installed /\ (Remembers => ~avoid))
  /\ IF rel = "pulled" /\ DESIGN \notin {"trustSaved", "flagOnlySkips"}
       THEN /\ pullSeen' = TRUE
            /\ got' = IF dl = {} THEN 0 ELSE got
            /\ bad' = IF dl = {} THEN FALSE ELSE bad
            /\ asking' = FALSE
       ELSE /\ pullSeen' = (pullSeen \/ rel = "pulled")
            /\ UNCHANGED <<got, bad, asking>>

\* The app checks while it is open and its own download and Android's
\* confirm screen are not running (the job checks at any time).
AppChecks ==
  /\ app = "open" /\ net # "offline"
  /\ "app" \notin dl /\ ~asking
  /\ CheckSees
  /\ UNCHANGED <<rel, Rigid, net, space, app, avoid, dl, tapped, installed, History>>

JobChecks ==
  /\ DESIGN # "noJob"
  /\ net # "offline"
  /\ CheckSees
  /\ UNCHANGED <<rel, Rigid, net, space, app, avoid, dl, tapped, installed, History>>

\* ---- The download ------------------------------------------------------------

\* AppUpdater.download. Starts only with the manifest's size free, and on
\* its own only on an unmetered network. One thread writes; a second caller
\* joins it (no new writer).
StartDownload(who, tap) ==
  /\ found /\ ~installed /\ got < Chunks /\ ~asking
  /\ net # "offline" /\ space
  /\ who \notin dl
  /\ tap \/ (mode # "ask" /\ net = "unmetered")
  /\ IF DESIGN = "twoWriters" /\ who = "job" THEN TRUE ELSE dl = {}
  /\ dl' = dl \cup {who}
  /\ tapped' = tap
  /\ meteredAuto' = (meteredAuto \/ (~tap /\ net # "unmetered"))
  /\ loop' = (loop \/ failedHere)
  /\ UNCHANGED <<rel, Rigid, net, space, app, found, avoid, got, bad, asking, installed, pullSeen,
                 overRetry, installedYanked, failedHere, blocks>>

YouTapDownload == app = "open" /\ StartDownload("app", TRUE)
AppAutoDownloads == app = "open" /\ StartDownload("app", FALSE)
JobDownloads == DESIGN # "noJob" /\ StartDownload("job", FALSE)

\* A piece arrives. An automatic download moves only on an unmetered network,
\* and every write needs the space to be there.
Progress(who) ==
  /\ who \in dl /\ got < Chunks
  /\ net = "unmetered" \/ (net = "metered" /\ tapped)
  /\ space
  /\ got' = got + 1
  /\ dl' = IF got + 1 = Chunks THEN {} ELSE dl   \* the last piece ends the transfer
  /\ bad' = FALSE
  /\ UNCHANGED <<rel, Rigid, net, space, app, found, avoid, tapped, asking, installed, pullSeen, History>>

\* The connection drops, storage runs short, or Android stops the process
\* that was writing. HTTP Range resumes from the pieces on disk.
DownloadStops ==
  /\ dl # {}
  /\ dl' = {}
  /\ got' = IF DESIGN = "noResume" THEN 0 ELSE got
  /\ UNCHANGED <<rel, Rigid, net, space, app, found, avoid, bad, tapped, asking, installed, pullSeen, History>>

\* ---- The install -------------------------------------------------------------

\* What happens once a session is committed or confirmed.
AndroidAnswers ==
  \/ /\ takesHere                   \* STATUS_SUCCESS: Android replaces Maglev and restarts it
     /\ installed' = TRUE /\ found' = FALSE /\ got' = 0 /\ asking' = FALSE /\ app' = "closed"
     /\ installedYanked' = (installedYanked \/ (rel = "pulled" /\ pullSeen))
     /\ blocks' = 0
     /\ UNCHANGED <<avoid, failedHere>>
  \/ /\ ~takesHere                  \* refused for good on this phone: INCOMPATIBLE, INVALID
     /\ avoid' = Remembers /\ failedHere' = TRUE
     /\ found' = FALSE /\ got' = 0 /\ asking' = FALSE
     /\ UNCHANGED <<installed, app, installedYanked, blocks>>
  \/ /\ asking' = FALSE             \* failed for now: STORAGE, CONFLICT, or you cancelled (ABORTED)
     /\ avoid' = (avoid \/ DESIGN = "rememberTransient")
     /\ found' = (found /\ DESIGN # "rememberTransient")
     /\ UNCHANGED <<installed, app, got, installedYanked, failedHere, blocks>>
  \/ /\ asking' = FALSE             \* FAILURE_BLOCKED: a scan or a policy said no, for now
     /\ blocks' = IF blocks < RetryLimit THEN blocks + 1 ELSE blocks
     /\ avoid' = (avoid \/ DESIGN = "blockedForGood")
     /\ found' = (found /\ DESIGN # "blockedForGood")
     /\ UNCHANGED <<installed, app, got, installedYanked, failedHere>>

\* An install attempt: in the proposed design the release is checked again
\* first; then verify() runs, then the session is committed. Android installs
\* at once (Maglev is the installer of record) or opens its confirm screen.
InstallAttempt ==
  /\ FileDone /\ ~asking /\ ~installed
  /\ LET recheck == DESIGN # "trustSaved"
         pulledNow == recheck /\ rel = "pulled"
     IN IF pulledNow
          THEN \* the recheck sees the pull: no install, the file goes
               /\ pullSeen' = TRUE /\ found' = FALSE /\ got' = 0 /\ bad' = FALSE
               /\ UNCHANGED <<app, avoid, asking, installed, installedYanked, failedHere, blocks>>
          ELSE IF bad
            THEN \* verify fails: the bytes changed. Not the release's fault, so no memory.
                 /\ got' = 0 /\ bad' = FALSE
                 /\ UNCHANGED <<app, found, avoid, asking, installed, pullSeen, installedYanked, failedHere, blocks>>
            ELSE /\ UNCHANGED <<bad, pullSeen>>
                 /\ \/ /\ asking' = TRUE   \* STATUS_PENDING_USER_ACTION
                       /\ UNCHANGED <<app, found, avoid, got, installed, installedYanked, failedHere, blocks>>
                    \/ AndroidAnswers
  /\ UNCHANGED <<rel, Rigid, net, space, dl, tapped, meteredAuto, loop>>

\* You tap Install (the card or the notice).
YouInstall == InstallAttempt /\ UNCHANGED overRetry

\* "Install automatically", when nothing transfers. After RetryLimit
\* FAILURE_BLOCKED answers it stops trying on its own; the card still offers
\* Install, and the release is not marked "can't install here".
MaglevAutoInstalls ==
  /\ mode = "auto" /\ app = "open"
  /\ DESIGN # "retryForever" => blocks < RetryLimit
  /\ overRetry' = (overRetry \/ blocks >= RetryLimit)
  /\ InstallAttempt

\* You tap Install or Cancel on Android's confirm screen.
YouAnswerConfirm ==
  /\ asking
  /\ AndroidAnswers
  /\ UNCHANGED <<rel, Rigid, net, space, bad, dl, tapped, pullSeen, meteredAuto, overRetry, loop>>

\* ---- The world ---------------------------------------------------------------

ReleasePublished ==
  /\ rel = "none" /\ rel' = "live"
  /\ UNCHANGED <<Rigid, net, space, app, found, avoid, got, bad, dl, tapped, asking, installed, pullSeen, History>>

ReleasePulled ==
  /\ rel = "live" /\ rel' = "pulled"
  /\ UNCHANGED <<Rigid, net, space, app, found, avoid, got, bad, dl, tapped, asking, installed, pullSeen, History>>

YouOpenMaglev ==
  /\ app = "closed" /\ app' = "open"
  /\ UNCHANGED <<rel, Rigid, net, space, found, avoid, got, bad, dl, tapped, asking, installed, pullSeen, History>>

\* Android closes Maglev; a running transfer in its process stops with it.
AndroidClosesMaglev ==
  /\ app = "open" /\ app' = "closed"
  /\ dl' = {}
  /\ got' = IF DESIGN = "noResume" /\ dl # {} THEN 0 ELSE got
  /\ UNCHANGED <<rel, Rigid, net, space, found, avoid, bad, tapped, asking, installed, pullSeen, History>>

NetworkChanges ==
  /\ \E n \in {"unmetered", "metered", "offline"} \ {net} : net' = n
  /\ UNCHANGED <<rel, Rigid, space, app, found, avoid, got, bad, dl, tapped, asking, installed, pullSeen, History>>

\* Torrents and other apps fill or free storage.
SpaceChanges ==
  /\ space' = ~space
  /\ UNCHANGED <<rel, Rigid, net, app, found, avoid, got, bad, dl, tapped, asking, installed, pullSeen, History>>

\* The finished file changes on disk.
FileGoesBad ==
  /\ FileDone /\ ~bad /\ ~asking
  /\ bad' = TRUE
  /\ UNCHANGED <<rel, Rigid, net, space, app, found, avoid, got, dl, tapped, asking, installed, pullSeen, History>>

Next ==
  \/ AppChecks \/ JobChecks
  \/ YouTapDownload \/ AppAutoDownloads \/ JobDownloads
  \/ \E w \in {"app", "job"} : Progress(w)
  \/ DownloadStops
  \/ YouInstall \/ MaglevAutoInstalls \/ YouAnswerConfirm
  \/ ReleasePublished \/ ReleasePulled \/ YouOpenMaglev \/ AndroidClosesMaglev
  \/ NetworkChanges \/ SpaceChanges \/ FileGoesBad

Spec == Init /\ [][Next]_vars

\* Only the background job's daily check is assumed to run.
\* Strong fairness: WorkManager runs the job again whenever the network
\* comes back, so a network that keeps dropping doesn't starve it.
CheckerFairSpec == Spec /\ SF_vars(JobChecks)

\* The job also starts its download whenever it can, again and again, and a
\* running transfer that can move eventually does.
DownloadFairSpec == CheckerFairSpec /\ SF_vars(JobDownloads) /\ SF_vars(\E w \in {"app", "job"} : Progress(w))

\* ---- Rules -------------------------------------------------------------------

\* Left out because it holds by construction here: every install path runs
\* verify() first. AppUpdater.tla checks the same rule against 1.1.2's paths,
\* and UpdateTrust.tla against tampered bytes.

\* Automatic installs stop after RetryLimit FAILURE_BLOCKED answers.
BoundedRetry == ~overRetry

\* A release never installs once Maglev has seen it pulled: not from a saved
\* find, a downloaded file, or a confirm screen left open.
NeverInstallYanked == ~installedYanked

\* The app and the background job never write the update at the same time.
OneDownloadAtATime == Cardinality(dl) <= 1

\* Maglev never starts a download on its own on mobile data or with no network.
NoMeteredAutoDownload == ~meteredAuto

\* After Android refused the release for good on this phone, it is never
\* downloaded again.
NoDailyLoop == ~loop

\* Liveness: when a release this phone can install is out and the phone has a
\* network, the daily check finds it, even if you never open Maglev.
EventuallyOffered ==
  []<>(net # "offline") => []<>(found \/ installed \/ rel # "live" \/ ~takesHere)

\* Liveness: with downloads on, when unmetered network and free space keep
\* coming back, a found release ends up fully downloaded, even when the
\* connection keeps dropping.
EventuallyDownloaded ==
  (mode # "ask" /\ []<>(net = "unmetered" /\ space)) =>
    []<>(got = Chunks \/ ~found \/ installed \/ asking)
=============================================================================
