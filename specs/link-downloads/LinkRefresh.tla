----------------------------- MODULE LinkRefresh -----------------------------
(* Giving a link download a new link: pasted on its page, or found again in the
   browser from the page it came from ("Get a new link from the page").

   A download that waits for a new link (needs_link) has always taken one. This
   model adds the same for a paused download, so you can swap a slow mirror or a
   link about to expire. Tapping Update link on a running download pauses it
   first. Maglev then checks the new link:

   - The same file (the saved size is known and equal, and either the ETag or date
     agree or slices of the new link equal the same bytes on disk): the download
     keeps its progress and takes the new link. It goes back to what it was doing:
     paused stays paused, and one that Update link paused runs again. The slices
     are the overlap check: a few small ranges read from the new link, inside bytes
     already written, compared byte for byte. It is part of the probe, so it reads
     the network outside the lock; the decision, the swap and the state change
     stay one step under one lock. A mirror on another host rarely repeats the
     ETag, which is why bytes can vouch for the file where the ETag can't. The
     new link may have no ETag or date at all: equal bytes still vouch for it, and
     the download keeps its progress. With no ETag there is no If-Range to ask
     "still the same file?" on a later resume, so each resume or reconnect of such
     a record asks the link itself (ResumeWrite): the 206 total must equal the
     saved size and one slice before the resume offset must equal the bytes on
     disk, else FILE_CHANGED before a byte is written.
   - Another file, a server that can't continue, or a download whose size was
     never known while it holds bytes: nothing changes, and you choose
     "Keep the old link" or "Start over with this link".

   Start over drops the bytes and the file's name, size and ETag, binds the link,
   and moves on in the same step under one lock: to a probe, or to a pause when a
   rule (Wi-Fi only, battery, schedule) holds the download. A transfer that finds
   no name probes before it writes.

   What can go wrong: two transfers writing one file, progress lost to a link you
   didn't pick, a transfer writing a started-over file it never probed, a Start
   over that answers OK and did nothing, Start over taking a link other than the
   one on screen, bytes of one file continued from another, and anything left
   waiting after Android closes Maglev. *)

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
  heldBy,       \* saved: who holds a paused download, "user" or "rule"
  rule,         \* a rule (Wi-Fi only, battery, schedule) holds downloads now
  link,         \* saved: the link the download uses
  secret,       \* saved flag: the link needs a cookie that lives in memory only (browser links)
  progress,     \* saved: bytes in the part file, 0 or 1
  part,         \* saved: which file those bytes belong to, "none", "A" or "B"
  named,        \* saved: the record has a file name (a transfer probes first when it has none)
  probed,       \* saved: the file's facts come from a probe of the current link
  known,        \* saved: the record has a size (it may or may not have an ETag or date)
  bare,         \* saved: the record keeps bytes under a link with no ETag or date (only the bytes vouched for it)
  tasks,        \* memory: transfers writing the part file
  check,        \* memory: the link Maglev is checking, or "none"
  probe,        \* memory: what the probe of that link found: "none", "validator" (ETag or date agree), "bytes" (overlap slices equal, the link has its own ETag or date), "bytesBare" (slices equal, the link has no ETag or date), "differ"
  checkSecret,  \* memory: that link came from the browser, with its cookies
  restart,      \* memory: that check is "Start over with this link"
  half,         \* memory: the rejected "twoLocks" Start over did its first half
  ask,          \* memory: the link the choice is asking about, or "none"
  askSecret,    \* memory: that link came from the browser
  field,        \* memory: the link shown on screen, or "none"
  resumeAfter,  \* memory: Update link paused this download, so it runs again after
  browser,      \* memory: the browser was opened to find a new link for this download
  lost,         \* ghost: progress dropped to 0 without you asking
  okNoOp,       \* ghost: Start over answered OK but changed nothing
  legacy,       \* ghost: needs_link took another file's link on a record with no size or ETag (as before)
  lastNeeds     \* ghost: what the last check of a needs_link download did

