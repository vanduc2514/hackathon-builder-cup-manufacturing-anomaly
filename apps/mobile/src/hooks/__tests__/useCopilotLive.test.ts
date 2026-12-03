import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';
import { FRAME_INTERVAL_MS, SUMMARY_TIMEOUT_MS, useCopilotLive, type LiveFrame } from '../useCopilotLive';
import { startPcmCapture } from '../../lib/audio/pcmCapture';

vi.mock('../../api/kaizenApi', () => ({
  copilotLiveSocketUrl: vi.fn(() => 'ws://test/api/gemini-live/voice?token=t'),
}));

const capture = { setMuted: vi.fn(), stop: vi.fn() };
let micChunk: ((pcm: ArrayBuffer) => void) | null = null;

vi.mock('../../lib/audio/pcmCapture', () => ({
  startPcmCapture: vi.fn((onChunk: (pcm: ArrayBuffer) => void) => {
    micChunk = onChunk;
    return Promise.resolve(capture);
  }),
}));

const player = { play: vi.fn(), flush: vi.fn(), close: vi.fn(), playing: false };
let onPlaying: ((playing: boolean) => void) | null = null;

vi.mock('../../lib/audio/pcmPlayer', () => ({
  PcmPlayer: vi.fn(function PcmPlayer(cb: (playing: boolean) => void) {
    onPlaying = cb;
    return player;
  }),
}));

class FakeWebSocket {
  static OPEN = 1;
  static instances: FakeWebSocket[] = [];
  readyState = FakeWebSocket.OPEN;
  binaryType = 'blob';
  sent: Array<string | ArrayBuffer> = [];
  onmessage: ((e: MessageEvent<string | ArrayBuffer>) => void) | null = null;
  onclose: (() => void) | null = null;
  closed = false;

  constructor(public url: string) {
    FakeWebSocket.instances.push(this);
  }

  send(data: string | ArrayBuffer): void {
    this.sent.push(data);
  }

  close(): void {
    this.closed = true;
  }

  json(): Array<Record<string, unknown>> {
    return this.sent.filter((d): d is string => typeof d === 'string').map((d) => JSON.parse(d));
  }

  emit(msg: Record<string, unknown>): void {
    act(() => {
      this.onmessage?.({
        data: JSON.stringify({ interrupted: false, timestamp: 't', ...msg }),
      } as MessageEvent<string>);
    });
  }

  emitAudio(buf: ArrayBuffer): void {
    act(() => {
      this.onmessage?.({ data: buf } as MessageEvent<ArrayBuffer>);
    });
  }

  serverClose(): void {
    act(() => {
      this.onclose?.();
    });
  }
}

const frame: LiveFrame = { imageDataUrl: 'data:image/jpeg;base64,FRAME', arOverlay: true, arState: 'fixed' };

async function started(getFrame: () => Promise<LiveFrame | null> = () => Promise.resolve(null)) {
  const hook = renderHook(() => useCopilotLive());
  act(() => hook.result.current.start(getFrame));
  await waitFor(() => expect(FakeWebSocket.instances).toHaveLength(1));
  const ws = FakeWebSocket.instances[0];
  ws.emit({ type: 'setup_complete' });
  return { hook, ws };
}

