import { REPO_URL } from '../components/settings/StarTicket';

export const LICENCE_URL = `${REPO_URL}/blob/main/LICENSE`;

export const aboutExtrasCopy = {
  tagline: 'Downloads almost any link: videos, files, magnets and torrents.',
  licence: { title: 'Open-source licence', value: 'GPL-3.0', hint: 'Opens the licence page' },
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
    subtitle: 'For bug reports. Shows a warning before you share.',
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
    title: 'Support Maglev',
    intro: 'Maglev is free and has no ads. If it helps you, you can chip in.',
    sponsors: { title: 'GitHub Sponsors', subtitle: 'Monthly or one-time', hint: 'Opens GitHub Sponsors' },
    upi: {
      title: 'UPI (India)',
      subtitle: 'dayal.28@superyes · opens your UPI app',
      hint: 'Opens your UPI app',
      noApp: 'No UPI app found. UPI ID copied.',
    },
    ticket: {
      top: 'FREE · NO ADS · OPEN SOURCE',
      title: 'Enjoying Maglev? Support it',
      body: 'GitHub Sponsors or UPI. Every bit keeps it going.',
      stub: 'TIP',
      label: 'Enjoying Maglev? Support it',
      hint: 'Jumps to the Support Maglev card',
    },
  },
  carousel: {
    region: 'Promotions, 2 items',
    slide: (n: number, total: number, name: string) => `${n} of ${total}: ${name}`,
    starName: 'Give Maglev a star on GitHub',
    supportName: 'Support Maglev',
    show: (n: number, total: number) => `Show item ${n} of ${total}`,
  },
} as const;

export const SPONSORS_URL = 'https://github.com/sponsors/Kaos599';
export const UPI_ID = 'dayal.28@superyes';
export const UPI_URL = `upi://pay?pa=${UPI_ID}&pn=Maglev`;
