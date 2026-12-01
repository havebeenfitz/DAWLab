import { applyAudioSettings } from "@/lib/audioOutput";
import type { CompareMixer } from "./compareMixer";

export interface AudioEngine {
  /**
   * `peaksUrl` is where the bytes are fetched for decoding. Playback URLs come
   * from the loopback media server, which the renderer can't fetch cross-origin,
   * so callers pass the fetchable dawpreview:// URL for the same file here.
   */
  load(url: string, peaksUrl?: string): Promise<{ peaks: Float32Array; duration: number; buffer: AudioBuffer | null }>;
  play(): void;
  pause(): void;
  seekTo(time: number): void;
  getCurrentTime(): number;
  getDuration(): number;
  isPlaying(): boolean;
  onTimeUpdate(cb: (time: number) => void): () => void;
  onEnded(cb: () => void): () => void;
  destroy(): void;
}

export function createAudioEngine(): AudioEngine {
  const audio = new Audio();
  audio.preload = "auto";

  let peaks: Float32Array = new Float32Array(0);
  let duration = 0;
  let destroyed = false;
  // Output routing is async, so a pause() that lands before it settles must win.
  let playRequested = false;

  // rAF-based time update for smooth ~60fps updates while playing
  const timeListeners = new Set<(time: number) => void>();
  const endedListeners = new Set<() => void>();
  let rafId = 0;

  const tick = () => {
    if (destroyed) return;
    const t = audio.currentTime;
    for (const cb of timeListeners) cb(t);
    if (!audio.paused) {
      rafId = requestAnimationFrame(tick);
    }
  };

  audio.addEventListener("play", () => {
    if (!destroyed) rafId = requestAnimationFrame(tick);
  });
  audio.addEventListener("pause", () => {
    cancelAnimationFrame(rafId);
    // Emit one final time update on pause for accurate position
    const t = audio.currentTime;
    for (const cb of timeListeners) cb(t);
  });
  audio.addEventListener("ended", () => {
    cancelAnimationFrame(rafId);
    for (const cb of endedListeners) cb();
  });

  let blobUrl: string | null = null;

  const setAudioSrc = (src: string) => {
    if (blobUrl) {
      URL.revokeObjectURL(blobUrl);
      blobUrl = null;
    }
    if (src.startsWith("blob:")) blobUrl = src;
    audio.src = src;
  };

  return {
    async load(url: string, peaksUrl?: string) {
      const resolvedUrl = url;
      let decoded: AudioBuffer | null = null;

      // Try to fetch + decode for peak extraction; fall back to audio-element-only if CORS blocks it
      try {
        const response = await fetch(peaksUrl ?? resolvedUrl);
        const arrayBuffer = await response.arrayBuffer();
        const audioCtx = new AudioContext();
        const audioBuffer = await audioCtx.decodeAudioData(arrayBuffer);
        await audioCtx.close();
        decoded = audioBuffer;

        duration = audioBuffer.duration;

        peaks = peaksOf(audioBuffer);
      } catch {
        // CORS or network error — set src and let the browser handle playback;
        // the waveform stays empty.
        peaks = new Float32Array(0);
      }

      // Set source on the audio element for playback
      setAudioSrc(resolvedUrl);
      await new Promise<void>((resolve, reject) => {
        const onCanPlay = () => { audio.removeEventListener("canplaythrough", onCanPlay); audio.removeEventListener("error", onError); resolve(); };
        const onError = () => { audio.removeEventListener("canplaythrough", onCanPlay); audio.removeEventListener("error", onError); reject(new Error("Audio load error")); };
        audio.addEventListener("canplaythrough", onCanPlay);
        audio.addEventListener("error", onError);
      });

      if (!duration) duration = audio.duration || 0;

      return { peaks, duration, buffer: decoded };
    },

    play() {
      // AbortError fires when pause() interrupts an in-flight play() — harmless.
      // All other errors are real and should surface. Output device + volume
      // come from the app's audio settings, same as every other player.
      playRequested = true;
      applyAudioSettings(audio).then(() => {
        if (playRequested && !destroyed) return audio.play();
      }).catch((err) => {
        if (err.name !== "AbortError") console.error("Audio play error:", err);
      });
    },

    pause() {
      playRequested = false;
      audio.pause();
    },

    seekTo(time: number) {
      audio.currentTime = Math.max(0, Math.min(time, duration));
      // Emit time update immediately on seek
      const t = audio.currentTime;
      for (const cb of timeListeners) cb(t);
    },

    getCurrentTime() {
      return audio.currentTime;
    },

    getDuration() {
      return duration;
    },

    isPlaying() {
      return !audio.paused;
    },

    onTimeUpdate(cb: (time: number) => void) {
      timeListeners.add(cb);
      return () => { timeListeners.delete(cb); };
    },

    onEnded(cb: () => void) {
      endedListeners.add(cb);
      return () => { endedListeners.delete(cb); };
    },

    destroy() {
      destroyed = true;
      cancelAnimationFrame(rafId);
      audio.pause();
      audio.src = "";
      if (blobUrl) {
        URL.revokeObjectURL(blobUrl);
        blobUrl = null;
      }
      timeListeners.clear();
      endedListeners.clear();
    },
  };
}

/** ~100k mean-absolute points of the first channel, for drawing. */
export function peaksOf(audioBuffer: AudioBuffer): Float32Array {
  const raw = audioBuffer.getChannelData(0);
  const NUM_SAMPLES = 100_000;
  const blockSize = Math.max(1, Math.floor(raw.length / NUM_SAMPLES));
  const actualSamples = Math.ceil(raw.length / blockSize);
  const peaks = new Float32Array(actualSamples);
  for (let i = 0; i < actualSamples; i++) {
    let sum = 0;
    const start = i * blockSize;
    const end = Math.min(start + blockSize, raw.length);
    for (let j = start; j < end; j++) sum += Math.abs(raw[j]);
    peaks[i] = sum / (end - start);
  }
  return peaks;
}

/**
 * One version inside a CompareMixer: decodes the file into the mixer, and its
 * transport controls drive the mixer's shared clock (every version moves together).
 */
export function createMixerEngine(mixer: CompareMixer, id: string): AudioEngine {
  let duration = 0;
  return {
    async load(url: string, peaksUrl?: string) {
      const response = await fetch(peaksUrl ?? url);
      if (!response.ok) throw new Error(`Couldn't read the audio (${response.status})`);
      const buffer = await mixer.decode(await response.arrayBuffer());
      duration = buffer.duration;
      mixer.addTrack(id, buffer);
      return { peaks: peaksOf(buffer), duration, buffer };
    },
    play() { void mixer.play(); },
    pause() { mixer.pause(); },
    seekTo(time: number) { mixer.seek(time); },
    getCurrentTime: () => mixer.currentTime(),
    getDuration: () => duration,
    isPlaying: () => mixer.isPlaying(),
    onTimeUpdate: (cb) => mixer.onTimeUpdate(cb),
    onEnded: (cb) => mixer.onEnded(cb),
    destroy() { mixer.removeTrack(id); },
  };
}
