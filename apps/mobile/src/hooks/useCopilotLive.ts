/**
 * Copilot live mode over `WS /api/gemini-live/voice` (Gemini Live API relayed by the backend).
 *
 * `start` (call it from a tap) opens the speaker, the microphone and the socket. Microphone audio
 * goes up as binary PCM16 16 kHz chunks and, while the camera is shared, one camera frame per
 * second goes up as a `video_frame`. The Copilot's voice comes back as PCM16 24 kHz and is played
 * gaplessly; its words and the technician's arrive as transcripts for the captions. When the
 * technician talks over the Copilot the server sends `interrupted` and queued audio is dropped.
 * `finish` asks the server for a summary of the conversation (for the repair notes) and closes.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { copilotLiveSocketUrl } from '../api/kaizenApi';
import { startPcmCapture, type PcmCapture } from '../lib/audio/pcmCapture';
import { PcmPlayer } from '../lib/audio/pcmPlayer';
import type { CopilotLiveClientMessage, GeminiLiveServerMessage } from '../types';
import { dataUrlToBase64 } from './useGeminiLive';

export type LiveOrbState = 'idle' | 'connecting' | 'listening' | 'thinking' | 'speaking' | 'error';

/** One camera frame (JPEG data URL), flagged when the AR machine is drawn over it. */
export interface LiveFrame {
  imageDataUrl: string;
  arOverlay: boolean;
  /** With `arOverlay`: whether the 3D machine shows its fault or its repaired (fixed) state. */
  arState?: 'fault' | 'fixed';
}

export interface CopilotLive {
  active: boolean;
  orb: LiveOrbState;
  /** What the Copilot is saying (current reply). */
  caption: string;
  /** What the technician last said, as Gemini heard it. */
  heard: string;
  /** Label of a lookup the Copilot is running, e.g. "Checking the OEM manual…". */
  activity: string | null;
  error: string | null;
  /** Microphone level 0..1 while listening. */
  level: number;
  micOn: boolean;
  cameraOn: boolean;
  setMicOn: (on: boolean) => void;
  setCameraOn: (on: boolean) => void;
  start: (getFrame: () => Promise<LiveFrame | null>) => void;
  exit: () => void;
  /** Ends the session and resolves with the conversation summary ('' when there is none). */
  finish: () => Promise<string>;
}

export const FRAME_INTERVAL_MS = 1000;
export const SUMMARY_TIMEOUT_MS = 10000;
const MIC_BLOCKED = 'Microphone is blocked. Allow it in the browser to talk to the Copilot.';
const SESSION_LOST = 'The live session ended. Tap Live to start again.';

