import { createSignal, onCleanup, onMount } from "solid-js"
import { installNavigationGuard } from "./lib/desktop"
import { AppProvider } from "./store/app"
import { ThemeProvider } from "./store/theme"
import { Sidebar } from "./components/Sidebar"
import { SessionPage } from "./components/SessionPage"
import { McpSettings } from "./components/McpSettings"
import { ModelSettings } from "./components/ModelSettings"
import { Settings } from "./components/Settings"
import { MacPermissionsOnboarding } from "./components/MacPermissions"

export default function App() {
  const minWidth = 176
  const maxWidth = 440
  const clampWidth = (width: number) => Math.max(minWidth, Math.min(maxWidth, width))
  const [sidebarWidth, setSidebarWidth] = createSignal(264)
  const saveWidth = () => {
    try { localStorage.setItem("coda.sidebarWidth", String(sidebarWidth())) } catch {}
  }
  let drag: { pointerId: number; x: number; width: number } | undefined
  onMount(() => {
    try {
      const saved = Number(localStorage.getItem("coda.sidebarWidth"))
      if (saved > 0) setSidebarWidth(clampWidth(saved))
    } catch {}
    const onContextMenu = (event: MouseEvent) => {
      event.preventDefault()
      const selection = window.getSelection()
      if (!selection || selection.isCollapsed || selection.rangeCount === 0) return
      const node = selection.getRangeAt(0).commonAncestorContainer
      const element = node instanceof Element ? node : node.parentElement
      if (element?.closest(".timeline, input, textarea")) return
      selection.removeAllRanges()
    }
    const onMouseDown = (event: MouseEvent) => {
      if (event.button === 2) event.preventDefault()
    }
    document.addEventListener("contextmenu", onContextMenu)
    document.addEventListener("mousedown", onMouseDown)
    const stopNavigationGuard = installNavigationGuard()
    onCleanup(() => {
      document.removeEventListener("contextmenu", onContextMenu)
      document.removeEventListener("mousedown", onMouseDown)
      stopNavigationGuard()
    })
  })

  return (
    <ThemeProvider>
      <AppProvider>
        <div class="shell" style={{ "--sidebar": `${sidebarWidth()}px` }}>
          <Sidebar />
          <div
            class="sidebar-resize"
            role="separator"
            tabIndex={0}
            aria-label="调整导航栏宽度"
            aria-orientation="vertical"
            aria-valuemin={minWidth}
            aria-valuemax={maxWidth}
            aria-valuenow={sidebarWidth()}
            onPointerDown={(event) => {
              if (event.button !== 0 || drag) return
              event.preventDefault()
              drag = { pointerId: event.pointerId, x: event.clientX, width: event.currentTarget.parentElement!.firstElementChild!.getBoundingClientRect().width }
              event.currentTarget.setPointerCapture(event.pointerId)
            }}
            onPointerMove={(event) => {
              if (drag?.pointerId === event.pointerId) setSidebarWidth(clampWidth(drag.width + event.clientX - drag.x))
            }}
            onLostPointerCapture={(event) => {
              if (drag?.pointerId !== event.pointerId) return
              drag = undefined
              saveWidth()
            }}
            onKeyDown={(event) => {
              if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return
              event.preventDefault()
              setSidebarWidth(clampWidth(sidebarWidth() + (event.key === "ArrowLeft" ? -16 : 16)))
              saveWidth()
            }}
          />
          <SessionPage />
        </div>
        <ModelSettings />
        <Settings />
        <McpSettings />
        <MacPermissionsOnboarding />
      </AppProvider>
    </ThemeProvider>
  )
}
