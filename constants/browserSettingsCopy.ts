/**
 * Copy for Settings › Browser: the hub, its section screens and the site lists.
 * Kept apart from copy.ts so the browser settings land in one place. Titles are the visible labels the settings
 * search index matches (utils/settingsIndex.ts).
 */
import type { BrowserPrefs, PopupPolicy } from '../utils/prefs/browser';
import type { SearchEngine } from '../utils/browserUrl';

export type HubSection = 'general' | 'startPage' | 'privacy' | 'blocking' | 'media' | 'advanced';

export const searchEngineNames: Record<SearchEngine, string> = {
  duckduckgo: 'DuckDuckGo',
  google: 'Google',
  bing: 'Bing',
  brave: 'Brave',
};

const popupShort: Record<PopupPolicy, string> = { ask: 'Ask', block: 'Block', allow: 'Allow' };

export const browserSettingsCopy = {
  hubTitle: 'Browser',
  sections: {
    general: 'General',
    startPage: 'Start page',
    privacy: 'Privacy and site data',
    blocking: 'Blocking',
    blocklists: 'Block lists',
    media: 'Downloads and media',
    advanced: 'Advanced',
  },
  /** Hub group headers, then the section headers on each screen. */
  groups: { browsing: 'Browsing', privacySafety: 'Privacy and safety', downloads: 'Downloads', pages: 'Your pages', more: 'More' },
  headers: {
    searchEngine: 'Search engine',
    textSize: 'Text size',
    pages: 'Pages',
    ads: 'Ads',
    popups: 'Pop-ups and redirects',
    history: 'History',
    cookies: 'Cookies and site data',
    blankTab: 'On a blank tab',
    foundFiles: 'Found files',
    streams: 'Video streams',
    security: 'Security',
    blockList: 'Block list',
    listAddresses: 'List addresses',
  },
  /** One line under each pop-up choice. */
  popupLines: {
    ask: 'A card asks before a pop-up opens.',
    block: 'Pop-ups never open. Site settings and Blocked pop-ups count them.',
    allow: 'Pop-ups open in a new tab.',
  },
  textPreview: 'The quick brown fox jumps over the lazy dog.',
  privacy: {
    blockCookies: 'Block cookies from other sites',
    blockCookiesSubtitle: 'Stops other sites from following you across pages.',
  },
  advanced: {
    httpsFirst: 'Try https first',
    httpsFirstSubtitle: 'Opens the secure version of a site when there is one.',
  },
  general: {
    desktopSite: 'Desktop site by default',
    desktopSiteSubtitle: 'Ask sites for their desktop version by default.',
    engineCaption: 'Used when you type words instead of an address.',
  },
  startPage: {
    showFrequent: 'Show often visited sites',
    showFrequentSubtitle: 'Sites you open most, from your history.',
    showBookmarks: 'Show bookmarks',
    showBookmarksSubtitle: 'Your saved pages, shown as tiles.',
    caption: 'Recent pages still show below the start page when history is saved.',
    allHidden: { title: 'Start page is empty', body: 'Turn a section back on under Start page in Browser settings.' },
  },
  blocking: {
    blocklists: 'Block lists',
    blocklistsSubtitle: 'Where the ad and tracker lists come from, and when they were updated.',
    adSites: 'Sites allowed to show ads',
    redirectSites: 'Sites with redirects blocked',
  },
  redirects: {
    addSite: 'Add site',
    addHint: 'Enter the address of the site sending you elsewhere.',
    invalidSite: 'Enter a website address.',
    empty: { title: 'No sites added', body: 'Sites where you block automatic redirects show up here.' },
    remove: (host: string) => `Stop blocking redirects from ${host}`,
  },
  blocklists: {
    unavailable: "The block list isn't available in this build.",
    addressesCaption: 'Lists load over https and merge into one. Press Update now to fetch them.',
  },
  media: {
    hideSmall: 'Hide small files in Find videos',
    hideSmallSubtitle: 'Hides video and audio under 1 MB and images under 50 KB in the list of found files.',
    streamQuality: 'Video quality for streams',
    streamQualityCaption: 'Ask lets you pick a quality each time you start a stream.',
    qualities: { best: 'Best', '1080': '1080p', '720': '720p', ask: 'Ask' },
  },
  sites: {
    search: 'Search sites',
    noMatch: 'No sites match',
    noMatchBody: 'Try another part of the address.',
    popupEmpty: { title: 'No sites allowed', body: 'Sites you let open pop-ups show up here.' },
    blockInstead: 'Block instead',
  },
  popupCard: {
    block: 'Block',
    allowOnce: 'Allow once',
    alwaysAllowShort: 'Always allow',
    alwaysAllow: (host: string) => `Always allow on ${host}`,
    /** The 5 s notice after Block. */
    blockedOn: (host: string) => `Pop-ups blocked on ${host}`,
    undo: 'Undo',
  },
  /** The site's pop-up choice in the ⋮ page menu. */
  popupSite: {
    ask: 'Ask',
    allow: 'Allow',
    block: 'Block',
    hint: { ask: 'Asks each time', allow: 'Always allowed here', block: 'Always blocked here' },
  },
  blockedPopups: {
    title: 'Blocked pop-ups',
    row: 'Blocked pop-ups',
    none: 'None',
    empty: { title: 'Nothing blocked yet', body: 'Pop-ups you block show up here, with the sites they came from.' },
    countLine: (n: number, last: string) => (last ? `${n} blocked · last ${last}` : `${n} blocked`),
    alwaysBlocked: 'Always blocked',
    /** What a blocked link was: a new window, a redirect, or another app. */
    kinds: { window: 'Pop-up', redirect: 'Redirect', app: 'Opens another app' } as Record<string, string>,
    siteTitle: 'Blocked links',
    siteEmpty: { title: 'No blocked links', body: 'This site has no blocked pop-ups saved.' },
    copyHint: 'Tap or press and hold a link to copy it.',
    copied: 'Link copied.',
    unblock: 'Unblock',
    unblockBody: 'This site is no longer always blocked. Its pop-ups will ask you again.',
    allowInstead: 'Allow instead',
    allowInsteadBody: 'Pop-ups from this site will be allowed to open.',
    clearLog: 'Clear log',
    clearLogBody: 'Removes the blocked links saved for this site. The block itself stays.',
  },
} as const;

const qualityText: Record<BrowserPrefs['streamQuality'], string> = {
  best: 'Best quality',
  '1080': '1080p at most',
  '720': '720p at most',
  ask: 'Ask for quality',
};

/** The live one-line summaries the hub shows under each section. */
export function hubSummaries(p: BrowserPrefs): Record<HubSection, string> {
  const start = [p.showFrequentSites && 'Often visited sites', p.showBookmarksOnStart && 'Bookmarks'].filter(Boolean);
  return {
    general: `${searchEngineNames[p.searchEngine]} · Text ${p.browserTextZoom}% · ${p.darkPages ? 'Dark pages on' : 'Dark pages off'}`,
    startPage: start.length ? start.join(' · ') : 'Nothing shown',
    privacy: `${p.privateBrowsing ? 'Private browsing on' : 'Private browsing off'} · ${p.saveHistory ? 'History saved' : 'History not saved'}`,
    blocking: `${p.adBlock ? 'Ads blocked' : 'Ads allowed'} · Pop-ups: ${popupShort[p.popupPolicy]}`,
    media: `${p.hideSmallFiles ? 'Hide small files' : 'Show small files'} · ${qualityText[p.streamQuality]}`,
    advanced: p.httpsFirst ? 'HTTPS first' : 'HTTPS first off',
  };
}
