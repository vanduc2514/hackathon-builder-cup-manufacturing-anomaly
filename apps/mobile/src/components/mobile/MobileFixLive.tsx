import React, { Suspense, lazy, useEffect, useRef, useState } from 'react';
import type { WorkOrder } from '../../types/mobile';
import { useGeminiLive, type LiveConnection } from '../../hooks/useGeminiLive';
import { useLiveCopilot } from '../../hooks/useLiveCopilot';
import { useDemoMode } from '../../hooks/useDemoMode';
// three.js + the CC0 machine assets are only needed when the AR camera opens.
const ArCameraView = lazy(() => import('./ArCameraView'));
import { useOemManual } from '../../hooks/useOemManual';
import { copilotPrompts, WORN_INSERT_PHOTO_URL } from './copilotPrompts';
import { defectImageFor } from './mobileData';

interface MobileFixLiveProps {
  order: WorkOrder;
  voiceGuidance: boolean;
  onExit: () => void;
  onSubmit: (notes: string) => void;
}

const CONNECTION_LABEL: Record<LiveConnection, string> = {
  idle: 'Copilot off',
  connecting: 'Connecting…',
  ready: 'Copilot ready',
  reconnecting: 'Reconnecting…',
  unavailable: 'Copilot offline',
  offline: 'Copilot offline',
};

/**
 * Full-screen guided repair: stored defect photo, step card from the OEM checkpoints and the Technician
 * Copilot (real Gemini replies streamed as captions and spoken by the browser). The technician
 * talks to the Copilot by tapping scripted prompts. Steps are confirmed by the technician; the
 * backend exposes no checkpoint-verification endpoint, so nothing is marked "verified" by the app.
 */
