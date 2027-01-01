import { TFunction } from "i18next"
import { getAgeText } from "~Generic/lib/data-status"

const MINUTE = 60_000

/** Relative for today, otherwise the day and the time. Days start at midnight on the device */
export function getTimeText(time: string, now: number, language: string, t: TFunction): string {
  const date = new Date(time)
  const age = now - date.getTime()
  // The clock of the device can be behind, so the future counts as today
  if (date.getTime() >= new Date(now).setHours(0, 0, 0, 0)) {
    return age < MINUTE ? t("account.transactions.transaction-list.time.now") : getAgeText(age, t)
  }

  const yesterday = new Date(now)
  yesterday.setDate(yesterday.getDate() - 1)
  const year = date.getFullYear() === new Date(now).getFullYear() ? undefined : "numeric"
  // The language of the app for words, and the device for 12 or 24 hours
  const day =
    date.toDateString() === yesterday.toDateString()
      ? t("account.transactions.transaction-list.time.yesterday")
      : date.toLocaleDateString(language, { day: "numeric", month: "short", year })
  return `${day}, ${date.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })}`
}
