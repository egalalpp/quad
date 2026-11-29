// Мини-плеер на панели задач Windows и всплывающая карточка над ним при наведении.
// Оба окна прозрачные и независимые, но через GWLP_HWNDPARENT привязаны к Shell_TrayWnd
// как к владельцу (owner, не SetParent): Windows сам держит их строго поверх панели задач
// на том же кадре даже при кликах по иконкам панели — без мигания и пропаданий.
const { BrowserWindow, screen } = require('electron');
const path = require('node:path');

const DEFAULT_WIDTH = 372;
const MIN_WIDTH = 38;
const MAX_WIDTH = 440;
const HEIGHT = 38;
const LEFT = 12;
const FLYOUT_WIDTH = 372;
const FLYOUT_HEIGHT = 442;
const FLYOUT_GAP = 6;

const SYNC_EVERY = 220;
const HOVER_OPEN_MS = 120;
const HOVER_CLOSE_MS = 260;
const HOVER_CHECK_MS = 90;
const FLYOUT_HIDE_MS = 150;

const GWLP_HWNDPARENT = -8;
const GWL_EXSTYLE = -20;
const WS_EX_TOPMOST = 0x00000008;
const WS_EX_TOOLWINDOW = 0x00000080;
const WS_EX_APPWINDOW = 0x00040000;
const WS_EX_NOACTIVATE = 0x08000000;
const GW_HWNDPREV = 3;
const HWND_TOPMOST = -1;
const SWP_NOSIZE = 0x0001;
const SWP_NOMOVE = 0x0002;
const SWP_NOACTIVATE = 0x0010;

// Системные окна рабочего стола и панели: поверх них мини-плеер остаётся на месте.
const SHELL_CLASSES = new Set([
  'Shell_TrayWnd',
  'Shell_SecondaryTrayWnd',
  'Progman',
  'WorkerW',
  'Windows.UI.Core.CoreWindow',
  'XamlExplorerHostIslandWindow',
]);

let win = null;
let flyout = null;
let commandHandler = null;
let native = null;
let syncTimer = 0;
let hoverOpenTimer = 0;
let hoverTrackTimer = 0;
let flyoutHideTimer = 0;
let lastState = null;
let lastQueue = null;
let lastPosition = null;
let lastBarTop = null;
let currentWidth = DEFAULT_WIDTH;
let resizing = false;
let ownedTray = 0;
let flyoutOwnedTray = 0;
let ready = false;
let flyoutReady = false;
let flyoutShown = false;
let outsideSince = 0;

function loadNative() {
  if (native !== null) return native;
  native = false;
  if (process.platform !== 'win32') return native;
  try {
    const koffi = require('koffi');
    const user32 = koffi.load('user32.dll');
    const RECT = koffi.struct('RECT', { left: 'long', top: 'long', right: 'long', bottom: 'long' });
    native = {
      FindWindowW: user32.func('intptr __stdcall FindWindowW(str16, str16)'),
      GetForegroundWindow: user32.func('intptr __stdcall GetForegroundWindow()'),
      GetClassNameW: user32.func('int __stdcall GetClassNameW(intptr, _Out_ uint16*, int)'),
      GetWindow: user32.func('intptr __stdcall GetWindow(intptr, uint)'),
      IsWindow: user32.func('bool __stdcall IsWindow(intptr)'),
      IsWindowVisible: user32.func('bool __stdcall IsWindowVisible(intptr)'),
      GetWindowRect: user32.func('bool __stdcall GetWindowRect(intptr, _Out_ RECT*)'),
      SetWindowPos: user32.func('bool __stdcall SetWindowPos(intptr, intptr, int, int, int, int, uint)'),
      GetWindowLongPtrW: user32.func('intptr __stdcall GetWindowLongPtrW(intptr, int)'),
      SetWindowLongPtrW: user32.func('intptr __stdcall SetWindowLongPtrW(intptr, int, intptr)'),
    };
  } catch (error) {
    console.error('Мини-плеер: не удалось подключить функции Windows', error);
  }
  return native;
}

function handleOf(window) {
  const buffer = window.getNativeWindowHandle();
  return buffer.length === 8 ? Number(buffer.readBigUInt64LE()) : buffer.readUInt32LE();
}

