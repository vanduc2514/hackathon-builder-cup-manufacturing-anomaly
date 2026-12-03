import React from 'react';
import type { LiveOrbState } from '../../hooks/useCopilotLive';

interface CopilotLiveOrbProps {
  state: LiveOrbState;
  /** Microphone level 0..1: the orb swells with the technician's voice while listening. */
  level: number;
}

const ORB_LABEL: Record<LiveOrbState, string> = {
  idle: 'Copilot live is off',
  connecting: 'Connecting to the Copilot',
  listening: 'Copilot is listening',
  thinking: 'Copilot is thinking',
  speaking: 'Copilot is speaking',
  error: 'Copilot live stopped',
};

/** Live-mode status orb: breathes while listening, pulses while thinking, ripples while speaking. */
export default function CopilotLiveOrb({ state, level }: CopilotLiveOrbProps): React.ReactElement {
  const swell = state === 'listening' ? 1 + Math.min(level, 1) * 0.35 : 1;
  return (
    <div
      className={`m-live-orb is-${state}`}
      role="img"
      aria-label={ORB_LABEL[state]}
      data-state={state}
      style={{ '--m-orb-swell': swell } as React.CSSProperties}
    >
      <span className="m-live-orb-ring" />
      <span className="m-live-orb-core">
        <span className="material-symbols-outlined ms-fill">
          {state === 'error' ? 'mic_off' : state === 'thinking' ? 'more_horiz' : 'graphic_eq'}
        </span>
      </span>
    </div>
  );
}
