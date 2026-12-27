const { ipcMain } = require('electron');
const VoiceEngine = require('./voice-engine');
const { VoiceCache, RATE, CHUNK, TRIM, STEP, OVERLAP, validLength, countOf, byteCount } = require('./voice-cache');
const fs = require('node:fs/promises');
const { createReadStream } = require('node:fs');
const { Readable } = require('node:stream');
const { createHash, randomUUID } = require('node:crypto');
const path = require('node:path');
const files = require('./providers/files');
const downloads = require('./downloads');

const voice = require('./voice-model');
let job = null;
let pendingWrite = Promise.resolve();

function assertActive(task, id = task?.id) {
  if (!voice.ready() || !task || job !== task || task.id !== id) {
    throw new Error('Обработка в Quad Voice (beta) остановлена');
  }
}

function stop(id) {
  if (id && job?.id !== id) return;
  const task = job;
  job = null;
  task?.engine?.stop();
  return pendingWrite;
}

async function begin(provider, key) {
  if (!voice.ready()) throw new Error('Включи Quad Voice (beta) в настройках');
  const previous = stop();
  const task = { id: randomUUID() };
  job = task;
  await previous;
  assertActive(task);
  const entry = provider === 'files' ? await files.record(key) : await downloads.recordOf(provider, key);
  if (!entry || provider === 'youtube' || provider === 'spotify') throw new Error('Нужен файл из локальной медиатеки');
  const stat = await fs.stat(entry.file);
  const fingerprint = createHash('sha256')
    .update(JSON.stringify(['inst-main.v1', provider, key, stat.size, stat.mtimeMs])).digest('hex');
  // Оставляем готовые минусовки из Quad 0.4.0 доступными без повторного расчёта.
  const legacy = path.join(voice.folder(), fingerprint + '.wav');
  const cached = await fs.stat(legacy).catch(() => null);
  assertActive(task);
  if (cached?.size > 44) {
    task.legacy = { file: legacy, path: '/' + fingerprint };
    return { id: task.id, url: 'quad-file://karaoke/' + fingerprint };
  }
  if (stat.size > 200 * 1024 * 1024) throw new Error('Quad Voice (beta) поддерживает файлы до 200 МБ');
  const cache = new VoiceCache(path.join(voice.folder(), fingerprint + '.qvc'));
  await cache.load();
  assertActive(task);
  task.cache = cache;
  if (!cache.complete) {
    const model = await voice.pathForWorker();
    assertActive(task);
    task.engine = new VoiceEngine(model);
    task.engine.warmup();
  }
  return {
    id: task.id, step: STEP, trim: TRIM, chunk: CHUNK, rate: RATE, overlap: OVERLAP,
    length: cache.length, ready: [...cache.positions.keys()], complete: cache.complete,
    input: 'quad-file://track/' + encodeURIComponent(provider) + '/' + encodeURIComponent(key),
  };
}

function bytesOf(view) {
  if (!view.byteOffset && view.buffer.byteLength === view.byteLength) return view.buffer;
  return view.buffer.slice(view.byteOffset, view.byteOffset + view.byteLength);
}

async function readChunk(id, index) {
  const task = job;
  assertActive(task, id);
  const pcm = await task.cache.read(index);
  assertActive(task, id);
  return bytesOf(pcm);
}

async function processChunk({ id, index, length, left, right, listen }) {
  const task = job;
  assertActive(task, id);
  if (!task.engine || task.busy || !validLength(length) || !Number.isInteger(index)
    || index < 0 || index >= countOf(length) || task.cache.has(index)
    || (task.cache.length && length !== task.cache.length)
    || !(left instanceof Float32Array) || !(right instanceof Float32Array)
    || left.length !== CHUNK || right.length !== CHUNK) throw new Error('Неподходящий фрагмент для Quad Voice (beta)');
  task.busy = true;
  try {
    const pcm = await task.engine.run({ left, right, samples: byteCount(length, index) / 4 });
    assertActive(task, id);
    const backend = task.engine.backend;
    const writing = task.cache.save(index, length, pcm);
    pendingWrite = writing.catch(() => {});
    await writing;
    assertActive(task, id);
    if (task.cache.complete) {
      task.engine.stop();
      task.engine = null;
    }
    return { backend, pcm: listen ? bytesOf(pcm) : null };
  } finally { task.busy = false; }
}

async function serve(request) {
  const legacy = job?.legacy;
  if (!voice.ready() || !legacy || new URL(request.url).pathname !== legacy.path) {
    return new Response(null, { status: 404 });
  }
  return new Response(Readable.toWeb(createReadStream(legacy.file)), {
    headers: { 'Access-Control-Allow-Origin': '*', 'Content-Type': 'audio/wav' },
  });
}

function install(getMain) {
  const handle = (name, fn) => ipcMain.handle('karaoke:' + name, (event, ...args) => {
    if (event.sender !== getMain()?.webContents || event.senderFrame !== event.sender.mainFrame) throw new Error('Недоступно');
    return fn(...args);
  });
  handle('status', () => voice.status((state) => {
    const target = getMain()?.webContents;
    if (target && !target.isDestroyed()) target.send('karaoke:model', state);
  }));
  handle('enable', async (value) => {
    if (value !== true) await stop();
    return voice.enable(value);
  });
  handle('begin', begin);
  handle('read', readChunk);
  handle('chunk', processChunk);
  handle('stop', stop);
  handle('clear', async () => {
    await stop();
    return voice.clear();
  });
}
function shutdown() {
  voice.cancel();
  stop().catch(() => {});
}
module.exports = { install, serve, shutdown };
