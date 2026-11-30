import { render } from "solid-js/web"
import { createSignal } from "solid-js"
import { afterEach, expect, it, vi } from "vitest"
import TerminalPanel, { TerminalOutput } from "./TerminalPanel"
import type { TerminalClient } from "../lib/terminal-client"
import type { TerminalLog } from "../lib/terminal-contracts"
import type { TerminalInfo } from "../lib/api"
import type { Terminals } from "../lib/terminals"

const mocked = vi.hoisted(() => ({ instances: [] as any[] }))
vi.mock("../store/theme", () => ({
  useTheme: () => ({ theme: () => "light", resolvedTheme: () => "light" }),
}))
vi.mock("../lib/api", async (original) => ({
  ...(await original<typeof import("../lib/api")>()),
  terminalLog: vi.fn().mockResolvedValue({
    data: "5L2g5aW9",
    start: 0,
    cursor: 6,
    baseCursor: 0,
    endCursor: 6,
    truncated: false,
    status: "running",
  }),
  terminalStreamURL: () => "http://localhost/terminal-stream",
}))
vi.mock("@xterm/addon-fit", () => ({ FitAddon: class { fit() {} } }))
vi.mock("@xterm/xterm", () => ({
  Terminal: class {
    options: { disableStdin: boolean }
    textarea = document.createElement("textarea")
    buffer = { active: { baseY: 0, viewportY: 0 } }
    selectAll = vi.fn()
    keyHandler?: (event: KeyboardEvent) => boolean
    attachCustomKeyEventHandler(handler: (event: KeyboardEvent) => boolean) {
      this.keyHandler = handler
    }
    scrollHandler?: () => void
    write = vi.fn((data: string | Uint8Array, callback?: () => void) => {
      const text = typeof data === "string" ? data : new TextDecoder().decode(data)
      const buffer = this.buffer.active
      const atBottom = buffer.viewportY === buffer.baseY
      buffer.baseY += text.split("\n").length - 1
      this.scrollToLine(atBottom ? buffer.baseY : buffer.viewportY)
      callback?.()
    })
    dispose = vi.fn()
    constructor(options: { disableStdin: boolean }) {
      this.options = options
      mocked.instances.push(this)
    }
    open(host: HTMLElement) { host.append(this.textarea) }
    loadAddon() {}
    scrollToLine(value: number) {
      this.buffer.active.viewportY = Math.max(0, value)
      this.scrollHandler?.()
    }
    scrollToBottom() { this.scrollToLine(this.buffer.active.baseY) }
    scrollToTop() { this.scrollToLine(0) }
    scrollLines(value: number) { this.scrollToLine(this.buffer.active.viewportY + value) }
    onScroll(handler: () => void) {
      this.scrollHandler = handler
      return { dispose() {} }
    }
    hasSelection() { return false }
  },
}))
let cleanup: (() => void) | undefined
afterEach(() => {
  cleanup?.()
  document.body.replaceChildren()
  mocked.instances.length = 0
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

it("supports read-only selection and exposes the command with terminal status", async () => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  )
  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValue(new Response('data: {"data":"","cursor":6,"baseCursor":0,"start":6,"endCursor":6,"truncated":false,"status":"completed","ended":true}\n\n')),
  )
  const info: TerminalInfo = {
    id: "first",
    sessionID: "one",
    rootSessionID: "one",
    command: "bun install",
    cwd: "/private/project",
    startedAt: Date.now(),
    lastOutputAt: Date.now(),
    status: "running",
    cursor: 6,
    baseCursor: 0,
  }
  const [selected, setSelected] = createSignal("first")
  const items = [info, { ...info, id: "second", command: "bun test" }]
  const model = {
    visible: () => items,
    selected: () => items.find((item) => item.id === selected()),
    view: () => ({ scroll: {} }),
    patch: () => {},
    open: setSelected,
    error: () => "",
  } as unknown as Terminals
  const host = document.createElement("div")
  document.body.append(host)
  const composer = document.createElement("textarea")
  document.body.append(composer)
  composer.focus()
  cleanup = render(() => <TerminalPanel terminals={model} directory="/private/project" sessionID="one" />, host)
  await vi.waitFor(() => expect(mocked.instances).toHaveLength(1))
  const terminal = mocked.instances[0]
  expect(terminal.options.disableStdin).toBe(true)
  expect(terminal.textarea.readOnly).toBe(true)
  expect(terminal.textarea.getAttribute("aria-label")).toBe("Agent 命令输出")
  await vi.waitFor(() => expect(new TextDecoder().decode(terminal.write.mock.calls[0]?.[0])).toBe("你好"))
  await new Promise((resolve) => setTimeout(resolve, 0))
  expect(document.activeElement).toBe(composer)
  expect(host.querySelector(".terminal-command code")?.textContent).toBe("bun install")
  const picker = host.querySelector("select")!
  expect(picker.value).toBe("first")
  picker.value = "second"
  picker.dispatchEvent(new Event("change", { bubbles: true }))
  expect(host.querySelector(".terminal-command code")?.textContent).toBe("bun test")
  expect(terminal.keyHandler(new KeyboardEvent("keydown", { key: "a", metaKey: true }))).toBe(false)
  expect(terminal.selectAll).toHaveBeenCalledOnce()
})

