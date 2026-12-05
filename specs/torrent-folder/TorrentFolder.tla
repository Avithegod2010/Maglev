---------------------------- MODULE TorrentFolder ----------------------------
(* Where a torrent's files go, and what happens when that folder can't be used
   as it is. A torrent downloads into Download/Maglev/<name> ("A" below). Two
   things can stand in the way:

   - "gone": files Maglev had verified pieces of were deleted outside Maglev
     (a file manager, the trash), maybe while Maglev was closed.
   - "foreign": the folder already holds this torrent's files, left by an
     earlier install of Maglev. Android 11+ shows them but won't let this
     install open them for writing, and granting the folder in Android's
     folder picker doesn't change that for a file path.
   - "longer": the folder holds a file with the same name as one of the
     torrent's files, bigger than the torrent says. Adding the torrent would
     cut it to the torrent's length before any piece is checked, so whatever
     was at its end would be lost. It is most likely another file entirely.

   Maglev checks the folder when a torrent is added (by you, or in the
   background by a watch, a feed or a magnet's metadata arriving), when you
   resume it, when Maglev starts (before any file is opened), and on the
   periodic file scan. A problem puts the torrent in "Needs your choice":
   stopped, with nothing moved, created or deleted, until you pick Use same
   folder (deleted files only), Pick a folder or Cancel.

   One torrent is enough: each torrent's folder is checked on its own. *)

CONSTANTS
  DESIGN      \* "choice" (TorrentFolder.cfg), "numbers" (Numbers.cfg, today), "recreate"
              \* (Recreate.cfg, today), "noGrant" (NoGrant.cfg), "modalAlways" (ModalAlways.cfg),
              \* "cancelHides" (CancelHides.cfg) or "cutLonger" (CutLonger.cfg, before the length check)

VARIABLES
  app,        \* Maglev's process: "front" (on screen), "back" (running, no screen: the service) or "closed"
  st,         \* the torrent: "none" (not added), "running", "paused" (by you), "choice" (Needs your choice)
              \* or "permError" (stopped on a permission error); saved on disk, so it survives Maglev closing
  cause,      \* why it needs your choice: "none", "gone", "foreign" or "longer"; saved on disk
  folder,     \* where it downloads: "none" before it is added, "A" (Download/Maglev/<name>), "A1" (a
              \* numbered "<name> (1)" next to it) or "B" (another folder); saved on disk
  disk,       \* [folder -> what is on disk there]: "none" (no files of this torrent), "ours" (files this
              \* install wrote, with verified pieces), "missing" (some of those files were deleted outside
              \* Maglev), "foreign" (this torrent's files from an earlier install, which may hold valid pieces)
              \* or "longer" (a file of the same name, bigger than the torrent's file)
  progress,   \* what the row shows: "zero" or "some" verified pieces
  grants,     \* folders Android's folder picker granted to Maglev; Android keeps the grants
  modal,      \* TRUE while the Needs your choice dialog is on screen; gone when the screen goes
  origin,     \* who started the check that is showing: "user" (you added, resumed, picked or tapped the
              \* row) or "background" (a watch, a feed, a magnet's metadata, the scan, Maglev starting)
  picker,     \* Android's folder picker over Maglev: "none" or "any" (opened by Pick a folder at the
              \* torrent's folder; you may walk anywhere)
  picked,     \* the last folder you chose in the picker, or "none"
  rowButton,  \* TRUE while the row shows its Needs your choice button
  snap,       \* <<folder, progress, disk>> when the torrent last entered Needs your choice
  touched,    \* TRUE once Maglev wrote to, or deleted, an earlier install's files without a grant
  silentDrop  \* TRUE once progress went back to zero, or files were made again, without you choosing it

vars == <<app, st, cause, folder, disk, progress, grants, modal, origin, picker, picked, rowButton, snap,
          touched, silentDrop>>

Folders == {"A", "A1", "B"}
DiskStates == {"none", "ours", "missing", "foreign", "longer"}

TypeOK ==
  /\ app \in {"front", "back", "closed"}
  /\ st \in {"none", "running", "paused", "choice", "permError"}
  /\ cause \in {"none", "gone", "foreign", "longer"}
  /\ folder \in {"none"} \cup Folders
  /\ disk \in [Folders -> DiskStates]
  /\ progress \in {"zero", "some"}
  /\ grants \subseteq Folders
  /\ modal \in BOOLEAN
  /\ origin \in {"user", "background"}
  /\ picker \in {"none", "any"}
  /\ picked \in {"none", "A", "B"}
  /\ rowButton \in BOOLEAN
  /\ touched \in BOOLEAN
  /\ silentDrop \in BOOLEAN

\* Before the torrent is added, Download/Maglev/<name> and the other folder may each hold this
\* torrent's files from an earlier install, or a bigger file of the same name. TLC tries every mix.
Init ==
  /\ app = "front"
  /\ st = "none"
  /\ cause = "none"
  /\ folder = "none"
  /\ \E a, b \in {"none", "foreign", "longer"} : disk = [f \in Folders |-> CASE f = "A" -> a [] f = "B" -> b [] OTHER -> "none"]
  /\ progress = "zero"
  /\ grants = {}
  /\ modal = FALSE
  /\ origin = "user"
  /\ picker = "none"
  /\ picked = "none"
  /\ rowButton = FALSE
  /\ snap = <<"none", "zero", disk>>
  /\ touched = FALSE
  /\ silentDrop = FALSE

\* What a check of folder f finds, with grants g. A bigger file of the same name holds the torrent
\* whatever the grants: a grant lets Maglev write it, which is exactly what would cut it.
Problem(f, g) ==
  CASE disk[f] = "missing"                                -> "gone"
    [] disk[f] = "foreign" /\ f \notin g                  -> "foreign"
    [] disk[f] = "longer" /\ DESIGN # "cutLonger"         -> "longer"
    [] OTHER                                              -> "none"

\* A recheck counts the valid pieces already in the folder, ours or an earlier install's.
Rechecked(f) == IF disk[f] \in {"ours", "foreign"} THEN "some" ELSE "zero"

\* The dialog opens only on screen, and only for something you did. The rejected design opens it for
\* background checks too.
ShowsModal(who) == app = "front" /\ (who = "user" \/ DESIGN = "modalAlways")

\* Point the torrent at folder f (with grants g), check it, then run after a recheck or stop in
\* Needs your choice with nothing touched.
CheckAndGo(f, who, g) ==
  /\ folder' = f
  /\ grants' = g
  /\ IF Problem(f, g) = "none"
       THEN /\ st' = "running"
            /\ cause' = "none"
            /\ progress' = Rechecked(f)
            /\ modal' = FALSE
            /\ rowButton' = FALSE
            /\ UNCHANGED <<origin, snap>>
       ELSE /\ st' = "choice"
            /\ cause' = Problem(f, g)
            /\ modal' = ShowsModal(who)
            /\ origin' = who
            /\ rowButton' = TRUE
            /\ snap' = <<f, progress, disk>>
            /\ UNCHANGED progress

\* You add the torrent, or a watch, a feed or a magnet's metadata adds it in the background.
\* Today Maglev moves a torrent whose files belong to an earlier install into "<name> (1)".
Add(who) ==
  /\ st = "none"
  /\ IF who = "user" THEN app = "front" ELSE app \in {"front", "back"}
  /\ IF DESIGN = "numbers" /\ disk["A"] = "foreign"
       THEN CheckAndGo("A1", who, grants)
       ELSE CheckAndGo("A", who, grants)
  /\ UNCHANGED <<app, disk, picker, picked, touched, silentDrop>>

\* Pieces arrive and are written. Writing to an earlier install's files without a grant is refused
\* by Android, and the torrent stops on a permission error.
PiecesArrive ==
  /\ st = "running"
  /\ app # "closed"
  /\ disk[folder] # "missing"
  /\ IF disk[folder] = "foreign" /\ folder \notin grants
       THEN /\ st' = "permError"
            /\ touched' = TRUE
            /\ UNCHANGED <<disk, progress>>
       ELSE /\ disk' = IF disk[folder] = "none" THEN [disk EXCEPT ![folder] = "ours"] ELSE disk
            /\ progress' = "some"
            /\ UNCHANGED <<st, touched>>
  /\ UNCHANGED <<app, cause, folder, grants, modal, origin, picker, picked, rowButton, snap, silentDrop>>

YouPause ==
  /\ st = "running"
  /\ app = "front"
  /\ st' = "paused"
  /\ UNCHANGED <<app, cause, folder, disk, progress, grants, modal, origin, picker, picked, rowButton, snap,
                 touched, silentDrop>>

\* Pause all, from the app or the notification, also reaches a torrent in Needs your choice. It keeps
\* the choice's own hold, so Pick a folder still starts it; marking it paused by you would leave it
\* stopped after you chose a folder.
YouPauseAll ==
  /\ app # "closed"
  /\ st \in {"running", "choice"}
  /\ st' = IF st = "running" THEN "paused" ELSE st
  /\ UNCHANGED <<app, cause, folder, disk, progress, grants, modal, origin, picker, picked, rowButton, snap,
                 touched, silentDrop>>

\* Resume checks the folder first.
YouResume ==
  /\ st = "paused"
  /\ app = "front"
  /\ CheckAndGo(folder, "user", grants)
  /\ UNCHANGED <<app, disk, picker, picked, touched, silentDrop>>

\* A file manager or the trash deletes files Maglev wrote, whether Maglev is open or not.
FilesDeletedOutside ==
  /\ st \in {"running", "paused"}
  /\ disk[folder] = "ours"
  /\ disk' = [disk EXCEPT ![folder] = "missing"]
  /\ UNCHANGED <<app, st, cause, folder, progress, grants, modal, origin, picker, picked, rowButton, snap,
                 touched, silentDrop>>

\* The file scan (every ~30 passes and when Maglev comes to the front) finds the deleted files.
ScanFindsMissing ==
  /\ app # "closed"
  /\ st \in {"running", "paused"}
  /\ disk[folder] = "missing"
  /\ CheckAndGo(folder, "background", grants)
  /\ UNCHANGED <<app, disk, picker, picked, touched, silentDrop>>

\* Maglev starts: you open it, or Android restarts the service without a screen. Torrents are restored
\* and their folders checked before any file is opened. Maglev 1.1 opens every file of a running
\* torrent, which makes the deleted ones again, empty, and the torrent starts over from zero.
MaglevStarts ==
  /\ app = "closed"
  /\ \E where \in {"front", "back"} :
       /\ app' = where
       /\ IF st \in {"running", "paused"} /\ disk[folder] = "missing"
            THEN IF DESIGN = "recreate" /\ st = "running"
                   THEN /\ disk' = [disk EXCEPT ![folder] = "none"]
                        /\ progress' = "zero"
                        /\ silentDrop' = (silentDrop \/ progress = "some")
                        /\ UNCHANGED <<st, cause, folder, grants, modal, origin, rowButton, snap>>
                   ELSE /\ st' = "choice"
                        /\ cause' = "gone"
                        /\ modal' = (where = "front" /\ DESIGN = "modalAlways")
                        /\ origin' = "background"
                        /\ rowButton' = TRUE
                        /\ snap' = <<folder, progress, disk>>
                        /\ UNCHANGED <<disk, progress, folder, grants, silentDrop>>
            ELSE UNCHANGED <<st, cause, folder, disk, progress, grants, modal, origin, rowButton, snap,
                             silentDrop>>
  /\ UNCHANGED <<picker, picked, touched>>

YouGoHome ==
  /\ app = "front"
  /\ picker = "none"
  /\ app' = "back"
  /\ modal' = FALSE
  /\ UNCHANGED <<st, cause, folder, disk, progress, grants, origin, picker, picked, rowButton, snap,
                 touched, silentDrop>>

YouOpenMaglev ==
  /\ app = "back"
  /\ app' = "front"
  /\ UNCHANGED <<st, cause, folder, disk, progress, grants, modal, origin, picker, picked, rowButton, snap,
                 touched, silentDrop>>

\* Android closes Maglev in the background, also while its folder picker is on top.
AndroidClosesMaglev ==
  /\ app = "back" \/ picker # "none"
  /\ app' = "closed"
  /\ modal' = FALSE
  /\ picker' = "none"
  /\ UNCHANGED <<st, cause, folder, disk, progress, grants, origin, picked, rowButton, snap, touched,
                 silentDrop>>

\* You tap the row's Needs your choice button.
YouTapRow ==
  /\ st = "choice"
  /\ app = "front"
  /\ ~modal
  /\ picker = "none"
  /\ rowButton
  /\ modal' = TRUE
  /\ origin' = "user"
  /\ UNCHANGED <<app, st, cause, folder, disk, progress, grants, picker, picked, rowButton, snap, touched,
                 silentDrop>>

\* Use same folder, offered for deleted files only: their missing parts download again in the same
\* folder; files still there keep their pieces. For an earlier install's files the dialog has no Use
\* same folder, because Android refuses this install's writes to them. The rejected design offers it
\* anyway and writes straight away.
YouUseSameFolder ==
  /\ modal
  /\ st = "choice"
  /\ cause = "gone" \/ DESIGN = "noGrant"
  /\ st' = "running"
  /\ cause' = "none"
  /\ modal' = FALSE
  /\ rowButton' = FALSE
  /\ IF cause = "gone"
       THEN /\ disk' = [disk EXCEPT ![folder] = "none"]
            /\ progress' = "zero"
       ELSE UNCHANGED <<disk, progress>>
  /\ UNCHANGED <<app, folder, grants, origin, picker, picked, snap, touched, silentDrop>>

\* Pick a folder: Android's folder picker, opened at the torrent's folder; you may walk anywhere.
YouPickFolder ==
  /\ modal
  /\ st = "choice"
  /\ picker' = "any"
  /\ modal' = FALSE
  /\ UNCHANGED <<app, st, cause, folder, disk, progress, grants, origin, picked, rowButton, snap, touched,
                 silentDrop>>

\* You choose a folder in the picker and allow access, and Maglev checks the folder you chose. One
\* that holds an earlier install's files, or a bigger file of the same name, is refused, grant or not,
\* and the dialog comes back with nothing changed. Otherwise the torrent switches to it and is rechecked.
PickerGrants(f) ==
  /\ picker # "none"
  /\ app = "front"
  /\ picker' = "none"
  /\ IF disk[f] = "foreign" \/ (disk[f] = "longer" /\ DESIGN # "cutLonger")
       THEN /\ modal' = TRUE
            /\ origin' = "user"
            /\ UNCHANGED <<st, cause, folder, progress, grants, rowButton, snap, picked>>
       ELSE /\ picked' = f
            /\ CheckAndGo(f, "user", grants \cup {f})
  /\ UNCHANGED <<app, disk, touched, silentDrop>>

\* You back out of the picker: back to the dialog, nothing changed.
PickerBack ==
  /\ picker # "none"
  /\ app = "front"
  /\ picker' = "none"
  /\ modal' = TRUE
  /\ UNCHANGED <<app, st, cause, folder, disk, progress, grants, origin, picked, rowButton, snap, touched,
                 silentDrop>>

\* Cancel closes the dialog. The torrent stays stopped in Needs your choice. The rejected design
\* also drops the row's button.
YouCancel ==
  /\ modal
  /\ st = "choice"
  /\ modal' = FALSE
  /\ rowButton' = (DESIGN # "cancelHides")
  /\ UNCHANGED <<app, st, cause, folder, disk, progress, grants, origin, picker, picked, snap, touched,
                 silentDrop>>

Next ==
  \/ \E who \in {"user", "background"} : Add(who)
  \/ PiecesArrive
  \/ YouPause
  \/ YouPauseAll
  \/ YouResume
  \/ FilesDeletedOutside
  \/ ScanFindsMissing
  \/ MaglevStarts
  \/ YouGoHome
  \/ YouOpenMaglev
  \/ AndroidClosesMaglev
  \/ YouTapRow
  \/ YouUseSameFolder
  \/ YouPickFolder
  \/ \E f \in {"A", "B"} : PickerGrants(f)
  \/ PickerBack
  \/ YouCancel

Spec == Init /\ [][Next]_vars

\* Rules: each one is an invariant, true in every state TLC can reach.

\* The folder never changes without your choice: it is Download/Maglev/<name> or the folder you picked.
NoSilentSwitch == folder \in {"none", "A", picked}

\* An earlier install's files are never written or deleted without your grant.
NoTouchForeign == ~touched

\* A torrent never runs from zero in a folder that holds valid pieces: a choice that keeps a folder
\* rechecks it first.
KeepVerified == (st = "running" /\ disk[folder] \in {"ours", "foreign"}) => progress = "some"

\* While a torrent needs your choice, and after Cancel, its folder, its files and its progress stay as
\* they were when it stopped.
CancelIsNoop == st = "choice" => <<folder, progress, disk>> = snap

\* With Maglev on screen and no dialog or picker open, a torrent that needs your choice has a button
\* on its row to reopen the choice.
NeverStuck == (st = "choice" /\ app = "front" /\ ~modal /\ picker = "none") => rowButton

\* The dialog only opens on screen, for something you did.
NoModalUninvited == modal => (origin = "user" /\ app = "front")

\* Progress never drops to zero, and deleted files are never made again, without your choice; also
\* when Maglev starts after it was closed.
NoSilentRecreate == ~silentDrop

\* A button in the choice never leads to a permission error.
ChoicesWork == st # "permError"

\* A torrent is never in the session at a folder with a bigger file of the same name: adding it there
\* cuts that file to the torrent's length before any piece is checked.
NeverCutLonger == st \in {"running", "paused", "permError"} => disk[folder] # "longer"

\* The row says why whenever, and only when, the torrent needs your choice.
CauseShown == (st = "choice") <=> (cause # "none")
=============================================================================
