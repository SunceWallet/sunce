import { MuxedAccount, Networks, StrKey, Transaction, WebAuth } from "@stellar/stellar-sdk"

export function getWebAuthServiceSource(transaction: Transaction) {
  if (transaction.operations.length === 1) return transaction.source

  return transaction.operations.find(
    operation =>
      operation.type === "manageData" &&
      operation.name === "web_auth_domain" &&
      operation.value?.length &&
      operation.source
  )?.source
}

export function isStellarWebAuthTransaction(transaction: Transaction) {
  const [auth] = transaction.operations

  return (
    transaction.sequence === "0" &&
    auth?.type === "manageData" &&
    /^\S+ auth$/i.test(auth.name) &&
    Boolean(auth.value?.length) &&
    transaction.operations.every(operation => operation.type === "manageData") &&
    Boolean(getWebAuthServiceSource(transaction))
  )
}

// Catch malformed login requests before sequence replacement can turn them into ledger transactions.
export function isWebAuthCandidate(transaction: Transaction) {
  return (
    transaction.operations.every(op => op.type === "manageData") &&
    transaction.operations.some(
      op =>
        op.type === "manageData" &&
        (/\s+auth\s*$/i.test(op.name) || op.name === "web_auth_domain" || op.name === "client_domain")
    )
  )
}

export interface WebAuthAccount {
  accountID: string
  publicKey: string
  testnet: boolean
}

// Only locally validated requests can authorize the external callback route.
const validatedRequests = new WeakSet<ValidatedWebAuth>()

export interface ValidatedWebAuth {
  mode: "challenge" | "template"
  domain: string
  callback: string
  hash: string
  accountID: string
  publicKey: string
}

interface WebAuthToml {
  URI_REQUEST_SIGNING_KEY?: string
  SIGNING_KEY?: string
  WEB_AUTH_ENDPOINT?: string
}

export type ResolveWebAuthToml = (domain: string) => Promise<WebAuthToml | undefined>

function isDomain(value: string) {
  return (
    value.length <= 253 &&
    /^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i.test(value) &&
    value.split(".").every(label => label.length <= 63 && !label.startsWith("-") && !label.endsWith("-")) &&
    !/^\d+$/.test(value.split(".").pop() || "")
  )
}

function isWebAuthTimeValid(transaction: Transaction) {
  const bounds = transaction.timeBounds
  const now = Math.floor(Date.now() / 1000)
  return Boolean(bounds && Number(bounds.minTime) <= now && now < Number(bounds.maxTime))
}

export function matchesWebAuth(
  validation: ValidatedWebAuth,
  transaction: Transaction,
  account: WebAuthAccount
) {
  return (
    validatedRequests.has(validation) &&
    validation.hash === transaction.hash().toString("hex") &&
    validation.accountID === account.accountID &&
    validation.publicKey === account.publicKey &&
    transaction.networkPassphrase === (account.testnet ? Networks.TESTNET : Networks.PUBLIC) &&
    isWebAuthTimeValid(transaction)
  )
}

// Keep validation local to the request object. JSON from a coordinator cannot carry it.
const localWebAuth = new WeakMap<object, ValidatedWebAuth>()

export function bindWebAuth(request: object, validation: ValidatedWebAuth) {
  if (!validatedRequests.has(validation)) throw new Error("Invalid WebAuth validation")
  localWebAuth.set(request, validation)
}

export function reviewWebAuth(
  request: { external?: boolean } | null | undefined,
  transaction: Transaction,
  account: WebAuthAccount | null
): { allowed: boolean; webAuth?: ValidatedWebAuth } {
  const validation = request && localWebAuth.get(request)
  if (validation) {
    return request?.external && account && matchesWebAuth(validation, transaction, account)
      ? { allowed: true, webAuth: validation }
      : { allowed: false }
  }
  // Local ledger edits can legitimately use data keys such as "client_domain".
  const needsValidation = (request || transaction.sequence === "0") && isWebAuthCandidate(transaction)
  return { allowed: !needsValidation }
}

