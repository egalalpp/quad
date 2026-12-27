const { app, dialog } = require('electron');
const { createHash } = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const { readTags } = require('./audio-tags');
const { parseSyncedLyrics } = require('../lyrics');

const id = 'files';
const name = 'Файлы';
const mediaHosts = ['quad-file://*/*'];
const mime = { '.flac': 'audio/flac', '.mp3': 'audio/mpeg', '.wav': 'audio/wav' };
const indexFile = () => path.join(app.getPath('userData'), 'files.json');
const key = (text) => createHash('sha256').update(text).digest('hex').slice(0, 32);
const norm = (value) => String(value ?? '').normalize('NFKC').toLowerCase().trim();
const fileKey = (file) => key(process.platform === 'win32' ? file.toLowerCase() : file);
let cache;
let pending;
let writing = Promise.resolve();

function hydrate({ sources, entries, likes }) {
  const byId = new Map(entries.map((entry) => [entry.track.id, entry]));
  return { sources, entries, likes, byId, tracks: entries.map((entry) => entry.track) };
}

async function load() {
  if (cache) return cache;
  pending ??= fs.readFile(indexFile(), 'utf8')
    .then((text) => hydrate(JSON.parse(text)))
    .catch((error) => {
      if (error.code !== 'ENOENT') throw error;
      return hydrate({ sources: [], entries: [], likes: [] });
    });
  cache = await pending;
  return cache;
}

function edit(change) {
  writing = writing.catch(() => {}).then(async () => {
    const current = await load();
    const next = await change(current);
    if (!next) return;
    const { sources, entries, likes } = next;
    const file = indexFile();
    await fs.writeFile(file + '.tmp', JSON.stringify({ sources, entries, likes }));
    await fs.rename(file + '.tmp', file);
    cache = hydrate(next);
  });
  return writing;
}

function makeEntry(file, stat, tags, source) {
  const trackId = fileKey(file);
  const ext = path.extname(file);
  const base = path.basename(file, ext).split(/\s+[-–—]\s+/);
  const artist = tags.artist || (base.length > 1 ? base[0] : '') || 'Неизвестный артист';
  const title = tags.title || (base.length > 1 ? base.slice(1).join(' - ') : base[0]) || path.basename(file);
  const artistId = key(norm(artist));
  const cover = 'quad-file://art/' + trackId + '?v=' + Math.floor(stat.mtimeMs);
  const album = tags.album || null;
  const track = {
    id: trackId, provider: id, providerName: name, title, artists: artist,
    artistList: [{ id: artistId, name: artist }],
    album, albumId: album ? key(norm(tags.albumArtist || artist) + '\n' + norm(album)) : null,
    albumArtists: tags.albumArtist || artist, trackNumber: parseInt(tags.track, 10) || null,
    discNumber: parseInt(tags.disc, 10) || null, year: parseInt(tags.year, 10) || null,
    genre: norm(tags.genre) || null, durationMs: tags.durationMs,
    format: ext.slice(1).toUpperCase(), cover, coverMedium: cover, coverLarge: cover,
    canDownload: false, lyrics: null, page: null,
  };
  return { file, source, mtime: stat.mtimeMs, size: stat.size, picture: tags.picture, track };
}

async function* walk(directory) {
  const handle = await fs.opendir(directory);
  for await (const item of handle) {
    if (item.isSymbolicLink()) continue;
    const file = path.join(directory, item.name);
    if (item.isDirectory()) yield* walk(file);
    else if (item.isFile() && mime[path.extname(file).toLowerCase()]) yield file;
  }
}

