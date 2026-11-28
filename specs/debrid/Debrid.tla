------------------------------- MODULE Debrid -------------------------------
EXTENDS Naturals

(* One torrent downloaded through the user's own debrid account (TorBox,
   Real-Debrid, AllDebrid).

   The service fetches the torrent on its own servers, then hands out a direct
   HTTPS link, which Maglev's link downloader fetches like any other link.
   Maglev never pays for anything and never needs an account; the account is
   the user's, connected in Settings, and off until they connect one.

   What can go wrong, and the reason the model exists:
   - the torrent isn't ready on the service, and waiting for it there takes one
     of the account's few active slots (TorBox free has one);
   - the account is revoked on the service's website, its key is rotated, or
     the token can't be refreshed, and every call now answers "bad token";
   - the direct link expires, or stops working when the phone's IP changes
     (Real-Debrid allows one IP at a time), halfway through the file;
   - the user disconnects the account while a job is running;
   - the torrent engine and the service end up downloading the same torrent.

   One torrent is enough: jobs share only the account, and the account's
   states are all here. *)

CONSTANTS
  DESIGN  \* "ships" (Debrid.cfg), "autoSlot" (AutoSlot.cfg), "retriesBadToken" (RetriesBadToken.cfg),
          \* "startsOver" (StartsOver.cfg), "keepsJobs" (KeepsJobs.cfg) or "fallsBack" (FallsBack.cfg)

