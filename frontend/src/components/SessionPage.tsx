import { useTerminalClient } from "../store/ctx"
import { TerminalDock } from "./TerminalDock"
import { useTerminals } from "../lib/terminals"
import { terminalGoalHints } from "../lib/terminal-title"
import { For, Show, Suspense, createEffect, createMemo, createSignal, lazy, onCleanup, type JSX } from "solid-js"
import { isLocalDraft, draftSidebarTitle } from "../lib/draft-session"
import { formatSessionTitle } from "../lib/session-label"
import { isTauri, isWindowsPlatform, usesCustomWindowControls } from "../lib/platform"
import type { Part } from "../lib/types"
import { useChrome, useProjects, useRuntime } from "../store/app"
import { Composer } from "./Composer"
import { ContextBar } from "./ContextBar"
import { MessageTimeline } from "./MessageTimeline"
import { PermissionDock } from "./PermissionDock"
import { QuestionDock } from "./QuestionDock"
import { QueueDock } from "./QueueDock"
import { ChildSessionBar, SubagentDock } from "./SubagentDock"
import { TodoDock } from "./TodoDock"
import { ChromeDrag, WindowControls } from "./WindowChrome"
import { Icon } from "./Icon"

const BrowserPreview = lazy(() => import("./BrowserPreview"))
const TerminalPanel = lazy(() => import("./TerminalPanel"))
const ProjectTerminal = lazy(() => import("./ProjectTerminal"))
const ASIDE_FALLBACK_MS = 400
const SHELL_TOOLS = new Set(["bash", "shell", "shell_wait", "shell_status", "shell_cancel"])

function sessionParts(parts: Record<string, Part[]>) {
  return Object.values(parts)
}

function sessionUsedTerminal(parts: Record<string, Part[]>, terminalCount: number, shellOpen: boolean) {
  if (shellOpen || terminalCount > 0) return true
  return sessionParts(parts).some((list) => list.some((part) => {
    if (part.type !== "tool") return false
    if (SHELL_TOOLS.has(part.tool.toLowerCase())) return true
    const meta = "metadata" in part.state ? part.state.metadata : undefined
    return Boolean(meta && typeof meta === "object" && ("terminalID" in meta || "shellID" in meta))
  }))
}

function sessionUsedBrowser(parts: Record<string, Part[]>, revealed: boolean) {
  if (revealed) return true
  return sessionParts(parts).some((list) => list.some((part) => {
    if (part.type !== "tool") return false
    const name = part.tool.toLowerCase()
    return name === "browser" || name.startsWith("browser_") || name.startsWith("browser.")
  }))
}

function SessionHeading(props: {
  title: string
  showTerminal: boolean
  showBrowser: boolean
  shellOpen: boolean
  browserOpen: boolean
  terminalDisabled: boolean
  onShell: () => void
  onBrowser: () => void
}) {
  return (
    <>
      <span class="session-chrome-title truncate" data-tauri-drag-region="">
        {props.title}
      </span>
      <Show when={props.showTerminal}>
        <button
          type="button"
          class="icon-btn session-terminal-button"
          disabled={props.terminalDisabled}
          title="项目终端"
          aria-label="打开项目终端"
          aria-expanded={props.shellOpen}
          onClick={props.onShell}
        >
          <Icon name="terminal" />
        </button>
      </Show>
      <Show when={props.showBrowser}>
        <button
          type="button"
          class="icon-btn session-terminal-button"
          title="浏览器"
          aria-label="浏览器"
          aria-expanded={props.browserOpen}
          onClick={props.onBrowser}
        >
          <Icon name="browser" />
        </button>
      </Show>
    </>
  )
}

function prefersReducedMotion() {
  return typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches
}

