--------------------------- MODULE UpdateHardening ---------------------------
(* The app's updater from the check to the install, with what 1.2 changes:
   the network rules on a tapped Download, checks that never overlap, the
   github.com fallback when the GitHub API can't be read, the recheck before
   every install, when the last check counts, a way out of an install whose
   answer never came, install sessions told apart by id, and no automatic
   download loop on a file that failed its checks.

   Where the releases come from. GitHub serves them two ways:
     api  the list of releases on api.github.com, with each release's signed
          maglev-update.json. It can be rate-limited, fail on the network, or
          still be inside a rate-limit wait Maglev remembers. All three are
          "apiUp = FALSE" here.
     web  github.com/.../releases/latest/download/maglev-update.json and its
          .sig: the signed manifest of the release GitHub marks latest. Not
          counted against the API limit.
   Every manifest is signed, and its pulled list holds the releases pulled
   before it was built. A pull marks the release a prerelease at once, which
   the API shows and which moves github.com's latest mark back to an older
   release; the pull reaches a signed pulled list only in the next release's
   manifest. A patch release (x.y.z) never holds the latest mark, so only the
   API shows it. Tampered manifests and bytes are UpdateTrust.tla's job; here
   every manifest read verifies.

   Only the app runs here, while it is open. The background job, Android
   closing Maglev, skipping a version and the manual unsigned check are
   AppUpdater.tla's, UpdateLifecycle.tla's and UpdateTrust.tla's.

   DESIGN picks which version to check:
     "proposed"           as described in the actions below.
     "noFallback"         the stepping stone: the API only. A check fails and
                          every install waits while the API can't be read.
     "fallbackNotNewer"   the github.com fallback lets an install go when the
                          latest release it shows is not newer than the file,
                          instead of only when it is that very release.
     "blockedFails"       a tapped Download on mobile data under Wi-Fi only
                          ends in "Couldn't download" (BLOCKED), as 1.1.x did.
     "twoFlights"         a check of another kind starts at once beside one in
                          flight, instead of waiting for it.
     "joinAcrossKinds"    Check by hand joins any check in flight, so an
                          automatic run's routing decides what you see.
     "stampOnAttempt"     the time of the last check is saved when a check
                          starts, so a failed check counts as a recent one.
     "noWayOut"           an install whose answer never comes stays on
                          Installing.
     "retryGoneFind"      a download that fails its checks forgets the find
                          but still shows "Couldn't download".
     "retryRefused"       a file that failed its checks is downloaded again on
                          its own by the next route, and again.
     "autoRetryInstall"   after "Check first", the install retries on its own
                          once GitHub can be read again.
     "keepSessionOnPull"  a check that learns the release is pulled leaves an
                          install session already open with Android.
     "noSessionIds"       an install result is applied whichever session it
                          is for.                                           *)

EXTENDS Naturals, FiniteSets

CONSTANTS
  DESIGN,       \* see above
  MaxReleases,  \* how many newer releases can be published (2 reaches "superseded" and a signed pull)
  API_RETURNS   \* FALSE: api.github.com never answers in this run

Rels == 1..MaxReleases
Modes == {"ask", "download", "auto"}
Nets == {"unmetered", "metered", "offline"}
Kinds == {"auto", "manual"}
\* Each check runs under a key: a check from a settled card ("auto", "manual")
\* or a check of the find a card holds ("recheck:auto", "recheck:manual").
Keys == {"auto", "manual", "recheck:auto", "recheck:manual"}
KindOf(key) == IF key \in {"auto", "recheck:auto"} THEN "auto" ELSE "manual"

\* Card states with nothing running: a check may start from them.
Settled == {"idle", "upToDate", "checkFailed", "downloadFailed", "installFailed"}
\* Card states that hold a find nothing is happening to yet: a check of it runs
\* behind the card and leaves it alone while the same release is the pick.
Holding == {"available", "waiting", "waitingForWifi", "readyAsk"}
UiStates == Settled \cup Holding \cup {"checking", "downloading", "ready", "installing"}

VARIABLES
  mode,       \* "When an update is found". Never changes here.
  wifiOnly,   \* Settings > Network > Wi-Fi only. Never changes here.
  vpnOnly,    \* Settings > Network > VPN only; "Open settings" can turn it off
  net,        \* "unmetered", "metered" or "offline"
  vpn,        \* a VPN is up
  apiUp,      \* api.github.com answers (not rate-limited, not failing, no remembered wait)
  webUp,      \* github.com serves the latest release's manifest
  published,  \* releases newer than the installed one at the start: 1..published are out
  patches,    \* the published releases that are patch releases: never marked latest
  flagged,    \* releases pulled: GitHub's prerelease flag, set at the pull, never cleared
  lists,      \* lists[r]: the signed pulled list in release r's manifest (the pulls before r)
  installed,  \* the newest release installed so far (0: the one Maglev started on)
  pulledMem,  \* saved: the union of every verified pulled list read so far, kept for good
  refused,    \* saved: releases whose file failed its checks; each entry expires on its own after 24 hours
  recent,     \* saved: the last successful check was less than 24 hours ago
  stamp,      \* what saved that time: "none", "ok" (a check that worked) or "attempt"
  wait1h,     \* an automatic check failed less than an hour ago
  ui,         \* what the Updates card shows
  owner,      \* the key of the check that put the card on Checking
  running,    \* the keys of the checks running now
  queue,      \* the keys of the checks waiting for the running one to end
  find,       \* the release the card holds (0: none)
  file,       \* the release whose APK is downloaded and verified (0: none)
  fileOk,     \* that file still matches what was verified
  dl,         \* a download is running
  tapped,     \* the running download was started by a tap
  session,    \* the release of the install session open with Android (0: none)
  oldSession, \* an earlier session was abandoned and its result may still arrive
  failCode,   \* why the card shows a failure: "none", "check", "network", "blockedWifi", "blockedVpn", "invalid", "checkFirst", "failed"
  \* history
  ruleBroken, untapped, installedKnownPulled, installedPulled, staleRoute, refusedAgain,
  everRefused, autoAfterRefusal, superseded, staleApplied, patchViaWeb