function applyStyles(window, tray) {
  const api = loadNative();
  if (!api || !window || window.isDestroyed()) return 0;
  const hwnd = handleOf(window);
  const style = Number(api.GetWindowLongPtrW(hwnd, GWL_EXSTYLE));
  const next = ((style & ~WS_EX_APPWINDOW) | WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE | WS_EX_TOPMOST) >>> 0;
  api.SetWindowLongPtrW(hwnd, GWL_EXSTYLE, next);
  if (tray && api.IsWindow(tray)) {
    api.SetWindowLongPtrW(hwnd, GWLP_HWNDPARENT, tray);
    api.SetWindowPos(hwnd, HWND_TOPMOST, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE);
    return tray;
  }
  return 0;
}

function clearOwner(window) {
  const api = loadNative();
  if (!api || !window || window.isDestroyed()) return;
  try {
    api.SetWindowLongPtrW(handleOf(window), GWLP_HWNDPARENT, 0);
  } catch {
    // Окно уже закрывается.
  }
}

// Полноэкранная игра или видео накрывают основной монитор целиком вместе с областью панели.
function isFullscreen(api, display) {
  const fg = Number(api.GetForegroundWindow());
  if (!fg || !api.IsWindowVisible(fg)) return false;

  const buffer = new Uint16Array(128);
  const length = api.GetClassNameW(fg, buffer, buffer.length);
  const className = length > 0 ? Buffer.from(buffer.buffer, 0, length * 2).toString('utf16le') : '';
  if (SHELL_CLASSES.has(className)) return false;

  const rect = {};
  if (!api.GetWindowRect(fg, rect)) return false;
  const monitor = screen.dipToScreenRect(win, display.bounds);
  return rect.left <= monitor.x
    && rect.top <= monitor.y
    && rect.right >= monitor.x + monitor.width
    && rect.bottom >= monitor.y + monitor.height;
}

// Идёт вверх по порядку окон от нашего окна: если выше нашлась панель задач, значит она его накрыла.
function isBehind(api, child, target) {
  let current = Number(api.GetWindow(child, GW_HWNDPREV));
  for (let steps = 0; current && steps < 500; steps += 1) {
    if (current === target) return true;
    current = Number(api.GetWindow(current, GW_HWNDPREV));
  }
  return false;
}

function fallbackPosition(display) {
  const { bounds, workArea } = display;
  const barHeight = (bounds.y + bounds.height) - (workArea.y + workArea.height) || 48;
  const barTop = bounds.y + bounds.height - barHeight;
  return {
    pos: { x: bounds.x + LEFT, y: barTop + Math.round((barHeight - HEIGHT) / 2) },
    barTop,
  };
}

// Возвращает координаты мини-плеера на панели или null, если сейчас его лучше спрятать.
function targetPosition() {
  const display = screen.getPrimaryDisplay();
  const api = loadNative();
  if (!api || !win) return { ...fallbackPosition(display), tray: 0 };

  if (isFullscreen(api, display)) return { pos: null, barTop: null, tray: 0 };

  const tray = Number(api.FindWindowW('Shell_TrayWnd', null));
  if (!tray) return { ...fallbackPosition(display), tray: 0 };
  if (!api.IsWindowVisible(tray)) return { pos: null, barTop: null, tray };

  const rect = {};
  if (!api.GetWindowRect(tray, rect)) return { ...fallbackPosition(display), tray };
  const bar = screen.screenToDipRect(win, {
    x: rect.left,
    y: rect.top,
    width: rect.right - rect.left,
    height: rect.bottom - rect.top,
  });

  // При автоскрытии панель уезжает за нижний край экрана.
  if (bar.height < 20 || bar.y >= display.bounds.y + display.bounds.height - 4) {
    return { pos: null, barTop: null, tray };
  }
  return {
    pos: {
      x: bar.x + LEFT,
      y: bar.y + Math.round((bar.height - HEIGHT) / 2),
    },
    barTop: bar.y,
    tray,
  };
}

function flyoutBounds() {
  const display = screen.getPrimaryDisplay();
  const x = lastPosition?.x ?? (display.bounds.x + LEFT);
  const barTop = lastBarTop ?? (display.bounds.y + display.bounds.height - 48);
  const y = Math.max(display.bounds.y + 8, barTop - FLYOUT_HEIGHT - FLYOUT_GAP);
  return { x, y, width: FLYOUT_WIDTH, height: FLYOUT_HEIGHT };
}

