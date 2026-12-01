--------------------------- MODULE UpdateHardening ---------------------------
(* The app's updater from the check to the install, with what 1.2 changes:
   the network rules on a tapped Download, one check at a time for each kind
   of check, the github.com fallback when the GitHub API can't be read, the
   recheck before every install, when the last check counts, a way out of an
   install whose answer never came, a fresh check instead of Try again on a
   find that is gone, and no automatic download loop on a file that failed its
   checks.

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
   manifest. Tampered manifests and bytes are UpdateTrust.tla's job; here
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
     "twoFlights"         a check of the same kind starts beside one in flight.
     "joinAcrossKinds"    Check by hand joins an automatic check in flight, so
                          the automatic run's routing decides what you see.
     "stampOnAttempt"     the time of the last check is saved when a check
                          starts, so a failed check counts as a recent one.
     "noWayOut"           an install whose answer never comes stays on
                          Installing.
     "retryGoneFind"      a download that fails its checks shows
                          "Couldn't download" with Try again, though the find
                          behind it is gone.
     "retryRefused"       a file that failed its checks is downloaded again on
                          its own by the check that follows, and again.
     "autoRetryInstall"   after "Check first", the install retries on its own
                          once GitHub can be read again.
     "keepSessionOnPull"  a check that learns the release is pulled leaves an
                          install session already open with Android.        *)

EXTENDS Naturals, FiniteSets

CONSTANTS
  DESIGN,       \* see above
  MaxReleases,  \* how many newer releases can be published (2 reaches "superseded" and a signed pull)
  API_RETURNS   \* FALSE: api.github.com never answers in this run

Rels == 1..MaxReleases
Modes == {"ask", "download", "auto"}
Nets == {"unmetered", "metered", "offline"}
Kinds == {"auto", "manual"}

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
  flagged,    \* releases pulled: GitHub's prerelease flag, set at the pull, never cleared
  lists,      \* lists[r]: the signed pulled list in release r's manifest (the pulls before r)
  installed,  \* the newest release installed so far (0: the one Maglev started on)
  pulledMem,  \* saved: the union of every verified pulled list read so far, kept for good
  refused,    \* saved: releases whose file failed its checks in the last 24 hours
  recent,     \* saved: the last successful check was less than 24 hours ago
  stamp,      \* what saved that time: "none", "ok" (a check that worked) or "attempt"
  wait1h,     \* an automatic check failed less than an hour ago
  ui,         \* what the Updates card shows
  owner,      \* which kind of check put the card on Checking
  flights,    \* flights[k]: how many checks of kind k run now
  find,       \* the release the card holds (0: none)
  file,       \* the release whose APK is downloaded and verified (0: none)
  fileOk,     \* that file still matches what was verified
  dl,         \* a download is running
  tapped,     \* the running download was started by a tap
  session,    \* "live": Android holds an install session; "none" otherwise
  failCode,   \* why the card shows a failure: "none", "check", "network", "blockedWifi", "blockedVpn", "invalid", "checkFirst", "failed"
  \* history
  ruleBroken, untapped, installedKnownPulled, installedPulled, staleRoute, refusedAgain

vars == <<mode, wifiOnly, vpnOnly, net, vpn, apiUp, webUp, published, flagged, lists,
          installed, pulledMem, refused, recent, stamp, wait1h,
          ui, owner, flights, find, file, fileOk, dl, tapped, session, failCode,
          ruleBroken, untapped, installedKnownPulled, installedPulled, staleRoute, refusedAgain>>

world == <<net, vpn, apiUp, webUp, published, flagged, lists>>
phone == <<installed, pulledMem, refused, recent, stamp, wait1h>>
card  == <<ui, owner, find, file, fileOk, dl, tapped, session, failCode>>
history == <<ruleBroken, untapped, installedKnownPulled, installedPulled, staleRoute, refusedAgain>>

