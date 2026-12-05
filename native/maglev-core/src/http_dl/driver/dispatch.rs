//! Governance checks and `dispatch`: every event goes through the machine here, and its effects run here.

use super::*;

impl Downloads {
    // ---- state changes ------------------------------------------------------------------------------------------

    /// The blocking tags that apply to one download, after its "Resume anyway" exemption.
    pub(super) fn blocked_for(&self, id: &str) -> Vec<String> {
        let allowed = self.inner.lock().records.get(id).map(|r| r.allowed_anyway).unwrap_or(false);
        effective_blocked(allowed, &self.blocked.lock())
    }

    pub(super) fn gov_allows_for(&self, id: &str) -> bool {
        self.blocked_for(id).is_empty()
    }

    /// The tag a new or retried download pauses for: the most user-actionable one (`top_block`).
    pub(super) fn first_block(&self) -> Option<String> {
        top_block(&self.blocked.lock()).cloned()
    }

    pub(super) fn is_offline(&self) -> bool {
        self.blocked.lock().iter().any(|t| t == OFFLINE_TAG)
    }

    /// The downloads that belong to one debrid job, as `(download id, file key)`, whatever their state. A debrid job
    /// calls this at load to find a download that was started but never written into the job (the app was killed
    /// between the two saves), so the file is not started a second time.
    pub fn children_of_job(&self, job_id: &str) -> Vec<(String, String)> {
        let inner = self.inner.lock();
        let mut out: Vec<(String, String)> = inner
            .records
            .values()
            .filter(|r| r.debrid_job_id.as_deref() == Some(job_id) && r.state != State::Gone)
            .map(|r| (r.id.clone(), r.file_key.clone().unwrap_or_default()))
            .collect();
        out.sort();
        out
    }

    /// Unties downloads from debrid jobs that no longer exist: every download whose job id `keep` rejects. Such a
    /// download would otherwise wait for a fresh link that no job will ever fetch, with "Paste new link" hidden. Once
    /// untied it is an ordinary link download; its link stays secret (never saved or logged in full). Returns how many
    /// changed.
    pub fn release_debrid_children(&self, keep: &dyn Fn(&str) -> bool) -> usize {
        let n = {
            let mut inner = self.inner.lock();
            let mut n = 0;
            for r in inner.records.values_mut() {
                if r.debrid_job_id.as_deref().map(|j| !keep(j)).unwrap_or(false) {
                    r.debrid_job_id = None;
                    r.file_key = None;
                    n += 1;
                }
            }
            n
        };
        if n > 0 {
            self.save();
        }
        n
    }

    pub fn network_blocked(&self) -> bool {
        blocks_network(&self.blocked.lock())
    }

    pub(super) fn active_count(inner: &Inner) -> usize {
        inner.records.values().filter(|r| r.state == State::Downloading).count()
    }

    /// Runs the machine for one download and executes the effects that need the whole list.
    pub(super) fn dispatch(self: &Arc<Self>, id: &str, ev: Event) -> (State, Vec<Effect>) {
        self.dispatch_inner(id, ev, None, None)
    }

    pub(super) fn dispatch_tagged(self: &Arc<Self>, id: &str, ev: Event, tag: Option<&str>) -> (State, Vec<Effect>) {
        self.dispatch_inner(id, ev, tag, None)
    }

    pub(super) fn dispatch_inner(self: &Arc<Self>, id: &str, ev: Event, tag: Option<&str>, err_msg: Option<&str>) -> (State, Vec<Effect>) {
        self.dispatch_if(id, tag, err_msg, |_, _| Some(ev)).unwrap_or((State::Gone, vec![]))
    }

