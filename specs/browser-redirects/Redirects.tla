---- MODULE Redirects ----
CONSTANTS Sites, BlockServer
VARIABLES blocked, last
vars == <<blocked, last>>

Events == {"tap", "script", "server"}
AnySite == CHOOSE site \in Sites: TRUE
NoEvent == [from |-> AnySite, to |-> AnySite, event |-> "none", stop |-> FALSE]
Init == /\ blocked = {}
        /\ last = NoEvent

Toggle(site) ==
    /\ blocked' = IF site \in blocked THEN blocked \ {site} ELSE blocked \cup {site}
    /\ last' = NoEvent

Navigate(from, to, event) ==
    LET stop == from \in blocked /\ from # to
                /\ (event = "script" \/ (BlockServer /\ event = "server"))
    IN /\ last' = [from |-> from, to |-> to, event |-> event, stop |-> stop]
       /\ UNCHANGED blocked

Next == \/ \E site \in Sites: Toggle(site)
        \/ \E from, to \in Sites, event \in Events: Navigate(from, to, event)

Spec == Init /\ [][Next]_vars

AutomaticRedirectsBlocked ==
    IF last.event = "none" THEN TRUE
    ELSE (last.from \in blocked /\ last.from # last.to /\ last.event # "tap") => last.stop

OtherNavigationKeepsItsRules ==
    IF last.event = "none" THEN TRUE
    ELSE (last.from \notin blocked \/ last.from = last.to \/ last.event = "tap") => ~last.stop

====
