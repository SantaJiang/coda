//! Coda's model settings, as the previous desktop's `ModelSettings`: a compact dialog with the
//! person's own providers and a URL + API key form that lists the endpoint's models. It replaces
//! Rune's full Settings page for "Configure models"; nothing here opens the advanced settings.

use std::collections::BTreeSet;
use std::sync::mpsc::{self, Receiver, TryRecvError};

use coda_i18n::t;
use coda_kernel::Slot;
use rune::{SecretInput, TextEdit};
use serde_json::{Value, json};

use crate::App;

mod io;
mod view;
pub(crate) use view::view;

pub(crate) static MODEL_SETTINGS: Slot<ModelSettings> = Slot::new();

/// A provider from the config's `providers` (or legacy `provider`) map with its models.
#[derive(Clone, Debug)]
struct Provider {
    id: String,
    name: String,
    base_url: String,
    api_key: String,
    package: String,
    models: Vec<ModelEntry>,
}

#[derive(Clone, Debug)]
struct ModelEntry {
    id: String,
    name: String,
    /// The model's config object as written, so an edit does not drop its other settings.
    config: Value,
}

#[derive(Clone, Debug)]
struct RemoteModel {
    id: String,
    name: String,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(crate) enum Tab {
    #[default]
    Mine,
    Add,
    Custom,
}

#[derive(Clone, Debug, Default)]
enum Load {
    #[default]
    Idle,
    Loading,
    Ready,
    Failed(String),
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
enum Busy {
    #[default]
    Idle,
    Fetching,
    Saving,
}

enum Reply {
    Loaded(Result<(Value, Value), String>),
    Fetched(Result<Vec<RemoteModel>, String>),
    Saved(Result<(), String>),
    Changed(Result<(), String>),
    Imported(Result<(), String>),
}

pub(crate) struct ModelSettings {
    pub(crate) open: bool,
    tab: Tab,
    load: Load,
    providers: Vec<Provider>,
    edit: Option<String>,
    name: TextEdit,
    base_url: TextEdit,
    api_key: SecretInput,
    remote: Vec<RemoteModel>,
    checked: BTreeSet<String>,
    manual: TextEdit,
    busy: Busy,
    error: Option<String>,
    status: Option<String>,
    /// An import waiting for Replace or Merge.
    pending_import: Option<Vec<Provider>>,
    rx: Option<Receiver<Reply>>,
}

impl Default for ModelSettings {
    fn default() -> Self {
        Self {
            open: false,
            tab: Tab::Mine,
            load: Load::Idle,
            providers: Vec::new(),
            edit: None,
            name: TextEdit::new(""),
            base_url: TextEdit::new(""),
            api_key: SecretInput::default(),
            remote: Vec::new(),
            checked: BTreeSet::new(),
            manual: TextEdit::new(""),
            busy: Busy::Idle,
            error: None,
            status: None,
            pending_import: None,
            rx: None,
        }
    }
}

fn slot(s: &App) -> &ModelSettings {
    s.kernel.slots.get(&MODEL_SETTINGS)
}

fn slot_mut(s: &mut App) -> &mut ModelSettings {
    s.kernel.slots.get_mut(&MODEL_SETTINGS)
}

/// Opens Coda's model settings inside the compact settings overlay and loads the config once.
pub(crate) fn open(s: &mut App) {
    s.open_settings();
    let first = {
        let d = slot_mut(s);
        d.open = true;
        d.tab = Tab::Mine;
        d.error = None;
        d.status = None;
        matches!(d.load, Load::Idle | Load::Failed(_))
    };
    if first {
        load(s);
    }
}

fn load(s: &mut App) {
    let Some(server) = s.live_server_cloned() else {
        slot_mut(s).load = Load::Failed(t!("rune.modelSettings.serverOffline").to_string());
        return;
    };
    let (tx, rx) = mpsc::channel();
    let waker = (*s.waker).clone();
    {
        let d = slot_mut(s);
        d.load = Load::Loading;
        d.rx = Some(rx);
    }
    let _ = rune::task::spawn("model-settings-load", move || {
        let result = match (server.get("/api/config"), server.get("/api/provider")) {
            (Ok(config), Ok(providers)) => Ok((config, providers)),
            (Err(error), _) | (_, Err(error)) => Err(error.to_string()),
        };
        let _ = tx.send(Reply::Loaded(result));
        if let Some(waker) = waker {
            waker();
        }
    });
}

/// Applies finished background work. Returns whether the dialog changed.
pub(crate) fn poll(s: &mut App) -> bool {
    let Some(rx) = slot_mut(s).rx.take() else { return false };
    let mut replies = Vec::new();
    loop {
        match rx.try_recv() {
            Ok(reply) => replies.push(reply),
            Err(TryRecvError::Empty) => {
                slot_mut(s).rx = Some(rx);
                break;
            }
            Err(TryRecvError::Disconnected) => break,
        }
    }
    let changed = !replies.is_empty();
    for reply in replies {
        match reply {
            Reply::Loaded(result) => {
                let d = slot_mut(s);
                match result {
                    Ok((config, providers)) => {
                        d.providers = providers_from_config(&config, &providers);
                        d.load = Load::Ready;
                    }
                    Err(error) => d.load = Load::Failed(error),
                }
            }
            Reply::Fetched(result) => {
                let d = slot_mut(s);
                d.busy = Busy::Idle;
                match result {
                    Ok(models) if models.is_empty() => {
                        d.error = Some(t!("rune.modelSettings.noModels").to_string());
                    }
                    Ok(models) => {
                        d.remote = models;
                        d.error = None;
                    }
                    Err(error) => d.error = Some(error),
                }
            }
            Reply::Saved(result) => {
                let d = slot_mut(s);
                d.busy = Busy::Idle;
                match result {
                    Ok(()) => {
                        d.open = false;
                        d.error = None;
                        s.close_settings();
                        s.composer_ext.pickers.clear_items_cache();
                    }
                    Err(error) => d.error = Some(error),
                }
            }
            Reply::Changed(result) => {
                let d = slot_mut(s);
                d.busy = Busy::Idle;
                match result {
                    Ok(()) => {
                        d.error = None;
                        d.status = Some(t!("rune.modelSettings.deleted").to_string());
                        s.composer_ext.pickers.clear_items_cache();
                        load(s);
                    }
                    Err(error) => d.error = Some(error),
                }
            }
            Reply::Imported(result) => {
                let d = slot_mut(s);
                d.busy = Busy::Idle;
                match result {
                    Ok(()) => {
                        d.error = None;
                        d.status = Some(t!("rune.modelSettings.imported").to_string());
                        s.composer_ext.pickers.clear_items_cache();
                        load(s);
                    }
                    Err(error) => d.error = Some(error),
                }
            }
        }
    }
    changed
}

fn providers_from_config(value: &Value, provider_api: &Value) -> Vec<Provider> {
    let mut out: Vec<Provider> = Vec::new();
    let api = provider_api
        .get("data")
        .and_then(Value::as_array)
        .map(|rows| {
            rows.iter()
                .filter_map(|row| row.get("id").and_then(Value::as_str).map(|id| (id.to_owned(), row)))
                .collect::<std::collections::BTreeMap<_, _>>()
        })
        .unwrap_or_default();
    let Some(documents) = value.as_array() else { return out };
    for document in documents {
        let info = &document["info"];
        for key in ["provider", "providers"] {
            let Some(map) = info.get(key).and_then(Value::as_object) else { continue };
            for (id, provider) in map {
                let live = api.get(id.as_str()).copied();
                let live_settings = live.and_then(|live| live.get("settings"));
                let package = provider
                    .get("package")
                    .or_else(|| provider.get("npm"))
                    .and_then(Value::as_str)
                    .or_else(|| live.and_then(|live| live.get("package")).and_then(Value::as_str))
                    .unwrap_or_default();
                if !package.contains("openai-compatible") {
                    continue;
                }
                let settings = provider.get("settings").or_else(|| provider.get("options")).or(live_settings);
                let base_url = settings
                    .and_then(|value| value.get("baseURL"))
                    .and_then(Value::as_str)
                    .unwrap_or_default();
                if base_url.is_empty() {
                    continue;
                }
                let api_key = settings.and_then(|value| value.get("apiKey")).and_then(Value::as_str).unwrap_or_default();
                let name = provider
                    .get("name")
                    .and_then(Value::as_str)
                    .or_else(|| live.and_then(|live| live.get("name")).and_then(Value::as_str))
                    .unwrap_or(id)
                    .to_owned();
                let models = provider
                    .get("models")
                    .and_then(Value::as_object)
                    .map(|models| {
                        models
                            .iter()
                            .map(|(model, info)| {
                                let name = info.get("name").and_then(Value::as_str).unwrap_or(model);
                                ModelEntry { id: model.clone(), name: name.to_owned(), config: info.clone() }
                            })
                            .collect()
                    })
                    .unwrap_or_default();
                let next = Provider {
                    id: id.clone(),
                    name,
                    base_url: base_url.to_owned(),
                    api_key: api_key.to_owned(),
                    package: package.to_owned(),
                    models,
                };
                match out.iter_mut().find(|item| item.id == *id) {
                    Some(current) => *current = next,
                    None => out.push(next),
                }
            }
        }
    }
    out.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));
    out
}

