---------------------------- MODULE OpenSubtitles ----------------------------
(* OpenSubtitles.com API key, optional account token, daily download allowance,
   consent gate, and moviehash usage.

   Models the three coupled lifecycles required by Issue #259:
     1. Key state: none -> checking -> working | rejected
     2. Login token: none | valid | expired (scoped to a working key)
     3. Daily allowance: unknown | left | exhausted (with reset boundary)

   Plus the privacy & matching rules:
     - Never download when the allowance is known to be exhausted.
     - A rejected key never stays marked as working.
     - A moviehash fingerprint is never sent for typed queries or unfinished files.
     - Nothing is sent to OpenSubtitles without consent and a saved working key. *)

EXTENDS Naturals

CONSTANTS
  AllowDownloadWhileExhausted,  \* Mutant bug flag: allows /download while exhausted
  KeepWorkingOnReject,          \* Mutant bug flag: leaves keyState = "working" after 401/403
  AllowHashOnTyped,             \* Mutant bug flag: sends moviehash for typed or incomplete video
  AllowWithoutConsent,          \* Mutant bug flag: allows search/download without consent
  MaxQuota                      \* Upper bound on daily downloads in the model (e.g. 2)

VARIABLES
  consent,                      \* BOOLEAN: user accepted subtitle privacy notice
  sourceEnabled,                \* BOOLEAN: OpenSubtitles source toggle
  keyState,                     \* "none" | "checking" | "working" | "rejected"
  tokenState,                   \* "none" | "valid" | "expired"
  allowance,                    \* "unknown" | "left" | "exhausted"
  remaining,                    \* 0..MaxQuota
  lastRequest,                  \* "idle" | "search_name" | "search_hash" | "download"
  lastQueryKind,                \* "none" | "complete_file" | "incomplete_file" | "typed"
  downloadedWhileExhausted,     \* Ghost witness set when mutant downloads while exhausted
  rejectedObserved,             \* Ghost witness set when runtime rejection occurs
  hashSentInvalid,              \* Ghost witness set when hash is sent for typed/incomplete
  sentWithoutConsentOrKey       \* Ghost witness set when sent without consent or key

vars == <<
  consent, sourceEnabled, keyState, tokenState, allowance, remaining,
  lastRequest, lastQueryKind, downloadedWhileExhausted,
  rejectedObserved, hashSentInvalid, sentWithoutConsentOrKey
>>

TypeOK ==
  /\ consent \in BOOLEAN
  /\ sourceEnabled \in BOOLEAN
  /\ keyState \in {"none", "checking", "working", "rejected"}
  /\ tokenState \in {"none", "valid", "expired"}
  /\ allowance \in {"unknown", "left", "exhausted"}
  /\ remaining \in 0..MaxQuota
  /\ lastRequest \in {"idle", "search_name", "search_hash", "download"}
  /\ lastQueryKind \in {"none", "complete_file", "incomplete_file", "typed"}
  /\ downloadedWhileExhausted \in BOOLEAN
  /\ rejectedObserved \in BOOLEAN
  /\ hashSentInvalid \in BOOLEAN
  /\ sentWithoutConsentOrKey \in BOOLEAN

Init ==
  /\ consent = FALSE
  /\ sourceEnabled = FALSE
  /\ keyState = "none"
  /\ tokenState = "none"
  /\ allowance = "unknown"
  /\ remaining = 0
  /\ lastRequest = "idle"
  /\ lastQueryKind = "none"
  /\ downloadedWhileExhausted = FALSE
  /\ rejectedObserved = FALSE
  /\ hashSentInvalid = FALSE
  /\ sentWithoutConsentOrKey = FALSE

(* ---- Consent & source switch ---- *)

AcceptConsent ==
  /\ ~consent
  /\ consent' = TRUE
  /\ UNCHANGED <<
       sourceEnabled, keyState, tokenState, allowance, remaining,
       lastRequest, lastQueryKind, downloadedWhileExhausted,
       rejectedObserved, hashSentInvalid, sentWithoutConsentOrKey
     >>

ToggleSource(on) ==
  /\ keyState = "working"
  /\ sourceEnabled' = on
  /\ UNCHANGED <<
       consent, keyState, tokenState, allowance, remaining,
       lastRequest, lastQueryKind, downloadedWhileExhausted,
       rejectedObserved, hashSentInvalid, sentWithoutConsentOrKey
     >>

(* ---- Key lifecycle ---- *)

