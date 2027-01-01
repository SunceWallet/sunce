import { TFunction } from "i18next"

export interface AccountStatus {
  confirmed: boolean
  lastChecked?: number
}

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR

/** Accounts that were never loaded have no age, and show that themselves */
export function getOldestStatus(statuses: AccountStatus[]): AccountStatus {
  const times = statuses.map(({ lastChecked }) => lastChecked).filter((time): time is number => time !== undefined)
  return {
    confirmed: statuses.every(({ confirmed }) => confirmed),
    lastChecked: times.length > 0 ? Math.min(...times) : undefined
  }
}

export function getAgeText(age: number, t: TFunction): string {
  return age < MINUTE
    ? t("generic.data-status.age.seconds")
    : age < HOUR
    ? t("generic.data-status.age.minutes", { count: Math.floor(age / MINUTE) })
    : age < DAY
    ? t("generic.data-status.age.hours", { count: Math.floor(age / HOUR) })
    : t("generic.data-status.age.days", { count: Math.floor(age / DAY) })
}

export function getTimeText(time: number, now: number): string {
  const clock = { hour: "numeric", minute: "2-digit" } as const
  const isToday = new Date(time).toDateString() === new Date(now).toDateString()
  return new Date(time).toLocaleString(undefined, isToday ? clock : { ...clock, day: "numeric", month: "short" })
}

/** Empty if the data is current */
export function getStatusText(
  { confirmed, isOnline, isUpdating, lastChecked }: AccountStatus & { isOnline: boolean; isUpdating: boolean },
  now: number,
  t: TFunction
): string {
  if (confirmed) {
    return ""
  } else if (!isOnline) {
    return lastChecked === undefined
      ? t("generic.data-status.offline")
      : t("generic.data-status.offline-with-age", { age: getAgeText(now - lastChecked, t) })
  } else if (isUpdating) {
    return t("generic.data-status.updating")
  } else {
    return lastChecked === undefined
      ? t("generic.data-status.never-updated")
      : t("generic.data-status.not-updated", { time: getTimeText(lastChecked, now) })
  }
}
