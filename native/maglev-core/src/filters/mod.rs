//! The browser's ad blocker: Brave's adblock-rust, network and cosmetic rules.
//!
//! Kotlin (`FilterStore`) owns the lists, the generations on disk, the epoch and the swap lock. This module
//! compiles list texts into an engine, writes and reads the engine file, runs the canaries, and holds the
//! engine pages read. That engine sits behind one `ArcSwapOption`: a swap is one pointer store, a check in
//! flight finishes on the engine it started with, and the next check sees the new engine whole.
//!
//! Network and cosmetic rules are parsed (`RuleTypes::All`), so the engine can answer `cosmetic` (the CSS selectors,
//! procedural filters and `$generichide` state for one address) and `hidden_selectors` (the generic selectors for
//! the classes and ids a page has). Scriptlet rules are parsed too, but no resources are loaded yet, so the engine
//! returns no script. A `$redirect` or `$redirect-rule` match is a plain block: no redirect resources are loaded,
//! so the engine blocks the request and has no body to put in its place.
//!
//! Pure apart from file I/O: no JVM, so it is unit tested on any host. The JNI exports are in `jni.rs`.

pub mod canary;
pub mod preprocess;

#[cfg(feature = "jni-bridge")]
pub mod jni;

use std::collections::HashSet;
use std::fs;
use std::io::Write;
use std::sync::{Arc, LazyLock};
use std::time::Instant;

use adblock::lists::{
    parse_filter, FilterFormat, FilterParseError, FilterSet, ParseOptions, RuleTypes,
};
use adblock::request::Request;
use adblock::Engine;
use arc_swap::ArcSwapOption;
use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use serde_json::json;

/// The adblock crate version pinned in Cargo.toml. Written into every engine file: adblock-rust promises no
/// file format across versions, so a file from another version is never loaded, only compiled again.
pub const ADBLOCK_VERSION: &str = "0.13.6";

/// The first bytes of Maglev's engine file, before the version line and adblock-rust's own bytes.
/// Version 2: the engine holds cosmetic rules. A version 1 file (network rules only) is refused and the engine
/// is compiled again from the stored texts.
const MAGIC: &[u8; 8] = b"MGLVFLT2";

/// WebView calls `shouldInterceptRequest` on several threads at once, so the engine must be shareable.
/// adblock's `single-thread` feature would make it neither `Send` nor `Sync`; this fails the build if a
/// change of features ever brings it back.
#[allow(dead_code)]
fn assert_engine_is_shareable() {
    fn shareable<T: Send + Sync>() {}
    shareable::<Engine>();
}

/// A filter failure, with one of the codes on `handbook/engine-boundary.md`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FilterError {
    pub code: &'static str,
    pub message: String,
}

impl FilterError {
    fn new(code: &'static str, message: impl Into<String>) -> Self {
        Self {
            code,
            message: message.into(),
        }
    }

    pub fn to_json(&self) -> String {
        json!({ "ok": false, "code": self.code, "message": self.message }).to_string()
    }
}

/// One list to compile: Kotlin's id for it, where its text is, and how to read it.
#[derive(Debug, Clone, Deserialize)]
pub struct ListSpec {
    pub id: String,
    pub path: String,
    #[serde(default)]
    pub format: String,
}

fn format_of(name: &str) -> FilterFormat {
    if name.eq_ignore_ascii_case("hosts") {
        FilterFormat::Hosts
    } else {
        FilterFormat::Standard
    }
}

fn parse_options(format: FilterFormat) -> ParseOptions {
    // Permissions stay at the default (none): no list is trusted with a privileged scriptlet before phase 3.
    ParseOptions {
        format,
        rule_types: RuleTypes::All,
        ..ParseOptions::default()
    }
}

