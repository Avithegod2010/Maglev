import type { BoostStatus } from 'maglev-engine';
import { formatDecimalBytes, formatSpeed } from '../constants/format';
import { networkCopy } from '../constants/copy';
import type { PixelIconName } from '../components/PixelIcon';

const c = networkCopy.boost;

/** "1st", "2nd", "3rd", "11th", "22nd": the value shown for the day a month starts on. */
export function ordinalDay(n: number): string {
  const tens = n % 100;
  if (tens >= 11 && tens <= 13) return `${n}th`;
  switch (n % 10) {
    case 1:
      return `${n}st`;
    case 2:
      return `${n}nd`;
    case 3:
      return `${n}rd`;
    default:
      return `${n}th`;
  }
}

/** Why Boost can't be turned on right now, in the order the rules win: Wi-Fi only, VPN only, proxy. Null when it can. */
export function boostBlockedReason(n: { wifiOnly: boolean; vpnOnly: boolean; proxy: { enabled: boolean } }): string | null {
  if (n.wifiOnly) return c.disabledWifiOnly;
  if (n.vpnOnly) return c.disabledVpnOnly;
  if (n.proxy.enabled) return c.disabledProxy;
  return null;
}

export type BoostStripButton = 'stop' | 'changeLimit' | 'openSettings';

export interface BoostStripModel {
  icon: Extract<PixelIconName, 'boost' | 'boostOff'>;
  title: string;
  /** The mobile speed, drawn in the download colour before `line`. */
  speed?: string;
  line?: string;
  /** The line carries numbers: telemetry font. */
  mono: boolean;
  button: BoostStripButton | null;
}

/**
 * What the Transfers strip says, or null when there is nothing to say: Boost is off in settings, nothing is
 * downloading on Wi-Fi, or the state is one the strip hides (off, idle, stopped, and the three rules that stop Boost
 * being turned on at all).
 */
export function boostStripModel(enabled: boolean, s: BoostStatus | null, oneConnection = false): BoostStripModel | null {
  // A download on a site that signs links for one address always stays on Wi-Fi, so Boost has nothing to say about it
  // (it reads as idle). Without this line the person is left wondering why no mobile data is used.
  const stays: BoostStripModel | null = enabled && oneConnection ? { icon: 'boostOff', title: c.oneConnection, mono: false, button: null } : null;
  if (!enabled || !s || !s.downloading) return stays;
  const month = s.period === 'month';
  switch (s.state) {
    case 'boosting':
      return {
        icon: 'boost',
        title: c.stripOn,
        speed: `↓ ${formatSpeed(s.mobileBps)}`,
        line: `${c.onMobileData} · ${formatDecimalBytes(s.usedBytes)}${s.limitBytes > 0 ? ` of ${formatDecimalBytes(s.limitBytes)}` : ''} ${month ? 'this month' : 'today'}`,
        mono: true,
        button: 'stop',
      };
    case 'waiting':
      return { icon: 'boost', title: c.stripStarting, line: c.stripWaiting, mono: false, button: 'stop' };
    case 'unavailable':
      return { icon: 'boostOff', title: c.stripUnavailable, line: c.stripUnavailableLine, mono: false, button: null };
    case 'limit': {
      const size = formatDecimalBytes(s.limitBytes);
      return {
        icon: 'boostOff',
        title: c.stripPaused,
        line: month ? c.stripLimitMonth(size) : c.stripLimitDay(size),
        mono: false,
        button: 'changeLimit',
      };
    }
    case 'vpn':
      return { icon: 'boostOff', title: c.stripVpn, line: c.stripVpnLine, mono: false, button: null };
    case 'roaming':
      return { icon: 'boostOff', title: c.stripRoaming, mono: false, button: null };
    case 'hot':
      return { icon: 'boostOff', title: c.stripPaused, line: c.stripHot, mono: false, button: null };
    case 'batterySaver':
      return { icon: 'boostOff', title: c.stripPaused, line: c.stripBatterySaver, mono: false, button: null };
    case 'charging':
      return { icon: 'boostOff', title: c.stripPaused, line: c.stripCharging, mono: false, button: null };
    case 'dataSaver':
      return { icon: 'boostOff', title: c.stripDataSaver, line: c.stripDataSaverLine, mono: false, button: 'openSettings' };
    case 'idle':
    default:
      return stays;
  }
}