TypeOK ==
  /\ mode \in Modes /\ wifiOnly \in BOOLEAN /\ vpnOnly \in BOOLEAN
  /\ net \in Nets /\ vpn \in BOOLEAN /\ apiUp \in BOOLEAN /\ webUp \in BOOLEAN
  /\ published \in 0..MaxReleases /\ flagged \subseteq Rels
  /\ lists \in [Rels -> SUBSET Rels]
  /\ installed \in 0..MaxReleases /\ pulledMem \subseteq Rels /\ refused \subseteq Rels
  /\ recent \in BOOLEAN /\ stamp \in {"none", "ok", "attempt"} /\ wait1h \in BOOLEAN
  /\ ui \in UiStates /\ owner \in Kinds /\ flights \in [Kinds -> 0..2]
  /\ find \in 0..MaxReleases /\ file \in 0..MaxReleases /\ fileOk \in BOOLEAN
  /\ dl \in BOOLEAN /\ tapped \in BOOLEAN /\ session \in {"none", "live"}
  /\ failCode \in {"none", "check", "network", "blockedWifi", "blockedVpn", "invalid", "checkFirst", "failed"}
  /\ ruleBroken \in BOOLEAN /\ untapped \in BOOLEAN /\ installedKnownPulled \in BOOLEAN
  /\ installedPulled \in BOOLEAN /\ staleRoute \in BOOLEAN /\ refusedAgain \in BOOLEAN

Init ==
  /\ mode \in Modes /\ wifiOnly \in BOOLEAN /\ vpnOnly \in BOOLEAN
  /\ net \in Nets /\ vpn \in BOOLEAN
  /\ apiUp \in (IF API_RETURNS THEN BOOLEAN ELSE {FALSE}) /\ webUp \in BOOLEAN
  /\ published = 0 /\ flagged = {} /\ lists = [r \in Rels |-> {}]
  /\ installed = 0 /\ pulledMem = {} /\ refused = {}
  /\ recent = FALSE /\ stamp = "none" /\ wait1h = FALSE
  /\ ui = "idle" /\ owner = "auto" /\ flights = [k \in Kinds |-> 0]
  /\ find = 0 /\ file = 0 /\ fileOk = TRUE
  /\ dl = FALSE /\ tapped = FALSE /\ session = "none" /\ failCode = "none"
  /\ ruleBroken = FALSE /\ untapped = FALSE /\ installedKnownPulled = FALSE
  /\ installedPulled = FALSE /\ staleRoute = FALSE /\ refusedAgain = FALSE

Max(S) == IF S = {} THEN 0 ELSE CHOOSE x \in S : \A y \in S : y <= x
HasFallback == DESIGN # "noFallback"
Online == net # "offline"
Running == {k \in Kinds : flights[k] > 0}

\* ---- What each host shows ------------------------------------------------------

\* The release github.com marks latest: the newest one not flagged. 0 when every
\* newer one is pulled: the mark is back on the release this phone runs, or an
\* older one, whose manifest offers nothing newer.
Latest == Max((1..published) \ flagged)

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

\* A check starts. With one of the same kind already running, the caller joins
\* it and no second request goes out. Check by hand never joins an automatic
\* check: it starts its own. ("twoFlights" starts a second of the same kind;
\* "joinAcrossKinds" joins whatever runs.)
StartFlight(k) ==
  IF DESIGN = "joinAcrossKinds" /\ Running # {} THEN UNCHANGED flights
  ELSE IF flights[k] > 0 /\ DESIGN # "twoFlights" THEN UNCHANGED flights
  ELSE flights' = [flights EXCEPT ![k] = IF @ < 2 THEN @ + 1 ELSE @]

