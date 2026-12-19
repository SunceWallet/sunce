import assert from "node:assert/strict"
import { once } from "node:events"
import { createServer } from "node:http"
import test from "node:test"
import { Account, Asset, Keypair, Memo, Networks, Operation, Transaction, TransactionBuilder, xdr } from "@stellar/stellar-sdk"
import { TransactionStellarUri } from "@suncewallet/stellar-uri"
import { getWebAuthServiceSource, isStellarWebAuthTransaction } from "~Generic/lib/stellar-web-auth"
import { MultisigTransactionStatus } from "~Generic/lib/multisig-service"
import { getTransactionReplacements, prepareTransactionRequest } from "~TransactionRequest/lib/replacements"
import { submitSignature } from "~Workers/net-worker/multisig"

const serverKey = Keypair.random()
const walletKey = Keypair.random()
const clientDomain = Operation.manageData({
  source: Keypair.random().publicKey(),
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
      const prepared = await prepare(requestFor(original, "sourceAccount:X;X:Account", callback))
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
  const tx = challengeBuilder().build().toEnvelope().v1().tx()
  const legacy = new xdr.TransactionV0({
    sourceAccountEd25519: serverKey.rawPublicKey(), fee: tx.fee(), seqNum: tx.seqNum(),
    timeBounds: tx.cond().timeBounds(), memo: tx.memo(), operations: tx.operations(), ext: xdr.TransactionV0Ext.fromXDR(tx.ext().toXDR())
  })
  const original = new Transaction(xdr.TransactionEnvelope.envelopeTypeTxV0(
    new xdr.TransactionV0Envelope({ tx: legacy, signatures: [] })
  ), network)
  const uri = requestFor(original, "sourceAccount:X,operations[0].sourceAccount:X;X:Shared")
  const result = await prepare(uri)
  assert(result)
  assert.equal(result.toEnvelope().switch(), xdr.EnvelopeType.envelopeTypeTxV0())
  assert.equal(result.source, walletKey.publicKey())
  assert.equal(result.operations[0].source, walletKey.publicKey())
  assert.equal(result.sequence, "0")
  assert.equal(result.fee, "200")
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
