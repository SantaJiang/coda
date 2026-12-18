#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "$0")" && pwd)"
FRONTEND="$ROOT/frontend"
PORT="${CODA_PORT:-4096}"
LOG_DIR="$ROOT/.coda"
BACKEND_PID_FILE="$LOG_DIR/backend.pid"

mkdir -p "$LOG_DIR"

if [[ -f "$ROOT/config/local.env" ]]; then
  set -a
  # shellcheck disable=SC1091
  source "$ROOT/config/local.env"
  set +a
fi

CODA_HOME="${CODA_HOME:-$HOME/.coda}"
export CODA_HOME
export CODA_CLIENT="${CODA_CLIENT:-coda}"

CARGO="${CARGO:-$(command -v cargo || true)}"
if [[ -z "$CARGO" && -x "$HOME/.cargo/bin/cargo" ]]; then
  CARGO="$HOME/.cargo/bin/cargo"
fi
if [[ -z "$CARGO" ]]; then
  echo "找不到 cargo，请先安装 Rust 工具链（rustup）。"
  exit 1
fi

copy_if_missing() {
  local src="$1"
  local dest="$2"
  if [[ -e "$dest" || ! -e "$src" ]]; then
    return 0
  fi
  mkdir -p "$(dirname "$dest")"
  cp "$src" "$dest"
}

migrate_coda_home() {
  mkdir -p "$CODA_HOME/data" "$CODA_HOME/logs" "$CODA_HOME/cache" "$CODA_HOME/state"
  local settings_src
  case "$(uname -s)" in
    Darwin) settings_src="$HOME/Library/Application Support/ai.coda.app/settings.json" ;;
    MINGW*|MSYS*|CYGWIN*) settings_src="${APPDATA:-$HOME/AppData/Roaming}/ai.coda.app/settings.json" ;;
    *) settings_src="${XDG_CONFIG_HOME:-$HOME/.config}/ai.coda.app/settings.json" ;;
  esac
  copy_if_missing "$settings_src" "$CODA_HOME/settings.json"

  if [[ ! -e "$CODA_HOME/opencode.jsonc" && ! -e "$CODA_HOME/opencode.json" ]]; then
    local cfg="${XDG_CONFIG_HOME:-$HOME/.config}/opencode"
    if [[ -e "$cfg/opencode.jsonc" ]]; then
      copy_if_missing "$cfg/opencode.jsonc" "$CODA_HOME/opencode.jsonc"
    elif [[ -e "$cfg/opencode.json" ]]; then
      copy_if_missing "$cfg/opencode.json" "$CODA_HOME/opencode.json"
    elif [[ -e "$cfg/config.json" ]]; then
      copy_if_missing "$cfg/config.json" "$CODA_HOME/config.json"
    fi
  fi

  if [[ ! -e "$CODA_HOME/data/opencode-local.db" ]]; then
    local data="${XDG_DATA_HOME:-$HOME/.local/share}/opencode"
    if [[ -d "$data" ]]; then
      cp -R "$data/." "$CODA_HOME/data/" 2>/dev/null || true
    fi
  fi
}

migrate_coda_home
BACKEND_LOG="$CODA_HOME/logs/backend.log"

find_backend_root() {
  if [[ -n "${CODA_BACKEND_ROOT:-}" && -d "${CODA_BACKEND_ROOT:-}" ]]; then
    echo "$CODA_BACKEND_ROOT"
    return 0
  fi
  if [[ -d "$ROOT/backend" ]]; then
    echo "$ROOT/backend"
    return 0
  fi
  return 1
}

