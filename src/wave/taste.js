// Параллельно с точными ID используем устойчивые признаки между сервисами.
// Словари невелики. Нет фоновой обработки звука и передачи профиля провайдерам.
const DAY = 86400000;
const WINDOW = 45 * 60000;
const norm = (value) => String(value ?? '').normalize('NFKC').toLowerCase().replace(/ё/g, 'е')
  .replace(/\s+-\s+topic$/, '').replace(/\s+/g, ' ').trim();
const clamp = (x, min, max) => Math.min(max, Math.max(min, x));
const nameKey = (name) => {
  const clean = norm(name);
  return ['неизвестный артист', 'неизвестный автор', 'youtube music'].includes(clean) ? '' : clean;
};
const styles = new Map([['hip-hop', 'rap'], ['hip hop', 'rap'], ['hip-hop & rap', 'rap'], ['foreignrap', 'rap'],
    ['electronic', 'electronics'], ['электроника', 'electronics'], ['рок', 'rock'], ['поп', 'pop'],
    ['r&b', 'rnb'], ['рэп', 'rap']]);
const genreKey = (genre) => {
  const value = norm(genre);
  return styles.get(value) ?? value;
};
function features(track) {
  const names = track.artistList.map((artist) => nameKey(artist.name)).filter(Boolean);
  const title = norm(track.title);
  const duration = track.durationMs / 1000;
  return {
    names, titleKey: names[0] ? names[0] + '\n' + title : null,
    albumKey: names[0] && track.album ? names[0] + '\n' + norm(track.album) : null,
    style: genreKey(track.genre), era: track.year ? Math.floor(track.year / 10) * 10 : null,
    length: duration > 0 ? (duration < 120 ? 1 : duration < 210 ? 2 : duration < 330 ? 3 : 4) : null,
    version: /remix|ремикс|bootleg|mashup/.test(title) ? 'remix'
      : /live\b|концерт/.test(title) ? 'live' : /acoustic|акустик/.test(title) ? 'acoustic'
        : /sped up|slowed|nightcore/.test(title) ? 'speed' : null,
  };
}

function value(event) {
  if (event.type === 'like') return 3;
  if (event.type === 'add') return 2.4;
  if (event.type === 'unlike') return -1;
  if (event.type === 'dislike') return -4;
  const heard = clamp(event.heard ?? (event.type === 'finish' ? 1 : 0), 0, 1);
  const weight = event.type === 'skip' ? -1.15 - (1 - heard) * 0.75
    : event.type === 'finish' ? 1.2 : (heard - 0.45) * 1.4;
  const attention = 0.22 * Math.min(3, event.back || 0) - 0.08 * Math.min(3, event.forward || 0);
  const intent = ['search', 'stats', 'upNext', 'entity', 'playlist', 'youtube'].includes(event.origin) ? 1.22 : 1;
  const replay = event.type !== 'skip' ? Math.min(0.55, (event.replay || 0) * 0.6) : 0;
  return (weight + attention + replay) * intent;
}

