---------------------------- MODULE ContinueFiles ----------------------------
(* Continue a torrent from files already in its folder.

   Some of the torrent's files may already sit in its folder. Maglev's own files
   can be read and written by path, so librqbit's check reads them. Files another
   app (or an earlier install) wrote can't be opened by path at all, so after you
   allow the folder in Android's picker, Maglev reads each one through the
   document provider, hashes it while it copies it to a temporary file of its own,
   and swaps the copy in: delete the other app's file through the provider, then
   rename the copy to the real name. Only files most of whose checked pieces
   match are swapped (a piece of only zeros doesn't count); any other file stays
   as it is. A file that doesn't match is never overwritten or deleted until you
   answer.

   Android can close Maglev at any step. What is on disk and the small swap
   record (journal) survive; the dialog, the picker and the check's results don't.
   Another app can change one of its files while the check runs.

   One torrent, a few files. Each path holds nothing, a file of Maglev's, or a
   file of another app's, and its bytes are "match" (every piece checks),
   "partial" (most checked pieces do, not all), "mismatch" (too few or none do,
   and somebody's data is there) or "blank" (none do, and every byte is zero: what a torrent leaves when
   it made the file and never wrote to it, so writing over it loses nothing). *)

EXTENDS Naturals, FiniteSets

CONSTANTS
  Files,   \* the torrent's files, e.g. {"f1", "f2"}
  DESIGN   \* "takeover" (approved), "noRestat", "noJournal", "silentOverwrite", "pathAfterGrant", "copyOverGone",
           \* "dropUnmounted"

Data == {"match", "partial", "mismatch", "blank"}
Owners == {"none", "own", "foreign"}

VARIABLES
  app,       \* "on" or "closed" (Android closed Maglev)
  phase,     \* "held", "dialog", "picker", "checking", "ask", "running", "newFolder"
  grant,     \* Maglev holds a tree grant for the folder (saved by Android)
  owner,     \* owner[f]: who owns the file at f's path (disk)
  data,      \* data[f]: what the bytes at f's path are (disk; meaningless when owner is "none")
  temp,      \* temp[f]: Maglev's temporary copy: "none", "copying" (cut short) or "copied" (complete)
  tdata,     \* tdata[f]: what a complete temporary copy holds
  journal,   \* journal[f]: the saved swap record: "none", "copying", "copied", "gone" (original deleted)
  snap,      \* snap[f]: size and date of the original when its copy started (saved with the journal)
  verdict,   \* verdict[f]: the check's result, in memory: "unknown" or a Data value
  skip,      \* files you chose to leave out (saved)
  replace,   \* files you chose to replace (saved)
  changes,   \* how many times another app changed a file (bounded, to keep the model small)
  lost,      \* ghost: bytes of a file were deleted with no complete copy holding them
  overwritten, \* ghost: a file that didn't match was written over without your answer
  refused,   \* ghost: the engine tried to write a file it can't open (another app's)
  mounted    \* the storage the folder is on can be seen (a card can be taken out)

vars == <<app, phase, grant, owner, data, temp, tdata, journal, snap, verdict,
          skip, replace, changes, lost, overwritten, refused, mounted>>

TypeOK ==
  /\ app \in {"on", "closed"}
  /\ phase \in {"held", "dialog", "picker", "checking", "ask", "running", "newFolder"}
  /\ grant \in BOOLEAN
  /\ owner \in [Files -> Owners]
  /\ data \in [Files -> Data]
  /\ temp \in [Files -> {"none", "copying", "copied"}]
  /\ tdata \in [Files -> Data]
  /\ journal \in [Files -> {"none", "copying", "copied", "gone"}]
  /\ snap \in [Files -> Data]
  /\ verdict \in [Files -> Data \cup {"unknown"}]
  /\ skip \subseteq Files /\ replace \subseteq Files
  /\ changes \in 0..1
  /\ lost \in BOOLEAN /\ overwritten \in BOOLEAN /\ refused \in BOOLEAN
  /\ mounted \in BOOLEAN

