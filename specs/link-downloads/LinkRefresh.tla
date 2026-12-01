----------------------------- MODULE LinkRefresh -----------------------------
(* Giving a link download a new link: pasted on its page, or found again in the
   browser from the page it came from ("Get a new link from the page").

   A download that waits for a new link (needs_link) has always taken one. This
   model adds the same for a paused download, so you can swap a slow mirror or a
   link about to expire. Tapping Update link on a running download pauses it
   first. Maglev then checks the new link (size and ETag or date):

   - The same file: the download keeps its progress and takes the new link. It
     goes back to what it was doing: paused stays paused, and a download that
     Update link paused runs again.
   - Another file, or a server that can't continue: nothing changes, and you
     choose "Keep the old link" or "Start over with this link".

   What can go wrong: the old transfer and a new one writing the same file, the
   progress lost to a link you didn't want, a choice or a browser hand-off still
   waiting after Android closed Maglev, or the needs_link path changing. *)

EXTENDS Naturals

CONSTANTS
  DESIGN  \* "lean" (LinkRefresh.cfg) or one of the rejected designs, see README.md

\* "old" is the link the download started with, "same" another link to that file,
\* "other" a link to a different file.
Links == {"old", "same", "other"}
FileOf(l) == IF l = "other" THEN "B" ELSE "A"

VARIABLES
  app,          \* "front" or "closed" (Android closed Maglev)
  state,        \* saved: "running", "paused", "needsLink", or "changed" (the FILE_CHANGED error)
  link,         \* saved: the link the download uses
  progress,     \* saved: bytes in the part file, 0 to 2
  part,         \* saved: which file those bytes belong to, "none", "A" or "B"
  tasks,        \* memory: transfers writing the part file
  check,        \* memory: the link Maglev is checking, or "none"
  restart,      \* memory: that check is "Start over with this link"
  ask,          \* memory: the link the choice sheet is asking about, or "none"
  resumeAfter,  \* memory: Update link paused this download, so it runs again after
  browser,      \* memory: the browser was opened to find a new link for this download
  lost,         \* ghost: progress dropped to 0 without you asking
  lastNeeds     \* ghost: what the last check of a needs_link download did

vars == <<app, state, link, progress, part, tasks, check, restart, ask, resumeAfter, browser, lost, lastNeeds>>

NoNeeds == [matched |-> FALSE, to |-> "none", kept |-> TRUE]

TypeOK ==
  /\ app \in {"front", "closed"}
  /\ state \in {"running", "paused", "needsLink", "changed"}
  /\ link \in Links
  /\ progress \in 0..2
  /\ part \in {"none", "A", "B"}
  /\ tasks \in 0..2
  /\ check \in Links \cup {"none"}
  /\ restart \in BOOLEAN
  /\ ask \in Links \cup {"none"}
  /\ resumeAfter \in BOOLEAN
  /\ browser \in BOOLEAN
  /\ lost \in BOOLEAN
  /\ lastNeeds \in [matched : BOOLEAN, to : {"none", "running", "paused", "needsLink", "changed"}, kept : BOOLEAN]

Init ==
  /\ app = "front"
  /\ state = "running"
  /\ link = "old"
  /\ progress = 0
  /\ part = "none"
  /\ tasks = 1
  /\ check = "none"
  /\ restart = FALSE
  /\ ask = "none"
  /\ resumeAfter = FALSE
  /\ browser = FALSE
  /\ lost = FALSE
  /\ lastNeeds = NoNeeds

Memory == <<check, restart, ask, resumeAfter, browser>>

\* The transfer writes some bytes of the current link's file.
Write ==
  /\ state = "running" /\ tasks >= 1 /\ progress < 2
  /\ progress' = progress + 1
  /\ part' = FileOf(link)
  /\ UNCHANGED <<app, state, link, tasks, check, restart, ask, resumeAfter, browser, lost, lastNeeds>>

\* The server refuses the link (expired, or a sign-in is needed): needs_link.
LinkExpires ==
  /\ state = "running" /\ tasks >= 1
  /\ state' = "needsLink"
  /\ tasks' = 0
  /\ UNCHANGED <<app, link, progress, part, check, restart, ask, resumeAfter, browser, lost, lastNeeds>>

YouPause ==
  /\ app = "front" /\ state = "running"
  /\ state' = "paused"
  /\ tasks' = 0
  /\ UNCHANGED <<app, link, progress, part, check, restart, ask, resumeAfter, browser, lost, lastNeeds>>

\* Resume can come at any time, from the card or the notification, even while a link is checked.
\* The choice sheet belongs to a paused download, so it closes; there is nothing left to resume after.
YouResume ==
  /\ app = "front" /\ state = "paused"
  /\ state' = "running"
  /\ tasks' = 1
  /\ ask' = "none"
  /\ resumeAfter' = FALSE
  /\ UNCHANGED <<app, link, progress, part, check, restart, browser, lost, lastNeeds>>