export function useCopilotLive(): CopilotLive {
  const [active, setActive] = useState(false);
  const [orb, setOrb] = useState<LiveOrbState>('idle');
  const [caption, setCaption] = useState('');
  const [heard, setHeard] = useState('');
  const [activity, setActivity] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [level, setLevel] = useState(0);
  const [micOn, setMicOnState] = useState(true);
  const [cameraOn, setCameraOn] = useState(true);

  const wsRef = useRef<WebSocket | null>(null);
  const captureRef = useRef<PcmCapture | null>(null);
  const playerRef = useRef<PcmPlayer | null>(null);
  const frameTimer = useRef<ReturnType<typeof setInterval> | undefined>(undefined);
  const wakeLock = useRef<{ release: () => Promise<void> } | null>(null);
  const micOnRef = useRef(true);
  const cameraOnRef = useRef(true);
  const replyDone = useRef(true);
  const heardDone = useRef(true);
  const summaryWaiter = useRef<((summary: string) => void) | null>(null);
  const finishing = useRef(false);
  const generation = useRef(0);

  useEffect(() => {
    cameraOnRef.current = cameraOn;
  }, [cameraOn]);

  const teardown = useCallback(() => {
    generation.current += 1;
    clearInterval(frameTimer.current);
    frameTimer.current = undefined;
    const ws = wsRef.current;
    wsRef.current = null;
    if (ws) {
      ws.onmessage = null;
      ws.onclose = null;
      ws.close();
    }
    captureRef.current?.stop();
    captureRef.current = null;
    playerRef.current?.close();
    playerRef.current = null;
    void wakeLock.current?.release().catch(() => undefined);
    wakeLock.current = null;
    summaryWaiter.current?.('');
    summaryWaiter.current = null;
    setLevel(0);
  }, []);

  const exit = useCallback(() => {
    teardown();
    setActive(false);
    setOrb('idle');
    setCaption('');
    setHeard('');
    setActivity(null);
    setError(null);
  }, [teardown]);

  useEffect(() => teardown, [teardown]);

  const fail = useCallback(
    (message: string) => {
      teardown();
      setError(message);
      setOrb('error');
      setActivity(null);
    },
    [teardown],
  );

  const handleMessage = useCallback((msg: GeminiLiveServerMessage) => {
    switch (msg.type) {
      case 'setup_complete':
        setOrb('listening');
        break;
      case 'input_transcript':
        if (!msg.text) break;
        if (heardDone.current) {
          heardDone.current = false;
          setHeard(msg.text);
        } else {
          setHeard((h) => h + msg.text);
        }
        replyDone.current = true;
        break;
      case 'output_transcript':
        if (!msg.text) break;
        heardDone.current = true;
        setActivity(null);
        setError(null);
        if (replyDone.current) {
          replyDone.current = false;
          setCaption(msg.text.trimStart());
        } else {
          setCaption((c) => c + msg.text);
        }
        break;
      case 'tool_activity':
        setActivity(msg.text ?? 'Checking…');
        setOrb('thinking');
        break;
      case 'interrupted':
        playerRef.current?.flush();
        replyDone.current = true;
        setOrb('listening');
        break;
      case 'turn_complete':
        replyDone.current = true;
        heardDone.current = true;
        setActivity(null);
        if (!playerRef.current?.playing) setOrb('listening');
        break;
      case 'summary':
        summaryWaiter.current?.(msg.text ?? '');
        summaryWaiter.current = null;
        break;
      case 'offline':
        setError(msg.error_message ?? 'Copilot offline');
        setOrb('error');
        break;
      case 'error':
        setError(msg.error_message ?? 'Copilot error');
        break;
      default:
        break;
    }
  }, []);

  const start = useCallback(
    (getFrame: () => Promise<LiveFrame | null>) => {
      teardown();
      finishing.current = false;
      const gen = generation.current;
      setActive(true);
      setOrb('connecting');
      setCaption('');
      setHeard('');
      setActivity(null);
      setError(null);
      replyDone.current = true;
      heardDone.current = true;

      try {
        // Inside the tap: iOS only unlocks audio output from a user gesture.
        playerRef.current = new PcmPlayer((playing) => {
          if (gen !== generation.current) return;
          if (playing) setOrb('speaking');
          else setOrb((o) => (o === 'speaking' ? 'listening' : o));
        });
      } catch {
        fail('This browser cannot play the Copilot voice.');
        return;
      }
      const lock = (
        navigator as Navigator & {
          wakeLock?: {
            request: (t: 'screen') => Promise<{ release: () => Promise<void> }>;
          };
        }
      ).wakeLock;
      lock
        ?.request('screen')
        .then((l) => {
          if (gen === generation.current) wakeLock.current = l;
          else void l.release();
        })
        .catch(() => undefined);

      const openSocket = () => {
        const ws = new WebSocket(copilotLiveSocketUrl());
        ws.binaryType = 'arraybuffer';
        wsRef.current = ws;
        ws.onmessage = (e: MessageEvent<string | ArrayBuffer>) => {
          if (typeof e.data === 'string') {
            try {
              handleMessage(JSON.parse(e.data) as GeminiLiveServerMessage);
            } catch {
              // Ignore malformed frames.
            }
          } else {
            setActivity(null);
            playerRef.current?.play(e.data);
          }
        };
        ws.onclose = () => {
          if (gen !== generation.current) return;
          if (finishing.current) {
            summaryWaiter.current?.('');
            summaryWaiter.current = null;
            return;
          }
          // Keep the server's reason (offline, Gemini failure) when it sent one before closing.
          teardown();
          setOrb('error');
          setActivity(null);
          setError((e) => e ?? SESSION_LOST);
        };
        let sending = false;
        frameTimer.current = setInterval(() => {
          if (sending || !cameraOnRef.current || ws.readyState !== WebSocket.OPEN) return;
          sending = true;
          void getFrame()
            .then((frame) => {
              if (!frame || ws.readyState !== WebSocket.OPEN || !cameraOnRef.current) return;
              const msg: CopilotLiveClientMessage = {
                type: 'video_frame',
                image_base64: dataUrlToBase64(frame.imageDataUrl),
                ...(frame.arOverlay ? { ar_overlay: true, ar_state: frame.arState ?? 'fault' } : {}),
              };
              ws.send(JSON.stringify(msg));
            })
            .catch(() => undefined)
            .finally(() => {
              sending = false;
            });
        }, FRAME_INTERVAL_MS);
      };

      startPcmCapture(
        (pcm) => {
          const ws = wsRef.current;
          if (micOnRef.current && ws && ws.readyState === WebSocket.OPEN) ws.send(pcm);
        },
        (lvl) => {
          if (gen === generation.current) setLevel(lvl);
        },
      )
        .then((capture) => {
          if (gen !== generation.current) {
            capture.stop();
            return;
          }
          captureRef.current = capture;
          capture.setMuted(!micOnRef.current);
          openSocket();
        })
        .catch(() => {
          if (gen === generation.current) fail(MIC_BLOCKED);
        });
    },
    [teardown, fail, handleMessage],
  );

  const setMicOn = useCallback((on: boolean) => {
    micOnRef.current = on;
    setMicOnState(on);
    captureRef.current?.setMuted(!on);
  }, []);

  const finish = useCallback((): Promise<string> => {
    const ws = wsRef.current;
    if (!ws || ws.readyState !== WebSocket.OPEN) {
      exit();
      return Promise.resolve('');
    }
    finishing.current = true;
    captureRef.current?.setMuted(true);
    clearInterval(frameTimer.current);
    playerRef.current?.flush();
    setOrb('thinking');
    setActivity('Writing your repair notes…');
    return new Promise<string>((resolve) => {
      const timer = setTimeout(() => {
        summaryWaiter.current = null;
        resolve('');
      }, SUMMARY_TIMEOUT_MS);
      summaryWaiter.current = (summary: string) => {
        clearTimeout(timer);
        resolve(summary);
      };
      const msg: CopilotLiveClientMessage = { type: 'finish' };
      ws.send(JSON.stringify(msg));
    }).then((summary) => {
      exit();
      return summary;
    });
  }, [exit]);

  return {
    active,
    orb,
    caption,
    heard,
    activity,
    error,
    level,
    micOn,
    cameraOn,
    setMicOn,
    setCameraOn,
    start,
    exit,
    finish,
  };
}
