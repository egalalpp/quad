// Всплывающий мини-плеер над панелью задач: очередь, Моя волна и Медиатека.
(() => {
  const SEEK_INTERVAL_MS = 40;

  const card = document.getElementById('card');
  const ambient = document.getElementById('ambient');
  const cover = document.getElementById('cover');
  const title = document.getElementById('title');
  const artist = document.getElementById('artist');
  const likeBtn = document.getElementById('btn-like');
  const dislikeBtn = document.getElementById('btn-dislike');
  const openBtn = document.getElementById('btn-open');
  const volBox = document.getElementById('vol');
  const volBtn = document.getElementById('vol-btn');
  const volRange = document.getElementById('vol-range');
  const timeNow = document.getElementById('time-now');
  const timeEnd = document.getElementById('time-end');
  const seek = document.getElementById('seek');
  const seekFill = document.getElementById('seek-fill');
  const body = document.getElementById('body');
  const waveStatus = document.getElementById('wave-status');
  const waveStart = document.getElementById('wave-start');
  const waveSeed = document.getElementById('wave-seed');
  const waveModes = document.querySelectorAll('#wave-modes .wave-mode');
  const tabs = document.querySelectorAll('.tab');
  const panels = {
    queue: document.getElementById('panel-queue'),
    lyrics: document.getElementById('panel-lyrics'),
    wave: document.getElementById('panel-wave'),
    library: document.getElementById('panel-library'),
  };

  let activeTab = 'queue';
  let shownCover = null;
  let seeking = false;
  let lastSeekAt = 0;
  let durationSec = 0;
  let draggingVolume = false;
  let lastAudible = 70;
  let currentTrack = null;
  let currentTimeSec = 0;
  let queueData = { upNext: [], upcoming: [] };
  let collections = null;
  let libraryLoading = false;
  let openCollection = null;

  // Текст песни: загружается по текущему треку, подсвечивается только строкой (без слов).
  let lyricsKey = null;
  let lyricsData = null;
  let lyricsNodes = [];
  let activeLyricIndex = -1;
  let manualScrollUntil = 0;

  function formatTime(seconds) {
    if (!Number.isFinite(seconds) || seconds <= 0) return '0:00';
    const total = Math.floor(seconds);
    return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
  }

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  /* Вкладки */

  function selectTab(name) {
    activeTab = name;
    tabs.forEach((tab) => tab.classList.toggle('is-active', tab.dataset.tab === name));
    Object.entries(panels).forEach(([key, panel]) => {
      panel.hidden = key !== name;
    });
    body.scrollTop = 0;
    if (name === 'library' && collections === null) loadLibrary();
    if (name === 'lyrics') ensureLyrics();
  }

  tabs.forEach((tab) => tab.addEventListener('click', () => selectTab(tab.dataset.tab)));

  /* Перемотка */

  function ratioFrom(event) {
    const rect = seek.getBoundingClientRect();
    return Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width));
  }

  function applySeek(event, force) {
    const ratio = ratioFrom(event);
    seekFill.style.width = `${ratio * 100}%`;
    if (durationSec > 0) timeNow.textContent = formatTime(ratio * durationSec);
    const now = performance.now();
    if (force || now - lastSeekAt >= SEEK_INTERVAL_MS) {
      lastSeekAt = now;
      window.mini.seek(ratio);
    }
  }

  seek.addEventListener('pointerdown', (event) => {
    if (event.button !== 0 || card.classList.contains('is-empty')) return;
    seeking = true;
    seek.classList.add('is-seeking');
    seek.setPointerCapture(event.pointerId);
    applySeek(event, true);
  });
  seek.addEventListener('pointermove', (event) => {
    if (seeking) applySeek(event, false);
  });
  const endSeek = (event) => {
    if (!seeking) return;
    applySeek(event, true);
    seeking = false;
    seek.classList.remove('is-seeking');
  };
  seek.addEventListener('pointerup', endSeek);
  seek.addEventListener('pointercancel', endSeek);

  /* Очередь */

  function makeThumb(url, fallbackSvg) {
    const box = el('span', 'thumb');
    if (url) {
      const img = document.createElement('img');
      img.src = url;
      img.alt = '';
      img.loading = 'lazy';
      box.append(img);
    } else if (fallbackSvg) {
      box.innerHTML = fallbackSvg;
    }
    return box;
  }

  function renderQueue() {
    const { upNext, upcoming } = queueData;
    const panel = panels.queue;
    if (upNext.length === 0 && upcoming.length === 0) {
      const empty = el('div', 'empty-box');
      empty.append(el('span', '', 'Очередь пуста'));
      const actions = el('div', 'empty-actions');
      const startWaveBtn = el('button', 'chip-btn', 'Моя волна');
      startWaveBtn.addEventListener('click', () => window.mini.command('wave-start'));
      const openLibBtn = el('button', 'chip-btn is-ghost', 'Медиатека');
      openLibBtn.addEventListener('click', () => selectTab('library'));
      actions.append(startWaveBtn, openLibBtn);
      empty.append(actions);
      panel.replaceChildren(empty);
      return;
    }

    const nodes = [];
    if (upNext.length > 0) {
      nodes.push(el('div', 'section-label', 'Следующие'));
      upNext.forEach((track) => {
        const row = el('div', 'item');
        row.setAttribute('role', 'button');
        const text = el('span', 'item-text');
        text.append(el('div', 'item-title', track.title), el('div', 'item-sub', track.artists));
        const remove = el('button', 'item-action');
        remove.title = 'Убрать из очереди';
        remove.innerHTML = '<svg viewBox="0 0 16 16"><path d="M4 4l8 8M12 4l-8 8"/></svg>';
        remove.addEventListener('click', (event) => {
          event.stopPropagation();
          window.mini.command('remove-up-next', track.position);
        });
        row.append(makeThumb(track.cover), text, remove);
        row.addEventListener('click', () => window.mini.command('play-up-next', track.position));
        nodes.push(row);
      });
    }

    if (upcoming.length > 0) {
      if (upNext.length > 0) nodes.push(el('div', 'section-label', 'Дальше'));
      upcoming.forEach((track) => {
        const row = el('button', 'item');
        const text = el('span', 'item-text');
        text.append(el('div', 'item-title', track.title), el('div', 'item-sub', track.artists));
        const dur = el('span', 'item-right', formatTime((track.durationMs ?? 0) / 1000));
        row.append(makeThumb(track.cover), text, dur);
        row.addEventListener('click', () => window.mini.command('play-queue', track.index));
        nodes.push(row);
      });
    }
    panel.replaceChildren(...nodes);
  }

  /* Текст песни (чисто по строкам) */

  const trackKey = (track) => (track ? `${track.provider}:${track.id}` : null);

  body.addEventListener('wheel', () => {
    if (activeTab === 'lyrics') manualScrollUntil = Date.now() + 4000;
  }, { passive: true });

  function renderLyrics() {
    const panel = panels.lyrics;
    lyricsNodes = [];
    activeLyricIndex = -1;

    if (!currentTrack) {
      panel.replaceChildren(el('p', 'lib-note', 'Включи трек, чтобы увидеть текст'));
      return;
    }
    if (!lyricsData || !Array.isArray(lyricsData.lines) || lyricsData.lines.length === 0) {
      panel.replaceChildren(el('p', 'lib-note', 'Текста для этого трека нет'));
      return;
    }

    const synced = Boolean(lyricsData.synced);
    const list = el('div', `lyrics-list${synced ? ' is-synced' : ''}`);
    lyricsData.lines.forEach((line) => {
      if (!line.text) {
        if (!synced) list.append(el('div', 'lyric-gap'));
        return;
      }
      const node = el('p', 'lyric-line', line.text);
      if (synced && Number.isFinite(line.time)) {
        node.addEventListener('click', () => {
          if (durationSec > 0) window.mini.seek(Math.min(1, Math.max(0, line.time / durationSec)));
        });
        lyricsNodes.push({ time: line.time, node });
      }
      list.append(node);
    });

    panel.replaceChildren(list);
    syncActiveLyric(true);
  }

  function syncActiveLyric(forceScroll = false) {
    if (activeTab !== 'lyrics' || !lyricsData?.synced || lyricsNodes.length === 0) return;
    let next = -1;
    for (let i = 0; i < lyricsNodes.length; i += 1) {
      if (lyricsNodes[i].time <= currentTimeSec + 0.15) next = i;
      else break;
    }
    if (next === activeLyricIndex && !forceScroll) return;
    if (activeLyricIndex >= 0 && lyricsNodes[activeLyricIndex]) {
      lyricsNodes[activeLyricIndex].node.classList.remove('is-active');
    }
    activeLyricIndex = next;
    if (next >= 0 && lyricsNodes[next]) {
      const { node } = lyricsNodes[next];
      node.classList.add('is-active');
      if (forceScroll || Date.now() >= manualScrollUntil) {
        const targetTop = node.offsetTop - body.clientHeight / 2 + node.offsetHeight / 2;
        body.scrollTo({ top: Math.max(0, targetTop), behavior: forceScroll ? 'auto' : 'smooth' });
      }
    }
  }

  async function ensureLyrics() {
    const key = trackKey(currentTrack);
    if (!key) {
      lyricsKey = null;
      lyricsData = null;
      renderLyrics();
      return;
    }
    if (key === lyricsKey) {
      syncActiveLyric(true);
      return;
    }
    lyricsKey = key;
    lyricsData = null;
    lyricsNodes = [];
    activeLyricIndex = -1;
    panels.lyrics.replaceChildren(el('p', 'lib-note', 'Ищу текст…'));

    try {
      const result = await window.mini.lyrics(currentTrack);
      if (lyricsKey !== key) return;
      lyricsData = result;
      renderLyrics();
    } catch {
      if (lyricsKey !== key) return;
      lyricsData = null;
      renderLyrics();
    }
  }

  /* Медиатека */

  const HEART_SVG = '<svg viewBox="0 0 24 24"><path d="M12 20s-7.5-4.6-7.5-10.2A4.3 4.3 0 0 1 12 7.2a4.3 4.3 0 0 1 7.5 2.6C19.5 15.4 12 20 12 20z"/></svg>';
  const DL_SVG = '<svg viewBox="0 0 16 16"><path d="M8 2.5v8M4.5 7.5 8 11l3.5-3.5M3.5 13.5h9"/></svg>';

  async function loadLibrary() {
    if (libraryLoading) return;
    libraryLoading = true;
    panels.library.replaceChildren(el('p', 'lib-note', 'Загрузка медиатеки…'));
    try {
      collections = await window.mini.library();
      renderLibrary();
    } catch {
      collections = null;
      const box = el('div', 'empty-box');
      box.append(el('span', '', 'Не удалось загрузить медиатеку'));
      const retry = el('button', 'chip-btn is-ghost', 'Повторить');
      retry.addEventListener('click', loadLibrary);
      box.append(retry);
      panels.library.replaceChildren(box);
    } finally {
      libraryLoading = false;
    }
  }

  async function openCollectionView(collection) {
    openCollection = collection;
    const panel = panels.library;
    const head = el('div', 'lib-head');
    const back = el('button', 'icon-btn');
    back.title = 'Назад';
    back.innerHTML = '<svg viewBox="0 0 16 16"><path d="M10 3.5 5.5 8 10 12.5"/></svg>';
    back.addEventListener('click', () => {
      openCollection = null;
      renderLibrary();
    });

    const playBtn = el('button', 'icon-btn');
    playBtn.title = 'Слушать';
    playBtn.innerHTML = '<svg viewBox="0 0 16 16"><path fill="currentColor" stroke="none" d="M5 3v10l8-5z"/></svg>';
    playBtn.disabled = true;

    const shuffleBtn = el('button', 'icon-btn');
    shuffleBtn.title = 'Перемешать';
    shuffleBtn.innerHTML = '<svg viewBox="0 0 16 16"><path d="M2 4.5h2c1.3 0 2.2.6 2.9 1.7l2.2 3.6c.7 1.1 1.6 1.7 2.9 1.7h2M2 11.5h2c1.2 0 2-.5 2.7-1.4M9.3 5.9c.7-.9 1.5-1.4 2.7-1.4h2M12.5 2.7 14.3 4.5l-1.8 1.8M12.5 9.7l1.8 1.8-1.8 1.8"/></svg>';
    shuffleBtn.disabled = true;

    head.append(back, el('span', 'lib-title', collection.title), playBtn, shuffleBtn);
    const listWrap = el('div');
    listWrap.append(el('p', 'lib-note', 'Загрузка треков…'));
    panel.replaceChildren(head, listWrap);
    body.scrollTop = 0;

    try {
      const id = collection.collectionId ?? collection.id;
      const page = await window.mini.collection(collection.provider, id, 0);
      if (openCollection !== collection) return;
      const tracks = page.tracks ?? [];
      if (tracks.length === 0) {
        listWrap.replaceChildren(el('p', 'lib-note', 'Здесь пока пусто'));
        return;
      }
      playBtn.disabled = false;
      shuffleBtn.disabled = false;
      const continuation = { provider: collection.provider, id, offset: page.nextOffset };
      const start = (index, shuffle) => window.mini.command('play-tracks', { tracks, index, shuffle, continuation });
      playBtn.addEventListener('click', () => start(0, false));
      shuffleBtn.addEventListener('click', () => start(0, true));

      listWrap.replaceChildren(...tracks.slice(0, 60).map((track, index) => {
        const row = el('button', 'item');
        const text = el('span', 'item-text');
        text.append(el('div', 'item-title', track.title), el('div', 'item-sub', track.artists));
        const dur = el('span', 'item-right', formatTime((track.durationMs ?? 0) / 1000));
        row.append(makeThumb(track.cover), text, dur);
        row.addEventListener('click', () => start(index, false));
        return row;
      }));
    } catch {
      if (openCollection === collection) {
        listWrap.replaceChildren(el('p', 'lib-note', 'Не удалось загрузить треки'));
      }
    }
  }

  function renderLibrary() {
    if (openCollection) return;
    const panel = panels.library;
    if (!collections || collections.length === 0) {
      panel.replaceChildren(el('p', 'lib-note', 'Подключи аккаунт в Quad, чтобы видеть медиатеку'));
      return;
    }

    const nodes = collections.map((collection) => {
      const row = el('div', 'item');
      row.setAttribute('role', 'button');
      const fallback = collection.provider === 'downloads' ? DL_SVG : HEART_SVG;
      const text = el('span', 'item-text');
      text.append(
        el('div', 'item-title', collection.title),
        el('div', 'item-sub', collection.subtitle ?? `${collection.count ?? 0} треков`),
      );
      const play = el('button', 'item-action is-play');
      play.title = 'Слушать';
      play.innerHTML = '<svg viewBox="0 0 16 16"><path d="M5 3v10l8-5z"/></svg>';
      play.addEventListener('click', (event) => {
        event.stopPropagation();
        window.mini.command('play-collection', {
          provider: collection.provider,
          id: collection.collectionId ?? collection.id,
        });
      });
      row.append(makeThumb(collection.cover, fallback), text, play);
      row.addEventListener('click', () => openCollectionView(collection));
      return row;
    });
    panel.replaceChildren(...nodes);
  }

  /* Громкость */

  function showVolume(value) {
    const level = Math.max(0, Math.min(100, Math.round(value)));
    volRange.value = String(level);
    volRange.style.setProperty('--vol', `${level}%`);
    volBox.classList.toggle('is-muted', level === 0);
    if (level > 0) lastAudible = level;
    return level;
  }

  function sendVolume(value) {
    const level = showVolume(value);
    window.mini.volume(level);
  }

  volRange.addEventListener('pointerdown', () => { draggingVolume = true; });
  const endVolume = () => { draggingVolume = false; };
  volRange.addEventListener('pointerup', endVolume);
  volRange.addEventListener('pointercancel', endVolume);
  volRange.addEventListener('input', () => sendVolume(Number(volRange.value)));
  volBtn.addEventListener('click', () => {
    const current = Number(volRange.value);
    sendVolume(current > 0 ? 0 : lastAudible);
  });
  volBox.addEventListener('wheel', (event) => {
    event.preventDefault();
    sendVolume(Number(volRange.value) + (event.deltaY < 0 ? 5 : -5));
  }, { passive: false });

  /* Состояние плеера */

  window.mini.onState((state) => {
    const track = state?.track;
    const prevKey = trackKey(currentTrack);
    currentTrack = track ?? null;
    card.classList.toggle('is-empty', !track);
    card.classList.toggle('is-playing', Boolean(state?.playing));
    title.textContent = track?.title ?? 'Ничего не играет';
    artist.textContent = track?.artists ?? 'Quad';

    likeBtn.disabled = !track;
    likeBtn.classList.toggle('is-liked', Boolean(state?.liked));
    dislikeBtn.disabled = !track;
    if (!draggingVolume && Number.isFinite(state?.volume)) {
      showVolume(state.volume);
    }

    durationSec = Number.isFinite(state?.duration) ? state.duration : 0;
    timeEnd.textContent = formatTime(durationSec);
    if (!seeking) {
      const ratio = Math.max(0, Math.min(1, state?.progress ?? 0));
      currentTimeSec = Number.isFinite(state?.currentTime) ? state.currentTime : ratio * durationSec;
      seekFill.style.width = `${ratio * 100}%`;
      timeNow.textContent = formatTime(currentTimeSec);
    }

    if (activeTab === 'lyrics') {
      if (trackKey(currentTrack) !== prevKey) ensureLyrics();
      else syncActiveLyric(false);
    } else if (trackKey(currentTrack) !== prevKey) {
      lyricsKey = null;
      lyricsData = null;
    }

    const waveOn = Boolean(state?.waveActive);
    waveStatus.textContent = waveOn ? 'Волна играет' : 'Персональный поток';
    waveStart.textContent = waveOn ? 'Обновить волну' : 'Запустить волну';
    waveModes.forEach((btn) => btn.classList.toggle('is-active', btn.dataset.mode === state?.waveMode));
    waveSeed.disabled = !track;
    waveSeed.textContent = track ? `Волна от «${track.title}»` : 'Волна по текущему треку';

    const url = track?.cover ?? null;
    if (url === shownCover) return;
    shownCover = url;
    if (url) {
      cover.src = url;
      ambient.style.backgroundImage = `url("${url.replace(/"/g, '%22')}")`;
    } else {
      cover.removeAttribute('src');
      ambient.style.backgroundImage = 'none';
    }
  });

  window.mini.onQueue((queue) => {
    queueData = queue ?? { upNext: [], upcoming: [] };
    renderQueue();
  });

  window.mini.onVisible((visible) => {
    card.classList.toggle('is-visible', Boolean(visible));
    if (visible && activeTab === 'library' && collections === null) loadLibrary();
    if (visible && activeTab === 'lyrics') ensureLyrics();
  });

  document.querySelectorAll('[data-cmd]').forEach((button) => {
    button.addEventListener('click', () => window.mini.command(button.dataset.cmd));
  });
  likeBtn.addEventListener('click', () => window.mini.command('like'));
  dislikeBtn.addEventListener('click', () => {
    dislikeBtn.classList.remove('is-popping');
    dislikeBtn.getBoundingClientRect();
    dislikeBtn.classList.add('is-popping');
    window.mini.command('dislike');
  });
  openBtn.addEventListener('click', () => window.mini.command('show'));
  document.getElementById('open-main-cover').addEventListener('click', () => window.mini.command('show'));
  document.getElementById('open-main-text').addEventListener('click', () => window.mini.command('show'));
  waveStart.addEventListener('click', () => window.mini.command('wave-start'));
  waveSeed.addEventListener('click', () => window.mini.command('wave-seed'));
  document.getElementById('wave-open-view').addEventListener('click', () => window.mini.command('open-view', 'wave'));
  waveModes.forEach((btn) => {
    btn.addEventListener('click', () => window.mini.command('wave-mode', btn.dataset.mode));
  });
  card.addEventListener('mouseenter', () => window.mini.hover(true));

  renderQueue();
})();
