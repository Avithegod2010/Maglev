// The store frames, in the order the contact sheet shows them. A frame is content only; the layout
// is the same for all (render.mjs). Headline: two short lines, the second in lime. One plain sub-line.
//
//   screen    the app screen (screens/*.mjs), filled from data.json
//   key       CSS selectors of the element the lime callout enlarges, `scale` its zoom, `pad` dp around it
//   chips     instead of a callout: the labelled source chips over the phone's top (first frame only)
//   pinned    the screen's key control sits at the bottom: render a shorter screen so it lands in the canvas
//   site      also write the bare 1080x2400 screen for the website under this id
import * as core from './screens/core.mjs';
import * as more from './screens/more.mjs';

export const FRAMES = [
  { id: 'any-link', l1: 'One app for', l2: 'any link', sub: 'YouTube, Instagram, X, torrents, magnets and files.', screen: core.transfersScreen, fade: 110, site: 'transfers',
    chips: [['file-video', 'YouTube'], ['file-image', 'Instagram'], ['card-text', 'X'], ['transfers', 'Torrent'], ['magnet', 'Magnet'], ['file', 'File']] },
  { id: 'quality', l1: 'Pick quality,', l2: 'then save', sub: 'Choose the size, or save just the sound.', screen: core.qualityScreen, key: ['.rc.on'], scale: 1.25, pad: -1, site: 'quality' },
  { id: 'search', l1: 'Search torrents', l2: 'across many sites', sub: 'One search, every source in one list.', screen: core.searchScreen, key: ['#list .row'], scale: 1.25, site: 'search' },
  { id: 'browser', l1: 'Save videos from', l2: 'any page', sub: 'Play it, then save it from the tray.', screen: core.browserScreen, key: ['.hint', '.overlay .btn'], scale: 2.0, pad: 10, bg: '#0F1012', r: 14, pinned: true },
  { id: 'subtitles', l1: 'Subtitles in', l2: 'one tap', sub: 'Results from several sources, best match first.', screen: core.subtitlesScreen, key: ['.srow.on'], scale: 1.25, pad: -1, pinned: true, lift: 22, site: 'subtitles' },
  { id: 'feeds', l1: 'Get new releases', l2: 'automatically', sub: 'Follow a feed, and new items download for you.', screen: core.feedsScreen, key: ['.flist .frow'], scale: 1.25, site: 'feeds' },
  { id: 'ad-blocker', l1: 'Browse without', l2: 'the ads', sub: 'Ads and trackers stop before they load.', screen: more.adblockScreen, key: ['.sect', '.adrow'], scale: 1.15, pad: 4, bg: '#0D1117', pinned: true, lift: 14, site: 'ad-blocker' },
  { id: 'debrid', l1: 'Fetch torrents', l2: 'in the cloud', sub: 'Your debrid service gets it, then you save it.', screen: more.debridScreen, key: ['.seg', '.cap', '.ready'], scale: 1.12, pad: 6, bg: '#05070A', pinned: true },
  { id: 'boost', l1: 'Faster downloads', l2: 'with Boost mode', sub: 'Wi-Fi and mobile data together, with a daily limit.', screen: more.boostScreen, key: ['.boost'], scale: 1.15, site: 'boost' },
  { id: 'photos', l1: 'Save the photos', l2: 'you want', sub: 'Pick from a post, one by one or all at once.', screen: more.photosScreen, key: ['.crow', '.plist'], scale: 1.08, pad: 6, bg: '#05070A', site: 'photos' },
  { id: 'share-download', l1: 'Share it,', l2: 'it downloads', sub: 'Share a video to Maglev and keep watching.', screen: more.shareScreen, key: ['.qbar'], scale: 1.2, pad: 4, pinned: true, lift: 0, site: 'share-download' },
  { id: 'streams-mp4', l1: 'Streams saved', l2: 'as MP4', sub: 'Video that plays in pieces becomes one file.', screen: more.mp4Screen, key: ['.list .card:nth-child(2)'], scale: 1.25 },
];

/**
 * fastlane phoneScreenshots 1.png..8.png: the first impression first. Boost takes the place of debrid (experimental, and
 * it needs a paid plan with another service). Photos, share and download, and MP4 streams stay on the website and README:
 * the first needs a post with photos, the other two are not something a picture can show.
 */
export const FASTLANE = ['any-link', 'quality', 'browser', 'ad-blocker', 'boost', 'search', 'subtitles', 'feeds'];

/** Bare screens the website shows (store/render/out/screens/<id>.png). */
export const SITE = Object.fromEntries(FRAMES.filter((f) => f.site).map((f) => [f.id, f.site]));
