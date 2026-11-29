const assert = require('node:assert/strict');
const { test } = require('node:test');
const { buildActivity, encode, fit } = require('../src/discord-rpc');

test('кодирует IPC-кадр с опкодом, длиной в байтах и JSON', () => {
  const frame = encode(0, { v: 1, client_id: '123456789012345678' });
  assert.equal(frame.readUInt32LE(0), 0);
  const length = frame.readUInt32LE(4);
  const body = frame.subarray(8).toString('utf8');
  assert.equal(Buffer.byteLength(body, 'utf8'), length);
  assert.deepEqual(JSON.parse(body), { v: 1, client_id: '123456789012345678' });
});

test('строки приводятся к ограничениям Discord по длине', () => {
  assert.equal(fit('', 128), null);
  assert.equal(fit('X', 128).length, 2);
  assert.equal(fit('a'.repeat(200), 128).length, 128);
});

test('собирает статус Listening с таймингом в миллисекундах, обложкой, иконкой Quad и кнопкой', () => {
  const now = 1700000100000;
  const activity = buildActivity({
    playing: true,
    currentTime: 30,
    duration: 210,
    track: {
      title: 'JUDAS',
      artists: 'SAY3AM',
      album: 'Single',
      cover: 'https://avatars.yandex.net/get-music-content/1/cover/300x300',
      url: 'https://music.yandex.ru/track/123',
    },
  }, now);

  assert.equal(activity.type, 2);
  assert.equal(activity.details, 'JUDAS');
  assert.equal(activity.state, 'SAY3AM');
  assert.deepEqual(activity.timestamps, { start: 1700000070000, end: 1700000280000 });
  assert.equal(activity.assets.large_image, 'https://avatars.yandex.net/get-music-content/1/cover/300x300');
  assert.equal(activity.assets.large_text, 'Single');
  assert.match(activity.assets.small_image, /^https:\/\/raw\.githubusercontent\.com\/.*icon\.png$/);
  assert.deepEqual(activity.buttons, [{ label: 'Открыть трек', url: 'https://music.yandex.ru/track/123' }]);
});

test('на паузе или без трека статус очищается', () => {
  assert.equal(buildActivity({ playing: false, track: { title: 'Song', artists: 'Art' } }), null);
  assert.equal(buildActivity({ playing: true, track: null }), null);
});

test('локальные и не-https адреса обложек подменяются иконкой Quad, ссылки не передаются', () => {
  const activity = buildActivity({
    playing: true,
    currentTime: 0,
    duration: 0,
    track: {
      title: 'Local',
      artists: 'Me',
      cover: 'quad-file://local/1',
      url: 'file:///a.mp3',
    },
  });
  assert.match(activity.assets.large_image, /^https:\/\/raw\.githubusercontent\.com\/.*icon\.png$/);
  assert.equal(activity.assets.small_image, undefined);
  assert.equal(activity.buttons, undefined);
});