\* Any mix of files to start with. With another app's file there, the add holds
\* the torrent (Needs your choice); with only Maglev's own, librqbit checks at once.
Init ==
  /\ app = "on"
  /\ owner \in [Files -> Owners]
  /\ data \in [Files -> Data]
  /\ phase = IF \E f \in Files : owner[f] = "foreign" THEN "held" ELSE "checking"
  /\ grant \in BOOLEAN
  /\ temp = [f \in Files |-> "none"]
  /\ tdata = [f \in Files |-> "match"]
  /\ journal = [f \in Files |-> "none"]
  /\ snap = [f \in Files |-> "match"]
  /\ verdict = [f \in Files |-> "unknown"]
  /\ skip = {} /\ replace = {}
  /\ changes = 0
  /\ lost = FALSE /\ overwritten = FALSE /\ refused = FALSE
  /\ mounted = TRUE

Keep(v) == UNCHANGED v

\* ---- The dialog ------------------------------------------------------------

YouOpenDialog ==
  /\ app = "on" /\ phase = "held"
  /\ phase' = "dialog"
  /\ UNCHANGED <<app, grant, owner, data, temp, tdata, journal, snap, verdict, skip, replace, changes, lost, overwritten, refused, mounted>>

YouCancel ==
  /\ app = "on" /\ phase = "dialog"
  /\ phase' = "held"
  /\ UNCHANGED <<app, grant, owner, data, temp, tdata, journal, snap, verdict, skip, replace, changes, lost, overwritten, refused, mounted>>

\* Continue from here. With the folder already allowed (a folder you picked in
\* Settings, or allowed before), the check starts; otherwise Android's picker opens.
YouContinue ==
  /\ app = "on" /\ phase = "dialog"
  /\ phase' = IF grant THEN "checking" ELSE "picker"
  /\ UNCHANGED <<app, grant, owner, data, temp, tdata, journal, snap, verdict, skip, replace, changes, lost, overwritten, refused, mounted>>