vars == <<mode, wifiOnly, vpnOnly, net, vpn, apiUp, webUp, published, patches, flagged, lists,
          installed, pulledMem, refused, recent, stamp, wait1h,
          ui, owner, running, queue, find, file, fileOk, dl, tapped, session, oldSession, failCode,
          ruleBroken, untapped, installedKnownPulled, installedPulled, staleRoute, refusedAgain,
          everRefused, autoAfterRefusal, superseded, staleApplied, patchViaWeb>>

world == <<net, vpn, apiUp, webUp, published, patches, flagged, lists>>
phone == <<installed, pulledMem, refused, recent, stamp, wait1h>>
checks == <<running, queue>>
card  == <<ui, owner, find, file, fileOk, dl, tapped, session, oldSession, failCode>>
history == <<ruleBroken, untapped, installedKnownPulled, installedPulled, staleRoute, refusedAgain,
             everRefused, autoAfterRefusal, superseded, staleApplied, patchViaWeb>>

TypeOK ==
  /\ mode \in Modes /\ wifiOnly \in BOOLEAN /\ vpnOnly \in BOOLEAN
  /\ net \in Nets /\ vpn \in BOOLEAN /\ apiUp \in BOOLEAN /\ webUp \in BOOLEAN
  /\ published \in 0..MaxReleases /\ patches \subseteq Rels /\ flagged \subseteq Rels
  /\ lists \in [Rels -> SUBSET Rels]
  /\ installed \in 0..MaxReleases /\ pulledMem \subseteq Rels /\ refused \subseteq Rels
  /\ recent \in BOOLEAN /\ stamp \in {"none", "ok", "attempt"} /\ wait1h \in BOOLEAN
  /\ ui \in UiStates /\ owner \in Keys /\ running \subseteq Keys /\ queue \subseteq Keys
  /\ find \in 0..MaxReleases /\ file \in 0..MaxReleases /\ fileOk \in BOOLEAN
  /\ dl \in BOOLEAN /\ tapped \in BOOLEAN /\ session \in 0..MaxReleases /\ oldSession \in BOOLEAN
  /\ failCode \in {"none", "check", "network", "blockedWifi", "blockedVpn", "invalid", "checkFirst", "failed"}
  /\ \A b \in {ruleBroken, untapped, installedKnownPulled, installedPulled, staleRoute, refusedAgain,
               everRefused, autoAfterRefusal, superseded, staleApplied, patchViaWeb} : b \in BOOLEAN

Init ==
  /\ mode \in Modes /\ wifiOnly \in BOOLEAN /\ vpnOnly \in BOOLEAN
  /\ net \in Nets /\ vpn \in (IF vpnOnly THEN BOOLEAN ELSE {FALSE})
  /\ apiUp \in (IF API_RETURNS THEN BOOLEAN ELSE {FALSE}) /\ webUp \in BOOLEAN
  /\ published = 0 /\ patches = {} /\ flagged = {} /\ lists = [r \in Rels |-> {}]
  /\ installed = 0 /\ pulledMem = {} /\ refused = {}
  /\ recent = FALSE /\ stamp = "none" /\ wait1h = FALSE
  /\ ui = "idle" /\ owner = "auto" /\ running = {} /\ queue = {}
  /\ find = 0 /\ file = 0 /\ fileOk = TRUE
  /\ dl = FALSE /\ tapped = FALSE /\ session = 0 /\ oldSession = FALSE /\ failCode = "none"
  /\ ruleBroken = FALSE /\ untapped = FALSE /\ installedKnownPulled = FALSE
  /\ installedPulled = FALSE /\ staleRoute = FALSE /\ refusedAgain = FALSE
  /\ everRefused = FALSE /\ autoAfterRefusal = FALSE /\ superseded = FALSE
  /\ staleApplied = FALSE /\ patchViaWeb = FALSE

Max(S) == IF S = {} THEN 0 ELSE CHOOSE x \in S : \A y \in S : y <= x
HasFallback == DESIGN # "noFallback"
Online == net # "offline"

\* ---- What each host shows ------------------------------------------------------

\* The release github.com marks latest: the newest one that is neither pulled
\* nor a patch release. 0 when there is none: the mark is on the release this
\* phone runs, or an older one, whose manifest offers nothing newer.
Latest == Max((1..published) \ (flagged \cup patches))

\* The API: every published release and its manifest. Every pulled list joins
\* the memory; the prerelease flag only skips (it is not signed, so it is never saved).
MemApi == pulledMem \cup UNION {lists[r] : r \in 1..published}
PickApi(mem) == Max({r \in 1..published : r > installed /\ r \notin mem /\ r \notin flagged})

