------------------------- MODULE FoundStreamHeaders -------------------------
(* Which User-Agent a stream found in the browser is fetched with.

   Some video hosts hand the page a playlist link whose token is bound to the
   exact User-Agent that fetched the player frame. Any other User-Agent gets
   HTTP 403, even with the right Referer and cookies. The browser can see a
   found stream's requests go out with more than one User-Agent (the request
   header, the frame's navigator.userAgent, the WebView setting), and the one
   the token is bound to may be any of them, or none of them.

   The stream sheet probes the link before it offers qualities. The design
   that ships: try each captured User-Agent in order, once each, moving on only
   when the site refuses (401/403). When all are refused, read the player frame
   again natively, once, with one User-Agent, and probe the fresh link it holds
   with that same User-Agent. The download then uses exactly the link and
   User-Agent that the probe got a 2xx with.

   The token can be bound to more than the User-Agent (one host also binds
   the Accept-Language the WebView sent, which native requests never send).
   Then no captured User-Agent works and only the re-read can: that is the
   case where bound is not in seen.

   Which page the re-read reads matters. A playlist on another site is
   requested with only the player's origin as Referer (the browsers' default
   referrer policy). That origin's root is the site's home page, which holds
   no player. So when the Referer is only an origin the re-read reads the
   tab's page and its iframes instead.

   Code: components/browser/StreamSheet.tsx (probe loop and Start),
   components/browser/FoundDownload.tsx downloadHeaders (Referer, Origin,
   cookies, User-Agent), MaglevBrowserView.kt noteNetwork and FoundTracker.add
   in FoundClassifier.kt (the candidate list), the engine call that re-reads
   the player frame natively. *)

EXTENDS Naturals, Sequences

CONSTANTS
  UAs,        \* User-Agents the WebView may send for a page, e.g. {"a", "b", "c"}
  MaxSeen,    \* how many distinct User-Agents the browser keeps per found item
  NativeUa,   \* the one User-Agent the native re-read uses
  DESIGN      \* "pairing" (ships), "firstUaWins", "retryForever", "downloadDefaultUa" or "rereadReferer"

VARIABLES
  seen,       \* the item's captured User-Agents, in the order the browser saw them; fixed per found item
  bound,      \* the User-Agent the site bound the link's token to; may be one the browser never captured
  canMint,    \* whether the player page (read itself, or as an iframe of the tab's page) holds a fresh link
  refKind,    \* the item's Referer: "frame" (the player page's full address) or "origin" (only its origin)
  phase,      \* the stream sheet: "probing", "ready" (qualities shown), "error" (refused), "downloading"
  log,        \* this round's probes, in order: [url, ua, item] where item = Referer/Origin/cookies sent
  reread,     \* the native re-read of the player frame happened this round
  rereadItem, \* the native re-read carried the item's Referer/Origin/cookies
  fresh,      \* the User-Agent the fresh link from the re-read is bound to, or "none"
  ok,         \* the (url, ua) pair the probe got a 2xx with, or NoPair
  dl          \* the (url, ua) pair the download was started with, or NoPair

vars == <<seen, bound, canMint, refKind, phase, log, reread, rereadItem, fresh, ok, dl>>

NoPair == [url |-> "none", ua |-> "none"]
Pair(u, a) == [url |-> u, ua |-> a]

