// Мини-плеер в панели задач: показывает играющий трек, передаёт нажатия, перемотку, громкость и плавную ширину.
(() => {
  const SEEK_INTERVAL_MS = 40;
  const MIN_WIDTH = 38;
  const MAX_WIDTH = 430;
  const DEFAULT_WIDTH = 372;
  const STOPS = [38, 196, 292, 372];
  const MAGNET_RADIUS = 22;
  const SNAP_MS = 220;

  const box = document.getElementById('mini');
  const bg = document.getElementById('bg');
  const coverBox = document.getElementById('cover-box');
  const cover = document.getElementById('cover');
  const title = document.getElementById('title');
  const artist = document.getElementById('artist');
  const progressArea = document.getElementById('progress-area');
  const progress = document.getElementById('progress');
  const volBox = document.getElementById('vol');
  const volButton = document.getElementById('vol-btn');
  const volRange = document.getElementById('vol-range');
  const resizeHandle = document.getElementById('resize-handle');
  const snapDots = [...document.querySelectorAll('.snap-dot')];

  let shownCover = null;
  let seeking = false;
  let lastSeekAt = 0;
  let draggingVolume = false;
  let lastAudible = 70;

  // Плавное перетаскивание ширины внутри прозрачного окна: 0 лагов ОС-окна и реальное примагничивание.
  let resizing = false;
  let animatingSnap = false;
  let grabOffset = 0;
  let rawWidth = DEFAULT_WIDTH;
  let targetWidth = DEFAULT_WIDTH;
  let visualWidth = DEFAULT_WIDTH;
  let dragFrame = 0;
  let commitTimer = 0;

  const clampWidth = (w) => Math.max(MIN_WIDTH, Math.min(MAX_WIDTH, w));

  function applyTier(width) {
    box.classList.toggle('has-volume', width >= 326);
    box.classList.toggle('has-buttons', width >= 230);
    box.classList.toggle('is-icon', width < 110);
  }

  function highlightStop(activeStop) {
    snapDots.forEach((dot) => {
      dot.classList.toggle('is-near', Number(dot.dataset.stop) === activeStop);
    });
  }

  // Магнитное притяжение во время движения: рядом с точкой плашка мягко залипает и держится на ней.
  function applyMagnet(width) {
    for (const stop of STOPS) {
      const diff = width - stop;
      if (Math.abs(diff) <= MAGNET_RADIUS) {
        return { width: stop + diff * 0.16, stop };
      }
    }
    return { width, stop: null };
  }

  // После отпускания выбираем аккуратную ступень (либо широкую пользовательскую > 392 px).
  function pickFinalWidth(width) {
    if (width < 115) return 38;
    if (width < 244) return 196;
    if (width < 332) return 292;
    if (width <= 392) return 372;
    return Math.round(clampWidth(width));
  }

  function tickDrag() {
    if (!resizing) {
      dragFrame = 0;
      return;
    }
    visualWidth += (targetWidth - visualWidth) * 0.34;
    if (Math.abs(targetWidth - visualWidth) < 0.25) visualWidth = targetWidth;
    box.style.width = `${visualWidth.toFixed(1)}px`;
    applyTier(visualWidth);
    dragFrame = requestAnimationFrame(tickDrag);
  }

  function finishWithSnap(finalWidth) {
    animatingSnap = true;
    document.body.classList.remove('is-resizing');
    highlightStop(null);

    box.classList.add('is-snapping');
    box.style.width = `${finalWidth}px`;
    applyTier(finalWidth);

    clearTimeout(commitTimer);
    commitTimer = setTimeout(() => {
      box.classList.remove('is-snapping');
      window.mini.resize('commit', finalWidth);
      requestAnimationFrame(() => {
        if (!resizing) {
          box.style.removeProperty('width');
          animatingSnap = false;
        }
      });
    }, SNAP_MS);
  }

  resizeHandle.addEventListener('pointerdown', (event) => {
    if (event.button !== 0) return;
    event.stopPropagation();
    clearTimeout(commitTimer);
    cancelAnimationFrame(dragFrame);
    animatingSnap = false;
    box.classList.remove('is-snapping');

    const startWidth = box.getBoundingClientRect().width;
    visualWidth = startWidth;
    rawWidth = startWidth;
    targetWidth = startWidth;
    grabOffset = startWidth - event.clientX;
    resizing = true;

    // Фиксируем текущую ширину плашки ДО расширения прозрачного окна, чтобы ничего не прыгнуло.
    box.style.width = `${startWidth}px`;
    document.body.classList.add('is-resizing');
    resizeHandle.setPointerCapture(event.pointerId);
    window.mini.resize('expand');
    highlightStop(applyMagnet(startWidth).stop);
    dragFrame = requestAnimationFrame(tickDrag);
  });

  resizeHandle.addEventListener('pointermove', (event) => {
    if (!resizing) return;
    rawWidth = clampWidth(event.clientX + grabOffset);
    const { width, stop } = applyMagnet(rawWidth);
    targetWidth = clampWidth(width);
    highlightStop(stop);
  });

  const endResize = () => {
    if (!resizing) return;
    resizing = false;
    cancelAnimationFrame(dragFrame);
    dragFrame = 0;
    finishWithSnap(pickFinalWidth(rawWidth));
  };
  resizeHandle.addEventListener('pointerup', endResize);
  resizeHandle.addEventListener('pointercancel', endResize);

  resizeHandle.addEventListener('dblclick', (event) => {
    event.stopPropagation();
    clearTimeout(commitTimer);
    cancelAnimationFrame(dragFrame);
    resizing = false;

    const current = box.getBoundingClientRect().width;
    const next = current < 110 ? DEFAULT_WIDTH : MIN_WIDTH;
    box.classList.remove('is-snapping');
    box.style.width = `${current}px`;
    window.mini.resize('expand');
    box.getBoundingClientRect();
    finishWithSnap(next);
  });

  window.addEventListener('resize', () => {
    if (!resizing && !animatingSnap) applyTier(window.innerWidth);
  });
  applyTier(window.innerWidth);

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

  volRange.addEventListener('pointerdown', () => {
    draggingVolume = true;
  });
  const endVolume = () => {
    draggingVolume = false;
  };
  volRange.addEventListener('pointerup', endVolume);
  volRange.addEventListener('pointercancel', endVolume);
  volRange.addEventListener('input', () => sendVolume(Number(volRange.value)));

  volButton.addEventListener('click', () => {
    const current = Number(volRange.value);
    sendVolume(current > 0 ? 0 : lastAudible);
  });

  volBox.addEventListener('wheel', (event) => {
    event.preventDefault();
    const step = event.deltaY < 0 ? 5 : -5;
    sendVolume(Number(volRange.value) + step);
  }, { passive: false });

  /* Перемотка */

  function ratioFrom(event) {
    const rect = progressArea.getBoundingClientRect();
    return Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width));
  }

  function applySeek(event, force) {
    const ratio = ratioFrom(event);
    progress.style.width = `${ratio * 100}%`;
    const now = performance.now();
    if (force || now - lastSeekAt >= SEEK_INTERVAL_MS) {
      lastSeekAt = now;
      window.mini.seek(ratio);
    }
  }

  progressArea.addEventListener('pointerdown', (event) => {
    if (event.button !== 0 || box.classList.contains('empty') || box.classList.contains('is-icon')) return;
    seeking = true;
    progressArea.classList.add('is-seeking');
    progressArea.setPointerCapture(event.pointerId);
    applySeek(event, true);
  });

  progressArea.addEventListener('pointermove', (event) => {
    if (!seeking) return;
    applySeek(event, false);
  });

  const endSeek = (event) => {
    if (!seeking) return;
    applySeek(event, true);
    seeking = false;
    progressArea.classList.remove('is-seeking');
  };
  progressArea.addEventListener('pointerup', endSeek);
  progressArea.addEventListener('pointercancel', endSeek);

  window.mini.onState((state) => {
    const track = state?.track;
    box.classList.toggle('empty', !track);
    box.classList.toggle('playing', Boolean(state?.playing));
    title.textContent = track?.title ?? 'Ничего не играет';
    artist.textContent = track?.artists ?? 'Quad';
    if (!seeking) {
      progress.style.width = `${Math.max(0, Math.min(1, state?.progress ?? 0)) * 100}%`;
    }
    if (!draggingVolume && Number.isFinite(state?.volume)) {
      showVolume(state.volume);
    }

    const url = track?.cover ?? null;
    if (url === shownCover) return;
    shownCover = url;
    if (url) {
      cover.src = url;
      bg.style.backgroundImage = `url("${url.replace(/"/g, '%22')}")`;
    } else {
      cover.removeAttribute('src');
      bg.style.backgroundImage = 'none';
    }
  });

  document.querySelectorAll('[data-command]').forEach((button) => {
    button.addEventListener('click', () => window.mini.command(button.dataset.command));
  });
  coverBox.addEventListener('click', () => window.mini.command('show'));
  document.getElementById('text').addEventListener('click', () => window.mini.command('show'));
  box.addEventListener('mouseenter', () => {
    if (!resizing && !animatingSnap) window.mini.hover(true);
  });
})();
