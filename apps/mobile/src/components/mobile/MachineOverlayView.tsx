import React, { useEffect, useRef, useState } from 'react';
import { faultCard, faultModelFor } from '../../lib/ar/faultModels';
import { MachineOverlay, clampOverlayScale } from '../../lib/ar/machineOverlay';
import type { MachineState } from '../../lib/ar/machineScene';
import { SurfaceSession } from '../../lib/ar/surfaceSession';
import SurfaceArButton from './SurfaceArButton';

interface MachineOverlayViewProps {
  machine: string;
  tool?: string;
  /** Set to a function that renders the machine and returns its canvas, for camera frames. */
  snapshotRef?: React.MutableRefObject<(() => HTMLCanvasElement | null) | null>;
  /**
   * Fix Live screen shown over the AR passthrough (WebXR DOM overlay) while the machine is
   * placed on a surface. Without it, "Place on surface" only offers the native AR viewer.
   */
  surfaceRootRef?: React.RefObject<HTMLElement>;
  /** Set while surface AR runs: the camera image with the placed machine, for camera frames. */
  captureRef?: React.MutableRefObject<(() => Promise<HTMLCanvasElement | null>) | null>;
  /** Surface AR started (true; release the camera now) or ended (false). */
  onSurfaceChange?: (active: boolean) => void;
  /** The technician switched the machine between its fault and repaired (fixed) state. */
  onStateChange?: (state: MachineState) => void;
}

type SurfacePhase = 'searching' | 'ready' | 'placed';

/** Radians the machine turns per pixel of horizontal drag. */
const ROTATE_PER_PX = 0.012;

/** Taps on these Fix Live controls must not place the machine while surface AR runs. */
const HUD_SELECTOR =
  'button, input, textarea, a, form, .m-cam-top, .m-cam-step, .m-transcript, .m-cam-controls, .m-sheet, .m-ar-state, .m-surface-bar';

const PHASE_HINT: Record<SurfacePhase, string> = {
  searching: 'Move the phone slowly to find a desk or the floor',
  ready: 'Tap to place the machine here',
  placed: 'Drag to turn · pinch to resize',
};

/**
 * The broken machine in 3D over the live camera feed. One finger turns it, two fingers resize
 * it; the chip switches between the fault and the repaired machine. "Place on surface" anchors it
 * on a real desk or floor: in-page WebXR where the browser supports it (the Fix Live HUD stays on
 * screen as the DOM overlay), otherwise the phone's native AR viewer. The HUD above stays usable
 * because it sits on top of this layer.
 */
