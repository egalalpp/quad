const { app, BrowserWindow, Menu, Tray, clipboard, ipcMain, nativeImage, protocol, session, shell } = require('electron');
const path = require('node:path');
const discord = require('./discord-rpc');
const downloads = require('./downloads');
const lyrics = require('./lyrics');
const miniPlayer = require('./mini-player');
const playlists = require('./playlists');
const updater = require('./updater');
const { planned, scopeOf, services } = require('./providers');
const wave = require('./wave/service');

const isMac = process.platform === 'darwin';

// Свой адрес для скачанных файлов: с обычным file:// эквалайзер получил бы тишину.
protocol.registerSchemesAsPrivileged([{
  scheme: downloads.FILE_SCHEME,
  privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, corsEnabled: true },
}]);

const trackSources = {
  ...Object.fromEntries(services.map((provider) => [provider.id, provider])),
  quad: playlists,
  downloads,
};

function providerById(id) {
  if (!Object.hasOwn(trackSources, id)) throw new Error(`Неизвестный сервис: ${id}`);
  return trackSources[id];
}

function shuffled(list) {
  const copy = [...list];
  for (let i = copy.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

// Без этого заголовка эквалайзер получал бы тишину, а цвет обложки нельзя было бы прочитать:
// браузер не отдаёт в обработку данные с чужого домена, если сервер явно этого не разрешил.
function allowAudioProcessing() {
  session.defaultSession.webRequest.onHeadersReceived(
    { urls: services.flatMap((provider) => provider.mediaHosts) },
    (details, callback) => {
      if (details.resourceType !== 'media' && details.resourceType !== 'image') {
        callback({});
        return;
      }
      const headers = Object.fromEntries(
        Object.entries(details.responseHeaders)
          .filter(([name]) => name.toLowerCase() !== 'access-control-allow-origin'),
      );
      callback({ responseHeaders: { ...headers, 'Access-Control-Allow-Origin': ['*'] } });
    },
  );
}

let mainWindow = null;
let tray = null;
let quitting = false;
let closeToTray = true;
let lastMiniState = null;
let trayKey = '';

function showMainWindow() {
  if (!mainWindow) {
    createWindow();
    return;
  }
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

function updateTrayMenu() {
  if (!tray) return;
  const track = lastMiniState?.track;
  const playing = Boolean(lastMiniState?.playing);
  tray.setToolTip(track ? `${track.title} — ${track.artists}` : 'Quad');
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: 'Открыть Quad', click: showMainWindow },
    { type: 'separator' },
    { label: playing ? 'Пауза' : 'Играть', enabled: Boolean(track), click: () => miniCommand('toggle') },
    { label: 'Предыдущий трек', enabled: Boolean(track), click: () => miniCommand('prev') },
    { label: 'Следующий трек', enabled: Boolean(track), click: () => miniCommand('next') },
    { type: 'separator' },
    {
      label: 'Мини-плеер',
      type: 'checkbox',
      checked: miniPlayer.isOpen(),
      click: () => miniCommand('toggle-mini'),
    },
    { type: 'separator' },
    {
      label: 'Выйти',
      click: () => {
        quitting = true;
        app.quit();
      },
    },
  ]));
}

// Меню трея пересобирается только при смене трека, паузы или мини-плеера, а не на каждый шаг прогресса.
function refreshTray() {
  if (!tray) return;
  const track = lastMiniState?.track;
  const playing = Boolean(lastMiniState?.playing);
  const key = `${track?.title ?? ''}|${track?.artists ?? ''}|${playing}|${miniPlayer.isOpen()}`;
  if (key === trayKey) return;
  trayKey = key;
  updateTrayMenu();
}

function createTray() {
  if (isMac || tray) return;
  const icon = nativeImage.createFromPath(path.join(__dirname, '..', 'assets', 'icon.ico'));
  tray = new Tray(icon);
  tray.on('click', showMainWindow);
  trayKey = '';
  refreshTray();
}

function createWindow() {
  const win = new BrowserWindow({
    width: 1100,
    height: 720,
    minWidth: 760,
    minHeight: 480,
    backgroundColor: '#000000',
    icon: path.join(__dirname, '..', 'assets', 'icon.ico'),
    show: false,

    // На Mac кнопки окна системные, поверх нашего содержимого. В остальных системах они свои.
    ...(isMac
      ? { titleBarStyle: 'hiddenInset', trafficLightPosition: { x: 16, y: 14 } }
      : { frame: false }),

    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
    },
  });

  const sendMaximized = () => win.webContents.send('window:maximized', win.isMaximized());
  win.on('maximize', sendMaximized);
  win.on('unmaximize', sendMaximized);

  // На Mac и при включённом трее крестик только прячет окно: музыка и мини-плеер работают дальше.
  win.on('close', (event) => {
    if ((isMac || closeToTray) && !quitting) {
      event.preventDefault();
      win.hide();
    }
  });
  win.on('closed', () => {
    mainWindow = null;
    miniPlayer.close();
  });

  win.once('ready-to-show', () => win.show());
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  mainWindow = win;
}

