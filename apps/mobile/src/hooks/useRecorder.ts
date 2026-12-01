/**
 * Records a real video clip from a camera MediaStream with MediaRecorder. The clip stays on the
 * phone for playback (`clipUrl`); callers upload a still from it, since the evidence endpoint
 * accepts one image. `supported` is false when the browser has no usable MediaRecorder.
 */
import { useCallback, useEffect, useRef, useState } from 'react';

const MIME_CANDIDATES = ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm', 'video/mp4'];

/** First container/codec this browser can record, or '' to let it choose. Null when unsupported. */
export function pickRecorderMimeType(): string | null {
  if (typeof MediaRecorder === 'undefined') return null;
  if (typeof MediaRecorder.isTypeSupported !== 'function') return '';
  return MIME_CANDIDATES.find((type) => MediaRecorder.isTypeSupported(type)) ?? '';
}

export interface Recorder {
  supported: boolean;
  recording: boolean;
  /** Object URL of the last finished clip, revoked on `reset` and unmount. */
  clipUrl: string | null;
  clip: Blob | null;
  start: () => boolean;
  /** Stops recording; resolves with the clip once MediaRecorder has flushed it. */
  stop: () => Promise<Blob | null>;
  reset: () => void;
}

export function useRecorder(stream: MediaStream | null): Recorder {
  const recorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const stopResolvers = useRef<Array<(clip: Blob | null) => void>>([]);
  const urlRef = useRef<string | null>(null);
  const [recording, setRecording] = useState(false);
  const [clip, setClip] = useState<Blob | null>(null);
  const [clipUrl, setClipUrl] = useState<string | null>(null);
  const supported = Boolean(stream) && pickRecorderMimeType() !== null;

  const revoke = useCallback(() => {
    if (urlRef.current) URL.revokeObjectURL(urlRef.current);
    urlRef.current = null;
  }, []);

  const reset = useCallback(() => {
    revoke();
    setClip(null);
    setClipUrl(null);
  }, [revoke]);

  const start = useCallback((): boolean => {
    const mimeType = pickRecorderMimeType();
    if (!stream || mimeType === null || recorderRef.current) return false;
    reset();
    let recorder: MediaRecorder;
    try {
      recorder = new MediaRecorder(stream, mimeType ? { mimeType } : undefined);
    } catch {
      return false;
    }
    chunksRef.current = [];
    recorder.ondataavailable = (e: BlobEvent) => {
      if (e.data && e.data.size > 0) chunksRef.current.push(e.data);
    };
    recorder.onstop = () => {
      const blob = chunksRef.current.length
        ? new Blob(chunksRef.current, { type: recorder.mimeType || mimeType || 'video/webm' })
        : null;
      recorderRef.current = null;
      setRecording(false);
      if (blob) {
        revoke();
        urlRef.current = URL.createObjectURL(blob);
        setClipUrl(urlRef.current);
      }
      setClip(blob);
      stopResolvers.current.splice(0).forEach((resolve) => resolve(blob));
    };
    recorder.start(250);
    recorderRef.current = recorder;
    setRecording(true);
    return true;
  }, [stream, reset, revoke]);

  const stop = useCallback((): Promise<Blob | null> => {
    const recorder = recorderRef.current;
    if (!recorder || recorder.state === 'inactive') return Promise.resolve(null);
    return new Promise((resolve) => {
      stopResolvers.current.push(resolve);
      recorder.stop();
    });
  }, []);

  useEffect(
    () => () => {
      const recorder = recorderRef.current;
      if (recorder && recorder.state !== 'inactive') recorder.stop();
      revoke();
    },
    [revoke],
  );

  return { supported, recording, clipUrl, clip, start, stop, reset };
}
