---------------------------- MODULE ReleasePicking ----------------------------
(* Which release the new updater offers, reading what is really there: the
   release list from the paged API, and each release's signed
   maglev-update.json, which may be missing (not uploaded yet, deleted, or
   failing its signature check, which looks the same to the phone).

   Each release's manifest carries a cumulative "pulled" list: every release
   pulled before that manifest was signed. A pull also marks the release a
   prerelease on GitHub at once. That flag is not signed, so it is used only
   to skip a release, never to install one. Between a pull and the next
   release, the flag is all the phone has.

   Migration.tla covers the older updater generations; UpdateTrust.tla covers
   someone tampering with what GitHub serves. Here GitHub tells the truth,
   but files go missing.

   Each release is normal, or has up to MaxTraits of (TRAITS says which):
     "newerAndroid"  its manifest says a minSdk above this phone's Android;
     "refusedHere"   Android refuses it on this phone for a reason no
                     metadata shows (Play Protect, a phone maker's policy).

   DESIGN picks which version to check:
     "proposed"          every release in the list with a verified manifest
                         is a candidate. Pulled lists from every verified
                         manifest ever seen are kept for good, and the
                         prerelease flag skips a release too. "Can't install
                         here" only after a refusal for good.
     "newestOnly"        only the newest release's manifest is read; when it
                         is missing, nothing is offered.
     "noFlagSkip"        the prerelease flag is ignored; only signed pulled
                         lists skip a release.
     "noMemory"          a release refused for good here is offered again.
     "rememberTransient" a cancelled install is remembered as "can't
                         install here".                                     *)

EXTENDS Naturals, Sequences, FiniteSets

CONSTANTS
  DESIGN,       \* see above
  MaxReleases,  \* how many releases the maintainer publishes in one run
  TRAITS,       \* the traits releases may have in this run
  MaxTraits,    \* how many traits one release may have at once
  OUTAGES       \* TRUE: the network comes and goes (for the liveness check)

AllTraits == {"newerAndroid", "refusedHere"}

\* A release: its traits, and the pulled list its manifest was signed with.
Release == [traits : SUBSET AllTraits, pulledList : SUBSET (1..MaxReleases)]

VARIABLES
  rels,         \* the releases on GitHub, oldest first
  pulled,       \* releases the maintainer pulled; each is also flagged a prerelease
  hasManifest,  \* releases whose signed manifest is there and verifies
  installed,    \* the version on the phone (0 = the one it started with)
  offered,      \* what the picker offers; 0 = nothing. Saved on disk.
  fresh,        \* nothing changed on GitHub or the phone since the last check
  seenPulled,   \* saved on disk: the union of pulled lists from every verified manifest seen
  remembered,   \* saved on disk: "can't install here"
  failedOn,     \* history: releases whose install failed for good here
  installedPulled, \* history: a pulled release was installed
  net           \* the phone has a network

vars == <<rels, pulled, hasManifest, installed, offered, fresh, seenPulled,
          remembered, failedOn, installedPulled, net>>

N == Len(rels)
Max(S) == CHOOSE x \in S : \A y \in S : x >= y
Has(v, t) == t \in rels[v].traits

TypeOK ==
  /\ rels \in Seq(Release) /\ N <= MaxReleases
  /\ pulled \subseteq 1..N /\ hasManifest \subseteq 1..N
  /\ installed \in 0..N /\ offered \in 0..N
  /\ fresh \in BOOLEAN
  /\ seenPulled \subseteq 1..N /\ remembered \subseteq 1..N /\ failedOn \subseteq 1..N
  /\ installedPulled \in BOOLEAN /\ net \in BOOLEAN

\* What the manifest says this phone can take, and what Android really takes.
MetaOk(v) == v > installed /\ ~Has(v, "newerAndroid")
Installable == {v \in hasManifest : MetaOk(v) /\ v \notin pulled /\ ~Has(v, "refusedHere")}
Best == IF Installable = {} THEN 0 ELSE Max(Installable)

\* ---- The picker ----------------------------------------------------------------

Read == IF DESIGN = "newestOnly" THEN {N} \cap hasManifest ELSE hasManifest

\* The pulled lists the phone learns from this check.
Learned == UNION {rels[w].pulledList : w \in Read}

Pick(known) ==
  LET ok(v) == /\ v > installed
               /\ (DESIGN # "noFlagSkip" => v \notin pulled)   \* the prerelease flag
               /\ v \notin known
               /\ ~Has(v, "newerAndroid")
               /\ (DESIGN # "noMemory" => v \notin remembered)
      c == {v \in Read : ok(v)}
  IN IF c = {} THEN 0 ELSE Max(c)

\* ---- Actions -----------------------------------------------------------------

Init ==
  /\ rels = <<>> /\ pulled = {} /\ hasManifest = {}
  /\ installed = 0 /\ offered = 0 /\ fresh = FALSE
  /\ seenPulled = {} /\ remembered = {} /\ failedOn = {}
  /\ installedPulled = FALSE /\ net = TRUE

\* The maintainer publishes a release. Its manifest lists every pull so far.
\* The workflow uploads the manifest before it publishes, but it may still be
\* missing (deleted later, or a failed upload).
ReleasePublished ==
  /\ N < MaxReleases
  /\ \E t \in SUBSET TRAITS, m \in BOOLEAN :
       /\ Cardinality(t) <= MaxTraits
       /\ rels' = Append(rels, [traits |-> t, pulledList |-> pulled])
       /\ hasManifest' = IF m THEN hasManifest \cup {N + 1} ELSE hasManifest
  /\ fresh' = FALSE
  /\ UNCHANGED <<pulled, installed, offered, seenPulled, remembered, failedOn, installedPulled, net>>

\* "Pull a release": flagged a prerelease now; listed in the next manifest.
ReleasePulled ==
  /\ \E v \in (1..N) \ pulled : pulled' = pulled \cup {v}
  /\ fresh' = FALSE
  /\ UNCHANGED <<rels, hasManifest, installed, offered, seenPulled, remembered, failedOn, installedPulled, net>>

\* A manifest disappears, or the maintainer uploads a missing one again.
ManifestLost ==
  /\ \E v \in hasManifest : hasManifest' = hasManifest \ {v}
  /\ fresh' = FALSE
  /\ UNCHANGED <<rels, pulled, installed, offered, seenPulled, remembered, failedOn, installedPulled, net>>

ManifestRestored ==
  /\ \E v \in (1..N) \ hasManifest : hasManifest' = hasManifest \cup {v}
  /\ fresh' = FALSE
  /\ UNCHANGED <<rels, pulled, installed, offered, seenPulled, remembered, failedOn, installedPulled, net>>

MaglevChecks ==
  /\ net
  /\ seenPulled' = seenPulled \cup Learned
  /\ offered' = Pick(seenPulled \cup Learned)
  /\ fresh' = TRUE
  /\ UNCHANGED <<rels, pulled, hasManifest, installed, remembered, failedOn, installedPulled, net>>

\* You install what was offered, after the recheck (a fresh check).
YouInstall ==
  /\ fresh /\ offered # 0
  /\ IF Has(offered, "refusedHere")
       THEN /\ failedOn' = failedOn \cup {offered}
            /\ remembered' = remembered \cup {offered}
            /\ UNCHANGED <<installed, installedPulled>>
       ELSE \E works \in BOOLEAN :
              IF works
                THEN /\ installed' = offered
                     /\ installedPulled' = (installedPulled \/ offered \in pulled)
                     /\ UNCHANGED <<failedOn, remembered>>
                ELSE \* you cancelled, or storage ran out
                     /\ remembered' = IF DESIGN = "rememberTransient" THEN remembered \cup {offered} ELSE remembered
                     /\ UNCHANGED <<installed, installedPulled, failedOn>>
  /\ offered' = 0 /\ fresh' = FALSE
  /\ UNCHANGED <<rels, pulled, hasManifest, seenPulled, net>>

NetworkChanges ==
  /\ OUTAGES
  /\ net' = ~net
  /\ UNCHANGED <<rels, pulled, hasManifest, installed, offered, fresh, seenPulled, remembered, failedOn, installedPulled>>

Next == ReleasePublished \/ ReleasePulled \/ ManifestLost \/ ManifestRestored
        \/ MaglevChecks \/ YouInstall \/ NetworkChanges

Spec == Init /\ [][Next]_vars

\* The daily check runs whenever the network lets it, again and again.
CheckerFairSpec == Spec /\ SF_vars(MaglevChecks)

\* Rejected: a check that happens only if the network stays up long enough,
\* not one that waits for the network to come back (WorkManager's network
\* constraint gives the latter).
WeakFairSpec == Spec /\ WF_vars(MaglevChecks)

\* ---- Rules -------------------------------------------------------------------

\* When a release with a verified manifest is installable here, the newest of
\* them (or something newer) is offered. A missing newest manifest doesn't
\* hide the ones before it.
NeverStranded == (fresh /\ Best # 0) => offered >= Best

\* Nothing the manifest says Android will refuse is offered.
NeverOfferUninstallable == (fresh /\ offered # 0) => MetaOk(offered)

\* A release refused for good on this phone is not offered again.
NoDailyLoop == fresh => offered \notin failedOn

\* A pulled release is never offered, and never installed.
YankedNeverOffered == fresh => offered \notin pulled
NeverInstallYanked == ~installedPulled

\* Liveness: if the phone has a network again and again, then again and
\* again the newest installable release (or nothing) is what is offered.
EventuallyOffered == []<>net => []<>(Best = 0 \/ (fresh /\ offered >= Best))
=============================================================================
