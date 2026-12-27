// Общая полка не копирует аудио. Страница хранит курсор каждого источника отдельно.
const id = 'unified';
const key = (track) => track.provider + ':' + track.id;
const fold = (text) => String(text ?? '').normalize('NFKC').toLowerCase().replace(/ё/g, 'е').trim();
const playableLibrary = (source) => source === 'files' ? 'all' : 'liked';

function summary(items) {
  const sources = items.filter((item) => item.id === playableLibrary(item.provider) || item.provider === 'downloads');
  return { provider: id, id: 'tracks', title: 'Вся музыка', count: null,
    subtitle: 'Лайки, файлы и скачанные', cover: sources.find((s) => s.cover)?.cover ?? null };
}

function interleave(lists) {
  const result = [];
  const length = Math.max(0, ...lists.map((list) => list.length));
  for (let index = 0; index < length; index++) {
    for (const list of lists) if (index < list.length) result.push(list[index]);
  }
  return result;
}

async function collection(connected, downloads, offset) {
  const sources = [...connected, downloads].filter((s) => !offset || Object.hasOwn(offset.after, s.id));
  const results = await Promise.allSettled(sources.map((source) => source.collection(
    source === downloads ? 'downloads' : playableLibrary(source.id), offset?.after?.[source.id] ?? 0,
  )));
  const after = {};
  const lists = [];
  const saved = new Set(offset?.saved ?? []);
  const failed = [];
  // Копии с диска приоритетнее одноимённой записи того же сервиса.
  results.forEach((result, index) => {
    if (result.status !== 'fulfilled') {
      failed.push(sources[index].name ?? 'Скачанные');
      return;
    }
    const { tracks, nextOffset } = result.value;
    if (sources[index] === downloads) tracks.forEach((track) => saved.add(key(track)));
    if (nextOffset != null) after[sources[index].id] = nextOffset;
  });
  results.forEach((result, index) => {
    if (result.status === 'fulfilled') {
      const { tracks } = result.value;
      lists.push(sources[index] === downloads ? tracks : tracks.filter((t) => !saved.has(key(t))));
    }
  });
  return { tracks: interleave(lists), failed, nextOffset: Object.keys(after).length ? { after, saved: [...saved] } : null };
}

function search(results, text) {
  const query = fold(text);
  const score = (item) => {
    const title = fold(item.title);
    if (title === query) return 4;
    if (title.startsWith(query)) return 3;
    if (title.includes(query)) return 2;
    return fold(item.artists).includes(query) ? 1 : 0;
  };
  const ranked = (name) => interleave(results.map((result) => result[name] ?? []))
    .sort((a, b) => score(b) - score(a));
  const tracks = ranked('tracks');
  const artists = ranked('artists');
  const albums = ranked('albums');
  const choices = results.map((result) => result.best).filter(Boolean);
  for (const [kind, item] of [['track', tracks[0]], ['artist', artists[0]], ['album', albums[0]]]) {
    if (item) choices.push({ kind, item });
  }
  choices.sort((a, b) => score(b.item) - score(a.item));
  return { tracks, artists, albums, best: choices[0] ?? null };
}

module.exports = { id, summary, collection, search };
