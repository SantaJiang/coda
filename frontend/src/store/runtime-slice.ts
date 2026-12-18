import { produce } from "solid-js/store"
import { draftKey } from "../lib/draft"
import { isEmptyDraftContent, isLocalDraft } from "../lib/draft-session"
import { PLAN_AGENT, DEFAULT_AGENT } from "../lib/config"
import { attachmentFromBrowserFile, preparePathAttachment, clipboardAttachments, type ComposerAttachment } from "../lib/attachments"
import { attachmentFormatError } from "../lib/model-input"
import { rulesetForProject } from "../lib/permissions"
import {
  isLocalProject,
  MISSING_DIRECTORY_HINT,
  pickAttachmentFolder,
  pickBrowserFiles,
  pickFiles,
} from "../lib/persist"
import { cutAtRevert, revertDraftFromParts } from "../lib/revert"
import { isSessionBusy, sessionDotKind } from "../lib/session-status"
import { uid } from "../lib/uid"
import { emptyTimelineView } from "../lib/conversation"
import { isUnreachableError } from "../lib/api"
import { cutSessionMessages, sessionLifetime } from "./gc"
import { reconcileSession } from "./session-reconcile"
import { moveOutgoingSession, outgoingDelivery, stageOutgoing } from "./outgoing"
import { upsertById } from "../lib/upsert"
import type { Project } from "../lib/types"
import type { RuntimeApi } from "./contracts"
import {
  persistDraftSessions,
  reuseOrCreateEmptyDraft,
  adoptDraftIntoBackendSession,
  syncDraftSessionMeta,
} from "./draft-session-state"
import {
  activePlanMode,
  projectOwningSession,
  reportError,
  selectedProjectOf,
  selectedSessionOf,
  type StoreHandle,
} from "./handle"
import { directoryFor, projectByPath, sendingKey } from "./lookup"
import { selectedModelOf } from "./model-slice"
import { applySessionPermission } from "./permission-sync"
import { resolveRequest } from "./requests"
import { shouldFlushQueue, takeDeferredSend, withSessionLock } from "./queue"
import { emptySessionDraft, type QueuedMessage, type OutgoingPrompt, type SessionDraft } from "./state"

export type QueueRefs = {
  beforePrompt?: () => Promise<void>
  skipQueueFlush: Record<string, boolean>
  sendAfterIdle: Record<string, QueuedMessage | undefined>
  flushing: Record<string, boolean>
}

export type RuntimeSlice = RuntimeApi & {
  flushQueue: (sessionID: string) => Promise<void>
  flushDraftQueues: () => Promise<void>
  settleSession: (sessionID: string) => Promise<void>
}

type PendingSend = { sessionID: string; cancelled: boolean; submitted: boolean; current: () => boolean }

