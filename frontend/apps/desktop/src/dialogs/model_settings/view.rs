//! Coda's model settings dialog: the previous desktop's list and URL + API key form.

use std::collections::BTreeSet;

use super::{
    add_manual, delete_model, fetch_models, io::{self, ImportMode}, save, slot, slot_mut, start_edit, start_new,
    Busy, Load, ModelSettings, Tab,
};
use coda_i18n::t;
use coda_ui::palette::{Elevate as _, Pal};
use coda_ui::style::{UI, UI_MED};
use rune::{El, TextEdit, Tx, col, el, icon, row, secret_input, text};
use rune_kit::{ButtonVariant, TextInput};

use crate::palette::kit;
use crate::App;

pub(crate) fn view(s: &App, p: &Pal, size: (f32, f32)) -> El {
    let d = slot(s);
    let pending = d
        .pending_import
        .as_ref()
        .map(|providers| providers.iter().map(|provider| provider.models.len()).sum())
        .unwrap_or(0);
    let w = 620.0_f32.min((size.0 - 48.0).max(280.0));
    let h = (size.1 - 96.0).max(320.0).min(640.0);
    let scrim = el()
        .key("model-settings-scrim")
        .absolute(0.0, 0.0)
        .w_full()
        .h_full()
        .fill(p.scrim);
    let panel = col()
        .key("model-settings")
        .w(w)
        .h(h)
        .radius(12.0)
        .fill(p.bg_base)
        .elevate(p.overlay)
        .child(header(p))
        .child(tabs(d, p))
        .child(match d.tab {
            Tab::Mine => mine(d, p),
            Tab::Add => add(s, p),
            Tab::Custom => custom(d, p),
        })
        .children(footer(d, p));
    let layer = col()
        .key("model-settings-layer")
        .absolute(0.0, 0.0)
        .w_full()
        .h_full()
        .center()
        .child(scrim)
        .child(panel);
    if pending > 0 {
        layer.child(confirm(p, pending))
    } else {
        layer
    }
}

fn header(p: &Pal) -> El {
    row()
        .key("model-settings-header")
        .w_full()
        .h(48.0)
        .pl(18.0)
        .pr(12.0)
        .gap(8.0)
        .center_y()
        .child(text(t!("dialog.model.configure").to_string()).font(UI_MED).color(p.text).grow(1.0).shrink())
        .child(
            el()
                .key("model-settings-close")
                .role("button")
                .label_static(t!("common.close"))
                .size(24.0, 24.0)
                .radius(6.0)
                .center()
                .hover(p.hover)
                .on_press(|s: &mut App, _: &mut Tx| s.close_settings())
                .child(icon(&rune_theme_opencode::icons::CLOSE, 16.0).color(p.icon_muted)),
        )
}

fn tabs(d: &ModelSettings, p: &Pal) -> El {
    let item = |tab: Tab, words: String, active: bool| {
        row()
            .key(match tab {
                Tab::Mine => "model-settings-tab-mine",
                Tab::Add => "model-settings-tab-add",
                Tab::Custom => "model-settings-tab-custom",
            })
            .role("tab")
            .a11y_selected(active)
            .h(30.0)
            .px(12.0)
            .center_y()
            .radius(7.0)
            .fill(if active { p.pressed } else { rune::Color::TRANSPARENT })
            .hover(p.hover)
            .on_press(move |s: &mut App, _: &mut Tx| slot_mut(s).tab = tab)
            .child(text(words).font(UI).color(if active { p.text } else { p.muted }))
    };
    row()
        .key("model-settings-tabs")
        .w_full()
        .px(12.0)
        .pb(8.0)
        .gap(4.0)
        .child(item(Tab::Mine, t!("rune.modelSettings.tab.mine").to_string(), d.tab == Tab::Mine))
        .child(item(Tab::Add, t!("rune.modelSettings.tab.add").to_string(), d.tab == Tab::Add))
        .child(item(Tab::Custom, t!("rune.modelSettings.tab.custom").to_string(), d.tab == Tab::Custom))
}