\* github.com: the latest release's manifest only. Its pulled list joins the memory.
MemWeb == pulledMem \cup (IF Latest = 0 THEN {} ELSE lists[Latest])
PickWeb(mem) == IF Latest > installed /\ Latest \notin mem THEN Latest ELSE 0

\* A check can be made: the API, or, when it can't be read, github.com.
CanRead == Online /\ (apiUp \/ (webUp /\ HasFallback))
ReadMem == IF apiUp THEN MemApi ELSE MemWeb
ReadPick(mem) == IF apiUp THEN PickApi(mem) ELSE PickWeb(mem)

\* The network rules for a download Maglev starts on its own: an unmetered link
\* the rules allow (rules.ts autoDownloadAllowed).
AutoNetOk == net = "unmetered" /\ (vpnOnly => vpn)

\* ---- Helpers -------------------------------------------------------------------

\* The key a check joins: its own when one with that key is running or
\* waiting; an automatic check joins a check by hand too.
JoinKey(key) ==
  IF key \in running \cup queue THEN key
  ELSE IF key = "auto" /\ "manual" \in running \cup queue THEN "manual"
  ELSE "none"

\* A check is asked for. It joins a check it may join; otherwise it runs at
\* once when nothing runs, and else waits for the running one to end. Checks
\* never overlap. ("twoFlights" runs it at once anyway; "joinAcrossKinds"
\* joins whatever runs.)
Ask(key) ==
  IF DESIGN = "joinAcrossKinds" /\ running # {} THEN UNCHANGED checks
  ELSE IF JoinKey(key) # "none" THEN UNCHANGED checks
  ELSE IF running = {} \/ DESIGN = "twoFlights" THEN running' = running \cup {key} /\ UNCHANGED queue
  ELSE queue' = queue \cup {key} /\ UNCHANGED running

\* The key whose result the card will wait for.
Owns(key) ==
  IF DESIGN = "joinAcrossKinds" THEN key
  ELSE IF JoinKey(key) # "none" THEN JoinKey(key)
  ELSE key