// Только вручную выбранные пути. Один открытый аудиофайл за раз, повторный обход по кнопке.
async function scan(sources, previous) {
  const entries = new Map();
  let errors = 0;
  for (const source of sources) {
    try {
      const paths = source.folder ? walk(source.path) : source.paths;
      for await (const file of paths) {
        const trackId = fileKey(file);
        if (entries.has(trackId) || !mime[path.extname(file).toLowerCase()]) continue;
        const old = previous.byId.get(trackId);
        try {
          const stat = await fs.lstat(file);
          if (!stat.isFile() || !stat.size) continue;
          if (stat.size === old?.size && stat.mtimeMs === old.mtime) {
            entries.set(trackId, { ...old, source: source.id });
          } else {
            entries.set(trackId, makeEntry(file, stat, await readTags(file, stat.size), source.id));
          }
        } catch (error) {
          if (old && error.code !== 'ENOENT') entries.set(trackId, old);
          errors++;
        }
      }
    } catch {
      // Съёмный диск или папка временно недоступны. Не теряем их индекс.
      for (const entry of previous.entries) {
        if (entry.source === source.id && !entries.has(entry.track.id)) entries.set(entry.track.id, entry);
      }
      errors++;
    }
  }
  return { entries: [...entries.values()], sources, likes: previous.likes, errors };
}

async function manage(parent, action, sourceId) {
  let addition;
  if (action === 'folder' || action === 'files') {
    const folder = action === 'folder';
    const { canceled, filePaths } = await dialog.showOpenDialog(parent, {
      title: folder ? 'Добавить папку в Quad' : 'Добавить музыку в Quad',
      properties: folder ? ['openDirectory'] : ['openFile', 'multiSelections'],
      filters: folder ? [] : [{ name: 'Музыка', extensions: ['mp3', 'flac', 'wav'] }],
    });
    if (canceled || !filePaths.length) return null;
    addition = folder
      ? { id: fileKey(filePaths[0]), folder, path: filePaths[0] }
      : { id: 'singles', folder, paths: filePaths.filter((file) => mime[path.extname(file).toLowerCase()]) };
    if (!folder && !addition.paths.length) throw new Error('Выбери MP3, FLAC или WAV');
  } else if (!['remove', 'refresh'].includes(action)) throw new Error('Неизвестное действие');

  let result;
  await edit(async (db) => {
    let sources = db.sources.slice();
    if (addition) {
      const prior = sources.find((s) => s.id === addition.id);
      if (prior && !addition.folder) addition.paths = [...new Set([...prior.paths, ...addition.paths])];
      sources = [...sources.filter((s) => s.id !== addition.id), addition];
    } else if (action === 'remove') sources = sources.filter((s) => s.id !== sourceId);
    const updated = await scan(sources, db);
    result = { count: updated.entries.length, errors: updated.errors };
    if (action === 'remove') {
      const valid = new Set(updated.entries.map((entry) => entry.track.id));
      updated.likes = db.likes.filter((item) => valid.has(item));
    }
    return updated;
  });
  return result;
}

async function status() {
  const { sources, tracks } = await load();
  return {
    connected: sources.length > 0, account: 'На компьютере', count: tracks.length,
    sources: sources.map((s) => ({ id: s.id, label: s.folder ? s.path : 'Отдельные файлы · ' + s.paths.length })),
  };
}
const isConnected = async () => (await load()).sources.length > 0;
const login = async (parent) => Boolean(await manage(parent, 'folder'));
const logout = () => edit(() => ({ entries: [], sources: [], likes: [] }));
const likedIds = async () => (await load()).likes;
function setLiked(trackId, liked) {
  return edit((db) => {
    const likes = db.likes.filter((item) => item !== trackId);
    if (liked && db.byId.has(trackId)) likes.unshift(trackId);
    return { ...db, likes };
  });
}
function artistCard(track) {
  const item = track.artistList[0];
  return { provider: id, kind: 'artist', id: item.id, collectionId: 'artist:' + item.id,
    title: item.name, subtitle: 'Исполнитель', cover: track.cover };
}
function albumList(tracks) {
  const albums = new Map();
  for (const track of tracks) {
    if (!track.albumId) continue;
    if (!albums.has(track.albumId)) albums.set(track.albumId, {
      provider: id, kind: 'album', group: 'albums', id: 'album:' + track.albumId, collectionId: 'album:' + track.albumId,
      title: track.album, subtitle: track.albumArtists, cover: track.cover, count: 0,
    });
    albums.get(track.albumId).count++;
  }
  return [...albums.values()];
}
async function library() {
  const { tracks, likes, byId } = await load();
  return [
    { provider: id, id: 'all', title: 'На компьютере', count: tracks.length, cover: tracks[0]?.cover },
    { provider: id, id: 'liked', title: 'Любимые файлы', count: likes.filter((k) => byId.has(k)).length },
    ...albumList(tracks),
  ];
}