/// The config's provider package specifier: `aisdk:` marks an AI SDK adapter.
fn package_spec(value: &str) -> String {
    if value.is_empty() || value.contains(':') {
        value.to_owned()
    } else if value.starts_with('@') {
        format!("aisdk:{value}")
    } else {
        value.to_owned()
    }
}

fn slug(value: &str) -> String {
    let mut out = String::new();
    let mut dash = false;
    for ch in value.trim().to_lowercase().chars() {
        if ch.is_ascii_alphanumeric() {
            out.push(ch);
            dash = false;
        } else if !dash && !out.is_empty() {
            out.push('-');
            dash = true;
        }
    }
    while out.ends_with('-') {
        out.pop();
    }
    if out.is_empty() { "custom".to_owned() } else { out }
}

fn unique_id(providers: &[Provider], base: &str) -> String {
    if !providers.iter().any(|provider| provider.id == base) {
        return base.to_owned();
    }
    for suffix in 2.. {
        let id = format!("{base}-{suffix}");
        if !providers.iter().any(|provider| provider.id == id) {
            return id;
        }
    }
    unreachable!()
}

fn start_edit(s: &mut App, id: &str) {
    let Some(provider) = slot(s).providers.iter().find(|provider| provider.id == id).cloned() else { return };
    let d = slot_mut(s);
    d.edit = Some(provider.id.clone());
    d.name = TextEdit::new(&provider.name);
    d.base_url = TextEdit::new(&provider.base_url);
    d.api_key.clear_and_hide();
    if !provider.api_key.is_empty() {
        d.api_key.replace_str(&provider.api_key);
    }
    d.remote = provider.models.iter().map(|model| RemoteModel { id: model.id.clone(), name: model.name.clone() }).collect();
    d.checked = provider.models.iter().map(|model| model.id.clone()).collect();
    d.manual = TextEdit::new("");
    d.error = None;
    d.status = None;
    d.pending_import = None;
    d.tab = Tab::Custom;
}

