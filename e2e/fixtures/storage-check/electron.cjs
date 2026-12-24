const { app, BrowserWindow } = require("electron")
const { join } = require("path")

app.setPath("userData", process.env.STORAGE_CHECK_PROFILE)

app.whenReady().then(() => {
  const window = new BrowserWindow({
    // As in electron/src/window.ts, but without the preload script
    webPreferences: {
      contextIsolation: true,
      disableBlinkFeatures: "Auxclick",
      nodeIntegration: false,
      nodeIntegrationInWorker: false,
      sandbox: true,
      webviewTag: false
    }
  })
  window.webContents.session.setPermissionRequestHandler((webContents, permission, callback) => callback(true))
  window.loadFile(process.env.STORAGE_CHECK_PAGE || join(__dirname, "index.html"))
})

app.on("window-all-closed", () => app.quit())