fn mine(d: &ModelSettings, p: &Pal) -> El {
    let mut list = col().key("model-settings-list-body").w_full().gap(2.0);
    let count: usize = d.providers.iter().map(|provider| provider.models.len()).sum();
    list = list.child(
        row()
            .key("model-settings-added")
            .w_full()
            .h(32.0)
            .px(18.0)
            .center_y()
            .child(text(t!("rune.modelSettings.added", count = count)).font(UI).color(p.muted).grow(1.0))
            .child(small_button("model-settings-import", t!("rune.modelSettings.import"), p, io::import))
            .child(small_button("model-settings-export", t!("rune.modelSettings.export"), p, io::export))
            .child(small_button("model-settings-new", t!("rune.modelSettings.addProvider"), p, |s, _| start_new(s))),
    );
    match &d.load {
        Load::Loading | Load::Idle => {
            list = list.child(text(t!("common.loading").to_string()).font(UI).color(p.faint).px(18.0).py(24.0));
        }
        Load::Failed(error) => {
            list = list.child(text(error.clone()).font(UI).color(p.danger).wrap().px(18.0).py(12.0));
        }
        Load::Ready if count == 0 => {
            list = list.child(text(t!("rune.modelSettings.empty").to_string()).font(UI).color(p.faint).wrap().px(18.0).py(24.0));
        }
        Load::Ready => {
            for provider in &d.providers {
                for model in &provider.models {
                    let pid = provider.id.clone();
                    let edit_pid = pid.clone();
                    let mid = model.id.clone();
                    list = list.child(
                        row()
                            .key(format!("model-settings-model-{}-{}", provider.id, model.id))
                            .w_full()
                            .min_h(52.0)
                            .px(18.0)
                            .py(6.0)
                            .gap(8.0)
                            .center_y()
                            .hover(p.hover)
                            .child(
                                col()
                                    .grow(1.0)
                                    .shrink()
                                    .min_w(0.0)
                                    .gap(2.0)
                                    .child(text(model.name.clone()).font(UI).color(p.text).truncate())
                                    .child(
                                        text(format!("{} / {}", provider.name, model.id))
                                            .font(coda_ui::style::UI_SMALL)
                                            .color(p.faint)
                                            .truncate(),
                                    ),
                            )
                            .child(small_button("model-settings-edit", t!("common.edit"), p, move |s, _| {
                                start_edit(s, &edit_pid);
                            }))
                            .child(small_button("model-settings-delete", t!("common.delete"), p, move |s, _| {
                                delete_model(s, &pid, &mid);
                            })),
                    );
                }
            }
        }
    }
    scroll(p, "model-settings-list", list)
}

fn confirm(p: &Pal, count: usize) -> El {
    let k = kit(p);
    el()
        .key("model-settings-import-confirm")
        .absolute(0.0, 0.0)
        .w_full()
        .h_full()
        .center()
        .fill(p.scrim)
        .child(
            col()
                .w(380.0)
                .radius(12.0)
                .fill(p.bg_base)
                .elevate(p.overlay)
                .padding(18.0)
                .gap(12.0)
                .child(text(t!("rune.modelSettings.importConfirmTitle").to_string()).font(UI_MED).color(p.text))
                .child(
                    text(t!("rune.modelSettings.importConfirmBody", count = count).to_string())
                        .font(UI)
                        .color(p.muted)
                        .wrap(),
                )
                .child(
                    row()
                        .w_full()
                        .justify_end()
                        .gap(8.0)
                        .child(
                            crate::widgets::button(t!("common.cancel"), ButtonVariant::Neutral)
                                .on_press(|s: &mut App, _: &mut Tx| slot_mut(s).pending_import = None)
                                .build(&k)
                                .key("model-settings-import-cancel"),
                        )
                        .child(
                            crate::widgets::button(t!("rune.modelSettings.replace"), ButtonVariant::Danger)
                                .on_press(|s: &mut App, _: &mut Tx| io::confirm(s, ImportMode::Replace))
                                .build(&k)
                                .key("model-settings-import-replace"),
                        )
                        .child(
                            crate::widgets::button(t!("rune.modelSettings.merge"), ButtonVariant::Contrast)
                                .on_press(|s: &mut App, _: &mut Tx| io::confirm(s, ImportMode::Merge))
                                .build(&k)
                                .key("model-settings-import-merge"),
                        ),
                ),
        )
}

