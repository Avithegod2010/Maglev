------------------------------ MODULE QueueAccount ------------------------------
(* A playlist's yes to your account (Maglev 1.3).

   Choose videos offers "Use my account for these N videos" when reading the
   playlist needed your account and the site isn't in Sites that use your
   account. Left on, it is a yes for that list and that site only: Kotlin writes
   a grant to signin/grants.json, then writes the queue. On Transfers, "Try
   these with my account" gives the same yes to an ended queue and runs its
   "Needs your account" entries again.

   Each entry checks the list and the grant when its read needs your account,
   and SignInFiles.write checks them again, under SignInFiles.lock, before it
   writes the cookies file. "Stop using my account" on a listed site removes
   the site from the list and every grant for it in one step under the same
   lock; "Stop using my account" on a running queue's card removes that
   queue's grant only. So once either stop returns, no new cookies file is
   written for the queue. A queue that ends, is stopped or is dismissed loses
   its grant (SignInGrants.revokeQueue).

   One queue is enough. Each grant names its queue, and the only steps that
   drop grants are revokeQueue (this queue's), revoke (every grant for a site:
   the stop you asked for) and SignInGrants.sweep, which runs only at
   EngineHost's start, before Maglev takes any bridge call or resumes a queue.
   So no step for one queue can drop another queue's grant.

   Android can close Maglev between any two steps. Every entry here needs
   your account; the read without it is left out.

   Each action is one code function under at most one lock: SignInFiles.lock
   for the list, the grants and the write; VideoWork.lock for the queue file.
   See README.md for the table. *)

EXTENDS Naturals

CONSTANTS
  Entries,   \* a few playlist entries, e.g. {"e1", "e2"}
  MaxKills,  \* how many times Android may close Maglev
  DESIGN     \* "shipped", or a rejected design named in README.md: "savedOn", "checkOnce", "grantAfterQueue"

VARIABLES
  listed,  \* the site is in Sites that use your account (signin/sites.json)
  grant,   \* signin/grants.json holds a grant for this queue and site
  flag,    \* savedOn only: "use my account" saved as a plain flag in the queue file
  queue,   \* "none", "half" (shipped: grant written, queue not yet), "running", "ended"
  st,      \* each entry: "waiting", "reading", "checked" (will use your account), "running" (its cookies file
           \* is written and yt-dlp reads), "done", "needs" (ended on SITE_NEEDS_LOGIN)
  cur,     \* the entry the runner works on, or "none"; in memory
  pend,    \* the second half of a start, a retry or a queue's end (the revoke) is still owed; in memory
  alive,
  kills,
  ok,      \* ghost: what you allow right now (yes, Try these, Add a site set it; Stop using clears it)
  bad      \* ghost: a cookies file was written for an entry while you didn't allow it

vars == <<listed, grant, flag, queue, st, cur, pend, alive, kills, ok, bad>>

TypeOK ==
  /\ listed \in BOOLEAN /\ grant \in BOOLEAN /\ flag \in BOOLEAN
  /\ queue \in {"none", "half", "running", "ended"}
  /\ st \in [Entries -> {"waiting", "reading", "checked", "running", "done", "needs"}]
  /\ cur \in Entries \cup {"none"}
  /\ pend \in {"none", "queue", "grant", "retry", "revoke"}
  /\ alive \in BOOLEAN /\ kills \in 0..MaxKills
  /\ ok \in BOOLEAN /\ bad \in BOOLEAN

Init ==
  /\ listed \in BOOLEAN
  /\ grant = FALSE /\ flag = FALSE
  /\ queue = "none"
  /\ st = [e \in Entries |-> "waiting"]
  /\ cur = "none" /\ pend = "none"
  /\ alive = TRUE /\ kills = 0
  /\ ok = listed /\ bad = FALSE

\* What the checks in the code look at.
Allowed == listed \/ grant \/ (DESIGN = "savedOn" /\ flag)

\* ---- You ------------------------------------------------------------------

\* Download N videos (videoQueueStart). With yes, the shipped design writes the
\* grant first (SignInGrants.grant) and the queue in the next step; the rejected
\* grantAfterQueue writes the queue first; savedOn writes a flag with the queue.
YouStart(yes) ==
  /\ alive /\ queue = "none" /\ pend = "none"
  /\ ok' = (ok \/ yes)
  /\ IF yes /\ DESIGN \in {"shipped", "checkOnce"}
       THEN /\ grant' = TRUE /\ queue' = "half" /\ pend' = "queue"
            /\ UNCHANGED flag
       ELSE IF yes /\ DESIGN = "grantAfterQueue"
       THEN /\ queue' = "running" /\ pend' = "grant"
            /\ UNCHANGED <<grant, flag>>
       ELSE /\ queue' = "running" /\ flag' = (yes /\ DESIGN = "savedOn")
            /\ UNCHANGED <<grant, pend>>
  /\ UNCHANGED <<listed, st, cur, alive, kills, bad>>

