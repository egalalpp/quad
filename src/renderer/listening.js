// Очередь и журнал остаются в профиле Quad. Ссылки на потоки и данные входа сюда не попадают.
const quadListening = (() => {
  const POSITION = 'quad.position';
  const UNFINISHED = 'quad.unfinishedPlay';
  const enabled = () => localStorage.getItem('quad.history') !== 'off';
  const database = new Promise((resolve, reject) => {
    const open = indexedDB.open('quad-listening', 1);
    open.onupgradeneeded = () => {
      const db = open.result;
      db.createObjectStore('session');
      db.createObjectStore('plays', { keyPath: 'id' }).createIndex('at', 'at');
      db.createObjectStore('actions', { autoIncrement: true }).createIndex('at', 'at');
    };
    open.onsuccess = () => resolve(open.result);
    open.onerror = () => reject(open.error);
  });
  const result = (request) => new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });

  let storageWarning = false;
  function warn() {
    if (storageWarning) return;
    storageWarning = true;
    window.quadPlayer?.showToast('Не удалось сохранить историю или очередь');
  }
  database.catch(warn);

  let snapshotId = null;
  let previousQueue = null;
  let previousLength = 0;
  let previousTime = -1;
  let current = null;
  let lastMedia = null;
  let lastWall = 0;
  let savedMs = 0;
  let suspended = true;
  let audio;
  let beforeSeek = 0;
  let lastDuration = 0;
  let totalMs = 0;
  let totalBack = 0;
  let totalForward = 0;
  let source;
  let previousEnded = false;
  let totalRanges = [];

  // Закрытие окна может оборвать последнюю транзакцию IndexedDB. Пишем по тому же
  // идентификатору и только если последняя отметка действительно новее.
  async function recoverLastPlay() {
    const raw = localStorage.getItem(UNFINISHED);
    if (!raw) return;
    if (enabled()) {
      const saved = JSON.parse(raw);
      if (saved?.id && saved.track && saved.ms > 0) {
        const store = (await database).transaction('plays', 'readwrite').objectStore('plays');
        const previous = await result(store.get(saved.id));
        if (!previous || previous.until < saved.until) await result(store.put(saved));
      }
    }
    if (localStorage.getItem(UNFINISHED) === raw) localStorage.removeItem(UNFINISHED);
  }
  const recovery = recoverLastPlay().catch(warn);

  function extend(ranges, start, end) {
    // Время хранится в миллисекундах. Переслушанный припев увеличивает время
    // прослушивания, но не долю трека, которую успели услышать.
    let i = ranges.length;
    while (i > 0 && ranges[i - 1][1] >= start) i--;
    let j = i;
    while (j < ranges.length && ranges[j][0] <= end) {
      start = Math.min(start, ranges[j][0]);
      end = Math.max(end, ranges[j][1]);
      j++;
    }
    ranges.splice(i, j - i, [start, end]);
    return ranges.reduce((sum, range) => sum + range[1] - range[0], 0);
  }

  function checkpoint(force = false) {
    if (!snapshotId || !audio) return;
    const time = Math.max(0, audio.currentTime || 0);
    if (!force && Math.abs(time - previousTime) < 3) return;
    previousTime = time;
    try {
      localStorage.setItem(POSITION, JSON.stringify({ snapshotId, time }));
    } catch { warn(); }
  }

  function save(list, state, dirty = false) {
    if (!list.length || !audio) return;
    const writeList = dirty || list !== previousQueue || previousLength !== list.length;
    previousQueue = list;
    previousLength = list.length;
    snapshotId = crypto.randomUUID();
    const meta = { ...state, snapshotId, time: audio.currentTime || 0 };
    checkpoint(true);
    database.then((db) => {
      const tx = db.transaction('session', 'readwrite');
      tx.onabort = warn;
      const store = tx.objectStore('session');
      if (writeList) store.put(list, 'queue');
      store.put(meta, 'current');
    }).catch(warn);
  }

  async function restore() {
    const store = (await database).transaction('session').objectStore('session');
    const [list, meta] = await Promise.all([result(store.get('queue')), result(store.get('current'))]);
    if (!Array.isArray(list) || !list[meta?.queueIndex] || !Array.isArray(meta.upNext)) return null;
    const head = JSON.parse(localStorage.getItem(POSITION) || 'null');
    const time = head?.snapshotId === meta.snapshotId ? head.time : meta.time;
    return { ...meta, queue: list, time: Number.isFinite(time) ? Math.max(0, time) : 0 };
  }

  // Считаем реально пройденный участок записи, не перемотки, буферизацию и паузу.
  function flush() {
    if (!enabled() || !current || current.ms < 1 || current.ms === savedMs) return;
    const entry = structuredClone(current);
    savedMs = entry.ms;
    database.then((db) => result(db.transaction('plays', 'readwrite').objectStore('plays').put(entry))).catch(warn);
  }

  function signals() {
    const covered = totalRanges.reduce((sum, range) => sum + range[1] - range[0], 0);
    return { ms: totalMs, covered, back: totalBack, forward: totalForward, origin: source, duration: lastDuration,
      sessionId: current?.id, paused: current?.pauses ?? 0, liked: Boolean(current?.liked), added: Boolean(current?.added) };
  }

  function finish(finished, explicitSkip) {
    if (!current) return;
    current.finished = finished;
    current.skipped = !finished && (explicitSkip ? !lastDuration || signals().covered < lastDuration * 800
      : totalMs < Math.min(30000, (lastDuration || 75) * 400));
    current.exit = Math.min(1, (current.position || 0) / (lastDuration || 1));
    savedMs = -1;
    flush();
    previousEnded = true;
  }

  function reset() {
    flush();
    current = null;
    savedMs = 0;
    lastMedia = null;
    suspended = true;
    previousEnded = false;
    totalMs = totalBack = totalForward = lastDuration = 0;
    totalRanges = [];
    source = null;
    beforeSeek = 0;
  }

  function tick() {
    checkpoint();
    const track = quadPlayer.currentTrack();
    if (!track || !enabled() || suspended || lastMedia == null || previousEnded) return;
    const wall = Date.now();
    const media = audio.currentTime;
    const start = Math.round(lastMedia * 1000);
    const end = Math.round(media * 1000);
    const delta = end - start;
    const spent = wall - lastWall;
    lastWall = wall;
    lastMedia = media;
    if (!Number.isFinite(delta) || delta <= 0 || delta > spent + 1000) return;
    const now = new Date(wall);
    const day = now.toDateString();
    if (current && new Date(current.at).toDateString() !== day) {
      flush();
      current = null;
      savedMs = 0;
    }
    source ??= quadPlayer.origin();
    lastDuration = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : track.durationMs / 1000;
    current ??= {
      id: crypto.randomUUID(), at: wall, ms: 0, track, origin: source, pauses: 0, back: 0, forward: 0,
      hours: {}, bins: Array(10).fill(0), ranges: [], wasLiked: quadPlayer.isLiked(track),
      mode: source === 'wave' ? quadWave.mode() : null, preview: Boolean(quadPlayer.currentStream()?.preview),
      quality: quadPlayer.currentStream()?.quality, local: Boolean(quadPlayer.currentStream()?.local),
    };
    totalMs += delta;
    current.ms += delta;
    current.covered = extend(current.ranges, start, end);
    extend(totalRanges, start, end);
    if (audio.karaoke) current.voiceMs = (current.voiceMs || 0) + delta;
    current.position = media;
    current.duration = lastDuration;
    current.until = wall;
    const hour = now.getHours();
    current.hours[hour] = (current.hours[hour] ?? 0) + delta;
    if (lastDuration > 0) {
      const width = lastDuration * 100;
      const first = Math.max(0, Math.min(9, Math.floor(start / width)));
      const last = Math.min(9, Math.floor(end / width));
      for (let bin = first; bin <= last; bin++) {
        current.bins[bin] += Math.max(0, Math.min(end, (bin + 1) * width) - Math.max(start, bin * width));
      }
    }
    if (current.ms - savedMs >= 15000) flush();
  }

  function attach(engine) {
    audio = engine;
    const resync = () => {
      lastWall = Date.now();
      lastMedia = audio.currentTime;
      suspended = audio.paused;
    };
    const pause = () => {
      tick();
      suspended = true;
      flush();
      checkpoint(true);
    };
    audio.addEventListener('playing', resync);
    audio.addEventListener('timeupdate', tick);
    audio.addEventListener('seeking', () => {
      beforeSeek ||= lastMedia || 0;
      suspended = true;
    });
    audio.addEventListener('seeked', () => {
      if (current && beforeSeek && Math.abs(audio.currentTime - beforeSeek) > 2) {
        if (audio.currentTime < beforeSeek) { current.back++; totalBack++; }
        else { current.forward++; totalForward++; }
        savedMs = -1;
      }
      beforeSeek = 0;
      resync();
      checkpoint(true);
    });
    audio.addEventListener('pause', () => {
      if (current && !previousEnded && audio.currentTime < audio.duration - 0.5) {
        current.pauses++;
        savedMs = -1;
      }
      pause();
    });
    for (const type of ['waiting', 'ended']) audio.addEventListener(type, pause);
    window.addEventListener('pagehide', () => {
      pause();
      if (enabled() && current?.ms > 0 && !previousEnded) {
        try { localStorage.setItem(UNFINISHED, JSON.stringify(current)); } catch { warn(); }
      }
    });
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) { flush(); checkpoint(true); }
    });
  }

  async function action(type, track) {
    if (!enabled() || !track) return;
    if (current && current.track.provider === track.provider && current.track.id === track.id) {
      if (type === 'like' || type === 'unlike') current.liked = type === 'like';
      if (type === 'add') current.added = true;
      savedMs = -1;
    }
    const entry = { at: Date.now(), type, key: track.provider + ':' + track.id, origin: quadPlayer.origin() };
    try {
      const store = (await database).transaction('actions', 'readwrite').objectStore('actions');
      await result(store.add(entry));
    } catch { warn(); }
  }

  async function history(start, end) {
    await recovery;
    tick();
    flush();
    const tx = (await database).transaction(['plays', 'actions']);
    const read = (store) => result(tx.objectStore(store).index('at').getAll(IDBKeyRange.bound(start, end, false, true)));
    const [plays, actions] = await Promise.all([read('plays'), read('actions')]);
    return { plays, actions };
  }

  function setEnabled(on) {
    reset();
    localStorage.setItem('quad.history', on ? 'on' : 'off');
    if (on && !audio.paused) {
      lastWall = Date.now();
      lastMedia = audio.currentTime;
      suspended = false;
    }
  }

  async function clear() {
    await recovery;
    localStorage.removeItem(UNFINISHED);
    setEnabled(enabled());
    const tx = (await database).transaction(['plays', 'actions'], 'readwrite');
    await Promise.all([result(tx.objectStore('plays').clear()), result(tx.objectStore('actions').clear()), music.clearTaste()]);
  }
  return { attach, save, restore, reset, signals, finish, history, action, enabled, setEnabled, clear, warn };
})();
