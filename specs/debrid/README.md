# Debrid: download a torrent through your own account

A debrid service (TorBox, AllDebrid, Real-Debrid) downloads a torrent on its own servers, then gives you a direct link, so the file arrives at full speed even when the torrent has few peers (issue #286). Debrid is optional and off by default. The account is yours: you connect it in Settings, and Maglev stays free and works the same without one. The full design is [handbook/designs/debrid.md](../../handbook/designs/debrid.md).

Eight things can go wrong, and the model checks each:

- The service doesn't have the torrent yet. Fetching it takes one of your account's active slots (TorBox free has one).
- The service can't say whether it has a torrent without adding it (AllDebrid, Real-Debrid). Maglev adds it to look, and must take that copy off again before it asks you anything.
- An add times out, or Android closes Maglev just after sending it, and the next try adds the same torrent twice.
- The account stops working: you revoked it on the website, the service rotated the key, or the token can't be refreshed.
- The direct link expires halfway through the file, or stops working when your phone changes network.
- Maglev removes the torrent from the service while the file still needs a fresh link from it.
- You disconnect the account while a download is running.
- The torrent engine and the service download the same torrent.

Check it:

```bash
node scripts/check-models.js specs/debrid
```

## States

One torrent sent to a debrid service. The chart shows the design to build (`Debrid.cfg`). `<service>` is the connected service's name, for example TorBox. Android closing Maglev can happen in any state; the job record is on disk, so the job comes back where it was, except that a running file waits for a fresh link.

```mermaid
stateDiagram-v2
  state "Checking <service>" as Checking
  state "Sending to <service>" as Adding
  state "<service> doesn't have this yet (Fetch it on <service> / Download with Maglev)" as Ask
  state "Your <service> account is full (Try again)" as Limit
  state "<service> is fetching it · 42%" as Cloud
  state "<service> couldn't fetch this" as Failed
  state "Getting a link from <service>" as Ready
  state "Downloading via <service>" as Downloading
  state "Sign in to <service> again" as SignIn
  state "Removing from <service>" as Removing
  state "Downloaded" as Done
  state "Removed, or handed to Maglev" as Cancelled

  [*] --> Checking: you pick TorBox on Add torrent
  [*] --> Adding: you pick AllDebrid (or Real-Debrid) on Add torrent
  Checking --> Adding: it has it, or you already agreed to wait
  Checking --> Ask: it doesn't
  Adding --> Ready: added, and it has the files
  Adding --> Cloud: added, it doesn't have them, you agreed to wait
  Adding --> Removing: added only to look, it doesn't have them
  Removing --> Ask: the look-only copy is gone
  Adding --> Limit: every slot or today's adds are used
  Adding --> Adding: answer lost, so look the copy up by hash first
  Ask --> Adding: you tap Fetch it on <service>
  Limit --> Checking: you tap Try again (AllDebrid goes to Sending)
  Cloud --> Ready: the service finishes
  Cloud --> Failed: dead torrent, too big, refused
  Ready --> Downloading: Maglev gets a direct link
  Downloading --> Ready: link expired, network changed, or Maglev restarted
  Downloading --> Removing: all bytes arrive (Remove after download on)
  Downloading --> Done: all bytes arrive (Remove after download off)
  Removing --> Done: removed after download
  Checking --> SignIn: "bad token"
  Adding --> SignIn: "bad token"
  Cloud --> SignIn: "bad token"
  Ready --> SignIn: "bad token"
  SignIn --> Adding: you sign in again
  Ask --> Removing: Download with Maglev, or Cancel
  Limit --> Removing: Download with Maglev, or Cancel
  Failed --> Removing: Download with Maglev, or Remove
  SignIn --> Removing: Download with Maglev, or Cancel
  Cloud --> Removing: Download with Maglev, or Remove
  Removing --> Cancelled: removed after a cancel
  Cloud --> Cancelled: Disconnect
```

`Removing` is three states in the model (`dropping`, `cancelling`, `cleaning`), one per place it goes next. The Transfers row shows `dropping` as "Checking `<service>`", since you haven't been asked anything yet.

The direct link needs no token, so a revoked account does not stop a file that is already downloading. It only stops at the next call to the service, for example the next fresh link.

## Rules

Each rule is an invariant in `Debrid.tla`. TLC checks it in every state it can reach.

| Rule | In plain words |
|---|---|
| `OnlyConnectedService` | Nothing reaches a debrid service unless you connected an account with it: no magnet, no token, no call. |
| `NoSlotWithoutTap` | The service fetches a torrent it didn't have only after you tap "Fetch it on <service>", or chose "Fetch it there" under "If the service doesn't have it" in Settings. |
| `AskLeavesNothing` | When Maglev asks whether to fetch it there, nothing it added only to look is still on your account. |
| `OneCopy` | One add per torrent. A lost answer or a restart never puts a second copy on your account. |
| `RevokedNeverLoops` | A revoked or expired token gets one "bad token" answer, then the job waits for "Sign in again". Maglev doesn't keep calling, even after a restart. |
| `ResumeNotRestart` | A fresh link continues the file when the server supports Range. It never starts the file over. |
| `KeepUntilDone` | Maglev never removes the torrent from the service while the file may still need a fresh link from it. |
| `DisconnectForgets` | After Disconnect, no copy of the token is left, in storage or in memory, and no job runs on the account. |
| `NoDoubleDownload` | The torrent engine and the service never both download the same torrent. "Download with Maglev" stops the debrid job first. |
| `TypeOK` | Every variable holds the kind of value its comment promises. |

## Designs tried

| Design | What it did | Result |
|---|---|---|
| `Debrid.cfg` | Look before adding where the service can, ask before using a slot, save "add sent" before sending, stop on a bad token, refresh links in place, remove from the service only after the file is done, forget the token on Disconnect. | All rules hold in all 6,952 reachable states. |
| `AutoSlot.cfg` | A torrent the service doesn't have starts downloading there without asking. | `NoSlotWithoutTap` breaks in 3 steps: you connect, add a torrent the service doesn't have, and it takes your only free slot. |
| `AsksWithCopy.cfg` | AllDebrid adds the torrent to look, then asks whether to fetch it there, with the copy still on the account. | `AskLeavesNothing` breaks in 3 steps. Tap "Download with Maglev" and AllDebrid keeps fetching a torrent you said no to. |
| `AddsAgain.cfg` | An add whose answer was lost is simply sent again. | `OneCopy` breaks in 4 steps: connect, add, the answer times out, add again. This is the bug that filled rdt-client users' accounts with copies ([rdt-client #905](https://github.com/rogerfar/rdt-client/issues/905)). |
| `RetriesBadToken.cfg` | A "bad token" answer is treated like a network error and tried again later. | `RevokedNeverLoops` breaks in 5 steps. That is how a client gets its IP blocked. |
| `StartsOver.cfg` | An expired link removes the download and adds it again with the new link. | `ResumeNotRestart` breaks in 7 steps: half a 20 GB file is thrown away because a link expired. |
| `CleansEarly.cfg` | The torrent is removed from the service as soon as the first link arrives. | `KeepUntilDone` breaks in 4 steps. TorBox links expire within hours, and a paused file then has nothing to get a fresh link from. |
| `KeepsJobs.cfg` | Disconnect deletes the stored token, but running jobs keep going on the copy in memory. | `DisconnectForgets` breaks in 2 steps. |
| `FallsBack.cfg` | While the service is slow, Maglev's torrent engine starts on the same torrent to help. | `NoDoubleDownload` breaks in 4 steps: the same torrent downloads twice. |

## Actions and the code they stand for

Every Rust action is one function on `DebridJobs` (`native/maglev-core/src/debrid/jobs.rs`). It takes the store's one mutex, applies one `machine::Event` to the job (`machine.rs`, a pure function like `http_dl/machine.rs`) and saves `maglev-debrid.json` before it returns. Network calls happen outside the lock; their answers come back as events. A late answer for a job that moved on does not fit the phase and is ignored.

| Action | Code |
|---|---|
| `YouConnect` | Kotlin `DebridAccounts.connectPoll` or `saveKey` saves the key in `DebridTokenStore` and calls `nativeSetDebridToken`, which calls `DebridJobs::set_token`: a job on `signIn` goes back to `checking` or `adding` in the same locked call. JS never receives the key. |
| `YouDisconnect` | `DebridAccounts.disconnect` deletes the stored key, then `nativeSetDebridToken(service, "")`; `DebridJobs::set_token` forgets the key and cancels that service's jobs in one locked call, and records `still_on_service` for a job that holds a copy (or an add that was sent). Unfinished files stay as ordinary link downloads; `debrid_accounts` reports how many (`unfinished`) so the app can ask before it disconnects, and such a job is not pruned while a file is unfinished. |
| `ServiceRevokes`, `AndroidKillsMaglev` | The service and Android do these. No Maglev code runs. |
| the "bad token" branch of `Call` | `DebridJobs::on_error`: the key is forgotten, every job of the service (including one waiting on a question) moves to `signIn` (one that is removing its copy just ends), unless the call used a key that has been replaced since, and a job that finds no key at all (lost, or one that could not be opened) takes the same step from the poller (`DebridJobs::advance`) after a short start-up grace. Then `debrid_accounts` tells Kotlin to save the bad mark (`DebridAccounts.syncBadMarks`). |
| `MaglevStarts` | `EngineHost.startEngine` (app and headless) calls `nativeInit`, which runs `DebridJobs::load` (a `downloading` job becomes `ready`; its child download is in `needs_link` from `SecretsLost`), then `DebridAccounts.handTokensToEngine`. A key marked bad is not handed over. |
| `YouAddViaDebrid` | `nativeAddDebridTorrent` calls `DebridJobs::add`. |
| `YouAddWithMaglev` | `maglevEngine.addTorrent`, as today. |
| `LookupAnswers` | `DebridJobs::on_lookup` after `Client::look` (TorBox `checkcached`). |
| `Add` | `DebridJobs::begin_add` saves `sent` (the add does not go out when the save fails) and returns the job; the request goes out; `DebridJobs::on_added` saves the service's id and whether the add's own answer says the copy is Maglev's (TorBox `DUPLICATE_ITEM` and an AllDebrid id the list already held are not). In the model they are one action: the request goes out between them, outside the lock. |
| `AddRefused` | `DebridJobs::on_add_error` clears `sent` only for an answer that proves nothing was added, then `DebridJobs::on_error` (`Refused`); an unreadable or lost reply keeps `sent`. `DebridJobs::on_add_not_cached` for TorBox's `DOWNLOAD_NOT_CACHED`. |
| `LookUpCopy` | `DebridJobs::on_found` after `Client::find_copy` (TorBox `mylist`, AllDebrid `magnet/status`). A first by-hash lookup also runs before the first add. A copy is Maglev's only when an add was sent first; a copy met any other time, on any later lookup too, is never removed by Maglev. |
| `YouApprove`, `YouTryAgain` | `nativeDebridJobAction` with `fetch` or `retry` calls `DebridJobs::approve`, `DebridJobs::retry`. |
| `CloudFinishes`, `CloudFails` | The poller: `DebridJobs::step_cloud` calls `on_cloud_ready` or `on_error`. |
| `GetLink` | `DebridJobs::step_links`: starts a child link download marked secret (`Downloads::add` with `secret_link`), or calls `Downloads::refresh_url` on the one it has; `finish_links` moves the job to `downloading`. Wi-Fi only and VPN only hold the file downloads, not these calls. A child that ended in an error is handled here too: a dead link (404, 410, ...) is sent to `needs_link` by `Downloads::expire_link` and takes a fresh link through `refresh_url`, so the bytes already on disk are kept (same file, same size and validator rules); three dead links in a row stop the job; a network error gets one retry. |
| `BytesArrive`, `Finishes`, `LinkStops` | The existing link downloader, `http_dl/driver.rs`. `DebridJobs::step_children` reads the children: all finished moves the job on, one in `needs_link` moves it to `ready`. |
| `RemoveCopy` | `DebridJobs::step_remove` after `Client::remove` (TorBox `controltorrent` delete, AllDebrid `magnet/delete`), finding the id by hash first when only `sent` is saved. A copy Maglev did not add is never removed. A removal that fails for another reason is retried; a copy taken only to look never reaches the question until it is verified gone. |
| `TimePasses` | Only in the rejected design. |
| `YouUseMaglevInstead` | `nativeDebridToTorrent` calls `DebridJobs::hand_to_torrent`. The engine takes its own locks to add the torrent, so the store's lock is not held across that call (holding it deadlocked against the snapshot): the job is marked busy, so the poller does not step it; the phase is checked under the lock, the torrent is added, and under the lock again the job goes to `cancelling`. If a tap moved the job meanwhile, it is cancelled instead. With the poller held off, no step of the job can download in between, so the model's single step stays a faithful summary. |
| `YouCancel` | `nativeDebridJobAction` with `cancel` calls `DebridJobs::cancel`. |
| `Over` | No code. |

## What the model leaves out

- **Several torrents and files.** Jobs share only the account, whose states are all modelled. A job with several files starts one link download per file, and every rule applies to each one.
- **Choosing files.** When the add screen didn't have the file list, a ready job with more than one file waits for "Choose files" before `GetLink`. The choice is saved with the job. It is a guard on `GetLink` and changes no rule.
- **A service that doesn't answer, or answers 429.** For the rules, a slow service and no answer are the same thing: the job stays where it is, which TLC already tries. The code backs off, honouring `Retry-After`.
- **Real-Debrid's token refresh.** Its access token expires, but its refresh token lasts until you revoke the app. Rust refreshes once when a call answers "bad token". Only a refused refresh counts as revoked, so one refresh comes before the single "bad token" answer in `RevokedNeverLoops`.
- **The torrent removed on the service's website.** A fresh link then answers "not found", and the job ends as `failed` with "This torrent is no longer on `<service>`". For the rules that is `CloudFails`.
- **Refusals that aren't the account's fault.** Real-Debrid refuses some torrents by name (error 35), AllDebrid blocks VPN and server addresses (`NO_SERVER`), and TorBox refuses files over the plan's size. Each ends as `failed` or `limit` with its own message.
- **Rules for Wi-Fi, VPN, battery and schedule.** The file arrives as an ordinary link download, so the existing rules hold it.
- **Seeding.** A file from a debrid service has no peers to seed to. The row never offers seeding.
- **What the service charges.** Maglev never buys or upgrades anything. A plan limit ends as `limit` or `failed` with plain words.

## On a phone

The design's [phone test plan](../../handbook/designs/debrid.md#phone-test-plan) runs each counterexample against the shipped design on real TorBox and AllDebrid accounts:

1. **AddsAgain.** Send a magnet to AllDebrid and switch on airplane mode the moment you tap; switch it off. One copy appears on alldebrid.com, never two.
2. **AsksWithCopy.** Send a rare magnet to AllDebrid with "Ask" on. When the card asks, AllDebrid's magnet list is already empty.
3. **AutoSlot.** On TorBox free, send a rare magnet with "Ask" on. TorBox's list stays empty until you tap Fetch it on TorBox.
4. **CleansEarly.** Start a large file via TorBox with "Remove after download" on, pause it for 3 hours, resume. It continues; the torrent stays on TorBox until the file is done.
5. **RetriesBadToken.** Reset the TorBox key on torbox.app, add a torrent, restart Maglev twice. The debug log shows one "bad token" answer.
6. **StartsOver.** Pause a half-done file for 3 hours, resume. The bytes stay.
7. **KeepsJobs.** Disconnect while a torrent waits on TorBox. The row says "Removed" and nothing more reaches TorBox.
8. **FallsBack.** Wait an hour on a slow torrent on TorBox. Maglev's torrent engine never starts on its own.