\* Records a download starting, and whether it broke a network rule.
NoteStart(tap) ==
  ruleBroken' = (ruleBroken \/ (wifiOnly /\ net # "unmetered") \/ (vpnOnly /\ ~vpn)
                            \/ (~tap /\ net # "unmetered") \/ ~Online)

\* How a check's result shows on the card. Only an automatic run routes: by
\* mode, then by network. A release whose file failed its checks in the last
\* 24 hours is not downloaded on its own; it stays Available for a tap.
Present(k, p) ==
  IF p = 0 THEN [ui |-> "upToDate", find |-> 0, file |-> 0, dl |-> FALSE]
  ELSE IF file = p /\ fileOk THEN [ui |-> "ready", find |-> p, file |-> p, dl |-> FALSE]
  ELSE IF k = "manual" THEN [ui |-> "available", find |-> p, file |-> 0, dl |-> FALSE]
  ELSE IF mode = "ask" THEN [ui |-> "waiting", find |-> p, file |-> 0, dl |-> FALSE]
  ELSE IF p \in refused /\ DESIGN # "retryRefused" THEN [ui |-> "available", find |-> p, file |-> 0, dl |-> FALSE]
  ELSE IF AutoNetOk THEN [ui |-> "downloading", find |-> p, file |-> 0, dl |-> TRUE]
  ELSE [ui |-> "waitingForWifi", find |-> p, file |-> 0, dl |-> FALSE]

Show(r) ==
  /\ ui' = r.ui /\ find' = r.find /\ file' = r.file /\ dl' = r.dl
  /\ fileOk' = (r.file = 0 \/ fileOk)
  /\ tapped' = FALSE /\ failCode' = "none"
  /\ IF r.dl THEN NoteStart(FALSE) ELSE UNCHANGED ruleBroken
  /\ refusedAgain' = (refusedAgain \/ (r.dl /\ r.find \in refused))
  /\ autoAfterRefusal' = (autoAfterRefusal \/ (r.dl /\ everRefused))

\* The find is gone (a recheck says pulled or superseded): forget it and its
\* file, abandon any session for it, and check again at once.
DropAndRecheck ==
  /\ find' = 0 /\ file' = 0 /\ fileOk' = TRUE
  /\ session' = 0 /\ oldSession' = (oldSession \/ session # 0)
  /\ ui' = "checking" /\ owner' = Owns("auto") /\ failCode' = "none"
  /\ Ask("auto")

\* ---- Checks --------------------------------------------------------------------

\* A check is asked for: by hand (Check, or Check again on the card) or the
\* daily automatic one when the network rules allow and its waits are over.
\* From a card holding a find, the check runs behind the card.
StartCheck(k) ==
  /\ ui \in Settled \cup Holding
  /\ LET key == IF ui \in Settled THEN k ELSE IF k = "auto" THEN "recheck:auto" ELSE "recheck:manual"
     IN /\ IF ui \in Settled
             THEN ui' = "checking" /\ owner' = Owns(key) /\ failCode' = "none"
             ELSE UNCHANGED <<ui, owner, failCode>>
        /\ Ask(key)
  /\ IF DESIGN = "stampOnAttempt"
       THEN recent' = TRUE /\ stamp' = "attempt"
       ELSE UNCHANGED <<recent, stamp>>
  /\ UNCHANGED <<mode, wifiOnly, vpnOnly, world, installed, pulledMem, refused, wait1h,
                 find, file, fileOk, dl, tapped, session, oldSession, history>>

YouCheck == StartCheck("manual")

AppAutoChecks ==
  /\ ~recent /\ ~wait1h
  /\ Online /\ (wifiOnly => net = "unmetered") /\ (vpnOnly => vpn)
  /\ StartCheck("auto")

\* The running check ended: the next one waiting starts.
NextCheckStarts ==
  /\ running = {} /\ queue # {}
  /\ \E q \in queue : running' = {q} /\ queue' = queue \ {q}
  /\ UNCHANGED <<mode, wifiOnly, vpnOnly, world, phone, card, history>>

\* A check comes back with a result, from the API or, when the API can't be
\* read, from github.com. The card's Checking belongs to the check it waits
\* for; another check's result only updates the saved pulled list (and takes
\* away a pulled release). A daily check of a find shown as Available routes
\* it, so a find held back for a refused file downloads once that entry
\* expires. The time is saved only by a check that worked; a github.com read
\* that offers nothing doesn't count, because a patch release never holds the
\* latest mark and can't be seen there.
CheckWorks(key) ==
  /\ key \in running /\ CanRead
  /\ LET k == KindOf(key)
         mem == ReadMem
         p == ReadPick(mem)
         gone == find # 0 /\ (find \in mem \/ (apiUp /\ find \in flagged))
         mine == ui = "checking" /\ (owner = key \/ DESIGN = "joinAcrossKinds")
         counts == apiUp \/ p # 0
         \* the release of the open install session is pulled: whatever the card shows, the session is abandoned
         lost == session # 0 /\ (session \in mem \/ (apiUp /\ session \in flagged)) /\ DESIGN # "keepSessionOnPull"
     IN /\ running' = running \ {key} /\ UNCHANGED queue
        /\ pulledMem' = mem
        /\ IF counts
             THEN recent' = TRUE /\ stamp' = "ok" /\ wait1h' = FALSE
             ELSE recent' = recent /\ stamp' = stamp /\ wait1h' = (wait1h \/ k = "auto")
        /\ session' = IF lost THEN 0 ELSE session
        /\ oldSession' = (oldSession \/ lost)
        /\ IF mine \/ (ui \in Holding /\ p # find) \/ (ui = "available" /\ p = find /\ k = "auto")
             THEN \* the result shows: a new find, the card's find replaced, or an Available find routed
                  /\ Show(Present(k, p)) /\ UNCHANGED owner
                  \* a check by hand that ends in an automatic route: only when it joined one
                  /\ staleRoute' = (staleRoute \/ (ui = "checking" /\ KindOf(owner) = "manual" /\ k = "auto"
                                                   /\ Present(k, p).ui \in {"waiting", "downloading", "waitingForWifi"}))
           ELSE IF ~gone \/ ui = "downloading" \/ DESIGN = "keepSessionOnPull"
             THEN UNCHANGED <<ui, owner, find, file, fileOk, dl, tapped, failCode,
                              ruleBroken, staleRoute, refusedAgain, autoAfterRefusal>>
           ELSE \* the card moved on meanwhile, but its release is pulled: the file goes
                /\ Show(Present("manual", p))
                /\ UNCHANGED <<owner, staleRoute>>
  /\ UNCHANGED <<mode, wifiOnly, vpnOnly, world, installed, refused, untapped, installedKnownPulled,
                 installedPulled, everRefused, superseded, staleApplied, patchViaWeb>>

\* Neither host can be read. The card says so, with when to try again when
\* GitHub said how long to wait. A failed automatic check may run again after an hour.
CheckFails(key) ==
  /\ key \in running /\ ~CanRead
  /\ running' = running \ {key} /\ UNCHANGED queue
  /\ LET mine == ui = "checking" /\ (owner = key \/ DESIGN = "joinAcrossKinds")
     IN /\ ui' = IF mine THEN "checkFailed" ELSE ui
        /\ failCode' = IF mine THEN "check" ELSE failCode
  /\ wait1h' = (wait1h \/ KindOf(key) = "auto")
  /\ UNCHANGED <<mode, wifiOnly, vpnOnly, world, installed, pulledMem, refused, recent, stamp,
                 owner, find, file, fileOk, dl, tapped, session, oldSession, history>>

\* ---- Downloads -----------------------------------------------------------------

