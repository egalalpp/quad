// Читаем только заголовки и теги. В индекс попадают смещения обложек, не сами картинки.
const fs = require('node:fs/promises');
const path = require('node:path');
const MAX_TAG = 16 * 1024 * 1024;
const ascii = (buffer, at, length) => buffer.toString('latin1', at, at + length);
const syncInt = (b, i) => b[i] * 2097152 + b[i + 1] * 16384 + b[i + 2] * 128 + b[i + 3];

function clean(value) {
  return value?.replace(/\0+$/g, '').replace(/\0/g, ', ').trim().slice(0, 512);
}

function picture(tags, data, pos, size, offset) {
  if (tags.picture || size <= 0 || pos < 0 || pos + size > data.length) return;
  const type = data[pos] === 255 && data[pos + 1] === 216 ? 'image/jpeg'
    : ascii(data, pos + 1, 3) === 'PNG' ? 'image/png'
      : ascii(data, pos + 8, 4) === 'WEBP' ? 'image/webp' : null;
  if (type) tags.picture = { offset: offset + pos, size, type };
}

function textOf(data, encoding) {
  const codec = ['windows-1252', 'utf-16le', 'utf-16be', 'utf-8'][encoding];
  if (!codec) return '';
  const be = encoding === 1 && data[0] === 254 && data[1] === 255;
  return clean(new TextDecoder(be ? 'utf-16be' : codec).decode(data));
}

const ID3_KEYS = {
  TIT2: 'title', TPE1: 'artist', TPE2: 'albumArtist', TALB: 'album',
  TCON: 'genre', TYER: 'year', TDRC: 'year', TRCK: 'track', TPOS: 'disc', TLEN: 'length',
  TT2: 'title', TP1: 'artist', TAL: 'album', TCO: 'genre', TYE: 'year', TRK: 'track',
};

function id3(data, tags, offset) {
  const version = data[3];
  if (version < 2 || version > 4) return;
  let at = 10;
  if (data[5] & 64) at += version === 4 ? syncInt(data, at) : 4 + data.readUInt32BE(at);
  const old = version === 2;
  while (at + 10 <= data.length) {
    const key = ascii(data, at, old ? 3 : 4);
    const size = old ? data.readUIntBE(at + 3, 3)
      : version === 4 ? syncInt(data, at + 4) : data.readUInt32BE(at + 4);
    at += old ? 6 : 10;
    if (size <= 0 || at + size > data.length || !/^[A-Z0-9]+$/.test(key)) break;
    const frame = data.subarray(at, at + size);
    if (ID3_KEYS[key]) tags[ID3_KEYS[key]] = textOf(frame.subarray(1), frame[0]);
    if (key === 'APIC' || key === 'PIC') {
      let start = old ? 5 : frame.indexOf(0, 1) + 2;
      if (start > 1) {
        const step = frame[0] === 1 || frame[0] === 2 ? 2 : 1;
        for (; start < size; start += step) {
          if (!frame[start] && (step === 1 || !frame[start + 1])) break;
        }
        start += step;
        picture(tags, frame, start, size - start, at + offset);
      }
    }
    at += size;
  }
}

async function mp3(read, size, tags) {
  const head = await read(0, 10);
  let start = 0;
  if (ascii(head, 0, 3) === 'ID3') {
    start = syncInt(head, 6) + 10;
    if (start <= MAX_TAG) id3(await read(0, start), tags, 0);
  }
  const tail = await read(Math.max(0, size - 128), 128);
  if (ascii(tail, 0, 3) === 'TAG') {
    tags.title ||= clean(ascii(tail, 3, 30));
    tags.artist ||= clean(ascii(tail, 33, 30));
    tags.album ||= clean(ascii(tail, 63, 30));
    tags.year ||= clean(ascii(tail, 93, 4));
    size -= 128;
  }
  const frames = await read(start, 16384);
  for (let i = 0; i + 54 < frames.length; i++) {
    if (frames[i] !== 255 || (frames[i + 1] & 230) !== 226) continue;
    const version = (frames[i + 1] >> 3) & 3;
    if (version === 1) continue;
    const v1 = version === 3;
    const rates = v1 ? [0,32,40,48,56,64,80,96,112,128,160,192,224,256,320]
      : [0,8,16,24,32,40,48,56,64,80,96,112,128,144,160];
    const rate = rates[frames[i + 2] >> 4];
    const hz = [44100,48000,32000][(frames[i + 2] >> 2) & 3] / (v1 ? 1 : version === 2 ? 2 : 4);
    if (!rate || !hz) continue;
    const mono = frames[i + 3] >> 6 === 3;
    const x = i + 4 + (v1 ? (mono ? 17 : 32) : (mono ? 9 : 17));
    let count = 0;
    if (['Xing', 'Info'].includes(ascii(frames, x, 4)) && (frames[x + 7] & 1)) count = frames.readUInt32BE(x + 8);
    else if (ascii(frames, i + 36, 4) === 'VBRI') count = frames.readUInt32BE(i + 50);
    tags.durationMs = count ? count * (v1 ? 1152 : 576) * 1000 / hz : (size - start - i) * 8 / rate;
    break;
  }
}