\* Update link on a running download pauses it first and remembers to run it again.
\* The rejected "noPauseFirst" leaves it running.
YouTapUpdateOnRunning ==
  /\ app = "front" /\ state = "running" /\ check = "none" /\ ask = "none"
  /\ DESIGN # "noPauseFirst"
  /\ state' = "paused"
  /\ tasks' = 0
  /\ resumeAfter' = TRUE
  /\ UNCHANGED <<app, link, progress, part, check, restart, ask, browser, lost, lastNeeds>>

CanTakeLink == IF DESIGN = "noPauseFirst" THEN {"running", "paused", "needsLink"} ELSE {"paused", "needsLink"}

\* You paste a link on the download's page. Maglev starts checking it.
YouGiveLink(l) ==
  /\ app = "front" /\ state \in CanTakeLink /\ check = "none" /\ ask = "none"
  /\ check' = l
  /\ restart' = FALSE
  /\ UNCHANGED <<app, state, link, progress, part, tasks, ask, resumeAfter, browser, lost, lastNeeds>>

\* "Get a new link from the page" opens the browser for this download.
YouOpenPage ==
  /\ app = "front" /\ state \in {"paused", "needsLink"} /\ ~browser
  /\ browser' = TRUE
  /\ UNCHANGED <<app, state, link, progress, part, tasks, check, restart, ask, resumeAfter, lost, lastNeeds>>

\* You start a download in the browser that looks like this file and tap "Use this link for ...".
YouUseFoundLink(l) ==
  /\ app = "front" /\ browser /\ state \in CanTakeLink /\ check = "none" /\ ask = "none"
  /\ check' = l
  /\ restart' = FALSE
  /\ browser' = FALSE
  /\ UNCHANGED <<app, state, link, progress, part, tasks, ask, resumeAfter, lost, lastNeeds>>

YouLeaveBrowser ==
  /\ browser
  /\ browser' = FALSE
  /\ UNCHANGED <<app, state, link, progress, part, tasks, check, restart, ask, resumeAfter, lost, lastNeeds>>

\* The check ends. The engine looks at the state again before it changes anything:
\* you may have resumed the download meanwhile. The rejected "noRecheck" doesn't.
Matches == FileOf(check) = FileOf(link)

CheckEnds ==
  /\ check # "none"
  /\ check' = "none"
  /\ restart' = FALSE
  /\ CASE restart /\ (state = "paused" \/ DESIGN = "noRecheck" \/ (DESIGN = "noPauseFirst" /\ state = "running")) ->
            \* Start over with this link: the old bytes belong to the old link and go.
            /\ link' = check
            /\ progress' = 0
            /\ part' = "none"
            /\ state' = "running"
            /\ tasks' = tasks + (IF state = "running" THEN 1 ELSE 1 - tasks)
            /\ resumeAfter' = FALSE
            /\ UNCHANGED <<app, ask, browser, lost, lastNeeds>>
       [] ~restart /\ state = "needsLink" /\ Matches ->
            \* needs_link, as before: the same file goes back in the queue.
            /\ link' = check
            /\ state' = "running"
            /\ tasks' = 1
            /\ lastNeeds' = [matched |-> TRUE, to |-> "running", kept |-> TRUE]
            /\ UNCHANGED <<app, progress, part, ask, resumeAfter, browser, lost>>
       [] ~restart /\ state = "needsLink" /\ ~Matches ->
            \* needs_link, as before: another file is FILE_CHANGED, its bytes kept until Restart.
            /\ state' = "changed"
            /\ lastNeeds' = [matched |-> FALSE, to |-> "changed", kept |-> TRUE]
            /\ UNCHANGED <<app, link, progress, part, tasks, ask, resumeAfter, browser, lost>>
       [] ~restart /\ (state = "paused" \/ (DESIGN = "noPauseFirst" /\ state = "running")) /\ Matches ->
            \* The same file: new link, same bytes; back to what it was doing.
            /\ link' = check
            /\ state' = IF resumeAfter \/ state = "running" THEN "running" ELSE "paused"
            /\ tasks' = IF resumeAfter \/ state = "running" THEN 1 ELSE 0
            /\ resumeAfter' = FALSE
            /\ UNCHANGED <<app, progress, part, ask, browser, lost, lastNeeds>>
       [] ~restart /\ state = "paused" /\ ~Matches /\ DESIGN = "wipesOnMismatch" ->
            \* Rejected: treat it like FILE_CHANGED and drop the bytes before asking.
            /\ progress' = 0
            /\ part' = "none"
            /\ lost' = (progress > 0)
            /\ ask' = check
            /\ UNCHANGED <<app, state, link, tasks, resumeAfter, browser, lastNeeds>>
       [] ~restart /\ (state = "paused" \/ (DESIGN = "noPauseFirst" /\ state = "running")) /\ ~Matches ->
            \* Another file: nothing changes; the sheet asks.
            /\ ask' = check
            /\ UNCHANGED <<app, state, link, progress, part, tasks, resumeAfter, browser, lost, lastNeeds>>
       [] OTHER ->
            \* The download changed while the link was checked (resumed, or removed): refused.
            UNCHANGED <<app, state, link, progress, part, tasks, ask, resumeAfter, browser, lost, lastNeeds>>

