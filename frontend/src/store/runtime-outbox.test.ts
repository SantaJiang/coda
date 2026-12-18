import { describe, expect, it, vi } from "vitest"
import { createStore } from "solid-js/store"
import { initialState, type AppState, type QueuedMessage } from "./state"
import type { AgentClient } from "./ports"
import { createRuntimeSlice } from "./runtime-slice"
import type { Session } from "../lib/types"

function setup(connection: AppState["connection"], overrides: Partial<AgentClient> = {}) {
  const [state, setState] = createStore<AppState>({
    ...structuredClone(initialState),
    connection,
    selectedProjectId: "p1",
    selectedSessionId: "s1",
    projects: [{ id: "p1", name: "app", path: "/tmp/app", expanded: true }],
    sessionsByProject: { "/tmp/app": [{ id: "s1", directory: "/tmp/app", title: "session", time: { created: 1, updated: 1 } }] },
    status: { s1: { type: "idle" } },
    drafts: { "session:s1": { composer: "离线也要发", attachments: [] } },
    configuredModels: [{ id: "m", name: "model", providerID: "test", providerName: "Test", modelID: "model", baseURL: "https://example.com", apiKey: "fixture" }],
    selectedModelKey: "test/model",
  })
  const client = {
    updateSessionPermission: vi.fn().mockResolvedValue(undefined),
    promptAsync: vi.fn().mockResolvedValue(undefined),
    createSession: vi.fn(),
    listMessages: vi.fn().mockResolvedValue([]),
    listSessionStatuses: vi.fn().mockResolvedValue({}),
    listPermissions: vi.fn().mockResolvedValue([]),
    listQuestions: vi.fn().mockResolvedValue([]),
    listTodos: vi.fn().mockResolvedValue([]),
    ...overrides,
  } as unknown as AgentClient
  const runtime = createRuntimeSlice({ state, setState, client }, { skipQueueFlush: {}, sendAfterIdle: {}, flushing: {} })
  return { state, setState, client, runtime }
}

const queued = (text: string): QueuedMessage => ({
  id: "q-offline",
  text,
  attachments: [],
  agent: "build",
  model: { providerID: "test", modelID: "model" },
  variant: null,
  directory: "/tmp/app",
})

describe("offline outbox", () => {
  it("queues a send locally while disconnected instead of failing it", async () => {
    const { runtime, state, client } = setup("disconnected")
    await runtime.send()
    expect(client.promptAsync).not.toHaveBeenCalled()
    expect(state.queuedBySession.s1?.map((item) => item.text)).toEqual(["离线也要发"])
    expect(state.drafts["session:s1"].composer).toBe("")
    expect(state.messages.s1 ?? []).toHaveLength(0)
  })

  it("queues a send locally during startup before the first connection", async () => {
    const { runtime, state, client } = setup("connecting")
    await runtime.send()
    expect(client.promptAsync).not.toHaveBeenCalled()
    expect(state.queuedBySession.s1).toHaveLength(1)
  })

  it("does not flush the queue until the connection is established", async () => {
    for (const connection of ["connecting", "disconnected"] as const) {
      const { runtime, state, setState, client } = setup(connection)
      setState("queuedBySession", "s1", [queued("等待重连")])
      await runtime.flushQueue("s1")
      expect(client.promptAsync).not.toHaveBeenCalled()
      expect(state.queuedBySession.s1).toHaveLength(1)
    }
  })

  it("creates a backend session for a queued local draft and delivers on reconnect", async () => {
    const created: Session = { id: "sNew", directory: "/tmp/app", title: "", time: { created: 2, updated: 2 } }
    const { runtime, state, setState, client } = setup("connected", { createSession: vi.fn().mockResolvedValue(created) })
    setState("selectedSessionId", "draft_1")
    setState("draft", true)
    setState("draftSessionsByProject", "/tmp/app", [{ id: "draft_1", localDraft: true, directory: "/tmp/app", title: "draft", time: { created: 1, updated: 1 } }])
    setState("queuedBySession", "draft_1", [queued("离线第一条")])

    await runtime.flushDraftQueues()

    expect(client.createSession).toHaveBeenCalledWith("/tmp/app", expect.objectContaining({ providerID: "test" }), "build", expect.any(Array))
    expect(client.promptAsync).toHaveBeenCalledWith("/tmp/app", "sNew", expect.objectContaining({ text: "离线第一条" }))
    expect(state.queuedBySession.sNew ?? []).toHaveLength(0)
    expect(state.queuedBySession.draft_1).toBeUndefined()
    expect(state.selectedSessionId).toBe("sNew")
    expect(state.draft).toBe(false)
    expect(state.draftSessionsByProject["/tmp/app"] ?? []).toHaveLength(0)
    expect(state.sessionsByProject["/tmp/app"].some((session) => session.id === "sNew")).toBe(true)
  })

  it("leaves draft queues untouched while still disconnected", async () => {
    const { runtime, state, setState, client } = setup("disconnected")
    setState("draftSessionsByProject", "/tmp/app", [{ id: "draft_1", localDraft: true, directory: "/tmp/app", title: "draft", time: { created: 1, updated: 1 } }])
    setState("queuedBySession", "draft_1", [queued("还在离线")])
    await runtime.flushDraftQueues()
    expect(client.createSession).not.toHaveBeenCalled()
    expect(state.queuedBySession.draft_1).toHaveLength(1)
  })

  it("skips reconciliation for local drafts that have no backend transcript", async () => {
    const { runtime, state, setState, client } = setup("connected")
    setState("draftSessionsByProject", "/tmp/app", [{ id: "draft_1", localDraft: true, directory: "/tmp/app", title: "draft", time: { created: 1, updated: 1 } }])
    await runtime.settleSession("draft_1")
    expect(client.listMessages).not.toHaveBeenCalled()
    expect(state.settlingBySession.draft_1).toBeUndefined()
  })
})