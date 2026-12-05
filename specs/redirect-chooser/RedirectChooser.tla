---- MODULE RedirectChooser ----
EXTENDS FiniteSets
CONSTANTS Tabs, Destinations, Empty, ReplaceChoice

VARIABLES active, pending, sheet, selected, expected, private, last
vars == <<active, pending, sheet, selected, expected, private, last>>

Single(items) == IF Cardinality(items) = 1 THEN CHOOSE d \in items: TRUE ELSE Empty

Init ==
    /\ active \in Tabs
    /\ pending = [t \in Tabs |-> {}]
    /\ sheet = FALSE
    /\ selected = Empty
    /\ expected = Empty
    /\ private \in BOOLEAN
    /\ last = [tab |-> active, destination |-> Empty, saved |-> FALSE]

Arrive(t, d) ==
    /\ d \notin pending[t]
    /\ pending' = [pending EXCEPT ![t] = @ \cup {d}]
    /\ IF sheet /\ t = active
       THEN /\ expected' = IF pending[t] = {} THEN d ELSE expected
            /\ selected' = IF ReplaceChoice \/ pending[t] = {} THEN d ELSE selected
       ELSE UNCHANGED <<selected, expected>>
    /\ UNCHANGED <<active, sheet, private, last>>

OpenSheet ==
    /\ ~sheet
    /\ sheet' = TRUE
    /\ selected' = Single(pending[active])
    /\ expected' = selected'
    /\ UNCHANGED <<active, pending, private, last>>

Choose(d) ==
    /\ sheet
    /\ d \in pending[active]
    /\ selected' = d
    /\ expected' = d
    /\ UNCHANGED <<active, pending, sheet, private, last>>

Switch(t) ==
    /\ active' = t
    /\ sheet' = FALSE
    /\ selected' = Empty
    /\ expected' = Empty
    /\ UNCHANGED <<pending, private, last>>

NewVisit(t) ==
    /\ pending' = [pending EXCEPT ![t] = {}]
    /\ IF t = active THEN /\ selected' = Empty /\ expected' = Empty ELSE UNCHANGED <<selected, expected>>
    /\ UNCHANGED <<active, sheet, private, last>>

Open(save) ==
    /\ sheet
    /\ selected \in pending[active]
    /\ ~private \/ ~save
    /\ last' = [tab |-> active, destination |-> selected, saved |-> save]
    /\ pending' = [pending EXCEPT ![active] = {}]
    /\ sheet' = FALSE
    /\ selected' = Empty
    /\ expected' = Empty
    /\ UNCHANGED <<active, private>>

Next ==
    \/ \E t \in Tabs, d \in Destinations: Arrive(t, d)
    \/ OpenSheet
    \/ \E d \in Destinations: Choose(d)
    \/ \E t \in Tabs: Switch(t) \/ NewVisit(t)
    \/ \E save \in BOOLEAN: Open(save)

Spec == Init /\ [][Next]_vars

ChoiceStaysFixed == selected = expected
ChoiceBelongsToTab == selected \in pending[active] \/ selected = Empty
PrivateChoicesStayInMemory == private => ~last.saved

====
