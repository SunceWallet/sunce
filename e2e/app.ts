import { execFileSync } from "node:child_process"
import { mkdtemp, readFile, rm } from "node:fs/promises"
import http from "node:http"
import { AddressInfo } from "node:net"
import { tmpdir } from "node:os"
import { extname, join, normalize } from "node:path"
import { createStore } from "key-store"
import { BrowserContext, expect, Page, test as base } from "@playwright/test"
import { Keypair } from "@stellar/stellar-sdk"
import { FakeHorizonServers, horizonHosts } from "./fake-horizon"
import { HISTORY_AGE } from "./ledger"
import { createCertificate } from "./fake-server"
import { FakeServices, FakeServiceServer, serviceHosts } from "./fake-services"

export { expect }

const distPath = join(__dirname, "../dist")
/** The last web build before the offline-first data layer, as deployed to the branch gh-pages */
const oldBuildCommit = "d6c74bb004c4eac5239d3fcd3ded672768a09596"

/** Extracts the old build into an empty folder */
export function extractOldBuild(folder: string) {
  const git = (...args: string[]) => execFileSync("git", args, { cwd: join(__dirname, ".."), maxBuffer: 2 ** 28 })
  try {
    git("cat-file", "-e", `${oldBuildCommit}^{tree}`)
  } catch (error) {
    // CI has only the latest commit
    git("fetch", "--depth=1", "origin", oldBuildCommit)
  }
  execFileSync("tar", ["-x", "-C", folder], { input: git("archive", oldBuildCommit) })
}

export interface WalletAccount {
  /** Use random key pairs only */
  keypair: Keypair
  name?: string
  password?: string
  testnet?: boolean
  /** The shared account this key signs for */
  cosignerOf?: string
}

interface StartOptions {
  /** Accounts in the wallet, with the IDs "1", "2" and so on. They are not on the ledger until added there */
  accounts?: WalletAccount[]
  settings?: Partial<Platform.SettingsData>
  /** The folder of another build of the app */
  build?: string
  /** Connects to the real Horizon servers instead of the fake ones, and to nothing else. Nothing can be submitted */
  realHorizon?: boolean
  /** Restart with the storage of the previous start, which then already has its accounts and settings */
  keepStorage?: boolean
}

interface TestFixtures {
  horizon: FakeHorizonServers
  services: FakeServices
  /** Starts the browser and opens the app. Another call closes the previous one first */
  startApp: (options?: StartOptions) => Promise<Page>
}

export const defaultSettings: Platform.SettingsData = {
  agreedToTermsAt: "2026-01-01T00:00:00.000Z",
  biometricLock: false,
  hideMemos: false,
  multisignature: true,
  onlyCustomMainnetHorizon: false,
  useCustomMainnetHorizon: false,
  testnet: true,
  trustedServices: [],
  showDust: false,
  showClaimableBalanceTxs: false,
  accountAssetSettings: {},
  accountReceivePaymentSettings: {},
  showAllBalancesOnAccountCards: false
}

export async function createKeys(accounts: WalletAccount[]) {
  let keys = {}
  // One iteration is enough for keys that protect nothing, and does not slow the tests down
  const store = createStore<PrivateKeyData, PublicKeyData>(data => void (keys = data), {}, { iterations: 1 })

  for (const [index, account] of accounts.entries()) {
    await store.saveKey(
      String(index + 1),
      account.password || "",
      { privateKey: account.keypair.secret() },
      {
        cosignerOf: account.cosignerOf,
        name: account.name || `Account ${index + 1}`,
        password: Boolean(account.password),
        publicKey: account.keypair.publicKey(),
        testnet: Boolean(account.testnet)
      }
    )
  }
  return keys
}

/** Arguments for Chromium that lead to the fake servers */
export function fakeNetworkArgs(horizon: FakeHorizonServers, services: FakeServices) {
  const hostRules = [
    ...Object.keys(horizonHosts).map(host => `MAP ${host}:443 127.0.0.1:${horizon.portOf(host)}`),
    ...serviceHosts.map(host => `MAP ${host}:443 127.0.0.1:${(services as FakeServiceServer).port}`),
    // Nothing else can be reached, so no test depends on the internet or leaks into it
    "MAP * ~NOTFOUND",
    "EXCLUDE localhost",
    "EXCLUDE 127.0.0.1"
  ]
  return [`--host-resolver-rules=${hostRules.join(",")}`, "--ignore-certificate-errors"]
}

const contentTypes: Record<string, string> = {
  ".css": "text/css",
  ".html": "text/html",
  ".js": "text/javascript",
  ".json": "application/json",
  ".svg": "image/svg+xml",
  ".webmanifest": "application/manifest+json"
}

