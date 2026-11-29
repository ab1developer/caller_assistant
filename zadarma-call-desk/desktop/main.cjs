const { app, BrowserWindow, ipcMain, safeStorage, powerSaveBlocker, dialog } = require('electron');
const path = require('node:path');
const { existsSync } = require('node:fs');
const fs = require('node:fs/promises');
const { pathToFileURL } = require('node:url');

// A separate profile is useful for development and offline QA.
const dataIndex = process.argv.indexOf('--data-dir');
if (dataIndex !== -1 && process.argv[dataIndex + 1]) app.setPath('userData', path.resolve(process.argv[dataIndex + 1]));
else {
  const appData = app.getPath('appData');
  const profile = path.join(appData, 'call-desk');
  const legacy = path.join(appData, 'zadarma-call-desk');
  // Reuse the existing profile and DPAPI data in place on upgrade.
  app.setPath('userData', !existsSync(profile) && existsSync(legacy) ? legacy : profile);
}

{
  let service;
  let connection;
  let window;
  let blocker;
  let closing = false;
  const hasLock = app.requestSingleInstanceLock();
  if (!hasLock) app.quit();
  else {
    app.on('second-instance', () => { if (window) { if (window.isMinimized()) window.restore(); window.show(); window.focus(); } });
    app.whenReady().then(async () => {
      if (!safeStorage.isEncryptionAvailable()) throw new Error('Windows credential encryption is unavailable. Saved credentials cannot be protected.');
      const { Store } = await import(pathToFileURL(path.join(__dirname, '../src/store.mjs')).href);
      const { createService } = await import(pathToFileURL(path.join(__dirname, '../src/service.mjs')).href);
      const directory = app.getPath('userData');
      const store = await new Store(directory, {
        encrypt: value => safeStorage.encryptString(value),
        decrypt: value => safeStorage.decryptString(value),
      }).init();
      service = createService(store, { nativeRoot: app.isPackaged ? path.join(process.resourcesPath, 'native') : path.join(__dirname, '../native'), onActivity: active => {
        if (active && (blocker === undefined || !powerSaveBlocker.isStarted(blocker))) blocker = powerSaveBlocker.start('prevent-app-suspension');
        if (!active && blocker !== undefined) { powerSaveBlocker.stop(blocker); blocker = undefined; }
      } });
      connection = await service.listen();
      await store.write('connection.json', JSON.stringify(connection));
      ipcMain.handle('call-desk:session', event => {
        if (!event.senderFrame?.url.startsWith(connection.origin + '/')) throw new Error('Unknown window.');
        return { ...connection, version: app.getVersion(), mcpExecutable: process.execPath,
          mcpHost: path.join(process.resourcesPath, 'mcp-host.cjs'), connectionFile: path.join(directory, 'connection.json'), development: !app.isPackaged };
      });
      window = new BrowserWindow({ width: 1360, height: 900, minWidth: 980, minHeight: 680,
        title: 'Call Desk', backgroundColor: '#10151f', autoHideMenuBar: true, icon: path.join(__dirname, '../assets/icon.ico'),
        webPreferences: { preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: true },
      });
      window.webContents.session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
      window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
      window.webContents.on('will-navigate', (event, target) => { if (new URL(target).origin !== connection.origin) event.preventDefault(); });
      await window.loadURL(connection.origin);
    }).catch(error => { dialog.showErrorBox('Call Desk could not start', error.message); app.exit(1); });
    app.on('window-all-closed', () => app.quit());
    app.on('before-quit', event => {
      if (!service || closing) return;
      event.preventDefault();
      closing = true;
      service.close().finally(async () => {
        await fs.unlink(path.join(app.getPath('userData'), 'connection.json')).catch(() => {});
        app.quit();
      });
    });
  }
}