function senderWindow(event) {
  return BrowserWindow.fromWebContents(event.sender);
}

ipcMain.on('window:minimize', (event) => senderWindow(event).minimize());
ipcMain.on('window:close', (event) => senderWindow(event).close());
ipcMain.on('window:close-to-tray', (_event, on) => {
  closeToTray = Boolean(on);
});
ipcMain.on('window:toggle-maximize', (event) => {
  const win = senderWindow(event);
  if (win.isMaximized()) win.unmaximize();
  else win.maximize();
});

ipcMain.handle('music:accounts', async () => [
  ...await Promise.all(services.map(async (provider) => ({
    id: provider.id,
    name: provider.name,
    ...(await provider.status()),
  }))),
  ...planned.map((service) => ({ ...service, planned: true, connected: false })),
]);

ipcMain.handle('music:connect', (event, id) => providerById(id).login(senderWindow(event)));
ipcMain.handle('music:disconnect', (_event, id) => providerById(id).logout());
ipcMain.handle('music:stream', async (_event, id, trackId) => (
  await downloads.localStream(id, trackId) ?? providerById(id).streamUrl(trackId)
));

// Сначала текст самого сервиса, а если его нет или он не загрузился, то запасной источник.
async function lyricsOf(track) {
  if (track.lyrics) {
    try {
      return await providerById(track.provider).lyrics(track.id, track.lyrics);
    } catch {
      // Идём дальше, к запасному источнику.
    }
  }
  return lyrics.find(track);
}

ipcMain.handle('music:lyrics', (_event, track) => lyricsOf(track));

ipcMain.handle('music:collection', (_event, id, collectionId, offset) => (
  providerById(id).collection(collectionId, offset)
));

async function connectedProviders() {
  const flags = await Promise.all(services.map((provider) => provider.isConnected()));
  return services.filter((_provider, index) => flags[index]);
}

// Спрашивает выбранный сервис или все подключённые и падает, только если не ответил ни один.
async function fromConnected(ask, source) {
  const connected = scopeOf(await connectedProviders(), source);
  const results = await Promise.allSettled(connected.map(ask));
  const found = results.filter((result) => result.status === 'fulfilled');
  if (connected.length > 0 && found.length === 0) throw results[0].reason;
  return found.flatMap((result) => result.value);
}

ipcMain.handle('music:search', async (_event, text, source) => {
  const results = await fromConnected(async (provider) => [await provider.search(text)], source);
  return {
    best: results.find((result) => result.best)?.best ?? null,
    tracks: results.flatMap((result) => result.tracks),
    artists: results.flatMap((result) => result.artists),
    albums: results.flatMap((result) => result.albums),
  };
});

let adopted = null;

ipcMain.handle('music:library', async () => {
  adopted ??= downloads.adopt((text) => fromConnected(async (provider) => (await provider.search(text)).tracks));
  await adopted;

  const remote = await fromConnected((provider) => provider.library());
  return [
    ...remote.filter((collection) => collection.id === 'liked'),
    await downloads.library(),
    ...remote.filter((collection) => collection.id !== 'liked'),
    ...(await playlists.library()),
  ];
});

ipcMain.handle('music:liked-keys', () => fromConnected(async (provider) => (
  (await provider.likedIds()).map((trackId) => `${provider.id}:${trackId}`)
)));
ipcMain.handle('music:set-liked', async (_event, id, trackId, liked) => {
  await providerById(id).setLiked(trackId, liked);
  wave.forgetTaste();
});

ipcMain.handle('wave:next', async (_event, options) => wave.next(await connectedProviders(), options));
ipcMain.handle('wave:event', (_event, track, type, heard) => wave.recordEvent(track, type, heard));
ipcMain.handle('wave:similar', async (_event, track, count, exclude) => (
  wave.similar(await connectedProviders(), track, count, exclude)
));
ipcMain.handle('wave:genres', async (_event, source) => wave.topGenres(await connectedProviders(), source));
ipcMain.handle('wave:dislike', (_event, track) => wave.dislike(track));
ipcMain.handle('wave:undislike', (_event, key) => wave.undislike(key));
ipcMain.handle('wave:dislikes', () => wave.dislikes());

