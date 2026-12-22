import assert from "node:assert/strict"
import { once } from "node:events"
import { createServer } from "node:http"
import test from "node:test"
import { Account, Asset, Keypair, Memo, Networks, Operation, StellarToml, Transaction, TransactionBuilder, xdr } from "@stellar/stellar-sdk"
import { TransactionStellarUri } from "@suncewallet/stellar-uri"
import { bindWebAuth, getWebAuthServiceSource, isStellarWebAuthTransaction, matchesWebAuth, reviewWebAuth } from "~Generic/lib/stellar-web-auth"
import { MultisigTransactionStatus } from "~Generic/lib/multisig-service"
import { getTransactionReplacements, prepareTransactionRequest, prepareWebAuthRequest } from "~TransactionRequest/lib/replacements"
import { submitSignature } from "~Workers/net-worker/multisig"

const serverKey = Keypair.random()
const walletKey = Keypair.random()
const clientKey = Keypair.random()
const clientDomain = Operation.manageData({
  source: clientKey.publicKey(),
  name: "client_domain",
  value: "wallet.example.org"
})
const network = Networks.TESTNET
const unexpectedLookup = async () => assert.fail("Unexpected Horizon sequence lookup")

function authBuilder() {
  return new TransactionBuilder(new Account(serverKey.publicKey(), "-1"), {
    fee: "100",
    memo: Memo.id("42"),
    networkPassphrase: network
  })
    .setTimebounds(100, 200)
    .addOperation(Operation.manageData({ name: "example.org auth", value: "nonce" }))
}

function challengeBuilder() {
  return authBuilder().addOperation(webAuthDomain())
}

function webAuthDomain() {
  return Operation.manageData({
    source: serverKey.publicKey(),
    name: "web_auth_domain",
    value: "example.org"
  })
}

function requestFor(transaction: Transaction, replace: string, callback?: string) {
  const url = new URL(TransactionStellarUri.forTransaction(transaction).toString())
  url.searchParams.set("replace", replace)
  if (callback) url.searchParams.set("callback", `url:${callback}`)
  return new TransactionStellarUri(url)
}

function prepare(uri: TransactionStellarUri, getSequence = unexpectedLookup as (source: string) => Promise<string>) {
  const transaction = uri.getTransaction()
  return prepareTransactionRequest(
    transaction, getTransactionReplacements(uri, transaction), walletKey.publicKey(), getSequence
  )
}

test("posts a sequence-zero challenge with only its operation source and signature changed", async t => {
  const received: { method?: string; url?: string; contentType?: string; xdr?: string | null } = {}
  const callback = createServer(async (request, response) => {
    received.method = request.method
    received.url = request.url
    received.contentType = request.headers["content-type"]
    const chunks: Buffer[] = []
    for await (const chunk of request) chunks.push(chunk)
    received.xdr = new URLSearchParams(Buffer.concat(chunks).toString()).get("xdr")
    response.setHeader("content-type", "application/json")
    response.end(JSON.stringify({ status: "ready" }))
  })
  callback.listen(0, "127.0.0.1")
  await once(callback, "listening")
  t.after(() => callback.close())
  const address = callback.address()
  assert(address && typeof address !== "string")

  const original = challengeBuilder().addOperation(clientDomain).setLedgerbounds(10, 20).build()
  const uri = requestFor(original, "operations[0].sourceAccount:X;X:Account", `http://127.0.0.1:${address.port}/callback?session=1`)
  const originalUri = uri.toString()
  const prepared = await prepare(uri)
  assert(prepared)
  assert(isStellarWebAuthTransaction(prepared))
  prepared.sign(walletKey)
  const result = await submitSignature({
    created_at: "", cursor: "", hash: original.toXDR(), req: originalUri, status: MultisigTransactionStatus.pending,
    signed_by: [], signers: [], updated_at: "", external: true
  }, prepared.toXDR())

  assert.equal(result.submittedToStellarNetwork, false)
  assert.equal(received.method, "POST")
  assert.equal(received.url, "/callback?session=1")
  assert.equal(received.contentType, "application/x-www-form-urlencoded")
  assert(received.xdr)
  const posted = new Transaction(received.xdr, network)
  assert.equal(posted.fee, "300")
  assert.equal(posted.sequence, "0")
  assert.equal(posted.operations[0].source, walletKey.publicKey())
  assert.equal(posted.signatures.length, 1)
  assert(walletKey.verify(posted.hash(), posted.signatures[0].signature()))
  const envelope = posted.toEnvelope()
  envelope.v1().tx().operations()[0].sourceAccount(null as unknown as xdr.MuxedAccount)
  envelope.v1().signatures([])
  assert.deepEqual(envelope.toXDR(), original.toEnvelope().toXDR())
  assert.equal(uri.toString(), originalUri)
})

