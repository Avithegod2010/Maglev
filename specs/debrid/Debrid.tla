------------------------------- MODULE Debrid -------------------------------
EXTENDS Naturals

(* One torrent downloaded through the user's own debrid account (TorBox and
   AllDebrid first, Real-Debrid later).

   The service fetches the torrent on its own servers, then hands out a direct
   HTTPS link, which Maglev's link downloader fetches like any other link.
   Maglev never pays for anything and never needs an account; the account is
   the user's, connected in Settings, and off until they connect one.

   What can go wrong, and the reason the model exists:
   - the torrent isn't ready on the service, and waiting for it there takes one
     of the account's few active slots (TorBox free has one);
   - some services can't say whether they have a torrent without adding it
     (AllDebrid, Real-Debrid), so Maglev adds it to look, and must take that
     copy back off before it asks you anything;
   - an add times out, or Android closes Maglev right after sending it, and
     the next try adds the same torrent a second time;
   - the account is revoked on the service's website, its key is rotated, or
     the token can't be refreshed, and every call now answers "bad token";
   - the direct link expires, or stops working when the phone's IP changes,
     halfway through the file, and a fresh one needs the torrent still on the
     service;
   - the user disconnects the account while a job is running;
   - the torrent engine and the service end up downloading the same torrent.

   One torrent is enough: jobs share only the account, and the account's
   states are all here. Disk survives Android closing Maglev; memory doesn't.
   Every action below is one function on the debrid job store in Rust
   (native/maglev-core/src/debrid/), or one Kotlin account call, run under
   that store's one lock. Network calls happen outside the lock; the action
   is the step that applies the answer. *)

CONSTANTS
  DESIGN  \* "ships" (Debrid.cfg); rejected: "autoSlot", "retriesBadToken", "startsOver", "keepsJobs",
          \* "fallsBack", "addsAgain", "asksWithCopy", "cleansEarly" (one .cfg each)