async function collection(collectionId, offset = 0) {
  const db = await load();
  const [kind, value] = collectionId.split(':');
  let tracks = db.tracks;
  if (kind === 'liked') tracks = db.likes.map((k) => db.byId.get(k)?.track).filter(Boolean);
  if (kind === 'artist') tracks = tracks.filter((t) => t.artistList[0].id === value);
  if (kind === 'album') tracks = tracks.filter((t) => t.albumId === value)
    .sort((a, b) => a.discNumber - b.discNumber || a.trackNumber - b.trackNumber);
  const end = offset + 200;
  return { tracks: tracks.slice(offset, end), nextOffset: end < tracks.length ? end : null };
}
async function search(text) {
  const query = norm(text);
  const words = query.split(/\s+/);
  const all = (await load()).tracks;
  const tracks = all.filter((t) => {
    const haystack = norm([t.artists, t.title, t.album, t.genre].join(' '));
    return words.every((word) => haystack.includes(word));
  }).sort((a, b) => Number(norm(b.title) === query) - Number(norm(a.title) === query));
  const artists = [...new Map(tracks.filter((t) => norm(t.artists).includes(query))
    .map((t) => [t.artists, artistCard(t)])).values()].slice(0, 12);
  return { best: null, tracks: tracks.slice(0, 100), artists, albums: albumList(tracks).slice(0, 12) };
}
async function artist(artistId) {
  const tracks = (await load()).tracks.filter((t) => t.artistList[0].id === artistId);
  if (!tracks.length) throw new Error('Артист не найден');
  return { ...artistCard(tracks[0]), albums: albumList(tracks) };
}
async function artistNeighbours(artistId) {
  const { tracks } = await collection('artist:' + artistId);
  return { popular: tracks.slice(0, 24), similarArtistIds: [] };
}
async function randomTracks(count, skip = new Set()) {
  const db = await load();
  const list = db.tracks.filter((t) => !skip.has('files:' + t.id));
  for (let i = 0; i < Math.min(count, list.length); i++) {
    const j = i + Math.floor(Math.random() * (list.length - i));
    [list[i], list[j]] = [list[j], list[i]];
  }
  return list.slice(0, count);
}
async function similarTracks(trackId) {
  const db = await load();
  const seed = db.byId.get(trackId)?.track;
  if (!seed) return [];
  const rank = (t) => Number(t.artists === seed.artists) * 2 + Number(Boolean(t.genre) && t.genre === seed.genre);
  return db.tracks.filter((t) => t.id !== trackId && rank(t)).sort((a, b) => rank(b) - rank(a)).slice(0, 25);
}

async function record(trackId) {
  const entry = (await load()).byId.get(trackId);
  if (!entry) return null;
  const stat = await fs.lstat(entry.file).catch(() => null);
  if (!stat?.isFile()) return null;
  return { ...entry, type: mime[path.extname(entry.file).toLowerCase()] };
}
async function streamUrl(trackId) {
  const entry = await record(trackId);
  if (!entry) throw new Error('Файл недоступен. Обнови папки в аккаунтах');
  return { local: true, url: 'quad-file://track/files/' + trackId, quality: entry.track.format, preview: false };
}

async function lyrics(trackId) {
  const entry = await record(trackId);
  if (!entry) return null;
  const file = entry.file.slice(0, -path.extname(entry.file).length) + '.lrc';
  const stat = await fs.lstat(file).catch(() => null);
  if (!stat?.isFile() || stat.size > 1024 * 1024) return null;
  const lines = parseSyncedLyrics(await fs.readFile(file, 'utf8'));
  return lines.length ? { synced: true, lines, source: 'Файл LRC', writers: [] } : null;
}

module.exports = { id, name, mediaHosts, manage, status, isConnected, login, logout, likedIds, setLiked, lyrics,
  library, collection, search, artist, artistNeighbours, similarTracks, randomTracks, streamUrl, record,
  discover: () => randomTracks(40) };
