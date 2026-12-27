const quadConnections = (() => {
  const box = document.getElementById('connections');
  const el = (tag, cls, label) => {
    const item = document.createElement(tag);
    if (cls) item.className = cls;
    if (label) item.textContent = label;
    return item;
  };
  function field(label) {
    const input = el('input', 'text-field');
    input.type = 'text';
    input.placeholder = label;
    input.setAttribute('aria-label', label);
    input.autocomplete = 'off';
    input.spellcheck = false;
    return input;
  }
  function section(id, title, caption) {
    const root = el('section', 'connection');
    root.id = 'connection-' + id;
    const message = el('p', 'connection-message');
    message.setAttribute('aria-live', 'polite');
    const config = el('div', 'connect-config');
    const items = el('div', 'import-list');
    const commands = el('div', 'source-commands');
    root.append(el('h2', '', title), el('p', '', caption), config, message, items, commands);
    const button = (text, fn, cls = 'row-action') => {
      const control = el('button', cls, text);
      control.onclick = async () => {
        if (control.disabled) return;
        control.disabled = true;
        message.textContent = '';
        try { await fn(control); }
        catch (error) {
          message.textContent = String(error.message || 'Не удалось выполнить действие')
            .replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
        } finally { control.disabled = false; }
      };
      return control;
    };
    box.append(root);
    return { root, config, items, commands, message, button };
  }

  const local = section('files', 'Файлы', 'MP3, FLAC и WAV. Папки читаются вместе с подпапками. Удаление из Quad не затрагивает оригиналы.');
  let busy = false;
  async function manage(action, id) {
    if (busy) return;
    busy = true;
    local.message.textContent = 'Обновляю список…';
    try {
      const result = await music.manageFiles(action, id);
      if (!result) { local.message.textContent = ''; return; }
      await quadPlayer.refreshAccounts();
      local.message.textContent = 'В медиатеке · ' + result.count + (result.errors ? '   Недоступно · ' + result.errors : '');
    } finally { busy = false; }
  }
  local.config.append(local.button('Добавить папку', () => manage('folder'), 'recent-chip'),
    local.button('Выбрать файлы', () => manage('files')), local.button('Обновить', () => manage('refresh')));
  function showFolders() {
    local.items.replaceChildren(...(quadPlayer.account('files')?.sources ?? []).map((s) => {
      const row = el('div', 'import-row');
      row.append(el('span', '', s.label), local.button('Убрать', (btn) => {
        if (btn.textContent !== 'Убрать из Quad?') {
          btn.textContent = 'Убрать из Quad?';
          setTimeout(() => { btn.textContent = 'Убрать'; }, 4000);
        } else return manage('remove', s.id);
      }));
      return row;
    }));
  }

  const yt = section('youtube', 'YouTube Music',
    'Вставь ссылку на трек или выбери JSON приложения для ПК из Google Cloud с включённым YouTube Data API v3. Вход даёт доступ на чтение к плейлистам и музыкальным лайкам YouTube. Видео играет в отдельном видимом окне.');
  const url = field('Ссылка YouTube Music');
  const linkButton = yt.button('Открыть трек', async () => {
    yt.message.textContent = 'Ищу трек…';
    const track = await music.youtubeLink(url.value.trim());
    yt.message.textContent = track.artists + ' — ' + track.title;
    const add = el('button', 'row-action row-add', 'В плейлист');
    add.quadTrack = track;
    yt.items.replaceChildren(yt.button('Слушать', () => quadPlayer.play([track], 0, 'youtube'), 'recent-chip'),
      yt.button('Играть следующим', () => quadPlayer.addNext(track)), add);
  });
  url.onkeydown = (event) => { if (event.key === 'Enter') linkButton.click(); };
  yt.config.append(url, linkButton);
  yt.items.classList.add('source-commands');
  const authYoutube = yt.button('Войти через Google', async () => {
    yt.message.textContent = 'Выбери JSON и подтверди доступ в браузере';
    if (await music.connect('youtube')) await quadPlayer.refreshAccounts();
    yt.message.textContent = '';
  });
  const signOut = (panel, id) => panel.button('Отключить', async () => {
    await music.disconnect(id);
    panel.items.replaceChildren();
    await quadPlayer.refreshAccounts();
  });
  const exitYoutube = signOut(yt, 'youtube');
  yt.commands.append(authYoutube, exitYoutube, yt.button('Google Cloud ↗', () => music.openProvider('https://console.cloud.google.com/apis/credentials')));

  const sp = section('spotify', 'Spotify · перенос плейлистов',
    'Выбери Playlist или YourLibrary в формате JSON из своего архива Spotify. Для переноса из аккаунта укажи Client ID и добавь в Spotify Dashboard адрес возврата http://127.0.0.1:43859/callback. Воспроизведение в Quad идёт из выбранной медиатеки.');
  const client = field('Client ID приложения Spotify');
  const login = sp.button('Войти в Spotify', async () => {
    sp.message.textContent = 'Подтверди вход в браузере';
    await music.spotifyLogin(client.value);
    client.value = '';
    await quadPlayer.refreshAccounts();
    await loadLists();
  });
  const exit = signOut(sp, 'spotify');
  const sources = quadChoice.make('Где искать совпадения', { all: 'Все подключённые' }, 'all', { services: true });
  let active = false;
  let previous = [];
  let generation = 0;
  const cancel = sp.button('Отменить', () => {
    generation++;
    active = false;
    music.cancelTransfer();
    renderLists(previous);
  });
  function renderLists(lists) {
    if (!lists) return;
    previous = lists;
    sp.items.replaceChildren();
    sp.commands.replaceChildren();
    sp.message.textContent = lists.length ? 'По кнопке «Подобрать» названия треков и артистов отправятся на поиск в выбранные сервисы.' : 'Списков не найдено';
    if (lists.length) {
      const available = quadPlayer.services().filter((s) => s.id !== 'youtube');
      sources.setChoices({ all: 'Все подключённые', ...Object.fromEntries(available.map((s) => [s.id, s.name])) });
      sp.commands.append(sources);
    }
    for (const list of lists) {
      const row = el('div', 'import-row');
      row.append(el('span', '', list.title + (list.size == null ? '' : ' · ' + list.size)));
      if (list.url) row.append(sp.button('Spotify ↗', () => music.openProvider(list.url)));
      row.append(sp.button('Подобрать', async () => {
        const run = ++generation;
        active = true;
        sp.message.textContent = 'Подбираю записи…';
        sp.commands.replaceChildren(cancel);
        sp.items.replaceChildren();
        try {
          const preview = await music.spotifyPreview(list.id, sources.value);
          if (run !== generation) return;
          const matches = preview.filter((r) => r.to);
          sp.message.textContent = 'Найдено ' + matches.length + ' из ' + preview.length + '. Выбери записи для переноса.';
          for (const [index, item] of preview.entries()) {
            const label = el('label');
            const check = el('input');
            check.type = 'checkbox';
            check.checked = Boolean(item.to);
            check.disabled = !item.to;
            check.value = index;
            label.append(check, document.createTextNode(item.from), el('small', '', item.to || 'Совпадения нет'));
            sp.items.append(label);
          }
          if (matches.length) sp.commands.prepend(sp.button('Создать плейлист Quad', async () => {
            const include = [...sp.items.querySelectorAll('input:checked')].map((c) => Number(c.value));
            const saved = await music.spotifyImport(include);
            renderLists(lists);
            sp.message.textContent = 'Плейлист в медиатеке · ' + saved.count;
            document.dispatchEvent(new CustomEvent('quad:library-changed'));
          }, 'recent-chip'));
        } catch (error) {
          if (run !== generation) return;
          renderLists(lists);
          throw error;
        } finally { if (run === generation) active = false; }
      }));
      sp.items.append(row);
    }
  }
  music.onTransferProgress((done, count) => {
    if (active) sp.message.textContent = 'Подбираю записи · ' + done + ' из ' + count;
  });
  async function loadLists() {
    sp.message.textContent = 'Получаю твои плейлисты…';
    renderLists(await music.spotifyList());
  }
  const browse = sp.button('Мои плейлисты', loadLists, 'recent-chip');
  sp.config.append(client, login, browse, exit, sp.button('Из архива JSON', async () => renderLists(await music.spotifyExport())),
    sp.button('Dashboard ↗', () => music.openProvider('https://developer.spotify.com/dashboard')));
  function render() {
    showFolders();
    const spotify = Boolean(quadPlayer.account('spotify')?.connected);
    client.hidden = login.hidden = spotify;
    browse.hidden = exit.hidden = !spotify;
    authYoutube.hidden = Boolean(quadPlayer.account('youtube')?.connected);
    exitYoutube.hidden = !authYoutube.hidden;
    if (!spotify && previous.some((item) => item.url)) {
      previous = [];
      sp.commands.replaceChildren();
      sp.items.replaceChildren();
      sp.message.textContent = '';
    }
  }
  document.addEventListener('quad:accounts', render);
  function focus(id) {
    if (document.body.dataset.view !== 'accounts') showView('accounts');
    document.getElementById('connection-' + id)?.scrollIntoView({ block: 'start' });
  }
  return { focus };
})();
