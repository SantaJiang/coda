//! Coda's model import and export: the previous desktop's `coda-models.json` file, with each
//! model's provider, endpoint, key and input modalities. Import can replace or merge the models
//! in the config.

use std::collections::BTreeMap;

use coda_i18n::t;
use rune::Tx;
use serde_json::{Value, json};

use super::{Busy, ModelEntry, Provider, Reply, slot, slot_mut};
use crate::App;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum ImportMode {
    Replace,
    Merge,
}

fn file_text(providers: &[Provider]) -> String {
    let models: Vec<Value> = providers
        .iter()
        .flat_map(|provider| {
            provider.models.iter().map(move |model| {
                let input = model
                    .config
                    .pointer("/capabilities/input")
                    .and_then(Value::as_array)
                    .map(|values| {
                        values
                            .iter()
                            .filter_map(Value::as_str)
                            .filter(|value| *value != "text")
                            .map(str::to_owned)
                            .collect::<Vec<_>>()
                    })
                    .unwrap_or_default();
                json!({
                    "name": model.name,
                    "providerID": provider.id,
                    "providerName": provider.name,
                    "modelID": model.id,
                    "baseURL": provider.base_url,
                    "apiKey": provider.api_key,
                    "inputModalities": input,
                })
            })
        })
        .collect();
    serde_json::to_string_pretty(&json!({
        "kind": "coda-models",
        "version": 1,
        "models": models,
    }))
    .map(|mut text| {
        text.push('\n');
        text
    })
    .unwrap_or_default()
}

fn parse(text: &str) -> Result<Vec<Provider>, String> {
    let text = text.trim_start_matches('\u{feff}').trim();
    if text.is_empty() {
        return Err(t!("rune.modelSettings.importEmpty").to_string());
    }
    let value: Value = serde_json::from_str(text).map_err(|_| t!("rune.modelSettings.importInvalid").to_string())?;
    let provider_map = value.get("providers").or_else(|| value.get("provider")).and_then(Value::as_object);
    if value.get("models").is_none() && value.as_array().is_none() && provider_map.is_some() {
        return providers_from_map(provider_map.expect("checked above"));
    }
    let rows = value
        .as_array()
        .cloned()
        .or_else(|| value.get("models").and_then(Value::as_array).cloned())
        .ok_or_else(|| t!("rune.modelSettings.importInvalid").to_string())?;
    let mut providers: Vec<Provider> = Vec::new();
    let mut endpoint_ids: BTreeMap<String, String> = BTreeMap::new();
    for row in rows {
        let Some(model_id) = row.get("modelID").and_then(Value::as_str).map(str::trim).filter(|id| !id.is_empty()) else {
            continue;
        };
        let Some(base_url) = row.get("baseURL").and_then(Value::as_str).map(str::trim).filter(|url| !url.is_empty()) else {
            continue;
        };
        let api_key = row.get("apiKey").and_then(Value::as_str).unwrap_or_default();
        let requested = row.get("providerID").and_then(Value::as_str).unwrap_or_default().trim();
        let provider_name = row.get("providerName").and_then(Value::as_str).unwrap_or(requested);
        let endpoint = format!("{}\0{}", base_url.trim_end_matches('/'), api_key.trim());
        let id = endpoint_ids.get(&endpoint).cloned().unwrap_or_else(|| {
            let base = if requested.is_empty() { super::slug(if provider_name.is_empty() { base_url } else { provider_name }) } else { super::slug(requested) };
            let id = super::unique_id(&providers, &base);
            endpoint_ids.insert(endpoint.clone(), id.clone());
            id
        });
        let name = row.get("name").and_then(Value::as_str).map(str::trim).filter(|name| !name.is_empty()).unwrap_or(model_id);
        let input: Vec<String> = row
            .get("inputModalities")
            .and_then(Value::as_array)
            .map(|values| values.iter().filter_map(Value::as_str).filter(|value| *value != "text").map(str::to_owned).collect())
            .unwrap_or_default();
        let capabilities = if input.is_empty() {
            json!({ "tools": true })
        } else {
            let mut modalities = vec![json!("text")];
            modalities.extend(input.iter().map(|value| json!(value)));
            json!({ "tools": true, "input": modalities })
        };
        let config = json!({ "name": name, "capabilities": capabilities });
        let provider = match providers.iter_mut().find(|provider| provider.id == id) {
            Some(provider) => provider,
            None => {
                providers.push(Provider {
                    id: id.clone(),
                    name: if provider_name.trim().is_empty() { id.clone() } else { provider_name.trim().to_owned() },
                    base_url: base_url.to_owned(),
                    api_key: api_key.to_owned(),
                    package: "aisdk:@ai-sdk/openai-compatible".to_owned(),
                    models: Vec::new(),
                });
                providers.last_mut().expect("provider just pushed")
            }
        };
        if !provider.models.iter().any(|model| model.id == model_id) {
            provider.models.push(ModelEntry { id: model_id.to_owned(), name: name.to_owned(), config });
        }
    }
    if providers.is_empty() {
        return Err(t!("rune.modelSettings.importInvalid").to_string());
    }
    Ok(providers)
}

