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
     "over150"       an APK over 150 MB, the cap in every updater up to 1.1.2;
     "patch"         a fix-release tag, v<major>.<minor>.<patch>: 1.1 to 1.1.2
                     read it, 0.23 to 1.0 don't, and it never takes the
                     latest mark.
   A release can be pulled (marked a prerelease, and listed as pulled in the
   next signed manifest) and turned into a draft (gone from what an
   unauthenticated reader sees). The stone is pulled only with a
   replacement: a newer, normal, unpulled release that needs no newer
   Android.

   The latest mark is GitHub's: it sits on one release. A publish moves it
   only when asked (make_latest). When the release holding it is pulled or
   drafted, GitHub moves it on its own to a normal release of its choosing,
   which may be one 0.23 to 1.0 can't read; the workflow then puts it on
   the newest plain v<major>.<minor> release they can install.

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
                   release and counts all WINDOW places as free.
     "markAfter"   as proposed, but a pull sets the prerelease flag first
                   and only then looks for the release that should hold the
                   latest mark. When none is left, the pull has already
                   happened and the mark stays where GitHub put it.
     "markLast"    as proposed, and every check still comes first, but a run
                   hides releases before it moves the latest mark: a pull
                   sets the prerelease flag, then moves the mark, then
                   publishes again what it superseded; drafting drafts, then
                   moves the mark.

   A pull or a drafting is not one GitHub call. The run checks everything
   first, then makes its calls one at a time (todo). A phone can check
   between two calls, and the run can stop after any of them (a failed
   step, a cancelled run) and never make the rest. Only one run changes
   releases at a time (the workflows' "releases" concurrency group).

   A publish checks 1.1.2's window with nothing drafted (the manifest job,
   and again under the lock), publishes, and only then plans the drafting.
   The drafting runs only when the window and the latest mark still hold
   with it applied; otherwise nothing is drafted.                          *)

EXTENDS Naturals, Sequences, FiniteSets

CONSTANTS
  DESIGN,       \* see above
  MaxReleases,  \* releases in a run, the stone included
  WINDOW,       \* how many of the newest releases 1.1 to 1.1.2 read (20, here 2)
  TRAITS,       \* the traits releases after the stone may have in this run
  MaxTraits,    \* how many traits one release may have at once
  BETA          \* the rolling beta prerelease is on GitHub and takes a window place

AllTraits == {"newTag", "pre", "newerAndroid", "over150", "patch"}
Gens == {"latestOnly", "window20", "new"}
Release == [traits : SUBSET AllTraits]
\* One GitHub call: draft or publish again a set of releases, set the
\* prerelease flag on one (a pull), or put the latest mark on one.
Call == [op : {"draft", "undraft", "pull", "mark"}, s : SUBSET (1..MaxReleases)]

VARIABLES
  rels,        \* the releases on GitHub, oldest first; release 1 is the stone
  latest,      \* the release holding GitHub's latest mark; 0 = none
  pulled,      \* releases the maintainer pulled
  drafts,      \* releases turned back into drafts
  gen,         \* the updater generation on the phone
  installed,   \* the version on the phone; 0 is a version below the stone
  offered,     \* what the phone's updater offers; 0 = nothing. Saved on disk.
  fresh,       \* nothing was published, pulled or installed since the last check
  remembered,  \* saved on disk by the new updater: "can't install here"
  failedOn,    \* history: releases whose install failed for good on this phone
  todo         \* the GitHub calls the running pull or drafting has still to make, in order

vars == <<rels, latest, pulled, drafts, gen, installed, offered, fresh, remembered, failedOn, todo>>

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
  /\ latest \in 0..N /\ pulled \subseteq 1..N /\ drafts \subseteq 1..N
  /\ gen \in Gens /\ installed \in 0..N /\ offered \in 0..N
  /\ fresh \in BOOLEAN /\ remembered \subseteq 1..N /\ failedOn \subseteq 1..N
  /\ todo \in Seq(Call)

\* What Android would install on this phone if the file were in reach, and
\* what the phone's own updater can download.
AndroidTakes(v) == v > installed /\ ~Has(v, "newerAndroid")
UpdaterTakes(v) == AndroidTakes(v) /\ (Legacy => ~Has(v, "over150"))

