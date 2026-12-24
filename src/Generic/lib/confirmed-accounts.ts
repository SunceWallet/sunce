/** How long account data counts as current. The worker checks every account once a minute */
export const CONFIRMATION_LIFETIME = 2 * 60_000

interface Entry {
  confirmedAt?: number
  lastChecked: number
}

const entries = new Map<string, Entry>()
const listeners = new Set<() => void>()

const createKey = (testnet: boolean, accountID: string) => `${testnet}:${accountID}`

const notify = () => listeners.forEach(listener => listener())

export function markChecked(testnet: boolean, accountID: string, checkedAt: number): void {
  entries.set(createKey(testnet, accountID), { confirmedAt: checkedAt, lastChecked: checkedAt })
  notify()
}

/** Age from a saved snapshot. Does not confirm */
export function restoreLastChecked(testnet: boolean, accountID: string, checkedAt: number): void {
  const key = createKey(testnet, accountID)

  // The worker may have been faster than the database
  if (!entries.has(key)) {
    entries.set(key, { lastChecked: checkedAt })
    notify()
  }
}

/** On app:resume, as the app cannot know what it has missed */
export function clearConfirmations(): void {
  entries.forEach(entry => delete entry.confirmedAt)
  notify()
}

export function isConfirmed(testnet: boolean, accountID: string, now: number = Date.now()): boolean {
  const confirmedAt = entries.get(createKey(testnet, accountID))?.confirmedAt
  return confirmedAt !== undefined && now - confirmedAt < CONFIRMATION_LIFETIME
}

export function lastChecked(testnet: boolean, accountID: string): number | undefined {
  return entries.get(createKey(testnet, accountID))?.lastChecked
}

/** Called after every change, but not when the time runs out. Returns a function to unsubscribe */
export function subscribeToConfirmations(listener: () => void): () => void {
  listeners.add(listener)
  return () => void listeners.delete(listener)
}
