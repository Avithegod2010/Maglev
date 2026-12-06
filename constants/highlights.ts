import type { PixelIconName } from '../components/PixelIcon';

/**
 * New-feature highlight after an update. Only versions with a headline
 * feature have an entry. Keys are "major.minor".
 */
export interface Highlight {
  title: string;
  body: string;
  icon: PixelIconName;
  /** Where the primary button goes. */
  tryRoute: string;
  tryLabel: string;
  /** Shows the Experimental tag under the title. */
  experimental?: boolean;
  /** One muted line after the body text. */
  note?: string;
  /**
   * Short lines under the body, one per headline change, for a release with more than one. Each line is a few words:
   * the card names the changes, and the release notes explain them.
   */
  points?: readonly string[];
  /** Replaces "All release notes" on the third button, for a release whose notes hold much more than the card. */
  notesLabel?: string;
}

export const HIGHLIGHTS: Record<string, Highlight> = {
  '0.30': {
    title: 'Subtitles',
    body: "Find and save subtitles for videos you've downloaded, from free sources. No account needed.",
    icon: 'subtitles',
    tryRoute: '/settings/subtitles',
    tryLabel: 'Set up subtitles',
  },
  '1.0': {
    title: 'Download almost any link',
    body: 'Share or paste a YouTube, X or Instagram link and pick a quality. Files, magnets and torrents work as before.',
    icon: 'link',
    tryRoute: '/add-torrent',
    tryLabel: 'Try a link',
    experimental: true,
    note: 'Video links are new and some sites may fail. If one does, tell us with Report a bug in Settings › About.',
  },
  '1.3': {
    title: 'A big update',
    body: 'Video downloads grew up, and much more came with them:',
    icon: 'play',
    tryRoute: '/add-torrent',
    tryLabel: 'Try a link',
    experimental: true,
    points: [
      'Share a video and download it without leaving your app',
      'Save sound in best quality, Opus, M4A or MP3',
      'Download playlists, and videos from almost any site',
      'Sign in for videos that need your account',
      'Give a stuck download a new link',
      'Sort new downloads into folders by type',
    ],
    note: 'Plus many smaller improvements and fixes. Read the release notes to see everything.',
    notesLabel: 'See everything new',
  },
  '1.4': {
    title: 'A new ad blocker, and debrid',
    body: "Maglev's browser blocks ads like the best blockers do, and torrents can download through TorBox:",
    icon: 'shield',
    tryRoute: '/settings/browser-blocklists',
    tryLabel: 'See filter lists',
    experimental: true,
    points: [
      "Built on Brave's blocking engine, with uBlock Origin's lists",
      'Hides leftover ad boxes and fixes sites that fight blockers',
      'Download torrents through TorBox, a debrid service',
      'Pictures on every video in a playlist',
      'More tips in Settings › Tips',
    ],
    note: "Debrid is experimental and needs a paid plan with the service. TorBox Free accounts can't be used from apps. Turn it on in Settings › Debrid services.",
    notesLabel: 'See everything new',
  },
  '1.5': {
    title: 'Boost: Wi-Fi and mobile data together',
    body: 'Link and video downloads can use both connections at once, so they finish faster. You set a daily or monthly limit for mobile data.',
    icon: 'bandwidth',
    tryRoute: '/settings/network',
    tryLabel: 'Turn on Boost',
    points: [
      'Save photos from X, Bluesky, Pinterest, Tumblr and Flickr',
      'Share a link and it starts downloading',
      'Paste many links and review them before adding',
      'Maglev shows up under Open with for web links',
      'Encrypted torrent connections',
      'One calm notification for all downloads',
    ],
    note: 'Boost is off until you turn it on. It speeds up links and videos, not torrents.',
    notesLabel: 'See everything new',
  },
};
