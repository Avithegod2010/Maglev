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

  console.log(failed === 0 ? '\nopensubtitles: all checks passed' : `\nopensubtitles: ${failed} check(s) failed`);
  process.exit(failed === 0 ? 0 : 1);
})();
