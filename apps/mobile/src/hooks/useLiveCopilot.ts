/**
 * Live Copilot transport: the real Gemini Live API (audio + camera/AR video) over
 * `WS /api/gemini-live/live`.
 *
 * The browser streams 16 kHz PCM16 microphone audio and JPEG frames; the backend forwards them
 * to Gemini Live and relays the model's 24 kHz PCM16 audio plus both transcripts. Audio capture
 * and playback use Web Audio, so nothing is re-synthesised with speechSynthesis.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { liveCopilotSocketUrl } from '../api/kaizenApi';

export type LiveStatus = 'idle' | 'connecting' | 'ready' | 'error' | 'unavailable';

export interface LiveTurn {
  id: number;
  speaker: 'technician' | 'copilot';
  text: string;
}

export interface LiveCopilot {
  status: LiveStatus;
  error: string | null;
  /** Streaming technician speech (input transcription). */
  technicianText: string;
  /** Streaming Copilot speech (output transcription). */
  copilotText: string;
  turns: LiveTurn[];
  speaking: boolean;
  micOn: boolean;
  framesSent: number;
  model: string | null;
  start: () => Promise<void>;
  stop: () => void;
  setMic: (on: boolean) => void;
  sendFrame: (frame: Blob) => void;
  sendText: (text: string) => void;
  interrupt: () => void;
}

const INPUT_RATE = 16_000;
const MAX_TURNS = 12;

function base64ToInt16(b64: string): Int16Array {
  const binary = atob(b64);
  const view = new DataView(new ArrayBuffer(binary.length));
  for (let i = 0; i < binary.length; i += 1) view.setUint8(i, binary.charCodeAt(i));
  return new Int16Array(view.buffer.byteLength % 2 === 0 ? view.buffer : view.buffer.slice(0, -1));
}

