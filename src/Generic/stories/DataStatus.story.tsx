import React from "react"
import { useTranslation } from "react-i18next"
import { DataStatusLine } from "../components/DataStatus"
import { AccountStatus, getStatusText } from "../lib/data-status"

const now = Date.now()
const fiveMinutesAgo = now - 5 * 60_000

const createStory = (state: AccountStatus & { isOnline?: boolean; isUpdating?: boolean }) =>
  function Story() {
    const { t } = useTranslation()
    return <DataStatusLine text={getStatusText({ isOnline: true, isUpdating: false, ...state }, now, t)} />
  }

export default { title: "Data status" }
export const Current = createStory({ confirmed: true, lastChecked: now })
export const Updating = createStory({ confirmed: false, isUpdating: true })
export const Offline = createStory({ confirmed: false, isOnline: false, lastChecked: fiveMinutesAgo })
export const OfflineWithoutData = createStory({ confirmed: false, isOnline: false })
export const NotUpdated = createStory({ confirmed: false, lastChecked: fiveMinutesAgo })
export const NeverUpdated = createStory({ confirmed: false })
