# Debrid: download a torrent through your own account

A debrid service (TorBox, Real-Debrid, AllDebrid) downloads a torrent on its own servers, then gives you a direct link, so the file arrives at full speed even when the torrent has few peers (issue #286). Debrid is optional and off by default. The account is yours: you connect it in Settings, and Maglev stays free and works the same without one.

Five things can go wrong, and the model checks each:

- The service doesn't have the torrent yet. Fetching it takes one of your account's active slots (TorBox free has one).
- The account stops working: you revoked it on the website, the service rotated the key, or the token can't be refreshed.
- The direct link expires halfway through the file, or stops working when your phone changes network (Real-Debrid allows one IP at a time).
- You disconnect the account while a download is running.
- The torrent engine and the service download the same torrent.

Check it:

```bash
node scripts/check-models.js specs/debrid
```

## States

One torrent sent to a debrid service. The chart shows the design to build (`Debrid.cfg`). `<service>` is the connected service's name, for example TorBox.

```mermaid
stateDiagram-v2
  state "Checking <service>…" as Checking
  state "<service> doesn't have this yet (Wait for it / Download with Maglev)" as Ask
  state "Your <service> account is busy (Try again)" as Limit
  state "Waiting for <service> · 42%" as Cloud
  state "<service> couldn't fetch this torrent" as Failed
  state "Getting a link…" as Ready
  state "Downloading via <service>" as Downloading
  state "Sign in to <service> again" as SignIn
  state "Downloaded" as Done
  state "Removed, or handed to Maglev's downloader" as Cancelled

  [*] --> Checking: you pick "Download via <service>" on Add torrent
  Checking --> Ready: the service already has it
  Checking --> Ask: it doesn't (setting "Ask")
  Checking --> Cloud: it doesn't (setting "Always wait there")
  Checking --> Limit: every slot or today's adds are used
  Ask --> Checking: you tap Wait for it on <service>
  Limit --> Checking: you tap Try again
  Cloud --> Ready: the service finishes
  Cloud --> Failed: dead torrent, too big, refused
  Ready --> Downloading: Maglev gets a direct link
  Downloading --> Ready: link expired, network changed, or Maglev restarted
  Downloading --> Done: all bytes arrive
  Checking --> SignIn: "bad token"
  Cloud --> SignIn: "bad token"
  Ready --> SignIn: "bad token"
  SignIn --> Checking: you sign in again
  Ask --> Cancelled: Download with Maglev, or Cancel
  Limit --> Cancelled: Download with Maglev, or Cancel
  Failed --> Cancelled: Download with Maglev, or Remove
  SignIn --> Cancelled: Download with Maglev, or Cancel
  Cloud --> Cancelled: Download with Maglev, Remove, or Disconnect
```

The direct link needs no token, so a revoked account does not stop a file that is already downloading. It only stops at the next call to the service, for example the next fresh link.

## Rules

Each rule is an invariant in `Debrid.tla`. TLC checks it in every state it can reach.

| Rule | In plain words |
|---|---|
| `OnlyConnectedService` | Nothing reaches a debrid service unless you connected an account with it: no magnet, no token, no call. |
| `NoSlotWithoutTap` | The service fetches a torrent it didn't have only after you tap "Wait for it on `<service>`", or chose "Always wait there" in Settings. |
| `RevokedNeverLoops` | A revoked or expired token gets one "bad token" answer, then the job waits for "Sign in again". Maglev doesn't keep calling. |
| `ResumeNotRestart` | A fresh link continues the file when the server supports Range. It never starts the file over. |
| `DisconnectForgets` | After Disconnect, no copy of the token is left, in storage or in memory, and no job runs on the account. |
| `NoDoubleDownload` | The torrent engine and the service never both download the same torrent. "Download with Maglev instead" cancels the debrid job first. |
| `TypeOK` | Every variable holds the kind of value its comment promises. |

## Designs tried

| Design | What it did | Result |
|---|---|---|
| `Debrid.cfg` | Ask before using a slot, stop on a bad token, refresh links in place, forget the token on Disconnect. | All rules hold in all 356 reachable states. |
| `AutoSlot.cfg` | A torrent the service doesn't have starts downloading there without asking. | `NoSlotWithoutTap` breaks in 3 steps: you connect, add a torrent the service doesn't have, and it takes your only free slot without a tap. |
| `RetriesBadToken.cfg` | A "bad token" answer is treated like a network error and tried again later. | `RevokedNeverLoops` breaks in 5 steps: you connect, revoke the app on the website, add a torrent, and Maglev asks with the dead token twice. That is how a client gets an IP blocked. |
| `StartsOver.cfg` | An expired link removes the download and adds it again with the new link. | `ResumeNotRestart` breaks in 7 steps: half a 20 GB file is thrown away because a link expired. |
| `KeepsJobs.cfg` | Disconnect deletes the stored token, but running jobs keep going on the copy in memory. | `DisconnectForgets` breaks in 2 steps: you connect and disconnect, and the engine still holds the token. |
| `FallsBack.cfg` | While the service is slow, Maglev's torrent engine starts on the same torrent to help. | `NoDoubleDownload` breaks in 4 steps: the same torrent downloads twice, and the second copy lands beside the first. |

## Actions and the code they stand for

None of this code exists yet. The table is the plan; the PR that builds it fills in function names.

| Action | Planned code |
|---|---|
| `YouConnect` | `app/settings/debrid.tsx` → `maglevEngine.debridConnectStart(service)` and `debridConnectPoll`, or `debridSaveKey` for a pasted key. Kotlin `debrid/DebridAccounts.kt` runs the device-code or PIN flow, stores the token (Keystore-backed), and calls `NativeCore.nativeSetDebridToken`. JS never receives the token. Sign in again after a revoke takes the same path. |
| `YouDisconnect` | `DebridAccounts.disconnect`: deletes the stored token, calls `nativeSetDebridToken(service, "")`, and Rust cancels that service's jobs in the same call. |
| `ServiceRevokes` | The service does this. No Maglev code runs. |
| `YouAddViaDebrid`, `YouAddWithMaglev` | `app/add-torrent.tsx`: a "Download with" choice (Maglev, or the connected service). Debrid calls `maglevEngine.addDebridTorrent(source, {service, onlyFiles, folder})` → `nativeAddDebridTorrent`. |
| `CheckAnswers`, `AccountFull` | Rust `debrid/machine.rs` (a pure `step(state, event)` like `http_dl/machine.rs`) with `debrid/service/{torbox,realdebrid,alldebrid}.rs` behind one trait. TorBox: `checkcached`, then `createtorrent`. Real-Debrid and AllDebrid have no cache check: `addMagnet` or `magnet/upload`, select files, read the first status. |
| `YouApprove`, `YouTryAgain` | `approveDebridWait(jobId)`, `retryDebridJob(jobId)` from the card or the detail screen. |
| `CloudFinishes`, `CloudFails` | The Rust poll of the service status (`torrents/info`, `mylist`, AllDebrid `magnet/status` with its live counter). It runs while the engine runs, and `DebridWaitWorker.kt` (WorkManager, every 15 minutes with a network, like `ResolveRetryWorker`) wakes the engine while a job waits and Maglev is closed. |
| `TimePasses` | Only in the rejected design. |
| `GetLink` | Rust asks for the direct link (`unrestrict/link`, `requestdl` without `redirect`, `link/unlock`) and starts a link download marked secret, or calls `refreshDownloadUrl` on the one it already started. The link is never saved, so a restart goes to `needs_link` (`SecretsLost`) and the job fetches a fresh one without a "Paste new link" button. |
| `BytesArrive`, `Finishes` | The existing link downloader, `http_dl/driver.rs`. |
| `LinkStops` | `http_dl` reports `needs_link` with `LINK_EXPIRED` or `LINK_REFUSED` (a 403 or 404 from the file server). The debrid job sees its download there and goes back to `ready`. |
| `YouUseMaglevInstead` | `debridToTorrent(jobId)`: in one Rust call, cancel the job, delete it from the service, then `addTorrent` with the same source and file choice. |
| `YouCancel` | `cancelDebridJob(jobId)`, also removing the torrent from the service so it frees the slot. |
| `Over` | No code. |

## What the model leaves out

- **Several torrents and files.** Jobs share only the account, and the account's states are all modelled. A job with several files starts one link download per file, and every rule above applies to each one.
- **A service that doesn't answer, or answers 429.** For the rules, a slow service and no answer are the same thing: the job stays where it is, which TLC already tries. The code backs off, honouring `Retry-After`.
- **Real-Debrid's token refresh.** Its access token expires, but its refresh token lasts until you revoke the app. Kotlin refreshes once when Rust reports "bad token". Only a refused refresh counts as revoked, so one refresh comes before the single "bad token" answer in `RevokedNeverLoops`.
- **Refusals that aren't the account's fault.** Real-Debrid refuses some torrents by name (error 35, HTTP 451, since May 2026), some networks (error 22, and VPN ranges), and AllDebrid blocks VPNs and servers. Each one ends as `failed` with its own message, which the model covers.
- **Rules for Wi-Fi, VPN, battery and schedule.** The file arrives as an ordinary link download, so the existing rules hold it. Service calls follow "Wi-Fi only" and "VPN only" too.
- **Seeding.** A file from a debrid service has no peers to seed to. The row never offers seeding.
- **What the service charges.** Maglev never buys or upgrades anything. A plan limit ends as `limit` or `failed` with the service's own words.

## On a phone

These need a real account. A TorBox free account covers steps 1 to 6.

1. Settings → Debrid accounts → TorBox → Sign in. Open the page, enter the code, approve. The row says "Connected as `<name>`".
2. Add a popular magnet (for example a Linux ISO) and pick "Download via TorBox". The card goes from "Checking TorBox…" to "Downloading via TorBox" at full speed.
3. Add a rare magnet. The card asks "TorBox doesn't have this yet". Tap Download with Maglev: the torrent engine starts and TorBox's list stays empty.
4. Start a large file via TorBox, then turn on airplane mode for 2 minutes and turn it off. The file continues from where it was, with no new row.
5. While a file downloads, revoke the key on torbox.app. The file finishes. Add another torrent: the card says "Sign in to TorBox again", once, and the debug log shows one "bad token" answer.
6. Settings → Debrid accounts → TorBox → Disconnect while a torrent waits on TorBox. The card says "Removed" and nothing more reaches TorBox.
7. With Real-Debrid, switch from Wi-Fi to mobile data during a download. The file continues after "Getting a link…".
