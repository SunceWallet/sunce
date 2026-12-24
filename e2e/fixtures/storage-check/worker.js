importScripts("database.js")

self.onmessage = async ({ data: [action, ...args] }) => {
  try {
    self.postMessage({ result: await databaseActions[action](...args) })
  } catch (error) {
    self.postMessage({ error: String(error) })
  }
}
