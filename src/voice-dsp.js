// Спектр для UVR-MDX-NET Inst Main. Упаковка двух вещественных каналов
// в одно комплексное преобразование сохраняет раздельный стереовход нейросети.
const { CHUNK, TRIM, USABLE } = require('./voice-cache');
const N = TRIM * 2;
const RADIX = N / 3;
const HOP = 1024;
const FRAMES = 1 + CHUNK / HOP;
const BINS = 2048;
const STRIDE = FRAMES * BINS;
const SHAPE = [1, 4, BINS, FRAMES];
const ROOT = Math.sqrt(3) / 2;
const cosine = Float64Array.from({ length: N }, (_, k) => Math.cos(2 * Math.PI * k / N));
const sine = Float64Array.from({ length: N }, (_, k) => -Math.sin(2 * Math.PI * k / N));
const hann = Float64Array.from(cosine, (c) => (1 - c) * 0.5);
// После обрезки краёв каждую точку покрывают шесть окон Ханна.
// Сумма квадратов окон постоянна, пересчитывать её для каждого трека не нужно.
const synthesis = Float64Array.from(hann, (c) => c / (N * (N / HOP) * 3 / 8));
const reversed = Int32Array.from({ length: RADIX }, (_, index) => {
  let bits = 0;
  for (let bit = 1; bit < RADIX; bit *= 2) {
    bits = bits * 2 + (index & 1);
    index >>>= 1;
  }
  return 3 * bits;
});

const re = new Float64Array(N);
const im = new Float64Array(N);
const workRe = new Float64Array(N);
const workIm = new Float64Array(N);
const spectrum = new Float32Array(4 * STRIDE);
const leftOut = new Float32Array(USABLE);
const rightOut = new Float32Array(USABLE);

// 6144 = 3 × 2048. Три radix-2 части объединяем одним проходом radix-3.
// Масштаб обратного преобразования уже включён в окно синтеза.
function transform(inverse) {
  for (let r = 0; r < 3; r++) {
    const base = r * RADIX;
    for (let i = 0; i < RADIX; i++) {
      const j = reversed[i] + r;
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
  const sign = inverse ? -1 : 1;
  for (let i = 0; i < RADIX; i++) {
    const j = i + RADIX;
    const k = j + RADIX;
    const br = workRe[j] * cosine[i] - workIm[j] * sine[i];
    const bi = workRe[j] * sine[i] + workIm[j] * cosine[i];
    const cr = workRe[k] * cosine[2 * i] - workIm[k] * sine[2 * i];
    const ci = workRe[k] * sine[2 * i] + workIm[k] * cosine[2 * i];
    const dr = ROOT * (br - cr);
    const di = ROOT * (bi - ci);
    const er = workRe[i] - (br + cr) * 0.5;
    const ei = workIm[i] - (bi + ci) * 0.5;
    re[i] = workRe[i] + br + cr;
    im[i] = sign * (workIm[i] + bi + ci);
    re[j] = er + di;
    im[j] = sign * (ei - dr);
    re[k] = er - di;
    im[k] = sign * (ei + dr);
  }
}

function analyze(left, right) {
  for (let frame = 0; frame < FRAMES; frame++) {
    const start = frame * HOP - TRIM;
    for (let n = 0; n < N; n++) {
      const pos = Math.abs(start + n);
      const index = pos < CHUNK ? pos : 2 * CHUNK - pos - 2;
      re[n] = hann[n] * left[index];
      im[n] = hann[n] * right[index];
    }
    transform(false);
    // Вход имеет порядок L.real, L.imag, R.real, R.imag. Первые три бина остаются нулевыми.
    for (let k = 3; k < BINS; k++) {
      const index = k * FRAMES + frame;
      const mirror = N - k;
      spectrum[index] = (re[k] + re[mirror]) * 0.5;
      spectrum[index + STRIDE] = (im[k] - im[mirror]) * 0.5;
      spectrum[index + 2 * STRIDE] = (im[k] + im[mirror]) * 0.5;
      spectrum[index + 3 * STRIDE] = (re[mirror] - re[k]) * 0.5;
    }
  }
  return spectrum;
}

function synthesize(data, samples) {
  if (data.length !== spectrum.length || samples > USABLE) throw new Error('Неожиданный формат модели');
  leftOut.fill(0, 0, samples);
  rightOut.fill(0, 0, samples);
  for (let frame = 1; frame < FRAMES - 1; frame++) {
    const start = frame * HOP - N;
    if (start >= samples) break;
    re.fill(0, BINS, N - BINS + 1);
    im.fill(0, BINS, N - BINS + 1);
    re[0] = data[frame];
    im[0] = data[frame + 2 * STRIDE];
    for (let k = 1; k < BINS; k++) {
      const index = k * FRAMES + frame;
      const a = data[index];
      const b = data[index + STRIDE];
      const c = data[index + 2 * STRIDE];
      const d = data[index + 3 * STRIDE];
      re[k] = a - d;
      im[k] = b + c;
      re[N - k] = a + d;
      im[N - k] = c - b;
    }
    transform(true);
    const until = Math.min(N, samples - start);
    for (let n = Math.max(0, -start); n < until; n++) {
      leftOut[start + n] += re[n] * synthesis[n];
      rightOut[start + n] += im[n] * synthesis[n];
    }
  }
  const pcm = new Int16Array(samples * 2);
  for (let i = 0; i < samples; i++) {
    pcm[2 * i] = Math.round(Math.max(-1, Math.min(1, leftOut[i])) * 32767);
    pcm[2 * i + 1] = Math.round(Math.max(-1, Math.min(1, rightOut[i])) * 32767);
  }
  return pcm;
}

module.exports = { analyze, synthesize, SHAPE };
