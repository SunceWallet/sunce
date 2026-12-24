import Button from "@material-ui/core/Button"
import Typography from "@material-ui/core/Typography"
import { fade, useTheme } from "@material-ui/core/styles"
import ErrorIcon from "@material-ui/icons/Error"
import React from "react"
import { Translation, useTranslation } from "react-i18next"
import { Box, HorizontalLayout, VerticalLayout } from "~Layout/components/Box"
import { isLoadError } from "../hooks/_caches"
import { getErrorTranslation } from "../lib/errors"
import { retryDelay } from "../lib/retry-delay"
import pkg from "../../../package.json"


const buttonLabels = ["Oh no", "Drats!", "Nevermind", "Let's try this again", "Not my day"]

interface State {
  error: Error | null
}

/** Not only the part with the button, as others may have failed without showing one */
const RETRY_EVENT = "sunce:retry"
const retryAll = () => void window.dispatchEvent(new Event(RETRY_EVENT))

/** Only failed requests are worth a retry. Bugs would fail again */
export function getRetryDelay(error: unknown, attempt: number): number | undefined {
  return isLoadError(error) ? retryDelay(attempt) : undefined
}

function ErrorBoundary<Props extends { children: React.ReactNode }>(
  View: React.FunctionComponent<Props & { error: Error; onRetry?: () => void }>
): React.ComponentType<Props> {
  return class ErrorComponent extends React.PureComponent<Props, State> {
    static getDerivedStateFromError(error: Error): State {
      return { error }
    }

    state: State = {
      error: null
    }

    private attempt = 0
    private lastRetryAt = 0
    private timer?: number

    componentDidCatch(error: Error, info: React.ErrorInfo) {
      // tslint:disable-next-line no-console
      console.error(`Component errored: ${error.stack || error}\n${info.componentStack}`)

      // Children that are still loading look like a successful render, so wait and see if they fail
      if (Date.now() - this.lastRetryAt > 10_000) {
        this.attempt = 0
      }

      const delay = getRetryDelay(error, this.attempt)
      if (delay !== undefined) {
        this.stopWaiting()
        this.timer = window.setTimeout(this.retry, delay)
        window.addEventListener("online", this.retryNow)
        window.addEventListener(RETRY_EVENT, this.retryNow)
        window.addEventListener("message", this.handleMessage)
      }
    }

    componentWillUnmount() {
      this.stopWaiting()
    }

    private stopWaiting() {
      window.clearTimeout(this.timer)
      window.removeEventListener("online", this.retryNow)
      window.removeEventListener(RETRY_EVENT, this.retryNow)
      window.removeEventListener("message", this.handleMessage)
    }

    private handleMessage = (event: MessageEvent) => {
      if (event.data === "app:resume") {
        this.retryNow()
      }
    }

    private retry = () => {
      this.stopWaiting()
      this.attempt++
      this.lastRetryAt = Date.now()
      this.setState({ error: null })
    }

    private retryNow = () => {
      this.attempt = -1
      this.retry()
    }

    render() {
      const { error } = this.state

      return error ? (
        <View {...this.props} error={error} onRetry={isLoadError(error) ? retryAll : undefined} />
      ) : (
        <>{this.props.children}</>
      )
    }
  }
}

export const HideOnError = ErrorBoundary(function HideOnError() {
  return <React.Fragment />
})

interface InlineErrorBoundaryProps {
  children: React.ReactNode
  height?: React.CSSProperties["height"]
}

// Three lines are what fits on an account card. A longer text would hide the button
const messageStyle: React.CSSProperties = {
  display: "-webkit-box",
  marginLeft: 8,
  minWidth: 0,
  overflow: "hidden",
  overflowWrap: "anywhere",
  WebkitBoxOrient: "vertical",
  WebkitLineClamp: 3
}

export const InlineErrorBoundary = ErrorBoundary<InlineErrorBoundaryProps>(function InlineErrorBoundary(props) {
  const theme = useTheme()
  const { t } = useTranslation()

  // What `fetch` throws. Each browser has its own message for it
  const isConnectionFailure = isLoadError(props.error) && props.error.name === "TypeError"

  // An account card is a button itself
  const retry = (event: React.SyntheticEvent) => {
    event.stopPropagation()
    props.onRetry!()
  }

  return (
    <HorizontalLayout
      alignItems="center"
      height={props.height}
      style={{
        background: fade(theme.palette.error.main, 0.2),
        borderRadius: 8,
        color: theme.palette.error.main,
        fontWeight: 600,
        padding: "8px 12px"
      }}
    >
      <ErrorIcon />
      <span style={messageStyle}>
        {isConnectionFailure ? t("generic.error.load-connection-error") : getErrorTranslation(props.error, t)}
      </span>
      {props.onRetry ? (
        <Button color="inherit" component="span" onClick={retry} style={{ flexShrink: 0, marginLeft: "auto" }}>
          {t("generic.dialog-actions.retry.label")}
        </Button>
      ) : null}
    </HorizontalLayout>
  )
})

interface MainErrorBoundaryProps {
  children: React.ReactNode
}

export const MainErrorBoundary = ErrorBoundary<MainErrorBoundaryProps>(function MainErrorBoundary(props) {
  const refreshContent = React.useCallback(() => window.location.reload(), [])
  return (
    <VerticalLayout alignItems="center" grow height="100%" justifyContent="center" padding="40px" position="relative">
      <Translation>
        {t => (
          <>
            <Box textAlign="center">
              <Typography variant="h5">{t("generic.error.boundary.header")}</Typography>
              <Typography style={{ margin: "8px 0 24px", userSelect: "text" }} variant="body2">
                {getErrorTranslation(props.error, t)}
              </Typography>
              <Button color="primary" onClick={props.onRetry || refreshContent} variant="contained">
                {props.onRetry
                  ? t("generic.dialog-actions.retry.label")
                  : buttonLabels[Math.floor(Math.random() * buttonLabels.length)]}
              </Button>
            </Box>
            <Box style={{ position: "absolute", bottom: 8, left: 0, width: "100%", opacity: 0.5 }}>
              <Typography align="center" color="textPrimary">
                {t("generic.error.boundary.contact-us")}{" "}
                <a
                  href="mailto:sunce@montelibero.org"
                  style={{ color: "inherit" }}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  sunce@montelibero.org
                </a>
              </Typography>
              <Typography align="center" color="textPrimary">
                v{pkg.version}
              </Typography>
            </Box>
          </>
        )}
      </Translation>
    </VerticalLayout>
  )
})
