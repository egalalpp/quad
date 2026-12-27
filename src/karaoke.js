const { ipcMain } = require('electron');
const { Worker } = require('node:worker_threads');
const fs = require('node:fs/promises');
const { createReadStream } = require('node:fs');
const { Readable } = require('node:stream');
const { createHash, randomUUID } = require('node:crypto');
const path = require('node:path');
const files = require('./providers/files');
const downloads = require('./downloads');

const voice = require('./voice-model');
const RATE = 44100;
const CHUNK = 261120;
const TRIM = 3072;
const OVERLAP = 16384;
const STEP = CHUNK - TRIM * 2 - OVERLAP;
const { folder } = voice;
const sha = (data) => createHash('sha256').update(data).digest('hex');
let job = null;
let allowed = null;

function wavHeader(length) {
  const b = Buffer.alloc(44);
  b.write('RIFF');
  b.writeUInt32LE(length * 4 + 36, 4);
  b.write('WAVEfmt ', 8);
  b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20);
  b.writeUInt16LE(2, 22);
  b.writeUInt32LE(RATE, 24);
  b.writeUInt32LE(RATE * 4, 28);
  b.writeUInt16LE(4, 32);
  b.writeUInt16LE(16, 34);
  b.write('data', 36);
  b.writeUInt32LE(length * 4, 40);
  return b;
}

function assertActive(task) {
  if (!voice.ready() || !task || job !== task) throw new Error('Обработка в Quad Voice (beta) остановлена');
}

async function stop() {
  const task = job;
  job = null;
  allowed = null;
  if (!task) return;
  task.abort.abort();
  if (task.worker) await task.worker.terminate();
  if (task.partial) await fs.unlink(task.partial).catch(() => {});
}

function nextMessage(worker) {
  return new Promise((resolve, reject) => {
    const clear = () => {
      worker.off('error', fail);
      worker.off('exit', exit);
      worker.off('message', received);
    };
    const fail = (error) => { clear(); reject(error); };
    const exit = () => fail(new Error('Обработка остановлена'));
    const received = (message) => {
      clear();
      if (message.error) reject(new Error(message.error));
      else resolve(message);
    };
    worker.once('error', fail);
    worker.once('exit', exit);
    worker.once('message', received);
  });
}

async function begin(provider, key) {
  if (!voice.ready()) throw new Error('Включи Quad Voice (beta) в настройках');
  await stop();
  const task = { id: randomUUID(), abort: new AbortController(), offset: 0 };
  job = task;
  const entry = provider === 'files' ? await files.record(key) : await downloads.recordOf(provider, key);
  if (!entry || provider === 'youtube' || provider === 'spotify') throw new Error('Нужен файл из локальной медиатеки');
  const stat = await fs.stat(entry.file);
  const fingerprint = sha(JSON.stringify(['inst-main.v1', provider, key, stat.size, stat.mtimeMs]));
  task.target = path.join(folder(), fingerprint + '.wav');
  const url = 'quad-file://karaoke/' + fingerprint;
  const cached = await fs.stat(task.target).catch(() => null);
  assertActive(task);
  if (cached?.size > 44) {
    allowed = fingerprint;
    return { url };
  }
  if (stat.size > 200 * 1024 * 1024) throw new Error('Quad Voice (beta) поддерживает файлы до 200 МБ');
  const file = await voice.pathForWorker();
  assertActive(task);
  task.worker = new Worker(path.join(__dirname, 'karaoke-worker.js'), { workerData: { model: file } });
  // Возможная ошибка между двумя фрагментами не должна останавливать приложение.
  task.worker.on('error', () => { task.failed = true; });
  task.worker.on('exit', () => { task.failed = true; });
  await nextMessage(task.worker);
  assertActive(task);
  task.fingerprint = fingerprint;
  task.partial = path.join(folder(), task.id + '.part');
  return {
    id: task.id, step: STEP, trim: TRIM, chunk: CHUNK, rate: RATE,
    input: 'quad-file://track/' + encodeURIComponent(provider) + '/' + encodeURIComponent(key),
  };
}

async function processChunk({ id, offset, length, left, right }) {
  const task = job;
  assertActive(task);
  if (id !== task.id || !task.worker || task.failed || task.busy || task.offset !== offset
    || !Number.isInteger(length) || length < 1 || length > 720 * RATE || (task.length && length !== task.length)
    || !(left instanceof Float32Array) || !(right instanceof Float32Array)
    || left.length !== CHUNK || right.length !== CHUNK) throw new Error('Неподходящий фрагмент для Quad Voice (beta)');
  task.busy = true;
  task.length = length;
  if (!offset) await fs.writeFile(task.partial, wavHeader(length));
  assertActive(task);
  const answer = nextMessage(task.worker);
  task.worker.postMessage({ left, right });
  const result = await answer;
  assertActive(task);
  const end = length - offset <= STEP + OVERLAP;
  const count = end ? length - offset : STEP;
  const output = Buffer.alloc(count * 4);
  for (const [channel, data] of [result.left, result.right].entries()) {
    for (let i = 0; i < count; i++) {
      let value = data[i];
      if (task.previous && i < OVERLAP) {
        const w = i / OVERLAP;
        value = value * w + task.previous[channel][i] * (1 - w);
      }
      output.writeInt16LE(Math.round(Math.min(1, Math.max(-1, value)) * 32767), i * 4 + channel * 2);
    }
  }
  task.previous = [result.left.slice(STEP), result.right.slice(STEP)];
  await fs.appendFile(task.partial, output);
  assertActive(task);
  task.offset += count;
  task.busy = false;
  if (!end) return { offset: task.offset };
  await task.worker.terminate();
  assertActive(task);
  await fs.rename(task.partial, task.target);
  task.partial = null;
  task.worker = null;
  allowed = task.fingerprint;
  return { url: 'quad-file://karaoke/' + allowed };
}

async function serve(request) {
  if (!voice.ready() || !allowed || new URL(request.url).pathname !== '/' + allowed) return new Response(null, { status: 404 });
  return new Response(Readable.toWeb(createReadStream(path.join(folder(), allowed + '.wav'))), {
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
