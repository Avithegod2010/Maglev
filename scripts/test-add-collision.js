#!/usr/bin/env node
// Wiring check for files from an earlier install in a torrent's folder. Maglev never writes around them into a
// numbered folder: the add holds the torrent for the user's choice (Needs your choice). The behaviour itself is
// proven by the Rust unit tests `foreign_files_are_found_and_never_numbered_around` and
// `a_picked_folder_becomes_the_torrent_folder` (CI runs `cargo test`); this keeps the call sites honest.
const fs = require('fs');
const { readRustModule } = require('./lib/rust-module');
const path = require('path');
const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');
let failed = 0;
function check(name, cond) {
  if (cond) console.log(`  ok   ${name}`);
  else { failed++; console.error(`  FAIL ${name}`); }
}
const engine = readRustModule('native/maglev-core/src/engine.rs');
const types = read('native/maglev-core/src/types.rs');
const add = engine.slice(engine.indexOf('async fn add_resolved'), engine.indexOf('fn is_known'));
check('add_resolved checks for foreign files and holds the torrent', add.includes('foreign_file_in(') && add.includes('can_open_for_write') && add.includes('self.hold_for_choice('));
check('the numbered-folder picker is gone', !/pick_writable_folder/.test(engine) && !/pick_writable_folder/.test(types));
check('the check probes by opening for write', /pub fn foreign_file_in/.test(types) && /OpenOptions::new\(\)\s*\.write\(true\)/.test(types));
check('Rust tests cover foreign files and a picked folder', types.includes('fn foreign_files_are_found_and_never_numbered_around') && types.includes('fn a_picked_folder_becomes_the_torrent_folder'));
check('Rust tests cover the held add, the debrid hand-over and a debrid-owned torrent', ['fn a_foreign_file_holds_the_torrent_until_a_folder_is_picked', 'fn a_debrid_hand_over_onto_foreign_files_is_held', 'fn a_folder_change_is_refused_while_a_debrid_job_owns_the_torrent'].every((t) => engine.includes(t)));
check('a debrid hand-over reports only the id, so it never opens the dialog', /add_torrent_unchecked\(source, &opts\)\.map\(\|r\| r\.id\)/.test(read('native/maglev-core/src/debrid/host.rs')));
check('recheck and move keep their folder (readd_at does not check for foreign files)', !engine.slice(engine.indexOf('async fn readd_at'), engine.indexOf('async fn readd_at') + 600).includes('foreign_file_in'));
if (failed) { console.error(`${failed} failed`); process.exit(1); }
console.log('add collision: all ok');
