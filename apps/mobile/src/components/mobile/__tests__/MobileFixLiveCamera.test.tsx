import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup, act } from '@testing-library/react';
import MobileFixLive from '../MobileFixLive';
import { useCamera } from '../../../hooks/useCamera';
import { createGeminiLiveSession, fetchGeminiLiveStatus, listGeminiLiveSessions } from '../../../api/kaizenApi';
import type { WorkOrder } from '../../../types/mobile';

const grab = vi.fn(() => 'data:image/jpeg;base64,FRAME');

vi.mock('../../../hooks/useCamera', () => ({
  useCamera: vi.fn(() => ({
    videoRef: { current: null },
    ready: true,
    error: null,
    stream: null,
    grab,
    setTorch: vi.fn(),
  })),
}));

const overlayCanvas = { id: 'overlay-canvas' } as unknown as HTMLCanvasElement;
const xrCanvas = { toDataURL: vi.fn(() => 'data:image/jpeg;base64,XRFRAME') } as unknown as HTMLCanvasElement;

vi.mock('../MachineOverlayView', () => ({
  default: ({
    machine,
    snapshotRef,
    captureRef,
    onSurfaceChange,
    onStateChange,
  }: {
    machine: string;
    snapshotRef?: { current: (() => HTMLCanvasElement | null) | null };
    captureRef?: { current: (() => Promise<HTMLCanvasElement | null>) | null };
    onSurfaceChange?: (active: boolean) => void;
    onStateChange?: (state: 'fault' | 'fixed') => void;
  }) => {
    if (snapshotRef) snapshotRef.current = () => overlayCanvas;
    return (
      <>
        <div data-testid="ar-overlay">3D {machine}</div>
        <button
          type="button"
          onClick={() => {
            if (captureRef) captureRef.current = () => Promise.resolve(xrCanvas);
            onSurfaceChange?.(true);
          }}
        >
          start surface
        </button>
        <button type="button" onClick={() => onSurfaceChange?.(false)}>
          end surface
        </button>
        <button type="button" onClick={() => onStateChange?.('fixed')}>
          set fixed
        </button>
      </>
    );
  },
}));

const liveStart = vi.fn();

vi.mock('../../../hooks/useCopilotLive', () => ({
  useCopilotLive: vi.fn(() => ({
    active: false,
    orb: 'idle',
    caption: '',
    heard: '',
    activity: null,
    error: null,
    level: 0,
    micOn: true,
    cameraOn: true,
    setMicOn: vi.fn(),
    setCameraOn: vi.fn(),
    start: liveStart,
    exit: vi.fn(),
    finish: vi.fn(),
  })),
}));

vi.mock('../../../hooks/useOemManual', () => ({
  useOemManual: vi.fn(() => ({ steps: [], loading: false })),
}));

vi.mock('../../../api/kaizenApi', () => ({
  fetchGeminiLiveStatus: vi.fn(),
  createGeminiLiveSession: vi.fn(),
  listGeminiLiveSessions: vi.fn(),
  geminiLiveSocketUrl: vi.fn(() => 'ws://test/api/gemini-live/ws'),
}));

class FakeWebSocket {
  static OPEN = 1;
  static instances: FakeWebSocket[] = [];
  readyState = FakeWebSocket.OPEN;
  sent: Array<Record<string, unknown>> = [];
  onmessage: ((e: MessageEvent<string>) => void) | null = null;
  onclose: (() => void) | null = null;

  constructor(public url: string) {
    FakeWebSocket.instances.push(this);
  }

  send(data: string): void {
    this.sent.push(JSON.parse(data) as Record<string, unknown>);
  }

  close(): void {
    this.onclose?.();
  }

  emit(msg: Record<string, unknown>): void {
    act(() => {
      this.onmessage?.({
        data: JSON.stringify({ interrupted: false, timestamp: '10:00:00', ...msg }),
      } as MessageEvent<string>);
    });
  }
}

const order = {
  id: 'WO-1',
  kind: 'fix',
  stage: 'active',
  priority: 'P1',
  title: 'Replace T07 insert',
  machine: 'CNC-02',
  location: 'Cell 1',
  summary: 'Flank wear',
  image: '/x.jpg',
  aiConfidence: 90,
  createdAt: '10:00',
  suspectTool: 'T07',
  sensors: [],
  evidence: [],
  steps: [{ id: 1, title: 'Stop the spindle', instruction: 'Stop it.', target: 'Stopped', reference: 'OEM p.112' }],
  partsNeeded: [],
  live: { status: 'repairing', canSubmitEvidence: false, repairDone: false, approved: false },
} as unknown as WorkOrder;