fn start_new(s: &mut App) {
    let d = slot_mut(s);
    d.edit = None;
    d.name = TextEdit::new("");
    d.base_url = TextEdit::new("");
    d.api_key.clear_and_hide();
    d.remote.clear();
    d.checked.clear();
    d.manual = TextEdit::new("");
    d.error = None;
    d.status = None;
    d.pending_import = None;
    d.tab = Tab::Custom;
}

fn fetch_models(s: &mut App) {
    let base_url = slot(s).base_url.text.trim().to_owned();
    if base_url.is_empty() {
        slot_mut(s).error = Some(t!("rune.modelSettings.needUrl").to_string());
        return;
    }
    let api_key = slot(s).api_key.expose_secret(|key| key.to_owned());
    let checked = slot(s).checked.clone();
    let (tx, rx) = mpsc::channel();
    let waker = (*s.waker).clone();
    {
        let d = slot_mut(s);
        d.busy = Busy::Fetching;
        d.error = None;
        d.status = None;
        d.rx = Some(rx);
    }
    let _ = rune::task::spawn("model-settings-fetch", move || {
        let result = fetch_remote_models(&base_url, &api_key, &checked);
        let _ = tx.send(Reply::Fetched(result));
        if let Some(waker) = waker {
            waker();
        }
    });
}

