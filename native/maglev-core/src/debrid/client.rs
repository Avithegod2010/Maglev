//! One place that runs a service call: it passes the rate limiter, sends through a `Transport`, and parses the answer
//! with the service's own parser (`torbox`, `alldebrid`, `realdebrid`, `offcloud`). Jobs and sign-in sessions use only
//! this. Real-Debrid's short-lived access token is fetched and kept here, in memory, so the rest never sees it.
//!
//! The transport is a trait so the tests can answer from JSON fixtures: no test touches a network or a real account.

use std::collections::HashMap;
use std::future::Future;
use std::pin::Pin;
use std::sync::Arc;
use std::time::{Duration, Instant};

use parking_lot::Mutex;

use super::errors::{DebridCode, DebridError};
use super::http::{self, HttpReply, Limiter, RequestSpec};
use super::tokens::Token;
use super::{alldebrid, offcloud, realdebrid, torbox, AccountInfo, Cached, Service, ServiceFile};

pub type BoxFut<'a, T> = Pin<Box<dyn Future<Output = T> + Send + 'a>>;

/// Sends one request. The real one is `http::send`; tests answer from fixtures.
pub trait Transport: Send + Sync {
    fn send<'a>(&'a self, spec: &'a RequestSpec) -> BoxFut<'a, Result<HttpReply, DebridError>>;
}

pub struct ReqwestTransport {
    client: reqwest::Client,
}

impl ReqwestTransport {
    pub fn new() -> Result<Self, String> {
        Ok(ReqwestTransport { client: http::build_client()? })
    }
}

impl Transport for ReqwestTransport {
    fn send<'a>(&'a self, spec: &'a RequestSpec) -> BoxFut<'a, Result<HttpReply, DebridError>> {
        Box::pin(http::send(&self.client, spec))
    }
}

/// What a torrent is as a source: a magnet link, or a .torrent file Maglev copied into the session folder.
pub enum Source {
    Magnet(String),
    File { name: String, bytes: Vec<u8> },
}

/// A copy of the torrent on the account.
#[derive(Debug, Clone, PartialEq)]
pub struct Copy {
    pub id: String,
    pub ready: bool,
    pub name: String,
    pub size: u64,
}

#[derive(Debug, Clone, PartialEq)]
pub enum AddOutcome {
    /// The add made this copy.
    Added(Copy),
    /// The service said the torrent was already on the account (TorBox `DUPLICATE_ITEM`, Real-Debrid "torrent already
    /// active", or an AllDebrid or Offcloud id that was in the list before the add). The copy is the user's: it is used and never taken off.
    Existing(Copy),
    /// TorBox, with `add_only_if_cached`: it does not have the torrent, and nothing was added.
    NotCached,
}

#[derive(Debug, Clone, PartialEq)]
pub enum Status {
    Working { progress: Option<f64>, no_peers: bool, name: String, size: u64 },
    /// The service has the files and can hand out a link for each.
    Ready { files: Vec<ServiceFile>, name: String, size: u64, held_back: u32 },
    Failed(DebridCode),
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Link {
    /// A direct link. A secret: memory only.
    Url(String),
    /// AllDebrid is preparing it; poll `link_delayed` with this id.
    Delayed(String),
}

pub struct Client {
    transport: Arc<dyn Transport>,
    limiters: Mutex<HashMap<Service, Limiter>>,
    adds: Mutex<Limiter>,
    started: Instant,
    /// Real-Debrid access tokens by refresh token, with the time (ms on this client's clock) they stop working. A leaf
    /// lock: never held across a call.
    rd_access: Mutex<HashMap<String, (String, u64)>>,
}

impl Client {
    pub fn new(transport: Arc<dyn Transport>) -> Client {
        let mut m = HashMap::new();
        m.insert(Service::TorBox, Limiter::torbox_calls());
        m.insert(Service::AllDebrid, Limiter::alldebrid_calls());
        m.insert(Service::RealDebrid, Limiter::realdebrid_calls());
        m.insert(Service::Offcloud, Limiter::offcloud_calls());
        Client {
            transport,
            limiters: Mutex::new(m),
            adds: Mutex::new(Limiter::torbox_adds()),
            started: Instant::now(),
            rd_access: Mutex::new(HashMap::new()),
        }
    }

