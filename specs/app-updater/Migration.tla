------------------------------ MODULE Migration ------------------------------
(* Moving every installed generation of the updater onto the new one without
   stranding any of them, while later releases use what old updaters can't
   handle: a new tag shape, an APK over 150 MB, a higher minSdk.

   Release 1 is the stepping stone: the first release with the new updater,
   with a plain tag, the latest mark, minSdk 24 and every APK under 150 MB.
   Every release after it also carries the new updater. The maintainer then
   publishes up to MaxReleases - 1 more, each normal or with up to MaxTraits
   of these traits (TRAITS says which):
     "newTag"        a tag 0.23 to 1.1.2 can't read;
     "pre"           a prerelease;
     "newerAndroid"  minSdk above this phone's Android (and above 24);
     "over150"       an APK over 150 MB, the cap in every updater up to 1.1.2.
   A release can be pulled (marked a prerelease, and listed as pulled in the
   next signed manifest) and turned into a draft (gone from what an
   unauthenticated reader sees).

   The phone starts below the stone on one of three generations:
     "latestOnly"  0.23 to 1.0: GitHub's latest release only, plain v1.2 tags;
     "window20"    1.1 to 1.1.2: the WINDOW newest releases, plain tags;
     "new"         the new updater: every visible release, through the
                   signed manifests.
   Old generations don't check minSdk, can't download over 150 MB and keep no
   memory. Installing any release here puts the new updater on the phone.

   What a generation "can see": a release that is not a draft, not a
   prerelease, with a plain tag, and for latestOnly the one with the latest
   mark, for window20 one of the WINDOW newest non-drafts.

   BETA says whether the repository also carries the rolling beta release:
   one prerelease with the fixed tag "beta", never a draft, never marked
   latest, its files replaced on every build. No generation ever offers it
   (a prerelease, and not a version tag), so it is not one of rels. It still
   takes one of window20's WINDOW places for good; the model puts it in the
   newest place, the worst case. latestOnly never sees it (a prerelease is
   never the latest release) and the new updater reads every page.

   DESIGN picks which version to check:
     "proposed"    the release workflow's legacy guards are absolute: a
                   release an old generation can see has minSdk at most 24
                   and every APK at most 150 MB. The latest mark only ever
                   goes on a plain, normal release. A release superseded for
                   every Android (a newer, unpulled, normal release needs no
                   newer Android than it does) is turned back into a draft,
                   except the stone. A publish or pull that would leave no
                   plain, normal release old updaters can install among the
                   WINDOW newest non-drafts is refused.
     "relative"    as proposed, but the guards compare with the previous
                   release ("minSdk didn't go up", "size didn't cross 150").
     "noDrafts"    as proposed, but nothing is turned back into a draft and
                   nothing checks 1.1.2's window: only the written rule.
     "windowOnly"  as proposed, but nothing is turned back into a draft: the
                   window check alone guards 1.1.2. This is what the release
                   workflow does until drafting is switched on.
     "draftAll"    as proposed, but every older release after the stone is
                   turned into a draft, whatever Android it needs.
     "uiLatest"    as proposed, but the latest mark can land on a release
                   with a new tag shape (ticked by hand in the web UI).
     "betaUncounted" as proposed, but the window check forgets the beta
                   release and counts all WINDOW places as free.            *)

EXTENDS Naturals, Sequences, FiniteSets

CONSTANTS
  DESIGN,       \* see above
  MaxReleases,  \* releases in a run, the stone included
  WINDOW,       \* how many of the newest releases 1.1 to 1.1.2 read (20, here 2)
  TRAITS,       \* the traits releases after the stone may have in this run
  MaxTraits,    \* how many traits one release may have at once
  BETA          \* the rolling beta prerelease is on GitHub and takes a window place

AllTraits == {"newTag", "pre", "newerAndroid", "over150"}
Gens == {"latestOnly", "window20", "new"}
Release == [traits : SUBSET AllTraits]

