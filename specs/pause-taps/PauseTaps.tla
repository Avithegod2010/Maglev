------------------------------- MODULE PauseTaps -------------------------------
(* Quick Pause and Resume taps on one torrent, on its Transfers row or its
   detail screen. The engine side (user_gen, the tick) is in transfer-rules;
   this model is the app side: what the button shows, which taps reach the
   engine, and in what order.

   The rule: the last tap wins. After a burst of taps, once the calls are done,
   the torrent is in the state the last tap asked for, and between taps the
   button always offers the opposite of the last tap. *)

EXTENDS Naturals

CONSTANTS
  MaxTaps,  \* taps in one burst; 4 is enough to reach every interleaving the bug needs
  DESIGN    \* "lastTapWins" (shipped), "beforeFix", "dropWhilePending", "staleDetailButton", "settleEarly"

VARIABLES
  engine,     \* the engine's state: "run" or "stop"
  inflight,   \* the pause/resume call running for this torrent: "none", "pause" or "resume"
  want,       \* the newest tap that came in while a call ran, not sent yet: "none", "pause" or "resume"
  pend,       \* the optimistic entry (utils/optimistic.ts): "none", "pause" or "resume"
  confirmed,  \* the entry's call returned ok
  seen,       \* the engine state in the last list telemetry JS got: "run" or "stop"
  snap,       \* the engine state in the detail screen's own one-second poll: "run" or "stop"
  intent,     \* what the person's last tap asked for: "none", "pause" or "resume"
  taps        \* taps so far

vars == <<engine, inflight, want, pend, confirmed, seen, snap, intent, taps>>

Kinds == {"pause", "resume"}
Opposite(k) == IF k = "pause" THEN "resume" ELSE "pause"
StateOf(k) == IF k = "pause" THEN "stop" ELSE "run"

TypeOK ==
  /\ engine \in {"run", "stop"}
  /\ inflight \in Kinds \cup {"none"}
  /\ want \in Kinds \cup {"none"}
  /\ pend \in Kinds \cup {"none"}
  /\ confirmed \in BOOLEAN
  /\ seen \in {"run", "stop"}
  /\ snap \in {"run", "stop"}
  /\ intent \in Kinds \cup {"none"}
  /\ taps \in 0..MaxTaps

\* What the button reads. Shipped: the list row with the pending tap applied
\* (useTapView). Before the fix the detail screen read its own poll.
ShownRun ==
  IF DESIGN \in {"beforeFix", "staleDetailButton"} THEN snap = "run"
  ELSE IF pend # "none" THEN pend = "resume"
  ELSE seen = "run"

\* The action the button sends when tapped.
Button == IF ShownRun THEN "pause" ELSE "resume"

\* A tap is dropped while an entry is pending (the row's button was disabled and
\* pauseTorrent/resumeTorrent returned early).
Drops == DESIGN \in {"beforeFix", "dropWhilePending"}

\* An entry may end as soon as telemetry agrees, before its call returned.
SettlesEarly == DESIGN \in {"beforeFix", "settleEarly"}

Init ==
  /\ engine \in {"run", "stop"}
  /\ inflight = "none"
  /\ want = "none"
  /\ pend = "none"
  /\ confirmed = FALSE
  /\ seen = engine
  /\ snap = engine
  /\ intent = "none"
  /\ taps = 0

\* The person taps. The first tap means what the button says; each later tap
\* means the opposite of the one before, because the button flipped (or should have).
YouTap ==
  /\ taps < MaxTaps
  /\ taps' = taps + 1
  /\ intent' = IF intent = "none" THEN Button ELSE Opposite(intent)
  /\ IF Drops /\ pend # "none"
       THEN UNCHANGED <<inflight, want, pend, confirmed>>
       ELSE /\ pend' = Button
            /\ confirmed' = FALSE
            /\ IF inflight = "none"
                 THEN /\ inflight' = Button
                      /\ want' = "none"
                 ELSE /\ want' = Button
                      /\ UNCHANGED inflight
  /\ UNCHANGED <<engine, seen, snap>>

\* The engine call returns. Kotlin runs these calls one at a time, in order.
\* If a newer, different tap waits, it is sent next; otherwise the burst is done
\* and its newest entry is confirmed.
CallReturns ==
  /\ inflight # "none"
  /\ engine' = StateOf(inflight)
  /\ IF want # "none" /\ want # inflight
       THEN /\ inflight' = want
            /\ want' = "none"
            /\ UNCHANGED confirmed
       ELSE /\ inflight' = "none"
            /\ want' = "none"
            /\ confirmed' = (pend # "none")
  /\ UNCHANGED <<pend, seen, snap, intent, taps>>

\* List telemetry reaches JS. A pending entry ends when telemetry agrees with it
\* and its call returned (or, in SettlesEarly designs, as soon as it agrees).
Telemetry ==
  /\ seen' = engine
  /\ IF pend # "none" /\ StateOf(pend) = engine /\ (confirmed \/ SettlesEarly)
       THEN /\ pend' = "none"
            /\ confirmed' = FALSE
       ELSE UNCHANGED <<pend, confirmed>>
  /\ UNCHANGED <<engine, inflight, want, snap, intent, taps>>

\* The detail screen's own poll (getDetail every second).
DetailPoll ==
  /\ snap' = engine
  /\ UNCHANGED <<engine, inflight, want, pend, confirmed, seen, intent, taps>>

Next ==
  \/ YouTap
  \/ CallReturns
  \/ Telemetry
  \/ DetailPoll

Spec == Init /\ [][Next]_vars

Quiet == inflight = "none" /\ want = "none"

\* Once the calls are done, the torrent is where the last tap asked.
LastTapWins == (intent # "none" /\ Quiet) => engine = StateOf(intent)

\* Between taps the button offers the opposite of the last tap, so the next tap undoes it.
ShowsLastTap == intent # "none" => Button = Opposite(intent)
=============================================================================
