//! Coda's own Settings dialog: the compact modal the previous desktop showed
//! (`frontend/src/components/Settings.tsx`), with the advanced Rune pages one step behind it.

use super::{SETTINGS_PAGES, Choice as _, CloseBehavior, FollowUp, Scheme, SendShortcut, change_settings, set_scheme};
use coda_ui::palette::{Elevate as _, Pal};
use coda_ui::style::{UI, UI_MED};
use coda_i18n::t;
use rune::{El, Tx, col, el, icon, row, text};
use rune_theme_opencode::icons as ic;

use crate::App;

/// Whether the person asked for the full Rune Settings page from the compact dialog.
pub(crate) fn advanced(s: &App) -> bool {
    s.kernel.slots.get(&SETTINGS_PAGES).coda_advanced
}

/// The compact dialog over the app, centred in the settings panel.
pub(crate) fn view(s: &App, p: &Pal, size: (f32, f32)) -> El {
    let w = 400.0_f32.min((size.0 - 48.0).max(280.0));
    let h = (size.1 - 96.0).max(280.0).min(560.0);
    let close = |s: &mut App, _: &mut Tx| s.close_settings();
    let scrim = el()
        .key("coda-settings-scrim")
        .absolute(0.0, 0.0)
        .w_full()
        .h_full()
        .fill(p.scrim)
        .on_press(close);
    let panel = col()
        .key("coda-settings")
        .w(w)
        .max_h(h)
        .radius(12.0)
        .fill(p.bg_base)
        .elevate(p.overlay)
        .child(header(s, p))
        .child(
            col()
                .w_full()
                .shrink()
                .min_h(0.0)
                .child(row_theme(s, p))
                .child(line(p))
                .child(row_density(s, p))
                .child(line(p))
                .child(row_send(s, p))
                .child(line(p))
                .child(row_follow_up(s, p))
                .child(line(p))
                .child(row_keep_service(s, p))
                .child(line(p))
                .child(row_close(s, p))
                .child(line(p))
                .child(row_action(p, t!("rune.settings.coda.models"), t!("rune.settings.coda.configure"), Action::Models))
                .child(line(p))
                .child(row_action(p, "MCP", t!("rune.settings.coda.manage"), Action::Mcp))
                .child(version(p)),
        );
    col()
        .key("coda-settings-layer")
        .absolute(0.0, 0.0)
        .w_full()
        .h_full()
        .center()
        .child(scrim)
        .child(panel)
}

fn header(s: &App, p: &Pal) -> El {
    let _ = s;
    row()
        .key("coda-settings-header")
        .w_full()
        .h(48.0)
        .pl(18.0)
        .pr(12.0)
        .center_y()
        .child(text(coda_i18n::t!("sidebar.settings")).font(UI_MED).color(p.text).grow(1.0).shrink())
        .child(
            el()
                .key("coda-settings-close")
                .role("button")
                .label_static(coda_i18n::t!("common.close"))
                .size(24.0, 24.0)
                .radius(6.0)
                .center()
                .hover(p.hover)
                .on_press(|s: &mut App, _: &mut Tx| s.close_settings())
                .child(icon(&ic::CLOSE, 16.0).color(p.icon_muted)),
        )
}

fn line(p: &Pal) -> El {
    el().h(0.5).w_full().fill(p.border)
}

fn row_theme(s: &App, p: &Pal) -> El {
    let options: Vec<(String, String)> = Scheme::ALL.iter().map(|x| (x.name().to_owned(), x.label().to_owned())).collect();
    let current = s.settings.scheme.name().to_owned();
    row_label(p, t!("settings.general.row.colorScheme.title"), segmented(p, "coda-theme", &options, &current, |s, id, tx| {
        set_scheme(s, Scheme::ALL.into_iter().find(|x| x.name() == id).unwrap_or_default(), tx);
    }))
}

/// Coda's three conversation densities over Rune's detail presets.
fn row_density(s: &App, p: &Pal) -> El {
    let options = vec![
        ("compact".to_owned(), t!("rune.settings.coda.density.compact").to_owned()),
        ("balanced".to_owned(), t!("rune.settings.coda.density.balanced").to_owned()),
        ("detailed".to_owned(), t!("rune.settings.coda.density.detailed").to_owned()),
    ];
    let current = match s.settings.timeline_detail.preset() {
        Some(0) => "detailed",
        Some(2) => "compact",
        _ => "balanced",
    };
    row_label(p, t!("rune.settings.coda.density.title"), segmented(p, "coda-density", &options, current, |s, id, _| {
        let preset = match id {
            "compact" => 2,
            "detailed" => 0,
            _ => 1,
        };
        change_settings(s, |x| x.timeline_detail = coda_runtime::detail::PRESETS[preset].2);
    }))
}

/// Which key sends the prompt: Return, or the model chord with Return.
fn row_send(s: &App, p: &Pal) -> El {
    let options: Vec<(String, String)> = SendShortcut::ALL.iter().map(|x| (x.name().to_owned(), x.label().to_owned())).collect();
    let current = s.settings.send_shortcut.name().to_owned();
    row_label(p, t!("rune.settings.coda.send"), segmented(p, "coda-send", &options, &current, |s, id, _| {
        let next = SendShortcut::ALL.iter().copied().find(|x| x.name() == id).unwrap_or_default();
        change_settings(s, |x| x.send_shortcut = next);
    }))
}

