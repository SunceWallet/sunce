import { Horizon } from "@stellar/stellar-sdk"

type Effect = Pick<Horizon.ServerApi.EffectRecord, "created_at" | "paging_token">

export const getEffectKey = (accountID: string, effect: Effect) => `${accountID}:${effect.paging_token}`

/**
 * The effect stream starts with the latest effect, however old it is, and repeats it whenever it restarts.
 * shortcut: compares the ledger's clock with the device's, use the Date header if wrong device clocks turn out to matter
 */
export function isWorthNotifying(
  accountID: string,
  effect: Effect,
  appStartedAt: number,
  handledEffects: ReadonlySet<string>
): boolean {
  return Date.parse(effect.created_at) > appStartedAt && !handledEffects.has(getEffectKey(accountID, effect))
}
