import { afterEach, describe, expect, it, vi } from "vitest"
import {
  cancelTranscriptPersist,
  dropTranscriptSnapshot,
  flushPendingTranscriptPersist,
  loadTranscriptSnapshot,
  saveTranscriptSnapshot,
  scheduleTranscriptPersist,
} from "./transcript-cache"
import { STORAGE_KEYS } from "./config"
import type { Message, TextPart } from "./types"

const user = (id: string, sessionID: string): Message => ({ id, sessionID, role: "user", time: { created: 1 } })
const assistant = (id: string, sessionID: string): Message => ({ id, sessionID, role: "assistant", time: { created: 2 } })
const text = (id: string, messageID: string, sessionID: string, body: string): TextPart => ({ id, sessionID, messageID, type: "text", text: body })

afterEach(() => {
  flushPendingTranscriptPersist()
  vi.useRealTimers()
  localStorage.clear()
})

describe("transcript boot cache", () => {
  it("round-trips messages and parts", () => {
    const messages = [user("u1", "s1"), assistant("a1", "s1")]
    const parts = { u1: [text("p1", "u1", "s1", "你好")], a1: [text("p2", "a1", "s1", "回复")] }
    saveTranscriptSnapshot("s1", messages, parts)
    const loaded = loadTranscriptSnapshot("s1")
    expect(loaded?.messages).toEqual(messages)
    expect(loaded?.parts).toEqual(parts)
    expect(loadTranscriptSnapshot("missing")).toBeNull()
  })

  it("strips transient delivery state so a restart never freezes a spinner", () => {
    const sending: Message = { ...user("u1", "s1"), delivery: "sending", deliveryError: "x" } as Message
    saveTranscriptSnapshot("s1", [sending], {})
    const loaded = loadTranscriptSnapshot("s1")
    expect(loaded?.messages[0]).not.toHaveProperty("delivery")
    expect(loaded?.messages[0]).not.toHaveProperty("deliveryError")
  })

  it("skips a session whose snapshot exceeds the per-session budget", () => {
    const huge = text("p1", "u1", "s1", "x".repeat(700_000))
    saveTranscriptSnapshot("s1", [user("u1", "s1")], { u1: [huge] })
    expect(loadTranscriptSnapshot("s1")).toBeNull()
  })

  it("evicts the oldest sessions when the total budget is exceeded", () => {
    vi.useFakeTimers()
    vi.setSystemTime(1_000_000)
    for (let i = 0; i < 5; i++) {
      vi.setSystemTime(1_000_000 + i * 1000)
      const id = `s${i}`
      saveTranscriptSnapshot(id, [user(`u-${id}`, id)], { [`u-${id}`]: [text(`p-${id}`, `u-${id}`, id, "x".repeat(540_000))] })
    }
    expect(loadTranscriptSnapshot("s4")).not.toBeNull()
    expect(loadTranscriptSnapshot("s3")).not.toBeNull()
    expect(loadTranscriptSnapshot("s0")).toBeNull()
  })

  it("drops a snapshot on demand", () => {
    saveTranscriptSnapshot("s1", [user("u1", "s1")], {})
    dropTranscriptSnapshot("s1")
    expect(loadTranscriptSnapshot("s1")).toBeNull()
  })

  it("debounces writes and flushes the previous session when switching", () => {
    vi.useFakeTimers()
    scheduleTranscriptPersist("s1", [user("u1", "s1")], {})
    expect(loadTranscriptSnapshot("s1")).toBeNull()
    vi.advanceTimersByTime(800)
    expect(loadTranscriptSnapshot("s1")).not.toBeNull()
    scheduleTranscriptPersist("s1", [user("u1", "s1"), assistant("a1", "s1")], {})
    scheduleTranscriptPersist("s2", [user("u2", "s2")], {})
    expect(loadTranscriptSnapshot("s1")?.messages).toHaveLength(2)
    expect(loadTranscriptSnapshot("s2")).toBeNull()
    flushPendingTranscriptPersist()
    expect(loadTranscriptSnapshot("s2")).not.toBeNull()
    cancelTranscriptPersist("s2")
  })

  it("tolerates corrupted storage", () => {
    localStorage.setItem(STORAGE_KEYS.transcripts, "{not json")
    expect(loadTranscriptSnapshot("s1")).toBeNull()
    saveTranscriptSnapshot("s1", [user("u1", "s1")], {})
    expect(loadTranscriptSnapshot("s1")).not.toBeNull()
  })

  it("ignores malformed entries but keeps valid ones", () => {
    localStorage.setItem(STORAGE_KEYS.transcripts, JSON.stringify({
      bad: { messages: [{ id: "x", role: "system" }] },
      good: { savedAt: 5, messages: [user("u1", "good")], parts: {} },
    }))
    expect(loadTranscriptSnapshot("bad")).toBeNull()
    expect(loadTranscriptSnapshot("good")?.messages[0].id).toBe("u1")
  })
})