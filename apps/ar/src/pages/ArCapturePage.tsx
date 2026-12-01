import React, { useCallback, useEffect, useRef, useState } from 'react';
import NavBar, { type ArRoute } from '../components/NavBar';
import {
  ArCompositorEngine,
  DEFAULT_AR_POSE,
  captureCompressedScreenshot,
} from '../lib/arScene';
import {
  appendArLog,
  appendArScreenshot,
  clearArStorage,
  formatBytes,
} from '../lib/storage';
import { ArSinkPublisher } from '../lib/streamSink';
import type {
  ArLogEntry,
  ArObjectType,
  CameraFacing,
  SinkConnectionState,
  SinkTelemetryAck,
  WebRtcState,
} from '../types/ar';

interface ArCapturePageProps {
  onNavigate: (route: ArRoute) => void;
}

const SNAPSHOT_INTERVAL_MS = 5000;
const STREAM_ID_DEFAULT = 'kaizen-ar-live';

function initialCanvasDimensions(): { width: number; height: number } {
  if (typeof window === 'undefined') return { width: 720, height: 1280 };
  return window.innerHeight >= window.innerWidth
    ? { width: 720, height: 1280 }
    : { width: 1280, height: 720 };
}

export default function ArCapturePage({ onNavigate }: ArCapturePageProps): React.ReactElement {
  const compositeCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const cameraVideoRef = useRef<HTMLVideoElement | null>(null);
  const pipVideoRef = useRef<HTMLVideoElement | null>(null);

  const engineRef = useRef<ArCompositorEngine | null>(null);
  const cameraStreamRef = useRef<MediaStream | null>(null);
  const capturedStreamRef = useRef<MediaStream | null>(null);
  const publisherRef = useRef<ArSinkPublisher | null>(null);
  const rafRef = useRef<number | null>(null);
  const snapshotTimerRef = useRef<number | null>(null);
  const countdownTimerRef = useRef<number | null>(null);

  const dragStateRef = useRef<{
    active: boolean;
    lastX: number;
    lastY: number;
    startX: number;
    startY: number;
    moved: boolean;
    pinchDist: number | null;
  }>({
    active: false,
    lastX: 0,
    lastY: 0,
    startX: 0,
    startY: 0,
    moved: false,
    pinchDist: null,
  });
  const pointersRef = useRef<Map<number, { x: number; y: number }>>(new Map());
  const recenterOnOrientationRef = useRef(false);

  const fpsCounterRef = useRef<{ frames: number; lastStamp: number; fps: number }>({
    frames: 0,
    lastStamp: performance.now(),
    fps: 0,
  });
  const startTimeRef = useRef<number>(Date.now());
  const bytesStreamedRef = useRef<number>(0);
  const chunksSentRef = useRef<number>(0);
  const sinkStateRef = useRef<SinkConnectionState>('idle');
  const webrtcStateRef = useRef<WebRtcState>('idle');
  const arObjectRef = useRef<ArObjectType>('robot');

  const [streamId, setStreamId] = useState<string>(STREAM_ID_DEFAULT);
  const [arObject, setArObject] = useState<ArObjectType>('robot');
  const [facing, setFacing] = useState<CameraFacing>('environment');
  const [videoActive, setVideoActive] = useState(false);
  const [gyroEnabled, setGyroEnabled] = useState(false);
  const [showNativePip, setShowNativePip] = useState(true);
  const [sinkState, setSinkState] = useState<SinkConnectionState>('idle');
  const [webrtcState, setWebrtcState] = useState<WebRtcState>('idle');
  const [fps, setFps] = useState(0);
  const [bytesSent, setBytesSent] = useState(0);
  const [chunksSent, setChunksSent] = useState(0);
  const [ackInfo, setAckInfo] = useState<SinkTelemetryAck | null>(null);
  const [screenshotCount, setScreenshotCount] = useState(0);
  const [nextSnapshotSec, setNextSnapshotSec] = useState(5);
  const [hasPlaced, setHasPlaced] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [recentLogs, setRecentLogs] = useState<ArLogEntry[]>([]);
  const [canvasDims] = useState(initialCanvasDimensions);

  sinkStateRef.current = sinkState;
  webrtcStateRef.current = webrtcState;
  arObjectRef.current = arObject;

  const pushLog = useCallback(
    (
      category: ArLogEntry['category'],
      message: string,
      level: ArLogEntry['level'] = 'info',
      meta?: Record<string, string | number | boolean>,
    ) => {
      const elapsedSec = videoActive
        ? Math.max(0, Math.round((Date.now() - startTimeRef.current) / 1000))
        : 0;
      const entry = appendArLog(category, message, level, elapsedSec, meta);
      setRecentLogs((prev) => [entry, ...prev].slice(0, 6));
    },
    [videoActive],
  );

  // Clean localStorage every time the user accesses the AR webapp (/).
  useEffect(() => {
    const session = clearArStorage(STREAM_ID_DEFAULT);
    const cleanedLog = appendArLog(
      'STORAGE',
      `LocalStorage cleaned on webapp access (session ${session.sessionId})`,
      'info',
      0,
      { path: session.path },
    );
    setRecentLogs([cleanedLog]);
    setScreenshotCount(0);
  }, []);

  // Initialize Three.js AR compositor + animation loop.
  useEffect(() => {
    const engine = new ArCompositorEngine(canvasDims.width, canvasDims.height);
    engineRef.current = engine;

    const renderLoop = (): void => {
      const canvas = compositeCanvasRef.current;
      if (canvas) {
        engine.compositeFrame(cameraVideoRef.current, canvas, facing === 'user');
      }

      const counter = fpsCounterRef.current;
      counter.frames += 1;
      const now = performance.now();
      if (now - counter.lastStamp >= 1000) {
        counter.fps = Math.round((counter.frames * 1000) / (now - counter.lastStamp));
        counter.frames = 0;
        counter.lastStamp = now;
        setFps(counter.fps);
      }

      rafRef.current = window.requestAnimationFrame(renderLoop);
    };

    rafRef.current = window.requestAnimationFrame(renderLoop);
    return () => {
      if (rafRef.current !== null) window.cancelAnimationFrame(rafRef.current);
      engine.dispose();
      engineRef.current = null;
    };
  }, [canvasDims.height, canvasDims.width, facing]);

  // Sync 3D object selection into engine.
  useEffect(() => {
    engineRef.current?.setObjectType(arObject);
    if (videoActive) {
      pushLog('AR', `Switched 3D AR object to '${arObject}'`);
    }
  }, [arObject, pushLog, videoActive]);

  // DeviceOrientation AR tracking when enabled.
  useEffect(() => {
    if (!gyroEnabled) {
      engineRef.current?.setGyroOffset(0, 0);
      return;
    }

    let baseAlpha: number | null = null;
    const DEG = Math.PI / 180;

    const onOrientation = (ev: DeviceOrientationEvent): void => {
      if (ev.alpha === null || ev.beta === null) return;
      if (baseAlpha === null) baseAlpha = ev.alpha;

      // alpha follows the compass heading; beta is the device tilt where 90 is
      // upright, so (beta - 90) is the real downward camera pitch.
      const yaw = (((ev.alpha - baseAlpha + 540) % 360) - 180) * DEG;
      const pitch = (ev.beta - 90) * DEG;
      engineRef.current?.setGyroOffset(yaw, pitch);

      if (recenterOnOrientationRef.current) {
        recenterOnOrientationRef.current = false;
        engineRef.current?.placeDefault();
        setHasPlaced(false);
      }
    };

    window.addEventListener('deviceorientation', onOrientation);
    return () => {
      window.removeEventListener('deviceorientation', onOrientation);
    };
  }, [gyroEnabled]);

  const stopSession = useCallback(
    (logReason = 'AR video stream stopped by user'): void => {
      if (snapshotTimerRef.current !== null) {
        window.clearInterval(snapshotTimerRef.current);
        snapshotTimerRef.current = null;
      }
      if (countdownTimerRef.current !== null) {
        window.clearInterval(countdownTimerRef.current);
        countdownTimerRef.current = null;
      }
      if (publisherRef.current) {
        publisherRef.current.stop();
        publisherRef.current = null;
      }
      if (capturedStreamRef.current) {
        capturedStreamRef.current.getTracks().forEach((t) => t.stop());
        capturedStreamRef.current = null;
      }
      if (cameraStreamRef.current) {
        cameraStreamRef.current.getTracks().forEach((t) => t.stop());
        cameraStreamRef.current = null;
      }
      if (cameraVideoRef.current) {
        cameraVideoRef.current.srcObject = null;
      }
      if (pipVideoRef.current) {
        pipVideoRef.current.srcObject = null;
      }

      setVideoActive(false);
      setSinkState('idle');
      setWebrtcState('idle');
      setNextSnapshotSec(5);

      const elapsed = Math.max(0, Math.round((Date.now() - startTimeRef.current) / 1000));
      const entry = appendArLog('STREAM', logReason, 'info', elapsed, {
        bytesSent: bytesStreamedRef.current,
        chunksSent: chunksSentRef.current,
      });
      setRecentLogs((prev) => [entry, ...prev].slice(0, 6));
    },
    [],
  );

  // Clean up camera/stream on unmount.
  useEffect(() => {
    return () => {
      if (snapshotTimerRef.current !== null) window.clearInterval(snapshotTimerRef.current);
      if (countdownTimerRef.current !== null) window.clearInterval(countdownTimerRef.current);
      publisherRef.current?.stop();
      capturedStreamRef.current?.getTracks().forEach((t) => t.stop());
      cameraStreamRef.current?.getTracks().forEach((t) => t.stop());
    };
  }, []);

  const recordVerificationSnapshot = useCallback((): void => {
    const canvas = compositeCanvasRef.current;
    if (!canvas) return;

    const elapsedSec = Math.max(1, Math.round((Date.now() - startTimeRef.current) / 1000));
    const dataUrl = captureCompressedScreenshot(canvas, 480);
    if (!dataUrl) return;

    const resolution = `${canvas.width}x${canvas.height}`;
    const currentFps = fpsCounterRef.current.fps || 30;
    const { evictedCount } = appendArScreenshot({
      timestamp: new Date().toISOString(),
      elapsedSec,
      arObject: arObjectRef.current,
      fps: currentFps,
      resolution,
      bytesStreamed: bytesStreamedRef.current,
      chunksSent: chunksSentRef.current,
      sinkState: sinkStateRef.current,
      webrtcState: webrtcStateRef.current,
      dataUrl,
    });

    setScreenshotCount((n) => n + 1);
    publisherRef.current?.sendSnapshotTelemetry(elapsedSec, dataUrl);

    const logEntry = appendArLog(
      'SNAPSHOT',
      `5s AR verification screenshot saved (${resolution}, ${formatBytes(bytesStreamedRef.current)} streamed)`,
      evictedCount > 0 ? 'warn' : 'info',
      elapsedSec,
      {
        arObject: arObjectRef.current,
        fps: currentFps,
        chunksSent: chunksSentRef.current,
        evictedOldest: evictedCount,
      },
    );
    setRecentLogs((prev) => [logEntry, ...prev].slice(0, 6));
  }, []);

  const startVideoAndAr = useCallback(
    async (targetFacing: CameraFacing = facing): Promise<void> => {
      setErrorMsg(null);
      if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
        const msg = 'Camera API unavailable. Open this webapp over HTTPS on a mobile browser.';
        setErrorMsg(msg);
        appendArLog('CAMERA', msg, 'error', 0);
        return;
      }

      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: {
            facingMode: { ideal: targetFacing },
            width: { ideal: 1280 },
            height: { ideal: 720 },
          },
          audio: false,
        });

        cameraStreamRef.current = stream;
        const videoEl = cameraVideoRef.current;
        if (videoEl) {
          videoEl.srcObject = stream;
          await videoEl.play();
        }

        const canvas = compositeCanvasRef.current;
        if (!canvas || typeof canvas.captureStream !== 'function') {
          throw new Error('canvas.captureStream() is not supported in this browser.');
        }

        const compositeStream = canvas.captureStream(30);
        capturedStreamRef.current = compositeStream;
        if (pipVideoRef.current) {
          pipVideoRef.current.srcObject = compositeStream;
          await pipVideoRef.current.play().catch(() => undefined);
        }

        startTimeRef.current = Date.now();
        bytesStreamedRef.current = 0;
        chunksSentRef.current = 0;
        setBytesSent(0);
        setChunksSent(0);
        setAckInfo(null);
        setVideoActive(true);
        engineRef.current?.placeDefault();
        setHasPlaced(false);
        setNextSnapshotSec(5);

        const trackSettings = stream.getVideoTracks()[0]?.getSettings();
        const camEntry = appendArLog(
          'CAMERA',
          `Camera started (${targetFacing}, ${trackSettings?.width ?? '?'}x${trackSettings?.height ?? '?'}) + 3D AR '${arObjectRef.current}'`,
          'info',
          0,
        );
        setRecentLogs((prev) => [camEntry, ...prev].slice(0, 6));

        const placeEntry = appendArLog(
          'AR',
          'Point at the desk and tap the surface to anchor the 3D object',
          'info',
          0,
        );
        setRecentLogs((prev) => [placeEntry, ...prev].slice(0, 6));

        // Android delivers orientation events without a permission prompt, so
        // enable device-motion tracking automatically for a world-locked feel.
        if (typeof DeviceOrientationEvent !== 'undefined') {
          const orientationCtor = DeviceOrientationEvent as unknown as {
            requestPermission?: unknown;
          };
          if (typeof orientationCtor.requestPermission !== 'function') {
            engineRef.current?.updatePose({ yaw: 0, pitch: 0 });
            recenterOnOrientationRef.current = true;
            setGyroEnabled(true);
          }
        }

        const cleanId = streamId.trim() || STREAM_ID_DEFAULT;
        const publisher = new ArSinkPublisher(cleanId, compositeStream, {
          onSinkState: setSinkState,
          onWebRtcState: setWebrtcState,
          onAck: setAckInfo,
          onChunkSent: (totalBytes, totalChunks) => {
            bytesStreamedRef.current = totalBytes;
            chunksSentRef.current = totalChunks;
            setBytesSent(totalBytes);
            setChunksSent(totalChunks);
          },
          onLog: (cat, msg, lvl = 'info') => {
            const elapsed = Math.max(0, Math.round((Date.now() - startTimeRef.current) / 1000));
            const entry = appendArLog(cat, msg, lvl, elapsed);
            setRecentLogs((prev) => [entry, ...prev].slice(0, 6));
          },
        });
        publisherRef.current = publisher;
        publisher.start({
          width: canvas.width,
          height: canvas.height,
          fps: 30,
          arObject: arObjectRef.current,
        });

        // 5-second interval verification screenshots & logs -> device localStorage
        snapshotTimerRef.current = window.setInterval(() => {
          recordVerificationSnapshot();
          setNextSnapshotSec(5);
        }, SNAPSHOT_INTERVAL_MS);

        countdownTimerRef.current = window.setInterval(() => {
          setNextSnapshotSec((sec) => (sec <= 1 ? 5 : sec - 1));
        }, 1000);
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Unable to access camera';
        setErrorMsg(msg);
        appendArLog('CAMERA', `Failed to start camera/AR: ${msg}`, 'error', 0);
        stopSession('Camera/AR startup failed');
      }
    },
    [facing, recordVerificationSnapshot, stopSession, streamId],
  );

  const toggleFacing = async (): Promise<void> => {
    const nextFacing: CameraFacing = facing === 'environment' ? 'user' : 'environment';
    setFacing(nextFacing);
    if (videoActive) {
      stopSession('Switching camera lens');
      window.setTimeout(() => {
        void startVideoAndAr(nextFacing);
      }, 150);
    }
  };

  const toggleGyro = async (): Promise<void> => {
    if (gyroEnabled) {
      setGyroEnabled(false);
      engineRef.current?.setGyroOffset(0, 0);
      engineRef.current?.updatePose({
        yaw: DEFAULT_AR_POSE.yaw,
        pitch: DEFAULT_AR_POSE.pitch,
      });
      engineRef.current?.placeDefault();
      pushLog('AR', 'Device-motion AR tracking disabled; drag to look around');
      return;
    }
    const devOri = DeviceOrientationEvent as unknown as {
      requestPermission?: () => Promise<'granted' | 'denied'>;
    };
    if (typeof devOri?.requestPermission === 'function') {
      try {
        const perm = await devOri.requestPermission();
        if (perm !== 'granted') {
          setErrorMsg('Motion sensor permission denied; drag the AR scene manually instead.');
          return;
        }
      } catch {
        setErrorMsg('Motion sensor permission request failed.');
        return;
      }
    }
    setGyroEnabled(true);
    engineRef.current?.updatePose({ yaw: 0, pitch: 0 });
    recenterOnOrientationRef.current = true;
    pushLog('AR', 'Device-motion AR tracking enabled; the object stays pinned in the real world');
  };

  // Attach native stream to PIP preview whenever toggled back on.
  useEffect(() => {
    if (showNativePip && pipVideoRef.current && capturedStreamRef.current) {
      pipVideoRef.current.srcObject = capturedStreamRef.current;
      void pipVideoRef.current.play().catch(() => undefined);
    }
  }, [showNativePip]);

  // Pointer gestures on the composite canvas: tap to anchor, drag to look around,
  // two fingers to resize the AR object.
  const onPointerDown = (e: React.PointerEvent<HTMLCanvasElement>): void => {
    const pointers = pointersRef.current;
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

    if (pointers.size === 1) {
      const state = dragStateRef.current;
      state.active = true;
      state.lastX = e.clientX;
      state.lastY = e.clientY;
      state.startX = e.clientX;
      state.startY = e.clientY;
      state.moved = false;
      state.pinchDist = null;
    } else if (pointers.size === 2) {
      const [a, b] = Array.from(pointers.values());
      dragStateRef.current.pinchDist = Math.hypot(a.x - b.x, a.y - b.y);
      dragStateRef.current.active = false;
    }
  };

  const onPointerMove = (e: React.PointerEvent<HTMLCanvasElement>): void => {
    const pointers = pointersRef.current;
    if (!pointers.has(e.pointerId)) return;
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

    const engine = engineRef.current;
    if (!engine) return;

    if (pointers.size >= 2) {
      const [a, b] = Array.from(pointers.values());
      const dist = Math.hypot(a.x - b.x, a.y - b.y);
      const previous = dragStateRef.current.pinchDist;
      if (previous !== null) {
        const ratio = dist / Math.max(1, previous);
        engine.updatePose({ scale: engine.getPose().scale * ratio });
      }
      dragStateRef.current.pinchDist = dist;
      return;
    }

    const state = dragStateRef.current;
    if (!state.active) return;
    const dx = e.clientX - state.lastX;
    const dy = e.clientY - state.lastY;
    state.lastX = e.clientX;
    state.lastY = e.clientY;

    if (Math.hypot(e.clientX - state.startX, e.clientY - state.startY) > 8) {
      state.moved = true;
    }
    if (!state.moved) return;

    const pose = engine.getPose();
    engine.updatePose({
      yaw: pose.yaw - dx * 0.006,
      pitch: pose.pitch - dy * 0.005,
    });
  };

  const finishPointer = (e: React.PointerEvent<HTMLCanvasElement>, allowTap: boolean): void => {
    const pointers = pointersRef.current;
    const wasMultiTouch = pointers.size > 1;
    pointers.delete(e.pointerId);

    const state = dragStateRef.current;
    if (pointers.size < 2) state.pinchDist = null;
    if (pointers.size > 0) return;

    state.active = false;
    if (!allowTap || wasMultiTouch || state.moved) return;

    const canvas = compositeCanvasRef.current;
    const engine = engineRef.current;
    if (!canvas || !engine) return;

    const rect = canvas.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return;
    const ndcX = ((e.clientX - rect.left) / rect.width) * 2 - 1;
    const ndcY = -(((e.clientY - rect.top) / rect.height) * 2 - 1);

    if (engine.placeAtNdc(ndcX, ndcY)) {
      setHasPlaced(true);
      pushLog('AR', 'AR object anchored on the surface you tapped');
    } else {
      pushLog('AR', 'Aim lower at the desk surface to anchor the object', 'warn');
    }
  };

  const onPointerUp = (e: React.PointerEvent<HTMLCanvasElement>): void => {
    finishPointer(e, true);
  };

  const onPointerCancel = (e: React.PointerEvent<HTMLCanvasElement>): void => {
    finishPointer(e, false);
  };

  const sinkChipTone =
    sinkState === 'streaming' ? 'is-success' : sinkState === 'error' ? 'is-danger' : 'is-neutral';

  return (
    <div className="ar-shell">
      <video ref={cameraVideoRef} className="ar-hidden-video" playsInline muted autoPlay />

      <div className="ar-stage">
        <canvas
          ref={compositeCanvasRef}
          width={canvasDims.width}
          height={canvasDims.height}
          className="ar-composite-canvas"
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={onPointerCancel}
        />

        {/* Top floating glass HUD */}
        <header className="ar-topbar">
          <div className="ar-brand-row">
            <div className="ar-brand-badge">
              <span className="material-symbols-outlined">view_in_ar</span>
            </div>
            <div>
              <h1 className="ar-title">kAIzen AR Stream</h1>
              <p className="ar-subtitle">
                {videoActive
                  ? `Live · ${fps} FPS · ${formatBytes(bytesSent)} → Sink`
                  : 'LocalStorage cleaned on access · Ready'}
              </p>
            </div>
          </div>

          <NavBar
            currentRoute="/"
            onNavigate={(route) => {
              if (route !== '/') {
                onNavigate(route);
              }
            }}
            screenshotCount={screenshotCount}
          />
        </header>

        {/* Live Status Chips */}
        <div className="ar-status-strip">
          <span className={`ar-chip ${videoActive ? 'is-accent' : 'is-neutral'}`}>
            <span className={`ar-dot ${videoActive ? 'is-pulsing' : ''}`} />
            {videoActive ? 'AR Composite' : 'Camera Off'}
          </span>

          <span className={`ar-chip ${sinkChipTone}`}>
            Sink: {sinkState}
          </span>

          {webrtcState === 'connected' && (
            <span className="ar-chip is-success">WebRTC Native</span>
          )}

          {videoActive && (
            <span className="ar-chip is-warning">
              5s Shot in {nextSnapshotSec}s ({screenshotCount})
            </span>
          )}
        </div>

        {/* Native captureStream() PIP preview proving video + AR object feed */}
        {videoActive && !hasPlaced && (
          <div className="ar-place-hint" role="status">
            <span className="material-symbols-outlined">ads_click</span>
            <span>Point at your desk and tap the surface to anchor the 3D object</span>
          </div>
        )}

        {videoActive && showNativePip && (
          <div className="ar-pip-card">
            <video ref={pipVideoRef} className="ar-pip-video" playsInline muted autoPlay />
            <div className="ar-pip-label">
              <span>Native Feed</span>
              <span>{chunksSent} ch</span>
            </div>
          </div>
        )}

        {errorMsg && (
          <div className="ar-error-banner" role="alert">
            <span className="material-symbols-outlined">error</span>
            <span>{errorMsg}</span>
          </div>
        )}

        {/* Bottom Glass Control Dock */}
        <section className="ar-controls-dock">
          {/* 3D Object & Sink Channel Row */}
          <div className="ar-row-between">
            <div className="ar-segmented" role="group" aria-label="3D AR Object">
              {(['robot', 'spindle', 'cube'] as ArObjectType[]).map((obj) => (
                <button
                  key={obj}
                  type="button"
                  className={`ar-seg-btn ${arObject === obj ? 'is-active' : ''}`}
                  onClick={() => setArObject(obj)}
                >
                  {obj === 'robot' ? 'Robot' : obj === 'spindle' ? 'Spindle' : 'AR Cube'}
                </button>
              ))}
            </div>

            <div className="ar-icon-actions">
              <button
                type="button"
                className="ar-icon-btn"
                onClick={() => void toggleFacing()}
                title="Flip Camera"
                aria-label="Flip Camera"
              >
                <span className="material-symbols-outlined">flip_camera_ios</span>
              </button>
              <button
                type="button"
                className={`ar-icon-btn ${gyroEnabled ? 'is-active' : ''}`}
                onClick={() => void toggleGyro()}
                title="Toggle Gyroscope AR"
                aria-label="Toggle Gyroscope AR"
              >
                <span className="material-symbols-outlined">screen_rotation</span>
              </button>
              <button
                type="button"
                className="ar-icon-btn"
                onClick={() => {
                  engineRef.current?.resetPose();
                  setHasPlaced(true);
                  pushLog('AR', '3D pose reset and re-anchored in front of the camera');
                }}
                title="Reset 3D Pose"
                aria-label="Reset 3D Pose"
              >
                <span className="material-symbols-outlined">center_focus_strong</span>
              </button>
              {videoActive && (
                <button
                  type="button"
                  className={`ar-icon-btn ${showNativePip ? 'is-active' : ''}`}
                  onClick={() => setShowNativePip((v) => !v)}
                  title="Toggle Native Feed Preview"
                  aria-label="Toggle Native Feed Preview"
                >
                  <span className="material-symbols-outlined">picture_in_picture_alt</span>
                </button>
              )}
            </div>
          </div>

          {/* Stream ID + Primary CTA */}
          <div className="ar-cta-row">
            <label className="ar-stream-input-wrap">
              <span className="ar-input-label">Sink ID</span>
              <input
                type="text"
                value={streamId}
                disabled={videoActive}
                onChange={(e) => setStreamId(e.target.value)}
                className="ar-stream-input"
                aria-label="Sink Stream ID"
              />
            </label>

            {!videoActive ? (
              <button
                type="button"
                className="ar-primary-btn"
                onClick={() => void startVideoAndAr()}
              >
                <span className="material-symbols-outlined">videocam</span>
                <span>Turn On Video &amp; AR</span>
              </button>
            ) : (
              <button
                type="button"
                className="ar-danger-btn"
                onClick={() => stopSession('User stopped AR video stream')}
              >
                <span className="material-symbols-outlined">stop_circle</span>
                <span>Stop Stream</span>
              </button>
            )}
          </div>

          {/* Compact Live Telemetry + Log Preview */}
          <div className="ar-mini-footer">
            <div className="ar-mini-stats">
              <span>Ack: {ackInfo ? `${ackInfo.chunksReceived} ch` : '—'}</span>
              <span>Watchers: {ackInfo?.watchersCount ?? 0}</span>
              <span>Peers: {ackInfo?.webrtcPeersCount ?? 0}</span>
            </div>
            <div className="ar-mini-links">
              <button
                type="button"
                className="ar-text-link"
                onClick={() => onNavigate('/logs')}
              >
                Inspect `/logs` ({screenshotCount}) →
              </button>
            </div>
          </div>

          {recentLogs[0] && (
            <div className="ar-latest-log">
              <span className="ar-log-tag">{recentLogs[0].category}</span>
              <span className="ar-log-msg">{recentLogs[0].message}</span>
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
