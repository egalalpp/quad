const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { VoiceCache, RATE, STEP, OVERLAP, USABLE, countOf, byteCount } = require('../src/voice-cache');

test('Quad Voice covers the whole track including the last overlap', () => {
  for (const length of [1, OVERLAP, USABLE - 1, USABLE, USABLE + 1, RATE * 250, RATE * 720]) {
    let frames = 0;
    for (let i = 0; i < countOf(length); i++) {
      frames += byteCount(length, i) / 4 - (i ? OVERLAP : 0);
    }
    assert.equal(frames, length);
  }
});

test('Quad Voice resumes from the end, preserves PCM16 and ignores a truncated chunk', async (t) => {
  const file = path.join(os.tmpdir(), 'quad-voice-' + randomUUID() + '.qvc');
  t.after(() => fs.unlink(file).catch((error) => { if (error.code !== 'ENOENT') throw error; }));
  const load = async () => {
    const cache = new VoiceCache(file);
    await cache.load();
    return cache;
  };
  const length = STEP * 2 + OVERLAP + 23;
  const pcm = (i) => new Int16Array(byteCount(length, i) / 2).fill((i + 1) * 101);
  const first = await load();
  await first.save(2, length, pcm(2));
  const resumed = await load();
  assert.equal(resumed.complete, false);
  assert.equal(resumed.has(2), true);
  await resumed.save(0, length, pcm(0));
  await resumed.save(1, length, pcm(1));
  const done = await load();
  assert.equal(done.complete, true);
  for (let i = 0; i < 3; i++) assert.deepEqual(await done.read(i), Buffer.from(pcm(i).buffer));
  await fs.truncate(file, done.end - 6);
  const interrupted = await load();
  assert.equal(interrupted.has(1), false);
  assert.equal(interrupted.has(2), true);
  await interrupted.save(1, length, pcm(1));
  assert.equal((await load()).complete, true);
});
