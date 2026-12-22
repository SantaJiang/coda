# Coda Agent 约定

Coda 是前后端合在一起的产品仓库：

- `frontend/`：Coda 桌面客户端（Rune 原生 Rust 工作区，GPU 渲染；工作区约定见 `frontend/AGENTS.md`）
- `backend/`：后端 git 子模块（来自上游仓库）

产品侧统一使用 Coda 品牌与命名。后续改代码时遵守下面几条。

## 1. 从上游同步后端与前端时，保住关键字替换和 Coda 边界

从远程上游把后端同步进 `backend/` 时：

- **不要还原**已经改成 Coda 的名称、环境变量、请求头、包路径和用户可见文案。
- 同步进来的**新逻辑**也要做同样的关键字适配，不能把上游品牌重新带进 Coda。

对照（上游 → Coda）：

| 上游 | Coda |
|---|---|
| 产品名 / 包名 / 目录名 | `coda`（例如 `packages/coda`） |
| `OPENCODE_CONFIG` / `OPENCODE_CONFIG_DIR` / `OPENCODE_CONFIG_CONTENT` | `CODA_CONFIG` / `CODA_CONFIG_DIR` / `CODA_CONFIG_CONTENT` |
| `x-opencode-directory` / `x-opencode-workspace` | `x-coda-directory` / `x-coda-workspace` |
| 启动入口、日志、UI、README | 只写 Coda / 后端，不写上游品牌 |

兼容期可以**同时接受**旧名，但 Coda 自己发出的请求、环境变量和文案只能用新名。

### 前端 Rune / OpenCode 客户端同步

`frontend/` 不是一次性 vendored 副本。以后上游前端框架和 OpenCode 客户端有更新时，也要同步，不能只同步 `backend/`：

- 上游来源：OpenCode 客户端 / Rune 桌面壳的对应上游仓库与分支（当前 vendoring 自 `anomalyco/opencode-rune`，框架固定为 `anomalyco/rune` 的同一 pin）。升级时先确认目标上游提交，再用 diff/merge 合入，**不要整目录覆盖**。
- **原封不动使用 OpenCode 客户端的地方必须跟随上游**：`session-view`、timeline、composer、pickers、settings 页等没有被 Coda 定制过的文件，以上游最新实现为准；不要因为本地改动就长期停在旧版本。
- Coda 自己的差异是局部补丁，不是 fork 全部：侧栏项目树、时间线工作卡/流程、Coda 设置弹窗、模型面（免费 + 1017 / GLM 5.4 / Qwen 4 Max）、托盘/关窗、品牌与功能裁剪。同步时保留或重放这些差异，不能被上游覆盖。
- 每次同步前后检查 Coda 定制点是否还在：模型白名单、权限模式、`Worked for`/`Thought`/`Execute` 等英文关键词、设置弹窗、侧栏「本机」、托盘行为、禁用插件清单。
- `frontend/vendor/winit` 是当前 Rune pin（2026-12-13，仍带 `vendor/winit`）的本地副本，带一个 macOS 修复（`frontend/vendor/winit.patch`，上游对应提交 `dcb1d24`）：滚动/手势触发的合成 `CursorMoved` 必须读窗口的实时光标，不能用事件里的滚动起点位置，否则滚轮后 hover 会在旧项和实时项之间来回跳。同步上游时**不要**把 `[patch.crates-io] winit` 改回 `anomalyco/rune` 的 git rev。升级 Rune 时按目标 rev 处理：仍带 `vendor/winit` 的旧 rev 重新 vendor 并重放 `frontend/vendor/winit.patch`；2026-12-15 起上游已退役 winit、改用 `rune-window`，此时删除本地副本和 path patch、恢复 Rune 的 winit 依赖，并确认 `rune-window/src/macos/hooks.rs` 的合成鼠标移动已读实时光标（对应修复 `fix(rune-window): synthesize pointer moves at the live cursor`），没有就补上同一修复。
- 前端同步同样要跑 `bun run test`（含 guardrails）、`cargo check` 和一次 headless/实机冒烟；版本号按第 5 条处理。
- 同步记录写进 commit message（上游仓库、tag/commit、跳过的提交和原因），必要时更新 `frontend/docs/upstream-sync/ledger.json`。

## 2. 不要把已删除或精简的功能同步回来

Coda 是精简客户端。从上游同步时，**不要重新加入**本项目已经拿掉或明确不做的能力，包括但不限于：

- TUI / CLI 嵌入、官方 Web Console
- 输入框里展示全量供应商目录（未配置时菜单只保留「配置模型」）
- 写死的默认模型或预置密钥
- Overlay 标题栏等已经改掉的 UI

设置里的 MCP 服务器管理是产品功能：同步上游时保留设置入口，以及把服务器写进配置文件的 `coda-config-write.patch`。不要把这套界面或补丁裁掉。

