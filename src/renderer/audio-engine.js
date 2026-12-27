// Обе дорожки проходят через один эквалайзер и выбранный выход.
// Текст, мини-плеер и визуализаторы подписываются на один стабильный объект.
class QuadAudio extends EventTarget {
  constructor() {
    super();
    this.level = 0.7;
    this.decks = [new Audio(), new Audio()];
    this.active = this.decks[0];
    this.held = null;
    this.video = null;
    this.attempt = 0;
    this.tail = null;
    this.blending = false;
    this.initialSeek = 0;
    for (const deck of this.decks) {
      deck.crossOrigin = 'anonymous';
      deck.preload = 'auto';
      deck.volume = this.level;
      for (const type of ['play', 'playing', 'pause', 'timeupdate', 'loadedmetadata', 'seeking', 'seeked', 'ended', 'waiting', 'error']) {
        deck.addEventListener(type, () => {
          if (deck !== this.active || this.held || this.video) return;
          if (type === 'loadedmetadata' && this.initialSeek) {
            deck.currentTime = this.initialSeek < deck.duration ? this.initialSeek : 0;
            this.initialSeek = 0;
          }
          if (type === 'pause' && deck.paused) this.stopBlend();
          if (type === 'ended' && !deck.ended) return;
          this.emit(type);
        });
      }
    }
    music.onVideoState((state) => this.videoState(state));
  }

  connect(context, destination) {
    this.context = context;
    this.output = destination;
    this.dry = context.createGain();
    this.dry.connect(destination);
    this.gains = new Map(this.decks.map((deck) => {
      const gain = context.createGain();
      context.createMediaElementSource(deck).connect(gain).connect(this.dry);
      return [deck, gain.gain];
    }));
  }

  emit(type) { this.dispatchEvent(new Event(type)); }
  get spare() { return this.decks.find((deck) => deck !== this.active); }
  get paused() { return this.held ? true : this.video ? this.video.paused : this.active.paused; }
  get currentTime() { return this.initialSeek || (this.held ?? this.video ?? this.active).currentTime; }
  get duration() { return (this.held ?? this.video ?? this.active).duration; }
  get volume() { return this.level; }
  set volume(value) {
    this.level = value;
    for (const deck of this.decks) deck.volume = value;
    if (this.video) music.videoCommand('volume', value);
    this.emit('volumechange');
  }

  set currentTime(value) {
    if (!Number.isFinite(value)) return;
    this.stopBlend();
    if (this.held || this.video) {
      this.emit('seeking');
      (this.held ?? this.video).currentTime = value;
      if (this.video) music.videoCommand('seek', value);
      this.emit('seeked');
      this.emit('timeupdate');
    } else {
      this.initialSeek = 0;
      this.active.currentTime = value;
    }
  }

  resetDeck(deck) {
    deck.pause();
    const gain = this.gains?.get(deck);
    if (gain) {
      gain.cancelScheduledValues(0);
      gain.value = 1;
    }
    if (deck.hasAttribute('src')) {
      deck.removeAttribute('src');
      deck.load();
    }
  }

  stopBlend() {
    this.attempt++;
    if (!this.tail && !this.blending) return;
    clearTimeout(this.timer);
    this.blending = false;
    this.tail = null;
    this.resetDeck(this.spare);
    const gain = this.gains.get(this.active);
    gain.cancelScheduledValues(0);
    gain.value = 1;
  }

  hold(currentTime, duration) {
    this.pause();
    this.held = { currentTime, duration };
    if (this.video) music.videoCommand('close');
    this.video = null;
    this.initialSeek = 0;
    this.resetDeck(this.active);
    this.resetDeck(this.spare);
  }

  pause() {
    this.stopBlend();
    if (this.video) music.videoCommand('pause');
    else this.active.pause();
  }

  play() {
    if (this.video) {
      music.videoCommand('play');
      return Promise.resolve();
    }
    return this.active.play();
  }

  async open(stream, position, duration) {
    this.held = null;
    if (stream.videoId) {
      const token = crypto.randomUUID();
      this.video = { token, currentTime: position, duration, paused: true };
      await music.openVideo(stream.videoId, token, position, this.level);
      return;
    }
    this.initialSeek = position;
    this.active.src = stream.url;
    await this.play();
  }

  videoState(state) {
    if (!this.video || this.video.token !== state.token) return;
    const wasPaused = this.video.paused;
    if (Number.isFinite(state.currentTime)) this.video.currentTime = state.currentTime;
    if (state.duration > 0) this.video.duration = state.duration;
    if (typeof state.paused === 'boolean') this.video.paused = state.paused;
    if (wasPaused !== this.video.paused) {
      this.emit(this.video.paused ? 'pause' : 'play');
      if (!this.video.paused) this.emit('playing');
    }
    this.emit('timeupdate');
    if (state.closed || state.error) {
      if (state.error) music.videoCommand('close');
      this.held = { currentTime: this.currentTime, duration: this.duration };
      this.video = null;
      this.emit(state.error ? 'error' : 'pause');
    } else if (state.ended) this.emit('ended');
  }

  preload(stream) {
    if (this.tail || this.blending || !stream?.url || this.video || this.held) return;
    this.spare.src = stream.url;
  }

  // Новая очередь вступает в силу лишь после успешного старта второй дорожки.
  async blend(stream, guard, commit) {
    if (this.blending || this.tail || !this.gains || this.video || this.held || this.paused) return;
    const from = this.active;
    const to = this.spare;
    if (to.getAttribute('src') !== stream.url || to.readyState < 2 || !Number.isFinite(to.duration)) return;
    const remaining = from.duration - from.currentTime;
    if (remaining < 0.2 || to.duration < remaining * 2) return;
    const token = ++this.attempt;
    const incoming = this.gains.get(to);
    const outgoing = this.gains.get(from);
    this.blending = true;
    incoming.value = 0;
    try {
      await to.play();
    } catch {
      if (token === this.attempt) this.stopBlend();
      return;
    }
    if (token !== this.attempt) return;
    const seconds = from.duration - from.currentTime;
    if (!guard() || from.paused || seconds < 0.12 || seconds > remaining + 0.3) {
      this.stopBlend();
      return;
    }
    this.blending = false;
    this.tail = from;
    this.active = to;
    const now = this.context.currentTime;
    outgoing.setValueAtTime(1, now);
    incoming.setValueAtTime(0, now);
    outgoing.linearRampToValueAtTime(0, now + seconds);
    incoming.linearRampToValueAtTime(1, now + seconds);
    this.timer = setTimeout(() => {
      this.stopBlend();
      this.emit('blended');
    }, (seconds + 0.05) * 1000);
    commit();
    this.emit('loadedmetadata');
    this.emit('play');
    this.emit('playing');
  }
}