vars == <<app, state, heldBy, rule, link, secret, progress, part, named, probed, known, bare, tasks,
          check, probe, checkSecret, restart, half, ask, askSecret, field, resumeAfter, browser,
          lost, okNoOp, legacy, lastNeeds>>

NoNeeds == [matched |-> FALSE, to |-> "none", kept |-> TRUE]

TypeOK ==
  /\ app \in {"front", "closed"}
  /\ state \in {"running", "paused", "needsLink", "changed"}
  /\ heldBy \in {"user", "rule"}
  /\ rule \in BOOLEAN
  /\ link \in Links
  /\ secret \in BOOLEAN
  /\ progress \in 0..1
  /\ part \in {"none", "A", "B", "mixed"}
  /\ named \in BOOLEAN /\ probed \in BOOLEAN /\ known \in BOOLEAN /\ bare \in BOOLEAN
  /\ tasks \in 0..2
  /\ check \in Links \cup {"none"}
  /\ probe \in {"none", "validator", "bytes", "bytesBare", "differ"}
  /\ checkSecret \in BOOLEAN /\ restart \in BOOLEAN /\ half \in BOOLEAN
  /\ ask \in Links \cup {"none"}
  /\ askSecret \in BOOLEAN
  /\ field \in Links \cup {"none"}
  /\ resumeAfter \in BOOLEAN /\ browser \in BOOLEAN
  /\ lost \in BOOLEAN /\ okNoOp \in BOOLEAN /\ legacy \in BOOLEAN
  /\ lastNeeds \in [matched : BOOLEAN, to : {"none", "running", "changed"}, kept : BOOLEAN]

\* A server may or may not send a size and an ETag or date, so `known` starts either way.
Init ==
  /\ app = "front" /\ state = "running" /\ heldBy = "user" /\ rule = FALSE
  /\ link = "old" /\ secret = FALSE /\ progress = 0 /\ part = "none"
  /\ named = TRUE /\ probed = TRUE /\ known \in BOOLEAN /\ bare = FALSE
  /\ tasks = 1
  /\ check = "none" /\ probe = "none" /\ checkSecret = FALSE /\ restart = FALSE /\ half = FALSE
  /\ ask = "none" /\ askSecret = FALSE /\ field = "none"
  /\ resumeAfter = FALSE /\ browser = FALSE
  /\ lost = FALSE /\ okNoOp = FALSE /\ legacy = FALSE /\ lastNeeds = NoNeeds

Ui == <<check, probe, checkSecret, restart, half, ask, askSecret, field, resumeAfter, browser>>
Rec == <<state, heldBy, link, secret, progress, part, named, probed, known, bare>>
Ghosts == <<lost, okNoOp, legacy, lastNeeds>>

\* A rule that holds keeps the download paused for it; otherwise it runs.
RunOrHold == /\ state' = IF rule THEN "paused" ELSE "running"
             /\ heldBy' = IF rule THEN "rule" ELSE heldBy
             /\ tasks' = IF rule THEN 0 ELSE 1

\* ---- the transfer and the network ----

\* A transfer with no file name probes first: name, size, ETag or date, resume support.
Probe ==
  /\ state = "running" /\ tasks >= 1 /\ ~named
  /\ named' = TRUE /\ probed' = TRUE /\ known' \in BOOLEAN /\ bare' = FALSE
  /\ UNCHANGED <<app, state, heldBy, rule, link, secret, progress, part, tasks>> /\ UNCHANGED Ui /\ UNCHANGED Ghosts

\* The transfer writes bytes of the current link's file.
Write ==
  /\ state = "running" /\ tasks >= 1 /\ named /\ progress < 1
  /\ progress' = 1 /\ part' = FileOf(link)
  /\ UNCHANGED <<app, state, heldBy, rule, link, secret, named, probed, known, bare, tasks>> /\ UNCHANGED Ui /\ UNCHANGED Ghosts

