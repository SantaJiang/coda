import { Show, createEffect, createSignal, onCleanup } from "solid-js"
import type { Terminal } from "@xterm/xterm"
import { createProjectPty, projectPtySocket, removeProjectPty, resizeProjectPty } from "../lib/api"
import { TerminalScreen } from "./TerminalScreen"

export default function ProjectTerminal(props: { directory: string; focusRequest: number; onClose: () => void }) {
  const directory = props.directory
  const [status, setStatus] = createSignal<"connecting" | "connected" | "disconnected" | "exited">("connecting")
  const [error, setError] = createSignal("")
  let disposed = false
  let terminal: Terminal
  let id: string | undefined
  let socket: WebSocket | undefined
  let resizeTimer: number | undefined
  let offData: { dispose(): void } | undefined
  let offResize: { dispose(): void } | undefined
  let sizing = false
  let sentSize = ""

  const remove = (id: string) => void removeProjectPty(directory, id).catch(() => {})
  const onPageHide = (event: PageTransitionEvent) => {
    if (!event.persisted && id) remove(id)
  }
  window.addEventListener("pagehide", onPageHide)
  createEffect(() => {
    if (!props.focusRequest || status() !== "connected") return
    const frame = requestAnimationFrame(() => terminal.focus())
    onCleanup(() => cancelAnimationFrame(frame))
  })
  // 终端进程退出（用户 exit 或 shell 结束）就把这个终端关掉，不再留一个死面板。
  createEffect(() => {
    if (status() === "exited") props.onClose()
  })
  const resize = () => {
    window.clearTimeout(resizeTimer)
    resizeTimer = window.setTimeout(async () => {
      if (disposed || !id || sizing || status() !== "connected") return
      const target = id
      const { cols, rows } = terminal
      const size = `${cols}x${rows}`
      if (size === sentSize) return
      sizing = true
      try {
        await resizeProjectPty(directory, target, cols, rows)
        if (id === target) sentSize = size
      } catch {
        // A later resize or reconnect sends the current dimensions again.
      } finally {
        sizing = false
        if (!disposed && (id !== target || terminal.cols !== cols || terminal.rows !== rows)) resize()
      }
    }, 60)
  }

  const connect = async (fresh = false) => {
    setStatus("connecting")
    setError("")
    sentSize = ""
    try {
      if (fresh && id) {
        remove(id)
        id = undefined
      }
      if (!id) {
        const created = await createProjectPty(directory)
        if (disposed) { remove(created); return }
        id = created
      }
      const url = await projectPtySocket(directory, id)
      if (disposed) return
      const connection = new WebSocket(url)
      socket = connection
      connection.binaryType = "arraybuffer"
      connection.onopen = () => {
        if (disposed) return
        // Attaching replays the backend buffer from the start.
        terminal.reset()
        setStatus("connected")
        resize()
      }
      connection.onmessage = (event: MessageEvent<string | ArrayBuffer>) => {
        if (disposed) return
        if (typeof event.data === "string") terminal.write(event.data)
        else {
          const bytes = new Uint8Array(event.data)
          // The backend sends the replay cursor as a NUL-prefixed binary frame.
          if (bytes[0] !== 0) terminal.write(bytes)
        }
      }
      connection.onclose = (event) => {
        if (disposed) return
        setStatus(event.code === 1000 || event.code === 4404 ? "exited" : "disconnected")
      }
    } catch (err) {
      if (disposed) return
      setError(err instanceof Error ? err.message : String(err))
      setStatus("disconnected")
    }
  }

  onCleanup(() => {
    disposed = true
    window.removeEventListener("pagehide", onPageHide)
    window.clearTimeout(resizeTimer)
    offResize?.dispose()
    offData?.dispose()
    socket?.close()
    if (id) remove(id)
  })

  return (
    <div class="terminal-panel project-terminal">
      <div class="terminal-project-bar">
        <span class="truncate" title={directory}>{directory}</span>
        <button type="button" class="terminal-action" onClick={props.onClose}>关闭终端</button>
      </div>
      <Show when={status() !== "connected"}>
        <div class="terminal-notice" role={error() ? "alert" : "status"}>
          {error() || (status() === "connecting" ? "正在连接项目终端…" : status() === "exited" ? "终端已退出" : "项目终端连接已断开")}
          <Show when={status() === "disconnected"}>
            <button type="button" class="terminal-action" onClick={() => void connect()}>重新连接</button>
          </Show>
          <Show when={status() !== "connecting"}>
            <button type="button" class="terminal-action" onClick={() => void connect(true)}>新建终端</button>
          </Show>
        </div>
      </Show>
      <TerminalScreen interactive onReady={(instance) => {
        terminal = instance
        offData = terminal.onData((data) => {
          if (socket?.readyState === WebSocket.OPEN) socket.send(data)
        })
        offResize = terminal.onResize(resize)
        void connect()
      }} />
    </div>
  )
}
