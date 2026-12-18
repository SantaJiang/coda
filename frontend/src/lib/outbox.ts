import { asAttachment } from "./persist"
import { STORAGE_KEYS } from "./config"
import type { QueuedMessage } from "../store/state"

// 持久发件箱：后端不可达时发出的消息先落盘，重连后按队列顺序自动投递。
const TOTAL_BUDGET_BYTES = 1_000_000

function asQueued(value: unknown): QueuedMessage | null {
  if (!value || typeof value !== "object") return null
  const item = value as Partial<QueuedMessage>
  if (typeof item.id !== "string" || !item.id) return null
  if (typeof item.text !== "string") return null
  if (typeof item.agent !== "string" || !item.agent) return null
  if (!item.model || typeof item.model.providerID !== "string" || typeof item.model.modelID !== "string") return null
  const attachments = Array.isArray(item.attachments)
    ? item.attachments.map(asAttachment).filter((entry): entry is NonNullable<typeof entry> => Boolean(entry))
    : []
  if (!item.text.trim() && attachments.length === 0) return null
  return {
    id: item.id,
    text: item.text,
    attachments,
    agent: item.agent,
    model: { providerID: item.model.providerID, modelID: item.model.modelID },
    variant: typeof item.variant === "string" ? item.variant : null,
    directory: typeof item.directory === "string" ? item.directory : "",
  }
}

export function loadOutbox(): Record<string, QueuedMessage[]> {
  try {
    const raw = localStorage.getItem(STORAGE_KEYS.outbox)
    if (!raw) return {}
    const parsed = JSON.parse(raw) as unknown
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {}
    const out: Record<string, QueuedMessage[]> = {}
    for (const [sessionID, list] of Object.entries(parsed as Record<string, unknown>)) {
      if (!sessionID || !Array.isArray(list)) continue
      const items = list.map(asQueued).filter((item): item is QueuedMessage => Boolean(item))
      if (items.length) out[sessionID] = items
    }
    return out
  } catch {
    return {}
  }
}

export function saveOutbox(queued: Record<string, QueuedMessage[] | undefined>) {
  try {
    const entries: Array<[string, QueuedMessage[]]> = []
    for (const [sessionID, list] of Object.entries(queued)) {
      if (sessionID && list?.length) entries.push([sessionID, list])
    }
    if (!entries.length) {
      localStorage.removeItem(STORAGE_KEYS.outbox)
      return
    }
    // 预算内按入队顺序保留；带大附件放不下的会话让位给后面的。
    const kept: Record<string, QueuedMessage[]> = {}
    let total = 2
    for (const [sessionID, list] of entries) {
      const size = JSON.stringify(list).length + sessionID.length + 4
      if (total + size > TOTAL_BUDGET_BYTES) continue
      kept[sessionID] = list
      total += size
    }
    if (!Object.keys(kept).length) {
      localStorage.removeItem(STORAGE_KEYS.outbox)
      return
    }
    localStorage.setItem(STORAGE_KEYS.outbox, JSON.stringify(kept))
  } catch {
    // ignore quota / private mode
  }
}