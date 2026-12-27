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
  const normalize = (label) => String(label ?? '').normalize('NFKC').toLowerCase().replace(/ё/g, 'е').replace(/\s+/g, ' ').trim();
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
    return minutes < 60 ? minutes + ' мин' : Math.floor(minutes / 60) + ' ч' + (minutes % 60 ? ' ' + (minutes % 60) + ' мин' : '');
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
    const head = node('div', 'stats-heading');
    head.append(node('h2', '', title));
    if (note) head.append(node('span', 'stats-caption', note));
    el.append(head);
    return el;
  }

  function tiles(items, compact = false) {
    const el = node('div', compact ? 'stats-tiles is-compact' : 'stats-tiles');
    for (const [label, value, note] of items) {
      const tile = node('div', 'stats-tile');
      tile.append(node('span', '', label), node('strong', '', value));
      if (note) tile.dataset.tip = note;
      el.append(tile);
    }
    return el;
  }

  function fold(title, ...children) {
    const el = node('details', 'stats-fold');
    const head = node('summary');
    head.append(node('span', '', title), quadChoice.icon('down'));
    el.append(head, ...children);
    return el;
  }

  function imageInto(thumb, url) {
    if (!url) return;
    const image = node('img');
    image.alt = '';
    image.decoding = 'async';
    image.loading = 'lazy';
    image.onerror = () => image.remove();
    image.onload = () => thumb.classList.add('is-loaded');
    image.src = url;
    thumb.append(image);
  }

  function thumbnail(url, artist) {
    const thumb = node('span', artist ? 'stat-art is-artist' : 'stat-art');
    thumb.setAttribute('aria-hidden', 'true');
    if (artist) thumb.append(node('span', '', Array.from(artist.trim())[0]?.toUpperCase() || '•'));
    else thumb.append(quadChoice.icon('note'));
    imageInto(thumb, url);
    return thumb;
  }

  function trackInfo(title, subtitle) {
    const text = node('span', 'track-text');
    text.append(node('span', 'track-title', title));
    if (subtitle) text.append(node('span', 'track-artist', subtitle));
    return text;
  }

  function serviceMark(id) {
    const el = node('span', 'stat-service');
    el.setAttribute('aria-hidden', 'true');
    el.append(quadChoice.logo(id));
    return el;
  }

  // Старые записи истории хранят только ID исполнителя. Забираем портреты
  // видимой десятки одним пакетом, не запрашивая дискографию и похожих артистов.
  const portraits = new Map();
  const waiting = new Map();
  const queued = new Map();
  function portrait(group) {
    const key = normalize(group.name);
    let lookup;
    for (const { track } of group.items) {
      const artist = track.artistList?.find((a) => normalize(a.name) === key);
      if (!artist) continue;
      if (artist.cover) return thumbnail(artist.cover, group.name);
      if (!lookup && artist.id && ['yandex', 'soundcloud', 'youtube'].includes(track.provider)) {
        lookup = { provider: track.provider, id: String(artist.id) };
      }
    }
    if (!lookup) return thumbnail(null, group.name);
    const { provider, id } = lookup;
    const cacheKey = provider + ':' + id;
    const thumb = thumbnail(portraits.get(cacheKey), group.name);
    if (portraits.has(cacheKey)) return thumb;
    if (waiting.has(cacheKey)) {
      waiting.get(cacheKey).push(thumb);
      return thumb;
    }
    waiting.set(cacheKey, [thumb]);
    if (!queued.has(provider)) {
      queued.set(provider, []);
      queueMicrotask(async () => {
        const ids = queued.get(provider);
        queued.delete(provider);
        let covers;
        try { covers = await music.artistCovers(provider, ids); } catch { /* Нет сети */ }
        for (const artistId of ids) {
          const k = provider + ':' + artistId;
          const url = covers?.[artistId];
          if (url) {
            portraits.set(k, url);
            for (const item of waiting.get(k) || []) if (item.isConnected) imageInto(item, url);
          }
          waiting.delete(k);
        }
      });
    }
    queued.get(provider).push(id);
    return thumb;
  }

  function groupInfo(name, group) {
    const track = group.items[0].track;
    const info = node('span', 'stat-info');
    if (name === 'Треки' || name === 'Альбомы') {
      const cover = group.items.find((p) => p.track.cover || p.track.coverMedium)?.track;
      const isAlbum = name === 'Альбомы';
      info.append(thumbnail(cover?.cover || cover?.coverMedium),
        trackInfo(isAlbum ? track.album : track.title, isAlbum ? track.albumArtists || track.artists : track.artists));
    } else {
      if (name === 'Артисты') info.append(portrait(group));
      if (name === 'Сервисы') info.append(serviceMark(track.provider));
      info.append(trackInfo(group.name));
    }
    return info;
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
  let patternChart = 'hours';
  let patternGroup = 'Запуск';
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
    'Артисты': (t) => t.artistList?.length ? t.artistList.map((a) => a.name) : [t.artists],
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
  function ranks(plays, name, metric = 'ms') {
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
    return [...groups.values()].sort((a, b) => b[metric] - a[metric] || b.ms - a.ms);
  }
  const sortNames = {
    ms: 'По времени', count: 'По прослушиваниям', ends: 'По дослушиваниям',
    skips: 'По пропускам', back: 'По возвратам',
  };
  const namesOf = (items) => Object.fromEntries(items.map((s) => [s, s]));
  function ranking(plays, name, compact = false, metric = 'ms', rows = ranks(plays, name, metric)) {
    const el = node('section', 'stats-section stat-ranking');
    el.setAttribute('aria-label', name);
    if (compact) {
      const head = button(name, () => {
        category = name;
        order = 'ms';
        navigate('tops');
      }, 'stats-more-link');
      head.append(quadChoice.icon('right'));
      head.setAttribute('aria-label', 'Открыть топ · ' + name);
      el.append(head);
    }
    if (!rows.length) {
      el.append(node('p', 'stats-note', 'Нет данных'));
      return el;
    }
    const max = rows[0][metric] || 1;
    let shown = 0;
    const more = button('Ещё 10', append, 'stats-more');
    function append() {
      more.remove();
      for (const group of rows.slice(shown, shown + (compact ? 5 : 10))) {
        const row = button(null, () => {
          drill = { ...group, category: name };
          navigate('history');
        }, 'stat-rank');
        const value = metric === 'ms' ? time(group.ms) : String(group[metric]);
        row.style.setProperty('--weight', Math.round(group[metric] / max * 100) + '%');
        row.append(node('span', 'stat-index', ++shown), groupInfo(name, group), node('span', 'stat-number', value));
        row.setAttribute('aria-label', shown + '. ' + group.name + ' · ' + value + '. Открыть историю');
        el.append(row);
      }
      if (!compact && shown < rows.length) {
        more.textContent = 'Ещё ' + Math.min(10, rows.length - shown);
        el.append(more);
      }
    }
    append();
    return el;
  }

  function topPage(plays) {
    const controls = node('div', 'stats-controls');
    const type = quadChoice.make('Группировка', namesOf(Object.keys(categories)), category);
    const sort = quadChoice.make('Сортировка', sortNames, order, { glyph: 'sort' });
    const list = node('div', 'stats-top');
    const update = () => {
      category = type.value;
      order = sort.value;
      list.replaceChildren(ranking(plays, category, false, order));
    };
    type.onchange = sort.onchange = update;
    controls.append(type, sort);
    report.append(controls, list);
    update();
  }
  function bars(title, labels, values, show = true) {
    const peak = Math.max(0, ...values);
    const top = values.indexOf(peak);
    const peakLabel = peak ? labels[top] + ' · ' + time(peak) : '';
    const box = show ? section(title, peakLabel) : node('div', 'stats-series');
    const plot = node('div', 'stat-chart');
    plot.setAttribute('role', 'img');
    plot.setAttribute('aria-label', title + (peak ? '. Больше всего ' + peakLabel : ''));
    labels.forEach((text, i) => {
      const bar = node('span', !values[i] ? 'is-empty' : i === top ? 'is-peak' : '');
      bar.style.setProperty('--size', (peak ? 100 * values[i] / peak : 0) + '%');
      bar.dataset.tip = text + ' · ' + time(values[i]);
      plot.append(bar);
    });
    const base = node('div', 'chart-base');
    const short = labels.length === 7;
    if (short) {
      for (const label of labels) base.append(node('span', '', label));
      base.classList.add('is-week');
    } else {
      base.append(node('span', '', labels[0]));
      if (labels.length > 4) base.append(node('span', '', labels[Math.floor(labels.length / 2)]));
      if (labels.length > 1) base.append(node('span', '', labels.at(-1)));
    }
    box.append(plot, base);
    return box;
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
    const main = tiles([
      ['Время', time(total)],
      ['Прослушивания', listened.length, 'От 30 секунд или половины короткого трека'],
      ['Артисты', artists.length, artists[0]?.name],
      ['Дни с музыкой', days.size, time(total / days.size) + ' в день'],
    ]);
    if (change !== null) {
      const delta = node('small', 'stat-delta', (change > 0 ? '+' : '') + change + '%');
      delta.dataset.tip = 'К прошлому периоду';
      main.firstChild.firstChild.append(delta);
    }
    const grid = node('div', 'stats-pair');
    grid.append(ranking(plays, 'Треки', true), ranking(plays, 'Артисты', true, 'ms', artists),
      ranking(plays, 'Сервисы', true), ranking(plays, 'Жанры', true));
    report.append(main, timeline(plays), grid);
    const details = [
      ['Разные треки', unique.size],
      ['Повторы', Math.max(0, listened.length - unique.size)],
      ['Дослушано', percent(plays.filter(completed).length, plays.length), 'Не менее 80% трека'],
    ];
    if (previous.length) {
      const before = new Set(previous.filter(heard).map((p) => keyOf(p.track)));
      const oldArtists = new Set(ranks(previous.filter(heard), 'Артисты').map((r) => normalize(r.name)));
      const returning = listened.filter((p) => before.has(keyOf(p.track)));
      const firstArtists = ranks(listened, 'Артисты').filter((r) => !oldArtists.has(normalize(r.name)));
      details.push(
        ['Новые треки', [...unique].filter((key) => !before.has(key)).length, 'Не звучали в прошлом периоде'],
        ['Новые артисты', firstArtists.length, firstArtists[0]?.name],
        ['Знакомые треки', percent(sum(returning, 'ms'), sum(listened, 'ms')), 'Доля времени прослушивания'],
      );
    }
    report.append(fold('Подробнее о прослушиваниях', tiles(details, true)));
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
      const distribution = Object.keys(p.hours ?? {}).length ? p.hours : { [new Date(p.at).getHours()]: p.ms };
      for (const [hour, value] of Object.entries(distribution)) {
        if (!(hour in hours)) continue;
        matrix[row][hour] += value;
        hours[hour] += value;
      }
      p.bins?.forEach((value, i) => { segments[i] += value; });
      if (!sessions || p.at - last > 30 * 60000) {
        sessions++;
        active = 0;
      }
      active += p.ms;
      longest = Math.max(longest, active);
      last = p.until ?? p.at + p.ms;
    }
    const count = (type) => actions.filter((a) => a.type === type).length;
    const wave = plays.filter((p) => p.origin === 'wave');
    const heat = section('Активность', 'По местному времени');
    const table = node('div', 'stat-heat');
    const max = Math.max(...matrix.flat(), 1);
    table.append(node('span'));
    hours.forEach((_value, h) => {
      const hour = node('span', 'heat-hour', h % 4 === 0 ? hourName(h) : '');
      table.append(hour);
    });
    matrix.forEach((row, i) => {
      table.append(node('span', '', weekdays[i]));
      row.forEach((value, h) => {
        const cell = node('i');
        cell.style.setProperty('--intensity', String(0.055 + 0.9 * (value / max) ** 0.65));
        cell.dataset.tip = weekdays[i] + ' · ' + hourName(h) + ' · ' + time(value);
        cell.setAttribute('aria-label', cell.dataset.tip);
        table.append(cell);
      });
    });
    heat.append(table);
    const total = sum(plays, 'ms');
    const peak = Math.max(...hours);
    report.append(tiles([
      ['Серия', record + ' ' + quadPlayer.plural(record, 'день', 'дня', 'дней'), 'Максимум дней подряд'],
      ['Сеансы', sessions, 'Перерыв от 30 минут начинает новый сеанс'],
      ['За сеанс', time(total / sessions), 'Среднее время без пауз'],
      ['Любимый час', peak ? hourName(hours.indexOf(peak)) : '—', time(peak)],
    ]), heat);

    const groups = {
      hours: ['По часам', hours.map((_value, h) => hourName(h)), hours],
      week: ['Дни недели', weekdays, matrix.map((row) => row.reduce((a, b) => a + b, 0))],
      parts: ['Участки треков', segments.map((_v, i) => (10 * i) + '–' + (10 * i + 10) + '%'), segments],
    };
    const chart = node('section', 'stats-section');
    const head = node('div', 'stats-heading');
    const choose = quadChoice.make('График', Object.fromEntries(Object.entries(groups).map(([id, [label]]) => [id, label])), patternChart);
    const high = node('span', 'stats-caption');
    const content = node('div');
    head.append(choose, high);
    chart.append(head, content);
    choose.onchange = () => {
      patternChart = choose.value;
      const [title, labels, values] = groups[patternChart];
      const best = Math.max(...values);
      high.textContent = best ? labels[values.indexOf(best)] + ' · ' + time(best) : '';
      content.replaceChildren(bars(title, labels, values, false));
    };
    choose.onchange();
    report.append(chart);

    const skipped = plays.filter((p) => p.skipped);
    const early = skipped.filter((p) => p.ms < 10000);
    const partial = plays.reduce((result, p) => result + Math.max(0, p.ms - (p.covered ?? p.ms)), 0);
    const counts = [
      ['Долгий сеанс', time(longest), 'Самый долгий сеанс без пауз'],
      ['До пропуска', skipped.length ? time(sum(skipped, 'ms') / skipped.length) : '—', 'В среднем'],
      ['Сразу пропущено', early.length, 'До 10 секунд'],
      ['Повтор фрагментов', time(partial)],
      ['Из избранного', time(sum(plays.filter((p) => p.wasLiked), 'ms'))],
      ['С диска', time(sum(plays.filter((p) => p.local), 'ms'))],
      ['Отрывки', time(sum(plays.filter((p) => p.preview), 'ms'))],
      ['Моя волна', percent(sum(wave, 'ms'), total), time(sum(wave, 'ms'))],
      ['Дослушано в волне', percent(wave.filter(completed).length, wave.length)],
    ];
    if (sum(plays, 'voiceMs') && $('karaoke-toggle').getAttribute('aria-checked') === 'true') {
      counts.push(['Quad Voice (beta)', time(sum(plays, 'voiceMs'))]);
    }
    const signals = tiles([
      ['Пропуски', sum(plays, 'skipped'), percent(sum(plays, 'skipped'), plays.length) + ' включений'],
      ['Паузы', sum(plays, 'pauses')], ['Вперёд', sum(plays, 'forward')],
      ['Назад', sum(plays, 'back')], ['Лайки', count('like')], ['Снятые лайки', count('unlike')],
      ['Скрыто', count('dislike')], ['В плейлист', count('add')], ['В очередь', count('next')],
    ], true);
    const breakdown = node('div', 'stats-breakdown');
    const group = quadChoice.make('Группировка', { 'Запуск': 'Откуда включали', 'Десятилетия': 'Десятилетия', 'Версии': 'Версии треков' }, patternGroup);
    const list = node('div');
    group.onchange = () => {
      patternGroup = group.value;
      list.replaceChildren(ranking(plays, patternGroup));
    };
    group.onchange();
    breakdown.append(group, list);
    report.append(fold('Прослушивания', tiles(counts, true)), fold('Действия', signals), fold('Разбивка по трекам', breakdown));
  }

  function historyItem(item, index, tracks) {
    const { track } = item;
    const row = node('details', 'log-row');
    const head = node('summary');
    const cover = thumbnail(track.cover || track.coverMedium);
    const service = serviceMark(track.provider);
    service.dataset.tip = track.providerName || names[track.provider] || track.provider;
    const date = node('span', 'log-date');
    date.append(node('span', '', shortDate(item.at)), node('span', '', clock(item.at)));
    const played = node('span', 'log-duration', time(item.ms));
    played.style.setProperty('--weight', percent(ratio(item), 1));
    played.dataset.tip = 'Прослушано ' + percent(ratio(item), 1);
    const arrow = quadChoice.icon('down');
    head.append(cover, trackInfo(track.title, track.artists), service, date, played, arrow);
    const detail = node('div', 'log-info');
    const info = node('dl', 'log-data');
    const field = (label, text) => {
      if (text == null || text === '') return;
      const pair = node('div');
      pair.append(node('dt', '', label), node('dd', '', text));
      info.append(pair);
    };
    field('Источник', [origins[item.origin], modes[item.mode]].filter(Boolean).join(' · '));
    field('Альбом', [track.album, track.year].filter(Boolean).join(' · '));
    field('Запись', [track.genre, track.format || item.quality, item.preview ? 'Отрывок' : null].filter(Boolean).join(' · '));
    field('Прослушано', [percent(ratio(item), 1), item.skipped ? 'Пропуск' : completed(item) ? 'До конца' : '',
      item.exit != null ? 'Остановка на ' + percent(item.exit, 1) : ''].filter(Boolean).join(' · '));
    field('Действия', [item.pauses && 'Пауз ' + item.pauses, item.back && 'Назад ' + item.back,
      item.forward && 'Вперёд ' + item.forward, item.liked && 'Лайк', item.added && 'В плейлисте'].filter(Boolean).join(' · '));
    field('Подбор', track.why);
    const commands = node('div', 'log-buttons');
    commands.append(
      button('Слушать', () => quadPlayer.play(tracks, index, 'stats')),
      button('Следующим', () => quadPlayer.addNext(track)),
      button('Волна по треку', () => quadWave.startFrom(track)),
    );
    detail.append(info, commands);
    row.append(head, detail);
    return row;
  }

  function history(plays) {
    const all = drill?.items ?? plays;
    if (drill) {
      const header = node('section', 'stats-drill');
      const back = button('Вся история', () => { drill = null; navigate('history'); }, 'stats-more-link');
      back.prepend(quadChoice.icon('back'));
      header.append(back, groupInfo(drill.category, drill), tiles([
        ['Время', time(drill.ms)], ['Прослушивания', drill.count],
        ['Дослушано', percent(drill.ends, all.length)], ['Пропуски', drill.skips],
        ['Первый раз', shortDate(all[0].at)], ['Последний раз', shortDate(all.at(-1).at)],
      ], true));
      report.append(header);
    }
    const controls = node('div', 'stats-controls');
    const search = node('div', 'log-search');
    const find = node('input');
    find.type = 'search';
    find.placeholder = 'Трек, артист или альбом';
    find.value = historyQuery;
    find.setAttribute('aria-label', 'Поиск по истории');
    const clearSearch = button('×', () => { find.value = ''; update(); find.focus(); }, 'stats-icon');
    clearSearch.setAttribute('aria-label', 'Очистить поиск');
    search.append(quadChoice.icon('search'), find, clearSearch);
    const mode = quadChoice.make('Фильтр истории', {
      all: 'Все записи', ends: 'Дослушано', skips: 'Пропущено', back: 'Возвраты', likes: 'Лайки', added: 'В плейлисте',
    }, historyMode);
    controls.append(search, mode);
    const list = node('div', 'stats-log');
    const results = node('p', 'stats-caption log-results');
    const more = button('Ещё 10', append, 'stats-more');
    report.append(controls, results, list);
    let shown;
    let matches;
    let tracks;
    function append() {
      more.remove();
      for (const p of matches.slice(shown, shown + 10)) list.append(historyItem(p, shown++, tracks));
      if (shown < matches.length) {
        more.textContent = 'Ещё ' + Math.min(10, matches.length - shown);
        list.append(more);
      }
    }
    function update() {
      historyQuery = find.value;
      historyMode = mode.value;
      clearSearch.hidden = !historyQuery;
      const q = normalize(historyQuery);
      matches = all.filter((p) => {
        if (q && !normalize([p.track.title, p.track.artists, p.track.album].join(' ')).includes(q)) return false;
        return { all: true, ends: completed(p), skips: p.skipped, back: p.back > 0, likes: p.liked, added: p.added }[historyMode];
      }).reverse();
      tracks = matches.map((p) => p.track);
      results.textContent = matches.length
        ? matches.length + ' ' + quadPlayer.plural(matches.length, 'запись', 'записи', 'записей') + ' · ' + time(sum(matches, 'ms'))
        : 'Ничего не найдено';
      shown = 0;
      list.replaceChildren();
      append();
    }
    find.oninput = update;
    mode.onchange = update;
    update();
  }

  function render() {
    quadChoice.close();
    report.replaceChildren();
    for (const tab of $('stats-tabs').children) {
      tab.classList.toggle('is-active', page === tab.dataset.tab);
      tab.setAttribute('aria-pressed', String(page === tab.dataset.tab));
    }
    if (!data) return;
    const matches = (item) => (!source.value || (item.track?.provider ?? item.key?.split(':')[0]) === source.value)
      && (!origin.value || origin.value === item.origin);
    const plays = data.plays.filter(matches);
    if (!quadListening.enabled()) report.append(node('p', 'stats-note', 'Запись истории отключена'));
    if (!plays.length) {
      const empty = node('div', 'stats-empty');
      empty.append(node('p', '', data.plays.length ? 'Ничего не найдено' : 'Пока нет прослушиваний'));
      if (data.plays.length) {
        empty.append(button('Сбросить фильтры', () => {
          for (const control of [source, origin]) { control.value = ''; control.paintChoice(); }
          render();
        }));
      } else empty.append(button('В медиатеку', () => document.querySelector('[data-view="library"].nav-item').click()));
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

  quadChoice.make('Период', { month: 'Месяц', week: '7 дней', days: '30 дней', year: 'Год', all: 'Всё время' }, 'month', { button: period });
  quadChoice.make('Сервис', { '': 'Все сервисы', ...names }, '', { button: source, services: true });
  quadChoice.make('Раздел', { '': 'Все разделы', ...origins }, '', { button: origin });
  $('stats-tabs').onclick = (event) => {
    if (event.target.dataset.tab) { drill = null; navigate(event.target.dataset.tab); }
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