    fn now_ms(&self) -> u64 {
        self.started.elapsed().as_millis() as u64
    }

    /// One call through the limiter. A full bucket answers `DEBRID_UNAVAILABLE` with the wait as `retry_after`, so
    /// the job backs off the same way it does for a 429.
    pub async fn call(&self, spec: &RequestSpec) -> Result<HttpReply, DebridError> {
        let wait = {
            let now = self.now_ms();
            let mut l = self.limiters.lock();
            let mut r = l.get_mut(&spec.service).map(|l| l.acquire(now)).unwrap_or(Ok(()));
            if r.is_ok() && spec.endpoint == "torbox.createtorrent" {
                r = self.adds.lock().acquire(now);
            }
            r.err()
        };
        if let Some(ms) = wait {
            return Err(DebridError::unreachable(spec.service).with_retry_after(Some(Duration::from_millis(ms))));
        }
        self.transport.send(spec).await
    }

    // ---- Real-Debrid access tokens -------------------------------------------------------------------------

    /// The Bearer for a Real-Debrid key: a pasted private token as it is, or an access token for a device-flow sign-in,
    /// fetched with the refresh token when none is held or it is about to run out.
    async fn rd_bearer(&self, key: &Token) -> Result<String, DebridError> {
        let Some(o) = realdebrid::OAuthKey::decode(key.expose()) else { return Ok(key.expose().to_string()) };
        let now = self.now_ms();
        if let Some((access, until)) = self.rd_access.lock().get(&o.refresh_token) {
            if *until > now + 60_000 {
                return Ok(access.clone());
            }
        }
        let t = realdebrid::parse_token(&self.call(&realdebrid::token(&o.client_id, &o.client_secret, &o.refresh_token)).await?)?;
        self.rd_remember(&o.refresh_token, &t.access_token, t.expires_in_sec);
        Ok(t.access_token)
    }

    /// Keep an access token the sign-in just got, so the first account call does not fetch another.
    pub fn rd_remember(&self, refresh_token: &str, access_token: &str, expires_in_sec: u64) {
        let until = self.now_ms() + expires_in_sec.saturating_mul(1000);
        self.rd_access.lock().insert(refresh_token.to_string(), (access_token.to_string(), until));
    }

    /// One Real-Debrid call. An access token the service refuses is dropped and fetched again once: it may have run out
    /// early. A private token that is refused is the user's to fix.
    async fn rd<T>(
        &self,
        key: &Token,
        build: impl Fn(&str) -> RequestSpec,
        parse: impl Fn(&HttpReply) -> Result<T, DebridError>,
    ) -> Result<T, DebridError> {
        let bearer = self.rd_bearer(key).await?;
        match self.call(&build(&bearer)).await.and_then(|r| parse(&r)) {
            Err(e) if e.code == DebridCode::SignIn => match realdebrid::OAuthKey::decode(key.expose()) {
                Some(o) => {
                    self.rd_access.lock().remove(&o.refresh_token);
                    let bearer = self.rd_bearer(key).await?;
                    self.call(&build(&bearer)).await.and_then(|r| parse(&r))
                }
                None => Err(e),
            },
            other => other,
        }
    }

    /// Real-Debrid's cache check after an add: pick every file, then read the status. A cached torrent is
    /// `downloaded` at once.
    async fn rd_probe(&self, key: &Token, id: &str) -> Result<realdebrid::Torrent, DebridError> {
        let t = self.rd(key, |b| realdebrid::info(b, id), realdebrid::parse_info).await?;
        if realdebrid::phase_of(&t.status) != realdebrid::Phase::NeedsSelection {
            return Ok(t);
        }
        self.rd(key, |b| realdebrid::select_all(b, id), realdebrid::parse_selected).await?;
        self.rd(key, |b| realdebrid::info(b, id), realdebrid::parse_info).await
    }

    // ---- sign-in and account ------------------------------------------------------------------------------

