import React, { Suspense, lazy, useEffect, useRef, useState } from 'react';
import type { WorkOrder } from '../../types/mobile';
import { useCamera } from '../../hooks/useCamera';
import { useCopilotLive, type LiveFrame } from '../../hooks/useCopilotLive';
import { useGeminiLive, type LiveConnection, type SendOptions } from '../../hooks/useGeminiLive';
import { useOemManual } from '../../hooks/useOemManual';
import { CAMERA_FRAME_WIDTH, cameraPrompt, copilotPrompts, WORN_INSERT_PHOTO_URL, type CopilotPrompt } from './copilotPrompts';
import CopilotLiveDock from './CopilotLiveDock';
import type { MachineState } from '../../lib/ar/machineScene';
import { defectImageFor } from './mobileData';

interface MobileFixLiveProps {
  order: WorkOrder;
  voiceGuidance: boolean;
  onExit: () => void;
  onSubmit: (notes: string) => void;
  /** Live mode switched on or off (also `false` on unmount): the app hides its bottom nav while live. */
  onLiveModeChange?: (active: boolean) => void;
}

// three.js is only downloaded when the technician first switches the 3D overlay on.
const MachineOverlayView = lazy(() => import('./MachineOverlayView'));

/** Longest typed question the Copilot accepts (`CopilotTurnRequest.text`). */
const MAX_QUESTION_LENGTH = 2000;

const CONNECTION_LABEL: Record<LiveConnection, string> = {
  idle: 'Copilot off',
  connecting: 'Connecting…',
  ready: 'Copilot ready',
  reconnecting: 'Reconnecting…',
  unavailable: 'Copilot offline',
  offline: 'Copilot offline',
};

/**
 * Full-screen guided repair over the phone's rear camera (the stored defect photo when there is no
 * camera), with the step card from the OEM checkpoints and the Technician Copilot (real Gemini
 * replies streamed as captions and spoken by the browser). The technician talks to the Copilot by
 * tapping prompts or typing a question; "Ask about what I see" and typed questions send the
 * current camera frame with the question. The AR button lays the broken machine in 3D over the
 * same camera view (turn it with a finger, pinch to resize), so camera, AI and model stay on one
 * screen; while it is on, the frames sent to the AI show the model over the camera, as on screen,
 * text-only prompt chips carry that frame too, and the turn is flagged `ar_overlay` so the Copilot
 * reads the model and its fault card as the machine's condition.
 * "Place on surface" anchors the machine on a real desk or floor. On Chrome with ARCore it runs
 * WebXR inside this screen: the rear camera is handed to the AR session, this screen stays on top
 * as the DOM overlay, and camera frames for the AI come from the AR session (camera image plus the
 * placed machine). Elsewhere it opens the phone's native AR viewer (AR Quick Look / Scene Viewer).
 * Steps are confirmed by the technician; the backend exposes no checkpoint-verification endpoint,
 * so nothing is marked "verified" by the app.
 * Live mode (the waveform button in place of Send while the question box is empty) turns the
 * screen into a voice call with the Copilot over Gemini Live: the step card, chips and step
 * controls are hidden, the Copilot walks the technician through the OEM steps one at a time when
 * asked, sees the camera (and AR) view once a second, and Finish repair opens the repair sheet
 * with notes summarised from the conversation.
 */
