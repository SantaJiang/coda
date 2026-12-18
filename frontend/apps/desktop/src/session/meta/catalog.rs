//! Row lookup and family costs for a large session catalog.

pub use coda_runtime::catalog::*;

pub(crate) static CATALOG: coda_kernel::Slot<Catalog> = coda_kernel::Slot::new();
