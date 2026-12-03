use super::*;
use std::path::Path;

const EASYLIST_LIKE: &str = "\
[Adblock Plus 2.0]
! Title: test list
||pagead2.googlesyndication.com^$third-party
/ads/banner*.js
||tracker.example^
@@||tracker.example/allowed.js
||important.example^$important
@@||important.example^
||redirected.example/script.js$script,redirect=noop.js
||ruled.example/x.js$redirect-rule=noop.js
||firstparty.example/ads/$script,1p
||scam.example^$document
||thirdonly.example^$third-party
example.com##.ad-box
example.com##+js(set-constant, x, 1)
###sidebar-ad
";

fn engine() -> Engine {
    compile_texts(&[("easylist", EASYLIST_LIKE, "standard")])
}

fn blocks(e: &Engine, url: &str, source: &str, kind: &str) -> bool {
    check_with(e, url, source, kind, "GET") == BLOCK
}

#[test]
fn network_rules_block_with_paths_types_and_party() {
    let e = engine();
    assert!(blocks(
        &e,
        "https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js",
        "https://news.example/",
        "script"
    ));
    assert!(blocks(
        &e,
        "https://cdn.news.example/ads/banner-300.js",
        "https://news.example/",
        "script"
    ));
    assert!(!blocks(
        &e,
        "https://cdn.news.example/app.js",
        "https://news.example/",
        "script"
    ));
    // A third-party rule leaves the site's own requests alone.
    assert!(!blocks(
        &e,
        "https://thirdonly.example/x.png",
        "https://thirdonly.example/",
        "image"
    ));
    assert!(blocks(
        &e,
        "https://thirdonly.example/x.png",
        "https://news.example/",
        "image"
    ));
}

#[test]
fn first_party_rules_apply_on_the_site_itself() {
    let e = engine();
    // The old domain list skipped every request to the page's own host; the engine doesn't.
    assert!(blocks(
        &e,
        "https://firstparty.example/ads/loader.js",
        "https://firstparty.example/page",
        "script"
    ));
}

#[test]
fn exceptions_and_important() {
    let e = engine();
    assert!(blocks(
        &e,
        "https://tracker.example/t.js",
        "https://news.example/",
        "script"
    ));
    assert!(!blocks(
        &e,
        "https://tracker.example/allowed.js",
        "https://news.example/",
        "script"
    ));
    // $important wins over an exception.
    assert!(blocks(
        &e,
        "https://important.example/a.js",
        "https://news.example/",
        "script"
    ));
}

#[test]
fn redirect_rules_are_plain_blocks() {
    let e = engine();
    assert!(blocks(
        &e,
        "https://redirected.example/script.js",
        "https://news.example/",
        "script"
    ));
    // $redirect-rule alone never blocks: it only changes what a block from another rule serves.
    assert!(!blocks(
        &e,
        "https://ruled.example/x.js",
        "https://news.example/",
        "script"
    ));
}

#[test]
fn document_rules_and_plain_hostname_rules_block_pages() {
    let e = engine();
    assert!(blocks(
        &e,
        "https://scam.example/win",
        "https://scam.example/win",
        "document"
    ));
    // `||host^` with no options blocks the page too, as uBO's strict blocking does.
    assert!(blocks(
        &e,
        "https://tracker.example/",
        "https://tracker.example/",
        "document"
    ));
    assert!(!blocks(
        &e,
        "https://news.example/",
        "https://news.example/",
        "document"
    ));
}

#[test]
fn badfilter_cancels_a_rule() {
    let e = compile_texts(&[(
        "a",
        "||bad.example^\n||bad.example^$badfilter\n||kept.example^\n",
        "standard",
    )]);
    assert!(!blocks(
        &e,
        "https://bad.example/x.js",
        "https://news.example/",
        "script"
    ));
    assert!(blocks(
        &e,
        "https://kept.example/x.js",
        "https://news.example/",
        "script"
    ));
}