test("recognizes client_domain in either order and preserves challenge sequence", async () => {
  for (const original of [
    challengeBuilder().addOperation(clientDomain).build(),
    authBuilder().addOperation(clientDomain).addOperation(webAuthDomain()).build()
  ]) {
    assert(isStellarWebAuthTransaction(original))
    for (const callback of ["https://example.org", undefined]) {
      const prepared = await prepare(requestFor(original, "operations[0].sourceAccount:X;X:Account", callback))
      assert(prepared)
      assert.equal(prepared.sequence, "0")
      assert(isStellarWebAuthTransaction(prepared))
      assert.equal(getWebAuthServiceSource(prepared), serverKey.publicKey())
    }
  }
})

test("accepts legacy auth and extra manageData but requires a valid domain for multiple operations", () => {
  const extra = Operation.manageData({ source: serverKey.publicKey(), name: "extra", value: "value" })
  assert(isStellarWebAuthTransaction(authBuilder().build()))
  assert(isStellarWebAuthTransaction(challengeBuilder().addOperation(extra).build()))
  assert.equal(isStellarWebAuthTransaction(authBuilder().addOperation(extra).build()), false)
  const missingSource = Operation.manageData({ name: "web_auth_domain", value: "example.org" })
  assert.equal(isStellarWebAuthTransaction(authBuilder().addOperation(missingSource).build()), false)
})

test("rejects explicit sequence replacements on challenges without a lookup", async () => {
  const uri = requestFor(challengeBuilder().build(), "seqNum:N;N:Sequence", "https://example.org")
  assert.equal(await prepare(uri), null)
})

test("fills shared source fields on a V0 envelope", async () => {
  const tx = new TransactionBuilder(new Account(serverKey.publicKey(), "10"), { fee: "100", networkPassphrase: network })
    .setTimebounds(100, 200)
    .addOperation(Operation.payment({ destination: walletKey.publicKey(), asset: Asset.native(), amount: "1" }))
    .build().toEnvelope().v1().tx()
  const legacy = new xdr.TransactionV0({
    sourceAccountEd25519: serverKey.rawPublicKey(), fee: tx.fee(), seqNum: tx.seqNum(),
    timeBounds: tx.cond().timeBounds(), memo: tx.memo(), operations: tx.operations(), ext: xdr.TransactionV0Ext.fromXDR(tx.ext().toXDR())
  })
  const original = new Transaction(xdr.TransactionEnvelope.envelopeTypeTxV0(
    new xdr.TransactionV0Envelope({ tx: legacy, signatures: [] })
  ), network)
  const uri = requestFor(original, "sourceAccount:X,operations[0].sourceAccount:X;X:Shared")
  const result = await prepare(uri, async () => "123")
  assert(result)
  assert.equal(result.toEnvelope().switch(), xdr.EnvelopeType.envelopeTypeTxV0())
  assert.equal(result.source, walletKey.publicKey())
  assert.equal(result.operations[0].source, walletKey.publicKey())
  assert.equal(result.sequence, "123")
  assert.equal(result.fee, "100")
})

