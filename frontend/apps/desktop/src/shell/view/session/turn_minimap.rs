//! Coda's TurnMinimap: one mark per prompt on the session's right edge. A mark's width follows
//! its prompt's length; the one in view is widest. Pressing a mark puts that prompt at the top of
//! the timeline through `message_nav`, the same path Previous/Next message takes.

use coda_kit::model::Message;
use coda_ui::palette::Pal;
use rune::{El, Tx, col, el, row};

use crate::message_nav::MessageNavHost as _;
use crate::App;

/// The rail's width, as Coda's `RAIL_WIDTH`: room for the widest bar and its air.
const RAIL_W: f32 = 44.0;
const INSET: f32 = 4.0;

pub(super) fn view(s: &App, p: &Pal, sid: &str) -> El {
    let ids = crate::message_nav::prompt_ids(s, sid);
    if ids.is_empty() {
        return col().key("turn-minimap").size(0.0, 0.0).inert();
    }
    let mut snippets: std::collections::HashMap<String, String> = std::collections::HashMap::new();
    if let Some(t) = s.transcript(sid) {
        for m in &t.messages {
            if let Message::User { id, text } = m {
                snippets.insert(id.as_str().to_owned(), text.as_cow().into_owned());
            }
        }
    }
    let active = match &s.kernel.slots.untracked(&crate::message_nav::MESSAGE_NAV).cursor {
        crate::message_nav::Cursor::Selected { prompt, .. } => Some(prompt.as_str()),
        crate::message_nav::Cursor::None => None,
    };
    let active = active.or_else(|| ids.last().map(String::as_str));
    let area_h = rune::memo::layout_with("timeline-area", |r| r[3]).unwrap_or(600.0);
    let slot = (area_h * 0.6 / ids.len() as f32).clamp(2.0, 10.0);
    let marks = ids
        .iter()
        .enumerate()
        .fold(col().key("turn-minimap-marks").w_full().justify_center(), |marks, (i, id)| {
            let snippet = snippets.get(id.as_str()).map(String::as_str).unwrap_or("").trim().replace('\n', " ");
            let short = snippet.chars().take(80).collect::<String>();
            let current = active == Some(id.as_str());
            let width = if current { 22.0 } else { 10.0 + (snippet.chars().count() as f32 / 50.0).min(6.0) };
            let bar = el()
                .key("bar")
                .h(3.0)
                .w(width)
                .radius(1.5)
                .fill(if current { p.text } else { p.icon_muted });
            let jump = id.clone();
            let session = sid.to_owned();
            marks.child(
                row()
                    .key(format!("turn-mark-{i}"))
                    .role("button")
                    .label(if short.is_empty() { format!("{}", i + 1) } else { short.clone() })
                    .help(short.clone())
                    .w_full()
                    .h(slot)
                    .pr(INSET)
                    .justify_end()
                    .center_y()
                    .hover(p.hover)
                    .on_press(move |s: &mut App, tx: &mut Tx| {
                        crate::message_nav::jump_to(s, &session, &jump, tx);
                    })
                    .child(bar),
            )
        });
    col()
        .key("turn-minimap")
        .pin(None, Some(0.0), Some(8.0), Some(0.0))
        .w(RAIL_W)
        .justify_center()
        .child(marks)
}