    pub async fn account(&self, svc: Service, key: &Token) -> Result<AccountInfo, DebridError> {
        match svc {
            Service::TorBox => torbox::parse_account(&self.call(&torbox::account(key.expose())).await?),
            Service::AllDebrid => alldebrid::parse_account(&self.call(&alldebrid::account(key.expose())).await?),
            Service::RealDebrid => self.rd(key, realdebrid::account, realdebrid::parse_account).await,
            Service::Offcloud => offcloud::parse_account(&self.call(&offcloud::account(key.expose())).await?),
        }
    }

    // ---- looking ------------------------------------------------------------------------------------------

    /// "Do you have it?" TorBox answers without adding anything. The others cannot (AllDebrid and Real-Debrid have no
    /// such call any more; Offcloud's is not documented well enough to trust): `Unknown`, and no call is made.
    pub async fn look(&self, svc: Service, key: &Token, hash: &str) -> Result<(Cached, Option<Vec<ServiceFile>>), DebridError> {
        match svc {
            Service::TorBox => torbox::parse_check_cached(&self.call(&torbox::check_cached(key.expose(), hash)).await?, hash),
            Service::AllDebrid | Service::RealDebrid | Service::Offcloud => Ok((Cached::Unknown, None)),
        }
    }

    /// Find a copy by hash in the account's list.
    pub async fn find_copy(&self, svc: Service, key: &Token, hash: &str) -> Result<Option<Copy>, DebridError> {
        match svc {
            Service::TorBox => {
                const PAGE: u32 = 1000;
                let mut offset = 0;
                loop {
                    let list = torbox::parse_torrent_list(&self.call(&torbox::my_list_page(key.expose(), offset, PAGE)).await?)?;
                    if let Some(t) = torbox::find_by_hash(&list, hash) {
                        return Ok(Some(Copy { id: t.id.to_string(), ready: t.ready, name: t.name.clone(), size: t.size }));
                    }
                    if (list.len() as u32) < PAGE || offset > 20 * PAGE {
                        return Ok(None);
                    }
                    offset += PAGE;
                }
            }
            Service::AllDebrid => {
                let list = alldebrid::parse_status_all(&self.call(&alldebrid::status_all(key.expose())).await?)?;
                Ok(alldebrid::find_by_hash(&list, hash).map(|m| Copy {
                    id: m.id.to_string(),
                    ready: matches!(m.phase, alldebrid::MagnetPhase::Ready),
                    name: m.name.clone(),
                    size: m.size,
                }))
            }
            Service::RealDebrid => {
                const PAGE: u32 = 100;
                for page in 1..=50 {
                    let list = self.rd(key, |b| realdebrid::torrents_page(b, page, PAGE), realdebrid::parse_list).await?;
                    if let Some(t) = list.iter().find(|t| t.hash.eq_ignore_ascii_case(hash)) {
                        let ready = realdebrid::phase_of(&t.status) == realdebrid::Phase::Ready;
                        return Ok(Some(Copy { id: t.id.clone(), ready, name: t.name.clone(), size: t.size }));
                    }
                    if (list.len() as u32) < PAGE {
                        break;
                    }
                }
                Ok(None)
            }
            Service::Offcloud => {
                let list = offcloud::parse_history(&self.call(&offcloud::history(key.expose())).await?)?;
                Ok(offcloud::find_by_hash(&list, hash).map(|r| Copy {
                    id: r.id.clone(),
                    ready: offcloud::phase_of(&r.status) == offcloud::Phase::Ready,
                    name: r.name.clone(),
                    size: 0,
                }))
            }
        }
    }

    // ---- adding -------------------------------------------------------------------------------------------

