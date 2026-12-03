import { describe, expect, it } from 'vitest';
import { floatToPcm16, pcm16ToFloat, rmsLevel } from './pcm';

describe('pcm helpers', () => {
  it('resamples 48 kHz floats to 16 kHz PCM16 and clamps', () => {
    const input = new Float32Array(480).fill(0.5);
    input[0] = 2;
    const out = floatToPcm16(input, 48000);
    expect(out).toHaveLength(160);
    expect(out[0]).toBe(0x7fff);
    expect(out[1]).toBe(Math.trunc(0.5 * 0x7fff));
  });

  it('keeps 16 kHz input length and maps -1 to the PCM16 minimum', () => {
    const out = floatToPcm16(new Float32Array([-1, 0]), 16000);
    expect(Array.from(out)).toEqual([-0x8000, 0]);
  });

  it('reads little-endian PCM16 back to floats', () => {
    const bytes = new Int16Array([0x4000, -0x8000]).buffer;
    expect(Array.from(pcm16ToFloat(bytes))).toEqual([0.5, -1]);
  });

  it('reports 0 for silence and caps loud input at 1', () => {
    expect(rmsLevel(new Float32Array(10))).toBe(0);
    expect(rmsLevel(new Float32Array(10).fill(1))).toBe(1);
    expect(rmsLevel(new Float32Array(0))).toBe(0);
  });
});