fn fetch_remote_models(base_url: &str, api_key: &str, checked: &BTreeSet<String>) -> Result<Vec<RemoteModel>, String> {
    let url = format!("{}/models", base_url.trim_end_matches('/'));
    let agent = net_trust::build_agent(net_trust::agent_config().build());
    let key = if api_key.trim().is_empty() { "lm-studio" } else { api_key.trim() };
    let mut response = agent
        .get(&url)
        .header("Authorization", &format!("Bearer {key}"))
        .header("x-api-key", key)
        .header("anthropic-version", "2023-06-01")
        .call()
        .map_err(|error| error.to_string())?;
    let text = response
        .body_mut()
        .with_config()
        .limit(4 * 1024 * 1024)
        .read_to_string()
        .map_err(|error| error.to_string())?;
    let value: Value = serde_json::from_str(&text).map_err(|error| error.to_string())?;
    let rows = value
        .get("data")
        .and_then(Value::as_array)
        .or_else(|| value.get("models").and_then(Value::as_array))
        .cloned()
        .unwrap_or_default();
    let mut out: Vec<RemoteModel> = Vec::new();
    for row in rows {
        let raw = row
            .get("id")
            .or_else(|| row.get("name"))
            .and_then(Value::as_str)
            .unwrap_or_default()
            .trim()
            .trim_start_matches("models/");
        if raw.is_empty() || ignored_model(raw) || out.iter().any(|model| model.id == raw) {
            continue;
        }
        let name = row
            .get("display_name")
            .or_else(|| row.get("name"))
            .and_then(Value::as_str)
            .unwrap_or(raw)
            .trim_start_matches("models/");
        out.push(RemoteModel { id: raw.to_owned(), name: name.to_owned() });
    }
    for id in checked {
        if !out.iter().any(|model| model.id == *id) {
            out.push(RemoteModel { id: id.clone(), name: id.clone() });
        }
    }
    out.sort_by(|a, b| a.id.cmp(&b.id));
    Ok(out)
}

fn ignored_model(id: &str) -> bool {
    let lower = id.to_ascii_lowercase();
    ["embedding", "whisper", "tts", "dall-e", "moderation", "audio", "transcribe", "realtime", "image-edit", "sora"]
        .iter()
        .any(|skip| lower.contains(skip))
}

fn add_manual(s: &mut App) {
    let id = slot(s).manual.text.trim().to_owned();
    if id.is_empty() {
        return;
    }
    let d = slot_mut(s);
    if !d.remote.iter().any(|model| model.id == id) {
        d.remote.push(RemoteModel { id: id.clone(), name: id.clone() });
    }
    d.checked.insert(id);
    d.manual = TextEdit::new("");
}