test("rejects unsupported, out-of-range, mixed and malformed replacements", async () => {
  const original = challengeBuilder().build()
  for (const replacement of [
    "fee:X;X:Fee",
    "operations[2].sourceAccount:X;X:Missing",
    "sourceAccount:X,seqNum:X;X:Mixed",
    "sourceAccount:X;Y:Unbalanced"
  ]) {
    await assert.rejects(async () => prepare(requestFor(original, replacement)))
  }
})

test("resolves explicit and ordinary auto sequences against the final source", async () => {
  const original = challengeBuilder().addOperation(Operation.payment({
    amount: "1", asset: Asset.native(), destination: walletKey.publicKey()
  })).build()
  assert.equal(isStellarWebAuthTransaction(original), false)
  for (const [replace, callback] of [
    ["sourceAccount:X,seqNum:N;X:Account,N:Sequence", "https://example.org"],
    ["sourceAccount:X;X:Account", "https://example.org"],
    ["sourceAccount:X;X:Account", undefined]
  ] as const) {
    const result = await prepare(requestFor(original, replace, callback), async source => {
      assert.equal(source, walletKey.publicKey())
      return "1234567890123456789"
    })
    assert.equal(result?.sequence, "1234567890123456789")
  }
})

test("preserves signatures on unchanged requests and refuses changes to signed bodies", async () => {
  const original = challengeBuilder().build()
  original.sign(serverKey)
  const unchanged = await prepare(TransactionStellarUri.forTransaction(original))
  assert.equal(unchanged?.toXDR(), original.toXDR())
  assert.equal(await prepare(requestFor(original, "operations[0].sourceAccount:X;X:Account")), null)
})

const uriKey = Keypair.random()
const account = { accountID: walletKey.publicKey(), publicKey: walletKey.publicKey(), testnet: true }
const service = {
  SIGNING_KEY: serverKey.publicKey(),
  URI_REQUEST_SIGNING_KEY: uriKey.publicKey(),
  WEB_AUTH_ENDPOINT: "https://example.org/auth"
}
const resolveToml = async (domain: string) => {
  if (domain === "example.org") return service
  if (domain === "wallet.example.org") return { SIGNING_KEY: clientKey.publicKey() }
  return undefined
}
const fillClient = "operations[0].sourceAccount:X;X:Account"

function loginBuilder({
  template = false, nonce = Buffer.alloc(48, 42).toString("base64"), sequence = "-1",
  expires = Math.floor(Date.now() / 1000) + 300, domain = "example.org", starts = 1
} = {}) {
  return new TransactionBuilder(new Account(serverKey.publicKey(), sequence), { fee: "100", networkPassphrase: network })
    .setTimebounds(starts, expires)
    .addOperation(Operation.manageData({
      source: template ? undefined : account.accountID,
      name: domain + " auth",
      value: nonce
    }))
}

function loginUri(builder: TransactionBuilder, replacement?: string, signer: Keypair | null = serverKey) {
  const transaction = builder.build()
  if (signer) transaction.sign(signer)
  const uri = replacement ? requestFor(transaction, replacement) : TransactionStellarUri.forTransaction(transaction)
  uri.originDomain = "example.org"
  uri.callback = "https://example.org/callback?session=1"
  uri.addSignature(uriKey)
  return uri
}

