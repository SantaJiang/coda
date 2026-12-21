//! Coda's launch shape: a session on screen, not an empty Home.

use rune::Tx;

use crate::{App, Route};

/// Opens the most recent root session once, so a launch with no saved tab lands in a session as
/// Coda does rather than on an empty Home. Waits for the server's list; a fresh profile with no
/// sessions keeps Home.
pub(super) fn open_last_session(s: &mut App, tx: &mut Tx) -> bool {
    if s.launch.auto_opened || !s.live() || s.fixture_run.stage.is_some() {
        return false;
    }
    if *rune::Tracked::untracked(&s.route) != Route::Home || !s.tabs.is_empty() {
        return false;
    }
    let sessions = rune::Tracked::untracked(&s.sessions);
    let Some(id) = sessions
        .iter()
        .filter(|i| i.parent.is_none() && !i.is_archived() && !crate::view::is_automation(&i.title))
        .filter(|i| !s.project_for_session(i).is_some_and(|p| s.is_project_closed(&p.id)))
        .max_by_key(|i| i.updated)
        .map(|i| i.id.to_string())
    else {
        return false;
    };
    s.launch.auto_opened = true;
    s.open(&id, tx);
    true
}