若上游新增了 Coda 需要的能力，按 Coda 的交互和命名接入，而不是整包搬回。

## 3. 提交前必须先做代码审查

每次改完、**commit 之前**：

1. 只审查**即将提交**的文件（`git status` / `git diff` 范围内）。
2. 检查正确性、回归、命名是否符合第 1 条、是否误把第 2 条的功能加回来。
3. **先修复审查出的问题**，再 `git add` 并 commit。
4. 审查未通过时不要提交。

不要把密钥、`.env`、`.coda/` 日志打进版本库。

## 4. 后端本地补丁（同步时不能丢）

`patches/backend/*.patch` 记录了 Coda 对后端子模块的**行为性改动**。这些改动只存在于本地子模块工作区，上游同步会覆盖它们，所以每次从上游同步 `backend/` 之后必须重新套用并验证：

```bash
git -C backend apply ../patches/backend/<name>.patch
```

如果上游改动了相关代码导致 apply 失败，要**手工把同等语义合并进新代码**，然后重新生成补丁文件（`git -C backend diff > patches/backend/<name>.patch`），保持补丁与子模块实际改动一致。

v1 时代的补丁系列随协议切换停用。当前补丁都相对 `v2.6.3`：

| 补丁 | 位置 | 作用 |
|---|---|---|
| `coda-home.patch` | `packages/util/src/global-roots.ts`、`packages/util/src/global.ts` | `CODA_HOME` 或 `CODA_CLIENT=coda` 时，把 config/data 收到 `~/.coda`，cache/state 放在其子目录。配置目录同时接受 `CODA_CONFIG_DIR`。 |
| `coda-directory.patch` | `packages/server/src/location.ts`、`packages/server/src/handlers/artifact.ts` | 定位目录（含 Artifact）时接受 `x-coda-directory`，并继续接受上游头。 |
| `coda-env.patch` | `packages/cli/src/database-path.ts` | 数据库路径优先读 `CODA_DB`、`CODA_CHANNEL`。 |
| `coda-config-write.patch` | 配置补丁类型与 `Config.update` | 全局配置写入可以合并 `agent`、`provider` 和 `mcp`，并按名字删除 MCP 服务器。Agent 参数、模型设置和 MCP 管理都靠这一条落盘。 |
| `coda-env-secret.patch` | `packages/core/src/env-secret.ts` | 保留 `CODA_CONFIG` 不能被项目密钥注入覆盖，和上游保留的 `OPENCODE_CONFIG` 对齐。 |
| `coda-local-auth.patch` | `packages/cli/src/server-process.ts`、`packages/server/src/process.ts` | `CODA_CLIENT=coda` 的桌面 sidecar 只监听本机，不再生成网页端拿不到的随机密码，并跳过上游 Web UI。显式设置 `OPENCODE_PASSWORD` 时仍然启用认证。serve 进程同时改读 `CODA_CONFIG*`。 |
| `coda-ticket-header.patch` | PTY / MCP ticket 协议与 server handlers | ticket 请求头改为 `x-coda-ticket`，同时兼容上游 `x-opencode-ticket`；Coda 自己只发新名。 |
| `coda-runtime-env.patch` | CLI 启动、更新和编译 | 优先接受 `CODA_CONFIG*`、`CODA_CLIENT` 和 `CODA_DISABLE_AUTOUPDATE`，编译时使用 Coda 的 CLI 名称和 User-Agent。 |
| `coda-api-generated.patch` | 生成的客户端与 OpenAPI | 配置写入或 ticket 协议变动后，运行 `packages/client` 和 `packages/protocol` 的 `bun run generate` 更新。 |
| `coda-browser-origin.patch` | `packages/server/src/cors.ts`、`request-site.ts` | 限定桌面后端的网页来源。预览页和其他站点无法调用 Coda 本地 API，桌面壳和本地命令行仍可访问。 |
| `coda-browser-tools.patch` | `packages/plugin-browser/src/skill.ts`、`tools.ts`、`machine.ts` | Coda 会话仅公布桌面侧栏支持的网页导航和文本读取工具。未连接时提示打开 Coda 桌面里的这个会话。 |
| `coda-restart-recovery.patch` | `packages/server/src/options.ts`、`process.ts`、`packages/cli/src/server-process.ts` | 桌面 sidecar 启动时执行重启恢复扫描（`recovery` 选项）。上层只有「service / 嵌入 host」会在启动时扫，桌面 sidecar 从来没扫过：应用被系统杀掉或崩溃后，回合的执行占位（`time_suspended`）留着、`time_busy` 永远大于 `time_idle`，会话就一直是「忙」，输入只进本地队列、不会发出，AI 也不再继续。 |