test("verifies both server-signed challenges and signed URI templates with separate keys", async t => {
  t.mock.method(StellarToml.Resolver, "resolve", resolveToml)
  for (const template of [false, true]) {
    const builder = loginBuilder({ template }).addOperation(clientDomain).addOperation(webAuthDomain())
    const uri = template ? loginUri(builder, fillClient, null) : loginUri(builder)
    const verified = await uri.verifySignatureDetails()
    assert.equal(verified.status, "verified")
    const result = await prepareWebAuthRequest(uri, verified.signingKey, account, resolveToml)
    assert(result)
    const { transaction, webAuth } = result
    assert.equal(webAuth.mode, template ? "template" : "challenge")
    assert.equal(transaction.operations[0].source, walletKey.publicKey())
    assert.equal(transaction.sequence, "0")
    assert.equal(transaction.signatures.length, template ? 0 : 1)
    transaction.sign(walletKey)
    assert(matchesWebAuth(webAuth, transaction, account))
    assert(!matchesWebAuth(webAuth, transaction, { ...account, publicKey: serverKey.publicKey() }))
    assert(!matchesWebAuth(webAuth, transaction, { ...account, testnet: false }))
    assert(!matchesWebAuth(webAuth, challengeBuilder().build(), account))
    assert(!matchesWebAuth({ ...webAuth }, transaction, account))
    const clock = t.mock.method(Date, "now", () => Number(transaction.timeBounds?.maxTime) * 1000)
    assert(!matchesWebAuth(webAuth, transaction, account))
    clock.mock.restore()
  }
})

test("blocks unverified URIs, wrong accounts, wrong networks, missing discovery and mismatched keys", async t => {
  t.mock.method(StellarToml.Resolver, "resolve", resolveToml)
  const uri = loginUri(loginBuilder().addOperation(webAuthDomain()))
  const key = uriKey.publicKey()
  assert.equal(await prepareWebAuthRequest(uri, undefined, account, resolveToml), null)
  assert.equal(await prepareWebAuthRequest(uri, serverKey.publicKey(), account, resolveToml), null)
  for (const other of [{ ...account, accountID: key }, { ...account, testnet: false }]) {
    assert.equal(await prepareWebAuthRequest(uri, key, other, resolveToml), null)
  }
  for (const toml of [undefined, { ...service, SIGNING_KEY: key }, { ...service, WEB_AUTH_ENDPOINT: "https://other.org" }]) {
    assert.equal(await prepareWebAuthRequest(uri, key, account, async () => toml), null)
  }
  uri.callback = "https://other.org"
  assert.equal((await uri.verifySignatureDetails()).status, "invalid")
  uri.callback = "http://example.org"
  uri.addSignature(uriKey)
  assert.equal(await prepareWebAuthRequest(uri, key, account, resolveToml), null)
})

test("rejects malformed or expired challenges in both modes", async () => {
  const now = Math.floor(Date.now() / 1000)
  for (const template of [false, true]) {
    for (const options of [
      { nonce: "short" }, { nonce: "!".repeat(64) }, { sequence: "0" }, { expires: now - 1 },
      { starts: now + 60 }, { domain: "other.org" }
    ]) {
      const builder = loginBuilder({ ...options, template }).addOperation(webAuthDomain())
      const uri = template ? loginUri(builder, fillClient, null) : loginUri(builder)
      assert.equal(await prepareWebAuthRequest(uri, uriKey.publicKey(), account, resolveToml), null)
    }
  }
})

test("rejects invalid signatures, duplicate domains, wrong sources and unsupported substitutions", async () => {
  const challenge = () => loginBuilder().addOperation(webAuthDomain())
  const badClient = Operation.manageData({ name: "client_domain", value: "wallet.example.org", source: account.accountID })
  const extra = Operation.manageData({ name: "extra", source: account.accountID, value: "data" })
  for (const uri of [
    loginUri(challenge(), undefined, walletKey),
    loginUri(challenge(), undefined, null),
    loginUri(challenge(), fillClient),
    loginUri(challenge().addOperation(webAuthDomain())),
    loginUri(challenge().addOperation(clientDomain).addOperation(clientDomain)),
    loginUri(challenge().addOperation(badClient)),
    loginUri(challenge().addOperation(extra)),
    loginUri(loginBuilder()),
    loginUri(challenge(), "seqNum:N;N:Sequence", null),
    loginUri(challenge(), "sourceAccount:X;X:Account", null),
    loginUri(challenge(), "operations[1].sourceAccount:X;X:Account", null)
  ]) {
    assert.equal(await prepareWebAuthRequest(uri, uriKey.publicKey(), account, resolveToml), null)
  }
})