\* A record that keeps bytes under a link with no ETag or date has no If-Range to ask "still the same file?", so
\* every resume or reconnect asks the link itself: the 206 total must equal the saved size and one slice just
\* before the resume offset must equal the bytes on disk. What the link serves now may be the same file or not.
\* Lean: a difference ends in FILE_CHANGED before a byte is written (KeepPart). The rejected "bareNoRecheck" resumes
\* with a plain Range and writes whatever the link serves after the old bytes.
ResumeWrite ==
  /\ state = "running" /\ tasks >= 1 /\ named /\ progress = 1 /\ bare
  /\ \E now \in {"A", "B"} :
       IF now = part
         THEN UNCHANGED <<state, tasks, part>>
         ELSE IF DESIGN = "bareNoRecheck"
                THEN part' = "mixed" /\ UNCHANGED <<state, tasks>>
                ELSE state' = "changed" /\ tasks' = 0 /\ UNCHANGED part
  /\ UNCHANGED <<app, heldBy, rule, link, secret, progress, named, probed, known, bare>> /\ UNCHANGED Ui /\ UNCHANGED Ghosts

LinkExpires ==
  /\ state = "running" /\ tasks >= 1
  /\ state' = "needsLink" /\ tasks' = 0
  /\ UNCHANGED <<app, heldBy, rule, link, secret, progress, part, named, probed, known, bare>> /\ UNCHANGED Ui /\ UNCHANGED Ghosts

\* A rule starts to hold downloads: a running one pauses for it.
RuleHolds ==
  /\ ~rule /\ rule' = TRUE
  /\ IF state = "running"
       THEN state' = "paused" /\ heldBy' = "rule" /\ tasks' = 0
       ELSE UNCHANGED <<state, heldBy, tasks>>
  /\ UNCHANGED <<app, link, secret, progress, part, named, probed, known, bare>> /\ UNCHANGED Ui /\ UNCHANGED Ghosts

\* The rule clears: what it held runs again, with no new probe unless it has no name.
\* The choice belongs to a paused download, so it closes.
RuleClears ==
  /\ rule /\ rule' = FALSE
  /\ IF state = "paused" /\ heldBy = "rule"
       THEN state' = "running" /\ tasks' = 1 /\ ask' = "none" /\ UNCHANGED heldBy
       ELSE UNCHANGED <<state, heldBy, tasks, ask>>
  /\ UNCHANGED <<app, link, secret, progress, part, named, probed, known, bare>>
  /\ UNCHANGED <<check, probe, checkSecret, restart, half, askSecret, field, resumeAfter, browser>> /\ UNCHANGED Ghosts

\* ---- you ----

YouPause ==
  /\ app = "front" /\ state = "running"
  /\ state' = "paused" /\ heldBy' = "user" /\ tasks' = 0
  /\ UNCHANGED <<app, rule, link, secret, progress, part, named, probed, known, bare>> /\ UNCHANGED Ui /\ UNCHANGED Ghosts

\* Resume can come at any time, from the card or the notification, even while a link is checked.
\* The choice belongs to a paused download, so it closes.
YouResume ==
  /\ app = "front" /\ state = "paused" /\ heldBy = "user"
  /\ RunOrHold
  /\ ask' = "none" /\ resumeAfter' = FALSE
  /\ UNCHANGED <<app, rule, link, secret, progress, part, named, probed, known, bare>>
  /\ UNCHANGED <<check, probe, checkSecret, restart, half, askSecret, field, browser>> /\ UNCHANGED Ghosts