VARIABLES
  account,   \* at the service: "none" (not connected), "ok", or "revoked" (revoked on the website, key
             \* rotated, refresh refused). Maglev learns "revoked" only from an answer.
  stored,    \* disk (Kotlin, encrypted prefs): TRUE while the token is saved
  known,     \* disk (Kotlin, next to the token): "ok", or "bad" once a call answered "bad token"
  up,        \* TRUE while Maglev's process runs
  inEngine,  \* memory (Rust): TRUE while Rust holds the token to make calls
  kind,      \* how the service answers "do you have it": "lookup" (TorBox checkcached) or "probe"
             \* (AllDebrid, Real-Debrid: add it, then read whether it is ready). Fixed per service.
  job,       \* disk (Rust, maglev-debrid.json): "none", "checking", "adding", "ask", "limit", "cloud",
             \* "failed", "ready", "downloading", "signIn", "dropping", "cancelling", "cleaning",
             \* "done" or "cancelled"
  sent,      \* disk: TRUE once an add was sent and its answer (the service's id) isn't saved yet
  svcId,     \* disk: TRUE while the job holds the service's id for its copy
  copies,    \* at the service: how many copies of this torrent sit on the account (capped at 2)
  cached,    \* does the service already have this torrent: "unknown" before the add, then "yes" or "no".
             \* Set to "yes" once the service finishes fetching it.
  approved,  \* disk: TRUE once the user tapped "Fetch it on <service>" for this torrent
  alwaysWait,\* setting "If the service doesn't have it": TRUE for "Fetch it there"
  removeDone,\* setting "Remove from the service after download" (on by default)
  engine,    \* TRUE while Maglev's own torrent engine downloads this torrent
  range,     \* the service's file server answers Range requests (fixed per file)
  bytes,     \* disk (.part): "none", "some" or "all"
  restarted, \* ghost: TRUE once a fresh link threw away bytes a Range request could have kept
  badAnswers,\* ghost: "bad token" answers since the account was last connected (capped at 3)
  leaked,    \* ghost: TRUE once a call reached a service with no connected account
  cutEarly   \* ghost: TRUE once Maglev deleted the service's copy while the download still needed links

vars == <<account, stored, known, up, inEngine, kind, job, sent, svcId, copies, cached, approved,
          alwaysWait, removeDone, engine, range, bytes, restarted, badAnswers, leaked, cutEarly>>

\* Jobs where something is moving: the service or the link downloader works on the torrent.
Active == {"checking", "adding", "cloud", "ready", "downloading"}
\* Jobs stopped on a question for the user. Nothing downloads.
Stopped == {"ask", "limit", "failed", "signIn"}
\* Jobs taking their copy off the service, and where each one goes next.
Removing == {"dropping", "cancelling", "cleaning"}
After(j) == CASE j = "dropping" -> "ask" [] j = "cancelling" -> "cancelled" [] OTHER -> "done"

TypeOK ==
  /\ account \in {"none", "ok", "revoked"}
  /\ stored \in BOOLEAN
  /\ known \in {"ok", "bad"}
  /\ up \in BOOLEAN
  /\ inEngine \in BOOLEAN
  /\ kind \in {"lookup", "probe"}
  /\ job \in {"none", "done", "cancelled"} \cup Active \cup Stopped \cup Removing
  /\ sent \in BOOLEAN
  /\ svcId \in BOOLEAN
  /\ copies \in 0..2
  /\ cached \in {"unknown", "yes", "no"}
  /\ approved \in BOOLEAN
  /\ alwaysWait \in BOOLEAN
  /\ removeDone \in BOOLEAN
  /\ engine \in BOOLEAN
  /\ range \in BOOLEAN
  /\ bytes \in {"none", "some", "all"}
  /\ restarted \in BOOLEAN
  /\ badAnswers \in 0..3
  /\ leaked \in BOOLEAN
  /\ cutEarly \in BOOLEAN

Init ==
  /\ account = "none"
  /\ stored = FALSE
  /\ known = "ok"
  /\ up = TRUE
  /\ inEngine = FALSE
  /\ kind \in {"lookup", "probe"}
  /\ job = "none"
  /\ sent = FALSE
  /\ svcId = FALSE
  /\ copies = 0
  /\ cached = "unknown"
  /\ approved = FALSE
  /\ alwaysWait \in BOOLEAN
  /\ removeDone \in BOOLEAN
  /\ engine = FALSE
  /\ range \in BOOLEAN
  /\ bytes = "none"
  /\ restarted = FALSE
  /\ badAnswers = 0
  /\ leaked = FALSE
  /\ cutEarly = FALSE

\* Where a job goes once the service has its copy and the job has the id. Ready if the service
\* has the files. Otherwise wait there only with the user's tap or the "Fetch it there"
\* setting; a copy added only to look comes off before the question. The rejected designs start
\* the fetch anyway (autoSlot) or ask while the copy is still fetching (asksWithCopy).
AfterAdd ==
  IF cached = "yes" THEN "ready"
  ELSE IF approved \/ alwaysWait \/ DESIGN = "autoSlot" THEN "cloud"
  ELSE IF DESIGN = "asksWithCopy" THEN "ask"
  ELSE "dropping"

\* Every call to the service goes through here. Rust makes it only while it holds the token and
\* Kotlin hasn't marked it bad. A revoked account answers "bad token": Kotlin saves "bad", the job
\* stops on "Sign in again" (a job already removing its copy just ends), and no more calls go out.
\* The rejected design leaves the job where it was, to try later.
\* `next` is what the call does when the service accepts it.
CanCall == up /\ inEngine /\ known = "ok"
Call(next) ==
  /\ leaked' = (leaked \/ account = "none")
  /\ IF account = "revoked"
       THEN /\ badAnswers' = IF badAnswers < 3 THEN badAnswers + 1 ELSE 3
            /\ IF DESIGN = "retriesBadToken"
                 THEN UNCHANGED <<known, job>>
                 ELSE /\ known' = "bad"
                      /\ job' = IF job \in {"cancelling", "cleaning"} THEN After(job) ELSE "signIn"
            /\ UNCHANGED <<sent, svcId, copies, cached, approved, bytes, restarted, cutEarly>>
       ELSE next /\ UNCHANGED <<known, badAnswers>>

\* You connect the account in Settings (device code, PIN, or a pasted key), or sign in again after
\* it was revoked. Kotlin saves the token and hands it to Rust. A job stopped on "Sign in again"
\* goes back to the start: a job that already sent an add looks its copy up before anything else.
YouConnect ==
  /\ up
  /\ account \in {"none", "revoked"}
  /\ account' = "ok"
  /\ stored' = TRUE
  /\ inEngine' = TRUE
  /\ known' = "ok"
  /\ badAnswers' = 0
  /\ job' = IF job # "signIn" THEN job
            ELSE IF kind = "lookup" /\ ~sent /\ ~svcId THEN "checking" ELSE "adding"
  /\ UNCHANGED <<up, kind, sent, svcId, copies, cached, approved, alwaysWait, removeDone, engine, range,
                 bytes, restarted, leaked, cutEarly>>

\* You tap Disconnect. The shipped design deletes the token everywhere and stops every job on the
\* account; whatever already sits on the service stays there (the token to remove it is gone, and
\* the Disconnect sheet says so). The rejected one leaves jobs running on the copy Rust still holds.
YouDisconnect ==
  /\ up
  /\ account # "none"
  /\ account' = "none"
  /\ stored' = FALSE
  /\ known' = "ok"
  /\ IF DESIGN = "keepsJobs"
       THEN UNCHANGED <<inEngine, job>>
       ELSE /\ inEngine' = FALSE
            /\ job' = IF job \in Active \cup Stopped \cup Removing THEN "cancelled" ELSE job
  /\ UNCHANGED <<up, kind, sent, svcId, copies, cached, approved, alwaysWait, removeDone, engine, range,
                 bytes, restarted, badAnswers, leaked, cutEarly>>

\* The account stops working without Maglev knowing.
ServiceRevokes ==
  /\ account = "ok"
  /\ account' = "revoked"
  /\ UNCHANGED <<stored, known, up, inEngine, kind, job, sent, svcId, copies, cached, approved,
                 alwaysWait, removeDone, engine, range, bytes, restarted, badAnswers, leaked, cutEarly>>

\* Android closes Maglev. Rust's memory goes, including the token and the direct link; the job
\* record, the .part file and Kotlin's saved token stay.
AndroidKillsMaglev ==
  /\ up
  /\ up' = FALSE
  /\ inEngine' = FALSE
  /\ UNCHANGED <<account, stored, known, kind, job, sent, svcId, copies, cached, approved, alwaysWait,
                 removeDone, engine, range, bytes, restarted, badAnswers, leaked, cutEarly>>

\* Maglev starts again (you open it, or the service or the wait worker starts it headless). Kotlin
\* hands Rust the saved token; Rust loads the jobs. A link download that was running has lost its
\* link (it was never saved) and waits for a fresh one, keeping its bytes.
MaglevStarts ==
  /\ ~up
  /\ up' = TRUE
  /\ inEngine' = stored
  /\ job' = IF job = "downloading" THEN "ready" ELSE job
  /\ UNCHANGED <<account, stored, known, kind, sent, svcId, copies, cached, approved, alwaysWait,
                 removeDone, engine, range, bytes, restarted, badAnswers, leaked, cutEarly>>

\* On Add torrent you pick "<service>". Offered only while an account is connected and not marked
\* bad. Whether the service already has the torrent is fixed now, so TLC tries both. A service that
\* can look without adding starts at "checking"; one that can't goes straight to "adding".
YouAddViaDebrid(c) ==
  /\ up
  /\ job = "none"
  /\ ~engine
  /\ stored /\ known = "ok"
  /\ job' = IF kind = "lookup" THEN "checking" ELSE "adding"
  /\ cached' = c
  /\ UNCHANGED <<account, stored, known, up, inEngine, kind, sent, svcId, copies, approved, alwaysWait,
                 removeDone, engine, range, bytes, restarted, badAnswers, leaked, cutEarly>>

\* On Add torrent you pick Maglev, as today.
YouAddWithMaglev ==
  /\ up
  /\ job = "none"
  /\ ~engine
  /\ engine' = TRUE
  /\ UNCHANGED <<account, stored, known, up, inEngine, kind, job, sent, svcId, copies, cached, approved,
                 alwaysWait, removeDone, range, bytes, restarted, badAnswers, leaked, cutEarly>>

\* TorBox answers checkcached. Nothing is added yet. Add now if it has the files or the user
\* already agreed to wait; otherwise ask.
LookupAnswers ==
  /\ job = "checking"
  /\ CanCall
  /\ Call(/\ job' = IF cached = "yes" \/ approved \/ alwaysWait \/ DESIGN = "autoSlot"
                    THEN "adding" ELSE "ask"
          /\ UNCHANGED <<sent, svcId, copies, cached, approved, bytes, restarted, cutEarly>>)
  /\ UNCHANGED <<account, stored, up, inEngine, kind, alwaysWait, removeDone, engine, range>>

\* Rust saves `sent` to the job record, then sends the add (createtorrent, magnet/upload). The
\* service makes its copy. The answer may come back with the id, or be lost (timeout, or Android
\* closes Maglev). The rejected design doesn't look at `sent` and adds again after a lost answer.
Add ==
  /\ job = "adding"
  /\ ~svcId
  /\ ~sent \/ DESIGN = "addsAgain"
  /\ CanCall
  /\ \E answered \in BOOLEAN :
       Call(/\ sent' = ~answered
            /\ copies' = IF copies < 2 THEN copies + 1 ELSE 2
            /\ svcId' = answered
            /\ job' = IF answered THEN AfterAdd ELSE job
            /\ UNCHANGED <<cached, approved, bytes, restarted, cutEarly>>)
  /\ UNCHANGED <<account, stored, up, inEngine, kind, alwaysWait, removeDone, engine, range>>

\* The add is refused: every active slot is in use, or the plan's daily or monthly adds are spent.
\* Nothing is added.
AddRefused ==
  /\ job = "adding"
  /\ ~svcId /\ ~sent
  /\ CanCall
  /\ Call(/\ job' = "limit"
          /\ UNCHANGED <<sent, svcId, copies, cached, approved, bytes, restarted, cutEarly>>)
  /\ UNCHANGED <<account, stored, up, inEngine, kind, alwaysWait, removeDone, engine, range>>

\* A job that sent an add without saving the answer, or that comes back from "Sign in again" with
\* an id, looks its copy up by hash in the account's list before anything else. Found: keep its id
\* and go on. Not there: forget the id, so the next add is safe.
LookUpCopy ==
  /\ job = "adding"
  /\ sent \/ svcId
  /\ CanCall
  /\ Call(/\ svcId' = (copies > 0)
          /\ sent' = FALSE
          /\ job' = IF copies > 0 THEN AfterAdd ELSE job
          /\ UNCHANGED <<copies, cached, approved, bytes, restarted, cutEarly>>)
  /\ UNCHANGED <<account, stored, up, inEngine, kind, alwaysWait, removeDone, engine, range>>

\* You tap "Fetch it on <service>". The add happens next.
YouApprove ==
  /\ up
  /\ job = "ask"
  /\ approved' = TRUE
  /\ job' = "adding"
  /\ UNCHANGED <<account, stored, known, up, inEngine, kind, sent, svcId, copies, cached, alwaysWait,
                 removeDone, engine, range, bytes, restarted, badAnswers, leaked, cutEarly>>

\* You tap "Try again" on a full account.
YouTryAgain ==
  /\ up
  /\ job = "limit"
  /\ job' = IF kind = "lookup" THEN "checking" ELSE "adding"
  /\ UNCHANGED <<account, stored, known, up, inEngine, kind, sent, svcId, copies, cached, approved,
                 alwaysWait, removeDone, engine, range, bytes, restarted, badAnswers, leaked, cutEarly>>

\* Polling while the service fetches the torrent: it finishes, or gives up (dead torrent, too big,
\* refused file). The service keeps what it fetched, so cached becomes "yes".
CloudFinishes ==
  /\ job = "cloud"
  /\ CanCall
  /\ Call(job' = "ready" /\ cached' = "yes"
          /\ UNCHANGED <<sent, svcId, copies, approved, bytes, restarted, cutEarly>>)
  /\ UNCHANGED <<account, stored, up, inEngine, kind, alwaysWait, removeDone, engine, range>>

CloudFails ==
  /\ job = "cloud"
  /\ CanCall
  /\ Call(job' = "failed" /\ UNCHANGED <<sent, svcId, copies, cached, approved, bytes, restarted, cutEarly>>)
  /\ UNCHANGED <<account, stored, up, inEngine, kind, alwaysWait, removeDone, engine, range>>

\* Hours pass while the service fetches a slow torrent. The rejected design starts Maglev's own
\* torrent engine as well, to "help". The shipped design keeps waiting.
TimePasses ==
  /\ DESIGN = "fallsBack"
  /\ job = "cloud"
  /\ ~engine
  /\ engine' = TRUE
  /\ UNCHANGED <<account, stored, known, up, inEngine, kind, job, sent, svcId, copies, cached, approved,
                 alwaysWait, removeDone, range, bytes, restarted, badAnswers, leaked, cutEarly>>

\* Maglev asks for a direct link (requestdl, link/unlock) and hands it to the link downloader, the
\* first time or after the old link stopped working. With Range the downloader keeps its bytes
\* (refreshDownloadUrl). Rejected: removing and re-adding the download (startsOver), and deleting
\* the service's copy as soon as the first link arrives (cleansEarly).
GetLink ==
  /\ job = "ready"
  /\ svcId
  /\ CanCall
  /\ Call(/\ job' = "downloading"
          /\ bytes' = IF DESIGN = "startsOver" \/ ~range THEN "none" ELSE bytes
          /\ restarted' = (restarted \/ (range /\ bytes # "none" /\ bytes' = "none"))
          /\ IF DESIGN = "cleansEarly"
               THEN copies' = 0 /\ svcId' = FALSE /\ cutEarly' = TRUE
               ELSE UNCHANGED <<copies, svcId, cutEarly>>
          /\ UNCHANGED <<sent, cached, approved>>)
  /\ UNCHANGED <<account, stored, up, inEngine, kind, alwaysWait, removeDone, engine, range>>