VARIABLES
  rels,        \* the releases on GitHub, oldest first; release 1 is the stone
  marked,      \* releases that got the latest mark when published
  pulled,      \* releases the maintainer pulled
  drafts,      \* releases turned back into drafts
  gen,         \* the updater generation on the phone
  installed,   \* the version on the phone; 0 is a version below the stone
  offered,     \* what the phone's updater offers; 0 = nothing. Saved on disk.
  fresh,       \* nothing was published, pulled or installed since the last check
  remembered,  \* saved on disk by the new updater: "can't install here"
  failedOn     \* history: releases whose install failed for good on this phone

vars == <<rels, marked, pulled, drafts, gen, installed, offered, fresh, remembered, failedOn>>

N == Len(rels)
Max(S) == CHOOSE x \in S : \A y \in S : x >= y
Has(v, t) == t \in rels[v].traits
Legacy == gen # "new"
Visible == (1..N) \ drafts

\* The places in 1.1 to 1.1.2's window left for versioned releases.
Slots == IF BETA THEN WINDOW - 1 ELSE WINDOW

TypeOK ==
  /\ BETA \in BOOLEAN /\ Slots >= 1
  /\ rels \in Seq(Release) /\ N <= MaxReleases
  /\ marked \subseteq 1..N /\ pulled \subseteq 1..N /\ drafts \subseteq 1..N
  /\ gen \in Gens /\ installed \in 0..N /\ offered \in 0..N
  /\ fresh \in BOOLEAN /\ remembered \subseteq 1..N /\ failedOn \subseteq 1..N

\* What Android would install on this phone if the file were in reach, and
\* what the phone's own updater can download.
AndroidTakes(v) == v > installed /\ ~Has(v, "newerAndroid")
UpdaterTakes(v) == AndroidTakes(v) /\ (Legacy => ~Has(v, "over150"))

\* What the maintainer wants this phone to be able to reach: released, not a
\* prerelease, not pulled, and installable by this phone's updater. Drafts
\* count: hiding the last release for an Android is the bug to catch.
Wanted == {v \in 1..N : ~Has(v, "pre") /\ v \notin pulled /\ UpdaterTakes(v)}

\* GitHub's latest release: the newest one with the mark that isn't pulled or a draft.
Latest == LET m == marked \ (pulled \cup drafts) IN IF m = {} THEN 0 ELSE Max(m)

Pick ==
  LET seen ==
        CASE gen = "latestOnly" -> (IF Latest = 0 THEN {} ELSE {Latest})
          [] gen = "window20"   -> {v \in Visible : Cardinality({w \in Visible : w > v}) < Slots}
          [] OTHER              -> Visible
      ok(v) == /\ v > installed
               /\ ~Has(v, "pre") /\ v \notin pulled
               /\ (Legacy => ~Has(v, "newTag"))
               /\ (~Legacy => (~Has(v, "newerAndroid") /\ v \notin remembered))
      c == {v \in seen : ok(v)}
  IN IF c = {} THEN 0 ELSE Max(c)

\* ---- The maintainer ----------------------------------------------------------

\* Old generations can see it: a plain tag and not a prerelease.
LegacyVisible(t) == "newTag" \notin t /\ "pre" \notin t

GuardAllows(t) ==
  IF DESIGN = "relative"
    THEN LegacyVisible(t) =>
           /\ ("newerAndroid" \in t => Has(N, "newerAndroid"))
           /\ ("over150" \in t => Has(N, "over150"))
    ELSE LegacyVisible(t) => ("newerAndroid" \notin t /\ "over150" \notin t)

\* 1.1 to 1.1.2 still find a release they can install among the WINDOW
\* newest non-drafts, after the beta release takes its place. The workflow
\* checks this after drafting, on every publish and every pull (with 19 of
\* the 20 places).
WindowOk(r, d, p) ==
  LET free == IF DESIGN = "betaUncounted" THEN WINDOW ELSE Slots
      vis == (1..Len(r)) \ d
      win == {v \in vis : Cardinality({w \in vis : w > v}) < free}
  IN \E v \in win : /\ v \notin p
                    /\ r[v].traits \cap AllTraits = {}

