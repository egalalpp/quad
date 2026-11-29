// Discord Rich Presence напрямую через локальный IPC-канал Discord (без сторонних пакетов).
// Ищет открытый канал discord-ipc-0..9, сам переподключается при запуске или перезапуске Discord,
// показывает статус «Слушает …» с обложкой, живым прогрессом и ссылкой, а на паузе очищает статус.
const crypto = require('node:crypto');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');

const OP_HANDSHAKE = 0;
const OP_FRAME = 1;
const OP_CLOSE = 2;
const OP_PING = 3;
const OP_PONG = 4;

const MAX_PIPES = 10;
const RETRY_MS = 15000;
const SEEK_DRIFT_MS = 2500;
const DEFAULT_CLIENT_ID = '1575103633148743773';
const QUAD_ICON_URL = 'https://raw.githubusercontent.com/egalalpp/quad/main/assets/icon.png';
const CLIENT_ID_RE = /^\d{17,22}$/;

let enabled = false;
let clientId = '';
let socket = null;
let connected = false;
let connecting = false;
let retryTimer = 0;
let incoming = Buffer.alloc(0);
let lastState = null;
let sentSignature = null;
let sentStart = 0;
let currentStatus = { state: 'disabled', detail: '' };
let onStatusChange = null;

function setStatus(state, detail = '') {
  if (currentStatus.state === state && currentStatus.detail === detail) return;
  currentStatus = { state, detail };
  onStatusChange?.(currentStatus);
}

function pipePath(index) {
  if (process.platform === 'win32') return `\\\\.\\pipe\\discord-ipc-${index}`;
  const base = process.env.XDG_RUNTIME_DIR
    ?? process.env.TMPDIR
    ?? process.env.TMP
    ?? process.env.TEMP
    ?? os.tmpdir();
  return path.join(base, `discord-ipc-${index}`);
}

function encode(opcode, payload) {
  const data = Buffer.from(JSON.stringify(payload), 'utf8');
  const frame = Buffer.alloc(8 + data.length);
  frame.writeUInt32LE(opcode, 0);
  frame.writeUInt32LE(data.length, 4);
  data.copy(frame, 8);
  return frame;
}

// Discord отклоняет строки короче 2 символов и длиннее лимита.
function fit(text, max) {
  const clean = String(text ?? '').trim();
  if (!clean) return null;
  if (clean.length === 1) return `${clean}\u200b`;
  if (clean.length <= max) return clean;
  return `${clean.slice(0, max - 1)}…`;
}

function buildActivity(state, now = Date.now()) {
  const track = state?.track;
  if (!track || !state.playing) return null;

  const details = fit(track.title, 128);
  const artist = fit(track.artists, 128);
  if (!details) return null;

  const activity = {
    type: 2,
    details,
    ...(artist ? { state: artist } : {}),
  };

  const duration = Number(state.duration);
  const currentTime = Math.max(0, Number(state.currentTime) || 0);
  if (Number.isFinite(duration) && duration > 0) {
    const start = Math.round(now - currentTime * 1000);
    const end = Math.round(now + Math.max(0, duration - currentTime) * 1000);
    if (end > start) activity.timestamps = { start, end };
  }

  const cover = typeof track.cover === 'string' && track.cover.startsWith('https://') && track.cover.length <= 256
    ? track.cover
    : null;
  activity.assets = cover
    ? {
      large_image: cover,
      large_text: fit(track.album || 'Quad', 128),
      small_image: QUAD_ICON_URL,
      small_text: 'Quad',
    }
    : {
      large_image: QUAD_ICON_URL,
      large_text: 'Quad',
    };

  const url = typeof track.url === 'string' && track.url.startsWith('https://') && track.url.length <= 512
    ? track.url
    : null;
  if (url) {
    activity.buttons = [{ label: 'Открыть трек', url }];
  }

  return activity;
}

function sendFrame(opcode, payload) {
  if (!socket || socket.destroyed) return false;
  try {
    socket.write(encode(opcode, payload));
    return true;
  } catch {
    return false;
  }
}

function pushActivity(force = false) {
  if (!connected || !socket || socket.destroyed) return;
  const activity = buildActivity(lastState);

  if (!activity) {
    if (!force && sentSignature === null) return;
    sentSignature = null;
    sentStart = 0;
    sendFrame(OP_FRAME, {
      cmd: 'SET_ACTIVITY',
      args: { pid: process.pid },
      nonce: crypto.randomUUID(),
    });
    return;
  }

  const start = activity.timestamps?.start ?? 0;
  const signature = JSON.stringify({
    details: activity.details,
    state: activity.state,
    image: activity.assets?.large_image ?? '',
    url: activity.buttons?.[0]?.url ?? '',
  });

  // Во время обычного проигрывания время старта трека не меняется — не спамим Discord каждые 250 мс.
  const sameTrack = signature === sentSignature;
  const sameTime = Math.abs(start - sentStart) <= SEEK_DRIFT_MS;
  if (!force && sameTrack && sameTime) return;

  sentSignature = signature;
  sentStart = start;
  sendFrame(OP_FRAME, {
    cmd: 'SET_ACTIVITY',
    args: { pid: process.pid, activity },
    nonce: crypto.randomUUID(),
  });
}

