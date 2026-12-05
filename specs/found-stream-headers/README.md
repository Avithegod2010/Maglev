# Which User-Agent a found stream is fetched with

When you tap a stream in the browser's Found tray, the stream sheet probes the link, shows the qualities, and Start downloads it. Some video hosts bind the playlist link's token to the exact User-Agent that loaded the player frame. Any other User-Agent gets HTTP 403, even with the right Referer and cookies. One host also binds the Accept-Language header the WebView sent with the player page. Maglev's own requests never send that header, so every captured User-Agent can be refused even when one of them is the right one. The WebView can send a page's requests with more than one User-Agent (the request header, the frame's `navigator.userAgent`, the WebView setting), and Maglev cannot tell in advance which one the site bound the token to. It may be none of the ones it saw.

So the probe tries each User-Agent it captured, once each, and moves on only when the site refuses. When all are refused, Maglev reads the player frame again itself, once, and probes the fresh link that page holds. A playlist on another site is requested with only the player's origin as Referer, the browsers' default. That origin's root is the home page, with no player in it, so in that case Maglev reads the tab's page and the player iframes in it instead. The model checks that this never loops, never gives up while a working pair exists, and that Start downloads with the exact link and User-Agent that worked.

Check it:

```bash
node scripts/check-models.js specs/found-stream-headers
```

## Goal

A stream the browser found downloads on the first tap whenever some request Maglev can make gets a 2xx, and otherwise shows "The site refused this link" after a short, fixed number of tries.

## States

The chart shows the design that ships (`FoundStreamHeaders.cfg`). "Refused" means HTTP 401 or 403.

```mermaid
stateDiagram-v2
  state "Reading the stream (User-Agent k)" as Probing
  state "Reading the page again" as Reread
  state "Reading the fresh link" as Fresh
  state "Qualities shown" as Ready
  state "The site refused this link" as Error
  state "Downloading" as Downloading
  [*] --> Probing: you tap a found stream (k = 1)
  Probing --> Ready: 2xx
  Probing --> Probing: refused, k + 1 [another candidate left]
  Probing --> Reread: refused [no candidate left]
  note right of Reread: the Referer page, or the tab's page and its iframes when the Referer is only an origin
  Reread --> Fresh: the page holds a fresh link
  Reread --> Error: no link in the page
  Fresh --> Ready: 2xx
  Fresh --> Error: refused
  Error --> Probing: you tap Try again (k = 1)
  Ready --> Downloading: you tap Start (same link, same User-Agent)
```

## Rules

| Rule | In plain words |
|---|---|
| `DownloadUsesProbedPair` | Start downloads with exactly the link and User-Agent the probe got a 2xx with. If that was the fresh link, the download uses the fresh link. |
| `BoundedTries` | One round sends at most one probe per captured User-Agent plus one for the fresh link, and never the same link and User-Agent twice. No loop. Try again starts a new round with the same bound. |
| `RefreshLast` | Maglev reads the player frame again only after every captured User-Agent was refused, and probes the fresh link only after that. |
| `KeepsRefererAndCookies` | Every probe, and the re-read of the player frame, carries the item's Referer, Origin and cookies. |
| `FindsItWhenPossible` | If the bound User-Agent is one the browser captured, or the re-read finds a fresh link, the round ends with the qualities shown, never with the error. |
| `ErrorIsFinal` | "The site refused this link" shows only after every candidate and the fresh link were refused, or the page had no link. The sheet never stays on "Reading" with nothing left to try (TLC's deadlock check covers that). |
| `TypeOK` | Every variable holds the kind of value its comment promises. |

## Designs tried

Each `.cfg` uses three User-Agents, keeps up to two per found item, and lets TLC pick the site's bound User-Agent and whether a re-read works.

| Design | What it did | Result |
|---|---|---|
| `FoundStreamHeaders.cfg` | Try each captured User-Agent in order on 401/403, once each. When all are refused, read the player frame again natively, once, and probe the fresh link with the same User-Agent. Start uses the pair that got a 2xx. | All rules hold in all 444 reachable states. |
| `FirstUaWins.cfg` | Maglev 1.1.2: keep the first User-Agent seen for the item, probe once with it, no retry and no re-read. | `FindsItWhenPossible` breaks in 2 steps: the browser saw User-Agents `a` then `b`, the site bound the token to `b`. The probe sends `a`, gets 403, and the sheet shows the error although `b` would have worked. |
| `RetryForever.cfg` | On 401/403 try the next User-Agent, wrapping round to the first, and never give up. | `BoundedTries` breaks in 2 steps: with one captured User-Agent that the site refuses, the probe sends the same request again, and would keep doing so. |
| `RereadReferer.cfg` | The first version of this fix: the re-read reads the item's Referer as it is. When that is only the player's origin, it reads the site's home page. | `FindsItWhenPossible` breaks in 3 steps: the Referer is only an origin, the one captured User-Agent is refused, the re-read reads the home page and finds no link, and the sheet shows the error although the player page in the tab holds a fresh link. This is what Android 16 showed for issue #169. |
| `DownloadDefaultUa.cfg` | The probe tries the candidates as above, but Start sends the item's first User-Agent. | `DownloadUsesProbedPair` breaks in 3 steps: `a` is refused, `b` gets a 2xx and the qualities show, you tap Start, and the download goes out with `a` and gets 403. |

## Actions and the code they stand for

| Action | Code |
|---|---|
| `Init` (the captured User-Agents) | `MaglevBrowserView.kt` `noteNetwork` captures the request's User-Agent header, or the WebView's `currentUserAgent` when there is none. The fix keeps every distinct one per item, up to a small cap, in a new `userAgents` list on `FoundItem` (`modules/maglev-engine/src/MaglevBrowser.tsx` and `FoundClassifier.kt`), instead of only the first. The player frame's own `navigator.userAgent` and the WebView setting join the list. `FoundTracker.add` and `mergeFound` in `components/browser/foundFilter.ts` merge the lists instead of keeping the first value. A playlist found by its response type (`onSniffMessage`) takes the User-Agent and Referer its own request carried, looked up in `RecentRequestHeaders`, so it enters the same list. |
| `SheetProbesCandidate` | `components/browser/StreamSheet.tsx`, the probe effect: calls `probeStream` with `downloadHeaders(...)` for one candidate, and goes on to the next candidate only when the result's `httpStatus` is 401 or 403. |
| `MaglevRereadsFrame` | `resolveFreshStreamLink` (`StreamLinkRefresh.kt`, called from `components/browser/streamProbe.ts`): fetches the item's player frame (its `referer`, for example the `/e/<id>` page) natively with one User-Agent and the item's cookies, then up to 3 of its iframes on the player's site, unpacks the page's scripts, and returns a playlist link with the same path, plus the User-Agent it used. When the `referer` is only an origin (`originOnly`) it reads the tab's page instead (`ReadPage`). |
| `SheetProbesFreshLink` | `StreamSheet.tsx`: one more `probeStream` call for the link the re-read returned, with the User-Agent the re-read used. |
| `SheetShowsRefused` | `StreamSheet.tsx` sets the error phase with the refused message from `probeErrorView`. |
| `YouTryAgain` | Try again in `StreamSheet.tsx` bumps `tries`, which starts a new probe round from the first candidate. |
| `YouStart` | `StreamSheet.tsx` `start`: passes the link and User-Agent that got the 2xx to `downloadHeaders` and `startDownload`, instead of `it.url` and `it.userAgent`. |
| `Downloading` | The download runs in the engine (`driver.rs` sends the given User-Agent on the playlist, key and segment requests). No sheet code runs. |
| Every probe's headers | `components/browser/FoundDownload.tsx` `downloadHeaders`: Referer, Origin and cookies come from the item for every candidate; only the User-Agent changes between tries. |

## On a phone

On Android 16:

1. Open `https://lplaygo.com/d/yzip3nvuot20` (from issue #169) in Maglev's browser and play the video.
2. Open the Found tray and tap the `master.m3u8` stream. The sheet shows the qualities, not "The site refused this link".
3. Pick a quality and tap Start. The download completes, and the file plays in Maglev and in the system player.
4. On a normal HLS site that already worked before this change, tap a found stream. The qualities show on the first try, with no visible delay from extra probes.

## What the model leaves out

- Failures other than 401/403 (timeouts, 5xx, bad playlists). They end the round with their own error, as before; they never trigger another User-Agent.
- More User-Agents than the cap. If the browser sees more distinct ones, the extra ones are dropped, and the bound one could be among them. The re-read is the fallback for that case.
- The site changing between rounds, for example a token that expires while the sheet is open. Try again starts a new bounded round against whatever the site says then.
- Several found items or several sheets at once. Each sheet runs its own round for its own item.
- The download's later requests (variant playlist, key, segments). They carry the same token and need the same User-Agent, which `DownloadUsesProbedPair` gives them.
- How the re-read finds the playlist link inside the page. The model only asks whether it found one that works with the User-Agent it used.
