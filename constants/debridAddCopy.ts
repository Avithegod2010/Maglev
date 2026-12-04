import { debridSettingsCopy } from './debridSettingsCopy';

/**
 * Words for the "Download with" choice on Add torrent. Service names come from the one table in utils/debridCopy.ts.
 * Kept apart from the Settings and Transfers words so the three screens can change without touching each other.
 */
export const debridAddCopy = {
  directLabel: debridSettingsCopy.directLabel,
  debridLabel: debridSettingsCopy.debridLabel,
  /** The caption under the one-line choice: it follows what is picked. */
  directCaption: debridSettingsCopy.directCaption,
  debridCaption: debridSettingsCopy.debridCaption,
  choiceLabel: 'Download with',
  serviceSheetTitle: 'Debrid service',
  chooseService: 'Choose a service',
  checking: (service: string) => `Checking ${service}`,
  ready: (service: string) => `Ready on ${service}`,
  checkFailed: (service: string) => `Couldn't check ${service}`,
  willCheck: (service: string) => `${service} will check whether it has this.`,
  notThereTitle: (service: string) => `${service} doesn't have this yet`,
  notThereBody: (service: string) =>
    `${service} can fetch it for you, which uses one of your active downloads there. Or download it directly from people sharing it.`,
  fetchIt: (service: string) => `Fetch it on ${service}`,
  sendTo: (service: string) => `Send to ${service}`,
  /** The preview's main button once the service has the files. */
  startDownload: (size: string) => `Start download · ${size}`,
  download: 'Download',
  sent: (service: string) => `Sent to ${service}.`,
  useMaglev: (service: string) => `${service} doesn't have this. Downloading directly.`,
  sizeUnknown: (service: string) => `Size unknown until ${service} has it`,
  fileOnly: (service: string) => `${service} can't take a .torrent file yet. Download it directly instead.`,
  sendFailed: (service: string) => `Couldn't send this to ${service}.`,
  alreadyThere: 'This torrent is already in Transfers.',
  /** The saved default service is signed out: Add torrent waits instead of reading the magnet from peers. */
  signInAgainTitle: (service: string) => `${service} needs you to sign in again`,
  /** The accounts could not be read, so Maglev can't tell whether the default service works. */
  unreadableTitle: (service: string) => `Couldn't load your ${service} account`,
  blockedBody: (service: string) => `Torrents are set to download with ${service}. Sign in to keep using it, or download this one directly.`,
  signIn: 'Sign in',
  downloadDirectly: debridSettingsCopy.downloadDirectly,
} as const;