export const test = base.extend<TestFixtures, { pem: Buffer; app: { url: string; folder: string } }>({
  pem: [async ({}, use) => use(createCertificate()), { scope: "worker" }],

  app: [
    async ({}, use) => {
      const app = { url: "", folder: distPath }
      const server = http.createServer(async (req, res) => {
        const path = normalize(new URL(req.url!, "http://localhost").pathname)
        try {
          const content = await readFile(join(app.folder, path === "/" ? "index.html" : path))
          res.writeHead(200, { "Content-Type": contentTypes[extname(path) || ".html"] || "application/octet-stream" })
          res.end(content)
        } catch (error) {
          res.writeHead(404).end()
        }
      })
      await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve))
      app.url = `http://localhost:${(server.address() as AddressInfo).port}/`
      await use(app)
      server.close()
      server.closeAllConnections()
    },
    { scope: "worker" }
  ],

  horizon: async ({ pem }, use, testInfo) => {
    const horizon = new FakeHorizonServers(pem)
    await horizon.start()
    await use(horizon)
    horizon.stop()

    if (testInfo.status !== testInfo.expectedStatus) {
      const start = horizon.requests[0]?.at
      const lines = horizon.requests.slice(-100).map(({ at, method, path, server }) =>
        [at - start, server, method, path].join(" ")
      )
      process.stdout.write(`Last requests of "${testInfo.title}", in ms:\n${lines.join("\n")}\n`)
    }
  },

  services: async ({ horizon, pem }, use) => {
    const services = new FakeServiceServer(pem, horizon)
    await services.start()
    await use(services)
    services.stop()
  },

  startApp: async ({ app, horizon, playwright, services }, use) => {
    let context: BrowserContext | undefined
    let profile: string | undefined
    let hasStarted = false

    const close = async (keepStorage = false) => {
      await context?.close()
      context = undefined
      if (profile && !keepStorage) {
        await rm(profile, { recursive: true, force: true, maxRetries: 5 })
        profile = undefined
      }
    }

    await use(async (options = {}) => {
      const { accounts = [], settings = {}, keepStorage = false, build = distPath, realHorizon = false } = options
      await close(keepStorage)
      const isRestart = Boolean(profile)
      if (!hasStarted) {
        // What was added before the first start is history by now
        horizon.advanceTime(HISTORY_AGE)
        hasStarted = true
      }
      profile = profile || (await mkdtemp(join(tmpdir(), "sunce-e2e-")))

      app.folder = build
      const realHosts = ["MAP * ~NOTFOUND", ...Object.keys(horizonHosts).map(host => `EXCLUDE ${host}`)]
      const realArgs = [`--host-resolver-rules=${[...realHosts, "EXCLUDE localhost"].join(",")}`]
      context = await playwright.chromium.launchPersistentContext(profile, {
        channel: "chrome",
        locale: "en-US",
        args: realHorizon ? realArgs : fakeNetworkArgs(horizon, services)
      })
      const page = context.pages()[0]
      if (realHorizon) {
        await context.route(/\/transactions(_async)?$/, route =>
          route.request().method() === "GET" ? route.continue() : route.abort()
        )
      }

      if (!isRestart) {
        const keys = JSON.stringify(await createKeys(accounts))
        const allSettings = JSON.stringify({ ...defaultSettings, ...settings })
        await page.addInitScript(
          ([initialKeys, initialSettings]) => {
            // The script runs again on every reload, and must not undo what the app has stored since
            if (localStorage.getItem("sunce:keys")) return
            localStorage.setItem("sunce:keys", initialKeys)
            localStorage.setItem("sunce:settings", initialSettings)
          },
          [keys, allSettings]
        )
      }
      await page.goto(app.url)
      return page
    })
    await close()
  }
})

/** Reloads the app. Returns a function to get the texts of the notifications since then */
export async function recordNotifications(page: Page) {
  await page.addInitScript(() => {
    const shown: string[] = []
    class NotificationRecorder extends EventTarget {
      static permission = "granted"
      static requestPermission = async () => "granted"
      constructor(title: string, options: { body: string }) {
        super()
        shown.push(options.body)
      }
    }
    Object.assign(window, { Notification: NotificationRecorder, shownNotifications: shown })
  })
  await page.reload()
  // Ledgers have times in whole seconds, so one that closes in this second seems older than the start of the app
  await page.waitForTimeout(1000)
  return () => page.evaluate(() => (window as any).shownNotifications as string[])
}

/** What the app has saved of its accounts. Empty as long as there is no database */
export function snapshots(page: Page): Promise<{ type: string; accountID: string; ledger: number; value: any }[]> {
  return page.evaluate(async () => {
    // Opening it would create an empty one that the app cannot use
    if (!(await indexedDB.databases()).some(({ name }) => name === "sunce-cache")) return []
    const open = indexedDB.open("sunce-cache")
    await new Promise(resolve => (open.onsuccess = resolve))
    const request = open.result
      .transaction("snapshots")
      .objectStore("snapshots")
      .getAll()
    await new Promise(resolve => (request.onsuccess = resolve))
    open.result.close()
    return request.result
  })
}

/** When a dialog closes, nothing has the focus for up to 50 ms, and the key would be lost */
export async function pressEscape(page: Page) {
  await expect(page.locator('body > [role="presentation"] :focus')).toHaveCount(1)
  await page.keyboard.press("Escape")
}

/** The payments in the history of the open account */
export const historyRows = (page: Page) => page.getByRole("button", { name: /^From .* XLM$/ })

/** Scrolls down until the history has that many payments */
export async function scrollHistory(page: Page, count: number, { timeout = 30_000 } = {}) {
  await expect(async () => {
    const before = await historyRows(page).count()
    // A page can arrive in parts, and the button goes away with the last one
    if (before < count) {
      // Only coming into view loads more, so it has to be out of view first
      await historyRows(page).first().scrollIntoViewIfNeeded({ timeout: 500 })
      await page.getByRole("button", { name: "Load more" }).scrollIntoViewIfNeeded({ timeout: 500 })
      await expect(historyRows(page)).not.toHaveCount(before, { timeout: 2000 })
    }
    expect(await historyRows(page).count()).toBe(count)
  }).toPass({ intervals: [100], timeout })
}