#[test]
fn hosts_lists_block_by_name() {
    let hosts = "# StevenBlack style\n0.0.0.0 ads.hosts.example\n127.0.0.1 more.hosts.example # note\n0.0.0.0 localhost\nplain.hosts.example\n";
    let e = compile_texts(&[("custom-1", hosts, "hosts")]);
    assert!(blocks(
        &e,
        "https://ads.hosts.example/a.js",
        "https://news.example/",
        "script"
    ));
    assert!(blocks(
        &e,
        "https://more.hosts.example/a.png",
        "https://news.example/",
        "image"
    ));
    assert!(blocks(
        &e,
        "https://plain.hosts.example/",
        "https://news.example/",
        "other"
    ));
    assert!(!blocks(
        &e,
        "https://news.example/a.js",
        "https://news.example/",
        "script"
    ));
}

#[test]
fn if_blocks_are_evaluated_before_parsing() {
    let text = "!#if env_firefox\n||firefox-only.example^\n!#endif\n!#if env_mobile\n||mobile.example^\n!#endif\n";
    let e = compile_texts(&[("ubo-filters", text, "standard")]);
    assert!(!blocks(
        &e,
        "https://firefox-only.example/a.js",
        "https://news.example/",
        "script"
    ));
    assert!(blocks(
        &e,
        "https://mobile.example/a.js",
        "https://news.example/",
        "script"
    ));
}

#[test]
fn file_round_trip_keeps_rules_and_refuses_other_files() {
    let bytes = encode(&engine());
    let back = decode(&bytes).expect("decodes");
    assert!(blocks(
        &back,
        "https://scam.example/win",
        "https://scam.example/win",
        "document"
    ));

    // Another adblock version in the header: never loaded.
    let mut other = bytes.clone();
    let at = MAGIC.len();
    other[at] = b'9';
    assert_eq!(decode(&other).err().map(|e| e.code), Some("FILTERS_FORMAT"));
    // Cut short or damaged: adblock-rust's checksum refuses it.
    assert!(decode(&bytes[..bytes.len() / 2]).is_err());
    let mut flipped = bytes.clone();
    let last = flipped.len() - 10;
    flipped[last] ^= 0xff;
    assert!(decode(&flipped).is_err());
    assert!(decode(b"not an engine").is_err());
}

#[test]
fn version_constant_matches_the_pinned_crate() {
    let manifest = include_str!("../../Cargo.toml");
    assert!(
        manifest.contains(&format!("adblock = {{ version = \"={ADBLOCK_VERSION}\"")),
        "ADBLOCK_VERSION must equal the adblock version pinned in Cargo.toml"
    );
}

#[test]
fn canaries_follow_the_lists_in_the_engine() {
    let ads = "||pagead2.googlesyndication.com^\n";
    let e = compile_texts(&[("easylist", ads, "standard")]);
    assert!(canary::run(&e, &["easylist"]).is_ok());
    // A list that stopped blocking the known ad fails.
    let dud = compile_texts(&[("easylist", "||something-else.example^\n", "standard")]);
    assert!(canary::run(&dud, &["easylist"]).is_err());
    // The same engine is fine when EasyList is switched off: its canary isn't tried.
    assert!(canary::run(&dud, &["ubo-filters"]).is_ok());
    // A list that blocks a plain page always fails.
    let greedy = compile_texts(&[("custom-1", "||wikipedia.org^\n", "standard")]);
    assert!(canary::run(&greedy, &["custom-1"]).is_err());
}