\* What the maintainer wants this phone to be able to reach: released, not a
\* prerelease, not pulled, and installable by this phone's updater. Drafts
\* count: hiding the last release for an Android is the bug to catch.
Wanted == {v \in 1..N : ~Has(v, "pre") /\ v \notin pulled /\ UpdaterTakes(v)}

\* GitHub's latest release, as GET /releases/latest returns it.
Latest == latest

\* The release the workflow puts the mark on: the newest plain v<major>.<minor>
\* release (no trait at all) that is published and not pulled.
IntendedLatest(r, d, p) ==
  LET c == {v \in (1..Len(r)) \ d : v \notin p /\ r[v].traits = {}}
  IN IF c = {} THEN 0 ELSE Max(c)

Pick ==
  LET seen ==
        CASE gen = "latestOnly" -> (IF Latest = 0 THEN {} ELSE {Latest})
          [] gen = "window20"   -> {v \in Visible : Cardinality({w \in Visible : w > v}) < Slots}
          [] OTHER              -> Visible
      ok(v) == /\ v > installed
               /\ ~Has(v, "pre") /\ v \notin pulled
               /\ (Legacy => ~Has(v, "newTag"))
               /\ (gen = "latestOnly" => ~Has(v, "patch"))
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
                    /\ r[v].traits \subseteq {"patch"}

\* After a release, which older ones go back to drafts.
SupersededGiven(newRels, p, v) ==
  \E w \in (v + 1)..Len(newRels) :
    /\ w \notin p /\ "pre" \notin newRels[w].traits
    /\ ("newerAndroid" \in newRels[w].traits => "newerAndroid" \in newRels[v].traits)

Superseded(newRels, v) == SupersededGiven(newRels, pulled, v)

Mark(i) == [op |-> "mark", s |-> {i}]

\* Where the latest mark is once a call hides the release holding it: GitHub
\* moves it on its own to any normal, published, unpulled release, or to
\* none when there is no such release.
GitHubMoves(d, p) ==
  IF latest \in d \cup p
    THEN LET gh == {w \in (1..N) \ (d \cup p) : ~Has(w, "pre")}
         IN IF gh = {} THEN {0} ELSE gh
    ELSE {latest}

