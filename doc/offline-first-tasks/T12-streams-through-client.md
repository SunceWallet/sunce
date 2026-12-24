---
id: T12
title: Let streams change servers
status: todo
needs: [T02, T09]
spec: ["6.1 (streams)", "3.2"]
meets: [A3, A2]
---

## Goal

Live updates continue when their server dies.

## Files

- `src/Workers/lib/event-source.ts`, `src/Workers/lib/subscription.ts`
- `src/Workers/net-worker/stellar-network.ts`: only the effects and order book subscriptions
- new: `src/Workers/lib/event-source.test.ts`

## Do

1. `createReconnectingSSE` asks for a URL on every connection attempt, using `horizonClient.pickServer` with the last cursor.
2. A stream closing after it was open is normal: SDF closes idle ones after about 10 s. Reconnect to the same server. Two connections in a row that never opened count as a failure: `reportResult(server, false)`, then pick again.
3. `subscribeToUpdatesAndPoll` retries its setup with `retryDelay` (T04), and at once on `online` or `app:resume`.
4. Unsubscribing during an unfinished `pickServer` must not open a connection.

## Done when

- Unit tests with a fake `EventSource` cover: a normal close, two failed connections switching the server, the cursor being kept, and unsubscribing while connecting.
- In the running app, blocking the stream's server moves it to another one, and a new payment still appears.
