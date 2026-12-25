//! The Customize sidebar (Settings › Experimental › Organize vertical sidebar, Customize;
//! `sidebar-customized.tsx`): a Sessions header with View options and New session, then the open
//! tabs and the server's sessions grouped, sorted and filtered (`grouping`), each group's tabs under
//! its header and its other sessions after them, five at a time (ten in one ungrouped list).
//!
//! The tabs are every server's; the sessions that aren't open are those of the server the window
//! works against.

use std::collections::{HashMap, HashSet};

use super::grouping::{self as m, Grouping, Group, Kind, Row, Status, ViewState};
use super::rows::{HEADER, Lead, SessionRow, ghost_button, group_header, session_row};
use super::*;
use coda_i18n::t;

/// Rows a group's footer shows before Show more, and in one ungrouped list (`RECENT_STEP`,
/// `RECENT_STEP_UNGROUPED`).
const STEP: usize = 5;
const STEP_UNGROUPED: usize = 10;

/// Coda's project tree spacing, as the previous desktop had it (`global.css` `.tree-root`,
/// `.tree-session`): a 32 pt project row, 30 pt session and Show more rows, 2 pt between them,
/// and 6 pt under an expanded project.
const ROW_H: f32 = 30.0;
const ROW_GAP: f32 = 2.0;
/// The previous desktop's project fold: height 200 ms, content fade 160 ms, both ease-out.
const FOLD: f32 = 0.2;
const FOLD_FADE: f32 = 0.16;

/// The group's animated folding height: created on its first build, then retargeted when the
/// project folds or its rows grow. Kept beside the navigation state so view rebuilds reuse the
/// same `Live` instead of restarting the fold.
fn fold_height(s: &App, key: &str, open_h: f32, collapsed: bool) -> rune::Live<f32> {
    let state = crate::shell::navigation::state(s);
    let live = state
        .sidebar_fold
        .borrow_mut()
        .entry(key.to_owned())
        .or_insert_with(|| rune::Live::new(if collapsed { 0.0 } else { open_h }))
        .clone();
    live.set(if collapsed { 0.0 } else { open_h });
    live
}

/// Coda's short age for a session row: `3m`, `5h`, `2d`, `4mo`, `1y`.
fn age(now: i64, updated: i64) -> Option<String> {
    if updated <= 0 {
        return None;
    }
    let delta = (now - updated).max(0);
    let minutes = (delta as f64 / 60_000.0).round().max(1.0) as i64;
    Some(if minutes < 60 {
        format!("{minutes}m")
    } else if minutes < 24 * 60 {
        format!("{}h", (minutes as f64 / 60.0).round() as i64)
    } else if minutes < 30 * 24 * 60 {
        format!("{}d", (minutes as f64 / (24.0 * 60.0)).round() as i64)
    } else if minutes < 365 * 24 * 60 {
        format!("{}mo", (minutes as f64 / (30.0 * 24.0 * 60.0)).round() as i64)
    } else {
        format!("{}y", (minutes as f64 / (365.0 * 24.0 * 60.0)).round() as i64)
    })
}

/// The home directory's project is Coda's 本机, not a project of its own.
fn local_dir(s: &App, dir: &str) -> bool {
    crate::view::is_local_dir(&s.home, dir)
}

/// A row's project bucket: its registered project, but Coda's 本机 for the home directory, so a
/// folder that is not a project never falls into the same bucket as local sessions.
fn bucket_id(s: &App, project: Option<&model::Project>, dir: &str) -> Option<String> {
    match project.filter(|p| !local_dir(s, &p.directory)) {
        Some(project) => Some(project.id.clone()),
        None => local_dir(s, dir).then(|| "local".to_owned()),
    }
}

/// What a row is beyond the view's fields: its tab, its session and its project.
struct Item<'a> {
    tab: Option<usize>,
    server: coda_kit::servers::ServerKey,
    session: Option<&'a SessionInfo>,
    project: Option<&'a model::Project>,
}