fn add(s: &App, p: &Pal) -> El {
    let viewport = col().w_full().grow(1.0).shrink().min_h(0.0).scroll_fade(rune::ScrollFade::feather(16.0));
    let page = crate::settings::pages::providers::view(s, p);
    let scroll = coda_ui::scroller::scroller("model-settings-add-scroll").build::<App>(p, viewport, page);
    col().key("model-settings-add").w_full().grow(1.0).min_h(0.0).px(14.0).child(scroll)
}

fn custom(d: &ModelSettings, p: &Pal) -> El {
    let k = kit(p);
    let field = |key: &str, edit: &TextEdit, placeholder: &str, which: fn(&mut App) -> &mut TextEdit| {
        TextInput::new(edit)
            .large()
            .width(None)
            .placeholder(placeholder.to_owned())
            .label(placeholder.to_owned())
            .on_edit(move |s: &mut App| which(s))
            .build(&k)
            .key(key.to_owned())
    };
    let mut body = col().key("model-settings-form").w_full().px(18.0).py(8.0).gap(12.0);
    body = body.child(
        col()
            .w_full()
            .gap(6.0)
            .child(text(t!("rune.modelSettings.name").to_string()).font(UI).color(p.muted))
            .child(field("model-settings-name", &d.name, &t!("rune.modelSettings.namePlaceholder"), |s| &mut slot_mut(s).name)),
    );
    body = body.child(
        col()
            .w_full()
            .gap(6.0)
            .child(text(t!("rune.modelSettings.baseUrl").to_string()).font(UI).color(p.muted))
            .child(field("model-settings-base-url", &d.base_url, &t!("rune.modelSettings.baseUrlPlaceholder"), |s| {
                &mut slot_mut(s).base_url
            })),
    );
    body = body.child(
        col()
            .w_full()
            .gap(6.0)
            .child(text(t!("rune.modelSettings.apiKey").to_string()).font(UI).color(p.muted))
            .child(
                row()
                    .key("model-settings-api-key")
                    .h(34.0)
                    .w_full()
                    .px(10.0)
                    .radius(8.0)
                    .border(1.0, p.border)
                    .center_y()
                    .child(
                        secret_input(&d.api_key, UI)
                            .grow(1.0)
                            .shrink()
                            .min_w(0.0)
                            .color(p.text)
                            .caret(p.text, p.selection)
                            .on_secret_edit(|s: &mut App| &mut slot_mut(s).api_key),
                    ),
            ),
    );
    body = body.child(
        row()
            .w_full()
            .gap(8.0)
            .child(
                crate::widgets::button(
                    if d.busy == Busy::Fetching { t!("rune.modelSettings.fetching") } else { t!("rune.modelSettings.fetch") },
                    ButtonVariant::Neutral,
                )
                .disabled(d.busy != Busy::Idle)
                .on_press(|s: &mut App, _: &mut Tx| fetch_models(s))
                .build(&k)
                .key("model-settings-fetch"),
            )
            .child(grow_spacer()),
    );
    if !d.remote.is_empty() {
        body = body.child(
            row()
                .w_full()
                .h(24.0)
                .center_y()
                .gap(8.0)
                .child(
                    text(t!("rune.modelSettings.choose", count = d.checked.len()))
                        .font(UI)
                        .color(p.muted)
                        .grow(1.0),
                )
                .child(small_button("model-settings-all", t!("rune.modelSettings.selectAll"), p, |s, _| {
                    let all: BTreeSet<String> = slot(s).remote.iter().map(|model| model.id.clone()).collect();
                    if slot(s).checked.len() == all.len() { slot_mut(s).checked.clear(); } else { slot_mut(s).checked = all; }
                })),
        );
        let mut rows = col().w_full().gap(1.0);
        for model in &d.remote {
            let id = model.id.clone();
            let checked = d.checked.contains(&id);
            let label = model.name.clone();
            rows = rows.child(
                row()
                    .key(format!("model-settings-pick-{}", model.id))
                    .w_full()
                    .h(28.0)
                    .gap(8.0)
                    .center_y()
                    .radius(6.0)
                    .hover(p.hover)
                    .on_press(move |s: &mut App, _: &mut Tx| {
                        if !slot_mut(s).checked.remove(&id) {
                            slot_mut(s).checked.insert(id.clone());
                        }
                    })
                    .child(checkbox(checked, p))
                    .child(text(label).font(UI).color(p.text).grow(1.0).shrink().min_w(0.0).truncate()),
            );
        }
        body = body.child(el().key("model-settings-picks").w_full().h(180.0).child(scroll(p, "model-settings-picks-list", rows)));
    }
    body = body.child(
        row()
            .w_full()
            .gap(8.0)
            .center_y()
            .child(
                el()
                    .grow(1.0)
                    .shrink()
                    .min_w(0.0)
                    .child(field("model-settings-manual", &d.manual, &t!("rune.modelSettings.manualPlaceholder"), |s| {
                        &mut slot_mut(s).manual
                    })),
            )
            .child(
                crate::widgets::button(t!("rune.modelSettings.add"), ButtonVariant::Neutral)
                    .on_press(|s: &mut App, _: &mut Tx| add_manual(s))
                    .build(&k)
                    .key("model-settings-add"),
            ),
    );
    scroll(p, "model-settings-custom", body)
}

