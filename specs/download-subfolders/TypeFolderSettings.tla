------------------------------ MODULE TypeFolderSettings ------------------------------
(* Sort by type: the switch and the type folder names, from the Storage screen to Rust.

   The switch and the names are saved on disk by the app (the settings store), then pushed to Rust, which saves
   its own copy. Rust's copy is what a download added with no screen uses: the share card with "Add without
   asking", or a watch, possibly while the app's JavaScript isn't running at all (the service restarted
   headless). The rename sheet refuses an empty name and a name another type uses, ignoring case, because SD
   cards and many folders ignore case. A backup can be restored over all of it.

   Statechart "Switch and rename". Downloads already fixed are the core model's business (DownloadSubfolders):
   nothing here touches them. *)

CONSTANTS DESIGN

Types == {"video", "doc"}
DefaultName == [t \in Types |-> IF t = "video" THEN "Videos" ELSE "Documents"]
\* What you can type: a free name, the other type's name in another case, or nothing.
Drafts == {"Videos", "Documents", "Films", "documents", "empty"}
Lower(d) == CASE d = "Videos" -> "videos" [] d = "Documents" -> "documents" [] d = "documents" -> "documents"
              [] d = "Films" -> "films" [] OTHER -> "empty"

VARIABLES
  savedOn, savedNames,   \* the app's settings store, on disk
  engineOn, engineNames, \* Rust's saved config (on disk; in memory in a rejected design)
  pushedOn, pushedNames, \* ghost: the last values the app pushed to Rust
  pushPending,           \* the app saved a change and hasn't pushed it yet; memory
  app,                   \* "up" (JavaScript running) or "down" (closed, or the service restarted headless)
  sheet,                 \* the rename sheet: "closed" or the type being renamed
  draft                  \* what the sheet's field holds

vars == <<savedOn, savedNames, engineOn, engineNames, pushedOn, pushedNames, pushPending, app, sheet, draft>>

Valid(t, d) ==
  /\ d # "empty"
  /\ IF DESIGN = "noDuplicateCheck" THEN TRUE
     ELSE IF DESIGN = "caseSensitiveCheck" THEN \A u \in Types \ {t} : savedNames[u] # d
     ELSE \A u \in Types \ {t} : Lower(savedNames[u]) # Lower(d)

TypeOK ==
  /\ savedOn \in BOOLEAN /\ engineOn \in BOOLEAN /\ pushedOn \in BOOLEAN
  /\ savedNames \in [Types -> Drafts] /\ engineNames \in [Types -> Drafts] /\ pushedNames \in [Types -> Drafts]
  /\ pushPending \in BOOLEAN
  /\ app \in {"up", "down"}
  /\ sheet \in Types \cup {"closed"}
  /\ draft \in Drafts

Init ==
  /\ savedOn = FALSE /\ engineOn = FALSE /\ pushedOn = FALSE
  /\ savedNames = DefaultName /\ engineNames = DefaultName /\ pushedNames = DefaultName
  /\ pushPending = FALSE
  /\ app = "up"
  /\ sheet = "closed"
  /\ draft = "empty"

Save(on, ns) == /\ savedOn' = on /\ savedNames' = ns /\ pushPending' = TRUE

\* Settings > Storage > Sort by type. Saved first, pushed next.
YouFlipSwitch ==
  /\ app = "up" /\ sheet = "closed"
  /\ Save(~savedOn, savedNames)
  /\ UNCHANGED <<engineOn, engineNames, pushedOn, pushedNames, app, sheet, draft>>

\* Tap a type folder row: the sheet opens with its name.
YouOpenRename(t) ==
  /\ app = "up" /\ sheet = "closed" /\ savedOn
  /\ sheet' = t /\ draft' = savedNames[t]
  /\ UNCHANGED <<savedOn, savedNames, engineOn, engineNames, pushedOn, pushedNames, pushPending, app>>

\* You type (or clear) the field, or tap Use "Videos" (the default name, which may now be taken).
YouType(d) ==
  /\ app = "up" /\ sheet # "closed"
  /\ draft' = d
  /\ UNCHANGED <<savedOn, savedNames, engineOn, engineNames, pushedOn, pushedNames, pushPending, app, sheet>>