#[test]
fn inspect_counts_rules_bad_lines_and_changes() {
    let old = "! header\n||a.example^\n||b.example^\n||c.example^\nexample.com##.ad\n";
    let new = "! header\n||a.example^\n||b.example^\n||d.example^\n||e.example^\nexample.com##.ad\n||bad.example^$unknownoption\n";
    let i = inspect_texts(new, "standard", Some(old));
    assert_eq!(i.rules, 5);
    assert_eq!(i.bad_lines, 1);
    assert_eq!(i.added, 2);
    assert_eq!(i.removed, 1);
    let hosts = inspect_texts("# c\n0.0.0.0 a.example\n0.0.0.0 b.example\n", "hosts", None);
    assert_eq!(hosts.rules, 2);
}

/// Everything that touches the one engine in use runs in this single test, so parallel tests never race it.
#[test]
fn compile_keeps_then_load_swaps_and_drop_frees() {
    let dir = std::env::temp_dir().join(format!("maglev-filters-test-{}", std::process::id()));
    let _ = fs::create_dir_all(&dir);
    let list = dir.join("easylist.txt");
    fs::write(&list, "||pagead2.googlesyndication.com^\n||swap.example^\n").unwrap();
    let out = dir.join("engine.bin");
    let specs = vec![ListSpec {
        id: "easylist".into(),
        path: list.to_string_lossy().into(),
        format: "standard".into(),
        trusted: false,
    }];

    assert_eq!(
        check(
            "https://swap.example/a.js",
            "https://news.example/",
            "script",
            "GET"
        ),
        NO_ENGINE
    );
    let c = compile_to_file(7, &specs, &out.to_string_lossy()).expect("compiles");
    assert_eq!(c.epoch, 7);
    assert!(c.bytes > 0);
    // Compiled but not live yet: pages still have no engine.
    assert_eq!(
        check(
            "https://swap.example/a.js",
            "https://news.example/",
            "script",
            "GET"
        ),
        NO_ENGINE
    );
    load(&out.to_string_lossy(), 7).expect("loads");
    assert_eq!(
        check(
            "https://swap.example/a.js",
            "https://news.example/",
            "script",
            "GET"
        ),
        BLOCK
    );
    assert_eq!(
        check("not a url", "https://news.example/", "script", "GET"),
        UNREADABLE
    );

    // A job given up: its engine is dropped, and the one in use stays.
    fs::write(&list, "||pagead2.googlesyndication.com^\n").unwrap();
    let out2 = dir.join("engine2.bin");
    compile_to_file(8, &specs, &out2.to_string_lossy()).expect("compiles");
    drop_pending(8);
    assert!(PENDING.lock().is_empty());
    assert_eq!(
        check(
            "https://swap.example/a.js",
            "https://news.example/",
            "script",
            "GET"
        ),
        BLOCK
    );

    // Load from the file alone (a cold start), with an epoch nothing kept.
    load(&out2.to_string_lossy(), -1).expect("loads from file");
    assert_eq!(
        check(
            "https://swap.example/a.js",
            "https://news.example/",
            "script",
            "GET"
        ),
        ALLOW
    );

    // A compile whose canary fails keeps nothing and leaves the engine in use alone.
    fs::write(&list, "||unrelated.example^\n").unwrap();
    let err = compile_to_file(9, &specs, &dir.join("engine3.bin").to_string_lossy()).unwrap_err();
    assert_eq!(err.code, "FILTERS_CANARY");
    assert!(PENDING.lock().is_empty());
    assert_eq!(
        check(
            "https://pagead2.googlesyndication.com/a.js",
            "https://news.example/",
            "script",
            "GET"
        ),
        BLOCK
    );

    // A missing list text.
    let missing = vec![ListSpec {
        id: "x".into(),
        path: dir.join("nope.txt").to_string_lossy().into(),
        format: String::new(),
        trusted: false,
    }];
    assert_eq!(
        compile_to_file(10, &missing, &dir.join("e4.bin").to_string_lossy())
            .unwrap_err()
            .code,
        "FILTERS_UNREADABLE"
    );
    // A damaged engine file is refused and the engine in use stays.
    fs::write(dir.join("broken.bin"), b"MGLVFLT20.13.6\ngarbage").unwrap();
    assert_eq!(
        load(&dir.join("broken.bin").to_string_lossy(), -1)
            .unwrap_err()
            .code,
        "FILTERS_FORMAT"
    );
    assert_eq!(
        check(
            "https://pagead2.googlesyndication.com/a.js",
            "https://news.example/",
            "script",
            "GET"
        ),
        BLOCK
    );

    let _ = fs::remove_dir_all(&dir);
}

