/**
 * Opens the device's rear camera with getUserMedia and grabs JPEG frames from it.
 * `error` is set when there is no camera or permission was denied, so callers can fall back
 * to a file picker instead of uploading a fake image.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { coverCrop } from '../lib/cameraFrame';

export interface Camera {
  videoRef: React.RefObject<HTMLVideoElement>;
  ready: boolean;
  error: string | null;
  /** Live camera stream (for recording), or null when the camera is not ready. */
  stream: MediaStream | null;
  /**
   * Current frame as a JPEG data URL, or null when the camera is not ready. `maxWidth` scales
   * the frame down (keeping its aspect ratio) for payloads that do not need full resolution.
   * With an `overlay` (e.g. the 3D machine canvas), the frame is cropped to what the video shows
   * on screen (`object-fit: cover`) and the overlay is drawn on top, so it matches the screen.
   */
  grab: (options?: GrabOptions) => string | null;
  setTorch: (on: boolean) => void;
}

export interface GrabOptions {
  maxWidth?: number;
  quality?: number;
  /** Full-screen layer drawn over the frame, laid out like the video element on screen. */
  overlay?: CanvasImageSource | null;
}

export function useCamera(enabled: boolean): Camera {
  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const [ready, setReady] = useState(false);
  const [stream, setStream] = useState<MediaStream | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!enabled) return undefined;
    let cancelled = false;
    if (!navigator.mediaDevices?.getUserMedia) {
      setError('Camera is not available in this browser');
      return undefined;
    }
    navigator.mediaDevices
      .getUserMedia({ video: { facingMode: { ideal: 'environment' } }, audio: false })
      .then((stream) => {
        if (cancelled) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        streamRef.current = stream;
        setStream(stream);
        const video = videoRef.current;
        if (video) {
          video.srcObject = stream;
          video.onloadedmetadata = () => {
            void video.play();
            setReady(true);
          };
        }
      })
      .catch((err: unknown) => {
        if (!cancelled) setError(err instanceof Error ? err.message : 'Camera permission denied');
      });
    return () => {
      cancelled = true;
      streamRef.current?.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
      setStream(null);
      setReady(false);
    };
  }, [enabled]);

  const grab = useCallback((options?: GrabOptions): string | null => {
    const video = videoRef.current;
    if (!video || !video.videoWidth) return null;
    const overlay = options?.overlay ?? null;
    const crop =
      overlay && video.clientWidth && video.clientHeight
        ? coverCrop(video.videoWidth, video.videoHeight, video.clientWidth, video.clientHeight)
        : { sx: 0, sy: 0, sw: video.videoWidth, sh: video.videoHeight };
    const scale = options?.maxWidth ? Math.min(1, options.maxWidth / crop.sw) : 1;
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(crop.sw * scale);
    canvas.height = Math.round(crop.sh * scale);
    const ctx = canvas.getContext('2d');
    ctx?.drawImage(video, crop.sx, crop.sy, crop.sw, crop.sh, 0, 0, canvas.width, canvas.height);
    if (overlay) ctx?.drawImage(overlay, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL('image/jpeg', options?.quality ?? 0.88);
  }, []);

  const setTorch = useCallback((on: boolean) => {
    const track = streamRef.current?.getVideoTracks()[0];
    if (!track) return;
    // `torch` is a non-standard constraint supported on most Android browsers.
    track
      .applyConstraints({ advanced: [{ torch: on } as MediaTrackConstraintSet] })
      .catch(() => undefined);
  }, []);

  return { videoRef, ready, error, stream, grab, setTorch };
}

/** Reads a user-picked image file (or fetched image blob) as a data URL. */
export function readFileAsDataUrl(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error ?? new Error('Could not read file'));
    reader.readAsDataURL(file);
  });
}
