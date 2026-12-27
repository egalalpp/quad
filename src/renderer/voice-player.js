// Проигрываем только несколько ближайших фрагментов, по часам исходного трека.
// У соседних фрагментов общий участок звука, который сводим с суммой весов 1.
class QuadVoicePlayer {
  constructor(audio) {
    this.audio = audio;
    this.context = audio.context;
    this.nodes = new Map();
    this.amount = 1;
    this.wet = null;
  }

  mix(amount) {
    this.amount = amount;
    if (!this.wet) return;
    const now = this.context.currentTime;
    const end = this.end;
    if (end <= now) { this.detach(); return; }
    // Если нейросеть не успеет, к концу запаса плавно вернётся оригинал.
    // С каждым новым фрагментом переносим этот переход дальше.
    const transition = Math.max(0, Math.min(0.04, (end - now) / 3));
    const set = (param, value, fallback) => {
      param.cancelAndHoldAtTime(now);
      param.linearRampToValueAtTime(value, now + transition);
      if (!this.last) {
        param.setValueAtTime(value, end - transition);
        param.linearRampToValueAtTime(fallback, end);
      }
    };
    set(this.audio.dry.gain, 1 - amount, 1);
    set(this.wet.gain, this.audio.volume * amount, 0);
  }

  detach() {
    if (!this.wet) return;
    for (const { source, gain } of this.nodes.values()) {
      source.onended = null;
      source.stop();
      source.disconnect();
      gain.disconnect();
    }
    this.nodes.clear();
    this.wet.disconnect();
    this.wet = null;
    this.audio.karaoke = false;
    const now = this.context.currentTime;
    this.audio.dry.gain.cancelScheduledValues(now);
    this.audio.dry.gain.setValueAtTime(1, now);
  }

  sync(buffers, index, step, count) {
    const { audio, context } = this;
    if (audio.paused || audio.active.seeking || audio.active.readyState < 3) {
      this.detach();
      return;
    }
    const now = context.currentTime;
    const start = now - audio.currentTime;
    if (this.wet && Math.abs(start - this.start) > 0.08) this.detach();
    if (!this.wet) this.start = start;
    let added = false;
    for (let i = index; i < count && i < index + 4; i++) {
      if (this.nodes.has(i)) continue;
      const buffer = buffers.get(i);
      if (!buffer) break;
      const at = this.start + i * step;
      const when = Math.max(now, at);
      const end = at + buffer.duration;
      if (end <= when) continue;
      if (!this.wet) {
        this.wet = context.createGain();
        this.wet.gain.value = 0;
        this.wet.connect(audio.output);
        audio.karaoke = true;
      }
      const source = context.createBufferSource();
      const gain = context.createGain();
      source.buffer = buffer;
      source.connect(gain).connect(this.wet);
      const previous = this.nodes.get(i - 1);
      if (previous && previous.end > when) {
        previous.gain.gain.setValueAtTime(1, when);
        previous.gain.gain.linearRampToValueAtTime(0, previous.end);
        gain.gain.setValueAtTime(0, when);
        gain.gain.linearRampToValueAtTime(1, previous.end);
      }
      source.onended = () => {
        source.disconnect();
        gain.disconnect();
        this.nodes.delete(i);
        if (!this.nodes.size) this.detach();
      };
      this.nodes.set(i, { source, gain, end });
      this.end = end;
      this.last = i === count - 1;
      source.start(when, when - at);
      added = true;
    }
    if (added) this.mix(this.amount);
  }
}
