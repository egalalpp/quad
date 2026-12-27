(() => {
  const playerButtons = document.querySelectorAll('[data-like]');

  let liked = new Set();

  const keyOf = (track) => `${track.provider}:${track.id}`;

  function render() {
    const current = quadPlayer.currentTrack();
    playerButtons.forEach((button) => {
      button.hidden = !current || current.canLike === false;
      if (!current) return;
      const isLiked = liked.has(keyOf(current));
      button.classList.toggle('is-liked', isLiked);
      button.setAttribute('aria-pressed', String(isLiked));
      button.setAttribute('aria-label', isLiked ? 'Убрать из «Мне нравится»' : 'Добавить в «Мне нравится»');
    });

    document.querySelectorAll('.track-row').forEach((row) => {
      row.querySelector('.row-like').classList.toggle('is-liked', liked.has(row.dataset.key));
    });
    document.dispatchEvent(new CustomEvent('quad:likes-changed'));
  }

  async function toggle(track) {
    if (track.canLike === false) return;
    const key = keyOf(track);
    const next = !liked.has(key);
    if (next) liked.add(key);
    else liked.delete(key);
    render();

    try {
      await music.setLiked(track.provider, track.id, next);
      quadListening.action(next ? 'like' : 'unlike', track);
      if (!next && quadListening.enabled()) music.waveEvent(track, 'unlike');
      if (next) {
        if (quadListening.enabled()) music.waveEvent(track, 'like');
        document.dispatchEvent(new CustomEvent('quad:liked', { detail: track }));
      }
      document.dispatchEvent(new CustomEvent('quad:library-changed'));
    } catch (error) {
      if (next) liked.delete(key);
      else liked.add(key);
      render();
      // Причина видна сразу: иначе сердечко просто молча гаснет.
      const reason = String(error?.message ?? '').replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
      quadPlayer.showToast(reason || 'Не удалось поставить лайк');
    }
  }

  async function load() {
    try {
      liked = new Set(await music.likedKeys());
    } catch {
      liked = new Set();
    }
    render();
  }

  quadPlayer.isLiked = (track) => liked.has(keyOf(track));
  quadPlayer.toggleLike = () => {
    const track = quadPlayer.currentTrack();
    if (track) toggle(track);
  };

  playerButtons.forEach((button) => {
    button.addEventListener('click', () => {
      const track = quadPlayer.currentTrack();
      if (track) toggle(track);
    });
  });

  document.addEventListener('click', (event) => {
    const button = event.target.closest('.row-like');
    if (button) toggle(button.closest('.track-row').quadTrack);
  });

  document.addEventListener('quad:track', render);
  document.addEventListener('quad:accounts', load);
})();
