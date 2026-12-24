import React from "react"
import { useFederationLookup } from "~Generic/hooks/stellar"
import { useSettledValue } from "~Generic/hooks/util"
import { AccountDataResponse } from "~Generic/lib/account"
import { getBaseAccountId, isMuxedAddress, isPublicKey, isStellarAddress } from "~Generic/lib/stellar-address"
import { workers } from "~Workers/worker-controller"

interface Recipient {
  /** `null` if it does not exist yet */
  account: AccountDataResponse | null
  destination: string
}

/** The account that a payment goes to, or undefined as long as it is not known. Never suspends or fails */
export function useRecipient(destination: string, testnet: boolean) {
  const { lookupFederationRecord } = useFederationLookup()
  // A stellar address looks complete before it is, and every lookup tells its domain
  const settledDestination = useSettledValue(destination, "", 500)
  const [recipient, setRecipient] = React.useState<Recipient>()
  const [reloads, setReloads] = React.useState(0)
  const reloadRecipient = React.useCallback(() => setReloads(count => count + 1), [])

  React.useEffect(() => {
    let isOutdated = false

    const load = async () => {
      const accountID = isStellarAddress(settledDestination)
        ? (await lookupFederationRecord(settledDestination)).account_id
        : getBaseAccountId(settledDestination)
      const { netWorker } = await workers
      const account = await netWorker.fetchAccountData(testnet, accountID, undefined, true)
      if (!isOutdated) setRecipient({ account, destination: settledDestination })
    }

    if ([isPublicKey, isMuxedAddress, isStellarAddress].some(isValid => isValid(settledDestination))) {
      // Sending looks it up again, and shows the error then
      load().catch(() => undefined)
    }
    return () => {
      isOutdated = true
    }
  }, [lookupFederationRecord, reloads, settledDestination, testnet])

  return { recipient: recipient?.destination === destination ? recipient : undefined, reloadRecipient }
}
