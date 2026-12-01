------------------------------ MODULE QuickCard ------------------------------
(* The Quick card for a shared video link (Maglev 1.3), from the share to the
   download, the background job, or Download options.

   The card opens at once, before anything is read. Download is enabled at once
   with the default quality: it writes a job to disk, closes the card, and the
   job reads and adds the video in the background. A read is a yt-dlp process
   with its own id, so Maglev can kill it (YoutubeDL.destroyProcessById). A kill
   can miss a process that hasn't started yet, so it keeps trying until the
   process is gone.

   Time is three events, not seconds: 60 s pass ("This site is taking too
   long", the read keeps going), the 3-minute hard limit (the read is killed),
   and 10 minutes pass (a read handed to Download options goes stale).

   What a link answers is fixed when it's shared: a video, a playlist, a
   stream-only video, or an error code Maglev doesn't know. So is how fast the
   site is: quick (before 60 s), slow (after 60 s, before the hard limit) or
   hangs (never). TLC tries every mix. *)

EXTENDS Naturals, FiniteSets

CONSTANTS
  DESIGN,     \* "shipped" (QuickCard.cfg) or one of the rejected designs named in README.md
  MaxReads,   \* how many yt-dlp reads one run may start; the .cfg sets it
  MaxShares   \* how many links you share in one run

VARIABLES
  card,       \* what the card shows: "none" (nothing shared yet), "checking" (asking the server
              \* about a link that isn't on a known video host), "busy" (the server said 429/503),
              \* "reading", "slow" (This site is taking too long), "video", "playlist", "error",
              \* or "closed"
  cardRead,   \* the read the card is waiting for, 0 for none
  errCode,    \* the error card shown: "none", "streamOnly", "failed" (SITE_FAILED) or "timeout"
  shownFrom,  \* the read whose answer the card shows, 0 for none
  proc,       \* each read's yt-dlp process: "unused", "starting" (execute called, the process
              \* isn't in the library's id map yet), "running", "gone"; in memory
  killing,    \* each read: TRUE while Maglev is still trying to kill its process
  owner,      \* who each read belongs to: "card", "job", "app" (Download options), "oldCard"
              \* (a card a later share didn't replace), or "none" (nobody is waiting for it)
  nextRead,   \* the id the next read gets
  shares,     \* how many links were shared so far
  via,        \* how the current link is read: "host" (a known video host and path: read at once),
              \* or the server check's answer for any other link: "page", "forbidden" (403), "busy" (429)
  answer,     \* what the current link's read answers: "video", "playlist", "streamOnly", "odd"
  speed,      \* how fast the current link's site is: "quick", "slow" or "hangs"
  late,       \* TRUE once 60 s passed for the card's read
  quality,    \* the Video quality setting: "default" (Best, 1080p, 720p) or "ask" (Ask each time)
  picked,     \* TRUE once you picked a quality chip on the card (Ask each time)
  armed,      \* rejected design only: a Download tap held in the card's memory until the read lands
  job,        \* the background job: "none", "waiting" (on disk, no read), "reading", "adding",
              \* "added", "notified" (a notification with the reason and an action), "lost"
  jobRead,    \* the job's read, 0 for none
  jobAnswer,  \* what the job's link answers
  jobSpeed,   \* how fast the job's site is
  jobPicked,  \* TRUE when the job's quality is the default or one you picked
  deaths,     \* how many times Android closed Maglev
  bulkAdded,  \* TRUE once a whole playlist was added without the picker
  picker,     \* TRUE once Choose videos opened
  handoff,    \* the read result kept for Download options: "none", "fresh", "stale" (10 min old)
  options,    \* Download options: "no", "reading" (waiting for a read), "open"
  extraRead,  \* TRUE once Download options started a read while a fresh one existed
  usedStale,  \* TRUE once a download started from a stale read result
  browser,    \* Maglev's browser, opened from the stream-only error: "no", "playing", "sheet" (StreamSheet)
  fromBrowser,\* TRUE when the card on screen came from a stream the browser found
  silent      \* TRUE once a card closed by itself after a read, with nothing shown

vars == <<card, cardRead, errCode, shownFrom, proc, killing, owner, nextRead, shares, via,
          answer, speed, late, quality, picked, armed, job, jobRead, jobAnswer, jobSpeed, jobPicked, deaths,
          bulkAdded, picker, handoff, options, extraRead, usedStale, browser, fromBrowser, silent>>

\* Reads 1..MaxReads are for the card, Try again and Download options. One more
\* slot is kept for the job's read after Android closed Maglev (it can close it once).
JobSlot == MaxReads + 1
Reads == 1..JobSlot
Live == {"starting", "running"}
Answers == {"video", "playlist", "streamOnly", "odd"}
Speeds == {"quick", "slow", "hangs"}
Ways == {"host", "page", "forbidden", "busy"}
OpenCards == {"checking", "busy", "reading", "slow", "video", "playlist", "error"}
JobBusy == {"waiting", "reading", "adding"}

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
  /\ job \in {"none", "added", "notified", "lost"} \cup JobBusy
  /\ jobRead \in 0..JobSlot
  /\ jobAnswer \in Answers
  /\ jobSpeed \in Speeds
  /\ jobPicked \in BOOLEAN
  /\ deaths \in 0..1
  /\ bulkAdded \in BOOLEAN
  /\ picker \in BOOLEAN
  /\ handoff \in {"none", "fresh", "stale"}
  /\ options \in {"no", "reading", "open"}
  /\ extraRead \in BOOLEAN
  /\ usedStale \in BOOLEAN
  /\ browser \in {"no", "playing", "sheet"}
  /\ fromBrowser \in BOOLEAN
  /\ silent \in BOOLEAN

Init ==
  /\ card = "none"
  /\ cardRead = 0
  /\ errCode = "none"
  /\ shownFrom = 0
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
  /\ deaths = 0
  /\ bulkAdded = FALSE
  /\ picker = FALSE
  /\ handoff = "none"
  /\ options = "no"
  /\ extraRead = FALSE
  /\ usedStale = FALSE
  /\ browser = "no"
  /\ fromBrowser = FALSE
  /\ silent = FALSE

\* ---- Helpers: dropping reads and starting one --------------------------------

\* The rejected design "dropWithoutKill" stops listening to a read but leaves its process running.
Kills == DESIGN # "dropWithoutKill"

\* The set holding read r, or nothing when r is 0.
One(r) == IF r = 0 THEN {} ELSE {r}

\* After a step that drops the reads in D and starts read n (0: none) for owner o.
OwnerAfter(D, n, o) == [r \in Reads |-> IF r = n THEN o ELSE IF r \in D THEN "none" ELSE owner[r]]
KillingAfter(D) == [r \in Reads |-> IF r \in D /\ proc[r] \in Live /\ Kills THEN TRUE ELSE killing[r]]
ProcAfter(n) == [r \in Reads |-> IF r = n THEN "starting" ELSE proc[r]]

CanStart == nextRead <= MaxReads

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
  /\ fromBrowser' = FALSE
  /\ UNCHANGED <<quality, job, jobRead, jobAnswer, jobSpeed, jobPicked, deaths, bulkAdded, picker,
                 handoff, options, extraRead, usedStale, browser, silent>>

\* You close the card: the X, Back, a tap outside it. Its read is killed.
YouClose ==
  /\ card \in OpenCards
  /\ card' = "closed"
  /\ owner' = OwnerAfter(One(cardRead), 0, "none")
  /\ killing' = KillingAfter(One(cardRead))
  /\ armed' = FALSE
  /\ UNCHANGED <<cardRead, errCode, shownFrom, proc, nextRead, shares, via, answer, speed, late,
                 quality, picked, job, jobRead, jobAnswer, jobSpeed, jobPicked, deaths, bulkAdded, picker,
                 handoff, options, extraRead, usedStale, browser, fromBrowser, silent>>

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
  /\ UNCHANGED <<shares, via, answer, speed, quality, picked, armed, job, jobRead, jobAnswer,
                 jobSpeed, jobPicked, deaths, bulkAdded, picker, handoff, options, extraRead, usedStale,
                 browser, fromBrowser, silent>>

\* With "Ask each time", you pick a quality chip. Chips show only once the read landed.
YouPickQuality ==
  /\ card = "video" /\ quality = "ask" /\ ~picked
  /\ picked' = TRUE
  /\ UNCHANGED <<card, cardRead, errCode, shownFrom, proc, killing, owner, nextRead, shares, via,
                 answer, speed, late, quality, armed, job, jobRead, jobAnswer, jobSpeed, jobPicked, deaths,
                 bulkAdded, picker, handoff, options, extraRead, usedStale, browser, fromBrowser,
                 silent>>

\* Download is enabled at once with the default quality. With "Ask each time" it
\* waits for the read and a pick.
DownloadEnabled ==
  /\ card \in {"reading", "video"}
  /\ quality = "ask" => (card = "video" /\ picked)
  /\ job = "none"

\* You tap Download. The job is written to disk, takes over the card's read if
\* it's still running, and the card closes. The rejected "armedDownload" design
\* keeps the tap in the card's memory and acts on whatever the read answers.
YouTapDownload ==
  /\ DownloadEnabled
  /\ ~armed
  /\ IF DESIGN = "armedDownload" /\ card = "reading"
       THEN /\ armed' = TRUE
            /\ UNCHANGED <<card, owner, job, jobRead, jobAnswer, jobSpeed, jobPicked>>
       ELSE /\ card' = "closed"
            /\ armed' = FALSE
            /\ jobAnswer' = answer
            /\ jobSpeed' = speed
            /\ jobPicked' = (quality = "default" \/ picked)
            /\ IF card = "reading"
                 THEN /\ job' = "reading"
                      /\ jobRead' = cardRead
                      /\ owner' = [owner EXCEPT ![cardRead] = "job"]
                 ELSE /\ job' = "adding"
                      /\ jobRead' = 0
                      /\ UNCHANGED owner
  /\ UNCHANGED <<cardRead, errCode, shownFrom, proc, killing, nextRead, shares, via, answer, speed,
                 late, quality, picked, deaths, bulkAdded, picker, handoff, options, extraRead,
                 usedStale, browser, fromBrowser, silent>>

\* Choose videos on the playlist card opens the picker (PlaylistQueue.tla takes it
\* from there). The rejected "oneTapAnyPlaylist" design adds the whole list at once.
YouChooseVideos ==
  /\ card = "playlist"
  /\ card' = "closed"
  /\ IF DESIGN = "oneTapAnyPlaylist"
       THEN bulkAdded' = TRUE /\ UNCHANGED picker
       ELSE picker' = TRUE /\ UNCHANGED bulkAdded
  /\ UNCHANGED <<cardRead, errCode, shownFrom, proc, killing, owner, nextRead, shares, via, answer,
                 speed, late, quality, picked, armed, job, jobRead, jobAnswer, jobSpeed, jobPicked, deaths,
                 handoff, options, extraRead, usedStale, browser, fromBrowser, silent>>

\* More options opens Download options in Maglev. It uses the card's read: the
\* result when it landed, or the running read itself. The rejected "readsAgain"
\* design always starts a read of its own.
YouTapMoreOptions ==
  /\ card \in {"reading", "video"}
  /\ options = "no"
  /\ ~armed
  /\ card' = "closed"
  /\ IF DESIGN = "readsAgain"
       THEN /\ CanStart
            /\ owner' = OwnerAfter(One(cardRead), nextRead, "app")
            /\ killing' = KillingAfter(One(cardRead))
            /\ proc' = ProcAfter(nextRead)
            /\ nextRead' = nextRead + 1
            /\ options' = "reading"
            /\ extraRead' = TRUE
            /\ UNCHANGED handoff
       ELSE /\ IF card = "reading"
                 THEN /\ owner' = [owner EXCEPT ![cardRead] = "app"]
                      /\ options' = "reading"
                      /\ UNCHANGED handoff
                 ELSE /\ options' = "open"
                      /\ handoff' = "fresh"
                      /\ UNCHANGED owner
            /\ UNCHANGED <<killing, proc, nextRead, extraRead>>
  /\ UNCHANGED <<cardRead, errCode, shownFrom, shares, via, answer, speed, late, quality, picked,
                 armed, job, jobRead, jobAnswer, jobSpeed, jobPicked, deaths, bulkAdded, picker, usedStale,
                 browser, fromBrowser, silent>>

\* Download in Download options. The rejected "staleHandoff" design uses a read
\* result however old it is.
YouDownloadFromOptions ==
  /\ options = "open"
  /\ DESIGN # "staleHandoff" => handoff = "fresh"
  /\ options' = "no"
  /\ usedStale' = (usedStale \/ handoff = "stale")
  /\ UNCHANGED <<card, cardRead, errCode, shownFrom, proc, killing, owner, nextRead, shares, via,
                 answer, speed, late, quality, picked, armed, job, jobRead, jobAnswer, jobSpeed, jobPicked,
                 deaths, bulkAdded, picker, handoff, extraRead, browser, fromBrowser, silent>>

\* You go back from Download options. A read it was waiting for is killed.
YouLeaveOptions ==
  /\ options \in {"open", "reading"}
  /\ LET mine == {r \in Reads : owner[r] = "app"}
     IN /\ owner' = OwnerAfter(mine, 0, "none")
        /\ killing' = KillingAfter(mine)
  /\ options' = "no"
  /\ UNCHANGED <<card, cardRead, errCode, shownFrom, proc, nextRead, shares, via, answer, speed,
                 late, quality, picked, armed, job, jobRead, jobAnswer, jobSpeed, jobPicked, deaths, bulkAdded,
                 picker, handoff, extraRead, usedStale, browser, fromBrowser, silent>>

\* "Open in Maglev's browser" on the stream-only error. You play the video there.
YouOpenBrowser ==
  /\ card = "error" /\ errCode = "streamOnly"
  /\ card' = "closed"
  /\ browser' = "playing"
  /\ UNCHANGED <<cardRead, errCode, shownFrom, proc, killing, owner, nextRead, shares, via, answer,
                 speed, late, quality, picked, armed, job, jobRead, jobAnswer, jobSpeed, jobPicked, deaths,
                 bulkAdded, picker, handoff, options, extraRead, usedStale, fromBrowser, silent>>

\* You tap the stream the browser found while the video played. It opens the
\* stream sheet. The rejected "streamToPageRead" design (today's pickFile) sends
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
            /\ fromBrowser' = TRUE
            /\ via' = "host"
       ELSE /\ browser' = "sheet"
            /\ UNCHANGED <<card, owner, killing, proc, cardRead, nextRead, late, errCode, shownFrom,
                           fromBrowser, via>>
  /\ UNCHANGED <<shares, answer, speed, quality, picked, armed, job, jobRead,
                 jobAnswer, jobSpeed, jobPicked, deaths, bulkAdded, picker, handoff, options, extraRead,
                 usedStale, silent>>

\* ---- The server, yt-dlp, timers --------------------------------------------

\* The server check answers for a link that isn't on a known video host. A page,
\* or a 403 on a link with no file extension, gets a quiet read. A busy server
\* (429, 503) gets "The server is busy" and no read; the rejected "readOn429"
\* design reads it anyway.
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
  /\ UNCHANGED <<errCode, shownFrom, killing, shares, via, answer, speed, late, quality, picked,
                 armed, job, jobRead, jobAnswer, jobSpeed, jobPicked, deaths, bulkAdded, picker, handoff,
                 options, extraRead, usedStale, browser, fromBrowser, silent>>

\* The yt-dlp process starts and the library puts it in its id map. Only now can
\* destroyProcessById find it.
ProcessStarts(r) ==
  /\ proc[r] = "starting"
  /\ proc' = [proc EXCEPT ![r] = "running"]
  /\ UNCHANGED <<card, cardRead, errCode, shownFrom, killing, owner, nextRead, shares, via, answer,
                 speed, late, quality, picked, armed, job, jobRead, jobAnswer, jobSpeed, jobPicked, deaths,
                 bulkAdded, picker, handoff, options, extraRead, usedStale, browser, fromBrowser,
                 silent>>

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
  /\ UNCHANGED <<card, cardRead, errCode, shownFrom, owner, nextRead, shares, via, answer, speed,
                 late, quality, picked, armed, job, jobRead, jobAnswer, jobSpeed, jobPicked, deaths, bulkAdded,
                 picker, handoff, options, extraRead, usedStale, browser, fromBrowser, silent>>

\* What a read answers, and whether it can answer now. The card's read answers by
\* the site's speed: a quick site before 60 s, a slow one after. A site that hangs
\* never answers. A read nobody waits for can answer anything at any time.
CardReadCanAnswer == speed = "quick" \/ (speed = "slow" /\ late)

ReadAnswers(r, a) ==
  /\ proc[r] = "running"
  /\ proc' = [proc EXCEPT ![r] = "gone"]
  /\ killing' = [killing EXCEPT ![r] = FALSE]
  /\ CASE owner[r] = "card" /\ r = cardRead /\ ~killing[r] ->
            \* The card's own read: the card shows what it found.
            /\ CardReadCanAnswer
            /\ a = answer
            /\ shownFrom' = r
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
            /\ UNCHANGED <<job, options, handoff>>
       [] owner[r] = "job" /\ r = jobRead /\ ~killing[r] ->
            \* The background job's read. A video is added; anything else posts a
            \* notification: "This link is a playlist" with Choose videos, or the error's
            \* title, body and action.
            /\ jobSpeed # "hangs"
            /\ a = jobAnswer
            /\ job' = IF a = "video" THEN "adding" ELSE "notified"
            /\ UNCHANGED <<card, shownFrom, armed, bulkAdded, errCode, silent, options, handoff>>
       [] owner[r] = "app" /\ ~killing[r] ->
            \* Download options was waiting: it opens with this fresh result.
            /\ a = "video"
            /\ options' = "open"
            /\ handoff' = "fresh"
            /\ UNCHANGED <<card, shownFrom, armed, bulkAdded, errCode, silent, job>>
       [] OTHER ->
            \* Nobody waits for this read. The rejected "anyAnswerShown" design still puts
            \* its answer on whatever card is reading now.
            IF DESIGN = "anyAnswerShown" /\ card \in {"reading", "slow"}
              THEN /\ card' = "video"
                   /\ shownFrom' = r
                   /\ UNCHANGED <<armed, bulkAdded, errCode, silent, job, options, handoff>>
              ELSE UNCHANGED <<card, shownFrom, armed, bulkAdded, errCode, silent, job, options, handoff>>
  /\ UNCHANGED <<cardRead, owner, nextRead, shares, via, answer, speed, late, quality, picked,
                 jobRead, jobAnswer, jobSpeed, jobPicked, deaths, picker, extraRead, usedStale, browser,
                 fromBrowser>>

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
  /\ UNCHANGED <<cardRead, errCode, shownFrom, proc, nextRead, shares, via, answer, speed, quality,
                 picked, armed, job, jobRead, jobAnswer, jobSpeed, jobPicked, deaths, bulkAdded, picker,
                 handoff, options, extraRead, usedStale, browser, fromBrowser, silent>>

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
  /\ UNCHANGED <<cardRead, shownFrom, proc, nextRead, shares, via, answer, speed, late, quality,
                 picked, armed, job, jobRead, jobAnswer, jobSpeed, jobPicked, deaths, bulkAdded, picker,
                 handoff, options, extraRead, usedStale, browser, fromBrowser, silent>>

\* 10 minutes pass: a read result kept for Download options goes stale.
TenMinutesPass ==
  /\ handoff = "fresh"
  /\ handoff' = "stale"
  /\ UNCHANGED <<card, cardRead, errCode, shownFrom, proc, killing, owner, nextRead, shares, via,
                 answer, speed, late, quality, picked, armed, job, jobRead, jobAnswer, jobSpeed, jobPicked,
                 deaths, bulkAdded, picker, options, extraRead, usedStale, browser, fromBrowser,
                 silent>>

\* Download options sees a stale result and reads again before Download is enabled.
OptionsReadsAgain ==
  /\ options = "open"
  /\ handoff = "stale"
  /\ DESIGN # "staleHandoff"
  /\ CanStart
  /\ options' = "reading"
  /\ owner' = OwnerAfter({}, nextRead, "app")
  /\ proc' = ProcAfter(nextRead)
  /\ nextRead' = nextRead + 1
  /\ UNCHANGED <<card, cardRead, errCode, shownFrom, killing, shares, via, answer, speed, late,
                 quality, picked, armed, job, jobRead, jobAnswer, jobSpeed, jobPicked, deaths, bulkAdded,
                 picker, handoff, extraRead, usedStale, browser, fromBrowser, silent>>

\* ---- The background job ----------------------------------------------------

\* A job on disk with no read (after Android closed Maglev) starts one.
JobStartsRead ==
  /\ job = "waiting"
  /\ proc[JobSlot] = "unused"
  /\ job' = "reading"
  /\ jobRead' = JobSlot
  /\ owner' = OwnerAfter({}, JobSlot, "job")
  /\ proc' = ProcAfter(JobSlot)
  /\ UNCHANGED <<card, cardRead, errCode, shownFrom, killing, nextRead, shares, via, answer, speed, late,
                 quality, picked, armed, jobAnswer, jobSpeed, jobPicked, deaths, bulkAdded, picker, handoff,
                 options, extraRead, usedStale, browser, fromBrowser, silent>>

\* The job's read hits the hard limit. It's killed, and a notification says the
\* site took too long, with Try again.
JobHardLimit ==
  /\ job = "reading"
  /\ jobSpeed = "hangs"
  /\ proc[jobRead] \in Live
  /\ job' = "notified"
  /\ owner' = OwnerAfter({jobRead}, 0, "none")
  /\ killing' = KillingAfter({jobRead})
  /\ UNCHANGED <<card, cardRead, errCode, shownFrom, proc, nextRead, shares, via, answer, speed,
                 late, quality, picked, armed, jobRead, jobAnswer, jobSpeed, jobPicked, deaths, bulkAdded,
                 picker, handoff, options, extraRead, usedStale, browser, fromBrowser, silent>>

\* The job adds the download. The engine takes it (a normal Transfers row) or
\* refuses it (not enough space, already in Maglev), which posts a notification.
JobAdds(ok) ==
  /\ job = "adding"
  /\ job' = IF ok THEN "added" ELSE "notified"
  /\ UNCHANGED <<card, cardRead, errCode, shownFrom, proc, killing, owner, nextRead, shares, via,
                 answer, speed, late, quality, picked, armed, jobRead, jobAnswer, jobSpeed, jobPicked, deaths,
                 bulkAdded, picker, handoff, options, extraRead, usedStale, browser, fromBrowser,
                 silent>>

\* ---- Android ----------------------------------------------------------------

\* Android closes Maglev. Every yt-dlp process dies with it, and so do the card,
\* Download options and the browser. A job is on disk, so it waits to be read
\* again; the rejected "silentJob" design keeps it in memory and loses it.
AndroidKillsMaglev ==
  /\ deaths = 0
  /\ deaths' = 1
  /\ proc' = [r \in Reads |-> IF proc[r] \in Live THEN "gone" ELSE proc[r]]
  /\ killing' = [r \in Reads |-> FALSE]
  /\ owner' = [r \in Reads |-> "none"]
  /\ card' = IF card \in OpenCards THEN "closed" ELSE card
  /\ armed' = FALSE
  /\ options' = "no"
  /\ browser' = "no"
  /\ job' = CASE job \in JobBusy /\ DESIGN = "silentJob" -> "lost"
              [] job = "reading"                         -> "waiting"
              [] OTHER                                   -> job
  /\ jobRead' = IF job = "reading" THEN 0 ELSE jobRead
  /\ UNCHANGED <<cardRead, errCode, shownFrom, nextRead, shares, via, answer, speed, late, quality,
                 picked, jobAnswer, jobSpeed, jobPicked, bulkAdded, picker, handoff, extraRead, usedStale,
                 fromBrowser, silent>>

\* Nothing more happens: no process is alive and nothing waits.
Done ==
  /\ \A r \in Reads : proc[r] \notin Live
  /\ job \notin JobBusy
  /\ options # "reading"
  /\ UNCHANGED vars

Next ==
  \/ \E w \in Ways, a \in Answers, s \in Speeds : YouShare(w, a, s)
  \/ YouClose \/ YouTryAgain \/ YouPickQuality \/ YouTapDownload \/ YouChooseVideos
  \/ YouTapMoreOptions \/ YouDownloadFromOptions \/ YouLeaveOptions
  \/ YouOpenBrowser \/ YouTapFoundStream
  \/ ServerAnswers
  \/ \E r \in Reads : ProcessStarts(r) \/ KillerTries(r)
  \/ \E r \in Reads, a \in Answers : ReadAnswers(r, a)
  \/ SixtySecondsPass \/ HardLimit \/ TenMinutesPass \/ OptionsReadsAgain
  \/ JobStartsRead \/ JobHardLimit \/ \E ok \in BOOLEAN : JobAdds(ok)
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
  /\ WF_vars(OptionsReadsAgain)
  /\ WF_vars(JobStartsRead)
  /\ WF_vars(JobHardLimit)
  /\ WF_vars(\E ok \in BOOLEAN : JobAdds(ok))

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
    \/ owner[r] = "app" /\ options = "reading"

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

\* A link the server called busy (429, 503) is never read.
NoReadOnBusy == (via = "busy" /\ card \in OpenCards) => cardRead = 0

\* A playlist is never added without Choose videos.
PlaylistAlwaysPicked == ~bulkAdded

\* With "Ask each time", nothing is downloaded before you pick a quality.
NoDownloadWithoutQuality == job # "none" => jobPicked

\* A Download tap always ends on an added download or a notification with the
\* reason and an action: it is never dropped.
BackgroundEndsVisible == job # "lost"

\* Download options never reads a link again while a fresh read of it exists.
OneReadPerCard == ~extraRead

\* No download starts from a read result older than 10 minutes.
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

\* A Download tap ends: the video is added, or a notification says why not.
DownloadTapEnds == (job \in JobBusy) ~> (job \in {"added", "notified"})

\* Every read Maglev kills does die.
KilledReadsDie == \A r \in Reads : killing[r] ~> (proc[r] = "gone")
=============================================================================
