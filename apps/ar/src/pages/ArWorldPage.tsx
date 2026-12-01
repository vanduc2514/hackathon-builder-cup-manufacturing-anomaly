import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ArWorldEngine, isWebXrArSupported } from '../lib/arWorld';
import type { ArObjectType, ArPhase, ArSupport } from '../types/ar';

const OBJECTS: { type: ArObjectType; label: string }[] = [
  { type: 'robot', label: 'Robot' },
  { type: 'spindle', label: 'Spindle' },
  { type: 'cube', label: 'Cube' },
];

const SCALE_STEP = 0.2;
const SCALE_MIN = 0.4;
const SCALE_MAX = 3;

export default function ArWorldPage(): React.ReactElement {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const overlayRef = useRef<HTMLDivElement | null>(null);
  const engineRef = useRef<ArWorldEngine | null>(null);

  const [support, setSupport] = useState<ArSupport>('checking');
  const [phase, setPhase] = useState<ArPhase>('idle');
  const [objectType, setObjectType] = useState<ArObjectType>('robot');
  const [scale, setScale] = useState(1);
  const [hitValid, setHitValid] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const checkSupport = useCallback(async (): Promise<void> => {
    setSupport('checking');
    setSupport((await isWebXrArSupported()) ? 'supported' : 'unsupported');
  }, []);

  useEffect(() => {
    void checkSupport();
    return () => {
      engineRef.current?.dispose();
      engineRef.current = null;
    };
  }, [checkSupport]);

  const start = useCallback(async (): Promise<void> => {
    const host = hostRef.current;
    const overlay = overlayRef.current;
    if (!host || !overlay || engineRef.current) return;

    setError(null);
    setPhase('starting');

    const engine = new ArWorldEngine(host, overlay, {
      onHitChange: setHitValid,
      onPlace: () => setPhase('placed'),
      onSessionEnd: () => {
        engineRef.current = null;
        setPhase('idle');
        setHitValid(false);
      },
    });
    engineRef.current = engine;
    engine.setObjectType(objectType);
    engine.setScale(scale);

    try {
      await engine.start();
      setPhase('scanning');
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Unable to start the AR session.';
      await engine.stop();
      engineRef.current = null;
      setError(message);
      setPhase('error');
    }
  }, [objectType, scale]);

  const stop = useCallback(async (): Promise<void> => {
    const engine = engineRef.current;
    engineRef.current = null;
    if (engine) {
      await engine.stop();
    }
    setPhase('idle');
    setHitValid(false);
  }, []);

  const replace = useCallback((): void => {
    engineRef.current?.clearPlacement();
    setPhase('scanning');
    setHitValid(false);
  }, []);

  const changeObject = useCallback((next: ArObjectType): void => {
    setObjectType(next);
    engineRef.current?.setObjectType(next);
  }, []);

  const changeScale = useCallback((next: number): void => {
    const clamped = Math.min(SCALE_MAX, Math.max(SCALE_MIN, next));
    setScale(clamped);
    engineRef.current?.setScale(clamped);
  }, []);

  const inAr = phase === 'starting' || phase === 'scanning' || phase === 'placed';
  const sizeCm = Math.round(scale * 30);

  const statusText = (() => {
    if (phase === 'starting') return 'Starting AR';
    if (phase === 'placed') return 'Anchored';
    if (hitValid) return 'Surface found';
    return 'Scanning';
  })();

  return (
    <div className="ar-app">
      <div className="app-backdrop" />
      <div ref={hostRef} className="ar-canvas-host" />

      <div ref={overlayRef} className="ar-overlay">
        {!inAr && (
          <main className="ar-intro">
            <div className="ar-intro-card glass-card">
              <span className="ar-eyebrow">TRUE AR · WEBXR HIT-TEST</span>
              <h1 className="ar-intro-title">Place kAIzen objects in your world</h1>
              <p className="ar-intro-copy">
                Uses your camera and platform plane detection. Point at a desk or the floor,
                move the phone until a ring appears, then tap to anchor the object.
              </p>

              <div className={`ar-support is-${support}`}>
                <span className="material-symbols-outlined">
                  {support === 'supported'
                    ? 'check_circle'
                    : support === 'unsupported'
                      ? 'error'
                      : 'progress_activity'}
                </span>
                <span>
                  {support === 'checking' && 'Checking immersive AR support…'}
                  {support === 'supported' && 'Immersive AR is ready on this device.'}
                  {support === 'unsupported' &&
                    'This browser cannot start immersive AR. Use Chrome on an Android phone with ARCore. iOS Safari does not support WebXR AR.'}
                </span>
              </div>

              <div className="ar-intro-actions">
                <button
                  type="button"
                  className="ar-btn-primary"
                  onClick={() => void start()}
                  disabled={support !== 'supported'}
                >
                  <span className="material-symbols-outlined">view_in_ar</span>
                  <span>Start AR</span>
                </button>
                {support === 'unsupported' && (
                  <button type="button" className="ar-btn-ghost" onClick={() => void checkSupport()}>
                    Recheck
                  </button>
                )}
              </div>

              {error && <p className="ar-intro-error">{error}</p>}
            </div>
          </main>
        )}

        {inAr && (
          <>
            <header className="ar-hud-top">
              <div className="ar-brand">
                <span className="ar-brand-mark material-symbols-outlined">view_in_ar</span>
                <span className="ar-brand-name">kAIzen AR</span>
              </div>
              <span className={`ar-pill ${phase === 'placed' ? 'is-live' : ''}`}>
                <span className="ar-pill-dot" />
                {statusText}
              </span>
            </header>

            <div className="ar-hud-hint">
              {phase === 'starting' && 'Starting the camera…'}
              {phase === 'scanning' && (hitValid ? 'Tap the surface to place it' : 'Move your phone to find a surface')}
              {phase === 'placed' && 'Object anchored in the real world'}
            </div>

            <footer className="ar-hud-dock glass-card">
              <div className="ar-segmented" role="group" aria-label="AR object">
                {OBJECTS.map((item) => (
                  <button
                    key={item.type}
                    type="button"
                    className={`ar-seg-btn ${objectType === item.type ? 'is-active' : ''}`}
                    onClick={() => changeObject(item.type)}
                  >
                    {item.label}
                  </button>
                ))}
              </div>

              <div className="ar-dock-row">
                <div className="ar-stepper" role="group" aria-label="Object size">
                  <button
                    type="button"
                    className="ar-step-btn"
                    onClick={() => changeScale(scale - SCALE_STEP)}
                    aria-label="Smaller"
                  >
                    <span className="material-symbols-outlined">remove</span>
                  </button>
                  <span className="ar-step-value">{sizeCm} cm</span>
                  <button
                    type="button"
                    className="ar-step-btn"
                    onClick={() => changeScale(scale + SCALE_STEP)}
                    aria-label="Larger"
                  >
                    <span className="material-symbols-outlined">add</span>
                  </button>
                </div>

                {phase === 'placed' ? (
                  <button type="button" className="ar-btn-secondary" onClick={replace}>
                    <span className="material-symbols-outlined">my_location</span>
                    <span>Re-place</span>
                  </button>
                ) : (
                  <span className="ar-dock-note">Tap to anchor</span>
                )}

                <button type="button" className="ar-btn-ghost" onClick={() => void stop()}>
                  Exit
                </button>
              </div>
            </footer>
          </>
        )}
      </div>
    </div>
  );
}
