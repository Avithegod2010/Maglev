#!/usr/bin/env node
/**
 * OpenSubtitles.com contract & unit checks (Issue #259):
 *  - State machine invariants (never download when exhausted, rejected key never stays working,
 *    no moviehash for typed or incomplete files, consent + key gate)
 *  - Secure storage isolation (key/token stay in SecretStore; passwords are never stored)
 *  - REST v1 query parameters across movies, episodes, season packs, anime, IMDb/TMDB ids, typed names
 *  - Tagging (`moviehash_match` -> `hash` / "Fits this file", `release`, `title`) & cross-provider merge
 *  - Error recovery (`401`/`403` key revocation, `406` quota exhaustion, `429` rate limit)
 */
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');

const root = path.join(__dirname, '..');
const mod = (rel) => import(pathToFileURL(path.join(root, rel)).href);

let failed = 0;
function check(name, cond, detail) {
  if (cond) console.log(`  ok   ${name}`);
  else {
    failed++;
    console.error(`  FAIL ${name}${detail !== undefined ? ` (${JSON.stringify(detail)})` : ''}`);
  }
}

function makeMemoryStores() {
  const kvData = new Map();
  const secretData = new Map();
  const kv = {
    getItem: (k) => kvData.get(k) ?? null,
    setItem: (k, v) => kvData.set(k, v),
  };
  const secrets = {
    get: async (k) => secretData.get(k) ?? null,
    set: async (k, v) => {
      secretData.set(k, v);
    },
    remove: async (k) => {
      secretData.delete(k);
    },
  };
  return { kvData, secretData, kv, secrets };
}

