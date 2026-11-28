------------------------------ MODULE ShareCard ------------------------------
(* How the share card treats a shared http(s) link that the link text alone can't
   place: its name has no extension on the file list, and it isn't a video site.
   Example: https://proof.ovh.net/files/10Mb.dat.

   The card asks the server, the same request "Add a link" makes
   (EngineHost.probeUrl), and waits at most 5 s. A file answer gets the file card
   with Download. A page answer gets the page card. A busy server, an error or no
   answer in time gets the "Couldn't check this link" card, which can ask again.

   One shared link per run is enough: each share opens its own card, and cards
   share nothing but the engine. *)

CONSTANTS
  DESIGN      \* "tellsWhy" (ShareCard.cfg), "asks" (Asks.cfg, Maglev 1.1), "today" (Today.cfg, 1.0)
              \* or "waitsForever" (WaitsForever.cfg)

VARIABLES
  card,       \* what the card shows: "none" (nothing shared yet), "checking", "file", "page",
              \* "unsure" (Couldn't check this link) or "closed"
  server,     \* what the server says when asked: "unasked" before the share, then "file", "page",
              \* "busy" (429 or 503: come back later) or "error" (any other failure, a refused request,
              \* a blocked network). Each ask can get a different answer.
  probe,      \* the card's request: "idle", "running" (the card waits for it), "answered", or "dropped"
              \* (the card stopped waiting; the request may still finish, and its answer changes nothing)
  late,       \* TRUE once 5 s have passed while the card said "Checking the link…" for this ask
  downloaded  \* TRUE once a download started from this card

vars == <<card, server, probe, late, downloaded>>

Answers == {"file", "page", "busy", "error"}

TypeOK ==
  /\ card \in {"none", "checking", "file", "page", "unsure", "closed"}
  /\ server \in {"unasked"} \cup Answers
  /\ probe \in {"idle", "running", "answered", "dropped"}
  /\ late \in BOOLEAN
  /\ downloaded \in BOOLEAN

Init ==
  /\ card = "none"
  /\ server = "unasked"
  /\ probe = "idle"
  /\ late = FALSE
  /\ downloaded = FALSE

\* What the card shows when it can't place the link: before this design, the page card.
NoAnswerCard == IF DESIGN = "tellsWhy" THEN "unsure" ELSE "page"

\* You share a link with an unknown extension. What the server will answer is
\* fixed now, so TLC tries each answer. The 1.0 card shows the page card at once.
YouShare(s) ==
  /\ card = "none"
  /\ server' = s
  /\ IF DESIGN = "today"
       THEN card' = "page" /\ probe' = "idle"
       ELSE card' = "checking" /\ probe' = "running"
  /\ UNCHANGED <<late, downloaded>>

\* The request comes back. An answer the card stopped waiting for changes nothing.
ServerAnswers ==
  /\ probe \in {"running", "dropped"}
  /\ IF probe = "running"
       THEN /\ probe' = "answered"
            /\ card' = CASE server = "file" -> "file"
                         [] server = "page" -> "page"
                         [] OTHER           -> NoAnswerCard
       ELSE UNCHANGED <<probe, card>>
  /\ UNCHANGED <<server, late, downloaded>>

\* Five seconds pass with no answer. The card stops waiting. The rejected design keeps waiting.
FiveSecondsPass ==
  /\ card = "checking"
  /\ ~late
  /\ late' = TRUE
  /\ IF DESIGN = "waitsForever"
       THEN UNCHANGED <<card, probe>>
       ELSE card' = NoAnswerCard /\ probe' = "dropped"
  /\ UNCHANGED <<server, downloaded>>

\* "Try again" on the Couldn't check this link card: a new ask with a fresh 5 s. The
\* server may answer differently this time (a busy server frees up, a network comes back).
\* An earlier ask still running is dropped, so only the new answer counts.
YouTryAgain(s) ==
  /\ card = "unsure"
  /\ card' = "checking"
  /\ server' = s
  /\ probe' = "running"
  /\ late' = FALSE
  /\ UNCHANGED downloaded

\* You close the card: the X, Back, a tap outside it, "Find videos on this page".
\* Android destroying the card ends the same way.
YouClose ==
  /\ card \in {"checking", "file", "page", "unsure"}
  /\ card' = "closed"
  /\ probe' = IF probe = "running" THEN "dropped" ELSE probe
  /\ UNCHANGED <<server, late, downloaded>>

\* You tap Download. The card adds the link and closes.
YouTapDownload ==
  /\ card = "file"
  /\ downloaded' = TRUE
  /\ card' = "closed"
  /\ UNCHANGED <<server, probe, late>>

\* The card is gone. Nothing more happens.
Done ==
  /\ card = "closed"
  /\ UNCHANGED vars

Next ==
  \/ \E s \in Answers : YouShare(s)
  \/ ServerAnswers
  \/ FiveSecondsPass
  \/ \E s \in Answers : YouTryAgain(s)
  \/ YouClose
  \/ YouTapDownload
  \/ Done

Spec == Init /\ [][Next]_vars

\* Rules: each one is an invariant, true in every state TLC can reach.

\* Download is never offered, or started, for a link the server didn't call a file.
NoDownloadForPage == (card = "file" \/ downloaded) => server = "file"

\* A closed card waits for nothing, so no late answer can change it or start a download.
QuietAfterClose == card = "closed" => probe # "running"

\* After 5 s the card no longer says "Checking the link…".
NeverStuck == ~(card = "checking" /\ late)

\* A link the server calls a file, within 5 s, is offered as a file.
FileOffered == (card \in {"page", "unsure"} /\ server = "file") => late

\* "This is a web page, not a file" only when the server answered, and called it a page.
PageOnlyForPage == (card = "page" /\ DESIGN # "today") => (server = "page" /\ probe = "answered")
=============================================================================
