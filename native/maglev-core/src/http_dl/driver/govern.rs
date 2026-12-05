//! Governance passes: Wi-Fi only, VPN, offline and storage tags pause and release downloads.

use super::*;

impl Downloads {
    // ---- governance ---------------------------------------------------------------------------------------------------

    pub fn set_blocked(self: &Arc<Self>, blocked: &[String]) {
        *self.blocked.lock() = download_tags(blocked);
        self.govern();
    }

    /// Starts queued downloads when a slot is free.
    pub fn pump(self: &Arc<Self>) {
        self.govern();
    }

    /// One governance pass: block or clear by the engine's reasons, restart dead tasks, fill free slots.
    pub fn govern(self: &Arc<Self>) {
        let blocked = self.blocked.lock().clone();

        // Snapshot the facts, then act without holding the lock.
        struct Fact {
            id: String,
            state: State,
            tag: Option<String>,
            dead: bool,
            added_at: i64,
            folder: String,
            size: Option<u64>,
            held: u64,
            allowed: bool,
        }
        let facts: Vec<Fact> = {
            let inner = self.inner.lock();
            inner
                .records
                .values()
                .map(|r| Fact {
                    id: r.id.clone(),
                    state: r.state,
                    tag: r.paused_tag.clone(),
                    dead: r.state == State::Downloading
                        && inner
                            .live
                            .get(&r.id)
                            .map(|l| l.task.as_ref().map(|t| t.is_finished()).unwrap_or(true))
                            .unwrap_or(true),
                    added_at: r.added_at,
                    folder: r.folder.clone(),
                    size: r.size,
                    held: r.held,
                    allowed: r.allowed_anyway,
                })
                .collect()
        };

        for f in &facts {
            match f.state {
                State::Downloading => {
                    if f.dead {
                        // The task ended without a state change (a panic). Do not leave the download spinning.
                        self.dispatch(&f.id, Event::Transient { attempts: MAX_ATTEMPTS });
                    }
                }
                // Storage pauses clear on their own once the governance tag is gone and the space is back.
                State::Paused(PauseReason::Storage) => {
                    let tagged = blocked.iter().any(|t| reason_for_tag(t) == PauseReason::Storage);
                    if !tagged && fits(f.size, f.held, free_space(Path::new(&f.folder))) {
                        self.dispatch(&f.id, Event::GovClear(PauseReason::Storage));
                    }
                }
                State::Paused(r) if r != PauseReason::User && r != PauseReason::Storage => {
                    let mine = effective_blocked(f.allowed, &blocked);
                    let still = f.tag.as_ref().map(|t| mine.contains(t)).unwrap_or(false);
                    if !still {
                        self.dispatch(&f.id, Event::GovClear(r));
                    }
                }
                _ => {}
            }
        }

        // Second pass, on the states the first pass left: a download that is working, waiting or probing while a tag
        // still blocks is paused for the top tag. This catches a download that a cleared reason just put back in
        // the queue while another reason still applies, and one that `resume` just woke up.
        if !blocked.is_empty() {
            let ids: Vec<String> = facts.iter().map(|f| f.id.clone()).collect();
            for id in ids {
                let Some(state) = self.state_of(&id) else { continue };
                if let Some((ev, tag)) = gov_event(state, &self.blocked_for(&id)) {
                    self.dispatch_tagged(&id, ev, Some(tag.as_str()));
                }
            }
        }

        // Queued downloads start in `added_at` order while slots are free and nothing blocks.
        {
            let mut queued: Vec<(i64, String)> = facts
                .iter()
                .filter(|f| matches!(f.state, State::Queued) || self.state_of(&f.id) == Some(State::Queued))
                .filter(|f| self.gov_allows_for(&f.id))
                .map(|f| (f.added_at, f.id.clone()))
                .collect();
            queued.sort();
            queued.dedup();
            for (_, id) in queued {
                // Check the slot and take it under one lock, so a probe finishing now can't pass the cap too.
                let _start = self.start_lock.lock();
                if !self.has_free_slot(&self.inner.lock()) {
                    break;
                }
                if self.state_of(&id) == Some(State::Queued) {
                    self.dispatch(&id, Event::SlotFree { gov_allows: true });
                }
            }
        }
    }
}
