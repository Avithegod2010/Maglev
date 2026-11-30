# Per-site redirect blocking

The switch controls automatic redirects from a site. The browser blocks redirects to another site when a configured site sends an HTTP redirect or starts a navigation without a trusted tap. The existing browser rules handle everything else. The native view reports every blocked redirect with the site that sent it.

| Model action | Code |
|---|---|
| Toggle | Site settings switches the host in `redirectBlockHosts`. Browser preferences save the list and open tabs receive it as a view prop. |
| Navigate | `NavRules.blocksRedirect` makes the decision in `MaglevBrowserView.shouldOverrideUrlLoading` using the source host, destination site and tap trust. |

The model treats each site as one name and each navigation callback as one hop. It omits WebView, URL parsing and the pop-up rules the browser already applies. The passing design checks that both kinds of automatic cross-site redirect are blocked on opted-in sites and that the switch leaves other navigation to the existing rules. Allowing server redirects breaks the first rule when a configured site responds with an HTTP redirect.