test("uses the verified callback without redirects for a signed template", async t => {
  const uri = loginUri(loginBuilder({ template: true }).addOperation(webAuthDomain()), fillClient, null)
  const prepared = await prepareWebAuthRequest(uri, uriKey.publicKey(), account, resolveToml)
  assert(prepared)
  prepared.transaction.sign(walletKey)
  const signedXdr = prepared.transaction.toXDR()
  const post = t.mock.method(globalThis, "fetch", async (url: string, options: RequestInit) => {
    assert.equal(url, uri.callback)
    assert.equal(options.redirect, "error")
    assert.equal(options.method, "POST")
    assert.equal(new URLSearchParams(String(options.body)).get("xdr"), signedXdr)
    return new Response(JSON.stringify({ status: "ready" }), { headers: { "Content-Type": "application/json" } })
  })
  const result = await submitSignature({
    created_at: "", cursor: "", hash: uri.xdr, req: "web+stellar:tx?callback=url:https://other.org", status: MultisigTransactionStatus.pending,
    signed_by: [], signers: [], updated_at: "", external: true
  }, signedXdr, prepared.webAuth.callback)
  assert.equal(post.mock.callCount(), 1)
  assert.equal(result.submittedToStellarNetwork, false)
})

test("only a locally bound request can display or sign a challenge", async () => {
  const uri = loginUri(loginBuilder().addOperation(webAuthDomain()))
  const prepared = await prepareWebAuthRequest(uri, uriKey.publicKey(), account, resolveToml)
  assert(prepared)
  const { transaction, webAuth } = prepared
  const blocked = { allowed: false }
  for (const external of [undefined, false, true]) {
    const remote = { external, webAuth: { ...webAuth, domain: "trusted.example" } }
    assert.deepEqual(reviewWebAuth(remote, transaction, account), blocked)
    assert.throws(() => bindWebAuth(remote, remote.webAuth))
  }
  assert.deepEqual(reviewWebAuth(null, transaction, account), blocked)
  const request = { external: true }
  bindWebAuth(request, webAuth)
  assert.deepEqual(reviewWebAuth(request, transaction, account), { allowed: true, webAuth })
  assert.deepEqual(reviewWebAuth({ ...request }, transaction, account), blocked)
  assert.deepEqual(reviewWebAuth(request, transaction, { ...account, testnet: false }), blocked)
  assert.deepEqual(reviewWebAuth(request, challengeBuilder().build(), account), blocked)
  transaction.sign(walletKey)
  assert.deepEqual(reviewWebAuth(request, transaction, account), { allowed: true, webAuth })
  const ordinary = loginBuilder({ sequence: "42" }).build()
  assert.deepEqual(reviewWebAuth(null, ordinary, account), { allowed: true })
  assert.deepEqual(reviewWebAuth({ external: false }, ordinary, account), blocked)
})

test("even a correctly signed login URI must use the WEB_AUTH_ENDPOINT origin", async t => {
  t.mock.method(StellarToml.Resolver, "resolve", resolveToml)
  for (const template of [false, true]) {
    const uri = loginUri(loginBuilder({ template }).addOperation(webAuthDomain()),
      template ? fillClient : undefined, template ? null : serverKey)
    for (const callback of [
      "https://other.org/callback",
      "https://example.org.other.org/callback",
      "https://example.org:8443/callback",
      "https://user@example.org/callback"
    ]) {
      uri.callback = callback
      uri.addSignature(uriKey)
      assert.equal((await uri.verifySignatureDetails()).status, "verified")
      assert.equal(await prepareWebAuthRequest(uri, uriKey.publicKey(), account, resolveToml), null)
    }
    uri.callback = "https://example.org:443/callback?session=2"
    uri.addSignature(uriKey)
    const result = await prepareWebAuthRequest(uri, uriKey.publicKey(), account, resolveToml)
    assert.equal(result?.webAuth.callback, "https://example.org/callback?session=2")
  }
})