\* The link downloader at work. No call to the service: the file server needs no token.
BytesArrive ==
  /\ up
  /\ job = "downloading"
  /\ bytes = "none"
  /\ bytes' = "some"
  /\ UNCHANGED <<account, stored, known, up, inEngine, kind, job, sent, svcId, copies, cached, approved,
                 alwaysWait, removeDone, engine, range, restarted, badAnswers, leaked, cutEarly>>

\* The last byte arrives. With "Remove from the service after download" on, the job takes its copy
\* off the service next.
Finishes ==
  /\ up
  /\ job = "downloading"
  /\ bytes = "some"
  /\ bytes' = "all"
  /\ job' = IF removeDone THEN "cleaning" ELSE "done"
  /\ UNCHANGED <<account, stored, known, up, inEngine, kind, sent, svcId, copies, cached, approved,
                 alwaysWait, removeDone, engine, range, restarted, badAnswers, leaked, cutEarly>>

\* The link stops working: it expired, or the phone's IP changed. The downloader keeps the partial
\* file and the job fetches a fresh link. (Android closing Maglev does the same, in MaglevStarts.)
LinkStops ==
  /\ up
  /\ job = "downloading"
  /\ job' = "ready"
  /\ UNCHANGED <<account, stored, known, up, inEngine, kind, sent, svcId, copies, cached, approved,
                 alwaysWait, removeDone, engine, range, bytes, restarted, badAnswers, leaked, cutEarly>>

