import { For, Show, createMemo, createSignal, onCleanup } from "solid-js"
import type { Terminal } from "@xterm/xterm"
import { highlightCode } from "../lib/highlight"
import { sanitizeHtml } from "../lib/sanitize"
import type { TerminalInfo, TerminalLog } from "../lib/terminal-contracts"
import { defaultTerminalClient, type TerminalClient } from "../lib/terminal-client"
import { terminalStatusLabel, type Terminals } from "../lib/terminals"
import { TerminalScreen } from "./TerminalScreen"

export default function TerminalPanel(props: { terminals: Terminals; directory: string; sessionID: string }) {
  const t = props.terminals
  return (
    <div class="terminal-panel">
      <Show when={t.error()}>
        <div class="terminal-notice" role="alert">{t.error()}</div>
      </Show>
      <Show when={t.selected()?.id} keyed fallback={<div class="terminal-notice">此会话暂无 Agent 命令输出</div>}>
        {(id) => {
          const info = () => t.selected()!
          return (
            <>
              <div class="terminal-task-picker">
                <select aria-label="选择 Agent 命令" value={id} onChange={(event) => t.open(event.currentTarget.value)}>
                  <For each={t.visible()}>
                    {(item) => <option value={item.id} selected={item.id === id}>{terminalStatusLabel(item)} · {item.command}</option>}
                  </For>
                </select>
              </div>
              <TerminalOutput
                client={t.client}
                directory={props.directory}
                sessionID={props.sessionID}
                info={info()}
                scroll={t.view().scroll[id] ?? 0}
                onScroll={(scroll) => t.patch({ scroll: { ...t.view().scroll, [id]: scroll } })}
              />
            </>
          )
        }}
      </Show>
    </div>
  )
}

const PAGE = 64 * 1024
const INITIAL_TAIL = 512 * 1024

export function TerminalOutput(props: {
  client?: TerminalClient
  directory: string
  sessionID: string
  info: TerminalInfo
  scroll: number
  onScroll: (value: number) => void
}) {
  const client = props.client ?? defaultTerminalClient
  const { directory, sessionID } = props
  const { id } = props.info
  const initialScroll = props.scroll
  const [error, setError] = createSignal("")
  const [earlier, setEarlier] = createSignal(false)
  const [loading, setLoading] = createSignal(true)
  const [ready, setReady] = createSignal(false)
  const [hasOutput, setHasOutput] = createSignal(false)
  const [status, setStatus] = createSignal<TerminalInfo["status"]>()
  const [following, setFollowing] = createSignal(true)
  const command = createMemo(() => sanitizeHtml(highlightCode(props.info.command, "bash")))
  const silenceMessage = () => {
    const current = status() ?? props.info.status
    return current === "running" || current === "starting" ? "运行中，暂未产生输出" : "终端已结束，暂无输出"
  }
  let terminal: Terminal
  let disposed = false
  let disconnect: (() => void) | undefined
  let offScroll: { dispose(): void } | undefined
  let earliest = 0
  let cursor = 0
  let baseCursor = 0
  let ended = false
  let restoring = false

  const write = (frame: TerminalLog) => {
    if (frame.truncated) terminal.writeln("[更早的输出已轮转]")
    if (frame.data) {
      terminal.write(Uint8Array.from(atob(frame.data), (char) => char.charCodeAt(0)))
      setHasOutput(true)
    }
    cursor = frame.cursor
    baseCursor = frame.baseCursor
    ended = frame.ended === true
    setStatus(frame.status)
  }

  const connect = () => {
    if (disposed || ended) return
    disconnect = client.subscribe(directory, sessionID, id, cursor,
      (frame) => { if (!disposed) write(frame) },
      (message) => { if (!disposed) setError(message) })
  }

  const scrollOffset = () => {
    const { baseY, viewportY } = terminal.buffer.active
    return baseY - viewportY
  }
  const updateScroll = () => {
    if (restoring || disposed) return
    const offset = scrollOffset()
    setFollowing(offset === 0)
    props.onScroll(offset)
  }

  const refresh = async (older = false) => {
    setLoading(true)
    setError("")
    disconnect?.()
    disconnect = undefined
    let reconnect = older
    try {
      const first = await client.log(directory, sessionID, id, older ? Math.max(baseCursor, earliest - PAGE) : undefined)
      const start = older ? first.start : Math.max(first.start, first.endCursor - INITIAL_TAIL)
      const end = older ? cursor : first.endCursor
      const frames = start === first.start ? [first] : []
      let next = frames.length ? first.cursor : start
      while (next < end && !disposed) {
        const frame = await client.log(directory, sessionID, id, next, Math.min(PAGE, end - next))
        if (frame.cursor <= next) throw new Error("终端日志读取中断，请重试")
        frames.push(frame)
        next = frame.cursor
      }
      if (disposed) return
      restoring = true
      if (older) terminal.reset()
      earliest = start
      for (const frame of frames) write(frame)
      setEarlier(earliest > baseCursor)
      reconnect = true
      // The callback runs after xterm has parsed all pages and recalculated scrollback.
      terminal.write("", () => {
        if (disposed) return
        if (older) terminal.scrollToTop()
        else if (initialScroll > 0) terminal.scrollLines(-initialScroll)
        restoring = false
        if (older || initialScroll > 0) updateScroll()
        setReady(true)
        setLoading(false)
        connect()
      })
      return
    } catch (err) {
      if (disposed) return
      setError(err instanceof Error ? err.message : String(err))
    }
    setLoading(false)
    if (reconnect) connect()
  }

  onCleanup(() => {
    disposed = true
    disconnect?.()
    offScroll?.dispose()
  })

  return (
    <div class="terminal-output">
      <div class="terminal-command" title={props.info.cwd}>
        <span aria-hidden="true">$</span>
        <code innerHTML={command()} />
      </div>
      <Show when={!error() && !hasOutput()}>
        <div class="terminal-notice" role="status">
          {ready() ? silenceMessage() : "正在加载终端输出…"}
        </div>
      </Show>
      <Show when={earlier()}>
        <button type="button" class="terminal-earlier" disabled={loading()} onClick={() => void refresh(true)}>
          {loading() ? "加载中…" : "加载更早日志"}
        </button>
      </Show>
      <Show when={error()}>
        <div class="terminal-notice" role="alert">
          {error()}
          <Show when={!ready()}>
            <button type="button" class="terminal-earlier" onClick={() => void refresh()}>重试</button>
          </Show>
        </div>
      </Show>
      <TerminalScreen onReady={(instance) => {
        terminal = instance
        offScroll = terminal.onScroll(updateScroll)
        void refresh()
      }} />
      <Show when={!following()}>
        <button type="button" class="terminal-follow" onClick={() => terminal.scrollToBottom()}>回到最新</button>
      </Show>
    </div>
  )
}
