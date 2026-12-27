// Односторонний перенос пользовательских списков. В Quad сохраняются только найденные записи
// целевых источников. Нет импорта аудио Spotify, анализа его потока или фоновой синхронизации.
const fs = require('node:fs/promises');
const { dialog } = require('electron');
const oauth = require('./oauth');
const id = 'spotify';
const name = 'Spotify';
const isConnected = () => oauth.connected(id);
const login = (parent, clientId) => oauth.login(id, parent, clientId);
const valid = (value) => /^[a-zA-Z0-9]{22}$/.test(value);
let catalogue = new Map();
let transfer = null;

async function logout() {
  cancel();
  catalogue.clear();
  await oauth.logout(id);
}
function cancel() {
  if (transfer) transfer.cancelled = true;
  transfer = null;
}
async function pages(route, active) {
  const all = [];
  let more = true;
  while (more) {
    if (active?.cancelled) throw new Error('Перенос отменён');
    const page = await oauth.get(id, route, { limit: 50, offset: all.length });
    all.push(...page.items);
    more = page.next && page.items.length;
  }
  return all;
}
function remember(entries) {
  cancel();
  catalogue = new Map(entries.map((entry) => [entry.id, entry]));
  return entries.map(({ id: key, title, size, url }) => ({ id: key, title, size, url }));
}

async function list() {
  const me = await oauth.get(id, 'me');
  const playlists = await pages('me/playlists');
  return remember([
    { id: 'liked', title: 'Мои любимые треки', url: 'https://open.spotify.com/collection/tracks' },
    ...playlists.filter((p) => p?.owner?.id === me.id && valid(p.id)).map((item) => ({
      id: item.id, title: item.name, size: item.items?.total ?? item.tracks?.total,
      url: 'https://open.spotify.com/playlist/' + item.id,
    })),
  ]);
}

function convert(item) {
  const track = item?.track ?? item?.item ?? item;
  if (!track || track.type === 'episode') return null;
  const title = track.trackName || track.name || (typeof track.track === 'string' ? track.track : null);
  const artist = track.artistName || track.artist || track.artists?.[0]?.name;
  if (typeof title !== 'string' || typeof artist !== 'string') return null;
  return { title: title.slice(0, 256), artist: artist.slice(0, 192), length: track.duration_ms ?? null };
}

async function fromFile(parent) {
  const selection = await dialog.showOpenDialog(parent, {
    properties: ['openFile'], title: 'Выбери Playlist или YourLibrary из архива Spotify',
    filters: [{ name: 'JSON Spotify', extensions: ['json'] }],
  });
  if (selection.canceled) return null;
  const file = selection.filePaths[0];
  if ((await fs.stat(file)).size > 32 * 1024 * 1024) throw new Error('Файл больше 32 МБ');
  const data = JSON.parse((await fs.readFile(file, 'utf8')).replace(/^\uFEFF/, ''));
  const playlists = data.playlists ?? [{ name: 'Мои любимые треки', items: data.tracks ?? data.items }];
  const entries = playlists.map((p, index) => {
    const songs = (p.items || []).map((item) => convert(typeof item.track === 'string' ? { track: item } : item)).filter(Boolean);
    return { title: String(p.name || 'Мой плейлист'), id: 'json-' + index, songs, size: songs.length };
  }).filter((p) => p.size);
  if (!entries.length) throw new Error('В файле нет плейлистов с названиями песен и артистами');
  return remember(entries);
}

const norm = (value) => String(value).normalize('NFKC').toLowerCase().replace(/ё/g, 'е')
  .replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

function match(track, song) {
  const title = norm(song.title);
  const artist = norm(song.artist);
  const actual = norm(track.title);
  const same = actual === title && track.artistList.some((a) => norm(a.name) === artist);
  if (!same && actual !== artist + ' ' + title) return false;
  return !song.length || !track.durationMs || Math.abs(track.durationMs - song.length) <= 5000;
}

async function preview(playlistId, services, notify) {
  const entry = catalogue.get(playlistId);
  if (!entry || !services.length) throw new Error('Добавь файлы или подключи Яндекс Музыку либо SoundCloud');
  cancel();
  const task = { cancelled: false, title: entry.title, rows: [] };
  transfer = task;
  const songs = entry.songs ?? (await pages(playlistId === 'liked' ? 'me/tracks'
    : 'playlists/' + playlistId + '/items', task)).map(convert).filter(Boolean);
  for (const song of songs) {
    if (task.cancelled) throw new Error('Перенос отменён');
    let found = null;
    for (const provider of services) {
      if (task.cancelled) throw new Error('Перенос отменён');
      const items = await provider.search(song.artist + ' ' + song.title).catch(() => null);
      found = items?.tracks.find((track) => match(track, song));
      if (found) break;
    }
    task.rows.push({ song, found });
    notify(task.rows.length, songs.length);
    if (services.some((s) => s.id !== 'files')) await new Promise((resolve) => setTimeout(resolve, 220));
  }
  if (task.cancelled) throw new Error('Перенос отменён');
  return task.rows.map(({ song, found }) => ({
    from: song.artist + ' — ' + song.title,
    to: found ? found.artists + ' — ' + found.title + ' · ' + found.providerName : null,
  }));
}
function take(indices) {
  if (!transfer || transfer.cancelled || !Array.isArray(indices)) throw new Error('Выбери плейлист ещё раз');
  const { title, rows } = transfer;
  const selected = new Set(indices);
  const tracks = rows.filter(({ found }, index) => found && selected.has(index)).map((row) => row.found);
  if (!tracks.length) throw new Error('Нет выбранных совпадений');
  cancel();
  return { title, tracks };
}
module.exports = { id, name, login, logout, isConnected, list, fromFile, preview, take, cancel };
