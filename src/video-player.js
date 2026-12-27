const { BrowserWindow, ipcMain, session, shell } = require('electron');
const path = require('node:path');
const youtube = require('./providers/youtube');

let current = null;
const partition = 'quad-youtube-player';

function close() {
  const item = current;
  current = null;
  if (item && !item.win.isDestroyed()) item.win.destroy();
}

function install(getMain) {
  ipcMain.handle('video:open', (event, videoId, token, position, volume) => {
    const parent = getMain();
    if (!parent || event.sender !== parent.webContents || !youtube.valid(videoId) || typeof token !== 'string') {
      throw new Error('Недоступный источник');
    }
    close();
    const browser = session.fromPartition(partition);
    browser.setPermissionRequestHandler((_contents, _permission, respond) => respond(false));
    browser.webRequest.onBeforeSendHeaders({ urls: ['https://www.youtube.com/embed/*'] }, (details, callback) => {
      callback({ requestHeaders: { ...details.requestHeaders, Referer: 'https://com.quad.player/' } });
    });
    const win = new BrowserWindow({
      width: 640, height: 396, minWidth: 404, minHeight: 300, backgroundColor: '#000000',
      title: 'YouTube Music · Quad', show: false, autoHideMenuBar: true,
      webPreferences: {
        partition, preload: path.join(__dirname, 'video-preload.js'),
        sandbox: true, contextIsolation: true, nodeIntegration: false,
      },
    });
    const notify = (data) => {
      if (!parent.isDestroyed()) parent.webContents.send('video:state', { ...data, token });
    };
    current = { win, notify };
    win.webContents.setWindowOpenHandler(({ url }) => {
      try {
        const target = new URL(url);
        if (target.protocol === 'https:' && ['www.youtube.com', 'music.youtube.com'].includes(target.hostname)) {
          shell.openExternal(target.href).catch(() => {});
        }
      } catch { /* Не открываем неизвестный протокол. */ }
      return { action: 'deny' };
    });
    win.webContents.on('will-navigate', (evt) => evt.preventDefault());
    win.once('ready-to-show', () => {
      if (current?.win !== win || win.isDestroyed()) return;
      win.show();
      win.webContents.send('video:command', 'open', { videoId, position, volume });
    });
    const pause = () => {
      if (!win.isDestroyed()) win.webContents.send('video:command', 'pause');
    };
    win.on('hide', pause);
    win.on('minimize', pause);
    win.on('closed', () => {
      if (current?.win !== win) return;
      current = null;
      notify({ paused: true, closed: true });
    });
    return win.loadFile(path.join(__dirname, 'renderer', 'video.html')).catch(() => {
      if (current?.win !== win) return;
      close();
      throw new Error('Не удалось открыть YouTube');
    });
  });
  ipcMain.on('video:command', (event, command, value) => {
    if (event.sender !== getMain()?.webContents || !current) return;
    if (command === 'close') { close(); return; }
    if (!['play', 'pause', 'seek', 'volume'].includes(command)) return;
    const { win } = current;
    if (command === 'play') {
      if (win.isMinimized()) win.restore();
      win.show();
    }
    win.webContents.send('video:command', command, value);
  });
  ipcMain.on('video:report', (event, state) => {
    if (!current || event.sender !== current.win.webContents || event.senderFrame !== event.sender.mainFrame) return;
    current.notify({
      paused: Boolean(state.paused), ended: Boolean(state.ended), error: Boolean(state.error),
      duration: Number(state.duration), currentTime: Number(state.currentTime),
    });
  });
}
module.exports = { install, close };
