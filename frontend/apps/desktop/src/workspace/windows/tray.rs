//! Menu-bar icon. Closing the last window hides it when close behavior is tray, matching the
//! previous desktop (`frontend/src-tauri/src/lifecycle.rs` on `main`): the window, backend, and
//! running tasks stay up. Quit is the path that ends them.

use std::path::PathBuf;
use std::sync::OnceLock;
use std::sync::atomic::{AtomicBool, Ordering};

use coda_i18n::t;
use rune::{AppHandle, CloseResponse, Tray, TrayEvent, TrayIcon, TrayItem, TraySpec, Tx};

use crate::App;

static READY: AtomicBool = AtomicBool::new(false);
static TRAY: OnceLock<Tray> = OnceLock::new();

pub(crate) fn install(app: AppHandle<App>) {
    if TRAY.get().is_some() {
        return;
    }
    let events = app.clone();
    let spec = TraySpec::new("ai.coda.app", "Coda", icon())
        .tooltip("Coda")
        .menu(menu())
        .menu_on_primary_click(cfg!(target_os = "macos"));
    match Tray::new(spec, move |event| dispatch(&events, event)) {
        Ok(tray) => {
            let _ = TRAY.set(tray);
            READY.store(true, Ordering::Relaxed);
        }
        Err(error) => eprintln!("Coda tray unavailable: {error}"),
    }
}

/// Copies `closeBehavior` from `~/.coda/settings.json` the first time this profile has none.
pub(crate) fn adopt_legacy(s: &mut App) {
    static DONE: AtomicBool = AtomicBool::new(false);
    if DONE.swap(true, Ordering::Relaxed) {
        return;
    }
    let saved = coda_platform::storage::read_json("opencode.global.dat", "rune.settings");
    if saved.as_ref().and_then(|v| v.get("closeBehavior")).is_some() {
        return;
    }
    let Some(path) = legacy_settings() else { return };
    let Ok(text) = std::fs::read_to_string(path) else { return };
    let Ok(value) = serde_json::from_str::<serde_json::Value>(&text) else { return };
    if value.get("closeBehavior").and_then(|v| v.as_str()) != Some("tray") {
        return;
    }
    s.settings.close_behavior = crate::settings::CloseBehavior::Tray;
    crate::settings::save(&s.settings);
}

/// The close button. A settings window, or any window that isn't the last one, just closes.
/// The last window hides when the tray is up and close behavior is tray; otherwise it quits.
pub(crate) fn on_close(s: &mut App, tx: &mut Tx) -> CloseResponse {
    if s.window.is_settings() || s.other_windows() {
        return CloseResponse::Close;
    }
    if s.settings.close_behavior == crate::settings::CloseBehavior::Tray && READY.load(Ordering::Relaxed) && s.conceal() {
        return CloseResponse::Defer;
    }
    if !cfg!(target_os = "macos") && crate::background_notice::holds_quit(s, tx) {
        return CloseResponse::Defer;
    }
    if cfg!(target_os = "macos") {
        tx.quit();
        return CloseResponse::Defer;
    }
    CloseResponse::Close
}

fn dispatch(installed: &AppHandle<App>, event: TrayEvent) {
    // The handle captured at install belongs to the first window, which may have closed while
    // another stayed open; a tray click must reach a live window, not the closed one.
    let live = || super::focused_main().map(|(_, _, app)| app);
    match event {
        TrayEvent::Menu(id) if id == "open" => live().unwrap_or_else(|| installed.clone()).open(),
        TrayEvent::Menu(id) if id == "quit" => live().unwrap_or_else(|| installed.clone()).quit(),
        TrayEvent::Activate { token } if !cfg!(target_os = "macos") => {
            let app = live().unwrap_or_else(|| installed.clone());
            match token {
                Some(token) => app.activate(token),
                None => app.open(),
            }
        }
        _ => {}
    }
}

fn menu() -> Vec<TrayItem> {
    vec![
        TrayItem::Action { id: "open".into(), label: t!("rune.settings.tray.open").into(), enabled: true },
        TrayItem::Action { id: "quit".into(), label: t!("rune.settings.tray.quit").into(), enabled: true },
    ]
}

fn legacy_settings() -> Option<PathBuf> {
    if let Some(home) = std::env::var_os("CODA_HOME").filter(|v| !v.is_empty()) {
        return Some(PathBuf::from(home).join("settings.json"));
    }
    let home = crate::dirs::home();
    if home.is_empty() {
        return None;
    }
    Some(PathBuf::from(home).join(".coda").join("settings.json"))
}

fn icon() -> TrayIcon {
    // The previous desktop's Tauri tray sized its 36 px glyph to 18 pt in the menu bar
    // (`tray-icon`'s `icon_height: f64 = 18.0`); Rune otherwise uses the whole bar thickness
    // (22 pt), which read a size larger.
    TrayIcon::rgba(18, 18, glyph(18))
        .with_rgba(36, 36, glyph(36))
        .point_size(18.0, 18.0)
        .template(cfg!(target_os = "macos"))
}

/// The same stroked C the previous tray drew, scaled to `size` pixels.
fn glyph(size: u32) -> Vec<u8> {
    let n = size as usize;
    let mut rgba = vec![0u8; n * n * 4];
    let radius = f64::from(size) * 11.5 / 36.0;
    let half = f64::from(size) * 2.5 / 36.0;
    let cap = radius * std::f64::consts::FRAC_1_SQRT_2;
    let mid = f64::from(size) / 2.0;
    let samples = 4i32;
    for y in 0..n {
        for x in 0..n {
            let mut coverage = 0;
            for sy in 0..samples {
                for sx in 0..samples {
                    let dx = x as f64 + (f64::from(sx) + 0.5) / f64::from(samples) - mid;
                    let dy = y as f64 + (f64::from(sy) + 0.5) / f64::from(samples) - mid;
                    let distance = (dx * dx + dy * dy).sqrt();
                    let distance = if dx <= dy.abs() {
                        (distance - radius).abs()
                    } else {
                        ((dx - cap).powi(2) + (dy.abs() - cap).powi(2)).sqrt()
                    };
                    if distance <= half {
                        coverage += 1;
                    }
                }
            }
            let i = (y * n + x) * 4;
            let alpha = (coverage * 255 / (samples * samples)) as u8;
            if !cfg!(target_os = "macos") && alpha > 0 {
                rgba[i] = 75;
                rgba[i + 1] = 170;
                rgba[i + 2] = 245;
            }
            rgba[i + 3] = alpha;
        }
    }
    rgba
}