function int16ToBase64(samples: Int16Array): string {
  const bytes = new Uint8Array(samples.buffer, samples.byteOffset, samples.byteLength);
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

/** Downmixes and decimates a float block to 16 kHz PCM16. */
export function toPcm16(input: Float32Array, sourceRate: number): Int16Array {
  const ratio = sourceRate / INPUT_RATE;
  const outLength = Math.floor(input.length / ratio);
  const out = new Int16Array(outLength);
  for (let i = 0; i < outLength; i += 1) {
    const start = Math.floor(i * ratio);
    const end = Math.min(input.length, Math.floor((i + 1) * ratio));
    let sum = 0;
    for (let j = start; j < end; j += 1) sum += input[j];
    const sample = Math.max(-1, Math.min(1, sum / Math.max(1, end - start)));
    out[i] = sample < 0 ? sample * 0x8000 : sample * 0x7fff;
  }
  return out;
}

export function useLiveCopilot(): LiveCopilot {
  const [status, setStatus] = useState<LiveStatus>('idle');
  const [error, setError] = useState<string | null>(null);
  const [technicianText, setTechnicianText] = useState('');
  const [copilotText, setCopilotText] = useState('');
  const [turns, setTurns] = useState<LiveTurn[]>([]);
  const [speaking, setSpeaking] = useState(false);
  const [micOn, setMicOn] = useState(true);
  const [framesSent, setFramesSent] = useState(0);
  const [model, setModel] = useState<string | null>(null);

  const wsRef = useRef<WebSocket | null>(null);
  const captureCtx = useRef<AudioContext | null>(null);
  const playCtx = useRef<AudioContext | null>(null);
  const processor = useRef<ScriptProcessorNode | null>(null);
  const micStream = useRef<MediaStream | null>(null);
  const micEnabled = useRef(true);
  const nextPlayTime = useRef(0);
  const activeSources = useRef(0);
  const turnId = useRef(0);
  const speaker = useRef<'technician' | 'copilot'>('copilot');
  const pendingTech = useRef('');
  const pendingCopilot = useRef('');

  const pushTurn = useCallback((who: 'technician' | 'copilot', text: string) => {
    const clean = text.trim();
    if (!clean) return;
    turnId.current += 1;
    setTurns((list) => [...list.slice(-(MAX_TURNS - 1)), { id: turnId.current, speaker: who, text: clean }]);
  }, []);

  const stopPlayback = useCallback(() => {
    activeSources.current = 0;
    nextPlayTime.current = 0;
    setSpeaking(false);
  }, []);

  const playAudio = useCallback(
    (b64: string) => {
      const ctx = playCtx.current;
      if (!ctx) return;
      const pcm = base64ToInt16(b64);
      if (pcm.length === 0) return;
      const buffer = ctx.createBuffer(1, pcm.length, 24_000);
      const channel = buffer.getChannelData(0);
      for (let i = 0; i < pcm.length; i += 1) channel[i] = pcm[i] / 0x8000;
      const source = ctx.createBufferSource();
      source.buffer = buffer;
      source.connect(ctx.destination);
      const start = Math.max(ctx.currentTime + 0.02, nextPlayTime.current);
      nextPlayTime.current = start + buffer.duration;
      activeSources.current += 1;
      setSpeaking(true);
      source.onended = () => {
        activeSources.current = Math.max(0, activeSources.current - 1);
        if (activeSources.current === 0) setSpeaking(false);
      };
      source.start(start);
    },
    [],
  );

  const stop = useCallback(() => {
    processor.current?.disconnect();
    processor.current = null;
    micStream.current?.getTracks().forEach((t) => t.stop());
    micStream.current = null;
    void captureCtx.current?.close().catch(() => undefined);
    captureCtx.current = null;
    void playCtx.current?.close().catch(() => undefined);
    playCtx.current = null;
    stopPlayback();
    if (wsRef.current) {
      wsRef.current.onclose = null;
      wsRef.current.close();
      wsRef.current = null;
    }
    setStatus('idle');
    setSpeaking(false);
  }, [stopPlayback]);

  const start = useCallback(async () => {
    if (status === 'connecting' || status === 'ready') return;
    setStatus('connecting');
    setError(null);
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      });
      micStream.current = stream;
      const ws = new WebSocket(liveCopilotSocketUrl());
      wsRef.current = ws;

      playCtx.current = new AudioContext();

      ws.onmessage = (event: MessageEvent<string>) => {
        let msg: Record<string, unknown>;
        try {
          msg = JSON.parse(event.data) as Record<string, unknown>;
        } catch {
          return;
        }
        const type = msg.type;
        if (type === 'ready') {
          setModel(typeof msg.model === 'string' ? msg.model : null);
          setStatus('ready');
        } else if (type === 'audio' && typeof msg.data === 'string') {
          playAudio(msg.data);
        } else if (type === 'transcript') {
          const who = msg.speaker === 'technician' ? 'technician' : 'copilot';
          const text = typeof msg.text === 'string' ? msg.text : '';
          const final = Boolean(msg.final);
          speaker.current = who;
          if (who === 'technician') {
            pendingTech.current += text;
            setTechnicianText(pendingTech.current);
            if (final) {
              pushTurn('technician', pendingTech.current);
              pendingTech.current = '';
              setTechnicianText('');
            }
          } else {
            pendingCopilot.current += text;
            setCopilotText(pendingCopilot.current);
            if (final) {
              pushTurn('copilot', pendingCopilot.current);
              pendingCopilot.current = '';
              setCopilotText('');
            }
          }
        } else if (type === 'interrupted') {
          stopPlayback();
        } else if (type === 'error') {
          setError(typeof msg.message === 'string' ? msg.message : 'Live Copilot error');
          setStatus('error');
        }
      };

      ws.onerror = () => {
        setError('Live Copilot connection failed');
        setStatus('error');
      };
      ws.onclose = () => {
        if (wsRef.current === ws) {
          wsRef.current = null;
          setStatus((s) => (s === 'error' ? s : 'idle'));
        }
      };

      ws.onopen = () => {
        const ctx = new AudioContext();
        captureCtx.current = ctx;
        const source = ctx.createMediaStreamSource(stream);
        const node = ctx.createScriptProcessor(2048, 1, 1);
        processor.current = node;
        node.onaudioprocess = (event) => {
          if (!micEnabled.current || ws.readyState !== WebSocket.OPEN) return;
          const pcm = toPcm16(event.inputBuffer.getChannelData(0), ctx.sampleRate);
          if (pcm.length === 0) return;
          ws.send(JSON.stringify({ type: 'audio', data: int16ToBase64(pcm) }));
        };
        source.connect(node);
        node.connect(ctx.destination);
      };
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Microphone unavailable');
      setStatus('error');
      stop();
    }
  }, [playAudio, pushTurn, status, stop, stopPlayback]);

  const setMic = useCallback((on: boolean) => {
    micEnabled.current = on;
    setMicOn(on);
  }, []);

  const sendFrame = useCallback((frame: Blob) => {
    const ws = wsRef.current;
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    frame.arrayBuffer().then((buffer) => {
      if (ws.readyState !== WebSocket.OPEN) return;
      ws.send(buffer);
      setFramesSent((n) => n + 1);
    }).catch(() => undefined);
  }, []);

  const sendText = useCallback((text: string) => {
    const ws = wsRef.current;
    if (!ws || ws.readyState !== WebSocket.OPEN || !text.trim()) return;
    ws.send(JSON.stringify({ type: 'text', text: text.trim() }));
    pushTurn('technician', text);
  }, [pushTurn]);

  const interrupt = useCallback(() => {
    stopPlayback();
    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: 'stop' }));
  }, [stopPlayback]);

  useEffect(() => stop, [stop]);

  return {
    status,
    error,
    technicianText,
    copilotText,
    turns,
    speaking,
    micOn,
    framesSent,
    model,
    start,
    stop,
    setMic,
    sendFrame,
    sendText,
    interrupt,
  };
}
