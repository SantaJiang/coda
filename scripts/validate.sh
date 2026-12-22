#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"
export PATH="$HOME/.cargo/bin:$PATH"
bun scripts/check-versions.ts
bun scripts/backend-source.ts
bash frontend/scripts/rune-prepare.sh
bun run test
(cd frontend && cargo check --locked -p coda-desktop)
bun run --cwd backend/packages/core typecheck
bun run --cwd backend/packages/cli typecheck
bun run --cwd backend/packages/server typecheck
(cd backend/packages/server && bun test --timeout 30000 test/request-site.test.ts)
git diff --check
git -C backend diff --check
