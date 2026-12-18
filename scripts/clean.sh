#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

usage() {
  cat <<'EOF'
用法: ./scripts/clean.sh

删除可再生成的缓存与构建产物，方便拷贝或腾出磁盘：
  - 各处 node_modules
  - frontend/target（Rune 构建产物）
  - frontend/apps/desktop/resources/cli/coda-backend-*（内置后端二进制）
  - backend/packages/cli/dist
  - 各处 .turbo / .cache 构建缓存
  - .coda（本地日志与运行缓存）
  - .DS_Store 与 *.log
EOF
}

if [[ "${1:-}" == "-h" || "${1:-}" == "--help" ]]; then
  usage
  exit 0
fi

echo "==> 删除 node_modules"
find "$ROOT" -name node_modules -type d -prune -exec rm -rf {} + 2>/dev/null || true

echo "==> 删除 Rust 构建产物"
rm -rf "$ROOT/frontend/target"

echo "==> 删除内置后端二进制与编译产物"
rm -rf "$ROOT/frontend/apps/desktop/resources/cli"
rm -rf "$ROOT/backend/packages/cli/dist"

echo "==> 删除构建缓存"
find "$ROOT" -name .turbo -type d -prune -exec rm -rf {} + 2>/dev/null || true
find "$ROOT" -name .cache -type d -prune -exec rm -rf {} + 2>/dev/null || true

echo "==> 删除本地日志与杂项"
rm -rf "$ROOT/.coda"
find "$ROOT" -name .DS_Store -delete 2>/dev/null || true
find "$ROOT" -name '*.log' -not -path '*/node_modules/*' -delete 2>/dev/null || true

echo "==> 清理完成"
