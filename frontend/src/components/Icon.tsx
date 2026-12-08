import { createUniqueId, type JSX } from "solid-js"
import { Dynamic } from "solid-js/web"

const glyphs = {
  compose: () => (
    <>
      <path class="icon-surface" d="M4 2.5h8a2.5 2.5 0 0 1 2.5 2.5v5a2.5 2.5 0 0 1-2.5 2.5H6l-2.8 1.9a.5.5 0 0 1-.8-.4v-2A2.5 2.5 0 0 1 1.5 10V5A2.5 2.5 0 0 1 4 2.5Z" />
      <path class="icon-compose-mark" d="M8 5.4v4.2M5.9 7.5h4.2" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" />
    </>
  ),
  folder: () => <Folder />,
  "folder-add": ProjectFolderAdd,
  home: () => (
    <>
      <rect class="icon-surface" x="3" y="6" width="10" height="8" rx="1.8" />
      <path d="M1 7.3c0-.2.1-.4.24-.5l5.9-5.05c.7-.6 1-.6 1.72 0l5.9 5.05c.14.1.24.3.24.5 0 .4-.3.7-.7.7H1.7c-.4 0-.7-.3-.7-.7Z" />
      <path d="M6.5 14v-3.5a1.5 1.5 0 0 1 3 0V14Z" />
    </>
  ),
  settings: () => (
    // 24 格齿轮按 16 格缩放，避免在 18～20px 下显得比其它图标更扁。
    <g class="icon-gear">
      <g transform="scale(.66667)" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">
        <path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z" />
        <circle cx="12" cy="12" r="3" />
      </g>
    </g>
  ),
  "ellipsis-h": () => (
    <>
      <rect class="icon-surface" x="1" y="4.5" width="14" height="7" rx="3.5" />
      <circle cx="4.5" cy="8" r="0.9" />
      <circle cx="8" cy="8" r="0.9" />
      <circle cx="11.5" cy="8" r="0.9" />
    </>
  ),
  plus: () => (
    <>
      <path class="icon-add-mark" d="M8 3.5v9M3.5 8h9" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" />
    </>
  ),
  send: () => (
    <>
      <path class="icon-surface" d="M3.5 5.5h6a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-6a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2Z" />
      <path class="icon-send-arrow" d="M6.25 9.75 12 4m-4.25 0H12v4.25" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" />
    </>
  ),
  stop: () => (
    <>
      <rect class="icon-surface" x="2" y="2" width="12" height="12" rx="3" />
      <rect x="5" y="5" width="6" height="6" rx="1.3" />
    </>
  ),
  copy: () => (
    <>
      <path class="icon-copy-back" d="M6.5 1.5H12a2 2 0 0 1 2 2V10h-1.5V3.75a.75.75 0 0 0-.75-.75H6.5Z" />
      <g class="icon-copy-front">
        <rect class="icon-surface" x="2" y="4" width="9.5" height="10.5" rx="2" />
        <path d="M4.5 7.5H9m-4.5 3H8" fill="none" stroke="currentColor" stroke-width="1.25" stroke-linecap="round" />
      </g>
    </>
  ),
  undo: () => (
    <>
      <rect class="icon-surface" x="1.5" y="2.5" width="13" height="11" rx="3" />
      <path class="icon-return-arrow" d="M7 5.2 4.5 7.7 7 10.2m-2.5-2.5H9a2.2 2.2 0 0 1 2.2 2.2v.65" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round" />
    </>
  ),
  pencil: () => (
    <>
      <rect class="icon-surface" x="1.5" y="6" width="10.5" height="8.5" rx="2.4" />
      <path class="icon-pencil" d="m5.5 9.2 5.7-6.9a1.65 1.65 0 0 1 2.54 2.1L8.1 11.3l-2.8.85a.5.5 0 0 1-.64-.58Z" />
    </>
  ),
  trash: () => (
    <>
      <path class="icon-surface" d="M3 5.5h10l-.65 6.9a2.3 2.3 0 0 1-2.3 2.1h-4.1a2.3 2.3 0 0 1-2.3-2.1Z" />
      <path d="M6.5 8.5v3m3-3v3" fill="none" stroke="currentColor" stroke-width="1.25" stroke-linecap="round" />
      <g class="icon-bin-lid">
        <rect x="2" y="3.5" width="12" height="1.5" rx=".75" />
        <rect x="6" y="1.5" width="4" height="2.5" rx="1" />
      </g>
    </>
  ),
  "code-fork": () => (
    <>
      <path class="icon-surface" d="M5 4v8m0-3.5h2a4 4 0 0 0 4-4V4" fill="none" stroke-width="2" stroke-linecap="round" />
      <circle cx="5" cy="3.8" r="1.65" />
      <circle cx="11" cy="3.8" r="1.65" />
      <circle cx="5" cy="12.5" r="1.65" />
    </>
  ),
  warning: () => (
    <>
      <path class="icon-surface" d="M6.73 2.9a1.45 1.45 0 0 1 2.54 0l5.26 9.35a1.4 1.4 0 0 1-1.22 2.1H2.69a1.4 1.4 0 0 1-1.22-2.1Z" />
      <rect x="7.25" y="5.6" width="1.5" height="4.1" rx=".75" />
      <circle cx="8" cy="11.7" r=".8" />
    </>
  ),
  terminal: () => (
    <>
      <rect class="icon-surface" x="1" y="2.5" width="14" height="11" rx="2.5" />
      <path d="m4.4 5.8 2.2 2.1-2.2 2.1m4.2 0h2.8" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round" />
    </>
  ),
  minus: () => (
    <>
      <rect class="icon-surface" x="2" y="4" width="12" height="8" rx="3.5" />
      <rect x="4.5" y="7.25" width="7" height="1.5" rx=".75" />
    </>
  ),
  times: () => (
    <>
      <circle class="icon-surface" cx="8" cy="8" r="6" />
      <path d="m5.7 5.7 4.6 4.6m0-4.6-4.6 4.6" fill="none" stroke="currentColor" stroke-width="1.55" stroke-linecap="round" />
    </>
  ),
  browser: () => (
    <>
      <rect class="icon-surface" x="1.8" y="2.8" width="12.4" height="10.4" rx="2" />
      <path d="M2 6h12M4.2 4.4h.1m2 0h.1" fill="none" stroke="currentColor" stroke-width="1.1" stroke-linecap="round" />
      <rect x="1.8" y="2.8" width="12.4" height="10.4" rx="2" fill="none" stroke="currentColor" />
    </>
  ),
  "browser-reload": () => (
    <path d="M12.5 6a4.8 4.8 0 1 0 .2 3.5M12.5 2.8V6h-3.2" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" />
  ),
  close: () => (
    <path d="m4.1 4.1 7.8 7.8m0-7.8-7.8 7.8" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" />
  ),
  "chevron-right": () => <Chevron />,
  "chevron-left": () => <Chevron left />,
}

