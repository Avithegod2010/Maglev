#!/usr/bin/env node
// Error banner mapping must match the table rows exactly.
// Needs Node 22.18+ (runs the TypeScript source directly via type stripping).

process.removeAllListeners('warning');

let failed = 0;
function check(name, cond, extra) {
  if (cond) console.log(`  ok   ${name}`);
  else {
    failed++;
    console.error(`  FAIL ${name}${extra ? ` (${extra})` : ''}`);
  }
}

function same(actual, expected) {
  return JSON.stringify(actual) === JSON.stringify(expected);
}

async function main() {
  const { actionsFor, debridActionsFor } = await import('../components/detail/errorActions.ts');
  const none = {};

  const rows = [
    ['DISK_FULL', none, { message: 'Storage full.', primary: 'freeSpace', secondary: 'move' }],
    ['PERMISSION', none, { message: "Maglev can't write to this folder.", primary: 'pickFolder' }],
    ['FILES_MISSING', none, { message: 'Some files are missing.', primary: 'filesMissing' }],
    ['storage_unavailable', { pausedBy: 'storage_unavailable' }, { message: "The SD card isn't there.", primary: 'none', secondary: 'move' }],
    ['storage_full', { pausedBy: 'storage_full' }, { message: 'Storage full.', primary: 'freeSpace', secondary: 'move' }],
    ['NETWORK', none, { message: "Can't reach anyone right now.", primary: 'retry' }],
    ['TRACKER', none, { message: "Can't reach anyone right now.", primary: 'retry' }],
    ['INTERNAL', none, { message: 'Something went wrong.', primary: 'retry', secondary: 'recheck' }],
    ['SOMETHING_NEW', none, { message: 'Something went wrong.', primary: 'retry', secondary: 'recheck' }],
  ];

  for (const [code, ctx, expected] of rows) {
    const got = actionsFor(code, ctx);
    check(`${code} maps to its table row`, same(got, expected), JSON.stringify(got));
  }

  check('unknown code uses INTERNAL row', same(actionsFor('???', none), actionsFor('INTERNAL', none)));

  // Debrid: every code in the design's error table has a message and a way out, and an unknown code reads as DEBRID_UNKNOWN.
  const debrid = [
    ['DEBRID_SIGN_IN', { message: 'TorBox signed you out', primary: 'signIn', secondary: 'maglev' }],
    ['DEBRID_CONFIRM', { message: 'TorBox wants to confirm this sign-in', primary: 'retry', secondary: 'maglev' }],
    ['DEBRID_ACCOUNT_CLOSED', { message: 'TorBox has closed this account', primary: 'disconnect', secondary: 'maglev' }],
    ['DEBRID_PLAN', { message: "Your TorBox plan doesn't allow this", primary: 'maglev', secondary: 'remove' }],
    ['DEBRID_PLAN_NO_APPS', { message: "Your TorBox plan can't be used from apps", primary: 'maglev', secondary: 'remove' }],
    ['DEBRID_TOO_LARGE', { message: 'Too big for your TorBox plan', primary: 'maglev', secondary: 'remove' }],
    ['DEBRID_LIMIT', { message: 'Your TorBox account is full', primary: 'retry', secondary: 'maglev' }],
    ['DEBRID_QUOTA', { message: "You've used today's TorBox download allowance", primary: 'retry', secondary: 'maglev' }],
    ['DEBRID_UNAVAILABLE', { message: "TorBox isn't answering", primary: 'maglev' }],
    ['DEBRID_FAILED', { message: "TorBox couldn't fetch this torrent", primary: 'maglev', secondary: 'remove' }],
    ['DEBRID_REFUSED', { message: 'TorBox refused this torrent', primary: 'maglev', secondary: 'remove' }],
    ['DEBRID_NETWORK_REFUSED', { message: "TorBox doesn't allow this network", primary: 'retry', secondary: 'maglev' }],
    ['DEBRID_GONE', { message: 'This torrent is no longer on TorBox', primary: 'resend', secondary: 'maglev' }],
    ['DEBRID_OTHER_ACCOUNT', { message: 'This was sent with another TorBox account', primary: 'resend', secondary: 'remove' }],
    ['DEBRID_UNKNOWN', { message: 'TorBox had a problem', primary: 'retry', secondary: 'maglev' }],
  ];
  for (const [code, expected] of debrid) {
    const got = debridActionsFor(code, 'torbox');
    check(`${code} maps to its debrid row`, same(got, expected), JSON.stringify(got));
  }
  check('unknown debrid code reads as DEBRID_UNKNOWN', same(debridActionsFor('DEBRID_NEW_THING', 'torbox'), debridActionsFor('DEBRID_UNKNOWN', 'torbox')));
  check('every debrid code offers Download with Maglev or a way out', debrid.every(([c]) => debridActionsFor(c, 'alldebrid').primary));

  if (failed) {
    console.error(`\n${failed} failed`);
    process.exit(1);
  }
  console.log('\nerror-actions tests passed');
}
main();