function handleMessage(opcode, data) {
  if (opcode === OP_PING) {
    sendFrame(OP_PONG, data);
    return;
  }
  if (opcode === OP_CLOSE) {
    const detail = data?.message || '';
    disconnect(false);
    if (data?.code === 4000) {
      setStatus('error', 'Неверный Application ID');
    } else {
      setStatus('waiting', detail);
      scheduleRetry();
    }
    return;
  }
  if (opcode === OP_FRAME && data?.cmd === 'DISPATCH' && data?.evt === 'READY') {
    connected = true;
    connecting = false;
    sentSignature = '__init__';
    setStatus('connected', data.data?.user?.username ?? '');
    pushActivity(true);
    return;
  }
  if (opcode === OP_FRAME && data?.cmd === 'SET_ACTIVITY' && data.evt === 'ERROR') {
    console.error('[discord-rpc] SET_ACTIVITY error:', data.data);
  }
}

function onData(chunk) {
  incoming = Buffer.concat([incoming, chunk]);
  while (incoming.length >= 8) {
    const opcode = incoming.readUInt32LE(0);
    const length = incoming.readUInt32LE(4);
    if (incoming.length < 8 + length) return;
    const raw = incoming.subarray(8, 8 + length).toString('utf8');
    incoming = incoming.subarray(8 + length);
    try {
      handleMessage(opcode, JSON.parse(raw));
    } catch {
      // Повреждённый кадр пропускаем.
    }
  }
}

function scheduleRetry() {
  clearTimeout(retryTimer);
  if (!enabled || !CLIENT_ID_RE.test(clientId)) return;
  retryTimer = setTimeout(() => connect(0), RETRY_MS);
}

function disconnect(clearFirst = true) {
  clearTimeout(retryTimer);
  retryTimer = 0;
  if (clearFirst && connected) {
    sendFrame(OP_FRAME, {
      cmd: 'SET_ACTIVITY',
      args: { pid: process.pid },
      nonce: crypto.randomUUID(),
    });
  }
  connected = false;
  connecting = false;
  sentSignature = null;
  sentStart = 0;
  incoming = Buffer.alloc(0);
  if (socket) {
    const old = socket;
    socket = null;
    old.removeAllListeners();
    old.destroy();
  }
}

function connect(index = 0) {
  if (!enabled || !CLIENT_ID_RE.test(clientId)) return;
  if (connected) return;
  if (index === 0) {
    clearTimeout(retryTimer);
    retryTimer = 0;
    connecting = true;
  }
  if (index >= MAX_PIPES) {
    connecting = false;
    setStatus('waiting', 'Discord не запущен');
    scheduleRetry();
    return;
  }

  const candidate = net.createConnection(pipePath(index));
  let settled = false;

  candidate.once('connect', () => {
    settled = true;
    if (!enabled) {
      candidate.destroy();
      return;
    }
    socket = candidate;
    incoming = Buffer.alloc(0);
    socket.on('data', onData);
    socket.on('error', () => {});
    socket.on('close', () => {
      if (socket !== candidate) return;
      disconnect(false);
      if (enabled && CLIENT_ID_RE.test(clientId)) {
        setStatus('waiting', 'Discord не запущен');
        scheduleRetry();
      }
    });
    sendFrame(OP_HANDSHAKE, { v: 1, client_id: clientId });
  });

  candidate.once('error', () => {
    if (settled) return;
    settled = true;
    candidate.destroy();
    if (enabled) connect(index + 1);
  });
}

function configure(options = {}) {
  const nextEnabled = Boolean(options.enabled);
  const nextId = String(options.clientId ?? '').trim() || DEFAULT_CLIENT_ID;
  const idChanged = nextId !== clientId;
  enabled = nextEnabled;
  clientId = nextId;

  if (!enabled) {
    disconnect(true);
    setStatus('disabled');
    return currentStatus;
  }
  if (!CLIENT_ID_RE.test(clientId)) {
    disconnect(true);
    setStatus('no-id', 'Укажи Application ID');
    return currentStatus;
  }
  if (idChanged) {
    disconnect(true);
  }
  if (!connected && !connecting) {
    setStatus('waiting', 'Подключение к Discord…');
    connect(0);
  } else if (connected) {
    pushActivity(true);
  }
  return currentStatus;
}

function update(state) {
  lastState = state;
  if (connected) pushActivity(false);
}

function status() {
  return currentStatus;
}

function setStatusListener(listener) {
  onStatusChange = listener;
}

function destroy() {
  enabled = false;
  disconnect(true);
  setStatus('disabled');
}

module.exports = {
  buildActivity,
  configure,
  destroy,
  encode,
  fit,
  setStatusListener,
  status,
  update,
};