function Folder() {
  return (
    <>
      <path d="M1 6a2 2 0 0 1 2-2h.25a1.5 1.5 0 0 1 1.5-1.5H6A1.5 1.5 0 0 1 7.5 4H13a2 2 0 0 1 2 2v1.5H1Z" />
      <g class="icon-folder-front">
        <path class="icon-surface" d="M1 7.5A1.5 1.5 0 0 1 2.5 6h11A1.5 1.5 0 0 1 15 7.5v4a2.5 2.5 0 0 1-2.5 2.5h-9A2.5 2.5 0 0 1 1 11.5Z" />
      </g>
    </>
  )
}

function ProjectFolderAdd() {
  const cutout = `project-add-${createUniqueId()}`
  return (
    <>
      <defs>
        <mask id={cutout} maskUnits="userSpaceOnUse" x="0" y="0" width="16" height="16">
          <rect width="16" height="16" fill="white" />
          <circle cx="11.8" cy="11.6" r="4.45" fill="black" />
        </mask>
      </defs>
      <path
        class="icon-surface"
        mask={`url(#${cutout})`}
        d="M1.25 5.3a1.7 1.7 0 0 1 1.7-1.7h2.5c.48 0 .92.21 1.24.58l.94 1.07h5.1a1.8 1.8 0 0 1 1.8 1.8v4.75a2 2 0 0 1-2 2H3.25a2 2 0 0 1-2-2Z"
      />
      <g class="icon-project-add-badge">
        <circle cx="11.8" cy="11.6" r="3.25" />
        <path d="M11.8 9.95v3.3m-1.65-1.65h3.3" fill="none" stroke-width="1.3" stroke-linecap="round" />
      </g>
    </>
  )
}

function Chevron(props: { left?: boolean }) {
  return (
    <path
      d="M6.25 4.5 9.75 8 6.25 11.5"
      transform={props.left ? "translate(16 0) scale(-1 1)" : undefined}
      fill="none"
      stroke="currentColor"
      stroke-width="1.65"
      stroke-linecap="round"
      stroke-linejoin="round"
    />
  )
}

type IconName = keyof typeof glyphs

export function Icon(props: { name: IconName; class?: string; size?: number; style?: JSX.CSSProperties }) {
  const size = () => props.size ?? (props.name.startsWith("chevron-") ? 12 : 16)
  return (
    <svg
      class={`ui-icon ${props.class ?? ""}`}
      data-icon={props.name}
      viewBox="0 0 16 16"
      width={size()}
      height={size()}
      fill="currentColor"
      aria-hidden="true"
      style={props.style}
    >
      <Dynamic component={glyphs[props.name]} />
    </svg>
  )
}