fn read_text(path: &str) -> Result<String, FilterError> {
    let bytes = fs::read(path).map_err(|_| {
        FilterError::new(
            "FILTERS_UNREADABLE",
            "A filter list on the phone couldn't be read.",
        )
    })?;
    // A list with a stray invalid byte is still a list: replace it rather than refuse the whole text.
    Ok(String::from_utf8_lossy(&bytes).into_owned())
}

/// Builds an engine from list texts that are already in memory: `(id, text, format)`.
pub fn compile_texts(lists: &[(&str, &str, &str)]) -> Engine {
    let mut set = FilterSet::new(false);
    for (_, text, format) in lists {
        let f = format_of(format);
        set.add_filter_list(preprocess::preprocess(text), parse_options(f));
    }
    Engine::new_with_filter_set(set)
}

/// Maglev's engine file: magic, the adblock version line, then adblock-rust's own bytes (which carry their
/// own format version and checksum).
pub fn encode(engine: &Engine) -> Vec<u8> {
    let body = engine.serialize();
    let mut out = Vec::with_capacity(MAGIC.len() + 16 + body.len());
    out.extend_from_slice(MAGIC);
    out.extend_from_slice(ADBLOCK_VERSION.as_bytes());
    out.push(b'\n');
    out.extend_from_slice(&body);
    out
}

/// Reads an engine file back. Refuses another file, another adblock version, or a damaged body.
pub fn decode(bytes: &[u8]) -> Result<Engine, FilterError> {
    let format = || {
        FilterError::new(
            "FILTERS_FORMAT",
            "The saved filter engine is from another version or damaged.",
        )
    };
    let rest = bytes.strip_prefix(MAGIC.as_slice()).ok_or_else(format)?;
    let nl = rest.iter().position(|&b| b == b'\n').ok_or_else(format)?;
    if &rest[..nl] != ADBLOCK_VERSION.as_bytes() {
        return Err(format());
    }
    let mut engine = Engine::default();
    engine.deserialize(&rest[nl + 1..]).map_err(|_| format())?;
    Ok(engine)
}

/// Writes `bytes` to `path` through a temp file in the same folder, synced, then renamed over it.
fn write_atomic(path: &str, bytes: &[u8]) -> Result<(), FilterError> {
    let err = || {
        FilterError::new(
            "FILTERS_WRITE",
            "The filter engine couldn't be saved. The phone may be out of space.",
        )
    };
    let tmp = format!("{path}.tmp");
    let res = (|| -> std::io::Result<()> {
        let mut f = fs::File::create(&tmp)?;
        f.write_all(bytes)?;
        f.sync_all()?;
        fs::rename(&tmp, path)
    })();
    if res.is_err() {
        let _ = fs::remove_file(&tmp);
        return Err(err());
    }
    Ok(())
}

/// What a compile reports back.
#[derive(Debug, Serialize)]
pub struct Compiled {
    pub epoch: i64,
    pub bytes: usize,
    pub ms: u64,
}

/// The engine pages read. `None` until the first engine goes live.
static ACTIVE: LazyLock<ArcSwapOption<Engine>> = LazyLock::new(ArcSwapOption::empty);

/// The engines compiles built and verified, one per epoch of their job. Each waits here until Kotlin swaps it in
/// (`load` with the same epoch) or drops it because the job was given up. A given-up compile that ends late can't
/// replace the engine of the job that is live now: they have different epochs.
static PENDING: Mutex<Vec<(i64, Arc<Engine>)>> = Mutex::new(Vec::new());

