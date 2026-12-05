# Per-site redirect blocking

The switch is off by default. Turning it on blocks automatic cross-site hops from the selected site, including its subdomains. A direct tap and a same-site hop still follow the usual rules. A later server hop gets its own decision. The same rule covers automatic jumps to other apps and cross-site web fallbacks from app links. A deliberate tap can still request an app. The browser records the blocked destination and can open that GET address once without saving a preference. A private tab holds the action in memory.

| Model action | Code |
|---|---|
| SetRule | Site settings and Browser → Blocking → Sites with their own setting update the site keys in `redirectBlockHosts`. |
| Navigate | `NavRules.blocksRedirect` checks the sending site and destination. The WebView carries the last allowed request as the source of the next server hop. |
| AppHandoff | Automatic app launches follow the site rule before the app is opened. A web fallback is a separate navigation. |
| OpenOnce | `followRedirect` loads the blocked GET address. The next hop still goes through the normal checks. |
| Save, Remove | Site settings saves the host pair. The site manager removes a pair without changing the rest of the site's rules. |

The model distinguishes hosts from sites and advances the current host only when a hop is allowed. `AllowsServer.cfg` gives a server hop the earlier tap's permission and fails the block rule. `MatchesHost.cfg` uses exact host matching and fails on a subdomain. The two app-link configurations fail when the rule skips either the app launch or its web fallback. The model leaves URL parsing, Android's callback details and the existing pop-up controls to their own checks.

See the [blocked redirect chooser](../redirect-chooser/) for choosing among destinations.

Saved exceptions cover a single sending and receiving host pair; a leading "www." is ignored on both sides and any other subdomain must match exactly. An allowed pair also skips the cross-site hold for an untapped script navigation between the two hosts. Removing a site rule drops its pairs. Open once keeps the saved list unchanged.
