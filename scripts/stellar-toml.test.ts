// Run after a Vite production build. Both the renderer and the worker resolve external stellar.toml files.
import { readFileSync, readdirSync } from "node:fs"
import { createRequire } from "node:module"
import { join } from "node:path"
import { expect, test } from "vitest"
import packageJson from "../package.json"

const sdkRequire = createRequire(createRequire(import.meta.url).resolve("@stellar/stellar-sdk"))
const pinnedVersion = packageJson.overrides["@stellar/stellar-sdk"].toml

test("the SDK resolves the pinned toml version", () => {
  expect(sdkRequire("toml/package.json").version).toBe(pinnedVersion)
})

test.each(["stellar-sdk", "net-worker"])("the %s chunk ships the pinned toml parser", chunk => {
  const map = readdirSync("dist").find(name => name.startsWith(chunk + "-") && name.endsWith(".js.map"))
  expect(map, `Missing production source map for ${chunk}`).toBeDefined()

  const { sources, sourcesContent }: { sources: string[]; sourcesContent: string[] } = JSON.parse(
    readFileSync(join("dist", map!), "utf8")
  )
  // The SDK's prebuilt bundle embeds its own parser.
  expect(sources.filter(path => path.includes("@stellar/stellar-sdk/dist/"))).toEqual([])

  for (const file of ["toml/lib/parser.js", "toml/lib/compiler.js"]) {
    const expected = readFileSync(sdkRequire.resolve(file), "utf8")
    const copies = sourcesContent.filter((_, index) => sources[index].endsWith("/" + file))
    expect(copies.length, `${chunk} must ship ${file}`).toBeGreaterThan(0)
    expect(copies.every(copy => copy === expected), `${chunk} must ship ${file} from toml@${pinnedVersion}`).toBe(true)
  }
})
