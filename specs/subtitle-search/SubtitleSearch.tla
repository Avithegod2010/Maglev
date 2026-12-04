---------------------------- MODULE SubtitleSearch ----------------------------
(* The one-video subtitle sheet ("Find subtitles"): many sources are asked at
   once, their rows show as each one answers, and you pick a row and download
   it while the others are still being asked.

   One search asks every source in parallel (utils/subtitles/search.ts). Each
   source that answers adds a row for one release. Two sources can find the
   same release: the sheet shows it once, as one row that lists every source
   that has it. A late row may be ranked above the rows already shown, so the
   list can reorder under your finger. A pick goes: downloading (the network),
   saving (the native write next to the video), and then saved (the sheet
   closes with a toast), a name question (Replace, Keep both, Cancel) or an
   error with the list still there.

   The pencil turns the sheet into an edit mode: the name field, the language
   chips and one Search button where the Download bar was. The list and the
   bar are hidden while you edit and come back as they were on Cancel or
   Back. Back leaves the edit mode first and closes the sheet only from the
   list. The Download bar is on the list, greyed out until a row is chosen. When
   every source has answered, one line says so. With nothing found the sheet
   shows its own state, with no Download bar.

   Two sources, two releases, two videos and two searches are enough: the bugs
   come from a late answer, a new search or a close landing in the middle of a
   pick, or from two sources finding the same release, not from many sources. *)

EXTENDS Naturals, Sequences, FiniteSets

CONSTANTS
  Sources,      \* the sources one search asks, e.g. {"s1", "s2"}
  Releases,     \* the release names a source can answer with, e.g. {"r1", "r2"}
  Videos,       \* videos the sheet can open for, e.g. {"A", "B"}
  MaxSearches,  \* how many searches TLC lets you start (opening the sheet starts one)
  DESIGN        \* "streams" (SubtitleSearch.cfg), "today", "waitsForAll", "byIndex", "pickSurvives",
                \* "backCloses", "barAlways", "barHidden", "underField", "deadBar" or "dropsSources"

None == "none"
\* No selection, in the form the design stores it.
NoSel == IF DESIGN = "byIndex" THEN 0 ELSE None
Searches == 1..MaxSearches
\* A pick in these states is still running: the list is hidden or locked.
InFlight == {"downloading", "saving", "nameQuestion"}

VARIABLES
  sheet,        \* "open" or "closed"
  video,        \* the video the sheet is open for, None while closed
  search,       \* the number of the current search, 0 before the first
  searchVideo,  \* [Searches -> Videos \cup {None}]: the video each search was for
  src,          \* [Sources -> state] in the current search: "asking", "row" (answered with rows),
                \* "nothing" (answered empty, timed out or failed) or "stopped" (the search was cancelled)
  seen,         \* [Sources -> state]: what the sheet shows for each source (its rows, "Asked n of N")
  rel,          \* [Sources -> Releases \cup {None}]: the release each source answered with in this search
  shown,        \* the rows on screen, in order (a sequence of releases, each once)
  listed,       \* [Releases -> SUBSET Sources]: the sources a row lists ("YIFY · Subf2m")
  tapped,       \* the row you tapped last in this search, or None (what you meant to pick)
  sel,          \* the selection as the sheet stores it: a release or None; in "byIndex" a position, 0 for none
  pick,         \* "idle", "downloading", "saving", "nameQuestion" or "failed" (the list with an error line)
  pickRow,      \* the row being downloaded or saved, or None
  pickSearch,   \* the search the pick was made in
  pickVideo,    \* the video the pick was made for
  lateSaves,    \* set of <<video, search>>: saves already handed to the phone when the sheet closed;
                \* they finish on their own and mark the video's card
  saved,        \* set of <<video, search>>: subtitles written next to a video
  editing       \* TRUE while the sheet is in its edit mode (the name field and Search)

