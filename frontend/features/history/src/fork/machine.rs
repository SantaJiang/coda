//! Thin adapter binding `coda_runtime::machines::fork` to [`crate::rewind::SavedDraft`].

use crate::rewind::SavedDraft;

pub use coda_runtime::machines::fork::{Surface, TIMEOUT_SECS, Target};

pub type Boundary = coda_runtime::machines::fork::Boundary<SavedDraft>;
pub type State = coda_runtime::machines::fork::State<SavedDraft>;
pub type Fork = coda_runtime::machines::fork::Fork<SavedDraft>;
pub type Event = coda_runtime::machines::fork::Event<SavedDraft>;
pub type Effect = coda_runtime::machines::fork::Effect<SavedDraft>;
