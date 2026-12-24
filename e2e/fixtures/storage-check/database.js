// Used by the page and by the worker
function withStore(mode, run) {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open("storage-check", 1)
    open.onupgradeneeded = () => open.result.createObjectStore("records")
    open.onerror = () => reject(open.error)
    open.onsuccess = () => {
      const tx = open.result.transaction("records", mode)
      const request = run(tx.objectStore("records"))
      tx.oncomplete = () => {
        open.result.close()
        resolve(request.result)
      }
      tx.onerror = tx.onabort = () => reject(tx.error)
    }
  })
}

const databaseActions = {
  read: writer => withStore("readonly", store => store.get(writer)),
  write: (writer, value) => withStore("readwrite", store => store.put(value, writer))
}
