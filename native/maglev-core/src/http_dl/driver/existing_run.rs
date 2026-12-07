//! Files already in the folder, as the driver meets them: the look at the first probe, and the user's answer.
//!
//! The pure rules are in `http_dl::existing`. A found file never changes without an answer: a finished file waits as
//! "Already here" until Keep file or Download again; Maglev's own part files wait for Continue or Start over (a plain
//! link's own part with the same link just continues). Another app's shorter file is not taken over yet: that needs
//! the folder grant and copy step of the torrent work, and would be offered at the marked place in `inspect_link`.

use super::*;
use crate::http_dl::existing::{
    self, may_adopt, mp4_facts, sample_slices, video_matches, Existing, Kind, TrackFact,
};

/// What the first probe found next to the name the download wants.
pub(super) enum Inspect {
    /// Nothing usable: pick a free name as before.
    Fresh,
    /// An own file of the same name that is a different file: free name, with a notice saying why.
    Different,
    /// Maglev's own part and record for this link: keep the name, the transfer continues from the record.
    Adopt,
    /// Ask the user.
    Hold(Existing),
}

fn different_notice(wanted: &str, name: &str) -> String {
    format!("A different file called {wanted} was already here. This one is saved as {name}.")
}

impl Downloads {
    /// Looks at `wanted` in the record's folder. Reads the network only for a few slices of a finished file or a part.
    pub(super) async fn inspect_link(&self, id: &str, client: &Client, reply: &ProbeReply, wanted: &str) -> Inspect {
        let Some((folder, links, auth, hdrs, video, url)) = self.update(id, |r, l| {
            (
                PathBuf::from(&r.folder),
                [safe_url(&sidecar_url(r)), safe_url(&r.url)],
                l.auth.clone(),
                LinkHeaders::from_live(l),
                r.video.clone(),
                r.url.clone(),
            )
        }) else {
            return Inspect::Fresh;
        };
        let origin = video.as_ref().and_then(|v| v.sidecar_origin());
        let final_link = safe_url(&reply.final_url);
        let part = part_path(&folder, wanted);
        let side_path = sidecar_path(&folder, wanted);
        if let (Some(mut side), true) = (Sidecar::load(&side_path), part.is_file()) {
            let same_link = links.iter().chain(std::iter::once(&final_link)).any(|l| may_adopt(&side, l, origin.as_deref()));
            let held = side.resume_offset();
            let len = part.metadata().map(|m| m.len()).unwrap_or(0);
            if same_link && held > 0 && len >= held && side.total == reply.info.size {
                if origin.is_none() {
                    return Inspect::Adopt;
                }
                // A video's media link is signed anew on every read, so its validator may differ: the bytes just
                // before the resume point are compared with the new link instead.
                let ok = if side.validator == reply.info.validator {
                    true
                } else {
                    let (off, n) = (held.saturating_sub(existing::SAMPLE_LEN), held.min(existing::SAMPLE_LEN));
                    match (fetch_slice(client, &url, auth.as_ref(), &hdrs, off, n).await, read_local(&part, off, n)) {
                        (Some(a), Ok(b)) => a == b,
                        _ => false,
                    }
                };
                if ok {
                    if side.validator != reply.info.validator {
                        side.validator = reply.info.validator.clone();
                        let _ = side.save(&side_path);
                    }
                    return Inspect::Hold(Existing {
                        kind: Kind::Part,
                        own: true,
                        checked: true,
                        size: reply.info.size,
                        height: None,
                        duration_secs: None,
                        tracks: vec![TrackFact { role: "main".into(), done: held as usize, total: reply.info.size.unwrap_or(0) as usize }],
                    });
                }
                return Inspect::Fresh;
            }
        }
        // Another downloader's shorter file of this name would be offered here (Continue, taking it over); see the
        // module note.
        let fin = final_path(&folder, wanted);
        let Ok(meta) = std::fs::metadata(&fin) else { return Inspect::Fresh };
        if !meta.is_file() {
            return Inspect::Fresh;
        }
        let size = meta.len();
        let own = File::open(&fin).is_ok();
        let mut found = Existing { kind: Kind::Finished, own, checked: false, size: Some(size), height: None, duration_secs: None, tracks: Vec::new() };
        if let Some(v) = video.as_ref() {
            if own {
                if let Some(f) = File::open(&fin).ok().and_then(|mut f| mp4_facts(&mut f)) {
                    if !video_matches(&f, v.duration_sec, v.height) {
                        return Inspect::Different;
                    }
                    found.checked = true;
                    found.height = f.height;
                    found.duration_secs = Some(f.duration_secs.round() as u64);
                }
            }
            return Inspect::Hold(found);
        }
        // A plain link: the same size, then a few samples against the link.
        if reply.info.size != Some(size) {
            return Inspect::Fresh;
        }
        if own && (reply.ranges_ok || reply.info.resumable) {
            for (off, n) in sample_slices(size) {
                match (fetch_slice(client, &url, auth.as_ref(), &hdrs, off, n).await, read_local(&fin, off, n)) {
                    (Some(a), Ok(b)) if a == b => found.checked = true,
                    (Some(_), _) => return Inspect::Different,
                    // The link would not answer: nothing was compared, so nothing is claimed.
                    _ => {
                        found.checked = false;
                        break;
                    }
                }
            }
        }
        Inspect::Hold(found)
    }