    /// Send the add. `only_if_cached` is TorBox's `add_only_if_cached`, so a lookup never takes an active slot.
    /// `DUPLICATE_ITEM` (the torrent is already there) is answered by finding it, never as an error.
    pub async fn add(&self, svc: Service, key: &Token, source: &Source, hash: &str, only_if_cached: bool) -> Result<AddOutcome, DebridError> {
        match svc {
            Service::TorBox => {
                let src = match source {
                    Source::Magnet(m) => torbox::AddSource::Magnet(m),
                    Source::File { name, bytes } => torbox::AddSource::TorrentFile { file_name: name, bytes },
                };
                let reply = self.call(&torbox::create_torrent(key.expose(), src, only_if_cached)).await;
                match reply.and_then(|r| torbox::parse_created(&r)) {
                    Ok(c) => match c.torrent_id {
                        Some(id) => Ok(AddOutcome::Added(Copy { id: id.to_string(), ready: false, name: String::new(), size: 0 })),
                        // TorBox queued it: the id shows up in the list later, so treat the answer as lost.
                        None => Err(DebridError::unreachable(svc)),
                    },
                    Err(e) if e.code == DebridCode::NotCached => Ok(AddOutcome::NotCached),
                    Err(e) if e.code == DebridCode::AlreadyOnService => match self.find_copy(svc, key, hash).await? {
                        Some(c) => Ok(AddOutcome::Existing(c)),
                        None => Err(DebridError::unreadable(svc, e.http_status)),
                    },
                    Err(e) => Err(e),
                }
            }
            Service::AllDebrid => {
                // The ids on the account before the upload: AllDebrid answers an upload of a magnet it already holds
                // with that magnet's id, and its list may not show hashes, so the id is what proves the copy was there.
                let before: Vec<i64> = alldebrid::parse_status_all(&self.call(&alldebrid::status_all(key.expose())).await?)?
                    .iter()
                    .map(|m| m.id)
                    .collect();
                let spec = match source {
                    Source::Magnet(m) => alldebrid::upload_magnet(key.expose(), m),
                    Source::File { name, bytes } => alldebrid::upload_torrent_file(key.expose(), name, bytes),
                };
                let up = alldebrid::parse_upload(&self.call(&spec).await?)?;
                let copy = Copy { id: up.id.to_string(), ready: up.ready, name: up.name, size: up.size };
                Ok(if before.contains(&up.id) { AddOutcome::Existing(copy) } else { AddOutcome::Added(copy) })
            }
            Service::RealDebrid => {
                let added = self
                    .rd(
                        key,
                        |b| match source {
                            Source::Magnet(m) => realdebrid::add_magnet(b, m),
                            Source::File { bytes, .. } => realdebrid::add_torrent(b, bytes),
                        },
                        realdebrid::parse_added,
                    )
                    .await;
                let id = match added {
                    Ok(id) => id,
                    Err(e) if e.code == DebridCode::AlreadyOnService => {
                        return match self.find_copy(svc, key, hash).await? {
                            Some(c) => Ok(AddOutcome::Existing(c)),
                            None => Err(DebridError::unreadable(svc, e.http_status)),
                        };
                    }
                    Err(e) => return Err(e),
                };
                // The add is made. A failed probe is returned as it is: the job keeps `sent` and finds the copy by hash.
                let t = self.rd_probe(key, &id).await?;
                let ready = realdebrid::phase_of(&t.status) == realdebrid::Phase::Ready;
                Ok(AddOutcome::Added(Copy { id, ready, name: t.name, size: t.size }))
            }
            Service::Offcloud => {
                // Offcloud may answer a repeat add with the request it already has, so the ids before the add tell a new
                // copy from one the user had.
                let before: Vec<String> =
                    offcloud::parse_history(&self.call(&offcloud::history(key.expose())).await?)?.into_iter().map(|r| r.id).collect();
                let magnet = match source {
                    Source::Magnet(m) => m.clone(),
                    Source::File { .. } => offcloud::magnet_for_hash(hash),
                };
                let r = offcloud::parse_added(&self.call(&offcloud::add(key.expose(), &magnet)).await?)?;
                let copy = Copy { id: r.id.clone(), ready: offcloud::phase_of(&r.status) == offcloud::Phase::Ready, name: r.name, size: 0 };
                Ok(if before.contains(&r.id) { AddOutcome::Existing(copy) } else { AddOutcome::Added(copy) })
            }
        }
    }

    // ---- status and files ---------------------------------------------------------------------------------

