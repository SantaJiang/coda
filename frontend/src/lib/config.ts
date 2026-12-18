export const API_BASE = import.meta.env.VITE_CODA_URL ?? "http://127.0.0.1:4096"

export const DEFAULT_AGENT = "build"
export const PLAN_AGENT = "plan"

export const STORAGE_KEYS = {
  projects: "coda.projects",
  removedProjects: "coda.removedProjects",
  lastProject: "coda.lastProject",
  projectSessions: "coda.projectSessions.v2",
  draftSessions: "coda.draftSessions",
  permissionMode: "coda.permissionMode",
  sendShortcut: "coda.sendShortcut",
  theme: "coda.theme",
  attention: "coda.attention",
  transcripts: "coda.transcripts.v1",
  outbox: "coda.outbox.v1",
  lastSession: "coda.lastSession",
} as const
