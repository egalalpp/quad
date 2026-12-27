(() => {
  const EQ_KEY = 'quad.equalizer';
  const DEVICE_KEY = 'quad.outputDevice';

  const BANDS = [60, 150, 400, 1000, 2400, 6000, 10000, 15000];
  const MAX_GAIN = 12;
  const PRESETS = {
    Ровно: [0, 0, 0, 0, 0, 0, 0, 0],
    Бас: [7, 5, 2, 0, 0, 0, 0, 0],
    Вокал: [-2, -1, 1, 3, 4, 2, 0, 0],
    Яркий: [0, 0, 0, 1, 2, 4, 5, 6],
    Ночь: [3, 2, 1, 0, -1, -2, -3, -4],
  };

  // Размеры графика в единицах его viewBox.
  const WIDTH = 800;
  const HEIGHT = 220;
  const SIDE = 40;
  const LABEL_SPACE = 26;

  const SVG = 'http://www.w3.org/2000/svg';
  const curve = document.getElementById('eq-curve');
  const toggle = document.getElementById('eq-toggle');
  const presets = document.getElementById('eq-presets');
  const devicesBox = document.getElementById('devices');
  const playlistForm = document.getElementById('playlist-form');
  const playlistInput = document.getElementById('playlist-input');
  const playlistList = document.getElementById('playlist-list');
  const hiddenList = document.getElementById('hidden-list');
  const navItem = document.querySelector('[data-view="settings"]');
  const { audio } = quadPlayer;

  const saved = JSON.parse(localStorage.getItem(EQ_KEY) ?? 'null');
  let gains = saved?.gains ?? [...PRESETS.Ровно];
  let enabled = saved?.enabled ?? false;

  /* Звук */

  const context = new AudioContext();
  const filters = BANDS.map((frequency, index) => {
    const filter = context.createBiquadFilter();
    filter.frequency.value = frequency;
    filter.Q.value = 1;
    if (index === 0) filter.type = 'lowshelf';
    else if (index === BANDS.length - 1) filter.type = 'highshelf';
    else filter.type = 'peaking';
    return filter;
  });

  audio.connect(context, filters[0]);
  [...filters, context.destination]
    .reduce((from, to) => from.connect(to));

  // По нему экран волны слышит музыку.
  const analyser = context.createAnalyser();
  analyser.fftSize = 2048;
  analyser.smoothingTimeConstant = 0.6;
  analyser.minDecibels = -85;
  analyser.maxDecibels = -15;
  filters.at(-1).connect(analyser);
  quadPlayer.analyser = analyser;

  // Удары ловит отдельный анализатор: короткое окно и без сглаживания, иначе они размазываются.
  const beatAnalyser = context.createAnalyser();
  beatAnalyser.fftSize = 1024;
  beatAnalyser.smoothingTimeConstant = 0;
  beatAnalyser.minDecibels = analyser.minDecibels;
  beatAnalyser.maxDecibels = analyser.maxDecibels;
  filters.at(-1).connect(beatAnalyser);
  quadPlayer.beatAnalyser = beatAnalyser;

  audio.addEventListener('play', () => context.resume());

  function applyGains() {
    filters.forEach((filter, index) => {
      filter.gain.setTargetAtTime(enabled ? gains[index] : 0, context.currentTime, 0.02);
    });
  }

  function saveEqualizer() {
    localStorage.setItem(EQ_KEY, JSON.stringify({ gains, enabled }));
  }

  /* График */

  const bandX = (index) => SIDE + (index * (WIDTH - SIDE * 2)) / (BANDS.length - 1);
  const graphHeight = HEIGHT - LABEL_SPACE;
  const gainY = (gain) => graphHeight / 2 - (gain / MAX_GAIN) * (graphHeight / 2 - 12);

  function svg(tag, attributes, text) {
    const node = document.createElementNS(SVG, tag);
    Object.entries(attributes).forEach(([name, value]) => node.setAttribute(name, value));
    if (text !== undefined) node.textContent = text;
    return node;
  }

  // Плавная кривая через все точки (сплайн Катмулла-Рома в виде кривых Безье).
  function curvePath() {
    const points = gains.map((gain, index) => [bandX(index), gainY(gain)]);
    let path = `M${points[0][0]} ${points[0][1]}`;
    for (let i = 0; i < points.length - 1; i += 1) {
      const before = points[Math.max(i - 1, 0)];
      const from = points[i];
      const to = points[i + 1];
      const after = points[Math.min(i + 2, points.length - 1)];
      const first = [from[0] + (to[0] - before[0]) / 6, from[1] + (to[1] - before[1]) / 6];
      const second = [to[0] - (after[0] - from[0]) / 6, to[1] - (after[1] - from[1]) / 6];
      path += ` C${first[0]} ${first[1]} ${second[0]} ${second[1]} ${to[0]} ${to[1]}`;
    }
    return path;
  }

  function frequencyLabel(frequency) {
    return frequency >= 1000 ? `${frequency / 1000}к` : String(frequency);
  }

  function renderCurve() {
    curve.classList.toggle('is-off', !enabled);
    curve.replaceChildren(
      svg('line', { class: 'eq-zero', x1: SIDE, x2: WIDTH - SIDE, y1: gainY(0), y2: gainY(0) }),
      svg('path', { class: 'eq-line', d: curvePath() }),
      ...gains.flatMap((gain, index) => [
        svg('circle', { class: 'eq-knob', cx: bandX(index), cy: gainY(gain), r: 5 }),
        svg('text', { class: 'eq-label', x: bandX(index), y: HEIGHT - 6 }, frequencyLabel(BANDS[index])),
      ]),
    );
  }

  function renderPresets() {
    [...presets.children].forEach((button) => {
      const same = PRESETS[button.textContent].every((gain, index) => gain === gains[index]);
      button.classList.toggle('is-active', same);
    });
  }

  function renderToggle() {
    toggle.classList.toggle('is-on', enabled);
    toggle.setAttribute('aria-checked', String(enabled));
  }

  function changed() {
    applyGains();
    saveEqualizer();
    renderCurve();
    renderPresets();
    renderToggle();
  }

  function dragBand(event, band) {
    const box = curve.getBoundingClientRect();
    const y = ((event.clientY - box.top) / box.height) * HEIGHT;
    const gain = ((graphHeight / 2 - y) / (graphHeight / 2 - 12)) * MAX_GAIN;
    gains[band] = Math.round(Math.max(-MAX_GAIN, Math.min(MAX_GAIN, gain)) * 2) / 2;
    enabled = true;
    changed();
  }

  let dragging = null;

  curve.addEventListener('pointerdown', (event) => {
    const box = curve.getBoundingClientRect();
    const x = ((event.clientX - box.left) / box.width) * WIDTH;
    const distances = BANDS.map((_band, index) => Math.abs(bandX(index) - x));
    dragging = distances.indexOf(Math.min(...distances));
    curve.setPointerCapture(event.pointerId);
    dragBand(event, dragging);
  });
  curve.addEventListener('pointermove', (event) => {
    if (dragging !== null) dragBand(event, dragging);
  });
  curve.addEventListener('pointerup', () => {
    dragging = null;
  });

  toggle.addEventListener('click', () => {
    enabled = !enabled;
    changed();
  });

  presets.append(...Object.entries(PRESETS).map(([name, values]) => {
    const button = document.createElement('button');
    button.className = 'recent-chip';
    button.textContent = name;
    button.addEventListener('click', () => {
      gains = [...values];
      enabled = true;
      changed();
    });
    return button;
  }));

  /* Устройство вывода */

  async function useDevice(deviceId) {
    await context.setSinkId(deviceId);
    localStorage.setItem(DEVICE_KEY, deviceId);
  }

  async function renderDevices() {
    const devices = (await navigator.mediaDevices.enumerateDevices())
      .filter((device) => device.kind === 'audiooutput' && device.deviceId !== 'communications');
    const current = localStorage.getItem(DEVICE_KEY) ?? 'default';

    devicesBox.replaceChildren(...devices.map((device, index) => {
      const row = document.createElement('button');
      row.className = 'device-row';
      row.classList.toggle('is-active', device.deviceId === current);
      row.textContent = device.deviceId === 'default'
        ? 'Как в системе'
        : device.label || `Устройство ${index + 1}`;
      row.addEventListener('click', async () => {
        await useDevice(device.deviceId === 'default' ? '' : device.deviceId);
        localStorage.setItem(DEVICE_KEY, device.deviceId);
        renderDevices();
      });
      return row;
    }));
  }

  /* Плейлисты */

  async function renderPlaylists() {
    const playlists = await music.playlists();

    if (playlists.length === 0) {
      const empty = document.createElement('p');
      empty.className = 'muted';
      empty.textContent = 'Пока нет своих плейлистов';
      playlistList.replaceChildren(empty);
      return;
    }

    playlistList.replaceChildren(...playlists.map((playlist) => {
      const row = document.createElement('div');
      row.className = 'playlist-row';

      const open = document.createElement('button');
      open.className = 'playlist-open';
      open.textContent = playlist.title;
      open.addEventListener('click', () => quadEntity.open({
        kind: 'playlist',
        provider: 'quad',
        id: playlist.id,
        title: playlist.title,
        subtitle: `${playlist.tracks.length} ${quadPlayer.plural(playlist.tracks.length, 'трек', 'трека', 'треков')}`,
        cover: playlist.tracks[0]?.coverMedium ?? null,
      }));

      const count = document.createElement('span');
      count.className = 'collection-link-count';
      count.textContent = playlist.tracks.length;

      // Удаление необратимо, поэтому первое нажатие только спрашивает.
      const remove = document.createElement('button');
      remove.className = 'row-action';
      remove.textContent = 'Удалить';
      remove.addEventListener('click', async () => {
        if (remove.textContent === 'Удалить') {
          remove.textContent = 'Точно?';
          return;
        }
        await music.removePlaylist(playlist.id);
        document.dispatchEvent(new CustomEvent('quad:library-changed'));
        renderPlaylists();
      });

      row.append(open, count, remove);
      return row;
    }));
  }

  /* Не понравились */

  const hiddenOpen = document.getElementById('dislikes-open');
  const hiddenBack = document.getElementById('dislikes-back');
  const hiddenFilter = document.getElementById('dislikes-filter');
  const hiddenCount = document.getElementById('dislikes-count');
  const hiddenTotal = document.getElementById('dislikes-total');
  const hiddenMore = document.getElementById('dislikes-more');
  const scroller = document.querySelector('.scroll');
  const serviceNames = { files: 'Файлы', youtube: 'YouTube Music', soundcloud: 'SoundCloud', yandex: 'Яндекс Музыка' };
  const pageSize = 50;
  let hidden = [];
  let hiddenLimit = pageSize;
  let hiddenRequest = 0;
  let settingsPosition = 0;
  const normal = (text) => text.normalize('NFKC').toLowerCase().replace(/ё/g, 'е').trim();
  const countLabel = (n) => n + ' ' + quadPlayer.plural(n, 'трек', 'трека', 'треков');

  function drawHidden() {
    hiddenCount.textContent = countLabel(hidden.length);
    if (document.body.dataset.view !== 'dislikes') return;
    const words = normal(hiddenFilter.value).split(/\s+/);
    const matches = hidden.filter((track) => {
      const label = normal(track.title + ' ' + track.label);
      return words.every((word) => label.includes(word));
    });
    hiddenTotal.textContent = matches.length === hidden.length ? countLabel(hidden.length)
      : matches.length + ' из ' + hidden.length;
    hiddenMore.hidden = matches.length <= hiddenLimit;
    hiddenFilter.hidden = !hidden.length;
    if (!matches.length) {
      const empty = document.createElement('p');
      empty.className = 'muted';
      empty.textContent = hidden.length ? 'Ничего не нашлось' : 'Здесь будут треки, которым ты поставишь «Не нравится».';
      hiddenList.replaceChildren(empty);
      return;
    }
    hiddenList.replaceChildren(...matches.slice(0, hiddenLimit).map((track) => {
      const row = document.createElement('div');
      row.className = 'playlist-row hidden-row';
      const text = document.createElement('span');
      text.className = 'playlist-open';
      const title = document.createElement('span');
      title.textContent = track.title;
      const details = document.createElement('span');
      details.className = 'muted';
      const date = track.at ? new Date(track.at).toLocaleDateString('ru') : '';
      details.textContent = [track.label, serviceNames[track.key.split(':')[0]], date].filter(Boolean).join(' · ');
      text.append(title, details);
      text.title = title.textContent + ' · ' + details.textContent;
      const restore = document.createElement('button');
      restore.className = 'row-action';
      restore.textContent = 'Вернуть';
      restore.setAttribute('aria-label', 'Вернуть в рекомендации ' + track.title + ' — ' + track.label);
      restore.onclick = async () => {
        restore.disabled = true;
        try {
          await music.waveUndislike(track.key);
          document.dispatchEvent(new CustomEvent('quad:dislikes-changed'));
          quadPlayer.showToast('Снова в рекомендациях · ' + track.title);
        } catch {
          restore.disabled = false;
          quadPlayer.showToast('Не удалось вернуть трек');
        }
      };
      row.append(text, restore);
      return row;
    }));
  }

  async function renderHidden() {
    const id = ++hiddenRequest;
    try {
      const list = await music.waveDislikes();
      if (id !== hiddenRequest) return;
      hidden = list.reverse();
      drawHidden();
    } catch {
      if (id === hiddenRequest) quadPlayer.showToast('Не удалось загрузить скрытые треки');
    }
  }

  function goBack() {
    showView('settings');
    scroller.scrollTop = settingsPosition;
    hiddenOpen.focus({ preventScroll: true });
  }
  hiddenOpen.onclick = () => {
    settingsPosition = scroller.scrollTop;
    hiddenFilter.value = '';
    hiddenLimit = pageSize;
    showView('dislikes', 'Не понравились');
    drawHidden();
    hiddenBack.focus({ preventScroll: true });
    renderHidden();
  };
  hiddenBack.onclick = goBack;
  hiddenFilter.oninput = () => { hiddenLimit = pageSize; drawHidden(); };
  hiddenMore.onclick = () => { hiddenLimit += pageSize; drawHidden(); };
  document.addEventListener('keydown', (event) => {
    if (document.body.dataset.view !== 'dislikes' || !document.getElementById('track-page').hidden
      || !document.getElementById('playlist-menu').hidden) return;
    if (event.key === 'Escape' && event.target === hiddenFilter && hiddenFilter.value) return;
    if (event.key === 'Escape' || (event.altKey && event.key === 'ArrowLeft')) {
      event.preventDefault();
      goBack();
    }
  }, true);
  document.addEventListener('quad:view', ({ detail }) => {
    if (detail === 'settings') renderHidden();
    if (detail !== 'dislikes') hiddenList.replaceChildren();
  });

  playlistForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    const title = playlistInput.value.trim();
    if (!title) return;
    await music.createPlaylist(title);
    playlistInput.value = '';
    document.dispatchEvent(new CustomEvent('quad:library-changed'));
    renderPlaylists();
  });

  navItem.addEventListener('click', () => {
    renderDevices();
    renderPlaylists();
  });
  document.addEventListener('quad:library-changed', renderPlaylists);
  document.addEventListener('quad:dislikes-changed', renderHidden);

  // Подписка держит отдельный системный процесс, поэтому только когда список устройств открывали.
  navItem.addEventListener('click', () => {
    navigator.mediaDevices.addEventListener('devicechange', renderDevices);
  }, { once: true });

  const savedDevice = localStorage.getItem(DEVICE_KEY);
  if (savedDevice && savedDevice !== 'default') useDevice(savedDevice).catch(() => {});

  /* Discord Rich Presence */

  const DISCORD_KEY = 'quad.discord';
  const discordToggle = document.getElementById('discord-toggle');
  const discordStatus = document.getElementById('discord-status');

  const savedDiscord = JSON.parse(localStorage.getItem(DISCORD_KEY) ?? 'null');
  let discordEnabled = Boolean(savedDiscord?.enabled);

  function renderDiscordStatus(st) {
    if (!discordEnabled) {
      discordStatus.textContent = 'Показывать играющий трек в статусе Discord с обложкой и таймингом';
      return;
    }
    if (st?.state === 'connected') {
      discordStatus.textContent = st.detail ? `Подключено к Discord · ${st.detail}` : 'Подключено к Discord';
    } else if (st?.state === 'error') {
      discordStatus.textContent = st.detail || 'Ошибка подключения к Discord';
    } else {
      discordStatus.textContent = st?.detail || 'Ожидание запуска Discord…';
    }
  }

  async function syncDiscord() {
    localStorage.setItem(DISCORD_KEY, JSON.stringify({ enabled: discordEnabled }));
    discordToggle.classList.toggle('is-on', discordEnabled);
    discordToggle.setAttribute('aria-checked', String(discordEnabled));
    const st = await music.discordConfigure({ enabled: discordEnabled }).catch(() => null);
    renderDiscordStatus(st);
  }

  discordToggle.addEventListener('click', () => {
    discordEnabled = !discordEnabled;
    syncDiscord();
  });
  music.onDiscordStatus(renderDiscordStatus);
  syncDiscord();

  /* Трей */

  const TRAY_KEY = 'quad.closeToTray';
  const traySection = document.getElementById('tray-section');
  const trayToggle = document.getElementById('tray-toggle');
  if (windowControls.platform === 'darwin') {
    traySection.hidden = true;
  } else {
    let closeToTray = localStorage.getItem(TRAY_KEY) !== '0';
    const renderTrayToggle = () => {
      trayToggle.classList.toggle('is-on', closeToTray);
      trayToggle.setAttribute('aria-checked', String(closeToTray));
      windowControls.setCloseToTray(closeToTray);
    };
    trayToggle.addEventListener('click', () => {
      closeToTray = !closeToTray;
      localStorage.setItem(TRAY_KEY, closeToTray ? '1' : '0');
      renderTrayToggle();
    });
    renderTrayToggle();
  }

  applyGains();
  renderCurve();
  renderPresets();
  renderToggle();
})();
