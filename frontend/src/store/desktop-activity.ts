import { createEffect } from "solid-js"
import { reportCloseBehavior, reportDesktopActivity } from "../lib/desktop"
import type { CloseBehavior } from "../lib/settings"
import type { AppState } from "./state"

type ActivityState = Pick<
  AppState,
  "status" | "sendingBySession" | "outgoing" | "messages" | "permissions" | "questions" | "backgroundSessions"
>

export function hasDesktopActivity(state: ActivityState) {
  const background = (sessionID?: string) => Boolean(sessionID && state.backgroundSessions[sessionID])
  return Object.entries(state.status).some(([sessionID, status]) => status.type !== "idle" && !background(sessionID))
    || Object.values(state.sendingBySession).some(Boolean)
    // A lost acknowledgement may still be running; a definitively failed send is idle.
    || Object.values(state.outgoing).some((item) =>
      !background(item.sessionID) &&
      (state.messages[item.sessionID] ?? []).some((message) => message.id === item.messageID && message.role === "user" && message.delivery === "uncertain"),
    )
    || Object.values(state.permissions).some((item) => !background(item.sessionID))
    || Object.values(state.questions).some((item) => !background(item.sessionID))
}

export function trackDesktopActivity(state: ActivityState) {
  createEffect(() => { void reportDesktopActivity(hasDesktopActivity(state)) })
}

export function trackCloseBehavior(behavior: () => CloseBehavior) {
  createEffect(() => { void reportCloseBehavior(behavior() === "tray") })
}