\* Taking the copy off the service: a copy added only to look (then ask), a cancelled job, or a
\* finished one. A job that sent an add without its id finds the copy by hash first, in the same
\* function. Without a usable token nothing is sent: a look-only copy waits for "Sign in again",
\* the others end and leave the copy (the card says so).
RemoveCopy ==
  /\ up
  /\ job \in Removing
  /\ IF CanCall
       THEN Call(/\ copies' = IF (svcId \/ sent) /\ copies > 0 THEN copies - 1 ELSE copies
                 /\ svcId' = FALSE
                 /\ sent' = FALSE
                 /\ job' = After(job)
                 /\ UNCHANGED <<cached, approved, bytes, restarted, cutEarly>>)
       ELSE /\ job' = IF job = "dropping" THEN "signIn" ELSE After(job)
            /\ UNCHANGED <<sent, svcId, copies, cached, approved, bytes, restarted, badAnswers, leaked,
                           cutEarly>>
  /\ UNCHANGED <<account, stored, known, up, inEngine, kind, alwaysWait, removeDone, engine, range>>

\* You tap "Download with Maglev instead" on a stopped job, or while waiting on the service. The
\* job takes its copy off the service, and the torrent engine starts in the same call.
YouUseMaglevInstead ==
  /\ up
  /\ job \in Stopped \cup {"cloud"}
  /\ ~engine
  /\ job' = "cancelling"
  /\ engine' = TRUE
  /\ UNCHANGED <<account, stored, known, up, inEngine, kind, sent, svcId, copies, cached, approved,
                 alwaysWait, removeDone, range, bytes, restarted, badAnswers, leaked, cutEarly>>

