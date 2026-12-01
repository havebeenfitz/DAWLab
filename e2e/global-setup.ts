import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const FS = 44100;

/** 30 s stereo song shape: quiet intro, verse, loud chorus. `bright` adds top end. */
function song(gain: number, drive: number, bright = 0): Float32Array[] {
  const n = 30 * FS;
  const l = new Float32Array(n), r = new Float32Array(n);
  let seed = 1;
  let prev = 0;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1;
  for (let i = 0; i < n; i++) {
    const t = i / FS;
    const env = t < 8 ? 0.15 : t < 18 ? 0.4 : 1;
    const x = env * (0.5 * Math.sin(2 * Math.PI * 110 * t) + 0.3 * Math.sin(2 * Math.PI * 220 * t) + 0.25 * rnd());
    const driven = drive > 1 ? Math.tanh(x * drive) / Math.tanh(drive) : x;
    const shaped = driven + bright * (driven - prev);
    prev = driven;
    l[i] = shaped * gain;
    r[i] = (shaped * 0.95 + 0.05 * Math.sin(2 * Math.PI * 331 * t) * env) * gain;
  }
  return [l, r];
}

function wav([l, r]: Float32Array[]): Buffer {
  const data = Buffer.alloc(l.length * 4);
  for (let i = 0; i < l.length; i++) {
    data.writeInt16LE(Math.round(Math.max(-1, Math.min(1, l[i])) * 32767), i * 4);
    data.writeInt16LE(Math.round(Math.max(-1, Math.min(1, r[i])) * 32767), i * 4 + 2);
  }
  const h = Buffer.alloc(44);
  h.write("RIFF", 0); h.writeUInt32LE(36 + data.length, 4); h.write("WAVE", 8);
  h.write("fmt ", 12); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(2, 22);
  h.writeUInt32LE(FS, 24); h.writeUInt32LE(FS * 4, 28); h.writeUInt16LE(4, 32); h.writeUInt16LE(16, 34);
  h.write("data", 36); h.writeUInt32LE(data.length, 40);
  return Buffer.concat([h, data]);
}

export default function globalSetup() {
  const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), "harness", ".audio");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "quiet.wav"), wav(song(0.3, 1)));
  fs.writeFileSync(path.join(dir, "loud.wav"), wav(song(0.8, 3, 1.5)));
}