/// The rows (`rows` memo, `sidebar-customized.tsx:178-286`): the open tabs in their order, then
/// the server's root sessions (and its subagents, when shown) that no tab holds.
fn gather(s: &App, show_subagents: bool) -> (Vec<Row>, Vec<Item<'_>>) {
    let current = if s.settings_open() { None } else { s.current_tab() };
    let here = crate::servers::runtime::active(s).clone();
    let mut rows = vec![];
    let mut items = vec![];
    for (order, t) in s.tabs.iter().enumerate() {
        if !s.tab_in_strip(t) {
            continue;
        }
        let uid = t.uid();
        let face = crate::view::tab_strip::face(s, t);
        let session = (t.server == here && !t.is_draft()).then(|| s.session_untracked(&t.id)).flatten();
        // A delete in flight hides the session; keep its leftover tab out of the strip so it
        // cannot reappear as a closable first row.
        if !t.is_draft() && t.server == here && session.is_none() && s.delete_pending(&here, &t.id) {
            continue;
        }
        let key = if t.is_draft() { uid.clone() } else { super::state::key(t.server.as_str(), &t.id) };
        rows.push(Row {
            key,
            server: t.server.as_str().to_owned(),
            project: bucket_id(s, face.project, &t.directory),
            open: true,
            active: current.as_deref() == Some(uid.as_str()),
            parent: None,
            status: if t.is_draft() { Status::Idle } else { m::status_of(s.tab_status_of(t)) },
            updated: session.map_or(0, |i| i.updated),
            created: session.map_or(0, |i| i.created),
            order,
        });
        items.push(Item { tab: Some(order), server: t.server.clone(), session, project: face.project.filter(|p| !local_dir(s, &p.directory)) });
    }
    let open: HashSet<String> = rows.iter().map(|r| r.key.clone()).collect();
    if crate::servers::registry::is_hidden(s, &here) {
        return (rows, items);
    }
    for info in rune::Tracked::untracked(&s.sessions).iter().filter(|i| !i.is_archived() && !crate::view::is_automation(&i.title)) {
        if info.parent.is_some() && !show_subagents {
            continue;
        }
        let key = super::state::key(here.as_str(), &info.id);
        if open.contains(&key) {
            continue;
        }
        let project = s.project_for_session(info).filter(|p| !local_dir(s, &p.directory));
        let active = !s.settings_open() && *s.route == Route::here(info.id.to_string());
        if info.parent.is_some()
            && !active
            && s.ancestors(&info.id).skip(1).any(|a| s.session_untracked(a).is_some_and(|p| p.is_archived()))
        {
            continue;
        }
        // A closed project's recent sessions stay out of the list until used again (`opencode#69108`).
        if project.is_some_and(|p| s.is_project_closed(&p.id)) && !active {
            continue;
        }
        rows.push(Row {
            key,
            server: here.as_str().to_owned(),
            project: bucket_id(s, project, &info.directory),
            open: false,
            active,
            parent: info.parent.as_deref().map(|p| super::state::key(here.as_str(), p)),
            status: m::status_of(s.session_row_status(info)),
            updated: info.updated,
            created: info.created,
            order: 0,
        });
        items.push(Item { tab: None, server: here.clone(), session: Some(info), project });
    }
    (rows, items)
}

/// What a section's footer is (`SectionFooter`): the group's other sessions, or the one current
/// session a collapsed group keeps showing.
enum Footer<'g> {
    Group(&'g Group),
    Row(usize),
}

/// A section's shape (`SectionPlan`): its header, its open tabs and its footer.
struct Plan<'g> {
    key: String,
    header: Option<(&'g Group, bool)>,
    tabs: Vec<usize>,
    hide_avatars: bool,
    footer: Option<Footer<'g>>,
}

/// The current session a collapsed group keeps showing; an unsent draft has no session row, so
/// fall back to the group's most recently updated session.
fn active_row(rows: &[Row], items: &[Item], g: &Group) -> Option<usize> {
    let session = |i: usize| items.get(i).is_some_and(|item| item.session.is_some());
    g.rows.iter().copied().find(|&i| rows[i].active && session(i))
        .or_else(|| g.rows.iter().copied().filter(|&i| session(i)).max_by_key(|&i| rows[i].updated))
}