/// An old Coda provider JSON (`{ "providers": { id: { name, settings, models } } }`, or a single
/// provider object wrapped by the file parser) as managed providers.
fn providers_from_map(map: &serde_json::Map<String, Value>) -> Result<Vec<Provider>, String> {
    let mut out: Vec<Provider> = Vec::new();
    for (id, provider) in map {
        if !provider.is_object() {
            continue;
        }
        let settings = provider.get("settings").or_else(|| provider.get("options"));
        let base_url = settings.and_then(|value| value.get("baseURL")).and_then(Value::as_str).unwrap_or_default();
        if base_url.is_empty() {
            continue;
        }
        let api_key = settings.and_then(|value| value.get("apiKey")).and_then(Value::as_str).unwrap_or_default();
        let name = provider.get("name").and_then(Value::as_str).unwrap_or(id).to_owned();
        let models: Vec<ModelEntry> = provider
            .get("models")
            .and_then(Value::as_object)
            .map(|rows| {
                rows.iter()
                    .map(|(model, config)| {
                        let name = config.get("name").and_then(Value::as_str).unwrap_or(model);
                        ModelEntry { id: model.clone(), name: name.to_owned(), config: config.clone() }
                    })
                    .collect()
            })
            .unwrap_or_default();
        if models.is_empty() {
            continue;
        }
        let package = provider
            .get("package")
            .or_else(|| provider.get("npm"))
            .and_then(Value::as_str)
            .map(super::package_spec)
            .unwrap_or_else(|| "aisdk:@ai-sdk/openai-compatible".to_owned());
        out.push(Provider {
            id: id.clone(),
            name,
            base_url: base_url.to_owned(),
            api_key: api_key.to_owned(),
            package,
            models,
        });
    }
    if out.is_empty() {
        return Err(t!("rune.modelSettings.importInvalid").to_string());
    }
    Ok(out)
}

fn merge(current: &[Provider], incoming: Vec<Provider>) -> Vec<Provider> {
    let mut out = current.to_vec();
    for provider in incoming {
        let endpoint = format!("{}\0{}", provider.base_url.trim_end_matches('/'), provider.api_key.trim());
        let same_endpoint = out.iter().find(|existing| {
            format!("{}\0{}", existing.base_url.trim_end_matches('/'), existing.api_key.trim()) == endpoint
        });
        let id = same_endpoint.map(|existing| existing.id.clone()).unwrap_or_else(|| super::unique_id(&out, &provider.id));
        let target = match out.iter_mut().find(|existing| existing.id == id) {
            Some(existing) => existing,
            None => {
                out.push(Provider {
                    id: id.clone(),
                    name: provider.name.clone(),
                    base_url: provider.base_url.clone(),
                    api_key: provider.api_key.clone(),
                    package: provider.package.clone(),
                    models: Vec::new(),
                });
                out.last_mut().expect("provider just pushed")
            }
        };
        for model in provider.models {
            match target.models.iter_mut().find(|existing| existing.id == model.id) {
                Some(existing) => *existing = model,
                None => target.models.push(model),
            }
        }
    }
    out
}

fn patch(providers: &[Provider]) -> Value {
    let mut map = serde_json::Map::new();
    for provider in providers {
        let mut models = serde_json::Map::new();
        for model in &provider.models {
            models.insert(model.id.clone(), model.config.clone());
        }
        map.insert(
            provider.id.clone(),
            json!({
                "name": provider.name,
                "package": provider.package,
                "settings": { "baseURL": provider.base_url, "apiKey": provider.api_key },
                "models": models,
            }),
        );
    }
    json!({ "providers": map })
}

