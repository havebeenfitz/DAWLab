import { describe, expect, it } from 'vitest';
import { analyzeLoudness, SPECTRUM_FREQS } from '../utils/loudness';

const FS = 48000;
const sine = (seconds: number, amp: number, freq = 997, phase = 0) => {
  const out = new Float32Array(Math.round(seconds * FS));
  for (let i = 0; i < out.length; i++) out[i] = amp * Math.sin((2 * Math.PI * freq * i) / FS + phase);
  return out;
};

describe('loudness analysis', () => {
  it('reads a 0 dBFS 997 Hz sine in one channel as -3.01 LUFS (BS.1770 reference)', () => {
    const a = analyzeLoudness([sine(10, 1), new Float32Array(10 * FS)], FS);
    expect(a.integrated).toBeCloseTo(-3.01, 1);
    expect(a.shortTermMax).toBeCloseTo(-3.01, 1);
    expect(a.samplePeak).toBeCloseTo(0, 1);
    expect(a.balance).toBeCloseTo(-1, 3);
  });

  it('drops 20 dB with the signal and reports LRA ~0 for a steady tone', () => {
    const s = sine(10, 0.1);
    const a = analyzeLoudness([s, s], FS);
    expect(a.integrated).toBeCloseTo(-20, 1);
    expect(a.lra).toBeLessThan(0.1);
    expect(a.correlation).toBeCloseTo(1, 3);
    expect(a.plr).toBeCloseTo(a.truePeak - a.integrated, 5);
  });

  it('finds inter-sample peaks above the sample peak', () => {
    // fs/4 sine at 45 degrees: every sample sits at 0.707 of the real peak.
    const s = sine(2, 1, FS / 4, Math.PI / 4);
    const a = analyzeLoudness([s, s], FS);
    expect(a.samplePeak).toBeCloseTo(-3.01, 1);
    expect(a.truePeak).toBeGreaterThan(-0.5);
  });

  it('measures the range between a quiet and a loud section', () => {
    const quiet = sine(20, 0.05), loud = sine(20, 0.5);
    const both = new Float32Array(quiet.length + loud.length);
    both.set(quiet); both.set(loud, quiet.length);
    const a = analyzeLoudness([both, both], FS);
    expect(a.lra).toBeGreaterThan(15);
    expect(a.lra).toBeLessThan(21);
    expect(a.correlation).toBeCloseTo(1, 3);
    expect(a.curve.length).toBe(400);
    expect(a.curve[50]).toBeLessThan(a.curve[350] - 15);
  });

  it('handles silence and inverted channels', () => {
    const z = new Float32Array(FS);
    expect(analyzeLoudness([z, z], FS).integrated).toBe(-Infinity);
    const s = sine(5, 0.5);
    const inv = s.map((v) => -v);
    expect(analyzeLoudness([s, inv], FS).correlation).toBeCloseTo(-1, 3);
  });
});

describe('tonal balance', () => {
  const noise = (seconds: number, seed = 7) => {
    let s = seed;
    return Float32Array.from({ length: Math.round(seconds * FS) }, () => ((s = (s * 16807) % 2147483647) / 2147483647) * 2 - 1);
  };
  const at = (spectrum: Float32Array, f: number) => {
    let best = 0;
    SPECTRUM_FREQS.forEach((c, i) => { if (Math.abs(Math.log(c / f)) < Math.abs(Math.log(SPECTRUM_FREQS[best] / f))) best = i; });
    return spectrum[best];
  };

  it('is flat for white noise and ignores level', () => {
    const n = noise(5);
    const quiet = n.map((v) => v * 0.1);
    const a = analyzeLoudness([n, n], FS).spectrum;
    const b = analyzeLoudness([quiet, quiet], FS).spectrum;
    expect(Math.abs(at(a, 100) - at(a, 5000))).toBeLessThan(1.5);
    for (let i = 0; i < a.length; i++) expect(Math.abs(a[i] - b[i])).toBeLessThan(0.01);
  });

  it('shows where a tone sits', () => {
    const a = analyzeLoudness([sine(5, 0.5, 1000), sine(5, 0.5, 1000)], FS).spectrum;
    expect(at(a, 1000)).toBeGreaterThan(at(a, 200) + 30);
    expect(at(a, 1000)).toBeGreaterThan(at(a, 8000) + 30);
  });
});
