import React, { useEffect, useRef, useState } from 'react';
import { faultLabel, faultModelFor } from '../../lib/ar/faultModels';
import { MachineOverlay, clampOverlayScale } from '../../lib/ar/machineOverlay';
import type { MachineState } from '../../lib/ar/machineScene';
import SurfaceArButton from './SurfaceArButton';

interface MachineOverlayViewProps {
  machine: string;
  tool?: string;
  /** Set to a function that renders the machine and returns its canvas, for camera frames. */
  snapshotRef?: React.MutableRefObject<(() => HTMLCanvasElement | null) | null>;
}

/** Radians the machine turns per pixel of horizontal drag. */
const ROTATE_PER_PX = 0.012;

/**
 * The broken machine in 3D over the live camera feed. One finger turns it, two fingers resize
 * it; the chip switches between the fault and the repaired machine. "Place on surface" opens the
 * same machine in the phone's native AR viewer, anchored to a real desk or floor. The HUD above
 * stays usable because it sits on top of this layer.
 */
export default function MachineOverlayView({ machine, tool, snapshotRef }: MachineOverlayViewProps): React.ReactElement {
  const hostRef = useRef<HTMLDivElement>(null);
  const overlayRef = useRef<MachineOverlay | null>(null);
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const pinchStart = useRef<{ distance: number; scale: number } | null>(null);
  const scaleRef = useRef(1);
  const [state, setState] = useState<MachineState>('fault');
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return undefined;
    let overlay: MachineOverlay;
    try {
      overlay = new MachineOverlay(host, faultModelFor(machine), faultLabel(machine, tool), {
        onLoaded: () => setLoaded(true),
        onError: setError,
      });
    } catch {
      setError('3D view is not available in this browser.');
      return undefined;
    }
    overlay.setScale(scaleRef.current);
    overlayRef.current = overlay;
    if (snapshotRef) snapshotRef.current = () => overlay.snapshot();
    return () => {
      if (snapshotRef) snapshotRef.current = null;
      overlay.dispose();
      overlayRef.current = null;
    };
  }, [machine, tool, snapshotRef]);

  const changeState = (next: MachineState) => {
    setState(next);
    overlayRef.current?.setState(next);
  };

  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    e.currentTarget.setPointerCapture?.(e.pointerId);
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.current.size === 2) {
      const [a, b] = [...pointers.current.values()];
      pinchStart.current = { distance: Math.hypot(a.x - b.x, a.y - b.y), scale: scaleRef.current };
    }
  };

  const onPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const last = pointers.current.get(e.pointerId);
    if (!last) return;
    const point = { x: e.clientX, y: e.clientY };
    pointers.current.set(e.pointerId, point);
    if (pointers.current.size === 1) {
      overlayRef.current?.rotateBy((point.x - last.x) * ROTATE_PER_PX);
    } else if (pointers.current.size === 2 && pinchStart.current && pinchStart.current.distance > 0) {
      const [a, b] = [...pointers.current.values()];
      const next = clampOverlayScale((pinchStart.current.scale * Math.hypot(a.x - b.x, a.y - b.y)) / pinchStart.current.distance);
      scaleRef.current = next;
      overlayRef.current?.setScale(next);
    }
  };

  const onPointerEnd = (e: React.PointerEvent<HTMLDivElement>) => {
    pointers.current.delete(e.pointerId);
    if (pointers.current.size < 2) pinchStart.current = null;
  };

  return (
    <>
      <div ref={hostRef} className="m-ar-layer" aria-hidden />
      <div
        className="m-ar-gesture"
        aria-label="Drag to turn the machine, pinch to resize it"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerEnd}
        onPointerCancel={onPointerEnd}
      />
      <div className="m-ar-state m-glass-dark" role="group" aria-label="Machine state">
        {(['fault', 'fixed'] as MachineState[]).map((s) => (
          <button
            key={s}
            type="button"
            className={`${s} ${state === s ? 'on' : ''}`}
            aria-pressed={state === s}
            onClick={() => changeState(s)}
          >
            <span className="material-symbols-outlined ms-fill">{s === 'fault' ? 'warning' : 'check_circle'}</span>
            {s === 'fault' ? 'Fault' : 'Fixed'}
          </button>
        ))}
      </div>
      <SurfaceArButton machine={machine} tool={tool} />
      {(!loaded || error) && (
        <div className="m-hint-pill m-glass-dark m-ar-status" role={error ? 'alert' : 'status'}>
          {error ?? 'Loading 3D model…'}
        </div>
      )}
    </>
  );
}