\* Download, or Try again after a lost connection. The network rules cover a
\* tapped download too: Wi-Fi only on mobile data waits for Wi-Fi like the
\* automatic path; VPN only without a VPN fails with a way to open the
\* setting. A file that failed its checks has no Try again: Later, then Download.
YouTapDownload ==
  /\ \/ ui \in {"available", "waiting", "waitingForWifi"}
     \/ ui = "downloadFailed" /\ failCode # "invalid"
  /\ find # 0 /\ ~dl
  /\ IF ~Online
       THEN ui' = "downloadFailed" /\ failCode' = "network" /\ UNCHANGED <<dl, tapped, ruleBroken>>
     ELSE IF wifiOnly /\ net = "metered"
       THEN IF DESIGN = "blockedFails"
              THEN ui' = "downloadFailed" /\ failCode' = "blockedWifi" /\ UNCHANGED <<dl, tapped, ruleBroken>>
              ELSE ui' = "waitingForWifi" /\ failCode' = "none" /\ UNCHANGED <<dl, tapped, ruleBroken>>
     ELSE IF vpnOnly /\ ~vpn
       THEN ui' = "downloadFailed" /\ failCode' = "blockedVpn" /\ UNCHANGED <<dl, tapped, ruleBroken>>
     ELSE ui' = "downloading" /\ failCode' = "none" /\ dl' = TRUE /\ tapped' = TRUE /\ NoteStart(TRUE)
  /\ UNCHANGED <<mode, wifiOnly, vpnOnly, world, phone, checks, owner, find, file, fileOk, session, oldSession,
                 untapped, installedKnownPulled, installedPulled, staleRoute, refusedAgain,
                 everRefused, autoAfterRefusal, superseded, staleApplied, patchViaWeb>>

\* Wi-Fi is back (and a VPN, when the rules ask for one) while the card waits for it.
WifiReturns ==
  /\ ui = "waitingForWifi" /\ AutoNetOk /\ ~dl
  /\ DESIGN # "retryRefused" => find \notin refused
  /\ ui' = "downloading" /\ dl' = TRUE /\ tapped' = FALSE /\ NoteStart(FALSE)
  /\ refusedAgain' = (refusedAgain \/ find \in refused)
  /\ autoAfterRefusal' = (autoAfterRefusal \/ everRefused)
  /\ UNCHANGED <<mode, wifiOnly, vpnOnly, world, phone, checks, owner, find, file, fileOk, session, oldSession,
                 failCode, untapped, installedKnownPulled, installedPulled, staleRoute,
                 everRefused, superseded, staleApplied, patchViaWeb>>

\* The download ends: complete and verified, cut off, or the bytes fail their
\* checks (wrong size, SHA-256 or signer). A refused file is remembered for 24
\* hours; the find stays, and the card says the download failed.
DownloadEnds ==
  /\ dl
  /\ dl' = FALSE /\ tapped' = FALSE
  /\ \/ /\ Online
        /\ ui' = "ready" /\ file' = find /\ fileOk' = TRUE /\ failCode' = "none"
        /\ UNCHANGED <<find, refused, everRefused>>
     \/ /\ ui' = "downloadFailed" /\ failCode' = "network"
        /\ UNCHANGED <<find, file, fileOk, refused, everRefused>>
     \/ /\ refused' = refused \cup {find} /\ everRefused' = TRUE
        /\ ui' = "downloadFailed" /\ failCode' = "invalid"
        /\ file' = 0 /\ fileOk' = TRUE
        /\ find' = IF DESIGN = "retryGoneFind" THEN 0 ELSE find
  /\ UNCHANGED <<mode, wifiOnly, vpnOnly, world, installed, pulledMem, recent, stamp, wait1h, checks,
                 owner, session, oldSession,
                 ruleBroken, untapped, installedKnownPulled, installedPulled, staleRoute, refusedAgain,
                 autoAfterRefusal, superseded, staleApplied, patchViaWeb>>

\* ---- Installs ------------------------------------------------------------------