\* Records a download starting, and whether it broke a network rule.
NoteStart(tap) ==
  ruleBroken' = (ruleBroken \/ (wifiOnly /\ net # "unmetered") \/ (vpnOnly /\ ~vpn)
                            \/ (~tap /\ net # "unmetered") \/ ~Online)

\* How a check's result shows on the card. Only an automatic run routes: by
\* mode, then by network. A release whose file failed its checks in the last
\* 24 hours is not downloaded on its own again; it waits for a tap.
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

\* The find is gone (its file failed its checks, or a recheck says pulled or
\* superseded): forget it and its file and check again at once, instead of
\* offering Try again on something that is no longer there.
DropAndRecheck ==
  /\ find' = 0 /\ file' = 0 /\ fileOk' = TRUE /\ session' = "none"
  /\ ui' = "checking" /\ owner' = "auto" /\ failCode' = "none"
  /\ StartFlight("auto")

\* ---- Checks --------------------------------------------------------------------

\* A check starts: by hand (Check, or Check again on the card) or the daily
\* automatic one when the network rules allow and its waits are over. From a
\* card holding a find, the check runs behind the card.
StartCheck(k) ==
  /\ ui \in Settled \cup Holding
  /\ IF ui \in Settled
       THEN ui' = "checking" /\ owner' = k /\ failCode' = "none"
       ELSE UNCHANGED <<ui, owner, failCode>>
  /\ StartFlight(k)
  /\ IF DESIGN = "stampOnAttempt"
       THEN recent' = TRUE /\ stamp' = "attempt"
       ELSE UNCHANGED <<recent, stamp>>
  /\ UNCHANGED <<mode, wifiOnly, vpnOnly, world, installed, pulledMem, refused, wait1h,
                 find, file, fileOk, dl, tapped, session, history>>

YouCheck == StartCheck("manual")

AppAutoChecks ==
  /\ ~recent /\ ~wait1h
  /\ Online /\ (wifiOnly => net = "unmetered") /\ (vpnOnly => vpn)
  /\ StartCheck("auto")

\* A check comes back with a result, from the API or, when the API can't be
\* read, from github.com. The card's Checking belongs to the run that put it
\* there; another run's result only updates the saved pulled list (and takes
\* away a pulled release). The time is saved only by a check that worked; a
\* github.com read that offers nothing doesn't count, because a patch release
\* never holds the latest mark and can't be seen there.
CheckWorks(k) ==
  /\ k \in Running /\ CanRead
  /\ LET mem == ReadMem
         p == ReadPick(mem)
         gone == find # 0 /\ (find \in mem \/ (apiUp /\ find \in flagged))
         mine == ui = "checking" /\ (owner = k \/ DESIGN = "joinAcrossKinds")
         counts == apiUp \/ p # 0
     IN /\ flights' = [flights EXCEPT ![k] = @ - 1]
        /\ pulledMem' = mem
        /\ IF counts
             THEN recent' = TRUE /\ stamp' = "ok" /\ wait1h' = FALSE
             ELSE recent' = recent /\ stamp' = stamp /\ wait1h' = (wait1h \/ k = "auto")
        /\ IF mine \/ (ui \in Holding /\ p # find)
             THEN \* the result shows: a new find, or the card's find replaced
                  /\ Show(Present(k, p)) /\ UNCHANGED session
                  /\ owner' = owner
                  \* Check by hand that ends in an automatic route: the joined case
                  /\ staleRoute' = (staleRoute \/ (ui = "checking" /\ owner = "manual" /\ k = "auto"
                                                   /\ Present(k, p).ui \in {"waiting", "downloading", "waitingForWifi"}))
           ELSE IF ~gone \/ ui = "downloading" \/ DESIGN = "keepSessionOnPull"
             THEN UNCHANGED <<card, ruleBroken, staleRoute, refusedAgain>>   \* the card stays
           ELSE \* the card moved on meanwhile, but its release is pulled: the file goes and an open session is abandoned
                /\ Show(Present("manual", p)) /\ session' = "none"
                /\ UNCHANGED <<owner, staleRoute>>
  /\ UNCHANGED <<mode, wifiOnly, vpnOnly, world, installed, refused, untapped, installedKnownPulled, installedPulled>>

