use super::*;

/// Untracked inputs shared between `draft` and its nested `draft-composer` region.
pub(super) fn composer_stamp(s: &App, p: &Pal) -> u64 {
    use std::hash::{Hash, Hasher};
    let mut h = std::hash::DefaultHasher::new();
    (
        super::shell_region_stamp(p),
        session_view::style::dock_w().to_bits(),
        (s.narrow(), s.layout.narrow.sm()),
        crate::speech::listening(s),
        super::project_servers_stamp(),
        (
            crate::plugin_host::composer_surfaces_version(s),
            crate::plugin_host::ui::tooltip::slot_version_any(s, &["pill:"]),
            crate::plugin_host::services::composer_state::ghost_version(s),
        ),
        (
            s.kernel.slots.version(&crate::egg::EGG),
            s.kernel.slots.version(&crate::new_worktree::NEW_WORKTREE),
            super::draft_location::used_state(),
            s.sidebar_inbox.branches.version(),
            s.draft_project().is_some_and(|proj| coda_kit::model::project_git(&proj.id)),
        ),
        super::composer::selected_model_badge(s),
        // Stamp `s.composer` via O(1) `(Tracked::id, Tracked::version)` (matching `composer.rs:141`).
        (
            rune::Tracked::id(&s.composer),
            rune::Tracked::version(&s.composer),
            super::composer::composer_launch_token(s),
        ),
    )
        .hash(&mut h);
    h.finish()
}

/// The new-session page, as Desktop's `new-session/view.tsx`: the wordmark about a quarter of
/// the way down, the composer 32 below it with where the session will start under that, and the
/// wordmark's Easter egg (`egg`) about them while it's out.
/// `panel_sz`: the panel's `(width, height)` last frame, so Frame 1 positions the wordmark at
/// exact `25.375%` without waiting a frame for `layout_with("draft")` (preventing any mid-fade jump).
pub(crate) fn draft_page(s: &App, p: &Pal, panel_sz: (f32, f32)) -> El {
    let _ = panel_sz;
    // A server that refused our credentials or runs an incompatible version covers the draft
    // (`new-session/route.tsx:42-102`); one that's away leaves it mounted and editable.
    if let Route::Draft(id) = &*s.route
        && let Some(tab) = s.tab(id)
        && let Some(cover) = super::server_unavailable::cover(&tab.server)
    {
        return col()
            .key("draft")
            .transition(rune::Transition::none())
            .grow(1.0)
            .w_full()
            .child(super::server_unavailable::panel(p, cover, &tab.server, Some(id)));
    }
    // Coda's new-session view has no wordmark; the composer sits in the open column.
    let above_h: Option<f32> = None;
    // Coda's new session keeps only the composer; no project/branch/path bar below it.
    let wrap = rune::region_with("draft-composer", composer_stamp(s, p), || {
        #[cfg(not(target_arch = "wasm32"))]
        {
            let egg = s.kernel.slots.untracked(&crate::egg::EGG).live.is_some();
            let composer = crate::egg::view::composer_part(s, composer(s, p).max_w(880.0));
            let composer = if egg { composer.paint_order(1) } else { composer };
            let wrap = col()
                .key("draft-composer")
                .w_full()
                .mt(32.0)
                .gap(4.0)
                .child(composer)
                .child(super::draft_location::location(s, p, false).max_w(880.0))
                .children(crate::egg::view::front(s));
            crate::egg::view::composer_wrap(s, wrap)
        }
        #[cfg(target_arch = "wasm32")]
        col()
            .key("draft-composer")
            .w_full()
            .mt(32.0)
            .gap(4.0)
            .child(composer(s, p).max_w(880.0))
            .child(super::draft_location::location(s, p, false).max_w(880.0))
    });
    let after = crate::plugin_host::draft_composer_after_slots(s, p);
    let content = col()
        .key("draft-content")
        .w_full()
        .max_w(880.0)
        .child(wrap)
        .children((!after.is_empty()).then(|| col().key("plugin-draft-composer-after").w_full().mt(12.0).gap(8.0).children(after)));
    let above = match above_h {
        Some(h) => el().key("above").h(h).shrink(),
        None => el().key("above").grow(0.3),
    };
    // Cut the outgoing `Route::Draft` root on frame 0 (`Transition::none()`) so the wordmark and
    // location footer never ghost behind the descending composer; `capture_launch` and
    // `match_elements` run before `retire_removed_nodes`, so the prompt launch and editor match
    // still take off cleanly.
    let root = col().key("draft").transition(rune::Transition::none()).grow(1.0).w_full();
    #[cfg(not(target_arch = "wasm32"))]
    let root = root.children(crate::egg::view::under(s).into_iter().flatten());
    let root = root
        .child(row().key("header").h(48.0).pl(14.0).center_y().window_drag().child(collapsed_slot(s)))
        .child(above)
        .child(col().key("draft-column").w_full().px(24.0).center().child(content))
        .child(el().key("below").grow(0.7))
        .children(super::home::tip::new_session(s, p));
    #[cfg(not(target_arch = "wasm32"))]
    let root = root.children(crate::egg::view::over(s, p));
    root
}
