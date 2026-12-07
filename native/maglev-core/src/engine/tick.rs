//! The background loops and the once-a-second pass that applies the scheduler's plan.

use super::*;

impl MaglevEngine {
    // ---- governance tick ------------------------------------------------------------------------

    /// The debrid poller: every 5 seconds, one step for each job. A job waits for the network rules like a link probe.
    pub(super) fn start_debrid_loop(self: &Arc<Self>) {
        let me = self.clone();
        let jh = self.handle.spawn(async move {
            let mut iv = tokio::time::interval(Duration::from_secs(5));
            iv.set_missed_tick_behavior(MissedTickBehavior::Skip);
            loop {
                iv.tick().await;
                let e = me.clone();
                // A panic in one round must not stop the poller.
                let _ = tokio::spawn(async move { e.debrid.tick(debrid_now_ms()).await }).await;
            }
        });
        *self.debrid_task.lock() = Some(jh);
    }

    /// Writes `peer_diag`'s line for each stuck torrent whose 30 s are up. Holds no engine lock while it reads librqbit.
    fn log_peer_reach(&self, stuck: &[String], by_id: &HashMap<String, Handle20>) {
        let due = self.peer_diag.lock().due(Instant::now(), stuck);
        if due.is_empty() {
            return;
        }
        let incoming = self.session.maglev_incoming_diag();
        for id in due {
            let Some(live) = by_id.get(&id).and_then(|h| h.live()) else { continue };
            let d = live.maglev_connect_diag();
            tracing::info!("{}", crate::peer_diag::format_line(&id, &d, &incoming));
        }
    }

    pub(super) fn start_tick_loop(self: &Arc<Self>) {
        let me = self.clone();
        let jh = self.handle.spawn(async move {
            let mut iv = tokio::time::interval(Duration::from_secs(1));
            iv.set_missed_tick_behavior(MissedTickBehavior::Skip);
            let mut passes: u64 = 0;
            loop {
                iv.tick().await;
                passes += 1;
                let e = me.clone();
                // A panic in one tick must not stop the loop.
                let _ = tokio::spawn(async move { e.tick().await }).await;
                // The file health scan runs on its own task, outside the tick lock,
                // because fixing a torrent can mean a recheck.
                if passes % FILE_SCAN_EVERY_PASSES == 0 {
                    let e = me.clone();
                    tokio::spawn(async move {
                        e.scan_file_health().await;
                    });
                }
            }
        });
        *self.tick_task.lock() = Some(jh);
    }

    /// Output folder join of every included, non-padding file; true when one is gone from disk
    /// although the torrent had verified data before.
    pub(super) fn files_missing(&self, id: &str, h: &Handle20) -> Option<ErrorInfo> {
        let had_progress = self
            .meta
            .lock()
            .get(id)
            .map(|m| m.max_progress_bytes > 0)
            .unwrap_or(false);
        let lost = self.lost_files(id);
        if !had_progress && lost.is_empty() {
            return None;
        }
        let only = h.only_files();
        let folder = h.output_folder().to_path_buf();
        // Per-file verified bytes; empty while the torrent is checking or in error. A file with no
        // verified bytes is not "missing": it is made again by its first write.
        let progress = h.stats().file_progress;
        let missing = h
            .with_metadata(|m| {
                m.file_infos.iter().enumerate().any(|(i, fi)| {
                    !fi.attrs.padding
                        && fi.len > 0
                        && only.as_ref().map(|o| o.contains(&i)).unwrap_or(true)
                        && (progress.is_empty()
                            || progress.get(i).copied().unwrap_or(0) > 0
                            || lost.contains(&(i as u32)))
                        && !folder.join(&fi.relative_filename).exists()
                })
            })
            .unwrap_or(false);
        if missing {
            Some(ErrorInfo {
                code: ErrorCode::FilesMissing,
                message: "Some downloaded files are missing. Recheck to download them again."
                    .to_string(),
            })
        } else {
            None
        }
    }

    pub(super) async fn ensure_paused(&self, h: &Handle20) {
        let rq = rq_state(&h.stats());
        if is_running(rq) {
            if let Err(e) = self.session.pause(h).await {
                warn!("pause failed: {e:#}");
            }
        }
    }

    /// Call after unpausing a torrent. `pause` doesn't take the tick lock, and `ensure_paused` does
    /// nothing to a torrent that isn't running, so a pause tapped while the torrent was briefly
    /// paused (or in error) by the engine left librqbit alone; the unpause has started it since.
    /// Stop it again. A pause tapped after this read sees it running and pauses it itself.
    pub(super) async fn repause_if_user_paused(&self, id: &str, h: &Handle20) {
        let user_paused = self
            .meta
            .lock()
            .get(id)
            .map(|m| m.paused_by.as_deref() == Some(PAUSED_BY_USER))
            .unwrap_or(false);
        if user_paused {
            self.ensure_paused(h).await;
        }
    }

