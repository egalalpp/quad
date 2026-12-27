(() => {
  const { audio, showToast } = quadPlayer;
  const { context } = audio;
  const toggle = document.getElementById('karaoke-toggle');
  const clear = document.getElementById('karaoke-clear');
  const box = document.getElementById('karaoke');
  const run = document.getElementById('karaoke-run');
  const progress = document.getElementById('karaoke-progress');
  const stageLabel = document.getElementById('voice-stage');
  const meter = document.getElementById('voice-progress');
  const doneLabel = document.getElementById('voice-done');
  const command = document.getElementById('voice-command');
  const brand = command.cloneNode(true);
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
  let playing = null;
  const player = new QuadVoicePlayer(audio);

  function available() {
    const track = quadPlayer.currentTrack();
    return ready && track && track.provider !== 'youtube' && track.provider !== 'spotify'
      && !quadPlayer.currentStream()?.preview
      && (track.provider === 'files' || quadPlayer.currentStream()?.local || quadPlayer.isDownloaded(track));
  }

  function show() {
    toggle.classList.toggle('is-on', enabled);
    toggle.setAttribute('aria-checked', String(enabled));
    box.hidden = !available();
    const state = task?.started ? 'mix' : task ? 'busy' : 'idle';
    if (box.dataset.state !== state) {
      box.dataset.state = state;
      if (state === 'idle') command.replaceChildren(...brand.cloneNode(true).childNodes);
      else command.textContent = state === 'mix' ? 'Оригинал' : 'Отмена';
      run.setAttribute('aria-label', command.textContent);
    }
    run.dataset.tip = task?.started ? 'Вернуть оригинал' : task ? 'Остановить обработку' : 'Убрать вокал';
    mix.hidden = !task?.started;
  }

  function setMeter(el, value) {
    el.classList.toggle('is-waiting', value == null);
    if (value == null) el.removeAttribute('aria-valuenow');
    else el.setAttribute('aria-valuenow', String(Math.floor(value)));
    el.style.setProperty('--value', (value ?? 0) + '%');
  }

  function stage(text = '', value, tip) {
    progress.hidden = !text;
    if (stageLabel.textContent !== text) stageLabel.textContent = text;
    if (tip) progress.dataset.tip = tip;
    else delete progress.dataset.tip;
    doneLabel.textContent = value == null ? '' : Math.floor(value) + '%';
    setMeter(meter, value);
  }

  function volume() {
    percent.textContent = level.value + '%';
    level.style.setProperty('--value', percent.textContent);
    level.setAttribute('aria-valuetext', percent.textContent);
    player.mix(1 - Number(level.value) / 100);
  }

  async function stop() {
    const active = task;
    task = null;
    active?.controller.abort();
    player.detach();
    audio.voiceActive = false;
    stage();
    show();
    if (active) await music.karaokeStop(active.config?.id);
  }

  async function fail(active, error) {
    if (task !== active) return;
    await stop();
    const reason = String(error.message).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
    showToast(reason.includes('onnxruntime') ? 'Не удалось запустить нейросеть Quad Voice (beta)' : reason);
  }

  async function decode(url, signal, target) {
    const response = await fetch(url, { signal });
    if (!response.ok) throw new Error('Файл недоступен');
    const buffer = await response.arrayBuffer();
    signal.throwIfAborted();
    return target.decodeAudioData(buffer);
  }

  function unpack(pcm, rate) {
    const values = new Int16Array(pcm);
    const buffer = context.createBuffer(2, values.length / 2, rate);
    const left = buffer.getChannelData(0);
    const right = buffer.getChannelData(1);
    for (let i = 0; i < buffer.length; i++) {
      left[i] = values[2 * i] / 32767;
      right[i] = values[2 * i + 1] / 32767;
    }
    return buffer;
  }

  function position(active, ahead = 0) {
    const seconds = Math.max(0, (audio.currentTime || 0) + (audio.paused ? 0 : ahead));
    return Math.min(active.count - 1, Math.floor(seconds / active.step));
  }

  // Из кэша в память попадают только ближайшие к позиции прослушивания фрагменты.
  function refresh(active) {
    if (!active?.count || active !== task) return;
    const index = position(active);
    for (const i of active.buffers.keys()) {
      if (i < index - 1 || i >= index + 4) active.buffers.delete(i);
    }
    for (let i = index; i < Math.min(active.count, index + 4); i++) {
      if (!active.saved.has(i) || active.buffers.has(i) || active.reads.has(i)) continue;
      active.reads.add(i);
      music.karaokeRead(active.config.id, i).then((pcm) => {
        if (active !== task) return;
        active.reads.delete(i);
        active.buffers.set(i, unpack(pcm, active.config.rate));
        refresh(active);
      }).catch((error) => fail(active, error));
    }
    if (!active.started && active.buffers.has(index)) {
      active.started = true;
      show();
    }
    if (!active.stalled) player.sync(active.buffers, index, active.step, active.count);
  }

  function updateProgress(active, backend) {
    const { saved, count } = active;
    const gpu = backend === 'dml';
    if (saved.size === count) return stage();
    const engine = gpu ? 'Видеокарта · DirectML' : 'Процессор · ' + (backend === 'cpu' ? 'ONNX Runtime' : 'WebAssembly');
    stage(gpu ? 'GPU' : 'CPU', 100 * saved.size / count, engine);
  }

  function nextIndex(active) {
    // Если трек играет, выбираем тот фрагмент, который понадобится к моменту готовности.
    const current = position(active);
    const first = active.saved.has(current) ? current : position(active, active.lead);
    for (let i = 0; i < active.count; i++) {
      const index = (first + i) % active.count;
      if (!active.saved.has(index)) return index;
    }
    return -1;
  }

  async function prepare(track, active) {
    const { signal } = active.controller;
    const config = await music.karaokeBegin(track.provider, track.id);
    signal.throwIfAborted();
    active.config = config;
    if (config.url) {
      const buffer = await decode(config.url, signal, context);
      signal.throwIfAborted();
      active.step = buffer.duration;
      active.count = 1;
      active.buffers.set(0, buffer);
      stage();
      refresh(active);
      return;
    }

    active.step = config.step / config.rate;
    const countOf = (length) => Math.max(1, Math.ceil((length - config.overlap) / config.step));
    if (config.length) {
      active.saved = new Set(config.ready);
      active.count = countOf(config.length);
      if (config.complete) stage();
      else stage('Продолжаю', 100 * active.saved.size / active.count);
      refresh(active);
      if (config.complete) return;
    }

    if (!active.saved.size) stage('Читаю трек');
    const decoder = new OfflineAudioContext(2, 1, config.rate);
    const input = await decode(config.input, signal, decoder);
    signal.throwIfAborted();
    if (input.duration > 720) throw new Error('Quad Voice (beta) поддерживает треки до 12 минут');
    active.count = countOf(input.length);
    const left = input.getChannelData(0);
    const right = input.numberOfChannels > 1 ? input.getChannelData(1) : left;
    const block = (data, index) => {
      const start = index * config.step - config.trim;
      const frame = new Float32Array(config.chunk);
      frame.set(data.subarray(Math.max(0, start), start + config.chunk), Math.max(0, -start));
      return frame;
    };
    if (!active.saved.size) stage('Отделяю вокал');
    while (active.saved.size < active.count) {
      signal.throwIfAborted();
      const index = nextIndex(active);
      const current = position(active);
      const then = performance.now();
      const { backend, pcm } = await music.karaokeChunk({
        id: config.id, index, length: input.length, left: block(left, index), right: block(right, index),
        listen: index >= current && index < current + 4,
      });
      signal.throwIfAborted();
      active.lead = Math.min(20, (performance.now() - then) / 1000 + 0.12);
      active.saved.add(index);
      if (pcm) active.buffers.set(index, unpack(pcm, config.rate));
      refresh(active);
      updateProgress(active, backend);
      if (active.saved.size < active.count && (audio.paused || active.saved.has(position(active, active.step)))) {
        await new Promise((resolve) => setTimeout(resolve, 130));
      }
    }
  }

  run.onclick = async () => {
    if (task) { await stop(); return; }
    if (!available()) return;
    const track = quadPlayer.currentTrack();
    if (track.durationMs > 720000) { showToast('Quad Voice (beta) поддерживает треки до 12 минут'); return; }
    const active = {
      controller: new AbortController(), saved: new Set(), reads: new Set(), buffers: new Map(),
      lead: 1.8, started: false, stalled: false,
    };
    task = active;
    level.value = '0';
    volume();
    audio.stopBlend();
    audio.voiceActive = true;
    stage('Подготовка');
    show();
    try { await prepare(track, active); }
    catch (error) { await fail(active, error); }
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
      const value = 100 * done / bytes;
      setMeter(bar, value);
      const mb = (n) => (n / 1e6).toFixed(1).replace('.', ',');
      size.textContent = Math.floor(value) + '%';
      bar.dataset.tip = mb(done) + ' из ' + mb(bytes) + ' МБ';
      bar.setAttribute('aria-valuetext', size.textContent + ' · ' + bar.dataset.tip);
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
  audio.addEventListener('volumechange', () => { if (task) volume(); });
  for (const type of ['waiting', 'pause', 'seeking', 'ended', 'error']) {
    audio.addEventListener(type, () => {
      if (!task) return;
      task.stalled = true;
      player.detach();
    });
  }
  for (const type of ['playing', 'seeked']) {
    audio.addEventListener(type, () => {
      if (!task) return;
      task.stalled = false;
      refresh(task);
    });
  }
  audio.addEventListener('timeupdate', () => refresh(task));
  document.addEventListener('quad:track', () => {
    const track = quadPlayer.currentTrack();
    const key = track ? track.provider + ':' + track.id : '';
    if (task && (playing !== key || !available())) stop();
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