    pub async fn status(&self, svc: Service, key: &Token, id: &str) -> Result<Status, DebridError> {
        let bad_id = || DebridError::new(svc, DebridCode::Gone, None, None);
        match svc {
            Service::TorBox => {
                let n: i64 = id.parse().map_err(|_| bad_id())?;
                let t = torbox::parse_torrent_one(&self.call(&torbox::my_list_one(key.expose(), n)).await?)?;
                if t.ready {
                    let files = t
                        .files
                        .iter()
                        .map(|f| ServiceFile { id: f.id.to_string(), path: f.path.clone(), size: f.size })
                        .collect();
                    return Ok(Status::Ready { files, name: t.name, size: t.size, held_back: t.held_back });
                }
                let s = t.state.to_ascii_lowercase();
                if s.contains("error") || s.contains("failed") {
                    return Ok(Status::Failed(DebridCode::Failed));
                }
                Ok(Status::Working { progress: t.progress, no_peers: s.contains("stalled") && t.seeds == 0, name: t.name, size: t.size })
            }
            Service::AllDebrid => {
                let n: i64 = id.parse().map_err(|_| bad_id())?;
                let m = alldebrid::parse_status_one(&self.call(&alldebrid::status_one(key.expose(), n)).await?)?;
                match m.phase {
                    alldebrid::MagnetPhase::Failed(c) => Ok(Status::Failed(c)),
                    alldebrid::MagnetPhase::Working => Ok(Status::Working {
                        progress: m.progress,
                        no_peers: m.status_code <= 1 && m.seeders == 0,
                        name: m.name,
                        size: m.size,
                    }),
                    alldebrid::MagnetPhase::Ready => {
                        let f = alldebrid::parse_files(&self.call(&alldebrid::magnet_files(key.expose(), n)).await?)?;
                        if f.missing_links > 0 && f.files.is_empty() {
                            return Ok(Status::Working { progress: m.progress, no_peers: false, name: m.name, size: m.size });
                        }
                        Ok(Status::Ready { files: f.files, name: m.name, size: m.size, held_back: f.missing_links })
                    }
                }
            }
            Service::RealDebrid => {
                let t = self.rd(key, |b| realdebrid::info(b, id), realdebrid::parse_info).await?;
                match realdebrid::phase_of(&t.status) {
                    realdebrid::Phase::Failed(c) => Ok(Status::Failed(c)),
                    realdebrid::Phase::NeedsSelection => {
                        self.rd(key, |b| realdebrid::select_all(b, id), realdebrid::parse_selected).await?;
                        Ok(Status::Working { progress: t.progress, no_peers: false, name: t.name, size: t.size })
                    }
                    realdebrid::Phase::Working => Ok(Status::Working {
                        progress: t.progress,
                        no_peers: t.status == "downloading" && t.seeders == Some(0),
                        name: t.name,
                        size: t.size,
                    }),
                    realdebrid::Phase::Ready => {
                        let (files, held_back) = realdebrid::ready_files(&t);
                        if files.is_empty() {
                            return Ok(Status::Working { progress: t.progress, no_peers: false, name: t.name, size: t.size });
                        }
                        Ok(Status::Ready { files, name: t.name, size: t.size, held_back })
                    }
                }
            }
            Service::Offcloud => {
                let list = offcloud::parse_history(&self.call(&offcloud::history(key.expose())).await?)?;
                let r = offcloud::find_by_id(&list, id).cloned().ok_or_else(bad_id)?;
                match offcloud::phase_of(&r.status) {
                    offcloud::Phase::Failed => Ok(Status::Failed(DebridCode::Failed)),
                    offcloud::Phase::Working => Ok(Status::Working { progress: None, no_peers: false, name: r.name, size: 0 }),
                    offcloud::Phase::Ready => {
                        let explored = self.call(&offcloud::explore(key.expose(), id)).await.and_then(|x| offcloud::parse_explore(&x, id));
                        let files = match explored {
                            Ok(f) if !f.is_empty() => f,
                            // A single file has no folder to explore: its own link is the file.
                            Ok(_) | Err(DebridError { code: DebridCode::Unknown | DebridCode::Gone | DebridCode::Failed, .. }) => {
                                match offcloud::single_file(&r) {
                                    Some(f) => vec![f],
                                    None => return Err(DebridError::unreadable(svc, None)),
                                }
                            }
                            Err(e) => return Err(e),
                        };
                        Ok(Status::Ready { files, name: r.name, size: 0, held_back: 0 })
                    }
                }
            }
        }
    }

    // ---- links and removal --------------------------------------------------------------------------------

