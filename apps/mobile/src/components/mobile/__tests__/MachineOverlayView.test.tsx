import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import React from 'react';
import { render, screen, fireEvent, cleanup, act, waitFor } from '@testing-library/react';
import MachineOverlayView from '../MachineOverlayView';
import { MachineOverlay } from '../../../lib/ar/machineOverlay';
import { SurfaceSession, type SurfaceSessionCallbacks } from '../../../lib/ar/surfaceSession';

const overlay = { setState: vi.fn(), setScale: vi.fn(), rotateBy: vi.fn(), dispose: vi.fn() };

vi.mock('../../../lib/ar/machineOverlay', () => ({
  MachineOverlay: vi.fn(() => overlay),
  clampOverlayScale: (s: number) => Math.min(3, Math.max(0.5, s)),
}));

vi.mock('../../../lib/ar/surfaceAr', () => ({
  createSurfaceAr: vi.fn(() => new Promise(() => undefined)),
}));

const captured = { id: 'xr-frame' } as unknown as HTMLCanvasElement;
const session = {
  start: vi.fn(() => Promise.resolve()),
  stop: vi.fn(() => Promise.resolve()),
  dispose: vi.fn(),
  setState: vi.fn(),
  setScale: vi.fn(),
  rotateBy: vi.fn(),
  replace: vi.fn(),
  capture: vi.fn(() => Promise.resolve(captured)),
};
let sessionCallbacks: SurfaceSessionCallbacks = {};

vi.mock('../../../lib/ar/surfaceSession', () => ({
  isSurfaceSessionSupported: vi.fn(() => Promise.resolve(true)),
  SurfaceSession: vi.fn((_model: unknown, _card: unknown, callbacks: SurfaceSessionCallbacks) => {
    sessionCallbacks = callbacks;
    return session;
  }),
}));