\* Every install checks the release again first, then verifies the file, then
\* opens a session with Android. A session still waiting from an earlier
\* install is abandoned; its result may still arrive.
\*   API readable: still the pick, not pulled (signed lists or the flag).
\*   Else github.com, its manifest verified and not listing the release as
\*     pulled: newer than the file, the file is superseded (deleted, and a
\*     check finds the newer one); the very release, the install goes; any
\*     other (an older latest, or a patch release, which never holds the
\*     latest mark) "Check first". A pulled release never holds the mark.
\*   Else: "Check first", with a plain message and when to retry.
Install(byTap) ==
  /\ find # 0 /\ file = find /\ ~dl
  /\ LET viaApi == Online /\ apiUp
         viaWeb == Online /\ ~apiUp /\ webUp /\ HasFallback
         mem == IF viaApi THEN MemApi ELSE IF viaWeb THEN MemWeb ELSE pulledMem
         verdict ==
           IF viaApi THEN (IF find \in mem \/ find \in flagged \/ PickApi(mem) # find THEN "drop" ELSE "ok")
           ELSE IF viaWeb THEN (IF find \in mem THEN "drop"
                                ELSE IF Latest > find THEN "supersede"
                                ELSE IF Latest = find \/ (DESIGN = "fallbackNotNewer" /\ Latest < find) THEN "ok"
                                ELSE "wait")
           ELSE "wait"
     IN /\ pulledMem' = mem
        /\ superseded' = (superseded \/ verdict = "supersede")
        /\ IF verdict \in {"drop", "supersede"}
             THEN DropAndRecheck /\ UNCHANGED <<refused, everRefused, untapped, installedPulled, patchViaWeb>>
           ELSE IF verdict = "wait"
             THEN /\ ui' = "installFailed" /\ failCode' = "checkFirst"
                  /\ UNCHANGED <<checks, owner, find, file, fileOk, session, oldSession,
                                 refused, everRefused, untapped, installedPulled, patchViaWeb>>
           ELSE IF ~fileOk
             THEN \* the file fails its checks: refused for 24 hours and deleted, the find
                  \* kept, no recheck; Later, then a check or Download, is the way on
                  /\ ui' = "installFailed" /\ failCode' = "invalid"
                  /\ refused' = refused \cup {find} /\ everRefused' = TRUE
                  /\ file' = 0 /\ fileOk' = TRUE
                  /\ UNCHANGED <<checks, owner, find, session, oldSession,
                                 untapped, installedPulled, patchViaWeb>>
           ELSE /\ ui' = "installing" /\ session' = find /\ failCode' = "none"
                /\ oldSession' = (oldSession \/ session # 0)
                /\ untapped' = (untapped \/ (~byTap /\ mode # "auto"))
                /\ installedPulled' = (installedPulled \/ find \in flagged)
                /\ patchViaWeb' = (patchViaWeb \/ (viaWeb /\ find \in patches))
                /\ UNCHANGED <<checks, owner, find, file, fileOk, refused, everRefused>>
  /\ UNCHANGED <<mode, wifiOnly, vpnOnly, world, installed, recent, stamp, wait1h, dl, tapped,
                 ruleBroken, installedKnownPulled, staleRoute, refusedAgain,
                 autoAfterRefusal, staleApplied>>

\* Install on the card, or Try again after a failed install.
YouTapInstall ==
  /\ ui \in {"ready", "readyAsk", "installFailed"} /\ session = 0
  /\ Install(TRUE)

\* Install on the "ready" notification while Android's confirm screen for an
\* earlier session still waits.
YouTapInstallOnNotice ==
  /\ ui = "installing" /\ session # 0
  /\ Install(TRUE)

\* A downloaded file: "Install automatically" installs it on its own; every
\* other mode asks.
AppRoutesReady ==
  /\ ui = "ready"
  /\ \/ mode = "auto" /\ Install(FALSE)
     \/ /\ ui' = "readyAsk"
        /\ UNCHANGED <<mode, wifiOnly, vpnOnly, world, phone, checks, owner, find, file, fileOk, dl, tapped,
                       session, oldSession, failCode, history>>

\* "Install automatically", waiting on the card for a quiet moment.
AppAutoInstalls ==
  /\ ui = "readyAsk" /\ mode = "auto"
  /\ Install(FALSE)

\* "autoRetryInstall" only: after "Check first", the install tries again on its own.
AppRetriesInstall ==
  /\ DESIGN = "autoRetryInstall"
  /\ ui = "installFailed" /\ failCode = "checkFirst" /\ Online /\ (apiUp \/ webUp)
  /\ Install(FALSE)

\* Android installs the release of the current session: Maglev restarts on it.
AndroidInstalls ==
  /\ session # 0
  /\ installed' = session
  /\ installedKnownPulled' = (installedKnownPulled \/ session \in pulledMem)
  /\ ui' = "idle" /\ owner' = "auto" /\ running' = {} /\ queue' = {}
  /\ find' = 0 /\ file' = 0 /\ fileOk' = TRUE
  /\ dl' = FALSE /\ tapped' = FALSE /\ session' = 0 /\ oldSession' = FALSE /\ failCode' = "none"
  /\ UNCHANGED <<mode, wifiOnly, vpnOnly, world, pulledMem, refused, recent, stamp, wait1h,
                 ruleBroken, untapped, installedPulled, staleRoute, refusedAgain,
                 everRefused, autoAfterRefusal, superseded, staleApplied, patchViaWeb>>

\* Android refuses the current session for now, or you cancel its confirm screen. The file stays for Try again.
AndroidFails ==
  /\ session # 0
  /\ session' = 0
  /\ ui' = IF ui = "installing" THEN "installFailed" ELSE ui
  /\ failCode' = IF ui = "installing" THEN "failed" ELSE failCode
  /\ UNCHANGED <<mode, wifiOnly, vpnOnly, world, phone, checks, owner, find, file, fileOk, dl, tapped,
                 oldSession, history>>

\* ABORTED arrives for the abandoned session. Its id is not the current
\* session's, so the receiver and the app ignore it ("noSessionIds" applies it).
OldResultArrives ==
  /\ oldSession
  /\ oldSession' = FALSE
  /\ IF DESIGN = "noSessionIds" /\ session # 0
       THEN /\ session' = 0 /\ ui' = "installFailed" /\ failCode' = "failed"
            /\ staleApplied' = TRUE
       ELSE UNCHANGED <<session, ui, failCode, staleApplied>>
  /\ UNCHANGED <<mode, wifiOnly, vpnOnly, world, phone, checks, owner, find, file, fileOk, dl, tapped,
                 ruleBroken, untapped, installedKnownPulled, installedPulled, staleRoute, refusedAgain,
                 everRefused, autoAfterRefusal, superseded, patchViaWeb>>

\* The current session ends but its answer never reaches the app.
ResultLost ==
  /\ session # 0
  /\ session' = 0
  /\ UNCHANGED <<mode, wifiOnly, vpnOnly, world, phone, checks, owner, ui, find, file, fileOk, dl, tapped,
                 oldSession, failCode, history>>

\* Installing with no live session, seen when Maglev comes back to the front
\* or by the check every 2 minutes while it stays open on Installing: the card
\* goes back to Ready, asking, and says the install didn't finish.
AppResumes ==
  /\ DESIGN # "noWayOut"
  /\ ui = "installing" /\ session = 0
  /\ ui' = "readyAsk"
  /\ UNCHANGED <<mode, wifiOnly, vpnOnly, world, phone, checks, owner, find, file, fileOk, dl, tapped,
                 session, oldSession, failCode, history>>

\* ---- Leaving a failure --------------------------------------------------------

\* "Later" closes a failure card. A failure that dropped the find (here a
\* file that failed its checks) has nothing left to offer: back to Idle, where
\* Check for updates shows. Otherwise a failed download goes back to Available.
YouDismiss ==
  /\ \/ /\ ui = "downloadFailed" /\ find # 0 /\ failCode # "invalid"
        /\ ui' = "available" /\ UNCHANGED <<find, file>>
     \/ /\ ui \in {"downloadFailed", "installFailed"} /\ failCode = "invalid" /\ session = 0
        /\ ui' = "idle" /\ find' = 0 /\ file' = 0
     \/ /\ ui = "installFailed" /\ failCode # "invalid" /\ session = 0
        /\ ui' = (IF file # 0 THEN "readyAsk" ELSE "idle") /\ UNCHANGED <<find, file>>
     \/ ui = "checkFailed" /\ ui' = "idle" /\ UNCHANGED <<find, file>>
  /\ failCode' = "none"
  /\ UNCHANGED <<mode, wifiOnly, vpnOnly, world, phone, checks, owner, fileOk, dl, tapped,
                 session, oldSession, history>>

\* "Open settings" on a download VPN only blocked: you turn the rule off.
YouOpenSettings ==
  /\ ui = "downloadFailed" /\ failCode = "blockedVpn" /\ vpnOnly
  /\ vpnOnly' = FALSE
  /\ UNCHANGED <<mode, wifiOnly, world, phone, checks, card, history>>

\* ---- The world -----------------------------------------------------------------

\* A release comes out, a normal one or a patch release.
ReleasePublished ==
  /\ published < MaxReleases
  /\ published' = published + 1
  /\ \E isPatch \in BOOLEAN : patches' = IF isPatch THEN patches \cup {published + 1} ELSE patches
  /\ lists' = [lists EXCEPT ![published + 1] = flagged]
  /\ UNCHANGED <<mode, wifiOnly, vpnOnly, net, vpn, apiUp, webUp, flagged, phone, checks, card, history>>

\* "Pull a release": the prerelease flag now, which moves the latest mark back
\* to an older release; the signed pulled list only from the next release on.
ReleasePulled ==
  /\ \E r \in (1..published) \ flagged : flagged' = flagged \cup {r}
  /\ UNCHANGED <<mode, wifiOnly, vpnOnly, net, vpn, apiUp, webUp, published, patches, lists, phone, checks, card, history>>

NetworkChanges ==
  /\ \E n \in Nets \ {net} : net' = n
  /\ UNCHANGED <<mode, wifiOnly, vpnOnly, vpn, apiUp, webUp, published, patches, flagged, lists, phone, checks, card, history>>

\* A VPN comes or goes. Only VPN only reads it, so it is left alone without that rule.
VpnChanges ==
  /\ vpnOnly
  /\ vpn' = ~vpn
  /\ UNCHANGED <<mode, wifiOnly, vpnOnly, net, apiUp, webUp, published, patches, flagged, lists, phone, checks, card, history>>

\* The API starts or stops answering: a rate limit, its wait running out, an outage.
ApiChanges ==
  /\ API_RETURNS
  /\ apiUp' = ~apiUp
  /\ UNCHANGED <<mode, wifiOnly, vpnOnly, net, vpn, webUp, published, patches, flagged, lists, phone, checks, card, history>>

WebChanges ==
  /\ webUp' = ~webUp
  /\ UNCHANGED <<mode, wifiOnly, vpnOnly, net, vpn, apiUp, published, patches, flagged, lists, phone, checks, card, history>>

DayPasses ==
  /\ recent /\ recent' = FALSE
  /\ UNCHANGED <<mode, wifiOnly, vpnOnly, world, installed, pulledMem, refused, stamp, wait1h, checks, card, history>>

\* One refused file's 24 hours run out; each entry keeps its own time.
RefusedExpires ==
  /\ \E r \in refused : refused' = refused \ {r}
  /\ UNCHANGED <<mode, wifiOnly, vpnOnly, world, installed, pulledMem, recent, stamp, wait1h, checks, card, history>>

HourPasses ==
  /\ wait1h /\ wait1h' = FALSE
  /\ UNCHANGED <<mode, wifiOnly, vpnOnly, world, installed, pulledMem, refused, recent, stamp, checks, card, history>>

\* The verified file changes on disk.
FileGoesBad ==
  /\ file # 0 /\ fileOk /\ session = 0
  /\ fileOk' = FALSE
  /\ UNCHANGED <<mode, wifiOnly, vpnOnly, world, phone, checks, owner, ui, find, file, dl, tapped, session,
                 oldSession, failCode, history>>

Next ==
  \/ YouCheck \/ AppAutoChecks \/ NextCheckStarts
  \/ \E key \in Keys : CheckWorks(key) \/ CheckFails(key)
  \/ YouTapDownload \/ WifiReturns \/ DownloadEnds
  \/ YouTapInstall \/ YouTapInstallOnNotice \/ AppRoutesReady \/ AppAutoInstalls \/ AppRetriesInstall
  \/ AndroidInstalls \/ AndroidFails \/ OldResultArrives \/ ResultLost \/ AppResumes
  \/ YouDismiss \/ YouOpenSettings
  \/ ReleasePublished \/ ReleasePulled
  \/ NetworkChanges \/ VpnChanges \/ ApiChanges \/ WebChanges
  \/ DayPasses \/ RefusedExpires \/ HourPasses \/ FileGoesBad

Spec == Init /\ [][Next]_vars

\* ---- Rules ---------------------------------------------------------------------

\* Maglev never installs a release that a verified signed pulled list it has
\* read (from the API or from github.com) names as pulled.
NeverInstallPulledKnown == ~installedKnownPulled

\* Stronger: no install starts for a release that is pulled at the moment of
\* the recheck, even one only GitHub's prerelease flag marks so far. The API
\* shows the flag; github.com's latest is never a pulled release.
NeverInstallPulled == ~installedPulled

\* A patch release never installs through the github.com fallback: it never
\* holds the latest mark, so the fallback fails closed and asks to check first.
PatchNeverViaFallback == ~patchViaWeb

\* In "Tell me" and "Download, then ask", no install starts without a tap:
\* Install on the card or the notification, or Try again.
NeverInstallWithoutTapInAsk == ~untapped

\* A result for another session never changes the current install's state.
OldResultIgnored == ~staleApplied

\* Every failure, and an install whose answer never came, has a way out: Try
\* again, Check, Open settings, Later, or the card going back to Ready.
Stuck == ui \in {"checkFailed", "downloadFailed", "installFailed"} \/ (ui = "installing" /\ session = 0)
NoSilentDeadEnd ==
  Stuck => ENABLED (YouTapDownload \/ YouTapInstall \/ YouCheck \/ YouOpenSettings \/ YouDismiss \/ AppResumes)

\* Checks never overlap: at most one runs, the others join it or wait.
SingleFlight == Cardinality(running) <= 1

\* The card says Checking only while the check it waits for runs or waits to run.
CheckingIsRunning ==
  ui = "checking" => (owner \in running \cup queue \/ (DESIGN = "joinAcrossKinds" /\ running # {}))

\* Check by hand never ends in an automatic route.
NoStaleRoute == ~staleRoute

\* No download starts against the network rules, tapped or not: never on
\* mobile data under Wi-Fi only, never without a VPN under VPN only, never on
\* mobile data on its own.
NetworkRulesHold == ~ruleBroken

\* A tap on mobile data under Wi-Fi only waits for Wi-Fi; it is not a failure.
WifiOnlyWaits == ~(ui = "downloadFailed" /\ failCode = "blockedWifi")

\* "Couldn't download" always has a find behind it, for Later and Download.
TryAgainHasAFind == ui = "downloadFailed" => find # 0

\* A file that failed its checks is not downloaded again on its own within 24
\* hours, so a bad asset can't loop the download.
NoRefusedAutoDownload == ~refusedAgain

\* The saved time of the last check is always a check that worked, so a failed
\* check never holds the daily check back for a day.
CheckTimeMeansSuccess == (running = {} /\ queue = {} /\ recent) => stamp = "ok"

\* ---- Scopes for the passing runs ----------------------------------------------

\* The network rules off and no VPN.
NoNetRules == ~wifiOnly /\ ~vpnOnly /\ ~vpn

\* Every rule is checked in three passing runs, each with a scope small enough
\* to finish in about a minute. The network rules don't depend on whether
\* GitHub answers or on how many releases there are, and the fallback and
\* pulls don't depend on the network rules.
\*   UpdateHardening.cfg: one release, every network rule, every mode, and
\*     GitHub always answers.
SourcesUp == apiUp /\ webUp
\*   HardeningSources.cfg: one release, every mode, no network rule, and the
\*     API and github.com come and go (NoNetRules above).
\*   HardeningTwoReleases.cfg: two releases (superseded, a signed pull, a
\*     patch beside a normal release), "Install automatically", no network
\*     rule or mobile data, at most one check waiting, no refused file and no
\*     file going bad on disk. The one-release runs check those in full.
TwoReleaseScope == NoNetRules /\ mode = "auto" /\ net # "metered" /\ Cardinality(queue) <= 1
                   /\ refused = {} /\ fileOk

\* What tells states apart in the passing runs (VIEW): every variable but the
\* history only the canaries read (everRefused, autoAfterRefusal, superseded).
\* No action and no rule depends on those, so leaving them out loses nothing.
RulesView == <<mode, wifiOnly, vpnOnly, net, vpn, apiUp, webUp, published, patches, flagged, lists,
               installed, pulledMem, refused, recent, stamp, wait1h,
               ui, owner, running, queue, find, file, fileOk, dl, tapped, session, oldSession, failCode,
               ruleBroken, untapped, installedKnownPulled, installedPulled, staleRoute, refusedAgain,
               staleApplied, patchViaWeb>>

\* Not rules: canaries. TLC breaking each shows a path exists.
\* With API_RETURNS = FALSE: a newer signed release is found and installed through github.com alone.
CanaryNeverUpdates == installed = 0
\* With API_RETURNS = FALSE: a superseded file is dropped and the phone still reaches the newer release.
CanarySupersedeStrands == ~(superseded /\ installed = MaxReleases)
\* After a refused file's entry expires, the daily check downloads that release on its own again.
CanaryRefusedNeverRetried == ~autoAfterRefusal
=============================================================================