\* Neither host can be read. The card says so, with when to try again when
\* GitHub said how long to wait. A failed automatic check may run again after an hour.
CheckFails(k) ==
  /\ k \in Running /\ ~CanRead
  /\ flights' = [flights EXCEPT ![k] = @ - 1]
  /\ LET mine == ui = "checking" /\ (owner = k \/ DESIGN = "joinAcrossKinds")
     IN /\ ui' = IF mine THEN "checkFailed" ELSE ui
        /\ failCode' = IF mine THEN "check" ELSE failCode
  /\ wait1h' = (wait1h \/ k = "auto")
  /\ UNCHANGED <<mode, wifiOnly, vpnOnly, world, installed, pulledMem, refused, recent, stamp,
                 owner, find, file, fileOk, dl, tapped, session, history>>

\* ---- Downloads -----------------------------------------------------------------

\* Download (or Try again). The network rules cover a tapped download too:
\* Wi-Fi only on mobile data waits for Wi-Fi like the automatic path; VPN only
\* without a VPN fails with a way to open the setting.
YouTapDownload ==
  /\ ui \in {"available", "waiting", "waitingForWifi", "downloadFailed"} /\ find # 0 /\ ~dl
  /\ IF ~Online
       THEN ui' = "downloadFailed" /\ failCode' = "network" /\ UNCHANGED <<dl, tapped, ruleBroken>>
     ELSE IF wifiOnly /\ net = "metered"
       THEN IF DESIGN = "blockedFails"
              THEN ui' = "downloadFailed" /\ failCode' = "blockedWifi" /\ UNCHANGED <<dl, tapped, ruleBroken>>
              ELSE ui' = "waitingForWifi" /\ failCode' = "none" /\ UNCHANGED <<dl, tapped, ruleBroken>>
     ELSE IF vpnOnly /\ ~vpn
       THEN ui' = "downloadFailed" /\ failCode' = "blockedVpn" /\ UNCHANGED <<dl, tapped, ruleBroken>>
     ELSE ui' = "downloading" /\ failCode' = "none" /\ dl' = TRUE /\ tapped' = TRUE /\ NoteStart(TRUE)
  /\ UNCHANGED <<mode, wifiOnly, vpnOnly, world, phone, owner, flights, find, file, fileOk, session,
                 untapped, installedKnownPulled, installedPulled, staleRoute, refusedAgain>>

\* Wi-Fi is back (and a VPN, when the rules ask for one) while the card waits for it.
WifiReturns ==
  /\ ui = "waitingForWifi" /\ AutoNetOk /\ ~dl
  /\ DESIGN # "retryRefused" => find \notin refused
  /\ ui' = "downloading" /\ dl' = TRUE /\ tapped' = FALSE /\ NoteStart(FALSE)
  /\ refusedAgain' = (refusedAgain \/ find \in refused)
  /\ UNCHANGED <<mode, wifiOnly, vpnOnly, world, phone, owner, flights, find, file, fileOk, session, failCode,
                 untapped, installedKnownPulled, installedPulled, staleRoute>>

\* The download ends: complete and verified, cut off, or the bytes fail their
\* checks (wrong size, SHA-256 or signer) or come back with a code that drops
\* the find. A release whose file failed its checks is remembered for 24 hours.
DownloadEnds ==
  /\ dl
  /\ dl' = FALSE /\ tapped' = FALSE
  /\ \/ /\ Online
        /\ ui' = "ready" /\ file' = find /\ fileOk' = TRUE /\ failCode' = "none"
        /\ UNCHANGED <<owner, flights, find, session, refused>>
     \/ /\ ui' = "downloadFailed" /\ failCode' = "network"
        /\ UNCHANGED <<owner, flights, find, file, fileOk, session, refused>>
     \/ /\ refused' = refused \cup {find}
        /\ IF DESIGN = "retryGoneFind"
             THEN /\ ui' = "downloadFailed" /\ failCode' = "invalid"
                  /\ find' = 0 /\ file' = 0 /\ fileOk' = TRUE
                  /\ UNCHANGED <<owner, flights, session>>
             ELSE DropAndRecheck
  /\ UNCHANGED <<mode, wifiOnly, vpnOnly, world, installed, pulledMem, recent, stamp, wait1h, history>>

\* ---- Installs ------------------------------------------------------------------

