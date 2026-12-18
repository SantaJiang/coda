import { STORAGE_KEYS } from "./config"
import type { Message, Part } from "./types"

// 启动快照：开机先渲染上次的对话，后端连上后再用真实数据替换。
// 只存完整快照，超出预算的会话整个跳过，绝不截断内容。
const SESSION_BUDGET_BYTES = 600_000
const TOTAL_BUDGET_BYTES = 2_500_000
const WRITE_DEBOUNCE_MS = 800

export type TranscriptSnapshot = {
  savedAt: number
  messages: Message[]
  parts: Record<string, Part[]>
}

type CacheFile = Record<string, TranscriptSnapshot>

function asMessage(value: unknown): Message | null {
  if (!value || typeof value !== "object") return null
  const message = value as Message
  if (typeof message.id !== "string" || !message.id) return null
  if (message.role !== "user" && message.role !== "assistant") return null
  if (typeof message.time?.created !== "number") return null
  return message
}

function asSnapshot(value: unknown): TranscriptSnapshot | null {
  if (!value || typeof value !== "object") return null
  const entry = value as Partial<TranscriptSnapshot>
  if (!Array.isArray(entry.messages)) return null
  const messages = entry.messages.map(asMessage).filter((item): item is Message => Boolean(item))
  if (!messages.length) return null
  const parts: Record<string, Part[]> = {}
  const rawParts = entry.parts && typeof entry.parts === "object" ? (entry.parts as Record<string, unknown>) : {}
  for (const message of messages) {
    const list = rawParts[message.id]
    if (!Array.isArray(list)) continue
    parts[message.id] = list.filter(
      (part): part is Part => Boolean(part) && typeof part === "object" && typeof (part as Part).id === "string" && typeof (part as Part).type === "string",
    )
  }
  const savedAt = Number(entry.savedAt)
  return { savedAt: Number.isFinite(savedAt) ? savedAt : 0, messages, parts }
}

function readFile(): CacheFile {
  try {
    const raw = localStorage.getItem(STORAGE_KEYS.transcripts)
    if (!raw) return {}
    const parsed = JSON.parse(raw) as unknown
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {}
    const out: CacheFile = {}
    for (const [id, entry] of Object.entries(parsed as Record<string, unknown>)) {
      const snapshot = asSnapshot(entry)
      if (snapshot) out[id] = snapshot
    }
    return out
  } catch {
    return {}
  }
}

function writeFile(file: CacheFile): boolean {
  try {
    localStorage.setItem(STORAGE_KEYS.transcripts, JSON.stringify(file))
    return true
  } catch {
    return false
  }
}

// 新快照优先；放不下的旧会话按 savedAt 从旧到新让位。
function trimToBudget(file: CacheFile): CacheFile {
  const entries = Object.entries(file).sort((a, b) => b[1].savedAt - a[1].savedAt)
  const kept: CacheFile = {}
  let total = 2
  for (const [id, snapshot] of entries) {
    const size = JSON.stringify(snapshot).length + id.length + 4
    if (total + size > TOTAL_BUDGET_BYTES) continue
    kept[id] = snapshot
    total += size
  }
  return kept
}

export function loadTranscriptSnapshot(sessionID: string): TranscriptSnapshot | null {
  if (!sessionID) return null
  return readFile()[sessionID] ?? null
}

export function saveTranscriptSnapshot(sessionID: string, messages: Message[], parts: Record<string, Part[]>) {
  if (!sessionID || !messages.length) return
  // delivery 是瞬时的发送状态，不能把「发送中」转圈冻进快照。
  const cleanMessages = messages.map((message) => {
    if (message.role !== "user" || (!message.delivery && !message.deliveryError)) return message
    const next = { ...message }
    delete next.delivery
    delete next.deliveryError
    return next
  })
  const snapshot: TranscriptSnapshot = { savedAt: Date.now(), messages: cleanMessages, parts }
  if (JSON.stringify(snapshot).length > SESSION_BUDGET_BYTES) return
  const file = readFile()
  file[sessionID] = snapshot
  const trimmed = trimToBudget(file)
  if (writeFile(trimmed)) return
  // 配额吃紧（别的 key 占了空间）时只保留最近的一半再试一次。
  const entries = Object.entries(trimmed).sort((a, b) => b[1].savedAt - a[1].savedAt)
  const half = Object.fromEntries(entries.slice(0, Math.max(1, Math.floor(entries.length / 2))))
  writeFile(half)
}

export function dropTranscriptSnapshot(sessionID: string) {
  const file = readFile()
  if (!(sessionID in file)) return
  delete file[sessionID]
  writeFile(file)
}

let pending: { sessionID: string; messages: Message[]; parts: Record<string, Part[]> } | undefined
let timer: ReturnType<typeof setTimeout> | undefined

function writePending() {
  if (!pending) return
  const item = pending
  pending = undefined
  saveTranscriptSnapshot(item.sessionID, item.messages, item.parts)
}

export function scheduleTranscriptPersist(sessionID: string, messages: Message[], parts: Record<string, Part[]>) {
  // 切换会话时把上一个会话的未落盘改动立即写掉。
  if (pending && pending.sessionID !== sessionID) writePending()
  pending = { sessionID, messages, parts }
  if (timer) clearTimeout(timer)
  timer = setTimeout(() => {
    timer = undefined
    writePending()
  }, WRITE_DEBOUNCE_MS)
}

export function cancelTranscriptPersist(sessionID: string) {
  if (pending?.sessionID !== sessionID) return
  pending = undefined
  if (timer) {
    clearTimeout(timer)
    timer = undefined
  }
}

export function flushPendingTranscriptPersist() {
  if (timer) {
    clearTimeout(timer)
    timer = undefined
  }
  writePending()
}