/// Compiles the lists into `out_path`, then proves the file: read back, deserialized, canaries run on the
/// engine that came from the file. Only then is it kept for `load`. Nothing here touches the engine in use.
pub fn compile_to_file(
    epoch: i64,
    specs: &[ListSpec],
    out_path: &str,
) -> Result<Compiled, FilterError> {
    let started = Instant::now();
    let mut texts = Vec::with_capacity(specs.len());
    for s in specs {
        texts.push(read_text(&s.path)?);
    }
    let built = {
        let lists: Vec<(&str, &str, &str)> = specs
            .iter()
            .zip(texts.iter())
            .map(|(s, t)| (s.id.as_str(), t.as_str(), s.format.as_str()))
            .collect();
        compile_texts(&lists)
    };
    // The texts can be large; free them before the engine is written and read back.
    drop(texts);
    let bytes = encode(&built);
    drop(built);
    write_atomic(out_path, &bytes)?;
    drop(bytes);
    let written = fs::read(out_path).map_err(|_| {
        FilterError::new("FILTERS_WRITE", "The filter engine couldn't be read back.")
    })?;
    let engine = decode(&written)?;
    let ids: Vec<&str> = specs.iter().map(|s| s.id.as_str()).collect();
    canary::run(&engine, &ids).map_err(|m| FilterError::new("FILTERS_CANARY", m))?;
    {
        let mut p = PENDING.lock();
        p.retain(|(e, _)| *e != epoch);
        p.push((epoch, Arc::new(engine)));
    }
    Ok(Compiled {
        epoch,
        bytes: written.len(),
        ms: started.elapsed().as_millis() as u64,
    })
}

/// Puts an engine in use: the one the compile of `epoch` kept, or else the file at `path`. One pointer swap.
pub fn load(path: &str, epoch: i64) -> Result<usize, FilterError> {
    let kept = {
        let mut p = PENDING.lock();
        match p.iter().position(|(e, _)| *e == epoch && epoch >= 0) {
            Some(i) => Some(p.remove(i).1),
            None => None,
        }
    };
    let size = fs::metadata(path).map(|m| m.len() as usize).unwrap_or(0);
    let engine = match kept {
        Some(e) => e,
        None => {
            let bytes = fs::read(path).map_err(|_| {
                FilterError::new("FILTERS_FORMAT", "The saved filter engine is missing.")
            })?;
            Arc::new(decode(&bytes)?)
        }
    };
    ACTIVE.store(Some(engine));
    Ok(size)
}

/// Frees the engine a given-up job kept, if it is still waiting.
pub fn drop_pending(epoch: i64) {
    PENDING.lock().retain(|(e, _)| *e != epoch);
}

/// `nativeFiltersCheck`'s answers.
pub const BLOCK: i32 = 1;
pub const ALLOW: i32 = 0;
pub const NO_ENGINE: i32 = -1;
pub const UNREADABLE: i32 = -2;

/// One request against an engine. `should_block` already folds in exceptions, `$important` and
/// `$badfilter`; a `$redirect` match without a resource is a block.
pub fn check_with(engine: &Engine, url: &str, source: &str, kind: &str, method: &str) -> i32 {
    match Request::new(
        url,
        source,
        kind,
        if method.is_empty() { "GET" } else { method },
    ) {
        Ok(req) => {
            if engine.check_network_request(&req).should_block() {
                BLOCK
            } else {
                ALLOW
            }
        }
        Err(_) => UNREADABLE,
    }
}

/// One request against the engine in use.
pub fn check(url: &str, source: &str, kind: &str, method: &str) -> i32 {
    match ACTIVE.load_full() {
        Some(engine) => check_with(&engine, url, source, kind, method),
        None => NO_ENGINE,
    }
}

/// What a frame needs to hide things: the answer to `nativeFiltersCosmetic`.
#[derive(Debug, Default, Serialize, PartialEq, Eq)]
pub struct Cosmetic {
    /// False when no engine is in use yet. The caller must not remember such an answer.
    pub ready: bool,
    /// CSS selectors to hide with `display:none!important`.
    pub hide: Vec<String>,
    /// JSON strings, each `{"selector":[{"type","arg"}],"action":{"type","arg"}?}`, for the procedural runner.
    pub procedural: Vec<String>,
    /// Class and id selectors the generic hider must hand back to `hidden_selectors`.
    pub exceptions: Vec<String>,
    /// A `$generichide` exception matches: the page asks for no generic selectors.
    pub generichide: bool,
}

