const { utilityProcess } = require('electron');
const { Worker } = require('node:worker_threads');
const path = require('node:path');
const WORKER = path.join(__dirname, 'karaoke-worker.js');

// У нативного драйвера отдельный процесс. Если он не запустится или завершится
// на первом расчёте, повторяем только этот фрагмент на следующем доступном движке.
class VoiceEngine {
  constructor(model) {
    this.model = model;
    this.backends = process.platform === 'win32' ? ['dml', 'cpu', 'wasm'] : ['cpu', 'wasm'];
    this.closed = false;
    this.child = null;
    this.waiting = null;
    this.backend = null;
    this.opening = null;
  }

  discard() {
    const child = this.child;
    this.child = null;
    this.backend = null;
    this.waiting?.reject(new Error('Обработка остановлена'));
    if (!child) return;
    if (child instanceof Worker) child.terminate().catch(() => {});
    else child.kill();
  }

  stop() {
    this.closed = true;
    this.discard();
  }

  request(data, timeout) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => fail(new Error('Нет ответа от Quad Voice')), timeout);
      const finish = (fn, value) => {
        clearTimeout(timer);
        this.waiting = null;
        fn(value);
      };
      const fail = (error) => finish(reject, error);
      this.waiting = { resolve: (value) => finish(resolve, value), reject: fail };
      try { this.child.postMessage(data); } catch (error) { fail(error); }
    });
  }

  async connect() {
    let lastError;
    while (!this.closed && this.backends.length) {
      const backend = this.backends.shift();
      try {
        const child = backend === 'wasm' ? new Worker(WORKER)
          : utilityProcess.fork(WORKER, [], { stdio: 'ignore', serviceName: 'Quad Voice' });
        this.child = child;
        if (backend !== 'wasm') {
          child.once('spawn', () => { if (this.child !== child) child.kill(); });
        }
        const failed = () => {
          if (this.child !== child) return;
          this.child = null;
          this.backend = null;
          this.waiting?.reject(new Error('Движок Quad Voice завершился'));
        };
        child.on('error', failed);
        child.once('exit', failed);
        child.on('message', (message) => {
          if (child !== this.child || !this.waiting) return;
          if (message.error) this.waiting.reject(new Error(message.error));
          else this.waiting.resolve(message);
        });
        const response = await this.request({ type: 'open', model: this.model, backend }, 30000);
        if (!response.ready || this.closed || child !== this.child) throw new Error('Модель не открылась');
        this.backend = backend;
        return;
      } catch (error) {
        lastError = error;
        this.discard();
      }
    }
    throw lastError || new Error('Нет доступного движка Quad Voice');
  }

  warmup() {
    if (!this.opening) {
      this.opening = this.connect();
      // Декодирование записи и подготовка нейросети идут одновременно.
      this.opening.catch(() => {});
    }
    return this.opening;
  }

  async run(data) {
    while (!this.closed) {
      if (!this.child && !this.opening) this.warmup();
      if (this.opening) {
        await this.opening;
        this.opening = null;
      }
      if (!this.child) continue;
      try {
        const response = await this.request(data, this.backend === 'dml' ? 20000 : 120000);
        if (!(response.pcm instanceof Int16Array) || response.pcm.length !== data.samples * 2) {
          throw new Error('Некорректный результат Quad Voice');
        }
        return response.pcm;
      } catch (error) {
        this.discard();
        if (this.closed || !this.backends.length) throw error;
      }
    }
    throw new Error('Обработка остановлена');
  }
}

module.exports = VoiceEngine;
