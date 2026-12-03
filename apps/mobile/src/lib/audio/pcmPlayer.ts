/**
 * Gapless playback of the Copilot's 24 kHz PCM16 voice: chunks are scheduled back to back on one
 * AudioContext, and `flush()` drops everything queued when the technician talks over the Copilot.
 */
import { pcm16ToFloat, VOICE_SAMPLE_RATE } from './pcm';

export class PcmPlayer {
  private readonly ctx: AudioContext;
  private nextStart = 0;
  private readonly sources = new Set<AudioBufferSourceNode>();
  private readonly onPlayingChange: (playing: boolean) => void;

  /** Create from a tap handler: iOS only lets an AudioContext start inside a user gesture. */
  constructor(onPlayingChange: (playing: boolean) => void) {
    this.onPlayingChange = onPlayingChange;
    this.ctx = new AudioContext({ sampleRate: VOICE_SAMPLE_RATE });
    void this.ctx.resume();
  }

  get playing(): boolean {
    return this.sources.size > 0;
  }

  play(pcm: ArrayBuffer): void {
    const samples = pcm16ToFloat(pcm);
    if (samples.length === 0) return;
    const buffer = this.ctx.createBuffer(1, samples.length, VOICE_SAMPLE_RATE);
    buffer.copyToChannel(samples, 0);
    const node = this.ctx.createBufferSource();
    node.buffer = buffer;
    node.connect(this.ctx.destination);
    const startAt = Math.max(this.ctx.currentTime, this.nextStart);
    this.nextStart = startAt + buffer.duration;
    const wasPlaying = this.playing;
    this.sources.add(node);
    node.onended = () => {
      this.sources.delete(node);
      if (!this.playing) this.onPlayingChange(false);
    };
    node.start(startAt);
    if (!wasPlaying) this.onPlayingChange(true);
  }

  flush(): void {
    this.sources.forEach((node) => {
      node.onended = null;
      try {
        node.stop();
      } catch {
        // Already stopped.
      }
    });
    const wasPlaying = this.playing;
    this.sources.clear();
    this.nextStart = 0;
    if (wasPlaying) this.onPlayingChange(false);
  }

  close(): void {
    this.flush();
    void this.ctx.close();
  }
}