    /// Runs `prepare` and the machine step it asks for under one lock, so nothing (a Resume, a pass of the queue) can
    /// slip between a change to the record and its transition. `prepare` returns the event to step, or None to leave
    /// the record as it found it; the result is None then, and when the record is gone.
    pub(super) fn dispatch_if(
        self: &Arc<Self>,
        id: &str,
        tag: Option<&str>,
        err_msg: Option<&str>,
        prepare: impl FnOnce(&mut DlRecord, &mut Live) -> Option<Event>,
    ) -> Option<(State, Vec<Effect>)> {
        let mut guard = self.inner.lock();
        let inner = &mut *guard;
        let rec = inner.records.get_mut(id)?;
        let live = inner.live.entry(id.to_string()).or_default();
        let ev = prepare(rec, live)?;
        let before = rec.state;
        let (next, effects) = step(before, ev);
        rec.state = next;
        // Audio-extraction downloads always hold in Verifying with mux_needed = true until Kotlin finishes or removes them.
        if rec.extract_audio && next == State::Verifying {
            rec.mux_needed = true;
            // Only on the way in: an event that leaves a running conversion in `Verifying` must not wipe its percent.
            if before != State::Verifying {
                rec.mux_progress = None;
            }
        }
        // Count what the stretch that is ending downloaded, before the effects touch `held`.
        account_leave(rec, live, before, self.metered.load(Ordering::Relaxed));

        match next {
            State::Paused(PauseReason::User) => rec.paused_tag = Some("user".to_string()),
            State::Paused(PauseReason::Storage) => {
                rec.paused_tag = Some(storage_pause_tag(tag, rec.paused_tag.as_deref()));
            }
            State::Paused(_) => {
                if before != next || tag.is_some() {
                    rec.paused_tag = tag.map(str::to_string).or_else(|| rec.paused_tag.clone());
                }
            }
            _ => rec.paused_tag = None,
        }
        if next == State::Finished {
            rec.allowed_anyway = false;
        }
        match next {
            State::Error(e) => {
                let message = if e == DlError::MuxFailed && rec.extract_audio {
                    err_msg
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .map(str::to_string)
                        .unwrap_or_else(|| "Couldn't take the sound from this video. Try again.".to_string())
                } else {
                    error_message(e, rec.status)
                };
                rec.error = Some(DlErrInfo {
                    code: e.as_str().to_string(),
                    message,
                    http_status: if e == DlError::HttpStatus { rec.status } else { None },
                });
            }
            State::NeedsLink => {
                rec.error = Some(needs_link_info(rec.status, rec.needs_login, rec.link_login));
            }
            State::Downloading | State::Queued | State::Resolving | State::Verifying | State::Finished => {
                rec.error = None;
            }
            _ => {}
        }
        if next == State::Downloading && before != State::Downloading {
            live.bps = 0;
        }
        if next != State::Downloading {
            live.bps = 0;
            live.stalled = false;
        }

        for e in &effects {
            match e {
                Effect::Probe => {
                    rec.status = None;
                    rec.error = None;
                    let me = self.clone();
                    let id2 = id.to_string();
                    let jh = self.handle.spawn(async move { me.run_probe(id2).await });
                    if let Some(old) = live.task.replace(jh) {
                        old.abort();
                    }
                }
                Effect::StartSegments => {
                    live.attempts = 0;
                    live.denied = 0;
                    live.stalls = 0;
                    live.stalled = false;
                    rec.notice = None;
                    let me = self.clone();
                    let id2 = id.to_string();
                    let jh = self.handle.spawn(async move { me.transfer(id2).await });
                    if let Some(old) = live.task.replace(jh) {
                        old.abort();
                    }
                }
                Effect::CancelTasks => {
                    if let Some(t) = live.task.take() {
                        t.abort();
                    }
                }
                Effect::FlushSidecar => write_record_sidecar(rec, live),
                Effect::Notice(Notice::ServerSentWholeFile) => rec.notice = Some(WHOLE_FILE_NOTICE.to_string()),
                Effect::Notice(Notice::DiskFull) => rec.notice = None,
                Effect::RenamePart => {
                    if let Err(msg) = finish_files(rec) {
                        warn!("could not finish the download: {msg}");
                        rec.state = State::Error(DlError::Permission);
                        rec.error = Some(DlErrInfo {
                            code: DlError::Permission.as_str().to_string(),
                            message: error_message(DlError::Permission, None),
                            http_status: None,
                        });
                    }
                }
                Effect::DeletePartIf(delete) => {
                    delete_files(rec, *delete, before == State::Finished);
                }
                _ => {}
            }
        }

        account_settle(rec, live, now_secs());
        let final_state = rec.state;
        if final_state == State::Gone {
            inner.records.remove(id);
            inner.live.remove(id);
        }
        drop(guard);
        if before != next || !effects.is_empty() {
            self.save();
        }
        Some((final_state, effects))
    }

    pub(super) fn update<R>(&self, id: &str, f: impl FnOnce(&mut DlRecord, &mut Live) -> R) -> Option<R> {
        let mut guard = self.inner.lock();
        let inner = &mut *guard;
        let rec = inner.records.get_mut(id)?;
        let live = inner.live.entry(id.to_string()).or_default();
        Some(f(rec, live))
    }

    pub(super) fn state_of(&self, id: &str) -> Option<State> {
        self.inner.lock().records.get(id).map(|r| r.state)
    }
}