vars == <<sheet, video, search, searchVideo, src, seen, rel, shown, listed, tapped, sel, pick, pickRow, pickSearch, pickVideo, lateSaves, saved, editing>>

SourceStates == {"asking", "row", "nothing", "stopped"}
Range(q) == {q[i] : i \in 1..Len(q)}
IndexOf(q, r) == CHOOSE i \in 1..Len(q) : q[i] = r

TypeOK ==
  /\ sheet \in {"open", "closed"}
  /\ video \in Videos \cup {None}
  /\ search \in 0..MaxSearches
  /\ searchVideo \in [Searches -> Videos \cup {None}]
  /\ src \in [Sources -> SourceStates]
  /\ seen \in [Sources -> SourceStates]
  /\ rel \in [Sources -> Releases \cup {None}]
  /\ shown \in Seq(Releases)
  /\ listed \in [Releases -> SUBSET Sources]
  /\ tapped \in Releases \cup {None}
  /\ IF DESIGN = "byIndex" THEN sel \in 0..Cardinality(Releases) ELSE sel \in Releases \cup {None}
  /\ pick \in {"idle", "failed"} \cup InFlight
  /\ pickRow \in Releases \cup {None}
  /\ pickSearch \in 0..MaxSearches
  /\ pickVideo \in Videos \cup {None}
  /\ lateSaves \subseteq (Videos \X Searches)
  /\ saved \subseteq (Videos \X Searches)
  /\ editing \in BOOLEAN

\* The row the sheet would download now. "byIndex" keeps a position, so the row
\* at that position may have changed since you tapped.
SelRow == IF DESIGN = "byIndex"
            THEN IF sel \in 1..Len(shown) THEN shown[sel] ELSE None
            ELSE sel

\* No pick is running: the list is on screen and answers to taps.
Free == sheet = "open" /\ pick \in {"idle", "failed"}

\* When a tap on a row is accepted. "waitsForAll" is the behaviour the bug
\* report describes: rows show, but taps count only once every source is done.
\* The rows are on screen: no pick runs and the sheet is not in its edit mode. "underField" is the 1.1.3 sheet,
\* where the list stayed under the open name field.
RowsOnScreen == Free /\ (~editing \/ DESIGN = "underField")