\* Rename is enabled only for a valid name; the field shows "Enter a folder name." or "Music already uses this name."
YouTapRename ==
  /\ app = "up" /\ sheet # "closed"
  /\ Valid(sheet, draft)
  /\ Save(savedOn, [savedNames EXCEPT ![sheet] = draft])
  /\ sheet' = "closed"
  /\ UNCHANGED <<engineOn, engineNames, pushedOn, pushedNames, app, draft>>

YouCancel ==
  /\ app = "up" /\ sheet # "closed"
  /\ sheet' = "closed"
  /\ UNCHANGED <<savedOn, savedNames, engineOn, engineNames, pushedOn, pushedNames, pushPending, app, draft>>

\* Settings > Backup > Restore. A backup may hold any names, even a hand-edited one with a clash or an empty name.
\* The shipped restore keeps valid names and puts back the defaults when any name is empty or clashes.
YouRestoreBackup(on, ns) ==
  /\ app = "up" /\ sheet = "closed"
  /\ LET filled == \A t \in Types : ns[t] # "empty"
         apart == \A t, u \in Types : t # u => Lower(ns[t]) # Lower(ns[u])
     IN Save(on, IF filled /\ (apart \/ DESIGN = "restoreTrustsClashes") THEN ns ELSE DefaultName)
  /\ UNCHANGED <<engineOn, engineNames, pushedOn, pushedNames, app, sheet, draft>>

\* The app pushes the saved values to Rust (toNativeConfig), which saves them.
AppPushes ==
  /\ app = "up" /\ pushPending
  /\ engineOn' = savedOn /\ engineNames' = savedNames
  /\ pushedOn' = savedOn /\ pushedNames' = savedNames
  /\ pushPending' = FALSE
  /\ UNCHANGED <<savedOn, savedNames, app, sheet, draft>>

\* Android closes the app, at any step: memory is lost (an open sheet, a push not yet made). The service may
\* restart Rust headless; with a config kept only in memory, Rust then starts from the defaults.
AndroidClosesApp ==
  /\ app = "up"
  /\ app' = "down" /\ pushPending' = FALSE /\ sheet' = "closed"
  /\ IF DESIGN = "configInMemory" THEN engineOn' = FALSE /\ engineNames' = DefaultName
     ELSE UNCHANGED <<engineOn, engineNames>>
  /\ UNCHANGED <<savedOn, savedNames, pushedOn, pushedNames, draft>>

\* You open the app again. It pushes the saved values on start, so a change saved just before Android closed
\* the app still reaches Rust. A rejected design pushes only when a setting changes.
YouOpenApp ==
  /\ app = "down"
  /\ app' = "up"
  /\ pushPending' = (DESIGN # "noPushOnStart")
  /\ UNCHANGED <<savedOn, savedNames, engineOn, engineNames, pushedOn, pushedNames, sheet, draft>>

Next ==
  \/ YouFlipSwitch
  \/ \E t \in Types : YouOpenRename(t)
  \/ \E d \in Drafts : YouType(d)
  \/ YouTapRename
  \/ YouCancel
  \/ \E on \in BOOLEAN, ns \in [Types -> Drafts] : YouRestoreBackup(on, ns)
  \/ AppPushes
  \/ AndroidClosesApp
  \/ YouOpenApp

Spec == Init /\ [][Next]_vars

\* Rules.

\* No two types share a folder, whatever the case.
NamesUnique == \A t, u \in Types : t # u => Lower(savedNames[t]) # Lower(savedNames[u])

\* No type folder has an empty name.
NamesNotEmpty == \A t \in Types : savedNames[t] # "empty"

\* Rust always holds what the app last pushed, across any restart.
EngineHoldsLastPush == engineOn = pushedOn /\ engineNames = pushedNames

\* When the app is running and has nothing left to push, Rust uses exactly what the Storage screen shows.
SettledMatches == (app = "up" /\ ~pushPending) => (engineOn = savedOn /\ engineNames = savedNames)

\* A change waiting to be pushed always can be.
EveryStateHasExit == (app = "up" /\ pushPending) => ENABLED AppPushes
=============================================================================