\* After a release, which older ones go back to drafts.
SupersededGiven(newRels, p, v) ==
  \E w \in (v + 1)..Len(newRels) :
    /\ w \notin p /\ "pre" \notin newRels[w].traits
    /\ ("newerAndroid" \in newRels[w].traits => "newerAndroid" \in newRels[v].traits)

Superseded(newRels, v) == SupersededGiven(newRels, pulled, v)

ReleasePublished ==
  /\ N < MaxReleases
  /\ \E t \in SUBSET TRAITS, m \in BOOLEAN :
       /\ Cardinality(t) <= MaxTraits
       /\ GuardAllows(t)
       \* The latest mark: only a plain, normal release, unless ticked by hand.
       /\ m => ("pre" \notin t /\ (DESIGN = "uiLatest" \/ "newTag" \notin t))
       /\ LET r == Append(rels, [traits |-> t]) IN
            /\ rels' = r
            /\ drafts' =
                 CASE DESIGN \in {"noDrafts", "windowOnly"} -> drafts
                   [] DESIGN = "draftAll" -> drafts \cup (2..N)
                   [] OTHER -> drafts \cup {v \in 2..N : Superseded(r, v)}
            /\ DESIGN # "noDrafts" => WindowOk(r, drafts', pulled)
       /\ marked' = IF m THEN marked \cup {N + 1} ELSE marked
  /\ fresh' = FALSE
  /\ UNCHANGED <<pulled, gen, installed, offered, remembered, failedOn>>

\* "Pull a release": never the stone. A release it had superseded comes
\* back from draft, since it is again the newest for its Android.
ReleasePulled ==
  /\ \E v \in (2..N) \ pulled :
       /\ pulled' = pulled \cup {v}
       /\ drafts' = IF DESIGN = "draftAll" THEN drafts
                    ELSE {d \in drafts : SupersededGiven(rels, pulled', d)}
       /\ DESIGN # "noDrafts" => WindowOk(rels, drafts', pulled')
  /\ fresh' = FALSE
  /\ UNCHANGED <<rels, marked, gen, installed, offered, remembered, failedOn>>

\* ---- The phone ---------------------------------------------------------------

MaglevChecks ==
  /\ offered' = Pick
  /\ fresh' = TRUE
  /\ UNCHANGED <<rels, marked, pulled, drafts, gen, installed, remembered, failedOn>>

\* You install what was just offered. Installing any release puts the new
\* updater on the phone. A refusal for good is remembered by the new updater only.
YouInstall ==
  /\ fresh /\ offered # 0
  /\ IF UpdaterTakes(offered)
       THEN /\ installed' = offered /\ gen' = "new"
            /\ UNCHANGED <<remembered, failedOn>>
       ELSE /\ failedOn' = failedOn \cup {offered}
            /\ remembered' = IF Legacy THEN remembered ELSE remembered \cup {offered}
            /\ UNCHANGED <<installed, gen>>
  /\ offered' = 0 /\ fresh' = FALSE
  /\ UNCHANGED <<rels, marked, pulled, drafts>>

Init ==
  /\ rels = <<[traits |-> {}]>> /\ marked = {1}
  /\ pulled = {} /\ drafts = {}
  /\ gen \in Gens /\ installed = 0
  /\ offered = 0 /\ fresh = FALSE
  /\ remembered = {} /\ failedOn = {}

Next == ReleasePublished \/ ReleasePulled \/ MaglevChecks \/ YouInstall

Spec == Init /\ [][Next]_vars

\* ---- Rules -------------------------------------------------------------------

\* Every generation is offered something when there is something it can
\* reach, and the new updater is offered the newest of it.
NeverStranded ==
  (fresh /\ Wanted # {}) => (offered # 0 /\ (~Legacy => offered >= Max(Wanted)))

\* No generation is offered a release its updater or Android will refuse.
NeverOfferUninstallable == (fresh /\ offered # 0) => UpdaterTakes(offered)

\* A release that failed for good on this phone is not offered again.
NoDailyLoop == fresh => offered \notin failedOn
=============================================================================
