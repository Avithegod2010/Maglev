//! Panic capture: writes one small text file per panic into the app's private `crashes` folder, then hands the
//! panic to the hook that was there before.
//!
//! Kotlin keeps its own uncaught-exception records in the same folder and reads these files back for the debug
//! log, so nothing here leaves the phone unless the user shares a report. The folder is derived from `sessionDir`
//! (its sibling `crashes`), which `nativeInit` already receives, so no new JNI export is needed.
//!
//! Everything in the hook is best effort. A panic inside a panic hook aborts the process, so the whole body runs
//! under `catch_unwind` and every I/O error is ignored.

use std::fs;
use std::panic::{self, AssertUnwindSafe};
use std::path::{Path, PathBuf};
use std::sync::{Once, OnceLock};
use std::time::{SystemTime, UNIX_EPOCH};

/// Newest panic files kept. Older ones are deleted when a new one is written.
const KEEP_FILES: usize = 10;
/// A panic message is cut to this many characters (a message can embed a whole response body).
const MAX_MESSAGE_CHARS: usize = 4096;
const FILE_PREFIX: &str = "panic-";

static INSTALL: Once = Once::new();
static DIR: OnceLock<PathBuf> = OnceLock::new();

/// The crash folder for a session folder: `<filesDir>/session` gives `<filesDir>/crashes`.
pub fn crash_dir_for_session(session_dir: &str) -> Option<PathBuf> {
    Path::new(session_dir).parent().map(|p| p.join("crashes"))
}

/// Installs the panic hook once per process. Later calls are ignored.
pub fn install(dir: PathBuf) {
    INSTALL.call_once(|| {
        let _ = DIR.set(dir);
        let previous = panic::take_hook();
        panic::set_hook(Box::new(move |info| {
            let _ = panic::catch_unwind(AssertUnwindSafe(|| {
                if let Some(dir) = DIR.get() {
                    let message = payload_text(info.payload());
                    let location = info.location().map(|l| format!("{}:{}:{}", l.file(), l.line(), l.column()));
                    let thread = std::thread::current().name().map(str::to_owned);
                    write_record(dir, now_ms(), thread.as_deref(), location.as_deref(), &message);
                }
            }));
            // The previous hook still runs, so the default message reaches logcat as before.
            previous(info);
        }));
    });
}

fn payload_text(payload: &(dyn std::any::Any + Send)) -> String {
    if let Some(s) = payload.downcast_ref::<&str>() {
        (*s).to_owned()
    } else if let Some(s) = payload.downcast_ref::<String>() {
        s.clone()
    } else {
        "(non-text panic payload)".to_owned()
    }
}

fn now_ms() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0)
}

/// `1970-01-01T00:00:00Z` style UTC time (civil-from-days, so no date crate is needed).
pub fn iso_utc(ms: u64) -> String {
    let secs = ms / 1000;
    let days = (secs / 86_400) as i64;
    let rem = secs % 86_400;
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = if m <= 2 { y + 1 } else { y };
    format!("{:04}-{:02}-{:02}T{:02}:{:02}:{:02}Z", y, m, d, rem / 3600, rem % 3600 / 60, rem % 60)
}

/// The text of one record. The message is redacted and cut; the location is a source position, not user data.
pub fn format_record(ms: u64, thread: Option<&str>, location: Option<&str>, message: &str) -> String {
    let mut msg = redact(message);
    if let Some((cut, _)) = msg.char_indices().nth(MAX_MESSAGE_CHARS) {
        msg.truncate(cut);
        msg.push_str("\n(cut)");
    }
    format!(
        "Maglev core panic\nTime: {}\nThread: {}\nLocation: {}\nMessage: {}\n",
        iso_utc(ms),
        thread.map(redact).unwrap_or_else(|| "(unnamed)".to_owned()),
        location.map(redact).unwrap_or_else(|| "(unknown)".to_owned()),
        msg,
    )
}

