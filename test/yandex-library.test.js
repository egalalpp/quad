const test = require('node:test');
const assert = require('node:assert/strict');
const { collections, playlistTrackIds } = require('../src/providers/yandex-library');

const sync = (liked) => ({ values: { likedPlaylists: { values: { liked } } } });

test('Яндекс сохраняет собственные списки, объединяет лайки и открывает список по ID владельца', async () => {
  const calls = new Map();
  const get = async (path, options) => {
    calls.set(path, options);
    if (path === '/users/5/playlists/list') return [
      { kind: 7, title: 'Свой' },
      { kind: 7, owner: { uid: 8 }, title: 'Подборка' },
    ];
    if (path === '/users/5/likes/albums?rich=true') return [
      { album: { id: 21, type: 'compilation', title: 'Сборник года' } },
      { album: { id: 22, title: 'Альбом' } },
    ];
    if (path === '/users/5/likes/playlists') return [
      { playlist: { uid: 5, kind: 7, title: 'Свой' } },
      { playlist: { uid: 8, kind: 7, title: 'Подборка' } },
      { playlist: { owner: { uid: 10 }, kind: 7, title: 'Вечер' } },
      { id: '11:7' },
      { uid: 12, kind: 9, title: 'Утро' },
      { playlist: null },
    ];
    if (path === '/collection/sync') return sync([
      { compositeData: { uid: 10, kind: 7 } }, { compositeData: { uid: 11, kind: 7 } },
      { compositeData: { uid: 13, kind: 7, timestamp: '2025-03-01' } },
    ]);
    if (path === '/playlists/list') return { playlists: [
      { uid: 13, kind: 7, title: 'Ночь', trackCount: 2, cover: { uri: 'avatars.yandex.net/a/%%' } },
      { uid: 11, kind: 7, title: 'День' },
    ] };
    if (path === '/users/13/playlists/7') return { tracks: [{ id: 1 }, { track: { id: 2 } }, {}] };
  };
  const rows = await collections(5, get);
  assert.deepEqual(rows.filter((item) => item.group === 'playlists').map((item) => item.id), ['7']);
  assert.deepEqual(rows.filter((item) => item.group === 'albums').map((item) => item.id), ['album:22']);
  assert.deepEqual(rows.filter((item) => item.group === 'collections').map((item) => item.title),
    ['Сборник года', 'Ночь', 'Подборка', 'Вечер', 'День', 'Утро']);
  const liked = rows.find((item) => item.id === 'playlist:13:7');
  assert.equal(liked.cover, 'https://avatars.yandex.net/a/400x400');
  assert.equal(liked.count, 2);
  assert.equal(calls.has('/library/all-ids'), false);
  assert.deepEqual(JSON.parse(calls.get('/collection/sync').body), { likedPlaylists: { allValuesRequired: true } });
  assert.deepEqual(calls.get('/playlists/list').body.getAll('playlist-ids'), ['11:7', '13:7']);
  assert.equal([...calls.keys()].some((p) => p.startsWith('/playlists?')), false);
  assert.deepEqual(await playlistTrackIds(liked.id.slice('playlist:'.length), get), ['1', '2']);
});

test('Список ID восстанавливает лайки при недоступности обоих методов, отметка −1 не добавляется', async () => {
  const rows = await collections(1, async (path) => {
    if (path === '/library/all-ids') return { playlists: { '23:7': 1, '24:10': -1 } };
    if (path.startsWith('/playlists?')) return [{ uid: 23, kind: 7, title: 'Чужой сборник' }];
    throw new Error('Сеть недоступна');
  });
  assert.deepEqual(rows.map((item) => item.id), ['playlist:23:7']);
  assert.equal(rows[0].title, 'Чужой сборник');
});

test('Списки с UUID доступны, даже если обычные запросы завершились ошибкой', async () => {
  const get = async (path) => {
    if (path === '/users/1/likes/playlists') return { items: [
      { playlistUuid: 'ef71946d-0000-0000-0000-000000000001', title: 'Сборник' },
    ] };
    if (path === '/playlist/ef71946d-0000-0000-0000-000000000001') return { tracks: [{ id: 42 }] };
    throw new Error('Сеть недоступна');
  };
  const rows = await collections(1, get);
  assert.equal(rows.length, 1);
  assert.deepEqual(await playlistTrackIds(rows[0].collectionId.slice('playlist:'.length), get), ['42']);
});
