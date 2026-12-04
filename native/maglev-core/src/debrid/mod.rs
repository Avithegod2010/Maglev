//! Debrid services (TorBox, AllDebrid, Real-Debrid, Offcloud): the clients that talk to them.
//!
//! This part holds only what is needed to talk to a service safely: request building and answer parsing as pure
//! functions (`torbox`, `alldebrid`, `realdebrid`, `offcloud`), the shared HTTP layer with its rate limits and redaction (`http`), the error
//! vocabulary (`errors`) and the in-memory token registry (`tokens`). The job state machine, its store and the
//! poller build on these in a later part. The design is `handbook/designs/debrid.md`; the model is `specs/debrid/`.
//!
//! A token never appears in a log line, an error message, a `Debug` print, a snapshot or a file: see `http::RequestSpec`
//! and `tokens`.

pub mod alldebrid;
pub mod client;
pub mod errors;
pub mod host;
pub mod http;
pub mod jobs;
pub mod machine;
pub mod offcloud;
pub mod realdebrid;
pub mod signin;
pub mod store;
pub mod time;
pub mod tokens;
pub mod torbox;

use serde::{Deserialize, Serialize};

/// The services Maglev can use. Wire names are lower case (`"torbox"`, `"alldebrid"`, `"realdebrid"`, `"offcloud"`).
/// Only TorBox has been tried on a real account; the app labels the other three Experimental.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Service {
    TorBox,
    AllDebrid,
    RealDebrid,
    Offcloud,
}

impl Service {
    /// Every service, in the order the app lists them.
    pub const ALL: [Service; 4] = [Service::TorBox, Service::AllDebrid, Service::RealDebrid, Service::Offcloud];

    pub fn as_str(&self) -> &'static str {
        match self {
            Service::TorBox => "torbox",
            Service::AllDebrid => "alldebrid",
            Service::RealDebrid => "realdebrid",
            Service::Offcloud => "offcloud",
        }
    }

    /// The name people see in messages.
    pub fn display(&self) -> &'static str {
        match self {
            Service::TorBox => "TorBox",
            Service::AllDebrid => "AllDebrid",
            Service::RealDebrid => "Real-Debrid",
            Service::Offcloud => "Offcloud",
        }
    }

    pub fn parse(s: &str) -> Option<Service> {
        Service::ALL.into_iter().find(|v| v.as_str() == s)
    }
}

/// Whether the service has a torrent ready.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Cached {
    Yes,
    No,
    /// The service can't say without adding (AllDebrid, Real-Debrid, Offcloud), or the answer was not understood.
    Unknown,
}

/// One file of a torrent on a service. `id` is the service's own file id (TorBox), the link to unlock (AllDebrid,
/// Real-Debrid) or the direct link itself (Offcloud).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ServiceFile {
    pub id: String,
    pub path: String,
    pub size: u64,
}

/// What an account call tells the app. Never holds the key.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AccountInfo {
    /// The service's user id or name, used to notice a different account later.
    pub account_id: String,
    pub name: String,
    pub plan: Plan,
    /// Seconds since the Unix epoch, when the service says it. `None` when unknown or free.
    pub premium_until: Option<i64>,
    pub is_trial: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Plan {
    Free,
    Paid,
    Unknown,
}
