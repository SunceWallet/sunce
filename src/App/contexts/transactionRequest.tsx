import React from "react"
import { StellarUriType, TransactionStellarUri } from "@suncewallet/stellar-uri"
import { CustomError } from "~Generic/lib/errors"
import { subscribeToDeepLinkURLs } from "~Platform/protocol-handler"
import { verifyTransactionRequest } from "~Transaction/lib/stellar-uri"
import { trackError } from "./notifications"
import { useTranslation } from "react-i18next"

const allowUnsafeTestnetURIs = Boolean(import.meta.env.VITE_ALLOW_UNSAFE_TESTNET_URIS)

interface Props {
  children: React.ReactNode
}

type VerifiedRequest = Awaited<ReturnType<typeof verifyTransactionRequest>>

interface ContextType {
  request: VerifiedRequest | null
  clearURI: () => void
  openURI: (uri: string) => Promise<void>
}

const initialValues: ContextType = {
  request: null,
  clearURI: () => undefined,
  openURI: async () => undefined
}

const TransactionRequestContext = React.createContext<ContextType>(initialValues)

export function TransactionRequestProvider(props: Props) {
  const [request, setRequest] = React.useState<VerifiedRequest | null>(null)
  const requestVersion = React.useRef(0)

  const { t } = useTranslation()

  const clearURI = React.useCallback(() => {
    requestVersion.current++
    setRequest(null)
  }, [])

  const openURI = React.useCallback(async (incomingURI: string) => {
    const version = ++requestVersion.current
    try {
      const { pathname } = new URL(incomingURI)
      if (pathname !== StellarUriType.Transaction && pathname !== StellarUriType.Pay) {
        throw CustomError(
          "UnexpectedStellarUriTypeError",
          t("unexpected-stellar-uri-type-error", `Incoming uri ${incomingURI} does not match any expected type.`, {
            incomingURI
          })
        )
      }

      const verifiedRequest = await verifyTransactionRequest(incomingURI, { allowUnsafeTestnetURIs })
      const { uri } = verifiedRequest
      if (uri instanceof TransactionStellarUri) uri.getTransaction()
      if (version === requestVersion.current) setRequest(verifiedRequest)
    } catch (error) {
      if (version === requestVersion.current) trackError(error)
    }
  }, [t])

  React.useEffect(() => subscribeToDeepLinkURLs(openURI), [openURI])

  return (
    <TransactionRequestContext.Provider value={{ request, clearURI, openURI }}>
      {props.children}
    </TransactionRequestContext.Provider>
  )
}

export { ContextType as TransactionRequestContextType, TransactionRequestContext }
