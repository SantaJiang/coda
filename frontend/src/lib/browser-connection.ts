import { API_BASE } from "./config"

const RPC_ID = "experimental.browser"
const CONTROL_EVENT = `rpc.${RPC_ID}.control`

export type BrowserTab = {
  id: string
  url: string
  title: string
  loading: boolean
  canGoBack: boolean
  canGoForward: boolean
  generation: number
}

export type BrowserState = { tabs: BrowserTab[]; focusedTabID: string | null }

export type BrowserAction = {
  type: string
  tabID?: string
  url?: string
  focus?: boolean
  maxChars?: number
  frameID?: string
  ref?: string
  interactive?: boolean
  boxes?: boolean
  ignoreCache?: boolean
  maxLines?: number
  depth?: number
}

export class BrowserOperationError extends Error {
  constructor(readonly code: string, message: string) {
    super(message)
  }
}

export function connectBrowser(options: {
  directory: string
  sessionID: string
  state: () => BrowserState
  run: (action: BrowserAction, generation: number | undefined, signal: AbortSignal) => Promise<unknown>
  status: (status: "connecting" | "attached" | "closed", error?: string) => void
}) {
  const connection = new AbortController()
  const attachment = { sessionID: options.sessionID, connectionID: crypto.randomUUID() }
  const endpoint = new URL("/api/event", API_BASE)
  endpoint.searchParams.set("types", CONTROL_EVENT)
  const requests = new Map<string, AbortController>()
  let attached = false
  let started = false
  let outgoing = Promise.resolve()
  let active = Promise.resolve()
  let deadline = 0

  async function rpc<T>(method: string, input: Record<string, unknown>, signal = connection.signal): Promise<T> {
    const url = new URL(`/api/rpc/${RPC_ID}/${method}`, API_BASE)
    url.searchParams.set("location[directory]", options.directory)
    const response = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-coda-directory": encodeURIComponent(options.directory) },
      body: JSON.stringify({ input: { ...attachment, ...input } }),
      signal,
    })
    const body = await response.json()
    if (!response.ok) throw new BrowserOperationError(body.type ?? "unavailable", body.message ?? "浏览器接口暂不可用")
    return body.output as T
  }

  function close(error?: string) {
    if (connection.signal.aborted) return
    connection.abort()
    clearTimeout(deadline)
    for (const request of requests.values()) request.abort()
    requests.clear()
    options.status("closed", error)
  }

  function send(task: () => Promise<unknown>) {
    outgoing = outgoing.then(async () => {
      if (!connection.signal.aborted) await task()
    }).catch(() => close("浏览器与会话的连接已中断"))
  }

  function publish() {
    if (!attached) return
    // Take the latest inventory when the queued RPC executes, so navigation events cannot send stale tab state.
    send(() => rpc("state", { state: options.state() }))
  }

  async function attach() {
    while (!connection.signal.aborted) {
      try {
        const result = await rpc<string>("attach", { version: 4 })
        close(result === "replaced" ? "浏览器已连接到另一个窗口" : undefined)
        return
      } catch (error) {
        if (connection.signal.aborted) return
        if (!attached && error instanceof BrowserOperationError && error.code === "rpc.unavailable") {
          await new Promise((resolve) => setTimeout(resolve, 250))
          continue
        }
        close(error instanceof Error ? error.message : "无法连接浏览器")
        return
      }
    }
  }

  function command(requestID: string) {
    if (requests.has(requestID)) return
    const request = new AbortController()
    requests.set(requestID, request)
    active = active.then(async () => {
      try {
        if (request.signal.aborted) return
        const { action, generation } = await rpc<{ action: BrowserAction; generation?: number }>(
          "command", { requestID }, request.signal,
        )
        const value = await options.run(action, generation, request.signal)
        if (request.signal.aborted) return
        publish()
        send(() => rpc("result", { requestID, outcome: { type: "success", result: { value, files: [] } } }))
      } catch (error) {
        if (request.signal.aborted) return
        const code = error instanceof BrowserOperationError ? error.code : "operation_failed"
        const message = (error instanceof Error ? error.message : String(error)).slice(0, 2048)
        send(() => rpc("result", { requestID, outcome: { type: "failure", code, message } }))
      } finally {
        requests.delete(requestID)
      }
    })
  }

  function handle(data: string) {
    let event
    try {
      event = JSON.parse(data)
    } catch {
      return
    }
    if (!started && event?.type === "server.connected") {
      started = true
      void attach()
    }
    const control = event?.data
    if (event?.type !== CONTROL_EVENT || control?.connectionID !== attachment.connectionID) return
    if (control.type === "attached" && control.version === 4) {
      clearTimeout(deadline)
      attached = true
      publish()
      options.status("attached")
    }
    if (!attached || typeof control.requestID !== "string") return
    if (control.type === "command") command(control.requestID)
    if (control.type === "cancel") requests.get(control.requestID)?.abort()
  }

  function takeFrames(buffer: string) {
    buffer = buffer.replace(/\r\n/g, "\n")
    const chunks = buffer.split("\n\n")
    const rest = chunks.pop() ?? ""
    for (const chunk of chunks) {
      const data = chunk
        .split("\n")
        .filter((line) => line.startsWith("data:"))
        .map((line) => line.slice(5).trim())
        .join("\n")
      if (data) handle(data)
    }
    return rest
  }

  async function subscribe() {
    const decoder = new TextDecoder()
    while (!connection.signal.aborted) {
      let buffer = ""
      try {
        const response = await fetch(endpoint, { headers: { Accept: "text/event-stream" }, signal: connection.signal })
        if (!response.ok || !response.body) throw new Error(`event stream ${response.status}`)
        const reader = response.body.getReader()
        while (!connection.signal.aborted) {
          const { value, done } = await reader.read()
          if (done) {
            buffer += decoder.decode()
            takeFrames(`${buffer}\n\n`)
            break
          }
          buffer = takeFrames(buffer + decoder.decode(value, { stream: true }))
        }
      } catch {
        if (connection.signal.aborted) return
      }
      if (connection.signal.aborted) return
      await new Promise((resolve) => setTimeout(resolve, 400))
    }
  }

  deadline = window.setTimeout(() => { if (!attached) close("后端未响应浏览器连接") }, 12_000)
  void subscribe()
  options.status("connecting")
  return { publish, close }
}
