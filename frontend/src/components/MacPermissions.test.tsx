import { render } from "solid-js/web"
import { afterEach, expect, it, vi } from "vitest"
import type { MacPermissionStatus } from "../lib/macos-permissions"

const status = vi.hoisted(() => vi.fn<() => Promise<MacPermissionStatus>>())

vi.mock("../lib/macos-permissions", () => ({
  macPermissionStatus: status,
  openMacPermissionSettings: vi.fn(async () => true),
  requestMacScreenRecording: vi.fn(async () => false),
  restartCoda: vi.fn(async () => {}),
}))

vi.mock("../lib/platform", () => ({
  isMacPlatform: () => true,
  isTauri: () => true,
}))

import { MacPermissionsSettings } from "./MacPermissions"

let dispose: (() => void) | undefined
afterEach(() => {
  dispose?.()
  document.body.replaceChildren()
  status.mockReset()
})

async function mount() {
  const host = document.createElement("div")
  document.body.append(host)
  dispose = render(() => <MacPermissionsSettings />, host)
  for (let i = 0; i < 8; i++) await Promise.resolve()
  return host
}

it("hides macOS permission rows that are already granted and never offers a restart", async () => {
  status.mockResolvedValue({ supported: true, fullDiskAccess: true, screenRecording: true })
  const host = await mount()
  expect(host.textContent).not.toContain("完整磁盘访问权限")
  expect(host.textContent).not.toContain("屏幕录制")
  expect(host.textContent).not.toContain("重启")
})

it("keeps only the macOS permission that is still missing", async () => {
  status.mockResolvedValue({ supported: true, fullDiskAccess: true, screenRecording: false })
  const grantedDisk = await mount()
  expect(grantedDisk.textContent).not.toContain("完整磁盘访问权限")
  expect(grantedDisk.textContent).toContain("屏幕录制")
  expect(grantedDisk.textContent).not.toContain("重启")

  dispose?.()
  document.body.replaceChildren()
  status.mockResolvedValue({ supported: true, fullDiskAccess: false, screenRecording: true })
  const grantedScreen = await mount()
  expect(grantedScreen.textContent).toContain("完整磁盘访问权限")
  expect(grantedScreen.textContent).not.toContain("屏幕录制")
})
