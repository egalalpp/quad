// Списки Яндекса хранятся отдельно. kind уникален только в пределах владельца.
const provider = 'yandex';
const date = (item) => Date.parse(item?.timestamp ?? item?.compositeData?.timestamp) || 0;
const newestFirst = (a, b) => date(b) - date(a);
const arrayOf = (value, key) => {
  const list = Array.isArray(value) ? value : value?.[key] ?? value?.items ?? value?.library?.[key];
  return Array.isArray(list) ? list.filter(Boolean) : [];
};

function coverUrl(uri, size = '400x400') {
  if (typeof uri !== 'string' || !uri) return null;
  const path = uri.replace(/^(?:https?:)?\/\//i, '').replace('%%', size);
  return 'https://' + path;
}

function playlistRef(entry, defaultOwner) {
  const item = entry?.playlist ?? entry;
  const composite = entry?.compositeData ?? item?.compositeData ?? item?.playlistId ?? entry?.playlistId;
  const raw = typeof item === 'string' ? item : entry?.id ?? item?.id;
  const pair = /^(\d+):(\d+)$/.exec(typeof composite === 'string' ? composite : raw);
  const owner = item?.owner?.uid ?? item?.uid ?? composite?.uid ?? pair?.[1] ?? defaultOwner;
  const kind = item?.kind ?? composite?.kind ?? pair?.[2];
  const uuid = item?.playlistUuid ?? item?.uuid ?? entry?.playlistUuid;
  if (/^\d+$/.test(owner) && /^\d+$/.test(kind)) return String(owner) + ':' + kind;
  if (typeof uuid === 'string' && /^[\w-]{8,80}$/.test(uuid)) return 'uuid:' + uuid;
  return null;
}

function playlistCard(ref, item, owned) {
  const id = owned && !ref.startsWith('uuid:') ? ref.split(':')[1] : 'playlist:' + ref;
  return {
    provider, id, collectionId: id, kind: 'playlist', group: owned ? 'playlists' : 'collections',
    title: item.title || 'Сборник',
    count: item.trackCount ?? item.tracks?.length,
    cover: coverUrl(item.cover?.uri ?? item.ogImage ?? item.cover?.itemsUri?.[0] ?? item.coverUri),
  };
}

function albumsFrom(response) {
  const items = new Map();
  for (const entry of arrayOf(response, 'albums').sort(newestFirst)) {
    const album = entry.album ?? entry;
    if (!album.title || album.id == null || album.available === false) continue;
    const id = 'album:' + album.id;
    if (!items.has(id)) items.set(id, {
      provider, id, collectionId: id, kind: 'album',
      group: album.type === 'compilation' || album.isCompilation ? 'collections' : 'albums',
      title: album.title, count: album.trackCount, cover: coverUrl(album.coverUri),
    });
  }
  return [...items.values()];
}

// Синхронизируем только лайки плейлистов. Ответ содержит пары uid:kind без треков.
async function syncLiked(get) {
  const result = await get('/collection/sync', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ likedPlaylists: { allValuesRequired: true } }),
  });
  const section = result?.values?.likedPlaylists;
  const values = section?.values;
  if (section?.error || !values) return null;
  return values.liked ?? values.playlists ?? (Array.isArray(values) ? values : null);
}

async function resolveNames(saved, get) {
  const missing = [...saved.keys()].filter((key) => !saved.get(key).item.title && !key.startsWith('uuid:'));
  function apply(batch) {
    for (const entry of arrayOf(batch, 'playlists')) {
      const row = saved.get(playlistRef(entry));
      if (row) row.item = entry.playlist ?? entry;
    }
  }
  for (let i = 0; i < missing.length; i += 50) {
    const refs = missing.slice(i, i + 50);
    // Укороченные карточки без загрузки содержимого каждого плейлиста.
    apply(await get('/playlists/list', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(refs.map((ref) => ['playlist-ids', ref])),
    }).catch(() => null));
    const remaining = refs.filter((ref) => !saved.get(ref).item.title);
    if (remaining.length) {
      const query = new URLSearchParams({ playlistIds: remaining.join(',') });
      apply(await get('/playlists?' + query).catch(() => null));
    }
  }
}

async function collections(user, get) {
  const base = '/users/' + encodeURIComponent(user);
  const [owned, albums, liked, sync] = await Promise.allSettled([
    get(base + '/playlists/list'),
    get(base + '/likes/albums?rich=true'),
    get(base + '/likes/playlists'),
    syncLiked(get),
  ]);
  const own = new Map();
  const saved = new Map();
  const aliases = new Map();
  const add = (entry, fromList = false) => {
    const item = entry?.playlist ?? entry;
    const ref = playlistRef(entry, fromList ? user : null);
    if (!ref || !item) return;
    const uuid = item.playlistUuid ?? item.uuid;
    const key = aliases.get(ref) ?? (uuid ? aliases.get('uuid:' + uuid) : null) ?? ref;
    if (uuid) aliases.set('uuid:' + uuid, key);
    aliases.set(ref, key);
    if (fromList && (key.startsWith(String(user) + ':') || key.startsWith('uuid:'))) {
      own.set(key, playlistCard(key, item, true));
      saved.delete(key);
      return;
    }
    if (own.has(key)) return;
    const existing = saved.get(key);
    saved.set(key, {
      item: existing?.item.title ? existing.item : item,
      at: Math.max(date(entry), existing?.at ?? 0),
    });
  };
  for (const entry of arrayOf(owned.value, 'playlists')) add(entry, true);
  for (const entry of arrayOf(liked.value, 'playlists')) add(entry);
  if (Array.isArray(sync.value)) {
    for (const entry of sync.value) add(entry);
  } else if (!saved.size) {
    // Старые клиенты не всегда получают раздел likedPlaylists.
    const all = await get('/library/all-ids').catch(() => null);
    for (const [ref, mark] of Object.entries(all?.playlists ?? {})) {
      if (mark === 1) add(ref);
    }
  }
  await resolveNames(saved, get);
  return [
    ...own.values(),
    ...albumsFrom(albums.value),
    ...[...saved].sort((a, b) => b[1].at - a[1].at).map(([ref, { item }]) => playlistCard(ref, item, false)),
  ];
}

async function playlistTrackIds(ref, get) {
  const [owner, kind] = ref.split(':');
  const path = owner === 'uuid' ? '/playlist/' + encodeURIComponent(kind)
    : '/users/' + encodeURIComponent(owner) + '/playlists/' + encodeURIComponent(kind);
  const result = await get(path);
  const tracks = result?.tracks ?? result?.playlist?.tracks;
  if (!Array.isArray(tracks)) throw new Error('Не удалось открыть сборник Яндекса');
  return tracks.map((entry) => typeof entry === 'object' ? entry?.id ?? entry?.track?.id : entry)
    .filter((id) => id != null).map(String);
}

module.exports = { collections, coverUrl, playlistTrackIds };
