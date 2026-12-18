//! Thin adapter binding `coda_runtime::machines::rewind` to [`SavedDraft`].

use super::SavedDraft;

pub use coda_runtime::machines::rewind::{DOUBT_SECS, TIMEOUT_SECS};

pub type Rollback = coda_runtime::machines::rewind::Rollback<SavedDraft>;
pub type Operation = coda_runtime::machines::rewind::Operation<SavedDraft>;
pub type Doubt = coda_runtime::machines::rewind::Doubt<SavedDraft>;
pub type State = coda_runtime::machines::rewind::State<SavedDraft>;
pub type SessionRevert = coda_runtime::machines::rewind::SessionRevert<SavedDraft>;
pub type Event = coda_runtime::machines::rewind::Event<SavedDraft>;
pub type Effect = coda_runtime::machines::rewind::Effect<SavedDraft>;
