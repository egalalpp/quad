(() => {
  const $ = (id) => document.getElementById(id);
  const report = $('stats-report');
  const source = $('stats-source');
  const origin = $('stats-origin');
  const period = $('stats-period');
  const day = 86400000;
  const origins = {
    library: 'Медиатека', home: 'Главная', wave: 'Моя волна', mix: 'Микс',
    entity: 'Артист или альбом', search: 'Поиск', stats: 'Из истории', upNext: 'Играть следующим',
    mini: 'Мини-плеер', playlist: 'Плейлист Quad', wall: 'Стена обложек',
    youtube: 'Ссылка YouTube Music',
  };
  const names = { yandex: 'Яндекс Музыка', files: 'Файлы', youtube: 'YouTube Music', soundcloud: 'SoundCloud' };
  const weekdays = ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Вс'];
  const modes = { auto: 'Авто', mix: 'Микс', familiar: 'Любимое', discover: 'Новое' };
  const normalize = (label) => label.normalize('NFKC').toLowerCase().replace(/ё/g, 'е').replace(/\s+/g, ' ').trim();
  const keyOf = (t) => t.artists && !t.artists.startsWith('Неизвестный')
    ? normalize(t.artists + ' · ' + t.title) : t.provider + ':' + t.id;
  const percent = (n, d) => d ? Math.round(100 * n / d) + '%' : '—';
  const sum = (items, prop) => items.reduce((total, item) => total + (item[prop] ?? 0), 0);
  const ratio = (item) => item.duration > 0 ? Math.min(1, (item.covered ?? item.ms) / 1000 / item.duration) : 0;
  const heard = (item) => item.ms >= Math.min(30000, (item.duration || 60) * 500);
  const completed = (item) => ratio(item) >= 0.8;
  const shortDate = (at) => new Date(at).toLocaleDateString('ru', { day: 'numeric', month: 'short' });
  const hourName = (hour) => String(hour).padStart(2, '0') + ':00';
  const clock = (at) => new Date(at).toLocaleTimeString('ru', { hour: '2-digit', minute: '2-digit' });
  const dateId = (at) => {
    const d = new Date(at);
    return Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / day;
  };
  const time = (ms) => {
    if (!ms) return '0 мин';
    if (ms < 60000) return Math.max(1, Math.round(ms / 1000)) + ' с';
    const minutes = Math.floor(ms / 60000);
    return minutes < 60 ? minutes + ' мин' : Math.floor(minutes / 60) + ' ч ' + (minutes % 60) + ' мин';
  };
  const version = (title) => {
    if (/remix|ремикс|mashup|bootleg/i.test(title)) return 'Ремиксы';
    if (/slowed|sped up|nightcore/i.test(title)) return 'Изменённая скорость';
    if (/\blive\b|концерт/i.test(title)) return 'Концертные';
    if (/acoustic|акустик/i.test(title)) return 'Акустика';
    return 'Другие';
  };
  function node(tag, cls, text) {
    const el = document.createElement(tag);
    if (cls) el.className = cls;
    if (text != null) el.textContent = text;
    return el;
  }
  function button(label, fn, cls = 'recent-chip') {
    const el = node('button', cls, label);
    el.addEventListener('click', fn);
    return el;
  }
  function section(title, note) {
    const el = node('section', 'stats-section');
    el.append(node('h2', '', title));
    if (note) el.append(node('p', 'stats-note', note));
    return el;
  }
  function tiles(items) {
    const el = node('div', 'stats-tiles');
    for (const [label, value, note] of items) {
      const tile = node('div', 'stats-tile');
      tile.append(node('span', '', label), node('strong', '', value));
      if (note) tile.append(node('small', '', note));
      el.append(tile);
    }
    return el;
  }

  let page = 'summary';
  let cursor = 0;
  let request = 0;
  let data;
  let drill = null;
  let order = 'ms';
  let category = 'Треки';
  let historyQuery = '';
  let historyMode = 'all';
  function dates(index) {
    const now = new Date();
    const [y, m, d] = [now.getFullYear(), now.getMonth(), now.getDate()];
    if (period.value === 'all') return [0, Date.now() + 1, 'Всё время'];
    if (period.value === 'year') return [+new Date(y + index, 0), +new Date(y + index + 1, 0), String(y + index)];
    if (period.value === 'month') {
      const start = new Date(y, m + index);
      return [+start, +new Date(y, m + index + 1), start.toLocaleDateString('ru', { month: 'long', year: 'numeric' })];
    }
    const length = period.value === 'week' ? 7 : 30;
    const start = new Date(y, m, d + 1 + length * (index - 1));
    const end = new Date(y, m, d + 1 + length * index);
    return [+start, +end, shortDate(start) + ' — ' + shortDate(+end - 1) + ' · ' + start.getFullYear()];
  }
  const categories = {
    'Треки': (t) => [t.title + ' · ' + t.artists],
    'Артисты': (t) => t.artistList.map((a) => a.name),
    'Альбомы': (t) => t.album ? [t.album + ' · ' + (t.albumArtists || t.artists)] : [],
    'Жанры': (t) => [t.genre || 'Без жанра'],
    'Десятилетия': (t) => t.year ? [Math.floor(t.year / 10) * 10 + '-е'] : [],
    'Сервисы': (t) => [t.providerName || names[t.provider]],
    'Форматы': (t, p) => [t.format || (p.preview ? 'Отрывок' : p.local ? 'Скачано' : p.quality || 'Стриминг')],
    'Режимы волны': (_t, p) => p.mode ? [modes[p.mode]] : [],
    'Запуск': (_t, entry) => [origins[entry.origin] || 'Другое'],
    'Версии': (t) => [version(t.title)],
    'Продолжительность': (_t, entry) => [!entry.duration ? 'Нет данных' : entry.duration < 120 ? 'До 2 мин' : entry.duration < 240 ? '2–4 мин' : entry.duration < 360 ? '4–6 мин' : 'Более 6 мин'],
  };
  function ranks(plays, name) {
    const groups = new Map();
    for (const item of plays) {
      for (const label of new Set(categories[name](item.track, item))) {
        if (!label) continue;
        const key = normalize(String(label));
        if (!groups.has(key)) groups.set(key, { name: label, items: [], ms: 0, count: 0, skips: 0, ends: 0, back: 0 });
        const group = groups.get(key);
        group.items.push(item);
        group.ms += item.ms;
        group.count += Number(heard(item));
        group.skips += Number(item.skipped || false);
        group.ends += Number(completed(item));
        group.back += item.back || 0;
      }
    }
    return [...groups.values()].sort((a, b) => b[order] - a[order] || b.ms - a.ms);
  }
  function ranking(plays, name, compact = false) {
    const el = section(name, !compact && name === 'Версии' ? 'Определены по пометкам в названиях' : null);
    const rows = ranks(plays, name);
    if (!rows.length) el.append(node('p', 'stats-note', 'У треков нет этих данных'));
    const max = rows[0]?.[order] || 1;
    let shown = 0;
    const more = button('Ещё', append);
    function append() {
      more.remove();
      for (const group of rows.slice(shown, shown + (compact ? 5 : 25))) {
        const row = button(null, () => {
          drill = group;
          category = name;
          navigate('history');
        }, 'stat-rank');
        row.style.setProperty('--weight', Math.round(group[order] / max * 100) + '%');
        row.append(node('small', '', ++shown), node('span', '', group.name),
          node('em', '', order === 'ms' ? time(group.ms) : String(group[order])));
        row.title = group.name + ' · ' + group.count + ' прослушиваний · ' + time(group.ms)
          + ' · дослушано ' + percent(group.ends, group.items.length) + ' · пропуски ' + group.skips;
        el.append(row);
      }
      if (!compact && shown < rows.length) el.append(more);
    }
    append();
    return el;
  }
  function selectOptions(el, choices, selected) {
    el.replaceChildren(...Object.entries(choices).map(([id, name]) => new Option(name, id)));
    el.value = selected;
  }
  function topPage(plays) {
    const controls = node('div', 'stats-controls');
    const type = node('select');
    const sort = node('select');
    type.setAttribute('aria-label', 'Группировка');
    sort.setAttribute('aria-label', 'Сортировка');
    selectOptions(type, Object.fromEntries(Object.keys(categories).map((s) => [s, s])), category);
    selectOptions(sort, { ms: 'По времени', count: 'По прослушиваниям', ends: 'По дослушиваниям', skips: 'По пропускам', back: 'По возвратам назад' }, order);
    type.onchange = () => { category = type.value; render(); };
    sort.onchange = () => { order = sort.value; render(); };
    controls.append(type, sort);
    report.append(controls, ranking(plays, category));
  }
  function bars(title, labels, values) {
    const sectionBox = section(title);
    const plot = node('div', 'stat-chart');
    const peak = Math.max(1, ...values);
    labels.forEach((text, i) => {
      const bar = node('span');
      bar.style.setProperty('--size', (100 * values[i] / peak) + '%');
      bar.dataset.tip = text + ' · ' + time(values[i]);
      bar.setAttribute('aria-label', bar.dataset.tip);
      plot.append(bar);
    });
    const base = node('div', 'chart-base');
    const top = values.indexOf(peak);
    base.append(node('span', '', labels[0]), node('span', '', top < 0 ? '' : 'Пик · ' + labels[top] + ' · ' + time(peak)), node('span', '', labels.at(-1)));
    sectionBox.append(plot, base);
    return sectionBox;
  }
  function timeline(items) {
    const [start, end] = data.range;
    const byMonth = ['year', 'all'].includes(period.value);
    const dt = new Date(start || items[0].at);
    if (byMonth) dt.setDate(1);
    dt.setHours(0, 0, 0, 0);
    const values = [];
    const labels = [];
    let index = 0;
    while (+dt < end && labels.length < 500) {
      labels.push(byMonth ? dt.toLocaleDateString('ru', { month: 'short', year: '2-digit' }) : shortDate(dt));
      if (byMonth) dt.setMonth(dt.getMonth() + 1);
      else dt.setDate(dt.getDate() + 1);
      let ms = 0;
      while (index < items.length && items[index].at < +dt) ms += items[index++].ms;
      values.push(ms);
    }
    return bars(byMonth ? 'По месяцам' : 'По дням', labels, values);
  }
  function summary(plays, previous) {
    const total = sum(plays, 'ms');
    const last = sum(previous, 'ms');
    const change = last > 0 ? Math.round(100 * (total - last) / last) : null;
    const listened = plays.filter(heard);
    const unique = new Set(listened.map((p) => keyOf(p.track)));
    const days = new Set(plays.map((p) => dateId(p.at)));
    const artists = ranks(plays, 'Артисты');
    report.append(tiles([
      ['Время музыки', time(total), change == null ? 'За период' : (change > 0 ? '+' : '') + change + '% к прошлому периоду'],
      ['Прослушивания', listened.length, unique.size + ' разных треков'],
      ['Артисты', artists.length, artists[0]?.name],
      ['Дней с музыкой', days.size, time(total / days.size) + ' в активный день'],
      ['Дослушано', percent(plays.filter(completed).length, plays.length), 'Не менее 80% трека'],
      ['Повторы', Math.max(0, listened.length - unique.size), 'Внутри периода'],
    ]), timeline(plays));
    if (previous.length) {
      const before = new Set(previous.filter(heard).map((p) => keyOf(p.track)));
      const oldArtists = new Set(ranks(previous.filter(heard), 'Артисты').map((r) => normalize(r.name)));
      const returning = listened.filter((p) => before.has(keyOf(p.track)));
      const firstArtists = ranks(listened, 'Артисты').filter((r) => !oldArtists.has(normalize(r.name)));
      const comparison = section('Что изменилось', 'Сравнение с предыдущим периодом.');
      comparison.append(tiles([
        ['Новые треки', [...unique].filter((key) => !before.has(key)).length, 'Не звучали в прошлом периоде'],
        ['Новые артисты', firstArtists.length, firstArtists[0]?.name],
        ['Знакомые треки', percent(sum(returning, 'ms'), sum(listened, 'ms')), 'Доля времени прослушивания'],
      ]));
      report.append(comparison);
    }
    const grid = node('div', 'stats-pair');
    for (const name of ['Треки', 'Артисты', 'Жанры', 'Сервисы']) grid.append(ranking(plays, name, true));
    report.append(grid, node('p', 'stats-note', 'Прослушивание — от 30 секунд или половины короткого трека. Время учитывает и короткие включения. Нажми на строку топа для подробностей.'));
  }

  function patterns(plays, actions) {
    const matrix = weekdays.map(() => Array(24).fill(0));
    const segments = Array(10).fill(0);
    const hours = Array(24).fill(0);
    const days = new Set();
    let longest = 0;
    let active = 0;
    let streak = 0;
    let record = 0;
    let sessions = 0;
    let last = 0;
    for (const p of plays) {
      const row = (new Date(p.at).getDay() + 6) % 7;
      const date = dateId(p.at);
      if (!days.has(date)) {
        streak = days.has(date - 1) ? streak + 1 : 1;
        record = Math.max(record, streak);
        days.add(date);
      }
      for (const [hour, value] of Object.entries(p.hours || {})) {
        matrix[row][hour] += value;
        hours[hour] += value;
      }
      p.bins?.forEach((value, i) => { segments[i] += value; });
      if (p.at - last > 30 * 60000) {
        sessions++;
        active = 0;
      }
      active += p.ms;
      longest = Math.max(longest, active);
      last = p.until ?? p.at + p.ms;
    }
    const count = (type) => actions.filter((a) => a.type === type).length;
    const wave = plays.filter((p) => p.origin === 'wave');
    const heat = section('Когда играет музыка', 'По местному времени. Чем ярче, тем дольше играла музыка.');
    const table = node('div', 'stat-heat');
    const max = Math.max(...matrix.flat(), 1);
    table.append(node('span'));
    hours.forEach((_value, h) => table.append(node('span', '', h % 4 === 0 ? h : '')));
    matrix.forEach((row, i) => {
      table.append(node('span', '', weekdays[i]));
      row.forEach((value, h) => {
        const cell = node('i');
        cell.style.opacity = String(0.06 + 0.94 * (value / max) ** 0.65);
        cell.dataset.tip = weekdays[i] + ' · ' + hourName(h) + ' · ' + time(value);
        cell.setAttribute('aria-label', cell.dataset.tip);
        table.append(cell);
      });
    });
    heat.append(table);
    report.append(heat, tiles([
      ['Серия дней', record, 'Максимум подряд'],
      ['Сеансы', sessions, 'Перерыв от 30 мин'],
      ['Самый долгий', time(longest), 'Без учёта пауз'],
      ['В среднем за сеанс', time(sum(plays, 'ms') / sessions)],
      ['Доля волны', percent(sum(wave, 'ms'), sum(plays, 'ms')), time(sum(wave, 'ms'))],
      ['Дослушано в волне', percent(wave.filter(completed).length, wave.length), wave.length + ' включений'],
    ]));
    report.append(bars('По дням недели', weekdays, matrix.map((row) => row.reduce((a, b) => a + b, 0))),
      bars('По часам', hours.map((_value, h) => hourName(h)), hours),
      bars('Какие части треков звучат дольше', segments.map((_v, i) => (10 * i) + '–' + (10 * i + 10) + '%'), segments));
    const skipped = plays.filter((p) => p.skipped);
    const early = skipped.filter((p) => p.ms < 10000);
    const partial = plays.reduce((result, p) => result + Math.max(0, p.ms - (p.covered ?? p.ms)), 0);
    const counts = [
      ['До пропуска', skipped.length ? time(sum(skipped, 'ms') / skipped.length) : '—', 'В среднем'],
      ['Быстрые пропуски', early.length, 'До 10 секунд'],
      ['Повторные фрагменты', time(partial), 'Внутри одного включения'],
      ['Из избранного', time(sum(plays.filter((p) => p.wasLiked), 'ms')), 'Лайк до включения'],
      ['С диска', time(sum(plays.filter((p) => p.local), 'ms')), 'Локальные и скачанные'],
      ['Отрывки', time(sum(plays.filter((p) => p.preview), 'ms'))],
    ];
    if (sum(plays, 'voiceMs') && $('karaoke-toggle').getAttribute('aria-checked') === 'true') {
      counts.push(['Quad Voice (beta)', time(sum(plays, 'voiceMs'))]);
    }
    report.append(tiles(counts));
    const signals = section('Действия', 'Паузы и перемотки учитываются во время прослушивания. Пропуски включают короткие переключения.');
    signals.append(tiles([
      ['Пропуски', sum(plays, 'skipped'), percent(sum(plays, 'skipped'), plays.length) + ' включений'],
      ['Паузы', sum(plays, 'pauses')], ['Промотки вперёд', sum(plays, 'forward')],
      ['Возвраты назад', sum(plays, 'back')], ['Лайки', count('like')], ['Снятые лайки', count('unlike')],
      ['Скрыто', count('dislike')], ['В плейлист', count('add')], ['В очередь', count('next')],
    ]));
    report.append(signals, ranking(plays, 'Запуск'), ranking(plays, 'Десятилетия'), ranking(plays, 'Версии'));
  }

  function history(plays) {
    const all = drill?.items ?? plays;
    if (drill) {
      const head = section(drill.name);
      head.append(tiles([['Слушал', time(drill.ms)], ['Прослушивания', drill.count],
        ['Дослушано', percent(drill.ends, all.length)], ['Пропуски', drill.skips],
        ['Впервые за период', shortDate(all[0].at)], ['Последний раз', shortDate(all.at(-1).at)]]));
      head.append(button('Вся история', () => { drill = null; render(); }));
      report.append(head);
    }
    const controls = node('div', 'stats-controls');
    const find = node('input', 'text-field');
    find.type = 'search';
    find.placeholder = 'Трек, артист или альбом';
    find.value = historyQuery;
    find.setAttribute('aria-label', 'Поиск по истории');
    const mode = node('select');
    mode.setAttribute('aria-label', 'Фильтр истории');
    selectOptions(mode, { all: 'Все записи', ends: 'Дослушано', skips: 'Пропущено', back: 'Возвращался', likes: 'Лайкнул', added: 'Добавил в плейлист' }, historyMode);
    controls.append(find, mode);
    const list = node('div', 'stats-log');
    const results = node('p', 'stats-note');
    const more = button('Ещё', append);
    report.append(controls, results, list);
    let shown;
    let matches;
    let tracks;
    function append() {
      more.remove();
      for (const p of matches.slice(shown, shown + 45)) {
        const index = shown++;
        const row = node('details', 'log-row');
        const head = node('summary');
        const title = node('span', 'log-title');
        title.append(node('span', '', p.track.title), node('small', '', p.track.artists + ' · ' + (p.track.providerName || p.track.provider)));
        head.append(node('span', '', shortDate(p.at) + ' · ' + clock(p.at)), title,
          node('span', '', time(p.ms)), node('span', '', percent(ratio(p), 1)));
        const detail = node('div', 'log-info');
        const parts = [origins[p.origin], modes[p.mode], p.track.album, p.track.genre, p.track.year, p.track.format || p.quality,
          p.preview ? 'Отрывок' : null, p.exit != null ? 'Остановка на ' + percent(p.exit, 1) : null,
          p.skipped ? 'Пропуск' : completed(p) ? 'Дослушано' : null,
          p.pauses ? 'Пауз ' + p.pauses : null, p.back ? 'Назад ' + p.back : null,
          p.forward ? 'Вперёд ' + p.forward : null, p.track.why, p.liked ? 'Лайк' : '', p.added ? 'В плейлисте' : ''];
        detail.append(node('p', 'stats-note', parts.filter(Boolean).join(' · ')),
          button('Слушать', () => quadPlayer.play(tracks, index, 'stats')),
          button('Следующим', () => quadPlayer.addNext(p.track)),
          button('Волна по треку', () => quadWave.startFrom(p.track)));
        row.append(head, detail);
        list.append(row);
      }
      if (shown < matches.length) list.append(more);
    }
    function update() {
      historyQuery = find.value;
      historyMode = mode.value;
      const q = find.value.trim().toLowerCase();
      matches = all.filter((p) => {
        if (q && ![p.track.title, p.track.artists, p.track.album].join(' ').toLowerCase().includes(q)) return false;
        return { all: true, ends: completed(p), skips: p.skipped, back: p.back > 0, likes: p.liked, added: p.added }[mode.value];
      }).reverse();
      tracks = matches.map((p) => p.track);
      results.textContent = matches.length ? 'Записей · ' + matches.length + '   /   ' + time(sum(matches, 'ms')) : 'Ничего не нашлось';
      shown = 0;
      list.replaceChildren();
      append();
    }
    find.oninput = update;
    mode.onchange = update;
    update();
  }

  function render() {
    report.replaceChildren();
    for (const tab of $('stats-tabs').children) {
      tab.classList.toggle('is-active', page === tab.dataset.tab);
      tab.setAttribute('aria-pressed', String(page === tab.dataset.tab));
    }
    if (!data) return;
    const matches = (item) => (!source.value || (item.track?.provider ?? item.key?.split(':')[0]) === source.value)
      && (!origin.value || origin.value === item.origin);
    const plays = data.plays.filter(matches);
    if (!quadListening.enabled()) report.append(node('p', 'stats-note', 'Запись истории отключена в настройках.'));
    if (!plays.length) {
      const empty = section('Здесь пока тихо', data.plays.length ? 'Попробуй другой фильтр.' : 'За этот период пока нет прослушиваний. Статистика появится после включения музыки.');
      empty.append(button('В медиатеку', () => document.querySelector('[data-view="library"].nav-item').click()));
      report.append(empty);
      return;
    }
    if (page === 'summary') summary(plays, data.previous.filter(matches));
    if (page === 'tops') topPage(plays);
    if (page === 'patterns') patterns(plays, data.actions.filter(matches));
    if (page === 'history') history(plays);
  }

  async function load() {
    const id = ++request;
    const range = dates(cursor);
    const [start, end, label] = range;
    $('stats-range').textContent = label;
    $('period-prev').disabled = period.value === 'all';
    $('period-next').disabled = cursor >= 0;
    const prior = dates(cursor - 1);
    // В текущем месяце сравниваем столько же прошедших дней, сколько сегодня.
    const until = cursor === 0 ? Math.min(prior[1], prior[0] + Date.now() - start) : prior[1];
    try {
      const [current, previous] = await Promise.all([quadListening.history(start, end),
        start > 0 && until > prior[0] ? quadListening.history(prior[0], until) : { plays: [] }]);
      if (id !== request) return;
      data = { ...current, range, previous: previous.plays };
      drill = null;
      render();
    } catch {
      if (id === request) report.textContent = 'Не удалось прочитать историю. Попробуй обновить.';
    }
  }

  function navigate(tab) {
    page = tab;
    historyQuery = '';
    historyMode = 'all';
    if (tab !== 'history') drill = null;
    if (tab === 'summary') order = 'ms';
    document.querySelector('.scroll').scrollTop = 0;
    render();
  }

  selectOptions(source, { '': 'Все сервисы', ...names }, '');
  selectOptions(origin, { '': 'Все разделы', ...origins }, '');
  $('stats-tabs').onclick = (event) => {
    if (event.target.dataset.tab) navigate(event.target.dataset.tab);
  };
  period.onchange = () => { cursor = 0; load(); };
  source.onchange = origin.onchange = () => { drill = null; render(); };
  $('period-prev').onclick = () => { cursor--; load(); };
  $('period-next').onclick = () => { if (cursor < 0) { cursor++; load(); } };
  $('stats-refresh').onclick = load;
  document.addEventListener('quad:view', ({ detail }) => {
    if (detail === 'stats') load();
    else {
      request++;
      report.replaceChildren();
      data = drill = null;
    }
  });

  const toggle = $('history-toggle');
  const clear = $('history-clear');
  const initial = clear.textContent;
  let confirm = 0;
  function showToggle() {
    toggle.classList.toggle('is-on', quadListening.enabled());
    toggle.setAttribute('aria-checked', String(quadListening.enabled()));
  }
  toggle.onclick = () => {
    quadListening.setEnabled(!quadListening.enabled());
    showToggle();
  };
  showToggle();
  clear.onclick = async () => {
    if (!confirm) {
      clear.textContent = 'Удалить безвозвратно? Нажми ещё раз';
      confirm = setTimeout(() => { confirm = 0; clear.textContent = initial; }, 5000);
      return;
    }
    clearTimeout(confirm);
    confirm = 0;
    clear.textContent = initial;
    try {
      await quadListening.clear();
      quadPlayer.showToast('История и профиль вкуса очищены');
    } catch { quadPlayer.showToast('Не удалось очистить всю историю'); }
  };
})();
