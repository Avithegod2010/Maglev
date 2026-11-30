------------------------------ MODULE UpdateTrust ------------------------------
(* What the new updater may believe, and from whom. ReleasePicking.tla
   assumes GitHub tells the truth; this model doesn't. Someone who can change
   what GitHub serves (a leaked token with write access to releases, a stale
   cache) but holds none of our keys may, while the attack lasts:
     - delete any release's signed maglev-update.json;
     - clear the prerelease flag a pull put on a release (it isn't signed);
     - serve other bytes at an APK's address: another of our own releases
       (one we pulled, say). An APK signed with any other key is refused by
       Android whatever the updater does, so it is left out.
   The maintainer can also lose the update signing key, once.

   Each release carries one signed manifest with the release's SHA-256 and a
   cumulative list of every release pulled before it was signed.

   DESIGN picks which version to check:
     "proposed"          manifests verified with a pinned update key; the
                         backup key signs once the main one is lost. Pulled
                         lists from every verified manifest are kept for
                         good. The APK must match the signed SHA-256. No
                         automatic unsigned fallback: tags and GitHub digests
                         only when you ask for it in Settings.
     "acceptUnsigned"    manifests are believed without a signature.
     "nonSticky"         the pulled list comes from the newest verified
                         manifest only, not from every one seen.
     "githubDigest"      the APK's SHA-256 comes from GitHub's digest field.
     "autoFallback"      when no verified manifest offers anything newer,
                         the check falls back to tags and GitHub digests on
                         its own.
     "firstCheckFallback" the automatic fallback is allowed until the phone
                         has accepted its first signed manifest.
     "noBackupKey"       one update key, no backup.
     "unpinnedKey"       the workflow signs with whatever key it holds and
                         checks it only against keys the new release pins or
                         a repository variable, never against the keys the
                         apps already installed pin. A release can come out
                         signed with a key no installed phone trusts.     *)

EXTENDS Naturals, FiniteSets

CONSTANTS
  DESIGN,       \* see above
  MaxReleases   \* how many releases the maintainer publishes in one run

Versions == 1..MaxReleases

VARIABLES
  pub,          \* releases published: 1..pub exist
  keyLost,      \* the main update key is lost
  signedBy,     \* per release: "main", "backup", "other" (a key no installed app pins) or "none"
  pulled,       \* releases the maintainer pulled
  pulledList,   \* per release: the pulled list its manifest was signed with
  present,      \* releases whose manifest file is on GitHub
  flagged,      \* releases showing the prerelease flag
  attack,       \* someone is changing what GitHub serves right now
  everSigned,   \* saved on disk: the phone has accepted a signed manifest
  seenPulled,   \* saved on disk: releases the phone knows were pulled
  everKnown,    \* history: every release the phone ever knew was pulled
  offer,        \* saved on disk: the release offered; 0 = nothing
  offerSigned,  \* that offer came with a verified manifest
  file,         \* the version of the APK bytes on disk; 0 = no file
  installed,    \* the version on the phone (0 = the one it started with)
  fresh,        \* the last check saw GitHub as it is now
  unverified,   \* history: an install went ahead with bytes that aren't the offered release's
  installedKnownPulled \* history: a release the phone knew was pulled was installed

vars == <<pub, keyLost, signedBy, pulled, pulledList, present, flagged, attack,
          everSigned, seenPulled, everKnown, offer, offerSigned, file, installed, fresh,
          unverified, installedKnownPulled>>

World == <<pub, keyLost, signedBy, pulled, pulledList, present, flagged>>
Phone == <<everSigned, seenPulled, everKnown, offer, offerSigned, file, installed>>

Max(S) == CHOOSE x \in S : \A y \in S : x >= y

TypeOK ==
  /\ pub \in 0..MaxReleases /\ keyLost \in BOOLEAN
  /\ signedBy \in [Versions -> {"main", "backup", "other", "none"}]
  /\ pulled \subseteq Versions /\ pulledList \in [Versions -> SUBSET Versions]
  /\ present \subseteq Versions /\ flagged \subseteq Versions
  /\ attack \in BOOLEAN /\ everSigned \in BOOLEAN
  /\ seenPulled \subseteq Versions /\ everKnown \subseteq Versions
  /\ offer \in 0..MaxReleases /\ offerSigned \in BOOLEAN
  /\ file \in 0..MaxReleases /\ installed \in 0..MaxReleases
  /\ fresh \in BOOLEAN /\ unverified \in BOOLEAN /\ installedKnownPulled \in BOOLEAN

Verified(v) == v \in present /\ signedBy[v] \in {"main", "backup"}

\* ---- The maintainer and the attacker -----------------------------------------

ReleasePublished ==
  /\ pub < MaxReleases
  /\ pub' = pub + 1
  /\ LET k == IF ~keyLost THEN "main" ELSE IF DESIGN = "noBackupKey" THEN "none" ELSE "backup"
     \* proposed: the signing key must be one every release from the stone on pins.
     IN \E s \in (IF DESIGN = "unpinnedKey" THEN {k, "other"} ELSE {k}) :
          signedBy' = [signedBy EXCEPT ![pub + 1] = s]
  /\ pulledList' = [pulledList EXCEPT ![pub + 1] = pulled]
  /\ present' = present \cup {pub + 1}
  /\ fresh' = FALSE
  /\ UNCHANGED <<keyLost, pulled, flagged, attack, Phone, unverified, installedKnownPulled>>

\* "Pull a release": flagged a prerelease; listed in every later manifest.
ReleasePulled ==
  /\ \E v \in (1..pub) \ pulled :
       /\ pulled' = pulled \cup {v}
       /\ flagged' = flagged \cup {v}
  /\ fresh' = FALSE
  /\ UNCHANGED <<pub, keyLost, signedBy, pulledList, present, attack, Phone, unverified, installedKnownPulled>>

KeyLost ==
  /\ ~keyLost /\ keyLost' = TRUE
  /\ UNCHANGED <<pub, signedBy, pulled, pulledList, present, flagged, attack, Phone, fresh, unverified, installedKnownPulled>>

AttackStarts ==
  /\ ~attack /\ attack' = TRUE
  /\ UNCHANGED <<World, Phone, fresh, unverified, installedKnownPulled>>

\* The attack ends and the maintainer puts back what was deleted or changed.
AttackEndsAndRepaired ==
  /\ attack /\ attack' = FALSE
  /\ present' = 1..pub /\ flagged' = pulled
  /\ fresh' = FALSE
  /\ UNCHANGED <<pub, keyLost, signedBy, pulled, pulledList, Phone, unverified, installedKnownPulled>>

DeleteManifest ==
  /\ attack
  /\ \E v \in present : present' = present \ {v}
  /\ fresh' = FALSE
  /\ UNCHANGED <<pub, keyLost, signedBy, pulled, pulledList, flagged, attack, Phone, unverified, installedKnownPulled>>

ClearFlag ==
  /\ attack
  /\ \E v \in flagged : flagged' = flagged \ {v}
  /\ fresh' = FALSE
  /\ UNCHANGED <<pub, keyLost, signedBy, pulled, pulledList, present, attack, Phone, unverified, installedKnownPulled>>

\* ---- The phone ---------------------------------------------------------------

\* A check. Signed candidates first; the unsigned path only where the design
\* allows it on its own.
MaglevChecks ==
  LET signedOk(v) == IF DESIGN = "acceptUnsigned" THEN v \in present ELSE Verified(v)
      S == {v \in 1..pub : signedOk(v)}
      \* An unsigned manifest from the attacker can say anything was pulled.
      claims == IF DESIGN = "acceptUnsigned" /\ attack THEN SUBSET (1..pub) ELSE {{}}
  IN \E fake \in claims :
       LET lists == IF DESIGN = "nonSticky"
                      THEN (IF S = {} THEN {} ELSE pulledList[Max(S)])
                      ELSE UNION {pulledList[w] : w \in S}
           known == (IF DESIGN = "nonSticky" THEN lists ELSE seenPulled \cup lists) \cup fake
           skip(v) == v <= installed \/ v \in flagged \/ v \in known
           signedPick == {v \in S : ~skip(v)}
           fallbackOk == CASE DESIGN = "autoFallback" -> TRUE
                           [] DESIGN = "firstCheckFallback" -> ~(everSigned \/ S # {})
                           [] OTHER -> FALSE
           unsignedPick == {v \in 1..pub : ~skip(v)}
       IN /\ seenPulled' = known
          /\ everKnown' = everKnown \cup known
          /\ everSigned' = (everSigned \/ S # {})
          /\ IF signedPick # {}
               THEN offer' = Max(signedPick) /\ offerSigned' = TRUE
               ELSE IF fallbackOk /\ unsignedPick # {}
                 THEN offer' = Max(unsignedPick) /\ offerSigned' = FALSE
                 ELSE offer' = 0 /\ offerSigned' = TRUE
  /\ fresh' = TRUE
  /\ UNCHANGED <<World, attack, file, installed, unverified, installedKnownPulled>>

\* The APK is downloaded. Under attack the address may serve another of our releases.
Download ==
  /\ offer # 0 /\ file = 0
  /\ \E b \in (IF attack THEN 1..pub ELSE {offer}) : file' = b
  /\ UNCHANGED <<World, attack, everSigned, seenPulled, everKnown, offer, offerSigned, installed, fresh, unverified, installedKnownPulled>>

\* verify(), then Android (which refuses a versionCode that isn't higher).
YouInstall ==
  /\ file # 0 /\ offer # 0
  /\ LET shaOk == IF offerSigned /\ DESIGN # "githubDigest" THEN file = offer
                  ELSE attack \/ file = offer       \* GitHub's digest matches whatever was uploaded
         passes == shaOk /\ file > installed /\ offer \notin seenPulled
     IN IF passes
          THEN /\ installed' = file
               /\ unverified' = (unverified \/ file # offer)
               /\ installedKnownPulled' = (installedKnownPulled \/ file \in everKnown)
          ELSE UNCHANGED <<installed, unverified, installedKnownPulled>>
  /\ file' = 0 /\ offer' = 0 /\ fresh' = FALSE
  /\ UNCHANGED <<World, attack, everSigned, seenPulled, everKnown, offerSigned>>

Init ==
  /\ pub = 0 /\ keyLost = FALSE /\ signedBy = [v \in Versions |-> "none"]
  /\ pulled = {} /\ pulledList = [v \in Versions |-> {}]
  /\ present = {} /\ flagged = {} /\ attack = FALSE
  /\ everSigned = FALSE /\ seenPulled = {} /\ everKnown = {}
  /\ offer = 0 /\ offerSigned = TRUE /\ file = 0 /\ installed = 0 /\ fresh = FALSE
  /\ unverified = FALSE /\ installedKnownPulled = FALSE

Next ==
  \/ ReleasePublished \/ ReleasePulled \/ KeyLost
  \/ AttackStarts \/ AttackEndsAndRepaired \/ DeleteManifest \/ ClearFlag
  \/ MaglevChecks \/ Download \/ YouInstall

Spec == Init /\ [][Next]_vars

\* ---- Rules -------------------------------------------------------------------
\* Left out because they hold by construction: Android refuses an APK signed
\* with another key and a versionCode that isn't higher, in every design.

\* An install goes ahead only with exactly the bytes we released as the offered version.
NeverInstallUnverified == ~unverified

\* A release the phone ever knew was pulled never installs.
NeverInstallYanked == ~installedKnownPulled

\* Once the attack is over and repaired, a check offers the newest release
\* we want installed: nothing the attacker did sticks, and losing one key
\* doesn't hide new releases.
Best == LET w == {v \in 1..pub : v > installed /\ v \notin pulled} IN IF w = {} THEN 0 ELSE Max(w)
NeverStrandedAfterRepair ==
  (fresh /\ ~attack /\ present = 1..pub /\ flagged = pulled) => offer = Best
=============================================================================