fn sorted(set: HashSet<String>) -> Vec<String> {
    let mut v: Vec<String> = set.into_iter().collect();
    v.sort();
    v
}

/// The cosmetic resources of one address against an engine. Scriptlets (`injected_script`) are left out until the
/// resources that make them work are shipped.
pub fn cosmetic_with(engine: &Engine, url: &str) -> Cosmetic {
    let r = engine.url_cosmetic_resources(url);
    Cosmetic {
        ready: true,
        hide: sorted(r.hide_selectors),
        procedural: sorted(r.procedural_actions),
        exceptions: sorted(r.exceptions),
        generichide: r.generichide,
    }
}

/// The cosmetic resources of one address against the engine in use.
pub fn cosmetic(url: &str) -> Cosmetic {
    match ACTIVE.load_full() {
        Some(engine) => cosmetic_with(&engine, url),
        None => Cosmetic::default(),
    }
}

/// The generic selectors for the classes and ids a page has, minus the page's exceptions.
pub fn hidden_selectors_with(
    engine: &Engine,
    classes: &[String],
    ids: &[String],
    exceptions: &[String],
) -> Vec<String> {
    let ex: HashSet<String> = exceptions.iter().cloned().collect();
    engine.hidden_class_id_selectors(classes, ids, &ex)
}

/// Same, against the engine in use. No engine: nothing to hide.
pub fn hidden_selectors(classes: &[String], ids: &[String], exceptions: &[String]) -> Vec<String> {
    match ACTIVE.load_full() {
        Some(engine) => hidden_selectors_with(&engine, classes, ids, exceptions),
        None => Vec::new(),
    }
}

/// The counts the update checks need for one list text.
#[derive(Debug, Default, Serialize, PartialEq, Eq)]
pub struct Inspect {
    /// Lines adblock-rust reads as a rule of any kind (network or cosmetic).
    pub rules: usize,
    /// Lines that look like rules but don't parse.
    pub bad_lines: usize,
    /// Rules in this text and not in the old one, and the other way round.
    pub added: usize,
    pub removed: usize,
}

fn rule_lines(text: &str, format: FilterFormat) -> (HashSet<&str>, usize) {
    let opts = ParseOptions {
        format,
        ..ParseOptions::default()
    };
    let mut rules = HashSet::new();
    let mut bad = 0;
    for line in text.lines() {
        let t = line.trim();
        if t.is_empty() {
            continue;
        }
        match parse_filter(t, false, opts) {
            Ok(_) => {
                rules.insert(t);
            }
            Err(FilterParseError::Network(_)) | Err(FilterParseError::Cosmetic(_)) => bad += 1,
            // Comments, headers and syntax adblock-rust deliberately leaves out (HTML filters).
            Err(_) => {}
        }
    }
    (rules, bad)
}

/// Counts one list text after `!#if`, and how its rules differ from `old`'s.
pub fn inspect_texts(text: &str, format: &str, old: Option<&str>) -> Inspect {
    let f = format_of(format);
    let now = preprocess::preprocess(text);
    let (rules, bad) = rule_lines(&now, f);
    let mut out = Inspect {
        rules: rules.len(),
        bad_lines: bad,
        ..Inspect::default()
    };
    if let Some(old) = old {
        let before_text = preprocess::preprocess(old);
        let (before, _) = rule_lines(&before_text, f);
        out.added = rules.iter().filter(|r| !before.contains(*r)).count();
        out.removed = before.iter().filter(|r| !rules.contains(*r)).count();
    }
    out
}

pub fn inspect(path: &str, format: &str, old_path: &str) -> Result<Inspect, FilterError> {
    let text = read_text(path)?;
    let old = if old_path.is_empty() {
        None
    } else {
        Some(read_text(old_path)?)
    };
    Ok(inspect_texts(&text, format, old.as_deref()))
}

#[cfg(test)]
mod tests;