\* Every install checks the release again first, then verifies the file, then
\* opens a session with Android.
\*   API readable: still the pick, not pulled (signed lists or the flag).
\*   Else github.com: its manifest verifies, doesn't list the release as
\*     pulled, and its tag is this very release. A pulled release never holds
\*     the latest mark, so this path never lets a pulled one through.
\*   Else, or when github.com's latest is another release: "Check first", with
\*     a plain message and when to retry.
Install(byTap) ==
  /\ find # 0 /\ file = find /\ ~dl /\ session = "none"
  /\ LET viaApi == Online /\ apiUp
         viaWeb == Online /\ ~apiUp /\ webUp /\ HasFallback
         mem == IF viaApi THEN MemApi ELSE IF viaWeb THEN MemWeb ELSE pulledMem
         webOk == IF DESIGN = "fallbackNotNewer" THEN Latest <= find ELSE Latest = find
         verdict ==
           IF viaApi THEN (IF find \in mem \/ find \in flagged \/ PickApi(mem) # find THEN "drop" ELSE "ok")
           ELSE IF viaWeb THEN (IF find \in mem THEN "drop" ELSE IF webOk THEN "ok" ELSE "wait")
           ELSE "wait"
     IN /\ pulledMem' = mem
        /\ IF verdict = "drop" \/ (verdict = "ok" /\ ~fileOk)
             THEN DropAndRecheck /\ UNCHANGED <<untapped, installedPulled>>
           ELSE IF verdict = "wait"
             THEN /\ ui' = "installFailed" /\ failCode' = "checkFirst"
                  /\ UNCHANGED <<owner, flights, find, file, fileOk, session, untapped, installedPulled>>
           ELSE /\ ui' = "installing" /\ session' = "live" /\ failCode' = "none"
                /\ untapped' = (untapped \/ (~byTap /\ mode # "auto"))
                /\ installedPulled' = (installedPulled \/ find \in flagged)
                /\ UNCHANGED <<owner, flights, find, file, fileOk>>
  /\ UNCHANGED <<mode, wifiOnly, vpnOnly, world, installed, refused, recent, stamp, wait1h, dl, tapped,
                 ruleBroken, installedKnownPulled, staleRoute, refusedAgain>>

\* Install on the card, on the "ready" notification, or Try again after a failed install.
YouTapInstall ==
  /\ ui \in {"ready", "readyAsk", "installFailed"}
  /\ Install(TRUE)

\* A downloaded file: "Install automatically" installs it on its own; every
\* other mode asks.
AppRoutesReady ==
  /\ ui = "ready"
  /\ \/ mode = "auto" /\ Install(FALSE)
     \/ /\ ui' = "readyAsk"
        /\ UNCHANGED <<mode, wifiOnly, vpnOnly, world, phone, owner, flights, find, file, fileOk, dl, tapped,
                       session, failCode, history>>

\* "Install automatically", waiting on the card for a quiet moment.
AppAutoInstalls ==
  /\ ui = "readyAsk" /\ mode = "auto"
  /\ Install(FALSE)

\* "autoRetryInstall" only: after "Check first", the install tries again on its own.
AppRetriesInstall ==
  /\ DESIGN = "autoRetryInstall"
  /\ ui = "installFailed" /\ failCode = "checkFirst" /\ Online /\ (apiUp \/ webUp)
  /\ Install(FALSE)

\* Android installs the release: Maglev restarts on the new version.
AndroidInstalls ==
  /\ session = "live"
  /\ installed' = find
  /\ installedKnownPulled' = (installedKnownPulled \/ find \in pulledMem)
  /\ ui' = "idle" /\ owner' = "auto" /\ flights' = [k \in Kinds |-> 0]
  /\ find' = 0 /\ file' = 0 /\ fileOk' = TRUE
  /\ dl' = FALSE /\ tapped' = FALSE /\ session' = "none" /\ failCode' = "none"
  /\ UNCHANGED <<mode, wifiOnly, vpnOnly, world, pulledMem, refused, recent, stamp, wait1h,
                 ruleBroken, untapped, installedPulled, staleRoute, refusedAgain>>

\* Android refuses for now, or you cancel its confirm screen. The file stays for Try again.
AndroidFails ==
  /\ session = "live"
  /\ session' = "none" /\ ui' = "installFailed" /\ failCode' = "failed"
  /\ UNCHANGED <<mode, wifiOnly, vpnOnly, world, phone, owner, flights, find, file, fileOk, dl, tapped, history>>

\* The session ends but its answer never reaches the app.
ResultLost ==
  /\ session = "live"
  /\ session' = "none"
  /\ UNCHANGED <<mode, wifiOnly, vpnOnly, world, phone, owner, flights, ui, find, file, fileOk, dl, tapped,
                 failCode, history>>

\* Maglev comes back to the front on Installing with no live session: the card
\* goes back to Ready, asking, and says the install didn't finish.
AppResumes ==
  /\ DESIGN # "noWayOut"
  /\ ui = "installing" /\ session = "none"
  /\ ui' = "readyAsk"
  /\ UNCHANGED <<mode, wifiOnly, vpnOnly, world, phone, owner, flights, find, file, fileOk, dl, tapped,
                 session, failCode, history>>

\* ---- Leaving a failure --------------------------------------------------------

\* "Later" closes a failure card.
YouDismiss ==
  /\ \/ ui = "downloadFailed" /\ find # 0 /\ ui' = "available"
     \/ ui = "installFailed" /\ ui' = IF file # 0 THEN "readyAsk" ELSE "idle"
     \/ ui = "checkFailed" /\ ui' = "idle"
  /\ failCode' = "none"
  /\ UNCHANGED <<mode, wifiOnly, vpnOnly, world, phone, owner, flights, find, file, fileOk, dl, tapped,
                 session, history>>

\* "Open settings" on a download VPN only blocked: you turn the rule off.
YouOpenSettings ==
  /\ ui = "downloadFailed" /\ failCode = "blockedVpn" /\ vpnOnly
  /\ vpnOnly' = FALSE
  /\ UNCHANGED <<mode, wifiOnly, world, phone, flights, card, history>>

\* ---- The world -----------------------------------------------------------------

ReleasePublished ==
  /\ published < MaxReleases
  /\ published' = published + 1
  /\ lists' = [lists EXCEPT ![published + 1] = flagged]
  /\ UNCHANGED <<mode, wifiOnly, vpnOnly, net, vpn, apiUp, webUp, flagged, phone, flights, card, history>>

\* "Pull a release": the prerelease flag now, which moves the latest mark back
\* to an older release; the signed pulled list only from the next release on.
ReleasePulled ==
  /\ \E r \in (1..published) \ flagged : flagged' = flagged \cup {r}
  /\ UNCHANGED <<mode, wifiOnly, vpnOnly, net, vpn, apiUp, webUp, published, lists, phone, flights, card, history>>

NetworkChanges ==
  /\ \E n \in Nets \ {net} : net' = n
  /\ UNCHANGED <<mode, wifiOnly, vpnOnly, vpn, apiUp, webUp, published, flagged, lists, phone, flights, card, history>>

VpnChanges ==
  /\ vpn' = ~vpn
  /\ UNCHANGED <<mode, wifiOnly, vpnOnly, net, apiUp, webUp, published, flagged, lists, phone, flights, card, history>>

\* The API starts or stops answering: a rate limit, its wait running out, an outage.
ApiChanges ==
  /\ API_RETURNS
  /\ apiUp' = ~apiUp
  /\ UNCHANGED <<mode, wifiOnly, vpnOnly, net, vpn, webUp, published, flagged, lists, phone, flights, card, history>>

WebChanges ==
  /\ webUp' = ~webUp
  /\ UNCHANGED <<mode, wifiOnly, vpnOnly, net, vpn, apiUp, published, flagged, lists, phone, flights, card, history>>

\* A day goes by: the last check is old, and a refused file may be tried again.
DayPasses ==
  /\ recent \/ refused # {}
  /\ recent' = FALSE /\ refused' = {}
  /\ UNCHANGED <<mode, wifiOnly, vpnOnly, world, installed, pulledMem, stamp, wait1h, flights, card, history>>

HourPasses ==
  /\ wait1h /\ wait1h' = FALSE
  /\ UNCHANGED <<mode, wifiOnly, vpnOnly, world, installed, pulledMem, refused, recent, stamp, flights, card, history>>

\* The verified file changes on disk.
FileGoesBad ==
  /\ file # 0 /\ fileOk /\ session = "none"
  /\ fileOk' = FALSE
  /\ UNCHANGED <<mode, wifiOnly, vpnOnly, world, phone, owner, flights, ui, find, file, dl, tapped, session,
                 failCode, history>>

Next ==
  \/ YouCheck \/ AppAutoChecks
  \/ \E k \in Kinds : CheckWorks(k) \/ CheckFails(k)
  \/ YouTapDownload \/ WifiReturns \/ DownloadEnds
  \/ YouTapInstall \/ AppRoutesReady \/ AppAutoInstalls \/ AppRetriesInstall
  \/ AndroidInstalls \/ AndroidFails \/ ResultLost \/ AppResumes
  \/ YouDismiss \/ YouOpenSettings
  \/ ReleasePublished \/ ReleasePulled
  \/ NetworkChanges \/ VpnChanges \/ ApiChanges \/ WebChanges
  \/ DayPasses \/ HourPasses \/ FileGoesBad

Spec == Init /\ [][Next]_vars

\* ---- Rules ---------------------------------------------------------------------

\* Maglev never installs a release that a verified signed pulled list it has
\* read (from the API or from github.com) names as pulled.
NeverInstallPulledKnown == ~installedKnownPulled

\* Stronger: no install starts for a release that is pulled at the moment of
\* the recheck, even one only GitHub's prerelease flag marks so far. The API
\* shows the flag; github.com's latest is never a pulled release.
NeverInstallPulled == ~installedPulled

\* In "Tell me" and "Download, then ask", no install starts without a tap:
\* Install on the card or the notification, or Try again.
NeverInstallWithoutTapInAsk == ~untapped

\* Every failure, and an install whose answer never came, has a way out: Try
\* again, Check, Open settings, Later, or the card going back to Ready.
Stuck == ui \in {"checkFailed", "downloadFailed", "installFailed"} \/ (ui = "installing" /\ session = "none")
NoSilentDeadEnd ==
  Stuck => ENABLED (YouTapDownload \/ YouTapInstall \/ YouCheck \/ YouOpenSettings \/ YouDismiss \/ AppResumes)

\* At most one check of each kind runs at a time; a second caller of the same kind joins it.
SingleFlight == \A k \in Kinds : flights[k] <= 1

\* The card says Checking only while the check that put it there runs.
CheckingIsRunning == ui = "checking" => (owner \in Running \/ (DESIGN = "joinAcrossKinds" /\ Running # {}))

\* Check by hand never ends in an automatic route: only the run that produced
\* a find routes it, and a check by hand never routes.
NoStaleRoute == ~staleRoute

\* No download starts against the network rules, tapped or not: never on
\* mobile data under Wi-Fi only, never without a VPN under VPN only, never on
\* mobile data on its own.
NetworkRulesHold == ~ruleBroken

\* A tap on mobile data under Wi-Fi only waits for Wi-Fi; it is not a failure.
WifiOnlyWaits == ~(ui = "downloadFailed" /\ failCode = "blockedWifi")

\* Try again on a failed download always has a find behind it.
TryAgainHasAFind == ui = "downloadFailed" => find # 0

\* A file that failed its checks is not downloaded again on its own within 24
\* hours, so a bad asset can't loop the download.
NoRefusedAutoDownload == ~refusedAgain

\* The saved time of the last check is always a check that worked, so a failed
\* check never holds the daily check back for a day.
CheckTimeMeansSuccess == (Running = {} /\ recent) => stamp = "ok"

\* Not a rule: run with API_RETURNS = FALSE, TLC breaking this shows that a
\* newer signed release is still found and installed through github.com alone.
CanaryNeverUpdates == installed = 0
=============================================================================
