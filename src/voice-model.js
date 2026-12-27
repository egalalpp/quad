// Загрузка весов Quad Voice идёт только после включения в настройках.
// Проверенный файл публикуется атомарно. Частичный файл нельзя передать в ONNX.
const { app } = require('electron');
const { createHash } = require('node:crypto');
const { createReadStream, createWriteStream } = require('node:fs');
const fs = require('node:fs/promises');
const { pipeline } = require('node:stream/promises');
const path = require('node:path');

const MODEL_URL = 'https://huggingface.co/seanghay/uvr_models/resolve/main/UVR-MDX-NET-Inst_Main.onnx';
const HASH = '8ab401dfe4a548b87deb64f975294bd56ff946aa32903f53b4b24bb13b2cce1e';
const BYTES = 52800000;
const expectedSize = (size) => Math.abs(size - BYTES) <= 50000;
const folder = () => path.join(app.getPath('userData'), 'karaoke');
const flag = () => path.join(folder(), 'enabled');
const model = () => path.join(folder(), 'inst-main.onnx');
let state = null;
let notify = () => {};
let transfer = null;
let verified = null;
const ready = () => state?.stage === 'ready';

function publish(stage, done = 0, message = '', bytes = BYTES) {
  state = { stage, done, bytes, message, cached: Boolean(verified) };
  notify(state);
  return state;
}

async function valid(signal) {
  const stat = await fs.stat(model()).catch(() => null);
  if (!stat || !expectedSize(stat.size)) return false;
  if (verified === stat.mtimeMs) return true;
  const digest = createHash('sha256');
  for await (const chunk of createReadStream(model(), { signal })) digest.update(chunk);
  if (digest.digest('hex') !== HASH) return false;
  verified = stat.mtimeMs;
  return true;
}

async function download(signal) {
  const temp = model() + '.tmp';
  const network = AbortSignal.any([signal, AbortSignal.timeout(240000)]);
  publish('downloading');
  const response = await fetch(MODEL_URL, { signal: network });
  if (!response.ok || !response.body) throw new Error('network');
  const length = Number(response.headers.get('content-length'));
  if (length && !expectedSize(length)) {
    await response.body.cancel();
    throw new Error('invalid');
  }
  const digest = createHash('sha256');
  let done = 0;
  let previous = 0;
  async function* chunks() {
    for await (const chunk of response.body) {
      network.throwIfAborted();
      done += chunk.byteLength;
      if (done > (length || BYTES + 50000)) throw new Error('invalid');
      digest.update(chunk);
      if (Date.now() - previous >= 100 || done === length) {
        publish('downloading', done, '', length || BYTES);
        previous = Date.now();
      }
      yield chunk;
    }
  }
  try {
    await pipeline(chunks(), createWriteStream(temp), { signal: network });
    signal.throwIfAborted();
    publish('verifying', done);
    if (!expectedSize(done) || (length && done !== length) || digest.digest('hex') !== HASH) throw new Error('invalid');
    await fs.rename(temp, model());
    verified = (await fs.stat(model())).mtimeMs;
  } finally {
    await fs.unlink(temp).catch(() => {});
  }
}

function start() {
  if (transfer) return state;
  const controller = new AbortController();
  const { signal } = controller;
  publish('verifying');
  const work = (async () => {
    try {
      await fs.mkdir(folder(), { recursive: true });
      signal.throwIfAborted();
      if (!await valid(signal)) {
        signal.throwIfAborted();
        verified = null;
        await download(signal);
      }
      signal.throwIfAborted();
      await fs.writeFile(flag(), '1', { signal });
      if (!signal.aborted) publish('ready', BYTES);
    } catch (error) {
      if (signal.aborted) return;
      const message = error.message === 'invalid' ? 'Проверка модели не пройдена'
        : error.code === 'ENOSPC' ? 'Недостаточно места на диске'
          : ['EPERM', 'EACCES'].includes(error.code) ? 'Нет доступа к папке Quad'
            : 'Не удалось загрузить модель';
      publish('error', 0, message);
    } finally {
      if (transfer?.controller === controller) transfer = null;
    }
  })();
  transfer = { controller, work };
  return state;
}

async function status(listener) {
  notify = listener;
  if (state) return state;
  const enabled = await fs.access(flag()).then(() => true, () => false);
  if (state) return state;
  if (enabled) return start();
  const cached = await fs.stat(model()).catch(() => null);
  state ??= { stage: 'off', cached: expectedSize(cached?.size) };
  return state;
}

async function cancel() {
  const active = transfer;
  if (!active) return;
  active.controller.abort();
  await active.work;
}

async function enable(on) {
  if (on === true) return ready() ? state : start();
  await cancel();
  await fs.unlink(flag()).catch((error) => { if (error.code !== 'ENOENT') throw error; });
  return publish('off');
}

async function pathForWorker() {
  if (!ready()) throw new Error('Включи Quad Voice (beta) в настройках');
  const stat = await fs.stat(model()).catch(() => null);
  if (!stat || !expectedSize(stat.size) || stat.mtimeMs !== verified) {
    verified = null;
    publish('error', 0, 'Файл модели изменён или удалён');
    throw new Error('Повтори загрузку Quad Voice (beta) в настройках');
  }
  return model();
}

async function clear() {
  await enable(false);
  for (const file of await fs.readdir(folder()).catch((error) => {
    if (error.code === 'ENOENT') return [];
    throw error;
  })) {
    if (/^(?:[a-f0-9]{64}\.wav|[a-f0-9-]+\.part|inst-main\.onnx(?:\.tmp)?)$/.test(file)) {
      await fs.unlink(path.join(folder(), file));
    }
  }
  verified = null;
  return publish('off');
}

module.exports = { folder, status, enable, cancel, ready, pathForWorker, clear };