function comments(block, tags) {
  const names = { TITLE: 'title', ARTIST: 'artist', ALBUMARTIST: 'albumArtist', ALBUM: 'album',
    GENRE: 'genre', DATE: 'year', YEAR: 'year', TRACKNUMBER: 'track', DISCNUMBER: 'disc' };
  let at = block.readUInt32LE(0) + 4;
  const count = block.readUInt32LE(at);
  at += 4;
  for (let i = 0; i < count && at + 4 <= block.length; i++) {
    const len = block.readUInt32LE(at);
    at += 4;
    const text = block.toString('utf8', at, at + len);
    const eq = text.indexOf('=');
    const name = names[text.slice(0, eq).toUpperCase()];
    if (name && eq > 0) tags[name] ||= clean(text.slice(eq + 1));
    at += len;
  }
}

async function flac(read, size, tags) {
  let at = 4;
  for (let i = 0; i < 128 && at + 4 < size; i++) {
    const header = await read(at, 4);
    const type = header[0] & 127;
    const length = header.readUIntBE(1, 3);
    at += 4;
    if (type === 0) {
      const info = await read(at, 34);
      const hz = info.readUIntBE(10, 3) >>> 4;
      const samples = (info[13] & 15) * 4294967296 + info.readUInt32BE(14);
      if (hz) tags.durationMs = samples * 1000 / hz;
    } else if (type === 4 && length < MAX_TAG) {
      comments(await read(at, length), tags);
    } else if (type === 6 && !tags.picture && length <= MAX_TAG) {
      const block = await read(at, length);
      const desc = 8 + block.readUInt32BE(4);
      const pos = desc + 24 + block.readUInt32BE(desc);
      picture(tags, block, pos, block.readUInt32BE(pos - 4), at);
    }
    at += length;
    if (header[0] & 128) break;
  }
}

async function wav(read, size, tags) {
  const names = { INAM: 'title', IART: 'artist', IPRD: 'album', IGNR: 'genre', ICRD: 'year', ITRK: 'track' };
  let bytesPerSecond = 0;
  for (let at = 12, i = 0; i < 512 && at + 8 <= size; i++) {
    const head = await read(at, 8);
    const name = ascii(head, 0, 4);
    const length = head.readUInt32LE(4);
    at += 8;
    if (name === 'fmt ') bytesPerSecond = (await read(at, 12)).readUInt32LE(8);
    if (name === 'data' && bytesPerSecond) tags.durationMs = length * 1000 / bytesPerSecond;
    if (name.toLowerCase() === 'id3 ' && length <= MAX_TAG) id3(await read(at, length), tags, at);
    if (name === 'LIST' && length <= MAX_TAG) {
      const list = await read(at, length);
      if (ascii(list, 0, 4) === 'INFO') {
        for (let p = 4; p + 8 <= list.length;) {
          const key = names[ascii(list, p, 4)];
          const len = list.readUInt32LE(p + 4);
          if (key) tags[key] = clean(list.toString('utf8', p + 8, p + 8 + len));
          p += 8 + len + (len % 2);
        }
      }
    }
    at += length + (length % 2);
  }
}

async function readTags(file, size) {
  const handle = await fs.open(file, 'r');
  const read = async (position, length) => {
    const buffer = Buffer.alloc(Math.max(0, Math.min(length, size - position, MAX_TAG)));
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, position);
    return buffer.subarray(0, bytesRead);
  };
  const tags = {};
  try {
    await ({ '.mp3': mp3, '.wav': wav, '.flac': flac })[path.extname(file).toLowerCase()](read, size, tags);
  } catch (error) {
    // Битый тег не мешает декодеру браузера попробовать открыть саму запись.
    if (!(error instanceof RangeError)) throw error;
  } finally {
    await handle.close();
  }
  const length = Number(tags.length) || tags.durationMs;
  tags.durationMs = Number.isFinite(length) && length > 0 ? Math.round(length) : 0;
  return tags;
}

module.exports = { readTags };
