const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('mini', {
  command: (name, value) => ipcRenderer.send('mini:command', name, value),
  seek: (ratio) => ipcRenderer.send('mini:seek', ratio),
  volume: (level) => ipcRenderer.send('mini:volume', level),
  hover: (inside) => ipcRenderer.send('mini:hover', Boolean(inside)),
  resize: (phase, width) => ipcRenderer.send('mini:resize', phase, width),
  library: () => ipcRenderer.invoke('music:library'),
  collection: (provider, id, offset) => ipcRenderer.invoke('music:collection', provider, id, offset),
  lyrics: (track) => ipcRenderer.invoke('music:lyrics', track),
  onState: (callback) => ipcRenderer.on('mini:state', (_event, state) => callback(state)),
  onQueue: (callback) => ipcRenderer.on('mini:queue', (_event, queue) => callback(queue)),
  onVisible: (callback) => ipcRenderer.on('flyout:visible', (_event, visible) => callback(visible)),
});
