import React from "react"
import { clearConfirmations, markChecked } from "~Generic/lib/confirmed-accounts"
import { useNetworkCacheReset } from "~Generic/hooks/stellar-subscriptions"
import {
  defaultMainnetHorizonURLs,
  defaultTestnetHorizonURLs,
  normalizeHorizonServerURL,
  prependCustomHorizonServer
} from "~Generic/lib/horizon-servers"
import { workers } from "~Workers/worker-controller"
import { SettingsContext } from "./settings"
import { trackError } from "./notifications"

interface Props {
  children: React.ReactNode
}

interface ContextType {
  pubnetHorizonURLs: string[]
  testnetHorizonURLs: string[]
}

const initialValues: ContextType = {
  pubnetHorizonURLs: defaultMainnetHorizonURLs,
  testnetHorizonURLs: defaultTestnetHorizonURLs
}

const StellarContext = React.createContext<ContextType>(initialValues)

function arraysEqual(a: string[], b: string[]) {
  return a.length === b.length && a.every((value, index) => value === b[index])
}

function createMainnetHorizonURLs(
  customURL: string | undefined,
  onlyCustomMainnetHorizon: boolean,
  useCustomMainnetHorizon: boolean
) {
  if (!useCustomMainnetHorizon || !customURL) {
    return defaultMainnetHorizonURLs
  }

  try {
    const normalizedCustomURL = normalizeHorizonServerURL(customURL)
    return onlyCustomMainnetHorizon
      ? [normalizedCustomURL]
      : prependCustomHorizonServer(defaultMainnetHorizonURLs, normalizedCustomURL)
  } catch (error) {
    return defaultMainnetHorizonURLs
  }
}

export function StellarProvider(props: Props) {
  const settings = React.useContext(SettingsContext)
  const [contextValue, setContextValue] = React.useState<ContextType>(initialValues)
  const resetNetworkCaches = useNetworkCacheReset()
  const configuredURLs = React.useRef<string[] | undefined>()

  // Before the first request, so that none is missed
  React.useEffect(() => {
    const checks = workers.then(({ netWorker }) =>
      // The time of arrival, as the worker's clock may differ
      netWorker
        .subscribeToAccountChecks()
        .subscribe(({ accountID, testnet }) => markChecked(testnet, accountID, Date.now()))
    )
    checks.catch(trackError)

    const handleMessage = (event: MessageEvent) => {
      if (event.data === "app:resume") {
        clearConfirmations()
      }
    }
    window.addEventListener("message", handleMessage)

    return () => {
      window.removeEventListener("message", handleMessage)
      checks.then(subscription => subscription.unsubscribe()).catch(() => undefined)
    }
  }, [])

  React.useEffect(() => {
    // Until then we don't know if the user allows only their own server. The worker's requests wait for `configureHorizon`
    if (!settings.initialized) {
      return
    }

    const previousURLs = configuredURLs.current
    const pubnetHorizonURLs = createMainnetHorizonURLs(
      settings.customMainnetHorizonURL,
      settings.onlyCustomMainnetHorizon,
      settings.useCustomMainnetHorizon
    )

    if (previousURLs && arraysEqual(previousURLs, pubnetHorizonURLs)) {
      return
    }
    configuredURLs.current = pubnetHorizonURLs

    const configure = async () => {
      const { netWorker } = await workers
      await netWorker.configureHorizon({ mainnet: pubnetHorizonURLs, testnet: defaultTestnetHorizonURLs })

      if (previousURLs) {
        await netWorker.resetAllSubscriptions()
        resetNetworkCaches()
      }
      // Only now, as this makes the hooks subscribe again
      setContextValue({ pubnetHorizonURLs, testnetHorizonURLs: defaultTestnetHorizonURLs })
    }

    configure().catch(trackError)
  }, [
    resetNetworkCaches,
    settings.customMainnetHorizonURL,
    settings.initialized,
    settings.onlyCustomMainnetHorizon,
    settings.useCustomMainnetHorizon
  ])

  return <StellarContext.Provider value={contextValue}>{props.children}</StellarContext.Provider>
}

export { ContextType as StellarContextType, StellarContext }