StartKeyCheck ==
  /\ keyState \in {"none", "rejected", "working"}
  /\ keyState' = "checking"
  /\ tokenState' = "none"
  /\ allowance' = "unknown"
  /\ remaining' = 0
  /\ rejectedObserved' = FALSE
  /\ UNCHANGED <<
       consent, sourceEnabled,
       lastRequest, lastQueryKind, downloadedWhileExhausted,
       hashSentInvalid, sentWithoutConsentOrKey
     >>

KeyCheckPass ==
  /\ keyState = "checking"
  /\ keyState' = "working"
  /\ sourceEnabled' = TRUE
  /\ allowance' = "left"
  /\ remaining' = MaxQuota
  /\ UNCHANGED <<
       consent, tokenState, lastRequest, lastQueryKind,
       downloadedWhileExhausted, rejectedObserved,
       hashSentInvalid, sentWithoutConsentOrKey
     >>

KeyCheckReject ==
  /\ keyState = "checking"
  /\ keyState' = "rejected"
  /\ sourceEnabled' = FALSE
  /\ tokenState' = "none"
  /\ allowance' = "unknown"
  /\ remaining' = 0
  /\ UNCHANGED <<
       consent, lastRequest, lastQueryKind,
       downloadedWhileExhausted, rejectedObserved,
       hashSentInvalid, sentWithoutConsentOrKey
     >>

KeyRevokedAtRuntime ==
  /\ keyState = "working"
  /\ rejectedObserved' = TRUE
  /\ IF KeepWorkingOnReject
     THEN /\ keyState' = "working"
          /\ UNCHANGED <<tokenState, allowance, remaining>>
     ELSE /\ keyState' = "rejected"
          /\ tokenState' = "none"
          /\ allowance' = "unknown"
          /\ remaining' = 0
  /\ UNCHANGED <<
       consent, sourceEnabled, lastRequest, lastQueryKind,
       downloadedWhileExhausted, hashSentInvalid, sentWithoutConsentOrKey
     >>

RemoveKey ==
  /\ keyState # "none"
  /\ keyState' = "none"
  /\ sourceEnabled' = FALSE
  /\ tokenState' = "none"
  /\ allowance' = "unknown"
  /\ remaining' = 0
  /\ rejectedObserved' = FALSE
  /\ UNCHANGED <<
       consent, lastRequest, lastQueryKind, downloadedWhileExhausted,
       hashSentInvalid, sentWithoutConsentOrKey
     >>

(* Re-checking the saved key keeps the active login token and never refills an exhausted allowance early. *)
RecheckWorkingKey ==
  /\ keyState = "working"
  /\ IF allowance = "exhausted"
     THEN UNCHANGED <<allowance, remaining>>
     ELSE /\ allowance' \in {"left", "exhausted"}
          /\ IF allowance' = "exhausted" THEN remaining' = 0 ELSE remaining' \in 1..MaxQuota
  /\ UNCHANGED <<
       consent, sourceEnabled, keyState, tokenState,
       lastRequest, lastQueryKind, downloadedWhileExhausted,
       rejectedObserved, hashSentInvalid, sentWithoutConsentOrKey
     >>

(* ---- Optional login token lifecycle ---- *)

Login ==
  /\ keyState = "working"
  /\ tokenState \in {"none", "expired"}
  /\ tokenState' = "valid"
  /\ \/ /\ allowance' = "unknown"
        /\ remaining' = 0
     \/ /\ allowance' = "left"
        /\ remaining' \in 1..MaxQuota
     \/ /\ allowance' = "exhausted"
        /\ remaining' = 0
  /\ UNCHANGED <<
       consent, sourceEnabled, keyState,
       lastRequest, lastQueryKind, downloadedWhileExhausted,
       rejectedObserved, hashSentInvalid, sentWithoutConsentOrKey
     >>

TokenExpire ==
  /\ tokenState = "valid"
  /\ tokenState' = "expired"
  /\ UNCHANGED <<
       consent, sourceEnabled, keyState, allowance, remaining,
       lastRequest, lastQueryKind, downloadedWhileExhausted,
       rejectedObserved, hashSentInvalid, sentWithoutConsentOrKey
     >>

Logout ==
  /\ tokenState # "none"
  /\ tokenState' = "none"
  /\ UNCHANGED <<
       consent, sourceEnabled, keyState, allowance, remaining,
       lastRequest, lastQueryKind, downloadedWhileExhausted,
       rejectedObserved, hashSentInvalid, sentWithoutConsentOrKey
     >>

(* ---- Search & moviehash privacy ---- *)