fn apply(s: &mut App, providers: Vec<Provider>, mode: ImportMode) {
    let merged = match mode {
        ImportMode::Replace => providers,
        ImportMode::Merge => merge(&slot(s).providers, providers),
    };
    let current: Vec<String> = slot(s).providers.iter().map(|provider| provider.id.clone()).collect();
    let keep: Vec<String> = merged.iter().map(|provider| provider.id.clone()).collect();
    let remove: Vec<String> = current.into_iter().filter(|id| !keep.contains(id)).collect();
    let mut body = patch(&merged);
    if mode == ImportMode::Replace && !remove.is_empty() {
        body["providerRemove"] = json!(remove);
    }
    let Some(server) = s.live_server_cloned() else {
        slot_mut(s).error = Some(t!("rune.modelSettings.serverOffline").to_string());
        return;
    };
    let (tx, rx) = std::sync::mpsc::channel();
    let waker = (*s.waker).clone();
    {
        let d = slot_mut(s);
        d.busy = Busy::Saving;
        d.error = None;
        d.pending_import = None;
        d.rx = Some(rx);
    }
    let _ = rune::task::spawn("model-settings-import", move || {
        let result = server
            .write("PATCH", "/api/experimental/config", Some(body))
            .map(|_| ())
            .map_err(|error| error.to_string());
        let _ = tx.send(Reply::Imported(result));
        if let Some(waker) = waker {
            waker();
        }
    });
}

#[cfg(not(target_arch = "wasm32"))]
pub(super) fn export(s: &mut App, tx: &mut Tx) {
    use rune::FileDialogOptions;
    let text = file_text(&slot(s).providers);
    if text.is_empty() {
        return;
    }
    let options = FileDialogOptions {
        title: t!("rune.modelSettings.exportTitle").to_string(),
        directory: crate::dirs::downloads(),
        file_name: Some("coda-models.json".to_owned()),
        filters: vec![(t!("rune.modelSettings.fileFilter").to_string(), vec!["json".to_owned()])],
        add_to_recent: false,
        ..Default::default()
    };
    tx.save_file(options, move |s: &mut App, answer, _: &mut Tx| {
        let result = match answer {
            Ok(Some(path)) => std::fs::write(&path, &text).map_err(|error| error.to_string()),
            Ok(None) => return,
            Err(error) => Err(error.to_string()),
        };
        match result {
            Ok(()) => slot_mut(s).status = Some(t!("rune.modelSettings.exported").to_string()),
            Err(error) => slot_mut(s).error = Some(error),
        }
    });
}

#[cfg(target_arch = "wasm32")]
pub(super) fn export(s: &mut App, _: &mut Tx) {
    slot_mut(s).error = Some(t!("rune.modelSettings.exportUnavailable").to_string());
}

#[cfg(not(target_arch = "wasm32"))]
pub(super) fn import(_s: &mut App, tx: &mut Tx) {
    use rune::FileDialogOptions;
    let options = FileDialogOptions {
        title: t!("rune.modelSettings.importTitle").to_string(),
        directory: crate::dirs::downloads(),
        filters: vec![(t!("rune.modelSettings.fileFilter").to_string(), vec!["json".to_owned()])],
        add_to_recent: false,
        ..Default::default()
    };
    tx.open_file(options, move |s: &mut App, answer, _: &mut Tx| {
        let text = match answer {
            Ok(Some(path)) => match std::fs::read_to_string(path) {
                Ok(text) => text,
                Err(error) => {
                    slot_mut(s).error = Some(error.to_string());
                    return;
                }
            },
            Ok(None) => return,
            Err(error) => {
                slot_mut(s).error = Some(error.to_string());
                return;
            }
        };
        let providers = match parse(&text) {
            Ok(providers) => providers,
            Err(error) => {
                slot_mut(s).error = Some(error);
                return;
            }
        };
        if slot(s).providers.is_empty() {
            apply(s, providers, ImportMode::Replace);
        } else {
            slot_mut(s).pending_import = Some(providers);
        }
    });
}

#[cfg(target_arch = "wasm32")]
pub(super) fn import(s: &mut App, _: &mut Tx) {
    slot_mut(s).error = Some(t!("rune.modelSettings.importUnavailable").to_string());
}

/// The confirm dialog's choice.
pub(super) fn confirm(s: &mut App, mode: ImportMode) {
    let Some(providers) = slot_mut(s).pending_import.take() else { return };
    apply(s, providers, mode);
}