fn leaf_plan<'g>(rows: &[Row], items: &[Item], g: &'g Group) -> Plan<'g> {
    Plan {
        key: g.key.clone(),
        header: (g.kind != Kind::All).then_some((g, false)),
        // Coda lists every session as one row; only an unsent draft needs the strip's editor.
        // A draft stays visible while its project folds, as the composer does.
        tabs: g.rows.iter().filter(|&&i| rows[i].open && items[i].session.is_none()).filter_map(|&i| items[i].tab).collect(),
        hide_avatars: g.kind == Kind::Project,
        // The whole project folds; the old Coda hid every session, not only the current one.
        footer: Some(Footer::Group(g)),
    }
}

/// `plans`: a leaf group's one section; a Server → Project server's title above its projects'
/// sections, or, collapsed, with only the current tab and session under it.
fn plans<'g>(rows: &[Row], items: &[Item], groups: &'g [Group]) -> Vec<Plan<'g>> {
    groups
        .iter()
        .flat_map(|g| match &g.children {
            None => vec![leaf_plan(rows, items, g)],
            Some(children) if !g.collapsed => std::iter::once(Plan { key: g.key.clone(), header: Some((g, true)), tabs: vec![], hide_avatars: false, footer: None }).chain(children.iter().map(|c| leaf_plan(rows, items, c))).collect(),
            Some(children) => {
                let active = children.iter().find(|c| c.rows.iter().any(|&i| rows[i].active));
                vec![Plan {
                    key: g.key.clone(),
                    header: Some((g, true)),
                    tabs: active.map(|c| c.rows.iter().filter(|&&i| rows[i].active && rows[i].open && items[i].session.is_none()).filter_map(|&i| items[i].tab).collect()).unwrap_or_default(),
                    hide_avatars: false,
                    footer: active.and_then(|c| active_row(rows, items, c)).map(Footer::Row),
                }]
            }
        })
        .collect()
}

/// Walks a row's parents among the listed rows: its top ancestor and how deep it is.
fn anchor(rows: &[Row], by_key: &HashMap<&str, usize>, mut i: usize) -> (usize, usize) {
    let mut depth = 0;
    while let Some(&parent) = rows[i].parent.as_deref().and_then(|p| by_key.get(p)) {
        if depth > rows.len() {
            break;
        }
        i = parent;
        depth += 1;
    }
    (i, depth)
}

/// Shared Customize model state: gathered rows/items and computed groups for `server_count` visible servers.
fn build_view(s: &App, server_count: usize) -> (Vec<Row>, Vec<Item<'_>>, Vec<Group>) {
    let st = &s.project_state.customize;
    // The server groupings only separate anything with a second server; the saved choice
    // returns with it.
    let grouping = if server_count > 1 || !st.grouping.by_server() { st.grouping } else { Grouping::Project };
    let (rows, items) = gather(s, st.show.subagents);
    // Coda lists a project's sessions by when they last changed, not by tab order.
    let ordering = crate::view::sidebar::grouping::Ordering::Updated;
    let mut groups = m::view(&rows, &ViewState { grouping, ordering, show: st.show, filters: &st.filters, collapsed: &st.collapsed });
    // Coda always offers This computer above the projects, even before its first local session.
    if !groups.iter().any(|g| g.id == "local") {
        groups.push(Group {
            key: "project:local".to_owned(),
            kind: Kind::Project,
            id: "local".to_owned(),
            server: None,
            collapsed: false,
            open: 0,
            rows: Vec::new(),
            spans_servers: false,
            children: None,
        });
    }
    let rank = |g: &Group| match g.id.as_str() {
        "local" => 0,
        "other" => 2,
        _ => 1,
    };
    groups.sort_by_key(rank);
    for g in &mut groups {
        if let Some(children) = &mut g.children {
            children.sort_by_key(rank);
        }
    }
    (rows, items, groups)
}

