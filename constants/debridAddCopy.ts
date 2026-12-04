/**
 * Words for the "Download with" choice on Add torrent. Service names come from the one table in utils/debridCopy.ts.
 * Kept apart from the Settings and Transfers words so the three screens can change without touching each other.
 */
export const debridAddCopy = {
  chipsLabel: 'Download with',
  thisPhone: 'This phone',
  checking: (service: string) => `Checking ${service}`,
  ready: (service: string) => `Ready on ${service}`,
  checkFailed: (service: string) => `Couldn't check ${service}`,
  willCheck: (service: string) => `${service} will check whether it has this.`,
  chooseFirst: "Choose where to download this. Maglev doesn't look for peers until you do.",
  notThereTitle: (service: string) => `${service} doesn't have this yet`,
  notThereBody: (service: string) =>
    `${service} can fetch it for you, which uses one of your active downloads there. Or Maglev can download it from peers.`,
  fetchIt: (service: string) => `Fetch it on ${service}`,
  downloadWithMaglev: 'Download with Maglev',
  sendTo: (service: string) => `Send to ${service}`,
  download: 'Download',
  sent: (service: string) => `Sent to ${service}.`,
  useMaglev: (service: string) => `${service} doesn't have this. Downloading with Maglev.`,
  sizeUnknown: (service: string) => `Size unknown until ${service} has it`,
  magnetOnly: (service: string) => `Only magnet links can go to ${service} for now. Choose This phone for a .torrent file.`,
  sendFailed: (service: string) => `Couldn't send this to ${service}.`,
  alreadyThere: 'This torrent is already in Transfers.',
} as const;
