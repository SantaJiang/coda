import { afterEach, expect, it, vi } from "vitest"
import { render } from "solid-js/web"

const connection = vi.hoisted(() => ({ connectBrowser: vi.fn(() => ({ publish() {}, close() {} })) }))

vi.mock("../lib/browser-connection", () => ({
  connectBrowser: connection.connectBrowser,
  BrowserOperationError: class BrowserOperationError extends Error {
    constructor(readonly code: string, message: string) {
      super(message)
    }
  },
}))
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }))
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}) }))

import BrowserPreview from "./BrowserPreview"

const cleanups: Array<() => void> = []

afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup()
  connection.connectBrowser.mockClear()
})

it("attaches the open desktop session without asking the user to connect", () => {
  vi.stubGlobal("ResizeObserver", class {
    observe() {}
    disconnect() {}
  })
  const container = document.createElement("div")
  document.body.append(container)
  const dispose = render(() => (
    <BrowserPreview
      session={{ id: "ses_1", directory: "/repo" }}
      collapsed
      hidden
      focusRequest={0}
      onReveal={() => {}}
      onClose={() => {}}
    />
  ), container)
  cleanups.push(() => {
    dispose()
    container.remove()
    vi.unstubAllGlobals()
  })

  expect(connection.connectBrowser).toHaveBeenCalledWith(expect.objectContaining({
    sessionID: "ses_1",
    directory: "/repo",
  }))
  expect(container.querySelector("aside")?.hasAttribute("hidden")).toBe(true)
  expect(container.textContent).not.toContain("连接 Agent")
  expect(container.textContent).toContain("正在连接会话")
})
