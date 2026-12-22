//! Compatibility names for Rune's retired independent retained-layer opt-in.
//!
//! Upstream Rune removed `El::retained_layer` and its `rune::present` spec types when it replaced
//! the vendored window layer (2026-12-15, `retire-vendor-winit`): the presenter now decides
//! retained scroll itself. Coda's pose-scroll plumbing still computes which subtree would own a
//! layer, its populated range, and its rejection telemetry. These names keep that plumbing
//! compiling and make the old opt-in inert until the new API exposes an equivalent, or the
//! plumbing is deleted.
#![forbid(unsafe_code)]

use rune::El;

/// An identity for a would-be independent retained scroll layer.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub struct RetainedLayerId(pub u64);

/// The content range a retained scroll layer would populate.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct PopulatedRange;

impl PopulatedRange {
    #[inline]
    pub const fn new(_min_x: f32, _max_x: f32, _min_y: f32, _max_y: f32) -> Self {
        Self
    }
}

/// How a retained layer would scroll.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct ScrollConfig;

impl ScrollConfig {
    #[inline]
    pub const fn vertical(_range: PopulatedRange, _offset: f32) -> Self {
        Self
    }
}

/// A retained layer request, kept inert by [`ElRetainedLayer::retained_layer`].
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct RetainedLayerSpec;

impl RetainedLayerSpec {
    #[inline]
    pub const fn new(_id: RetainedLayerId) -> Self {
        Self
    }

    #[inline]
    pub const fn with_scroll(self, _config: ScrollConfig) -> Self {
        self
    }
}

/// The old `El::retained_layer` builder, retained as a no-op.
pub trait ElRetainedLayer {
    fn retained_layer(self, spec: RetainedLayerSpec) -> Self;
}

impl ElRetainedLayer for El {
    #[inline]
    fn retained_layer(self, _spec: RetainedLayerSpec) -> Self {
        self
    }
}
