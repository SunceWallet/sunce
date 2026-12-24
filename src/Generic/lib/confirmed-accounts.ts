/** How long account data counts as current. The worker checks every account once a minute */
export const CONFIRMATION_LIFETIME = 2 * 60_000

interface Entry {
  confirmedAt?: number
  lastChecked: number
  /** Set while the app shows a snapshot from then. The worker's checks say nothing about that one */
  savedAt?: number
}

const entries = new Map<string, Entry>()
const listeners = new Set<() => void>()

const createKey = (testnet: boolean, accountID: string) => `${testnet}:${accountID}`

const notify = () => listeners.forEach(listener => listener())

export function markChecked(testnet: boolean, accountID: string, checkedAt: number): void {
  const key = createKey(testnet, accountID)
  entries.set(key, { ...entries.get(key), confirmedAt: checkedAt, lastChecked: checkedAt })
  notify()
}

/** Age from a saved snapshot, to be called when it is shown. Only `markLoaded` lets checks confirm the account again */
export function restoreLastChecked(testnet: boolean, accountID: string, checkedAt: number): void {
  const key = createKey(testnet, accountID)

  entries.set(key, { lastChecked: checkedAt, ...entries.get(key), savedAt: checkedAt })
  notify()
}

/** The app shows data from the network now, and no snapshot any more */
export function markLoaded(testnet: boolean, accountID: string): void {
  const entry = entries.get(createKey(testnet, accountID))

  if (entry?.savedAt !== undefined) {
    delete entry.savedAt
    notify()
  }
}

/** On app:resume, as the app cannot know what it has missed */
export function clearConfirmations(): void {
  entries.forEach(entry => delete entry.confirmedAt)
  notify()
}

export function isConfirmed(testnet: boolean, accountID: string, now: number = Date.now()): boolean {
  const { confirmedAt, savedAt } = entries.get(createKey(testnet, accountID)) || {}
  return savedAt === undefined && confirmedAt !== undefined && now - confirmedAt < CONFIRMATION_LIFETIME
}

export function lastChecked(testnet: boolean, accountID: string): number | undefined {
  const entry = entries.get(createKey(testnet, accountID))
  return entry?.savedAt ?? entry?.lastChecked
}

/** Called after every change, but not when the time runs out. Returns a function to unsubscribe */
export function subscribeToConfirmations(listener: () => void): () => void {
  listeners.add(listener)
  return () => void listeners.delete(listener)
}