fn write_record(dir: &Path, ms: u64, thread: Option<&str>, location: Option<&str>, message: &str) {
    if fs::create_dir_all(dir).is_err() {
        return;
    }
    // A fixed-width millisecond stamp makes the names sort by time. The thread id keeps two panics in one
    // millisecond (two worker threads) from overwriting each other.
    let tid = format!("{:?}", std::thread::current().id());
    let tid: String = tid.chars().filter(char::is_ascii_digit).collect();
    let name = format!("{FILE_PREFIX}{ms:013}-{tid}.txt");
    let _ = fs::write(dir.join(name), format_record(ms, thread, location, message));
    prune(dir, KEEP_FILES);
}

/// Keeps the newest `keep` panic files.
fn prune(dir: &Path, keep: usize) {
    let Ok(rd) = fs::read_dir(dir) else { return };
    let mut names: Vec<String> = rd
        .filter_map(|e| e.ok())
        .filter_map(|e| e.file_name().into_string().ok())
        .filter(|n| n.starts_with(FILE_PREFIX))
        .collect();
    names.sort();
    let excess = names.len().saturating_sub(keep);
    for n in names.into_iter().take(excess) {
        let _ = fs::remove_file(dir.join(n));
    }
}

/// Removes what could identify the user from text before it is written: URL userinfo, paths and queries (a URL
/// keeps only its scheme and host), magnet links, storage paths, Cookie and Authorization values, bearer tokens
/// and API keys. It follows the Kotlin debug log rules but is stricter about URL paths, because a panic message
/// can carry anything.
pub fn redact(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for (i, line) in text.split('\n').enumerate() {
        if i > 0 {
            out.push('\n');
        }
        out.push_str(&redact_line(line));
    }
    out
}

const HEADER_NAMES: [&str; 4] = ["proxy-authorization", "authorization", "set-cookie", "cookie"];
const PATH_MARKERS: [&str; 6] = ["/storage/", "/sdcard", "/data/user/", "/data/data/", "/mnt/", "/proc/self/fd"];

fn redact_line(line: &str) -> String {
    let lower = line.to_ascii_lowercase();
    for name in HEADER_NAMES {
        if let Some(at) = lower.find(name) {
            let after = &lower[at + name.len()..];
            let trimmed = after.trim_start_matches(|c: char| c == '"' || c == ' ' || c == '\t');
            if trimmed.starts_with(':') || trimmed.starts_with('=') {
                let value_start = at + name.len() + (after.len() - trimmed.len()) + 1;
                return format!("{} [removed]", redact_tokens(&line[..value_start]));
            }
        }
    }
    redact_tokens(line)
}

fn redact_tokens(line: &str) -> String {
    let mut out = String::with_capacity(line.len());
    let mut token = String::new();
    let mut after_bearer = false;
    let mut flush = |token: &mut String, out: &mut String| {
        if token.is_empty() {
            return;
        }
        if after_bearer {
            out.push_str("[removed]");
            after_bearer = false;
        } else {
            out.push_str(&redact_token(token));
            after_bearer = token.eq_ignore_ascii_case("bearer");
        }
        token.clear();
    };
    for c in line.chars() {
        if c.is_whitespace() || matches!(c, '"' | '\'' | '<' | '>') {
            flush(&mut token, &mut out);
            out.push(c);
        } else {
            token.push(c);
        }
    }
    flush(&mut token, &mut out);
    out
}

fn redact_token(tok: &str) -> String {
    let lower = tok.to_ascii_lowercase();
    if let Some(at) = lower.find("magnet:?") {
        return format!("{}magnet:?…", &tok[..at]);
    }
    if let Some(at) = tok.find("://") {
        let rest = &tok[at + 3..];
        let authority_end = rest.find(['/', '?', '#']).unwrap_or(rest.len());
        let authority = &rest[..authority_end];
        let host = authority.rsplit('@').next().unwrap_or(authority);
        // Whatever precedes `://` (a scheme, or a prefix such as `url=`) stays.
        let mut out = format!("{}://{}", &tok[..at], host);
        if authority_end < rest.len() {
            out.push_str("/…");
        }
        return out;
    }
    for marker in PATH_MARKERS {
        if let Some(at) = tok.find(marker) {
            return format!("{}<path>", &tok[..at]);
        }
    }
    if let Some(rest) = tok.strip_prefix("sk-") {
        if rest.len() >= 16 && rest.chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-') {
            return "[removed]".to_owned();
        }
    }
    tok.to_owned()
}