\* You remove the transfer, or tap Cancel on a question.
YouCancel ==
  /\ up
  /\ job \in Active \cup Stopped
  /\ job' = "cancelling"
  /\ UNCHANGED <<account, stored, known, up, inEngine, kind, sent, svcId, copies, cached, approved,
                 alwaysWait, removeDone, engine, range, bytes, restarted, badAnswers, leaked, cutEarly>>

\* Over. Nothing more happens to this torrent.
Over ==
  /\ job \in {"done", "cancelled"}
  /\ UNCHANGED vars

Next ==
  \/ YouConnect \/ YouDisconnect \/ ServiceRevokes
  \/ AndroidKillsMaglev \/ MaglevStarts
  \/ \E c \in {"yes", "no"} : YouAddViaDebrid(c)
  \/ YouAddWithMaglev
  \/ LookupAnswers \/ Add \/ AddRefused \/ LookUpCopy \/ YouApprove \/ YouTryAgain
  \/ CloudFinishes \/ CloudFails \/ TimePasses
  \/ GetLink \/ BytesArrive \/ Finishes \/ LinkStops
  \/ RemoveCopy \/ YouUseMaglevInstead \/ YouCancel \/ Over

Spec == Init /\ [][Next]_vars

\* Rules: each one is an invariant, true in every state TLC can reach.

\* Nothing reaches a debrid service unless the user connected an account with it.
OnlyConnectedService == ~leaked

\* The service fetches a torrent it didn't have only after the user tapped "Fetch it on <service>",
\* or chose "Fetch it there" in Settings.
NoSlotWithoutTap == (job = "cloud" /\ cached # "yes") => (approved \/ alwaysWait)

\* When Maglev asks whether to fetch it there, nothing it added to look is still on the account.
AskLeavesNothing == job = "ask" => copies = 0

\* One add per torrent: a lost answer or a restart never puts a second copy on the account.
OneCopy == copies <= 1

\* A revoked or expired token gets one "bad token" answer, then the job waits for "Sign in again".
RevokedNeverLoops == badAnswers <= 1

\* A fresh link continues the file when the server supports Range; it never starts it over.
ResumeNotRestart == ~restarted

\* Maglev never deletes the service's copy while the download may still need a fresh link from it.
KeepUntilDone == ~cutEarly

\* After Disconnect no copy of the token is left and no job runs on the account.
DisconnectForgets == account = "none" => (~stored /\ ~inEngine /\ job \notin Active)

\* The torrent engine and the service never both download the same torrent.
NoDoubleDownload == ~(engine /\ job \in Active)
=============================================================================
