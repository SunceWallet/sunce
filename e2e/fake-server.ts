import { execFileSync } from "node:child_process"
import http2, { Http2ServerRequest, Http2ServerResponse } from "node:http2"
import { AddressInfo, Socket } from "node:net"

export type Request = Http2ServerRequest
export type Response = Http2ServerResponse

export const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Expose-Headers": "Date, Latest-Ledger"
}

/** Certificate and key in one PEM */
export function createCertificate() {
  const args = ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2", "-subj", "/CN=fake-server"]
  return execFileSync("openssl", [...args, "-keyout", "-", "-out", "-"], { stdio: ["ignore", "pipe", "ignore"] })
}

export async function readBody(req: Request) {
  const chunks: Buffer[] = []
  for await (const chunk of req) chunks.push(chunk as Buffer)
  return Buffer.concat(chunks).toString("utf8")
}

export function sendJSON(res: Response, status: number, body: any, headers: Record<string, string> = {}) {
  const type = status < 400 ? "application/hal+json; charset=utf-8" : "application/problem+json; charset=utf-8"
  res.writeHead(status, { "Content-Type": type, ...corsHeaders, ...headers })
  res.end(JSON.stringify(body))
}

export function startEventStream(res: Response, headers: Record<string, string> = {}) {
  res.writeHead(200, { "Content-Type": "text/event-stream", ...corsHeaders, ...headers })
  res.write('retry: 1000\nevent: open\ndata: "hello"\n\n')
}

/**
 * HTTPS server that can stop and come back on the same port.
 * HTTP/2 as the real servers use, since browsers allow only 6 connections per host with HTTP/1.1.
 */
export class FakeServer {
  /** Counts up, so that a new server never takes the port of one that is down. Starts anywhere, for parallel test runs */
  private static nextPort = Math.floor(Math.random() * 1000)

  port = 0
  private readonly sockets = new Set<Socket>()
  private server?: http2.Http2SecureServer

  constructor(private readonly pem: Buffer, private readonly handle: (req: Request, res: Response) => Promise<void>) {}

  async start(): Promise<void> {
    // Below the range systems use for outgoing connections, and another range for each worker, so nothing takes the port
    // while the server is down. The app would ask the servers of another test then
    const firstPort = 10_000 + (Number(process.env.TEST_PARALLEL_INDEX || 0) % 20) * 1000
    const port = this.port || firstPort + (FakeServer.nextPort++ % 1000)
    const server = http2.createSecureServer({ key: this.pem, cert: this.pem, allowHTTP1: true })
    this.server = server

    server.on("connection", (socket: Socket) => {
      this.sockets.add(socket)
      socket.on("close", () => this.sockets.delete(socket))
    })
    server.on("sessionError", () => undefined)
    server.on("request", (req, res) => {
      if (req.method === "OPTIONS") {
        res.writeHead(204, {
          ...corsHeaders,
          "Access-Control-Allow-Headers": req.headers["access-control-request-headers"] || "*",
          "Access-Control-Allow-Methods": "GET, POST"
        })
        res.end()
        return
      }
      this.handle(req, res).catch(error => {
        // A request this fake cannot handle must not look like an ordinary Horizon failure
        process.stderr.write(`Fake server failed on ${req.method} ${req.url}: ${error.stack}\n`)
        if (!res.headersSent) sendJSON(res, 501, { status: 501, title: String(error) })
      })
    })

    try {
      await new Promise<void>((resolve, reject) => {
        server.once("error", reject)
        server.listen(port, "127.0.0.1", resolve)
      })
      this.port = (server.address() as AddressInfo).port
    } catch (error) {
      if (this.port || (error as NodeJS.ErrnoException).code !== "EADDRINUSE") throw error
      return this.start()
    }
  }

  /** New connections are refused from here on */
  stop() {
    this.server?.close()
    this.server = undefined
    this.sockets.forEach(socket => socket.destroy())
  }

  get running() {
    return Boolean(this.server)
  }
}
