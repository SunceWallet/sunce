import { TFunction } from "i18next"
import React from "react"
import { useTranslation } from "react-i18next"
import CircularProgress from "@material-ui/core/CircularProgress"
import IconButton from "@material-ui/core/IconButton"
import Typography from "@material-ui/core/Typography"
import CloseIcon from "@material-ui/icons/Close"
import { Account } from "~App/contexts/accounts"
import { PendingSubmissionsContext, SubmissionOutcome } from "~App/contexts/pendingSubmissions"
import { warningColor } from "~App/theme"
import { explainSubmissionErrorResponse } from "~Generic/lib/horizonErrors"
import { HorizontalLayout } from "~Layout/components/Box"

export function explainOutcome(outcome: SubmissionOutcome, t: TFunction): Error {
  return outcome.type === "failed"
    ? explainSubmissionErrorResponse(outcome.response, t)
    : Error(t(`generic.submission-outcome.${outcome.type}`))
}

/** Shows the open and just resolved submissions of an account */
function PendingSubmissionNotice(props: { account: Account }) {
  const { id, testnet } = props.account
  const { dismiss, submissions } = React.useContext(PendingSubmissionsContext)
  const { t } = useTranslation()

  return (
    <div role="status">
      {submissions
        .filter(({ entry }) => entry.accountID === id && entry.testnet === testnet)
        .map(({ entry, outcome }) => (
          <HorizontalLayout
            alignItems="center"
            key={entry.hash}
            padding="8px 24px"
            style={{ backgroundColor: outcome?.type === "succeeded" ? undefined : warningColor }}
          >
            {outcome ? null : <CircularProgress size={20} style={{ flexShrink: 0, marginRight: 16 }} />}
            <Typography style={{ flexGrow: 1 }}>
              {t("generic.submission-outcome.transaction", { time: new Date(entry.submittedAt).toLocaleString() })}{" "}
              {outcome ? explainOutcome(outcome, t).message : t("generic.submission-progress.checking")}
            </Typography>
            {outcome ? (
              <IconButton
                aria-label={t("generic.dialog-actions.close.label")}
                onClick={() => dismiss(entry.hash)}
                size="small"
              >
                <CloseIcon />
              </IconButton>
            ) : null}
          </HorizontalLayout>
        ))}
    </div>
  )
}

export default React.memo(PendingSubmissionNotice)