\* The owed half of a start: PlaylistQueue.start writes the queue (shipped), or
\* SignInGrants.grant writes the grant (grantAfterQueue).
StartSecondHalf ==
  /\ alive /\ pend \in {"queue", "grant"}
  /\ IF pend = "queue" THEN queue' = "running" /\ UNCHANGED grant
                       ELSE grant' = TRUE /\ UNCHANGED queue
  /\ pend' = "none"
  /\ UNCHANGED <<listed, flag, st, cur, alive, kills, ok, bad>>

\* Try these with my account (videoQueueRetryWithAccount): the grant first, under
\* SignInFiles.lock (savedOn: the flag, with the entries in the queue file).
YouRetry ==
  /\ alive /\ queue = "ended" /\ pend = "none"
  /\ \E e \in Entries : st[e] = "needs"
  /\ ok' = TRUE
  /\ IF DESIGN = "savedOn"
       THEN /\ flag' = TRUE /\ queue' = "running"
            /\ st' = [e \in Entries |-> IF st[e] = "needs" THEN "waiting" ELSE st[e]]
            /\ UNCHANGED <<grant, pend>>
       ELSE /\ grant' = TRUE /\ pend' = "retry"
            /\ UNCHANGED <<flag, queue, st>>
  /\ UNCHANGED <<listed, cur, alive, kills, bad>>

\* The owed half of a retry: under VideoWork.lock, the "Needs your account"
\* entries go back to waiting and the queue runs again.
RetrySecondHalf ==
  /\ alive /\ pend = "retry"
  /\ st' = [e \in Entries |-> IF st[e] = "needs" THEN "waiting" ELSE st[e]]
  /\ queue' = "running" /\ pend' = "none"
  /\ UNCHANGED <<listed, grant, flag, cur, alive, kills, ok, bad>>

\* Yes to the next-time question, Also use it on {site} next time, or Add a
\* site (signInAddSite).
YouAddSite ==
  /\ alive /\ ~listed
  /\ listed' = TRUE /\ ok' = TRUE
  /\ UNCHANGED <<grant, flag, queue, st, cur, pend, alive, kills, bad>>

\* Stop using my account on a listed site's sheet (signInRemoveSite): the site
\* leaves the list and every grant for it goes, in one SignInFiles.lock
\* section. Only a listed site has a row to tap. savedOn's flag lives in the
\* queue file, which the stop doesn't reach.
YouStop ==
  /\ alive /\ listed
  /\ listed' = FALSE /\ grant' = FALSE /\ ok' = FALSE
  /\ UNCHANGED <<flag, queue, st, cur, pend, alive, kills, bad>>

\* Stop using my account on a running queue's card on Transfers
\* (videoQueueStopAccount → SignInGrants.revokeQueue): this queue's grant goes;
\* the list is untouched, so a listed site still uses your account.
YouStopQueue ==
  /\ alive /\ queue = "running" /\ grant
  /\ grant' = FALSE /\ ok' = listed
  /\ UNCHANGED <<listed, flag, queue, st, cur, pend, alive, kills, bad>>

\* ---- The queue ------------------------------------------------------------

\* The runner marks the next waiting entry "reading" (VideoWork.lock).
NextEntry(e) ==
  /\ alive /\ queue = "running" /\ cur = "none" /\ st[e] = "waiting"
  /\ cur' = e /\ st' = [st EXCEPT ![e] = "reading"]
  /\ UNCHANGED <<listed, grant, flag, queue, pend, alive, kills, ok, bad>>

\* The site asked for your account: SignInGrants.allows reads the list and the
\* grants (SignInFiles.lock). No: the entry ends on SITE_NEEDS_LOGIN. Picking
\* the source (SignInSources.pick) runs after it with no lock: it reads the
\* jar and the file, never the list or the grants, so it needs no step here.
Check ==
  /\ alive /\ cur # "none" /\ st[cur] = "reading"
  /\ IF Allowed
       THEN st' = [st EXCEPT ![cur] = "checked"] /\ UNCHANGED cur
       ELSE st' = [st EXCEPT ![cur] = "needs"] /\ cur' = "none"
  /\ UNCHANGED <<listed, grant, flag, queue, pend, alive, kills, ok, bad>>

