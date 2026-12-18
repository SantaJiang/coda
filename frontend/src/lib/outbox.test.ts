import { afterEach, describe, expect, it } from "vitest"
import { loadOutbox, saveOutbox } from "./outbox"
import { STORAGE_KEYS } from "./config"
import type { QueuedMessage } from "../store/state"

const item = (id: string, text = "离线消息"): QueuedMessage => ({
  id,
  text,
  attachments: [],
  agent: "build",
  model: { providerID: "test", modelID: "model" },
  variant: null,
  directory: "/tmp/app",
})

afterEach(() => localStorage.clear())

describe("durable outbox", () => {
  it("round-trips queued messages per session", () => {
    saveOutbox({ s1: [item("q1"), item("q2")], s2: [item("q3")] })
    const loaded = loadOutbox()
    expect(loaded.s1?.map((entry) => entry.id)).toEqual(["q1", "q2"])
    expect(loaded.s2?.map((entry) => entry.id)).toEqual(["q3"])
  })

  it("removes the key when nothing is queued", () => {
    saveOutbox({ s1: [item("q1")] })
    saveOutbox({ s1: [] })
    expect(localStorage.getItem(STORAGE_KEYS.outbox)).toBeNull()
    expect(loadOutbox()).toEqual({})
  })

  it("filters malformed entries on load", () => {
    localStorage.setItem(STORAGE_KEYS.outbox, JSON.stringify({
      s1: [
        item("ok"),
        { id: "no-model", text: "x", attachments: [], agent: "build" },
        { id: "empty", text: "  ", attachments: [], agent: "build", model: { providerID: "t", modelID: "m" } },
      ],
      s2: "not a list",
    }))
    const loaded = loadOutbox()
    expect(loaded.s1?.map((entry) => entry.id)).toEqual(["ok"])
    expect(loaded.s2).toBeUndefined()
  })

  it("keeps small sessions when a huge one exceeds the budget", () => {
    saveOutbox({ big: [item("q-big", "x".repeat(1_200_000))], small: [item("q-small")] })
    const loaded = loadOutbox()
    expect(loaded.big).toBeUndefined()
    expect(loaded.small?.map((entry) => entry.id)).toEqual(["q-small"])
  })

  it("tolerates corrupted storage", () => {
    localStorage.setItem(STORAGE_KEYS.outbox, "[broken")
    expect(loadOutbox()).toEqual({})
  })
})