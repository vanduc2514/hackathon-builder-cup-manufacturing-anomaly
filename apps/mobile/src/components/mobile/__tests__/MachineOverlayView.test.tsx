import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import MachineOverlayView from '../MachineOverlayView';

const overlay = { setState: vi.fn(), setScale: vi.fn(), rotateBy: vi.fn(), dispose: vi.fn() };

vi.mock('../../../lib/ar/machineOverlay', () => ({
  MachineOverlay: vi.fn(() => overlay),
  clampOverlayScale: (s: number) => Math.min(3, Math.max(0.5, s)),
}));

vi.mock('../../../lib/ar/surfaceAr', () => ({
  createSurfaceAr: vi.fn(() => new Promise(() => undefined)),
}));

describe('MachineOverlayView', () => {
  beforeEach(() => Object.values(overlay).forEach((fn) => fn.mockClear()));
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
});
