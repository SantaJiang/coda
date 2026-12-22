//! Sidebar hover-peek trigger zones and header/titlebar toggle button (`sidebar-peek.ts`,
//! `sidebar-toggle.tsx`), extracted from `sidebar.rs` to keep the sidebar module under the file cap.

use super::*;
use crate::layout_state::PeekEvent;

/// The peek's edge zone starts this far below the sidebar's top, clear of the traffic lights
/// (`sidebar-peek.ts`); the corridor reaches this far past the sidebar.
const EDGE_TOP: f32 = 56.0;
pub(super) const CORRIDOR: f32 = 15.0;

/// How far in from the window's start the pointer must be for the sidebar to peek. Desktop's
/// 24 (its 8pt gutter and 16 more) caught passes to the panel's first column.
const PEEK_EDGE: f32 = 6.0;
/// How long the pointer rests there first (Desktop's 40 ms).
pub const PEEK_DELAY: f32 = 0.08;
/// The slide in's and the slide out's springs, with no bounce (Desktop's 0.18 s both ways).
pub const PEEK_IN: f32 = 0.18;
pub const PEEK_OUT: f32 = 0.13;
/// The shadow along the peek's end edge: its strength, and the soft layer's blur.
pub const PEEK_SHADOW: f32 = 1.8;
pub const PEEK_SHADOW_BLUR: f32 = 28.0;

/// The hover peek's two zones (`sidebar-peek.ts`): resting at the window's start edge slides
/// the closed sidebar out over the panel (see `sidebar`), and straying past the corridor over
/// it and the toggle sends it back. They only read where the pointer is, never taking a press,
/// and stay mounted with the sidebar, open or closed, so neither misses an enter or a leave. The
/// window draws them first, under the sidebar: on top, a right-click on a row found them, not
/// the row, and opened no menu.
pub(crate) fn peek(s: &App) -> Vec<El> {
    if !s.shows_sidebar() {
        return vec![];
    }
    let chrome = chrome();
    let edge = el()
        .key("peek-edge")
        .pin(Some(0.0), Some(chrome.top() + EDGE_TOP), None, Some(0.0))
        .w(PEEK_EDGE)
        .on_hover_change(|s: &mut App, inside, tx: &mut Tx| {
            tx.live_only();
            let can_peek = !*s.sidebar_open && can_peek(s);
            s.queue_peek(PeekEvent::Edge { inside, can_peek, held: held(s) }, tx);
        });
    let corridor_w = surface_width(s) + CORRIDOR;
    let mut corridor = el()
        .key("peek-corridor")
        .pin(Some(0.0), Some(chrome.row_h), None, Some(0.0))
        .w(corridor_w)
        .on_hover_change(|s: &mut App, inside, tx: &mut Tx| {
            tx.live_only();
            s.queue_peek(PeekEvent::Corridor { inside, held: held(s) }, tx);
        });
    if *s.sidebar_open && matches!(*s.gestures.sidebar_drag, Resize::Dragging(_)) {
        let lv = s.kernel.slots.untracked(&SIDEBAR_LIVE);
        lv.corridor_w.snap(corridor_w);
        corridor = corridor.live_width(&lv.corridor_w);
    }
    vec![edge, corridor]
}

/// A menu or a rename holds an open peek.
fn held(s: &App) -> bool {
    s.popup.is_open()
        || s.kernel.slots.get(&crate::session_menu::MENUS).renaming().is_some()
        || crate::tabs::sections::state(s).naming.editing().is_some()
}

/// Nothing holds the pointer elsewhere: no drag, resize or menu.
fn can_peek(s: &App) -> bool {
    !s.popup.is_open()
        && s.gestures.tab_drag.dragging().is_none()
        && !crate::tabs::sections::state(s).drag.is_gesture()
        && matches!(*s.gestures.sidebar_drag, Resize::Idle)
        && s.kernel.slots.get(&crate::session_menu::MENUS).confirming().is_none()
        && !selection::confirming_delete(s)
}
