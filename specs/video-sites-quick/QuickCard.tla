------------------------------ MODULE QuickCard ------------------------------
(* The Quick card for a shared video link (Maglev 1.3), from the share to the
   download, the background job, or Download options.

   The card opens at once, before anything is read. Download is enabled at once
   with the default quality: it writes a job to disk, closes the card, and the
   job reads and adds the video in the background. A read is a yt-dlp process
   with its own id, so Maglev can kill it (YoutubeDL.destroyProcessById). A kill
   can miss a process that hasn't started yet, so it keeps trying until the
   process is gone.

   Time is a few events, not seconds: 60 s pass ("This site is taking too
   long", the read keeps going), the 3-minute hard limit (the read is killed),
   and 10 minutes pass (a read result, on the card or handed to Download
   options, goes stale: its file links may have expired).

   What a link answers is fixed when it's shared: a video, a playlist, a
   stream-only video, or an error code Maglev doesn't know. So is how fast the
   site is: quick (before 60 s), slow (after 60 s, before the hard limit) or
   hangs (never). TLC tries every mix. *)

EXTENDS Naturals, FiniteSets

CONSTANTS
  DESIGN,     \* "shipped" (QuickCard.cfg), "shareDirect" (the shipped design with Download right away on,
              \* ShareDirect.cfg) or one of the rejected designs named in README.md
  MaxReads,   \* how many yt-dlp reads one run may start for the card and Download options
  MaxShares   \* how many links you share in one run

VARIABLES
  card,       \* what the card shows: "none" (nothing shared yet), "checking" (asking the server
              \* about a link that isn't on a known video host), "busy" (the server said 429/503),
              \* "reading", "slow" (This site is taking too long), "video", "playlist", "error",
              \* or "closed"
  cardRead,   \* the read the card is waiting for, 0 for none
  errCode,    \* the error card shown: "none", "streamOnly", "failed" (SITE_FAILED) or "timeout"
  shownFrom,  \* the read whose answer the card shows, 0 for none
  cardAge,    \* the age of the answer the card shows: "none", "fresh", "stale" (10 min old)
  proc,       \* each read's yt-dlp process: "unused", "starting" (execute called, the process
              \* isn't in the library's id map yet), "running", "gone"; in memory
  killing,    \* each read: TRUE while Maglev is still trying to kill its process
  owner,      \* who each read belongs to: "card", "job", "app" (Download options), "oldCard"
              \* (a card a later share didn't replace), or "none" (nobody is waiting for it)
  nextRead,   \* the id the next card or Download options read gets
  shares,     \* how many links were shared so far
  via,        \* how the current link is read: "host" (a known video host and path: read at once),
              \* or the server check's answer for any other link: "page", "forbidden" (403), "busy" (429)
  answer,     \* what the current link's read answers: "video", "playlist", "streamOnly", "odd"
  speed,      \* how fast the current link's site is: "quick", "slow" or "hangs"
  late,       \* TRUE once 60 s passed for the card's read
  quality,    \* the Video quality setting: "default" (Best, 1080p, 720p) or "ask" (Ask each time)
  picked,     \* TRUE once you picked a quality chip on the card (Ask each time)
  armed,      \* rejected design only: a Download tap held in the card's memory until the read lands
  job,        \* the latest background job: "none", "waiting" (on disk, no read), "reading", "adding",
              \* "recheck" (on disk at "adding" after Android closed Maglev: did the add land?),
              \* "added", "notified" (a notification with the reason and an action), "lost"
  jobRead,    \* the job's read, 0 for none
  jobAnswer,  \* what the job's link answers
  jobSpeed,   \* how fast the job's site is
  jobPicked,  \* TRUE when the job's quality is the default or one you picked
  jobAdds,    \* how many times the engine took the job's video
  deaths,     \* how many times Android closed Maglev
  bulkAdded,  \* TRUE once a whole playlist was added without the picker
  picker,     \* TRUE once Choose videos opened
  handoff,    \* the read result Download options holds: "none", "fresh", "stale" (10 min old)
  options,    \* Download options: "no", "reading" (waiting for a read), "open", "error"
  optAnswer,  \* what the link Download options reads answers
  optSpeed,   \* how fast that link's site is
  extraRead,  \* TRUE once Download options started a read while a fresh one existed
  usedStale,  \* TRUE once a download started from a stale read result
  browser,    \* Maglev's browser, opened from the stream-only error: "no", "playing", "sheet" (StreamSheet)
  fromBrowser,\* TRUE when the card on screen came from a stream the browser found
  silent,     \* TRUE once a card closed by itself after a read, with nothing shown
  bar,        \* Download right away: the bar at the bottom of the screen, "none", "shown" ("Adding to
              \* Maglev" with Undo and Open, the job is on disk) or "already" ("Already adding this video")
  recent,     \* TRUE while this process remembers which download the job added (in memory, 30 s)
  leftBehind, \* TRUE once an Undo left a download in Transfers, or let one be added after it
  extraJob,   \* TRUE once a second live job was written for the same page link
  pending,    \* rejected design only: shares that checked "no job for this link" and haven't written yet
  addRead     \* Add a link: the read the open screen is waiting for, 0 for none (the screen is closed or not reading)

vars == <<card, cardRead, errCode, shownFrom, cardAge, proc, killing, owner, nextRead, shares, via,
          answer, speed, late, quality, picked, armed, job, jobRead, jobAnswer, jobSpeed, jobPicked,
          jobAdds, deaths, bulkAdded, picker, handoff, options, optAnswer, optSpeed, extraRead,
          usedStale, browser, fromBrowser, silent, bar, recent, leftBehind, extraJob, pending, addRead>>

\* What only the shares with no card change. Every other step leaves them as they are.
shareVars == <<bar, recent, leftBehind, extraJob, pending, addRead>>

\* Reads 1..MaxReads are for the card, Try again and Download options. One more
\* slot is the job's own read (a stale card, or after Android closed Maglev). A
\* new job can take it again once the last one's process is gone.
JobSlot == MaxReads + 1
Reads == 1..JobSlot
Live == {"starting", "running"}
Answers == {"video", "playlist", "streamOnly", "odd"}
Speeds == {"quick", "slow", "hangs"}
Ways == {"host", "page", "forbidden", "busy"}
OpenCards == {"checking", "busy", "reading", "slow", "video", "playlist", "error"}
JobBusy == {"waiting", "reading", "adding", "recheck"}

\* The cards Download and More options are on. The rejected "slowDisables" design
\* turns them off on "This site is taking too long", while the read still runs.
ActionCards == IF DESIGN = "slowDisables" THEN {"reading", "video"} ELSE {"reading", "slow", "video"}

\* The error card each answer gets. An error code Maglev doesn't know is "Couldn't read this video".
CodeFor(a) == CASE a = "streamOnly" -> "streamOnly"
                [] OTHER            -> "failed"

\* What each error card offers besides Close.
WayOut(c) == CASE c = "streamOnly" -> {"browser"}
               [] c = "failed"     -> {"retry", "browser"}
               [] c = "timeout"    -> {"retry", "browser"}
               [] OTHER            -> {}

TypeOK ==
  /\ card \in {"none", "closed"} \cup OpenCards
  /\ cardRead \in 0..JobSlot
  /\ errCode \in {"none", "streamOnly", "failed", "timeout"}
  /\ shownFrom \in 0..JobSlot
  /\ cardAge \in {"none", "fresh", "stale"}
  /\ proc \in [Reads -> {"unused", "starting", "running", "gone"}]
  /\ killing \in [Reads -> BOOLEAN]
  /\ owner \in [Reads -> {"card", "job", "app", "oldCard", "none"}]
  /\ nextRead \in 1..(MaxReads + 1)
  /\ shares \in 0..MaxShares
  /\ via \in Ways
  /\ answer \in Answers
  /\ speed \in Speeds
  /\ late \in BOOLEAN
  /\ quality \in {"default", "ask"}
  /\ picked \in BOOLEAN
  /\ armed \in BOOLEAN
  /\ job \in {"none", "added", "notified", "lost", "cancelled"} \cup JobBusy
  /\ jobRead \in 0..JobSlot
  /\ jobAnswer \in Answers
  /\ jobSpeed \in Speeds
  /\ jobPicked \in BOOLEAN
  /\ jobAdds \in 0..2
  /\ deaths \in 0..1
  /\ bulkAdded \in BOOLEAN
  /\ picker \in BOOLEAN
  /\ handoff \in {"none", "fresh", "stale"}
  /\ options \in {"no", "reading", "open", "error"}
  /\ optAnswer \in Answers
  /\ optSpeed \in Speeds
  /\ extraRead \in BOOLEAN
  /\ usedStale \in BOOLEAN
  /\ browser \in {"no", "playing", "sheet"}
  /\ fromBrowser \in BOOLEAN
  /\ silent \in BOOLEAN
  /\ bar \in {"none", "shown", "already"}
  /\ recent \in BOOLEAN
  /\ leftBehind \in BOOLEAN
  /\ extraJob \in BOOLEAN
  /\ pending \in 0..MaxShares
  /\ addRead \in 0..JobSlot

Init ==
  /\ card = "none"
  /\ cardRead = 0
  /\ errCode = "none"
  /\ shownFrom = 0
  /\ cardAge = "none"
  /\ proc = [r \in Reads |-> "unused"]
  /\ killing = [r \in Reads |-> FALSE]
  /\ owner = [r \in Reads |-> "none"]
  /\ nextRead = 1
  /\ shares = 0
  /\ via = "host"
  /\ answer = "video"
  /\ speed = "quick"
  /\ late = FALSE
  /\ quality \in {"default", "ask"}
  /\ picked = FALSE
  /\ armed = FALSE
  /\ job = "none"
  /\ jobRead = 0
  /\ jobAnswer = "video"
  /\ jobSpeed = "quick"
  /\ jobPicked = FALSE
  /\ jobAdds = 0
  /\ deaths = 0
  /\ bulkAdded = FALSE
  /\ picker = FALSE
  /\ handoff = "none"
  /\ options = "no"
  /\ optAnswer = "video"
  /\ optSpeed = "quick"
  /\ extraRead = FALSE
  /\ usedStale = FALSE
  /\ browser = "no"
  /\ fromBrowser = FALSE
  /\ silent = FALSE
  /\ bar = "none"
  /\ recent = FALSE
  /\ leftBehind = FALSE
  /\ extraJob = FALSE
  /\ pending = 0
  /\ addRead = 0

\* ---- Helpers: dropping reads and starting one --------------------------------

\* Download right away is checked in its own designs with fewer reads: the card
\* alone already fills TLC's time budget at three.
DirectOn == DESIGN \in {"shareDirect", "dedupeOutsideLock", "undoOnlyDeletesFile"}

\* The rejected design "dropWithoutKill" stops listening to a read but leaves its process running.
Kills == DESIGN # "dropWithoutKill"

\* The set holding read r, or nothing when r is 0.
One(r) == IF r = 0 THEN {} ELSE {r}

\* After a step that drops the reads in D and starts read n (0: none) for owner o.
OwnerAfter(D, n, o) == [r \in Reads |-> IF r = n THEN o ELSE IF r \in D THEN "none" ELSE owner[r]]
KillingAfter(D) == [r \in Reads |-> IF r \in D /\ proc[r] \in Live /\ Kills THEN TRUE ELSE killing[r]]
ProcAfter(n) == [r \in Reads |-> IF r = n THEN "starting" ELSE proc[r]]

CanStart == nextRead <= MaxReads

\* The reads Download options is waiting for. The Add a link screen's own read is owned the same way
\* ("app") but is its own thing: leaving Download options never touches it.
AppReads == {r \in Reads : owner[r] = "app" /\ r # addRead}

\* The shipped design with the Add a link hand-off on (AddLinkHandoff.cfg). Off in the other .cfg files,
\* which keeps their state spaces as they were.
AddLinkOn == DESIGN = "addLink"

\* ---- You ------------------------------------------------------------------

\* You share a link. A card already open is replaced and its read is killed; the
\* rejected "cardPerShare" design opens a second card and leaves the first one reading.
\* A known video host on a video path is read at once; any other link asks the server first.
YouShare(w, a, s) ==
  /\ shares < MaxShares
  /\ w = "host" => CanStart
  /\ LET old == IF card \in OpenCards THEN One(cardRead) ELSE {}
         n   == IF w = "host" THEN nextRead ELSE 0
     IN /\ owner' = IF DESIGN = "cardPerShare"
                      THEN [r \in Reads |-> IF r = n THEN "card" ELSE IF r \in old THEN "oldCard" ELSE owner[r]]
                      ELSE OwnerAfter(old, n, "card")
        /\ killing' = IF DESIGN = "cardPerShare" THEN killing ELSE KillingAfter(old)
        /\ proc' = ProcAfter(n)
        /\ cardRead' = n
        /\ nextRead' = IF n = 0 THEN nextRead ELSE nextRead + 1
        /\ card' = IF w = "host" THEN "reading" ELSE "checking"
  /\ shares' = shares + 1
  /\ via' = w
  /\ answer' = a
  /\ speed' = s
  /\ late' = FALSE
  /\ picked' = FALSE
  /\ armed' = FALSE
  /\ errCode' = "none"
  /\ shownFrom' = 0
  /\ cardAge' = "none"
  /\ fromBrowser' = FALSE
  /\ UNCHANGED <<quality, job, jobRead, jobAnswer, jobSpeed, jobPicked, jobAdds, deaths, bulkAdded, picker,
                 handoff, options, optAnswer, optSpeed, extraRead, usedStale, browser, silent>>
  /\ bar' = "none"
  /\ UNCHANGED <<recent, leftBehind, extraJob, pending, addRead>>

\* You close the card: the X, Back, a tap outside it. Its read is killed.
YouClose ==
  /\ card \in OpenCards
  /\ card' = "closed"
  /\ owner' = OwnerAfter(One(cardRead), 0, "none")
  /\ killing' = KillingAfter(One(cardRead))
  /\ armed' = FALSE
  /\ cardAge' = "none"
  /\ UNCHANGED <<cardRead, errCode, shownFrom, proc, nextRead, shares, via, answer, speed, late,
                 quality, picked, job, jobRead, jobAnswer, jobSpeed, jobPicked, jobAdds, deaths, bulkAdded,
                 picker, handoff, options, optAnswer, optSpeed, extraRead, usedStale, browser, fromBrowser,
                 silent>>
  /\ UNCHANGED shareVars

\* Try again, on "This site is taking too long" or "Couldn't read this video": the
\* old read is killed and a new one starts, with a fresh clock.
YouTryAgain ==
  /\ \/ card = "slow"
     \/ card = "error" /\ errCode \in {"failed", "timeout"}
  /\ CanStart
  /\ owner' = OwnerAfter(One(cardRead), nextRead, "card")
  /\ killing' = KillingAfter(One(cardRead))
  /\ proc' = ProcAfter(nextRead)
  /\ cardRead' = nextRead
  /\ nextRead' = nextRead + 1
  /\ card' = "reading"
  /\ late' = FALSE
  /\ errCode' = "none"
  /\ shownFrom' = 0
  /\ cardAge' = "none"
  /\ UNCHANGED <<shares, via, answer, speed, quality, picked, armed, job, jobRead, jobAnswer,
                 jobSpeed, jobPicked, jobAdds, deaths, bulkAdded, picker, handoff, options, optAnswer,
                 optSpeed, extraRead, usedStale, browser, fromBrowser, silent>>
  /\ UNCHANGED shareVars

\* With "Ask each time", you pick a quality chip. Chips show only once the read landed.
YouPickQuality ==
  /\ card = "video" /\ quality = "ask" /\ ~picked
  /\ picked' = TRUE
  /\ UNCHANGED <<card, cardRead, errCode, shownFrom, cardAge, proc, killing, owner, nextRead, shares,
                 via, answer, speed, late, quality, armed, job, jobRead, jobAnswer, jobSpeed, jobPicked,
                 jobAdds, deaths, bulkAdded, picker, handoff, options, optAnswer, optSpeed, extraRead,
                 usedStale, browser, fromBrowser, silent>>
  /\ UNCHANGED shareVars

\* Download is on at once with the default quality, and stays on while the read
\* runs, also after 60 s. With "Ask each time" it waits for the read and a pick.
\* The model follows one job at a time, so a new tap waits until the last job
\* ended (jobs share nothing but the engine); the rejected "oneJobEver" design
\* allows only one job per run, so a second share never gets Download.
DownloadEnabled ==
  /\ card \in ActionCards
  /\ quality = "ask" => (card = "video" /\ picked)
  /\ IF DESIGN = "oneJobEver" THEN job = "none" ELSE job \notin JobBusy

MoreOptionsEnabled ==
  /\ card \in ActionCards
  /\ options = "no"
  /\ ~armed

\* You tap Download. The job is written to disk and the card closes. A read still
\* running goes to the job. A fresh answer is added as it is. A stale one (10 min
\* old: its file links may have expired) is read again by the job; the rejected
\* "cardNeverStale" design adds it anyway. The rejected "armedDownload" design
\* keeps the tap in the card's memory and acts on whatever the read answers.
YouTapDownload ==
  /\ DownloadEnabled
  /\ ~armed
  /\ IF DESIGN = "armedDownload" /\ card = "reading"
       THEN /\ armed' = TRUE
            /\ UNCHANGED <<card, owner, job, jobRead, jobAnswer, jobSpeed, jobPicked, jobAdds, usedStale>>
       ELSE /\ card' = "closed"
            /\ armed' = FALSE
            /\ jobAnswer' = answer
            /\ jobSpeed' = speed
            /\ jobPicked' = (quality = "default" \/ picked)
            /\ jobAdds' = 0
            /\ CASE card \in {"reading", "slow"} ->
                      /\ job' = "reading"
                      /\ jobRead' = cardRead
                      /\ owner' = [owner EXCEPT ![cardRead] = "job"]
                      /\ UNCHANGED usedStale
                 [] cardAge = "stale" /\ DESIGN # "cardNeverStale" ->
                      /\ job' = "waiting"
                      /\ jobRead' = 0
                      /\ UNCHANGED <<owner, usedStale>>
                 [] OTHER ->
                      /\ job' = "adding"
                      /\ jobRead' = 0
                      /\ usedStale' = (usedStale \/ cardAge = "stale")
                      /\ UNCHANGED owner
  /\ UNCHANGED <<cardRead, errCode, shownFrom, cardAge, proc, killing, nextRead, shares, via, answer, speed,
                 late, quality, picked, deaths, bulkAdded, picker, handoff, options, optAnswer, optSpeed,
                 extraRead, browser, fromBrowser, silent>>
  /\ UNCHANGED shareVars

\* Choose videos on the playlist card opens the picker (PlaylistQueue.tla takes it
\* from there). The rejected "oneTapAnyPlaylist" design adds the whole list at once.
YouChooseVideos ==
  /\ card = "playlist"
  /\ card' = "closed"
  /\ IF DESIGN = "oneTapAnyPlaylist"
       THEN bulkAdded' = TRUE /\ UNCHANGED picker
       ELSE picker' = TRUE /\ UNCHANGED bulkAdded
  /\ UNCHANGED <<cardRead, errCode, shownFrom, cardAge, proc, killing, owner, nextRead, shares, via, answer,
                 speed, late, quality, picked, armed, job, jobRead, jobAnswer, jobSpeed, jobPicked, jobAdds,
                 deaths, handoff, options, optAnswer, optSpeed, extraRead, usedStale, browser, fromBrowser,
                 silent>>
  /\ UNCHANGED shareVars

\* More options opens Download options in Maglev. It uses the card's read: the
\* running read itself, or the answer with its age (a stale one is read again
\* there). The rejected "readsAgain" design always starts a read of its own.
YouTapMoreOptions ==
  /\ MoreOptionsEnabled
  /\ card' = "closed"
  /\ optAnswer' = answer
  /\ optSpeed' = speed
  /\ IF DESIGN = "readsAgain"
       THEN /\ CanStart
            /\ owner' = OwnerAfter(One(cardRead), nextRead, "app")
            /\ killing' = KillingAfter(One(cardRead))
            /\ proc' = ProcAfter(nextRead)
            /\ nextRead' = nextRead + 1
            /\ options' = "reading"
            /\ extraRead' = TRUE
            /\ handoff' = "none"
       ELSE /\ IF card \in {"reading", "slow"}
                 THEN /\ owner' = [owner EXCEPT ![cardRead] = "app"]
                      /\ options' = "reading"
                      /\ handoff' = "none"
                 ELSE /\ options' = "open"
                      /\ handoff' = cardAge
                      /\ UNCHANGED owner
            /\ UNCHANGED <<killing, proc, nextRead, extraRead>>
  /\ UNCHANGED <<cardRead, errCode, shownFrom, cardAge, shares, via, answer, speed, late, quality, picked,
                 armed, job, jobRead, jobAnswer, jobSpeed, jobPicked, jobAdds, deaths, bulkAdded, picker,
                 usedStale, browser, fromBrowser, silent>>
  /\ UNCHANGED shareVars

\* Download in Download options. The rejected "staleHandoff" design uses a read
\* result however old it is.
YouDownloadFromOptions ==
  /\ options = "open"
  /\ DESIGN # "staleHandoff" => handoff = "fresh"
  /\ options' = "no"
  /\ handoff' = "none"
  /\ usedStale' = (usedStale \/ handoff = "stale")
  /\ UNCHANGED <<card, cardRead, errCode, shownFrom, cardAge, proc, killing, owner, nextRead, shares, via,
                 answer, speed, late, quality, picked, armed, job, jobRead, jobAnswer, jobSpeed, jobPicked,
                 jobAdds, deaths, bulkAdded, picker, optAnswer, optSpeed, extraRead, browser, fromBrowser,
                 silent>>
  /\ UNCHANGED shareVars

\* Try again on Download options' error: a new read of the same link.
YouRetryOptions ==
  /\ options = "error"
  /\ CanStart
  /\ options' = "reading"
  /\ owner' = OwnerAfter(AppReads, nextRead, "app")
  /\ killing' = KillingAfter(AppReads)
  /\ proc' = ProcAfter(nextRead)
  /\ nextRead' = nextRead + 1
  /\ UNCHANGED <<card, cardRead, errCode, shownFrom, cardAge, shares, via, answer, speed, late,
                 quality, picked, armed, job, jobRead, jobAnswer, jobSpeed, jobPicked, jobAdds, deaths,
                 bulkAdded, picker, handoff, optAnswer, optSpeed, extraRead, usedStale, browser, fromBrowser,
                 silent>>
  /\ UNCHANGED shareVars

\* You go back from Download options. A read it was waiting for is killed, and
\* the result it held is dropped.
YouLeaveOptions ==
  /\ options \in {"open", "reading", "error"}
  /\ owner' = OwnerAfter(AppReads, 0, "none")
  /\ killing' = KillingAfter(AppReads)
  /\ options' = "no"
  /\ handoff' = "none"
  /\ UNCHANGED <<card, cardRead, errCode, shownFrom, cardAge, proc, nextRead, shares, via, answer, speed,
                 late, quality, picked, armed, job, jobRead, jobAnswer, jobSpeed, jobPicked, jobAdds, deaths,
                 bulkAdded, picker, optAnswer, optSpeed, extraRead, usedStale, browser, fromBrowser, silent>>
  /\ UNCHANGED shareVars

\* "Open in Maglev's browser" on the stream-only error. You play the video there.
YouOpenBrowser ==
  /\ card = "error" /\ errCode = "streamOnly"
  /\ card' = "closed"
  /\ browser' = "playing"
  /\ UNCHANGED <<cardRead, errCode, shownFrom, cardAge, proc, killing, owner, nextRead, shares, via, answer,
                 speed, late, quality, picked, armed, job, jobRead, jobAnswer, jobSpeed, jobPicked, jobAdds,
                 deaths, bulkAdded, picker, handoff, options, optAnswer, optSpeed, extraRead, usedStale,
                 fromBrowser, silent>>
  /\ UNCHANGED shareVars

\* You tap the stream the browser found while the video played. It opens the
\* stream sheet. The rejected "streamToPageRead" design (1.2's pickFile) sends
\* it to a read of the page, which finds the same stream-only video.
YouTapFoundStream ==
  /\ browser = "playing"
  /\ IF DESIGN = "streamToPageRead"
       THEN /\ CanStart
            /\ browser' = "no"
            /\ card' = "reading"
            /\ LET old == IF card \in OpenCards THEN One(cardRead) ELSE {}
               IN /\ owner' = OwnerAfter(old, nextRead, "card")
                  /\ killing' = KillingAfter(old)
            /\ proc' = ProcAfter(nextRead)
            /\ cardRead' = nextRead
            /\ nextRead' = nextRead + 1
            /\ late' = FALSE
            /\ errCode' = "none"
            /\ shownFrom' = 0
            /\ cardAge' = "none"
            /\ fromBrowser' = TRUE
            /\ via' = "host"
       ELSE /\ browser' = "sheet"
            /\ UNCHANGED <<card, owner, killing, proc, cardRead, nextRead, late, errCode, shownFrom,
                           cardAge, fromBrowser, via>>
  /\ UNCHANGED <<shares, answer, speed, quality, picked, armed, job, jobRead, jobAnswer, jobSpeed,
                 jobPicked, jobAdds, deaths, bulkAdded, picker, handoff, options, optAnswer, optSpeed,
                 extraRead, usedStale, silent>>
  /\ UNCHANGED shareVars

\* ---- The server, yt-dlp, timers --------------------------------------------

\* The server check answers for a link that isn't on a known video host. A page,
\* or a 403 on a link with no file extension, gets a quiet read of the shared
\* link (the probe gives no final URL for those). A busy server (429, 503) gets
\* "The server is busy" and no read; the rejected "readOn429" design reads it anyway.
ServerAnswers ==
  /\ card = "checking"
  /\ IF via \in {"page", "forbidden"} \/ (via = "busy" /\ DESIGN = "readOn429")
       THEN /\ CanStart
            /\ card' = "reading"
            /\ owner' = OwnerAfter({}, nextRead, "card")
            /\ proc' = ProcAfter(nextRead)
            /\ cardRead' = nextRead
            /\ nextRead' = nextRead + 1
       ELSE /\ card' = "busy"
            /\ UNCHANGED <<owner, proc, cardRead, nextRead>>
  /\ UNCHANGED <<errCode, shownFrom, cardAge, killing, shares, via, answer, speed, late, quality, picked,
                 armed, job, jobRead, jobAnswer, jobSpeed, jobPicked, jobAdds, deaths, bulkAdded, picker,
                 handoff, options, optAnswer, optSpeed, extraRead, usedStale, browser, fromBrowser, silent>>
  /\ UNCHANGED shareVars

\* The yt-dlp process starts and the library puts it in its id map. Only now can
\* destroyProcessById find it.
ProcessStarts(r) ==
  /\ proc[r] = "starting"
  /\ proc' = [proc EXCEPT ![r] = "running"]
  /\ UNCHANGED <<card, cardRead, errCode, shownFrom, cardAge, killing, owner, nextRead, shares, via,
                 answer, speed, late, quality, picked, armed, job, jobRead, jobAnswer, jobSpeed, jobPicked,
                 jobAdds, deaths, bulkAdded, picker, handoff, options, optAnswer, optSpeed, extraRead,
                 usedStale, browser, fromBrowser, silent>>
  /\ UNCHANGED shareVars

\* Maglev calls destroyProcessById. On a running process it works. On one that
\* hasn't started yet it returns false: the shipped design tries again until the
\* process is gone (so this step changes nothing yet); the rejected "killOnce"
\* design gives up after one try.
KillerTries(r) ==
  /\ killing[r]
  /\ proc[r] \in Live
  /\ IF proc[r] = "running"
       THEN proc' = [proc EXCEPT ![r] = "gone"] /\ killing' = [killing EXCEPT ![r] = FALSE]
       ELSE /\ DESIGN = "killOnce"
            /\ killing' = [killing EXCEPT ![r] = FALSE]
            /\ UNCHANGED proc
  /\ UNCHANGED <<card, cardRead, errCode, shownFrom, cardAge, owner, nextRead, shares, via, answer, speed,
                 late, quality, picked, armed, job, jobRead, jobAnswer, jobSpeed, jobPicked, jobAdds, deaths,
                 bulkAdded, picker, handoff, options, optAnswer, optSpeed, extraRead, usedStale, browser,
                 fromBrowser, silent>>
  /\ UNCHANGED shareVars

\* What a read answers, and whether it can answer now. The card's read answers by
\* the site's speed: a quick site before 60 s, a slow one after. A site that hangs
\* never answers. A read nobody waits for can answer anything at any time.
CardReadCanAnswer == speed = "quick" \/ (speed = "slow" /\ late)

ReadAnswers(r, a) ==
  /\ proc[r] = "running"
  /\ r # addRead   \* the Add a link screen's read answers in AddLinkAnswers
  /\ proc' = [proc EXCEPT ![r] = "gone"]
  /\ killing' = [killing EXCEPT ![r] = FALSE]
  /\ CASE owner[r] = "card" /\ r = cardRead /\ ~killing[r] ->
            \* The card's own read: the card shows what it found.
            /\ CardReadCanAnswer
            /\ a = answer
            /\ shownFrom' = r
            /\ cardAge' = IF a \in {"video", "playlist"} THEN "fresh" ELSE "none"
            /\ IF armed
                 THEN \* rejected design: the held tap acts on whatever came back
                      /\ card' = "closed"
                      /\ armed' = FALSE
                      /\ bulkAdded' = (bulkAdded \/ a = "playlist")
                      /\ errCode' = errCode
                 ELSE /\ armed' = FALSE
                      /\ UNCHANGED bulkAdded
                      /\ IF a = "odd" /\ DESIGN = "unknownCloses"
                           THEN card' = "closed" /\ errCode' = errCode
                           ELSE /\ card' = CASE a = "video"    -> "video"
                                             [] a = "playlist" -> "playlist"
                                             [] OTHER          -> "error"
                                /\ errCode' = IF a \in {"video", "playlist"} THEN "none" ELSE CodeFor(a)
            /\ silent' = (silent \/ (a = "odd" /\ DESIGN = "unknownCloses"))
            /\ UNCHANGED <<job, jobAdds, options, handoff, picker>>
       [] owner[r] = "job" /\ r = jobRead /\ ~killing[r] ->
            \* The background job's read. A video is added; anything else posts a
            \* notification: "This link is a playlist" with Choose videos, or the error's
            \* title, body and action.
            /\ jobSpeed # "hangs"
            /\ a = jobAnswer
            /\ job' = IF a = "video" THEN "adding" ELSE "notified"
            /\ UNCHANGED <<card, shownFrom, cardAge, armed, bulkAdded, errCode, silent, jobAdds, options,
                           handoff, picker>>
       [] owner[r] = "app" /\ ~killing[r] ->
            \* Download options was waiting. It shows what the read found: the video,
            \* Choose videos for a playlist, or the error with Try again. The rejected
            \* "optionsAssumeVideo" design opens the video form whatever came back.
            /\ optSpeed # "hangs"
            /\ a = optAnswer
            /\ CASE a = "video" \/ DESIGN = "optionsAssumeVideo" ->
                      options' = "open" /\ handoff' = "fresh" /\ UNCHANGED picker
                 [] a = "playlist" ->
                      options' = "no" /\ handoff' = "none" /\ picker' = TRUE
                 [] OTHER ->
                      options' = "error" /\ handoff' = "none" /\ UNCHANGED picker
            /\ UNCHANGED <<card, shownFrom, cardAge, armed, bulkAdded, errCode, silent, job, jobAdds>>
       [] OTHER ->
            \* Nobody waits for this read. The rejected "anyAnswerShown" design still puts
            \* its answer on whatever card is reading now.
            IF DESIGN = "anyAnswerShown" /\ card \in {"reading", "slow"}
              THEN /\ card' = "video"
                   /\ shownFrom' = r
                   /\ cardAge' = "fresh"
                   /\ UNCHANGED <<armed, bulkAdded, errCode, silent, job, jobAdds, options, handoff, picker>>
              ELSE UNCHANGED <<card, shownFrom, cardAge, armed, bulkAdded, errCode, silent, job, jobAdds,
                               options, handoff, picker>>
  /\ UNCHANGED <<cardRead, owner, nextRead, shares, via, answer, speed, late, quality, picked,
                 jobRead, jobAnswer, jobSpeed, jobPicked, deaths, optAnswer, optSpeed, extraRead, usedStale,
                 browser, fromBrowser>>
  /\ UNCHANGED shareVars

\* 60 s pass with no answer. The card says "This site is taking too long", and the
\* read keeps going, so a late answer still lands. The rejected "dropLateAnswer"
\* design (a hard 30 s limit) kills the read here.
SixtySecondsPass ==
  /\ card = "reading"
  /\ cardRead # 0
  /\ ~late
  /\ speed # "quick"
  /\ late' = TRUE
  /\ card' = "slow"
  /\ IF DESIGN = "dropLateAnswer"
       THEN /\ owner' = OwnerAfter({cardRead}, 0, "none")
            /\ killing' = KillingAfter({cardRead})
       ELSE UNCHANGED <<owner, killing>>
  /\ UNCHANGED <<cardRead, errCode, shownFrom, cardAge, proc, nextRead, shares, via, answer, speed, quality,
                 picked, armed, job, jobRead, jobAnswer, jobSpeed, jobPicked, jobAdds, deaths, bulkAdded,
                 picker, handoff, options, optAnswer, optSpeed, extraRead, usedStale, browser, fromBrowser,
                 silent>>
  /\ UNCHANGED shareVars

\* The 3-minute hard limit: a site that never answers. The read is killed and the
\* card says "Couldn't read this video" with Try again.
HardLimit ==
  /\ card = "slow"
  /\ speed = "hangs"
  /\ cardRead # 0
  /\ owner[cardRead] = "card"
  /\ card' = "error"
  /\ errCode' = "timeout"
  /\ owner' = OwnerAfter({cardRead}, 0, "none")
  /\ killing' = KillingAfter({cardRead})
  /\ UNCHANGED <<cardRead, shownFrom, cardAge, proc, nextRead, shares, via, answer, speed, late, quality,
                 picked, armed, job, jobRead, jobAnswer, jobSpeed, jobPicked, jobAdds, deaths, bulkAdded,
                 picker, handoff, options, optAnswer, optSpeed, extraRead, usedStale, browser, fromBrowser,
                 silent>>
  /\ UNCHANGED shareVars

\* A link the server check called a page (or 403) is a guess: it isn't on the list of
\* video sites, so the read gets about 20 s, not 60. The read is killed and the card says
\* "Couldn't read this video", with Try again and Maglev's browser. A known site never
\* gives up this way. The card's wait ends at the deadline whether or not another caller
\* holds the same read: the card lets go of its own hold only, so a read a background
\* job shares keeps running for the job and is never cancelled by the card.
PageGiveUp ==
  /\ card = "reading"
  /\ via \in {"page", "forbidden"}
  /\ speed # "quick"
  /\ cardRead # 0
  /\ owner[cardRead] = "card"
  /\ card' = "error"
  /\ errCode' = "timeout"
  /\ owner' = OwnerAfter({cardRead}, 0, "none")
  /\ killing' = KillingAfter({cardRead})
  /\ UNCHANGED <<cardRead, shownFrom, cardAge, proc, nextRead, shares, via, answer, speed, late, quality,
                 picked, armed, job, jobRead, jobAnswer, jobSpeed, jobPicked, jobAdds, deaths, bulkAdded,
                 picker, handoff, options, optAnswer, optSpeed, extraRead, usedStale, browser, fromBrowser,
                 silent>>
  /\ UNCHANGED shareVars

\* The same 3-minute limit on a read Download options waits for: the read is
\* killed and the screen shows "Couldn't read this video" with Try again.
OptionsHardLimit ==
  /\ options = "reading"
  /\ optSpeed = "hangs"
  /\ options' = "error"
  /\ owner' = OwnerAfter(AppReads, 0, "none")
  /\ killing' = KillingAfter(AppReads)
  /\ UNCHANGED <<card, cardRead, errCode, shownFrom, cardAge, proc, nextRead, shares, via, answer, speed,
                 late, quality, picked, armed, job, jobRead, jobAnswer, jobSpeed, jobPicked, jobAdds, deaths,
                 bulkAdded, picker, handoff, optAnswer, optSpeed, extraRead, usedStale, browser, fromBrowser,
                 silent>>
  /\ UNCHANGED shareVars

\* 10 minutes pass for the answer on the card: it goes stale.
CardGoesStale ==
  /\ cardAge = "fresh"
  /\ cardAge' = "stale"
  /\ UNCHANGED <<card, cardRead, errCode, shownFrom, proc, killing, owner, nextRead, shares, via,
                 answer, speed, late, quality, picked, armed, job, jobRead, jobAnswer, jobSpeed, jobPicked,
                 jobAdds, deaths, bulkAdded, picker, handoff, options, optAnswer, optSpeed, extraRead,
                 usedStale, browser, fromBrowser, silent>>
  /\ UNCHANGED shareVars

\* 10 minutes pass for the result Download options holds: it goes stale.
HandoffGoesStale ==
  /\ handoff = "fresh"
  /\ handoff' = "stale"
  /\ UNCHANGED <<card, cardRead, errCode, shownFrom, cardAge, proc, killing, owner, nextRead, shares, via,
                 answer, speed, late, quality, picked, armed, job, jobRead, jobAnswer, jobSpeed, jobPicked,
                 jobAdds, deaths, bulkAdded, picker, options, optAnswer, optSpeed, extraRead, usedStale,
                 browser, fromBrowser, silent>>
  /\ UNCHANGED shareVars

\* Download options sees a stale result and reads again before Download is enabled.
OptionsReadsAgain ==
  /\ options = "open"
  /\ handoff = "stale"
  /\ DESIGN # "staleHandoff"
  /\ CanStart
  /\ options' = "reading"
  /\ handoff' = "none"
  /\ owner' = OwnerAfter({}, nextRead, "app")
  /\ proc' = ProcAfter(nextRead)
  /\ nextRead' = nextRead + 1
  /\ UNCHANGED <<card, cardRead, errCode, shownFrom, cardAge, killing, shares, via, answer, speed, late,
                 quality, picked, armed, job, jobRead, jobAnswer, jobSpeed, jobPicked, jobAdds, deaths,
                 bulkAdded, picker, optAnswer, optSpeed, extraRead, usedStale, browser, fromBrowser, silent>>
  /\ UNCHANGED shareVars

\* ---- The background job ----------------------------------------------------

\* A job on disk with no read (a stale card, or after Android closed Maglev)
\* starts its own read.
JobStartsRead ==
  /\ job = "waiting"
  /\ proc[JobSlot] \notin Live
  /\ ~killing[JobSlot]
  /\ job' = "reading"
  /\ jobRead' = JobSlot
  /\ owner' = OwnerAfter({}, JobSlot, "job")
  /\ proc' = ProcAfter(JobSlot)
  /\ UNCHANGED <<card, cardRead, errCode, shownFrom, cardAge, killing, nextRead, shares, via, answer, speed,
                 late, quality, picked, armed, jobAnswer, jobSpeed, jobPicked, jobAdds, deaths, bulkAdded,
                 picker, handoff, options, optAnswer, optSpeed, extraRead, usedStale, browser, fromBrowser,
                 silent>>
  /\ UNCHANGED shareVars

\* The job's read hits the hard limit. It's killed, and a notification says the
\* site took too long, with Try again.
JobHardLimit ==
  /\ job = "reading"
  /\ jobSpeed = "hangs"
  /\ proc[jobRead] \in Live
  /\ job' = "notified"
  /\ owner' = OwnerAfter({jobRead}, 0, "none")
  /\ killing' = KillingAfter({jobRead})
  /\ UNCHANGED <<card, cardRead, errCode, shownFrom, cardAge, proc, nextRead, shares, via, answer, speed,
                 late, quality, picked, armed, jobRead, jobAnswer, jobSpeed, jobPicked, jobAdds, deaths,
                 bulkAdded, picker, handoff, options, optAnswer, optSpeed, extraRead, usedStale, browser,
                 fromBrowser, silent>>
  /\ UNCHANGED shareVars

\* The job adds the download and writes the result, under one lock. The engine
\* takes it (a normal Transfers row; on a full disk it's added paused with
\* "Storage full") or refuses it (already in Maglev), which posts a notification.
JobAdds(ok) ==
  /\ job = "adding"
  /\ job' = IF ok THEN "added" ELSE "notified"
  /\ jobAdds' = IF ok THEN jobAdds + 1 ELSE jobAdds
  /\ UNCHANGED <<card, cardRead, errCode, shownFrom, cardAge, proc, killing, owner, nextRead, shares, via,
                 answer, speed, late, quality, picked, armed, jobRead, jobAnswer, jobSpeed, jobPicked, deaths,
                 bulkAdded, picker, handoff, options, optAnswer, optSpeed, extraRead, usedStale, browser,
                 fromBrowser, silent>>
  /\ recent' = ((DirectOn /\ ok) \/ recent)  \* only Undo reads it; card-only designs keep it off
  /\ UNCHANGED <<bar, leftBehind, extraJob, pending, addRead>>

\* After a restart, a job left at "adding" looks in Transfers for its page link
\* first: there, it's added; otherwise it adds now. The rejected "jobResumeBlind"
\* design adds it again without looking.
JobLooksUp ==
  /\ job = "recheck"
  /\ job' = IF jobAdds >= 1 /\ DESIGN # "jobResumeBlind" THEN "added" ELSE "adding"
  /\ UNCHANGED <<card, cardRead, errCode, shownFrom, cardAge, proc, killing, owner, nextRead, shares, via,
                 answer, speed, late, quality, picked, armed, jobRead, jobAnswer, jobSpeed, jobPicked, jobAdds,
                 deaths, bulkAdded, picker, handoff, options, optAnswer, optSpeed, extraRead, usedStale,
                 browser, fromBrowser, silent>>
  /\ UNCHANGED shareVars

\* ---- Download right away: a share with no card -----------------------------

\* With "Download right away" on, a share of one video on a known site, with a
\* quality set (not Ask each time), writes the job at once and shows the bar; no
\* card opens. The model follows one job at a time, so a share while a job is
\* live stands for a second share of the same page link (jobs of other links
\* share nothing but the engine). The check "is a job for this link live?" and
\* the write are one step under the job lock; the rejected "dedupeOutsideLock"
\* design checks first and writes later, so two shares of one link from two
\* apps can both see "no job". A card on screen is replaced, and its read killed.
DirectJob(a, s) ==
  /\ job' = "waiting"
  /\ jobRead' = 0
  /\ jobAnswer' = a
  /\ jobSpeed' = s
  /\ jobPicked' = TRUE
  /\ jobAdds' = 0
  /\ bar' = "shown"
  /\ recent' = FALSE

NoNewJob == UNCHANGED <<job, jobRead, jobAnswer, jobSpeed, jobPicked, jobAdds, recent>>

YouShareDirect(a, s) ==
  /\ DirectOn
  /\ shares < MaxShares
  /\ quality = "default"
  /\ LET old == IF card \in OpenCards THEN One(cardRead) ELSE {}
     IN /\ owner' = OwnerAfter(old, 0, "none")
        /\ killing' = KillingAfter(old)
  /\ card' = IF card \in OpenCards THEN "closed" ELSE card
  /\ cardAge' = "none"
  /\ armed' = FALSE
  /\ shares' = shares + 1
  /\ IF job \in JobBusy
       THEN /\ bar' = "already"
            /\ NoNewJob
            /\ UNCHANGED pending
       ELSE IF DESIGN = "dedupeOutsideLock"
              THEN /\ pending' = pending + 1
                   /\ NoNewJob
                   /\ UNCHANGED bar
              ELSE /\ DirectJob(a, s)
                   /\ UNCHANGED pending
  /\ UNCHANGED <<cardRead, errCode, shownFrom, proc, nextRead, via, answer, speed, late, quality, picked,
                 deaths, bulkAdded, picker, handoff, options, optAnswer, optSpeed, extraRead, usedStale,
                 browser, fromBrowser, silent, leftBehind, extraJob, addRead>>

\* Rejected design only: a share that checked earlier writes its job now, whether
\* or not another share wrote one for the same link in between.
ShareWrites ==
  /\ pending > 0
  /\ pending' = pending - 1
  /\ IF job \in JobBusy
       THEN /\ extraJob' = TRUE
            /\ bar' = "shown"
            /\ NoNewJob
       ELSE /\ \E a \in Answers, s \in Speeds : DirectJob(a, s)
            /\ UNCHANGED extraJob
  /\ UNCHANGED <<card, cardRead, errCode, shownFrom, cardAge, proc, killing, owner, nextRead, shares, via,
                 answer, speed, late, quality, picked, armed, deaths, bulkAdded, picker, handoff, options,
                 optAnswer, optSpeed, extraRead, usedStale, browser, fromBrowser, silent, leftBehind, addRead>>

\* Undo on the bar takes the share back at any state. Under the job lock the job
\* file is deleted (and, for a job that already added, the added download's id is
\* taken from the in-memory record); then the read is killed and the download
\* removed. The add holds the same lock, so Undo lands wholly before it or wholly
\* after it. The rejected "undoOnlyDeletesFile" design keeps no record of the
\* add, so Undo after it leaves the download in Transfers.
YouUndo ==
  /\ bar = "shown"
  /\ job \in {"waiting", "reading", "adding", "notified", "added"}
  /\ job' = "cancelled"
  /\ bar' = "none"
  /\ recent' = FALSE
  /\ IF job = "reading"
       THEN /\ owner' = OwnerAfter({jobRead}, 0, "none")
            /\ killing' = KillingAfter({jobRead})
       ELSE UNCHANGED <<owner, killing>>
  /\ leftBehind' = (leftBehind \/ (job = "added" /\ ~(recent /\ DESIGN # "undoOnlyDeletesFile")))
  /\ UNCHANGED <<card, cardRead, errCode, shownFrom, cardAge, proc, nextRead, shares, via, answer, speed, late,
                 quality, picked, armed, jobRead, jobAnswer, jobSpeed, jobPicked, jobAdds, deaths, bulkAdded,
                 picker, handoff, options, optAnswer, optSpeed, extraRead, usedStale, browser, fromBrowser,
                 silent, extraJob, pending, addRead>>

\* Cancel on a live job's banner in Transfers: the same function as Undo, on a
\* job still on disk (also after Android closed Maglev, when the bar is gone).
\* It works on a card's job too; that is checked in the Download right away
\* designs, which have card shares as well, to keep QuickCard.cfg within budget.
YouCancel ==
  /\ DirectOn
  /\ job \in JobBusy
  /\ job' = "cancelled"
  /\ IF job = "reading"
       THEN /\ owner' = OwnerAfter({jobRead}, 0, "none")
            /\ killing' = KillingAfter({jobRead})
       ELSE UNCHANGED <<owner, killing>>
  /\ UNCHANGED <<card, cardRead, errCode, shownFrom, cardAge, proc, nextRead, shares, via, answer, speed, late,
                 quality, picked, armed, jobRead, jobAnswer, jobSpeed, jobPicked, jobAdds, deaths, bulkAdded,
                 picker, handoff, options, optAnswer, optSpeed, extraRead, usedStale, browser, fromBrowser,
                 silent, bar, recent, leftBehind, extraJob, pending, addRead>>

\* The bar goes: its few seconds pass, you tap outside it, Back, or Open.
BarCloses ==
  /\ bar # "none"
  /\ bar' = "none"
  /\ UNCHANGED <<card, cardRead, errCode, shownFrom, cardAge, proc, killing, owner, nextRead, shares, via,
                 answer, speed, late, quality, picked, armed, job, jobRead, jobAnswer, jobSpeed, jobPicked,
                 jobAdds, deaths, bulkAdded, picker, handoff, options, optAnswer, optSpeed, extraRead,
                 usedStale, browser, fromBrowser, silent, recent, leftBehind, extraJob, pending, addRead>>

\* The record of the add is forgotten 30 s after the add. The bar never stays
\* longer than that, so the record outlives every bar that can still Undo it.
RecordExpires ==
  /\ recent
  /\ bar # "shown"
  /\ recent' = FALSE
  /\ UNCHANGED <<card, cardRead, errCode, shownFrom, cardAge, proc, killing, owner, nextRead, shares, via,
                 answer, speed, late, quality, picked, armed, job, jobRead, jobAnswer, jobSpeed, jobPicked,
                 jobAdds, deaths, bulkAdded, picker, handoff, options, optAnswer, optSpeed, extraRead,
                 usedStale, browser, fromBrowser, silent, bar, leftBehind, extraJob, pending, addRead>>

\* ---- Android ----------------------------------------------------------------

\* Android closes Maglev. Every yt-dlp process dies with it, and so do the card,
\* Download options and the browser. A job is on disk, so it waits to be read
\* again; one at "adding" may or may not have reached the engine first, and is
\* checked on restart. The rejected "silentJob" design keeps the job in memory
\* and loses it.
AndroidKillsMaglev ==
  /\ deaths = 0
  /\ deaths' = 1
  /\ proc' = [r \in Reads |-> IF proc[r] \in Live THEN "gone" ELSE proc[r]]
  /\ killing' = [r \in Reads |-> FALSE]
  /\ owner' = [r \in Reads |-> "none"]
  /\ card' = IF card \in OpenCards THEN "closed" ELSE card
  /\ cardAge' = "none"
  /\ armed' = FALSE
  /\ options' = "no"
  /\ handoff' = "none"
  /\ browser' = "no"
  /\ \E reached \in BOOLEAN :
       jobAdds' = IF job = "adding" /\ reached THEN jobAdds + 1 ELSE jobAdds
  /\ job' = CASE job \in JobBusy /\ DESIGN = "silentJob" -> "lost"
              [] job = "reading"                         -> "waiting"
              [] job = "adding"                          -> "recheck"
              [] OTHER                                   -> job
  /\ jobRead' = IF job = "reading" THEN 0 ELSE jobRead
  /\ UNCHANGED <<cardRead, errCode, shownFrom, nextRead, shares, via, answer, speed, late, quality,
                 picked, jobAnswer, jobSpeed, jobPicked, bulkAdded, picker, optAnswer, optSpeed, extraRead,
                 usedStale, fromBrowser, silent>>
  /\ bar' = "none"
  /\ recent' = FALSE
  /\ pending' = 0
  /\ addRead' = 0   \* the Add a link screen dies with the process, and its read with it
  /\ UNCHANGED <<leftBehind, extraJob>>

\* ---- Add a link: a post with photos handed to Download options --------------

\* You tap Get info on Add a link (or a link that auto-reads). The screen reads the link itself:
\* a read of its own, killed if you leave. Code: app/add-download.tsx, videoSitesOptions.
YouGetInfo ==
  /\ AddLinkOn
  /\ addRead = 0
  /\ CanStart
  /\ owner' = OwnerAfter({}, nextRead, "app")
  /\ proc' = ProcAfter(nextRead)
  /\ nextRead' = nextRead + 1
  /\ addRead' = nextRead
  /\ UNCHANGED <<card, cardRead, errCode, shownFrom, cardAge, killing, shares, via, answer, speed, late,
                 quality, picked, armed, job, jobRead, jobAnswer, jobSpeed, jobPicked, jobAdds, deaths,
                 bulkAdded, picker, handoff, options, optAnswer, optSpeed, extraRead, usedStale, browser,
                 fromBrowser, silent, bar, recent, leftBehind, extraJob, pending>>

\* The read answers while the screen is still open (addRead # 0 is "not leftRef"): a link that is
\* a video (a post with photos is a video-kind answer here) replaces the screen with Download
\* options, which opens on the answer the read just cached, so it starts no read of its own and
\* the hand-off is fresh. Any other answer stays on Add a link. A screen that was left has no
\* addRead, so a finished read opens nothing. Options is only replaced while it isn't busy.
AddLinkAnswers(a) ==
  /\ addRead # 0
  /\ proc[addRead] = "running"
  /\ ~killing[addRead]
  /\ speed # "hangs"
  /\ a = answer
  /\ options = "no"
  /\ proc' = [proc EXCEPT ![addRead] = "gone"]
  /\ owner' = OwnerAfter({addRead}, 0, "none")
  /\ addRead' = 0
  /\ IF a = "video"
       THEN /\ options' = "open"
            /\ handoff' = "fresh"
            /\ optAnswer' = a
            /\ optSpeed' = speed
       ELSE UNCHANGED <<options, handoff, optAnswer, optSpeed>>
  /\ UNCHANGED <<card, cardRead, errCode, shownFrom, cardAge, killing, nextRead, shares, via, answer,
                 speed, late, quality, picked, armed, job, jobRead, jobAnswer, jobSpeed, jobPicked,
                 jobAdds, deaths, bulkAdded, picker, extraRead, usedStale, browser, fromBrowser, silent,
                 bar, recent, leftBehind, extraJob, pending>>

\* You leave Add a link before the read answers (Back, or a new link): the read is killed.
\* Code: the screen's cancel, videoSitesCancel on its read id.
YouLeaveAddLink ==
  /\ addRead # 0
  /\ owner' = OwnerAfter({addRead}, 0, "none")
  /\ killing' = KillingAfter({addRead})
  /\ addRead' = 0
  /\ UNCHANGED <<card, cardRead, errCode, shownFrom, cardAge, proc, nextRead, shares, via, answer, speed,
                 late, quality, picked, armed, job, jobRead, jobAnswer, jobSpeed, jobPicked, jobAdds,
                 deaths, bulkAdded, picker, handoff, options, optAnswer, optSpeed, extraRead, usedStale,
                 browser, fromBrowser, silent, bar, recent, leftBehind, extraJob, pending>>

\* Nothing more happens: no process is alive and nothing waits.
Done ==
  /\ \A r \in Reads : proc[r] \notin Live
  /\ job \notin JobBusy
  /\ options # "reading"
  /\ pending = 0
  /\ UNCHANGED vars

Next ==
  \/ \E w \in Ways, a \in Answers, s \in Speeds : YouShare(w, a, s)
  \/ YouClose \/ YouTryAgain \/ YouPickQuality \/ YouTapDownload \/ YouChooseVideos
  \/ YouTapMoreOptions \/ YouDownloadFromOptions \/ YouRetryOptions \/ YouLeaveOptions
  \/ YouGetInfo \/ YouLeaveAddLink \/ \E a \in Answers : AddLinkAnswers(a)
  \/ YouOpenBrowser \/ YouTapFoundStream
  \/ ServerAnswers
  \/ \E r \in Reads : ProcessStarts(r) \/ KillerTries(r)
  \/ \E r \in Reads, a \in Answers : ReadAnswers(r, a)
  \/ SixtySecondsPass \/ HardLimit \/ PageGiveUp \/ OptionsHardLimit
  \/ CardGoesStale \/ HandoffGoesStale \/ OptionsReadsAgain
  \/ JobStartsRead \/ JobHardLimit \/ \E ok \in BOOLEAN : JobAdds(ok) \/ JobLooksUp
  \/ \E a \in Answers, s \in Speeds : YouShareDirect(a, s)
  \/ ShareWrites \/ YouUndo \/ YouCancel \/ BarCloses \/ RecordExpires
  \/ AndroidKillsMaglev
  \/ Done

Spec == Init /\ [][Next]_vars

\* Maglev's own steps happen once they can: processes start, kills land, sites
\* that answer do answer, timers fire, the job moves on. Your taps and Android
\* closing Maglev get no such promise.
FairSpec ==
  /\ Spec
  /\ WF_vars(ServerAnswers)
  /\ WF_vars(\E r \in Reads : ProcessStarts(r))
  /\ WF_vars(\E r \in Reads : KillerTries(r))
  /\ WF_vars(\E r \in Reads, a \in Answers : ReadAnswers(r, a))
  /\ WF_vars(SixtySecondsPass)
  /\ WF_vars(HardLimit)
  /\ WF_vars(PageGiveUp)
  /\ WF_vars(OptionsHardLimit)
  /\ WF_vars(OptionsReadsAgain)
  /\ WF_vars(JobStartsRead)
  /\ WF_vars(JobHardLimit)
  /\ WF_vars(\E ok \in BOOLEAN : JobAdds(ok))
  /\ WF_vars(JobLooksUp)

\* ---- Rules ------------------------------------------------------------------

LiveReads == {r \in Reads : proc[r] \in Live}

\* Every yt-dlp process still alive belongs to someone waiting for it, or is being
\* killed. Closing, replacing or giving up on a card never leaves a read running.
ReadsDieOrBelong ==
  \A r \in LiveReads :
    \/ killing[r]
    \/ owner[r] = "card" /\ r = cardRead /\ card \in OpenCards
    \/ owner[r] = "oldCard"
    \/ owner[r] = "job" /\ r = jobRead /\ job = "reading"
    \/ owner[r] = "app" /\ (options = "reading" \/ r = addRead)

\* There's one card, and at most one card read is alive and not being killed.
OneLiveReadPerCard ==
  Cardinality({r \in LiveReads : ~killing[r] /\ owner[r] \in {"card", "oldCard"}}) <= 1

\* The card only ever shows the answer of the read it's waiting for, never one
\* from an earlier link or an earlier try.
OnlyCurrentReadShown == shownFrom # 0 => shownFrom = cardRead

\* While the card says "This site is taking too long", its read is still running,
\* so a late answer replaces the card.
LateAnswerReplacesSlowCard ==
  card = "slow" => (cardRead # 0 /\ proc[cardRead] \in Live /\ ~killing[cardRead] /\ owner[cardRead] = "card")

\* Download and More options stay on while the card reads, also after 60 s, and
\* on every new card, not just the first one of a run.
ActionsStayOn ==
  (card \in {"reading", "slow", "video"} /\ ~armed) =>
     /\ (quality = "default" /\ job \notin JobBusy) => DownloadEnabled
     /\ options = "no" => MoreOptionsEnabled

\* A link the server called busy (429, 503) is never read.
NoReadOnBusy == (via = "busy" /\ card \in OpenCards) => cardRead = 0

\* A playlist is never added without Choose videos.
PlaylistAlwaysPicked == ~bulkAdded

\* With "Ask each time", nothing is downloaded before you pick a quality.
NoDownloadWithoutQuality == job # "none" => jobPicked

\* A Download tap, or a share the bar confirmed, always ends on an added
\* download, a notification with the reason and an action, or your Undo or
\* Cancel: it is never dropped.
BackgroundEndsVisible == job # "lost"

\* Android closing Maglev between the job's add and its "added" on disk never
\* adds the video twice.
JobAddedOnce == jobAdds <= 1

\* After Undo, no download from that job is in Transfers and none is ever added.
UndoLeavesNothing == ~leftBehind

\* At most one live job per page link, also with two shares of it from two apps.
OneJobPerLink == ~extraJob

\* Download options never reads a link again while a fresh read of it exists.
OneReadPerCard == ~extraRead

\* Download options shows the video form only for a link that is a video.
OptionsShowsItsAnswer == options = "open" => optAnswer = "video"

\* No download starts from a read result 10 minutes old or older, from the card
\* or from Download options.
NoStaleHandoff == ~usedStale

\* The stream-only error's way out never leads back to the same error.
NoBrowserLoop == ~(fromBrowser /\ card = "error" /\ errCode = "streamOnly")

\* Every answer the card shows maps to exactly one card, an unknown code to
\* "Couldn't read this video", and a read never closes the card by itself.
ErrorMapping ==
  /\ ~silent
  /\ (card = "error" /\ shownFrom # 0) => errCode = CodeFor(answer)

\* Every error card offers something besides Close.
ErrorHasWayOut == card = "error" => WayOut(errCode) # {}

\* ---- Liveness (checked with FairSpec) ---------------------------------------

\* A slow site's answer, after 60 s, still reaches the card unless you leave it.
SlowSiteStillShown ==
  (card = "slow" /\ speed = "slow") ~> (card \in {"video", "playlist", "error", "closed", "checking", "reading"})

\* A guess on an unlisted page doesn't read for ever: it answers, fails, or gives up at about 20 s.
PageReadEnds ==
  (card = "reading" /\ via \in {"page", "forbidden"}) ~> (card # "reading")

\* A Download tap or a confirmed share ends: the video is added, a notification
\* says why not, or you took it back.
DownloadTapEnds == (job \in JobBusy) ~> (job \in {"added", "notified", "cancelled"})

\* Download options never waits for ever: its read answers or hits the limit.
OptionsReadEnds == (options = "reading") ~> (options # "reading")

\* Every read Maglev kills does die.
KilledReadsDie == \A r \in Reads : killing[r] ~> (proc[r] = "gone")
=============================================================================