async function renderReady(): Promise<FakeWebSocket> {
  render(<MobileFixLive order={order} voiceGuidance={false} onExit={vi.fn()} onSubmit={vi.fn()} />);
  await waitFor(() => expect(FakeWebSocket.instances.length).toBe(1));
  const ws = FakeWebSocket.instances[0];
  ws.emit({ type: 'setup_complete', session_id: 's1', resumption_handle: 'h1' });
  await waitFor(() =>
    expect((screen.getByRole('button', { name: /Ask about what I see/ }) as HTMLButtonElement).disabled).toBe(false),
  );
  return ws;
}

describe('MobileFixLive with the real camera', () => {
  beforeEach(() => {
    FakeWebSocket.instances = [];
    grab.mockClear();
    vi.mocked(useCamera).mockClear();
    vi.stubGlobal('WebSocket', FakeWebSocket);
    vi.mocked(fetchGeminiLiveStatus).mockResolvedValue({
      status: 'healthy',
      service: 'Technician Copilot',
      copilot_available: true,
      active_sessions: 0,
      model: 'gemini-3.5-flash',
      language: 'en-US',
      timestamp: '10:00:00',
    });
    vi.mocked(createGeminiLiveSession).mockResolvedValue({
      session_id: 's1',
      status: 'active',
      client_messages_received: 0,
      server_messages_sent: 0,
      created_at: '10:00:00',
      last_active_at: '10:00:00',
    });
    vi.mocked(listGeminiLiveSessions).mockResolvedValue([]);
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('shows the live camera instead of the stored defect photo', async () => {
    await renderReady();
    expect(screen.getByLabelText('Live camera view')).toBeTruthy();
    expect(screen.queryByAltText('Defective part')).toBeNull();
  });

  it('sends the scaled camera frame with the question as image_base64', async () => {
    const ws = await renderReady();
    fireEvent.click(screen.getByRole('button', { name: /Ask about what I see/ }));

    expect(grab).toHaveBeenCalledWith({ maxWidth: 1024, quality: 0.8, overlay: null });
    expect(ws.sent).toEqual([
      {
        type: 'user_turn',
        text: 'This is what my camera sees on CNC-02 right now. What do you see, and is it safe to continue?',
        image_base64: 'FRAME',
      },
    ]);
    expect((screen.getByAltText('Photo sent to the Copilot') as HTMLImageElement).src).toBe(
      'data:image/jpeg;base64,FRAME',
    );
  });

  it('draws the 3D machine into the camera frame while AR is on', async () => {
    const ws = await renderReady();
    fireEvent.click(screen.getByRole('button', { name: 'Show CNC-02 in 3D over the camera' }));
    await screen.findByTestId('ar-overlay');
    fireEvent.click(screen.getByRole('button', { name: /Ask about what I see/ }));

    expect(grab).toHaveBeenCalledWith({ maxWidth: 1024, quality: 0.8, overlay: overlayCanvas });
    expect(ws.sent).toHaveLength(1);
    expect(ws.sent[0]).toMatchObject({ image_base64: 'FRAME', ar_overlay: true });
  });

  it('attaches the AR frame to text-only prompt chips while AR is on', async () => {
    const ws = await renderReady();
    fireEvent.click(screen.getByRole('button', { name: 'Show CNC-02 in 3D over the camera' }));
    await screen.findByTestId('ar-overlay');
    fireEvent.click(screen.getByRole('button', { name: /What is wrong\?/ }));

    expect(ws.sent).toEqual([
      {
        type: 'user_turn',
        text: 'What is the defect on CNC-02 and what is causing it?',
        image_base64: 'FRAME',
        ar_overlay: true,
      },
    ]);
  });

  it('keeps text-only prompt chips text-only while AR is off', async () => {
    const ws = await renderReady();
    fireEvent.click(screen.getByRole('button', { name: /What is wrong\?/ }));

    expect(grab).not.toHaveBeenCalled();
    expect(ws.sent).toEqual([{ type: 'user_turn', text: 'What is the defect on CNC-02 and what is causing it?' }]);
  });

  it('lays the 3D machine over the same camera screen and keeps the camera and Copilot on', async () => {
    await renderReady();
    const toggle = screen.getByRole('button', { name: 'Show CNC-02 in 3D over the camera' });
    fireEvent.click(toggle);

    expect((await screen.findByTestId('ar-overlay')).textContent).toBe('3D CNC-02');
    expect(toggle.getAttribute('aria-pressed')).toBe('true');
    expect(vi.mocked(useCamera).mock.calls.every(([enabled]) => enabled === true)).toBe(true);
    expect(screen.getByLabelText('Live camera view')).toBeTruthy();
    expect((screen.getByRole('button', { name: /Ask about what I see/ }) as HTMLButtonElement).disabled).toBe(false);

    fireEvent.click(screen.getByRole('button', { name: 'Hide the CNC-02 3D model' }));
    expect(screen.queryByTestId('ar-overlay')).toBeNull();
    expect(screen.getByRole('button', { name: 'Show step card: Stop the spindle' })).toBeTruthy();
  });

  it('sends a typed question with the current camera frame', async () => {
    const ws = await renderReady();
    const input = screen.getByLabelText('Question for the Copilot') as HTMLInputElement;
    // An empty question box offers live mode in place of Send.
    expect(screen.queryByRole('button', { name: 'Send question with the camera view' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Talk to the Copilot live' })).toBeTruthy();

    fireEvent.change(input, { target: { value: '  Is this chip on the insert normal?  ' } });
    const send = screen.getByRole('button', { name: 'Send question with the camera view' }) as HTMLButtonElement;
    expect(send.disabled).toBe(false);
    fireEvent.submit(input.form as HTMLFormElement);

    expect(ws.sent).toEqual([{ type: 'user_turn', text: 'Is this chip on the insert normal?', image_base64: 'FRAME' }]);
    expect(input.value).toBe('');
    // Locked while the reply streams.
    expect(input.disabled).toBe(true);
  });

  it('hands the camera to surface AR and sends frames from the AR session', async () => {
    const ws = await renderReady();
    fireEvent.click(screen.getByRole('button', { name: 'Show CNC-02 in 3D over the camera' }));
    await screen.findByTestId('ar-overlay');
    fireEvent.click(screen.getByRole('button', { name: 'start surface' }));

    expect(vi.mocked(useCamera).mock.lastCall?.[0]).toBe(false);
    expect((screen.getByLabelText('Live camera view') as HTMLVideoElement).hidden).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: /Ask about what I see/ }));

    await waitFor(() => expect(ws.sent).toHaveLength(1));
    expect(grab).not.toHaveBeenCalled();
    expect(ws.sent[0]).toMatchObject({ image_base64: 'XRFRAME', ar_overlay: true });

    fireEvent.click(screen.getByRole('button', { name: 'end surface' }));
    expect(vi.mocked(useCamera).mock.lastCall?.[0]).toBe(true);
  });

  it('live mode frames carry the machine state the technician switched to', async () => {
    await renderReady();
    fireEvent.click(screen.getByRole('button', { name: 'Talk to the Copilot live' }));
    const getFrame = liveStart.mock.lastCall?.[0] as () => Promise<unknown>;
    await expect(getFrame()).resolves.toEqual({ imageDataUrl: 'data:image/jpeg;base64,FRAME', arOverlay: false });

    fireEvent.click(screen.getByRole('button', { name: 'Show CNC-02 in 3D over the camera' }));
    await screen.findByTestId('ar-overlay');
    await expect(getFrame()).resolves.toMatchObject({ arOverlay: true, arState: 'fault' });

    fireEvent.click(screen.getByRole('button', { name: 'set fixed' }));
    await expect(getFrame()).resolves.toMatchObject({ arOverlay: true, arState: 'fixed' });

    // Turning AR off and on again starts the machine back in its fault state.
    fireEvent.click(screen.getByRole('button', { name: 'Hide the CNC-02 3D model' }));
    fireEvent.click(screen.getByRole('button', { name: 'Show CNC-02 in 3D over the camera' }));
    await screen.findByTestId('ar-overlay');
    await expect(getFrame()).resolves.toMatchObject({ arState: 'fault' });
  });
});
