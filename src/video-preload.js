const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('videoHost', {
  subscribe: (handler) => ipcRenderer.on('video:command', (_evt, action, data) => handler(action, data)),
  report: (state) => ipcRenderer.send('video:report', state),
});
