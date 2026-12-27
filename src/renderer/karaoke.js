(() => {
  const { audio, showToast } = quadPlayer;
  const { context } = audio;
  const toggle = document.getElementById('karaoke-toggle');
  const clear = document.getElementById('karaoke-clear');
  const box = document.getElementById('karaoke');
  const run = document.getElementById('karaoke-run');
  const progress = document.getElementById('karaoke-progress');
  const level = document.getElementById('karaoke-level');
  const percent = document.getElementById('karaoke-percent');
  const mix = document.getElementById('karaoke-mix');
  const model = document.getElementById('voice-model');
  const status = document.getElementById('voice-status');
  const bar = document.getElementById('voice-bar');
  const size = document.getElementById('voice-size');
  const retry = document.getElementById('voice-retry');
  let enabled = false;
  let ready = false;
  let task = null;
  let stem = null;
  let wet = null;
  let node = null;
  let startedAt = 0;
  let playing = null;

  function available() {
    const track = quadPlayer.currentTrack();
    return ready && track && track.provider !== 'youtube' && !quadPlayer.currentStream()?.preview
      && (track.provider === 'files' || quadPlayer.currentStream()?.local || quadPlayer.isDownloaded(track));
  }

  function show() {
    toggle.classList.toggle('is-on', enabled);
    toggle.setAttribute('aria-checked', String(enabled));
    box.hidden = !available();
    run.textContent = stem ? 'Оригинал' : task ? 'Отменить' : 'Quad Voice (beta)';
    run.title = stem ? 'Вернуть исходное звучание' : task ? 'Остановить обработку' : 'Отделить вокал на этом компьютере';
    mix.hidden = !stem;
  }

  function volume() {
    const value = Number(level.value) / 100;
    percent.textContent = level.value + '%';
    const amount = node ? 1 - value : 0;
    audio.dry.gain.setTargetAtTime(1 - amount, context.currentTime, 0.012);
    wet?.gain.setTargetAtTime(audio.volume * amount, context.currentTime, 0.012);
  }

  function detach() {
    if (node) {
      node.onended = null;
      node.stop();
      node.disconnect();
      node = null;
    }
    wet?.disconnect();
    wet = null;
    volume();
  }

  function sync() {
    detach();
    if (!stem || audio.paused || audio.currentTime >= stem.duration || !available()) return;
    node = context.createBufferSource();
    node.buffer = stem;
    wet = context.createGain();
    wet.gain.value = 0;
    node.connect(wet).connect(audio.output);
    startedAt = context.currentTime - audio.currentTime;
    node.onended = detach;
    node.start(context.currentTime, audio.currentTime);
    volume();
  }

  async function stop() {
    const running = Boolean(task || stem);
    task?.abort();
    task = null;
    stem = null;
    audio.karaoke = false;
    detach();
    progress.textContent = '';
    show();
    if (running) await music.karaokeStop();
  }

  async function decode(url, signal, target) {
    const response = await fetch(url, { signal });
    if (!response.ok) throw new Error('Файл недоступен');
    const buffer = await response.arrayBuffer();
    signal.throwIfAborted();
    return target.decodeAudioData(buffer);
  }

  async function prepare(track, signal) {
    const config = await music.karaokeBegin(track.provider, track.id);
    signal.throwIfAborted();
    if (config.url) return config.url;
    progress.textContent = 'Читаю аудио…';
    const decoder = new OfflineAudioContext(2, 1, config.rate);
    const input = await decode(config.input, signal, decoder);
    signal.throwIfAborted();
    if (input.duration > 720) throw new Error('Quad Voice (beta) поддерживает треки до 12 минут');
    const left = input.getChannelData(0);
    const right = input.numberOfChannels > 1 ? input.getChannelData(1) : left;
    let offset = 0;
    const block = (data) => {
      const start = offset - config.trim;
      const frame = new Float32Array(config.chunk);
      frame.set(data.subarray(Math.max(0, start), start + config.chunk), Math.max(0, -start));
      return frame;
    };
    while (offset < input.length) {
      signal.throwIfAborted();
      progress.textContent = 'Отделяю вокал · ' + Math.floor(100 * offset / input.length) + '%';
      const response = await music.karaokeChunk({
        id: config.id, offset, length: input.length, left: block(left), right: block(right),
      });
      if (response.url) return response.url;
      offset = response.offset;
    }
    throw new Error('Обработка не завершилась');
  }

  run.onclick = async () => {
    if (task || stem) { await stop(); return; }
    if (!available()) return;
    const track = quadPlayer.currentTrack();
    if (track.durationMs > 720000) { showToast('Quad Voice (beta) поддерживает треки до 12 минут'); return; }
    task = new AbortController();
    const { signal } = task;
    progress.textContent = 'Подготовка модели…';
    show();
    try {
      const url = await prepare(track, signal);
      signal.throwIfAborted();
      progress.textContent = 'Готовлю минусовку…';
      const buffer = await decode(url, signal, context);
      signal.throwIfAborted();
      stem = buffer;
      task = null;
      progress.textContent = '';
      level.value = '0';
      audio.stopBlend();
      audio.karaoke = true;
      show();
      sync();
    } catch (error) {
      if (signal.aborted) return;
      await stop();
      const reason = String(error.message).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
      showToast(reason.includes('onnxruntime') ? 'Для Quad Voice (beta) нужно установить зависимости Quad' : reason);
    }
  };

  function displayModel(state) {
    const { stage, done, bytes, message } = state;
    enabled = stage !== 'off';
    ready = stage === 'ready';
    const loading = stage === 'downloading';
    const text = ready ? 'Готово' : loading ? 'Загрузка' : stage === 'error' ? message : 'Проверка модели…';
    model.hidden = !enabled;
    model.dataset.stage = stage;
    if (status.textContent !== text) status.textContent = text;
    bar.hidden = size.hidden = !loading;
    retry.hidden = stage !== 'error';
    clear.hidden = !state.cached;
    if (loading) {
      bar.value = 100 * done / bytes;
      const mb = (n) => (n / 1e6).toFixed(1).replace('.', ',');
      size.textContent = Math.floor(bar.value) + '%';
      bar.title = mb(done) + ' из ' + mb(bytes) + ' МБ';
      bar.setAttribute('aria-valuetext', size.textContent + ' · ' + bar.title);
    }
    show();
  }
  async function setEnabled(on) {
    toggle.disabled = retry.disabled = clear.disabled = true;
    try {
      if (!on) await stop();
      displayModel(await music.karaokeEnable(on));
    } catch { showToast('Не удалось изменить настройку Quad Voice (beta)'); }
    finally { toggle.disabled = retry.disabled = clear.disabled = false; }
  }
  toggle.onclick = () => setEnabled(!enabled);
  retry.onclick = () => setEnabled(true);
  const initial = clear.textContent;
  let timer;
  clear.onclick = async () => {
    if (!timer) {
      clear.textContent = 'Выключить Quad Voice (beta) и очистить кэш? Нажми ещё раз';
      timer = setTimeout(() => { timer = null; clear.textContent = initial; }, 5000);
      return;
    }
    clearTimeout(timer);
    timer = null;
    clear.textContent = initial;
    toggle.disabled = clear.disabled = retry.disabled = true;
    try {
      await stop();
      displayModel(await music.karaokeClear());
      showToast('Кэш Quad Voice (beta) очищен');
    } catch { showToast('Не удалось удалить кэш Quad Voice (beta)'); }
    finally { toggle.disabled = clear.disabled = retry.disabled = false; }
  };

  level.oninput = volume;
  audio.addEventListener('volumechange', () => { if (node) volume(); });
  for (const type of ['waiting', 'pause', 'seeking', 'ended', 'error']) {
    audio.addEventListener(type, () => { if (node) detach(); });
  }
  for (const type of ['playing', 'seeked']) audio.addEventListener(type, () => { if (stem) sync(); });
  audio.addEventListener('timeupdate', () => {
    if (node && Math.abs(context.currentTime - startedAt - audio.currentTime) > 0.08) sync();
  });
  document.addEventListener('quad:track', () => {
    const track = quadPlayer.currentTrack();
    const key = track ? track.provider + ':' + track.id : '';
    if (playing !== key && (task || stem)) stop();
    playing = key;
    show();
  });
  document.addEventListener('quad:saved', show);
  music.onVoiceModel(displayModel);
  music.karaokeStatus().then((state) => {
    displayModel(state);
    toggle.disabled = false;
  }).catch(() => showToast('Не удалось открыть настройки Quad Voice (beta)'));
})();
