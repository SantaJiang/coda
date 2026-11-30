import { onCleanup, onMount, createSignal, Show, type JSX } from "solid-js"
import { Icon } from "./Icon"
import { usesCustomWindowControls } from "../lib/platform"

async function appWindow() {
  const { getCurrentWindow } = await import("@tauri-apps/api/window")
  return getCurrentWindow()
}

export function ChromeDrag(props: { class?: string; children?: JSX.Element }) {
  return (
    <div class={props.class} data-tauri-drag-region="">
      {props.children}
    </div>
  )
}

export function WindowControls() {
  const visible = usesCustomWindowControls()
  const [maximized, setMaximized] = createSignal(false)

  onMount(() => {
    if (!visible) return
    let disposed = false
    let unlisten: (() => void) | undefined
    void (async () => {
      const win = await appWindow()
      const sync = async () => {
        const next = await win.isMaximized()
        if (!disposed) setMaximized(next)
      }
      await sync()
      const stop = await win.onResized(() => void sync())
      if (disposed) stop()
      else unlisten = stop
    })()
    onCleanup(() => {
      disposed = true
      unlisten?.()
    })
  })

  const run = (action: "minimize" | "toggleMaximize" | "close") => {
    void appWindow().then((win) => {
      if (action === "minimize") return win.minimize()
      if (action === "toggleMaximize") return win.toggleMaximize()
      return win.close()
    })
  }

  return (
    <Show when={visible}>
      <div class="win-controls" onMouseDown={(event) => event.stopPropagation()}>
        <button type="button" class="win-btn" title="最小化" aria-label="最小化" onClick={() => run("minimize")}>
          <Icon name="minus" />
        </button>
        <button
          type="button"
          class="win-btn"
          title={maximized() ? "还原" : "最大化"}
          aria-label={maximized() ? "还原" : "最大化"}
          onClick={() => run("toggleMaximize")}
        >
          <Icon name={maximized() ? "restore" : "maximize"} />
        </button>
        <button type="button" class="win-btn win-close" title="关闭" aria-label="关闭" onClick={() => run("close")}>
          <Icon name="times" />
        </button>
      </div>
    </Show>
  )
}