export function createRuntimeSlice(handle: StoreHandle, refs: QueueRefs): RuntimeSlice {
  const { state, setState, client } = handle
  const replying = new Set<string>()
  const pendingImports = new Set<{ sessionID: string; current: () => boolean }>()
  const pendingSends = new Set<PendingSend>()
  const beginSend = (sessionID: string): PendingSend => {
    const pending = { sessionID, cancelled: false, submitted: false, current: sessionLifetime(state, sessionID) }
    pendingSends.add(pending)
    return pending
  }
  const finishSend = (pending: PendingSend) => {
    pendingSends.delete(pending)
    if (pending.cancelled && !pending.submitted && pending.current())
      setState("stoppingBySession", pending.sessionID, false)
  }
  const cancelUnsubmitted = (item: OutgoingPrompt) => {
    if (!state.outgoing[item.messageID]) return
    outgoingDelivery(handle, item, "failed", "已停止，消息尚未发送")
    setState("stoppedTurnBySession", item.sessionID, item.messageID)
    setState("stoppedTurns", item.messageID, true)
  }

  const selectedProject = () => selectedProjectOf(state)
  const selectedSession = () => selectedSessionOf(state)
  const activeDraftKey = () => draftKey(state.selectedSessionId, state.selectedProjectId)
  const currentDraft = () => state.drafts[activeDraftKey()] ?? emptySessionDraft()
  const composer = () => currentDraft().composer
  const attachments = () => currentDraft().attachments
  const currentAgent = () => (activePlanMode(state) ? PLAN_AGENT : DEFAULT_AGENT)

  const writeDraft = (patch: Partial<SessionDraft>) => {
    const project = selectedProject()
    const prev = currentDraft()
    const next = {
      composer: patch.composer ?? prev.composer,
      attachments: patch.attachments ?? prev.attachments,
    }
    const hasContent = !isEmptyDraftContent(next.composer, next.attachments)

    if (project && !project.missing && !state.selectedSessionId && hasContent) {
      const session = reuseOrCreateEmptyDraft(handle, project, true)
      const phantomKey = draftKey(null, project.id)
      setState("drafts", `session:${session.id}`, next)
      if (phantomKey !== `session:${session.id}`) setState("drafts", phantomKey, emptySessionDraft())
      syncDraftSessionMeta(handle, project.path, session.id, next.composer)
      persistDraftSessions(handle)
      return
    }

    const key = draftKey(state.selectedSessionId, state.selectedProjectId)
    setState("drafts", key, next)
    const session = selectedSession()
    if (project && session && isLocalDraft(session)) {
      syncDraftSessionMeta(handle, project.path, session.id, next.composer)
      persistDraftSessions(handle, !hasContent)
    }
  }

  const setAttachments = (next: ComposerAttachment[]) => writeDraft({ attachments: next })

  const importIntoDraft = async (read: () => Promise<{ files?: File[]; paths?: string[] }>) => {
    const project = selectedProject()
    if (!project || project.missing || blocked()) return false
    // Establish a stable draft before awaiting a dialog, clipboard, or disk read.
    const session = selectedSession() ?? reuseOrCreateEmptyDraft(handle, project, true)
    const target = { sessionID: session.id, current: sessionLifetime(state, session.id) }
    const key = () => `session:${target.sessionID}`
    pendingImports.add(target)
    setState("attachmentImports", key(), (value = 0) => value + 1)
    let found = false
    try {
      const input = await read()
      found = Boolean(input.files?.length || input.paths?.length)
      if (!found || !target.current()) return found
      // Read one file at a time so a multi-file paste cannot multiply peak memory.
      const results: PromiseSettledResult<ComposerAttachment>[] = []
      const reads = [
        ...(input.files ?? []).map((file) => () => attachmentFromBrowserFile(file)),
        ...(input.paths ?? []).map((path) => () => preparePathAttachment(path)),
      ]
      for (const readFile of reads) {
        if (!target.current()) return found
        try { results.push({ status: "fulfilled", value: await readFile() }) }
        catch (reason) { results.push({ status: "rejected", reason: importError(reason) }) }
      }
      if (!target.current()) return found
      const next = [...(state.drafts[key()]?.attachments ?? [])]
      const errors: string[] = []
      for (const result of results) {
        if (result.status === "rejected") { errors.push(result.reason instanceof Error ? result.reason.message : "添加附件失败"); continue }
        if (!next.some((item) => item.url === result.value.url)) next.push(result.value)
      }
      setState("drafts", key(), { composer: state.drafts[key()]?.composer ?? "", attachments: next })
      if (isLocalDraft(session) && target.sessionID === session.id) {
        syncDraftSessionMeta(handle, project.path, session.id, state.drafts[key()]?.composer ?? "")
        persistDraftSessions(handle)
      }
      if (errors.length) setState("error", errors.join("；"))
      return found
    } catch (error) {
      if (target.current()) reportError(handle, importError(error), "添加附件失败")
      return found
    } finally {
      pendingImports.delete(target)
      if (target.current()) setState("attachmentImports", key(), (value = 1) => Math.max(0, value - 1))
    }
  }

  const importError = (error: unknown) => error instanceof Error ? error : new Error(typeof error === "string" ? error : "添加附件失败")

  const modelAttachmentError = (files: ComposerAttachment[], model: { providerID: string; modelID: string }) => {
    const selected = state.configuredModels.find((item) => item.providerID === model.providerID && item.modelID === model.modelID)
    const discovered = state.discoveredModels.find((item) => item.providerID === model.providerID && item.modelID === model.modelID)
    const adapter = selected ? undefined : discovered?.adapter
    // Input-capability mismatches no longer block delivery: the backend replaces media a model
    // cannot read with a notice the model relays, like the OpenCode client. Only media the
    // adapter cannot carry at all fails here.
    return attachmentFormatError(files, adapter)
  }

  const busy = () => {
    const session = selectedSession()
    const sending = Boolean(state.sendingBySession[sendingKey(session?.id, state.selectedProjectId)])
    if (!session) return sending
    return isSessionBusy(
      state.status[session.id],
      Boolean(state.sendingBySession[session.id]) ||
        Boolean(state.settlingBySession[session.id]) ||
        Boolean(state.stoppingBySession[session.id]) ||
        sending,
    )
  }

  const blocked = () => {
    const sessionId = state.selectedSessionId
    if (!sessionId) return false
    return Boolean(
      Object.values(state.permissions).some((item) => item.sessionID === sessionId) ||
        Object.values(state.questions).some((item) => item.sessionID === sessionId),
    )
  }

  const queuedFor = (sessionID: string | null | undefined) =>
    (sessionID ? state.queuedBySession[sessionID] : undefined) ?? []

  const promptSession = async (
    session: { id: string },
    project: Project,
    payload: {
      text: string
      files: ComposerAttachment[]
      model: { providerID: string; modelID: string }
      agent: string
      variant?: string | null
    },
    pending: PendingSend,
    previous?: OutgoingPrompt,
  ) => {
    const current = sessionLifetime(state, session.id)
    if (!current()) return
    const item = previous ?? stageOutgoing(handle, { ...payload, project, sessionID: session.id })
    try {
      await refs.beforePrompt?.()
      if (!current()) return
      if (pending.cancelled) { cancelUnsubmitted(item); return }
      const attachmentError = modelAttachmentError(payload.files, payload.model)
      if (attachmentError) throw new Error(attachmentError)
      await applySessionPermission(handle, project.path, session.id)
      if (!current()) return
      if (pending.cancelled) { cancelUnsubmitted(item); return }
      setState("status", session.id, { type: "busy" })
      setState("statusRevision", session.id, (value = 0) => value + 1)
      setState("sessionErrors", session.id, false)
      setState("sessionErrorText", session.id, "")
      pending.submitted = true
      await client.promptAsync(project.path, session.id, {
        ...payload,
        variant: payload.variant ?? undefined,
        messageID: item.messageID,
        partIDs: item.partIDs,
      })
      if (current()) outgoingDelivery(handle, item)
      // An abort may have reached the server before this HTTP request did.
      // Keep the send lock until the late acceptance has also been stopped.
      if (pending.cancelled && current()) {
        setState("stoppingBySession", session.id, true)
        try {
          await client.abortSession(project.path, session.id)
          if (current()) await settleSession(session.id)
        } catch (error) {
          if (current()) {
            setState("stoppingBySession", session.id, false)
            reportError(handle, error, "停止失败")
          }
        }
      }
    } catch (error) {
      // An SSE acknowledgement can arrive even if the HTTP response was lost.
      if (!state.outgoing[item.messageID]) return
      if (state.status[session.id]?.type === "busy") {
        setState("status", session.id, { type: "idle" })
        setState("statusRevision", session.id, (value = 0) => value + 1)
      }
      outgoingDelivery(
        handle,
        item,
        isUnreachableError(error) ? "uncertain" : "failed",
        error instanceof Error ? error.message : "发送失败",
      )
      throw error
    }
  }

  const ensureProjectDirectory = (project: Project): Project | null => {
    if (isLocalProject(project)) return project
    if (project.missing) {
      setState("error", MISSING_DIRECTORY_HINT)
      return null
    }
    return project
  }

  const setSending = (key: string, value: boolean) => {
    if (state.removedSessions[key]) return
    if (!value && state.sendingBySession[key] === undefined) return
    setState("sendingBySession", key, value)
  }

  const queuedProject = (sessionID: string, item: QueuedMessage) =>
    (item.directory ? projectByPath(state, item.directory) : undefined) ??
    projectOwningSession(state, sessionID) ??
    selectedProject()

  const queueMessageIDs = new Map<string, string>()
  const dispatchQueued = async (sessionID: string, item: QueuedMessage) => {
    const current = sessionLifetime(state, sessionID)
    if (!current()) return true
    if (!item.text.trim() && item.attachments.length === 0) return true
    const project = queuedProject(sessionID, item)
    if (!project) return false
    const usable = ensureProjectDirectory(project)
    if (!usable) return false
    setSending(sessionID, true)
    const pending = beginSend(sessionID)
    try {
      const previousID = queueMessageIDs.get(item.id)
      const previous = previousID ? state.outgoing[previousID] : undefined
      if (previousID && !previous && (state.messages[sessionID] ?? []).some((message) => message.id === previousID)) {
        await settleSession(sessionID)
        return true
      }
      const payload = {
        text: item.text,
        files: item.attachments,
        model: item.model,
        agent: item.agent,
        variant: item.variant,
      }
      if (previous) {
        const existing = await client.listMessages(usable.path, sessionID)
        if (!current()) return true
        if (existing?.some((message) => message.info.id === previous.messageID)) {
          outgoingDelivery(handle, previous)
          await settleSession(sessionID)
          return true
        }
      }
      if (pending.cancelled) return false
      const staged = stageOutgoing(handle, { ...payload, project: usable, sessionID }, previous)
      queueMessageIDs.set(item.id, staged.messageID)
      await promptSession({ id: sessionID }, usable, payload, pending, staged)
      if (!current()) return true
      return !pending.cancelled || pending.submitted
    } catch (error) {
      if (!current()) return true
      reportError(handle, error, "发送排队消息失败", project.path)
      return false
    } finally {
      finishSend(pending)
      if (current()) setSending(sessionID, false)
    }
  }

  const canFlush = (sessionID: string) =>
    !state.removedSessions[sessionID] &&
    !state.settlingBySession[sessionID] &&
    !state.stoppingBySession[sessionID] &&
    !state.syncErrors[sessionID] &&
    state.connection === "connected" &&
    shouldFlushQueue({
      sending: Boolean(state.sendingBySession[sessionID]),
      status: state.status[sessionID],
      permissions: state.permissions,
      questions: state.questions,
      sessionID,
    })

  const drainOne = async (sessionID: string) => {
    if (!canFlush(sessionID)) return false
    const taken = takeDeferredSend(refs.sendAfterIdle, refs.skipQueueFlush, sessionID)
    if (taken.kind === "skip") return false
    if (taken.kind === "deferred") {
      const ok = await dispatchQueued(sessionID, taken.item)
      if (!ok) setState("queuedBySession", sessionID, [taken.item, ...queuedFor(sessionID)])
      return ok && canFlush(sessionID) && (queuedFor(sessionID).length > 0 || Boolean(refs.sendAfterIdle[sessionID]))
    }
    const [next, ...rest] = queuedFor(sessionID)
    if (!next) return false
    setState("queuedBySession", sessionID, rest)
    const ok = await dispatchQueued(sessionID, next)
    if (!ok) setState("queuedBySession", sessionID, [next, ...queuedFor(sessionID)])
    return ok && canFlush(sessionID) && (queuedFor(sessionID).length > 0 || Boolean(refs.sendAfterIdle[sessionID]))
  }

  const flushQueue = async (sessionID: string) => {
    let again = false
    await withSessionLock(refs.flushing, sessionID, async () => {
      again = await drainOne(sessionID)
    })
    if (again) await flushQueue(sessionID)
  }

  // 停在本地草稿上的离线消息：重连后先创建后端会话，再按队列顺序投递。
  const flushDraftQueue = async (draftID: string) => {
    const items = queuedFor(draftID)
    if (!items.length || state.connection !== "connected") return
    const project = projectOwningSession(state, draftID)
    if (!project) return
    if (!(state.draftSessionsByProject[project.path] ?? []).some((session) => session.id === draftID)) return
    const usable = ensureProjectDirectory(project)
    if (!usable) return
    const first = items[0]
    const plan = state.planModeBySession[draftID] ?? false
    const bundle = state.drafts[`session:${draftID}`] ?? emptySessionDraft()
    try {
      const session = await client.createSession(usable.path, first.model, first.agent, rulesetForProject(usable, state.permissionMode))
      const current = sessionLifetime(state, session.id)
      if (!current()) return
      moveOutgoingSession(handle, draftID, session.id)
      // adoption 会清掉草稿名下的队列，先用上面捕获的 items 重建到新会话。
      adoptDraftIntoBackendSession(handle, draftID)
      setState("sessionsByProject", usable.path, (list = []) => upsertById(list, session))
      setState("planModeBySession", session.id, plan)
      setState("drafts", `session:${session.id}`, bundle)
      setState(
        produce((draft) => {
          delete draft.queuedBySession[draftID]
          draft.queuedBySession[session.id] = [...(draft.queuedBySession[session.id] ?? []), ...items]
        }),
      )
      if (state.selectedSessionId === draftID) setState({ selectedSessionId: session.id, draft: false, draftPlanMode: false })
      persistDraftSessions(handle, true)
      await flushQueue(session.id)
    } catch (error) {
      reportError(handle, error, "发送离线消息失败")
    }
  }

  const flushDraftQueues = async () => {
    for (const id of Object.keys(state.queuedBySession)) {
      const owner = projectOwningSession(state, id)
      if (!owner) continue
      if (!(state.draftSessionsByProject[owner.path] ?? []).some((session) => session.id === id)) continue
      await flushDraftQueue(id)
    }
  }

  const settling = new Map<string, Promise<void>>()
  const settleSession = (sessionID: string): Promise<void> => {
    if (state.removedSessions[sessionID]) return Promise.resolve()
    const existing = settling.get(sessionID)
    if (existing) return existing
    const project =
      projectOwningSession(state, sessionID) ??
      (queuedFor(sessionID)[0] ? queuedProject(sessionID, queuedFor(sessionID)[0]) : undefined)
    if (!project) return Promise.resolve()
    // 本地草稿没有后端 transcript，对账只会换来 404；离线队列由 flushDraftQueues 负责。
    if ((state.draftSessionsByProject[project.path] ?? []).some((session) => session.id === sessionID)) return Promise.resolve()
    setState("settlingBySession", sessionID, true)
    setState("syncErrors", sessionID, "")
    const current = sessionLifetime(state, sessionID)
    const readUntilIdleSettles = async () => {
      let revision: number
      do {
        revision = state.statusRevision[sessionID] ?? 0
        setState("settlingBySession", sessionID, true)
        await reconcileSession(handle, sessionID, project.path)
      } while (current() && state.status[sessionID]?.type === "idle" && (state.statusRevision[sessionID] ?? 0) !== revision)
    }
    const task = readUntilIdleSettles()
      .then(() => true)
      .catch((error) => {
        if (current()) setState("syncErrors", sessionID, error instanceof Error ? error.message : "同步回复失败")
        return false
      })
      .finally(() => {
        settling.delete(sessionID)
        if (current()) setState("settlingBySession", sessionID, false)
      })
      .then((ok) => {
        if (ok && current()) return flushQueue(sessionID)
      })
    settling.set(sessionID, task)
    return task
  }
  const sendMessage = async (text?: string, retryID?: string) => {
    const previous = retryID ? state.outgoing[retryID] : undefined
    if (retryID && (!previous || previous.sessionID !== state.selectedSessionId || busy())) return
    const content = (previous?.text ?? text ?? composer()).trim()
    const project = selectedProject()
    const files = previous?.files ?? attachments()
    const originKey = activeDraftKey()
    const clearSentDraft = (sentSessionId?: string) => {
      setState("drafts", originKey, emptySessionDraft())
      if (!sentSessionId) return
      const sentKey = `session:${sentSessionId}`
      if (sentKey !== originKey) setState("drafts", sentKey, emptySessionDraft())
    }
    if (!project) {
      setState("error", "无法确定工作目录")
      return
    }
    if (!content && files.length === 0) return
    if (state.attachmentImports[activeDraftKey()]) return
    if (blocked()) return

    const model = previous?.model ?? selectedModelOf(state)
    if (!model) {
      setState("error", "请先配置一个模型")
      setState({ modelMenuOpen: false, modelSettingsOpen: true, modelSettingsError: null })
      return
    }

    const attachmentError = modelAttachmentError(files, model)
    if (attachmentError) { setState("error", attachmentError); return }

    const usable = ensureProjectDirectory(project)
    if (!usable) return

    // 离线发件箱：后端未连上（启动中或断线）时新消息先入本地队列（随 queuedBySession
    // 落盘），连上后自动投递。重试（previous）保留原有 uncertain 语义，不入箱避免重复发送。
    if (!previous && state.connection !== "connected") {
      const session = selectedSession() ?? reuseOrCreateEmptyDraft(handle, usable, true)
      setState("queuedBySession", session.id, [
        ...queuedFor(session.id),
        {
          id: uid("q"),
          text: content,
          attachments: files,
          agent: currentAgent(),
          model: { providerID: model.providerID, modelID: model.modelID },
          variant: state.selectedVariant,
          directory: usable.path,
        },
      ])
      clearSentDraft()
      return
    }

    if (busy()) {
      const session = selectedSession()
      if (!session || isLocalDraft(session)) return
      setState("queuedBySession", session.id, [
        ...queuedFor(session.id),
        {
          id: uid("q"),
          text: content,
          attachments: files,
          agent: currentAgent(),
          model: { providerID: model.providerID, modelID: model.modelID },
          variant: state.selectedVariant,
          directory: usable.path,
        },
      ])
      clearSentDraft()
      return
    }

    let source = selectedSession()
    if (!source) source = reuseOrCreateEmptyDraft(handle, usable, true)
    const sourceID = source.id
    let current = sessionLifetime(state, sourceID)
    const payload = {
      text: content,
      files,
      model,
      agent: previous?.agent ?? currentAgent(),
      variant: previous?.variant ?? state.selectedVariant,
    }
    const item = stageOutgoing(handle, { ...payload, project: usable, sessionID: sourceID }, previous)
    if (!previous) clearSentDraft(sourceID)
    let key = sendingKey(sourceID, project.id)
    setSending(key, true)
    const pending = beginSend(sourceID)
    setState("error", null)
    try {
      let session = source
      const local = isLocalDraft(session) ? session : null
      if (!session || local) {
        const plan = local ? (state.planModeBySession[local.id] ?? false) : state.draftPlanMode
        session = await client.createSession(
          usable.path,
          model,
          currentAgent(),
          rulesetForProject(usable, state.permissionMode),
        )
        if (!current()) return
        if (local) {
          moveOutgoingSession(handle, local.id, session.id)
          item.sessionID = session.id
          const bundle = state.drafts[`session:${local.id}`] ?? emptySessionDraft()
          // The draft's identity changed; in-flight reads still belong to this chat.
          let importing = 0
          for (const target of pendingImports) {
            if (target.sessionID !== local.id || !target.current()) continue
            target.sessionID = session.id
            target.current = sessionLifetime(state, session.id)
            importing++
          }
          if (importing) setState("attachmentImports", `session:${session.id}`, (value = 0) => value + importing)
          adoptDraftIntoBackendSession(handle, local.id)
          setState("drafts", `session:${session.id}`, bundle)
        }
        current = sessionLifetime(state, session.id)
        pending.sessionID = session.id
        pending.current = current
        setState("sessionsByProject", usable.path, (list = []) => upsertById(list, session!))
        setState("planModeBySession", session.id, plan)
        if (state.selectedSessionId === sourceID) {
          setState({ selectedSessionId: session.id, draft: false, draftPlanMode: false })
        }
        persistDraftSessions(handle, true)
        setSending(key, false)
        key = sendingKey(session.id, project.id)
        setSending(key, true)
      }
      if (previous && !local) {
        const existing = await client.listMessages(usable.path, session.id)
        if (!current()) return
        if (existing?.some((message) => message.info.id === item.messageID)) {
          outgoingDelivery(handle, item)
          await settleSession(session.id)
          return
        }
      }
      if (pending.cancelled) { cancelUnsubmitted(item); return }
      await promptSession(session, usable, payload, pending, item)
    } catch (error) {
      if (state.outgoing[item.messageID])
        outgoingDelivery(
          handle,
          item,
          isUnreachableError(error) ? "uncertain" : "failed",
          error instanceof Error ? error.message : "发送失败",
        )
    } finally {
      finishSend(pending)
      if (current()) setSending(key, false)
      if (current() && !key.startsWith("__draft:")) void flushQueue(key)
    }
  }

  return {
    busy,
    status: () => state.status[state.selectedSessionId ?? ""],
    stopping: () => Boolean(state.stoppingBySession[state.selectedSessionId ?? ""]),
    settling: () => Boolean(state.settlingBySession[state.selectedSessionId ?? ""]),
    stoppedTurnID: () => state.stoppedTurnBySession[state.selectedSessionId ?? ""],
    stoppedTurns: () => state.stoppedTurns,
    syncError: () => state.syncErrors[state.selectedSessionId ?? ""] ?? "",
    timelineView: () => state.timelineViews[state.selectedSessionId ?? ""] ?? emptyTimelineView(),
    updateTimelineView: (patch, sessionID) => {
      const id = sessionID ?? state.selectedSessionId
      if (id) setState("timelineViews", id, { ...(state.timelineViews[id] ?? emptyTimelineView()), ...patch })
    },
    settleSession,
    flushDraftQueues,
    blocked,
    composer,
    attachments,
    setComposer: (value) => writeDraft({ composer: value }),
    flushQueue,
    send: sendMessage,
    retrySend: (messageID) => sendMessage(undefined, messageID),
    resync: () => (state.selectedSessionId ? settleSession(state.selectedSessionId) : Promise.resolve()),
    abort: async () => {
      const session = selectedSession()
      const project = selectedProject()
      if (!session || !project) return
      const pending = [...pendingSends].filter((item) => item.sessionID === session.id)
      if (isLocalDraft(session) && !pending.length) return
      const current = sessionLifetime(state, session.id)
      const releaseStop = () => {
        if (!state.stoppingBySession[session.id]) return
        setState(
          produce((draft) => {
            if (!draft.stoppingBySession[session.id]) return
            if (draft.status[session.id]?.type !== "idle") draft.status[session.id] = { type: "idle" }
            const user = [...(draft.messages[session.id] ?? [])]
              .reverse()
              .find((message) => {
                const parts = draft.parts[message.id] ?? []
                return (
                  message.role === "user" &&
                  !parts.some((part) => part.type === "compaction") &&
                  !(parts.length && parts.every((part) => part.type === "text" && part.synthetic))
                )
              })
            if (user) {
              draft.stoppedTurnBySession[session.id] = user.id
              draft.stoppedTurns[user.id] = true
            }
            delete draft.stoppingBySession[session.id]
          }),
        )
        refs.skipQueueFlush[session.id] = false
      }
      // A previous stop can stick if the backend left busy timestamps after interrupt.
      // Clicking stop again forces another interrupt and always releases the UI.
      if (state.stoppingBySession[session.id]) {
        if (isLocalDraft(session)) {
          releaseStop()
          return
        }
        try {
          const interrupted = await client.abortSession(project.path, session.id)
          if (!current()) return
          if (!interrupted) setState("status", session.id, { type: "idle" })
          await settleSession(session.id)
        } catch {
          // Still release below.
        }
        if (current()) releaseStop()
        return
      }
      for (const item of pending) item.cancelled = true
      setState("stoppingBySession", session.id, true)
      refs.skipQueueFlush[session.id] = true
      const deferred = refs.sendAfterIdle[session.id]
      if (deferred) setState("queuedBySession", session.id, [deferred, ...queuedFor(session.id).filter((item) => item.id !== deferred.id)])
      delete refs.sendAfterIdle[session.id]
      if (isLocalDraft(session)) return
      try {
        const interrupted = await client.abortSession(project.path, session.id)
        if (!current()) return
        // interrupted=false means nothing was running; don't wait on a stale busy stamp.
        if (!interrupted) setState("status", session.id, { type: "idle" })
        await settleSession(session.id)
        if (current()) releaseStop()
      } catch (error) {
        if (!current()) return
        setState("stoppingBySession", session.id, false)
        refs.skipQueueFlush[session.id] = false
        reportError(handle, error, "停止失败")
      }
    },
    revertToMessage: async (messageID, files = true) => {
      const session = selectedSession()
      const project = selectedProject()
      if (!session || !project || busy() || isLocalDraft(session)) return
      const current = sessionLifetime(state, session.id)
      const usable = ensureProjectDirectory(project)
      if (!usable) return
      // Read the question back before committing: the commit deletes the
      // boundary message, and its events can land while the request is in flight.
      const draft = revertDraftFromParts(state.parts[messageID] ?? [])
      try {
        const updated = await client.revertSession(usable.path, session.id, messageID, files)
        if (!current()) return
        const directory = directoryFor(state, session, usable)
        setState("sessionsByProject", directory, (list = []) => upsertById(list, { ...updated, directory }))
        setState(produce((next) => cutSessionMessages(next, session.id, messageID)))
        setState("drafts", draftKey(session.id, state.selectedProjectId), {
          composer: draft.text,
          attachments: draft.attachments,
        })
      } catch (error) {
        if (!current()) return
        reportError(handle, error, "回滚失败")
      }
    },
    stageRevertToMessage: async (messageID, files = true) => {
      const session = selectedSession()
      const project = selectedProject()
      if (!session || !project || busy() || isLocalDraft(session)) return
      const current = sessionLifetime(state, session.id)
      const usable = ensureProjectDirectory(project)
      if (!usable) return
      try {
        const updated = await client.stageRevertSession(usable.path, session.id, messageID, files)
        if (!current()) return
        const directory = directoryFor(state, session, usable)
        setState("sessionsByProject", directory, (list = []) => upsertById(list, { ...updated, directory }))
      } catch (error) {
        if (!current()) return
        reportError(handle, error, "暂存回滚失败")
      }
    },
    commitRevert: async () => {
      const session = selectedSession()
      const project = selectedProject()
      if (!session?.revert || !project || busy() || isLocalDraft(session)) return
      const messageID = session.revert.messageID
      const current = sessionLifetime(state, session.id)
      const usable = ensureProjectDirectory(project)
      if (!usable) return
      const draft = revertDraftFromParts(state.parts[messageID] ?? [])
      try {
        const updated = await client.commitRevertSession(usable.path, session.id)
        if (!current()) return
        const directory = directoryFor(state, session, usable)
        setState("sessionsByProject", directory, (list = []) => upsertById(list, { ...updated, directory }))
        setState(produce((next) => cutSessionMessages(next, session.id, messageID)))
        setState("drafts", draftKey(session.id, state.selectedProjectId), {
          composer: draft.text,
          attachments: draft.attachments,
        })
      } catch (error) {
        if (!current()) return
        reportError(handle, error, "提交回滚失败")
      }
    },
    clearRevert: async () => {
      const session = selectedSession()
      const project = selectedProject()
      if (!session?.revert || !project || busy() || isLocalDraft(session)) return
      const current = sessionLifetime(state, session.id)
      const usable = ensureProjectDirectory(project)
      if (!usable) return
      try {
        const updated = await client.clearRevertSession(usable.path, session.id)
        if (!current()) return
        const directory = directoryFor(state, session, usable)
        setState("sessionsByProject", directory, (list = []) => upsertById(list, { ...updated, directory }))
      } catch (error) {
        if (!current()) return
        reportError(handle, error, "撤销回滚失败")
      }
    },
    sendQueuedNow: async (id) => {
      // 离线时「立即发送」没有可插队的运行中回合，消息留在发件箱等重连。
      if (state.connection !== "connected") return
      const session = selectedSession()
      const project = selectedProject()
      if (!session || !project || isLocalDraft(session)) return
      const current = sessionLifetime(state, session.id)
      const list = queuedFor(session.id)
      const item = list.find((entry) => entry.id === id)
      if (!item) return
      if (state.settlingBySession[session.id] || state.stoppingBySession[session.id]) return
      const idle = canFlush(session.id)
      if (idle) {
        const sent = await withSessionLock(refs.flushing, session.id, async () => {
          setState(
            "queuedBySession",
            session.id,
            list.filter((entry) => entry.id !== id),
          )
          return dispatchQueued(session.id, item)
        })
        if (sent === undefined) return
        if (!sent) setState("queuedBySession", session.id, [item, ...queuedFor(session.id)])
        return
      }
      const previous = refs.sendAfterIdle[session.id]
      const without = list.filter((entry) => entry.id !== id)
      setState(
        "queuedBySession",
        session.id,
        previous && previous.id !== id ? [previous, ...without.filter((entry) => entry.id !== previous.id)] : without,
      )
      refs.skipQueueFlush[session.id] = false
      refs.sendAfterIdle[session.id] = item
      for (const pending of pendingSends) if (pending.sessionID === session.id) pending.cancelled = true
      setState("stoppingBySession", session.id, true)
      try {
        const interrupted = await client.abortSession(project.path, session.id)
        if (!current()) return
        if (!interrupted) setState("status", session.id, { type: "idle" })
        await settleSession(session.id)
        if (current() && state.stoppingBySession[session.id]) {
          setState("status", session.id, { type: "idle" })
          setState("stoppingBySession", session.id, false)
        }
      } catch (error) {
        if (!current()) return
        setState("stoppingBySession", session.id, false)
        if (refs.sendAfterIdle[session.id]?.id === item.id) {
          delete refs.sendAfterIdle[session.id]
          setState("queuedBySession", session.id, [
            item,
            ...queuedFor(session.id).filter((entry) => entry.id !== item.id),
          ])
        }
        reportError(handle, error, "停止失败")
      }
    },
    editQueued: (id) => {
      const sessionID = state.selectedSessionId
      if (!sessionID) return
      const item = queuedFor(sessionID).find((entry) => entry.id === id)
      if (!item) return
      const remaining = queuedFor(sessionID).filter((entry) => entry.id !== id)
      const currentText = composer().trim()
      const currentFiles = attachments()
      if (currentText || currentFiles.length > 0) {
        const model = selectedModelOf(state)
        remaining.push({
          id: uid("q"),
          text: currentText,
          attachments: currentFiles,
          agent: currentAgent(),
          model: model ? { providerID: model.providerID, modelID: model.modelID } : item.model,
          variant: state.selectedVariant,
          directory: selectedProject()?.path ?? item.directory,
        })
      }
      setState("queuedBySession", sessionID, remaining)
      writeDraft({ composer: item.text, attachments: item.attachments })
    },
    removeQueued: (id) => {
      const sessionID = state.selectedSessionId
      if (!sessionID) return
      setState(
        "queuedBySession",
        sessionID,
        queuedFor(sessionID).filter((entry) => entry.id !== id),
      )
    },
    replyPermission: async (id, reply) => {
      const lock = `perm:${id}`
      if (replying.has(lock)) return
      const permission = state.permissions[id]
      const project = selectedProject()
      if (!permission || !project) return
      const current = sessionLifetime(state, permission.sessionID)
      replying.add(lock)
      try {
        await client.replyPermission(project.path, id, reply, permission.sessionID)
        if (!current()) return
        setState(
          produce((draft) => {
            resolveRequest(draft, "permission", id, permission.sessionID)
          }),
        )
      } catch (error) {
        if (current()) reportError(handle, error, "回复权限失败")
      } finally {
        replying.delete(lock)
      }
    },
    replyQuestion: async (id, answers) => {
      const lock = `question:${id}`
      if (replying.has(lock)) return
      const question = state.questions[id]
      const project = selectedProject()
      if (!question || !project) return
      const current = sessionLifetime(state, question.sessionID)
      replying.add(lock)
      try {
        await client.replyQuestion(project.path, id, answers, question.sessionID)
        if (!current()) return
        setState(
          produce((draft) => {
            resolveRequest(draft, "question", id, question.sessionID)
          }),
        )
      } catch (error) {
        if (current()) reportError(handle, error, "提交回答失败")
      } finally {
        replying.delete(lock)
      }
    },
    rejectQuestion: async (id) => {
      const lock = `question:${id}`
      if (replying.has(lock)) return
      const question = state.questions[id]
      const project = selectedProject()
      if (!question || !project) return
      const current = sessionLifetime(state, question.sessionID)
      replying.add(lock)
      try {
        await client.rejectQuestion(project.path, id, question.sessionID)
        if (!current()) return
        setState(
          produce((draft) => {
            resolveRequest(draft, "question", id, question.sessionID)
          }),
        )
      } catch (error) {
        if (current()) reportError(handle, error, "跳过问题失败")
      } finally {
        replying.delete(lock)
      }
    },
    addFiles: async () => {
      setState("plusMenuOpen", false)
      await importIntoDraft(async () => {
        const picked = await pickFiles()
        return picked === "fallback" ? { files: await pickBrowserFiles() } : { paths: picked }
      })
    },
    addFolder: async () => {
      setState("plusMenuOpen", false)
      await importIntoDraft(async () => {
        const picked = await pickAttachmentFolder()
        return picked === "fallback" ? { files: await pickBrowserFiles({ directory: true }) } : { paths: picked ? [picked] : [] }
      })
    },
    importAttachments: (input) => importIntoDraft(async () => input.clipboard ? { paths: await clipboardAttachments(input.includeImage ?? true) } : input),
    attachmentsLoading: () => Boolean(state.attachmentImports[activeDraftKey()]),
    removeAttachment: (id) => {
      setAttachments(attachments().filter((item) => item.id !== id))
    },
    messages: () => {
      const id = state.selectedSessionId
      if (!id) return []
      return cutAtRevert(state.messages[id] ?? [], selectedSession()?.revert)
    },
    sessionError: () => {
      const id = state.selectedSessionId
      if (!id) return ""
      return state.sessionErrorText[id] ?? ""
    },
    partsByMessage: () => state.parts,
    todos: () => {
      const id = state.selectedSessionId
      if (!id) return []
      return state.todos[id] ?? []
    },
    hasPlan: () => {
      const id = state.selectedSessionId
      if (!id) return false
      return (state.todos[id] ?? []).length > 0
    },
    pendingPermissions: () => {
      const sessionId = state.selectedSessionId
      if (!sessionId) return []
      return Object.values(state.permissions).filter((item) => item && item.sessionID === sessionId)
    },
    pendingQuestions: () => {
      const sessionId = state.selectedSessionId
      if (!sessionId) return []
      return Object.values(state.questions).filter((item) => item && item.sessionID === sessionId)
    },
    queued: () => {
      const id = state.selectedSessionId
      if (!id) return []
      return state.queuedBySession[id] ?? []
    },
    sessionDot: (sessionID) =>
      sessionDotKind({
        sessionID,
        permissions: state.permissions,
        questions: state.questions,
        sessionErrors: state.sessionErrors,
        status: state.status[sessionID],
        attention: state.attention[sessionID],
      }),
  }
}