/// The seven lists as the APK carries them (`node scripts/build-filter-lists.js` writes them) compile with
/// this adblock-rust and pass the canaries. CI sets `MAGLEV_FILTER_LISTS` to that folder; without it the test
/// has nothing to read and passes.
#[test]
fn bundled_lists_compile_and_pass_the_canaries() {
    let Ok(dir) = std::env::var("MAGLEV_FILTER_LISTS") else {
        return;
    };
    let ids = [
        "easylist",
        "easyprivacy",
        "ubo-filters",
        "ubo-privacy",
        "ubo-badware",
        "ubo-unbreak",
        "ubo-quick-fixes",
    ];
    let texts: Vec<String> = ids
        .iter()
        .map(|id| {
            fs::read_to_string(Path::new(&dir).join(format!("{id}.txt")))
                .unwrap_or_else(|_| panic!("{id}.txt is missing"))
        })
        .collect();
    for (id, t) in ids.iter().zip(&texts) {
        let i = inspect_texts(t, "standard", None);
        let share = i.bad_lines as f64 / (i.rules + i.bad_lines).max(1) as f64;
        println!(
            "{id}: {} rules, {} bad lines ({:.2}%)",
            i.rules,
            i.bad_lines,
            share * 100.0
        );
        // uBO's lists use options only uBO knows (`$urlskip`, `$replace`, HTML filters): about 15% of uBO privacy
        // today. The phone compares an update with the copy in use; this only catches a list that went to pieces.
        assert!(
            share < 0.25,
            "{id} has {:.2}% lines adblock-rust can't read",
            share * 100.0
        );
    }
    let started = Instant::now();
    let lists: Vec<(&str, &str, &str)> = ids
        .iter()
        .zip(&texts)
        .map(|(id, t)| (*id, t.as_str(), "standard"))
        .collect();
    let engine = compile_texts(&lists);
    let compiled = started.elapsed();
    let bytes = encode(&engine);
    let back = decode(&bytes).expect("the bundled engine reads back");
    println!(
        "compiled in {} ms, engine file {} bytes",
        compiled.as_millis(),
        bytes.len()
    );
    canary::run(&back, &ids).expect("the bundled lists pass the canaries");
}

const COSMETIC_LIST: &str = "\
example.com##.ad-box
example.com##+js(set-constant, x, 1)
###sidebar-ad
.promo-box##.promo-inner
proc.example##.card:has-text(Sponsored)
rm.example##.nag:remove()
shown.example#@#.ad-box
@@||nogeneric.example^$generichide
";

fn cosmetic_engine() -> Engine {
    compile_texts(&[("cosmetic", COSMETIC_LIST, "standard")])
}

#[test]
fn cosmetic_rules_reach_the_engine_per_address() {
    let e = cosmetic_engine();
    let r = cosmetic_with(&e, "https://example.com/page");
    assert!(r.ready);
    assert!(r.hide.iter().any(|s| s == ".ad-box"));
    assert!(!r.generichide);
    // Another site doesn't get example.com's selector.
    let other = cosmetic_with(&e, "https://other.example/");
    assert!(!other.hide.iter().any(|s| s == ".ad-box"));
    // A scriptlet rule with no resources loaded doesn't break the answer.
    assert!(r.ready);
}

