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

vi.mock('../MobileArView', () => ({
  default: ({ machine, onExit }: { machine: string; onExit: () => void }) => (
    <div data-testid="ar-view">
      AR {machine}
      <button onClick={onExit}>Close AR</button>
    </div>
  ),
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
      this.onmessage?.({ data: JSON.stringify({ interrupted: false, timestamp: '10:00:00', ...msg }) } as MessageEvent<string>);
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

function lastCameraEnabled(): boolean | undefined {
  const calls = vi.mocked(useCamera).mock.calls;
  return calls[calls.length - 1]?.[0];
}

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

    expect(grab).toHaveBeenCalledWith({ maxWidth: 1024, quality: 0.8 });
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

  it('opens the AR view, releases the camera while it is open and returns to the repair', async () => {
    await renderReady();
    fireEvent.click(screen.getByRole('button', { name: 'Open CNC-02 in 3D / AR' }));

    expect((await screen.findByTestId('ar-view')).textContent).toContain('CNC-02');
    expect(lastCameraEnabled()).toBe(false);

    fireEvent.click(screen.getByRole('button', { name: 'Close AR' }));
    expect(screen.queryByTestId('ar-view')).toBeNull();
    expect(lastCameraEnabled()).toBe(true);
    expect(screen.getByRole('button', { name: 'Show step card: Stop the spindle' })).toBeTruthy();
  });
});
