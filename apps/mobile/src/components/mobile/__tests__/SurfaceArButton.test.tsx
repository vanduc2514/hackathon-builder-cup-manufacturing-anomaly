import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react';
import SurfaceArButton from '../SurfaceArButton';
import { createSurfaceAr } from '../../../lib/ar/surfaceAr';
import { isSurfaceSessionSupported } from '../../../lib/ar/surfaceSession';

const ar = { canActivate: vi.fn(() => true), activate: vi.fn(() => Promise.resolve()), dispose: vi.fn() };

vi.mock('../../../lib/ar/surfaceAr', () => ({
  createSurfaceAr: vi.fn(() => Promise.resolve(ar)),
}));

vi.mock('../../../lib/ar/surfaceSession', () => ({
  isSurfaceSessionSupported: vi.fn(() => Promise.resolve(false)),
}));

describe('SurfaceArButton', () => {
  beforeEach(() => {
    Object.values(ar).forEach((fn) => fn.mockClear());
    ar.canActivate.mockReturnValue(true);
    vi.mocked(createSurfaceAr).mockClear();
    vi.mocked(isSurfaceSessionSupported).mockClear().mockResolvedValue(false);
  });
  afterEach(() => cleanup());

  async function readyButton(onStartInPage?: () => void): Promise<HTMLButtonElement> {
    render(<SurfaceArButton machine="CNC-02" tool="T07" onStartInPage={onStartInPage} />);
    const button = screen.getByRole<HTMLButtonElement>('button', { name: 'Place CNC-02 on a real surface in AR' });
    await waitFor(() => expect(button.disabled).toBe(false));
    return button;
  }

  it('prepares the lathe model with the fault label', async () => {
    await readyButton();
    const [, model, label] = vi.mocked(createSurfaceAr).mock.calls[0];
    expect(model.url).toBe('/models/lathe_cnc.glb');
    expect(label).toBe('CNC-02 · Insert wear T07');
  });

  it('opens native AR on tap when the phone supports it', async () => {
    fireEvent.click(await readyButton());
    expect(ar.activate).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('explains which phones work when native AR is unavailable', async () => {
    ar.canActivate.mockReturnValue(false);
    fireEvent.click(await readyButton());
    expect(ar.activate).not.toHaveBeenCalled();
    expect(screen.getByRole('status').textContent).toContain('iPhone (Safari) or an ARCore Android phone');
  });

  it('removes the viewer when unmounted', async () => {
    await readyButton();
    cleanup();
    expect(ar.dispose).toHaveBeenCalledTimes(1);
  });

  it('places the machine in the page with WebXR when the browser supports it', async () => {
    vi.mocked(isSurfaceSessionSupported).mockResolvedValue(true);
    const onStartInPage = vi.fn();
    fireEvent.click(await readyButton(onStartInPage));
    expect(onStartInPage).toHaveBeenCalledTimes(1);
    expect(createSurfaceAr).not.toHaveBeenCalled();
    expect(ar.activate).not.toHaveBeenCalled();
  });

  it('falls back to native AR when WebXR is not available', async () => {
    const onStartInPage = vi.fn();
    fireEvent.click(await readyButton(onStartInPage));
    expect(onStartInPage).not.toHaveBeenCalled();
    expect(ar.activate).toHaveBeenCalledTimes(1);
  });

  it('uses native AR without asking for WebXR when there is no in-page placement', async () => {
    vi.mocked(isSurfaceSessionSupported).mockResolvedValue(true);
    fireEvent.click(await readyButton());
    expect(isSurfaceSessionSupported).not.toHaveBeenCalled();
    expect(ar.activate).toHaveBeenCalledTimes(1);
  });
});
