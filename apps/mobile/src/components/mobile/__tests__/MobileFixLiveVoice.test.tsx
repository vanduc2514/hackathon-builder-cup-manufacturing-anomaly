import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup, act } from '@testing-library/react';
import MobileFixLive from '../MobileFixLive';
import { createGeminiLiveSession, fetchGeminiLiveStatus, listGeminiLiveSessions } from '../../../api/kaizenApi';
import type { CopilotLive } from '../../../hooks/useCopilotLive';
import type { WorkOrder } from '../../../types/mobile';

vi.mock('../../../hooks/useOemManual', () => ({
  useOemManual: vi.fn(() => ({ steps: [], loading: false })),
}));

vi.mock('../../../api/kaizenApi', () => ({
  fetchGeminiLiveStatus: vi.fn(),
  createGeminiLiveSession: vi.fn(),
  listGeminiLiveSessions: vi.fn(),
  geminiLiveSocketUrl: vi.fn(() => 'ws://test/api/gemini-live/ws'),
  copilotLiveSocketUrl: vi.fn(() => 'ws://test/api/gemini-live/voice'),
}));

const live: CopilotLive = {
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
  start: vi.fn(),
  exit: vi.fn(),
  finish: vi.fn(),
};

vi.mock('../../../hooks/useCopilotLive', () => ({
  useCopilotLive: vi.fn(() => live),
}));

class FakeWebSocket {
  static OPEN = 1;
  static instances: FakeWebSocket[] = [];
  readyState = FakeWebSocket.OPEN;
  sent: unknown[] = [];
  onmessage: ((e: MessageEvent<string>) => void) | null = null;
  onclose: (() => void) | null = null;

  constructor(public url: string) {
    FakeWebSocket.instances.push(this);
  }

  send(data: string): void {
    this.sent.push(JSON.parse(data));
  }

  closed = false;

  close(): void {
    this.closed = true;
    this.onclose?.();
  }

