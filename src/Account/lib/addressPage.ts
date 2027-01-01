import { Operation, Transaction } from "@stellar/stellar-sdk"
import { HistoryRow } from "~Generic/hooks/_caches"
import { baseAccount, getExactAmounts } from "~Generic/lib/paymentSummary"
import { isStellarAddress, isValidAccountAddress } from "~Generic/lib/stellar-address"

/** Every valid address has one, except for that of the open account itself */
export function hasAddressPage(accountID: string, address: string) {
  return isValidAccountAddress(address) ? baseAccount(address) !== baseAccount(accountID) : isStellarAddress(address)
}

/** The address whose page is open according to the query of the URL */
export function getOpenAddress(accountID: string, search: string): string | undefined {
  const address = new URLSearchParams(search).get("with")
  return address && hasAddressPage(accountID, address) ? address : undefined
}

/** Who the operation moved money to or from, as base accounts. Empty if nothing went between the account and others */
export function getOtherSides(accountID: string, operation: Operation, transaction: Transaction): string[] {
  const account = baseAccount(accountID)
  const sender = baseAccount(operation.source || transaction.source)
  let recipients: string[]

  switch (operation.type) {
    case "payment":
    case "pathPaymentStrictSend":
    case "pathPaymentStrictReceive":
    case "createAccount":
    case "accountMerge":
      recipients = [baseAccount(operation.destination)]
      break
    case "createClaimableBalance":
      recipients = operation.claimants.map(({ destination }) => destination)
      break
    default:
      return []
  }

  const others = sender === account ? recipients : recipients.includes(account) ? [sender] : []
  return others.filter((other) => other !== account)
}

/** The rows of the transactions between the account and the address, with only the amounts that went between them */
export function getRowsWithAddress(accountID: string, address: string, rows: HistoryRow[]): HistoryRow[] {
  const account = baseAccount(accountID)
  const other = baseAccount(address)

  return rows.flatMap((row): HistoryRow[] => {
    // The history does not know who filled an order
    if ("fill" in row) return []

    const { decodedTx, effects } = row
    const sides = decodedTx.operations.map((operation) => getOtherSides(accountID, operation, decodedTx))
    const allSides = new Set(sides.flat())

    if (allSides.size === 0) {
      // Such as a trustline that an issuer has authorized
      const sender = baseAccount(decodedTx.source)
      return sender !== account && sender === other ? [row] : []
    }
    if (!allSides.has(other)) return []
    if (allSides.size === 1) return [row]

    const ownEffects = effects.filter(({ operation }) => sides[operation - 1]?.includes(other))
    const { total } = getExactAmounts(accountID, ownEffects, decodedTx)
    // Stays an empty list if it adds up to nothing, as the row would show the whole transaction without one
    return [{ ...row, exactPaymentSummary: total.map((item) => ({ ...item, publicKeys: [other] })) }]
  })
}