    async fn ensure_running(&self, id: &str, h: &Handle20) {
        let rq = rq_state(&h.stats());
        if rq == RqState::Paused || rq == (RqState::Initializing { paused: true }) {
            if rq == RqState::Paused {
                // A file deleted from outside keeps a handle to the deleted file; drop it so the next
                // write makes the file again.
                self.close_absent_handles(h);
            }
            if let Err(e) = self.session.unpause(h).await {
                let (code, message) = classify_runtime_error(&format!("{e:#}"));
                warn!("resume failed: {e:#}");
                self.meta.lock().update(id, |m| {
                    // A pause tapped while the unpause was in flight stands: the torrent didn't
                    // start, and the planner leaves a user pause alone.
                    if m.paused_by.as_deref() == Some(PAUSED_BY_USER) {
                        return;
                    }
                    if code == ErrorCode::DiskFull {
                        // A full disk is a health state, not an error.
                        m.health = Some(HEALTH_STORAGE_FULL.to_string());
                        m.paused_by = Some(HEALTH_STORAGE_FULL.to_string());
                    } else {
                        m.last_error = Some(ErrorInfo { code, message });
                    }
                    m.queued = false;
                });
            }
        }
    }

    async fn apply_action(
        &self,
        a: Action,
        by_id: &HashMap<String, Handle20>,
        snap_gen: &HashMap<String, u64>,
    ) {
        let id = a.id().to_string();
        let expected = snap_gen.get(&id).copied().unwrap_or(0);
        match &a {
            Action::Pause { .. } | Action::Queue { .. } | Action::Park { .. } => {
                let mut applied = false;
                self.meta.lock().update(&id, |m| {
                    applied = apply_meta_action(m, expected, &a);
                });
                if !applied {
                    return;
                }
                if let Some(h) = by_id.get(&id) {
                    self.ensure_paused(h).await;
                }
            }
            Action::Resume { .. } => {
                if let Some(h) = by_id.get(&id) {
                    let stale = self
                        .meta
                        .lock()
                        .get(&id)
                        .map(|m| m.user_gen != expected)
                        .unwrap_or(true);
                    if stale {
                        return;
                    }
                    // Files gone: Needs your choice, never a silent restart that makes them again.
                    if self.files_missing(&id, h).is_some() {
                        self.meta.lock().update(&id, |m| {
                            if m.user_gen == expected {
                                m.health = Some(HEALTH_FILES_MISSING.to_string());
                                m.queued = false;
                            }
                        });
                        return;
                    }
                    let mut applied = false;
                    self.meta.lock().update(&id, |m| {
                        applied = apply_meta_action(m, expected, &a);
                    });
                    if !applied {
                        return;
                    }
                    self.ensure_running(&id, h).await;
                    self.repause_if_user_paused(&id, h).await;
                }
            }
        }
    }

