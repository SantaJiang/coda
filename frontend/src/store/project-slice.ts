import { applySessionSnapshot, captureSessionSnapshot, readSessionSnapshot } from "./session-snapshot"
import { produce } from "solid-js/store"
import { ApiError, isUnreachableError } from "../lib/api"
import { isBackgroundSession } from "../lib/session-status"
import { isLocalDraft, mergeSessionLists } from "../lib/draft-session"
import {
  createProject,
  clearProjectSessions,
  clearLastSession,
  directoryExists,
  filterProjectSessions,
  forgetRemovedProject,
  isLocalProject,
  loadProjectSessions,
  loadRemovedProjects,
  rememberRemovedProject,
  restoreCandidates,
  saveProjectSessions,
  missingDirectoryMessage,
  MISSING_DIRECTORY_HINT,
  parseMissingDirectory,
  pickDirectory,
  pickSelectedProjectId,
  saveLastProject,
  samePath,
  basename,
} from "../lib/persist"
import type { BackendProject, Project, Session } from "../lib/types"
import type { ProjectApi } from "./contracts"
import { persistDraftSessions, rekeyDraftSessions, removeDraftSessions, startDraftSession } from "./draft-session-state"
import { sessionLifetime, purgeSession } from "./gc"
import { cancelTranscriptPersist, dropTranscriptSnapshot, loadTranscriptSnapshot } from "../lib/transcript-cache"
import { markProjectMissing, reportError, selectedProjectOf, selectedSessionOf, type StoreHandle } from "./handle"
import { directoryFor, projectForSession } from "./lookup"

export type ProjectSlice = ProjectApi & {
  refreshProjectSessions: (project: Project) => Promise<void>
  hydrateProjectPath: (project: Project) => Promise<void>
  resyncSession: (session: Session) => Promise<void>
  restoreProjects: (list: BackendProject[]) => Promise<void>
}

const newDraftPatch = { selectedSessionId: null, draft: true, draftPlanMode: false }