export default function MobileFixLive({
  order,
  voiceGuidance,
  onExit,
  onSubmit,
  onLiveModeChange,
}: MobileFixLiveProps): React.ReactElement {
  const { steps: dynamicSteps, loading: manualLoading } = useOemManual(order.machine);
  const steps = order.steps.length > 0 ? order.steps : dynamicSteps;
  const isLiveOrder = Boolean(order.live);
  const [idx, setIdx] = useState(0);
  const [showSheet, setShowSheet] = useState(false);
  const [notes, setNotes] = useState('');
  const [stepOpen, setStepOpen] = useState(false);
  const [chatOpen, setChatOpen] = useState(true);
  const [arOn, setArOn] = useState(false);
  // Fault / Fixed state of the 3D machine (it mounts in the fault state each time AR turns on).
  const arState = useRef<MachineState>('fault');
  const [question, setQuestion] = useState('');
  const [surfaceOn, setSurfaceOn] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const overlaySnapshot = useRef<(() => HTMLCanvasElement | null) | null>(null);
  const surfaceCapture = useRef<(() => Promise<HTMLCanvasElement | null>) | null>(null);
  const live = useCopilotLive();
  const liveModeChange = useRef(onLiveModeChange);
  liveModeChange.current = onLiveModeChange;
  useEffect(() => {
    liveModeChange.current?.(live.active);
  }, [live.active]);
  useEffect(() => () => liveModeChange.current?.(false), []);
  const [finishing, setFinishing] = useState(false);
  const [finishedLive, setFinishedLive] = useState(false);
  // Latest `withFrame` (it closes over the AR state), read by the live mode frame timer.
  const withFrameRef = useRef<((use: (frame: SendOptions | null) => void) => void) | null>(null);
  // The text Copilot pauses during live mode so two voices never talk at once.
  const copilot = useGeminiLive(isLiveOrder && !live.active, voiceGuidance);
  // Surface AR (WebXR) needs the rear camera itself, so the camera feed pauses while it runs.
  const camera = useCamera(!surfaceOn);
  const liveFeed = camera.ready && !camera.error;
  /** A live view the Copilot can be shown: the camera feed or the surface AR session. */
  const canSee = liveFeed || surfaceOn;
  const onSurfaceChange = (active: boolean) => {
    // Free the camera before ARCore asks for it, not after the next render.
    if (active) camera.stream?.getTracks().forEach((t) => t.stop());
    setSurfaceOn(active);
  };

  // The offline caption must never stay hidden behind the chat bubble.
  useEffect(() => {
    if (copilot.connection === 'unavailable' || copilot.connection === 'offline') setChatOpen(true);
  }, [copilot.connection]);

  const step = steps[idx];
  const isLast = idx === steps.length - 1;

  const next = () => {
    if (isLast) setShowSheet(true);
    else setIdx((i) => i + 1);
  };

  if (!step) {
    return (
      <div className="m-cam">
        <div className="m-cam-top">
          <button className="m-iconbtn dark" onClick={onExit} aria-label="Exit guided repair">
            <span className="material-symbols-outlined">arrow_back_ios_new</span>
          </button>
        </div>
        <div className="m-hint-pill m-glass-dark">
          {manualLoading ? `Loading OEM manual for ${order.machine}…` : `No OEM repair procedure for ${order.machine}`}
        </div>
      </div>
    );
  }

  const removedInsertShown = copilot.turns.some((t) => t.speaker === 'technician' && t.photoUrl === WORN_INSERT_PHOTO_URL);
  const prompts = copilotPrompts(order.machine, order.suspectTool ?? 'cutting tool', removedInsertShown);
  const lastTech = [...copilot.turns].reverse().find((t) => t.speaker === 'technician');
  const lastReply = [...copilot.turns].reverse().find((t) => t.speaker !== 'technician');
  const awaitingReply = copilot.streaming && (!lastReply || !lastTech || lastReply.id < lastTech.id);
  const canAsk = isLiveOrder && copilot.connection === 'ready' && !copilot.streaming;
  const askCamera = cameraPrompt(order.machine);
  /** The camera frame, with the 3D machine drawn over it while the AR overlay is on. */
  const cameraFrame = (): SendOptions | null => {
    if (!liveFeed) return null;
    const overlay = arOn ? (overlaySnapshot.current?.() ?? null) : null;
    const imageDataUrl = camera.grab({ maxWidth: CAMERA_FRAME_WIDTH, quality: 0.8, overlay });
    return imageDataUrl ? { imageDataUrl, arOverlay: overlay !== null } : null;
  };
  /**
   * Hands `use` the current frame: straight away from the camera feed, or on the next AR frame
   * while surface AR runs (the camera image with the placed machine).
   */
  const withFrame = (use: (frame: SendOptions | null) => void) => {
    if (!surfaceOn) {
      use(cameraFrame());
      return;
    }
    const capture = surfaceCapture.current;
    if (!capture) {
      use(null);
      return;
    }
    void capture()
      .catch(() => null)
      .then((canvas) => use(canvas ? { imageDataUrl: canvas.toDataURL('image/jpeg', 0.8), arOverlay: true } : null));
  };
  withFrameRef.current = withFrame;
  const canLive = isLiveOrder && copilot.service?.copilot_available === true && !copilot.streaming;
  const liveFrame = (): Promise<LiveFrame | null> =>
    new Promise((resolve) => {
      const grab = withFrameRef.current;
      if (!grab) {
        resolve(null);
        return;
      }
      grab((frame) => {
        if (!frame?.imageDataUrl) {
          resolve(null);
          return;
        }
        const arOverlay = Boolean(frame.arOverlay);
        resolve({ imageDataUrl: frame.imageDataUrl, arOverlay, ...(arOverlay ? { arState: arState.current } : {}) });
      });
    });
  const startLive = () => {
    if (!canLive) return;
    copilot.stop();
    setFinishedLive(false);
    live.start(liveFrame);
  };
  const finishLive = () => {
    setFinishing(true);
    void live.finish().then((summary) => {
      setFinishing(false);
      if (summary) setNotes(summary);
      setFinishedLive(true);
      setShowSheet(true);
    });
  };
  const sendCameraFrame = () =>
    withFrame((frame) => {
      if (frame) copilot.send(askCamera.text, frame);
    });
  // While the AR overlay is on, text-only chips ("What is wrong?") also carry the frame, so the
  // Copilot answers from the machine on screen.
  const sendPrompt = (p: CopilotPrompt) => {
    const fallback = { presetId: p.presetId, photoUrl: p.photoUrl };
    if (p.presetId || !arOn) {
      copilot.send(p.text, fallback);
      return;
    }
    withFrame((frame) => copilot.send(p.text, frame ?? fallback));
  };
  const askTyped = (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const text = question.trim();
    if (!text || !canAsk) return;
    withFrame((frame) => {
      if (copilot.send(text, frame ?? undefined)) setQuestion((q) => (q.trim() === text ? '' : q));
    });
  };
  const copilotCaption = ((): string => {
    if (!isLiveOrder) return 'The Copilot is available on live incidents. Follow the manual step above.';
    if (awaitingReply) return 'Thinking…';
    if (lastReply) return lastReply.speaker === 'system' ? lastReply.text : `“${lastReply.text}”${lastReply.interrupted ? ' (stopped)' : ''}`;
    if (copilot.connection === 'offline' || copilot.connection === 'unavailable') {
      return 'Copilot is offline. Follow the manual step above.';
    }
    return copilot.connection === 'ready' ? 'Tap a prompt to ask the Copilot.' : 'Connecting to the Copilot…';
  })();

  return (
    <div className="m-cam" ref={rootRef}>
      {!liveFeed && !surfaceOn && <img className="m-cam-feed" src={defectImageFor(order.machine)} alt="Defective part" />}
      <video
        ref={camera.videoRef}
        className="m-cam-feed is-live"
        playsInline
        muted
        aria-label="Live camera view"
        hidden={!liveFeed || surfaceOn}
      />
      {!surfaceOn && <div className="m-cam-vignette" />}
      {arOn && (
        <Suspense fallback={<div className="m-hint-pill m-glass-dark m-ar-status">Loading 3D view…</div>}>
          <MachineOverlayView
            machine={order.machine}
            tool={order.suspectTool}
            snapshotRef={overlaySnapshot}
            surfaceRootRef={rootRef}
            captureRef={surfaceCapture}
            onSurfaceChange={onSurfaceChange}
            onStateChange={(s) => {
              arState.current = s;
            }}
          />
        </Suspense>
      )}

      {/* Top bar */}
      <div className="m-cam-top">
        <button className="m-iconbtn dark" onClick={onExit} aria-label="Exit guided repair" id="m-live-exit">
          <span className="material-symbols-outlined">arrow_back_ios_new</span>
        </button>
        <div className="m-cam-title m-glass-dark">
          <span
            className={`m-dot ${copilot.connection === 'ready' || live.active ? 'pulse' : ''}`}
            style={{ color: copilot.connection === 'ready' || live.active ? '#8b7bff' : '#ff9500' }}
          />
          <span className="t">
            {live.active ? 'Copilot live' : isLiveOrder ? CONNECTION_LABEL[copilot.connection] : 'Demo guide'} ·{' '}
            {order.machine}
          </span>
        </div>
        <button
          className={`m-ar-launch ${arOn ? 'on' : ''}`}
          onClick={() => {
            arState.current = 'fault';
            setArOn((on) => !on);
          }}
          aria-pressed={arOn}
          aria-label={arOn ? `Hide the ${order.machine} 3D model` : `Show ${order.machine} in 3D over the camera`}
          id="m-live-toggle-ar"
        >
          <span className="material-symbols-outlined">view_in_ar</span>
          AR
        </button>
      </div>

      {/* Step card (hidden in live mode: the Copilot gives the steps by voice) */}
      {live.active ? null : stepOpen ? (
        <div key={step.id} className="m-cam-step m-glass-light-on-dark">
          <div className="m-between">
            <div className="m-row" style={{ gap: 6 }}>
              <span className="m-chip" style={{ background: 'var(--accent)', color: '#fff' }}>
                {idx + 1}/{steps.length}
              </span>
              <span className="m-chip plain">
                <span className="material-symbols-outlined">menu_book</span>
                {step.reference}
              </span>
            </div>
            <button
              className="m-cam-min"
              id="m-live-min-step"
              aria-label="Minimize step card"
              onClick={() => setStepOpen(false)}
            >
              <span className="material-symbols-outlined">remove</span>
            </button>
          </div>
          <h2 className="m-h2" style={{ marginTop: 8 }}>{step.title}</h2>
          <p className="m-body" style={{ fontSize: 12.5, marginTop: 2 }}>{step.instruction}</p>
          <div className="m-spec">
            <div>
              <div className="k">Target</div>
              <div className="v">{step.target}</div>
            </div>
            <div>
              <div className="k">Check</div>
              <div className="v acc">{step.tolerance}</div>
            </div>
          </div>
          <div className="m-steps-dots" style={{ marginTop: 10 }}>
            {steps.map((s, i) => (
              <i key={s.id} className={i <= idx ? 'on' : ''} />
            ))}
          </div>
        </div>
      ) : (
        <button
          className="m-cam-bubble m-glass-dark step"
          id="m-live-step-bubble"
          aria-label={`Show step card: ${step.title}`}
          onClick={() => setStepOpen(true)}
        >
          <span className="material-symbols-outlined">menu_book</span>
          {idx + 1}/{steps.length}
        </button>
      )}

      {/* Live mode dock, else the transcript: streamed Copilot captions, Stop and the prompt chips */}
      {live.active ? (
        <CopilotLiveDock
          live={live}
          canSee={canSee}
          finishing={finishing}
          onExitLive={live.exit}
          onFinish={finishLive}
        />
      ) : chatOpen ? (
        <div className="m-transcript m-glass-light-on-dark" style={{ animation: 'm-enter .45s var(--ease) both' }}>
        <button
          className="m-cam-min corner"
          id="m-live-min-chat"
          aria-label="Minimize Copilot chat"
          onClick={() => setChatOpen(false)}
        >
          <span className="material-symbols-outlined">remove</span>
        </button>
        <div className="m-tline">
          <span className="ic">
            <span className="material-symbols-outlined">person</span>
          </span>
          <div style={{ flex: 1 }}>
            <div className="who">You</div>
            {lastTech ? (
              <div className="txt m-row" style={{ gap: 8 }}>
                {lastTech.photoUrl && <img className="m-turn-photo" src={lastTech.photoUrl} alt="Photo sent to the Copilot" />}
                <span>“{lastTech.text}”</span>
              </div>
            ) : (
              <div className="txt m-sub">Tap a prompt below to ask the Copilot.</div>
            )}
          </div>
        </div>
        <div className="m-tline">
          <span className="ic ai">
            <span className="material-symbols-outlined ms-fill">auto_awesome</span>
          </span>
          <div style={{ flex: 1, minWidth: 0 }}>
            <div className="who ai m-between" style={{ gap: 6 }}>
              <span className="m-row" style={{ gap: 6 }}>
                Copilot
                {copilot.speaking && voiceGuidance && (
                  <span className="m-wave" data-testid="copilot-wave" aria-label="Copilot is speaking">
                    <i />
                    <i />
                    <i />
                    <i />
                  </span>
                )}
              </span>
              {(copilot.speaking || copilot.streaming) && (
                <button className="m-copilot-stop" onClick={copilot.stop} id="m-live-stop" aria-label="Stop the Copilot">
                  <span className="material-symbols-outlined ms-fill">stop_circle</span>
                  Stop
                </button>
              )}
            </div>
            <div className="txt m-caption" aria-live="polite">{copilotCaption}</div>
          </div>
        </div>
        <div className="m-prompt-chips" role="group" aria-label="Ask the Copilot">
          {canSee && (
            <button
              key={askCamera.id}
              className="m-prompt-chip is-camera"
              disabled={!canAsk}
              onClick={sendCameraFrame}
              title={askCamera.text}
              id="m-live-ask-camera"
            >
              <span className="material-symbols-outlined">{askCamera.icon}</span>
              {askCamera.label}
            </button>
          )}
          {prompts.map((p) => (
            <button
              key={p.id}
              className="m-prompt-chip"
              disabled={!canAsk}
              onClick={() => sendPrompt(p)}
              title={p.text}
            >
              <span className="material-symbols-outlined">{p.icon}</span>
              {p.label}
            </button>
          ))}
        </div>
        <form className="m-ask-form" onSubmit={askTyped}>
          <input
            className="m-ask-input"
            value={question}
            onChange={(e) => setQuestion(e.target.value)}
            maxLength={MAX_QUESTION_LENGTH}
            placeholder={canSee ? 'Ask the Copilot about what you see…' : 'Ask the Copilot…'}
            aria-label="Question for the Copilot"
            enterKeyHint="send"
            disabled={!canAsk}
            id="m-live-question"
          />
          {question.trim() ? (
            <button
              type="submit"
              className="m-ask-send"
              disabled={!canAsk}
              aria-label={canSee ? 'Send question with the camera view' : 'Send question'}
              id="m-live-send"
            >
              <span className="material-symbols-outlined ms-fill">send</span>
            </button>
          ) : (
            <button
              type="button"
              className="m-ask-send is-live"
              disabled={!canLive}
              onClick={startLive}
              aria-label="Talk to the Copilot live"
              id="m-live-start"
            >
              <span className="material-symbols-outlined">graphic_eq</span>
            </button>
          )}
        </form>
        </div>
      ) : (
        <>
          <button
            className="m-cam-bubble m-glass-dark chat"
            id="m-live-chat-bubble"
            aria-label="Open Copilot chat"
            onClick={() => setChatOpen(true)}
          >
            <span className="material-symbols-outlined ms-fill">auto_awesome</span>
            {(copilot.streaming || copilot.speaking) && <span className="dot" />}
          </button>
          <button
            className="m-cam-bubble m-glass-dark live"
            id="m-live-start-mini"
            aria-label="Talk to the Copilot live"
            disabled={!canLive}
            onClick={startLive}
          >
            <span className="material-symbols-outlined">graphic_eq</span>
          </button>
        </>
      )}

      {/* Controls (hidden in live mode) */}
      {!live.active && (
      <div className="m-cam-controls">
        <div className="m-tool-group m-glass-dark">
          <button
            className="m-tool"
            onClick={() => idx > 0 && setIdx((i) => i - 1)}
            aria-label="Previous step"
            style={{ opacity: idx > 0 ? 1 : 0.45 }}
          >
            <span className="material-symbols-outlined">undo</span>
          </button>
        </div>
        <button className="m-next" onClick={next} id="m-live-next">
          {isLast ? 'Finish' : `Done · next (${idx + 2}/${steps.length})`}
          <span className="material-symbols-outlined">{isLast ? 'flag' : 'arrow_forward'}</span>
        </button>
      </div>
      )}

      {showSheet && (
        <>
          <div
            className="m-sheet-backdrop"
            onClick={() => {
              setShowSheet(false);
              setFinishedLive(false);
            }}
          />
          <div className="m-sheet" role="dialog" aria-label="Repair complete">
            <div className="m-sheet-grabber" />
            <div className="m-success-icon">
              <span className="material-symbols-outlined">check</span>
            </div>
            <div style={{ textAlign: 'center' }}>
              <h2 className="m-h2">
                {finishedLive ? `Repair of ${order.machine} finished` : `All ${steps.length} steps done`}
              </h2>
              <p className="m-sub" style={{ marginTop: 4 }}>
                {order.live?.repairDone
                  ? 'The AI has recorded the repair. The inline camera now checks the next parts.'
                  : 'The inline camera checks the next parts before your lead signs off.'}
              </p>
            </div>
            {finishedLive ? (
              <div className="m-live-summary-label">
                <span className="material-symbols-outlined ms-fill">auto_awesome</span>
                {notes ? 'Notes drafted from your live session. Check and edit them.' : 'Add a note on what you did.'}
              </div>
            ) : (
            <div className="m-glass m-list" style={{ background: 'rgba(255,255,255,.7)' }}>
              {steps.map((s) => (
                <div key={s.id} className="m-li" style={{ padding: '8px 12px' }}>
                  <span className="material-symbols-outlined ms-fill" style={{ color: 'var(--green)', fontSize: 20 }}>
                    check_circle
                  </span>
                  <div className="m-li-body">
                    <div className="m-li-title" style={{ fontSize: 13 }}>{s.title}</div>
                  </div>
                  <span className="m-sub m-mono">{s.target}</span>
                </div>
              ))}
            </div>
            )}
            <textarea
              className="m-textarea"
              placeholder={
                isLiveOrder ? 'Handover note for your lead' : 'Handover note for your lead (optional)'
              }
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              id="m-handover-note"
            />
            <button className="m-btn" onClick={() => onSubmit(notes)} id="m-submit-repair">
              <span className="material-symbols-outlined">{isLiveOrder ? 'task_alt' : 'send'}</span>
              {isLiveOrder ? 'Finish repair' : 'Submit for lead verification'}
            </button>
          </div>
        </>
      )}
    </div>
  );
}
