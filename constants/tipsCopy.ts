/**
 * Settings › Tips.
 * `focus` is the settings search id of the row to scroll to and highlight (utils/settingsIndex.ts, the same
 * mechanism a search result uses). A card whose feature is only on the video-sites branch carries `needs`.
 */
import type { PixelIconName } from '../components/PixelIcon';

export type TipTopicId = 'yours' | 'links' | 'browser' | 'finding' | 'subtitles' | 'downloads' | 'data' | 'phone';

export interface TipTopic {
  id: TipTopicId;
  name: string;
  icon: PixelIconName;
}

export interface TipAction {
  /** The button text. */
  label: string;
  /** Screen the button opens, or (with `steps`) the screen the steps sheet offers at its end. */
  route?: string;
  /** Settings search id of the row to scroll to on that screen. */
  focus?: string;
  /** Numbered steps shown in a sheet. A card with steps gets the outlined button. */
  steps?: string[];
  /** Label of the sheet's own button when a card has both steps and a route. */
  routeLabel?: string;
}

export interface Tip {
  id: string;
  topic: TipTopicId;
  title: string;
  body: string;
  where: string;
  action: TipAction;
  icon: PixelIconName;
  /** Hidden unless this feature exists in the build. */
  needs?: 'videoSites';
}

export const tipsCopy = {
  title: 'Tips',
  rowValue: 'Guides to what Maglev can do',
  topicsTitle: 'Topics',
  steps: 'Steps',
  pickTopic: 'Pick another topic',
  prev: 'Previous tip',
  next: 'Next tip',
  done: 'Done',
  whereLabel: 'Where it lives',
  tipCount: (n: number) => (n === 1 ? '1 tip' : `${n} tips`),
  position: (i: number, n: number) => `${i} / ${n}`,
  endTitle: (topic: string) => `That's all for ${topic}`,
  endBody: (n: number, topic: string) => `Next up: ${n === 1 ? '1 tip' : `${n} tips`} on ${topic}.`,
  endNext: (topic: string) => `Next: ${topic}`,
  topicLabel: (name: string, n: number) => `Topic: ${name}, ${n === 1 ? '1 tip' : `${n} tips`}. Change topic`,
} as const;

export const TIP_TOPICS: readonly TipTopic[] = [
  { id: 'yours', name: 'Make it yours', icon: 'interface' },
  { id: 'links', name: 'Getting links in', icon: 'link' },
  { id: 'browser', name: 'Browser', icon: 'network' },
  { id: 'finding', name: 'Finding things', icon: 'search' },
  { id: 'subtitles', name: 'Subtitles', icon: 'subtitles' },
  { id: 'downloads', name: 'Downloads', icon: 'download' },
  { id: 'data', name: 'Data and battery', icon: 'bandwidth' },
  { id: 'phone', name: 'Around the phone', icon: 'bell' },
];

