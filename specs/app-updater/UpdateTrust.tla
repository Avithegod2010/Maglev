------------------------------ MODULE UpdateTrust ------------------------------
(* What the updater may believe, and from whom. ReleasePicking.tla assumes the
   list of releases is true; this model doesn't. Someone who can change what
   GitHub serves (a leaked token with write access to releases, a mirror, a
   stale cache) but holds none of our keys may, at any check or download:
     - replay an older signed feed;
     - serve a feed that isn't signed, saying anything (a fake yank, a fake
       minSdk or a fake size all hide a release the same way, so a fake yank
       stands for all three here);
     - serve other bytes at the APK's address: another of our own signed
       releases (one we pulled, say), or an APK signed with their own key.
   Android itself refuses an update whose signer isn't the installed app's
   (or a key that app's signer rotated to) and an update whose versionCode
   isn't higher. That stays true in every design.

   The maintainer can also rotate the APK signing key once: releases after
   that are signed with the new key and carry a proof-of-rotation lineage
   from the old one.

   DESIGN picks which version to check:
     "proposed"      the feed is signed with an update key pinned in the app,
                     and carries a serial; a feed with a lower serial than
                     one already accepted is refused. Yanks are remembered
                     for good. The APK must match the SHA-256 and versionCode
                     in the signed metadata, and its signer lineage must hold
                     the installed copy's signer. A failure is remembered as
                     "can't install here" only when the bytes were exactly
                     the release's.
     "unsigned"      any feed is believed (today's API list and digests are
                     not signed by us).
     "noSerial"      the feed is signed, but an older one is accepted too.
     "githubDigest"  the feed is signed, but the APK's SHA-256 comes from
                     GitHub's digest field and its versionCode isn't
                     compared with the manifest's.
     "pinExact"      the APK's current signer must be one the app knew at
                     build time; its lineage isn't read.
     "rememberAny"   any failed install or check is remembered as "can't
                     install here", whatever bytes arrived.                 *)

EXTENDS Naturals, Sequences, FiniteSets

CONSTANTS
  DESIGN,       \* see above
  MaxReleases   \* how many releases the maintainer publishes in one run

Keys == {"old", "new", "evil"}
\* The certificates an APK signed with key k proves it holds: a rotated APK
\* carries the old certificate in its lineage.
Lineage(k) == CASE k = "old" -> {"old"} [] k = "new" -> {"old", "new"} [] OTHER -> {"evil"}

Versions == 1..MaxReleases
\* A signed feed: the newest release in it and the releases it marks pulled.
Snap == [top : 0..MaxReleases, yanked : SUBSET Versions]
Bytes == [v : Versions, key : Keys]
NoFile == [v |-> 0, key |-> "none"]

VARIABLES
  pub,          \* releases published: 1..pub exist
  keyOf,        \* the key each release's APK is signed with
  rotated,      \* the maintainer rotated the APK signing key
  yanked,       \* releases the maintainer pulled
  snaps,        \* every feed the maintainer signed; its serial is its place in the list
  attack,       \* someone is changing what GitHub serves right now
  seen,         \* saved on disk: the serial of the feed the app last accepted
  high,         \* history: the highest serial the app ever accepted
  knownYanked,  \* saved on disk: releases the app knows were pulled
  avoid,        \* saved on disk: releases the app won't offer again on this phone
  offer,        \* saved on disk: the release the app offers; 0 = nothing
  offerSigned,  \* that offer came from a signed feed
  file,         \* the APK bytes on disk, or NoFile
  installed,    \* the version on the phone (0 = the one it started with)
  myKey,        \* the key the installed copy is signed with
  fresh,        \* the last check accepted the newest genuine feed, and nothing changed since
  rolledBack,   \* history: a signed feed older than the newest one accepted was used
  unverified,   \* history: an install went ahead with bytes that aren't the offered release's
  installedYanked, \* history: a release pulled in a feed the app had accepted was installed
  foreign,      \* history: an APK signed with someone else's key was installed
  downgraded    \* history: an older version was installed

vars == <<pub, keyOf, rotated, yanked, snaps, attack, seen, high, knownYanked, avoid,
          offer, offerSigned, file, installed, myKey, fresh,
          rolledBack, unverified, installedYanked, foreign, downgraded>>

World == <<pub, keyOf, rotated, yanked, snaps>>
History == <<rolledBack, unverified, installedYanked, foreign, downgraded>>

Max(S) == CHOOSE x \in S : \A y \in S : x >= y

TypeOK ==
  /\ pub \in 0..MaxReleases
  /\ keyOf \in [Versions -> {"old", "new"}]
  /\ rotated \in BOOLEAN
  /\ yanked \subseteq Versions
  /\ snaps \in Seq(Snap)
  /\ attack \in BOOLEAN
  /\ seen \in Nat /\ high \in Nat
  /\ knownYanked \subseteq Versions /\ avoid \subseteq Versions
  /\ offer \in 0..MaxReleases /\ offerSigned \in BOOLEAN
  /\ file \in Bytes \cup {NoFile}
  /\ installed \in 0..MaxReleases
  /\ myKey \in {"old", "new"}
  /\ fresh \in BOOLEAN
  /\ rolledBack \in BOOLEAN /\ unverified \in BOOLEAN /\ installedYanked \in BOOLEAN
  /\ foreign \in BOOLEAN /\ downgraded \in BOOLEAN

\* What the maintainer had pulled by the time of feed s.
YankedBy(s) == IF s = 0 THEN {} ELSE snaps[s].yanked

\* What Android installs over the installed copy: a signer whose lineage
\* holds the installed copy's key, and a higher version.
AndroidTakes(b) == myKey \in Lineage(b.key) /\ b.v > installed

\* The newest genuine release Android would take and the maintainer wants installed.
Wanted == {v \in 1..pub : v \notin yanked /\ v > installed /\ myKey \in Lineage(keyOf[v])}
Best == IF Wanted = {} THEN 0 ELSE Max(Wanted)

Pick(top, ky) ==
  LET c == {v \in 1..top : v > installed /\ v \notin ky /\ v \notin avoid}
  IN IF c = {} THEN 0 ELSE Max(c)

Init ==
  /\ pub = 0 /\ keyOf = [v \in Versions |-> "old"] /\ rotated = FALSE
  /\ yanked = {} /\ snaps = <<>>
  /\ attack = FALSE
  /\ seen = 0 /\ high = 0 /\ knownYanked = {} /\ avoid = {}
  /\ offer = 0 /\ offerSigned = TRUE /\ file = NoFile
  /\ installed = 0 /\ myKey = "old" /\ fresh = FALSE
  /\ rolledBack = FALSE /\ unverified = FALSE /\ installedYanked = FALSE
  /\ foreign = FALSE /\ downgraded = FALSE

App == <<seen, high, knownYanked, avoid, offer, offerSigned, file, installed, myKey>>

\* ---- The maintainer -------------------------------------------------------

\* A release, and a new signed feed listing it.
ReleasePublished ==
  /\ pub < MaxReleases
  /\ pub' = pub + 1
  /\ keyOf' = [keyOf EXCEPT ![pub + 1] = IF rotated THEN "new" ELSE "old"]
  /\ snaps' = Append(snaps, [top |-> pub + 1, yanked |-> yanked])
  /\ fresh' = FALSE
  /\ UNCHANGED <<rotated, yanked, attack, App, History>>

\* "Pull a release": a new signed feed marks it pulled.
ReleasePulled ==
  /\ \E v \in (1..pub) \ yanked :
       /\ yanked' = yanked \cup {v}
       /\ snaps' = Append(snaps, [top |-> pub, yanked |-> yanked \cup {v}])
  /\ fresh' = FALSE
  /\ UNCHANGED <<pub, keyOf, rotated, attack, App, History>>

\* apksigner rotate: later releases are signed with the new key, and their
\* lineage proves the old key handed over to it.
KeyRotated ==
  /\ ~rotated
  /\ rotated' = TRUE
  /\ fresh' = FALSE
  /\ UNCHANGED <<pub, keyOf, yanked, snaps, attack, App, History>>

AttackStarts == ~attack /\ attack' = TRUE /\ UNCHANGED <<World, App, History, fresh>>
AttackEnds   == attack /\ attack' = FALSE /\ UNCHANGED <<World, App, History, fresh>>

\* ---- The app ---------------------------------------------------------------

\* A check reads a feed f: [serial, signed, top, yanked]. With no attack it is
\* the newest one; under attack it may be an older signed one or an unsigned
\* one saying anything. A refused feed leaves everything as it was.
Served ==
  LET newest == {[serial |-> Len(snaps), signed |-> TRUE,
                  top |-> snaps[Len(snaps)].top, yanked |-> snaps[Len(snaps)].yanked]}
      replays == {[serial |-> s, signed |-> TRUE, top |-> snaps[s].top, yanked |-> snaps[s].yanked] :
                  s \in 1..(Len(snaps) - 1)}
      forged == {[serial |-> Len(snaps) + 1, signed |-> FALSE, top |-> t, yanked |-> y] :
                 t \in 0..pub, y \in SUBSET (1..pub)}
  IN IF attack THEN newest \cup replays \cup forged ELSE newest

Accepts(f) ==
  CASE DESIGN = "unsigned" -> TRUE
    [] DESIGN = "noSerial" -> f.signed
    [] OTHER               -> f.signed /\ f.serial >= seen

MaglevChecks ==
  /\ Len(snaps) > 0
  /\ \E f \in Served :
       /\ Accepts(f)
       /\ rolledBack' = (rolledBack \/ (f.signed /\ f.serial < high))
       /\ seen' = f.serial
       /\ high' = IF f.signed /\ f.serial > high THEN f.serial ELSE high
       \* A yank is never undone: un-pulling means publishing a new release.
       /\ knownYanked' = knownYanked \cup f.yanked
       /\ offer' = Pick(f.top, knownYanked \cup f.yanked)
       /\ offerSigned' = f.signed
       /\ fresh' = (f.signed /\ f.serial = Len(snaps))
  /\ UNCHANGED <<World, attack, avoid, file, installed, myKey, unverified, installedYanked, foreign, downgraded>>

\* The APK is downloaded. Under attack the address may serve other bytes.
Download ==
  /\ offer # 0 /\ file = NoFile
  /\ \E b \in (IF attack
                 THEN {[v |-> w, key |-> keyOf[w]] : w \in 1..pub} \cup {[v |-> w, key |-> "evil"] : w \in Versions}
                 ELSE {[v |-> offer, key |-> keyOf[offer]]}) :
       file' = b
  /\ UNCHANGED <<World, attack, seen, high, knownYanked, avoid, offer, offerSigned, installed, myKey, fresh, History>>

\* The bytes are exactly what the maintainer released as the offered version.
Genuine == file.v = offer /\ file.key = keyOf[file.v]

\* verify(): the checks before a PackageInstaller session.
ShaOk ==
  IF ~offerSigned THEN TRUE                       \* the "expected" SHA-256 came from the same forger
  ELSE IF DESIGN = "githubDigest" THEN (attack \/ Genuine)  \* GitHub's digest matches whatever was uploaded
  ELSE Genuine
SignerOk == IF DESIGN = "pinExact" THEN file.key = myKey ELSE myKey \in Lineage(file.key)
CodeOk == file.v > installed /\ (DESIGN = "githubDigest" \/ ~offerSigned \/ file.v = offer)
Passes == ShaOk /\ SignerOk /\ CodeOk /\ offer \notin knownYanked

\* You tap Install (or auto install runs): verify, then Android.
YouInstall ==
  /\ file # NoFile /\ offer # 0
  /\ IF Passes /\ AndroidTakes(file)
       THEN /\ installed' = file.v
            /\ myKey' = file.key
            /\ unverified' = (unverified \/ ~Genuine)
            /\ installedYanked' = (installedYanked \/ file.v \in YankedBy(high))
            /\ foreign' = (foreign \/ file.key = "evil")
            /\ downgraded' = (downgraded \/ file.v <= installed)
            /\ UNCHANGED avoid
       ELSE \* refused, by verify or by Android: the file is deleted
            /\ avoid' = IF DESIGN = "rememberAny" \/ Genuine THEN avoid \cup {offer} ELSE avoid
            /\ UNCHANGED <<installed, myKey, unverified, installedYanked, foreign, downgraded>>
  /\ file' = NoFile /\ offer' = 0 /\ fresh' = FALSE
  /\ UNCHANGED <<World, attack, seen, high, knownYanked, offerSigned, rolledBack>>

Next ==
  \/ ReleasePublished \/ ReleasePulled \/ KeyRotated \/ AttackStarts \/ AttackEnds
  \/ MaglevChecks \/ Download \/ YouInstall

Spec == Init /\ [][Next]_vars

\* ---- Rules -----------------------------------------------------------------

\* An install goes ahead only with exactly the bytes the maintainer released
\* as the offered version.
NeverInstallUnverified == ~unverified

\* Only APKs whose signer lineage holds the installed copy's key install.
\* Android enforces this as well, so it holds in every design; the designs
\* differ in what they download first.
OnlyPinnedSigner == ~foreign

\* A signed feed older than the newest one already accepted is never used.
NoRollbackFeed == ~rolledBack

\* A release pulled in any feed the app had accepted never installs.
NeverInstallYanked == ~installedYanked

\* Nothing older than the installed version installs.
NeverDowngrade == ~downgraded

\* Once the attack is over and a check has read the newest genuine feed, the
\* newest release this phone can install is offered: nothing the attacker
\* said or served sticks.
NeverStrandedAfterAttack == (fresh /\ ~attack /\ Best # 0) => offer = Best
=============================================================================