/// Row indices in a group's footer (capped by `limit`, keeping each shown top-level row's
/// subagents directly after it) plus whether a Show more button follows.
fn footer_indices(s: &App, rows: &[Row], items: &[Item<'_>], by_key: &HashMap<&str, usize>, g: &Group) -> (Vec<usize>, usize, usize, bool) {
    // Every session is a row, open tab or not; only unsent drafts stay in the tab strip.
    let footer: Vec<usize> = g.rows.iter().copied().collect();
    let top: Vec<usize> = footer.iter().copied().filter(|&i| anchor(rows, by_key, i).0 == i).collect();
    let step = if g.kind == Kind::All { STEP_UNGROUPED } else { STEP };
    let limit = s.project_state.customize.limits.get(&g.key).copied().unwrap_or(step);
    let shown: HashSet<usize> = top.iter().copied().take(limit).collect();
    let indices: Vec<usize> = footer
        .iter()
        .copied()
        .filter(|&i| {
            let top = anchor(rows, by_key, i).0;
            (shown.contains(&top) || rows[top].active) && items[i].session.is_some()
        })
        .collect();
    // Drafts are not session rows, and an active row beyond the limit is already shown; Show
    // more appears only when a session row is actually hidden.
    let more = footer.iter().copied().any(|i| {
        let top = anchor(rows, by_key, i).0;
        items[i].session.is_some() && !rows[top].active && !shown.contains(&top)
    });
    (indices, limit, step, more)
}

/// One visible row in `Organize::Customize` in rendered top-to-bottom order (for sidebar multi-select).
pub(super) struct VisibleEntry {
    pub key: String,
    pub server: coda_kit::servers::ServerKey,
    pub session_id: Option<String>,
    pub tab_uid: Option<String>,
    pub active: bool,
    pub archivable: bool,
}

/// Visible entries for `Organize::Customize` in exact top-to-bottom rendered order.
pub(super) fn visible_entries(s: &App) -> Vec<VisibleEntry> {
    let servers = crate::servers::registry::visible(s);
    let (rows, items, groups) = build_view(s, servers.len());
    let listed: Vec<usize> = groups.iter().flat_map(|g| g.children.iter().flatten().chain(std::iter::once(g))).flat_map(|g| g.rows.iter().copied()).collect();
    let by_key: HashMap<&str, usize> = listed.iter().map(|&i| (rows[i].key.as_str(), i)).collect();
    let plans = plans(&rows, &items, &groups);
    let current = if s.settings_open() { None } else { s.current_tab() };
    let mut out = Vec::new();
    let push_row = |out: &mut Vec<VisibleEntry>, i: usize| {
        if let Some(info) = items[i].session {
            out.push(VisibleEntry {
                key: format!("row:{}", rows[i].key),
                server: items[i].server.clone(),
                session_id: Some(info.id.to_string()),
                tab_uid: None,
                active: rows[i].active,
                archivable: info.parent.is_none(),
            });
        }
    };
    for plan in &plans {
        for &tab_idx in &plan.tabs {
            if let Some(tab) = s.tabs.get(tab_idx) {
                let uid = tab.uid();
                out.push(VisibleEntry {
                    key: format!("tab:{uid}"),
                    server: tab.server.clone(),
                    session_id: (!tab.is_draft()).then(|| tab.id.clone()),
                    active: current.as_deref() == Some(uid.as_str()),
                    tab_uid: Some(uid),
                    archivable: !tab.is_draft(),
                });
            }
        }
        // A folded project's rows are built only to fold, never reached; its drafts stay shown.
        match plan.footer {
            Some(Footer::Group(g)) if !g.collapsed => {
                let (indices, ..) = footer_indices(s, &rows, &items, &by_key, g);
                for i in indices {
                    push_row(&mut out, i);
                }
            }
            Some(Footer::Row(i)) => push_row(&mut out, i),
            _ => {}
        }
    }
    out
}

/// Visible session and draft UIDs for `Organize::Customize` in exact top-to-bottom rendered order
/// (shared with `customized()` and `App::nav_order()`).
pub(crate) fn visible_uids(s: &App) -> Vec<String> {
    let servers = crate::servers::registry::visible(s);
    let (rows, items, groups) = build_view(s, servers.len());
    let listed: Vec<usize> = groups.iter().flat_map(|g| g.children.iter().flatten().chain(std::iter::once(g))).flat_map(|g| g.rows.iter().copied()).collect();
    let by_key: HashMap<&str, usize> = listed.iter().map(|&i| (rows[i].key.as_str(), i)).collect();
    let plans = plans(&rows, &items, &groups);
    let mut out = Vec::new();
    for plan in &plans {
        for &tab_idx in &plan.tabs {
            if let Some(tab) = s.tabs.get(tab_idx) {
                out.push(tab.uid());
            }
        }
        // A folded project's rows are built only to fold, never reached; its drafts stay shown.
        match plan.footer {
            Some(Footer::Group(g)) if !g.collapsed => {
                let (indices, ..) = footer_indices(s, &rows, &items, &by_key, g);
                for i in indices {
                    if let Some(info) = items[i].session {
                        out.push(crate::tabs::session_uid(&items[i].server, &info.id));
                    }
                }
            }
            Some(Footer::Row(i)) => {
                if let Some(info) = items[i].session {
                    out.push(crate::tabs::session_uid(&items[i].server, &info.id));
                }
            }
            _ => {}
        }
    }
    out
}

/// The Customize list in the sidebar's list slot.
pub(crate) fn customized(s: &App, p: &Pal) -> El {
    let st = &s.project_state.customize;
    let servers = crate::servers::registry::visible(s);
    let (rows, items, groups) = build_view(s, servers.len());
    let listed: Vec<usize> = groups.iter().flat_map(|g| g.children.iter().flatten().chain(std::iter::once(g))).flat_map(|g| g.rows.iter().copied()).collect();
    let by_key: HashMap<&str, usize> = listed.iter().map(|&i| (rows[i].key.as_str(), i)).collect();
    let group_of: HashMap<usize, &Group> = groups.iter().flat_map(|g| g.children.iter().flatten().chain(std::iter::once(g))).flat_map(|g| g.rows.iter().map(move |&i| (i, g))).collect();
    let ctx = Ctx { s, p, rows: &rows, items: &items, by_key: &by_key, group_of: &group_of, visible_servers: servers.len() };

    let mut list = col().key("customize-sections").w_full().pt(4.0).child(ctx.sections(&plans(&rows, &items, &groups)));
    let filtered = st.filters.count() > 0;
    if filtered && !listed.iter().any(|&i| !rows[i].active) {
        list = list.child(no_match(p));
    }

    let header = header(s, p);
    let viewport = col()
        .grow(1.0)
        .shrink()
        .min_h(0.0)
        .scroll_fade(rune::ScrollFade::feather(20.0))
        .on_wheel(|s: &mut App, _, tx: &mut Tx| {
            s.preview_scroll_wheel(tx);
            false
        })
        .on_scroll_offset(crate::view::tab_preview::watch_scroll(s, crate::view::tab_preview::ScrollSurface::Customize));
    let scroll = session_view::scroller::scroller("customize-scroll").build::<App>(p, viewport, list);
    col().key("customize").w_full().grow(1.0).shrink().min_h(0.0).child(header).child(scroll)
}

/// Coda's project header: the label and its Add project button.
fn header(_s: &App, p: &Pal) -> El {
    let new = super::super::home::projects::icon_button(p, "customize-add-project", t!("home.project.add"), &ic::FOLDER_ADD_LEFT, false)
        .on_press(|s: &mut App, tx: &mut Tx| s.open_project_dialog(tx));
    row()
        .key("customize-header")
        .w_full()
        .h(24.0)
        .mb(8.0)
        .pl(8.0)
        .pr(4.0)
        .gap(6.0)
        .center_y()
        .child(text(t!("home.projects")).font(HEADER).color(p.muted).grow(1.0).shrink().truncate())
        .child(new)
}

/// "No other sessions match" and its Reset filters (`sidebar-customized.tsx:700-711`).
fn no_match(p: &Pal) -> El {
    row()
        .key("customize-no-match")
        .w_full()
        .px(8.0)
        .py(8.0)
        .gap(4.0)
        .child(text(t!("sidebar.view.noMatch")).font(UI_SMALL).color(p.faint).shrink())
        .child(
            row().key("reset").role("button").label(t!("sidebar.view.resetFilters")).focus_inset(p).hover_group().on_press(|s: &mut App, tx: &mut Tx| {
                tx.instant();
                s.project_state.customize.filters = Default::default();
            }).child(text(t!("sidebar.view.resetFilters")).font(UI_SMALL).color(p.faint).group_color(p.text)),
        )
}

struct Ctx<'a, 'g> {
    s: &'a App,
    p: &'a Pal,
    rows: &'a [Row],
    items: &'a [Item<'a>],
    by_key: &'a HashMap<&'a str, usize>,
    group_of: &'a HashMap<usize, &'g Group>,
    visible_servers: usize,
}