SearchCompleteHash ==
  /\ \/ AllowWithoutConsent
     \/ (consent /\ sourceEnabled /\ keyState = "working")
  /\ sentWithoutConsentOrKey' =
       IF ~(consent /\ keyState = "working") THEN TRUE ELSE sentWithoutConsentOrKey
  /\ lastRequest' = "search_hash"
  /\ lastQueryKind' = "complete_file"
  /\ UNCHANGED <<
       consent, sourceEnabled, keyState, tokenState, allowance, remaining,
       downloadedWhileExhausted, rejectedObserved, hashSentInvalid
     >>

SearchByName(kind) ==
  /\ kind \in {"incomplete_file", "typed"}
  /\ \/ AllowWithoutConsent
     \/ (consent /\ sourceEnabled /\ keyState = "working")
  /\ sentWithoutConsentOrKey' =
       IF ~(consent /\ keyState = "working") THEN TRUE ELSE sentWithoutConsentOrKey
  /\ lastQueryKind' = kind
  /\ IF AllowHashOnTyped
     THEN /\ lastRequest' = "search_hash"
          /\ hashSentInvalid' = TRUE
     ELSE /\ lastRequest' = "search_name"
          /\ UNCHANGED hashSentInvalid
  /\ UNCHANGED <<
       consent, sourceEnabled, keyState, tokenState, allowance, remaining,
       downloadedWhileExhausted, rejectedObserved
     >>

(* ---- Download & daily allowance ---- *)

DownloadOk ==
  /\ \/ AllowWithoutConsent
     \/ (consent /\ sourceEnabled /\ keyState = "working")
  /\ \/ AllowDownloadWhileExhausted
     \/ (allowance # "exhausted")
  /\ sentWithoutConsentOrKey' =
       IF ~(consent /\ keyState = "working") THEN TRUE ELSE sentWithoutConsentOrKey
  /\ downloadedWhileExhausted' =
       IF allowance = "exhausted" THEN TRUE ELSE downloadedWhileExhausted
  /\ lastRequest' = "download"
  /\ IF allowance = "left" /\ remaining > 1
     THEN /\ remaining' = remaining - 1
          /\ allowance' = "left"
     ELSE /\ remaining' = 0
          /\ allowance' = "exhausted"
  /\ UNCHANGED <<
       consent, sourceEnabled, keyState, tokenState,
       lastQueryKind, rejectedObserved, hashSentInvalid
     >>

DownloadQuota406 ==
  /\ consent
  /\ sourceEnabled
  /\ keyState = "working"
  /\ allowance # "exhausted"
  /\ lastRequest' = "download"
  /\ allowance' = "exhausted"
  /\ remaining' = 0
  /\ UNCHANGED <<
       consent, sourceEnabled, keyState, tokenState, lastQueryKind,
       downloadedWhileExhausted, rejectedObserved,
       hashSentInvalid, sentWithoutConsentOrKey
     >>

QuotaReset ==
  /\ keyState = "working"
  /\ allowance = "exhausted"
  /\ allowance' = "left"
  /\ remaining' = MaxQuota
  /\ UNCHANGED <<
       consent, sourceEnabled, keyState, tokenState, lastRequest, lastQueryKind,
       downloadedWhileExhausted, rejectedObserved,
       hashSentInvalid, sentWithoutConsentOrKey
     >>

Next ==
  \/ AcceptConsent
  \/ ToggleSource(TRUE)
  \/ ToggleSource(FALSE)
  \/ StartKeyCheck
  \/ RecheckWorkingKey
  \/ KeyCheckPass
  \/ KeyCheckReject
  \/ KeyRevokedAtRuntime
  \/ RemoveKey
  \/ Login
  \/ TokenExpire
  \/ Logout
  \/ SearchCompleteHash
  \/ SearchByName("incomplete_file")
  \/ SearchByName("typed")
  \/ DownloadOk
  \/ DownloadQuota406
  \/ QuotaReset

Spec == Init /\ [][Next]_vars

(* ---- Invariants (acceptance rules) ---- *)

NoDownloadWhenExhausted == ~downloadedWhileExhausted
RejectedNotWorking == ~(rejectedObserved /\ keyState = "working")
NoHashOnTypedOrIncomplete == ~hashSentInvalid
NoRequestWithoutKeyAndConsent == ~sentWithoutConsentOrKey
ExhaustedHasZero == (allowance = "exhausted") => (remaining = 0)
TokenNeedsWorkingKey == (tokenState = "valid") => (keyState = "working")

===============================================================================
