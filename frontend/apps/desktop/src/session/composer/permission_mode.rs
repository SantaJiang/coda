//! The previous desktop's permission presets, applied to the open session as they change:
//! `PATCH /api/session/:id` with the v2 rules, then answer the requests the new mode covers.

use coda_kit::model::Pending;
use serde_json::{Value, json};

use crate::settings::PermissionMode;
use crate::App;

/// Writes `mode`'s rules to the open session and answers its waiting requests.
pub fn apply(s: &mut App, mode: PermissionMode) {
    let Some(sid) = s.active_session_id().map(str::to_owned) else { return };
    apply_to(s, &sid, mode);
}

/// Writes `mode`'s rules to `sid` (on the active server) and answers that session's waiting
/// requests. The write runs off the UI thread: session opens are hot.
pub fn apply_to(s: &mut App, sid: &str, mode: PermissionMode) {
    let key = crate::servers::runtime::active(s).clone();
    if let Some(server) = crate::servers::runtime::live_server_for_key(s, &key) {
        let path = format!("/api/session/{sid}");
        let body = json!({ "permissions": rules(mode) });
        #[cfg(not(target_arch = "wasm32"))]
        {
            let _ = std::thread::Builder::new().name("permission-mode".into()).spawn(move || {
                if let Err(wire) = server.write("PATCH", &path, Some(body)) {
                    eprintln!("coda: permission mode write failed: {wire}");
                }
            });
        }
        #[cfg(target_arch = "wasm32")]
        if let Err(wire) = server.write("PATCH", &path, Some(body)) {
            eprintln!("coda: permission mode write failed: {wire}");
        }
    }
    let open: Vec<(String, String)> = rune::Tracked::untracked(&s.pending)
        .iter()
        .filter_map(|p| match p {
            Pending::Permission { id, session, action, required: false, .. } if session == sid => Some((id.clone(), action.clone())),
            _ => None,
        })
        .collect();
    for (id, action) in open {
        if let Some(decision) = decision(mode, &action) {
            s.reply_permission(&id, decision);
        }
    }
}

fn decision(mode: PermissionMode, action: &str) -> Option<&'static str> {
    match mode {
        PermissionMode::Allow | PermissionMode::Auto => Some("once"),
        PermissionMode::ReadOnly => match action {
            "read" | "grep" | "glob" | "list" | "websearch" | "todowrite" | "todo" => Some("once"),
            "webfetch" => None,
            _ => Some("reject"),
        },
        PermissionMode::Default | PermissionMode::Ask => None,
    }
}

fn rules(mode: PermissionMode) -> Value {
    let r = |action: &str, resource: &str, effect: &str| json!({ "action": action, "resource": resource, "effect": effect });
    match mode {
        PermissionMode::Default => json!([
            r("*", "*", "allow"),
            r("doom_loop", "*", "ask"),
            r("external_directory", "*", "ask"),
            r("read", "*", "allow"),
            r("read", "*.env", "ask"),
            r("read", "*.env.*", "ask"),
            r("read", "*.env.example", "allow"),
        ]),
        PermissionMode::Ask => json!([r("*", "*", "ask")]),
        PermissionMode::ReadOnly => json!([
            r("*", "*", "deny"),
            r("read", "*", "allow"),
            r("grep", "*", "allow"),
            r("glob", "*", "allow"),
            r("list", "*", "allow"),
            r("websearch", "*", "allow"),
            r("todowrite", "*", "allow"),
            r("webfetch", "*", "ask"),
        ]),
        PermissionMode::Allow | PermissionMode::Auto => json!([
            r("*", "*", "allow"),
            r("doom_loop", "*", "allow"),
            r("external_directory", "*", "allow"),
        ]),
    }
}
