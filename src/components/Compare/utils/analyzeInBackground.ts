import { analyzeLoudness, type LoudnessAnalysis } from "./loudness";

let worker: Worker | null = null;
let nextId = 1;
const pending = new Map<number, { resolve: (a: LoudnessAnalysis) => void; reject: (e: unknown) => void }>();

function getWorker(): Worker | null {
  if (worker) return worker;
  if (typeof Worker === "undefined") return null;
  try {
    worker = new Worker(new URL("./loudness.worker.ts", import.meta.url), { type: "module" });
    worker.onmessage = (e: MessageEvent<{ id: number; result?: LoudnessAnalysis; error?: string }>) => {
      const p = pending.get(e.data.id);
      if (!p) return;
      pending.delete(e.data.id);
      if (e.data.result) p.resolve(e.data.result);
      else p.reject(new Error(e.data.error ?? "Analysis failed"));
    };
    return worker;
  } catch {
    return null;
  }
}

/** Loudness, peaks and stereo stats of a decoded file, computed off the UI thread when possible. */
export function analyzeInBackground(buffer: AudioBuffer): Promise<LoudnessAnalysis> {
  const channels = Array.from({ length: Math.min(2, buffer.numberOfChannels) }, (_, i) => buffer.getChannelData(i).slice());
  const w = getWorker();
  if (!w) return new Promise((resolve) => setTimeout(() => resolve(analyzeLoudness(channels, buffer.sampleRate)), 0));
  const id = nextId++;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    w.postMessage({ id, channels, sampleRate: buffer.sampleRate }, channels.map((c) => c.buffer));
  });
}