/// A switch row: the label and a 36 pt pill, the whole row pressable.
fn switch_row(p: &Pal, key: &'static str, label: &'static str, on: bool, pick: impl Fn(&mut App, bool) + 'static) -> El {
    let knob = el()
        .key("knob")
        .size(16.0, 16.0)
        .radius(8.0)
        .fill(p.bg_base)
        .ml(if on { 16.0 } else { 2.0 })
        .mt(2.0);
    let toggle = el()
        .key(format!("{key}-switch"))
        .role("switch")
        .checked(on)
        .size(36.0, 20.0)
        .radius(10.0)
        .fill(if on { p.accent } else { p.pressed })
        .child(knob);
    row()
        .key(key)
        .role("button")
        .label(label)
        .w_full()
        .h(44.0)
        .px(18.0)
        .gap(12.0)
        .center_y()
        .hover(p.hover)
        .on_press(move |s: &mut App, _: &mut Tx| pick(s, !on))
        .child(text(label.to_owned()).font(UI).color(p.text).grow(1.0).shrink())
        .child(toggle)
}

fn row_follow_up(s: &App, p: &Pal) -> El {
    let options: Vec<(String, String)> = FollowUp::ALL.iter().map(|x| (x.name().to_owned(), x.label().to_owned())).collect();
    let current = s.settings.follow_up.name().to_owned();
    row_label(p, t!("rune.settings.coda.followUp"), segmented(p, "coda-follow-up", &options, &current, |s, id, _| {
        let next = FollowUp::ALL.iter().copied().find(|x| x.name() == id).unwrap_or_default();
        change_settings(s, |x| x.follow_up = next);
    }))
}

fn row_keep_service(s: &App, p: &Pal) -> El {
    switch_row(p, "coda-keep-service", t!("rune.settings.coda.keepService"), s.settings.keep_service_running, |s, on| {
        change_settings(s, |x| x.keep_service_running = on);
    })
}

fn row_close(s: &App, p: &Pal) -> El {
    let options: Vec<(String, String)> = CloseBehavior::ALL.iter().map(|x| (x.name().to_owned(), x.label().to_owned())).collect();
    let current = s.settings.close_behavior.name().to_owned();
    row_label(p, coda_i18n::t!("rune.settings.closeBehavior.title"), segmented(p, "coda-close", &options, &current, |s, id, _| {
        let next = CloseBehavior::ALL.iter().copied().find(|x| x.name() == id).unwrap_or_default();
        change_settings(s, |x| x.close_behavior = next);
    }))
}

#[derive(Clone, Copy)]
enum Action {
    Models,
    Mcp,
}

fn row_action(p: &Pal, label: &'static str, button: &'static str, action: Action) -> El {
    row()
        .key(match action {
            Action::Models => "coda-settings-models",
            Action::Mcp => "coda-settings-mcp",
        })
        .w_full()
        .h(44.0)
        .px(18.0)
        .gap(12.0)
        .center_y()
        .child(text(label.to_owned()).font(UI).color(p.text).grow(1.0).shrink())
        .child(
            row()
                .key("action")
                .role("button")
                .label(button)
                .h(26.0)
                .px(8.0)
                .radius(6.0)
                .center_y()
                .hover(p.hover)
                .on_press(move |s: &mut App, tx: &mut Tx| match action {
                    Action::Models => {
                        // The same Providers page the model menu's Configure opens.
                        s.open_settings_at(crate::settings::pages::Page::Providers);
                        s.kernel.slots.get_mut(&SETTINGS_PAGES).coda_advanced = true;
                    }
                    Action::Mcp => {
                        let dir = match &*s.route {
                            crate::Route::Session { id, .. } => s.session(id).map(|x| x.directory.clone()).unwrap_or_default(),
                            _ => s.draft_dir().to_owned(),
                        };
                        s.close_settings();
                        crate::mcp::open_dialog(s, dir, None, tx);
                    }
                })
                .child(text(button.to_owned()).font(UI).color(p.muted)),
        )
}

fn row_label(p: &Pal, label: &'static str, control: El) -> El {
    row().w_full().h(44.0).px(18.0).gap(12.0).center_y().child(text(label.to_owned()).font(UI).color(p.text).grow(1.0).shrink()).child(control)
}

/// The 228 pt segmented control the previous desktop used (`settings-seg`).
fn segmented<F>(p: &Pal, key: &'static str, options: &[(String, String)], current: &str, pick: F) -> El
where
    F: Fn(&mut App, &str, &mut Tx) + 'static,
{
    let pick = std::rc::Rc::new(pick);
    let mut control = row().key(key).w(228.0).padding(2.0).radius(8.0).fill(if p.dark { p.layer1 } else { p.pressed });
    for (id, label) in options {
        let id = id.clone();
        let pick = std::rc::Rc::clone(&pick);
        let active = id == current;
        let mut b = el()
            .key(format!("{key}-{id}"))
            .role("radio")
            .a11y_selected(active)
            .label(label.clone())
            .grow(1.0)
            .h(26.0)
            .radius(6.0)
            .center()
            .hover(p.hover)
            .on_press(move |s: &mut App, tx: &mut Tx| pick(s, &id, tx))
            .child(text(label.clone()).font(UI).color(if active { p.text } else { p.muted }));
        if active {
            b = b.fill(p.bg_base);
        }
        control = control.child(b);
    }
    control
}

fn version(p: &Pal) -> El {
    row()
        .key("coda-settings-version")
        .w_full()
        .h(36.0)
        .center()
        .child(text(coda_i18n::t!("rune.settings.coda.version", version = crate::updater::build_version())).font(UI).color(p.faint))
}
