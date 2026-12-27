// Стерео PCM16 с небольшим перекрытием для плавного стыка. Сначала пишем звук,
// потом его смещение в оглавлении. Прерванный фрагмент не получит отметку готовности.
const fs = require('node:fs/promises');

const RATE = 44100;
const CHUNK = 261120;
const TRIM = 3072;
const OVERLAP = 16384;
const USABLE = CHUNK - 2 * TRIM;
const STEP = USABLE - OVERLAP;
const LIMIT = 720 * RATE;
const HEADER = 1024;
const SIGNATURE = 'QVC1';
const countOf = (length) => Math.max(1, Math.ceil((length - OVERLAP) / STEP));
const byteCount = (length, index) => 4 * Math.min(USABLE, length - index * STEP);
const validLength = (n) => Number.isSafeInteger(n) && n > 0 && n <= LIMIT;

async function readAt(file, start, size) {
  const block = Buffer.allocUnsafe(size);
  let i = 0;
  while (i < size) {
    const { bytesRead } = await file.read(block, i, size - i, start + i);
    if (!bytesRead) throw new Error('Фрагмент Quad Voice повреждён');
    i += bytesRead;
  }
  return block;
}

async function writeAt(file, start, block) {
  let i = 0;
  while (i < block.byteLength) {
    const { bytesWritten } = await file.write(block, i, block.byteLength - i, start + i);
    if (!bytesWritten) throw new Error('Не удалось сохранить фрагмент Quad Voice');
    i += bytesWritten;
  }
}

class VoiceCache {
  constructor(file) {
    this.file = file;
    this.positions = new Map();
    this.length = 0;
    this.end = HEADER;
  }

  get complete() { return this.length > 0 && this.positions.size === countOf(this.length); }

  async load() {
    const handle = await fs.open(this.file, 'r').catch((error) => {
      if (error.code !== 'ENOENT') throw error;
      return null;
    });
    if (!handle) return;
    try {
      const { size } = await handle.stat();
      if (size < HEADER) return;
      const header = await readAt(handle, 0, HEADER);
      const length = header.readUInt32LE(4);
      if (header.toString('ascii', 0, 4) !== SIGNATURE || !validLength(length)
        || header.readUInt32LE(8) !== STEP || header.readUInt32LE(12) !== OVERLAP) return;
      this.length = length;
      for (let i = 0; i < countOf(length); i++) {
        const pos = header.readUInt32LE(16 + i * 4);
        const end = pos + byteCount(length, i);
        if (pos >= HEADER && end <= size && end <= HEADER + countOf(length) * USABLE * 4) {
          this.positions.set(i, pos);
          this.end = Math.max(this.end, end);
        }
      }
    } finally { await handle.close(); }
  }

  has(index) { return this.positions.has(index); }

  async read(index) {
    if (!this.has(index)) throw new Error('Фрагмент ещё не готов');
    const handle = await fs.open(this.file, 'r');
    try {
      return await readAt(handle, this.positions.get(index), byteCount(this.length, index));
    } finally { await handle.close(); }
  }

  // Даже если прослушивание начато с конца трека, запись идёт без пустот.
  async save(index, length, pcm) {
    if (!validLength(length) || !Number.isInteger(index) || index < 0 || index >= countOf(length)
      || (this.length && this.length !== length) || this.has(index)
      || pcm.byteLength !== byteCount(length, index)) throw new Error('Некорректный фрагмент Quad Voice');
    const handle = await fs.open(this.file, this.length ? 'r+' : 'w+');
    try {
      if (!this.length) {
        const header = Buffer.alloc(HEADER);
        header.write(SIGNATURE);
        header.writeUInt32LE(length, 4);
        header.writeUInt32LE(STEP, 8);
        header.writeUInt32LE(OVERLAP, 12);
        await writeAt(handle, 0, header);
        this.length = length;
      }
      const at = this.end;
      await writeAt(handle, at, pcm);
      const position = Buffer.alloc(4);
      position.writeUInt32LE(at);
      await writeAt(handle, 16 + index * 4, position);
      this.positions.set(index, at);
      this.end += pcm.byteLength;
    } finally { await handle.close(); }
  }
}

module.exports = { VoiceCache, RATE, CHUNK, TRIM, STEP, OVERLAP, USABLE, validLength, countOf, byteCount };
