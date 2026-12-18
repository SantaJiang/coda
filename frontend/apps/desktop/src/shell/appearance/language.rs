//! The display language, as Desktop's language provider has it (`runtime/i18n/language.tsx`):
//! Settings › Preferences › Language picks one of Desktop's locales (`coda_i18n::locales`),
//! and until one is picked the system's preferred languages choose (`detectLocale`). A pick
//! switches every window at once: each rebuilds its memoized rows on its next poll.

use rune::Tx;

use crate::App;

/// The locale this window's view last built in.
#[derive(Debug, Default)]
pub struct Applied(Option<usize>);

/// Makes the saved language current, else `--language <id>`, else the system's; a headless run
/// with neither stays in English, so captures don't follow the machine they run on.
pub fn apply(s: &mut App) {
    if let Some(id) = crate::arg("--language") {
        s.settings.language = Some(id);
    }
    let id = match &s.settings.language {
        Some(id) => id.as_str(),
        None if crate::headless() => "en",
        None => coda_i18n::detect(),
    };
    coda_i18n::set_locale(id);
    s.appearance_state.language.0 = Some(coda_i18n::I18N.locale());
    rune::set_labels(label);
    sync_runtime_locale();
}

/// Settings' Language row: saves `id` and switches to it, the macOS menu bar included.
pub fn set(s: &mut App, id: &str) {
    if coda_i18n::locales().iter().all(|l| l.id() != id) {
        return;
    }
    let id = id.to_owned();
    if coda_i18n::set_locale(&id) {
        sync_runtime_locale();
        crate::menubar::refresh();
        crate::windows::wake_all_windows();
    }
    s.change_settings(|x| x.language = Some(id));
}

/// Applies a live `s.settings.language` change (including `None` resetting to the system locale),
/// refreshing runtime labels, the menu bar, memoized views, and waking sibling windows.
pub fn sync_setting(s: &mut App, tx: &mut Tx) {
    let id = match &s.settings.language {
        Some(id) => id.as_str(),
        None if crate::headless() => "en",
        None => coda_i18n::detect(),
    };
    let changed = coda_i18n::set_locale(id);
    sync_runtime_locale();
    crate::menubar::refresh();
    let _ = poll(s, tx);
    if changed {
        crate::windows::wake_all_windows();
    }
}

fn sync_runtime_locale() {
    text_language();
    rune::labels::set_locale(coda_i18n::t!("intl.names.locale"));
    // Rune's native menus (text fields', Windows' window menu, macOS's) read the language's way.
    rune::labels::set_direction(crate::view::ui_direction());
}

fn text_language() {
    rune::text::set_language(Some(coda_i18n::locale().tag()));
}

/// Rune's own words in the chosen language, as Desktop translates them: the text menu's Cut,
/// Copy, Paste and Select All (`desktop.menu.*`, environment.ts), its Spellcheck items
/// (`desktop.contextMenu.*`, spellcheck.ts) and the macOS menu bar's Edit items and menu titles
/// (native/menu.ts), and the dictionaries by Chromium's names for them (`nativeLanguageOptions`),
/// which Rune sorts in `intl.names.locale`. Learn Spelling, No Guesses Found and the app and
/// Window menus' role items stay in English, as Electron's are.
fn label(label: rune::Label<'_>) -> Option<String> {
    let key = match label {
        rune::Label::Language(tag) => return Some(coda_i18n::names::language_name(tag)),
        rune::Label::Cut => coda_i18n::key!("desktop.menu.cut"),
        rune::Label::Copy => coda_i18n::key!("desktop.menu.copy"),
        rune::Label::Paste => coda_i18n::key!("desktop.menu.paste"),
        rune::Label::SelectAll => coda_i18n::key!("desktop.menu.selectAll"),
        rune::Label::Undo => coda_i18n::key!("desktop.menu.undo"),
        rune::Label::Redo => coda_i18n::key!("desktop.menu.redo"),
        rune::Label::Spellcheck => coda_i18n::key!("desktop.contextMenu.spellcheck"),
        rune::Label::SpellcheckLanguages => coda_i18n::key!("desktop.contextMenu.spellcheckLanguages"),
        rune::Label::Menu("File") => coda_i18n::key!("desktop.menu.file"),
        rune::Label::Menu("Edit") => coda_i18n::key!("desktop.menu.edit"),
        rune::Label::Menu("View") => coda_i18n::key!("desktop.menu.view"),
        rune::Label::Menu("Go") => coda_i18n::key!("desktop.menu.go"),
        rune::Label::Menu("Window") => coda_i18n::key!("desktop.menu.window"),
        rune::Label::Menu("Help") => coda_i18n::key!("desktop.menu.help"),
        _ => return None,
    };
    Some(coda_i18n::I18N.text(key).to_owned())
}

/// A switch made in any window: rebuilds this window's memoized subtrees, which keep the strings
/// they were built with.
pub fn poll(s: &mut App, tx: &mut Tx) -> bool {
    let now = coda_i18n::I18N.locale();
    if s.appearance_state.language.0 == Some(now) {
        return false;
    }
    let first = s.appearance_state.language.0.is_none();
    s.appearance_state.language.0 = Some(now);
    if first {
        return false;
    }
    sync_runtime_locale();
    crate::menubar::refresh();
    if s.window.is_settings() {
        tx.set_title(crate::view::settings_window_title());
    }
    tx.invalidate_memos_by_prefix("");
    crate::plugin_host::services::locale_changed(s);
    crate::plugin_host::dormant::locale_changed(s);
    true
}