export default function MobileFixLive({ order, voiceGuidance, onExit, onSubmit }: MobileFixLiveProps): React.ReactElement {
  const { steps: dynamicSteps, loading: manualLoading } = useOemManual(order.machine);
  const steps = order.steps.length > 0 ? order.steps : dynamicSteps;
  const isLiveOrder = Boolean(order.live);
  const [idx, setIdx] = useState(0);
  const [showSheet, setShowSheet] = useState(false);
  const [notes, setNotes] = useState('');
  const [stepOpen, setStepOpen] = useState(false);
  const [chatOpen, setChatOpen] = useState(true);
  const copilot = useGeminiLive(isLiveOrder, voiceGuidance);

  // Live vision mode: demo mode off + a real incident => real Gemini Live Copilot with the AR camera.
  const { demoMode } = useDemoMode();
  const liveVision = Boolean(isLiveOrder && !demoMode);
  const live = useLiveCopilot();
  const [arOn, setArOn] = useState(true);
  const stopLive = useRef(live.stop);
  useEffect(() => {
    stopLive.current = live.stop;
  }, [live.stop]);
  useEffect(() => () => stopLive.current(), []);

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
  const liveTechTurn = [...live.turns].reverse().find((t) => t.speaker === 'technician');
  const liveCopilotTurn = [...live.turns].reverse().find((t) => t.speaker === 'copilot');
  const liveTechLine = live.technicianText || liveTechTurn?.text || '';
  const liveCopilotLine = live.copilotText || liveCopilotTurn?.text || '';
  const copilotCaption = ((): string => {
    if (liveVision) {
      if (live.status === 'error') return live.error ?? 'Live Copilot failed to start.';
      if (live.status === 'connecting') return 'Connecting to Gemini Live…';
      if (live.status !== 'ready') return 'Start the live Copilot to talk to Gemini with the AR camera.';
      if (liveCopilotLine) return `“${liveCopilotLine}”`;
      return 'Live. Speak to the Copilot or point the camera at the part.';
    }
    if (!isLiveOrder) return 'The Copilot is available on live incidents. Follow the manual step above.';
    if (awaitingReply) return 'Thinking…';
    if (lastReply) return lastReply.speaker === 'system' ? lastReply.text : `“${lastReply.text}”${lastReply.interrupted ? ' (stopped)' : ''}`;
    if (copilot.connection === 'offline' || copilot.connection === 'unavailable') {
      return 'Copilot is offline. Follow the manual step above.';
    }
    return copilot.connection === 'ready' ? 'Tap a prompt to ask the Copilot.' : 'Connecting to the Copilot…';
  })();

  return (
    <div className="m-cam">
      {liveVision && arOn ? (
        <Suspense fallback={<div className="m-ar" aria-busy="true" />}>
          <ArCameraView
            machine={order.machine}
            partLabel={order.suspectTool ? `Insert ${order.suspectTool}` : 'Faulty component'}
            faultLabel={step.tolerance}
            streaming={live.status === 'ready'}
            onFrame={live.sendFrame}
          />
        </Suspense>
      ) : (
        <img className="m-cam-feed" src={defectImageFor(order.machine)} alt="Defective part" />
      )}
      <div className="m-cam-vignette" />

      {/* Top bar */}
      <div className="m-cam-top">
        <button className="m-iconbtn dark" onClick={onExit} aria-label="Exit guided repair" id="m-live-exit">
          <span className="material-symbols-outlined">arrow_back_ios_new</span>
        </button>
        <div className="m-cam-title m-glass-dark">
          <span
            className={`m-dot ${copilot.connection === 'ready' ? 'pulse' : ''}`}
            style={{ color: copilot.connection === 'ready' ? '#8b7bff' : '#ff9500' }}
          />
          <span className="t">
            {isLiveOrder ? CONNECTION_LABEL[copilot.connection] : 'Demo guide'} · {order.machine}
          </span>
        </div>
        <span className="m-chip dark" style={{ height: 30 }}>
          {liveVision ? 'Gemini Live' : 'Gemini'}
        </span>
      </div>

      {/* Step card */}
      {stepOpen ? (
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

      {/* Transcript: streamed Copilot captions, the Stop button and the scripted prompt chips */}
      {chatOpen ? (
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
            {liveVision ? (
              liveTechLine ? (
                <div className="txt">“{liveTechLine}”</div>
              ) : (
                <div className="txt m-sub">
                  {live.micOn ? 'Listening — speak normally.' : 'Microphone muted.'}
                </div>
              )
            ) : lastTech ? (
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
                {(copilot.speaking || live.speaking) && voiceGuidance && (
                  <span className="m-wave" data-testid="copilot-wave" aria-label="Copilot is speaking">
                    <i />
                    <i />
                    <i />
                    <i />
                  </span>
                )}
              </span>
              {(copilot.speaking || copilot.streaming || live.speaking) && (
                <button
                  className="m-copilot-stop"
                  onClick={() => {
                    if (liveVision) live.interrupt();
                    else copilot.stop();
                  }}
                  id="m-live-stop"
                  aria-label="Stop the Copilot"
                >
                  <span className="material-symbols-outlined ms-fill">stop_circle</span>
                  Stop
                </button>
              )}
            </div>
            <div className="txt m-caption" aria-live="polite">{copilotCaption}</div>
          </div>
        </div>
        {liveVision && (
          <div className="m-live-row">
            {live.status === 'ready' ? (
              <>
                <button className={`m-live-btn ${live.micOn ? 'on' : 'off'}`} onClick={() => live.setMic(!live.micOn)} id="m-live-mic">
                  <span className="material-symbols-outlined ms-fill">{live.micOn ? 'mic' : 'mic_off'}</span>
                  {live.micOn ? 'Mic on' : 'Muted'}
                </button>
                <button className={`m-live-btn ${arOn ? 'on' : 'off'}`} onClick={() => setArOn((v) => !v)} id="m-live-ar">
                  <span className="material-symbols-outlined ms-fill">view_in_ar</span>
                  AR {arOn ? 'on' : 'off'}
                </button>
                <span className="m-sub" style={{ marginLeft: 'auto', fontSize: 10.5 }}>
                  {live.framesSent} frames · {live.model ?? 'live'}
                </span>
                <button className="m-live-btn off" onClick={live.stop} aria-label="End live Copilot">
                  <span className="material-symbols-outlined ms-fill">call_end</span>
                </button>
              </>
            ) : (
              <button
                className="m-live-btn on"
                disabled={live.status === 'connecting'}
                onClick={() => void live.start()}
                id="m-live-start"
              >
                <span className="material-symbols-outlined ms-fill">graphic_eq</span>
                {live.status === 'connecting' ? 'Starting…' : 'Start Live Copilot'}
              </button>
            )}
          </div>
        )}
        <div className="m-prompt-chips" role="group" aria-label="Ask the Copilot">
          {prompts.map((p) => (
            <button
              key={p.id}
              className="m-prompt-chip"
              disabled={liveVision ? live.status !== 'ready' : !canAsk}
              onClick={() => {
                if (liveVision) live.sendText(p.text);
                else copilot.send(p.text, { presetId: p.presetId, photoUrl: p.photoUrl });
              }}
              title={p.text}
            >
              <span className="material-symbols-outlined">{p.icon}</span>
              {p.label}
            </button>
          ))}
        </div>
        </div>
      ) : (
        <button
          className="m-cam-bubble m-glass-dark chat"
          id="m-live-chat-bubble"
          aria-label="Open Copilot chat"
          onClick={() => setChatOpen(true)}
        >
          <span className="material-symbols-outlined ms-fill">auto_awesome</span>
          {(copilot.streaming || copilot.speaking) && <span className="dot" />}
        </button>
      )}

      {/* Controls */}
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

      {showSheet && (
        <>
          <div className="m-sheet-backdrop" onClick={() => setShowSheet(false)} />
          <div className="m-sheet" role="dialog" aria-label="Repair complete">
            <div className="m-sheet-grabber" />
            <div className="m-success-icon">
              <span className="material-symbols-outlined">check</span>
            </div>
            <div style={{ textAlign: 'center' }}>
              <h2 className="m-h2">All {steps.length} steps done</h2>
              <p className="m-sub" style={{ marginTop: 4 }}>
                {order.live?.repairDone
                  ? 'The AI has recorded the repair. The inline camera now checks the next parts.'
                  : 'The inline camera checks the next parts before your lead signs off.'}
              </p>
            </div>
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