ipcMain.on('app:version', (event) => {
  event.returnValue = app.getVersion();
});
ipcMain.handle('update:check', () => updater.check());
ipcMain.handle('update:install', (event) => updater.install((share) => {
  event.sender.send('update:progress', share);
}));
ipcMain.on('update:open-page', () => updater.openPage());

ipcMain.handle('downloads:folder', () => downloads.folder());
ipcMain.handle('downloads:choose', (event) => downloads.chooseFolder(senderWindow(event)));
ipcMain.handle('downloads:open', () => downloads.openFolder());
ipcMain.handle('downloads:save', async (_event, track) => {
  const [stream, text] = await Promise.all([
    providerById(track.provider).streamUrl(track.id),
    lyricsOf(track).catch(() => null),
  ]);
  return downloads.save(track, stream, text);
});
ipcMain.handle('downloads:is-saved', (_event, track) => downloads.isSaved(track));

ipcMain.handle('playlists:list', () => playlists.load());
ipcMain.handle('playlists:create', (_event, title) => playlists.create(title));
ipcMain.handle('playlists:remove', (_event, id) => playlists.remove(id));
ipcMain.handle('playlists:toggle', (_event, id, track) => playlists.toggleTrack(id, track));
ipcMain.handle('playlists:reorder', (_event, id, keys) => playlists.reorder(id, keys));

// Мини-плеер: главное окно присылает состояние и очередь, нажатия уходят обратно в него.
function miniCommand(command, value) {
  if (!mainWindow) return;
  if (command === 'show') {
    showMainWindow();
    return;
  }
  if (command === 'open-view') {
    showMainWindow();
    mainWindow.webContents.send('mini:command', command, value);
    return;
  }
  mainWindow.webContents.send('mini:command', command, value);
}

ipcMain.handle('mini:toggle', (_event, on, width) => {
  if (on) miniPlayer.open(miniCommand, width);
  else miniPlayer.close();
  refreshTray();
  return miniPlayer.isOpen();
});
ipcMain.on('mini:state', (_event, state) => {
  lastMiniState = state;
  miniPlayer.update(state);
  discord.update(state);
  refreshTray();
});
ipcMain.on('mini:queue', (_event, queue) => miniPlayer.updateQueue(queue));

discord.setStatusListener((st) => {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('discord:status', st);
});
ipcMain.handle('discord:configure', (_event, options) => discord.configure(options));
ipcMain.handle('discord:status', () => discord.status());
ipcMain.on('discord:open-portal', () => shell.openExternal('https://discord.com/developers/applications'));

ipcMain.handle('app:copy', (_event, text) => {
  if (typeof text !== 'string' || text.length > 2000) throw new Error('Нечего копировать');
  clipboard.writeText(text);
});

ipcMain.handle('music:artist', (_event, id, artistId) => providerById(id).artist(artistId));

// Треки всех аккаунтов перемешиваются между собой, а не идут блоками по сервисам.
ipcMain.handle('music:random', async (_event, count) => {
  const skip = new Set(await wave.dislikedKeys());
  return shuffled(await fromConnected((provider) => provider.randomTracks(count, skip)));
});

// То же, что выше, но уже сыгравшие в этом миксе треки не возвращаются.
ipcMain.handle('music:mix', async (_event, count, played) => {
  const skip = new Set([...played, ...(await wave.dislikedKeys())]);
  return shuffled(await fromConnected((provider) => provider.randomTracks(count, skip)));
});

// Кэш обложек на видеокарте: на экране их меньше чем на 40 МБ, а без предела он раздувается до сотен.
app.commandLine.appendSwitch('force-gpu-mem-discardable-limit-mb', '96');

app.setAppUserModelId('com.quad.player');

// На Mac без меню перестают работать Cmd+Q, Cmd+H и копирование с вставкой.
Menu.setApplicationMenu(isMac
  ? Menu.buildFromTemplate([{ role: 'appMenu' }, { role: 'editMenu' }, { role: 'windowMenu' }])
  : null);

// Повторный запуск программы просто поднимает уже открытое (или спрятанное в трей) окно.
const hasLock = app.requestSingleInstanceLock();
if (!hasLock) {
  app.quit();
} else {
  app.on('second-instance', showMainWindow);

  app.whenReady().then(() => {
    protocol.handle(downloads.FILE_SCHEME, downloads.serveFile);
    allowAudioProcessing();
    createTray();
    createWindow();
    app.on('activate', showMainWindow);
  });
}

app.on('before-quit', () => {
  quitting = true;
  miniPlayer.close();
  discord.destroy();
  tray?.destroy();
  tray = null;
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin' && (!closeToTray || quitting)) app.quit();
});
