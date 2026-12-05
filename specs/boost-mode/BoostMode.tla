------------------------------- MODULE BoostMode -------------------------------
(* Boost: a link download split into parts, some fetched over Wi-Fi and some over
   mobile data at the same time (issue #515). Design:
   handbook/designs/boost-mode.md.

   Three actors move independently:
   - Android: a VPN comes up or goes down, the phone starts or stops roaming,
     mobile data comes and goes, and Android may close Maglev at any moment.
   - Kotlin (BoostController): it hears about those changes a little later,
     on its own thread, and then requests or releases mobile data and tells
     Rust which network handle to use (0 for none).
   - Rust: each part runs in its own task. A mobile part connects, downloads
     and finishes, or the server refuses it (403) because the link only works
     from one address.

   The rules that matter:
   - Once Kotlin has heard that a VPN is on, or that the phone is roaming,
     nothing of Maglev's is left on mobile data. A socket bound to mobile data
     goes around the VPN, so this is the rule that keeps your address hidden.
   - The mobile data used never goes past the limit, even when Android closes
     Maglev between using bytes and writing the count down.
   - One part is never written by two tasks: after a 403 the mobile task stops
     before Wi-Fi takes the part.
   - When nothing is downloading, Maglev holds no request for mobile data.
   - A torrent opens extra peers over mobile data for downloading only:
     nothing is uploaded over mobile data, no peer connects in over it, and
     a private torrent never uses it. *)

EXTENDS Naturals, FiniteSets

CONSTANTS
  Parts,      \* parts of one link download, e.g. {"p1", "p2"}
  Cap,        \* the mobile data limit, in units
  Lease,      \* units written down as used before a task may spend them
  MaxDeaths,  \* how many times Android may close Maglev in one run
  DESIGN      \* "shipped", or a rejected design named in its .cfg

VARIABLES
  app,        \* "up" or "dead"
  deaths,     \* times Android closed Maglev so far
  vpn,        \* a VPN is the default network (Android's truth)
  roaming,    \* the phone is roaming (Android's truth)
  cellUp,     \* a mobile data network is available to Maglev
  pending,    \* Android changed something Kotlin has not acted on yet
  req,        \* Kotlin holds a requestNetwork for mobile data
  handleOn,   \* Rust has a mobile network handle: new mobile parts may start
  wifi,       \* per part: "none" or "run", a Wi-Fi task writing it
  cell,       \* per part: "none", "connecting", "run" or "stopping"
  done,       \* per part: finished and saved (on disk)
  locked,     \* the download answered 403 on mobile data: Wi-Fi only from now (on disk)
  used,       \* units really spent on mobile data, across restarts (what the carrier counts)
  saved,      \* the count on disk
  lease,      \* units written down as used but not spent yet (memory)
  mem,        \* the in-memory count, used only by the rejected "countAfterSpend" design
  tpeer,      \* a torrent's extra peer on mobile data: "none", "connecting", "run" or "stopping"
  tFinished,  \* the torrent has every piece it wants (seeding only)
  tPrivate,   \* the torrent has the private flag
  upMobile    \* some upload went out over mobile data (to a mobile peer, or a peer that connected in over it)

vars == <<app, deaths, vpn, roaming, cellUp, pending, req, handleOn, wifi, cell,
          done, locked, used, saved, lease, mem, tpeer, tFinished, tPrivate, upMobile>>

\* The torrent's variables, for the actions that do not touch them.
TVars == <<tpeer, tFinished, tPrivate, upMobile>>

TypeOK ==
  /\ app \in {"up", "dead"}
  /\ deaths \in 0..MaxDeaths
  /\ vpn \in BOOLEAN /\ roaming \in BOOLEAN /\ cellUp \in BOOLEAN
  /\ pending \in BOOLEAN /\ req \in BOOLEAN /\ handleOn \in BOOLEAN
  /\ wifi \in [Parts -> {"none", "run"}]
  /\ cell \in [Parts -> {"none", "connecting", "run", "stopping"}]
  /\ done \in [Parts -> BOOLEAN]
  /\ locked \in BOOLEAN
  /\ used \in Nat /\ saved \in 0..Cap /\ lease \in 0..Lease /\ mem \in Nat
  /\ tpeer \in {"none", "connecting", "run", "stopping"}
  /\ tFinished \in BOOLEAN /\ tPrivate \in BOOLEAN /\ upMobile \in BOOLEAN

Init ==
  /\ app = "up" /\ deaths = 0
  /\ vpn = FALSE /\ roaming = FALSE /\ cellUp = TRUE
  /\ pending = TRUE                \* Kotlin acts once at start
  /\ req = FALSE /\ handleOn = FALSE
  /\ wifi = [p \in Parts |-> "none"]
  /\ cell = [p \in Parts |-> "none"]
  /\ done = [p \in Parts |-> FALSE]
  /\ locked = FALSE
  /\ used = 0 /\ saved = 0 /\ lease = 0 /\ mem = 0
  /\ tpeer = "none" /\ tFinished = FALSE /\ tPrivate \in BOOLEAN /\ upMobile = FALSE

\* What the engine reports as "something Boost may help": a link download with
\* parts left that is not locked to Wi-Fi, or a torrent still downloading that
\* is not private. Seeding only does not count.
LinkWants == (\E p \in Parts : ~done[p]) /\ ~locked
TorrentWants == ~tFinished /\ ~tPrivate
Active == LinkWants \/ TorrentWants

CapHit ==
  IF DESIGN = "countAfterSpend" THEN mem >= Cap
  ELSE saved = Cap /\ lease = 0

\* The mobile tasks a kill reaches. The shipped design registers a task under
\* the registry lock in the same step that reads the handle, so a task still
\* connecting is reached too. The rejected one registers it once it is open.
Killable == IF DESIGN = "registerAfterConnect" THEN {"run"} ELSE {"connecting", "run"}

Kill(c) == [p \in Parts |-> IF c[p] \in Killable THEN "stopping" ELSE c[p]]
KillPeer(t) == IF t \in Killable THEN "stopping" ELSE t

Keep == <<deaths, vpn, roaming, cellUp>>

-----------------------------------------------------------------------------
\* Android

VpnChanges ==
  /\ vpn' = ~vpn /\ pending' = TRUE
  /\ UNCHANGED <<app, deaths, roaming, cellUp, req, handleOn, wifi, cell, done, locked, used, saved, lease, mem>>
  /\ UNCHANGED TVars

RoamingChanges ==
  /\ roaming' = ~roaming /\ pending' = TRUE
  /\ UNCHANGED <<app, deaths, vpn, cellUp, req, handleOn, wifi, cell, done, locked, used, saved, lease, mem>>
  /\ UNCHANGED TVars

\* Mobile data goes away (signal lost, data turned off) or comes back.
\* Losing it breaks the sockets on it (CellSocketBreaks).
CellChanges ==
  /\ cellUp' = ~cellUp /\ pending' = TRUE
  /\ UNCHANGED <<app, deaths, vpn, roaming, req, handleOn, wifi, cell, done, locked, used, saved, lease, mem>>
  /\ UNCHANGED TVars

CellSocketBreaks(p) ==
  /\ ~cellUp
  /\ cell[p] \in {"connecting", "run"}
  /\ cell' = [cell EXCEPT ![p] = "none"]
  /\ UNCHANGED <<app, deaths, vpn, roaming, cellUp, pending, req, handleOn, wifi, done, locked, used, saved, lease, mem>>
  /\ UNCHANGED TVars

\* Android closes Maglev. Memory and sockets go; the request for mobile data
\* is dropped by Android with the process. Disk (done, locked, saved) stays,
\* and so do the bytes already spent.
AndroidKills ==
  /\ app = "up" /\ deaths < MaxDeaths
  /\ app' = "dead" /\ deaths' = deaths + 1
  /\ wifi' = [p \in Parts |-> "none"]
  /\ cell' = [p \in Parts |-> "none"]
  /\ req' = FALSE /\ handleOn' = FALSE /\ lease' = 0
  /\ tpeer' = "none"
  /\ UNCHANGED <<vpn, roaming, cellUp, pending, done, locked, used, saved, mem>>
  /\ UNCHANGED <<tFinished, tPrivate, upMobile>>

\* The service restarts (START_STICKY). Kotlin acts again from scratch.
Restart ==
  /\ app = "dead"
  /\ app' = "up" /\ pending' = TRUE
  /\ mem' = IF DESIGN = "countAfterSpend" THEN saved ELSE mem
  /\ UNCHANGED <<deaths, vpn, roaming, cellUp, req, handleOn, wifi, cell, done, locked, used, saved, lease>>
  /\ UNCHANGED TVars

-----------------------------------------------------------------------------
\* Kotlin: BoostController.evaluate, one step under its lock. It reads what
\* Android last told it and the engine's "limit reached" flag, then requests
\* or releases mobile data and sets Rust's handle. Turning the handle off
\* kills every registered mobile task in the same call (nativeSetBoostNetwork(0)).

KotlinActs ==
  /\ app = "up" /\ pending
  /\ LET want == Active /\ ~vpn /\ ~roaming /\ ~CapHit
         on   == want /\ cellUp
     IN /\ req' = want
        /\ handleOn' = on
        /\ cell' = IF ~on /\ DESIGN # "clearOnly" THEN Kill(cell) ELSE cell
        /\ tpeer' = IF ~on /\ DESIGN # "clearOnly" THEN KillPeer(tpeer) ELSE tpeer
  /\ pending' = FALSE
  /\ UNCHANGED <<app, deaths, vpn, roaming, cellUp, wifi, done, locked, used, saved, lease, mem>>
  /\ UNCHANGED <<tFinished, tPrivate, upMobile>>

\* Rust tells Kotlin when the limit is reached, the download is locked to
\* Wi-Fi or nothing is left to boost (the last torrent finished), so Kotlin
\* re-evaluates (the status poll).
Owed == (handleOn \/ req) /\ (CapHit \/ ~Active)

EngineAsks ==
  /\ app = "up" /\ ~pending /\ Owed
  /\ pending' = TRUE
  /\ UNCHANGED <<app, deaths, vpn, roaming, cellUp, req, handleOn, wifi, cell, done, locked, used, saved, lease, mem>>
  /\ UNCHANGED TVars

-----------------------------------------------------------------------------
\* Rust: the parts

WifiStart(p) ==
  /\ app = "up" /\ ~done[p]
  /\ wifi[p] = "none" /\ cell[p] = "none"
  /\ wifi' = [wifi EXCEPT ![p] = "run"]
  /\ UNCHANGED <<app, deaths, vpn, roaming, cellUp, pending, req, handleOn, cell, done, locked, used, saved, lease, mem>>
  /\ UNCHANGED TVars

WifiFinishes(p) ==
  /\ wifi[p] = "run"
  /\ wifi' = [wifi EXCEPT ![p] = "none"]
  /\ done' = [done EXCEPT ![p] = TRUE]
  /\ UNCHANGED <<app, deaths, vpn, roaming, cellUp, pending, req, handleOn, cell, locked, used, saved, lease, mem>>
  /\ UNCHANGED TVars

\* A part starts on mobile data: reads the handle and registers itself in one
\* step (the registry lock), then connects. Registration is also refused once
\* the limit is used up, before Kotlin has heard about it.
CellStart(p) ==
  /\ app = "up" /\ handleOn /\ ~locked /\ ~done[p] /\ ~CapHit
  /\ wifi[p] = "none" /\ cell[p] = "none"
  /\ cell' = [cell EXCEPT ![p] = "connecting"]
  /\ UNCHANGED <<app, deaths, vpn, roaming, cellUp, pending, req, handleOn, wifi, done, locked, used, saved, lease, mem>>
  /\ UNCHANGED TVars

CellOpens(p) ==
  /\ cell[p] = "connecting"
  /\ cell' = [cell EXCEPT ![p] = "run"]
  /\ UNCHANGED <<app, deaths, vpn, roaming, cellUp, pending, req, handleOn, wifi, done, locked, used, saved, lease, mem>>
  /\ UNCHANGED TVars

\* Before spending, write units down as used (fsync, then rename). The
\* rejected design counts in memory and writes the count down later.
Reserve ==
  /\ app = "up" /\ DESIGN # "countAfterSpend"
  /\ lease = 0 /\ saved < Cap
  /\ LET n == IF Cap - saved < Lease THEN Cap - saved ELSE Lease
     IN /\ saved' = saved + n
        /\ lease' = n
  /\ UNCHANGED <<app, deaths, vpn, roaming, cellUp, pending, req, handleOn, wifi, cell, done, locked, used, mem>>
  /\ UNCHANGED TVars

CellSpends(p) ==
  /\ cell[p] = "run"
  /\ IF DESIGN = "countAfterSpend"
       THEN /\ mem < Cap
            /\ mem' = mem + 1
            /\ UNCHANGED lease
       ELSE /\ lease > 0
            /\ lease' = lease - 1
            /\ UNCHANGED mem
  /\ used' = used + 1
  /\ UNCHANGED <<app, deaths, vpn, roaming, cellUp, pending, req, handleOn, wifi, cell, done, locked, saved>>
  /\ UNCHANGED TVars

\* The rejected design writes its in-memory count down every so often.
SaveCount ==
  /\ app = "up" /\ DESIGN = "countAfterSpend"
  /\ saved # mem /\ mem <= Cap
  /\ saved' = mem
  /\ UNCHANGED <<app, deaths, vpn, roaming, cellUp, pending, req, handleOn, wifi, cell, done, locked, used, lease, mem>>
  /\ UNCHANGED TVars

CellFinishes(p) ==
  /\ cell[p] = "run"
  /\ cell' = [cell EXCEPT ![p] = "none"]
  /\ done' = [done EXCEPT ![p] = TRUE]
  /\ UNCHANGED <<app, deaths, vpn, roaming, cellUp, pending, req, handleOn, wifi, locked, used, saved, lease, mem>>
  /\ UNCHANGED TVars

\* The server refuses the part on mobile data: the link works from one address
\* only. The download is locked to Wi-Fi (written to its sidecar), and every
\* mobile task of it is told to stop. The part goes back to the queue only once
\* its task has stopped. The rejected design hands it to Wi-Fi at once.
Cell403(p) ==
  /\ cell[p] = "run"
  /\ locked' = TRUE
  /\ LET c == [q \in Parts |-> IF cell[q] \in {"connecting", "run"} THEN "stopping" ELSE cell[q]]
     IN IF DESIGN = "handOverAtOnce"
          THEN /\ cell' = c
               /\ wifi' = [wifi EXCEPT ![p] = "run"]
          ELSE /\ cell' = c
               /\ UNCHANGED wifi
  /\ UNCHANGED <<app, deaths, vpn, roaming, cellUp, pending, req, handleOn, done, used, saved, lease, mem>>
  /\ UNCHANGED TVars

\* A told-to-stop task stops at its next await and drops its socket.
CellStops(p) ==
  /\ cell[p] = "stopping"
  /\ cell' = [cell EXCEPT ![p] = "none"]
  /\ UNCHANGED <<app, deaths, vpn, roaming, cellUp, pending, req, handleOn, wifi, done, locked, used, saved, lease, mem>>
  /\ UNCHANGED TVars


-----------------------------------------------------------------------------
\* Rust: a torrent's extra peer on mobile data. librqbit dials it through
\* Boost's relay, so it registers, is killed and is counted exactly like a
\* link part. It is only for downloading: Maglev never unchokes it, never
\* serves its requests, and refuses a peer that connects in over mobile data.

TorrentPeerStart ==
  /\ app = "up" /\ handleOn /\ ~CapHit
  /\ ~tPrivate /\ ~tFinished
  /\ tpeer = "none"
  /\ tpeer' = "connecting"
  /\ UNCHANGED <<app, deaths, vpn, roaming, cellUp, pending, req, handleOn, wifi, cell, done, locked, used, saved, lease, mem>>
  /\ UNCHANGED <<tFinished, tPrivate, upMobile>>

TorrentPeerOpens ==
  /\ tpeer = "connecting"
  /\ tpeer' = "run"
  /\ UNCHANGED <<app, deaths, vpn, roaming, cellUp, pending, req, handleOn, wifi, cell, done, locked, used, saved, lease, mem>>
  /\ UNCHANGED <<tFinished, tPrivate, upMobile>>

\* Every byte on the relay, both ways, comes out of the lease first.
TorrentPeerSpends ==
  /\ tpeer = "run"
  /\ IF DESIGN = "countAfterSpend"
       THEN /\ mem < Cap
            /\ mem' = mem + 1
            /\ UNCHANGED lease
       ELSE /\ lease > 0
            /\ lease' = lease - 1
            /\ UNCHANGED mem
  /\ used' = used + 1
  /\ UNCHANGED <<app, deaths, vpn, roaming, cellUp, pending, req, handleOn, wifi, cell, done, locked, saved>>
  /\ UNCHANGED TVars

\* The mobile peer (or a peer that reached Maglev over mobile data) asks for a
\* piece. The shipped design never unchokes a mobile peer and drops the request
\* (and refuses incoming connections on mobile data), so nothing happens. The
\* rejected design treats it like any other peer and sends the piece.
UploadAsked ==
  /\ app = "up"
  /\ tpeer = "run" \/ (handleOn /\ cellUp)
  /\ DESIGN = "unchokeMobile"
  /\ upMobile' = TRUE
  /\ used' = used + 1
  /\ UNCHANGED <<app, deaths, vpn, roaming, cellUp, pending, req, handleOn, wifi, cell, done, locked, saved, lease, mem>>
  /\ UNCHANGED <<tpeer, tFinished, tPrivate>>

\* The torrent has all it wants. Its mobile peer is dropped (the peer watchdog);
\* the engine stops reporting it, so Kotlin lets mobile data go.
TorrentFinishes ==
  /\ app = "up" /\ ~tFinished
  /\ tFinished' = TRUE
  /\ UNCHANGED <<app, deaths, vpn, roaming, cellUp, pending, req, handleOn, wifi, cell, done, locked, used, saved, lease, mem>>
  /\ UNCHANGED <<tpeer, tPrivate, upMobile>>

TorrentDropsMobile ==
  /\ tFinished /\ tpeer \in {"connecting", "run"}
  /\ tpeer' = "stopping"
  /\ UNCHANGED <<app, deaths, vpn, roaming, cellUp, pending, req, handleOn, wifi, cell, done, locked, used, saved, lease, mem>>
  /\ UNCHANGED <<tFinished, tPrivate, upMobile>>

TorrentPeerStops ==
  /\ tpeer = "stopping"
  /\ tpeer' = "none"
  /\ UNCHANGED <<app, deaths, vpn, roaming, cellUp, pending, req, handleOn, wifi, cell, done, locked, used, saved, lease, mem>>
  /\ UNCHANGED <<tFinished, tPrivate, upMobile>>

\* Mobile data gone: the relay's socket breaks, and the peer with it.
TorrentPeerBreaks ==
  /\ ~cellUp /\ tpeer \in {"connecting", "run"}
  /\ tpeer' = "none"
  /\ UNCHANGED <<app, deaths, vpn, roaming, cellUp, pending, req, handleOn, wifi, cell, done, locked, used, saved, lease, mem>>
  /\ UNCHANGED <<tFinished, tPrivate, upMobile>>

Next ==
  \/ VpnChanges \/ RoamingChanges \/ CellChanges
  \/ AndroidKills \/ Restart
  \/ KotlinActs \/ EngineAsks
  \/ Reserve \/ SaveCount
  \/ TorrentPeerStart \/ TorrentPeerOpens \/ TorrentPeerSpends \/ UploadAsked
  \/ TorrentFinishes \/ TorrentDropsMobile \/ TorrentPeerStops \/ TorrentPeerBreaks
  \/ \E p \in Parts :
       \/ CellSocketBreaks(p)
       \/ WifiStart(p) \/ WifiFinishes(p)
       \/ CellStart(p) \/ CellOpens(p) \/ CellSpends(p) \/ CellFinishes(p)
       \/ Cell403(p) \/ CellStops(p)

Spec == Init /\ [][Next]_vars

\* Keeps the check small: the units spent can only pass the limit by one in a
\* rejected design before TLC reports it.
Small == used <= Cap + 1

-----------------------------------------------------------------------------
\* Rules

\* Kotlin has acted on the latest change, the engine has nothing left to tell
\* it, and every stop that was asked for is done.
Settled == app = "up" /\ ~pending /\ ~Owed /\ (\A p \in Parts : cell[p] # "stopping") /\ tpeer # "stopping"

\* Once settled with a VPN on or while roaming, nothing is on mobile data and
\* mobile data is not even requested.
NothingOnMobileWhenUnsafe ==
  Settled /\ (vpn \/ roaming) =>
    /\ \A p \in Parts : cell[p] = "none"
    /\ tpeer = "none"
    /\ ~req /\ ~handleOn

\* The mobile data used never passes the limit, across Android closing Maglev.
UnderLimit == used <= Cap

\* One task writes a part at a time.
OneWriter == \A p \in Parts : ~(wifi[p] = "run" /\ cell[p] \in {"run", "stopping"})

\* A download that answered 403 on mobile data never starts on it again,
\* also after a restart.
LockedStaysOnWifi == locked => \A p \in Parts : cell[p] \in {"none", "stopping"}

\* Nothing to download: no request for mobile data held.
ReleasedWhenIdle == Settled /\ ~Active => ~req /\ ~handleOn

\* Limit reached: no request held, nothing on mobile data.
ReleasedAtLimit == Settled /\ CapHit => ~req /\ tpeer = "none" /\ \A p \in Parts : cell[p] = "none"

\* Nothing is ever uploaded over mobile data: not to a peer reached over it,
\* not to a peer that connected in over it.
NoUploadOnMobile == ~upMobile

\* A private torrent never has a peer on mobile data. A seeding-only torrent
\* never starts one.
PrivateStaysOnWifi == tPrivate => tpeer = "none"
=============================================================================
