import { createEffect, createSignal, For, on, onCleanup, onMount, Show } from "solid-js"
import { invoke } from "@tauri-apps/api/core"
import { listen } from "@tauri-apps/api/event"
import { browserAddress } from "../lib/browser-address"
import { BrowserOperationError, connectBrowser, type BrowserAction, type BrowserState, type BrowserTab } from "../lib/browser-connection"
import { Icon } from "./Icon"

type NativePageEvent = { id: string; url: string; loading: boolean }
type Tab = BrowserTab & { nativeID: string; loaded: boolean }

export default function BrowserPreview(props: {
  session: { id: string; directory: string }
  collapsed: boolean
  hidden: boolean
  focusRequest: number
  onReveal: () => void
  onClose: () => void
}) {
  const [tabs, setTabs] = createSignal<Tab[]>([])
  const [focused, focus] = createSignal<string | null>(null)
  const [address, setAddress] = createSignal("")
  const [error, setError] = createSignal("")
  const [status, setStatus] = createSignal<"connecting" | "attached" | "closed">("connecting")
  let connection: ReturnType<typeof connectBrowser> | undefined
  let attempt = 0
  let retries = 0
  let retryTimer = 0
  let disposed = false
  let viewport!: HTMLDivElement
  let addressInput!: HTMLInputElement
  let frame = 0
  let editingAddress = false
  const nativeViews = new Set<string>()
  const active = () => tabs().find((tab) => tab.id === focused())
  const getTab = (id: string) => tabs().find((tab) => tab.id === id)
  const update = (id: string, patch: Partial<Tab>) => setTabs((items) => items.map((tab) => tab.id === id ? { ...tab, ...patch } : tab))
  const native = (tab: Tab, action: string, url?: string) =>
    invoke("browser_preview_action", { id: tab.nativeID, action, url })

  function display() {
    cancelAnimationFrame(frame)
    frame = requestAnimationFrame(() => {
      const tab = active()
      const rect = viewport.getBoundingClientRect()
      const bounds = !props.hidden && rect.width >= 1 && rect.height >= 1 ? [rect.x, rect.y, rect.width, rect.height] : null
      for (const id of nativeViews) {
        void invoke("browser_preview_layout", { id, bounds: id === tab?.nativeID ? bounds : null }).catch(() => undefined)
      }
    })
  }

  onMount(() => {
    const resize = new ResizeObserver(display)
    resize.observe(viewport)
    window.addEventListener("resize", display)
    onCleanup(() => {
      resize.disconnect()
      window.removeEventListener("resize", display)
    })
  })

  const listening = listen<NativePageEvent>("coda-browser-page", ({ payload }) => {
    const tab = tabs().find((item) => item.nativeID === payload.id)
    if (!tab) return
    const url = browserAddress(payload.url)
    update(tab.id, {
      url: url.href,
      title: url.hostname,
      loading: payload.loading,
      loaded: !payload.loading,
      generation: tab.generation + (payload.loading ? 1 : 0),
    })
    if (focused() === tab.id && !editingAddress) setAddress(url.href)
    connection?.publish()
  })
  void listening.catch((cause) => { if (!disposed) report(cause) })

  createEffect(() => {
    focused()
    props.hidden
    display()
  })

  createEffect(() => {
    if (props.focusRequest > 0 && !props.collapsed) addressInput.focus()
  })

  function report(cause: unknown) {
    setError(cause instanceof Error ? cause.message : String(cause))
  }

  function select(tab?: Tab) {
    editingAddress = false
    focus(tab?.id ?? null)
    setAddress(tab?.url ?? "")
    connection?.publish()
  }

  async function open(url: URL, foreground = true) {
    if (tabs().length >= 8) throw new Error("浏览器最多可打开 8 个标签页")
    const nativeID = crypto.randomUUID()
    const tab = {
      nativeID, id: `tab_${nativeID}`, url: url.href, title: url.hostname, loading: true, loaded: false,
      canGoBack: false, canGoForward: false, generation: 0,
    }
    setTabs((items) => [...items, tab])
    if (foreground) select(tab)
    try {
      await listening
      if (disposed) throw new Error("浏览器已关闭")
      await invoke("browser_preview_open", { id: nativeID, url: url.href })
      if (disposed || !getTab(tab.id)) await native(tab, "close")
      else {
        nativeViews.add(nativeID)
        display()
      }
      return getTab(tab.id) ?? tab
    } catch (cause) {
      await remove(tab)
      throw cause
    }
  }

  async function remove(tab: Tab) {
    setTabs((items) => items.filter((item) => item.id !== tab.id))
    if (focused() === tab.id) select(tabs()[tabs().length - 1])
    if (nativeViews.delete(tab.nativeID)) await native(tab, "close")
    connection?.publish()
  }

  async function navigate(tab: Tab, action: string, url?: URL) {
    if (!nativeViews.has(tab.nativeID)) throw new Error("页面正在打开")
    update(tab.id, { loading: true, loaded: false })
    try {
      await native(tab, action, url?.href)
    } catch (cause) {
      update(tab.id, { loading: false, loaded: tab.loaded })
      throw cause
    }
    return getTab(tab.id)
  }

  function go(event: SubmitEvent) {
    event.preventDefault()
    setError("")
    const tab = active()
    try {
      const url = browserAddress(address())
      editingAddress = false
      void (tab ? navigate(tab, "navigate", url) : open(url)).catch(report)
    } catch (cause) {
      report(cause)
    }
  }

  function originOf(tab: Tab) {
    return browserAddress(tab.url).origin
  }

  function connectedOrigin() {
    const tab = active()
    return tab ? originOf(tab) : undefined
  }

  function publishedTab({ nativeID: _id, loaded: _loaded, ...tab }: Tab): BrowserTab {
    return { ...tab, url: tab.url.slice(0, 16_384), title: tab.title.slice(0, 2048) }
  }

  function state(): BrowserState {
    const origin = connectedOrigin()
    const list = origin ? tabs().filter((tab) => originOf(tab) === origin).map(publishedTab) : []
    return { tabs: list, focusedTabID: list.some((tab) => tab.id === focused()) ? focused() : null }
  }

  async function settled(id: string, origin: string, signal: AbortSignal) {
    const deadline = Date.now() + 15_000
    while (Date.now() < deadline) {
      signal.throwIfAborted()
      const tab = getTab(id)
      if (!tab || originOf(tab) !== origin) throw new BrowserOperationError("navigation_failed", "页面已关闭或已跳转到其他网站")
      if (tab.loaded) return publishedTab(tab)
      await new Promise((resolve) => setTimeout(resolve, 80))
    }
    throw new BrowserOperationError("navigation_failed", "等待网页加载超时")
  }

  async function run(action: BrowserAction, generation: number | undefined, signal: AbortSignal) {
    signal.throwIfAborted()
    const origin = connectedOrigin()
    const targetAddress = () => {
      const url = browserAddress(action.url ?? "")
      if (origin && url.origin !== origin) throw new BrowserOperationError("operation_failed", "此会话只能访问当前网站")
      return url
    }
    if (action.type === "tabs.list") return state()
    if (action.type !== "tabs.close") props.onReveal()
    if (action.type === "tabs.open") {
      const url = targetAddress()
      const tab = await open(url, action.focus !== false)
      return settled(tab.id, url.origin, signal)
    }
    if (!["tabs.close", "tabs.focus", "navigate", "reload", "snapshot"].includes(action.type)) {
      throw new BrowserOperationError("unsupported", "Coda 支持网页导航和读取可见文本")
    }
    const tab = action.tabID ? getTab(action.tabID) : undefined
    if (!tab || !origin || originOf(tab) !== origin) throw new BrowserOperationError("operation_failed", "找不到已连接的浏览器标签页")
    if (generation !== undefined && generation !== tab.generation) {
      throw new BrowserOperationError("document_changed", "网页已更新，请先重新列出标签页")
    }
    switch (action.type) {
      case "tabs.close":
        await remove(tab)
        return state()
      case "tabs.focus":
        select(tab)
        return publishedTab(tab)
      case "navigate": {
        const url = targetAddress()
        await navigate(tab, "navigate", url)
        return settled(tab.id, url.origin, signal)
      }
      case "reload":
        if (action.ignoreCache) throw new BrowserOperationError("unsupported", "Coda 浏览器支持普通刷新")
        await navigate(tab, "reload")
        return settled(tab.id, origin, signal)
      case "snapshot": {
        if (action.frameID || action.ref || action.interactive || action.boxes || action.depth !== undefined) {
          throw new BrowserOperationError("unsupported", "Coda 浏览器返回主文档中的可见文本")
        }
        const page = await settled(tab.id, origin, signal)
        const max = Math.min(100_000, action.maxChars ?? 20_000)
        const text = await invoke<string>("browser_preview_read", { id: tab.nativeID, origin, maxChars: max })
        const content = action.maxLines === undefined ? text : text.split("\n").slice(0, action.maxLines).join("\n")
        return { tab: page, content, truncated: text.length >= max || content.length < text.length }
      }
    }
  }

  function stopConnection() {
    attempt += 1
    retries = 0
    window.clearTimeout(retryTimer)
    connection?.close()
    connection = undefined
  }

  function start(manual = false) {
    if (disposed || connection) return
    if (manual) retries = 0
    const token = attempt
    const session = props.session
    setError("")
    const current = connectBrowser({
      directory: session.directory,
      sessionID: session.id,
      state,
      run,
      status(next, cause) {
        if (token !== attempt) return
        setStatus(next)
        if (next === "attached") retries = 0
        if (next !== "closed") return
        connection = undefined
        const replaced = cause === "浏览器已连接到另一个窗口"
        if (!disposed && !replaced && retries < 4) {
          retries += 1
          setStatus("connecting")
          retryTimer = window.setTimeout(() => start(), 800)
          return
        }
        if (cause) setError(cause)
      },
    })
    if (token !== attempt) {
      current.close()
      return
    }
    connection = current
  }

  createEffect(on(() => `${props.session.id}\0${props.session.directory}`, () => {
    stopConnection()
    start()
    onCleanup(stopConnection)
  }))

  onCleanup(() => {
    disposed = true
    stopConnection()
    cancelAnimationFrame(frame)
    void listening.then((stop) => stop(), () => undefined)
    for (const id of nativeViews) {
      void invoke("browser_preview_action", { id, action: "close" }).catch(() => undefined)
    }
    nativeViews.clear()
  })

  return (
    <aside class="session-aside browser-preview" aria-label="浏览器" hidden={props.collapsed}>
      <header class="browser-preview-header">
        <div class="browser-preview-tabs" aria-label="浏览器标签页">
          <For each={tabs().map((tab) => tab.id)}>{(id) => (
            <div class="browser-preview-tab" classList={{ active: id === focused() }}>
              <button type="button" aria-pressed={id === focused()} onClick={() => select(getTab(id))}>{getTab(id)?.title}</button>
              <button type="button" class="icon-btn" aria-label="关闭标签页" onClick={() => { const tab = getTab(id); if (tab) void remove(tab).catch(report) }}><Icon name="times" /></button>
            </div>
          )}</For>
        </div>
        <button type="button" class="icon-btn" aria-label="新建标签页" title="新建标签页" onClick={() => { select(); addressInput.focus() }}><Icon name="plus" /></button>
        <button type="button" class="icon-btn" aria-label="收起浏览器" title="收起浏览器" onClick={props.onClose}><Icon name="chevron-right" /></button>
      </header>
      <form class="browser-preview-address" onSubmit={go}>
        <button type="button" class="icon-btn" title="后退" aria-label="后退" disabled={!active()} onClick={() => { const tab = active(); if (tab) void native(tab, "back").catch(report) }}><Icon name="chevron-left" /></button>
        <button type="button" class="icon-btn" title="前进" aria-label="前进" disabled={!active()} onClick={() => { const tab = active(); if (tab) void native(tab, "forward").catch(report) }}><Icon name="chevron-right" /></button>
        <button type="button" class="icon-btn" title="刷新" aria-label="刷新" disabled={!active()} onClick={() => { const tab = active(); if (tab) void navigate(tab, "reload").catch(report) }}><Icon name="browser-reload" /></button>
        <input
          ref={addressInput}
          aria-label="网址"
          placeholder="输入网址或 localhost 端口"
          value={address()}
          onInput={(event) => {
            editingAddress = true
            setAddress(event.currentTarget.value)
          }}
        />
        <button type="submit" class="ghost-btn">前往</button>
      </form>
      <div class="browser-preview-connection">
        <span role="status">{status() === "attached" ? connectedOrigin() ?? "已连接，Agent 可以打开网页" : status() === "connecting" ? "正在连接会话…" : "浏览器未连接到这个会话"}</span>
        <Show when={status() === "closed"}><button type="button" class="ghost-btn" onClick={() => start(true)}>重试</button></Show>
      </div>
      <Show when={error()}><div class="session-error" role="alert">{error()}</div></Show>
      <div class="browser-preview-viewport" ref={viewport}>
        <Show when={!active()}><p>输入网址，或让 Agent 打开网页</p></Show>
      </div>
    </aside>
  )
}
