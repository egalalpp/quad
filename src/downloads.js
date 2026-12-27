const { app, dialog, shell } = require('electron');
const fs = require('node:fs/promises');
const { createReadStream, createWriteStream } = require('node:fs');
const path = require('node:path');
const { Readable } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const { buildTag, withoutExistingTag } = require('./id3');
const files = require('./providers/files');

const id = 'downloads';
const FILE_SCHEME = 'quad-file';
const MAX_NAME_LENGTH = 150;
const REQUEST_TIMEOUT = 120000;
const COVER_TIMEOUT = 15000;
const MAX_ADOPTED_PER_RUN = 20;

const settingsFile = () => path.join(app.getPath('userData'), 'settings.json');
const recordsFile = () => path.join(app.getPath('userData'), 'downloads.json');
const sameTrack = (a, b) => a.provider === b.provider && a.id === b.id;

async function readSettings() {
  try {
    return JSON.parse(await fs.readFile(settingsFile(), 'utf8'));
  } catch {
    return {};
  }
}

async function folder() {
  const { downloadFolder } = await readSettings();
  return downloadFolder ?? path.join(app.getPath('music'), 'Quad');
}

async function chooseFolder(parent) {
  const { canceled, filePaths } = await dialog.showOpenDialog(parent, {
    title: 'Папка для музыки',
    defaultPath: await folder(),
    properties: ['openDirectory', 'createDirectory'],
  });
  if (canceled) return folder();

  const [downloadFolder] = filePaths;
  await fs.writeFile(settingsFile(), JSON.stringify({ ...(await readSettings()), downloadFolder }));
  return downloadFolder;
}

async function openFolder() {
  const directory = await folder();
  await fs.mkdir(directory, { recursive: true });
  await shell.openPath(directory);
}

function fileName(track) {
  const name = `${track.artists} - ${track.title}`
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_')
    .replace(/[. ]+$/, '')
    .slice(0, MAX_NAME_LENGTH);
  return `${name}.mp3`;
}

const fileExists = (file) => fs.access(file).then(() => true, () => false);

/* Список скачанного */

async function readRecords() {
  try {
    return JSON.parse(await fs.readFile(recordsFile(), 'utf8'));
  } catch {
    return [];
  }
}

// Несколько скачиваний могут закончиться одновременно, поэтому запись идёт строго по очереди.
let writing = Promise.resolve();

function updateRecords(change) {
  writing = writing.catch(() => {}).then(async () => {
    await fs.writeFile(recordsFile(), JSON.stringify(change(await readRecords())));
  });
  return writing;
}

// Файл могли удалить руками: тогда трека в списке больше нет.
async function existingRecords() {
  const records = await readRecords();
  const flags = await Promise.all(records.map((record) => fileExists(record.file)));
  return records.filter((_record, index) => flags[index]);
}

async function recordOf(provider, trackId) {
  const record = (await readRecords()).find((item) => item.provider === provider && item.id === trackId);
  return record && await fileExists(record.file) ? record : null;
}

// Скачанный трек играет с диска: быстрее, без интернета и в полном качестве файла.
async function localStream(provider, trackId) {
  if (!await recordOf(provider, trackId)) return null;
  const parts = [provider, trackId].map(encodeURIComponent).join('/');
  return { url: `${FILE_SCHEME}://track/${parts}`, preview: false, quality: 'файл на диске', local: true };
}