it("shows a silent command explicitly and replaces the notice when streamed output arrives", async () => {
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} })
  let emit!: (frame: TerminalLog) => void
  const client = {
    log: vi.fn().mockResolvedValue({ data: "", start: 0, cursor: 0, baseCursor: 0, endCursor: 0, truncated: false, status: "running" }),
    subscribe: vi.fn((_dir, _session, _id, _cursor, onFrame) => { emit = onFrame; return () => {} }),
  } as unknown as TerminalClient
  const host = document.createElement("div")
  document.body.append(host)
  const info: TerminalInfo = { id: "silent", sessionID: "one", rootSessionID: "one", command: "curl -sL https://example.test/file", cwd: "/tmp", startedAt: 1, lastOutputAt: 1, status: "running", cursor: 0, baseCursor: 0 }
  cleanup = render(() => <TerminalOutput client={client} directory="/tmp" sessionID="one" info={info} scroll={0} onScroll={() => {}} />, host)
  await vi.waitFor(() => expect(host.textContent).toContain("暂未产生输出"))
  expect(host.querySelector(".terminal-readonly-banner")).toBeNull()
  expect(host.querySelector(".terminal-command code")?.textContent).toBe(info.command)
  emit({ data: btoa("download complete\r\n"), start: 0, cursor: 19, baseCursor: 0, endCursor: 19, truncated: false, status: "completed", ended: true })
  expect(new TextDecoder().decode(mocked.instances[0].write.mock.lastCall[0])).toBe("download complete\r\n")
  expect(host.textContent).not.toContain("暂未产生输出")
})

it("keeps the inspected buffer line while new ANSI output arrives", async () => {
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} })
  let emit!: (frame: TerminalLog) => void
  const frame = (text: string): TerminalLog => ({ data: btoa(text), start: 0, cursor: text.length, baseCursor: 0, endCursor: text.length, truncated: false, status: "running" })
  const client = {
    log: vi.fn().mockResolvedValue(frame("line\r\n".repeat(200))),
    subscribe: vi.fn((_d, _s, _id, _at, onFrame) => { emit = onFrame; return () => {} }),
  } as unknown as TerminalClient
  const host = document.createElement("div")
  document.body.append(host)
  const info = { id: "stream", status: "running", command: "build", cursor: 1 } as TerminalInfo
  const onScroll = vi.fn()
  cleanup = render(() => <TerminalOutput client={client} directory="/tmp" sessionID="one" info={info} scroll={0} onScroll={onScroll} />, host)
  await vi.waitFor(() => expect(client.subscribe).toHaveBeenCalledOnce())
  const terminal = mocked.instances[0]
  terminal.scrollToLine(80)
  expect(host.querySelector(".terminal-follow")).not.toBeNull()
  const ansi = "\x1b[32mnext line\x1b[0m\r\nanother line\r\n"
  emit(frame(ansi))
  expect(new TextDecoder().decode(terminal.write.mock.lastCall[0])).toBe(ansi)
  expect(terminal.buffer.active.viewportY).toBe(80)
  expect(onScroll).toHaveBeenLastCalledWith(122)
  expect(host.querySelector(".terminal-follow")).not.toBeNull()
})