function TerminalAside(props: {
  open: boolean
  width: number
  resizing: boolean
  keepMounted: boolean
  onPresent: (present: boolean) => void
  children: JSX.Element
}) {
  const [present, setPresent] = createSignal(false)
  const [entered, setEntered] = createSignal(false)
  let host: HTMLElement | undefined
  let frame = 0
  let closeTimer = 0
  let settledOpen = false

  const finishClose = () => {
    window.clearTimeout(closeTimer)
    closeTimer = 0
    settledOpen = false
    setPresent(false)
    props.onPresent(false)
  }

  createEffect(() => {
    const shown = props.open
    if (shown) {
      window.clearTimeout(closeTimer)
      closeTimer = 0
      const already = present()
      setPresent(true)
      props.onPresent(true)
      // Reopening mid-close reverses from the current width. Collapsing first would flash.
      if (prefersReducedMotion() || (already && settledOpen)) {
        settledOpen = true
        setEntered(true)
        return
      }
      setEntered(false)
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => {
        frame = requestAnimationFrame(() => {
          if (!props.open) return
          settledOpen = true
          setEntered(true)
        })
      })
      return
    }
    cancelAnimationFrame(frame)
    setEntered(false)
    if (!present()) return
    if (prefersReducedMotion() || !settledOpen) {
      finishClose()
      return
    }
    window.clearTimeout(closeTimer)
    closeTimer = window.setTimeout(() => {
      if (!props.open) finishClose()
    }, ASIDE_FALLBACK_MS)
  })

  onCleanup(() => {
    cancelAnimationFrame(frame)
    window.clearTimeout(closeTimer)
  })

  const onTransitionEnd = (event: TransitionEvent) => {
    if (event.target !== host || event.propertyName !== "width" || props.open) return
    finishClose()
  }

  return (
    <Show when={present() || props.keepMounted}>
      <aside
        ref={host}
        class="session-aside terminal-aside"
        classList={{ "is-open": entered(), "is-resizing": props.resizing }}
        inert={!props.open}
        style={{ "--terminal-width": `${props.width}px` }}
        onTransitionEnd={onTransitionEnd}
      >
        {props.children}
      </aside>
    </Show>
  )
}