fn save(s: &mut App) {
    let (base_url, name, api_key, checked, remote, edit, providers) = {
        let d = slot(s);
        (
            d.base_url.text.trim().to_owned(),
            d.name.text.trim().to_owned(),
            d.api_key.expose_secret(|key| key.to_owned()),
            d.checked.clone(),
            d.remote.clone(),
            d.edit.clone(),
            d.providers.clone(),
        )
    };
    if base_url.is_empty() {
        slot_mut(s).error = Some(t!("rune.modelSettings.needUrl").to_string());
        return;
    }
    if checked.is_empty() {
        slot_mut(s).error = Some(t!("rune.modelSettings.needModels").to_string());
        return;
    }
    let id = edit.unwrap_or_else(|| unique_id(&providers, &slug(if name.is_empty() { &base_url } else { &name })));
    let display = if name.is_empty() { id.clone() } else { name };
    let package = providers
        .iter()
        .find(|provider| provider.id == id)
        .map(|provider| package_spec(&provider.package))
        .filter(|package| !package.is_empty())
        .unwrap_or_else(|| "aisdk:@ai-sdk/openai-compatible".to_owned());
    let mut models = serde_json::Map::new();
    for model in &checked {
        let model_name = remote
            .iter()
            .find(|remote| remote.id == *model)
            .map(|remote| remote.name.clone())
            .unwrap_or_else(|| model.clone());
        let saved = providers
            .iter()
            .find(|provider| provider.id == id)
            .and_then(|provider| provider.models.iter().find(|entry| entry.id == *model))
            .map(|entry| entry.config.clone());
        let mut config = saved.and_then(|value| value.as_object().cloned()).unwrap_or_default();
        config.insert("name".to_owned(), json!(model_name));
        config.entry("capabilities").or_insert_with(|| json!({ "tools": true }));
        models.insert(model.clone(), Value::Object(config));
    }
    let Some(server) = s.live_server_cloned() else {
        slot_mut(s).error = Some(t!("rune.modelSettings.serverOffline").to_string());
        return;
    };
    let patch = json!({
        "providers": {
            id.clone(): {
                "name": display,
                "package": package,
                "settings": { "baseURL": base_url, "apiKey": api_key },
                "models": models,
            }
        }
    });
    let (tx, rx) = mpsc::channel();
    let waker = (*s.waker).clone();
    {
        let d = slot_mut(s);
        d.busy = Busy::Saving;
        d.error = None;
        d.status = None;
        d.pending_import = None;
        d.rx = Some(rx);
    }
    let _ = rune::task::spawn("model-settings-save", move || {
        let result = server
            .write("PATCH", "/api/experimental/config", Some(patch))
            .map(|_| ())
            .map_err(|error| error.to_string());
        let _ = tx.send(Reply::Saved(result));
        if let Some(waker) = waker {
            waker();
        }
    });
}

fn delete_model(s: &mut App, provider_id: &str, model_id: &str) {
    let Some(provider) = slot(s).providers.iter().find(|provider| provider.id == provider_id).cloned() else { return };
    let models: Vec<ModelEntry> = provider.models.iter().filter(|model| model.id != model_id).cloned().collect();
    if models.is_empty() {
        delete_provider(s, provider_id);
        return;
    }
    let Some(server) = s.live_server_cloned() else { return };
    let mut map = serde_json::Map::new();
    for model in models {
        map.insert(model.id, model.config);
    }
    let patch = json!({ "providers": { provider.id.clone(): { "models": map } } });
    let (tx, rx) = mpsc::channel();
    let waker = (*s.waker).clone();
    {
        let d = slot_mut(s);
        d.busy = Busy::Saving;
        d.rx = Some(rx);
    }
    let _ = rune::task::spawn("model-settings-delete", move || {
        let result = server
            .write("PATCH", "/api/experimental/config", Some(patch))
            .map(|_| ())
            .map_err(|error| error.to_string());
        let _ = tx.send(Reply::Changed(result));
        if let Some(waker) = waker {
            waker();
        }
    });
}

fn delete_provider(s: &mut App, provider_id: &str) {
    let Some(server) = s.live_server_cloned() else { return };
    let patch = json!({ "providerRemove": [provider_id] });
    let (tx, rx) = mpsc::channel();
    let waker = (*s.waker).clone();
    {
        let d = slot_mut(s);
        d.busy = Busy::Saving;
        d.rx = Some(rx);
    }
    let _ = rune::task::spawn("model-settings-delete", move || {
        let result = server
            .write("PATCH", "/api/experimental/config", Some(patch))
            .map(|_| ())
            .map_err(|error| error.to_string());
        let _ = tx.send(Reply::Changed(result));
        if let Some(waker) = waker {
            waker();
        }
    });
}