  emit(msg: Record<string, unknown>): void {
    act(() => {
      this.onmessage?.({
        data: JSON.stringify({ interrupted: false, timestamp: 't', ...msg }),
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
  steps: [
    { id: 1, title: 'Stop the spindle', instruction: 'Stop it.', target: 'Stopped', reference: 'OEM p.112' },
    { id: 2, title: 'Swap insert', instruction: 'Swap it.', target: 'New insert', reference: 'OEM p.113' },
  ],
  partsNeeded: [],
  live: {
    status: 'repairing',
    canSubmitEvidence: false,
    repairDone: false,
    approved: false,
    defectRate: 0.05,
    verificationCount: 0,
    verificationTarget: 50,
    spcUcl: 0.03,
    sensorSource: 'none',
  },
} as unknown as WorkOrder;

const liveButton = () => screen.getByRole('button', { name: 'Talk to the Copilot live' }) as HTMLButtonElement;

async function renderReady(onSubmit = vi.fn()) {
  const view = render(<MobileFixLive order={order} voiceGuidance onExit={vi.fn()} onSubmit={onSubmit} />);
  await waitFor(() => expect(FakeWebSocket.instances.length).toBe(1));
  FakeWebSocket.instances[0].emit({ type: 'setup_complete', session_id: 's1' });
  await waitFor(() => expect(liveButton().disabled).toBe(false));
  return view;
}

function goLive(view: ReturnType<typeof render>, onSubmit = vi.fn()) {
  Object.assign(live, { active: true, orb: 'listening' });
  view.rerender(<MobileFixLive order={order} voiceGuidance onExit={vi.fn()} onSubmit={onSubmit} />);
}

describe('MobileFixLive live mode', () => {
  beforeEach(() => {
    FakeWebSocket.instances = [];
    Object.assign(live, { active: false, orb: 'idle', caption: '', heard: '', activity: null, error: null });
    vi.clearAllMocks();
    vi.stubGlobal('WebSocket', FakeWebSocket);
    Object.defineProperty(window, 'speechSynthesis', {
      value: { speak: vi.fn(), cancel: vi.fn() },
      configurable: true,
    });
    vi.mocked(fetchGeminiLiveStatus).mockResolvedValue({
      status: 'healthy',
      service: 'Technician Copilot',
      copilot_available: true,
      active_sessions: 0,
      model: 'gemini-3.5-flash',
      language: 'en-US',
      timestamp: 't',
    });
    vi.mocked(createGeminiLiveSession).mockResolvedValue({
      session_id: 's1',
      status: 'active',
      client_messages_received: 0,
      server_messages_sent: 0,
      created_at: 't',
      last_active_at: 't',
    });
    vi.mocked(listGeminiLiveSessions).mockResolvedValue([]);
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('offers the live button in place of Send while the question box is empty', async () => {
    await renderReady();
    expect(screen.queryByRole('button', { name: /^Send question/ })).toBeNull();
    fireEvent.change(screen.getByLabelText('Question for the Copilot'), { target: { value: 'Torque?' } });
    expect(screen.getByRole('button', { name: /^Send question/ })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Talk to the Copilot live' })).toBeNull();
  });

  it('starts live mode from the button and from the collapsed chat', async () => {
    await renderReady();
    fireEvent.click(liveButton());
    expect(live.start).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: 'Minimize Copilot chat' }));
    fireEvent.click(liveButton());
    expect(live.start).toHaveBeenCalledTimes(2);
  });

  it('hides the step card, chips and step controls in live mode', async () => {
    const view = await renderReady();
    goLive(view);
    expect(screen.queryByText('Stop the spindle')).toBeNull();
    expect(screen.queryByRole('button', { name: /Done · next/ })).toBeNull();
    expect(screen.queryByRole('group', { name: 'Ask the Copilot' })).toBeNull();
    expect(screen.getByRole('img', { name: 'Copilot is listening' })).toBeTruthy();
    expect(screen.getByText(/How do I fix this/)).toBeTruthy();
    // The text Copilot socket is closed so two voices never talk at once.
    expect(FakeWebSocket.instances[0].closed).toBe(true);

    fireEvent.click(screen.getByRole('button', { name: /Exit live/ }));
    expect(live.exit).toHaveBeenCalled();
  });

  it('reports live mode so the app can hide its bottom nav', async () => {
    const onLiveModeChange = vi.fn();
    const props = { order, voiceGuidance: true, onExit: vi.fn(), onSubmit: vi.fn(), onLiveModeChange };
    const view = render(<MobileFixLive {...props} />);
    expect(onLiveModeChange).toHaveBeenLastCalledWith(false);

    Object.assign(live, { active: true, orb: 'listening' });
    view.rerender(<MobileFixLive {...props} />);
    expect(onLiveModeChange).toHaveBeenLastCalledWith(true);

    view.unmount();
    expect(onLiveModeChange).toHaveBeenLastCalledWith(false);
  });

  it('shows the Copilot caption and lookup activity', async () => {
    const view = await renderReady();
    Object.assign(live, {
      heard: 'How do I fix it?',
      caption: 'Step one: press the E-Stop.',
      activity: 'Checking the OEM manual…',
    });
    goLive(view);
    expect(screen.getByText('“How do I fix it?”')).toBeTruthy();
    expect(screen.getByText('Step one: press the E-Stop.')).toBeTruthy();
    expect(screen.getByText('Checking the OEM manual…')).toBeTruthy();
  });

  it('Finish repair opens the repair sheet with the session summary as notes', async () => {
    const onSubmit = vi.fn();
    const view = await renderReady(onSubmit);
    vi.mocked(live.finish).mockResolvedValue('- Replaced insert T07\n- Torqued to 3.5 N·m');
    goLive(view, onSubmit);

    fireEvent.click(screen.getByRole('button', { name: /Finish repair/ }));
    const sheet = await screen.findByRole('dialog', { name: 'Repair complete' });
    expect(sheet.textContent).toMatch(/Repair of CNC-02 finished/);
    expect(sheet.textContent).toMatch(/Notes drafted from your live session/);
    const notes = screen.getByPlaceholderText('Handover note for your lead') as HTMLTextAreaElement;
    expect(notes.value).toBe('- Replaced insert T07\n- Torqued to 3.5 N·m');

    fireEvent.click(sheet.querySelector('#m-submit-repair') as HTMLButtonElement);
    expect(onSubmit).toHaveBeenCalledWith('- Replaced insert T07\n- Torqued to 3.5 N·m');
  });
});
