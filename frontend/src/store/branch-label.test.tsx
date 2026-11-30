import { afterEach, expect, it, vi } from "vitest"
import { render } from "solid-js/web"
import { ContextBar } from "../components/ContextBar"
import { STORAGE_KEYS } from "../lib/config"
import { translateWireEvent } from "../lib/v2-events"
import { AppProvider } from "./app"
import type { AgentClient, EventSubscribe } from "./ports"

const directory = "/tmp/project"
let dispose: (() => void) | undefined

function mount(getVcs: AgentClient["getVcs"]) {
  localStorage.setItem(STORAGE_KEYS.projects, JSON.stringify([{ id: "p", name: "Project", path: directory, expanded: true }]))
  const host = document.createElement("div")
  document.body.append(host)

  const client = {
    getVcs,
    healthcheck: async () => true,
    patchGlobalConfig: async () => undefined,
    listProjects: async () => [],
    listSessions: async () => [],
    listProviders: async () => ({ all: [], connected: [], default: {} }),
  } as unknown as AgentClient
  let receive!: Parameters<EventSubscribe>[0]
  const subscribe: EventSubscribe = (onEvent, onStatus) => {
    receive = onEvent
    onStatus?.(true)
    return () => {}
  }
  const unmount = render(() => <AppProvider ports={{ client, subscribe }}><ContextBar /></AppProvider>, host)
  dispose = () => { unmount(); host.remove() }

  return {
    text: () => host.querySelector(".ctx-branch .ctx-label")?.textContent,
    branchEvent(path: string, branch?: string) {
      for (const event of translateWireEvent({
        type: "vcs.branch.updated",
        location: { directory: path },
        data: branch === undefined ? {} : { branch },
      })) receive(event)
    },
  }
}

afterEach(() => {
  dispose?.()
  dispose = undefined
  vi.useRealTimers()
  localStorage.clear()
})

it("retries when the initial VCS response has no branch", async () => {
  vi.useFakeTimers()
  const getVcs = vi.fn<AgentClient["getVcs"]>()
    .mockResolvedValueOnce({ branch: null })
    .mockResolvedValueOnce({ branch: "feature/ready" })
  const label = mount(getVcs)

  await vi.advanceTimersByTimeAsync(0)
  expect(getVcs).toHaveBeenCalledExactlyOnceWith(directory)
  expect(label.text()).toBe("—")
  await vi.advanceTimersByTimeAsync(1200)
  expect(getVcs).toHaveBeenCalledTimes(2)
  expect(label.text()).toBe("feature/ready")
})

it("applies project branch events without accepting a stale snapshot or another project's branch", async () => {
  let finishRequest!: (info: { branch: string }) => void
  const request = new Promise<{ branch: string }>((resolve) => { finishRequest = resolve })
  const getVcs = vi.fn(() => request)
  const label = mount(getVcs)
  await vi.waitFor(() => expect(getVcs).toHaveBeenCalledExactlyOnceWith(directory))

  label.branchEvent("/tmp/another-project", "incorrect-project")
  expect(label.text()).toBe("—")
  label.branchEvent(directory, "feature/live")
  expect(label.text()).toBe("feature/live")
  finishRequest({ branch: "obsolete-snapshot" })
  await request
  expect(label.text()).toBe("feature/live")
  label.branchEvent(directory)
  expect(label.text()).toBe("—")
})