\* Every order of up to MaxSeen distinct User-Agents.
SeenLists == UNION { { f \in [1..n -> UAs] : \A i, j \in 1..n : i # j => f[i] # f[j] } : n \in 1..MaxSeen }

Range(s) == { s[i] : i \in DOMAIN s }

\* The candidates the probe tries, in order. Today's dev keeps only the first one it saw.
Cands == IF DESIGN = "firstUaWins" THEN <<seen[1]>> ELSE seen

\* What the site says to a request: 2xx only for the link's own bound User-Agent.
Accepts(u, a) == (u = "orig" /\ a = bound) \/ (u = "fresh" /\ a = fresh)

Tried(u, a) == \E i \in DOMAIN log : log[i].url = u /\ log[i].ua = a

AllCandsTried == \A k \in DOMAIN Cands : Tried("orig", Cands[k])

\* A probe is sent and the site answers. Every probe carries the item's Referer/Origin/cookies.
Send(u, a) ==
  /\ log' = Append(log, [url |-> u, ua |-> a, item |-> TRUE])
  /\ IF Accepts(u, a)
       THEN /\ phase' = "ready"
            /\ ok' = Pair(u, a)
       ELSE /\ phase' = "probing"
            /\ ok' = ok

TypeOK ==
  /\ seen \in SeenLists
  /\ bound \in UAs
  /\ canMint \in BOOLEAN
  /\ refKind \in {"frame", "origin"}
  /\ phase \in {"probing", "ready", "error", "downloading"}
  /\ \A i \in DOMAIN log : log[i].url \in {"orig", "fresh"} /\ log[i].ua \in UAs \cup {NativeUa} /\ log[i].item \in BOOLEAN
  /\ reread \in BOOLEAN
  /\ rereadItem \in BOOLEAN
  /\ fresh \in {"none", NativeUa}
  /\ ok \in {NoPair} \cup [url : {"orig", "fresh"}, ua : UAs \cup {NativeUa}]
  /\ dl \in {NoPair} \cup [url : {"orig", "fresh"}, ua : UAs \cup {NativeUa}]

\* You tap a found stream: the sheet opens and starts probing. The site and
\* the browser's captures are whatever they are: TLC tries every mix.
Init ==
  /\ seen \in SeenLists
  /\ bound \in UAs
  /\ canMint \in BOOLEAN
  /\ refKind \in {"frame", "origin"}
  /\ phase = "probing"
  /\ log = <<>>
  /\ reread = FALSE
  /\ rereadItem = FALSE
  /\ fresh = "none"
  /\ ok = NoPair
  /\ dl = NoPair

\* The sheet probes the next candidate it has not tried this round.
\* The rejected "retryForever" wraps around to the first candidate instead of stopping.
SheetProbesCandidate ==
  /\ phase = "probing"
  /\ ~reread
  /\ IF DESIGN = "retryForever"
       THEN Send("orig", Cands[(Len(log) % Len(Cands)) + 1])
       ELSE /\ Len(log) < Len(Cands)
            /\ Send("orig", Cands[Len(log) + 1])
  /\ UNCHANGED <<seen, bound, canMint, refKind, reread, rereadItem, fresh, dl>>

\* The page the re-read reads. With a full Referer, the player page itself.
\* With only an origin, the shipped design reads the tab's page and its
\* iframes; the rejected "rereadReferer" reads the origin's root, the home page.
ReadPage == IF refKind = "frame" THEN "player"
            ELSE IF DESIGN = "rereadReferer" THEN "home" ELSE "tab"

\* Every candidate was refused: Maglev reads the player frame again natively,
\* once, with NativeUa and the item's Referer/Origin/cookies. If the page it
\* reads holds the player's playlist link (the home page never does), the site
\* mints a fresh token bound to NativeUa.
MaglevRereadsFrame ==
  /\ DESIGN \in {"pairing", "downloadDefaultUa", "rereadReferer"}
  /\ phase = "probing"
  /\ ~reread
  /\ Len(log) = Len(Cands)
  /\ reread' = TRUE
  /\ rereadItem' = TRUE
  /\ fresh' = IF canMint /\ ReadPage # "home" THEN NativeUa ELSE "none"
  /\ UNCHANGED <<seen, bound, canMint, refKind, phase, log, ok, dl>>

\* The sheet probes the fresh link with the same User-Agent the re-read used.
SheetProbesFreshLink ==
  /\ phase = "probing"
  /\ reread
  /\ fresh # "none"
  /\ ~Tried("fresh", fresh)
  /\ Send("fresh", fresh)
  /\ UNCHANGED <<seen, bound, canMint, refKind, reread, rereadItem, fresh, dl>>

\* Nothing left to try: the sheet shows "The site refused this link".
SheetShowsRefused ==
  /\ phase = "probing"
  /\ DESIGN # "retryForever"
  /\ Len(log) >= Len(Cands)
  /\ IF DESIGN = "firstUaWins" THEN TRUE
     ELSE reread /\ (fresh = "none" \/ Tried("fresh", fresh))
  /\ phase' = "error"
  /\ UNCHANGED <<seen, bound, canMint, refKind, log, reread, rereadItem, fresh, ok, dl>>

\* You tap Try again: a fresh bounded round, same site and same captures.
YouTryAgain ==
  /\ phase = "error"
  /\ phase' = "probing"
  /\ log' = <<>>
  /\ reread' = FALSE
  /\ rereadItem' = FALSE
  /\ fresh' = "none"
  /\ ok' = NoPair
  /\ UNCHANGED <<seen, bound, canMint, refKind, dl>>

\* You pick a quality and tap Start. The rejected "downloadDefaultUa" sends the
\* item's first User-Agent, whatever the probe used.
YouStart ==
  /\ phase = "ready"
  /\ phase' = "downloading"
  /\ dl' = IF DESIGN = "downloadDefaultUa" THEN Pair(ok.url, seen[1]) ELSE ok
  /\ UNCHANGED <<seen, bound, canMint, refKind, log, reread, rereadItem, fresh, ok>>

\* The download runs; the sheet is gone. A real end, not a hang.
Downloading ==
  /\ phase = "downloading"
  /\ UNCHANGED vars

Next ==
  \/ SheetProbesCandidate
  \/ MaglevRereadsFrame
  \/ SheetProbesFreshLink
  \/ SheetShowsRefused
  \/ YouTryAgain
  \/ YouStart
  \/ Downloading

Spec == Init /\ [][Next]_vars

\* The link can be fetched at all: the bound User-Agent is among the captured
\* ones, or the player page holds a fresh link a native read can get.
Possible == bound \in Range(seen) \/ canMint

\* Rules. A state with no step out also fails the run (TLC's deadlock check),
\* so "probing" can never get stuck.

\* The download's link and User-Agent are the pair the probe got a 2xx with.
DownloadUsesProbedPair == dl # NoPair => /\ ok # NoPair
                                        /\ dl = ok
                                        /\ Accepts(dl.url, dl.ua)

\* At most one probe per candidate plus one for the fresh link, and no pair twice in a round.
BoundedTries ==
  /\ Len(log) <= Len(Cands) + 1
  /\ \A i, j \in DOMAIN log : i # j => ~(log[i].url = log[j].url /\ log[i].ua = log[j].ua)

\* The native re-read, and the fresh link's probe, happen only after every candidate was refused.
RefreshLast ==
  /\ reread => (AllCandsTried /\ (ok = NoPair \/ ok.url = "fresh"))
  /\ \A i \in DOMAIN log : log[i].url = "fresh" => reread /\ i = Len(Cands) + 1

\* Every try carries the item's Referer/Origin/cookies, the re-read too.
KeepsRefererAndCookies ==
  /\ \A i \in DOMAIN log : log[i].item
  /\ reread => rereadItem

\* When the link can be fetched, the round never ends in the refused error.
FindsItWhenPossible == phase = "error" => ~Possible

\* The refused error comes only after everything was tried and refused.
ErrorIsFinal == phase = "error" =>
  /\ ok = NoPair
  /\ AllCandsTried
  /\ (DESIGN \in {"pairing", "downloadDefaultUa", "rereadReferer"} => reread /\ (fresh = "none" \/ Tried("fresh", fresh)))
=============================================================================
