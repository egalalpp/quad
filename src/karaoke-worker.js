// Один фрагмент UVR-MDX-NET Inst Main в отдельном потоке Node. Без аудиоустройств и сети.
const { parentPort, workerData } = require('node:worker_threads');
const fs = require('node:fs/promises');
const path = require('node:path');
const ort = require('onnxruntime-web');

ort.env.wasm.numThreads = 1;
ort.env.wasm.proxy = false;
const N = 6144;
const RADIX = 2048;
const GROUPS = N / RADIX;
const HOP = 1024;
const FRAMES = 256;
const BINS = 2048;
const SIZE = (FRAMES - 1) * HOP;
const TRIM = N / 2;
const USABLE = SIZE - N;
const stride = FRAMES * BINS;
const cosine = Float64Array.from({ length: N }, (_, n) => Math.cos(n * Math.PI * 2 / N));
const sine = Float64Array.from({ length: N }, (_, n) => -Math.sin(n * Math.PI * 2 / N));
const windowFn = Float64Array.from(cosine, (c) => (1 - c) * 0.5);
const reversal = Int32Array.from({ length: RADIX }, (_, index) => {
  let bits = 0;
  for (let bit = 0; bit < 11; bit++) {
    bits = bits * 2 + (index & 1);
    index >>>= 1;
  }
  return bits;
});
const re = new Float64Array(N);
const im = new Float64Array(N);
const workRe = new Float64Array(N);
const workIm = new Float64Array(N);

// 6144 = 3 × 2048. Три преобразования radix-2 и объединение с множителями поворота.
function transform(inverse) {
  for (let r = 0; r < GROUPS; r++) {
    const base = r * RADIX;
    for (let i = 0; i < RADIX; i++) {
      const j = GROUPS * reversal[i] + r;
      workRe[base + i] = re[j];
      workIm[base + i] = inverse ? -im[j] : im[j];
    }
    for (let len = 2; len <= RADIX; len *= 2) {
      const half = len / 2;
      const step = N / len;
      for (let at = base; at < base + RADIX; at += len) {
        for (let j = 0; j < half; j++) {
          const left = at + j;
          const right = left + half;
          const wr = cosine[j * step];
          const wi = sine[j * step];
          const x = wr * workRe[right] - wi * workIm[right];
          const y = wi * workRe[right] + wr * workIm[right];
          workRe[right] = workRe[left] - x;
          workIm[right] = workIm[left] - y;
          workRe[left] += x;
          workIm[left] += y;
        }
      }
    }
  }
  const limit = inverse ? N : BINS;
  for (let i = 0; i < limit; i++) {
    let a = 0;
    let b = 0;
    for (let r = 0; r < GROUPS; r++) {
      const j = r * RADIX + (i % RADIX);
      const k = (r * i) % N;
      a += workRe[j] * cosine[k] - workIm[j] * sine[k];
      b += workRe[j] * sine[k] + workIm[j] * cosine[k];
    }
    re[i] = inverse ? a / N : a;
    im[i] = inverse ? -b / N : b;
  }
}

function analyze(samples, tensor, offset) {
  for (let frame = 0; frame < FRAMES; frame++) {
    const start = frame * HOP - TRIM;
    for (let n = 0; n < N; n++) {
      const pos = Math.abs(start + n);
      re[n] = windowFn[n] * samples[pos < SIZE ? pos : 2 * SIZE - pos - 2];
    }
    im.fill(0);
    transform(false);
    for (let k = 3; k < BINS; k++) {
      const index = offset + k * FRAMES + frame;
      tensor[index] = re[k];
      tensor[index + stride] = im[k];
    }
  }
}

function synthesize(tensor, offset) {
  const output = new Float32Array(USABLE);
  const weights = new Float32Array(USABLE);
  for (let frame = 0; frame < FRAMES; frame++) {
    re.fill(0);
    im.fill(0);
    for (let k = 0; k < BINS; k++) {
      const index = offset + k * FRAMES + frame;
      re[k] = tensor[index];
      im[k] = tensor[index + stride];
      if (k > 0) {
        re[N - k] = re[k];
        im[N - k] = -im[k];
      }
    }
    transform(true);
    const start = frame * HOP - 2 * TRIM;
    for (let n = Math.max(0, -start); n < Math.min(N, USABLE - start); n++) {
      output[start + n] += re[n] * windowFn[n];
      weights[start + n] += windowFn[n] ** 2;
    }
  }
  for (let i = 0; i < USABLE; i++) output[i] /= Math.max(1e-8, weights[i]);
  return output;
}

async function start() {
  // Читаем через файловый API Electron, в том числе из упакованного app.asar.
  const dist = path.dirname(require.resolve('onnxruntime-web'));
  ort.env.wasm.wasmBinary = await fs.readFile(path.join(dist, 'ort-wasm-simd-threaded.wasm'));
  const buffer = await fs.readFile(workerData.model);
  const session = await ort.InferenceSession.create(buffer, {
    executionProviders: ['wasm'], graphOptimizationLevel: 'all',
  });
  ort.env.wasm.wasmBinary = undefined;
  parentPort.on('message', async ({ left, right }) => {
    try {
      const data = new Float32Array(stride * 4);
      analyze(left, data, 0);
      analyze(right, data, stride * 2);
      const input = new ort.Tensor('float32', data, [1, 4, BINS, FRAMES]);
      const results = await session.run({ [session.inputNames[0]]: input });
      const output = results[session.outputNames[0]];
      if (output.data.length !== data.length) throw new Error('Неожиданный формат модели');
      const l = synthesize(output.data, 0);
      const r = synthesize(output.data, stride * 2);
      input.dispose();
      output.dispose();
      parentPort.postMessage({ left: l, right: r }, [l.buffer, r.buffer]);
    } catch (error) { parentPort.postMessage({ error: error.message }); }
  });
  parentPort.postMessage({ ready: true });
}
start().catch((error) => parentPort.postMessage({ error: error.message }));
