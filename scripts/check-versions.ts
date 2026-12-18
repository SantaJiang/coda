import fs from "node:fs"
import path from "node:path"

/** Coda 版本号的唯一来源是 Rune 桌面 crate 的 Cargo.toml；Cargo.lock 里同名条目必须一致。 */
export function checkVersions(root: string) {
  const desktop = path.join(root, "frontend", "apps", "desktop")
  const cargo = fs
    .readFileSync(path.join(desktop, "Cargo.toml"), "utf8")
    .match(/^version\s*=\s*"([^"]+)"/m)?.[1]
  const lock = fs
    .readFileSync(path.join(root, "frontend", "Cargo.lock"), "utf8")
    .match(/\[\[package\]\]\s+name = "opencode-desktop"\s+version = "([^"]+)"/)?.[1]
  if (!/^\d+\.\d+\.\d+$/.test(cargo ?? "") || lock !== cargo)
    throw new Error(`版本号不一致：cargo=${cargo} lock=${lock}`)
  return cargo as string
}
if (import.meta.main) {
  try {
    console.log(`Coda ${checkVersions(path.resolve(import.meta.dir, ".."))}`)
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error))
    process.exitCode = 1
  }
}
