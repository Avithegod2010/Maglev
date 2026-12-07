------------------------------- MODULE WhatsNew -------------------------------
EXTENDS Naturals

(* The "What's new" card. After an update, a plain launch shows the newest card
   between the last version the person saw and the installed version, then
   records the installed version. A share, magnet, file or deep link makes the
   launch not plain, so the card waits. The card never opens over a shared link,
   never repeats for the same version, and never shows on a first install. *)

CONSTANTS
  OldVersion,       \* a version the person has already seen, e.g. 14
  NewVersion,       \* the version installed for this launch, e.g. 15
  NewestVersion,    \* one update later, for the update action
  Enabled,          \* the "Show what's new" setting
  DESIGN            \* "remembersLaunch" or "opensOnShare" (rejected)

VARIABLES
  app,              \* where Maglev is: "front", "back" or "closed"
  launch,           \* how this visit started: "unknown", "plain" or "linked"
  onboarded,        \* onboarding has finished and recorded the installed version
  decided,          \* this visit has already decided whether to show a card
  shown,            \* the card is on screen
  openedOnPlain,    \* the card was opened by a plain launch, not a shared link
  lastSeen,         \* the version the person last saw, saved on disk; 0 = never
  installed         \* the installed version, saved on disk

vars == <<app, launch, onboarded, decided, shown, openedOnPlain, lastSeen, installed>>

TypeOK ==
  /\ app \in {"front", "back", "closed"}
  /\ launch \in {"unknown", "plain", "linked"}
  /\ onboarded \in BOOLEAN
  /\ decided \in BOOLEAN
  /\ shown \in BOOLEAN
  /\ openedOnPlain \in BOOLEAN
  /\ lastSeen \in 0..NewestVersion
  /\ installed \in {OldVersion, NewVersion, NewestVersion}

Init ==
  /\ app = "front"
  /\ launch = "unknown"
  /\ onboarded = FALSE
  /\ decided = FALSE
  /\ shown = FALSE
  /\ openedOnPlain = FALSE
  /\ lastSeen = OldVersion
  /\ installed = NewVersion

\* One action per thing a person or Android does. A line without a prime is a
\* guard: the action can happen only while it is true.

YouFinishOnboarding ==
  /\ app = "front"
  /\ ~onboarded
  /\ onboarded' = TRUE
  /\ lastSeen' = installed
  /\ UNCHANGED <<app, launch, decided, shown, openedOnPlain, installed>>

YouOpenPlain ==
  /\ app = "front"
  /\ launch = "unknown"
  /\ launch' = "plain"
  /\ UNCHANGED <<app, onboarded, decided, shown, openedOnPlain, lastSeen, installed>>

YouOpenWithLink ==
  /\ app = "front"
  /\ launch = "unknown"
  /\ launch' = "linked"
  /\ UNCHANGED <<app, onboarded, decided, shown, openedOnPlain, lastSeen, installed>>

YouShareWhileFront ==
  /\ app = "front"
  /\ ~shown
  /\ launch' = "linked"
  /\ UNCHANGED <<app, onboarded, decided, shown, openedOnPlain, lastSeen, installed>>

\* The normal design opens the card only on a plain launch. The rejected design
\* ignores how the visit started, so a shared link can have the card over it.
ShowAllowed ==
  IF DESIGN = "opensOnShare" THEN TRUE
  ELSE launch = "plain"

HighlightShows ==
  /\ app = "front"
  /\ onboarded
  /\ ~decided
  /\ ~shown
  /\ installed > lastSeen
  /\ Enabled
  /\ ShowAllowed
  /\ shown' = TRUE
  /\ decided' = TRUE
  /\ openedOnPlain' = (launch = "plain")
  /\ UNCHANGED <<app, launch, onboarded, lastSeen, installed>>

\* No entry to show (or the setting is off): move the saved version forward
\* without a card.
AdvanceSilently ==
  /\ app = "front"
  /\ onboarded
  /\ ~decided
  /\ ~shown
  /\ installed > lastSeen
  /\ ~Enabled
  /\ lastSeen' = installed
  /\ decided' = TRUE
  /\ UNCHANGED <<app, launch, onboarded, shown, openedOnPlain, installed>>

YouCloseHighlight ==
  /\ shown
  /\ shown' = FALSE
  /\ openedOnPlain' = FALSE
  /\ lastSeen' = installed
  /\ decided' = TRUE
  /\ UNCHANGED <<app, launch, onboarded, installed>>

YouGoHome ==
  /\ app = "front"
  /\ app' = "back"
  /\ UNCHANGED <<launch, onboarded, decided, shown, openedOnPlain, lastSeen, installed>>

\* A return with no new link is a plain launch. A link delivered before the app
\* comes back makes this visit not plain.
YouReturnPlain ==
  /\ app = "back"
  /\ app' = "front"
  /\ launch' = "plain"
  /\ UNCHANGED <<onboarded, decided, shown, openedOnPlain, lastSeen, installed>>

YouReturnWithLink ==
  /\ app = "back"
  /\ app' = "front"
  /\ launch' = "linked"
  /\ UNCHANGED <<onboarded, decided, shown, openedOnPlain, lastSeen, installed>>

\* Android can close a background app. Memory is lost; lastSeen and installed
\* are saved on disk, so they stay.
AndroidKillsMaglev ==
  /\ app = "back"
  /\ app' = "closed"
  /\ launch' = "unknown"
  /\ decided' = FALSE
  /\ shown' = FALSE
  /\ openedOnPlain' = FALSE
  /\ UNCHANGED <<onboarded, lastSeen, installed>>

YouOpenAfterKill ==
  /\ app = "closed"
  /\ app' = "front"
  /\ launch' = "unknown"
  /\ decided' = FALSE
  /\ shown' = FALSE
  /\ openedOnPlain' = FALSE
  /\ UNCHANGED <<onboarded, lastSeen, installed>>

\* A new version is installed while Maglev is closed. The next launch judges it.
YouUpdate ==
  /\ app = "closed"
  /\ installed < NewestVersion
  /\ installed' = installed + 1
  /\ decided' = FALSE
  /\ shown' = FALSE
  /\ openedOnPlain' = FALSE
  /\ launch' = "unknown"
  /\ UNCHANGED <<app, onboarded, lastSeen>>

Next ==
  \/ YouFinishOnboarding
  \/ YouOpenPlain
  \/ YouOpenWithLink
  \/ YouShareWhileFront
  \/ HighlightShows
  \/ AdvanceSilently
  \/ YouCloseHighlight
  \/ YouGoHome
  \/ YouReturnPlain
  \/ YouReturnWithLink
  \/ AndroidKillsMaglev
  \/ YouOpenAfterKill
  \/ YouUpdate

Spec == Init /\ [][Next]_vars

\* Rules: each one is an invariant, true in every state TLC can reach.

\* The card only opens on a launch that did not take a link.
PlainLaunchOnly == shown => openedOnPlain

\* The card only opens for a version newer than the one last seen.
ShownOnlyForNewer == shown => installed > lastSeen

\* A first install is covered by onboarding and never gets the card.
CardNeedsOnboarding == shown => onboarded

\* Turning the setting off stops the card but still moves the saved version on.
ShownOnlyWhenEnabled == shown => Enabled

\* Closing the card, or advancing without one, records the installed version.
DecisionRecorded == decided /\ ~shown => lastSeen = installed
=============================================================================
