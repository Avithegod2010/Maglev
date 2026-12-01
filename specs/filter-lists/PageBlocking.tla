---------------------------- MODULE PageBlocking ----------------------------
(* One page in the in-app browser, and when the filter engine's parts reach
   it: the network check on every request, and the specific element-hiding
   CSS and scriptlets in every frame.

   The chosen design: one fixed script registered with
   addDocumentStartJavaScript runs in every frame before the page's own
   scripts. It asks Maglev synchronously, through a JavaScript interface on
   the WebView, for this frame's CSS and scriptlets, and puts them in before it
   returns. WebView doesn't load the rest of the frame until it returns. The
   answer depends on the top page's per-site switch, which the WebView keeps
   for the page it shows. Turning the switch reloads the page.

   Two frames are enough: the top document and one iframe from an ad server. *)

CONSTANT
  DESIGN      \* "startScript" (PageBlocking.cfg) or a rejected design named by its .cfg

Frames == {"top", "ad"}

VARIABLES
  siteOn,     \* the per-site switch for the top page's site, as Settings shows it
  nav,        \* "none" or "loading": a page is open
  pageOn,     \* the switch's value when this page started
  doc,        \* each frame's document: "none" (not created) or "ready" (its scripts may run)
  filt,       \* frames where Maglev's CSS and scriptlets are in place
  pending,    \* frames waiting for an asynchronous answer ("asyncReply" only)
  ran,        \* frames where the page's own scripts have started
  early,      \* ghost: frames of a page with blocking on where the page's scripts started before Maglev's
  blocked     \* TRUE when a request on this page was blocked as an ad

vars == <<siteOn, nav, pageOn, doc, filt, pending, ran, early, blocked>>

TypeOK ==
  /\ siteOn \in BOOLEAN /\ pageOn \in BOOLEAN
  /\ nav \in {"none", "loading"}
  /\ doc \in [Frames -> {"none", "ready"}]
  /\ filt \subseteq Frames /\ pending \subseteq Frames /\ ran \subseteq Frames /\ early \subseteq Frames
  /\ blocked \in BOOLEAN

Init ==
  /\ siteOn = TRUE
  /\ nav = "none"
  /\ pageOn = TRUE
  /\ doc = [f \in Frames |-> "none"]
  /\ filt = {}
  /\ pending = {}
  /\ ran = {}
  /\ early = {}
  /\ blocked = FALSE

\* Whether a frame gets filters. "frameOrigin" asks with the frame's own
\* address, so an ad iframe is judged by the ad server's switch (never off).
On(f) == IF DESIGN = "frameOrigin" /\ f = "ad" THEN TRUE ELSE pageOn

NewPage(on) ==
  /\ nav' = "loading"
  /\ pageOn' = on
  /\ doc' = [f \in Frames |-> "none"]
  /\ filt' = {}
  /\ pending' = {}
  /\ ran' = {}
  /\ early' = {}
  /\ blocked' = FALSE

\* You open a link, reload, or go back.
Navigate ==
  /\ NewPage(siteOn)
  /\ UNCHANGED siteOn

\* A frame's document is created. The top one comes first.
\* startScript:   the start script asks Maglev and puts the CSS and scriptlets in before WebView goes on.
\* onPageStarted: nothing yet; today's fixed CSS goes in later, from onPageStarted, top frame only.
\* asyncReply:    the start script posts a message; the answer comes back later.
DocCreated(f) ==
  /\ nav = "loading"
  /\ doc[f] = "none"
  /\ f = "ad" => doc["top"] = "ready"
  /\ doc' = [doc EXCEPT ![f] = "ready"]
  /\ CASE DESIGN = "onPageStarted" -> UNCHANGED <<filt, pending>>
       [] DESIGN = "asyncReply" -> /\ pending' = IF On(f) THEN pending \cup {f} ELSE pending
                                   /\ UNCHANGED filt
       [] OTHER -> /\ filt' = IF On(f) THEN filt \cup {f} ELSE filt
                   /\ UNCHANGED pending
  /\ UNCHANGED <<siteOn, nav, pageOn, ran, early, blocked>>

\* onPageStarted: evaluateJavascript, top frame only, whenever the UI thread gets to it.
InjectLate ==
  /\ DESIGN = "onPageStarted"
  /\ nav = "loading"
  /\ pageOn
  /\ doc["top"] = "ready"
  /\ "top" \notin filt
  /\ filt' = filt \cup {"top"}
  /\ UNCHANGED <<siteOn, nav, pageOn, doc, pending, ran, early, blocked>>

\* asyncReply: the answer to the posted message arrives.
ReplyArrives(f) ==
  /\ f \in pending
  /\ pending' = pending \ {f}
  /\ filt' = filt \cup {f}
  /\ UNCHANGED <<siteOn, nav, pageOn, doc, ran, early, blocked>>

\* The frame's own scripts start (its first <script>, or an inline one).
PageScript(f) ==
  /\ nav = "loading"
  /\ doc[f] = "ready"
  /\ f \notin ran
  /\ ran' = ran \cup {f}
  /\ early' = IF pageOn /\ f \notin filt THEN early \cup {f} ELSE early
  /\ UNCHANGED <<siteOn, nav, pageOn, doc, filt, pending, blocked>>

\* A request for an ad from a frame. The network check runs in
\* shouldInterceptRequest with the top page as the source, and reads the
\* page's switch. Miners are blocked either way; the model has only ads.
AdRequest(f) ==
  /\ nav = "loading"
  /\ doc[f] = "ready"
  /\ blocked' = (blocked \/ pageOn)
  /\ UNCHANGED <<siteOn, nav, pageOn, doc, filt, pending, ran, early>>

\* You turn "Blocking on this site" on or off. The page reloads with the new
\* value. "noReload" saves the switch and leaves the page as it is.
FlipSite ==
  /\ siteOn' = ~siteOn
  /\ IF DESIGN = "noReload" \/ nav = "none"
       THEN UNCHANGED <<nav, pageOn, doc, filt, pending, ran, early, blocked>>
       ELSE NewPage(~siteOn)

Leave ==
  /\ nav = "loading"
  /\ nav' = "none"
  /\ UNCHANGED <<siteOn, pageOn, doc, filt, pending, ran, early, blocked>>

Next ==
  \/ Navigate \/ InjectLate \/ FlipSite \/ Leave
  \/ \E f \in Frames : DocCreated(f) \/ ReplyArrives(f) \/ PageScript(f) \/ AdRequest(f)

Spec == Init /\ [][Next]_vars

\* Rules.

\* On a page with blocking on, in every frame, Maglev's CSS and scriptlets are
\* in place before the page's own scripts start.
ScriptletsFirst == early = {}

\* On a page with blocking off for its site, no ad request is blocked and no
\* Maglev CSS or scriptlet goes into any frame, the ad iframe included.
OffMeansOff == (nav = "loading" /\ ~pageOn) => (~blocked /\ filt = {} /\ pending = {})

\* The page on screen runs with the value the switch shows.
PageFollowsSwitch == nav = "loading" => pageOn = siteOn
=============================================================================