describe('useCopilotLive', () => {
  beforeEach(() => {
    FakeWebSocket.instances = [];
    micChunk = null;
    onPlaying = null;
    vi.clearAllMocks();
    vi.stubGlobal('WebSocket', FakeWebSocket);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('opens the voice socket after the microphone and streams mic audio as binary', async () => {
    const { hook, ws } = await started();
    expect(hook.result.current.active).toBe(true);
    expect(hook.result.current.orb).toBe('listening');
    expect(ws.binaryType).toBe('arraybuffer');

    const pcm = new ArrayBuffer(320);
    micChunk?.(pcm);
    expect(ws.sent).toEqual([pcm]);

    act(() => hook.result.current.setMicOn(false));
    expect(capture.setMuted).toHaveBeenLastCalledWith(true);
    micChunk?.(pcm);
    expect(ws.sent).toHaveLength(1);
  });

  it('shows transcripts, plays the voice and drops it when interrupted', async () => {
    const { hook, ws } = await started();
    ws.emit({ type: 'input_transcript', text: 'How do I ' });
    ws.emit({ type: 'input_transcript', text: 'fix it?' });
    expect(hook.result.current.heard).toBe('How do I fix it?');

    ws.emit({ type: 'tool_activity', text: 'Checking the OEM manual…' });
    expect(hook.result.current.orb).toBe('thinking');
    expect(hook.result.current.activity).toBe('Checking the OEM manual…');

    ws.emit({ type: 'output_transcript', text: ' Step one: ' });
    ws.emit({ type: 'output_transcript', text: 'press the E-Stop.' });
    expect(hook.result.current.caption).toBe('Step one: press the E-Stop.');
    expect(hook.result.current.activity).toBeNull();

    const audio = new ArrayBuffer(4);
    ws.emitAudio(audio);
    expect(player.play).toHaveBeenCalledWith(audio);
    act(() => onPlaying?.(true));
    expect(hook.result.current.orb).toBe('speaking');

    ws.emit({ type: 'interrupted', interrupted: true });
    expect(player.flush).toHaveBeenCalled();
    expect(hook.result.current.orb).toBe('listening');

    // A new reply replaces the caption instead of appending to it.
    ws.emit({ type: 'turn_complete' });
    ws.emit({ type: 'output_transcript', text: 'Step two.' });
    expect(hook.result.current.caption).toBe('Step two.');
  });

  it('sends one camera frame per second while the camera is shared', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const getFrame = vi.fn(() => Promise.resolve(frame));
    const { hook, ws } = await started(getFrame);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(FRAME_INTERVAL_MS);
    });
    expect(ws.json()).toEqual([{ type: 'video_frame', image_base64: 'FRAME', ar_overlay: true, ar_state: 'fixed' }]);

    act(() => hook.result.current.setCameraOn(false));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(FRAME_INTERVAL_MS * 2);
    });
    expect(ws.json()).toHaveLength(1);
  });

  it('finish asks for the summary, resolves with it and closes everything', async () => {
    const { hook, ws } = await started();
    let summary: string | undefined;
    act(() => {
      void hook.result.current.finish().then((s) => {
        summary = s;
      });
    });
    expect(ws.json()).toContainEqual({ type: 'finish' });
    expect(capture.setMuted).toHaveBeenLastCalledWith(true);

    ws.emit({ type: 'summary', text: '- Replaced insert T07' });
    ws.serverClose();
    await waitFor(() => expect(summary).toBe('- Replaced insert T07'));
    expect(hook.result.current.active).toBe(false);
    expect(hook.result.current.error).toBeNull();
    expect(capture.stop).toHaveBeenCalled();
    expect(player.close).toHaveBeenCalled();
    expect(ws.closed).toBe(true);
  });

  it('finish resolves empty when no summary arrives in time', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { hook } = await started();
    let summary: string | undefined;
    act(() => {
      void hook.result.current.finish().then((s) => {
        summary = s;
      });
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(SUMMARY_TIMEOUT_MS);
    });
    expect(summary).toBe('');
  });

  it('reports a blocked microphone without opening a socket', async () => {
    vi.mocked(startPcmCapture).mockRejectedValueOnce(new Error('NotAllowedError'));
    const { result } = renderHook(() => useCopilotLive());
    act(() => result.current.start(() => Promise.resolve(null)));
    await waitFor(() => expect(result.current.orb).toBe('error'));
    expect(result.current.error).toMatch(/Microphone is blocked/);
    expect(FakeWebSocket.instances).toHaveLength(0);
  });

  it('keeps the server reason when the socket closes after an offline message', async () => {
    const { hook, ws } = await started();
    ws.emit({ type: 'offline', error_message: 'Copilot offline: Gemini is not configured on this backend.' });
    ws.serverClose();
    expect(hook.result.current.orb).toBe('error');
    expect(hook.result.current.error).toMatch(/not configured/);
    expect(capture.stop).toHaveBeenCalled();
  });

  it('exit tears the session down and resets the captions', async () => {
    const { hook, ws } = await started();
    ws.emit({ type: 'output_transcript', text: 'Hello.' });
    act(() => hook.result.current.exit());
    expect(hook.result.current.active).toBe(false);
    expect(hook.result.current.caption).toBe('');
    expect(ws.closed).toBe(true);
  });
});