export function SessionPage() {
  const projects = useProjects()
  const runtime = useRuntime()
  const chrome = useChrome()
  const goalHints = createMemo(() => {
    const parts = runtime.partsByMessage?.() ?? {}
    return terminalGoalHints(runtime.messages().map((info) => ({ info, parts: parts[info.id] ?? [] })))
  })
  const terminals = useTerminals(
    () => projects.selectedProject()?.path,
    () => projects.selectedSession()?.id,
    useTerminalClient(),
    (info) => goalHints().get(info.id),
  )
  const planAvailable = () => runtime.hasPlan() && !chrome.planPanelDismissed()
  const projectDirectory = () => {
    const project = projects.selectedProject()
    return project?.missing ? undefined : project?.path
  }
  const [shellDirectories, setShellDirectories] = createSignal<string[]>([])
  const [shellFocus, requestShellFocus] = createSignal(0)
  const activeShell = () => shellDirectories().find((directory) => directory === projectDirectory())
  const [browserKey, setBrowserKey] = createSignal<string>()
  const [browserSessions, setBrowserSessions] = createSignal<ReadonlySet<string>>(new Set())
  const [browserFocus, requestBrowserFocus] = createSignal(0)
  const selectedBrowserKey = () => projects.selectedSession()?.id ?? projectDirectory() ?? ""
  const browserOpen = () => browserKey() === selectedBrowserKey()
  const markBrowser = (id: string) => {
    setBrowserSessions((current) => {
      if (!id || current.has(id)) return current
      const next = new Set(current)
      next.add(id)
      return next
    })
  }
  createEffect(() => {
    if (!browserOpen()) setBrowserKey(undefined)
  })
  const openShell = () => {
    setBrowserKey(undefined)
    const directory = projectDirectory()
    if (!directory) return
    if (!activeShell()) setShellDirectories((directories) => [...directories, directory])
    terminals.patch({ open: true, tab: "shell" })
    requestShellFocus((request) => request + 1)
  }
  const showTerminal = () => terminals.view().open && terminals.view().tab === "terminal"
  const showShell = () => terminals.view().open && terminals.view().tab === "shell" && !!activeShell()
  const showAside = () => !browserOpen() && (showShell() || showTerminal() || (terminals.view().open && terminals.view().tab === "plan" && runtime.hasPlan()) || planAvailable())
  // 命令一结束就收起面板：跑完的终端不再留在侧栏里占位。
  createEffect(() => {
    if (terminals.view().open && terminals.view().tab === "terminal" && terminals.visible().length === 0) terminals.patch({ open: false })
  })
  const [asidePane, setAsidePane] = createSignal<"terminal" | "shell" | "plan">("terminal")
  createEffect(() => {
    if (!showAside()) return
    setAsidePane(showShell() ? "shell" : showTerminal() ? "terminal" : "plan")
  })
  const asideWidth = () => (asidePane() === "plan" ? terminals.view().planWidth : terminals.view().width)
  const [asidePresent, setAsidePresent] = createSignal(false)
  const [resizing, setResizing] = createSignal(false)
  const resize = (event: PointerEvent) => {
    event.preventDefault()
    setResizing(true)
    const pane = asidePane()
    const start = event.clientX, width = asideWidth()
    const move = (event: PointerEvent) => {
      const next = Math.max(260, Math.min(700, width + start - event.clientX))
      terminals.patch(pane === "plan" ? { planWidth: next } : { width: next })
    }
    const end = () => {
      setResizing(false)
      window.removeEventListener("pointermove", move)
      window.removeEventListener("pointerup", end)
    }
    window.addEventListener("pointermove", move); window.addEventListener("pointerup", end)
    onResizeCleanup = end
  }
  let onResizeCleanup: (() => void) | undefined
  onCleanup(() => onResizeCleanup?.())
  const selected = () => projects.selectedSession()
  const isDraftView = () => (!selected() || isLocalDraft(selected())) && runtime.messages().length === 0
  const chromeTitle = () => {
    const session = selected()
    if (!session || isLocalDraft(session)) return draftSidebarTitle(runtime.composer())
    return formatSessionTitle(session.title)
  }
  const conversationParts = () => runtime.partsByMessage?.() ?? {}
  const showTerminalButton = () => sessionUsedTerminal(conversationParts(), terminals.items().length, Boolean(activeShell()))
  const showBrowserButton = () => {
    const id = selected()?.id
    // 先读会话内容再判断桌面环境，避免按钮的显示条件漏掉后续的工具调用。
    const used = sessionUsedBrowser(conversationParts(), Boolean(id && (browserSessions().has(id) || browserOpen())))
    return isTauri() && used
  }
  const toggleBrowser = () => {
    if (browserOpen()) {
      setBrowserKey(undefined)
      return
    }
    const key = selectedBrowserKey()
    if (key) markBrowser(key)
    setBrowserKey(key)
    requestBrowserFocus((request) => request + 1)
  }
  const titleInWindowChrome = () => usesCustomWindowControls() && isWindowsPlatform()
  const heading = () => (
    <SessionHeading
      title={chromeTitle()}
      showTerminal={showTerminalButton()}
      showBrowser={showBrowserButton()}
      shellOpen={showShell()}
      browserOpen={browserOpen()}
      terminalDisabled={!projectDirectory()}
      onShell={openShell}
      onBrowser={toggleBrowser}
    />
  )

  return (
    <section class="session">
      <Show when={usesCustomWindowControls()}>
        <ChromeDrag class="session-window-chrome">
          <Show when={titleInWindowChrome()}>{heading()}</Show>
          <WindowControls />
        </ChromeDrag>
      </Show>
      <div class="session-body">
        <div class="session-main">
          <Show when={!titleInWindowChrome()}>
            <ChromeDrag class="session-chrome">
              {heading()}
            </ChromeDrag>
          </Show>
          <ChildSessionBar />
          <Show when={selected()?.revert && !isDraftView()}>
            <div class="revert-banner" role="status">
              <span>已暂存回滚，尚未提交。提交后对话会回到标记处，提问内容放回输入框。</span>
              <button type="button" class="ghost-btn" onClick={() => void runtime.clearRevert()}>撤销暂存</button>
              <button type="button" class="send-btn stop" onClick={() => void runtime.commitRevert()}>提交回滚</button>
            </div>
          </Show>
          <Show when={projects.error()}>
            <div class="session-error">{projects.error()}</div>
          </Show>
          <Show when={!isDraftView()}><MessageTimeline asideOpen={asidePresent() || browserOpen()} /></Show>
          <div class="composer-region" classList={{ "draft-composer-region": isDraftView() }}>
            <SubagentDock />
            <QuestionDock />
            <PermissionDock />
            <QueueDock />
            <TerminalDock terminals={terminals} />
            <Composer />
            <ContextBar />
          </div>
        </div>
        <TerminalAside open={showAside()} width={asideWidth()} resizing={resizing()} keepMounted={shellDirectories().length > 0} onPresent={setAsidePresent}>
          <div class="aside-resize" onPointerDown={resize} role="separator" aria-orientation="vertical" aria-label="调整侧栏宽度" />
          <div class="terminal-aside-sheet">
            <header class="terminal-panel-head">
              <Show when={terminals.visible().length || asidePane() === "terminal"}>
                <button class="session-chrome-title" aria-pressed={asidePane() === "terminal"} classList={{ active: asidePane() === "terminal" }} onClick={() => terminals.patch({ open: true, tab: "terminal" })}>Agent 输出</button>
              </Show>
              <Show when={activeShell()}>
                <button class="session-chrome-title" aria-pressed={asidePane() === "shell"} classList={{ active: asidePane() === "shell" }} onClick={openShell}>项目终端</button>
              </Show>
              <Show when={runtime.hasPlan()}><button class="session-chrome-title" classList={{ active: asidePane() === "plan" }} onClick={() => terminals.patch({ open: true, tab: "plan" })}>计划</button></Show>
              <span class="terminal-head-space" />
              <button class="icon-btn" aria-label="收起侧栏" title="收起侧栏" onClick={() => { terminals.patch({ open: false }); chrome.closePlanPanel() }}>
                <Icon name="chevron-right" />
              </button>
            </header>
            <Show when={asidePresent() && asidePane() === "terminal"}>
              <Suspense fallback={<div class="terminal-notice">正在加载终端…</div>}>
                <TerminalPanel terminals={terminals} directory={projects.selectedProject()?.path ?? ""} sessionID={selected()?.id ?? ""} />
              </Suspense>
            </Show>
            <Show when={asidePresent() && asidePane() === "plan"}><TodoDock embedded /></Show>
            <For each={shellDirectories()}>
              {(directory) => (
                <div class="terminal-project-view" hidden={asidePane() !== "shell" || directory !== activeShell()}>
                  <Suspense fallback={<div class="terminal-notice">正在加载终端…</div>}>
                    <ProjectTerminal directory={directory} focusRequest={showShell() && directory === activeShell() ? shellFocus() : 0} onClose={() => {
                      setShellDirectories((directories) => directories.filter((item) => item !== directory))
                      terminals.patch(terminals.visible().length ? { tab: "terminal" } : { open: false })
                    }} />
                  </Suspense>
                </div>
              )}
            </For>
          </div>
        </TerminalAside>
        <Show when={isTauri() && selected() && !isLocalDraft(selected()) ? selected()!.id : undefined} keyed>
          {(id) => (
            <Suspense>
              <BrowserPreview
                session={{ id, directory: selected()?.directory ?? "" }}
                collapsed={!browserOpen()}
                hidden={!browserOpen() || chrome.overlayOpen()}
                focusRequest={browserFocus()}
                onReveal={() => {
                  markBrowser(id)
                  setBrowserKey(id)
                }}
                onClose={() => setBrowserKey(undefined)}
              />
            </Suspense>
          )}
        </Show>
      </div>
    </section>
  )
}