VARIABLES
  account,   \* the account at the service: "none" (not connected), "ok", or "revoked" (revoked on the
             \* website, key rotated, refresh refused). Maglev learns "revoked" only from an answer.
  stored,    \* TRUE while the token is in Android's Keystore-backed storage (Kotlin)
  inEngine,  \* TRUE while Rust holds the token in memory to make calls
  known,     \* what Maglev believes about the token: "ok" or "bad" (a call answered "bad token")
  job,       \* the debrid job: "none", "checking", "ask", "limit", "cloud", "failed", "ready",
             \* "downloading", "signIn", "done" or "cancelled" (see the README chart)
  cached,    \* does the service already have this torrent: "unknown" before the add, then "yes" or "no".
             \* Set to "yes" once the service finishes fetching it.
  approved,  \* TRUE once the user tapped "Wait for it on <service>" for this torrent
  alwaysWait,\* the setting "When a torrent isn't ready on the service": TRUE for "Always wait there"
  engine,    \* TRUE while Maglev's own torrent engine downloads this torrent
  range,     \* the service's file server answers Range requests (fixed per file)
  bytes,     \* bytes of the file on the phone: "none", "some" or "all"
  restarted, \* ghost: TRUE once a fresh link threw away bytes a Range request could have kept
  badAnswers,\* ghost: "bad token" answers since the account was last connected (capped at 3)
  leaked     \* ghost: TRUE once a call reached a service with no connected account (the magnet or a
             \* token went somewhere the user didn't connect)

vars == <<account, stored, inEngine, known, job, cached, approved, alwaysWait, engine, range, bytes,
          restarted, badAnswers, leaked>>

\* Jobs where something is moving: the service or the link downloader works on the torrent.
Active == {"checking", "cloud", "ready", "downloading"}
\* Jobs stopped on a question for the user. Nothing downloads.
Stopped == {"ask", "limit", "failed", "signIn"}

TypeOK ==
  /\ account \in {"none", "ok", "revoked"}
  /\ stored \in BOOLEAN
  /\ inEngine \in BOOLEAN
  /\ known \in {"ok", "bad"}
  /\ job \in {"none", "done", "cancelled"} \cup Active \cup Stopped
  /\ cached \in {"unknown", "yes", "no"}
  /\ approved \in BOOLEAN
  /\ alwaysWait \in BOOLEAN
  /\ engine \in BOOLEAN
  /\ range \in BOOLEAN
  /\ bytes \in {"none", "some", "all"}
  /\ restarted \in BOOLEAN
  /\ badAnswers \in 0..3
  /\ leaked \in BOOLEAN

Init ==
  /\ account = "none"
  /\ stored = FALSE
  /\ inEngine = FALSE
  /\ known = "ok"
  /\ job = "none"
  /\ cached = "unknown"
  /\ approved = FALSE
  /\ alwaysWait \in BOOLEAN
  /\ engine = FALSE
  /\ range \in BOOLEAN
  /\ bytes = "none"
  /\ restarted = FALSE
  /\ badAnswers = 0
  /\ leaked = FALSE

\* Every call to the service goes through here. Rust makes it only while it holds the token and
\* believes it good. A revoked account answers "bad token": the shipped job stops on "Sign in
\* again" and makes no more calls. The rejected design leaves the job where it was, to try later.
\* `next` is what the call does when the service accepts it; it sets job, cached, approved, bytes, restarted.
CanCall == inEngine /\ known = "ok"
Call(next) ==
  /\ leaked' = (leaked \/ account = "none")
  /\ IF account = "revoked"
       THEN /\ badAnswers' = IF badAnswers < 3 THEN badAnswers + 1 ELSE 3
            /\ IF DESIGN = "retriesBadToken"
                 THEN UNCHANGED <<known, job>>
                 ELSE known' = "bad" /\ job' = "signIn"
            /\ UNCHANGED <<cached, approved, bytes, restarted>>
       ELSE next /\ UNCHANGED <<known, badAnswers>>

\* You connect the account in Settings (device code, PIN, or a pasted key), or sign in again after
\* it was revoked. Kotlin stores the token and hands it to Rust. A job stopped on "Sign in again"
\* looks the torrent up again; the service still has whatever it fetched.
YouConnect ==
  /\ account \in {"none", "revoked"}
  /\ account' = "ok"
  /\ stored' = TRUE
  /\ inEngine' = TRUE
  /\ known' = "ok"
  /\ badAnswers' = 0
  /\ job' = IF job = "signIn" THEN "checking" ELSE job
  /\ UNCHANGED <<cached, approved, alwaysWait, engine, range, bytes, restarted, leaked>>

\* You tap Disconnect. The shipped design deletes the token everywhere and cancels any running
\* job. The rejected one leaves the job running on the copy Rust still holds.
YouDisconnect ==
  /\ account # "none"
  /\ account' = "none"
  /\ stored' = FALSE
  /\ known' = "ok"
  /\ IF DESIGN = "keepsJobs"
       THEN UNCHANGED <<inEngine, job>>
       ELSE /\ inEngine' = FALSE
            /\ job' = IF job \in Active \cup Stopped THEN "cancelled" ELSE job
  /\ UNCHANGED <<cached, approved, alwaysWait, engine, range, bytes, restarted, badAnswers, leaked>>

\* The account stops working without Maglev knowing: revoked on the website, key rotated by the
\* service, or the refresh token refused.
ServiceRevokes ==
  /\ account = "ok"
  /\ account' = "revoked"
  /\ UNCHANGED <<stored, inEngine, known, job, cached, approved, alwaysWait, engine, range, bytes,
                 restarted, badAnswers, leaked>>

\* On Add torrent you pick "Download via <service>". Offered only while an account is connected.
\* Whether the service already has the torrent is fixed now, so TLC tries both.
YouAddViaDebrid(c) ==
  /\ job = "none"
  /\ ~engine
  /\ stored
  /\ job' = "checking"
  /\ cached' = c
  /\ UNCHANGED <<account, stored, inEngine, known, approved, alwaysWait, engine, range, bytes,
                 restarted, badAnswers, leaked>>

\* On Add torrent you pick Maglev's own downloader, as today.
YouAddWithMaglev ==
  /\ job = "none"
  /\ ~engine
  /\ engine' = TRUE
  /\ UNCHANGED <<account, stored, inEngine, known, job, cached, approved, alwaysWait, range, bytes,
                 restarted, badAnswers, leaked>>

\* The service answers the check (TorBox checkcached, or for a service without one, the add and
\* its first status). Ready: get a link. Not ready: wait there only with the user's tap or the
\* "Always wait there" setting. The rejected design starts the cloud download anyway.
CheckAnswers ==
  /\ job = "checking"
  /\ CanCall
  /\ Call(/\ job' = IF cached = "yes" THEN "ready"
                   ELSE IF approved \/ alwaysWait \/ DESIGN = "autoSlot" THEN "cloud"
                   ELSE "ask"
          /\ UNCHANGED <<cached, approved, bytes, restarted>>)
  /\ UNCHANGED <<account, stored, inEngine, alwaysWait, engine, range>>

\* The add is refused because every active slot on the account is in use, or the plan's daily or
\* monthly adds are spent.
AccountFull ==
  /\ job = "checking"
  /\ cached = "no"
  /\ CanCall
  /\ Call(job' = "limit" /\ UNCHANGED <<cached, approved, bytes, restarted>>)
  /\ UNCHANGED <<account, stored, inEngine, alwaysWait, engine, range>>

\* You tap "Wait for it on <service>". The add happens on the next check.
YouApprove ==
  /\ job = "ask"
  /\ approved' = TRUE
  /\ job' = "checking"
  /\ UNCHANGED <<account, stored, inEngine, known, cached, alwaysWait, engine, range, bytes,
                 restarted, badAnswers, leaked>>

\* You tap "Try again" on a full account.
YouTryAgain ==
  /\ job = "limit"
  /\ job' = "checking"
  /\ UNCHANGED <<account, stored, inEngine, known, cached, approved, alwaysWait, engine, range, bytes,
                 restarted, badAnswers, leaked>>

\* Polling while the service fetches the torrent: it finishes, or gives up (dead torrent, too big,
\* refused file). The service keeps what it fetched, so cached becomes "yes".
CloudFinishes ==
  /\ job = "cloud"
  /\ CanCall
  /\ Call(job' = "ready" /\ cached' = "yes" /\ UNCHANGED <<approved, bytes, restarted>>)
  /\ UNCHANGED <<account, stored, inEngine, alwaysWait, engine, range>>

CloudFails ==
  /\ job = "cloud"
  /\ CanCall
  /\ Call(job' = "failed" /\ UNCHANGED <<cached, approved, bytes, restarted>>)
  /\ UNCHANGED <<account, stored, inEngine, alwaysWait, engine, range>>

\* Hours pass while the service fetches a slow torrent. The rejected design starts Maglev's own
\* torrent engine as well, to "help". The shipped design keeps waiting.
TimePasses ==
  /\ DESIGN = "fallsBack"
  /\ job = "cloud"
  /\ ~engine
  /\ engine' = TRUE
  /\ UNCHANGED <<account, stored, inEngine, known, job, cached, approved, alwaysWait, range, bytes,
                 restarted, badAnswers, leaked>>

\* Maglev asks for a direct link (unrestrict, requestdl, unlock) and hands it to the link
\* downloader, the first time or after the old link stopped working. With Range the downloader
\* keeps its bytes (refreshDownloadUrl). The rejected design removes the download and adds it again.
GetLink ==
  /\ job = "ready"
  /\ CanCall
  /\ Call(/\ job' = "downloading"
          /\ bytes' = IF DESIGN = "startsOver" \/ ~range THEN "none" ELSE bytes
          /\ restarted' = (restarted \/ (range /\ bytes # "none" /\ bytes' = "none"))
          /\ UNCHANGED <<cached, approved>>)
  /\ UNCHANGED <<account, stored, inEngine, alwaysWait, engine, range>>

\* The link downloader at work. No call to the service: the file server needs no token.
BytesArrive ==
  /\ job = "downloading"
  /\ bytes = "none"
  /\ bytes' = "some"
  /\ UNCHANGED <<account, stored, inEngine, known, job, cached, approved, alwaysWait, engine, range,
                 restarted, badAnswers, leaked>>

Finishes ==
  /\ job = "downloading"
  /\ bytes = "some"
  /\ bytes' = "all"
  /\ job' = "done"
  /\ UNCHANGED <<account, stored, inEngine, known, cached, approved, alwaysWait, engine, range,
                 restarted, badAnswers, leaked>>

\* The link stops working: it expired, the phone's IP changed, or Maglev restarted and, as for any
\* signed link, never saved it. The downloader keeps the partial file and waits for a link.
LinkStops ==
  /\ job = "downloading"
  /\ job' = "ready"
  /\ UNCHANGED <<account, stored, inEngine, known, cached, approved, alwaysWait, engine, range, bytes,
                 restarted, badAnswers, leaked>>

\* You tap "Download with Maglev instead" on a stopped job, or while waiting on the service.
\* The job is cancelled (and removed from the service) before the torrent engine starts.
YouUseMaglevInstead ==
  /\ job \in Stopped \cup {"cloud"}
  /\ ~engine
  /\ job' = "cancelled"
  /\ engine' = TRUE
  /\ UNCHANGED <<account, stored, inEngine, known, cached, approved, alwaysWait, range, bytes,
                 restarted, badAnswers, leaked>>

\* You remove the transfer, or tap Cancel on a question.
YouCancel ==
  /\ job \in Active \cup Stopped
  /\ job' = "cancelled"
  /\ UNCHANGED <<account, stored, inEngine, known, cached, approved, alwaysWait, engine, range, bytes,
                 restarted, badAnswers, leaked>>

\* Over. Nothing more happens to this torrent.
Over ==
  /\ job \in {"done", "cancelled"}
  /\ UNCHANGED vars

Next ==
  \/ YouConnect \/ YouDisconnect \/ ServiceRevokes
  \/ \E c \in {"yes", "no"} : YouAddViaDebrid(c)
  \/ YouAddWithMaglev
  \/ CheckAnswers \/ AccountFull \/ YouApprove \/ YouTryAgain
  \/ CloudFinishes \/ CloudFails \/ TimePasses
  \/ GetLink \/ BytesArrive \/ Finishes \/ LinkStops
  \/ YouUseMaglevInstead \/ YouCancel \/ Over

Spec == Init /\ [][Next]_vars

\* Rules: each one is an invariant, true in every state TLC can reach.

\* Nothing reaches a debrid service unless the user connected an account with it.
OnlyConnectedService == ~leaked

\* The service fetches a torrent it didn't have only after the user tapped "Wait for it on
\* <service>", or chose "Always wait there" in Settings.
NoSlotWithoutTap == (job = "cloud" /\ cached # "yes") => (approved \/ alwaysWait)

\* A revoked or expired token gets one "bad token" answer, then the job waits for "Sign in again".
RevokedNeverLoops == badAnswers <= 1

\* A fresh link continues the file when the server supports Range; it never starts it over.
ResumeNotRestart == ~restarted

\* After Disconnect no copy of the token is left and no job runs on the account.
DisconnectForgets == account = "none" => (~stored /\ ~inEngine /\ job \notin Active)

\* The torrent engine and the service never both download the same torrent.
NoDoubleDownload == ~(engine /\ job \in Active)
=============================================================================