function attachIpc(window) {
  window.webContents.ipc.on('mini:command', (_event, command, value) => commandHandler?.(command, value));
  window.webContents.ipc.on('mini:seek', (_event, ratio) => commandHandler?.('seek', ratio));
  window.webContents.ipc.on('mini:volume', (_event, level) => commandHandler?.('volume', level));
  window.webContents.ipc.on('mini:hover', (_event, inside) => onHover(inside));
  window.webContents.ipc.on('mini:resize', (_event, phase, width) => onResize(phase, width));
}

function clampWidth(value) {
  const num = Number(value);
  if (!Number.isFinite(num)) return DEFAULT_WIDTH;
  return Math.max(MIN_WIDTH, Math.min(MAX_WIDTH, Math.round(num)));
}

function applyWindowWidth(width) {
  const next = clampWidth(width);
  if (!win || win.isDestroyed()) return;
  const pos = lastPosition ?? fallbackPosition(screen.getPrimaryDisplay()).pos;
  // На Windows setBounds с resizable: false иногда зажимает ширину, поэтому временно разрешаем.
  win.setResizable(true);
  win.setMinimumSize(MIN_WIDTH, HEIGHT);
  win.setMaximumSize(MAX_WIDTH, HEIGHT);
  win.setBounds({ x: pos.x, y: pos.y, width: next, height: HEIGHT });
  win.setResizable(false);
}

// Во время перетаскивания окно один раз расширяется до MAX_WIDTH (справа оно полностью прозрачное),
// а сама плашка плавно анимируется внутри по CSS без дёргания ОС-окна и пересоздания буферов GPU.
// После завершения анимации окно один раз сжимается ровно до итоговой ширины.
function onResize(phase, width) {
  if (!win || win.isDestroyed()) return;
  if (phase === 'expand') {
    resizing = true;
    hideFlyout(true);
    applyWindowWidth(MAX_WIDTH);
    return;
  }
  if (phase === 'commit') {
    resizing = false;
    currentWidth = clampWidth(width);
    applyWindowWidth(currentWidth);
    commandHandler?.('mini-width', currentWidth);
  }
}

