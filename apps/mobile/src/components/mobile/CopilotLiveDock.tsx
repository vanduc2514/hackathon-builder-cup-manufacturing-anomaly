import React, { useEffect, useRef } from 'react';
import type { CopilotLive } from '../../hooks/useCopilotLive';
import CopilotLiveOrb from './CopilotLiveOrb';

interface CopilotLiveDockProps {
  live: CopilotLive;
  /** A camera view (feed or surface AR) exists that the Copilot can be shown. */
  canSee: boolean;
  finishing: boolean;
  onExitLive: () => void;
  onFinish: () => void;
}

/**
 * Bottom dock of Copilot live mode: what the technician said, the Copilot's spoken reply as a
 * caption, the status orb, Camera / Mic / Exit live controls and the Finish repair button.
 */
export default function CopilotLiveDock({
  live,
  canSee,
  finishing,
  onExitLive,
  onFinish,
}: CopilotLiveDockProps): React.ReactElement {
  const hint =
    live.orb === 'connecting'
      ? 'Connecting…'
      : live.micOn
        ? 'Ask anything, e.g. “How do I fix this?”'
        : 'Microphone is off. Turn it on to talk.';
  const sharing = canSee && live.cameraOn;
  // The whole reply stays readable: the caption scrolls and follows the newest words.
  const captionRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const box = captionRef.current;
    if (box) box.scrollTop = box.scrollHeight;
  }, [live.caption, live.heard, live.activity, live.error]);
  return (
    <div className="m-live-dock" aria-label="Copilot live">
      <div className="m-live-caption m-glass-light-on-dark" aria-live="polite" ref={captionRef}>
        {live.heard && <div className="m-live-heard">“{live.heard}”</div>}
        {live.error ? (
          <div className="m-live-error" role="alert">
            {live.error}
          </div>
        ) : (
          <div className={`m-live-reply ${live.caption ? '' : 'is-hint'}`}>{live.caption || hint}</div>
        )}
        {live.activity && (
          <span className="m-chip plain m-live-activity">
            <span className="material-symbols-outlined">menu_book</span>
            {live.activity}
          </span>
        )}
      </div>

      <CopilotLiveOrb state={live.orb} level={live.level} />

      <div className="m-live-controls">
        <button
          className={`m-live-ctl m-glass-dark ${sharing ? 'on' : ''}`}
          onClick={() => live.setCameraOn(!live.cameraOn)}
          disabled={!canSee}
          aria-pressed={sharing}
          aria-label={sharing ? 'Stop showing the camera to the Copilot' : 'Show the camera to the Copilot'}
          id="m-live-camera"
        >
          <span className="material-symbols-outlined">{sharing ? 'videocam' : 'videocam_off'}</span>
        </button>
        <button
          className={`m-live-ctl m-glass-dark ${live.micOn ? 'on' : ''}`}
          onClick={() => live.setMicOn(!live.micOn)}
          aria-pressed={live.micOn}
          aria-label={live.micOn ? 'Mute microphone' : 'Unmute microphone'}
          id="m-live-mic"
        >
          <span className="material-symbols-outlined">{live.micOn ? 'mic' : 'mic_off'}</span>
        </button>
        <button className="m-live-ctl m-glass-dark wide" onClick={onExitLive} id="m-live-exit-live">
          <span className="material-symbols-outlined">close</span>
          Exit live
        </button>
      </div>

      <button className="m-btn m-live-finish" onClick={onFinish} disabled={finishing} id="m-live-finish">
        <span className="material-symbols-outlined">task_alt</span>
        {finishing ? 'Writing repair notes…' : 'Finish repair'}
      </button>
    </div>
  );
}