interface WebAuthRequest {
  originDomain?: string
  callback?: string
  verifiedSigningKey?: string
  account: WebAuthAccount
  template: boolean
}

export async function validateStellarWebAuthTransaction(
  transaction: Transaction,
  request: WebAuthRequest,
  resolveToml: ResolveWebAuthToml
): Promise<ValidatedWebAuth | null> {
  const { account, callback, verifiedSigningKey, template } = request
  const domain = request.originDomain?.toLowerCase()
  const auth = transaction.operations[0]
  if (!domain || !isDomain(domain) || !verifiedSigningKey || !callback) return null
  if (!isStellarWebAuthTransaction(transaction) || !isWebAuthTimeValid(transaction)) return null
  if (transaction.networkPassphrase !== (account.testnet ? Networks.TESTNET : Networks.PUBLIC)) return null
  if (auth.type !== "manageData" || auth.name !== domain + " auth" || !auth.source) return null
  if (auth.value?.length !== 64 || !/^[A-Za-z0-9+/]{64}$/.test(auth.value.toString())) return null
  if (template !== (transaction.signatures.length === 0)) return null

  try {
    const destination = new URL(callback)
    if (destination.protocol !== "https:" || destination.username || destination.password) return null

    const muxed = StrKey.isValidMed25519PublicKey(auth.source)
    const client = muxed ? MuxedAccount.fromAddress(auth.source, "0").baseAccount().accountId() : auth.source
    if (client !== account.accountID) return null
    if (transaction.memo.type !== "none" && (muxed || transaction.memo.type !== "id")) return null

    const toml = await resolveToml(domain)
    if (toml?.URI_REQUEST_SIGNING_KEY !== verifiedSigningKey || !toml.WEB_AUTH_ENDPOINT) return null
    if (toml.SIGNING_KEY !== transaction.source || !StrKey.isValidEd25519PublicKey(transaction.source)) return null

    const endpoint = new URL(toml.WEB_AUTH_ENDPOINT)
    if (endpoint.protocol !== "https:" || endpoint.username || endpoint.password) return null

    if (destination.origin !== endpoint.origin) return null

    let hasWebAuthDomain = false
    let hasClientDomain = false
    for (const op of transaction.operations.slice(1)) {
      if (op.type !== "manageData") return null
      if (op.name === "client_domain") {
        const clientDomain = op.value?.toString()
        if (hasClientDomain || !clientDomain || !isDomain(clientDomain)) return null
        if (!op.source || !StrKey.isValidEd25519PublicKey(op.source)) return null
        hasClientDomain = true
        const clientToml = await resolveToml(clientDomain)
        if (clientToml?.SIGNING_KEY !== op.source) return null
      } else {
        if (op.source !== transaction.source) return null
        if (op.name === "web_auth_domain") {
          if (hasWebAuthDomain || op.value?.toString() !== endpoint.host) return null
          hasWebAuthDomain = true
        }
      }
    }
    if (!hasWebAuthDomain && !(template && transaction.operations.length === 1)) return null

    if (!template) {
      WebAuth.readChallengeTx(transaction.toXDR(), toml.SIGNING_KEY, transaction.networkPassphrase, domain, endpoint.host)
    }

    // Discovery may outlast a short-lived challenge.
    if (!isWebAuthTimeValid(transaction)) return null
    const validation: ValidatedWebAuth = {
      mode: template ? "template" : "challenge",
      domain,
      callback: destination.href,
      hash: transaction.hash().toString("hex"),
      accountID: account.accountID,
      publicKey: account.publicKey
    }
    validatedRequests.add(validation)
    return Object.freeze(validation)
  } catch {
    // Failed discovery, malformed endpoints and SDK validation failures all block signing.
    return null
  }
}