function build(events, likedTracks, dislikes, now) {
  const scores = new Map();
  const recent = new Map();
  const clock = new Map();
  const seen = new Set();
  const last = new Map();
  const nowDate = new Date(now);
  const weekend = (date) => [0, 6].includes(date.getDay());
  const currentHour = nowDate.getHours();
  let replay = 0;
  let listens = 0;
  let skips = 0;
  let complete = 0;
  let sessionSkips = 0;
  let sessionCount = 0;
  function apply(map, event, weight) {
    const add = (field, key) => {
      if (!key) return;
      const name = field + ':' + key;
      map.set(name, (map.get(name) ?? 0) + weight);
    };
    (event.names ?? []).forEach((name) => add('artist', name));
    for (const field of ['titleKey', 'albumKey', 'style', 'era', 'length', 'version']) add(field, event[field]);
  }
  for (const track of likedTracks) apply(scores, features(track), 0.75);
  for (const event of events) {
    const age = Math.max(0, now - event.at);
    const isPlay = ['finish', 'skip', 'listen'].includes(event.type);
    if (isPlay) {
      const key = event.titleKey || event.key;
      if (age < 28 * DAY) {
        listens++;
        if (event.type === 'finish') complete++;
        if (event.type === 'skip') skips++;
        if (seen.has(key) && event.type !== 'skip') replay++;
      }
      if (age < WINDOW) {
        sessionCount++;
        if (event.type === 'skip') sessionSkips++;
      }
      seen.add(key);
      if (event.titleKey) last.set(event.titleKey, Math.max(event.at, last.get(event.titleKey) || 0));
    }
    const weight = value(event);
    const when = new Date(event.at);
    const gap = Math.abs(currentHour - when.getHours());
    const timeDistance = Math.min(gap, 24 - gap);
    // Вчерашние находки и устойчивые предпочтения затухают с разной скоростью.
    apply(scores, event, weight * (0.6 * 0.5 ** (age / (9 * DAY)) + 0.4 * 0.5 ** (age / (85 * DAY))));
    if (age < WINDOW) apply(recent, event, weight * (1 - age / WINDOW));
    if (timeDistance < 3 && age >= WINDOW) {
      apply(clock, event, weight * (1 - timeDistance / 3) * (weekend(nowDate) === weekend(when) ? 1 : 0.45)
        * 0.5 ** (age / (35 * DAY)));
    }
  }
  for (const item of dislikes) apply(scores, item, -3);
  // При малом числе сигналов остаётся сбалансированный старт.
  const familiarity = (replay + 3) / (listens + 10);
  const fatigue = (sessionSkips + 1) / (sessionCount + 5);
  const confidence = Math.min(1, listens / 24);
  const fresh = clamp(0.35 + confidence * (0.2 - familiarity * 0.47 + fatigue * 0.22), 0.15, 0.72);
  const liked = clamp((1 - fresh) * (0.45 + familiarity * 0.32), 0.12, 0.65);
  return {
    scores, recent, clock, last, listens, complete, skips, confidence,
    mode: { novelty: fresh - 0.23, jitter: 0.46 + fatigue * 0.52, shares: { fresh, liked, known: 1 - fresh - liked } },
  };
}

function affinities(track, profile) {
  const f = features(track);
  const read = (map, field, key) => key ? Math.tanh((map.get(field + ':' + key) || 0) / 4) : 0;
  const artist = (map) => f.names.map((name) => read(map, 'artist', name))
    .reduce((a, b) => Math.abs(a) > Math.abs(b) ? a : b, 0);
  const genre = (map) => read(map, 'style', f.style);
  const a = artist(profile.scores);
  const g = genre(profile.scores);
  const repeat = read(profile.scores, 'titleKey', f.titleKey);
  const album = read(profile.scores, 'albumKey', f.albumKey);
  const era = read(profile.scores, 'era', f.era);
  const time = artist(profile.clock) * 0.7 + genre(profile.clock) * 0.6;
  const session = artist(profile.recent) * 0.68 + genre(profile.recent) * 0.72;
  const score = a * 0.85 + g * 0.52 + repeat * 0.48 + album * 0.32 + era * 0.23
    + time + session + read(profile.scores, 'length', f.length) * 0.14
    + read(profile.scores, 'version', f.version) * 0.35;
  const why = time > 0.45 ? 'Ты часто слушаешь такое в это время'
    : session > 0.42 ? 'В ритме последних треков'
      : repeat > 0.55 ? 'Часто возвращаешься к этому треку'
        : album > 0.61 ? 'Из любимого альбома'
          : a > 0.45 ? 'Один из твоих любимых артистов'
            : g > 0.46 && f.style ? 'Часто слушаешь ' + f.style
              : era > 0.6 ? 'Тебе нравятся ' + f.era + '-е' : null;
  return { score, why, artist: f.names[0], titleKey: f.titleKey };
}

module.exports = { build, features, affinities, nameKey, value };
