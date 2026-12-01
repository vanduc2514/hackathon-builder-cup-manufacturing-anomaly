import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ArSession, MachinePreview, isWebXrArSupported } from '../../lib/ar/arEngine';
import { faultLabel, faultModelFor } from '../../lib/ar/faultModels';
import type { MachineState } from '../../lib/ar/machineScene';

interface MobileArViewProps {
  machine: string;
  tool?: string;
  onExit: () => void;
}

type Support = 'checking' | 'supported' | 'unsupported';
type Phase = 'preview' | 'starting' | 'scanning' | 'placed';

const SCALE_STEP = 0.25;
const SCALE_MIN = 0.5;
const SCALE_MAX = 3;

/**
 * The broken machine in 3D. On Android Chrome with ARCore it is placed on a real desk or floor
 * with WebXR (tap the surface to anchor it); elsewhere it shows as an orbitable preview. The
 * Fault / Fixed toggle shows the machine before and after the repair.
 */
export default function MobileArView({ machine, tool, onExit }: MobileArViewProps): React.ReactElement {
  const model = faultModelFor(machine);
  const label = faultLabel(machine, tool);
  const previewHostRef = useRef<HTMLDivElement>(null);
  const xrHostRef = useRef<HTMLDivElement>(null);
  const overlayRef = useRef<HTMLDivElement>(null);
  const previewRef = useRef<MachinePreview | null>(null);
  const sessionRef = useRef<ArSession | null>(null);

  const [support, setSupport] = useState<Support>('checking');
  const [phase, setPhase] = useState<Phase>('preview');
  const [state, setState] = useState<MachineState>('fault');
  const [scale, setScale] = useState(1);
  const [hitValid, setHitValid] = useState(false);
  const [modelReady, setModelReady] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const stateRef = useRef(state);
  stateRef.current = state;

  useEffect(() => {
    let cancelled = false;
    void isWebXrArSupported().then((ok) => {
      if (!cancelled) setSupport(ok ? 'supported' : 'unsupported');
    });
    return () => {
      cancelled = true;
    };
  }, []);

  // The preview only runs outside the AR session (one WebGL scene at a time).
  useEffect(() => {
    const host = previewHostRef.current;
    if (phase !== 'preview' || !host) return undefined;
    let preview: MachinePreview;
    try {
      preview = new MachinePreview(host, model, label, {
        onLoaded: () => setModelReady(true),
        onError: setError,
      });
    } catch {
      setError('3D preview is not available in this browser.');
      return undefined;
    }
    preview.setState(stateRef.current);
    previewRef.current = preview;
    return () => {
      preview.dispose();
      previewRef.current = null;
    };
  }, [phase, model, label]);

  useEffect(
    () => () => {
      void sessionRef.current?.stop();
      sessionRef.current = null;
    },
    [],
  );

  const changeState = (next: MachineState) => {
    setState(next);
    previewRef.current?.setState(next);
    sessionRef.current?.setState(next);
  };

  const changeScale = (next: number) => {
    const clamped = Math.min(SCALE_MAX, Math.max(SCALE_MIN, next));
    setScale(clamped);
    sessionRef.current?.setScale(clamped);
  };

  const startAr = useCallback(async () => {
    const host = xrHostRef.current;
    const overlay = overlayRef.current;
    if (!host || !overlay || sessionRef.current) return;
    setError(null);
    setPhase('starting');
    const session = new ArSession(host, overlay, model, label, {
      onError: setError,
      onHitChange: setHitValid,
      onPlace: () => setPhase('placed'),
      onSessionEnd: () => {
        sessionRef.current = null;
        setHitValid(false);
        setPhase('preview');
      },
    });
    sessionRef.current = session;
    session.setState(stateRef.current);
    session.setScale(scale);
    try {
      await session.start();
      setPhase('scanning');
    } catch (err) {
      await session.stop();
      setError(err instanceof Error ? err.message : 'Could not start AR.');
    }
  }, [model, label, scale]);

  const exitAr = () => {
    void sessionRef.current?.stop();
  };

  const replace = () => {
    sessionRef.current?.clearPlacement();
    setPhase('scanning');
  };

  const inAr = phase !== 'preview';
  const stateToggle = (
    <div className="m-ar-toggle" role="group" aria-label="Machine state">
      {(['fault', 'fixed'] as MachineState[]).map((s) => (
        <button
          key={s}
          type="button"
          className={`${state === s ? 'on' : ''} ${s}`}
          aria-pressed={state === s}
          onClick={() => changeState(s)}
        >
          <span className="material-symbols-outlined ms-fill">{s === 'fault' ? 'warning' : 'check_circle'}</span>
          {s === 'fault' ? 'Fault' : 'Fixed'}
        </button>
      ))}
    </div>
  );

  return (
    <div className="m-ar">
      <div ref={xrHostRef} className="m-ar-xr-host" />
      <div ref={overlayRef} className={`m-ar-overlay ${inAr ? 'in-ar' : ''}`}>
        {!inAr && (
          <>
            <div ref={previewHostRef} className="m-ar-preview" aria-label={`3D model of ${machine}`} role="img" />
            {!modelReady && !error && <div className="m-ar-loading">Loading 3D model…</div>}
          </>
        )}

        <div className="m-cam-top">
          <button
            className="m-iconbtn dark"
            onClick={inAr ? exitAr : onExit}
            aria-label={inAr ? 'Exit AR' : 'Back to repair'}
            id="m-ar-back"
          >
            <span className="material-symbols-outlined">{inAr ? 'close' : 'arrow_back_ios_new'}</span>
          </button>
          <div className="m-cam-title m-glass-dark">
            <span className="m-dot pulse" style={{ color: state === 'fault' ? 'var(--red)' : 'var(--green)' }} />
            <span className="t">
              {phase === 'preview' && `3D · ${machine}`}
              {phase === 'starting' && 'Starting AR…'}
              {phase === 'scanning' && (hitValid ? 'Surface found' : 'Scanning…')}
              {phase === 'placed' && `Anchored · ${machine}`}
            </span>
          </div>
          <span className="m-chip dark" style={{ height: 30 }}>
            AR
          </span>
        </div>

        {inAr && (
          <div className="m-hint-pill m-glass-dark m-ar-hint">
            <span className="material-symbols-outlined">{phase === 'placed' ? 'view_in_ar' : 'pan_tool_alt'}</span>
            {phase === 'starting' && 'Starting the camera…'}
            {phase === 'scanning' && (hitValid ? 'Tap the surface to place the machine' : 'Move your phone slowly over a desk or the floor')}
            {phase === 'placed' && 'Walk around the machine to inspect the fault'}
          </div>
        )}

        <div className="m-ar-dock m-glass-light-on-dark">
          {stateToggle}
          {inAr ? (
            <div className="m-ar-row">
              <div className="m-ar-stepper" role="group" aria-label="Model size">
                <button type="button" onClick={() => changeScale(scale - SCALE_STEP)} aria-label="Smaller">
                  <span className="material-symbols-outlined">remove</span>
                </button>
                <span className="m-mono">{Math.round(model.footprintM * scale * 100)} cm</span>
                <button type="button" onClick={() => changeScale(scale + SCALE_STEP)} aria-label="Larger">
                  <span className="material-symbols-outlined">add</span>
                </button>
              </div>
              <button className="m-btn xs glass" onClick={replace} disabled={phase !== 'placed'}>
                <span className="material-symbols-outlined">my_location</span>
                Re-place
              </button>
            </div>
          ) : (
            <>
              <p className="m-ar-note">
                {support === 'checking' && 'Checking AR support…'}
                {support === 'supported' && 'Place the machine on a real desk or floor.'}
                {support === 'unsupported' &&
                  'AR needs Chrome on an ARCore Android phone (iOS Safari has no WebXR). Drag to rotate the 3D view.'}
              </p>
              <button
                className="m-btn accent"
                onClick={() => void startAr()}
                disabled={support !== 'supported'}
                id="m-ar-start"
              >
                <span className="material-symbols-outlined">view_in_ar</span>
                Place in AR
              </button>
              <p className="m-ar-credit">
                Model: “{model.attribution.title}” by {model.attribution.author}, {model.attribution.license}
              </p>
            </>
          )}
          {error && (
            <p className="m-ar-error" role="alert">
              {error}
            </p>
          )}
        </div>
      </div>
    </div>
  );
}
