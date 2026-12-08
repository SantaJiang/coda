import { afterEach, expect, it, vi } from "vitest"
import { connectBrowser } from "./browser-connection"

const CONTROL = "rpc.experimental.browser.control"

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

it("attaches the session once the desktop event stream is connected", async () => {
  const statuses: string[] = []
  const attaches: string[] = []
  let send = (_frame: string) => {}
  let openStream = () => {}
  const streamReady = new Promise<void>((resolve) => { openStream = resolve })
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    if (url.includes("/api/event")) {
      const body = new ReadableStream({
        start(controller) {
          const abort = () => controller.error(new DOMException("aborted", "AbortError"))
          if (init?.signal?.aborted) {
            abort()
            return
          }
          init?.signal?.addEventListener("abort", abort, { once: true })
          send = (frame) => controller.enqueue(new TextEncoder().encode(frame))
          openStream()
        },
      })
      return new Response(body, { status: 200 })
    }
    const payload = JSON.parse(String(init?.body)) as { input: { connectionID: string } }
    attaches.push(payload.input.connectionID)
    return new Promise<Response>((_resolve, reject) => {
      const abort = () => reject(new DOMException("aborted", "AbortError"))
      if (init?.signal?.aborted) {
        abort()
        return
      }
      init?.signal?.addEventListener("abort", abort, { once: true })
    })
  }))

  const connection = connectBrowser({
    directory: "/repo",
    sessionID: "ses_1",
    state: () => ({ tabs: [], focusedTabID: null }),
    run: async () => ({}),
    status: (status) => statuses.push(status),
  })
  await streamReady
  send(`data: ${JSON.stringify({ type: "server.connected", data: {} })}\n\n`)
  await vi.waitFor(() => expect(attaches).toHaveLength(1))
  send(`data: ${JSON.stringify({ type: CONTROL, data: { type: "attached", connectionID: attaches[0], version: 4 } })}\n\n`)
  await vi.waitFor(() => expect(statuses).toContain("attached"))
  expect(statuses[0]).toBe("connecting")
  connection.close()
})