export const TIPS: readonly Tip[] = [
  // Make it yours
  { id: 'font', topic: 'yours', icon: 'text-size', title: 'Pick a font style', body: 'Clean, Retro or Mono. Retro gives Maglev a pixel look.', where: 'Settings › Appearance › Font', action: { label: 'Change font', route: '/settings/interface', focus: 'appearance-font' } },
  { id: 'accent', topic: 'yours', icon: 'interface', title: 'Choose an accent colour', body: "Eight colours. Maglev's buttons and highlights take the one you pick.", where: 'Settings › Appearance › Accent', action: { label: 'Change accent', route: '/settings/interface', focus: 'appearance-accent' } },
  { id: 'app-icon', topic: 'yours', icon: 'file-app', title: 'Change the app icon', body: 'Pick another icon for your home screen. It changes when you leave Maglev.', where: 'Settings › Appearance › App icon', action: { label: 'Change app icon', route: '/settings/interface', focus: 'appearance-app-icon' } },
  { id: 'mode', topic: 'yours', icon: 'moon', title: 'Choose light, dark or system', body: 'System follows your phone. OLED and Dim keep Maglev dark.', where: 'Settings › Appearance › Mode', action: { label: 'Change mode', route: '/settings/interface', focus: 'appearance-mode' } },
  { id: 'tabs', topic: 'yours', icon: 'grid', title: 'Choose your tabs', body: 'Show the tabs you use, hide the rest, and drag them into your order.', where: 'Settings › Appearance › Tabs', action: { label: 'Change tabs', route: '/settings/interface', focus: 'appearance-tabs' } },
  { id: 'density', topic: 'yours', icon: 'card-text', title: 'Compact or detailed', body: 'Compact shows speed and time left. Detailed adds amounts, connections and timing.', where: 'Settings › Appearance › Download page', action: { label: 'Change download page', route: '/settings/interface', focus: 'appearance-transfer-details' } },
  { id: 'video-defaults', topic: 'yours', icon: 'file-video', needs: 'videoSites', title: 'Set your video defaults', body: 'Choose whether a video link saves as Video or Audio, the quality, and the sound language. The video card uses them.', where: 'Settings › Video sites › Save as', action: { label: 'Open Video sites', route: '/settings/video-sites', focus: 'video-sites-type' } },
  { id: 'audio-defaults', topic: 'yours', icon: 'file-audio', needs: 'videoSites', title: 'Set your audio defaults', body: 'Audio quality, Audio format and MP3 bitrate are the starting choices for the video card, Download options and playlists. You can change them for each video.', where: 'Settings › Video sites › Audio quality', action: { label: 'Open Audio quality', route: '/settings/video-sites', focus: 'video-sites-audio-quality' } },

  // Getting links in
  { id: 'share', topic: 'links', icon: 'share', title: 'Share a link to Maglev', body: 'In any app, tap Share and pick Maglev. A small card opens over the app, so you stay where you were.', where: 'Any app › Share › Maglev', action: { label: 'Show me how', steps: ['In any app, open the link and tap Share.', 'Pick Maglev in the share sheet.', 'Tap Download. You stay in that app.'] } },
  { id: 'text-menu', topic: 'links', icon: 'copy', title: 'Download with Maglev', body: 'Select a link anywhere. "Download with Maglev" is in the text menu, sometimes under ⋮.', where: 'Any app › select a link › text menu', action: { label: 'Show me how', steps: ['Touch and hold a link to select it.', 'Tap Download with Maglev. If you don\'t see it, tap ⋮ first.', 'Tap Download in the sheet that opens.'] } },
  { id: 'clipboard', topic: 'links', icon: 'clipboard', title: 'Copy a link, Maglev offers it', body: 'Copy a link in any app, then open Maglev. One tap downloads it. Android shows a notice when it reads the link.', where: 'Settings › Adding and finishing › Offer to download copied links', action: { label: 'Change clipboard setting', route: '/settings/downloads', focus: 'downloads-offer-links' } },
  { id: 'magnets', topic: 'links', icon: 'magnet', title: 'Magnets and .torrent files', body: 'Tap a magnet link or a .torrent file in another app. Maglev opens Add torrent, where you pick files and tap Add.', where: 'Any app › tap a magnet or .torrent link', action: { label: 'Show me how', steps: ['Tap a magnet link on a web page.', 'Choose Maglev if your phone asks which app.', 'Check the files and tap Add.'] } },
  { id: 'video-sites', topic: 'links', icon: 'link', needs: 'videoSites', title: 'Download videos from YouTube, X, Instagram and more', body: 'Paste a link to a video page, or share it to Maglev. Maglev lists the qualities and you pick one. Experimental: some sites may fail.', where: 'Transfers › + › Type a link', action: { label: 'Type a link', route: '/add-torrent' } },
  { id: 'quick-card', topic: 'links', icon: 'share', needs: 'videoSites', title: 'The video card from Share', body: 'Share a video link to Maglev and a card opens over your app. Tap Download to save it at your usual quality, or More options to choose.', where: 'Any app › Share › Maglev', action: { label: 'Show me how', steps: ['In any app, open the video and tap Share.', 'Pick Maglev. A card opens over the app.', 'Tap Download, or tap More options to choose first.'] } },
  { id: 'any-site', topic: 'links', icon: 'search', needs: 'videoSites', title: 'A site Maglev does not list', body: 'Maglev can look for a video on almost any page. It stops after about 20 seconds. If there is no video, it offers to open the page in Maglev\'s browser.', where: 'Transfers › + › Type a link', action: { label: 'Type a link', route: '/add-torrent' } },
  { id: 'multiple-links', topic: 'links', icon: 'queue', title: 'Add multiple links at once', body: 'Paste a list of links, or import a .txt file. Maglev finds every link, you tick the ones you want, and one tap adds them.', where: 'Transfers › + › Add multiple links', action: { label: 'Show me how', steps: ['Tap + on Transfers.', 'Tap Add multiple links.', 'Paste your links, or tap Import a .txt file.', 'Tap Review, tick the ones you want and tap Add.'] } },
  { id: 'playlist', topic: 'links', icon: 'queue', needs: 'videoSites', title: 'Pick videos from a playlist', body: 'Share or paste a playlist link. Tick the videos you want and Maglev adds them one at a time in the background. Tap Stop adding when you have enough.', where: 'Any app › Share › Maglev › Choose videos', action: { label: 'Show me how', steps: ['Share a playlist link to Maglev, or paste it.', 'Tap Choose videos.', 'Tick the videos you want and tap Download.', 'To stop early, tap Stop adding.'] } },
  { id: 'music-links', topic: 'links', icon: 'file-audio', needs: 'videoSites', title: 'Songs and albums from JioSaavn', body: 'Share or paste a song, album or playlist link. For an album or playlist, tick the songs you want.', where: 'Any app › Share › Maglev', action: { label: 'Type a link', route: '/add-torrent' } },
  { id: 'spotlight', topic: 'links', icon: 'file-video', needs: 'videoSites', title: 'Snapchat Spotlight videos', body: 'Share a Spotlight link to Maglev and save the video like any other.', where: 'Snapchat › Share › Maglev', action: { label: 'Type a link', route: '/add-torrent' } },
  { id: 'open-with', topic: 'links', icon: 'external', title: 'Open web links in Maglev', body: 'Choose Maglev when your phone asks which app should open a web link. Maglev opens the page in its browser and lists the videos and files on it.', where: 'Settings › Browser › General › Open links from other apps', action: { label: 'Open the setting', route: '/settings/browser-general', focus: 'browser-open-links' } },
  { id: 'firefox', topic: 'links', icon: 'external', title: 'Downloads from Firefox', body: 'Firefox and browsers built on it can hand a file to Maglev when they ask which app should manage the download.', where: 'Firefox › a file to download › the app list', action: { label: 'Show me how', steps: ['In Firefox, tap a link to a file.', 'When it asks which app should manage the download, pick Maglev.', 'Tap Download in the card that opens.'] } },

  // Browser
  { id: 'browser', topic: 'browser', icon: 'network', title: 'Maglev has a browser', body: 'Open a page and Maglev lists the videos and files on it.', where: 'The Browser tab', action: { label: 'Open the browser', route: '/browse' } },
  { id: 'long-press', topic: 'browser', icon: 'file-video', title: 'Long-press a video', body: 'On any page, long-press a video to download it or its stream.', where: 'Browser › any page with a video', action: { label: 'Show me how', steps: ['On a page, touch and hold the video.', 'Choose Download video from the menu.'] } },
  { id: 'header-swipe', topic: 'browser', icon: 'forward', title: 'Swipe the header to switch tabs', body: 'Swipe left or right on the header to change tabs. Swipe down to see them all.', where: 'Browser › swipe the header', action: { label: 'Show me how', steps: ['Swipe the header to the right for the previous tab.', 'Swipe left for the next one.', 'Swipe down to see all your tabs.'] } },
  { id: 'private', topic: 'browser', icon: 'lock', title: 'Private browsing', body: 'Keeps no history or open tabs. Cookies and cached pages from sites you visit are cleared when you leave. Site storage and third-party cookies can stay.', where: 'Settings › Browser › Privacy and site data', action: { label: 'Turn it on', route: '/settings/browser-privacy', focus: 'browser-private-browsing' } },
  { id: 'bookmarks', topic: 'browser', icon: 'bookmark', title: 'Bookmarks', body: 'Choose Add bookmark in the page menu. Bookmarks show on the start page and when you type an address.', where: 'Browser › ⋮ page menu › Add bookmark', action: { label: 'Open bookmarks', route: '/browser-bookmarks' } },
  { id: 'dark-pages', topic: 'browser', icon: 'sun', title: 'Dark pages', body: 'Darkens pages that only have a light look, while Maglev is dark.', where: 'Settings › Browser › General › Dark pages', action: { label: 'Open dark pages setting', route: '/settings/browser-general', focus: 'browser-dark-pages' } },
  { id: 'ad-blocking', topic: 'browser', icon: 'shield', title: 'Ads blocked, your call', body: 'Ads and trackers are blocked. Let the sites you want to support show ads.', where: 'Settings › Browser › Ads and pop-ups', action: { label: 'Open ad blocking', route: '/settings/browser-blocking', focus: 'browser-ad-blocking' } },
  { id: 'filter-lists', topic: 'browser', icon: 'filter', title: 'Choose your filter lists', body: 'Pick which lists of ads and trackers Maglev blocks. A list you turn on downloads at once.', where: 'Settings › Browser › Ads and pop-ups › Filter lists', action: { label: 'Open Filter lists', route: '/settings/browser-blocking', focus: 'browser-block-lists' } },
  { id: 'cookie-notices', topic: 'browser', icon: 'close', title: 'Fewer cookie pop-ups', body: 'Cookie notices and "open in app" banners are hidden to start with. If a site stops working, turn that list off.', where: 'Settings › Browser › Filter lists › Annoyances', action: { label: 'Open Annoyances', route: '/settings/browser-blocklists', focus: 'browser-group-annoyances' } },
  { id: 'site-blocking', topic: 'browser', icon: 'shield', title: 'Turn blocking off for one site', body: 'A site that does not work with blocking on can be let through. Other sites stay blocked.', where: 'Browser › ⋮ page menu › Site settings › Blocking on this site', action: { label: 'Show me how', steps: ['Open the site in the Browser and tap ⋮.', 'Tap Site settings.', 'Turn off Blocking on this site.'], route: '/settings/browser-blocking', focus: 'browser-allowed-ads', routeLabel: 'Open Allowed sites' } },
  { id: 'reload-without', topic: 'browser', icon: 'retry', title: 'Page looks broken?', body: 'Reload it once without blocking. Blocking comes back on the next page.', where: 'Browser › ⋮ page menu › Reload without blocking', action: { label: 'Show me how', steps: ['Open the page in the Browser and tap ⋮.', 'Tap Reload without blocking.', 'Tap Turn it back on at the bottom of the page when you are done.'] } },
  { id: 'popups', topic: 'browser', icon: 'warning', title: 'Block pop-ups, site by site', body: 'Pop-ups from a site ask first. Block a site, or allow it once, from the pop-up card. Undo for five seconds.', where: 'Browser › padlock or ⋮ page menu › Site settings', action: { label: 'Open Blocking', route: '/settings/browser-blocking', focus: 'browser-popups-ask' } },
  { id: 'pull-reload', topic: 'browser', icon: 'retry', title: 'Pull down to reload', body: 'Pull down at the top of a page to reload it.', where: 'Browser › top of any page', action: { label: 'Show me how', steps: ['Open a page in the Browser.', 'Pull down from the top of the page.', 'Let go to reload it.'] } },
  { id: 'third-party-cookies', topic: 'browser', icon: 'shield', title: 'Block cookies from other sites', body: 'Stops other sites from setting cookies while you browse, which limits how much they can track you.', where: 'Settings › Browser › Privacy and site data', action: { label: 'Open privacy settings', route: '/settings/browser-privacy', focus: 'browser-block-cookies' } },
  { id: 'https-first', topic: 'browser', icon: 'lock', title: 'Try https first', body: 'Opens the secure version of a site when there is one.', where: 'Settings › Browser › More', action: { label: 'Open more browser settings', route: '/settings/browser-more', focus: 'browser-https-first' } },
  { id: 'search-engine', topic: 'browser', icon: 'search', title: 'Add your own search engine', body: 'Use a site such as SearXNG or Kagi for the words you type in the address bar.', where: 'Settings › Browser › General › Add search engine', action: { label: 'Add a search engine', route: '/settings/browser-general', focus: 'browser-add-search-engine' } },

  // Finding things
  { id: 'search', topic: 'finding', icon: 'search', title: 'Search many sources at once', body: 'The Search tab asks many torrent sources together and sorts what they find. Adult sources stay hidden until you turn them on.', where: 'The Search tab', action: { label: 'Open Search', route: '/search' } },
  { id: 'watch', topic: 'finding', icon: 'alarm', title: 'Watch for a title', body: 'Watch a search and Maglev checks in the background. It tells you when a new copy shows up.', where: 'Search › Watch. Saved: Settings › Watches', action: { label: 'Open Watches', route: '/settings/watch' } },
  { id: 'feeds', topic: 'finding', icon: 'feeds', title: 'New episodes on their own', body: 'Add a feed and a rule, and new episodes download by themselves.', where: 'The Feeds tab. Turn it on in Settings › Appearance › Tabs', action: { label: 'Open Feeds', route: '/feeds' } },
  { id: 'share-magnet', topic: 'finding', icon: 'share', title: 'Share without adding', body: 'Tap a search result, then Share or Copy to pass on its magnet link.', where: 'Search › tap a result', action: { label: 'Open Search', route: '/search' } },
  { id: 'jackett', topic: 'finding', icon: 'link', title: 'Bring Jackett or Prowlarr', body: 'Already run Jackett or Prowlarr? Connect it and its results join Search.', where: 'Settings › Search sources', action: { label: 'Connect one', route: '/settings/search-providers', focus: 'search-jackett' } },

  // Subtitles
  { id: 'subtitles', topic: 'subtitles', icon: 'subtitles', title: 'Subtitles in one tap', body: 'Find subtitles from free sources, with a couple turned on to start. No account needed. Turn on Get subtitles for new videos and Maglev looks as each one finishes.', where: 'Settings › Subtitles', action: { label: 'Open Subtitles', route: '/settings/subtitles', focus: 'subtitles-sources' } },
  { id: 'season', topic: 'subtitles', icon: 'subtitles', title: 'A whole season at once', body: 'One row per episode. "Use the best match for N" saves every episode it has a match for, in one tap.', where: 'Transfers › open the season › Subtitles', action: { label: 'Show me how', steps: ['Open the season in Transfers.', 'Tap Subtitles.', 'Tap Use the best match for N, where N is how many episodes have a match.'] } },
  { id: 'video-subtitles', topic: 'subtitles', icon: 'subtitles', needs: 'videoSites', title: 'Save a video\'s own subtitles', body: 'Turn on Save subtitles in Download options and pick languages. Each one is saved as its own file next to the video.', where: 'Video card › More options › Subtitles', action: { label: 'Show me how', steps: ['Share a video link and tap More options.', 'Turn on Save subtitles.', 'Pick the languages.', 'Tap Download.'] } },
  { id: 'opensubtitles', topic: 'subtitles', icon: 'subtitles', title: 'Add OpenSubtitles', body: 'Add a free key from opensubtitles.com and Maglev can search its library too. It matches a finished video by its contents, not only its name.', where: 'Settings › Subtitles › OpenSubtitles', action: { label: 'Open OpenSubtitles', route: '/settings/opensubtitles', focus: 'opensubtitles-enabled' } },

  // Downloads
  { id: 'swipe-row', topic: 'downloads', icon: 'forward', title: 'Swipe a download', body: 'Swipe right to pause or resume, left to remove it from the list. Files are kept.', where: 'Settings › Appearance › Swipe to pause or remove', action: { label: 'Show me how', steps: ['Swipe a download to the right to pause or resume it.', 'Swipe to the left to take it off the list.'], route: '/settings/interface', focus: 'appearance-swipe-actions', routeLabel: 'Open Appearance' } },
  { id: 'limit-one', topic: 'downloads', icon: 'speed-limit', title: 'Limit one download', body: 'Give one download its own speed limit, from its page.', where: 'Transfers › open a download › ⋮ › Speed limit', action: { label: 'Open Transfers', route: '/' } },
  { id: 'files', topic: 'downloads', icon: 'file', title: 'Pick files in a torrent', body: 'Download only the files you want, and choose which come first.', where: 'Transfers › open a torrent › Files', action: { label: 'Open Transfers', route: '/' } },
  { id: 'play', topic: 'downloads', icon: 'play', title: 'Play while it downloads', body: 'Start watching a video before the download finishes. Works for torrents with a video or audio file.', where: 'Transfers › open a torrent › Play', action: { label: 'Open Transfers', route: '/' } },
  { id: 'filter-files', topic: 'downloads', icon: 'filter', title: 'Filter a torrent\'s files', body: 'Type part of a name in the Filter files box. All and None then act only on the files that match. It shows when a torrent has more than one file.', where: 'Add torrent, and a torrent\'s Files tab › Filter files', action: { label: 'Open Add torrent', route: '/add-torrent' } },
  { id: 'select-these', topic: 'downloads', icon: 'select', title: 'Change many files at once', body: 'On the Files tab, filter by name and tap Select these. First, Normal, Skip or Remove then apply to every match.', where: 'Transfers › open a torrent › Files › Filter files › Select these', action: { label: 'Show me how', steps: ['Open a torrent in Transfers and tap Files.', 'Type part of a name in Filter files.', 'Tap Select these.', 'Choose First, Normal, Skip or Remove.'] } },
  { id: 'parts', topic: 'downloads', icon: 'pieces', title: 'Faster links in parts', body: 'Links download in several parts at once. Choose how many.', where: 'Settings › Adding and finishing › Parts per download', action: { label: 'Change parts', route: '/settings/downloads', focus: 'downloads-parts' } },
  { id: 'retry', topic: 'downloads', icon: 'retry', title: 'Retry on its own', body: 'A download that fails on a bad connection or a busy server tries again by itself, with a pause between tries.', where: 'Settings › Adding and finishing › Retry failed downloads', action: { label: 'Change retry', route: '/settings/downloads', focus: 'downloads-retry' } },
  { id: 'move', topic: 'downloads', icon: 'move', title: 'Move a finished download', body: "Move a torrent's files to another folder.", where: 'Transfers › open a torrent › ⋮ › Move to…', action: { label: 'Open Transfers', route: '/' } },
  { id: 'change-link', topic: 'downloads', icon: 'link', title: 'A link stopped working?', body: 'Open the download and tap Change beside Link. Paste a new link, or use Find it on the page.', where: 'Transfers › open a download › Link › Change', action: { label: 'Open Transfers', route: '/' } },
  { id: 'debrid', topic: 'downloads', icon: 'cloud', title: 'Download through a debrid service', body: 'Connect TorBox, AllDebrid, Real-Debrid or Offcloud, then pick Direct or Debrid when you add a torrent. It needs a paid plan with that service. Experimental.', where: 'Settings › Debrid services', action: { label: 'Open Debrid services', route: '/settings/debrid', focus: 'debrid-services' } },
  { id: 'stream-mp4', topic: 'downloads', icon: 'file-video', title: 'Streams save as MP4', body: 'A video stream now saves as an MP4 file that plays and shares anywhere. The quality stays the same.', where: 'Browser › Find videos › Download', action: { label: 'Open the browser', route: '/browse' } },
  { id: 'slow-link', topic: 'downloads', icon: 'link', title: 'Slow? Try another link', body: 'A download that is slow or stuck for 30 seconds offers Slow? Try another link. Tap it to paste a new one. If it is the same file, you keep your progress.', where: 'Transfers › a slow download › Slow? Try another link.', action: { label: 'Open Transfers', route: '/' } },
  { id: 'save-audio', topic: 'downloads', icon: 'file-audio', needs: 'videoSites', title: 'Save only the sound', body: 'Pick Audio in Download options to keep just the sound of a video. It works on sites that give picture and sound together, too.', where: 'Video card › More options › Audio', action: { label: 'Show me how', steps: ['Share a video link to Maglev.', 'Tap More options.', 'Pick Audio at the top.', 'Tap Download.'] } },
  { id: 'audio-format', topic: 'downloads', icon: 'file-audio', needs: 'videoSites', title: 'Choose an audio format', body: 'Best quality is the default. Original keeps the site\'s file. Opus is the best sound for its size. M4A and MP3 play everywhere.', where: 'Download options › Audio › Format', action: { label: 'Show me how', steps: ['Share a video link and tap More options.', 'Pick Audio.', 'Under Format, pick Best quality, Original, Opus, M4A or MP3.'], route: '/settings/video-sites', focus: 'video-sites-audio-format', routeLabel: 'Open the default' } },
  { id: 'mp3', topic: 'downloads', icon: 'file-audio', needs: 'videoSites', title: 'Make an MP3', body: 'Pick MP3, then Variable or a rate from 96 to 320 kbps. Maglev adds the title, artist and cover. A rate above the source makes a bigger file, not a better one.', where: 'Download options › Audio › MP3 bitrate', action: { label: 'Open MP3 bitrate', route: '/settings/video-sites', focus: 'video-sites-mp3-bitrate' } },
  { id: 'sort-by-type', topic: 'downloads', icon: 'sort', title: 'Sort new downloads by type', body: 'New downloads go into a folder for their type, like Videos or Music. Files you already have stay where they are.', where: 'Settings › Storage › Sort by type', action: { label: 'Open Storage', route: '/settings/storage', focus: 'storage-sort-by-type' } },
  { id: 'default-folder', topic: 'downloads', icon: 'folder', title: 'Back to the default folder', body: 'Picked another download folder? Use default folder goes back to the one Maglev started with.', where: 'Settings › Storage › Use default folder', action: { label: 'Open Storage', route: '/settings/storage', focus: 'storage-default' } },
  { id: 'sign-in', topic: 'downloads', icon: 'lock', needs: 'videoSites', title: 'A video that needs your account', body: 'Maglev tells you when a video needs your account. Sign in to that site in Maglev\'s browser and try again. It uses your account for that site only. You can stop at any time.', where: 'Settings › Video sites › Sites that use your account', action: { label: 'Open Sites that use your account', route: '/settings/video-sites', focus: 'video-sites-sign-in' } },
  { id: 'cookies-file', topic: 'downloads', icon: 'file-doc', needs: 'videoSites', title: 'A site that will not let you sign in', body: 'Bring your sign-in from a computer as a cookies file. Maglev keeps it encrypted on the phone and never backs it up.', where: 'Settings › Video sites › Sites that use your account › Import a cookies file', action: { label: 'Show me how', steps: ['On a computer, sign in to the site in Chrome or Firefox.', 'Use a browser add-on that saves a "cookies.txt" file.', 'Send the file to your phone and tap Import here.'], route: '/settings/video-sites-sign-in', focus: 'video-sites-sign-in-other', routeLabel: 'Open import' } },
  { id: 'fresh-link', topic: 'downloads', icon: 'retry', needs: 'videoSites', title: 'Get a fresh link', body: 'When a site refuses a video link, Maglev asks for a newer video reader or a fresh link, then tries again. Experimental: some sites may fail.', where: 'Transfers › the download marked "Video sites need an update" or "Link expired"', action: { label: 'Open Transfers', route: '/' } },

  // Data and battery
  { id: 'wifi-only', topic: 'data', icon: 'wifi', title: 'Wi-Fi only', body: 'Downloads pause on mobile data. Or name the Wi-Fi networks Maglev may use.', where: 'Settings › Network › Wi-Fi only', action: { label: 'Open Network', route: '/settings/network', focus: 'network-wifi-only' } },
  { id: 'boost', topic: 'data', icon: 'bandwidth', title: 'Boost mode: Wi-Fi and mobile data', body: 'Boost mode uses Wi-Fi and mobile data together for faster downloads. It stops at the mobile data limit you set. Turn the limit off if your plan has unlimited data. It uses more battery.', where: 'Settings › Speed and sharing › Boost mode', action: { label: 'Open Speed and sharing', route: '/settings/speed', focus: 'speed-boost' } },
  { id: 'night', topic: 'data', icon: 'schedule', title: 'Download at night', body: 'Set your hours, and downloads pause outside them. A night preset is 01:00 to 07:00.', where: 'Settings › Scheduling › Only download at night', action: { label: 'Open Scheduling', route: '/settings/scheduling', focus: 'scheduling-night' } },
  { id: 'battery', topic: 'data', icon: 'power', title: 'Save battery', body: 'Download only while plugged in, or pause when the battery runs low.', where: 'Settings › Power', action: { label: 'Open Power', route: '/settings/power', focus: 'power-charging-only' } },
  { id: 'vpn', topic: 'data', icon: 'lock', title: 'Only over a VPN', body: 'Downloads wait until a VPN is connected.', where: 'Settings › Network › Only download over a VPN', action: { label: 'Open Network', route: '/settings/network', focus: 'network-vpn-only' } },

  // Around the phone
  { id: 'quick-tile', topic: 'phone', icon: 'settings', title: 'Quick settings tile', body: "Pause or resume every download from your phone's quick settings.", where: "Your phone's quick settings › Maglev tile", action: { label: 'Show me how', steps: ['Swipe down from the top of the screen to open quick settings.', 'Open the tile editor (usually a pencil or Edit button).', 'Drag the Maglev tile into the active tiles.'] } },
  { id: 'status-bar', topic: 'phone', icon: 'bell', title: 'Progress in the status bar', body: 'See how a download is going without opening Maglev.', where: 'Settings › Notifications › Live progress in status bar', action: { label: 'Open Notifications', route: '/settings/notifications', focus: 'notifications-progress' } },
  { id: 'stats', topic: 'phone', icon: 'grid', title: 'Your downloads as a city', body: 'Stats draws a pixel city from what you downloaded. Each building is a day in a week or month, or a week in the year view.', where: 'Settings › App › Stats', action: { label: 'Open Stats', route: '/stats' } },
  { id: 'backup', topic: 'phone', icon: 'upload', title: 'Back up your settings', body: 'Settings, bookmarks, feeds, schedule and your torrent and download lists in one file. Downloaded files, browsing history, chat history and API keys are not included.', where: 'Settings › Backup and restore › Export backup', action: { label: 'Open Backup', route: '/settings/backup', focus: 'backup-export' } },
  { id: 'assistant', topic: 'phone', icon: 'assistant', title: 'Ask the Assistant', body: 'It can search for a torrent and suggest one. You tap to add it. Experimental, off until you turn it on. You need your own key from an AI provider, and some providers charge.', where: 'Settings › Assistant', action: { label: 'Open Assistant', route: '/settings/assistant', focus: 'assistant-enable' } },
  { id: 'updates', topic: 'phone', icon: 'download', title: 'Updates inside Maglev', body: 'Maglev can check for updates by itself and offers one only when its signed update information checks out. You can also check any time.', where: 'Settings › Updates › Check automatically', action: { label: 'Open Updates', route: '/settings/updates', focus: 'updates-auto-check' } },
  { id: 'support', topic: 'phone', icon: 'heart', title: 'Support Maglev', body: 'One row lists the ways to support the app. Maglev is free and has no ads.', where: 'Settings › About › Support Maglev', action: { label: 'Open About', route: '/settings/about', focus: 'about-support-maglev' } },
];