\* "Keep the old link": the sheet closes. A download Update link paused runs again.
YouKeepOld ==
  /\ app = "front" /\ ask # "none"
  /\ ask' = "none"
  /\ state' = IF resumeAfter /\ state = "paused" THEN "running" ELSE state
  /\ tasks' = IF resumeAfter /\ state = "paused" THEN 1 ELSE tasks
  /\ resumeAfter' = FALSE
  /\ UNCHANGED <<app, link, progress, part, check, restart, browser, lost, lastNeeds>>

\* "Start over with this link": checked once more, then the restart (CheckEnds).
YouStartOver ==
  /\ app = "front" /\ ask # "none" /\ check = "none"
  /\ check' = ask
  /\ restart' = TRUE
  /\ ask' = "none"
  /\ UNCHANGED <<app, state, link, progress, part, tasks, resumeAfter, browser, lost, lastNeeds>>

\* Restart on the FILE_CHANGED error, as before.
YouRestart ==
  /\ app = "front" /\ state = "changed"
  /\ state' = "running"
  /\ progress' = 0
  /\ part' = "none"
  /\ tasks' = 1
  /\ UNCHANGED <<app, link, check, restart, ask, resumeAfter, browser, lost, lastNeeds>>

\* Android closes Maglev: every transfer and everything in memory is gone.
\* The rejected "savesPending" keeps the browser hand-off and the resume-after on disk.
AndroidKillsMaglev ==
  /\ app = "front"
  /\ app' = "closed"
  /\ tasks' = 0
  /\ check' = "none"
  /\ restart' = FALSE
  /\ ask' = "none"
  /\ IF DESIGN = "savesPending"
       THEN UNCHANGED <<resumeAfter, browser>>
       ELSE /\ resumeAfter' = FALSE
            /\ browser' = FALSE
  /\ UNCHANGED <<state, link, progress, part, lost, lastNeeds>>

\* You open Maglev again: a download that was running runs again; a paused one stays paused.
YouOpenMaglev ==
  /\ app = "closed"
  /\ app' = "front"
  /\ tasks' = IF state = "running" THEN 1 ELSE 0
  /\ UNCHANGED <<state, link, progress, part, check, restart, ask, resumeAfter, browser, lost, lastNeeds>>

Next ==
  \/ Write \/ LinkExpires \/ YouPause \/ YouResume \/ YouTapUpdateOnRunning
  \/ \E l \in Links : YouGiveLink(l) \/ YouUseFoundLink(l)
  \/ YouOpenPage \/ YouLeaveBrowser \/ CheckEnds
  \/ YouKeepOld \/ YouStartOver \/ YouRestart
  \/ AndroidKillsMaglev \/ YouOpenMaglev

Spec == Init /\ [][Next]_vars

\* ---- Rules ----

\* Never two writers: one transfer at most writes the part file.
OneWriter == tasks <= 1

\* Only a running download has a transfer.
WriterOnlyWhenRunning == tasks > 0 => state = "running"

\* The bytes on disk always belong to the file the download's link points at.
PartMatchesLink == part \in {"none", FileOf(link)}

\* Progress is never lost to a link you didn't choose: only Start over and Restart drop it.
ProgressKeptOnMismatch == ~lost

\* The choice is only open on a paused download, never on needs_link.
ChoiceOnlyForPaused == ask # "none" => state = "paused"

\* A pending check, choice, browser hand-off or resume-after never outlives Android closing Maglev.
NothingPendingWhenClosed ==
  app = "closed" => check = "none" /\ ask = "none" /\ ~browser /\ ~resumeAfter

\* needs_link behaves as it did: the same file queues with its bytes, another file is FILE_CHANGED with its bytes.
NeedsLinkUnchanged ==
  /\ lastNeeds.matched => lastNeeds.to = "running"
  /\ (lastNeeds.to # "none" /\ ~lastNeeds.matched) => lastNeeds.to = "changed"
  /\ lastNeeds.kept
=============================================================================
