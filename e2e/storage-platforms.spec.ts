import { _electron, expect, Page, test } from "@playwright/test"
import { existsSync } from "fs"
import { readFile } from "fs/promises"
import http from "http"
import { AddressInfo } from "net"
import { join } from "path"

const fixture = join(__dirname, "fixtures/storage-check")
const contentTypes = { html: "text/html", js: "text/javascript" }

/** The same port for both starts, as storage belongs to an origin */
async function serveFixture() {
  const server = http.createServer(async (req, res) => {
    const name = req.url === "/" ? "index.html" : req.url!.slice(1)
    if (!/^\w+\.(html|js)$/.test(name)) return res.writeHead(404).end()
    res.writeHead(200, { "Content-Type": contentTypes[name.split(".")[1] as "html" | "js"] })
    res.end(await readFile(join(fixture, name)))
  })
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve))
  return { server, url: `http://localhost:${(server.address() as AddressInfo).port}/` }
}

async function readResults(page: Page): Promise<Record<string, string>> {
  await expect(page.locator("#status")).toHaveText("Written")
  const lines = await page.locator("#results li").allTextContents()
  return Object.fromEntries(lines.map(line => line.split(/: (.*)/)))
}

/** Prints the row for the table in T08 */
function expectSaved(platform: string, first: Record<string, string>, second: Record<string, string>) {
  // eslint-disable-next-line no-console
  console.log(
    `| ${platform} | ${second.Page} | ${second.Worker} | ${second["After restart"]} | \`${second["persist()"]}\` |`
  )
  expect(first).toMatchObject({ Page: "PASS", Worker: "PASS", "After restart": expect.stringMatching(/^First start/) })
  expect(second).toMatchObject({ Page: "PASS", Worker: "PASS", "After restart": "PASS" })
}

for (const name of ["chromium", "webkit"] as const) {
  test(`IndexedDB works and survives a restart in ${name}`, async ({ playwright }, testInfo) => {
    const browser = playwright[name]
    const channel = name === "chromium" ? "chrome" : undefined
    test.skip(!channel && !existsSync(browser.executablePath()), "Needs `npx playwright install webkit`")

    const { server, url } = await serveFixture()
    const start = async () => {
      const context = await browser.launchPersistentContext(testInfo.outputPath("profile"), { channel })
      const page = await context.newPage()
      await page.goto(url)
      const results = await readResults(page)
      await context.close()
      return results
    }
    try {
      expectSaved(name, await start(), await start())
    } finally {
      server.close()
      server.closeAllConnections()
    }
  })
}

test("IndexedDB works and survives a restart in Electron from file://", async ({}, testInfo) => {
  const installed = existsSync(join(__dirname, "../node_modules/electron/path.txt"))
  test.skip(!installed, "Needs `node node_modules/electron/install.js`")

  const start = async () => {
    const app = await _electron.launch({
      args: [join(fixture, "electron.cjs")],
      env: { ...process.env, STORAGE_CHECK_PROFILE: testInfo.outputPath("profile") } as Record<string, string>
    })
    const page = await app.firstWindow()
    expect(page.url()).toMatch(/^file:/)
    const results = await readResults(page)
    await app.close()
    return results
  }
  expectSaved("Electron", await start(), await start())
})