\* Update link on a running download pauses it first and remembers to run it again.
YouTapUpdateOnRunning ==
  /\ app = "front" /\ state = "running" /\ check = "none" /\ ask = "none"
  /\ DESIGN # "noPauseFirst"
  /\ state' = "paused" /\ heldBy' = "user" /\ tasks' = 0 /\ resumeAfter' = TRUE
  /\ UNCHANGED <<app, rule, link, secret, progress, part, named, probed, known, bare>>
  /\ UNCHANGED <<check, probe, checkSecret, restart, half, ask, askSecret, field, browser>> /\ UNCHANGED Ghosts

CanTakeLink == IF DESIGN = "noPauseFirst" THEN {"running", "paused", "needsLink"} ELSE {"paused", "needsLink"}

\* What probing a link finds, reading the network outside the lock while nothing writes: for a link to the same
\* file the ETag or date may agree, or may not (another host's mirror), and the overlap slices then equal the bytes
\* on disk; or the check fails (no range answer, a short read). A link to another file never passes either test.
ProbeOf(l) == IF FileOf(l) = FileOf(link) THEN {"validator", "bytes", "bytesBare", "differ"} ELSE {"differ"}

\* You paste a link on the download's page. Maglev starts checking it.
YouGiveLink(l) ==
  /\ app = "front" /\ state \in CanTakeLink /\ check = "none" /\ ask = "none" /\ ~half
  /\ check' = l /\ probe' \in ProbeOf(l) /\ checkSecret' = FALSE /\ restart' = FALSE /\ field' = l
  /\ UNCHANGED Rec /\ UNCHANGED <<app, rule, tasks, half, ask, askSecret, resumeAfter, browser>> /\ UNCHANGED Ghosts

\* You change the link on screen while the choice is open. The choice closes, so Start over can only
\* take the link you see. The rejected "staleChoice" keeps the choice for the old link.
YouEditField(l) ==
  /\ app = "front" /\ ask # "none" /\ l # field
  /\ field' = l
  /\ ask' = IF DESIGN = "staleChoice" THEN ask ELSE "none"
  /\ UNCHANGED Rec /\ UNCHANGED <<app, rule, tasks, check, probe, checkSecret, restart, half, askSecret, resumeAfter, browser>> /\ UNCHANGED Ghosts

\* "Get a new link from the page" opens the browser for this download.
YouOpenPage ==
  /\ app = "front" /\ state \in {"paused", "needsLink"} /\ ~browser
  /\ browser' = TRUE
  /\ UNCHANGED Rec /\ UNCHANGED <<app, rule, tasks, check, probe, checkSecret, restart, half, ask, askSecret, field, resumeAfter>> /\ UNCHANGED Ghosts

\* In the browser you start a file that looks like this download and tap "Use this link for ...".
\* It carries the page's cookies, which live in memory only.
YouUseFoundLink(l) ==
  /\ app = "front" /\ browser /\ state \in CanTakeLink /\ check = "none" /\ ask = "none" /\ ~half
  /\ check' = l /\ probe' \in ProbeOf(l) /\ checkSecret' = TRUE /\ restart' = FALSE /\ field' = l /\ browser' = FALSE
  /\ UNCHANGED Rec /\ UNCHANGED <<app, rule, tasks, half, ask, askSecret, resumeAfter>> /\ UNCHANGED Ghosts

\* You leave the page or the browser, or cancel. Nothing changed, so a download that Update link paused
\* runs again; one you paused yourself stays paused.
YouLeave ==
  /\ app = "front" /\ (resumeAfter \/ browser \/ ask # "none") /\ check = "none"
  /\ IF resumeAfter /\ state = "paused" /\ heldBy = "user" THEN RunOrHold ELSE UNCHANGED <<state, heldBy, tasks>>
  /\ resumeAfter' = FALSE /\ browser' = FALSE /\ ask' = "none" /\ field' = "none"
  /\ UNCHANGED <<app, rule, link, secret, progress, part, named, probed, known, bare>>
  /\ UNCHANGED <<check, probe, checkSecret, restart, half, askSecret>> /\ UNCHANGED Ghosts

\* ---- the engine answers ----

Same == FileOf(check) = FileOf(link)

\* Keep the bytes only when the record knew its size and the probe vouched for the file (ETag or date agree, or
\* the overlap slices equal the bytes on disk, whether or not the new link has an ETag or date), or when there are none. It reads what the probe found, in the
\* same step as the swap. The rejected "trustsUnknown" lets a record that knew no size take any link
\* (link_matches(None, None)); the rejected "sizeOnly" keeps the bytes for any link of that size.
KeepsProgress ==
  IF known
    THEN (IF DESIGN = "sizeOnly" THEN TRUE ELSE probe # "differ")
    ELSE (progress = 0 \/ DESIGN = "trustsUnknown")

\* needs_link, unchanged: the old comparison, which trusts a record that knew neither.
NeedsLinkMatches == IF known THEN Same ELSE TRUE

\* Start over: drop the bytes and the file's facts and bind the link. The name goes too, so a transfer
\* started later (a rule clearing) probes first. The rejected "keepsName" keeps it when a rule holds the
\* download, so the transfer the rule's clearing starts never probes; the unheld path probes anyway.
WipeAndBind(held) ==
  /\ link' = check /\ secret' = checkSecret
  /\ progress' = 0 /\ part' = "none"
  /\ named' = (DESIGN = "keepsName" /\ held) /\ probed' = FALSE /\ known' = FALSE /\ bare' = FALSE

CheckEnds ==
  /\ check # "none" /\ ~half
  /\ check' = "none" /\ probe' = "none" /\ checkSecret' = FALSE /\ restart' = FALSE
  /\ CASE restart /\ DESIGN = "twoLocks" /\ state = "paused" ->
            \* Rejected: wipe and bind under one lock, move on under the next.
            /\ WipeAndBind(FALSE) /\ half' = TRUE
            /\ UNCHANGED <<app, state, heldBy, rule, tasks, ask, askSecret, field, resumeAfter, browser>> /\ UNCHANGED Ghosts
       [] restart /\ (state = "paused" \/ DESIGN = "noRecheck" \/ (DESIGN = "noPauseFirst" /\ state = "running")) ->
            \* Start over, one step: wipe, bind, then probe, or stay paused for the rule.
            /\ WipeAndBind(rule)
            /\ state' = IF rule THEN "paused" ELSE "running"
            /\ heldBy' = IF rule THEN "rule" ELSE heldBy
            /\ tasks' = IF rule THEN tasks ELSE tasks + (IF state = "running" THEN 1 ELSE 1 - tasks)
            /\ resumeAfter' = FALSE
            /\ UNCHANGED <<app, rule, half, ask, askSecret, field, browser>> /\ UNCHANGED Ghosts
       [] ~restart /\ state = "needsLink" /\ NeedsLinkMatches ->
            /\ link' = check /\ secret' = checkSecret
            /\ state' = "running" /\ tasks' = 1
            /\ legacy' = (legacy \/ (~Same /\ progress > 0))
            /\ lastNeeds' = [matched |-> TRUE, to |-> "running", kept |-> TRUE]
            /\ UNCHANGED <<app, heldBy, rule, progress, part, named, probed, known, bare, half, ask, askSecret, field, resumeAfter, browser, lost, okNoOp>>
       [] ~restart /\ state = "needsLink" /\ ~NeedsLinkMatches ->
            /\ state' = "changed"
            /\ lastNeeds' = [matched |-> FALSE, to |-> "changed", kept |-> TRUE]
            /\ UNCHANGED <<app, heldBy, rule, link, secret, progress, part, named, probed, known, bare, tasks, half, ask, askSecret, field, resumeAfter, browser, lost, okNoOp, legacy>>
       [] ~restart /\ (state = "paused" \/ (DESIGN = "noPauseFirst" /\ state = "running")) /\ KeepsProgress ->
            \* The same file: new link, same bytes, back to what it was doing.
            /\ link' = check /\ secret' = checkSecret
            /\ IF (resumeAfter /\ heldBy = "user") \/ state = "running" THEN RunOrHold ELSE UNCHANGED <<state, heldBy, tasks>>
            /\ resumeAfter' = FALSE
            /\ bare' = (progress > 0 /\ probe = "bytesBare")
            /\ UNCHANGED <<app, rule, progress, part, named, probed, known, half, ask, askSecret, field, browser>> /\ UNCHANGED Ghosts
       [] ~restart /\ state = "paused" /\ ~KeepsProgress /\ DESIGN = "wipesOnMismatch" ->
            \* Rejected: drop the bytes before asking, as FILE_CHANGED does.
            /\ progress' = 0 /\ part' = "none" /\ lost' = (progress > 0)
            /\ ask' = check /\ askSecret' = checkSecret
            /\ UNCHANGED <<app, state, heldBy, rule, link, secret, named, probed, known, bare, tasks, half, field, resumeAfter, browser, okNoOp, legacy, lastNeeds>>
       [] ~restart /\ (state = "paused" \/ (DESIGN = "noPauseFirst" /\ state = "running")) /\ ~KeepsProgress ->
            \* Another file, or one that can't continue: nothing changes; you choose.
            /\ ask' = check /\ askSecret' = checkSecret
            /\ UNCHANGED Rec /\ UNCHANGED <<app, rule, tasks, half, field, resumeAfter, browser>> /\ UNCHANGED Ghosts
       [] OTHER ->
            \* The download changed while the link was checked (resumed, removed): refused, nothing changes.
            UNCHANGED Rec /\ UNCHANGED <<app, rule, tasks, half, ask, askSecret, field, resumeAfter, browser>> /\ UNCHANGED Ghosts

\* The rejected "twoLocks" second half: the transition, a no-op when you resumed in between.
StartOverMovesOn ==
  /\ half
  /\ half' = FALSE
  /\ IF state = "paused"
       THEN /\ state' = IF rule THEN "paused" ELSE "running"
            /\ heldBy' = IF rule THEN "rule" ELSE heldBy
            /\ tasks' = IF rule THEN 0 ELSE 1
            /\ UNCHANGED okNoOp
       ELSE /\ okNoOp' = TRUE
            /\ UNCHANGED <<state, heldBy, tasks>>
  /\ UNCHANGED <<app, rule, link, secret, progress, part, named, probed, known, bare>>
  /\ UNCHANGED <<check, probe, checkSecret, restart, ask, askSecret, field, resumeAfter, browser, lost, legacy, lastNeeds>>

YouKeepOld ==
  /\ app = "front" /\ ask # "none"
  /\ ask' = "none"
  /\ IF resumeAfter /\ state = "paused" /\ heldBy = "user" THEN RunOrHold ELSE UNCHANGED <<state, heldBy, tasks>>
  /\ resumeAfter' = FALSE
  /\ UNCHANGED <<app, rule, link, secret, progress, part, named, probed, known, bare>>
  /\ UNCHANGED <<check, probe, checkSecret, restart, half, askSecret, field, browser>> /\ UNCHANGED Ghosts

\* "Start over with this link": the link the choice names.
YouStartOver ==
  /\ app = "front" /\ ask # "none" /\ check = "none" /\ ~half
  /\ check' = ask /\ probe' = "none" /\ checkSecret' = askSecret /\ restart' = TRUE /\ ask' = "none"
  /\ UNCHANGED Rec /\ UNCHANGED <<app, rule, tasks, half, askSecret, field, resumeAfter, browser>> /\ UNCHANGED Ghosts

\* Restart on the FILE_CHANGED error, as before.
YouRestart ==
  /\ app = "front" /\ state = "changed"
  /\ state' = "running" /\ tasks' = 1 /\ progress' = 0 /\ part' = "none"
  /\ bare' = FALSE
  /\ UNCHANGED <<app, heldBy, rule, link, secret, named, probed, known>> /\ UNCHANGED Ui /\ UNCHANGED Ghosts

\* ---- Android ----

\* Android closes Maglev: every transfer and everything in memory is gone.
\* The rejected "savesPending" keeps the browser hand-off and the resume-after on disk.
AndroidKillsMaglev ==
  /\ app = "front"
  /\ app' = "closed" /\ tasks' = 0
  /\ check' = "none" /\ probe' = "none" /\ checkSecret' = FALSE /\ restart' = FALSE /\ half' = FALSE
  /\ ask' = "none" /\ askSecret' = FALSE /\ field' = "none"
  /\ IF DESIGN = "savesPending" THEN UNCHANGED <<resumeAfter, browser>> ELSE resumeAfter' = FALSE /\ browser' = FALSE
  /\ UNCHANGED <<state, heldBy, rule, link, secret, progress, part, named, probed, known, bare>> /\ UNCHANGED Ghosts

\* You open Maglev again. A link that needed a browser cookie lost it with the process (SecretsLost):
\* the download waits for a new link with its bytes. Otherwise what ran runs and what was paused stays paused.
YouOpenMaglev ==
  /\ app = "closed"
  /\ app' = "front"
  /\ IF secret /\ state \in {"running", "paused"}
       THEN state' = "needsLink" /\ tasks' = 0
       ELSE /\ tasks' = IF state = "running" THEN 1 ELSE 0
            /\ UNCHANGED state
  /\ UNCHANGED <<heldBy, rule, link, secret, progress, part, named, probed, known, bare>> /\ UNCHANGED Ui /\ UNCHANGED Ghosts

Next ==
  \/ Probe \/ Write \/ ResumeWrite \/ LinkExpires \/ RuleHolds \/ RuleClears
  \/ YouPause \/ YouResume \/ YouTapUpdateOnRunning
  \/ \E l \in Links : YouGiveLink(l) \/ YouUseFoundLink(l) \/ YouEditField(l)
  \/ YouOpenPage \/ YouLeave \/ CheckEnds \/ StartOverMovesOn
  \/ YouKeepOld \/ YouStartOver \/ YouRestart
  \/ AndroidKillsMaglev \/ YouOpenMaglev

Spec == Init /\ [][Next]_vars

\* ---- Rules ----

\* At most one transfer writes the part file.
OneWriter == tasks <= 1

\* Only a running download has a transfer.
WriterOnlyWhenRunning == tasks > 0 => state = "running"

\* The bytes on disk belong to the file the link points at (needs_link's old comparison excepted, see README).
PartMatchesLink == legacy \/ part \in {"none", FileOf(link)}

\* Progress is never lost to a link you didn't choose: only Start over and Restart drop it.
ProgressKeptOnMismatch == ~lost

\* The choice is only open on a paused download, never on needs_link.
ChoiceOnlyForPaused == ask # "none" => state = "paused"

\* The choice names the link on screen, so Start over binds the link you see.
ChoiceMatchesField == ask # "none" => ask = field

\* A transfer that can write has probed its link: never a started-over record downloading unprobed.
WriteNeedsProbe == (state = "running" /\ tasks >= 1 /\ named) => probed

\* Start over never answers OK without moving the download on.
StartOverTookEffect == ~okNoOp

\* When Android closes Maglev, nothing is left waiting: no check, choice, hand-off or resume-after.
NothingPendingWhenClosed ==
  app = "closed" => check = "none" /\ ask = "none" /\ ~browser /\ ~resumeAfter /\ ~half

\* needs_link behaves as it did: the same file queues with its bytes, another file is FILE_CHANGED with its bytes.
NeedsLinkUnchanged ==
  /\ lastNeeds.matched => lastNeeds.to = "running"
  /\ (lastNeeds.to # "none" /\ ~lastNeeds.matched) => lastNeeds.to = "changed"
  /\ lastNeeds.kept
=============================================================================