\* You allow the folder. The rejected "pathAfterGrant" design trusts the grant to
\* make the paths writable and starts at once (it doesn't: FUSE ignores tree grants).
PickerGrants ==
  /\ app = "on" /\ phase = "picker"
  /\ grant' = TRUE
  /\ phase' = IF DESIGN = "pathAfterGrant" THEN "running" ELSE "checking"
  /\ UNCHANGED <<app, owner, data, temp, tdata, journal, snap, verdict, skip, replace, changes, lost, overwritten, refused, mounted>>

PickerBack ==
  /\ app = "on" /\ phase = "picker"
  /\ phase' = "dialog"
  /\ UNCHANGED <<app, grant, owner, data, temp, tdata, journal, snap, verdict, skip, replace, changes, lost, overwritten, refused, mounted>>

\* Use a new folder: the torrent goes elsewhere; nothing here is touched.
YouNewFolder ==
  /\ app = "on" /\ phase \in {"dialog", "ask"}
  /\ phase' = "newFolder"
  /\ UNCHANGED <<app, grant, owner, data, temp, tdata, journal, snap, verdict, skip, replace, changes, lost, overwritten, refused, mounted>>

\* ---- The check -------------------------------------------------------------

\* Start reading another app's file through the provider into Maglev's own
\* temporary file. The journal is written first.
\* A file whose journal says "gone" is never copied again: its temporary copy is
\* the only one of the deleted original. The rejected "copyOverGone" design
\* starts a copy over it when a file is back at the name.
StartCopy(f) ==
  /\ app = "on" /\ phase = "checking" /\ grant /\ mounted
  /\ owner[f] = "foreign" /\ verdict[f] = "unknown"
  /\ \/ journal[f] = "none"
     \/ DESIGN = "copyOverGone" /\ journal[f] = "gone"
  /\ journal' = [journal EXCEPT ![f] = "copying"]
  /\ temp' = [temp EXCEPT ![f] = "copying"]
  /\ snap' = [snap EXCEPT ![f] = data[f]]
  /\ lost' = (lost \/ journal[f] = "gone")
  /\ UNCHANGED <<app, phase, grant, owner, data, tdata, verdict, skip, replace, changes, overwritten, refused, mounted>>

\* The copy ends. Its hashes say whether any piece matched. A file with no
\* matching piece is not taken over: its copy is deleted, the original stays.
FinishCopy(f) ==
  /\ app = "on" /\ phase = "checking" /\ mounted
  /\ journal[f] = "copying" /\ temp[f] = "copying"
  /\ IF snap[f] = "mismatch"
       THEN /\ temp' = [temp EXCEPT ![f] = "none"]
            /\ journal' = [journal EXCEPT ![f] = "none"]
            /\ verdict' = [verdict EXCEPT ![f] = "mismatch"]
            /\ UNCHANGED tdata
       ELSE /\ temp' = [temp EXCEPT ![f] = "copied"]
            /\ tdata' = [tdata EXCEPT ![f] = snap[f]]
            /\ journal' = [journal EXCEPT ![f] = "copied"]
            /\ UNCHANGED verdict
  /\ UNCHANGED <<app, phase, grant, owner, data, snap, skip, replace, changes, lost, overwritten, refused, mounted>>

\* Delete the original through the provider, only if its size and date are still
\* the ones seen when the copy started. Changed: the copy is dropped and the file
\* is read again. The rejected "noRestat" design deletes without looking.
SwapOut(f) ==
  /\ app = "on" /\ phase = "checking" /\ mounted
  /\ journal[f] = "copied" /\ owner[f] = "foreign"
  /\ IF DESIGN # "noRestat" /\ data[f] # snap[f]
       THEN /\ temp' = [temp EXCEPT ![f] = "none"]
            /\ journal' = [journal EXCEPT ![f] = "none"]
            /\ UNCHANGED <<owner, lost>>
       ELSE /\ owner' = [owner EXCEPT ![f] = "none"]
            /\ journal' = [journal EXCEPT ![f] = "gone"]
            /\ lost' = (lost \/ data[f] # tdata[f])
            /\ UNCHANGED temp
  /\ UNCHANGED <<app, phase, grant, data, tdata, snap, verdict, skip, replace, changes, overwritten, refused, mounted>>

\* Rename Maglev's copy to the real name, never over a file there. It is now
\* Maglev's own file.
SwapIn(f) ==
  /\ app = "on" /\ phase = "checking" /\ mounted
  /\ journal[f] = "gone" /\ temp[f] = "copied" /\ owner[f] = "none"
  /\ owner' = [owner EXCEPT ![f] = "own"]
  /\ data' = [data EXCEPT ![f] = tdata[f]]
  /\ temp' = [temp EXCEPT ![f] = "none"]
  /\ journal' = [journal EXCEPT ![f] = "none"]
  /\ verdict' = [verdict EXCEPT ![f] = tdata[f]]
  /\ UNCHANGED <<app, phase, grant, tdata, snap, skip, replace, changes, lost, overwritten, refused, mounted>>

\* Another app made a file again at the name after the delete: Maglev's copy, the
\* only one of the deleted original, goes beside it under a free name (A (1).mkv)
\* and is out of the model from here; the file at the name is asked about.
SwapAside(f) ==
  /\ app = "on" /\ phase = "checking" /\ mounted
  /\ journal[f] = "gone" /\ temp[f] = "copied" /\ owner[f] # "none"
  /\ temp' = [temp EXCEPT ![f] = "none"]
  /\ journal' = [journal EXCEPT ![f] = "none"]
  /\ verdict' = [verdict EXCEPT ![f] = "mismatch"]
  /\ UNCHANGED <<app, phase, grant, owner, data, tdata, snap, skip, replace, changes, lost, overwritten, refused, mounted>>

\* librqbit's check reads one of Maglev's own files (added paused: nothing written).
CheckOwn(f) ==
  /\ app = "on" /\ phase = "checking" /\ mounted
  /\ owner[f] = "own" /\ verdict[f] = "unknown" /\ journal[f] = "none"
  /\ verdict' = [verdict EXCEPT ![f] = data[f]]
  /\ UNCHANGED <<app, phase, grant, owner, data, temp, tdata, journal, snap, skip, replace, changes, lost, overwritten, refused, mounted>>

Settled(f) == owner[f] = "none" \/ verdict[f] # "unknown"

\* Every file is read and no swap is half done. A file that doesn't match needs an
\* answer; the rejected "silentOverwrite" design (librqbit's overwrite as it is
\* today) goes on and writes over it.
CheckDone ==
  /\ app = "on" /\ phase = "checking"
  /\ \A f \in Files : Settled(f) /\ journal[f] = "none"
  /\ LET bad == {f \in Files : owner[f] # "none" /\ verdict[f] = "mismatch"} \ (skip \cup replace)
     IN phase' = IF bad # {} /\ DESIGN # "silentOverwrite" THEN "ask" ELSE "running"
  /\ UNCHANGED <<app, grant, owner, data, temp, tdata, journal, snap, verdict, skip, replace, changes, lost, overwritten, refused, mounted>>

\* Stop the check. A copy in flight is dropped, and so is a complete copy whose
\* original is still there (it holds nothing the original doesn't); a swap past
\* its delete finishes first (it is one rename), so Cancel waits for it.
YouStopCheck ==
  /\ app = "on" /\ phase = "checking"
  /\ \A f \in Files : journal[f] \in {"none", "copying", "copied"}
  /\ phase' = "held"
  /\ temp' = [f \in Files |-> IF journal[f] \in {"copying", "copied"} THEN "none" ELSE temp[f]]
  /\ journal' = [f \in Files |-> "none"]
  /\ verdict' = [f \in Files |-> "unknown"]
  /\ UNCHANGED <<app, grant, owner, data, tdata, snap, skip, replace, changes, lost, overwritten, refused, mounted>>

\* ---- Your answer for files that don't match --------------------------------

Mismatched == {f \in Files : owner[f] # "none" /\ verdict[f] = "mismatch"}

\* An answer first looks at the files again (size and date). One that changed since
\* the check sends the torrent back to checking, and the answer waits.
Unsettled == \E f \in Files : ~Settled(f)

YouReplace ==
  /\ app = "on" /\ phase = "ask"
  /\ IF Unsettled
       THEN /\ phase' = "checking" /\ UNCHANGED replace
       ELSE /\ replace' = replace \cup Mismatched /\ phase' = "running"
  /\ UNCHANGED <<app, grant, owner, data, temp, tdata, journal, snap, verdict, skip, changes, lost, overwritten, refused, mounted>>

YouSkipThem ==
  /\ app = "on" /\ phase = "ask"
  /\ IF Unsettled
       THEN /\ phase' = "checking" /\ UNCHANGED skip
       ELSE /\ skip' = skip \cup Mismatched /\ phase' = "running"
  /\ UNCHANGED <<app, grant, owner, data, temp, tdata, journal, snap, verdict, replace, changes, lost, overwritten, refused, mounted>>

\* ---- Downloading -----------------------------------------------------------

\* You chose Replace for another app's file: it is deleted through the provider
\* (you agreed), so Maglev can make its own.
DeleteReplaced(f) ==
  /\ app = "on" /\ phase = "running" /\ mounted
  /\ f \in replace /\ owner[f] = "foreign"
  /\ owner' = [owner EXCEPT ![f] = "none"]
  /\ UNCHANGED <<app, phase, grant, data, temp, tdata, journal, snap, verdict, skip, replace, changes, lost, overwritten, refused, mounted>>

\* librqbit writes pieces of a file you didn't skip.
Write(f) ==
  /\ app = "on" /\ phase = "running" /\ mounted
  /\ f \notin skip
  /\ ~(f \in replace /\ owner[f] = "foreign")
  /\ ~(owner[f] = "own" /\ data[f] = "match")
  /\ IF owner[f] = "foreign"
       THEN /\ refused' = TRUE
            /\ UNCHANGED <<owner, data, overwritten>>
       ELSE /\ overwritten' = (overwritten \/ (owner[f] = "own" /\ data[f] = "mismatch" /\ f \notin replace))
            /\ owner' = [owner EXCEPT ![f] = "own"]
            /\ data' = [data EXCEPT ![f] = "match"]
            /\ UNCHANGED refused
  /\ UNCHANGED <<app, phase, grant, temp, tdata, journal, snap, verdict, skip, replace, changes, lost, mounted>>

\* ---- Other apps and Android ------------------------------------------------

\* Another app changes or rewrites one of its files while Maglev hasn't taken it over.
OtherAppChanges(f) ==
  /\ changes = 0
  /\ owner[f] = "foreign"
  /\ phase \notin {"running", "newFolder"}
  /\ \E d \in Data \ {data[f]} : data' = [data EXCEPT ![f] = d]
  /\ changes' = 1
  /\ verdict' = [verdict EXCEPT ![f] = "unknown"]
  /\ UNCHANGED <<app, phase, grant, owner, temp, tdata, journal, snap, skip, replace, lost, overwritten, refused, mounted>>

\* Another app makes a file again at a name whose original Maglev has just deleted.
OtherAppMakesFile(f) ==
  /\ changes = 0
  /\ journal[f] = "gone" /\ owner[f] = "none"
  /\ owner' = [owner EXCEPT ![f] = "foreign"]
  /\ \E d \in Data : data' = [data EXCEPT ![f] = d]
  /\ changes' = 1
  /\ UNCHANGED <<app, phase, grant, temp, tdata, journal, snap, verdict, skip, replace, lost, overwritten, refused, mounted>>

\* Android closes Maglev. The dialog, the picker and the check's results are gone;
\* the phase is saved as "held", "checking" (also for "ask": it checks again),
\* "running" or "newFolder". Files on disk and the journal stay.
AndroidClosesMaglev ==
  /\ app = "on"
  /\ app' = "closed"
  /\ phase' = CASE phase \in {"dialog", "picker"} -> "held"
                [] phase = "ask" -> "checking"
                [] OTHER -> phase
  /\ verdict' = [f \in Files |-> "unknown"]
  /\ UNCHANGED <<grant, owner, data, temp, tdata, journal, snap, skip, replace, changes, lost, overwritten, refused, mounted>>

\* Maglev starts and reads the journal. A copy cut short is deleted (the original
\* is still there). A complete copy whose original is already deleted is renamed
\* into place. With the storage out of sight nothing can be known about the
\* files, so every entry waits as it is. The rejected "noJournal" design keeps no
\* record, so the start-up sweep deletes every leftover temporary file, the only
\* copy included. The rejected "dropUnmounted" design reads a missing original as
\* deleted and a missing copy as already renamed, and drops the entry: the only
\* copy is then listed nowhere.
MaglevStarts ==
  /\ app = "closed"
  /\ app' = "on"
  /\ LET drop(f) == \/ DESIGN = "noJournal"
                    \/ mounted /\ journal[f] = "copying"
                    \/ ~mounted /\ DESIGN = "dropUnmounted" /\ journal[f] # "none"
     IN /\ temp' = [f \in Files |-> IF drop(f) THEN "none" ELSE temp[f]]
        /\ journal' = [f \in Files |-> IF drop(f) THEN "none" ELSE journal[f]]
        /\ lost' = (lost \/ \E f \in Files : drop(f) /\ journal[f] = "gone")
  /\ UNCHANGED <<phase, grant, owner, data, tdata, snap, verdict, skip, replace, changes, overwritten, refused, mounted>>

\* The card the folder is on is taken out, or put back. What is on it stays.
StorageGoes ==
  /\ mounted
  /\ mounted' = FALSE
  /\ UNCHANGED <<app, phase, grant, owner, data, temp, tdata, journal, snap, verdict, skip, replace, changes, lost, overwritten, refused>>

StorageBack ==
  /\ ~mounted
  /\ mounted' = TRUE
  /\ UNCHANGED <<app, phase, grant, owner, data, temp, tdata, journal, snap, verdict, skip, replace, changes, lost, overwritten, refused>>

Next ==
  \/ YouOpenDialog \/ YouCancel \/ YouContinue \/ PickerGrants \/ PickerBack \/ YouNewFolder
  \/ CheckDone \/ YouStopCheck \/ YouReplace \/ YouSkipThem
  \/ AndroidClosesMaglev \/ MaglevStarts \/ StorageGoes \/ StorageBack
  \/ \E f \in Files :
       \/ StartCopy(f) \/ FinishCopy(f) \/ SwapOut(f) \/ SwapIn(f) \/ SwapAside(f) \/ CheckOwn(f)
       \/ DeleteReplaced(f) \/ Write(f) \/ OtherAppChanges(f) \/ OtherAppMakesFile(f)

Spec == Init /\ [][Next]_vars

\* ---- Rules -----------------------------------------------------------------

\* No file's bytes are ever deleted while no complete copy holds them.
NoBytesLost == ~lost

\* A file that doesn't match is never written over without your answer.
NoSilentOverwrite == ~overwritten

\* The engine never writes a file it can't open; it never stops on a permission error.
NeverWriteForeign == ~refused

\* Downloading starts only once every file there is Maglev's own, or you chose to
\* skip or replace it.
OnlyCheckedFiles ==
  phase = "running" => \A f \in Files : owner[f] = "foreign" => f \in skip \cup replace

\* While the torrent waits for you (held, dialog, picker), nothing is half done:
\* no copy in flight and no original deleted.
WaitingIsClean ==
  phase \in {"held", "dialog", "picker"} =>
    \A f \in Files : journal[f] = "none" /\ temp[f] = "none"
=============================================================================