impl Ctx<'_, '_> {
    /// The project tree as Coda's previous desktop had it: each project's 32 pt header above its
    /// 30 pt session rows, 2 pt apart, folding and unfolding on a 200 ms ease-out height tween.
    /// Unsent drafts stay above the folding rows, as the composer does.
    fn sections(&self, plans: &[Plan]) -> El {
        let keys: HashSet<&str> = plans.iter().map(|plan| plan.key.as_str()).collect();
        crate::shell::navigation::state(self.s).sidebar_fold.borrow_mut().retain(|key, _| keys.contains(key.as_str()));
        let mut list = col().key("cz-rows").w_full();
        let mut section_seen = false;
        for plan in plans {
            let leaf = matches!(plan.footer, Some(Footer::Group(_)));
            let mut block = col().key(format!("cz-plan-{}", plan.key)).w_full();
            if let Some((g, section)) = plan.header {
                block = block.child(self.header(g, section, !section_seen));
                section_seen |= section;
            }
            if !plan.tabs.is_empty() {
                block = block.child(
                    crate::view::tab_strip::section_strip(self.s, self.p, &format!("cz-drafts-{}", plan.key), &plan.tabs, plan.hide_avatars)
                        .key(format!("cz-drafts-{}", plan.key)),
                );
            }
            let (rows, h) = self.after(plan);
            if !rows.is_empty() {
                let collapsed = matches!(plan.footer, Some(Footer::Group(g)) if g.collapsed);
                let live = fold_height(self.s, &plan.key, h, collapsed);
                let mut foot = col()
                    .key(format!("cz-foot-{}", plan.key))
                    .w_full()
                    .gap(ROW_GAP)
                    .clip_soft(0.0)
                    .h(if collapsed { 0.0 } else { h })
                    .live_height(live.smooth_with(rune::Curve::tween(FOLD, rune::Easing::EASE_OUT)))
                    .offset(0.0, if collapsed { -6.0 } else { 0.0 })
                    .offset_motion(rune::Anim::new(rune::Curve::tween(FOLD_FADE, rune::Easing::EASE_OUT)))
                    .opacity(if collapsed { 0.0 } else { 1.0 })
                    .opacity_motion(rune::Anim::new(rune::Curve::tween(FOLD_FADE, rune::Easing::EASE_OUT)))
                    .children(rows);
                if collapsed {
                    foot = foot.inert();
                }
                block = block.child(foot);
            }
            // The old tree sat 6 pt under an expanded project and 2 under a folded one.
            let pb = if leaf && !matches!(plan.footer, Some(Footer::Group(g)) if g.collapsed) { 6.0 } else { ROW_GAP };
            list = list.child(block.pb(pb));
        }
        list
    }