// Только записи индекса. Путь из URL никогда не открывается напрямую.
// Плеер перематывает запросами с диапазоном байтов, поэтому они разбираются здесь.
async function serveFile(request) {
  const { hostname, pathname } = new URL(request.url);
  if (hostname === 'art') {
    const key = pathname.slice(1);
    if (!/^[\da-f]{32}$/.test(key)) return new Response(null, { status: 404 });
    const entry = await files.record(key);
    const headers = { 'Access-Control-Allow-Origin': '*', 'X-Content-Type-Options': 'nosniff' };
    if (entry?.picture) {
      const { offset, size, type } = entry.picture;
      const stream = createReadStream(entry.file, { start: offset, end: offset + size - 1 });
      return new Response(Readable.toWeb(stream), {
        headers: { ...headers, 'Content-Type': type, 'Content-Length': String(size) },
      });
    }
    // У треков без рисунка остаётся узнаваемая обложка, в том числе на стене.
    const hue = parseInt(key.slice(0, 4), 16) % 360;
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 200">'
      + '<defs><linearGradient id="g" x2="1" y2="1"><stop stop-color="hsl(' + hue + ',42%,43%)"/>'
      + '<stop offset="1" stop-color="#121319"/></linearGradient></defs><rect width="200" height="200" fill="url(#g)"/>'
      + '<g fill="none" stroke="white" opacity=".8"><circle cx="100" cy="100" r="52"/><circle cx="100" cy="100" r="45"/>'
      + '<rect x="88" y="88" width="24" height="24" transform="rotate(15 100 100)"/></g></svg>';
    return new Response(svg, { headers: { ...headers, 'Content-Type': 'image/svg+xml' } });
  }
  if (hostname !== 'track') return new Response(null, { status: 404 });
  const [provider, trackId] = pathname.slice(1).split('/').map(decodeURIComponent);
  const record = provider === files.id ? await files.record(trackId) : await recordOf(provider, trackId);
  if (!record) return new Response(null, { status: 404 });

  const { size } = await fs.stat(record.file);
  const range = /^bytes=(\d*)-(\d*)$/.exec(request.headers.get('range') ?? '');
  let start = 0;
  let end = size - 1;
  if (range?.[1]) start = Number(range[1]);
  if (range?.[2]) end = range[1] ? Math.min(Number(range[2]), size - 1) : size - 1;
  if (range && !range[1] && range[2]) start = Math.max(0, size - Number(range[2]));

  const headers = {
    'Accept-Ranges': 'bytes',
    'Access-Control-Allow-Origin': '*',
    'Content-Length': String(end - start + 1),
    'Content-Type': record.type ?? 'audio/mpeg',
  };
  if (start >= size || start > end) return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${size}` } });
  if (range) headers['Content-Range'] = `bytes ${start}-${end}/${size}`;

  return new Response(Readable.toWeb(createReadStream(record.file, { start, end })), {
    status: range ? 206 : 200,
    headers,
  });
}

async function isSaved(track) {
  if (await fileExists(path.join(await folder(), fileName(track)))) return true;
  return (await existingRecords()).some((record) => sameTrack(record, track));
}

async function library() {
  return { provider: id, id, title: 'Скачанные', count: (await existingRecords()).length, cover: null };
}

async function collection() {
  const records = await existingRecords();
  return { tracks: records.reverse().map(({ file: _file, ...track }) => track), nextOffset: null };
}

// Файлы, скачанные до появления списка: по имени файла ищем, какой это был трек.
async function adopt(findTracks) {
  const directory = await folder();
  const known = new Set((await readRecords()).map((record) => path.basename(record.file)));
  const names = (await fs.readdir(directory).catch(() => []))
    .filter((name) => name.endsWith('.mp3') && !known.has(name))
    .slice(0, MAX_ADOPTED_PER_RUN);

  for (const name of names) {
    const tracks = await findTracks(name.slice(0, -'.mp3'.length).replace(' - ', ' ')).catch(() => []);
    const track = tracks.find((item) => fileName(item) === name);
    if (track) await updateRecords((list) => [...list, { ...track, file: path.join(directory, name) }]);
  }
}

// Без обложки трек всё равно сохраняется: она украшение, а не повод терять файл.
async function loadCover(track) {
  const url = track.coverLarge ?? track.cover;
  if (!url) return null;
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(COVER_TIMEOUT) });
    if (!response.ok) return null;
    const mime = response.headers.get('content-type')?.split(';')[0] ?? 'image/jpeg';
    return { mime, data: Buffer.from(await response.arrayBuffer()) };
  } catch {
    return null;
  }
}

async function save(track, stream, lyrics) {
  if (stream.preview) throw new Error('Доступен только отрывок');

  const directory = await folder();
  await fs.mkdir(directory, { recursive: true });
  const target = path.join(directory, fileName(track));
  const partial = `${target}.part`;

  const [response, cover] = await Promise.all([
    fetch(stream.url, { signal: AbortSignal.timeout(REQUEST_TIMEOUT) }),
    loadCover(track),
  ]);
  if (!response.ok) throw new Error(`Файл недоступен: ${response.status}`);

  // Недокачанный файл не должен выглядеть как готовый трек.
  try {
    await fs.writeFile(partial, buildTag({ track, lyrics, cover }));
    await pipeline(Readable.fromWeb(response.body), withoutExistingTag(), createWriteStream(partial, { flags: 'a' }));
    await fs.rename(partial, target);
  } catch (error) {
    await fs.rm(partial, { force: true });
    throw error;
  }

  await updateRecords((list) => [
    ...list.filter((record) => !sameTrack(record, track)),
    { ...track, file: target },
  ]);
  return target;
}

module.exports = {
  FILE_SCHEME,
  id,
  folder,
  chooseFolder,
  openFolder,
  save,
  isSaved,
  recordOf,
  library,
  collection,
  adopt,
  localStream,
  serveFile,
};