#[test]
fn procedural_and_action_filters_come_back_as_json() {
    let e = cosmetic_engine();
    let r = cosmetic_with(&e, "https://proc.example/");
    assert_eq!(r.procedural.len(), 1);
    let v: serde_json::Value = serde_json::from_str(&r.procedural[0]).expect("json");
    assert_eq!(v["selector"][0]["type"], "css-selector");
    assert_eq!(v["selector"][1]["type"], "has-text");
    let rm = cosmetic_with(&e, "https://rm.example/");
    let v: serde_json::Value = serde_json::from_str(&rm.procedural[0]).expect("json");
    assert_eq!(v["action"]["type"], "remove");
}

#[test]
fn generic_selectors_come_from_class_and_id_names_minus_exceptions() {
    let e = cosmetic_engine();
    let got = hidden_selectors_with(&e, &[], &["sidebar-ad".to_string()], &[]);
    assert!(got.iter().any(|s| s == "#sidebar-ad"), "got {got:?}");
    let none = hidden_selectors_with(&e, &[], &["nothing-here".to_string()], &[]);
    assert!(none.is_empty());
    let excepted = hidden_selectors_with(
        &e,
        &[],
        &["sidebar-ad".to_string()],
        &["#sidebar-ad".to_string()],
    );
    assert!(excepted.is_empty(), "got {excepted:?}");
}

#[test]
fn generichide_and_unhide_exceptions_are_reported() {
    let e = cosmetic_engine();
    assert!(cosmetic_with(&e, "https://nogeneric.example/x").generichide);
    assert!(!cosmetic_with(&e, "https://example.com/x").generichide);
    let shown = cosmetic_with(&e, "https://shown.example/");
    assert!(shown.exceptions.iter().any(|s| s == ".ad-box"));
    assert!(!shown.hide.iter().any(|s| s == ".ad-box"));
}

#[test]
fn an_engine_file_without_cosmetic_rules_is_refused() {
    // Version 1 files held network rules only; they are compiled again, never loaded.
    let mut bytes = encode(&cosmetic_engine());
    bytes[MAGIC.len() - 1] = b'1';
    assert_eq!(decode(&bytes).err().map(|e| e.code), Some("FILTERS_FORMAT"));
}

#[test]
fn cosmetic_answers_survive_the_engine_file() {
    let back = decode(&encode(&cosmetic_engine())).expect("decodes");
    assert!(cosmetic_with(&back, "https://example.com/")
        .hide
        .iter()
        .any(|s| s == ".ad-box"));
}

fn b64(bytes: &[u8]) -> String {
    const T: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::new();
    for c in bytes.chunks(3) {
        let n = (c[0] as u32) << 16 | (*c.get(1).unwrap_or(&0) as u32) << 8 | *c.get(2).unwrap_or(&0) as u32;
        for i in 0..4 {
            if i <= c.len() {
                out.push(T[((n >> (18 - 6 * i)) & 63) as usize] as char);
            } else {
                out.push('=');
            }
        }
    }
    out
}

fn js(name: &str, body: &str) -> Resource {
    Resource {
        name: name.to_string(),
        aliases: vec![],
        kind: adblock::resources::ResourceType::Mime(adblock::resources::MimeType::ApplicationJavascript),
        content: b64(body.as_bytes()),
        dependencies: vec![],
        permission: PermissionMask::default(),
    }
}

#[test]
fn a_trusted_scriptlet_runs_only_from_a_trusted_list() {
    let text = "example.com##+js(trusted-thing)\n";
    let mut privileged = js("trusted-thing.js", "window.__t = 1;");
    privileged.permission = TRUSTED;
    let lists = [("ubo-filters", text, "standard")];

    let mut yours = compile_texts_trusted(&lists, &[]);
    yours.use_resources([privileged.clone()]);
    assert!(cosmetic_with(&yours, "https://example.com/").script.is_empty());

    let mut ours = compile_texts_trusted(&lists, &["ubo-filters"]);
    ours.use_resources([privileged]);
    assert!(cosmetic_with(&ours, "https://example.com/").script.contains("__t"));
}

