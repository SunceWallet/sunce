const results = {}

function report(name, result) {
  results[name] = result
  const line = document.createElement("li")
  line.textContent = `${name}: ${result}`
  document.getElementById("results").appendChild(line)
}

async function inWorker(...message) {
  const worker = new Worker("worker.js")
  try {
    return await new Promise((resolve, reject) => {
      worker.onmessage = ({ data }) => ("error" in data ? reject(Error(data.error)) : resolve(data.result))
      worker.onerror = event => reject(Error(event.message || "The worker did not start"))
      worker.postMessage(message)
    })
  } finally {
    worker.terminate()
  }
}

async function check(name, run) {
  try {
    report(name, await run())
  } catch (error) {
    report(name, `FAIL (${error.message || error})`)
  }
}

const passIf = passed => (passed ? "PASS" : "FAIL")

async function run() {
  const { read, write } = databaseActions

  await check("After restart", async () => {
    // What each one wrote is read by both
    const saved = [await read("page"), await read("worker"), await inWorker("read", "page"), await inWorker("read", "worker")]
    return saved.every(value => value === undefined)
      ? "First start. If this is not the first start: FAIL"
      : passIf(saved.every(Boolean))
  })

  const now = new Date().toISOString()
  await check("Page", async () => {
    await write("page", now)
    return passIf((await inWorker("read", "page")) === now)
  })
  await check("Worker", async () => {
    await inWorker("write", "worker", now)
    return passIf((await read("worker")) === now)
  })
  await check("persist()", async () =>
    navigator.storage && navigator.storage.persist ? String(await navigator.storage.persist()) : "missing"
  )
  document.getElementById("status").textContent = "Written"
}

// Hides the splash screen, see app.cordova.ts
window.parent.postMessage("app:ready", "*")
run()
