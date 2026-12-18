import { expect, test } from "bun:test"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { checkVersions } from "./check-versions"

test("checks the desktop crate's own lockfile entry, rather than the first dependency", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "coda-version-test-"))
  const desktop = path.join(root, "frontend", "apps", "desktop")
  fs.mkdirSync(desktop, { recursive: true })
  try {
    fs.writeFileSync(path.join(desktop, "Cargo.toml"), '[package]\nname = "opencode-desktop"\nversion = "1.5.2"\n')
    const lock = path.join(root, "frontend", "Cargo.lock")
    fs.writeFileSync(
      lock,
      '[[package]]\nname = "dependency"\nversion = "9.0.0"\n\n[[package]]\nname = "opencode-desktop"\nversion = "1.5.2"\n',
    )
    expect(checkVersions(root)).toBe("1.5.2")
    fs.writeFileSync(lock, fs.readFileSync(lock, "utf8").replace('name = "opencode-desktop"\nversion = "1.5.2"', 'name = "opencode-desktop"\nversion = "1.5.1"'))
    expect(() => checkVersions(root)).toThrow("lock=1.5.1")
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})
