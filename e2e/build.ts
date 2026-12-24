import { execSync } from "node:child_process"
import { readdirSync, statSync } from "node:fs"
import { join } from "node:path"

const root = join(__dirname, "..")
const sources = ["src", "shared", "i18n", "public", "index.html", "package-lock.json", "pwa-manifest.ts", "vite.config.ts"]

/** Includes folders, whose time changes when a file is removed */
function newestChange(path: string): number {
  const stats = statSync(path)
  return stats.isDirectory()
    ? Math.max(stats.mtimeMs, ...readdirSync(path).map(name => newestChange(join(path, name))))
    : stats.mtimeMs
}

/** Builds the web app unless `dist` is newer than its sources */
export default function build() {
  // Only web and desktop builds have a service worker, so this does not mistake a phone build for a web build
  const built = statSync(join(root, "dist/sw.js"), { throwIfNoEntry: false })

  if (!built || built.mtimeMs < Math.max(...sources.map(path => newestChange(join(root, path))))) {
    execSync("npm run build:web", { cwd: root, stdio: "inherit" })
  }
}
