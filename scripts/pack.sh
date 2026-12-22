#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
FRONTEND="$ROOT/frontend"
cd "$ROOT"
export PATH="$HOME/.cargo/bin:$PATH"

usage() {
  cat <<'EOF'
用法: ./scripts/pack.sh

重新编译内置后端与 Rune 桌面，按 Coda 品牌打包（当前仅 macOS）：
  dist/macos/Coda.app + Coda-<版本>.dmg（ad-hoc 签名）

默认 release-thin profile（近 release 运行速度、编译远快于 fat-LTO），
可用 OPENCODE_RUNE_PROFILE=release 覆盖。

Windows / Linux 打包与 GitHub Actions 改造在 Rune 迁移阶段 5 完成。
本脚本不跑自动化测试；本地请先执行 bun run test。
EOF
}

if [[ "${1:-}" == "-h" || "${1:-}" == "--help" ]]; then
  usage
  exit 0
fi

if [[ "$(uname -s)" != "Darwin" ]]; then
  echo "当前仅支持 macOS 本地打包；Windows / Linux 在迁移阶段 5 接入。" >&2
  exit 1
fi

VERSION="$(bun scripts/check-versions.ts | awk '{print $2}')"
echo "==> Coda ${VERSION}"

bash "$ROOT/scripts/build-sidecar.sh"
HOST="$(rustc -vV | awk '/^host: / { print $2 }')"
SIDECAR="$FRONTEND/apps/desktop/resources/cli/coda-backend-${HOST}"
if [[ ! -f "$SIDECAR" ]]; then
  echo "找不到内置后端二进制：$SIDECAR" >&2
  exit 1
fi
BACKEND_VERSION="$(bun -e 'console.log(JSON.parse(await Bun.file("package.json").text()).version)' --cwd "$ROOT/backend/packages/cli")"

OUT="$ROOT/dist/macos"
mkdir -p "$OUT"

export OPENCODE_RUNE_VERSION="$VERSION"
export OPENCODE_RUNE_BUILD_CHANNEL=coda
export OPENCODE_RUNE_APP_NAME=Coda
export OPENCODE_RUNE_BUNDLE_ID=ai.coda.app
export OPENCODE_RUNE_ICON="$FRONTEND/apps/desktop/assets/icon-coda/icon.icns"
export OPENCODE_RUNE_URL_SCHEME=coda
export OPENCODE_RUNE_BUNDLE_CLI=0
export OPENCODE_NO_PGO=1
export OPENCODE_RUNE_PROFILE="${OPENCODE_RUNE_PROFILE:-release-thin}"

bash "$FRONTEND/scripts/rune-prepare.sh"

echo "==> 构建 Coda.app（profile=${OPENCODE_RUNE_PROFILE}）"
bash "$FRONTEND/apps/desktop/scripts/build-app.sh" "$OUT"
APP="$OUT/Coda.app"
if [[ ! -d "$APP" ]]; then
  echo "build-app.sh 完成但找不到 $APP" >&2
  exit 1
fi

# The Rune resolver and Install CLI both look for Resources/coda-backend beside its version file.
echo "==> 注入 Coda 后端 ${BACKEND_VERSION}"
cp "$SIDECAR" "$APP/Contents/Resources/coda-backend"
chmod +x "$APP/Contents/Resources/coda-backend"
printf '%s\n' "$BACKEND_VERSION" > "$APP/Contents/Resources/coda-backend.version"
codesign --force --deep --sign - "$APP"

echo "==> 制作 dmg"
DMG="$OUT/Coda-${VERSION}.dmg"
rm -f "$DMG"
hdiutil create -volname "Coda" -srcfolder "$APP" -ov -format UDZO "$DMG" >/dev/null
echo "==> 完成：$DMG"