    /// The rows under a section's header: its sessions and Show more, each 30 high and 2 apart;
    /// and their height together, which the fold animates to zero.
    fn after(&self, plan: &Plan) -> (Vec<El>, f32) {
        let mut rows = Vec::new();
        match plan.footer {
            Some(Footer::Group(g)) => {
                let (footer, button) = self.footer(g);
                rows.extend(footer);
                rows.extend(button);
            }
            Some(Footer::Row(i)) => rows.extend(self.session(i, true)),
            None => {}
        }
        let n = rows.len() as f32;
        let h = if n == 0.0 { 0.0 } else { n * ROW_H + (n - 1.0) * ROW_GAP };
        (rows, h)
    }
    fn header(&self, g: &Group, section: bool, first: bool) -> El {
        let s = self.s;
        let project = (g.kind == Kind::Project).then(|| self.items.iter().find_map(|it| it.project.filter(|p| p.id == g.id))).flatten();
        let local = g.id == "local";
        let (label, lead) = match (g.kind, project) {
            (Kind::Server, _) => (crate::servers::registry::label_of(s, &coda_kit::servers::ServerKey::new(&g.id)), Lead::Server),
            (_, Some(proj)) => (proj.name.clone(), Lead::Project(proj)),
            _ if local => (t!("rune.sidebar.local").to_owned(), Lead::Local),
            _ => (t!("sidebar.view.other").to_owned(), Lead::Other),
        };
        // A group's server, or the first of its rows' servers, takes its new sessions and actions.
        let owner_server = project.map(|_| {
            let server = g.server.clone().or_else(|| g.rows.first().map(|&i| self.rows[i].server.clone())).unwrap_or_else(|| crate::servers::runtime::active(s).as_str().to_owned());
            coda_kit::servers::ServerKey::new(&server)
        });
        let new_session = if local {
            Some((s.home.to_string(), crate::servers::runtime::active(s).clone()))
        } else {
            project.zip(owner_server.clone()).map(|(proj, srv)| (proj.directory.clone(), srv))
        };
        let project_menu = project.zip(owner_server).map(|(proj, srv)| (proj.id.clone(), srv));
        group_header(s, self.p, &g.key, label, lead, section, first, g.collapsed, g.open, new_session, project_menu)
    }

