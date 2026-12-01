/// <reference lib="webworker" />
import { analyzeLoudness } from "./loudness";

// Analyses one file per message, off the UI thread.
self.onmessage = (e: MessageEvent<{ id: number; channels: Float32Array[]; sampleRate: number }>) => {
  const { id, channels, sampleRate } = e.data;
  try {
    const result = analyzeLoudness(channels, sampleRate);
    (self as unknown as Worker).postMessage({ id, result }, [result.curve.buffer, result.spectrum.buffer]);
  } catch (err) {
    (self as unknown as Worker).postMessage({ id, error: String(err) });
  }
};