\* SignInFiles.write(…, need = grant(queueId)) (SignInFiles.lock): checks the
\* list and the grants again, then writes the cookies file. The rejected
\* checkOnce design trusts Check.
Write ==
  /\ alive /\ cur # "none" /\ st[cur] = "checked"
  /\ IF DESIGN = "checkOnce" \/ Allowed
       THEN /\ st' = [st EXCEPT ![cur] = "running"]
            /\ bad' = (bad \/ ~ok)
            /\ UNCHANGED cur
       ELSE /\ st' = [st EXCEPT ![cur] = "needs"] /\ cur' = "none"
            /\ UNCHANGED bad
  /\ UNCHANGED <<listed, grant, flag, queue, pend, alive, kills, ok>>

\* yt-dlp answers; the file is released and the result written.
ReadEnds ==
  /\ alive /\ cur # "none" /\ st[cur] = "running"
  /\ st' = [st EXCEPT ![cur] = "done"] /\ cur' = "none"
  /\ UNCHANGED <<listed, grant, flag, queue, pend, alive, kills, ok, bad>>

\* Every entry has a result: PlaylistQueue marks the queue done (VideoWork.lock).
\* Stop adding and dismiss end it the same way for this model: nothing more
\* runs, and the same revoke follows.
QueueEnds ==
  /\ alive /\ queue = "running" /\ cur = "none" /\ pend = "none"
  /\ \A e \in Entries : st[e] \in {"done", "needs"}
  /\ queue' = "ended" /\ pend' = "revoke"
  /\ UNCHANGED <<listed, grant, flag, st, cur, alive, kills, ok, bad>>

\* The second half of an end: SignInGrants.revokeQueue(id) drops this queue's
\* grant (SignInFiles.lock). A kill before it leaves a grant for a queue that
\* doesn't run; the sweep at the next start drops it.
RevokeQueue ==
  /\ alive /\ pend = "revoke"
  /\ grant' = FALSE /\ ok' = listed /\ pend' = "none"
  /\ UNCHANGED <<listed, flag, queue, st, cur, alive, kills, bad>>

\* ---- Android ----------------------------------------------------------------

\* Android closes Maglev: what the runner held in memory is gone, and an entry in
\* hand is read again after the restart (on disk it still says "reading").
AndroidKills ==
  /\ alive /\ kills < MaxKills
  /\ alive' = FALSE /\ kills' = kills + 1
  /\ cur' = "none" /\ pend' = "none"
  /\ st' = [e \in Entries |-> IF st[e] \in {"reading", "checked", "running"} THEN "waiting" ELSE st[e]]
  /\ UNCHANGED <<listed, grant, flag, queue, ok, bad>>

\* The restart: EngineHost's start runs SignInGrants.sweep before anything
\* else, which drops every grant whose queue isn't running: never written (a
\* start killed half way), done (a retry killed half way, or a revoke owed). The
\* runner then picks the queue up from disk.
Restart ==
  /\ ~alive
  /\ alive' = TRUE
  /\ IF queue = "half"
       THEN queue' = "none" /\ grant' = FALSE /\ ok' = listed   \* the start never answered: no yes was kept
       ELSE IF queue = "ended"
       THEN grant' = FALSE /\ ok' = listed /\ UNCHANGED queue   \* the retry never answered, or the end did
       ELSE UNCHANGED <<queue, grant, ok>>
  /\ UNCHANGED <<listed, flag, st, cur, pend, kills, bad>>

Done ==
  /\ alive /\ queue \in {"none", "ended"} /\ pend = "none"
  /\ UNCHANGED vars

Next ==
  \/ \E yes \in BOOLEAN : YouStart(yes)
  \/ StartSecondHalf \/ YouRetry \/ RetrySecondHalf \/ YouAddSite \/ YouStop \/ YouStopQueue
  \/ \E e \in Entries : NextEntry(e)
  \/ Check \/ Write \/ ReadEnds \/ QueueEnds \/ RevokeQueue
  \/ AndroidKills \/ Restart \/ Done

Spec == Init /\ [][Next]_vars

\* ---- Rules ------------------------------------------------------------------

\* Once either Stop using my account returns, no cookies file is written for the
\* queue (a read already running finishes with the file it has).
NoAccountAfterStop == ~bad

\* A running queue you said yes to (and didn't stop) has that yes on disk, so a
\* restart doesn't silently drop it.
YesKept == (alive /\ queue = "running" /\ ok /\ pend = "none") => Allowed
=============================================================================