    /// `GroupFooter`: the group's sessions no open tab anchors, its first `limit` top-level ones
    /// with their subagents, and Show more while there are more.
    fn footer(&self, g: &Group) -> (Vec<El>, Option<El>) {
        let (indices, limit, step, has_more) = footer_indices(self.s, self.rows, self.items, self.by_key, g);
        let out: Vec<El> = indices.into_iter().filter_map(|i| self.session(i, false)).collect();
        let key = g.key.clone();
        let more = has_more.then(|| {
            ghost_button(self.p, &format!("cz-more-{}", g.key), t!("sidebar.organize.showMore"), false).on_press(move |s: &mut App, tx: &mut Tx| {
                tx.instant();
                s.project_state.customize.limits.insert(key.clone(), limit + step);
            })
        });
        (out, more)
    }

    /// Server tag for row `i` where several servers mix: in one ungrouped list, or a project
    /// spanning servers (`showLabel`, `packages/app/src/shell/titlebar/sidebar-customized.tsx:568-579`).
    fn row_label(&self, i: usize) -> Option<String> {
        let st = &self.s.project_state.customize;
        if !st.show.server_labels || self.visible_servers < 2 {
            return None;
        }
        let group = self.group_of.get(&i).copied();
        if group.is_some_and(|g| g.kind != Kind::All && !g.spans_servers) {
            return None;
        }
        crate::servers::registry::tag_of(self.s, &self.items[i].server)
    }

    /// A session row (`SessionRowItem`), `flat` for a collapsed group's current one; none for a
    /// row whose session the server has not listed.
    fn session(&self, i: usize, flat: bool) -> Option<El> {
        let (row, it) = (&self.rows[i], &self.items[i]);
        let info = it.session?;
        let group = self.group_of.get(&i).copied();
        let label = self.row_label(i).or_else(|| age(*self.s.now_ms, row.updated));
        // Rows outside a project group carry their project's avatar; subagents follow their parent.
        let project = it.project.filter(|_| group.is_none_or(|g| g.kind != Kind::Project) && row.parent.is_none());
        let depth = if flat { 0 } else { anchor(self.rows, self.by_key, i).1 };
        Some(session_row(self.s, self.p, format!("cz-row-{}", row.key), SessionRow { server: &it.server, session: info, active: row.active, open_tab: false, label, depth, project, selection_key: Some(format!("row:{}", row.key)) }))
    }
}
