/** In milliseconds: 1, 2, 4 … 60 s for attempt 0, 1, 2 …, plus random jitter of up to 25% */
export function retryDelay(attempt: number, random: () => number = Math.random): number {
  return Math.min(1000 * 2 ** attempt, 60_000) * (1 + 0.25 * random())
}
