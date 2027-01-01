import { TFunction } from "i18next"
import { getAgeText, getTimeText } from "~Generic/lib/data-status"

const MINUTE = 60_000

/** Days start at midnight on the device. The clock of the device can be behind, so the future counts as today */
export const isToday = (time: string, now: number) => new Date(time).getTime() >= new Date(now).setHours(0, 0, 0, 0)

function isYesterday(time: string, now: number): boolean {
  const yesterday = new Date(now)
  yesterday.setDate(yesterday.getDate() - 1)
  return new Date(time).toDateString() === yesterday.toDateString()
}

/** The heading of a day. Needs the language of the app, as the names of months are next to translated words */
export function getDayText(time: string, now: number, language: string, t: TFunction): string {
  if (isToday(time, now)) return t("account.transactions.transaction-list.time.today")
  if (isYesterday(time, now)) return t("account.transactions.transaction-list.time.yesterday")

  const date = new Date(time)
  const year = date.getFullYear() === new Date(now).getFullYear() ? undefined : "numeric"
  return date.toLocaleDateString(language, { day: "numeric", month: "long", year })
}

/** The date is only for lists without headings */
export function getRowTimeText(time: string, now: number, showDate: boolean, t: TFunction): string {
  const timestamp = new Date(time).getTime()
  if (isToday(time, now)) {
    return now - timestamp < MINUTE
      ? t("account.transactions.transaction-list.time.now")
      : getAgeText(now - timestamp, t)
  }
  return showDate
    ? getTimeText(timestamp, now)
    : new Date(time).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })
}
