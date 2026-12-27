// Проверка упакованного плеера на Windows-раннере GitHub. Без окна, аудиоустройств,
// скачивания весов и доступа к трекам. Вместо нейросети один узел ONNX Identity.
const assert = require('node:assert/strict');
const path = require('node:path');
const { app } = require('electron');
const { onnx } = require('../node_modules/onnxruntime-web/lib/onnxjs/ort-schema/protobuf/onnx.js');
const src = path.resolve(__dirname, '../dist/Quad-win32-x64/resources/app.asar/src');
const VoiceEngine = require(path.join(src, 'voice-engine.js'));
const { CHUNK, TRIM, USABLE } = require(path.join(src, 'voice-cache.js'));

function identity() {
  const shape = { dim: [1, 4, 2048, 256].map((dimValue) => ({ dimValue })) };
  const tensor = (name) => ({ name, type: { tensorType: { elemType: 1, shape } } });
  const graph = {
    name: 'QuadVoiceCheck', input: [tensor('X')], output: [tensor('Y')],
    node: [{ opType: 'Identity', input: ['X'], output: ['Y'] }],
  };
  return Uint8Array.from(onnx.ModelProto.encode({ irVersion: 8, opsetImport: [{ version: 13 }], graph }).finish());
}

async function check() {
  const engine = new VoiceEngine(identity());
  // На виртуальной машине нет физической видеокарты. Проверяем нативный путь,
  // включая загрузку библиотек из asar.unpacked и обмен данными с utilityProcess.
  engine.backends = ['cpu'];
  try {
    const left = new Float32Array(CHUNK);
    const right = new Float32Array(CHUNK);
    left[TRIM + 8192] = 0.6;
    right[TRIM + 4096] = -0.3;
    const pcm = await engine.run({ left, right, samples: USABLE });
    assert.equal(engine.backend, 'cpu');
    assert.equal(pcm.length, USABLE * 2);
    assert.ok(pcm[2 * 8192] > 12000 && pcm[2 * 8192] < 14000);
    assert.ok(pcm[2 * 4096 + 1] < -6000 && pcm[2 * 4096 + 1] > -7000);
    assert.equal(pcm[2 * 8192 + 1], 0);
    console.log('Packaged native ONNX runtime and stereo IPC OK');
  } finally { engine.stop(); }
}

app.disableHardwareAcceleration();
app.whenReady().then(check).then(() => app.exit(0), (error) => {
  console.error(error);
  app.exit(1);
});
