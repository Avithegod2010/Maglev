# Torrent encryption

Issue: #551. Not built yet. This page is the design the code will follow. Where it says "must", a pull request that breaks it will not be merged.

Line numbers point at `origin/dev` as of this page (librqbit 9.1.0 vendored at `native/maglev-core/vendor/librqbit`, written `vendor/` below). Boost (#538, branch `feat/boost-torrents`, hunks M1–M8) is not on dev yet; where the two meet it is said below.

## Contents

1. [The problem](#the-problem)
2. [What users get](#what-users-get)
3. [The setting and its wording](#the-setting-and-its-wording)
4. [The protocol in one page](#the-protocol-in-one-page)
5. [Port or write: the decision](#port-or-write-the-decision)
6. [Where the code goes](#where-the-code-goes)
7. [Outgoing connections](#outgoing-connections)
8. [Incoming connections](#incoming-connections)
9. [Policy, retries and timeouts](#policy-retries-and-timeouts)
10. [Diagnostics](#diagnostics)
11. [The torrent page](#the-torrent-page)
12. [Boost, the user proxy, private torrents and the block list](#boost-the-user-proxy-private-torrents-and-the-block-list)
13. [Security: what this does and does not do](#security-what-this-does-and-does-not-do)
14. [Cost on a phone](#cost-on-a-phone)
15. [Is a model worth it](#is-a-model-worth-it)
16. [Tests](#tests)
17. [Ways it breaks](#ways-it-breaks)
18. [Build units](#build-units)
19. [Phone checks](#phone-checks)
20. [Owner answers](#owner-answers-2026-12-05)
21. [Sources](#sources)

## The problem

Maglev stores an Encryption setting (`prefer`, `require`, `disable`; default `prefer`) but librqbit 9.1 cannot encrypt. `native/maglev-core/src/config.rs:51` says so: "Stored only." Every connection Maglev makes is a plain BitTorrent handshake.

Two things go wrong:

- Peers that only accept encrypted connections (qBittorrent users who chose "Require encryption"; many Xunlei and BitComet peers) close the socket after our plain handshake. Maglev's own counters already see this: `vendor/src/maglev_diag.rs:28-33` sorts these failures into `HandshakeGarbage` and `HandshakeDisconnect`, and `native/maglev-core/src/peer_diag.rs:65` names "peers that want encryption" as the likely cause.
- Some internet providers spot the plain handshake (it starts with the fixed bytes `\x13BitTorrent protocol`) and slow or reset the connection.

Incoming encrypted connections fail too: `vendor/src/session.rs:991` reads a plain handshake, and an encrypted peer's first bytes are a random-looking key, so the read fails (counted as `garbage` in the incoming diag, `maglev_diag.rs:226-233`) and the peer is dropped.

## What users get

- More peers on torrents where some peers insist on encryption, so downloads that sat at "connecting" start.
- Connections that a provider's filter cannot recognise by their first bytes.
- The existing setting finally does what it says. The default stays "When possible": encrypted first, plain if the peer cannot do it. Nobody loses peers by updating.

What it does not do: hide what you download, from whom, or your IP address. See [Security](#security-what-this-does-and-does-not-do).

## The setting and its wording

The setting already exists in the stored config (`modules/maglev-engine/src/MaglevSettings.types.ts:26,67,263`, mapped in `toNativeConfig.ts:9,48`) but has no row on screen. It gets one in Settings › Network › Advanced (`app/settings/network-advanced.tsx`), next to the proxy, because that page already has the "Restart the downloader to apply these changes" banner. The engine reads the setting when the session is built, so `config.rs` `restart_required` (`:357-365`) gains `|| self.encryption != new.encryption`.

The app never says "MSE", "PE", "RC4" or "Diffie-Hellman". New copy goes in `constants/copy.ts` under `networkAdvancedCopy`. Each choice carries its own honest line; there is no shared claim shown under "Off".

| Key | Text |
|---|---|
| `encryptionTitle` | Encrypt peer connections |
| `encryptionPrefer` | When possible |
| `encryptionPreferDetail` | Encrypts when the other side can, so your provider can't spot torrent traffic as easily. Falls back to a normal connection when it can't, and those can be spotted. |
| `encryptionRequire` | Always |
| `encryptionRequireDetail` | Only talks to peers that encrypt. Harder for your provider to spot, but you may find fewer peers. |
| `encryptionOff` | Off |
| `encryptionOffDetail` | Never encrypts. Peers that insist on it won't connect. |
| `encryptionNote` | Encryption doesn't hide what you download or your address from other peers. Use a VPN for that. |

The row's subtitle shows the chosen option ("When possible"). The note is shown under the three choices whatever is picked, because it is true for all three. `utils/settingsIndex.ts` gets an entry for the row with the words: encryption, encrypt, obfuscate, scramble, provider, ISP, throttle, require, peers. No text in the app may call this "secure", "private" or "anonymous".

## The protocol in one page

Message Stream Encryption, as specified on the Vuze wiki and implemented by libtorrent (and so qBittorrent) and Transmission:

1. A → B: `Ya` (96 bytes, `2^Xa mod P`, P the 768-bit prime from the spec, G = 2), then PadA (0–512 random bytes).
2. B → A: `Yb`, PadB.
3. A → B: `HASH('req1', S)`, `HASH('req2', SKEY) xor HASH('req3', S)`, then RC4-encrypted: `VC` (8 zero bytes), `crypto_provide` (4 bytes), `len(PadC)`, PadC, `len(IA)`, and IA (our 68-byte BitTorrent handshake).
4. B → A: RC4-encrypted `VC`, `crypto_select`, `len(PadD)`, PadD, then the stream.

`HASH` is SHA-1. `S` is the shared secret, `SKEY` the torrent's info hash. A sends with `HASH('keyA', S, SKEY)`, B with `HASH('keyB', S, SKEY)`; both drop the first 1024 bytes of each RC4 keystream. `crypto_provide`/`crypto_select` bits: `0x01` plain (only the handshake above is scrambled, the rest of the stream is plain: "header only"), `0x02` RC4 for the whole stream.

What Maglev does with the options:

- **Outgoing, we provide `0x02` only** (full stream). qBittorrent does the same in every mode: it sets libtorrent's `allowed_enc_level = pe_rc4` and `prefer_rc4 = true` unconditionally (`sessionimpl.cpp:2012-2013`, checked). Header-only would leave the rest of the stream recognisable, which defeats the setting.
- **Incoming, we select `0x02`** when offered. A peer that offers only `0x01` is refused (libtorrent with `allowed_enc_level = pe_plaintext`, a default nowhere). In "When possible" that peer still reaches us with a plain handshake on its next try.
- **Remote keys `< 2` or `>= P-1` are refused** (libtorrent `pe_crypto.cpp:115-121`).
- **Search limits:** `HASH('req1', S)` (incoming) and the encrypted VC (outgoing) are searched for within 512 bytes of pad plus the pattern, as libtorrent does (`bt_peer_connection.cpp:2940,3096`). Stricter than the spec's 628/616 bytes, and it interoperates because nobody sends more than 512 bytes of pad.
- **Private key:** 160 random bits per connection (spec: at least 128, 160 recommended).

## Port or write: the decision

**Port upstream PR [ikatson/rqbit#633](https://github.com/ikatson/rqbit/pull/633)** ("feat(mse): Message Stream Encryption (MSE) support", head `9b7877cb`, Apache-2.0, open; the maintainer requested changes on 2026-08-19, the author reworked it on 2026-09-18, no review since). It closes upstream issue #617. No released librqbit has MSE (latest is 9.1.0, 2026-10-29).

Why port, not write:

- It is written against this engine's types (`BoxAsyncReadVectored`, `ReadBuf`, `Handshake`, `StreamConnector`), so the handshake and cipher code fits with few edits.
- It already has the parts that are easy to get wrong: the 768-bit DH on `crypto-bigint`, the degenerate-key check, the pad search, the 1024-byte drop, the plaintext sniff on outgoing, lazy info-hash lookup on incoming, a buffering RC4 writer with partial-write tests, and DH vectors checked against an external big-integer implementation (`matches_external_bigint_vectors`).
- The six other Rust MSE implementations found (Risuko, rustorrent, apitorrent, nerTorrent, bitrev, balerion: MIT or Apache-2.0) are young, unreviewed and written against other engines. They are a second opinion when a test disagrees, not a base.

What we take and what we change:

| From #633 | Kept | Changed |
|---|---|---|
| `mse/dh768.rs` (166 lines) | yes | on incoming, the two modexps run in a `tokio::task::spawn_blocking` job that the check awaits, see [Incoming](#incoming-connections) |
| `mse/stream.rs` (270) | the RC4 reader | **the writer's retry path**: #633's `poll_write`, when ciphertext is pending, flushes it and returns `Ok(data.len())` for whatever buffer the caller passed this time. If the caller dropped a pending write and wrote different bytes, those bytes are reported written and never sent. Ours never reports bytes it did not encrypt from that call's buffer (see test 5) |
| `mse/mod.rs` (484) | `outgoing`, `incoming`, key derivation, sniff | byte-at-a-time `read_exact` in the pad and VC scans becomes a buffered scan (one read fills up to 628 bytes); `MseMode` becomes our `Policy` |
| `mse/tests.rs` (413) | all | plus the wire vectors, transcript and tests listed under [Tests](#tests); those are new work, #633 has DH vectors only |
| `stream_connect.rs` (+295: `connect_with_handshake`, `accept_with_handshake`, redial) | the logic | **moved into `mse/policy.rs`**; `stream_connect.rs` gets small fields only |
| Mode threaded through `SessionOptions`, `ManagedTorrentOptions`, `PeerConnectionOptions`, both `task_manage_*_peer` | no | the policy rides on the `StreamConnector` every peer connection already holds, so `task_manage_outgoing_peer` (which Boost rewrites) is not touched |
| Redial on every failure, no memory | no | per-address memory, see [Policy](#policy-retries-and-timeouts) |
| `rqbit` CLI flag, `simulate_traffic` example | dropped | — |

If upstream later merges #633 or a rework, and Maglev moves to that release, our `mse/` folder is deleted and the hooks re-pointed. That is why the hooks stay small.

## Where the code goes

`engine.rs` (5,588 lines) and `http_dl/driver.rs` (7,193) must not grow beyond the policy mapping. Everything new lives in a new module of the vendored crate.

```
native/maglev-core/vendor/librqbit/src/
  mse/mod.rs        handshake: outgoing(), incoming(), key derivation, buffered scans, sniff (ported, edited)
  mse/dh768.rs      the 768-bit key exchange on crypto-bigint                               (ported)
  mse/stream.rs     RC4 reader and writer around any stream                                  (ported, writer fixed)
  mse/policy.rs     Policy, MseContext (policy, address memory, incoming limiter, counters),
                    connect_outgoing() with the plain redial, accept_incoming()              (new; logic from #633's stream_connect.rs)
  mse/tests.rs      unit tests and vectors                                                   (ported + ours)
```

Hooks into existing files. Each is a `MAGLEV PATCH` block recorded in `MAGLEV_PATCH.md` under a new heading "Peer connection encryption (hunks E1-E11)", with patched line numbers, like the existing hunks:

| Hunk | File:line (dev) | Change |
|---|---|---|
| E1 | `src/lib.rs` | `pub mod mse;` |
| E2 | `Cargo.toml` (vendored) | `rc4 = "0.2"`, `crypto-bigint = "0.7"` |
| E3 | `src/error.rs` | `Error::EncryptionRefused` (we require it, the peer did not do it) and `Error::EncryptionBusy` (incoming shed, see below) |
| E4 | `src/stream_connect.rs:35-52` (`ConnectionOptions`, `Default`) | field `maglev_encryption: mse::Policy`, default `Disable`, so upstream behaviour is unchanged unless Maglev asks |
| E5 | `src/stream_connect.rs:61-68` (`StreamConnectorArgs`), `:130-164` (`StreamConnector`, `new`) | field `maglev_mse: Arc<mse::MseContext>`; `pub(crate) fn maglev_mse(&self) -> &Arc<MseContext>`. Both structs derive `Debug` (and `Args` `Default, Clone`), so `MseContext` implements `Debug` by hand (policy only) and `Default` (`Disable`) |
| E6 | `src/session.rs:775-784` (connector built) | passes `opts.connect.maglev_encryption` into `StreamConnectorArgs` |
| E7 | `src/peer_connection.rs:36-60` (trait `PeerConnectionHandler`) | default method `maglev_on_encrypted(&self, _encrypted: bool, _fell_back: bool) {}` |
| E8 | `src/peer_connection.rs:228-268` (`manage_peer_outgoing`, connect to handshake checks) | see [Outgoing](#outgoing-connections) |
| E9 | `src/peer_connection.rs:180-198` (`manage_peer_incoming`) | calls `maglev_on_encrypted(incoming.maglev_encrypted, false)` before `on_handshake` |
| E10 | `src/session.rs:578-585` (`CheckedIncomingConnection`), `:988-993` (`check_incoming_connection`) | field `maglev_encrypted: bool`; `read_buf.read_handshake(..)` becomes `mse::accept_incoming(..)`, see [Incoming](#incoming-connections) |
| E11 | `src/torrent_state/live/mod.rs` (`PeerHandler` impl near `:1265`) | `maglev_on_encrypted` bumps the torrent's diag counters `encrypted` and `plain_fallbacks`. No per-peer flag and no peer-stats field: the torrent page shows no count |

`src/maglev_diag.rs` is Maglev's own file (hunk 29); its changes are listed under [Diagnostics](#diagnostics) and recorded under hunk 29.

Dependencies: `rc4` 0.2 and `crypto-bigint` 0.7 (both MIT OR Apache-2.0, RustCrypto, compatible with GPL-3.0). SHA-1 goes through the crate's existing `sha1w` wrapper (`ring` under Maglev's `rust-tls` feature, `vendor/Cargo.toml:54-58`), not a new crate. `rand` is already a dependency.

Outside the vendored crate:

- `native/maglev-core/src/config.rs`: `impl From<Encryption> for librqbit::mse::Policy` next to the enum (`:32-36`); the comment at `:51` replaced; `restart_required` extended.
- `native/maglev-core/src/engine.rs:647-654`: one line in the `ConnectionOptions` literal, `maglev_encryption: cfg.encryption.into(),`. That literal names every field without `..Default`, so it will not compile without this line. Nothing else in `engine.rs`; the torrent page shows no encrypted count, see [Owner answers](#owner-answers-2026-12-05).
- App: `app/settings/network-advanced.tsx`, `constants/copy.ts`, `utils/settingsIndex.ts`.

### Collisions with Boost (M1–M8)

Checked against `git diff origin/dev...origin/feat/boost-torrents`:

| Boost hunk | Our hunk | Clash? | Rule |
|---|---|---|---|
| M2 `stream_connect.rs`: `ConnectionKind::Mobile`, `StreamConnector.maglev_mobile`, a second constructor `StreamConnector::maglev_mobile(proxy_url, ipv4_only)` | E4, E5 | **Textual and semantic.** Both add a field to the `StreamConnector` literal, and Boost's constructor builds a connector with no MSE context. | Whichever lands second: `maglev_mobile(..)` takes an `Arc<MseContext>` argument. M5 builds the mobile connector per peer in `maglev_mobile_slot`; it passes `state.shared.connector.maglev_mse().clone()`. A mobile connector with a default context would connect plain under "Always". |
| M3 `peers/stats/mod.rs`: `live_mobile`; `maglev_diag.rs`: `Mobile` counts as `connected_other` | diag | Textual (adjacent match arms, same `connected` match). | Keep both. |
| M4 `peer_connection.rs`: `maglev_upload_allowed` on the trait; unchoke and `ReadChunkRequest` in the writer | E7, E8 | Trait: adjacent default methods. Writer (`:342`, `:404`) is far from E8. Textual only. | Keep both. |
| M5 `live/mod.rs`: `task_manage_outgoing_peer(addr, slot, half_open: Option<_>)` | E11 | E11 touches `PeerHandler`, which M5/M6 also extend (`maglev_mobile`). Textual. Mobile peers have no half-open slot; E8's `on_connected` call already copes (`half_open.lock().take()` on `None` is a no-op). | Keep both fields. |
| M8 `listen.rs` TCP `accept`: refuse incoming on mobile data | E10 | No. M8 runs in `accept`, before `check_incoming_connection`, so a refused mobile connection never costs a key exchange. | — |
| M1, M6, M7 | — | No overlap. | — |

## Outgoing connections

E8 rewrites `peer_connection.rs:228-268`. The connect, the handshake exchange and the plain redial move into `mse::connect_outgoing`, but **every existing callback keeps its timing**:

```rust
let att = mse::connect_outgoing(&self.connector, self.addr, &handshake, Timeouts { connect, rw }, |kind, elapsed| {
    // runs right after each socket opens, before any handshake byte
    self.handler.on_connected(elapsed);        // frees the half-open slot, as today
    self.handler.maglev_on_connect_kind(kind); // counts `connected`, as today
}).await?;
```

Inside `connect_outgoing`:

1. Decide the first try from the policy and the memory (below).
2. `with_timeout("connecting", connect, connector.connect(addr))` exactly as today (`stream_connect.rs:212`: SOCKS if a proxy is set, else TCP with uTP joining after 1 s). The callback runs as soon as it returns. The 4 s connect timeout covers the connect only, so `maglev_diag::classify` still tells a connect timeout from a handshake one.
3. Plain try: write the 68-byte handshake, as today.
4. Encrypted try: `mse::outgoing(read, write, info_hash, &handshake)` under its own deadline `with_timeout("encryption", rw, ..)` (10 s, `peer_connection.rs:221`). It sends Ya + PadA, sniffs for 2 s for a peer that answers with a plain handshake, reads Yb, sends step 3 with our handshake as IA, finds the encrypted VC, checks `crypto_select == 0x02`, and returns the RC4-wrapped halves.
5. On an encrypted failure: in "Always", return `Error::EncryptionRefused`. In "When possible", redial **once**, plain, through the same connector (step 2 and 3 again; the callback runs again, so the second connect is counted and its time recorded).
6. Return `Attempt { kind, read, write, encrypted, fell_back, plain_from_memory }`.

Back in E8, the existing code reads the peer's handshake (`:252-253`) and checks it (`:260-266`). Then, still in E8:

- Handshake read and accepted: `handler.maglev_on_encrypted(att.encrypted, att.fell_back)`; if `att.fell_back`, `ctx.plain_worked(addr)`.
- Handshake read failed and `att.plain_from_memory`: `ctx.forget(addr)`, so the next try is encrypted again.

The half-open slot is freed when the first socket opens, as today. The redial's connect does not take a half-open slot: it is one extra connect at most per attempt, only to an address that already accepted a socket, so it cannot flood a NAT the way blind dials can. The peer permit is the task's own and covers both connects. A test asserts the half-open semaphore during the encrypted phase and the redial (test 10).

The returned streams: the RC4 reader implements `AsyncRead` and becomes a `BoxAsyncReadVectored` through the existing `into_vectored_compat` (`vectored_traits.rs:72`); the writer is a `BoxAsyncWrite`. Plain connections, first-try or redial, return the connector's streams unwrapped, so they keep the vectored read. Nothing after the handshake knows the stream is encrypted.

## Incoming connections

`check_incoming_connection` (`session.rs:960-1026`) keeps its order:

1. Block list and allow list (`:973-986`), unchanged. A blocked address never costs a key exchange.
2. `maglev_incoming.accepted(kind)` (`:990`), unchanged.
3. **New, E10:** `mse::accept_incoming(ctx, reader, writer, rwtimeout, info_hashes)` replaces `read_buf.read_handshake(..)` at `:991`, inside the same `rwtimeout`. It reads the first 20 bytes into a local array (not into `ReadBuf`: `read_handshake` resets the buffer at `read_buf.rs:61-62`, so anything put there first would be lost).
   - **Plain** (`\x13BitTorrent protocol`): under "Always" return `Error::EncryptionRefused`. Otherwise `read_exact` the other 48 bytes from the same reader, parse with `Handshake::deserialize`, and return the **unwrapped** reader with a fresh `ReadBuf::new()`. Plain incoming peers keep the vectored read path.
   - **Not plain, policy "Off"**: return `Error::DeserializeHandshake`, exactly what today's read gives, so the diag still counts it as `garbage`.
   - **Not plain, otherwise**: the 20 bytes are the start of Ya. First the limiter (below); if it says no, return `Error::EncryptionBusy` and close. Then read the rest of Ya, compute Yb and S in a spawned blocking job (below), send Yb + PadB, scan for `HASH('req1', S)` within 512 + 20 bytes, read the req2/req3 xor, xor it with `HASH('req3', S)`, and find the torrent whose `HASH('req2', info_hash)` matches. The hash list comes lazily from `self.db.read().torrents` (the same map `:1000-1006` searches), only when this step is reached. Then decrypt VC, `crypto_provide` (must contain `0x02`), PadC and IA. IA holds the peer's handshake and may be empty, partial, or longer than it (`len(IA)` up to 65,535): the responder sends its encryption reply, then takes the 68 handshake bytes from IA followed, if IA was short, by the encrypted stream, and parses them. Bytes in IA after the 68 are the start of the peer's messages: they are handed back ahead of the RC4 reader (with an empty `ReadBuf`), so nothing the peer sent is dropped.
4. The handshake's info hash must equal the one matched in step 3; otherwise refuse. A peer could otherwise unlock with one torrent's hash and ask for another.
5. `maglev_incoming.handshake_result(..)` (`:992-993`) stays where it is and sees the result of step 3; its mapping grows, see [Diagnostics](#diagnostics).
6. The rest (`:995-1026`: our own peer id, finding the torrent, `live_wait_initializing`) is unchanged.

**Incoming key exchanges are rationed.** Anyone can send 96 random bytes and make the phone do two 768-bit modexps before any torrent is known. `max_pending_incoming_handshake_checks` (256, `listen.rs:31`) limits how many checks are open at once, not how fast they come; a sender that closes at once frees its slot at once. And `task_listener` (`session.rs:1028-1070`) polls every check inline in one task, so a modexp run inline would stall `accept()` for everyone. So:

- `MseContext` holds a semaphore of **8** concurrent incoming key exchanges and a token bucket of **20 per second** (burst 20). With neither available, the connection is closed before any DH work and counted as `shed`.
- The modexps run in a separate `tokio::task::spawn_blocking` job that the check awaits, not inline. Not on the session's `BlockingSpawner`: that calls `block_in_place` or runs the closure directly (`spawn_utils.rs:33-35`), so it would still pause the one listener task. The limiter permit moves into the blocking job and is released there after both powers, so a check that times out while the job is queued or running does not free the slot early.
- Scans read into a buffer, never one byte per await.

uTP: the same code runs over a uTP stream. MSE sits above the transport in libtorrent and Transmission alike, and the uTP read half implements the read traits the wrapper needs (`vectored_traits.rs:62-70`).

## Policy, retries and timeouts

```rust
// mse/policy.rs
pub enum Policy { Prefer, Require, Disable }
```

From the setting: `prefer` → `Prefer`, `require` → `Require`, `disable` → `Disable`. Same meaning as qBittorrent's "Prefer / Require / Disable encryption" (libtorrent `pe_enabled` / `pe_forced` / `pe_disabled`; qBittorrent's default is Prefer) and Transmission's "preferred / required / tolerated" (default preferred).

| | Outgoing first try | On encrypted failure | Incoming plain | Incoming encrypted |
|---|---|---|---|---|
| Prefer (default) | encrypted, unless the memory says plain worked | one plain redial | accept | accept (rationed) |
| Require | encrypted, unless the memory says this address refused within 30 min: then fail at once with no socket | fail, `EncryptionRefused` | refuse | accept (rationed) |
| Disable | plain | — | accept | refuse (as today) |

**Encrypted first.** libtorrent (`pe_enabled`) and Transmission (`preferred`) both try encrypted first and fall back to plain. Plain first would lose every peer that requires encryption on the first contact, and those peers are the reason for this feature.

**The memory.** libtorrent keeps a `pe_support` flag per peer: encrypted first; on failure the next try is plain; on success it flips back (`bt_peer_connection.cpp:240-267`, `:2804-2813`). Maglev does the same, with the fallback inside one attempt and the result remembered:

- `MseContext` holds `SocketAddr → (Kind, Instant)`, kind `PlainWorked` or `Refused`. At most 4,096 entries; when full, the oldest goes. An entry older than 30 minutes is ignored and removed. One map per session, shared by every torrent and, after Boost, by mobile peers. Per address, whatever transport carried it.
- **Prefer** reads and writes only `PlainWorked`. It is added only when the encrypted try failed **and** the plain redial's handshake was accepted (E8). A peer that fails both ways is down, not plain, and is not remembered. A remembered address is tried plain first; if that try fails before its handshake, the entry is removed (E8) and the next try, after the normal backoff, is encrypted again. That covers a peer that switched to "Require".
- **Require** reads and writes only `Refused`. It is added only when the peer shows it cannot encrypt: it answered our key with a plain handshake, or hung up before sending its own key (what a plain-only peer does when our key arrives where it expected a handshake). An encrypting peer always answers our key before it knows which torrent we want, so a failure after its key (it no longer has this torrent, a VC not found, a bad `crypto_select`) and any timeout are not remembered: that try fails with `EncryptionRefused` and the torrent's normal retry handles the address, which stays open for the torrents it does serve. A busy encrypting peer that hangs up before its key looks like a plain one and waits out the 30 minutes. While an entry holds, `connect_outgoing` fails at once with `EncryptionRefused` and opens no socket. Why: librqbit retries every dead peer with backoff (`live/mod.rs:1492-1497`), and in a swarm of mostly plain peers each retry would cost a connect, a key exchange and a permit. With the entry, the retries cost nothing until the backoff runs out and the peer is dropped (`:1549`) or the entry expires and the peer is tried once more.
- If the memory is full of plain peers, the oldest are forgotten and pay one extra encrypted try next time. That is the whole cost.
- RAM only. A restart forgets it.

**Downgrade.** A box on the path that resets every encrypted try makes "When possible" fall back to plain, and the memory keeps that address plain for 30 minutes. That is inherent to any fallback (libtorrent and Transmission behave the same) and is why "Always" exists and why the "When possible" copy says the fallback can be spotted.

**Timeouts.**

| Phase | Limit | Source |
|---|---|---|
| Socket connect, each | `PEER_CONNECT_TIMEOUT` = 4 s (`engine.rs:581`) | unchanged |
| Plain-reply sniff after Ya | 2 s, inside the next line | #633 |
| Encrypted exchange (Ya to decrypted VC) | read/write timeout, 10 s, one deadline | new, `with_timeout("encryption", ..)` |
| Plain redial handshake reply | read/write timeout, 10 s | unchanged (`:253`) |

The sniff only catches peers that speak first. Most plain peers never get that far: they read our Ya, see that byte 0 is not `0x13`, and reset at once, which ends the encrypted try within one round trip. The slow case is a plain peer that accepts and then stays silent: connect (up to 4 s) + encryption deadline (10 s) + redial connect (up to 4 s) + reply (10 s) = at most 28 s for the first attempt, against 14 s today. After the redial works, the memory sends that address plain first. Libtorrent's handshake timeout is 10 s, Transmission's whole handshake 30 s.

**What counts as an encrypted failure** (redial in Prefer, `EncryptionRefused` in Require): the sniff saw a plain handshake; the peer closed or reset before Yb; no Yb or no VC before the deadline; VC not found within 512 + 8 bytes; `crypto_select` is not `0x02`; a degenerate Yb. Of these, only the plain answer and a close before Yb are remembered as `Refused` (see the memory above). Not an encrypted failure: the socket connect itself failing. That is reachability: no redial, and `maglev_diag` sorts it as today.

## Diagnostics

All in `src/maglev_diag.rs` (Maglev's hunk 29) and `native/maglev-core/src/peer_diag.rs`:

- `Outcome::EncryptionRefused`. `FamilyAtomic.outcomes` grows from `[AtomicU64; 9]` (`:105`) to 10; `outcome_index`, the `FamilyDiag` snapshot field, and the failure sum in `peer_diag.rs` (`failed`, near `:60`) gain it. `classify` (`:73-96`) maps `Error::EncryptionRefused` to it before the catch-all.
- `connected` is counted by the callback right after each socket opens (see [Outgoing](#outgoing-connections)), so a socket that opens and is then refused under "Always" is counted as connected, then `EncryptionRefused`. The hint arithmetic (`sockets` vs `ended`) stays consistent. Boost's `Mobile` arm in the same match is kept.
- Per-torrent counters `encrypted` and `plain_fallbacks`, bumped by `PeerHandler::maglev_on_encrypted` (E11), which is per torrent. The session-level `MseContext` only keeps session counters (`shed`).
- `IncomingDiag` (`:226-262`) gains `encrypted`, `plain_refused` and `shed`. `handshake_result` keeps its signature (`&Result<(), &Error>`): `accept_incoming` returns `crate::Error`, and the match grows arms for `EncryptionRefused` → `plain_refused` and `EncryptionBusy` → `shed`. Plain and encrypted successes both arrive there as `Ok(())`, so `encrypted` is not bumped by `handshake_result`: the caller in `check_incoming_connection` reads the encrypted flag that `accept_incoming` returns and, on success, calls a separate `maglev_incoming.encrypted()`.
- `peer_diag::hint`: `handshake_fails` keeps "peers may want encryption" only under "Off". A new hint `encryption_refused` when most failures are `EncryptionRefused` (only possible under "Always").

## The torrent page

No encrypted count on the torrent page, and nothing added to `engine.rs` for one (owner answer 1). The only thing the page gains is the one-line hint from answer 2 when `encryption_refused` fires, through the existing diag hint path. The per-torrent `encrypted` and `plain_fallbacks` counters stay in the diag, where the tests and phone checks read them.

## Boost, the user proxy, private torrents and the block list

**Boost's mobile peers (after #538 lands).** A mobile peer is a SOCKS5 connection to Boost's relay on 127.0.0.1, then to the peer (M1, M2). MSE runs end to end inside that tunnel: the relay and the mobile network see Ya, padding and RC4 bytes, never the plain handshake.

- The mobile connector uses the session's `MseContext` (M2 row above). Boost's test file `native/maglev-core/src/boost_torrent.rs` gets a case: under "Always" a mobile peer reaches an encrypting seeder, and the relay never forwards `BitTorrent protocol`.
- Data cost: an encrypted handshake adds at most about 1.2 KB each way (96-byte key, up to 512 bytes of pad twice, small fields). A fallback adds one connect. Both pass through the relay, so Boost's byte counting already includes them.
- Mobile peers stay download only (M4, M6). Encryption changes nothing there.
- Incoming over mobile data is refused in `accept` (M8) before any key exchange.

**The user's proxy.** With a SOCKS5 proxy set, every outgoing peer goes through it (`stream_connect.rs:230-240`). MSE runs inside the proxy tunnel. The plain redial uses the same connector, so it goes through the proxy too. Nothing leaves outside the proxy because of this feature.

**Private torrents.** No change. qBittorrent and Transmission apply their encryption setting to private torrents too. The incoming hash search includes private torrents because they are in the same session map. PEX and DHT stay off for them as before.

**The block list.** Incoming: checked before anything else (`session.rs:973`), so a blocked address never costs a key exchange. Outgoing: checked in the peer adder before any connect (`live/mod.rs:704`); the redial goes to the same address. The block list works on addresses, which encryption does not hide.

## Security: what this does and does not do

Say it plainly in the copy and in release notes:

- **It is obfuscation, not privacy.** RC4 is a broken cipher, the 768-bit key exchange is weak by today's standards, and there is no authentication: anyone in the middle can run the handshake with both sides. That is acceptable for the goal, which is that a filter looking at first bytes cannot recognise the traffic. Every client uses the same scheme, so Maglev cannot upgrade it alone.
- **It does not hide your IP address**, the torrent, or your activity from peers, trackers, DHT or anyone in the swarm. Tracker and DHT traffic is not touched by it.
- **A determined provider can still spot BitTorrent** by traffic shape, by tracker requests, or by joining the swarm. In "When possible" it can also force the plain fallback by resetting encrypted tries.
- **The RNG:** secrets and pads come from `rand`'s OS-seeded generator. A seeded RNG is allowed only under `#[cfg(test)]`; a predictable secret would let an observer read the stream.
- **Constant time** does not matter here: keys are per connection and never reused (#633's comment on `new_vartime` says the same).

## Cost on a phone

- **Key exchange:** two 768-bit modular powers per encrypted connection (our public key with a 160-bit exponent, then the shared secret). No measured ARM64 figure was found; desktop-class figures for `crypto-bigint` are well under a millisecond. Unit 1 must measure it on the phone (a debug log line with the median of the first 20 exchanges) before the default is relied on.
- **RC4:** a byte-at-a-time cipher, hundreds of MB/s on a desktop core, far above phone download speeds, but a full pass over every byte both ways. At tens of MB/s this is a few percent of one core. Unit 1 measures throughput in a release build on the phone.
- **Memory:** two RC4 states (about 260 bytes each) and a pending-write buffer per encrypted connection; the address memory is at most 4,096 small entries.
- **Vectored reads:** only encrypted connections lose them (they read through the compat wrapper); plain ones, first-try, redial or incoming, return unwrapped streams.

## Is a model worth it

**No.** `handbook/state-machines.md` asks for a model for concurrency, persistence or process death. Here:

- The retry is sequential inside one task: try encrypted, maybe redial plain, done.
- The real concurrency is the accounting around it: the half-open slot, the peer permit and the incoming limiter, with pause, cancel or a dropped task in the middle of a redial. All three are RAII guards (a dropped task releases them), so the question is "is each taken and released at the right step", which a test answers directly (test 10, test 11), not "which interleaving breaks a rule".
- The memory is a hint. Two tasks racing on one address can both try encrypted first or both plain first; each still falls back, and the next attempt corrects the entry.
- Nothing is persisted, and process death only forgets the hint.

The policy table and memory rules are checked exhaustively by test 8.

## Tests

No new test files outside the new `mse/` folder (whose `tests.rs` comes with the port). Existing files are extended.

**`vendor/src/mse/tests.rs` (ported from #633, plus ours):**

1. DH: both sides agree on S; keys `0`, `1`, `P-1`, `P` and above are refused (ported).
2. Known answers (new): fixed secrets `Xa`, `Xb`, fixed info hash give fixed `Ya`, `Yb`, `S`, `req1`, the req2/req3 xor, keyA/keyB and the first 16 bytes after the 1024-byte drop. The expected bytes are computed independently with Python's `hashlib` and `pow()` plus a 20-line reference RC4, pasted as constants with a comment saying how they were made (the script is not committed). The `rc4` crate is also checked against RFC 6229 (key `0x0102030405`, offsets 0 and 1024).
3. A full handshake transcript (new) with fixed secrets and pads: the exact bytes on the wire both ways, so a change that reorders a field fails loudly.
4. Pads of 0 and 512 on both sides; a VC 513 bytes in fails; data arriving one byte per read; the scans issue at most a handful of reads for a 512-byte pad.
5. **The RC4 writer** over a writer that accepts 1 byte per `poll_write` and returns `Pending` every other call: what the other side decrypts equals what was written (ported). Plus (new) a write that returns `Pending`, is dropped, and is followed by a write of *different* bytes: the reader must receive the first call's accepted bytes and then the second buffer, never a byte reported written that was not sent.
6. `crypto_select == 0x01` from a responder is an encrypted failure; an initiator providing `0x01` only is refused.
7. Incoming: a plain handshake split over three reads is detected as plain and returned unwrapped; 19 matching bytes then a wrong one are treated as Ya; under "Off" non-plain bytes give `DeserializeHandshake`.
8. Policy table: every (policy, memory entry none / `PlainWorked` / `Refused`, outcome of each try) gives the expected tries, redial count, socket count and memory change. "Always" never reads `PlainWorked`; "When possible" never reads `Refused`. A peer that encrypts but lacks the torrent, or times out, is refused for that try and not remembered. Bound at 4,096 and expiry at 30 min with a fake clock.
9. Outgoing redial: #633's `mse_fallback_tests` (scripted connections: Prefer redials plain, Require does not, Disable never runs MSE), moved next to `policy.rs`. Plus a tarpit: a peer that accepts and stays silent ends the encrypted try at the deadline and the redial follows.
10. **Slots:** with a scripted connector and a half-open semaphore of 1, the permit is back as soon as the first socket opens, stays free during the encrypted phase and the redial, and the callback ran twice for a fallback.
11. **Incoming flood:** 200 connections that send 96 random bytes and close, then one plain peer: the plain peer is accepted within 1 s, at most 8 key exchanges ran at once, and the rest were counted as `shed`.

**`vendor/src/tests/e2e.rs` (extended):** two real sessions on loopback, seeder and leecher, each with a policy; the existing `_test_e2e_download` takes the pair. All 9 pairs over TCP, plus Prefer/Prefer and Require/Require over uTP:

| Leecher \ Seeder | Prefer | Require | Disable |
|---|---|---|---|
| Prefer | done, encrypted | done, encrypted | done, plain (after redial) |
| Require | done, encrypted | done, encrypted | no peer within 15 s |
| Disable | done, plain | no peer within 15 s | done, plain |

"Encrypted" is asserted from the diag `encrypted` counters (the torrent's on the leecher, `IncomingDiag` on the seeder) and from a byte tap on the seeder's socket that must not contain `BitTorrent protocol`. "No peer" is asserted from the diag: `EncryptionRefused` on the leecher, or `plain_refused` on the seeder. The Prefer/Disable pair also asserts `plain_fallbacks == 1` and, after a forced reconnect, that the second connect went plain first (the memory).

**`vendor/src/tests/e2e_another_local_client.rs` (extended, stays `#[ignore]`):** an `E2E_ENCRYPTION` variable so a developer can run it against a local qBittorrent and Transmission set to "Require encryption". Not in CI; unit 2's PR body records the result.

**`native/maglev-core/src/config.rs` tests:** `restart_required_only_for_session_level_fields` (`:535-548`) moves `encryption` to the restart list; the mapping is checked for all three values.

**`native/maglev-core/src/peer_diag.rs` tests:** the hint under each policy, and the new outcome in the sum.

Rust units run `cargo test` in `native/maglev-core`; the app unit runs `npm test`, `npm run test:assistant` and `npx tsc --noEmit`.

## Ways it breaks

1. **The half-open slot held through the handshake**, so "When possible" against a silent swarm starves new connects. The callback frees it when the socket opens (test 10).
2. **Keystream or data loss in the writer** on a partial or dropped write (test 5, both halves).
3. **Boost's mobile connector without the context**, so "Always" sends plain handshakes over mobile data (M2 rule, Boost test).
4. **CPU flood on incoming** (limiter, spawned blocking job, test 11).
5. **Unlock with one torrent, handshake for another** (incoming step 4).
6. **Plain incoming bytes lost** by prefilling `ReadBuf` (local array plus `read_exact`, test 7).
7. **"Always" redialling plain-only peers on every backoff step** (`Refused` memory, test 8).
8. **The redial taking a fresh peer permit**, opening twice as many peers. It reuses the task's permit.
9. **A plain peer that stays silent** costs up to 28 s on its first attempt; the memory makes later attempts plain first.
10. **Diag sorting encryption refusals as garbage** (new outcome and incoming arms).
11. **The setting changed without restart**: `restart_required` and the existing banner.
12. **Upstream merges a different MSE**: the module is self-contained; only E1–E11 move.

## Build units

One pull request per unit into `dev`, in this order. Unit 4 can start in parallel once this page fixes the names (`Policy`, the hint `encryption_refused`).

| Unit | What | Files | Effort |
|---|---|---|---|
| 1. The module | Port `mse/{mod,dh768,stream,tests}.rs` from #633 at `9b7877cb`; fix the writer's retry path; buffered scans; write `mse/policy.rs` (Policy, MseContext with memory, limiter and counters, `connect_outgoing`, `accept_incoming`); tests 2–11 that need no session; E1, E2. Measure key exchange and RC4 speed in a release build on the phone. | `vendor/librqbit/src/mse/*.rs` (new), `vendor/librqbit/src/lib.rs`, `vendor/librqbit/Cargo.toml`, `native/maglev-core/Cargo.lock`, `vendor/librqbit/MAGLEV_PATCH.md` | 2 days (Sonnet) |
| 2. The hooks | E3–E11; `maglev_diag.rs` changes; `MAGLEV_PATCH.md` section with patched line numbers; e2e matrix; interop variable. | `vendor/librqbit/src/{error,stream_connect,peer_connection,session,maglev_diag}.rs`, `vendor/librqbit/src/torrent_state/live/mod.rs`, `vendor/librqbit/src/tests/{e2e,e2e_another_local_client}.rs`, `vendor/librqbit/MAGLEV_PATCH.md` | 1.5 days (Sonnet) |
| 3. Maglev core | `From<Encryption>` and `restart_required` in `config.rs`; comment at `:51`; the one-line mapping at `engine.rs:647-654` (nothing else in `engine.rs`); `peer_diag.rs` hints, including `encryption_refused` with the answer 2 line; tests. | `native/maglev-core/src/{config,engine,peer_diag}.rs` | 0.5 day (Sonnet) |
| 4. The app | Settings row, three choices with their lines and the note; copy (including the answer 2 hint line); settings index. | `app/settings/network-advanced.tsx`, `constants/copy.ts`, `utils/settingsIndex.ts` | 0.5 day (Sonnet) |
| 5. Phone checks | Below. | — | 0.5 day (Sonnet sub-agent with the phone rules) |

About 5 days of worker time. If Boost lands first, unit 2 also changes `StreamConnector::maglev_mobile` to take the context and adds the mobile case to `boost_torrent.rs`; if this lands first, that falls to Boost.

## Phone checks

Android 16, a PR build (`com.maglev.pr`), Wi-Fi, no VPN unless stated. A well-seeded public torrent: a current Debian netinst or Ubuntu desktop image.

1. **Off vs Always.** "Off", restart, add the torrent, wait 3 minutes, note peers, speed and the connect diag line. Remove it with its data. "Always", restart, add again, wait 3 minutes. Expect: the download runs; the torrent's diag `encrypted` total equals its accepted-handshake total (`handshakes`, both families; both are totals since the torrent went live, so peers leaving does not break the comparison) and `plain_fallbacks` stays 0; the peer count is lower than "Off" but not zero; the diag shows `EncryptionRefused` for the missing ones, and no address is dialled again before its backoff. Record both counts in the PR.
2. **When possible.** Same torrent. Expect the encrypted count above zero and `plain_fallbacks` above zero within 3 minutes, and the half-open count in the diag never above the limit. (The total peer count depends on the swarm, so it is recorded, not asserted.)
3. **Cost.** Unit 1's debug line: median key exchange under 10 ms. "Always" vs "Off" download speed within 10% on the same Wi-Fi (two runs each, alternating).
4. **Incoming.** With the port reachable (UPnP on a home router), seed a finished torrent for 10 minutes under "Always": the incoming diag shows `encrypted` above zero and no plain peer accepted.
5. **Proxy.** With a SOCKS5 proxy set and "Always", the download runs.
6. **Boost (after #538).** Boost on, weak Wi-Fi, "Always": mobile peers appear and are counted as encrypted.
7. **Restart banner.** Changing the setting shows the existing banner; after restart the diag counters follow the new choice.

## Owner answers (2026-12-05)

1. **Torrent page count.** No. The torrent page does not show "N encrypted peers", and `engine.rs` gets only the one-line policy mapping. The encrypted counts stay in the diag.
2. **Low peer count under "Always".** Yes: one short line, shown when the `encryption_refused` hint fires: "Always skips peers that don't support it. Choose When possible for more peers."
3. **Upstream.** Offer our fixes (the writer fix, the buffered scans, the memory) back on rqbit #633 later, after this ships. The owner approves the text first; nothing is posted upstream without that approval.
4. **Header-only.** Never offered. Revisit only if "Always" loses many peers (phone check 1).

## Sources

- Vuze wiki, Message Stream Encryption: https://wiki.vuze.com/w/Message_Stream_Encryption
- libtorrent RC_2_0: `src/pe_crypto.cpp` (prime `:61-62`, key check `:115-121`, drop 1024 `:299-311`), `src/bt_peer_connection.cpp` (keys `:90-125`, pe_support retry `:240-267`, `:2804-2813`, plain detection `~:2829-2850`, `find_encrypted_torrent` `:2994`, sync limits `:2940`, `:3096`, select `:3160-3182`), `src/settings_pack.cpp` (defaults `:222`, `:370-372`, timeouts `:268`, `:278`), `test/test_pe_crypto.cpp`
- qBittorrent `src/base/bittorrent/sessionimpl.cpp:599`, `:2012-2026` (always `pe_rc4` with `prefer_rc4`; Prefer = 0 = default → `pe_enabled`, Require → `pe_forced`, Disable → `pe_disabled`)
- Transmission `libtransmission/handshake.cc` (crypto_provide `:746-760`, plaintext retry `~:691-697`, header-only `:224-227`), `handshake.h:143-146`, `:318`; `docs/Editing-Configuration-Files.md`
- rqbit: issue #617, PR #633 (head `9b7877cb`; writer retry path in `mse/stream.rs` `poll_write`), release v9.1.0
- Crates: `rc4` 0.2.0 and `crypto-bigint` 0.7.11 (crates.io, MIT OR Apache-2.0); crypto-bigint NCC Group review, 2023: https://www.nccgroup.com/research/public-report-entropyrust-cryptography-review/ (the crate's README notes it has changed a lot since)
- RC4 test vectors: RFC 6229