ReleasePublished ==
  /\ todo = <<>>
  /\ N < MaxReleases
  /\ \E t \in SUBSET TRAITS, m \in BOOLEAN :
       /\ Cardinality(t) <= MaxTraits
       /\ GuardAllows(t)
       \* The latest mark: only a plain v<major>.<minor>, normal release, unless ticked by hand.
       /\ m => ("pre" \notin t /\ "patch" \notin t /\ (DESIGN = "uiLatest" \/ "newTag" \notin t))
       /\ LET r == Append(rels, [traits |-> t])
              plan == CASE DESIGN \in {"noDrafts", "windowOnly"} -> {}
                        [] DESIGN = "draftAll" -> (2..N) \ drafts
                        [] OTHER -> {v \in 2..N : v \notin drafts /\ Superseded(r, v)}
              d == drafts \cup plan
              i == IntendedLatest(r, d, pulled)
          IN
            /\ rels' = r
            /\ drafts' = drafts
            \* The window is checked before publishing, with nothing drafted.
            /\ DESIGN # "noDrafts" => WindowOk(r, drafts, pulled)
            /\ IntendedLatest(r, drafts, pulled) # 0
            /\ latest' = IF m THEN N + 1 ELSE latest
            \* Drafting runs only when the window and the mark still hold with it.
            /\ todo' =
                 IF plan = {} \/ i = 0 \/ (DESIGN # "noDrafts" /\ ~WindowOk(r, d, pulled))
                   THEN <<>>
                   ELSE IF DESIGN = "markLast"
                          THEN <<[op |-> "draft", s |-> plan], Mark(i)>>
                          ELSE <<Mark(i), [op |-> "draft", s |-> plan]>>
  /\ fresh' = FALSE
  /\ UNCHANGED <<pulled, gen, installed, offered, remembered, failedOn>>

\* "Pull a release": the stone only with a replacement. A release it had
\* superseded comes back from draft, since it is again the newest for its
\* Android. The workflow checks the window and finds the release for the
\* latest mark with the pull and the un-drafting applied, and refuses when
\* either fails, before it changes anything. Then it publishes again what
\* the pulled release superseded, puts the mark on that release, and only
\* then sets the prerelease flag, so GitHub never has to move the mark.
ReleasePulled ==
  /\ todo = <<>>
  /\ \E v \in (1..N) \ pulled :
       /\ v = 1 => \E w \in 2..N : w \notin pulled /\ ~Has(w, "pre") /\ ~Has(w, "newerAndroid")
       /\ LET p == pulled \cup {v}
              d == IF DESIGN = "draftAll" THEN drafts
                   ELSE {x \in drafts : SupersededGiven(rels, p, x)}
              back == drafts \ d
              i == IntendedLatest(rels, d, p)
              gh == {w \in (1..N) \ (d \cup p) : ~Has(w, "pre")}
          IN
            /\ DESIGN # "noDrafts" => WindowOk(rels, d, p)
            /\ IF DESIGN = "markAfter"
                 \* One step: the flag, then a look for the mark's release.
                 THEN /\ pulled' = p /\ drafts' = d /\ todo' = <<>>
                      /\ latest' \in IF i # 0 THEN {i}
                                     ELSE IF latest \in p \cup d
                                            THEN (IF gh = {} THEN {0} ELSE gh)
                                            ELSE {latest}
                 ELSE /\ i # 0
                      /\ UNCHANGED <<pulled, drafts, latest>>
                      /\ todo' =
                           IF DESIGN = "markLast"
                             THEN <<[op |-> "pull", s |-> {v}], Mark(i), [op |-> "undraft", s |-> back]>>
                             ELSE <<[op |-> "undraft", s |-> back], Mark(i), [op |-> "pull", s |-> {v}]>>
  /\ fresh' = FALSE
  /\ UNCHANGED <<rels, gen, installed, offered, remembered, failedOn>>

\* The run makes its next GitHub call.
GitHubCall ==
  /\ todo # <<>>
  /\ LET c == Head(todo) IN
       CASE c.op = "undraft" -> /\ drafts' = drafts \ c.s /\ UNCHANGED <<pulled, latest>>
         [] c.op = "mark"    -> /\ latest' = (CHOOSE x \in c.s : TRUE) /\ UNCHANGED <<pulled, drafts>>
         [] c.op = "draft"   -> /\ drafts' = drafts \cup c.s /\ UNCHANGED pulled
                                /\ latest' \in GitHubMoves(drafts', pulled)
         [] c.op = "pull"    -> /\ pulled' = pulled \cup c.s /\ UNCHANGED drafts
                                /\ latest' \in GitHubMoves(drafts, pulled')
  /\ todo' = Tail(todo)
  /\ fresh' = FALSE
  /\ UNCHANGED <<rels, gen, installed, offered, remembered, failedOn>>

\* The run stops before its next call (a failed step, a cancelled run) and
\* nothing makes the rest of its calls.
RunStops ==
  /\ todo # <<>>
  /\ todo' = <<>>
  /\ UNCHANGED <<rels, latest, pulled, drafts, gen, installed, offered, fresh, remembered, failedOn>>

\* ---- The phone ---------------------------------------------------------------

MaglevChecks ==
  /\ offered' = Pick
  /\ fresh' = TRUE
  /\ UNCHANGED <<rels, latest, pulled, drafts, gen, installed, remembered, failedOn, todo>>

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
  /\ UNCHANGED <<rels, latest, pulled, drafts, todo>>

Init ==
  /\ rels = <<[traits |-> {}]>> /\ latest = 1
  /\ pulled = {} /\ drafts = {}
  /\ gen \in Gens /\ installed = 0
  /\ offered = 0 /\ fresh = FALSE
  /\ remembered = {} /\ failedOn = {}
  /\ todo = <<>>

Next == ReleasePublished \/ ReleasePulled \/ GitHubCall \/ RunStops \/ MaglevChecks \/ YouInstall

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
