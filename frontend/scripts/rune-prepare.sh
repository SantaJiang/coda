#!/usr/bin/env bash
# Applies Coda's local patches to the pinned Rune git checkout.
#
# Rune is a git dependency, so a fix inside its own crates (`rune-window`, the presenter, ...) cannot
# be a Cargo `[patch]` and must not fork the whole repository. `patches/rune/*.patch` holds those
# fixes; this script finds the checkout Cargo made for the pinned rev and applies them, idempotently.
#
# Run it after `cargo fetch` (the script fetches if the checkout is missing) and before building.
# Re-generate a patch when the pinned rev moves; a patch that no longer applies fails loudly.
set -euo pipefail

frontend="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
patch_dir="$frontend/patches/rune"
[ -d "$patch_dir" ] || exit 0

rev="$(sed -n 's/.*github\.com\/anomalyco\/rune".*rev = "\([0-9a-f]\{40\}\)".*/\1/p' "$frontend/Cargo.toml" | head -n1)"
if [ -z "$rev" ]; then
  echo "rune-prepare: no anomalyco/rune rev in frontend/Cargo.toml" >&2
  exit 1
fi
short="${rev:0:7}"
cargo_home="${CARGO_HOME:-$HOME/.cargo}"
checkouts="$cargo_home/git/checkouts"

find_checkout() {
  find "$checkouts" -maxdepth 2 -type d -path "*/rune-*/$short" 2>/dev/null | head -n1 || true
}

checkout="$(find_checkout)"
if [ -z "$checkout" ]; then
  echo "rune-prepare: fetching Rune $short..."
  (cd "$frontend" && cargo fetch)
  checkout="$(find_checkout)"
fi
if [ -z "$checkout" ]; then
  echo "rune-prepare: Rune $short is not checked out under $checkouts" >&2
  exit 1
fi

hash_patches() {
  cat "$patch_dir"/*.patch 2>/dev/null | {
    if command -v shasum >/dev/null 2>&1; then shasum -a 256; else sha256sum; fi
  } | awk '{print $1}'
}

stamp="$checkout/.coda-rune-prepared"
signature="$rev:$(hash_patches)"
if [ -f "$stamp" ] && [ "$(cat "$stamp")" = "$signature" ]; then
  echo "rune-prepare: already prepared for $short"
  exit 0
fi

applied=0
for patch in "$patch_dir"/*.patch; do
  [ -e "$patch" ] || continue
  name="$(basename "$patch")"
  if git -C "$checkout" apply --reverse --check "$patch" >/dev/null 2>&1; then
    echo "rune-prepare: $name already applied"
    continue
  fi
  if ! git -C "$checkout" apply --check "$patch" >/dev/null 2>&1; then
    echo "rune-prepare: $name does not apply to $checkout (rev $rev)" >&2
    echo "rune-prepare: re-generate it against the new rev and update Cargo.toml's pin" >&2
    exit 1
  fi
  git -C "$checkout" apply "$patch"
  echo "rune-prepare: applied $name"
  applied=1
done

# Cargo keys a git dependency's fingerprint on the rev, not the checkout's contents, so a patched
# source file alone never triggers a rebuild. Drop the patched crate's artifacts (and fingerprint)
# once per prepared signature; the next build recompiles it and its dependents.
target="${CARGO_TARGET_DIR:-$frontend/target}"
if [ -d "$target" ]; then
  find "$target" -mindepth 2 -maxdepth 4 \
    \( -path "*/deps/*rune_window*" -o -path "*/.fingerprint/rune-window-*" \
       -o -path "*/deps/*rune_runtime*" -o -path "*/.fingerprint/rune-runtime-*" \) \
    -prune -exec rm -rf {} + 2>/dev/null || true
fi
printf '%s\n' "$signature" > "$stamp"
echo "rune-prepare: prepared $short"
