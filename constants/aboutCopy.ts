import { REPO_URL } from '../components/settings/StarTicket';

export const LICENCE_URL = `${REPO_URL}/blob/main/LICENSE`;

export const SPONSORS_URL = 'https://github.com/sponsors/Kaos599';
export const KOFI_URL = 'https://ko-fi.com/kaos599';
export const REDDIT_URL = 'https://www.reddit.com/r/MaglevDownloader/';
export const UPI_ID = 'dayal.28@superyes';
// The UPI ID stays literal: its @ must not be escaped. Name and note are escaped. No amount, so the payer chooses it.
export const UPI_URL = `upi://pay?pa=${UPI_ID}&pn=${encodeURIComponent('Maglev')}&tn=${encodeURIComponent('Maglev tip')}&cu=INR`;

export const aboutExtrasCopy = {
  tagline: 'Downloads almost any link: videos, files, magnets and torrents.',
  licence: { title: 'Open-source licence', value: 'GPL-3.0', hint: 'Opens the licence page' },
  reddit: { title: 'Reddit community', subtitle: 'r/MaglevDownloader', hint: 'Opens the Maglev community on Reddit' },
  releaseNotes: 'Release notes',
  releaseNotesFor: (version: string) => `Release notes for ${version}`,
  licences: {
    title: 'Licences',
    intro: 'Maglev is free software under the GNU General Public License v3.0.',
    read: 'Read the licence',
    readHint: 'Opens the licence text on GitHub',
    builtWith: 'Built with',
    rowHint: 'Opens the project page',
  },
  debugLog: {
    title: 'Export debug log',
    subtitle: 'For bug reports',
    dialogTitle: 'Share debug log?',
    dialogBody: 'The log can include file names and website addresses. Send it only to someone you trust.',
    share: 'Share',
    cancel: 'Cancel',
    failed: "Couldn't make the debug log.",
  },
  notes: {
    title: "What's new",
    none: 'There are no notes for this version.',
  },
  support: {
    // The row on the About list.
    row: { title: 'Support Maglev', subtitle: 'Help keep it free and ad-free', hint: 'Opens the ways to support Maglev' },
    sheetTitle: 'Support Maglev',
    intro:
      'Maglev is free and open source, with no ads and no paid version. Support pays for the time that goes into fixing bugs, testing on real phones and building what people ask for.',
    sponsors: {
      title: 'GitHub Sponsors',
      subtitle: 'Monthly or one-time',
      hint: 'Opens GitHub Sponsors',
      linkCopied: "Couldn't open the link. Link copied.",
      linkFailed: (url: string) => `Couldn't open the link. ${url}`,
    },
    kofi: {
      title: 'Ko-fi',
      subtitle: 'One-time tips',
      hint: 'Opens Ko-fi',
      linkCopied: "Couldn't open the link. Link copied.",
      linkFailed: (url: string) => `Couldn't open the link. ${url}`,
    },
    upi: {
      title: 'UPI',
      subtitle: 'Scan the code or open your UPI app',
      hint: 'Shows the UPI code and ID',
      back: 'Back',
      backHint: 'Returns to the support options',
      noApp: 'No UPI app found. UPI ID copied.',
      noAppNoCopy: `No UPI app found. UPI ID: ${UPI_ID}`,
      copied: 'UPI ID copied',
      copyFailed: `UPI ID: ${UPI_ID}`,
      qrLabel: `UPI QR code for ${UPI_ID}`,
      copy: 'Copy UPI ID',
      open: 'Open UPI app',
      note: "If your UPI app won't pay from a link, copy the ID or scan the QR.",
    },
    ticket: {
      top: 'FREE · NO ADS · OPEN SOURCE',
      title: 'Enjoying Maglev? Support it',
      body: 'GitHub Sponsors, Ko-fi or UPI. Every bit keeps it going.',
      stub: 'TIP',
      label: 'Enjoying Maglev? Support it',
      hint: 'Opens the support options',
    },
  },
  carousel: {
    region: 'Promotions, 2 items',
    slide: (n: number, total: number, name: string) => `${n} of ${total}: ${name}`,
    starName: 'Give Maglev a star on GitHub',
    supportName: 'Support Maglev',
    indicator: (n: number, total: number) => `Promotions, ticket ${n} of ${total}`,
    position: (n: number, total: number) => `${n} of ${total}`,
  },
} as const;