export function createProjectSlice(handle: StoreHandle): ProjectSlice {
  const { state, setState, client } = handle
  const detailGen = new Map<string, number>()
  const sessionListGen = new Map<string, number>()
  const projectCurrent = (project: Project) =>
    state.projects.some((item) => item.id === project.id && samePath(item.path, project.path))

  const selectedProject = () => selectedProjectOf(state)
  const selectedSession = () => selectedSessionOf(state)

  const setProjectMissingMessage = (path?: string) => {
    if (path) markProjectMissing(handle, path)
    setState("error", MISSING_DIRECTORY_HINT)
  }

  function rememberSessions(project: Project, sessions: Session[]) {
    // 本机项目也要缓存：启动时侧栏先显示上次的会话列表，后端连上后再对账。
    saveProjectSessions(project.id, sessions)
  }

  function cachedSessions(project: Project): Session[] {
    return filterProjectSessions(loadProjectSessions(project.id), project.path).map((session) => ({
      ...session,
      directory: project.path,
    }))
  }

  async function refreshProjectSessions(project: Project) {
    if (project.missing) {
      const cached = cachedSessions(project)
      if (cached.length) setState("sessionsByProject", project.path, cached)
      return
    }
    const gen = (sessionListGen.get(project.path) ?? 0) + 1
    sessionListGen.set(project.path, gen)
    const known = new Set((state.sessionsByProject[project.path] ?? []).map((session) => session.id))
    try {
      const sessions = await client.listSessions(
        project.path,
        isLocalProject(project) ? undefined : { scope: "project" },
      )
      if (sessionListGen.get(project.path) !== gen || !projectCurrent(project)) return
      const localAfter = state.sessionsByProject[project.path] ?? []
      const localById = new Map(localAfter.map((session) => [session.id, session]))
      const removedDuring = new Set([...known].filter((id) => !localById.has(id)))
      // Hidden sessions (archived or internal maintenance) can still emit status events;
      // keep them out of the quit confirmation once they are known.
      const background = (sessions ?? []).filter(isBackgroundSession).map((session) => session.id)
      if (background.length) {
        setState(
          produce((draft) => {
            for (const id of background) draft.backgroundSessions[id] = true
          }),
        )
      }
      // Keep subagent children in the store so Task cards can open them; the sidebar
      // filters to roots only (`!parentID`).
      const listed = filterProjectSessions(sessions ?? [], project.path)
        .filter(
          (session) =>
            !session.time.archived &&
            !removedDuring.has(session.id) &&
            !state.removedSessions[session.id],
        )
        .map((session) => ({ ...session, directory: project.path }))
      const merged = listed.map((remote) => {
        const local = localById.get(remote.id)
        if (!local) return remote
        const localUpdated = local.time?.updated ?? 0
        const remoteUpdated = remote.time?.updated ?? 0
        if (!known.has(remote.id) || localUpdated > remoteUpdated)
          return { ...remote, ...local, directory: project.path }
        return remote
      })
      const listedIds = new Set(listed.map((session) => session.id))
      const arrived = localAfter.filter((session) => !known.has(session.id) && !listedIds.has(session.id))
      // Keep child stubs / in-flight subagent sessions until the API lists them.
      const retainedChildren = localAfter.filter(
        (session) =>
          Boolean(session.parentID) &&
          !listedIds.has(session.id) &&
          !removedDuring.has(session.id) &&
          !state.removedSessions[session.id],
      )
      const next = [...arrived, ...retainedChildren, ...merged]
      setState("sessionsByProject", project.path, next)
      rememberSessions(project, next)
    } catch (error) {
      if (sessionListGen.get(project.path) !== gen || !projectCurrent(project)) return
      if (isUnreachableError(error)) return
      const message = error instanceof Error ? error.message : "加载会话失败"
      const missing = missingDirectoryMessage(message)
      if (missing) {
        setProjectMissingMessage(parseMissingDirectory(message) ?? project.path)
        const cached = cachedSessions(project)
        if (cached.length) setState("sessionsByProject", project.path, cached)
      } else setState("error", message)
    }
  }

  async function hydrateProjectPath(project: Project) {
    if (isLocalProject(project)) {
      await refreshProjectSessions(project)
      return
    }
    const exists = await directoryExists(project.path)
    if (!projectCurrent(project)) return
    if (exists === false) {
      markProjectMissing(handle, project.path)
      await refreshProjectSessions({ ...project, missing: true })
      if (state.selectedProjectId === project.id) setState("error", MISSING_DIRECTORY_HINT)
      return
    }
    await refreshProjectSessions(project)
  }

  async function loadSessionDetail(session: Session, opts: { merge?: boolean } = {}) {
    if (state.removedSessions[session.id]) return
    const gen = (detailGen.get(session.id) ?? 0) + 1
    detailGen.set(session.id, gen)
    const directory = directoryFor(state, session)
    const before = captureSessionSnapshot(state, session.id)
    const current = () =>
      detailGen.get(session.id) === gen &&
      !state.removedSessions[session.id] &&
      (state.sessionEpoch[session.id] ?? 0) === before.epoch
    try {
      const snapshot = await readSessionSnapshot(client, directory, session.id)
      if (!current()) return
      const todoListUnchanged = state.todos[session.id] === before.todoListBefore
      setState(
        produce((draft) =>
          applySessionSnapshot(draft, session.id, before, snapshot, {
            mode: "detail",
            ...opts,
            session,
            todoListUnchanged,
          }),
        ),
      )
    } catch (error) {
      // 启动竞态：后端还没起来时静默，连接提示由 connection 状态负责。
      if (isUnreachableError(error)) return
      // 缓存恢复的会话可能已在别处删除：清掉快照，退回新草稿。
      if (error instanceof ApiError && error.status === 404) {
        cancelTranscriptPersist(session.id)
        dropTranscriptSnapshot(session.id)
        if (state.selectedSessionId === session.id) {
          clearLastSession()
          setState(newDraftPatch)
        }
        return
      }
      if (current()) reportError(handle, error, "加载会话失败", directory)
    }
  }

  return {
    projects: () => state.projects,
    sessionsFor: (path) =>
      mergeSessionLists(state.draftSessionsByProject[path] ?? [], state.sessionsByProject[path] ?? []),
    selectedProject,
    selectedSession,
    selectedSessionId: () => state.selectedSessionId,
    connection: () => state.connection,
    error: () => state.error ?? state.backendError,
    vcsBranch: () => state.vcsBranch,
    refreshProjectSessions,
    hydrateProjectPath,
    resyncSession: (session) => {
      if (isLocalDraft(session)) return Promise.resolve()
      return loadSessionDetail(session, { merge: true })
    },
    restoreProjects: async (list) => {
      const removed = loadRemovedProjects()
      const groups = restoreCandidates(state.projects, list, removed)
      if (!groups.length) return
      const next: Project[] = []
      for (const dirs of groups) {
        let path = dirs[0]
        for (const dir of dirs) {
          if ((await directoryExists(dir)) !== false) {
            path = dir
            break
          }
        }
        if (removed.some((item) => samePath(item, path))) continue
        next.push(createProject(path))
      }
      if (!next.length) return
      const projects = [...state.projects, ...next]
      setState("projects", projects)
      if (!state.selectedProjectId) {
        const fallback = pickSelectedProjectId(projects, null)
        if (fallback) {
          setState("selectedProjectId", fallback)
          saveLastProject(fallback)
        }
      }
      await Promise.all(next.map((project) => hydrateProjectPath(project)))
    },
    addProject: async () => {
      const path = await pickDirectory()
      if (!path) return
      forgetRemovedProject(path)
      const existing = state.projects.find((project) => samePath(project.path, path))
      if (existing) {
        const restored = { ...existing, expanded: true, missing: false }
        setState(
          "projects",
          state.projects.map((project) => (project.id === existing.id ? restored : project)),
        )
        setState("selectedProjectId", existing.id)
        setState("error", null)
        saveLastProject(existing.id)
        await refreshProjectSessions(restored)
        return
      }
      const project = createProject(path)
      const projects = [...state.projects, project]
      setState("projects", projects)
      setState({ selectedProjectId: project.id, ...newDraftPatch, error: null })
      saveLastProject(project.id)
      await refreshProjectSessions(project)
    },
    relocateProject: async (id) => {
      const current = state.projects.find((project) => project.id === id)
      if (!current || isLocalProject(current)) return null
      sessionListGen.set(current.path, (sessionListGen.get(current.path) ?? 0) + 1)
      const path = await pickDirectory()
      if (!path) return null
      forgetRemovedProject(path)
      const duplicate = state.projects.find((project) => project.id !== id && samePath(project.path, path))
      if (duplicate) {
        const previousPath = current.path
        rememberRemovedProject(previousPath)
        const restored = { ...duplicate, missing: false, expanded: true }
        const projects = state.projects
          .filter((project) => project.id !== id)
          .map((project) => (project.id === duplicate.id ? restored : project))
        setState("projects", projects)
        const selectedDraftId = state.selectedSessionId
        setState(
          produce((draft) => {
            delete draft.sessionsByProject[previousPath]
            rekeyDraftSessions(draft, previousPath, restored.path)
          }),
        )
        persistDraftSessions(handle, true)
        const keptDraft =
          selectedDraftId &&
          (state.draftSessionsByProject[restored.path] ?? []).some((item) => item.id === selectedDraftId)
        setState({
          selectedProjectId: duplicate.id,
          ...(keptDraft ? { selectedSessionId: selectedDraftId, draft: true, draftPlanMode: false } : newDraftPatch),
          error: null,
        })
        saveLastProject(duplicate.id)
        clearProjectSessions(id)
        await refreshProjectSessions(restored)
        return restored
      }
      const previousPath = current.path
      const previousSessions = state.sessionsByProject[previousPath] ?? []
      const next: Project = {
        ...current,
        path,
        name: basename(path),
        missing: false,
        expanded: true,
      }
      setState(
        "projects",
        state.projects.map((project) => (project.id === id ? next : project)),
      )
      setState("selectedProjectId", id)
      setState("error", null)
      saveLastProject(id)
      if (!samePath(previousPath, path)) {
        rememberRemovedProject(previousPath)
        setState(
          produce((draft) => {
            draft.sessionsByProject[path] = previousSessions.map((session) => ({ ...session, directory: path }))
            delete draft.sessionsByProject[previousPath]
            rekeyDraftSessions(draft, previousPath, path)
          }),
        )
        persistDraftSessions(handle, true)
      }
      await refreshProjectSessions(next)
      return next
    },
    toggleProject: (id) => {
      setState(
        "projects",
        (project) => project.id === id,
        "expanded",
        (expanded) => !expanded,
      )
    },
    selectProject: (id) => {
      const project = state.projects.find((item) => item.id === id)
      const changed = state.selectedProjectId !== id
      setState("selectedProjectId", id)
      saveLastProject(id)
      const sessions = project
        ? [...(state.sessionsByProject[project.path] ?? []), ...(state.draftSessionsByProject[project.path] ?? [])]
        : []
      if (state.selectedSessionId && !sessions.some((session) => session.id === state.selectedSessionId)) {
        setState(newDraftPatch)
      } else if (changed && !state.selectedSessionId) {
        setState("draftPlanMode", false)
      }
      if (project?.missing) setState("error", MISSING_DIRECTORY_HINT)
      else if (state.error === MISSING_DIRECTORY_HINT) setState("error", null)
    },
    removeProject: (id) => {
      const removed = state.projects.find((project) => project.id === id)
      if (!removed || isLocalProject(removed)) return
      rememberRemovedProject(removed.path)
      sessionListGen.set(removed.path, (sessionListGen.get(removed.path) ?? 0) + 1)
      const projects = state.projects.filter((project) => project.id !== id)
      setState("projects", projects)
      const purgedIds = [
        ...(state.sessionsByProject[removed.path] ?? []),
        ...(state.draftSessionsByProject[removed.path] ?? []),
      ].map((session) => session.id)
      setState(
        produce((draft) => {
          for (const session of draft.sessionsByProject[removed.path] ?? []) purgeSession(draft, session.id, false)
          for (const session of draft.draftSessionsByProject[removed.path] ?? []) purgeSession(draft, session.id, false)
          delete draft.sessionsByProject[removed.path]
          delete draft.draftSessionsByProject[removed.path]
        }),
      )
      for (const sessionID of purgedIds) {
        cancelTranscriptPersist(sessionID)
        dropTranscriptSnapshot(sessionID)
      }
      clearProjectSessions(id)
      persistDraftSessions(handle, true)
      if (state.selectedProjectId === id) {
        const fallback = pickSelectedProjectId(projects, null)
        setState({
          selectedProjectId: fallback,
          ...newDraftPatch,
          error: null,
        })
        if (fallback) saveLastProject(fallback)
      }
    },
    closeProject: () => {
      const local = state.projects.find(isLocalProject)
      setState({
        selectedProjectId: local?.id ?? null,
        ...newDraftPatch,
        error: null,
      })
      if (local) saveLastProject(local.id)
    },
    renameSession: async (session, title) => {
      if (isLocalDraft(session)) return
      const trimmed = title.trim()
      if (!trimmed || trimmed === session.title) return
      const current = sessionLifetime(state, session.id)
      try {
        const directory = directoryFor(state, session)
        const updated = await client.updateSessionTitle(directory, session.id, trimmed)
        if (!current()) return
        setState("sessionsByProject", directory, (list = []) =>
          list.map((item) => (item.id === session.id ? { ...updated, directory } : item)),
        )
      } catch (error) {
        if (current()) reportError(handle, error, "重命名失败")
      }
    },
    deleteSession: async (session) => {
      const directory = directoryFor(state, session)
      if (isLocalDraft(session)) {
        removeDraftSessions(handle, [session.id])
        if (state.selectedSessionId === session.id) {
          setState({
            ...newDraftPatch,
            error: null,
          })
        }
        persistDraftSessions(handle, true)
        return
      }
      try {
        await client.deleteSession(directory, session.id)
        cancelTranscriptPersist(session.id)
        dropTranscriptSnapshot(session.id)
        setState(
          produce((draft) => {
            const list = draft.sessionsByProject[directory] ?? []
            draft.sessionsByProject[directory] = list.filter((item) => item.id !== session.id)
            purgeSession(draft, session.id)
            if (draft.selectedSessionId === session.id) {
              draft.selectedSessionId = null
              draft.draft = true
              draft.draftPlanMode = false
            }
          }),
        )
      } catch (error) {
        reportError(handle, error, "删除会话失败")
      }
    },
    startDraft: () => {
      const project = selectedProject()
      if (!project) return
      if (project.missing) {
        setState("error", MISSING_DIRECTORY_HINT)
        return
      }
      startDraftSession(handle, project)
    },
    selectSession: async (session) => {
      const project = projectForSession(state, session)
      if (project?.missing) {
        setState("error", MISSING_DIRECTORY_HINT)
        return
      }
      const local = isLocalDraft(session)
      // Subagent stubs / children opened from a Task card must exist in the
      // project list or selectedSessionOf() returns undefined after select.
      if (!local && project) {
        const path = project.path
        const list = state.sessionsByProject[path] ?? []
        if (!list.some((item) => item.id === session.id)) {
          setState("sessionsByProject", path, [{ ...session, directory: path }, ...list])
        }
      }
      setState({
        selectedSessionId: session.id,
        selectedProjectId: project?.id ?? state.selectedProjectId,
        draft: local,
        draftPlanMode: false,
        error: null,
      })
      setState("attention", session.id, false)
      if (project) saveLastProject(project.id)
      if (local) return
      // 先用启动快照填 timeline，后端数据到达后由 detail 快照整体替换。
      const snapshot = loadTranscriptSnapshot(session.id)
      if (snapshot && !(state.messages[session.id]?.length)) {
        setState("messages", session.id, snapshot.messages)
        setState(
          produce((draft) => {
            for (const [id, parts] of Object.entries(snapshot.parts)) draft.parts[id] = parts
          }),
        )
      }
      await loadSessionDetail(session)
    },
  }
}
