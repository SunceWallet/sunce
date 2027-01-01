import { Networks, Transaction } from "@stellar/stellar-sdk"
import { corsHeaders, FakeServer, readBody, Request, Response, sendJSON, startEventStream } from "./fake-server"
import { FakeHorizonServers } from "./fake-horizon"

const multisigHost = "v1.multisig.sunce.app"
const directoryHost = "api.stellar.expert"
const tickerHost = "ticker.kamni.io"
const federationHost = "example.org"
export const serviceHosts = [
  multisigHost,
  directoryHost,
  tickerHost,
  federationHost,
  "stellarguard.me",
  "test.stellarguard.me"
]

export interface FakeServices {
  /** Everything posted to the multisig service and StellarGuard */
  received: { host: string; path: string; body: any }[]
  /** Makes requests to the directory of known accounts fail */
  directoryDown: boolean
  /** The account of alice*example.org. All other names there are unknown */
  aliceID?: string
}

export class FakeServiceServer implements FakeServices {
  readonly received: FakeServices["received"] = []
  directoryDown = false
  aliceID?: string
  private readonly server: FakeServer
  private readonly signatureRequests: any[] = []
  private readonly streams = new Set<Response>()

  constructor(pem: Buffer, private readonly horizon: FakeHorizonServers) {
    this.server = new FakeServer(pem, (req, res) => this.handle(req, res))
  }

  start() {
    return this.server.start()
  }

  stop() {
    this.server.stop()
  }

  get port() {
    return this.server.port
  }

  private async handle(req: Request, res: Response) {
    const { hostname: host, pathname: path, searchParams: query } = new URL(req.url, `https://${req.authority || req.headers.host}`)

    if (req.method === "POST") {
      const body = JSON.parse(await readBody(req))
      this.received.push({ host, path, body })

      if (host !== multisigHost) return sendJSON(res, 200, {})
      if (path === "/transactions") return sendJSON(res, 201, this.addSignatureRequest(body))
    } else if (host === tickerHost) {
      return sendJSON(res, 200, { assets: [] })
    } else if (host === directoryHost && path.endsWith("/directory")) {
      if (this.directoryDown) {
        res.stream.destroy()
        return
      }
      return sendJSON(res, 200, { _embedded: { records: [] } })
    } else if (host === multisigHost && path === "/.well-known/stellar.toml") {
      res.writeHead(200, { "Content-Type": "text/plain", ...corsHeaders })
      res.end(`MULTISIG_ENDPOINT="https://${multisigHost}"\n`)
      return
    } else if (host === federationHost && path === "/.well-known/stellar.toml") {
      res.writeHead(200, { "Content-Type": "text/plain", ...corsHeaders })
      res.end(`FEDERATION_SERVER="https://${federationHost}/federation"\n`)
      return
    } else if (host === federationHost && path === "/federation") {
      const address = query.get("q")
      return address === `alice*${federationHost}` && this.aliceID
        ? sendJSON(res, 200, { stellar_address: address, account_id: this.aliceID })
        : sendJSON(res, 404, { detail: "not found" })
    } else if (host === multisigHost && /^\/accounts\/[^/]+\/transactions$/.test(path)) {
      if (String(req.headers.accept).includes("text/event-stream")) {
        startEventStream(res)
        this.streams.add(res)
        res.on("close", () => this.streams.delete(res))
        return
      }
      const accountIDs = path.split("/")[2].split(",")
      const isInvolved = (request: any) => request.signers.some((signer: string) => accountIDs.includes(signer))
      return sendJSON(res, 200, this.signatureRequests.filter(isInvolved))
    }

    // shortcut: collecting signatures and submitting is missing. Add it once a test co-signs a request
    throw Error(`The fake service ${host} has no ${req.method} ${path}`)
  }

  private addSignatureRequest(body: { pubkey: string; req: string; signature: string }) {
    const parameters = new URLSearchParams(body.req.replace(/^web\+stellar:tx\?/, ""))
    const testnet = parameters.get("network_passphrase") === Networks.TESTNET
    const network = testnet ? this.horizon.testnet : this.horizon.mainnet
    const transaction = new Transaction(parameters.get("xdr")!, network.passphrase)
    const hash = transaction.hash().toString("hex")
    const now = new Date().toISOString()

    parameters.set("callback", `url:https://${multisigHost}/transactions/${hash}/signatures`)
    const request = {
      hash,
      req: `web+stellar:tx?${parameters}`,
      status: "pending",
      cursor: String(this.signatureRequests.length + 1),
      created_at: now,
      updated_at: now,
      signed_by: [body.pubkey],
      signers: network.latest.accounts.get(transaction.source)?.signers.map(signer => signer.key) || []
    }
    this.signatureRequests.push(request)
    this.streams.forEach(stream => stream.write(`event: transaction:added\ndata: ${JSON.stringify(request)}\n\n`))
    return request
  }
}
