import { DEFAULT_DEVICE_ID, getAudioSettings } from "@/lib/audioOutput";

/** Crossfade when switching versions: short enough to feel instant, long enough not to click. */
const SWITCH_FADE_S = 0.012;
/** Fade around seeks and stops, so restarting the sources doesn't click. */
const EDGE_FADE_S = 0.006;

interface MixerTrack {
  buffer: AudioBuffer;
  gain: GainNode;
  source: AudioBufferSourceNode | null;
}

type SinkContext = AudioContext & { setSinkId?: (id: string) => Promise<void>; sinkId?: string };

/**
 * Plays every compared version at once, sample-locked on one Web Audio clock,
 * with only the active one audible. Switching versions is a 12 ms crossfade,
 * so there is no gap and no jump in position.
 */
export class CompareMixer {
  readonly ctx: AudioContext;
  private readonly master: GainNode;
  private readonly tracks = new Map<string, MixerTrack>();
  private active: string | null = null;
  private playing = false;
  /** Song position at `startedAt` (context time). */
  private offset = 0;
  private startedAt = 0;
  private raf = 0;
  private readonly timeListeners = new Set<(t: number) => void>();
  private readonly endedListeners = new Set<() => void>();
  private closed = false;

  constructor() {
    this.ctx = new AudioContext();
    this.master = this.ctx.createGain();
    this.master.connect(this.ctx.destination);
  }

  /** Decodes audio bytes on this mixer's context. */
  decode(bytes: ArrayBuffer): Promise<AudioBuffer> {
    return this.ctx.decodeAudioData(bytes);
  }

  addTrack(id: string, buffer: AudioBuffer) {
    this.removeTrack(id);
    const gain = this.ctx.createGain();
    gain.gain.value = id === this.active ? 1 : 0;
    gain.connect(this.master);
    const track: MixerTrack = { buffer, gain, source: null };
    this.tracks.set(id, track);
    if (this.playing) this.startSource(track, this.ctx.currentTime, this.currentTime());
  }

  removeTrack(id: string) {
    const t = this.tracks.get(id);
    if (!t) return;
    this.stopSource(t, this.ctx.currentTime);
    t.gain.disconnect();
    this.tracks.delete(id);
  }

  hasTrack(id: string) {
    return this.tracks.has(id);
  }

  /** Makes `id` the audible version, crossfading from the previous one. */
  setActive(id: string) {
    if (this.active === id) return;
    const now = this.ctx.currentTime;
    for (const [tid, t] of this.tracks) {
      const g = t.gain.gain;
      g.cancelScheduledValues(now);
      g.setValueAtTime(g.value, now);
      g.linearRampToValueAtTime(tid === id ? 1 : 0, now + SWITCH_FADE_S);
    }
    this.active = id;
  }

  getActive() {
    return this.active;
  }

  isPlaying() {
    return this.playing;
  }

  /** Longest loaded version, seconds. */
  duration() {
    let d = 0;
    for (const t of this.tracks.values()) d = Math.max(d, t.buffer.duration);
    return d;
  }

  currentTime() {
    if (!this.playing) return this.offset;
    return Math.min(this.offset + (this.ctx.currentTime - this.startedAt), this.duration());
  }

  async play() {
    if (this.playing || this.closed) return;
    await this.applySettings();
    if (this.ctx.state === "suspended") await this.ctx.resume();
    if (this.offset >= this.duration()) this.offset = 0;
    const at = this.ctx.currentTime + 0.01;
    this.startedAt = at;
    this.playing = true;
    for (const t of this.tracks.values()) this.startSource(t, at, this.offset);
    this.tick();
  }

  pause() {
    if (!this.playing) return;
    this.offset = this.currentTime();
    this.playing = false;
    const now = this.ctx.currentTime;
    for (const t of this.tracks.values()) this.stopSource(t, now);
    cancelAnimationFrame(this.raf);
    this.emitTime();
  }

  seek(time: number) {
    const t = Math.max(0, Math.min(time, this.duration() || time));
    if (Math.abs(t - this.currentTime()) < 0.002) return;
    if (!this.playing) {
      this.offset = t;
      this.emitTime();
      return;
    }
    const now = this.ctx.currentTime;
    for (const tr of this.tracks.values()) this.stopSource(tr, now);
    const at = now + EDGE_FADE_S;
    this.offset = t;
    this.startedAt = at;
    for (const tr of this.tracks.values()) this.startSource(tr, at, t);
    this.emitTime();
  }

  onTimeUpdate(cb: (t: number) => void) {
    this.timeListeners.add(cb);
    return () => { this.timeListeners.delete(cb); };
  }

  onEnded(cb: () => void) {
    this.endedListeners.add(cb);
    return () => { this.endedListeners.delete(cb); };
  }

  close() {
    this.closed = true;
    this.pause();
    for (const id of [...this.tracks.keys()]) this.removeTrack(id);
    this.timeListeners.clear();
    this.endedListeners.clear();
    void this.ctx.close().catch(() => undefined);
  }

  private startSource(track: MixerTrack, at: number, offset: number) {
    if (offset >= track.buffer.duration) return;
    const src = this.ctx.createBufferSource();
    src.buffer = track.buffer;
    // Per-source fade-in, under the version gain, so seeks don't click.
    const edge = this.ctx.createGain();
    edge.gain.setValueAtTime(0, at);
    edge.gain.linearRampToValueAtTime(1, at + EDGE_FADE_S);
    src.connect(edge).connect(track.gain);
    src.start(at, offset);
    track.source = src;
    (src as AudioBufferSourceNode & { edge?: GainNode }).edge = edge;
  }

  private stopSource(track: MixerTrack, now: number) {
    const src = track.source as (AudioBufferSourceNode & { edge?: GainNode }) | null;
    if (!src) return;
    track.source = null;
    const g = src.edge?.gain;
    if (g) {
      g.cancelScheduledValues(now);
      g.setValueAtTime(g.value, now);
      g.linearRampToValueAtTime(0, now + EDGE_FADE_S);
    }
    try { src.stop(now + EDGE_FADE_S); } catch { /* never started */ }
    src.onended = () => { src.disconnect(); src.edge?.disconnect(); };
  }

  private tick = () => {
    if (!this.playing) return;
    const t = this.currentTime();
    this.emitTime(t);
    if (t >= this.duration() && this.duration() > 0) {
      this.pause();
      this.offset = 0;
      for (const cb of this.endedListeners) cb();
      return;
    }
    this.raf = requestAnimationFrame(this.tick);
  };

  private emitTime(t = this.currentTime()) {
    for (const cb of this.timeListeners) cb(t);
  }

  /** Volume and output device from the app's audio settings, like every other player. */
  private async applySettings() {
    const s = getAudioSettings();
    this.master.gain.value = s.volume;
    const ctx = this.ctx as SinkContext;
    if (typeof ctx.setSinkId !== "function") return;
    const wanted = s.outputDeviceId === DEFAULT_DEVICE_ID ? "" : s.outputDeviceId;
    if ((typeof ctx.sinkId === "string" ? ctx.sinkId : "") === wanted) return;
    try {
      await ctx.setSinkId(wanted);
    } catch (err) {
      console.warn("[Compare] Output device unavailable, using system default:", err);
    }
  }
}