function ensureFlyout() {
  if (flyout && !flyout.isDestroyed()) return flyout;
  flyoutReady = false;
  flyoutOwnedTray = 0;
  const bounds = flyoutBounds();

  flyout = new BrowserWindow({
    ...bounds,
    show: false,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    skipTaskbar: true,
    focusable: false,
    hasShadow: false,
    alwaysOnTop: true,
    webPreferences: {
      preload: path.join(__dirname, 'mini-preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  attachIpc(flyout);
  flyout.loadFile(path.join(__dirname, 'renderer', 'flyout.html'));
  flyout.webContents.once('did-finish-load', () => {
    if (!flyout || flyout.isDestroyed()) return;
    flyoutReady = true;
    flyoutOwnedTray = applyStyles(flyout, ownedTray);
    if (lastState) flyout.webContents.send('mini:state', lastState);
    if (lastQueue) flyout.webContents.send('mini:queue', lastQueue);
    if (flyoutShown) presentFlyout();
  });
  flyout.on('closed', () => {
    flyout = null;
    flyoutReady = false;
    flyoutShown = false;
    flyoutOwnedTray = 0;
  });
  return flyout;
}

function presentFlyout() {
  if (!flyout || flyout.isDestroyed() || !flyoutReady || !win || !win.isVisible()) return;
  clearTimeout(flyoutHideTimer);
  const bounds = flyoutBounds();
  flyout.setBounds(bounds);
  if (ownedTray && flyoutOwnedTray !== ownedTray) {
    flyoutOwnedTray = applyStyles(flyout, ownedTray);
  }
  if (!flyout.isVisible()) {
    flyout.setAlwaysOnTop(true, 'screen-saver');
    flyout.showInactive();
  }
  const api = loadNative();
  if (api && ownedTray) {
    api.SetWindowPos(handleOf(flyout), HWND_TOPMOST, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE);
  }
  if (lastState) flyout.webContents.send('mini:state', lastState);
  if (lastQueue) flyout.webContents.send('mini:queue', lastQueue);
  flyout.webContents.send('flyout:visible', true);
}

function hideFlyout(immediate = false) {
  clearTimeout(hoverOpenTimer);
  clearInterval(hoverTrackTimer);
  hoverTrackTimer = 0;
  flyoutShown = false;
  outsideSince = 0;
  if (!flyout || flyout.isDestroyed()) return;
  clearTimeout(flyoutHideTimer);
  if (immediate || !flyout.isVisible()) {
    if (flyout.isVisible()) flyout.hide();
    return;
  }
  flyout.webContents.send('flyout:visible', false);
  flyoutHideTimer = setTimeout(() => {
    if (!flyoutShown && flyout && !flyout.isDestroyed() && flyout.isVisible()) {
      flyout.hide();
    }
  }, FLYOUT_HIDE_MS);
}

// Пока карточка открыта, проверяем реальные координаты курсора: так переход через зазор
// между панелью задач и карточкой никогда не закрывает её случайно.
function isCursorInHoverZone() {
  if (!win || win.isDestroyed() || !win.isVisible()) return false;
  const cursor = screen.getCursorScreenPoint();
  const miniBox = win.getBounds();
  const flyBox = flyoutBounds();
  const margin = 8;
  const left = Math.min(miniBox.x, flyBox.x) - margin;
  const right = Math.max(miniBox.x + miniBox.width, flyBox.x + flyBox.width) + margin;
  const top = flyBox.y - margin;
  const bottom = miniBox.y + miniBox.height + margin;
  return cursor.x >= left && cursor.x <= right && cursor.y >= top && cursor.y <= bottom;
}

function startHoverWatch() {
  clearInterval(hoverTrackTimer);
  outsideSince = 0;
  hoverTrackTimer = setInterval(() => {
    if (!flyoutShown) {
      clearInterval(hoverTrackTimer);
      hoverTrackTimer = 0;
      return;
    }
    if (isCursorInHoverZone()) {
      outsideSince = 0;
      return;
    }
    if (outsideSince === 0) {
      outsideSince = Date.now();
    } else if (Date.now() - outsideSince >= HOVER_CLOSE_MS) {
      hideFlyout(false);
    }
  }, HOVER_CHECK_MS);
}

function onHover(inside) {
  if (!win || win.isDestroyed() || !ready || resizing) return;
  if (!inside) return;
  clearTimeout(flyoutHideTimer);
  if (flyoutShown) {
    outsideSince = 0;
    presentFlyout();
    startHoverWatch();
    return;
  }
  clearTimeout(hoverOpenTimer);
  hoverOpenTimer = setTimeout(() => {
    if (!win || win.isDestroyed() || !win.isVisible()) return;
    if (!isCursorInHoverZone()) return;
    flyoutShown = true;
    commandHandler?.('flyout-open');
    ensureFlyout();
    presentFlyout();
    startHoverWatch();
  }, HOVER_OPEN_MS);
}

function sync(forceBounds = false) {
  if (!win || win.isDestroyed() || !ready) return;
  const { pos, barTop, tray } = targetPosition();

  if (!pos) {
    hideFlyout(true);
    if (win.isVisible()) win.hide();
    return;
  }

  lastBarTop = barTop;

  // При первом показе и после перезапуска проводника привязываем owner к Shell_TrayWnd.
  if (tray && tray !== ownedTray) {
    ownedTray = applyStyles(win, tray);
    if (flyout && !flyout.isDestroyed() && flyoutReady) {
      flyoutOwnedTray = applyStyles(flyout, tray);
    }
  }

  if (forceBounds) {
    lastPosition = pos;
    if (!resizing) applyWindowWidth(currentWidth);
    if (flyoutShown && flyout && !flyout.isDestroyed() && flyout.isVisible()) {
      flyout.setBounds(flyoutBounds());
    }
  } else if (!resizing && (!lastPosition || lastPosition.x !== pos.x || lastPosition.y !== pos.y)) {
    win.setPosition(pos.x, pos.y);
    lastPosition = pos;
    if (flyoutShown && flyout && !flyout.isDestroyed() && flyout.isVisible()) {
      flyout.setBounds(flyoutBounds());
    }
  }

  if (!win.isVisible()) {
    win.setAlwaysOnTop(true, 'screen-saver');
    win.showInactive();
  }

  // Страховка на случай Win+D или сброса Z-порядка самой системой.
  const api = loadNative();
  if (api && tray) {
    const hwnd = handleOf(win);
    if (isBehind(api, hwnd, tray)) {
      api.SetWindowPos(hwnd, HWND_TOPMOST, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE);
    }
    if (flyoutShown && flyout && !flyout.isDestroyed() && flyout.isVisible()) {
      const fhwnd = handleOf(flyout);
      if (isBehind(api, fhwnd, tray)) {
        api.SetWindowPos(fhwnd, HWND_TOPMOST, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE);
      }
    }
  }
}

function onDisplayChange() {
  sync(true);
}

function showWhenReady() {
  if (!win || win.isDestroyed() || ready) return;
  ready = true;
  ownedTray = 0;
  win.setAlwaysOnTop(true, 'screen-saver');
  sync(true);
  if (lastState) win.webContents.send('mini:state', lastState);
  // Карточку готовим заранее в фоне, чтобы первое наведение открывалось мгновенно.
  ensureFlyout();
  clearInterval(syncTimer);
  syncTimer = setInterval(() => sync(false), SYNC_EVERY);
}

function open(onCommand, initialWidth) {
  commandHandler = onCommand;
  if (win) return;
  ready = false;
  resizing = false;
  currentWidth = clampWidth(initialWidth);
  lastPosition = null;
  lastBarTop = null;
  ownedTray = 0;
  const initial = fallbackPosition(screen.getPrimaryDisplay());

  win = new BrowserWindow({
    x: initial.pos.x,
    y: initial.pos.y,
    width: currentWidth,
    height: HEIGHT,
    minWidth: MIN_WIDTH,
    maxWidth: MAX_WIDTH,
    show: false,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    skipTaskbar: true,
    focusable: false,
    hasShadow: false,
    alwaysOnTop: true,
    webPreferences: {
      preload: path.join(__dirname, 'mini-preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  attachIpc(win);
  win.loadFile(path.join(__dirname, 'renderer', 'mini.html'));
  win.once('ready-to-show', showWhenReady);
  win.webContents.once('did-finish-load', () => {
    showWhenReady();
    if (win && !win.isDestroyed() && lastState) win.webContents.send('mini:state', lastState);
  });
  win.on('closed', () => {
    screen.removeListener('display-metrics-changed', onDisplayChange);
    clearInterval(syncTimer);
    clearTimeout(hoverOpenTimer);
    clearInterval(hoverTrackTimer);
    clearTimeout(flyoutHideTimer);
    if (flyout && !flyout.isDestroyed()) {
      clearOwner(flyout);
      flyout.destroy();
    }
    win = null;
    flyout = null;
    ready = false;
    flyoutReady = false;
    flyoutShown = false;
    lastPosition = null;
    ownedTray = 0;
    flyoutOwnedTray = 0;
  });
  screen.on('display-metrics-changed', onDisplayChange);
}

function close() {
  screen.removeListener('display-metrics-changed', onDisplayChange);
  clearInterval(syncTimer);
  clearTimeout(hoverOpenTimer);
  clearInterval(hoverTrackTimer);
  clearTimeout(flyoutHideTimer);
  resizing = false;
  if (flyout && !flyout.isDestroyed()) {
    clearOwner(flyout);
    flyout.destroy();
  }
  if (win && !win.isDestroyed()) {
    clearOwner(win);
    win.destroy();
  }
  win = null;
  flyout = null;
  ready = false;
  flyoutReady = false;
  flyoutShown = false;
  lastPosition = null;
  ownedTray = 0;
  flyoutOwnedTray = 0;
}

function update(state) {
  lastState = state;
  if (win && !win.isDestroyed()) win.webContents.send('mini:state', state);
  if (flyoutShown && flyout && !flyout.isDestroyed() && flyoutReady) {
    flyout.webContents.send('mini:state', state);
  }
}

function updateQueue(queue) {
  lastQueue = queue;
  if (flyout && !flyout.isDestroyed() && flyoutReady) flyout.webContents.send('mini:queue', queue);
}

module.exports = { open, close, update, updateQueue, isOpen: () => win !== null };
