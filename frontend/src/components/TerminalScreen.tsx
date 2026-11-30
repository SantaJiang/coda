import { createEffect, onCleanup, onMount } from "solid-js"
import { Terminal } from "@xterm/xterm"
import { FitAddon } from "@xterm/addon-fit"
import "@xterm/xterm/css/xterm.css"
import { useTheme } from "../store/theme"

export function TerminalScreen(props: {
  interactive?: boolean
  onReady: (terminal: Terminal) => void
}) {
  let host!: HTMLDivElement
  let terminal: Terminal | undefined
  const theme = useTheme()
  const colors = () =>
    theme.resolvedTheme() === "dark"
      ? {
          background: "#18181a",
          foreground: "#dedee3",
          cursor: "#dedee3",
          selectionBackground: "#414157",
          black: "#2b2b31",
          red: "#ff7a85",
          green: "#69d89b",
          yellow: "#e8c56c",
          blue: "#78b7ff",
          magenta: "#d5a0ff",
          cyan: "#67d7cd",
          white: "#dedee3",
          brightBlack: "#787884",
          brightRed: "#ff9aa3",
          brightGreen: "#8ee8b5",
          brightYellow: "#f3d98f",
          brightBlue: "#a0ccff",
          brightMagenta: "#e5c2ff",
          brightCyan: "#91e7df",
          brightWhite: "#f6f6f8",
        }
      : {
          background: "#fafafa",
          foreground: "#242429",
          cursor: "#242429",
          selectionBackground: "#d6e5fb",
          black: "#242429",
          red: "#b8312f",
          green: "#1b6f41",
          yellow: "#7c5a00",
          blue: "#1d57a8",
          magenta: "#8535a6",
          cyan: "#0d6661",
          white: "#6a6a75",
          brightBlack: "#8b8b96",
          brightRed: "#d04543",
          brightGreen: "#238a52",
          brightYellow: "#946d00",
          brightBlue: "#2868c4",
          brightMagenta: "#9c45bf",
          brightCyan: "#147a74",
          brightWhite: "#242429",
        }
  createEffect(() => {
    const value = colors()
    if (terminal) terminal.options.theme = value
  })

  onMount(() => {
    const interactive = props.interactive === true
    const instance = new Terminal({
      disableStdin: !interactive,
      convertEol: !interactive,
      cursorBlink: interactive,
      screenReaderMode: true,
      fontSize: 12,
      fontFamily: "SFMono-Regular, Menlo, Monaco, Consolas, monospace",
      lineHeight: 1.15,
      scrollback: 20000,
      theme: colors(),
    })
    terminal = instance
    const fit = new FitAddon()
    instance.loadAddon(fit)
    instance.open(host)
    if (instance.textarea) {
      instance.textarea.setAttribute("aria-label", interactive ? "项目终端输入" : "Agent 命令输出")
      instance.textarea.readOnly = !interactive
    }
    // Terminal shortcuts must stay inside the terminal. Keep Ctrl+C available
    // for SIGINT unless the user has actually selected text to copy.
    instance.attachCustomKeyEventHandler((event) => {
      const copy = event.key.toLowerCase() === "c" && (event.metaKey || event.ctrlKey) && instance.hasSelection()
      const selectAll = event.key.toLowerCase() === "a" && (event.metaKey || (!interactive && event.ctrlKey))
      if (event.type === "keydown" && copy) {
        event.preventDefault()
        void navigator.clipboard?.writeText(instance.getSelection()).catch(() => {})
      }
      if (event.type === "keydown" && selectAll) {
        event.preventDefault()
        instance.selectAll()
      }
      return !(copy || selectAll)
    })
    const refit = () => {
      if (host.clientWidth && host.clientHeight) fit.fit()
    }
    const observer = new ResizeObserver(refit)
    observer.observe(host)
    const frame = requestAnimationFrame(refit)
    refit()
    props.onReady(instance)
    onCleanup(() => {
      observer.disconnect()
      cancelAnimationFrame(frame)
      instance.dispose()
      terminal = undefined
    })
  })

  return <div class="terminal-screen"><div ref={host} class="terminal-canvas" /></div>
}
