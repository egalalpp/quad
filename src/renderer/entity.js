// Экран артиста или альбома. Открывается из поиска, плеера и страницы трека.
(() => {
  const HEADINGS = { artist: 'Исполнитель', album: 'Альбом', playlist: 'Плейлист' };

  const view = document.getElementById('view-entity');
  const trackList = new TrackList(document.getElementById('entity-page'));

  let history = [];
  let returnTo = 'home';
  let request = 0;

  function element(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function smoothShelf(row) {
    let frame = 0;
    let target = 0;
    let position = 0;
    let last = 0;
    const reduced = matchMedia('(prefers-reduced-motion: reduce)');
    const calm = () => reduced.matches || document.documentElement.classList.contains('is-calm');
    const stop = () => {
      cancelAnimationFrame(frame);
      frame = 0;
    };
    const animate = (now) => {
      frame = 0;
      if (!row.isConnected || !row.clientWidth) return;
      const elapsed = Math.min(64, Math.max(1, now - last));
      last = now;
      position += (target - position) * (1 - Math.exp(-elapsed / 85));
      if (calm() || Math.abs(target - position) < 0.6) {
        row.scrollLeft = target;
        return;
      }
      row.scrollLeft = position;
      frame = requestAnimationFrame(animate);
    };
    row.addEventListener('pointerdown', stop);
    row.addEventListener('focusin', stop);
    row.addEventListener('wheel', (event) => {
      if (event.ctrlKey || event.metaKey) return;
      // Горизонтальные жесты тачпада уже имеют системную инерцию.
      if (Math.abs(event.deltaX) > Math.abs(event.deltaY)) {
        stop();
        return;
      }
      const max = row.scrollWidth - row.clientWidth;
      const unit = event.deltaMode === 1 ? 36 : event.deltaMode === 2 ? row.clientWidth : 1;
      const delta = event.deltaY * unit;
      if (!delta || max <= 0) return;
      if (!frame) position = target = row.scrollLeft;
      const next = Math.max(0, Math.min(max, target + delta));
      if (Math.abs(next - target) < 0.01) return;
      event.preventDefault();
      target = next;
      if (calm()) {
        stop();
        row.scrollLeft = target;
      } else if (!frame) {
        last = performance.now();
        frame = requestAnimationFrame(animate);
      }
    }, { passive: false });
  }

  function shelf(title, items) {
    const section = element('section', 'shelf-section');
    const row = element('div', 'shelf');
    row.append(...items.map((item, index) => {
      const card = element('button', `shelf-item is-${item.kind}`);
      card.style.setProperty('--row', Math.min(index, 8));

      const cover = element('span', 'shelf-cover');
      const image = element('img');
      image.alt = '';
      if (item.cover) image.src = item.cover;
      cover.append(image);

      card.append(
        cover,
        element('span', 'shelf-title', item.title),
        element('span', 'shelf-subtitle', item.subtitle),
      );
      card.addEventListener('click', () => open(item));
      return card;
    }));

    smoothShelf(row);

    section.append(element('h2', 'section-title', title), row);
    return section;
  }

  async function show(entity) {
    request += 1;
    const current = request;
    showView('entity', HEADINGS[entity.kind]);
    trackList.top.replaceChildren();

    let details = entity;
    if (entity.kind === 'artist') {
      try {
        details = await music.artist(entity.provider, entity.id);
      } catch {
        // Без подробностей экран всё равно работает: треки загрузятся и так.
      }
      if (current !== request) return;
    }

    trackList.open(details);

    const shelves = [];
    if (details.albums?.length > 0) shelves.push(shelf('Альбомы', details.albums));
    if (details.similar?.length > 0) shelves.push(shelf('Похожие', details.similar));
    trackList.top.replaceChildren(...shelves);
  }

  function open(entity) {
    document.dispatchEvent(new CustomEvent('quad:close-page'));
    if (!view.classList.contains('is-active')) {
      history = [];
      returnTo = document.querySelector('.nav-item.is-active').dataset.view;
    }
    history.push(entity);
    show(entity);
  }

  function back() {
    history.pop();
    const previous = history.at(-1);
    if (previous) show(previous);
    else showView(returnTo);
  }

  const backButton = element('button', 'hero-back', 'Назад');
  backButton.addEventListener('click', back);
  trackList.extras.append(backButton);

  window.quadEntity = { open, shelf };
})();
