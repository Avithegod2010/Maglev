package com.maglev.engine.browser.filters

/**
 * Where a list's text lives on GitHub, for jsDelivr's copy (`cdn.jsdelivr.net/gh/<repo>@<commit>/<path>`), which is
 * only ever taken at a commit at least a day old (see [FilterFetch]).
 */
data class GitHubSource(val repo: String, val branch: String, val path: String)

/**
 * One filter list Maglev knows. [floor] is the fewest rules a downloaded copy may have, about 40% of what the list had
 * when this was written: far enough below normal that a real list never trips it, high enough that a page of HTML or a
 * list cut short does.
 */
data class FilterList(
    val id: String,
    val url: String,
    /** `standard` (ABP and uBlock Origin syntax) or `hosts`. */
    val format: String,
    /** The APK carries its text (assets/filters/<id>.txt) and it is on by default. */
    val bundled: Boolean,
    val github: GitHubSource?,
    val floor: Int,
    /** Taken through jsDelivr at a commit a day old before its own address is tried (see [FilterFetch.fetch]). */
    val pinnedFirst: Boolean = false,
    /**
     * False for a list only the APK carries: it is never downloaded, and an app update brings its new text. [url] then
     * only says where the text lives.
     */
    val refresh: Boolean = true,
)

/**
 * The lists in Settings › Filter lists. The ids are Maglev's own and never come from a list's address, so a copy of a
 * list served from anywhere else can never pass for one of these. Same ids and addresses as
 * scripts/build-filter-lists.js, which fetches the bundled texts at build time.
 */
object FilterCatalog {
    private const val UBO = "https://ublockorigin.github.io/uAssets/filters/"

    val builtIn: List<FilterList> = listOf(
        FilterList("easylist", "https://easylist.to/easylist/easylist.txt", "standard", true, GitHubSource("easylist/easylist", "gh-pages", "easylist.txt"), 30_000),
        FilterList("ubo-filters", "${UBO}filters.txt", "standard", true, GitHubSource("uBlockOrigin/uAssets", "master", "filters/filters.txt"), 8_000),
        FilterList("easyprivacy", "https://easylist.to/easylist/easyprivacy.txt", "standard", true, GitHubSource("easylist/easylist", "gh-pages", "easyprivacy.txt"), 20_000),
        FilterList("ubo-privacy", "${UBO}privacy.txt", "standard", true, GitHubSource("uBlockOrigin/uAssets", "master", "filters/privacy.txt"), 500),
        FilterList("ubo-badware", "${UBO}badware.txt", "standard", true, GitHubSource("uBlockOrigin/uAssets", "master", "filters/badware.txt"), 1_500),
        FilterList("ubo-unbreak", "${UBO}unbreak.txt", "standard", true, GitHubSource("uBlockOrigin/uAssets", "master", "filters/unbreak.txt"), 800),
        FilterList("ubo-quick-fixes", "${UBO}quick-fixes.txt", "standard", true, GitHubSource("uBlockOrigin/uAssets", "master", "filters/quick-fixes.txt"), 50),
        FilterList("hagezi-pro", "https://raw.githubusercontent.com/hagezi/dns-blocklists/main/adblock/pro.txt", "standard", true, GitHubSource("hagezi/dns-blocklists", "main", "adblock/pro.txt"), 90_000),
        // Maglev's own rules (sign-in pop-ups, "open in app" banners). Untrusted like every list outside [trustedIds]: plain network and cosmetic rules.
        // Only the APK carries it, so its rules are the ones reviewed and released with the app; it changes with app updates.
        FilterList("maglev-fixes", "https://github.com/Kaos599/Maglev/blob/main/modules/maglev-engine/filters/maglev-fixes.txt", "standard", true, null, 5, refresh = false),
        FilterList("stevenblack", "https://raw.githubusercontent.com/StevenBlack/hosts/master/hosts", "hosts", false, GitHubSource("StevenBlack/hosts", "master", "hosts"), 20_000),
    )

    /**
     * The lists whose rules may inject a scriptlet that needs the trusted permission: the five uBlock Origin lists Maglev
     * ships, by id. A list the user adds, or any list under another id, never gets it. These five are fetched at run time
     * from uBO's own hosts over HTTPS and are not pinned, so whoever controls those hosts controls their rules. What
     * limits the damage is the build: it converts only a reviewed allowlist of privileged scriptlets (cookies, storage
     * items, JSON constants, clicks), none of which can add markup or script or rewrite a response
     * (`TRUSTED_ALLOWED` in scripts/build-filter-resources.js).
     */
    val trustedIds: Set<String> = setOf("ubo-filters", "ubo-privacy", "ubo-badware", "ubo-unbreak", "ubo-quick-fixes")

