import { Dialog } from "@material-ui/core"
import Fade from "@material-ui/core/Fade"
import { TransitionProps } from "@material-ui/core/transitions/transition"
import React from "react"
import { SettingsContext } from "~App/contexts/settings"
import { TransactionRequestContext, TransactionRequestContextType } from "~App/contexts/transactionRequest"
import StellarRequestReviewDialog from "./StellarRequestReviewDialog"
import VerifyTrustedServiceDialog from "./VerifyTrustedServiceDialog"

const Transition = React.forwardRef((props: TransitionProps, ref) => <Fade ref={ref} {...props} />)

function StellarUriHandler() {
  const { request, clearURI } = React.useContext(TransactionRequestContext)
  const { trustedServices, setSetting } = React.useContext(SettingsContext)
  const [closedRequest, setClosedRequest] = React.useState<TransactionRequestContextType["request"]>(null)

  // We need that so we still know what to render when we fade out the dialog
  const renderedRequest = request || closedRequest

  const closeDialog = React.useCallback(() => {
    setClosedRequest(request)
    clearURI()

    // Clear location href, since it might contain secret search params
    window.history.pushState({}, "Sunce Wallet", window.location.href.replace(window.location.search, ""))
  }, [clearURI, request])

  if (!renderedRequest) {
    return null
  }

  const { uri: renderedURI, verifiedSigningKey } = renderedRequest
  const domain = renderedURI.originDomain?.toLowerCase()
  const servicesForDomain = trustedServices.filter(service => service.domain.toLowerCase() === domain)
  const keyIsTrusted = servicesForDomain.some(service => service.signingKey === verifiedSigningKey)

  if (domain && verifiedSigningKey && !keyIsTrusted) {
    const onTrust = () => {
      if (request !== renderedRequest) return

      setSetting("trustedServices", [
        ...trustedServices.filter(service => service.domain.toLowerCase() !== domain),
        { domain, signingKey: verifiedSigningKey }
      ])
    }
    const onDeny = () => {
      closeDialog()
    }

    return (
      <Dialog open={Boolean(request)} fullScreen TransitionComponent={Transition}>
        <VerifyTrustedServiceDialog
          onTrust={onTrust}
          onCancel={onDeny}
          domain={domain}
          reconfirm={servicesForDomain.length > 0}
        />
      </Dialog>
    )
  }

  return (
    <Dialog open={Boolean(request)} fullScreen TransitionComponent={Transition}>
      <StellarRequestReviewDialog
        key={renderedURI.toString()}
        stellarUri={renderedURI}
        verifiedSigningKey={verifiedSigningKey}
        onClose={closeDialog}
      />
    </Dialog>
  )
}

export default React.memo(StellarUriHandler)