    pub async fn link(&self, svc: Service, key: &Token, copy_id: &str, file: &ServiceFile) -> Result<Link, DebridError> {
        match svc {
            Service::TorBox => {
                let (t, f): (i64, i64) = match (copy_id.parse(), file.id.parse()) {
                    (Ok(t), Ok(f)) => (t, f),
                    _ => return Err(DebridError::new(svc, DebridCode::Gone, None, None)),
                };
                let r = self.call(&torbox::request_download(key.expose(), t, f)).await?;
                Ok(Link::Url(torbox::parse_download_link(&r)?))
            }
            Service::AllDebrid => match alldebrid::parse_unlock(&self.call(&alldebrid::unlock(key.expose(), &file.id)).await?)? {
                alldebrid::Unlocked::Link(u) => Ok(Link::Url(u)),
                alldebrid::Unlocked::Delayed(d) => Ok(Link::Delayed(d)),
            },
            Service::RealDebrid => {
                Ok(Link::Url(self.rd(key, |b| realdebrid::unrestrict(b, &file.id), realdebrid::parse_unrestrict).await?))
            }
            // Offcloud's file list already holds the direct links.
            Service::Offcloud => Ok(Link::Url(file.id.clone())),
        }
    }

    /// AllDebrid only: has the delayed link arrived?
    pub async fn link_delayed(&self, key: &Token, delayed_id: &str) -> Result<Option<String>, DebridError> {
        match alldebrid::parse_delayed(&self.call(&alldebrid::delayed(key.expose(), delayed_id)).await?)? {
            alldebrid::DelayedState::Working => Ok(None),
            alldebrid::DelayedState::Link(u) => Ok(Some(u)),
            alldebrid::DelayedState::Failed => Err(DebridError::new(Service::AllDebrid, DebridCode::Failed, None, None)),
        }
    }

    /// Take the copy off the account. A copy that is already gone counts as removed.
    pub async fn remove(&self, svc: Service, key: &Token, copy_id: &str) -> Result<(), DebridError> {
        let num = || copy_id.parse::<i64>().map_err(|_| DebridError::new(svc, DebridCode::Gone, None, None));
        let r = match svc {
            Service::TorBox => {
                let n = num()?;
                self.call(&torbox::delete_torrent(key.expose(), n)).await.and_then(|r| torbox::parse_ok(&r))
            }
            Service::AllDebrid => {
                let n = num()?;
                self.call(&alldebrid::delete_magnet(key.expose(), n)).await.and_then(|r| alldebrid::parse_ok(&r))
            }
            Service::RealDebrid => self.rd(key, |b| realdebrid::delete(b, copy_id), realdebrid::parse_ok).await,
            Service::Offcloud => self.call(&offcloud::remove(key.expose(), copy_id)).await.and_then(|r| offcloud::parse_ok(&r)),
        };
        match r {
            Err(e) if e.code == DebridCode::Gone => Ok(()),
            other => other,
        }
    }
}

#[cfg(test)]
pub mod fake {
    //! A transport that answers from a script of JSON fixtures, in order of the endpoint label.
    use super::*;
    use std::collections::VecDeque;

    #[derive(Default)]
    pub struct Fake {
        pub script: Mutex<HashMap<&'static str, VecDeque<Result<HttpReply, DebridError>>>>,
        pub log: Mutex<Vec<&'static str>>,
    }

    impl Fake {
        pub fn on(&self, endpoint: &'static str, body: &str) {
            self.script.lock().entry(endpoint).or_default().push_back(Ok(HttpReply { status: 200, retry_after: None, body: body.to_string() }));
        }
        pub fn fail(&self, endpoint: &'static str, e: DebridError) {
            self.script.lock().entry(endpoint).or_default().push_back(Err(e));
        }
        pub fn count(&self, endpoint: &str) -> usize {
            self.log.lock().iter().filter(|e| **e == endpoint).count()
        }
    }

    impl Transport for Fake {
        fn send<'a>(&'a self, spec: &'a RequestSpec) -> BoxFut<'a, Result<HttpReply, DebridError>> {
            self.log.lock().push(spec.endpoint);
            let next = self.script.lock().get_mut(spec.endpoint).and_then(|q| q.pop_front());
            Box::pin(async move {
                next.unwrap_or_else(|| Err(DebridError::unreachable(spec.service)))
            })
        }
    }
}
