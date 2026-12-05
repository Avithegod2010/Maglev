#!/usr/bin/env node
// Duplicate add merges trackers, and the VPN-only rule reaches governance.
// Needs Node 22.18+ (runs the TypeScript sources directly via type stripping).
process.removeAllListeners('warning');

let failed = 0;
function check(name, cond, extra) {
  if (cond) console.log(`  ok   ${name}`);
  else {
    failed++;
    console.error(`  FAIL ${name}${extra ? ` (${extra})` : ''}`);
  }
}

async function main() {
  const { MaglevMockEngine } = await import('../modules/maglev-engine/src/MaglevMockEngine.ts');
  const { toGovernance, GOVERNANCE_REASONS } = await import('../modules/maglev-engine/src/toNativeConfig.ts');
  const { DEFAULT_SETTINGS } = await import('../modules/maglev-engine/src/MaglevSettings.types.ts');

  const hash = '0123456789abcdef0123456789abcdef01234567';
  const engine = new MaglevMockEngine();
  const first = await engine.addTorrent(`magnet:?xt=urn:btih:${hash}&tr=udp%3A%2F%2Fa.example.com%3A1%2Fannounce`, {});
  check('first add succeeds', first.ok === true);
  const dup = await engine.addTorrent(
    `magnet:?xt=urn:btih:${hash}&tr=udp%3A%2F%2Fa.example.com%3A1%2Fannounce&tr=udp%3A%2F%2Fb.example.com%3A1%2Fannounce`,
    {}
  );
  check('duplicate add fails with DUPLICATE', dup.ok === false && dup.code === 'DUPLICATE');
  check('duplicate add reports one merged tracker', dup.mergedTrackers === 1, String(dup.mergedTrackers));
  const again = await engine.addTorrent(`magnet:?xt=urn:btih:${hash}&tr=udp%3A%2F%2Fb.example.com%3A1%2Fannounce`, {});
  check('a second duplicate merges nothing', again.ok === false && again.mergedTrackers === 0, String(again.mergedTrackers));

  check('vpnOnly defaults to false', DEFAULT_SETTINGS.network.vpnOnly === false);
  const on = { ...DEFAULT_SETTINGS, network: { ...DEFAULT_SETTINGS.network, vpnOnly: true } };
  check('toGovernance carries vpnOnly', toGovernance(on).vpnOnly === true && toGovernance(DEFAULT_SETTINGS).vpnOnly === false);
  check('vpn_required is the vpnOnly reason', GOVERNANCE_REASONS.vpnOnly === 'vpn_required');

  const { rustModuleFiles } = require('./lib/rust-module');
  const fs = await import('fs');
  const path = await import('path');
  // Each slice is cut from the one file that holds the method, so files read in another order cannot change it.
  const engineFiles = rustModuleFiles('native/maglev-core/src/engine.rs').map((f) => fs.readFileSync(path.join(process.cwd(), f), 'utf8'));
  const fileWith = (needle) => engineFiles.find((src) => src.includes(needle)) || '';
  const control = fileWith('async fn tick_soon');
  const tickSoon = control.slice(control.indexOf('async fn tick_soon'), control.indexOf('pub fn recheck'));
  check('tick_soon never skips while a move is running (#325)', !tickSoon.includes('self.moves') && tickSoon.includes('self.tick().await'));
  // do_move is the last method in its file: the slice runs to the end of the impl block that closes it.
  const storage = fileWith('async fn do_move');
  const doMoveAt = storage.indexOf('async fn do_move');
  const doMove = storage.slice(doMoveAt, storage.indexOf('\n}\n', doMoveAt));
  check('do_move drops tick_lock before execute_moves (#325)',
    /\{\s*let _tick = self\.tick_lock\.lock\(\)\.await;[\s\S]*?ensure_paused[\s\S]*?\}\s*let only_files[\s\S]*?execute_moves/.test(doMove));

  if (failed) {
    console.error(`\n${failed} failed`);
    process.exit(1);
  }
  console.log('\nduplicate-add and VPN-only edge tests passed');
}
main();