    /// The same look for a stream or a joined pair of a video-site read: Maglev's own parts of the same video, or its
    /// finished file. A stream with no video mark (a browser find) is never adopted.
    pub(super) fn inspect_stream(&self, id: &str, wanted: &str, tracks: &[(String, usize)]) -> Inspect {
        let Some((folder, video)) = self.update(id, |r, _| (PathBuf::from(&r.folder), r.video.clone())) else { return Inspect::Fresh };
        let Some(video) = video else { return Inspect::Fresh };
        let Some(origin) = video.sidecar_origin() else { return Inspect::Fresh };
        let part_names = [format!("{wanted}.part"), format!("{wanted}.video.part"), format!("{wanted}.audio.part")];
        let any_part = part_names.iter().any(|n| folder.join(n).is_file());
        if any_part {
            let side = Sidecar::load(&sidecar_path(&folder, wanted));
            let Some(st) = side.as_ref().filter(|s| s.origin.as_deref() == Some(origin.as_str())).and_then(|s| s.stream.as_ref()) else {
                return Inspect::Fresh;
            };
            let same_shape = st.tracks.len() == tracks.len() && st.tracks.iter().zip(tracks).all(|(a, (_, n))| a.total == *n);
            let readable = part_names.iter().filter(|n| folder.join(n).is_file()).all(|n| File::open(folder.join(n)).is_ok());
            if same_shape && readable && st.tracks.iter().any(|t| t.done > 0) {
                let facts = st.tracks.iter().zip(tracks).map(|(a, (role, n))| TrackFact { role: role.clone(), done: a.done, total: *n }).collect();
                return Inspect::Hold(Existing { kind: Kind::Part, own: true, checked: true, size: None, height: None, duration_secs: None, tracks: facts });
            }
            return Inspect::Fresh;
        }
        let fin = final_path(&folder, wanted);
        let Ok(meta) = std::fs::metadata(&fin) else { return Inspect::Fresh };
        if !meta.is_file() {
            return Inspect::Fresh;
        }
        let mut found = Existing { kind: Kind::Finished, own: false, checked: false, size: Some(meta.len()), height: None, duration_secs: None, tracks: Vec::new() };
        if let Ok(mut f) = File::open(&fin) {
            found.own = true;
            if let Some(m) = mp4_facts(&mut f) {
                if !video_matches(&m, video.duration_sec, video.height) {
                    return Inspect::Different;
                }
                found.checked = true;
                found.height = m.height;
                found.duration_secs = Some(m.duration_secs.round() as u64);
            }
        }
        Inspect::Hold(found)
    }

    /// Stores what the probe found on the record (the lock is held by the caller). Picks the name: the wanted one for a
    /// part to continue or a file to ask about, a free one otherwise.
    pub(super) fn apply_inspect(rec: &mut DlRecord, found: Inspect, wanted: &str, free: impl Fn(&str) -> bool) {
        match found {
            Inspect::Adopt => {
                rec.name = wanted.to_string();
                rec.adopted = true;
                // The part was on disk before this add: the finished file is partly an earlier download's.
                rec.kept_existing = true;
            }
            Inspect::Hold(e) => {
                rec.name = wanted.to_string();
                rec.adopted = e.kind == Kind::Part;
                rec.held = if e.kind == Kind::Part { e.tracks.iter().map(|t| t.done as u64).sum::<u64>().min(rec.size.unwrap_or(u64::MAX)) } else { 0 };
                rec.existing = Some(e);
            }
            other => {
                rec.name = unique_name(wanted, free);
                if matches!(other, Inspect::Different) {
                    rec.notice = Some(different_notice(wanted, &rec.name));
                }
            }
        }
    }