describe('MachineOverlayView', () => {
  beforeEach(() => {
    Object.values(overlay).forEach((fn) => fn.mockClear());
    Object.values(session).forEach((fn) => fn.mockClear());
    session.start.mockImplementation(() => Promise.resolve());
    vi.mocked(SurfaceSession).mockClear();
    vi.mocked(MachineOverlay).mockClear();
    sessionCallbacks = {};
  });
  afterEach(() => cleanup());

  function layer(): HTMLElement {
    render(<MachineOverlayView machine="CNC-02" tool="T07" />);
    return screen.getByLabelText('Drag to turn the machine, pinch to resize it');
  }

  it('turns the machine with a one-finger drag', () => {
    const el = layer();
    fireEvent.pointerDown(el, { pointerId: 1, clientX: 100, clientY: 300 });
    fireEvent.pointerMove(el, { pointerId: 1, clientX: 150, clientY: 300 });
    fireEvent.pointerUp(el, { pointerId: 1 });
    expect(overlay.rotateBy).toHaveBeenCalledTimes(1);
    expect(overlay.rotateBy.mock.calls[0][0]).toBeCloseTo(50 * 0.012);
  });

  it('resizes with a two-finger pinch, clamped to 3x, without turning', () => {
    const el = layer();
    fireEvent.pointerDown(el, { pointerId: 1, clientX: 100, clientY: 300 });
    fireEvent.pointerDown(el, { pointerId: 2, clientX: 200, clientY: 300 });
    fireEvent.pointerMove(el, { pointerId: 2, clientX: 300, clientY: 300 });
    expect(overlay.setScale).toHaveBeenLastCalledWith(2);
    fireEvent.pointerMove(el, { pointerId: 2, clientX: 900, clientY: 300 });
    expect(overlay.setScale).toHaveBeenLastCalledWith(3);
    expect(overlay.rotateBy).not.toHaveBeenCalled();
  });

  it('switches between the fault and the repaired machine, and disposes on unmount', () => {
    layer();
    fireEvent.click(screen.getByRole('button', { name: /Fixed/ }));
    expect(overlay.setState).toHaveBeenLastCalledWith('fixed');
    expect(screen.getByRole('button', { name: /Fixed/ }).getAttribute('aria-pressed')).toBe('true');
    cleanup();
    expect(overlay.dispose).toHaveBeenCalled();
  });

  describe('surface AR (WebXR)', () => {
    function Harness({ onSurfaceChange }: { onSurfaceChange: (active: boolean) => void }): React.ReactElement {
      const rootRef = React.useRef<HTMLDivElement>(null);
      const captureRef = React.useRef<(() => Promise<HTMLCanvasElement | null>) | null>(null);
      return (
        <div ref={rootRef} data-testid="root">
          <MachineOverlayView
            machine="CNC-02"
            tool="T07"
            surfaceRootRef={rootRef}
            captureRef={captureRef}
            onSurfaceChange={onSurfaceChange}
          />
          <button type="button" onClick={() => void captureRef.current?.()}>
            capture
          </button>
        </div>
      );
    }

    async function placeOnSurface(onSurfaceChange = vi.fn()) {
      render(<Harness onSurfaceChange={onSurfaceChange} />);
      const button = screen.getByRole<HTMLButtonElement>('button', { name: 'Place CNC-02 on a real surface in AR' });
      await waitFor(() => expect(button.disabled).toBe(false));
      fireEvent.click(button);
      await act(async () => undefined);
      return onSurfaceChange;
    }

    it('starts WebXR on the Fix Live screen and swaps out the camera overlay', async () => {
      const onSurfaceChange = await placeOnSurface();
      expect(session.start).toHaveBeenCalledWith(screen.getByTestId('root'));
      expect(onSurfaceChange).toHaveBeenCalledWith(true);
      expect(overlay.dispose).toHaveBeenCalled();
      expect(screen.getByRole('status').textContent).toContain('find a desk or the floor');
    });

    it('guides the technician from finding a surface to placing and moving the machine', async () => {
      await placeOnSurface();
      act(() => sessionCallbacks.onHitChange?.(true));
      expect(screen.getByRole('status').textContent).toBe('Tap to place the machine here');
      act(() => sessionCallbacks.onPlaced?.());
      expect(screen.getByRole('status').textContent).toContain('Drag to turn');

      const layer = screen.getByLabelText('Drag to turn the machine, pinch to resize it');
      fireEvent.pointerDown(layer, { pointerId: 1, clientX: 100, clientY: 300 });
      fireEvent.pointerMove(layer, { pointerId: 1, clientX: 150, clientY: 300 });
      expect(session.rotateBy.mock.calls[0][0]).toBeCloseTo(50 * 0.012);
      fireEvent.click(screen.getByRole('button', { name: /Fixed/ }));
      expect(session.setState).toHaveBeenLastCalledWith('fixed');

      fireEvent.click(screen.getByRole('button', { name: /Move/ }));
      expect(session.replace).toHaveBeenCalledTimes(1);
      expect(screen.getByRole('status').textContent).toContain('find a desk or the floor');
    });

    it('hands camera frames from the AR session to Fix Live', async () => {
      await placeOnSurface();
      fireEvent.click(screen.getByRole('button', { name: 'capture' }));
      expect(session.capture).toHaveBeenCalledTimes(1);
    });

    it('keeps HUD taps from placing the machine, but lets taps on the scene through', async () => {
      await placeOnSurface();
      const hudTap = new Event('beforexrselect', { bubbles: true, cancelable: true });
      screen.getByRole('button', { name: /Exit AR/ }).dispatchEvent(hudTap);
      expect(hudTap.defaultPrevented).toBe(true);
      const sceneTap = new Event('beforexrselect', { bubbles: true, cancelable: true });
      screen.getByLabelText('Drag to turn the machine, pinch to resize it').dispatchEvent(sceneTap);
      expect(sceneTap.defaultPrevented).toBe(false);
    });

    it('returns to the camera overlay when AR ends', async () => {
      const onSurfaceChange = await placeOnSurface();
      fireEvent.click(screen.getByRole('button', { name: /Exit AR/ }));
      expect(session.stop).toHaveBeenCalledTimes(1);
      act(() => sessionCallbacks.onEnd?.());
      expect(session.dispose).toHaveBeenCalledTimes(1);
      expect(onSurfaceChange).toHaveBeenLastCalledWith(false);
      expect(vi.mocked(MachineOverlay)).toHaveBeenCalledTimes(2);
      expect(screen.getByRole('button', { name: 'Place CNC-02 on a real surface in AR' })).toBeTruthy();
    });

    it('says so and gives the camera back when the phone cannot start AR', async () => {
      session.start.mockImplementation(() => Promise.reject(new Error('NotSupportedError')));
      const onSurfaceChange = await placeOnSurface();
      expect(screen.getByRole('alert').textContent).toBe('Could not start AR on this phone.');
      expect(onSurfaceChange).toHaveBeenLastCalledWith(false);
    });

    it('ends AR when the 3D view closes', async () => {
      const onSurfaceChange = await placeOnSurface();
      cleanup();
      expect(session.dispose).toHaveBeenCalledTimes(1);
      expect(onSurfaceChange).toHaveBeenLastCalledWith(false);
    });
  });
});
