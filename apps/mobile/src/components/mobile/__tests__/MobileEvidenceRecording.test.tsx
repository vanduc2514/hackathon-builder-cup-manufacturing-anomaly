import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import MobileEvidenceCapture from '../MobileEvidenceCapture';
import { authFetch } from '../../../api/auth';
import type { EvidenceItem, WorkOrder } from '../../../types/mobile';

const grab = vi.fn(() => 'data:image/jpeg;base64,LASTFRAME');
const fakeStream = {} as MediaStream;

vi.mock('../../../hooks/useCamera', () => ({
  useCamera: vi.fn(() => ({
    videoRef: { current: null },
    ready: true,
    error: null,
    stream: fakeStream,
    grab,
    setTorch: vi.fn(),
  })),
  readFileAsDataUrl: vi.fn(),
}));

vi.mock('../../../api/auth', () => ({ authFetch: vi.fn() }));

class FakeMediaRecorder {
  static instances: FakeMediaRecorder[] = [];
  static isTypeSupported = vi.fn((type: string) => type === 'video/webm');
  state: RecordingState = 'inactive';
  mimeType: string;
  ondataavailable: ((e: BlobEvent) => void) | null = null;
  onstop: (() => void) | null = null;

  constructor(
    public stream: MediaStream,
    options?: MediaRecorderOptions,
  ) {
    this.mimeType = options?.mimeType ?? '';
    FakeMediaRecorder.instances.push(this);
  }

  start(): void {
    this.state = 'recording';
  }

  stop(): void {
    this.state = 'inactive';
    this.ondataavailable?.({ data: new Blob(['clip-bytes'], { type: 'video/webm' }) } as BlobEvent);
    setTimeout(() => this.onstop?.(), 0);
  }
}

const videoItem: EvidenceItem = {
  id: 'clip-1',
  label: 'Spindle run-up',
  hint: 'Record the spindle',
  mediaType: 'video',
  captured: false,
};

const order = {
  id: 'WO-REC',
  kind: 'evidence',
  stage: 'active',
  priority: 'P1',
  title: 'Record spindle',
  machine: 'CNC-02',
  location: 'Cell 1',
  summary: '',
  image: '/x.jpg',
  aiConfidence: 90,
  createdAt: '10:00',
  sensors: [],
  evidence: [videoItem],
  steps: [],
  partsNeeded: [],
} as unknown as WorkOrder;

describe('MobileEvidenceCapture video recording', () => {
  const onSave = vi.fn();

  beforeEach(() => {
    FakeMediaRecorder.instances = [];
    onSave.mockClear();
    grab.mockClear();
    vi.stubGlobal('MediaRecorder', FakeMediaRecorder);
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: vi.fn(() => 'blob:clip-1'), revokeObjectURL: vi.fn() }));
    vi.mocked(authFetch).mockResolvedValue({ ok: true, status: 200, json: async () => ({ presets: [] }) } as Response);
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('records a real clip, plays it back and saves its last frame', async () => {
    render(<MobileEvidenceCapture order={order} item={videoItem} onClose={vi.fn()} onSave={onSave} />);

    fireEvent.click(screen.getByRole('button', { name: 'Start recording' }));
    expect(FakeMediaRecorder.instances).toHaveLength(1);
    expect(FakeMediaRecorder.instances[0].mimeType).toBe('video/webm');
    expect(FakeMediaRecorder.instances[0].state).toBe('recording');

    fireEvent.click(screen.getByRole('button', { name: 'Stop recording' }));

    const clip = (await screen.findByLabelText('Recorded clip of Spindle run-up')) as HTMLVideoElement;
    expect(clip.getAttribute('src')).toBe('blob:clip-1');
    expect(screen.getByText('Check your clip')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /Use clip/ }));
    expect(onSave).toHaveBeenCalledWith('clip-1', 'data:image/jpeg;base64,LASTFRAME');
  });

  it('falls back to the still frame when MediaRecorder is missing', async () => {
    vi.stubGlobal('MediaRecorder', undefined);
    render(<MobileEvidenceCapture order={order} item={videoItem} onClose={vi.fn()} onSave={onSave} />);

    fireEvent.click(screen.getByRole('button', { name: 'Start recording' }));
    fireEvent.click(screen.getByRole('button', { name: 'Stop recording' }));

    await waitFor(() => expect(screen.getByAltText('Captured Spindle run-up')).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: /Use photo/ }));
    expect(onSave).toHaveBeenCalledWith('clip-1', 'data:image/jpeg;base64,LASTFRAME');
  });
});
