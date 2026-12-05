/**
 * Copy for the browser's filter lists: Settings › Filter lists, and the list names the blocked page and notices use.
 * Kept apart from browserSettingsCopy.ts so its section keys (ads, privacy...) don't shadow the hub's.
 */
/** Settings › Browser › Blocking › Filter lists. One plain line per list; the names are the lists' own. */
export const filterListsCopy = {
  sections: { ads: 'Ads', privacy: 'Privacy', security: 'Security', fixes: 'Fixes', hosts: 'Hosts' },
  lists: {
    easylist: { name: 'EasyList', line: 'Ads on most websites.' },
    'ubo-filters': { name: 'uBlock Origin filters', line: 'More ads and pop-ups that EasyList misses.' },
    easyprivacy: { name: 'EasyPrivacy', line: 'Trackers that follow you from site to site.' },
    'ubo-privacy': { name: 'uBlock Origin privacy', line: 'More trackers, and tracking added to links.' },
    'ubo-badware': { name: 'uBlock Origin badware', line: 'Sites known for scams and malware.' },
    'ubo-unbreak': { name: 'uBlock Origin unbreak', line: 'Lets through what sites need to work.' },
    'ubo-quick-fixes': { name: 'uBlock Origin quick fixes', line: 'Fixes for sites the other lists break, often the same day.' },
    'maglev-fixes': { name: 'Maglev fixes', line: 'Sign-in pop-ups and "open in app" banners other lists miss.' },
    'hagezi-pro': { name: 'HaGeZi Pro: trackers and telemetry', line: 'Tracking, telemetry and ad servers that DNS blockers catch.' },
    stevenblack: { name: 'StevenBlack hosts', line: 'A large list of ad and malware addresses.' },
  } as Record<string, { name: string; line: string }>,
  /** The groups of uBlock Origin's catalog, in its order after Maglev's own lists. */
  groups: {
    builtIn: 'Built in',
    ads: 'Ads',
    privacy: 'Privacy',
    malware: 'Malware',
    annoyances: 'Annoyances',
    multipurpose: 'Multipurpose',
    regions: 'Regions',
  },
  /** Regions: a closed row with the count; the codes under a list are its countries. */
  regions: {
    count: (n: number) => `${n} ${n === 1 ? 'list' : 'lists'}`,
    on: (n: number) => `${n} on`,
    show: 'Show',
    hide: 'Hide',
    codes: (codes: string[]) => codes.join(' · '),
  },
  /** An address added before 1.4, shown under Hosts by its host name. */
  customLine: 'A list address you added.',
  notOnPhone: 'Not on your phone until you turn it on.',
  /** The line under the title. */
  status: {
    ready: (n: number, auto: boolean) =>
      `${n} ${n === 1 ? 'list' : 'lists'} on.${auto ? " Maglev checks for new versions once a day on Wi-Fi, even when it's closed." : ''}`,
    applying: 'Applying changes',
    applyingBody: "A page you open now waits until it's done.",
    updating: (n: number) => `Checking ${n} ${n === 1 ? 'list' : 'lists'} for new versions`,
    updatingBody: 'Blocking keeps working meanwhile.',
    starting: 'Getting the lists ready.',
  },
  /** A row's last line. */
  row: {
    updated: (when: string) => `Updated ${when}`,
    downloading: 'Downloading…',
    rules: (n: number) => `${String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ',')} ${Math.round(n) === 1 ? 'rule' : 'rules'}`,
    couldntUpdate: "Couldn't update",
    waiting: 'Not on your phone yet. Maglev downloads it with the next update, or when you tap Update now.',
    /** A first download that didn't work: the switch went back off (you tapped it) or stays on and tries again. */
    couldntDownload: "Couldn't download this list. Check your connection and try again.",
    couldntDownloadRetry: "Couldn't download this list yet. Maglev tries again with the next update.",
    unusable: "Couldn't use the file it sent. Turn it on to try again.",
    unusableRetry: "Couldn't use the file it sent. Maglev tries again with the next update.",
  },
  updateNow: 'Update now',
  /** Under the button while a list that is on is waiting for its first download. */
  updateNowHint: 'Lists that are waiting are downloaded too.',
  updating: 'Updating',
  /** Update now's result line. Not stored; the "Updated" times are the answer when a list went live. */
  upToDate: 'Up to date',
  refused: (names: string) => `Didn't use the new version of ${names}. Blocking still uses the copy on your phone.`,
  failedTitle: (n: number) => `Couldn't update ${n} ${n === 1 ? 'list' : 'lists'}`,
  failedBody: (hosts: string) => `${hosts} didn't answer. Blocking still uses the copies on your phone.`,
  failedBodyNoHost: 'A list host didn\'t answer. Blocking still uses the copies on your phone.',
  tryAgain: 'Try again',
  /** A rebuild after a switch failed or ran out of time: the switch went back. */
  couldntApply: (names: string) => `Couldn't apply that change to ${names}.`,
  addList: 'Add list address',
  addListSubtitle: 'A link to a hosts file.',
  addListSubmit: 'Add',
  addListInvalid: 'Use an address that starts with https.',
  remove: (name: string) => `Remove ${name}`,
  credit: 'Lists come from the projects that make them: easylist.to, uBlock Origin and StevenBlack on GitHub.',
  /** Lists from uBlock Origin's catalog are not part of Maglev. */
  downloadedNote: 'A list you turn on is downloaded to your phone from its authors. The list of lists comes from uBlock Origin, at a version a day old or more.',
} as const;

/** The names of uBlock Origin's catalog lists (`ubo:<id>`), filled by utils/filters/catalogStore.ts. */
export const catalogNames = new Map<string, string>();

/** The plain name of a list id, for rows, notices and the blocked page. */
export function filterListName(id: string, url?: string | null): string {
  const known = filterListsCopy.lists[id];
  if (known) return known.name;
  const fromCatalog = catalogNames.get(id);
  if (fromCatalog) return fromCatalog.replace(/^(?:[a-z]{2,3}\s+)*[a-z]{2,3}:\s*/, '');
  if (url) {
    const m = /^https:\/\/([^/?#]+)/i.exec(url);
    if (m) return m[1];
  }
  return 'a list you added';
}
