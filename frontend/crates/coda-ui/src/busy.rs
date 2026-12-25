//! Coda busy marks: a pulsing session-dot in lists, and a thin ring where work is in flight.

use rune::{Color, Cycle, El, Icon, LoopSpec, el, icon};

use crate::palette::Pal;

/// Old Coda `.session-dot`: 6 pt, `--dot-busy`.
pub const BUSY_DOT: f32 = 6.0;

static RING: Icon = Icon {
    name: "coda-busy-ring",
    view: 16.0,
    body: r#"<circle cx="8" cy="8" r="6.25" stroke="currentColor" stroke-width="1.5" fill="none"/>"#,
};
static ARC: Icon = Icon {
    name: "coda-busy-arc",
    view: 16.0,
    body: r#"<path d="M8 1.75A6.25 6.25 0 0 1 14.25 8" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" fill="none"/>"#,
};

/// `@keyframes pulse`: 1.2 s, opacity 0.35 at the midpoint. Reduced motion holds full ink.
const PULSE: Cycle = Cycle {
    period: 1.2,
    phase: 0.0,
    stops: &[(0.0, 1.0), (0.5, 0.35), (1.0, 1.0)],
    still: 1.0,
    fps: 30.0,
};

fn busy_blue(fallback: Color) -> Color {
    rune::color::hex("#6ea8fe").unwrap_or(fallback)
}

/// A session row's busy mark: the old Coda pulsing blue dot.
pub fn busy_dot(p: &Pal) -> El {
    busy_dot_ink(busy_blue(p.bg_accent))
}

/// The same pulse, for tab-strip callbacks that only have a kit.
pub fn tab_busy_glyph(k: &rune_kit::Kit, _size: f32) -> El {
    busy_dot_ink(busy_blue(k.c.bg_accent)).key("ring")
}

fn busy_dot_ink(ink: Color) -> El {
    el().key("busy")
        .role("progressbar")
        .label(rune::labels::label(rune::Label::Loading))
        .size(BUSY_DOT, BUSY_DOT)
        .radius(BUSY_DOT / 2.0)
        .fill(ink)
        .cycle(PULSE)
        .a11y_hidden()
}

/// Desktop's activity spinner slot, now Coda's thin ring: 14 px.
pub fn activity_ring(p: &Pal) -> El {
    activity_ring_sized(p, 14.0)
}

/// The ring at `size`.
pub fn activity_ring_sized(p: &Pal, size: f32) -> El {
    busy_glyph(&crate::palette::kit(p), size)
}

/// Static ring with zero animation wakes, for settled software tiers.
pub fn activity_ring_static(p: &Pal, size: f32) -> El {
    ring(&crate::palette::kit(p), size, false)
}

/// The one in-flight glyph: a faint ring with an accent quarter turning every 0.8 s.
pub fn busy_glyph(k: &rune_kit::Kit, size: f32) -> El {
    ring(k, size, true)
}

fn ring(k: &rune_kit::Kit, size: f32, spin: bool) -> El {
    let mut arc = icon(&ARC, size).absolute(0.0, 0.0).color(busy_ink(k));
    if spin {
        // Ongoing work keeps turning under reduced motion, as a stalled ring reads as hung.
        arc = arc.looping(LoopSpec::rotation(0.8).fps(30.0).essential(true));
    }
    el().role("progressbar")
        .label(rune::labels::label(rune::Label::Loading))
        .size(size, size)
        .child(icon(&RING, size).absolute(0.0, 0.0).color(k.c.text_base.alpha(0.25)))
        .child(arc)
        .key("ring")
}

/// The ring's moving arc: the theme accent, as old Coda's `border-top-color`.
pub fn busy_ink(k: &rune_kit::Kit) -> Color {
    k.c.text_accent
}
