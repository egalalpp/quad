// Процесс получает только модель и один фрагмент. Аудиоустройства и сеть ему не нужны.
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { parentPort, workerData } = require('node:worker_threads');
const { analyze, synthesize, SHAPE } = require('./voice-dsp');
const port = parentPort || process.parentPort;
// Снижаем приоритет только у отдельного процесса, не у самого плеера.
if (!parentPort) {
  try { os.setPriority(0, os.constants.priority.PRIORITY_BELOW_NORMAL); } catch {}
}
let ort;
let session;

async function open({ model, backend }) {
  if (backend === 'wasm') {
    // Совместимость с системами без нативных библиотек.
    ort = require('onnxruntime-web');
    ort.env.wasm.numThreads = 1;
    ort.env.wasm.proxy = false;
    const dist = path.dirname(require.resolve('onnxruntime-web'));
    const [wasm, data] = await Promise.all([
      fs.readFile(path.join(dist, 'ort-wasm-simd-threaded.wasm')), fs.readFile(model),
    ]);
    ort.env.wasm.wasmBinary = wasm;
    session = await ort.InferenceSession.create(data, {
      executionProviders: ['wasm'], graphOptimizationLevel: 'all',
    });
    ort.env.wasm.wasmBinary = undefined;
    return;
  }
  ort = require('onnxruntime-node');
  const gpu = backend === 'dml';
  if (!ort.listSupportedBackends().some((item) => item.name === backend)) throw new Error('Движок недоступен');
  if (workerData?.diagnostic) ort.env.logLevel = 'verbose';
  const threads = Math.max(1, Math.min(4, Math.floor(os.availableParallelism() / 2)));
  session = await ort.InferenceSession.create(model, {
    executionProviders: gpu ? [{ name: 'dml', deviceId: 0 }] : ['cpu'],
    executionMode: 'sequential',
    enableMemPattern: !gpu,
    intraOpNumThreads: gpu ? 1 : threads,
    interOpNumThreads: 1,
    graphOptimizationLevel: 'all',
    logSeverityLevel: workerData?.diagnostic ? 0 : 3,
    extra: { session: {
      'intra_op.allow_spinning': '0', 'inter_op.allow_spinning': '0',
      ...(gpu ? { disable_cpu_ep_fallback: '1' } : {}),
    } },
  });
}

async function separate({ left, right, samples }) {
  const input = new ort.Tensor('float32', analyze(left, right), SHAPE);
  let output;
  try {
    const results = await session.run({ [session.inputNames[0]]: input });
    output = results[session.outputNames[0]];
    const pcm = synthesize(output.data, samples);
    if (parentPort) parentPort.postMessage({ pcm }, [pcm.buffer]);
    else port.postMessage({ pcm });
  } finally {
    input.dispose();
    output?.dispose();
  }
}

port.on('message', async (event) => {
  const request = parentPort ? event : event.data;
  try {
    if (request.type === 'open') {
      await open(request);
      port.postMessage({ ready: true });
    } else await separate(request);
  } catch (error) {
    port.postMessage({ error: error.message || 'Ошибка модели Quad Voice' });
  }
});
