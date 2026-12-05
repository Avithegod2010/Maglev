#!/usr/bin/env node
// Browser UI logic: address bar parsing, prefs, found-files tray, and the wiring the screens need.
// Needs Node 22.18+ (runs TypeScript source directly).
process.removeAllListeners('warning');
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..');

let failed = 0;
function check(name, cond, extra) {
  if (cond) console.log(`  ok   ${name}`);
  else {
    failed++;
    console.error(`  FAIL ${name}${extra ? ` (${extra})` : ''}`);
  }
}
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

async function main() {
  const u = await import('../utils/browserUrl.ts');
  const prefs = await import('../utils/prefs/browser.ts');
  const f = await import('../components/browser/foundFilter.ts');

  console.log('toBrowserUrl');
  const t = (s, e) => u.toBrowserUrl(s, e);
  check('empty', t('  ').kind === 'empty');
  check('https as is', t('https://example.com/a?b=1').url === 'https://example.com/a?b=1');
  check('http as is', t('http://example.com').url === 'http://example.com');
  check('magnet is a marker', t('magnet:?xt=urn:btih:abc').kind === 'magnet' && t('magnet:?xt=urn:btih:abc').uri === 'magnet:?xt=urn:btih:abc');
  check('bare host gets https', t('example.com/x').url === 'https://example.com/x');
  check('bare host with port', t('example.com:8080/x').url === 'https://example.com:8080/x');
  // With "Try https first" on, a bare host goes through the view's https try, which falls back to http on a bad
  // certificate; an address typed with https:// is never downgraded.
  const tf = (s) => u.toBrowserUrl(s, 'duckduckgo', [], true);
  check('https first: a bare host is tried through the upgrade', tf('example.com').url === 'http://example.com' && tf('www.example.com/a?b=1').url === 'http://www.example.com/a?b=1');
  check('https first: a typed https:// address stays https', tf('https://example.com').url === 'https://example.com' && tf('HTTPS://example.com/x').url === 'HTTPS://example.com/x');
  check('https first: a host with a port keeps https', tf('example.com:8443/x').url === 'https://example.com:8443/x');
  check('https first: local names stay http and words still search', tf('localhost:3000').url === 'http://localhost:3000' && tf('big buck bunny').url.startsWith('https://html.duckduckgo.com/'));
  check('the address bar and incoming links pass the https-first setting', (() => {
    const src = fs.readFileSync(path.join(root, 'app', 'browser.tsx'), 'utf8');
    return (src.match(/toBrowserUrl\([^)]*prefs\.httpsFirst\)/g) || []).length === 2;
  })());
  check('localhost and IPs get http',t('localhost:3000').url === 'http://localhost:3000' && t('192.168.1.5/a').url === 'http://192.168.1.5/a');
  check('words search DuckDuckGo by default', t('big buck bunny').url === 'https://html.duckduckgo.com/html/?q=big%20buck%20bunny');
  check('single word searches', t('ubuntu').url.startsWith('https://html.duckduckgo.com/html/?q=ubuntu'));
  check('engines', t('a b', 'google').url === 'https://www.google.com/search?q=a%20b' && t('a b', 'bing').url.startsWith('https://www.bing.com/search?q=') && t('a b', 'brave').url.startsWith('https://search.brave.com/search?q='));
  check('other schemes become a search', t('javascript:alert(1)').url.startsWith('https://html.duckduckgo.com/') && t('file:///etc/passwd').url.startsWith('https://html.duckduckgo.com/') && t('intent://x#Intent;end').url.startsWith('https://html.duckduckgo.com/'));
  check('a file name with a dot and spaces searches', t('my file.txt').url.startsWith('https://html.duckduckgo.com/'));
  check('query characters are escaped', t('a&b=c').url.endsWith('a%26b%3Dc'));

  console.log('custom search engines');
  const custom = [{ id: 'k1', name: 'SearXNG', template: 'https://searx.example/search?q=%s&lang=en' }];
  check('presets are templates with the same urls', u.SEARCH_TEMPLATES.duckduckgo === 'https://html.duckduckgo.com/html/?q=%s' && t('a b', 'brave').url === 'https://search.brave.com/search?q=a%20b');
  check('custom engine fills the template', u.toBrowserUrl('a b&c', 'custom:k1', custom).url === 'https://searx.example/search?q=a%20b%26c&lang=en');
  check('every %s is filled', u.toBrowserUrl('x', 'custom:k1', [{ id: 'k1', name: 'N', template: 'https://s.test/%s/?q=%s' }]).url === 'https://s.test/x/?q=x');
  check('a removed custom engine falls back to DuckDuckGo', u.toBrowserUrl('a', 'custom:gone', custom).url === 'https://html.duckduckgo.com/html/?q=a');
  const v = (x) => u.validateSearchTemplate(x);
  check('valid template', v(' https://searx.example/search?q=%s ').ok && v('https://a.test/%s').ok);
  check('no %s is refused in plain words', !v('https://a.test/search').ok && /%s/.test(v('https://a.test/search').error));
  check('only https', !v('http://a.test/?q=%s').ok && !v('javascript:alert(%s)').ok && !v('data:text/html,%s').ok && !v('intent://x/%s').ok && !v('//a.test/?q=%s').ok);
  check('needs a real host', !v('https:///?q=%s').ok && !v('https://%s.test/').ok && !v('https://a b.test/?q=%s').ok && !v('').ok);
  check('name rules', u.validateEngineName(' Kagi ').ok && !u.validateEngineName('  ').ok && !u.validateEngineName('x'.repeat(41)).ok);
  const nc = u.normalizeCustomEngines([custom[0], custom[0], { id: 'b', name: 'Bad', template: 'http://x.test/%s' }, { id: 'c d', name: 'N', template: 'https://x.test/%s' }, 5, null]);
  check('saved list drops duplicates and broken entries', nc.length === 1 && nc[0].id === 'k1');
  check('saved list holds at most 8', u.normalizeCustomEngines(Array.from({ length: 12 }, (_, i) => ({ id: 'e' + i, name: 'E' + i, template: 'https://x.test/%s' }))).length === 8);
  const pn = prefs.normalizeBrowserPrefs({ searchEngine: 'custom:k1', customEngines: custom });
  check('selection of a saved engine is kept', pn.searchEngine === 'custom:k1' && pn.customEngines.length === 1);
  check('selection of a missing engine reads as DuckDuckGo', prefs.normalizeBrowserPrefs({ searchEngine: 'custom:zz', customEngines: custom }).searchEngine === 'duckduckgo');
  check('an old preset value keeps working', prefs.normalizeBrowserPrefs({ searchEngine: 'brave' }).searchEngine === 'brave');

  console.log('hosts');
  check('hostOf', u.hostOf('https://User:pw@Sub.Example.com:8443/a?b') === 'sub.example.com' && u.hostOf('about:blank') === '');
  check('isHttpsUrl', u.isHttpsUrl('https://x.test/hosts') && !u.isHttpsUrl('http://x.test/hosts') && !u.isHttpsUrl('https://') && !u.isHttpsUrl('x.test'));
  check('toggle adds without www', u.toggleAllowedHost([], 'www.Example.com').join() === 'example.com');
  check('toggle removes a site and its subdomain form', u.toggleAllowedHost(['example.com'], 'm.example.com').length === 0);
  check('allowed covers subdomains', u.isAllowedHost(['example.com'], 'a.b.example.com') && !u.isAllowedHost(['example.com'], 'notexample.com'));
  check('notice rate limit', u.noticeAllowed(0, 100) && !u.noticeAllowed(1000, 5999) && u.noticeAllowed(1000, 6000));

  console.log('maglev://browser');
  const r = u.browserIntentRoute;
  const NOW = 1700000000000;
  // Every deep link opens as a link (never typed) with a fresh open nonce.
  const linkRoute = (url) => '/browser?url=' + encodeURIComponent(url) + '&source=link&open=' + NOW;
  check('url opens the page as a link, with a nonce', r('/browser?url=' + encodeURIComponent('https://x.test/a'), NOW) === linkRoute('https://x.test/a'));
  check('other params are dropped', r('browser?go=1&url=https%3A%2F%2Fx.test&prefill=https%3A%2F%2Fevil.test', NOW) === linkRoute('https://x.test'));
  check('a page cannot pick its source', r('/browser?url=https%3A%2F%2Fx.test&source=typed&open=5', NOW) === linkRoute('https://x.test'));
  check('non-web url is dropped', r('/browser?url=javascript%3Aalert(1)', NOW) === '/browser' && r('/browser?url=file%3A%2F%2F%2Fa', NOW) === '/browser');
  check('each deep link gets its own nonce', r('/browser?url=https%3A%2F%2Fx.test', NOW) !== r('/browser?url=https%3A%2F%2Fx.test', NOW + 1));
  const enc = encodeURIComponent('https://x.test/a');
  check('full maglev://browser?url= opens the page', r('maglev://browser?url=' + enc, NOW) === linkRoute('https://x.test/a'));
  check('maglev:///browser?url= opens the page', r('maglev:///browser?url=' + enc, NOW) === linkRoute('https://x.test/a'));
  check('full url, no param, is the bare route', r('maglev://browser') === '/browser' && r('MAGLEV://browser/') === '/browser');
  check('full url, evil scheme dropped', r('maglev://browser?url=javascript%3Aalert(1)') === '/browser');
  check('appPath leaves other schemes', u.appPath('magnet:?xt=1') === 'magnet:?xt=1' && u.appPath('https://a.test/x') === 'https://a.test/x');
  {
    const src = read('app/+native-intent.tsx');
    check('native intent normalises the full url for dl_ too', /appPath\(raw\)/.test(src));
  }
  check('other routes are left alone', r('/add-download?url=x') === null && r('/settings/browser') === null);

  console.log('prefs');
  const d = prefs.defaultBrowserPrefs();
  const SB = 'https://raw.githubusercontent.com/StevenBlack/hosts/master/hosts';
  const SEVEN = 'easylist,ubo-filters,easyprivacy,ubo-privacy,ubo-badware,ubo-unbreak,ubo-quick-fixes,hagezi-pro,maglev-fixes';
  check('defaults', d.adBlock === true && d.desktopMode === false && d.searchEngine === 'duckduckgo' && d.allowAdsHosts.length === 0 && d.filterLists.join() === SEVEN && d.customLists.length === 0);
  const n = prefs.normalizeBrowserPrefs({ adBlock: false, allowAdsHosts: ['A.com', 'a.com', 3], filterLists: ['easylist'], customLists: ['http://x/y', 'https://x/y'], searchEngine: 'nope', desktopMode: true });
  check('normalize', n.adBlock === false && n.allowAdsHosts.join() === 'a.com' && n.filterLists.join() === 'easylist,hagezi-pro,maglev-fixes' && n.customLists.join() === 'https://x/y' && n.searchEngine === 'duckduckgo' && n.desktopMode === true);
  // 1.3 and older saved list addresses: moved once, as the design's table says.
  const untouched = prefs.normalizeBrowserPrefs({ blocklistUrls: [SB], allowAdsHosts: ['shop.test'] });
  // Saved by an earlier 1.4 build: the list added since comes on once; a later "off" is kept.
  const up = prefs.normalizeBrowserPrefs({ filterLists: ['easylist'] });
  check('upgrade: a new built-in list is switched on once, other defaults stay as the user left them', up.filterLists.join() === 'easylist,hagezi-pro,maglev-fixes' && up.builtInApplied.includes('hagezi-pro') && up.builtInApplied.includes('maglev-fixes:apk'));
  check('upgrade: Maglev fixes is a bundled built-in, on by default, and the user can turn it off for good', (await import('../utils/filters/catalog.ts')).FILTER_LISTS.some((l) => l.id === 'maglev-fixes' && l.bundled) && !prefs.normalizeBrowserPrefs({ ...up, filterLists: ['easylist', 'hagezi-pro'] }).filterLists.includes('maglev-fixes'));
  // Builds that tried to download Maglev fixes switched it off when the download failed: it comes on once more.
  const lost = prefs.normalizeBrowserPrefs({ filterLists: ['easylist', 'hagezi-pro'], builtInApplied: ['easylist', 'hagezi-pro', 'maglev-fixes'] });
  check('upgrade: Maglev fixes switched off by a failed download in an earlier build comes on once, then a later off is kept', lost.filterLists.includes('maglev-fixes') && !prefs.normalizeBrowserPrefs({ ...lost, filterLists: ['easylist'] }).filterLists.includes('maglev-fixes'));
  check('fresh install: every default is marked applied, so none is switched on again', prefs.normalizeBrowserPrefs(d).filterLists.join() === SEVEN && prefs.normalizeBrowserPrefs({ ...d, filterLists: ['easylist'] }).filterLists.join() === 'easylist');
  const off = prefs.normalizeBrowserPrefs({ ...up, filterLists: ['easylist'] });
  check('upgrade: turned off afterwards, it stays off', off.filterLists.join() === 'easylist');
  check('migration: the old default becomes the eight lists, StevenBlack off', untouched.filterLists.join() === SEVEN && untouched.customLists.length === 0);
  check('migration: sites allowed to show ads stay Allowed sites', untouched.allowAdsHosts.join() === 'shop.test');
  const changed = prefs.normalizeBrowserPrefs({ blocklistUrls: [SB, 'https://lists.test/hosts'] });
  check('migration: changed addresses stay on, StevenBlack too', changed.filterLists.includes('stevenblack') && changed.customLists.join() === 'https://lists.test/hosts' && changed.filterLists.filter((x) => x.startsWith('custom-')).length === 1);
  const removedSb = prefs.normalizeBrowserPrefs({ blocklistUrls: ['https://lists.test/hosts'] });
  check('migration: StevenBlack removed stays off', !removedSb.filterLists.includes('stevenblack') && removedSb.customLists.length === 1);
  check('no usable old list falls back to the defaults', prefs.normalizeBrowserPrefs({ blocklistUrls: ['http://x'] }).filterLists.join() === SEVEN);
  check('garbage gives defaults', JSON.stringify(prefs.normalizeBrowserPrefs(null)) === JSON.stringify(d));

  console.log('uBlock Origin catalog');
  {
    const ubo = await import('../utils/filters/uboCatalog.ts');
    const cat = await import('../utils/filters/catalog.ts');
    const store = await import('../utils/filters/catalogStore.ts');
    const entry = (o) => ({ content: 'filters', group: 'ads', title: 'A list', contentURL: 'https://x.test/a.txt', cdnURLs: [], ...o });
    const file = {
      'good-1': entry({}),
      'Reg-0': entry({ group: 'regions', title: 'in: IndianList', lang: 'hi bn', contentURL: ['https://raw.githubusercontent.com/o/r/main/l.txt', 'assets/x.txt'] }),
      easylist: entry({ title: 'EasyList' }),
      'ublock-badware': entry({ group: 'default' }),
      'bad id!': entry({}),
      'http-one': entry({ contentURL: 'http://x.test/a.txt' }),
      'http-cdn': entry({ cdnURLs: ['https://ok.test/a', 'http://x.test/a'] }),
      'odd-group': entry({ group: 'weird' }),
      'not-filters': entry({ content: 'internal' }),
      'twin-a': entry({ contentURL: 'https://x.test/twin.txt' }),
      'twin-b': entry({ contentURL: 'https://x.test/twin.txt', preferred: true }),
      'emoji': entry({ contentURL: 'https://x.test/e.txt', title: '\u{1F1EE}\u{1F1F3}in: Flagged' }),
    };
    const r = ubo.validateCatalog(JSON.stringify(file));
    const ids = r.ok ? r.lists.map((l) => l.id).sort().join() : '';
    check('catalog: good entries kept, ids prefixed and lower-cased', r.ok && ids === 'ubo:emoji,ubo:good-1,ubo:reg-0,ubo:twin-b', ids);
    check('catalog: Maglev equivalents, bad ids, http addresses and unknown groups are skipped', !ids.includes('easylist') && !ids.includes('badware') && !ids.includes('bad') && !ids.includes('http') && !ids.includes('odd'));
    check('catalog: a GitHub raw address wins and bundled paths are ignored', r.ok && r.lists.find((l) => l.id === 'ubo:reg-0').url.startsWith('https://raw.githubusercontent.com/') && r.lists.find((l) => l.id === 'ubo:reg-0').langs.join() === 'hi,bn');
    check('catalog: flags are removed from titles', r.ok && r.lists.find((l) => l.id === 'ubo:emoji').title === 'in: Flagged' && ubo.displayName('in lk np: IndianList').codes.join() === 'IN,LK,NP');
    check('catalog: over 512 KB or not an object is refused', ubo.validateCatalog('x'.repeat(513 * 1024)).reason === 'size' && ubo.validateCatalog('[]').reason === 'shape' && ubo.validateCatalog('{').reason === 'json');
    check('catalog: no id can equal a Maglev id', ubo.withoutBuiltIns([{ id: 'ubo:hagezi-pro' }, { id: 'ubo:ok' }], new Set(['hagezi-pro'])).map((l) => l.id).join() === 'ubo:ok');

    const snap = store.getUboLists();
    const byId = new Map(snap.map((l) => [l.id, l]));
    check('snapshot: validated, small, https, prefixed', snap.length > 40 && snap.every((l) => /^ubo:[a-z0-9_-]{1,64}$/.test(l.id) && l.url.startsWith('https://')) && read('constants/uboCatalog.generated.ts').length < 24 * 1024);
    check('snapshot: hosts files are marked', byId.get('ubo:plowe-0').format === 'hosts' && byId.get('ubo:dpollock-0').format === 'hosts' && byId.get('ubo:urlhaus-1').format === 'standard');
    check('snapshot: Maglev\'s own lists are not repeated', !snap.some((l) => /^ubo:(easylist|easyprivacy|ublock-(filters|badware|privacy|unbreak|quick-fixes))$/.test(l.id)));
    check('snapshot: the eight defaults exist', ubo.DEFAULT_CATALOG_LISTS.every((id) => byId.has(id)));

    check('locale: tags parse', JSON.stringify(ubo.parseLocale('en-IN')) === '{"language":"en","country":"IN"}' && ubo.parseLocale('hi').country === null && ubo.parseLocale('zh-Hans-CN').country === 'CN' && ubo.parseLocale('').language === null);
    check('region: Hindi phone gets IndianList', ubo.regionPicks(snap, ubo.parseLocale('hi-IN')).join() === 'ubo:ind-0');
    check('region: an English phone in India gets IndianList by country', ubo.regionPicks(snap, ubo.parseLocale('en-IN')).join() === 'ubo:ind-0');
    check('region: English alone gets none', ubo.regionPicks(snap, ubo.parseLocale('en-US')).length === 0);
    check('region: German gets one list, Arabic its own and not the French one', ubo.regionPicks(snap, ubo.parseLocale('de-DE')).join() === 'ubo:deu-0' && ubo.regionPicks(snap, ubo.parseLocale('ar-EG')).join() === 'ubo:ara-0');
    check('region: never more than two', ['es', 'pl', 'ru', 'fr', 'nb'].every((l) => ubo.regionPicks(snap, { language: l, country: null }).length <= 2) && ubo.regionPicks(snap, { language: 'es', country: null }).length === 2);

    // Defaults and the region switch on once; a user's "off" is kept through every later run.
    const start = { filterLists: [...d.filterLists], filterAutoApplied: [] };
    const first = ubo.autoSwitchOn(start, snap, ubo.parseLocale('hi-IN'));
    check('auto: first run switches on the defaults and the region', first && ubo.DEFAULT_CATALOG_LISTS.every((id) => first.filterLists.includes(id)) && first.filterLists.includes('ubo:ind-0') && first.added.length === 9);
    check('auto: switching on records nothing as applied (that waits for the phone to have the list)', first.filterAutoApplied === undefined);
    // A first download that fails goes back off in the prefs; with nothing recorded, the next session offers it again.
    const reverted = { filterLists: [...d.filterLists], filterAutoApplied: [] };
    check('auto: a switch that went back is offered again next session', ubo.autoSwitchOn(reverted, snap, ubo.parseLocale('hi-IN')).added.length === 9);
    check('auto: but not again in the same session (skip set)', ubo.autoSwitchOn(reverted, snap, ubo.parseLocale('hi-IN'), new Set(first.added)) === null);
    check('auto: markApplied adds each id once', ubo.markApplied(['a'], ['a', 'b', 'b']).join() === 'a,b');
    const landed = { filterLists: first.filterLists, filterAutoApplied: ubo.markApplied([], first.added) };
    check('auto: a list that landed on the phone is done', ubo.autoSwitchOn({ ...landed, filterLists: d.filterLists }, snap, ubo.parseLocale('hi-IN')) === null);
    // The user's own switch records the decision, either way.
    const userOff = ubo.withToggle(landed, 'ubo:plowe-0', false);
    check('toggle: off removes the list and records it', !userOff.filterLists.includes('ubo:plowe-0') && userOff.filterAutoApplied.includes('ubo:plowe-0'));
    check('toggle: a list the user turned off stays off', ubo.autoSwitchOn(userOff, snap, ubo.parseLocale('hi-IN')) === null);
    const userOn = ubo.withToggle({ filterLists: d.filterLists, filterAutoApplied: [] }, 'ubo:plowe-0', true);
    check('toggle: on adds the list once and records it', userOn.filterLists.filter((x) => x === 'ubo:plowe-0').length === 1 && userOn.filterAutoApplied.includes('ubo:plowe-0'));
    check('toggle: a user switching a default off before it ever landed also keeps it off', ubo.autoSwitchOn(ubo.withToggle(reverted, 'ubo:plowe-0', false), snap, ubo.parseLocale('hi-IN')).added.every((id) => id !== 'ubo:plowe-0'));
    const moved = ubo.autoSwitchOn(userOff, snap, ubo.parseLocale('de-DE'));
    check('auto: a new region adds only that list', moved && moved.added.join() === 'ubo:deu-0' && !moved.filterLists.includes('ubo:plowe-0'));
    // A phone that already ran the first four defaults gets the four newer ones once, and nothing it turned off returns.
    const olds = ['ubo:urlhaus-1', 'ubo:plowe-0', 'ubo:adguard-mobile', 'ubo:ublock-cookies-easylist'];
    const newer = ['ubo:adguard-popup-overlays', 'ubo:adguard-mobile-app-banners', 'ubo:adguard-spyware-url', 'ubo:adguard-cookies'];
    const existing = { filterLists: [...d.filterLists, ...olds.filter((id) => id !== 'ubo:plowe-0')], filterAutoApplied: olds };
    const upgraded = ubo.autoSwitchOn(existing, snap, { language: null, country: null });
    check('auto: an existing phone gets the four new default lists once', upgraded && upgraded.added.join() === newer.join() && ubo.DEFAULT_CATALOG_LISTS.includes(newer[0]) && newer.every((id) => byId.has(id)));
    check('auto: the list an existing user turned off does not come back', upgraded && !upgraded.filterLists.includes('ubo:plowe-0'));
    // The four land on the phone, then the user turns one of them off.
    const offNew = ubo.withToggle({ filterLists: upgraded.filterLists, filterAutoApplied: ubo.markApplied(existing.filterAutoApplied, upgraded.added) }, 'ubo:adguard-popup-overlays', false);
    check('auto: a new default turned off stays off, and nothing more is added', ubo.autoSwitchOn(offNew, snap, { language: null, country: null }) === null);
    const offCookies = ubo.withToggle({ filterLists: upgraded.filterLists, filterAutoApplied: ubo.markApplied(existing.filterAutoApplied, upgraded.added) }, 'ubo:adguard-cookies', false);
    check('auto: AdGuard cookie notices turned off by the user stays off', !offCookies.filterLists.includes('ubo:adguard-cookies') && ubo.autoSwitchOn(offCookies, snap, { language: null, country: null }) === null);
    check('auto: once it landed, AdGuard cookie notices is not offered again', ubo.autoSwitchOn({ filterLists: upgraded.filterLists, filterAutoApplied: ubo.markApplied(existing.filterAutoApplied, upgraded.added) }, snap, { language: null, country: null }) === null);
    check('gpc: the pref is on by default and only an explicit off turns it off', d.globalPrivacyControl === true);
    // A default whose first download was refused never reached the phone: it is not recorded, so the next run offers it again; and a
    // fresh install ends with every default on, once each.
    const refusedState = { filterLists: ubo.DEFAULT_CATALOG_LISTS.filter((id) => id !== 'ubo:adguard-spyware-url'), filterAutoApplied: ubo.DEFAULT_CATALOG_LISTS.filter((id) => id !== 'ubo:adguard-spyware-url') };
    const again = ubo.autoSwitchOn(refusedState, snap, { language: null, country: null });
    check('auto: a default that never landed (refused first download) is offered again, alone', again && again.added.join() === 'ubo:adguard-spyware-url');
    const fresh = ubo.autoSwitchOn({ filterLists: [...d.filterLists], filterAutoApplied: [] }, snap, { language: null, country: null });
    check('auto: a fresh install gets all eight defaults exactly once, AdGuard cookie notices among them', fresh && ubo.DEFAULT_CATALOG_LISTS.length === 8 && fresh.filterLists.includes('ubo:adguard-cookies') && ubo.DEFAULT_CATALOG_LISTS.every((id) => fresh.filterLists.filter((x) => x === id).length === 1));
    check('auto: the defaults are not in the fresh prefs, they come at run time', !d.filterLists.some((id) => id.startsWith('ubo:')) && d.filterAutoApplied.length === 0);

    const cfg = cat.filterConfigOf(['easylist', 'ubo:plowe-0', 'ubo:gone', 'ubo:ind-0'], [], snap, ['ubo:plowe-0', 'easylist']);
    check('config: catalog lists carry their address and format, unknown ones are dropped', cfg.enabled.join() === 'easylist,ubo:plowe-0,ubo:ind-0' && cfg.catalog.length === 2 && cfg.catalog[0].format === 'hosts' && cfg.quiet.join() === 'ubo:plowe-0');

    // The feed: a commit at least a day old, then jsDelivr, never the raw address.
    const asked = [];
    const sha = 'a'.repeat(40);
    const fetchFn = async (url) => {
      asked.push(url);
      if (url.startsWith('https://api.github.com/')) return { ok: true, status: 200, text: async () => JSON.stringify([{ sha }]) };
      return { ok: true, status: 200, text: async () => '{}' };
    };
    const now = Date.UTC(2026, 11, 4, 12, 0, 0);
    await ubo.fetchCatalogText(fetchFn, now);
    check('feed: jsDelivr at a commit named by GitHub, until a day ago, never the raw address', asked.length === 2 && asked[0].includes('repos/gorhill/uBlock/commits') && asked[0].includes('until=2026-12-03T12%3A00%3A00Z') && asked[1] === `https://cdn.jsdelivr.net/gh/gorhill/uBlock@${sha}/assets/assets.json` && !asked.some((u) => u.includes('raw.githubusercontent.com')));
    const none = await ubo.fetchCatalogText(async (url) => ({ ok: true, status: 200, text: async () => (url.startsWith('https://api.github.com/') ? '[]' : 'x') }), now);
    check('feed: no commit a day old means no fetch', none === null);
    // limitedFeed: User-Agent, a 15 s abort, a 512 KB cap.
    {
      let seen = null;
      const base = (body, extra = {}) => async (url, init) => {
        seen = init;
        return { ok: true, status: 200, headers: { get: () => extra.length ?? null }, text: async () => body };
      };
      const ok = await ubo.limitedFeed(base('{}'))('https://x.test/a', { headers: { Accept: 'x' } });
      check('limitedFeed: sends User-Agent Maglev and keeps other headers', seen.headers['User-Agent'] === 'Maglev' && seen.headers.Accept === 'x' && (await ok.text()) === '{}');
      check('limitedFeed: constants', ubo.FEED_TIMEOUT_MS === 15000 && ubo.FEED_MAX_BYTES === 512 * 1024);
      check('limitedFeed: a stated length over the cap is refused', await ubo.limitedFeed(base('x', { length: String(600 * 1024) }))('https://x.test/').then(() => false, () => true));
      check('limitedFeed: a body over the cap is refused', await ubo.limitedFeed(base('x'.repeat(512 * 1024 + 1)))('https://x.test/').then(() => false, () => true));
      const hang = (url, init) => new Promise((_, rej) => init.signal.addEventListener('abort', () => rej(new Error('aborted'))));
      check('limitedFeed: a request that hangs is aborted', await ubo.limitedFeed(hang, 20)('https://x.test/').then(() => false, (e) => e.message === 'aborted'));
    }
    {
      const idx = read('utils/filters/index.ts');
      check('wiring: Update now asks native first and sends no catalog request when Wi-Fi-only or VPN-only forbids it (BLOCKED)', /const res = await filtersUpdateNow\(\);\s*if \(!res\.ok && res\.code === 'BLOCKED'\) return res;\s*await refreshUboCatalog\(catalogFeed\)/.test(idx) && !/Promise\.all\(\[refreshUboCatalog/.test(idx));
      const kt = (f) => read('modules/maglev-engine/android/src/main/java/com/maglev/engine/browser/' + f);
      check('wiring: a catalog list\'s first download may have a wider share of unreadable lines (uBO URL tracking list is 6.7%), later copies are held to the copy in use', /FIRST_CATALOG_UNREADABLE = 0\.25/.test(kt('filters/FilterStore.kt')) && /firstCatalog = old == null && list\.pinnedFirst/.test(kt('filters/FilterStore.kt')));
      {
        const store = kt('filters/FilterStore.kt');
        const cat = kt('filters/FilterCatalog.kt');
        const fixes = /FilterList\("maglev-fixes"[^\n]*/.exec(cat)?.[0] ?? '';
        check('wiring: Maglev fixes is carried by the APK only: never downloaded, so no address that does not exist yet can fail it', /refresh = false/.test(fixes) && !/raw\.githubusercontent|GitHubSource/.test(fixes));
        check('wiring: a bundled list the phone has no copy of, or one only the APK carries, is taken from the APK and never fetched', /private fun fromApk\(list: FilterList, old: Meta\?\): Boolean = list\.bundled && \(!list\.refresh \|\| old == null\)/.test(store) && /if \(fromApk\(list, old\)\) \{[^}]*copyAsset\(c, id, target\)[\s\S]{0,600}?staged\[id\] = Staged\(m\)\s*continue\s*\}\s*try \{[\s\S]{0,400}?FilterFetch\.fetch\(list/.test(store));
        check('wiring: taking a list from the APK never waits for the network rules and its row never says Downloading', /val ids = if \(held\) local else all/.test(store) && /downloading = downloading \+ remote/.test(store));
        check('wiring: after an app update, a list only the APK carries is taken again when its copy in use differs', /apkShaLocked\(id\)\?\.let \{ it != m\.sha \}/.test(store));
      }
      check('wiring: a frame the blocker hid gets its own display back when its src changes to an allowed address', /data-maglev-hid/.test(kt('filters/CosmeticScripts.kt')) && /removeAttribute\('data-maglev-hid'\)/.test(kt('filters/CosmeticScripts.kt')));
      const view = kt('MaglevBrowserView.kt');
      check('wiring: WebView debugging and the blocked-request log are on in pull request builds only, never in com.maglev', (() => {
        const calls = view.match(/setWebContentsDebuggingEnabled\([^)]*\)/g) || [];
        const gate = /if \(context\.packageName == PR_PACKAGE\) \{\s*prBuild = true\s*WebView\.setWebContentsDebuggingEnabled\(true\)\s*\}/.test(view);
        const pkg = /private const val PR_PACKAGE = "com\.maglev\.pr"\n/.test(view);
        const log = /private fun logBlocked\(how: String, types: List<String>, url: String, source: String, ruleHost: String\?\) \{\s*if \(!prBuild\) return/.test(view) && /"\$how \$\{types\.joinToString\("\|"\)\} \$\{u\.host\}\$\{u\.path \?: ""\} src=\$\{Uri\.parse\(source\)\.host\}"/.test(view) && /Log\.i\(BLOCK_TAG, "\$line list=\$list"\)/.test(view);
        return calls.length === 1 && gate && pkg && log && !/prBuild = true/.test(view.replace(/if \(context\.packageName == PR_PACKAGE\) \{\s*prBuild = true/, ''));
      })());
      check('wiring: a redirect target is the page address a certificate error is matched against', /redirectInFlight = request\.isRedirect\n[\s\S]{0,300}mainRequestUrl = uri\.toString\(\)/.test(view) && /if \(url != null\) mainRequestUrl = url/.test(view));
      check('wiring: a certificate error counts only for the main-frame load, and secure follows the refused address', /failed\.substringBefore\('#'\) != mainRequestUrl\?\.substringBefore\('#'\)\) return/.test(view) && /sslRefusedUrl != url/.test(view) && !/sslFailed/.test(view));
      check('wiring: the refused notice follows the view\'s own flag, not every loading event', /e\.sslRefused\) d\.refused = 'ssl'/.test(read('app/browser.tsx')));
      check('wiring: the screen toggles through toggleFilterList, which records the decision', /toggleFilterList\(id, on\)/.test(read('app/settings/browser-blocklists.tsx')) && /withToggle\(/.test(idx));
      check('wiring: applied is recorded only for lists on the phone', /l\.on && l\.onPhone && autoThisRun\.has/.test(idx) && !/filterAutoApplied: r\./.test(idx));
    }
    check('wiring: the screen groups, collapses Regions and says where lists come from', /useUboLists/.test(read('app/settings/browser-blocklists.tsx')) && /regionsOpen/.test(read('app/settings/browser-blocklists.tsx')) && /downloadedNote/.test(read('app/settings/browser-blocklists.tsx')));
  }
  prefs.updateBrowserPrefs({ desktopMode: true });
  check('update persists in the cache', prefs.getBrowserPrefs().desktopMode === true);

  console.log('found tray');
  const mk = (id, kind, over = {}) => ({ id, url: `https://x.test/${id}`, kind, mime: null, ext: null, name: id, size: null, width: null, height: null, source: 'network', stream: null, pageUrl: 'https://x.test', pageTitle: 't', ...over });
  const items = [mk('a', 'video', { size: 100 }), mk('b', 'image'), mk('c', 'video', { size: 900 }), mk('d', 'video'), mk('e', 'document'), mk('f', 'video', { size: 900 })];
  const counts = f.countByKind(items);
  check('counts', counts.all === 6 && counts.video === 4 && counts.image === 1 && counts.audio === 0);
  check('zero segments hidden, All kept', f.visibleFilters(counts).join() === 'all,video,image,document' && f.visibleFilters(f.countByKind([])).join() === 'all');
  check('video: size desc, then newest', f.sortFound(items, 'video').map((i) => i.id).join() === 'f,c,a,d');
  check('all: size desc for every kind, unknown last, then newest (0.20)', f.sortFound(items, 'all').map((i) => i.id).join() === 'f,c,a,e,d,b');
  check('filter keeps one kind', f.sortFound(items, 'image').length === 1);
  {
    const h = (id, path, over = {}) => mk(id, 'video', { url: 'https://s.test' + path, stream: 'hls', pageUrl: 'https://p.test', ...over });
    const m = h('m', '/x36/x36.m3u8');
    const hid = f.hideVariantPlaylists([m, h('v0', '/x36/url_0/a.m3u8'), h('v1', '/x36/url_2/b.m3u8'), h('v2', '/x36/c.m3u8'), mk('mp4', 'video')]);
    check('variants of a master are hidden', hid.map((i) => i.id).join() === 'm,mp4');
    check('a lone stream is kept', f.hideVariantPlaylists([h('v0', '/x36/url_0/a.m3u8')]).length === 1);
    check('a different page or origin is kept', f.hideVariantPlaylists([m, h('o', '/x36/o.m3u8', { pageUrl: 'https://q.test' }), h('p', '/x36/p.m3u8', { url: 'https://other.test/x36/p.m3u8' })]).length === 3);
    check('a playlist in a sibling folder above is kept', f.hideVariantPlaylists([h('a', '/x/a/m.m3u8'), h('b', '/x/b.m3u8')]).length === 2);
    check('a playlist at the server root hides nothing', f.hideVariantPlaylists([h('r', '/master.m3u8'), h('s', '/films/b/master.m3u8')]).length === 2);
    check('browser wires hideVariantPlaylists (through visibleFound, which also hides dismissed rows)', /visibleFound\(foundAll/.test(read('app/browser.tsx')) && /hideVariantPlaylists\(items\)/.test(read('components/browser/foundDismiss.ts')));
  }
  check('empty filter falls back to All', f.effectiveFilter('audio', counts) === 'all' && f.effectiveFilter('video', counts) === 'video');
  const merged = f.mergeFound(items, [mk('a', 'video'), mk('z', 'audio')]);
  check('merge skips known ids', merged.length === 7 && merged[6].id === 'z');
  const many = f.mergeFound([], Array.from({ length: 520 }, (_, i) => mk('i' + i, 'image')));
  check('merge caps at 500, newest kept', many.length === 500 && many[499].id === 'i519' && many[0].id === 'i20');
  check('installers', ['apk', 'exe', 'msi', 'dmg', 'bat', 'cmd', 'scr'].every((e) => f.isInstaller({ ext: e, name: 'x' })) && f.isInstaller({ ext: null, name: 'Setup.EXE' }) && !f.isInstaller({ ext: 'zip', name: 'a.zip' }));
  check('stream tags', f.streamTag({ stream: 'hls' }) === 'HLS' && f.streamTag({ stream: 'dash' }) === 'DASH' && f.streamTag({ stream: null }) === null);

  console.log('stream choices');
  const sc = await import('../components/browser/streamChoice.ts');
  const V = (id, height, bandwidth, estBytes, audio = 'muxed') => ({ id, height, width: null, bandwidth, codecs: null, estBytes, audio });
  const vs = [V('a', 720, 2e6, 1.5e9), V('b', 1080, 4e6, 1.2 * 1024 ** 3), V('c', 480, 1e6, null)];
  check('default is the tallest', sc.defaultVariant(vs).id === 'b' && sc.defaultVariant([]) === null);
  check('default without heights is the biggest bandwidth', sc.defaultVariant([V('x', null, 1e6, null), V('y', null, 3e6, null)]).id === 'y');
  check('label has height and size', sc.qualityLabel(vs[1], vs) === '1080p · ~1.2 GB');
  check('label omits unknown size', sc.qualityLabel(vs[2], vs) === '480p');
  const blind = [V('x', null, 1e6, null), V('y', null, 2e6, null), V('z', null, 3e6, null)];
  {
    const au = { id: 'v9', height: null, width: null, bandwidth: 128000, codecs: 'mp4a.40.2', estBytes: 1015808, audio: 'muxed' };
    const vid = { id: 'v1', height: 720, width: 1280, bandwidth: 2000000, codecs: 'avc1.4d401f,mp4a.40.2', estBytes: null, audio: 'muxed' };
    check('audio-only variant is labelled Audio only', sc.qualityName(au, [au, vid]) === 'Audio only' && /^Audio only · ~/.test(sc.qualityLabel(au, [au, vid])));
    check('blind variant with a video codec is still tiered', sc.qualityName({ ...vid, height: null }, [{ ...vid, height: null }]) === 'Medium quality');
    check('no codecs info is not called audio only', sc.isAudioOnly({ ...au, codecs: null }) === false);
    const b1 = { ...vid, id: 'b1', height: null, bandwidth: 1 }, b2 = { ...vid, id: 'b2', height: null, bandwidth: 2 };
    check('audio-only does not shift the quality tiers', sc.qualityName(b1, [b1, b2, au]) === 'Low quality' && sc.qualityName(b2, [b1, b2, au]) === 'High quality');
  }
  check('stream links are told by path', sc.streamKindOfLink('https://a.test/x/v.m3u8?t=1') === 'hls' && sc.streamKindOfLink('https://a.test/v.MPD#x') === 'dash' && sc.streamKindOfLink('https://a.test/v.mp4') === null && sc.streamKindOfLink('https://a.test/m3u8/file.zip') === null);
  check('add download sends an IS_STREAM answer to the stream sheet', /'IS_STREAM'/.test(read('app/add-download.tsx')));
  check('a probe answer that lands after the save sheet closed is dropped', /const mine = \+\+token\.current;\s*if \(!url \|\| !target\) return;/.test(read('components/browser/FoundDownload.tsx')));
  check('a playlist handed from the save sheet keeps its referer and user agent', /openStreamFor\(t\.url, kind, \{[^}]*referer: t\.referer, userAgent: t\.userAgent/.test(read('app/browser.tsx')) && /openStreamFor\(e\.url, streamKind, \{[^}]*referer: e\.referer, userAgent: e\.userAgent/.test(read('app/browser.tsx')));
  check('add download probes streams and opens the stream sheet', /streamKindOfLink\(input\)/.test(read('app/add-download.tsx')) && /<StreamSheet item=\{streamItem\}/.test(read('app/add-download.tsx')));
  check('no height falls back to bandwidth tiers', sc.qualityName(blind[0], blind) === 'Low quality' && sc.qualityName(blind[1], blind) === 'Medium quality' && sc.qualityName(blind[2], blind) === 'High quality' && sc.qualityName(blind[0], [blind[0]]) === 'Medium quality');
  const tr = [{ id: 't1', lang: 'en', name: 'English', bandwidth: null }, { id: 't2', lang: 'fr', name: null, bandwidth: null }, { id: 't3', lang: null, name: null, bandwidth: null }];
  check('audio label: name, lang, Track N', sc.audioLabel(tr[0], 0) === 'English' && sc.audioLabel(tr[1], 1) === 'fr' && sc.audioLabel(tr[2], 2) === 'Track 3');
  check('audio picker only for separate audio with 2+ tracks', sc.needsAudioPicker(V('s', 1, 1, 1, 'separate'), tr) && !sc.needsAudioPicker(V('m', 1, 1, 1, 'muxed'), tr) && !sc.needsAudioPicker(V('s', 1, 1, 1, 'separate'), [tr[0]]));
  check('default audio is first, a valid pick is kept', sc.defaultAudio(tr) === 't1' && sc.defaultAudio(tr, 't2') === 't2' && sc.defaultAudio(tr, 'gone') === 't1' && sc.defaultAudio([]) === null);
  const sel = sc.buildSelection('hls', { audioTracks: tr }, V('s', 1, 1, 1, 'separate'), 't2');
  check('selection carries audio only when separate', sel.audioId === 't2' && sel.variantId === 's' && sel.kind === 'hls' && !('audioId' in sc.buildSelection('dash', { audioTracks: tr }, V('m', 1, 1, 1, 'muxed'), 't2')));
  // MP4 is not a choice: the engine rewraps a single MPEG-TS stream by itself, so the selection never asks for it.
  const combined = V('combined', 480, 640, 700000, 'muxed');
  check('the selection has no MP4 switch', !('remuxToMp4' in sc.buildSelection('hls', { audioTracks: [] }, combined)) && !('canSaveAsMp4' in sc));
  const sheetSrc = fs.readFileSync(path.join(root, 'components/browser/StreamSheet.tsx'), 'utf8');
  check('the quality sheet shows no MP4 switch', !/Toggle/.test(sheetSrc) && !/saveAsMp4/i.test(sheetSrc));
  check('the quality sheet adds once, even on a double tap', /if \(phase !== 'ready' \|\| !probe \|\| !variant\) return;/.test(sheetSrc));

  console.log('wiring');
  const exists = (p) => fs.existsSync(path.join(root, p));
  check('screens exist', exists('app/browser.tsx') && exists('app/settings/browser.tsx') && exists('components/browser/FoundTray.tsx'));
  if (exists('app/browser.tsx')) {
    const b = read('app/browser.tsx');
    check('browser never feeds onPage.url back into the url prop', !/setUrl\(\s*e\.url|setUrl\(\s*page\.url|url=\{page\.url/.test(b));
    check('browser handles back while the page can go back', /canGoBack/.test(b) && /goBack\(\)/.test(b) && /BackHandler/.test(b));
    check('downloads send the page user agent', /User-Agent/.test(read('components/browser/FoundDownload.tsx')));
    check('streams do not say "later"', !/later version/i.test(b + read('components/browser/FoundTray.tsx') + read('constants/copy.ts')));
  }
  check('stream sheet probes and starts with the stream selection', /probeStream/.test(read('components/browser/StreamSheet.tsx')) && /stream:/.test(read('components/browser/StreamSheet.tsx')) && /StreamSheet/.test(read('app/browser.tsx')));
  check('native intent routes maglev://browser', /browserIntentRoute/.test(read('app/+native-intent.tsx')));
  {
    const b = read('app/browser.tsx');
    const k = read('modules/maglev-engine/android/src/main/java/com/maglev/engine/browser/MaglevBrowserView.kt');
    check('a download hand-off ends loading in the screen', /onDownloadRequest: \(id, e\)[\s\S]{0,400}loading: false/.test(b));
    check('Stop always clears loading in the screen', /view\(\)\?\.stop\(\);\s*patch\(activeId, \(d\) => void \(d\.page = d\.page \? \{ \.\.\.d\.page, loading: false \}/.test(b));
    const stop = /^ {4}fun stop\(\) \{([\s\S]*?)^ {4}\}/m.exec(k)?.[1] ?? '';
    check('native download hand-off and stop emit loading false',
      /private fun onDownload[\s\S]{0,900}loading = false[\s\S]{0,40}emitPage/.test(k) &&
      /loading = false[\s\S]*?emitPage\(\)/.test(stop));
    check('Stop cancels pending loads and forgets the redirect source',
      /startToken\+\+[\s\S]*?navigationUrl = null[\s\S]*?webView\.stopLoading\(\)/.test(stop));
  }
  check('perf measure prints null percentiles when no frames', /f\+0 == 0[\s\S]{0,120}\\"p50\\":null[\s\S]{0,200}no frames \(list empty\?\)/.test(read('scripts/perf/measure.sh')));
  // 0.15: the Browser button is a compact labelled button (globe + the word) that hides when the Browser tab is on.
  check('search tab has a labelled Browser button', />\s*Browser\s*</.test(read('app/(tabs)/search.tsx')) && /accessibilityLabel="Open the browser"/.test(read('app/(tabs)/search.tsx')));
  check('settings list has Browser row', /route: 'browser'/.test(read('app/(tabs)/settings.tsx')));
  check('add-download offers Open in browser', /Open in browser/.test(read('app/add-download.tsx')));

  if (failed) {
    console.error(`\n${failed} check(s) failed`);
    process.exit(1);
  }
  console.log('\nAll browser UI checks passed.');
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