    /// One governance pass: refresh counters, plan, apply, persist.
    pub async fn tick(&self) {
        let _guard = self.tick_lock.lock().await;
        // Wall-clock time since the previous pass, however it was triggered.
        let elapsed = {
            let mut last = self.last_seed_tick.lock();
            let d = last.elapsed();
            *last = Instant::now();
            d
        };
        let handles = self.handles();
        // Torrents whose check hasn't ended yet and that hold files of Maglev's own: judged first, and left out of
        // the plan until they are.
        let gated = self.run_gates(&handles).await;
        let now = now_secs();
        let cfg = self.config.lock().clone();
        let blocked = self.blocked.lock().clone();
        // URL downloads follow the same governance reasons as torrents.
        self.downloads.set_blocked(&blocked);
        let metered = self.network_metered.load(Ordering::Relaxed);
        self.downloads.account(elapsed, metered);
        let mut facts: Vec<TorrentFacts> = Vec::with_capacity(handles.len());
        let mut by_id: HashMap<String, Handle20> = HashMap::with_capacity(handles.len());
        let mut snap_gen: HashMap<String, u64> = HashMap::with_capacity(handles.len());
        // Torrents being moved are not startable, not counted against the queue and never touched.
        let moving: HashSet<String> = self.moves.lock().keys().cloned().collect();
        // Finished torrents with no file snapshot yet and magnets that gave up.
        let mut to_snapshot: Vec<(String, Handle20)> = Vec::new();
        let mut to_unsnapshot: Vec<String> = Vec::new();
        let mut gave_up: Vec<String> = Vec::new();
        // Downloading torrents with no peer or no byte yet: candidates for the reachability log line.
        let mut stuck: Vec<String> = Vec::new();
        // A torrent downloading that Boost may help (not private): Kotlin keeps mobile data up for it.
        let mut boost_wanted = false;

        {
            let mut meta = self.meta.lock();
            for h in &handles {
                let id = h.info_hash().as_string();
                if moving.contains(&id) || gated.contains(&id) {
                    // Kept in `by_id` so its metadata is not swept as stale; kept out of `facts`.
                    by_id.insert(id, h.clone());
                    continue;
                }
                if !meta.contains(&id) {
                    meta.insert(&id, default_meta(h, now));
                }
                let mut stats = h.stats();
                stats.finished = real_finished(h, &stats);
                let rq = rq_state(&stats);
                let running = is_running(rq);
                let mut changed = false;
                let Some(m) = meta.get_mut(&id) else { continue };
                let before = m.clone();
                // "Resume anyway" ends when the download finishes.
                if m.allowed_anyway && stats.finished && !m.allowed_anyway_seeding {
                    m.allowed_anyway = false;
                }

                let prev_uploaded = m.uploaded_base.saturating_add(m.last_uploaded_seen);
                let (uploaded, base, last) =
                    uploaded_total(m.uploaded_base, m.last_uploaded_seen, stats.uploaded_bytes);
                m.uploaded_base = base;
                m.last_uploaded_seen = last;
                if stats.progress_bytes > m.max_progress_bytes {
                    m.max_progress_bytes = stats.progress_bytes;
                }
                // A full disk stops a torrent with a write error. Show it as a health state, not an error:
                // the planner keeps it stopped until the space is back.
                if m.health.is_none()
                    && m.last_error.is_none()
                    && !matches!(
                        m.paused_by.as_deref(),
                        Some(PAUSED_BY_USER) | Some(PAUSED_BY_SEED_LIMIT)
                    )
                    && is_disk_full_stop(&stats)
                {
                    m.health = Some(HEALTH_STORAGE_FULL.to_string());
                    m.paused_by = Some(HEALTH_STORAGE_FULL.to_string());
                    m.queued = false;
                }
                let errored = m.last_error.is_some()
                    || (rq == RqState::Error && m.health.as_deref() != Some(HEALTH_STORAGE_FULL));
                if matches!(rq, RqState::Live | RqState::Paused) {
                    let has_snapshot = self.filehealth.lock().has(&id);
                    match snapshot_step(has_snapshot, stats.finished, m.health.is_none()) {
                        SnapshotStep::Take => to_snapshot.push((id.clone(), h.clone())),
                        SnapshotStep::Drop => to_unsnapshot.push(id.clone()),
                        SnapshotStep::Keep => {}
                    }
                }
                let state = derive_state(StateInputs {
                    rq,
                    finished: stats.finished,
                    paused_by: m.paused_by.as_deref(),
                    queued: m.queued,
                    has_error: errored,
                    resolving: false,
                });
                m.seeding_ms = accumulate_seed_ms(
                    m.seeding_ms,
                    elapsed,
                    state == TorrentState::Seeding,
                );
                // Active time, bytes by network, the finish edge. Only a torrent that is downloading
                // counts; uploads count in any state.
                {
                    let downloading = state == TorrentState::Downloading;
                    m.timing.tick(elapsed, downloading);
                    let got = {
                        let mut seen = self.progress_seen.lock();
                        let base = seen.entry(id.clone()).or_insert(None);
                        gained(base, downloading, stats.progress_bytes)
                    };
                    // Bytes from Boost's mobile peers count as mobile data whatever the default network is.
                    let boosted = {
                        let now_mobile = h.live().map(|l| l.maglev_mobile_stats().0).unwrap_or(0);
                        let mut seen = self.boost_seen.lock();
                        crate::timing::mobile_share(seen.entry(id.clone()).or_default(), now_mobile, got)
                    };
                    m.timing.add_down(got - boosted, metered);
                    m.timing.add_down(boosted, true);
                    m.timing.add_up(uploaded.saturating_sub(prev_uploaded), metered);
                    if downloading
                        && !h.with_metadata(|md| md.info.info().private).unwrap_or(true)
                    {
                        boost_wanted = true;
                    }
                    m.timing.observe_finished(stats.finished, now);
                }
                let ratio = if stats.progress_bytes == 0 {
                    0.0
                } else {
                    uploaded as f64 / stats.progress_bytes as f64
                };
                // A torrent with metadata that never began: no peer, no byte, for the whole timeout.
                // It gets `no_peers` like a magnet that found no one, so the planner
                // frees its slot. Peers, bytes or any pause reset the clock; Never never runs it.
                let (peers_now, fetched) = match &stats.live {
                    Some(l) => (
                        l.snapshot.peer_stats.live as u64,
                        l.snapshot.fetched_bytes,
                    ),
                    None => (0, 0),
                };
                if state == TorrentState::Downloading && (peers_now == 0 || fetched == 0) {
                    stuck.push(id.clone());
                }
                let held = stats.file_progress.iter().sum::<u64>().max(stats.progress_bytes);
                let waiting = is_waiting_for_peers(&StallInputs {
                    live: rq == RqState::Live,
                    finished: stats.finished,
                    queued: m.queued,
                    paused_by: m.paused_by.as_deref(),
                    health: m.health.as_deref(),
                    errored,
                    peers_live: peers_now,
                    held_bytes: held,
                    max_progress_bytes: m.max_progress_bytes,
                    fetched_bytes: fetched,
                });
                let (stalled_since, give_up) = stall_step(
                    m.stalled_since_ms,
                    waiting,
                    now_ms(),
                    peer_timeout_ms(cfg.peer_timeout_secs),
                );
                m.stalled_since_ms = stalled_since;
                if give_up {
                    m.health = Some(HEALTH_NO_PEERS.to_string());
                    m.stalled_since_ms = None;
                }
                facts.push(TorrentFacts {
                    id: id.clone(),
                    added_at: m.added_at,
                    finished: stats.finished,
                    running,
                    paused_by: m.paused_by.clone(),
                    queued: m.queued,
                    errored,
                    ratio,
                    seeding_secs: (m.seeding_ms / 1000) as i64,
                    limits_waived: m.limits_waived,
                    health: m.health.clone(),
                    exempt: m.allowed_anyway,
                });
                snap_gen.insert(id.clone(), m.user_gen);
                if *m != before {
                    changed = true;
                }
                if changed {
                    meta.mark_dirty();
                }
                by_id.insert(id, h.clone());
            }

            // Drop entries whose torrent is gone (for example removed by a failed restore).
            let stale: Vec<String> = meta
                .data
                .torrents
                .iter()
                .filter(|(id, m)| {
                    !by_id.contains_key(*id)
                        && !moving.contains(*id)
                        && m.pending.is_none()
                        && now - m.added_at > ORPHAN_GRACE_SECS
                })
                .map(|(id, _)| id.clone())
                .collect();
            for id in stale {
                meta.remove(&id);
            }
            self.progress_seen.lock().retain(|k, _| by_id.contains_key(k));
            self.boost_seen.lock().retain(|k, _| by_id.contains_key(k));

            // A magnet that found no one for ten minutes stops looking and shows `no_peers`, so it
            // holds no work and the service can stop. A user pause is left alone.
            let now_ms = now_ms();
            let timeout_ms = peer_timeout_ms(cfg.peer_timeout_secs);
            for (id, m) in meta.data.torrents.iter_mut() {
                let looking = m.pending.as_ref().map(|p| p.error.is_none()).unwrap_or(false);
                if !looking
                    || m.health.is_some()
                    || m.paused_by.as_deref() == Some(PAUSED_BY_USER)
                    || by_id.contains_key(id)
                {
                    continue;
                }
                if let Some(since) = m.resolving_since_ms {
                    if no_peers_due(since, now_ms, timeout_ms) {
                        m.health = Some(HEALTH_NO_PEERS.to_string());
                        gave_up.push(id.clone());
                    }
                }
            }
            if !gave_up.is_empty() {
                meta.mark_dirty();
            }
        }
        // After the meta lock: the diag log takes its own lock only to pick ids, then reads librqbit without it.
        self.log_peer_reach(&stuck, &by_id);
        crate::boost_torrent::torrents_downloading(boost_wanted);
        for id in &gave_up {
            if let Some(t) = self.pending_tasks.lock().remove(id) {
                t.abort();
            }
        }

        // `offline` pauses URL downloads only; torrents wait for peers on their own.
        let actions = plan(&facts, &cfg.scheduler(), &torrent_blocked(&blocked));
        let structural = !actions.is_empty() || !gave_up.is_empty();
        for a in actions {
            self.apply_action(a, &by_id, &snap_gen).await;
        }
        for id in &to_unsnapshot {
            self.forget_file_snapshot(id);
        }
        for (id, h) in &to_snapshot {
            self.snapshot_files(id, h);
        }

        let should_save = {
            let meta = self.meta.lock();
            meta.is_dirty() && (structural || self.last_save.lock().elapsed() >= SOFT_SAVE_INTERVAL)
        };
        if should_save {
            self.save_meta();
        }
    }
}
