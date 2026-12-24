import { PendingSubmission } from "./submission-outcome"

const storageKey = "sunce:pending-submissions"

function write(entries: PendingSubmission[]): boolean {
  try {
    localStorage.setItem(storageKey, JSON.stringify(entries))
    return true
  } catch (error) {
    return false
  }
}

export function readPendingSubmissions(): PendingSubmission[] {
  try {
    const entries = JSON.parse(localStorage.getItem(storageKey) || "[]")
    return Array.isArray(entries) ? entries.filter(entry => entry?.hash) : []
  } catch (error) {
    return []
  }
}

/** Replaces an entry with the same hash. Returns false if it could not be saved. Never throws */
export function savePendingSubmission(entry: PendingSubmission): boolean {
  return write([...readPendingSubmissions().filter(({ hash }) => hash !== entry.hash), entry])
}

export function removePendingSubmission(hash: string): void {
  write(readPendingSubmissions().filter(entry => entry.hash !== hash))
}