#[test]
fn an_unprivileged_scriptlet_runs_from_any_list() {
    let mut e = compile_texts(&[("mine", "example.com##+js(plain)\n", "standard")]);
    e.use_resources([js("plain.js", "window.__p = 1;")]);
    assert!(cosmetic_with(&e, "https://example.com/").script.contains("__p"));
    // Not loaded: no script, and no failure.
    let none = compile_texts(&[("mine", "example.com##+js(plain)\n", "standard")]);
    assert!(cosmetic_with(&none, "https://example.com/").script.is_empty());
}

#[test]
fn redirect_rules_answer_with_the_resource_as_a_data_url() {
    let mut e = compile_texts(&[("l", "||r.example/x.js$script,redirect=noop.js\n", "standard")]);
    e.use_resources([js("noop.js", "(function(){})()")]);
    let got = redirect_with(&e, "https://r.example/x.js", "https://news.example/", "script", "GET");
    assert!(got.expect("a redirect").starts_with("data:application/javascript;base64,"));
    // Still a plain block when no resource is loaded, and nothing for a request no rule matches.
    let bare = compile_texts(&[("l", "||r.example/x.js$script,redirect=noop.js\n", "standard")]);
    assert_eq!(redirect_with(&bare, "https://r.example/x.js", "https://news.example/", "script", "GET"), None);
    assert!(blocks(&bare, "https://r.example/x.js", "https://news.example/", "script"));
    assert_eq!(redirect_with(&e, "https://r.example/other.js", "https://news.example/", "script", "GET"), None);
}

#[test]
fn removeparam_rewrites_a_navigation() {
    let e = compile_texts(&[("l", "||p.example^$removeparam=utm_source\n", "standard")]);
    assert_eq!(
        rewrite_with(&e, "https://p.example/page?utm_source=x&a=2", "https://p.example/page?utm_source=x&a=2"),
        Some("https://p.example/page?a=2".to_string())
    );
    assert_eq!(rewrite_with(&e, "https://p.example/page?a=2", "https://p.example/page?a=2"), None);
    assert_eq!(rewrite_with(&e, "https://other.example/?utm_source=x", "https://other.example/?utm_source=x"), None);
}

#[test]
fn websocket_rules_block_websocket_requests() {
    let e = compile_texts(&[("l", "||ads.example^$websocket\n", "standard")]);
    assert!(blocks(&e, "wss://ads.example/feed", "https://news.example/", "websocket"));
    assert!(!blocks(&e, "https://ads.example/x.js", "https://news.example/", "script"));
}

#[test]
fn resources_json_loads_and_is_used_by_new_engines() {
    let dir = std::env::temp_dir().join(format!("maglev-res-{}", std::process::id()));
    fs::create_dir_all(&dir).unwrap();
    let path = dir.join("res.json");
    // adblock-rust's own shape; the content is base64 of `window.__r = 1;`.
    fs::write(
        &path,
        r#"[{"name":"loaded.js","aliases":[],"kind":{"mime":"application/javascript"},"content":"d2luZG93Ll9fciA9IDE7"}]"#,
    )
    .unwrap();
    assert_eq!(load_resources(&path.to_string_lossy()).unwrap(), 1);
    let e = compile_texts(&[("l", "example.com##+js(loaded)\n", "standard")]);
    assert!(cosmetic_with(&e, "https://example.com/").script.contains("__r"));
    // Another file: refused, and the loaded ones stay.
    fs::write(dir.join("bad.json"), "not json").unwrap();
    assert!(load_resources(&dir.join("bad.json").to_string_lossy()).is_err());
    assert!(cosmetic_with(&compile_texts(&[("l", "example.com##+js(loaded)\n", "standard")]), "https://example.com/").script.contains("__r"));
    *RESOURCES.lock() = None;
    let _ = fs::remove_dir_all(&dir);
}
