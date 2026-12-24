import { mkdtemp, readFile, rm } from "node:fs/promises"
import http from "node:http"
import { AddressInfo } from "node:net"
import { tmpdir } from "node:os"
import { extname, join, normalize } from "node:path"
import { createStore } from "key-store"
import { BrowserContext, Page, test as base } from "@playwright/test"
import { Keypair } from "@stellar/stellar-sdk"
import { FakeHorizonServers, horizonHosts } from "./fake-horizon"
import { createCertificate } from "./fake-server"
import { FakeServices, FakeServiceServer, serviceHosts } from "./fake-services"

export { expect } from "@playwright/test"

const distPath = join(__dirname, "../dist")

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
  /** Restart with the storage of the previous start, which then already has its accounts and settings */
  keepStorage?: boolean
}

interface TestFixtures {
  horizon: FakeHorizonServers
  services: FakeServices
  /** Starts the browser and opens the app. Another call closes the previous one first */
  startApp: (options?: StartOptions) => Promise<Page>
}

const defaultSettings: Platform.SettingsData = {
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

async function createKeys(accounts: WalletAccount[]) {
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

const contentTypes: Record<string, string> = {
  ".css": "text/css",
  ".html": "text/html",
  ".js": "text/javascript",
  ".json": "application/json",
  ".svg": "image/svg+xml",
  ".webmanifest": "application/manifest+json"
}

export const test = base.extend<TestFixtures, { pem: Buffer; appURL: string }>({
  pem: [async ({}, use) => use(createCertificate()), { scope: "worker" }],

  appURL: [
    async ({}, use) => {
      const server = http.createServer(async (req, res) => {
        const path = normalize(new URL(req.url!, "http://localhost").pathname)
        try {
          const content = await readFile(join(distPath, path === "/" ? "index.html" : path))
          res.writeHead(200, { "Content-Type": contentTypes[extname(path) || ".html"] || "application/octet-stream" })
          res.end(content)
        } catch (error) {
          res.writeHead(404).end()
        }
      })
      await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve))
      await use(`http://localhost:${(server.address() as AddressInfo).port}/`)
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

  startApp: async ({ appURL, horizon, playwright, services }, use) => {
    let context: BrowserContext | undefined
    let profile: string | undefined

    const close = async (keepStorage = false) => {
      await context?.close()
      context = undefined
      if (profile && !keepStorage) {
        await rm(profile, { recursive: true, force: true, maxRetries: 5 })
        profile = undefined
      }
    }

    await use(async ({ accounts = [], settings = {}, keepStorage = false } = {}) => {
      await close(keepStorage)
      const isRestart = Boolean(profile)
      profile = profile || (await mkdtemp(join(tmpdir(), "sunce-e2e-")))

      const hostRules = [
        ...Object.keys(horizonHosts).map(host => `MAP ${host}:443 127.0.0.1:${horizon.portOf(host)}`),
        ...serviceHosts.map(host => `MAP ${host}:443 127.0.0.1:${(services as FakeServiceServer).port}`),
        // Nothing else can be reached, so no test depends on the internet or leaks into it
        "MAP * ~NOTFOUND",
        "EXCLUDE localhost",
        "EXCLUDE 127.0.0.1"
      ]
      context = await playwright.chromium.launchPersistentContext(profile, {
        channel: "chrome",
        locale: "en-US",
        args: [`--host-resolver-rules=${hostRules.join(",")}`, "--ignore-certificate-errors"]
      })
      const page = context.pages()[0]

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
      await page.goto(appURL)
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