fn footer(d: &ModelSettings, p: &Pal) -> Option<El> {
    if d.tab != Tab::Custom && d.error.is_none() && d.status.is_none() {
        return None;
    }
    let mut row = row().key("model-settings-footer").w_full().min_h(52.0).px(18.0).gap(8.0).center_y();
    if let Some(error) = &d.error {
        row = row.child(text(error.clone()).font(UI).color(p.danger).wrap().grow(1.0).shrink().min_w(0.0));
    } else if let Some(status) = &d.status {
        row = row.child(text(status.clone()).font(UI).color(p.muted).grow(1.0).shrink().min_w(0.0));
    } else {
        row = row.child(grow_spacer());
    }
    if d.tab == Tab::Custom {
        let k = kit(p);
        let save = crate::widgets::button(
            if d.busy == Busy::Saving { t!("rune.modelSettings.saving") } else { t!("rune.modelSettings.save") },
            ButtonVariant::Contrast,
        )
        .disabled(d.busy != Busy::Idle)
        .on_press(|s: &mut App, _: &mut Tx| save(s))
        .build(&k)
        .key("model-settings-save");
        row = row.child(save);
    }
    Some(row)
}

fn small_button(
    key: &'static str,
    words: impl Into<String>,
    p: &Pal,
    on: impl Fn(&mut App, &mut Tx) + 'static,
) -> El {
    let words = words.into();
    row()
        .key(key)
        .role("button")
        .label(words.clone())
        .h(26.0)
        .px(8.0)
        .radius(6.0)
        .center_y()
        .hover(p.hover)
        .on_press(move |s: &mut App, tx: &mut Tx| on(s, tx))
        .child(text(words).font(UI).color(p.muted))
}

fn checkbox(on: bool, p: &Pal) -> El {
    el()
        .size(14.0, 14.0)
        .radius(3.0)
        .border(1.0, if on { p.accent } else { p.border })
        .fill(if on { p.accent } else { rune::Color::TRANSPARENT })
        .center()
        .children(on.then(|| icon(&rune_theme_opencode::icons::CHECK, 10.0).color(p.bg_base)))
}

fn grow_spacer() -> El {
    el().grow(1.0)
}

fn scroll(p: &Pal, key: &str, content: El) -> El {
    let viewport = col().w_full().grow(1.0).shrink().min_h(0.0).scroll_fade(rune::ScrollFade::feather(16.0));
    coda_ui::scroller::scroller(key).build::<App>(p, viewport, content)
}