backend_pkg_dir() {
  local root="$1"
  if [[ -d "$root/packages/coda" && -f "$root/packages/coda/src/index.ts" ]]; then
    echo "$root/packages/coda"
    return 0
  fi
  # v2.2.5 起的布局：CLI 在 packages/cli，serve 子命令在 src/commands/handlers/serve.ts
  if [[ -f "$root/packages/cli/src/index.ts" && -f "$root/packages/cli/src/commands/handlers/serve.ts" ]]; then
    echo "$root/packages/cli"
    return 0
  fi
  local pkg
  for pkg in "$root/packages/"*; do
    if [[ -f "$pkg/src/cli/cmd/serve.ts" && -f "$pkg/src/index.ts" ]]; then
      echo "$pkg"
      return 0
    fi
  done
  if [[ -f "$root/src/cli/cmd/serve.ts" && -f "$root/src/index.ts" ]]; then
    echo "$root"
    return 0
  fi
  return 1
}

BACKEND_ROOT="$(find_backend_root || true)"
if [[ -z "${BACKEND_ROOT:-}" ]]; then
  echo "找不到 Coda 后端。"
  echo "请先初始化 git 子模块：git submodule update --init --recursive"
  echo "或设置 CODA_BACKEND_ROOT。"
  exit 1
fi

PKG_DIR="$(backend_pkg_dir "$BACKEND_ROOT" || true)"
if [[ -z "${PKG_DIR:-}" ]]; then
  echo "后端仓库 $BACKEND_ROOT 里找不到可启动的 serve 入口。"
  exit 1
fi

# 不给后端默认指定 CODA_CONFIG / CODA_CONFIG_DIR。
# 用户数据全部在 ~/.coda（可用 CODA_HOME 覆盖）：设置、模型、sidecar 配置、会话库。
# 调用方若已 export CODA_HOME / CODA_CONFIG*，子进程会继承。

cleanup() {
  if [[ -f "$BACKEND_PID_FILE" ]]; then
    local pid
    pid="$(cat "$BACKEND_PID_FILE" || true)"
    if [[ -n "${pid:-}" ]] && kill -0 "$pid" >/dev/null 2>&1; then
      kill "$pid" >/dev/null 2>&1 || true
    fi
    rm -f "$BACKEND_PID_FILE"
  fi
}

trap cleanup EXIT INT TERM

bun "$ROOT/scripts/backend-source.ts" --apply

if [[ ! -d "$BACKEND_ROOT/node_modules" ]]; then
  echo "==> 安装后端依赖（首次会比较久）"
  bun install --cwd "$BACKEND_ROOT"
fi

BACKEND_VERSION="$(bun -e 'console.log(JSON.parse(await Bun.file("package.json").text()).version)' --cwd "$PKG_DIR")"
if [[ -z "${BACKEND_VERSION:-}" ]]; then
  echo "无法从 $PKG_DIR/package.json 读取 version。"
  exit 1
fi

echo "==> 启动 Coda 后端  http://127.0.0.1:$PORT  (${BACKEND_VERSION})"
(
  cd "$BACKEND_ROOT"
  CODA_PORT="$PORT" CODA_HOME="$CODA_HOME" CODA_CLIENT="${CODA_CLIENT}" \
    CODA_DB="$CODA_HOME/data/opencode-local.db" CODA_DISABLE_AUTOUPDATE=1 CODA_DESKTOP_DEV=1 \
    bun --cwd "$PKG_DIR" --conditions=browser \
      --define OPENCODE_VERSION="'${BACKEND_VERSION}'" \
      --define OPENCODE_CHANNEL="'local'" \
      --define OPENCODE_CLI_NAME="'coda'" \
      --user-agent="coda/${BACKEND_VERSION}" \
      src/index.ts serve --port "$PORT" --hostname 127.0.0.1
) >"$BACKEND_LOG" 2>&1 &
echo $! >"$BACKEND_PID_FILE"

echo "==> 启动 Coda 桌面（Rune，dev-fast profile）"
# 过渡期：未改造的 Rune 读 OPENCODE_SERVER_URL 直连后端；
# sidecar 接入（CODA_SERVER_URL / 自行拉起后端）在迁移阶段 3 完成。
export OPENCODE_SERVER_URL="http://127.0.0.1:$PORT"
cd "$FRONTEND"
"$CARGO" run --profile dev-fast -p opencode-desktop --no-default-features --features knobs
