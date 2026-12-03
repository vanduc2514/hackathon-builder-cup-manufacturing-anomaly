/**
 * PCM helpers for Copilot live mode: the phone sends 16 kHz mono PCM16 microphone audio and
 * plays back the 24 kHz mono PCM16 voice that Gemini Live returns.
 */

export const MIC_SAMPLE_RATE = 16000;
export const VOICE_SAMPLE_RATE = 24000;

/** Linear-resamples float samples from `inRate` to 16 kHz and converts them to PCM16. */
export function floatToPcm16(input: Float32Array, inRate: number, outRate = MIC_SAMPLE_RATE): Int16Array {
  const ratio = inRate / outRate;
  const length = Math.floor(input.length / ratio);
  const out = new Int16Array(length);
  for (let i = 0; i < length; i += 1) {
    const pos = i * ratio;
    const left = Math.floor(pos);
    const right = Math.min(left + 1, input.length - 1);
    const sample = input[left] + (input[right] - input[left]) * (pos - left);
    const clamped = Math.max(-1, Math.min(1, sample));
    out[i] = clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff;
  }
  return out;
}

/** Little-endian PCM16 bytes to float samples in [-1, 1]. */
export function pcm16ToFloat(buffer: ArrayBuffer): Float32Array<ArrayBuffer> {
  const view = new DataView(buffer);
  const out = new Float32Array(Math.floor(buffer.byteLength / 2));
  for (let i = 0; i < out.length; i += 1) out[i] = view.getInt16(i * 2, true) / 0x8000;
  return out;
}

/** Root-mean-square level of float samples, scaled to 0..1 for the orb. */
export function rmsLevel(samples: Float32Array): number {
  if (samples.length === 0) return 0;
  let sum = 0;
  for (let i = 0; i < samples.length; i += 1) sum += samples[i] * samples[i];
  return Math.min(1, Math.sqrt(sum / samples.length) * 4);
}