TapAllowed == RowsOnScreen /\ (DESIGN = "waitsForAll" => \A s \in Sources : seen[s] # "asking")

\* Whether the sheet takes in a source's answer now. Today's sheet drops answers
\* that land while a pick is running (sheetMachine.ts ignored SEARCH_UPDATE
\* outside searching and results), and the search sends each answer once.
Listening == sheet = "open" /\ (DESIGN = "today" => pick \in {"idle", "failed"})

\* The asking sources of the current search are cancelled.
StopAsking == [s \in Sources |-> IF src[s] = "asking" THEN "stopped" ELSE src[s]]

\* Every source the sheet has heard from has answered ("searchDone" in the code).
SheetDone == \A s \in Sources : seen[s] # "asking"

\* "No subtitles found", with its own actions (Edit name, Other language, Turn on more sources).
NothingFound == Free /\ ~editing /\ SheetDone /\ Len(shown) = 0

\* The end line under the rows: "N sources · k found · m didn't answer".
EndLine == Free /\ ~editing /\ SheetDone /\ Len(shown) > 0

\* What the sheet draws, from what it knows (seen), not from the sources themselves.
\* The Download bar can be tapped. "barAlways" is a rejected design: it can be tapped with no row chosen.
DownloadBar == IF DESIGN = "barAlways" THEN Free ELSE RowsOnScreen /\ SelRow # None

\* The list with its bar: no pick runs, the edit mode is off, and there is something to list or still to wait for.
ListShows == Free /\ ~editing /\ ~NothingFound

\* The Download bar is drawn: on the list, greyed out and saying why until a row is chosen.
\* "barHidden" is the 1.1.2 to 1.1.3 sheet: the bar is only drawn once a row is chosen.
\* "deadBar" is the 1.1.3 sheet's nothing-found state, with a greyed "No subtitles found" bar.
\* "underField" kept the bar under the open name field.
BarShown ==
  CASE DESIGN = "barHidden" -> DownloadBar
    [] DESIGN = "deadBar" -> Free /\ ~editing
    [] DESIGN = "underField" -> Free
    [] OTHER -> ListShows

\* The edit mode's one primary action, in the Download bar's slot.
SearchShown == Free /\ editing

\* A fresh search: every source asked, nothing on screen, nothing chosen.
FreshSearch(v) ==
  /\ search' = search + 1
  /\ searchVideo' = [searchVideo EXCEPT ![search + 1] = v]
  /\ src' = [s \in Sources |-> "asking"]
  /\ seen' = [s \in Sources |-> "asking"]
  /\ rel' = [s \in Sources |-> None]
  /\ shown' = <<>>
  /\ listed' = [r \in Releases |-> {}]
  /\ tapped' = None
  /\ sel' = NoSel

Init ==
  /\ sheet = "closed"
  /\ video = None
  /\ search = 0
  /\ searchVideo = [n \in Searches |-> None]
  /\ src = [s \in Sources |-> "stopped"]
  /\ seen = [s \in Sources |-> "stopped"]
  /\ rel = [s \in Sources |-> None]
  /\ shown = <<>>
  /\ listed = [r \in Releases |-> {}]
  /\ tapped = None
  /\ sel = NoSel
  /\ pick = "idle"
  /\ pickRow = None
  /\ pickSearch = 0
  /\ pickVideo = None
  /\ lateSaves = {}
  /\ saved = {}
  /\ editing = FALSE

\* You open Find subtitles for a video. The sheet searches at once. The
\* Subtitles row's Edit name opens it with the name field already open (edit).
\* "pickSurvives" keeps a pick that was running when the sheet last closed.
YouOpen(v, edit) ==
  /\ sheet = "closed"
  /\ search < MaxSearches
  /\ sheet' = "open"
  /\ video' = v
  /\ editing' = edit
  /\ FreshSearch(v)
  /\ IF DESIGN = "pickSurvives"
       THEN UNCHANGED <<pick, pickRow, pickSearch, pickVideo>>
       ELSE /\ pick' = "idle" /\ pickRow' = None
            /\ UNCHANGED <<pickSearch, pickVideo>>
  /\ UNCHANGED <<lateSaves, saved>>

\* A source answers. With rows, it names a release. A release already on screen gets this source added to its
\* row; a new one goes above the rows shown (it ranks higher) or below them; TLC tries both. Answers of a closed
\* sheet's search go nowhere. "dropsSources" merges a duplicate by keeping only the first source that had it.
SourceAnswers(s, hasRow, r, above) ==
  /\ src[s] = "asking"
  \* An empty answer has no release: try it once, not once per release.
  /\ hasRow \/ r = CHOOSE x \in Releases : TRUE
  /\ src' = [src EXCEPT ![s] = IF hasRow THEN "row" ELSE "nothing"]
  /\ rel' = IF hasRow THEN [rel EXCEPT ![s] = r] ELSE rel
  /\ IF Listening
       THEN /\ seen' = src'
            /\ IF ~hasRow
                 THEN UNCHANGED <<shown, listed>>
                 ELSE IF r \in Range(shown)
                   THEN /\ shown' = shown
                        /\ listed' = IF DESIGN = "dropsSources" THEN listed ELSE [listed EXCEPT ![r] = @ \cup {s}]
                   ELSE /\ shown' = IF above THEN <<r>> \o shown ELSE Append(shown, r)
                        /\ listed' = [listed EXCEPT ![r] = {s}]
       ELSE UNCHANGED <<seen, shown, listed>>
  \* "byIndex" keeps the position, so nothing else moves; by name, nothing moves either.
  /\ UNCHANGED <<sheet, video, search, searchVideo, tapped, sel, pick, pickRow, pickSearch, pickVideo, lateSaves, saved, editing>>

\* You tap a row on screen. A tap after a failed pick clears its error line.
\* The edit mode hides the list, so no row can be tapped while you edit.
YouTapRow(r) ==
  /\ TapAllowed
  /\ r \in Range(shown)
  /\ tapped' = r
  /\ sel' = IF DESIGN = "byIndex" THEN IndexOf(shown, r) ELSE r
  /\ pick' = "idle"
  /\ UNCHANGED <<sheet, video, search, searchVideo, src, seen, rel, shown, listed, pickRow, pickSearch, pickVideo, lateSaves, saved, editing>>

\* You tap the Download bar. The pick belongs to this search and this video.
\* The search goes on: the sources still asking keep answering. The bar is
\* hidden in the edit mode, so a pick always starts from the list.
\* The pick downloads from the row's best source; trying its next source when
\* that fails is inside the pick, so the model has it as one download.
YouTapDownload ==
  /\ DownloadBar
  /\ SelRow # None
  /\ editing' = FALSE
  /\ pick' = "downloading"
  /\ pickRow' = SelRow
  /\ pickSearch' = search
  /\ pickVideo' = video
  /\ UNCHANGED <<sheet, video, search, searchVideo, src, seen, rel, shown, listed, tapped, sel, lateSaves, saved>>

\* The source sends the file, or fails (an expired link, a timeout, a bot check).
DownloadEnds(ok) ==
  /\ pick = "downloading"
  /\ pick' = IF ok THEN "saving" ELSE "failed"
  /\ pickRow' = IF ok THEN pickRow ELSE None
  /\ UNCHANGED <<sheet, video, search, searchVideo, src, seen, rel, shown, listed, tapped, sel, pickSearch, pickVideo, lateSaves, saved, editing>>

\* The phone writes the subtitle next to the video: saved, the name is taken, or
\* the write fails. A save closes the sheet with a toast. The shipped sheet then
\* cancels the sources still asking; today's sheet left them running.
\* "pickSurvives" writes for whatever video the sheet shows now.
SaveEnds(result) ==
  /\ pick = "saving"
  /\ CASE result = "saved" ->
            /\ saved' = saved \cup {<<IF DESIGN = "pickSurvives" /\ video # None THEN video ELSE pickVideo, pickSearch>>}
            /\ sheet' = "closed"
            /\ video' = None
            /\ src' = IF DESIGN = "today" THEN src ELSE StopAsking
            /\ pick' = "idle"
            /\ pickRow' = None
            /\ editing' = FALSE
       [] result = "taken" ->
            /\ pick' = "nameQuestion"
            /\ UNCHANGED <<saved, sheet, video, src, pickRow, editing>>
       [] OTHER ->
            /\ pick' = "failed"
            /\ pickRow' = None
            /\ UNCHANGED <<saved, sheet, video, src, editing>>
  /\ UNCHANGED <<search, searchVideo, seen, rel, shown, listed, tapped, sel, pickSearch, pickVideo, lateSaves>>

\* The name is taken: Replace or Keep both writes again; Cancel goes back to the list.
YouAnswerNameQuestion(write) ==
  /\ pick = "nameQuestion"
  /\ pick' = IF write THEN "saving" ELSE "idle"
  /\ pickRow' = IF write THEN pickRow ELSE None
  /\ UNCHANGED <<sheet, video, search, searchVideo, src, seen, rel, shown, listed, tapped, sel, pickSearch, pickVideo, lateSaves, saved, editing>>

\* You open the edit mode: the pencil, or Edit name in the nothing-found state.
\* Allowed whenever no pick runs. The list and the chosen row are kept, only
\* hidden; only a new search drops them.
YouOpenField ==
  /\ Free
  /\ ~editing
  /\ editing' = TRUE
  /\ UNCHANGED <<sheet, video, search, searchVideo, src, seen, rel, shown, listed, tapped, sel, pick, pickRow, pickSearch, pickVideo, lateSaves, saved>>

\* You start a new search: Search (or the keyboard's search key), Use the file name instead, Retry, or coming back
\* from Settings with other sources on. The old search is cancelled. The
\* shipped sheet allows it only while no pick runs (the pencil and the tabs are
\* off during a pick). "pickSurvives" allows it any time and keeps the pick.
\* The edit mode closes.
YouSearchAgain ==
  /\ sheet = "open"
  /\ search < MaxSearches
  /\ DESIGN = "pickSurvives" \/ Free
  /\ FreshSearch(video)
  /\ editing' = FALSE
  /\ IF DESIGN = "pickSurvives"
       THEN UNCHANGED <<pick, pickRow>>
       ELSE pick' = "idle" /\ pickRow' = None
  /\ UNCHANGED <<sheet, video, pickSearch, pickVideo, lateSaves, saved>>

\* You close the sheet: the X, a swipe down, a tap outside, Not now, or Back
\* from the list (YouBack).
\* The search is cancelled. A download still on the network is dropped; a save
\* already handed to the phone can't be stopped, so it finishes for its own
\* video. "pickSurvives" keeps the pick as it is.
YouClose ==
  /\ sheet = "open"
  /\ sheet' = "closed"
  /\ video' = None
  /\ src' = StopAsking
  /\ IF DESIGN = "pickSurvives"
       THEN UNCHANGED <<pick, pickRow, lateSaves>>
       ELSE /\ lateSaves' = IF pick = "saving" THEN lateSaves \cup {<<pickVideo, pickSearch>>} ELSE lateSaves
            /\ pick' = "idle"
            /\ pickRow' = None
  /\ editing' = FALSE
  /\ UNCHANGED <<search, searchVideo, seen, rel, shown, listed, tapped, sel, pickSearch, pickVideo, saved>>

\* You press Back (the phone's, or the gesture), or Cancel in the edit mode. In
\* the edit mode it leaves it and the list is back as it was: the search keeps
\* running and the chosen row stays. From the list it closes the sheet.
\* "backCloses" is the 1.1.2 sheet: nothing leaves the field but a search, so
\* Back closes the whole sheet.
YouBack ==
  IF editing /\ DESIGN # "backCloses"
    THEN /\ editing' = FALSE
         /\ UNCHANGED <<sheet, video, search, searchVideo, src, seen, rel, shown, listed, tapped, sel, pick, pickRow, pickSearch, pickVideo, lateSaves, saved>>
    ELSE YouClose

\* A save that outlived its sheet ends: written, or not.
LateSaveEnds(x, ok) ==
  /\ x \in lateSaves
  /\ lateSaves' = lateSaves \ {x}
  /\ saved' = IF ok THEN saved \cup {x} ELSE saved
  /\ UNCHANGED <<sheet, video, search, searchVideo, src, seen, rel, shown, listed, tapped, sel, pick, pickRow, pickSearch, pickVideo, editing>>

\* Nothing more is allowed to happen (every search used up).
Done ==
  /\ sheet = "closed"
  /\ search = MaxSearches
  /\ UNCHANGED vars

Next ==
  \/ \E v \in Videos, edit \in BOOLEAN : YouOpen(v, edit)
  \/ \E s \in Sources, hasRow \in BOOLEAN, r \in Releases, above \in BOOLEAN : SourceAnswers(s, hasRow, r, above)
  \/ \E r \in Releases : YouTapRow(r)
  \/ YouTapDownload
  \/ \E ok \in BOOLEAN : DownloadEnds(ok)
  \/ \E result \in {"saved", "taken", "failed"} : SaveEnds(result)
  \/ \E write \in BOOLEAN : YouAnswerNameQuestion(write)
  \/ YouOpenField
  \/ YouSearchAgain
  \/ YouClose
  \/ YouBack
  \/ \E x \in lateSaves, ok \in BOOLEAN : LateSaveEnds(x, ok)
  \/ Done

Spec == Init /\ [][Next]_vars

\* Rules: each one is an invariant, true in every state TLC can reach.

\* Any row on screen can be tapped whenever no pick is running, whatever the other sources are doing.
PickableWhenShown == (RowsOnScreen /\ Len(shown) > 0) => TapAllowed

\* Once no pick is running, the sheet knows what every source has said: no answer that came in is
\* missing from the list, a source that finished never still counts as being asked, and every source
\* that found a release is listed on that release's row, even when another source found it first.
NothingFoundIsLost ==
  Free =>
    /\ seen = src
    /\ \A s \in Sources : src[s] = "row" => (rel[s] \in Range(shown) /\ s \in listed[rel[s]])

\* A row you tapped stays on screen and stays the one chosen, however the list reorders as sources answer.
ResultsNeverDisappear == (sheet = "open" /\ tapped # None) => (tapped \in Range(shown) /\ SelRow = tapped)

\* The row being downloaded is the row you tapped.
PickIsWhatYouTapped == (sheet = "open" /\ pick \in InFlight /\ pickSearch = search) => pickRow = tapped

\* A running pick always belongs to the search and the video on screen: a new search or a reopened
\* sheet never inherits one.
NoStalePick == (sheet = "open" /\ pick \in InFlight) => (pickSearch = search /\ pickVideo = video)

\* Every subtitle is written next to the video its search was for.
SavedToItsVideo == \A x \in saved : searchVideo[x[2]] = x[1]

\* One pick at a time: while a pick runs, no row can be tapped and no second download starts, and
\* one search saves at most one subtitle (a second copy only through Keep both, which rewrites the same pick).
OnePickAtATime ==
  /\ pick \in InFlight => ~TapAllowed
  /\ \A n \in Searches : Cardinality({x \in saved : x[2] = n}) <= 1

\* A pick never stops the search: the sources still being asked go on answering.
SearchGoesOnDuringPick == (sheet = "open" /\ pick \in InFlight) => \A s \in Sources : src[s] # "stopped"

\* A closed sheet asks no source, so it costs no data and no late answer can reach the next sheet.
QuietAfterClose == sheet = "closed" => \A s \in Sources : src[s] # "asking"

\* Whenever no pick runs, the edit mode is on or can be turned on (the pencil, or Edit name when
\* nothing was found), and turning it on leads to the field.
EditableWhenListShows == Free => (editing \/ ENABLED (YouOpenField /\ editing'))

\* From the edit mode, Back (or Cancel) gives the list back. It never closes the sheet. Checked on every step.
BackLeavesEditFirst == [][(YouBack /\ editing) => (sheet' = "open" /\ ~editing')]_vars

\* The Download bar can be tapped only while a row on screen is chosen and no pick runs.
DownloadOnlyWhenChosen == DownloadBar => (Free /\ SelRow \in Range(shown))

\* Whenever the list shows, the Download bar is on screen, so the bottom of the sheet is never blank.
BarAlwaysOnList == ListShows => BarShown

\* The edit mode owns the sheet: one Search button in the bar's slot, no Download bar and no row to tap.
EditOwnsSheet == (Free /\ editing) => (SearchShown /\ ~BarShown /\ ~TapAllowed)

\* With nothing found there is nothing to download, so no greyed-out bar sits under the actions.
NoDeadBar == NothingFound => ~BarShown

\* Once every source has answered, no pick runs and the edit mode is off, the sheet says so: the
\* end line under the rows, or the nothing-found state.
EndIsSaid ==
  (Free /\ ~editing /\ \A s \in Sources : src[s] # "asking")
    => (NothingFound \/ EndLine)
=============================================================================
