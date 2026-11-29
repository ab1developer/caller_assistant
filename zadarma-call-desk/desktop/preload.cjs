const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('callDesk', Object.freeze({ session: () => ipcRenderer.invoke('call-desk:session') }));