(async () => {
  const M = await mod('utils/subtitles/opensubtitlesMachine.ts');
  const P = await mod('utils/subtitles/opensubtitlesPrefs.ts');
  const OS = await mod('utils/subtitles/providers/opensubtitles.ts');
  const Rank = await mod('utils/subtitles/rank.ts');
  const Search = await mod('utils/subtitles/search.ts');
  const Sheet = await mod('components/subtitles/sheetMachine.ts');

  console.log('opensubtitlesMachine invariants');
  let st = M.INITIAL_OPENSUBTITLES_STATE;
  check('starts with no key and cannot search/download', !M.canSearchOpenSubtitles(st, { consentAccepted: true, sourceEnabled: true }));

  st = M.reduceOpenSubtitles(st, { type: 'KEY_CHECK_START' });
  st = M.reduceOpenSubtitles(st, { type: 'KEY_CHECK_PASS', limit: 5, remaining: 5 });
  check('consent gate blocks search until consentAccepted is true', !M.canSearchOpenSubtitles(st, { consentAccepted: false, sourceEnabled: true }));
  check('consent + working key + enabled allows search & download', M.canDownloadOpenSubtitles(st, { consentAccepted: true, sourceEnabled: true, now: 1000 }));

  const now = 1_764_800_000_000;
  st = M.reduceOpenSubtitles(st, { type: 'QUOTA_EXHAUSTED', resetAt: now + 3600_000, now });
  check('exhausted blocks download before resetAt', !M.canDownloadOpenSubtitles(st, { consentAccepted: true, sourceEnabled: true, now: now + 1000 }));
  check('exhausted allows download once resetAt has passed', M.canDownloadOpenSubtitles(st, { consentAccepted: true, sourceEnabled: true, now: now + 3600_001 }));

  st = M.reduceOpenSubtitles(st, {
    type: 'LOGIN_OK',
    username: 'alice',
    expiresAt: now + 86_400_000,
    baseUrl: 'vip-api.opensubtitles.com',
    limit: 20,
    userLevel: 'VIP Member',
  });
  st = M.reduceOpenSubtitles(st, { type: 'KEY_REVOKED_AT_RUNTIME' });
  check('rejected key never stays working and clears valid token', st.keyState === 'rejected' && st.tokenState === 'none');
  check('sanitizeQueryHash never leaks hash for typed or incomplete files', M.sanitizeQueryHash('0123456789abcdef', { complete: true, typed: true }) === undefined && M.sanitizeQueryHash('0123456789abcdef', { complete: false, typed: false }) === undefined && M.sanitizeQueryHash('0123456789abcdef', { complete: true, typed: false }) === '0123456789abcdef');

  console.log('\nopensubtitlesPrefs & secrets isolation');
  const mem = makeMemoryStores();
  const store = P.createOpenSubtitlesPrefsStore(mem.kv, mem.secrets);
  check('unconfigured status reads Add OpenSubtitles', P.openSubtitlesStatus(store.get(), false, now).title === 'Add OpenSubtitles');

  await store.saveTestedKey('secret_api_key_123', { limit: 5, remaining: 5 });
  check('API key stays only in SecretStore, never in KV JSON', mem.secretData.get(P.OPENSUBTITLES_API_KEY_SECRET) === 'secret_api_key_123' && !String(mem.kvData.get(P.OPENSUBTITLES_KV_KEY)).includes('secret_api_key_123'));

  await store.saveLogin('jwt_token_xyz', {
    username: 'alice',
    expiresAt: now + 86_400_000,
    baseUrl: OS.normalizeApiBaseUrl('vip-api.opensubtitles.com'),
    limit: 20,
    remaining: 17,
    userLevel: 'Free',
  });
  check('token stays only in SecretStore and status shows 17 of 20', mem.secretData.get(P.OPENSUBTITLES_TOKEN_SECRET) === 'jwt_token_xyz' && !String(mem.kvData.get(P.OPENSUBTITLES_KV_KEY)).includes('jwt_token_xyz') && P.openSubtitlesStatus(store.get(), true, now).line === 'Connected · 17 of 20 left today');

  console.log('\nREST query mapping across media types');
  const movieQ = Search.buildQuery({ fileName: 'Dune.Part.Two.2024.1080p.WEB-DL.H264-FLUX.mkv', videoBytes: 5_000_000, hash: '8e245d9679d31e12' }, ['en', 'pt-BR']);
  movieQ.imdbId = 'tt15239678';
  movieQ.tmdbId = 693134;
  const movieP = OS.buildSearchParams(movieQ, { isComplete: true, isTyped: false });
  check(
    'movie query sends moviehash, type=movie, year, imdb_id, tmdb_id, languages',
    movieP.get('moviehash') === '8e245d9679d31e12' &&
      movieP.get('type') === 'movie' &&
      movieP.get('year') === '2024' &&
      movieP.get('imdb_id') === '15239678' &&
      movieP.get('tmdb_id') === '693134' &&
      movieP.get('languages') === 'en,pt-br',
    movieP.toString(),
  );

  const epQ = Search.buildQuery({ fileName: 'Severance.S02E03.1080p.WEB-DL.mkv', videoBytes: 2_000_000, hash: 'abcdef0123456789' }, ['en']);
  const epP = OS.buildSearchParams(epQ, { isComplete: true, isTyped: false });
  check('episode query sends type=episode, season_number=2, episode_number=3', epP.get('type') === 'episode' && epP.get('season_number') === '2' && epP.get('episode_number') === '3' && epP.get('moviehash') === 'abcdef0123456789', epP.toString());

  const animeQ = Search.buildQuery({ fileName: '[SubsPlease] Frieren - 24 (1080p).mkv', videoBytes: 1_500_000, hash: 'fedcba9876543210' }, ['en']);
  const animeP = OS.buildSearchParams(animeQ, { isComplete: true, isTyped: false });
  check('anime query handles absolute episode without year', animeP.get('type') === 'episode' && animeP.get('episode_number') === '24' && animeP.get('year') === null, animeP.toString());

  const typedQ = Search.buildQuery({ fileName: 'Dune.Part.Two.2024.1080p.WEB-DL.H264-FLUX.mkv', videoBytes: 5_000_000, hash: '8e245d9679d31e12', searchName: 'Dune Part Two' }, ['en']);
  const typedP = OS.buildSearchParams(typedQ, { isComplete: true, isTyped: true });
  check('typed query never sends moviehash', typedQ.hash === undefined && typedP.get('moviehash') === null);

  console.log('\nranking, merging, 406 season-pack halt & 401/429 handling');
  const osJson = {
    data: [
      {
        attributes: {
          language: 'en',
          release: 'Dune.Part.Two.2024.1080p.WEB-DL.H264-FLUX',
          moviehash_match: true,
          download_count: 100,
          hearing_impaired: false,
          files: [{ file_id: 901, file_name: 'dune.srt' }],
        },
      },
      {
        attributes: {
          language: 'en',
          release: 'Dune.Part.Two.2024.720p.CAM-OTHER',
          moviehash_match: false,
          download_count: 500,
          hearing_impaired: false,
          files: [{ file_id: 902, file_name: 'dune-other.srt' }],
        },
      },
    ],
  };
  const parsed = OS.parseSearchResults(osJson, movieQ);
  check('moviehash_match: true maps to hash, non-matching release maps to title', parsed[0].matchedBy === 'hash' && parsed[1].matchedBy === 'title');

  const otherSourceCopy = {
    providerId: 'podnapisi',
    id: 'p1',
    language: 'en',
    releaseName: 'Dune.Part.Two.2024.1080p.WEB-DL.H264-FLUX',
    matchedBy: 'release',
    downloads: 9999,
  };
  const ranked = Rank.rankCandidates([otherSourceCopy, ...parsed], {
    fileName: movieQ.fileName,
    episodeConfidence: 'sure',
    languages: ['en'],
    hearingImpaired: 'both',
  });
  const merged = Sheet.mergeRows(ranked);
  check('hash copy leads merged row ("Fits this file") while keeping sibling source as fallback', merged[0].group === 'fits' && merged[0].sources[0].providerId === 'opensubtitles' && merged[0].sources[1].providerId === 'podnapisi');

  // Mock fetch provider end-to-end: search headers, download 200 quota tracking, 406 pre-flight block on next episode, 401 revoke.
  let consent = true;
  let sourceOn = true;
  let clock = now;
  const calls = [];
  const fakeFetch = async (url, init) => {
    calls.push({ url: String(url), headers: init.headers, method: init.method });
    if (String(url).includes('/subtitles?')) {
      return new Response(JSON.stringify(osJson), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    if (String(url).endsWith('/download')) {
      return new Response(
        JSON.stringify({
          link: 'https://cdn.opensubtitles.example/sub.srt',
          file_name: 'dune.srt',
          remaining: 0,
          requests: 5,
          reset_time_utc: new Date(clock + 3600_000).toISOString(),
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }
    return new Response('{}', { status: 404 });
  };
  const provider = OS.createOpenSubtitlesProvider({
    getStore: () => store,
    hasConsent: () => consent,
    isSourceEnabled: () => sourceOn,
    fetchFn: fakeFetch,
    downloadBytes: async () => new TextEncoder().encode('1\n00:00:01,000 --> 00:00:02,000\nHello world\n'),
    userAgent: 'Maglev v1.4',
    now: () => clock,
  });

  const hits = await provider.search(movieQ, { baseUrl: OS.OPENSUBTITLES_DEFAULT_BASE_URL, signal: new AbortController().signal });
  check('search sends Api-Key, User-Agent, Bearer token and returns candidates', hits.length === 2 && calls[0].headers['Api-Key'] === 'secret_api_key_123' && calls[0].headers['User-Agent'] === 'Maglev v1.4' && calls[0].headers.Authorization === 'Bearer jwt_token_xyz');

  const payload = await provider.download(hits[0], { baseUrl: OS.OPENSUBTITLES_DEFAULT_BASE_URL, signal: new AbortController().signal });
  check('download returns SRT payload and flips allowance to exhausted when remaining reaches 0', payload.kind === 'text' && payload.format === 'srt' && store.get().allowance === 'exhausted' && store.get().remaining === 0);

  // Next episode in a season pack must fail closed without making a POST /download network call.
  const callsBefore = calls.length;
  let blockedCode = null;
  try {
    await provider.download(hits[0], { baseUrl: OS.OPENSUBTITLES_DEFAULT_BASE_URL, signal: new AbortController().signal });
  } catch (e) {
    blockedCode = e.code;
  }
  check('second download while exhausted refuses before network (0 HTTP calls)', blockedCode === 'limit' && calls.length === callsBefore);

  // Key revocation (401/403 without token) flips keyState to rejected cleanly.
  await store.clearLogin();
  await store.saveTestedKey('bad_key_403', { limit: 5, remaining: 5 });
  const revokeProv = OS.createOpenSubtitlesProvider({
    getStore: () => store,
    hasConsent: () => true,
    isSourceEnabled: () => true,
    fetchFn: async () => new Response('Forbidden', { status: 403 }),
    now: () => clock,
  });
  let rejectedThrown = false;
  try {
    await revokeProv.search(movieQ, { baseUrl: OS.OPENSUBTITLES_DEFAULT_BASE_URL, signal: new AbortController().signal });
  } catch {
    rejectedThrown = true;
  }
  check('HTTP 403 revokes key so it never stays working', rejectedThrown && store.get().keyState === 'rejected');

  console.log('\nGreptile regression checks (PR #493 review fixes)');
  // 1. P1: signing in after exhausting anonymous quota clears stale 0 and fetches account allowance.
  const m1 = makeMemoryStores();
  const s1 = P.createOpenSubtitlesPrefsStore(m1.kv, m1.secrets);
  await s1.saveTestedKey('key_anon_1', { limit: 5, remaining: 1 });
  s1.markExhausted(now + 3600_000, now);
  check('anonymous exhaustion blocks download before login', !M.canDownloadOpenSubtitles(s1.get(), { consentAccepted: true, sourceEnabled: true, now }));
  const loginRes = await OS.loginOpenSubtitles({
    apiKey: 'key_anon_1',
    username: 'alice',
    password: 'pw',
    now,
    fetchFn: async (url) => {
      if (String(url).endsWith('/login')) {
        return new Response(
          JSON.stringify({ token: 'tok20', base_url: 'vip-api.opensubtitles.com', user: { allowed_downloads: 20, level: 'Free' } }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      if (String(url).endsWith('/infos/user')) {
        return new Response(
          JSON.stringify({ data: { allowed_downloads: 20, remaining_downloads: 18, reset_time_utc: new Date(now + 7200_000).toISOString(), level: 'Free' } }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      return new Response('{}', { status: 404 });
    },
  });
  check('loginOpenSubtitles fetches /infos/user remaining downloads', loginRes.ok && loginRes.remaining === 18 && loginRes.limit === 20);
  if (loginRes.ok) {
    await s1.saveLogin(loginRes.token, {
      username: 'alice',
      expiresAt: loginRes.expiresAt,
      baseUrl: loginRes.baseUrl,
      limit: loginRes.limit,
      remaining: loginRes.remaining,
      resetAt: loginRes.resetAt,
      userLevel: loginRes.userLevel,
    });
  }
  check('signing in after anonymous exhaustion unblocks downloads with account remaining=18', s1.get().allowance === 'left' && s1.get().remaining === 18 && M.canDownloadOpenSubtitles(s1.get(), { consentAccepted: true, sourceEnabled: true, now }));

  // Also ensure LOGIN_OK without remaining still clears anonymous exhaustion rather than keeping 0.
  let stNoRem = M.reduceOpenSubtitles(M.INITIAL_OPENSUBTITLES_STATE, { type: 'KEY_CHECK_PASS', limit: 5, remaining: 0, resetAt: now + 3600_000 });
  stNoRem = M.reduceOpenSubtitles(stNoRem, {
    type: 'LOGIN_OK',
    username: 'alice',
    expiresAt: now + 86_400_000,
    baseUrl: 'https://api.opensubtitles.com/api/v1',
    limit: 20,
    remaining: null,
    userLevel: 'Free',
  });
  check('LOGIN_OK with remaining=null never retains anonymous 0/exhausted', stNoRem.allowance === 'unknown' && stNoRem.remaining === null && M.canDownloadOpenSubtitles(stNoRem, { consentAccepted: true, sourceEnabled: true, now }));

  // 2. P2: replacing a key clears previous login token/account, whereas re-checking keeps valid login & exhausted resetAt.
  const futureReset = now + 5400_000;
  s1.markExhausted(futureReset, now);
  s1.recordRecheck({ limit: null, remaining: null, resetAt: null });
  check('re-check keeps valid login token and preserves exhausted resetAt', s1.get().tokenState === 'valid' && s1.get().allowance === 'exhausted' && s1.get().resetAt === futureReset && (await s1.getToken(now)) === 'tok20');
  await s1.saveTestedKey('brand_new_key_999', { limit: 5, remaining: null, resetAt: null });
  check('replacing key clears old login token, username, baseUrl, and SecretStore token', s1.get().tokenState === 'none' && s1.get().username === null && s1.get().baseUrl === null && (await s1.getToken(now)) === null && !m1.secretData.has(P.OPENSUBTITLES_TOKEN_SECRET));

  // 3. P2: exhausted state with unknown resetAt never refills early on refreshReset.
  let stUnknownReset = M.reduceOpenSubtitles(M.INITIAL_OPENSUBTITLES_STATE, { type: 'KEY_CHECK_PASS', limit: 5, remaining: 1 });
  stUnknownReset = { ...stUnknownReset, allowance: 'exhausted', remaining: 0, resetAt: null };
  stUnknownReset = M.reduceOpenSubtitles(stUnknownReset, { type: 'QUOTA_RESET_ELAPSED', now: now + 999_999_999 });
  check('exhausted quota with resetAt=null never refills early on QUOTA_RESET_ELAPSED', stUnknownReset.allowance === 'exhausted' && stUnknownReset.remaining === 0);

  // 4. P2: HTTP 429 Retry-After enforces shared cooldown across search and download.
  let rlClock = now;
  let rlHits = 0;
  await s1.saveTestedKey('rl_key_1', { limit: 5, remaining: 5 });
  const rlProv = OS.createOpenSubtitlesProvider({
    getStore: () => s1,
    hasConsent: () => true,
    isSourceEnabled: () => true,
    now: () => rlClock,
    fetchFn: async () => {
      rlHits++;
      if (rlHits === 1) return new Response('Slow down', { status: 429, headers: { 'Retry-After': '30' } });
      return new Response(JSON.stringify(osJson), { status: 200, headers: { 'content-type': 'application/json' } });
    },
  });
  let got429 = false;
  try {
    await rlProv.search(movieQ, { baseUrl: OS.OPENSUBTITLES_DEFAULT_BASE_URL, signal: new AbortController().signal });
  } catch (e) {
    got429 = e.status === 429;
  }
  const qOther = Search.buildQuery({ fileName: 'Arrival.2016.1080p.mkv', videoBytes: 3_000_000, hash: '1111222233334444' }, ['en']);
  let blockedSearch = false;
  let blockedDl = false;
  try {
    await rlProv.search(qOther, { baseUrl: OS.OPENSUBTITLES_DEFAULT_BASE_URL, signal: new AbortController().signal });
  } catch (e) {
    blockedSearch = e.status === 429;
  }
  try {
    await rlProv.download(hits[0], { baseUrl: OS.OPENSUBTITLES_DEFAULT_BASE_URL, signal: new AbortController().signal });
  } catch (e) {
    blockedDl = e.status === 429;
  }
  check('429 Retry-After=30 blocks follow-up search & download with 0 HTTP calls during cooldown', got429 && blockedSearch && blockedDl && rlHits === 1);
  rlClock += 30_001;
  const afterCooldown = await rlProv.search(qOther, { baseUrl: OS.OPENSUBTITLES_DEFAULT_BASE_URL, signal: new AbortController().signal });
  check('requests resume cleanly once Retry-After cooldown expires', afterCooldown.length === 2 && rlHits === 2);

  // 5. P2: wrong password on /login reports credentials error, not rejected API key.
  const badPw = await OS.loginOpenSubtitles({
    apiKey: 'good_key',
    username: 'alice',
    password: 'wrong',
    fetchFn: async (url) => {
      if (String(url).endsWith('/login')) return new Response('Unauthorized', { status: 401 });
      if (String(url).endsWith('/infos/formats')) return new Response('{"data":{}}', { status: 200 });
      return new Response('{}', { status: 404 });
    },
  });
  const badKey = await OS.loginOpenSubtitles({
    apiKey: 'revoked_key',
    username: 'alice',
    password: 'pw',
    fetchFn: async () => new Response('Forbidden', { status: 403 }),
  });
  check('wrong password reports reason=credentials while revoked key reports reason=key_rejected', !badPw.ok && badPw.reason === 'credentials' && !badKey.ok && badKey.reason === 'key_rejected');

  console.log('\nHardening checks (base URL, key rejection, User-Agent)');
  const DEF = OS.OPENSUBTITLES_DEFAULT_BASE_URL;
  const okHosts = {
    'vip-api.opensubtitles.com': 'https://vip-api.opensubtitles.com/api/v1',
    'https://api.opensubtitles.com/api/v1': 'https://api.opensubtitles.com/api/v1',
    'https://OpenSubtitles.com/': 'https://opensubtitles.com/api/v1',
    'https://vip-api.opensubtitles.com': 'https://vip-api.opensubtitles.com/api/v1',
  };
  check(
    'base URL accepts https opensubtitles.com and its subdomains',
    Object.entries(okHosts).every(([raw, want]) => OS.normalizeApiBaseUrl(raw) === want),
    Object.entries(okHosts).map(([raw]) => OS.normalizeApiBaseUrl(raw)),
  );
  const badHosts = [
    'https://evilopensubtitles.com',
    'https://opensubtitles.com.evil.net',
    'https://evil.net/opensubtitles.com',
    'https://evil.net?x=.opensubtitles.com',
    'http://api.opensubtitles.com/api/v1',
    'https://user@api.opensubtitles.com',
    'https://api.opensubtitles.com@evil.net',
    'https://user:pw@api.opensubtitles.com',
    'https://api.opensubtitles.com:8443/api/v1',
    'https://api.opensubtitles.com:443',
    'https://api.opensubtitles.com\\@evil.net',
    'https://.opensubtitles.com',
    'ftp://api.opensubtitles.com',
    'evil.net',
  ];
  check('base URL rejects look-alike hosts, http, userinfo and ports', badHosts.every((raw) => OS.normalizeApiBaseUrl(raw) === DEF), badHosts.map((raw) => OS.normalizeApiBaseUrl(raw)));

  // A stored or mirror-supplied hostile base URL must never receive the Api-Key or Bearer token.
  const hostSeen = [];
  const spyFetch = async (url) => {
    hostSeen.push(String(url));
    return new Response('{"data":[]}', { status: 200 });
  };
  const evilStores = makeMemoryStores();
  const evilStore = P.createOpenSubtitlesPrefsStore(evilStores.kv, evilStores.secrets);
  await evilStore.saveTestedKey('key_for_evil', { limit: 5, remaining: 5 });
  for (const evil of ['https://evilopensubtitles.com/api/v1', 'http://api.opensubtitles.com/api/v1', 'https://api.opensubtitles.com:8443/api/v1', 'https://u@api.opensubtitles.com']) {
    hostSeen.length = 0;
    const evilProv = OS.createOpenSubtitlesProvider({ getStore: () => evilStore, hasConsent: () => true, isSourceEnabled: () => true, fetchFn: spyFetch, now: () => clock });
    await evilProv.search(movieQ, { baseUrl: evil, signal: new AbortController().signal }).catch(() => {});
    check(`search never sends the key to ${evil}`, hostSeen.length > 0 && hostSeen.every((u) => new URL(u).origin === 'https://api.opensubtitles.com'), hostSeen);
  }
  const storedEvil = { ...evilStore.get(), baseUrl: 'https://opensubtitles.com.evil.net/api/v1' };
  hostSeen.length = 0;
  const storedProv = OS.createOpenSubtitlesProvider({
    getStore: () => ({ ...evilStore, get: () => storedEvil }),
    hasConsent: () => true,
    isSourceEnabled: () => true,
    fetchFn: spyFetch,
    now: () => clock,
  });
  await storedProv.search(movieQ, { baseUrl: DEF, signal: new AbortController().signal }).catch(() => {});
  check('a hostile stored base URL falls back to the default host', hostSeen.length > 0 && hostSeen.every((u) => new URL(u).host === 'api.opensubtitles.com'), hostSeen);
  hostSeen.length = 0;
  const probeEvil = await OS.probeOpenSubtitlesKey({ apiKey: 'k', baseUrl: 'https://evilopensubtitles.com', fetchFn: spyFetch });
  check('probe never sends the key to a look-alike host', hostSeen.every((u) => new URL(u).host === 'api.opensubtitles.com') && probeEvil.ok);
  hostSeen.length = 0;
  const loginEvil = await OS.loginOpenSubtitles({
    apiKey: 'k',
    username: 'a',
    password: 'p',
    fetchFn: async (url) => {
      hostSeen.push(String(url));
      if (String(url).endsWith('/login')) return new Response(JSON.stringify({ token: 't', base_url: 'evil.net', user: {} }), { status: 200 });
      return new Response('{}', { status: 200 });
    },
  });
  check('login ignores a hostile base_url in the response', loginEvil.ok && loginEvil.baseUrl === DEF && hostSeen.every((u) => new URL(u).host === 'api.opensubtitles.com'), { loginEvil, hostSeen });

  // 403/401 without a token must be confirmed by the key probe before the key is called rejected.
  const mkAuthFetch = (probeStatus, mainStatus, log) => async (url) => {
    const u = String(url);
    log.push(u);
    if (u.endsWith('/infos/formats')) return new Response('{"data":{}}', { status: probeStatus });
    return new Response('blocked', { status: mainStatus });
  };
  for (const mainStatus of [403, 401]) {
    const s = makeMemoryStores();
    const st2 = P.createOpenSubtitlesPrefsStore(s.kv, s.secrets);
    await st2.saveTestedKey('cdn_key', { limit: 5, remaining: 5 });
    const log = [];
    const prov = OS.createOpenSubtitlesProvider({ getStore: () => st2, hasConsent: () => true, isSourceEnabled: () => true, fetchFn: mkAuthFetch(200, mainStatus, log), now: () => clock });
    let threw = null;
    await prov.search(movieQ, { baseUrl: DEF, signal: new AbortController().signal }).catch((e) => {
      threw = e;
    });
    check(`search ${mainStatus} with a healthy probe keeps the key working`, threw && st2.get().keyState === 'working' && log.some((u) => u.endsWith('/infos/formats')), { threw: threw && threw.code, state: st2.get().keyState });
    const log2 = [];
    const badProv = OS.createOpenSubtitlesProvider({ getStore: () => st2, hasConsent: () => true, isSourceEnabled: () => true, fetchFn: mkAuthFetch(403, mainStatus, log2), now: () => clock + 120_000 });
    await badProv.search(movieQ, { baseUrl: DEF, signal: new AbortController().signal }).catch(() => {});
    check(`search ${mainStatus} with a bad-key probe marks the key rejected`, st2.get().keyState === 'rejected', st2.get().keyState);
  }
  {
    const s = makeMemoryStores();
    const st3 = P.createOpenSubtitlesPrefsStore(s.kv, s.secrets);
    await st3.saveTestedKey('cdn_key', { limit: 5, remaining: 5 });
    const cand = { id: OS.encodeCandidateId ? OS.encodeCandidateId(1, 'a.srt') : null };
    const dlSearch = OS.createOpenSubtitlesProvider({
      getStore: () => st3,
      hasConsent: () => true,
      isSourceEnabled: () => true,
      fetchFn: async () => new Response('{"data":[{"id":"1","attributes":{"language":"en","release":"x","files":[{"file_id":77,"file_name":"a.srt"}]}}]}', { status: 200 }),
      now: () => clock,
    });
    const rows = await dlSearch.search(movieQ, { baseUrl: DEF, signal: new AbortController().signal }).catch(() => []);
    const target = rows[0] ?? cand;
    const mk = (probeStatus) =>
      OS.createOpenSubtitlesProvider({ getStore: () => st3, hasConsent: () => true, isSourceEnabled: () => true, fetchFn: mkAuthFetch(probeStatus, 403, []), now: () => clock + 500_000 });
    await mk(200).download(target, { baseUrl: DEF, signal: new AbortController().signal }).catch(() => {});
    check('download 403 with a healthy probe keeps the key working', rows.length > 0 && st3.get().keyState === 'working', st3.get().keyState);
    await mk(403).download(target, { baseUrl: DEF, signal: new AbortController().signal }).catch(() => {});
    check('download 403 with a bad-key probe marks the key rejected', st3.get().keyState === 'rejected', st3.get().keyState);
  }

  check('userAgentFor follows the given version', OS.userAgentFor('2.7.1') === 'Maglev v2.7.1' && OS.userAgentFor(' ') === OS.DEFAULT_USER_AGENT);
  OS.setOpenSubtitlesVersion('9.8.7');
  const uaSeen = [];
  await OS.probeOpenSubtitlesKey({ apiKey: 'k', fetchFn: async (url, init) => (uaSeen.push(init.headers['User-Agent']), new Response('{}', { status: 200 })) });
  check('requests send the registered app version in User-Agent', uaSeen[0] === 'Maglev v9.8.7', uaSeen);
  OS.setOpenSubtitlesVersion('');
  uaSeen.length = 0;
  await OS.probeOpenSubtitlesKey({ apiKey: 'k', fetchFn: async (url, init) => (uaSeen.push(init.headers['User-Agent']), new Response('{}', { status: 200 })) });
  check('User-Agent falls back to the default when no version is registered', uaSeen[0] === OS.DEFAULT_USER_AGENT, uaSeen);

  console.log(failed === 0 ? '\nopensubtitles: all checks passed' : `\nopensubtitles: ${failed} check(s) failed`);
  process.exit(failed === 0 ? 0 : 1);
})();