`patches/backend/manifest.json` 记录补丁重建基准 `base`、已提交源码的 `revision`（省略时为 base）与补丁应用顺序。`bun run backend:prepare` 会在干净基准上应用这些补丁；已应用时核对内容，不覆盖未知改动。后端源码提交后保留 base 与补丁系列以验证内容，并将 revision 和父仓库 gitlink 更新到该提交；已含补丁的源码不会重复应用。启动和打包入口都执行这一检查，保证干净检出的发布源码与本地一致。升级后端时必须同步更新基准与清单。

以后对 `backend/` 的任何行为性修改（非第 1 条的关键字替换），都要同样落成 `patches/backend/` 下的补丁并登记到这张表里。

GitHub Actions 不能去上游拉本地独有的子模块提交。`.gitmodules` 指向公开镜像 [SantaJiang/coda-backend](https://github.com/SantaJiang/coda-backend) 的 `coda` 分支，父仓库的 gitlink SHA 必须已经出现在该镜像上，Actions 才能 checkout。

**自动化（推荐）**：克隆后装一次 hook，之后推送父仓库时若 `backend` gitlink 有变，会自动把对应 SHA 推到镜像的 `coda` 分支（rebase 分叉时用 `--force-with-lease`）：

```bash
bash ./scripts/install-hooks.sh
```

也可手动同步当前 HEAD 的 gitlink：

```bash
bash ./scripts/sync-backend-mirror.sh
```

本地同步上游仍用 `anomalyco/opencode`（可加 remote 名 `upstream`）。桌面端 sidecar 从 **2.0.0** 起跟 **`v2` 标签**（当前 `v2.6.3`），客户端走 `/api/*`。不要再同步 `upstream/v1`。流程：同步 → 打补丁 / 关键字替换 → 更新父仓库 gitlink → 推父仓库（hook 会推镜像）。未装 hook 时，推 `main` 前务必先跑一遍 `sync-backend-mirror.sh`，否则 Pack 会在 submodule 步骤以 exit 128 失败。

## 5. 版本号

当前软件版本是 **2.10.2**。下面两处必须保持同一个 `x.y.z`，改一处就要一起改：

| 文件 | 字段 |
|---|---|
| `frontend/apps/desktop/Cargo.toml` | `version`（打包时经 `OPENCODE_RUNE_VERSION`  stamped 进应用） |
| `frontend/Cargo.lock` | `name = "coda-desktop"` 那一条的 `version` |

`bun scripts/check-versions.ts` 校验两处一致。

版本含义：

- **中版本 / 主版本**：`1.0.0` → `1.1.0`，或 `1.1.0` → `2.0.0`。推到 `main` 后 GitHub Actions **会**编译并打包。
- **补丁号**（最后那位）：`1.0.0` → `1.0.1`。只用于修 bug、不发安装包，Actions **不会**打包。

不要只改补丁号却指望 CI 出包；需要新安装包就升中版本（或主版本）。

## 6. 本地自动化测试

GitHub 打包 **故意不跑测试**，直接编译安装包。测试只在本地跑，发布中版本之前必须先通过：

```bash
bun run test
```

Rune 客户端没有单元测试（上游零测试政策，见 `frontend/AGENTS.md`）；这条命令执行：

- `scripts/` 的 bun 测试（补丁清单、版本一致性）
- Rune 结构护栏 `frontend/scripts/guardrails.sh`（crate 分层无环、800 行上限、禁测试文件、i18n 覆盖等）

视觉与交互验证用 `coda-desktop --snap/--tree/--script`。完整门禁（cargo check、后端 typecheck 与测试）在 `bun run validate`。提交前的代码审查（第 3 条）要把测试失败当成审查不通过，不要提交。

## 7. 打包

**Rune 迁移期间 GitHub Actions 尚未改造**：`.github/workflows/release.yml` 仍是 Tauri 时代脚本，推 `main` 前必须先完成迁移阶段 5 的 CI 重建。触发策略保持不变：中版本/主版本变化才打包，只改补丁号不打；`workflow_dispatch` + force 可强制重打。

本地打包（当前仅 macOS）：

```bash
./scripts/pack.sh
```

流程：`scripts/build-sidecar.sh` 编译内置后端 → `frontend/apps/desktop/scripts/build-app.sh` 以 Coda 品牌构建 `Coda.app`（`OPENCODE_RUNE_APP_NAME=Coda`、`BUNDLE_ID=ai.coda.app`、Coda 图标与 URL scheme）→ 注入后端二进制 → ad-hoc 签名 → `dist/macos/Coda-<版本>.dmg`。默认 `release-thin` profile（近 release 速度、编译快），`OPENCODE_RUNE_PROFILE=release` 可覆盖。

Windows / Linux 打包在阶段 5 接入。CI 里后端 `bun install` 带 `HUSKY=0` 的约定保留。