    /// The user's answer for a download that waits on a file already in the folder.
    /// `keep` and `again` for a finished file; `continue` and `start_over` for a part.
    pub fn resolve_existing(self: &Arc<Self>, id: &str, action: &str) -> Result<(), EngineError> {
        let Some((existing, name, folder)) = self.update(id, |r, _| (r.existing.clone(), r.name.clone(), PathBuf::from(&r.folder))) else {
            return Err(EngineError::not_found());
        };
        let Some(ex) = existing else {
            return Err(EngineError::new(ErrorCode::InvalidState, "This download isn't waiting on a file"));
        };
        let bad = || Err(EngineError::new(ErrorCode::InvalidArgument, "That answer doesn't fit this file"));
        match (ex.kind, action) {
            (Kind::Finished, "keep") => {
                if ex.own {
                    // The file is Maglev's own: it shows as done.
                    self.update(id, |r, _| {
                        r.existing = None;
                        r.size = ex.size;
                        r.held = ex.size.unwrap_or(0);
                        r.state = State::Finished;
                        r.paused_tag = None;
                        r.kept_existing = true;
                    });
                    self.save();
                } else {
                    // Another app's file: Maglev can't open it, so nothing is added to the list.
                    self.dispatch(id, Event::Remove { delete_files: false });
                }
                Ok(())
            }
            (Kind::Finished, "again") => {
                let taken: Vec<String> = {
                    let inner = self.inner.lock();
                    inner.records.values().filter(|r| r.id != id).map(|r| format!("{}\u{0}{}", r.folder, r.name)).collect()
                };
                let key = folder.to_string_lossy().into_owned();
                let fresh = unique_name(&name, |n| {
                    final_path(&folder, n).exists()
                        || part_path(&folder, n).exists()
                        || folder.join(format!("{n}.video.part")).exists()
                        || taken.contains(&format!("{key}\u{0}{n}"))
                });
                self.update(id, |r, _| {
                    r.name = fresh;
                    r.existing = None;
                    r.adopted = false;
                    r.notice = None;
                });
                self.save();
                self.release_hold(id);
                Ok(())
            }
            (Kind::Part, "continue") => {
                self.update(id, |r, _| {
                    r.existing = None;
                    r.kept_existing = true;
                });
                self.save();
                self.release_hold(id);
                Ok(())
            }
            (Kind::Part, "start_over") => {
                self.update(id, |r, _| {
                    delete_partial(r);
                    r.existing = None;
                    r.adopted = false;
                    r.held = 0;
                });
                self.save();
                self.release_hold(id);
                Ok(())
            }
            _ => bad(),
        }
    }

    /// Lets a download that waited on an answer go on.
    fn release_hold(self: &Arc<Self>, id: &str) {
        if matches!(self.state_of(id), Some(State::Paused(_))) {
            self.dispatch(id, Event::UserResume);
            self.pump();
        }
    }

    /// A download that waits on a file already there must not start by itself: a resume, a retry or the end of a
    /// governance pause all pass through here.
    pub(super) fn is_held(&self, id: &str) -> bool {
        self.update(id, |r, _| r.existing.is_some()).unwrap_or(false)
    }

    /// A transfer that probed by itself (a restored add, one a rule had paused) found a file already there: it waits.
    /// A skipped playlist item is answered at once.
    pub(super) fn hold_if_existing(self: &Arc<Self>, id: &str) -> bool {
        if self.auto_keep_if_skipped(id) {
            return true;
        }
        if !self.is_held(id) {
            return false;
        }
        self.dispatch(id, Event::UserPause);
        true
    }

    /// Playlist adds skip a finished file without asking: an own one shows as done, another app's leaves nothing.
    pub(super) fn auto_keep_if_skipped(self: &Arc<Self>, id: &str) -> bool {
        let skip = self
            .update(id, |r, _| r.existing.as_ref().is_some_and(|e| e.kind == Kind::Finished) && r.video.as_ref().is_some_and(|v| v.skip_existing))
            .unwrap_or(false);
        skip && self.resolve_existing(id, "keep").is_ok()
    }

    /// Before a stream track continues from an adopted record: segment `done - 1` is fetched again and must equal the
    /// last `last_len` bytes of the part. False means this track starts over.
    pub(super) async fn last_segment_holds(
        &self,
        ctx: &stream::fetch::ReqCtx,
        track: &stream::TrackPlan,
        saved: &crate::http_dl::sidecar::TrackSide,
        file: &File,
        bytes: u64,
    ) -> bool {
        let Some(item) = saved.done.checked_sub(1).and_then(|i| track.items.get(i)) else { return false };
        let Some(n) = saved.last_len.filter(|n| *n > 0 && *n <= bytes) else { return false };
        let Ok(raw) = stream::fetch::fetch_vec(ctx, &item.url, item.range, stream::MAX_SEGMENT_BYTES).await else { return false };
        let data = match &item.key {
            None => raw,
            Some(k) => {
                let Ok(key) = stream::fetch::fetch_vec(ctx, &k.uri, None, 64).await else { return false };
                let Ok(key): Result<[u8; 16], _> = key.try_into() else { return false };
                match stream::fetch::decrypt_aes128_cbc(&key, &k.iv, &raw) {
                    Ok(d) => d,
                    Err(_) => return false,
                }
            }
        };
        let slice = if track.fmp4 { &data[..] } else { super::stream_run::strip_ts_prefix(&data) };
        let mut tail = vec![0u8; n as usize];
        let read = {
            use std::os::unix::fs::FileExt;
            file.read_exact_at(&mut tail, bytes - n)
        };
        read.is_ok() && stream::plan::last_segment_matches(saved, slice, &tail)
    }
}