    /** A catalog list's id: `ubo:` and uBlock Origin's id lower-cased. The prefix is what keeps it apart from every id above. */
    private val CATALOG_ID = Regex("^ubo:[a-z0-9_-]{1,64}$")

    /** The fewest rules a list from uBlock Origin's catalog may have: they range from a few dozen rules to hundreds of thousands. */
    private const val CATALOG_FLOOR = 10

    /**
     * A list from uBlock Origin's catalog, which the user switched on: downloaded on the phone, never shipped. Never
     * trusted ([trustedIds] holds five fixed ids and none starts with `ubo:`), so its rules can't inject a privileged
     * scriptlet. Null when the id isn't of the catalog's shape, or the address isn't https on a public host, or the format is unknown.
     */
    fun catalog(id: String, url: String, format: String): FilterList? {
        if (!CATALOG_ID.matches(id) || !isPublicHttpsAddress(url)) return null
        if (format != "standard" && format != "hosts") return null
        return FilterList(id, url, format, false, githubOf(url), CATALOG_FLOOR, pinnedFirst = true)
    }

    private val PUBLIC_AUTHORITY = Regex("^https://([^/?#]*)(?:[/?#].*)?$", setOf(RegexOption.IGNORE_CASE, RegexOption.DOT_MATCHES_ALL))
    private val HOST_SHAPE = Regex("^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$")

    /**
     * Whether [url] may be downloaded from: https on a public host name. The catalog and every redirect hop are
     * third-party input, so none may point the phone at its own network or another app: no IP address in any spelling,
     * no `localhost`, `.local` or `.internal` name, no `user@` part, no port but 443, and no host without a dot.
     * Mirrors `isPublicHttpsAddress` in utils/filters/uboCatalog.ts.
     */
    fun isPublicHttpsAddress(url: String): Boolean {
        if (url.length > 2048 || url.any { it.isWhitespace() || it == '\\' }) return false
        val authority = PUBLIC_AUTHORITY.find(url)?.groupValues?.get(1) ?: return false
        if (authority.contains('@') || authority.contains('[')) return false
        val colon = authority.indexOf(':')
        val port = if (colon == -1) "" else authority.substring(colon + 1)
        if (port.isNotEmpty() && port != "443") return false
        val host = (if (colon == -1) authority else authority.substring(0, colon)).lowercase().removeSuffix(".")
        if (!HOST_SHAPE.matches(host) || !host.contains('.') || host.contains("..")) return false
        if (host == "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal")) return false
        // An address in any spelling (1.2.3.4, 2130706433, 0x7f.1) ends in a number; no real top-level domain does.
        val tld = host.substring(host.lastIndexOf('.') + 1)
        if (tld.all { it in '0'..'9' } || (tld.startsWith("0x") && tld.drop(2).all { it in '0'..'9' || it in 'a'..'f' })) return false
        return true
    }

    /** Whether a list's rules may inject a scriptlet that needs the trusted permission. */
    fun isTrusted(id: String): Boolean = id in trustedIds

    val bundledIds: Set<String> = builtIn.filter { it.bundled }.map { it.id }.toSet()

    /** Lists the blocked page names first when several hold a rule for the same address: the most specific reason. */
    val reasonOrder: List<String> = listOf("ubo-badware", "easyprivacy", "ubo-privacy", "easylist", "ubo-filters", "ubo-quick-fixes", "ubo-unbreak", "maglev-fixes", "hagezi-pro", "stevenblack")

    /** The fewest rules a list address added before 1.4 may have: these were hosts files, often short. */
    private const val CUSTOM_FLOOR = 10

    fun builtIn(id: String): FilterList? = builtIn.firstOrNull { it.id == id }

    /** A list address added before 1.4: a hosts file, as Maglev always read them. */
    fun custom(id: String, url: String): FilterList = FilterList(id, url, "hosts", false, githubOf(url), CUSTOM_FLOOR)

    /**
     * The repository, branch and path of a file on raw.githubusercontent.com, in both raw forms (`<ref>/<path>` and
     * `refs/heads/<ref>/<path>`), or null for any other address.
     */
    fun githubOf(url: String): GitHubSource? {
        val m = Regex("^https://raw\\.githubusercontent\\.com/([^/]+)/([^/]+)/(.+)$", RegexOption.IGNORE_CASE).find(url.trim()) ?: return null
        val (user, repo, rest) = m.destructured
        val parts = rest.split('/')
        val (ref, path) = if (parts.size >= 4 && parts[0] == "refs" && (parts[1] == "heads" || parts[1] == "tags")) {
            parts[2] to parts.drop(3).joinToString("/")
        } else if (parts.size >= 2) {
            parts[0] to parts.drop(1).joinToString("/")
        } else {
            return null
        }
        if (ref.isEmpty() || path.isEmpty() || path.contains('?') || path.contains('#')) return null
        return GitHubSource("$user/$repo", ref, path)
    }
}
