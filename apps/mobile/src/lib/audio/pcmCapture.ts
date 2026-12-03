/**
 * Microphone capture for Copilot live mode: an AudioWorklet hands raw samples to the page, which
 * resamples them to 16 kHz PCM16 and emits ~100 ms chunks plus a 0..1 level for the orb.
 */
import { floatToPcm16, MIC_SAMPLE_RATE, rmsLevel } from './pcm';

const CHUNK_SAMPLES = MIC_SAMPLE_RATE / 10;

// Runs on the audio thread: forwards each 128-sample block of the first channel.
const WORKLET_SOURCE = `
class KaizenMicTap extends AudioWorkletProcessor {
  process(inputs) {
    const channel = inputs[0] && inputs[0][0];
    if (channel) this.port.postMessage(channel.slice(0));
    return true;
  }
}
registerProcessor('kaizen-mic-tap', KaizenMicTap);
`;

export interface PcmCapture {
  /** While muted no chunks are emitted (the level drops to 0). */
  setMuted: (muted: boolean) => void;
  stop: () => void;
}

export async function startPcmCapture(
  onChunk: (pcm: ArrayBuffer) => void,
  onLevel: (level: number) => void,
): Promise<PcmCapture> {
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: {
      echoCancellation: true,
      noiseSuppression: true,
      autoGainControl: true,
      channelCount: 1,
    },
    video: false,
  });
  const ctx = new AudioContext();
  const moduleUrl = URL.createObjectURL(new Blob([WORKLET_SOURCE], { type: 'application/javascript' }));
  try {
    await ctx.audioWorklet.addModule(moduleUrl);
  } catch (err) {
    stream.getTracks().forEach((t) => t.stop());
    void ctx.close();
    throw err;
  } finally {
    URL.revokeObjectURL(moduleUrl);
  }
  const source = ctx.createMediaStreamSource(stream);
  const tap = new AudioWorkletNode(ctx, 'kaizen-mic-tap');
  let muted = false;
  let pending: Int16Array[] = [];
  let pendingSamples = 0;

  tap.port.onmessage = (e: MessageEvent<Float32Array>) => {
    if (muted) return;
    const pcm = floatToPcm16(e.data, ctx.sampleRate);
    pending.push(pcm);
    pendingSamples += pcm.length;
    if (pendingSamples < CHUNK_SAMPLES) return;
    const chunk = new Int16Array(pendingSamples);
    let offset = 0;
    for (const part of pending) {
      chunk.set(part, offset);
      offset += part.length;
    }
    pending = [];
    pendingSamples = 0;
    onLevel(rmsLevel(Float32Array.from(chunk, (v) => v / 0x8000)));
    onChunk(chunk.buffer);
  };
  source.connect(tap);

  return {
    setMuted: (value: boolean) => {
      muted = value;
      pending = [];
      pendingSamples = 0;
      stream.getAudioTracks().forEach((t) => {
        t.enabled = !value;
      });
      if (value) onLevel(0);
    },
    stop: () => {
      tap.port.onmessage = null;
      source.disconnect();
      tap.disconnect();
      stream.getTracks().forEach((t) => t.stop());
      void ctx.close();
    },
  };
}