export default function MachineOverlayView({
  machine,
  tool,
  snapshotRef,
  surfaceRootRef,
  captureRef,
  onSurfaceChange,
  onStateChange,
}: MachineOverlayViewProps): React.ReactElement {
  const hostRef = useRef<HTMLDivElement>(null);
  const overlayRef = useRef<MachineOverlay | null>(null);
  const surfaceRef = useRef<SurfaceSession | null>(null);
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const pinchStart = useRef<{ distance: number; scale: number } | null>(null);
  const scaleRef = useRef(1);
  const stateRef = useRef<MachineState>('fault');
  const onSurfaceChangeRef = useRef(onSurfaceChange);
  onSurfaceChangeRef.current = onSurfaceChange;
  const [state, setState] = useState<MachineState>('fault');
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [surface, setSurface] = useState<SurfacePhase | null>(null);
  const surfaceOn = surface !== null;

  // The camera overlay; while surface AR runs, the AR session draws the machine instead.
  useEffect(() => {
    const host = hostRef.current;
    if (!host || surfaceOn) return undefined;
    let overlay: MachineOverlay;
    try {
      overlay = new MachineOverlay(host, faultModelFor(machine), faultCard(machine, tool), {
        onLoaded: () => setLoaded(true),
        onError: setError,
      });
    } catch {
      setError('3D view is not available in this browser.');
      return undefined;
    }
    overlay.setScale(scaleRef.current);
    overlay.setState(stateRef.current);
    overlayRef.current = overlay;
    if (snapshotRef) snapshotRef.current = () => overlay.snapshot();
    return () => {
      if (snapshotRef) snapshotRef.current = null;
      overlay.dispose();
      overlayRef.current = null;
    };
  }, [machine, tool, snapshotRef, surfaceOn]);

  // Ends surface AR when the view goes away (AR toggled off, Fix Live closed).
  useEffect(
    () => () => {
      const session = surfaceRef.current;
      surfaceRef.current = null;
      if (session) {
        session.dispose();
        if (captureRef) captureRef.current = null;
        onSurfaceChangeRef.current?.(false);
      }
    },
    [captureRef],
  );

  // While surface AR runs, taps on the HUD stay HUD taps instead of placing the machine.
  useEffect(() => {
    const root = surfaceRootRef?.current;
    if (!surfaceOn || !root) return undefined;
    const guard = (event: Event) => {
      const target = event.target as Element | null;
      if (target?.closest?.(HUD_SELECTOR)) event.preventDefault();
    };
    root.addEventListener('beforexrselect', guard);
    return () => root.removeEventListener('beforexrselect', guard);
  }, [surfaceOn, surfaceRootRef]);

  const endSurface = (session: SurfaceSession) => {
    if (surfaceRef.current !== session) return;
    surfaceRef.current = null;
    session.dispose();
    if (captureRef) captureRef.current = null;
    setSurface(null);
    onSurfaceChangeRef.current?.(false);
  };

  /** Runs from the "Place on surface" tap: the session request needs that user activation. */
  const startSurface = () => {
    const root = surfaceRootRef?.current;
    if (!root || surfaceRef.current) return;
    const session: SurfaceSession = new SurfaceSession(faultModelFor(machine), faultCard(machine, tool), {
      onHitChange: (onSurface) =>
        setSurface((phase) => (phase === 'placed' ? phase : onSurface ? 'ready' : 'searching')),
      onPlaced: () => setSurface('placed'),
      onError: setError,
      onEnd: () => endSurface(session),
    });
    session.setState(stateRef.current);
    session.setScale(scaleRef.current);
    surfaceRef.current = session;
    onSurfaceChangeRef.current?.(true);
    session
      .start(root)
      .then(() => {
        if (captureRef && surfaceRef.current === session) captureRef.current = () => session.capture();
      })
      .catch(() => {
        endSurface(session);
        setError('Could not start AR on this phone.');
      });
    setError(null);
    setSurface('searching');
  };

  const changeState = (next: MachineState) => {
    setState(next);
    stateRef.current = next;
    overlayRef.current?.setState(next);
    surfaceRef.current?.setState(next);
    onStateChange?.(next);
  };

  const rotateBy = (radians: number) => {
    overlayRef.current?.rotateBy(radians);
    surfaceRef.current?.rotateBy(radians);
  };

  const setScale = (scale: number) => {
    scaleRef.current = scale;
    overlayRef.current?.setScale(scale);
    surfaceRef.current?.setScale(scale);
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
      rotateBy((point.x - last.x) * ROTATE_PER_PX);
    } else if (pointers.current.size === 2 && pinchStart.current && pinchStart.current.distance > 0) {
      const [a, b] = [...pointers.current.values()];
      setScale(
        clampOverlayScale((pinchStart.current.scale * Math.hypot(a.x - b.x, a.y - b.y)) / pinchStart.current.distance),
      );
    }
  };

  const onPointerEnd = (e: React.PointerEvent<HTMLDivElement>) => {
    pointers.current.delete(e.pointerId);
    if (pointers.current.size < 2) pinchStart.current = null;
  };

  const status = error ?? (surface ? PHASE_HINT[surface] : loaded ? null : 'Loading 3D model…');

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
      {surfaceOn ? (
        <div className="m-surface-bar" role="group" aria-label="Surface AR">
          {surface === 'placed' && (
            <button
              type="button"
              className="m-surface-ar m-glass-dark"
              onClick={() => {
                surfaceRef.current?.replace();
                setSurface('searching');
              }}
              id="m-live-surface-move"
            >
              <span className="material-symbols-outlined">open_with</span>
              Move
            </button>
          )}
          <button
            type="button"
            className="m-surface-ar m-glass-dark"
            onClick={() => void surfaceRef.current?.stop()}
            id="m-live-surface-exit"
          >
            <span className="material-symbols-outlined">close</span>
            Exit AR
          </button>
        </div>
      ) : (
        <SurfaceArButton machine={machine} tool={tool} onStartInPage={surfaceRootRef ? startSurface : undefined} />
      )}
      {status && (
        <div
          className={`m-hint-pill m-glass-dark ${surface && !error ? 'm-surface-status' : 'm-ar-status'}`}
          role={error ? 'alert' : 'status'}
        >
          {status}
        </div>
      )}
    </>
  );
}
