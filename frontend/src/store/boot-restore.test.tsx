import { afterEach, expect, it, vi } from "vitest"
import { render } from "solid-js/web"
import { AppProvider, useProjects, useRuntime } from "./app"
import type { ProjectApi, RuntimeApi } from "./contracts"
import type { AgentClient } from "./ports"
import { flushShared } from "../lib/shared"
import { saveLastSession, saveProjectSessions, saveProjects } from "../lib/persist"
import { saveTranscriptSnapshot } from "../lib/transcript-cache"
import { saveOutbox } from "../lib/outbox"
import type { Message, Session, TextPart } from "../lib/types"

vi.mock("../lib/persist", async (original) => ({
  ...await original<typeof import("../lib/persist")>(),
  resolveHomeDir: async () => null,
}))

const disposers: Array<() => void> = []
const project = { id: "p1", name: "app", path: "/tmp/boot", expanded: true }
const session: Session = { id: "s1", directory: "/tmp/boot", title: "上次的会话", time: { created: 1, updated: 1 } }
const user: Message = { id: "u1", sessionID: "s1", role: "user", time: { created: 1 } }
const reply: Message = { id: "a1", sessionID: "s1", role: "assistant", time: { created: 2 } }
const part = (id: string, messageID: string, body: string): TextPart => ({ id, sessionID: "s1", messageID, type: "text", text: body })

function mount() {
  const container = document.createElement("div")
  document.body.append(container)
  let projects!: ProjectApi
  let runtime!: RuntimeApi
  function Probe() { projects = useProjects(); runtime = useRuntime(); return null }
  const unreachable = () => Promise.reject(new Error("Failed to fetch"))
  const client = {
    healthcheck: async () => true,
    patchGlobalConfig: async () => undefined,
    listProjects: async () => [],
    listProviders: async () => ({ all: [], connected: [], default: {} }),
    listSessions: unreachable,
    listMessages: unreachable,
    listSessionStatuses: unreachable,
    listTodos: unreachable,
    listPermissions: unreachable,
    listQuestions: unreachable,
  } as unknown as AgentClient
  const dispose = render(() => <AppProvider ports={{ client, subscribe: () => () => {} }}><Probe /></AppProvider>, container)
  const close = () => { dispose(); container.remove() }
  disposers.push(close)
  return { projects, runtime, close }
}

function seed() {
  saveProjects([project])
  saveProjectSessions("p1", [session])
  saveLastSession("p1", "s1")
  saveTranscriptSnapshot("s1", [user, reply], { u1: [part("p1", "u1", "你好")], a1: [part("p2", "a1", "上次的回复")] })
}

afterEach(async () => {
  for (const dispose of disposers.splice(0)) dispose()
  await flushShared()
  localStorage.clear()
})

it("restores the last session and its transcript from cache while the backend is still down", async () => {
  seed()
  const app = mount()
  expect(app.projects.selectedSessionId()).toBe("s1")
  expect(app.projects.selectedSession()?.title).toBe("上次的会话")
  expect(app.runtime.messages().map((message) => message.id)).toEqual(["u1", "a1"])
  expect(app.runtime.partsByMessage().a1?.[0]).toMatchObject({ text: "上次的回复" })
  expect(app.projects.sessionsFor("/tmp/boot").map((item) => item.id)).toContain("s1")
  await Promise.resolve()
  expect(app.projects.error()).toBeNull()
})

it("restores the durable outbox into the queue of the restored session", async () => {
  seed()
  saveOutbox({ s1: [{ id: "q1", text: "离线时发的", attachments: [], agent: "build", model: { providerID: "t", modelID: "m" }, variant: null, directory: "/tmp/boot" }] })
  const app = mount()
  expect(app.runtime.queued().map((item) => item.text)).toEqual(["离线时发的"])
})

it("falls back to a fresh draft when there is no saved last session", async () => {
  saveProjects([project])
  const app = mount()
  expect(app.projects.selectedSessionId()).toBeNull()
  expect(app.runtime.messages()).toEqual([])
})

it("ignores a saved last session that is not in the cached session list", async () => {
  saveProjects([project])
  saveLastSession("p1", "gone")
  const app = mount()
  expect(app.projects.selectedSessionId()).toBeNull()
})