# What's new after an update

After Maglev updates, a plain launch may show one card describing the newest features between the version you last saw and the version now installed. A share, magnet, file or deep link makes the launch not plain, so the card waits. The model checks that the card never opens over a shared link, never repeats for the same version, and never shows on a first install.

Check it:

```bash
node scripts/check-models.js specs/whats-new
```

## States

```mermaid
stateDiagram-v2
  state "Onboarding" as Onboarding
  state "Plain launch" as Plain
  state "Launch with a link" as Linked
  state "Card open" as Card
  state "App closed" as Closed
  [*] --> Onboarding
  Onboarding --> Plain: onboarding ends, lastSeen = installed
  Plain --> Linked: a link or share arrives
  Linked --> Linked: the card waits
  Plain --> Card: newer version, setting on
  Plain --> Plain: newer version, setting off (lastSeen moves on)
  Card --> Plain: Not now / Try it / Notes (lastSeen = installed)
  Plain --> Closed: home, then Android closes Maglev
  Linked --> Closed: home, then Android closes Maglev
  Card --> Closed: home, then Android closes Maglev
  Closed --> Plain: reopen with no link
  Closed --> Linked: reopen with a link
  Closed --> Closed: a newer version is installed
```

## Rules

| Rule | In plain words |
|---|---|
| `PlainLaunchOnly` | The card only opens on a launch that did not take a link. |
| `ShownOnlyForNewer` | The card only opens for a version newer than the one last seen. |
| `CardNeedsOnboarding` | A first install is covered by onboarding and never gets the card. |
| `ShownOnlyWhenEnabled` | Turning the setting off stops the card. |
| `DecisionRecorded` | Closing the card, or moving on without one, records the installed version. |
| `TypeOK` | Every variable holds the kind of value its comment promises. |

## Designs tried

| Design | What it did | Result |
|---|---|---|
| `WhatsNew.cfg` | The shipped design: the card opens only on a plain launch. | All rules hold in all 43 reachable states. |
| `Disabled.cfg` | The setting is off: no card, but `lastSeen` still moves to the installed version. | All rules hold in all 41 reachable states. |
| `OpensOnShare.cfg` | A rejected design: the card ignores how the visit started. | `PlainLaunchOnly` breaks in 6 steps. You finish onboarding, go home, Android closes Maglev, a newer version is installed, you open a shared link, and the card opens on top of it. |

## Actions and the code they stand for

| Action | Code |
|---|---|
| `YouFinishOnboarding` | `app/onboarding.tsx` sets `onboarded` and calls `setLastSeenVersion` |
| `YouOpenPlain`, `YouOpenWithLink` | `components/HighlightSheet.tsx` `usePlainLaunch`: `Linking.getInitialURL`, `sharedLaunchFlag` and `utils/highlights.ts` `isPlainLaunch` |
| `YouShareWhileFront` | `components/HighlightSheet.tsx` `usePlainLaunch`: the `Linking` `url` listener and `onSharedLinkTaken` |
| `HighlightShows` | `components/HighlightSheet.tsx` effect: `highlightPlan(...).show`, then `setShown` |
| `AdvanceSilently` | `components/HighlightSheet.tsx` effect: `plan.advanceSilently`, then `setLastSeenVersion(INSTALLED)` |
| `YouCloseHighlight` | `components/HighlightSheet.tsx` `close`, called by `tryIt`, `notes` and the dialog's Not now |
| `YouGoHome`, `AndroidKillsMaglev`, `YouOpenAfterKill`, `YouReturnPlain`, `YouReturnWithLink` | Android and `AppState`. No Maglev code runs for the kill; the app's next start calls `usePlainLaunch` again. |
| `YouUpdate` | The update installs while Maglev is closed; the next start reads `Constants.expoConfig.version` |

## What the model leaves out

- The card's entrance and exit animation. It does not change whether the card opens.
- The actual highlight table and version parsing. The model uses small whole numbers for versions; `utils/highlights.ts` has the string parsing and is covered by `test-highlights`.
- A link that arrives after the card is already open. `openedOnPlain` records how the card opened, so a later link does not change that; the rule is about opening over a link, not closing on one.
- The 800 ms wait after returning to the foreground. The model treats the return as plain or linked; the wait only helps catch a late link event.
- Patch releases. The code ignores the patch on purpose, so `1.5.1` compares equal to `1.5`; the model uses major.minor numbers only.
- More than one link, or a link from each entry point. One flag is enough for the rule.
