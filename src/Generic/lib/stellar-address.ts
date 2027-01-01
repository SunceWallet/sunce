import LRUCache from "lru-cache"
import { Federation, MuxedAccount, StrKey } from "@stellar/stellar-sdk"
import { workers } from "~Workers/worker-controller"
import { CustomError } from "./errors"
import { isNotFoundError } from "./stellar"

export const isPublicKey = (str: string) => Boolean(str.match(/^G[A-Z0-9]{55}$/))
export const isMuxedAddress = (str: string) => Boolean(str.match(/^M[A-Z0-9]{68}$/))
export const isStellarAddress = (str: string) =>
  Boolean(str.match(/^[^\*> \t\n\r]+\*[^\*\.> \t\n\r]+\.[^\*> \t\n\r]+$/))

/** A complete `G…` or `M…` address. Unlike the functions above, this finds typos, as it verifies the checksum */
export const isValidAccountAddress = (str: string) =>
  StrKey.isValidEd25519PublicKey(str) || StrKey.isValidMed25519PublicKey(str)

export function getBaseAccountId(key: string) {
  return isMuxedAddress(key)
    ? MuxedAccount.fromAddress(key, "0")
        .baseAccount()
        .accountId()
    : key
}

export async function lookupFederationRecord(
  stellarAddress: string,
  lookupCache: LRUCache<string, Federation.Api.Record>,
  reverseLookupCache: LRUCache<string, string>
) {
  const { netWorker } = await workers
  const cached = lookupCache.get(stellarAddress)

  if (cached) {
    return cached
  }

  let resolved: Federation.Api.Record
  try {
    resolved = await netWorker.resolveStellarAddress(stellarAddress)
  } catch (error: any) {
    if (error && error.request && !error.response) {
      throw CustomError(
        "StellarAddressRequestFailedError",
        `Request for resolving the stellar address failed: ${stellarAddress}`,
        {
          address: stellarAddress
        }
      )
    } else if (isNotFoundError(error)) {
      throw CustomError("StellarAddressNotFoundError", `Stellar address not found: ${stellarAddress}`, {
        address: stellarAddress
      })
    } else {
      throw error
    }
  }
  lookupCache.set(stellarAddress, resolved)
  reverseLookupCache.set(resolved.account_id, stellarAddress)
  return resolved
}
