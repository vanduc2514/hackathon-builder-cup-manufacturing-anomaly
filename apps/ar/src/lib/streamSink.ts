import type {
  ArObjectType,
  SinkConnectionState,
  SinkTelemetryAck,
  StreamSummary,
  WebRtcState,
} from '../types/ar';

const DEFAULT_ICE_SERVERS: RTCIceServer[] = [
  { urls: 'stun:stun.l.google.com:19302' },
  { urls: 'stun:stun1.l.google.com:19302' },
];

export const PREFERRED_VIDEO_MIME_TYPES = [
  'video/webm;codecs=vp8',
  'video/webm;codecs=vp9',
  'video/webm',
  'video/mp4;codecs=avc1',
  'video/mp4',
] as const;

export function pickSupportedVideoMimeType(): string {
  if (typeof MediaRecorder === 'undefined' || typeof MediaRecorder.isTypeSupported !== 'function') {
    return 'video/webm';
  }
  for (const candidate of PREFERRED_VIDEO_MIME_TYPES) {
    if (MediaRecorder.isTypeSupported(candidate)) {
      return candidate;
    }
  }
  return '';
}

export function resolveSinkHttpUrl(path: string): string {
  const origin = (import.meta.env.VITE_AR_SINK_ORIGIN ?? '').trim().replace(/\/+$/, '');
  if (!origin) return path;
  return `${origin}${path.startsWith('/') ? path : `/${path}`}`;
}

export function resolveSinkWsUrl(path: string): string {
  const origin = (import.meta.env.VITE_AR_SINK_ORIGIN ?? '').trim().replace(/\/+$/, '');
  if (origin) {
    const wsBase = origin.replace(/^http:/i, 'ws:').replace(/^https:/i, 'wss:');
    return `${wsBase}${path.startsWith('/') ? path : `/${path}`}`;
  }
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${proto}//${window.location.host}${path.startsWith('/') ? path : `/${path}`}`;
}

export interface StreamPublisherCallbacks {
  onSinkState: (state: SinkConnectionState) => void;
  onWebRtcState: (state: WebRtcState) => void;
  onAck: (ack: SinkTelemetryAck) => void;
  onChunkSent: (totalBytes: number, totalChunks: number) => void;
  onLog: (category: 'STREAM' | 'WEBRTC', message: string, level?: 'info' | 'warn' | 'error') => void;
}

export class ArSinkPublisher {
  private readonly streamId: string;
  private readonly compositeStream: MediaStream;
  private readonly callbacks: StreamPublisherCallbacks;

  private ingestWs: WebSocket | null = null;
  private signalWs: WebSocket | null = null;
  private recorder: MediaRecorder | null = null;
  private peerConnections = new Map<string, RTCPeerConnection>();
  private heartbeatTimer: number | null = null;

  private bytesSent = 0;
  private chunksSent = 0;
  private mimeType = 'video/webm';
  private stopped = false;

  constructor(
    streamId: string,
    compositeStream: MediaStream,
    callbacks: StreamPublisherCallbacks,
  ) {
    this.streamId = streamId;
    this.compositeStream = compositeStream;
    this.callbacks = callbacks;
  }

  public getMimeType(): string {
    return this.mimeType;
  }

  public getStats(): { bytesSent: number; chunksSent: number } {
    return { bytesSent: this.bytesSent, chunksSent: this.chunksSent };
  }

  public start(meta: {
    width: number;
    height: number;
    fps: number;
    arObject: ArObjectType;
  }): void {
    this.stopped = false;
    this.mimeType = pickSupportedVideoMimeType() || 'video/webm';
    this.callbacks.onSinkState('connecting');
    this.callbacks.onWebRtcState('signaling');

    this.startIngestSocket(meta);
    this.startSignalingSocket();
  }

  public sendSnapshotTelemetry(elapsedSec: number, imageDataUrl: string): void {
    if (!this.ingestWs || this.ingestWs.readyState !== WebSocket.OPEN) return;
    try {
      this.ingestWs.send(
        JSON.stringify({
          type: 'snapshot',
          elapsedSec,
          imageDataUrl,
        }),
      );
    } catch {
      // Non-fatal if socket closed mid-frame
    }
  }

  private startIngestSocket(meta: {
    width: number;
    height: number;
    fps: number;
    arObject: ArObjectType;
  }): void {
    const wsUrl = resolveSinkWsUrl(`/api/ar/ws/ingest/${encodeURIComponent(this.streamId)}`);
    const ws = new WebSocket(wsUrl);
    ws.binaryType = 'arraybuffer';
    this.ingestWs = ws;

    ws.onopen = () => {
      if (this.stopped) {
        ws.close();
        return;
      }
      this.callbacks.onSinkState('streaming');
      this.callbacks.onLog('STREAM', `Connected to Cloud Run video sink (${wsUrl})`);

      ws.send(
        JSON.stringify({
          type: 'metadata',
          mimeType: this.mimeType,
          width: meta.width,
          height: meta.height,
          fps: meta.fps,
          arObject: meta.arObject,
          userAgent: navigator.userAgent,
        }),
      );

      this.startMediaRecorder();
      this.heartbeatTimer = window.setInterval(() => {
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: 'heartbeat' }));
        }
      }, 4000);
    };

    ws.onmessage = (event) => {
      if (typeof event.data !== 'string') return;
      try {
        const msg = JSON.parse(event.data) as {
          type?: string;
          streamId?: string;
          chunksReceived?: number;
          bytesReceived?: number;
          watchersCount?: number;
          webrtcPeersCount?: number;
        };
        if (msg.type === 'ack') {
          this.callbacks.onAck({
            streamId: msg.streamId ?? this.streamId,
            chunksReceived: msg.chunksReceived ?? 0,
            bytesReceived: msg.bytesReceived ?? 0,
            watchersCount: msg.watchersCount ?? 0,
            webrtcPeersCount: msg.webrtcPeersCount ?? 0,
          });
        }
      } catch {
        // Ignore non-JSON ack
      }
    };

    ws.onerror = () => {
      if (!this.stopped) {
        this.callbacks.onSinkState('error');
        this.callbacks.onLog('STREAM', 'Sink ingest WebSocket error', 'error');
      }
    };

    ws.onclose = () => {
      if (this.heartbeatTimer !== null) {
        window.clearInterval(this.heartbeatTimer);
        this.heartbeatTimer = null;
      }
      if (!this.stopped) {
        this.callbacks.onSinkState('closed');
        this.callbacks.onLog('STREAM', 'Sink ingest WebSocket closed', 'warn');
      }
    };
  }

  private startMediaRecorder(): void {
    if (typeof MediaRecorder === 'undefined') {
      this.callbacks.onLog('STREAM', 'MediaRecorder API unavailable on this browser', 'error');
      return;
    }

    const options: MediaRecorderOptions = this.mimeType
      ? { mimeType: this.mimeType, videoBitsPerSecond: 1_200_000 }
      : { videoBitsPerSecond: 1_200_000 };

    try {
      const rec = new MediaRecorder(this.compositeStream, options);
      this.recorder = rec;
      this.mimeType = rec.mimeType || this.mimeType;

      rec.ondataavailable = async (ev: BlobEvent) => {
        if (this.stopped || !ev.data || ev.data.size === 0) return;
        if (!this.ingestWs || this.ingestWs.readyState !== WebSocket.OPEN) return;

        const buffer = await ev.data.arrayBuffer();
        if (this.stopped || this.ingestWs.readyState !== WebSocket.OPEN) return;

        this.ingestWs.send(buffer);
        this.bytesSent += buffer.byteLength;
        this.chunksSent += 1;
        this.callbacks.onChunkSent(this.bytesSent, this.chunksSent);
      };

      rec.onerror = () => {
        this.callbacks.onLog('STREAM', 'MediaRecorder encoding error', 'error');
      };

      rec.start(500);
      this.callbacks.onLog(
        'STREAM',
        `Native captureStream MediaRecorder started (${this.mimeType})`,
      );
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      this.callbacks.onSinkState('error');
      this.callbacks.onLog('STREAM', `Failed to start MediaRecorder: ${detail}`, 'error');
    }
  }

  private startSignalingSocket(): void {
    if (typeof RTCPeerConnection === 'undefined') {
      this.callbacks.onWebRtcState('disconnected');
      return;
    }

    const sigUrl = resolveSinkWsUrl(
      `/api/ar/ws/signal/${encodeURIComponent(this.streamId)}?role=publisher`,
    );
    const ws = new WebSocket(sigUrl);
    this.signalWs = ws;

    ws.onmessage = async (event) => {
      if (typeof event.data !== 'string') return;
      let msg: {
        type?: string;
        peerId?: string;
        fromPeerId?: string;
        sdp?: RTCSessionDescriptionInit;
        candidate?: RTCIceCandidateInit;
      };
      try {
        msg = JSON.parse(event.data);
      } catch {
        return;
      }

      if (msg.type === 'viewer-joined' && msg.peerId) {
        await this.createOfferForViewer(msg.peerId);
      } else if (msg.type === 'answer' && msg.fromPeerId && msg.sdp) {
        const pc = this.peerConnections.get(msg.fromPeerId);
        if (pc) {
          await pc.setRemoteDescription(new RTCSessionDescription(msg.sdp));
        }
      } else if (msg.type === 'ice-candidate' && msg.fromPeerId && msg.candidate) {
        const pc = this.peerConnections.get(msg.fromPeerId);
        if (pc) {
          await pc.addIceCandidate(new RTCIceCandidate(msg.candidate));
        }
      } else if (msg.type === 'viewer-left' && msg.peerId) {
        this.closePeer(msg.peerId);
      }
    };

    ws.onerror = () => {
      if (!this.stopped) {
        this.callbacks.onWebRtcState('disconnected');
      }
    };
  }

  private async createOfferForViewer(viewerPeerId: string): Promise<void> {
    this.closePeer(viewerPeerId);
    this.callbacks.onWebRtcState('connecting');

    const pc = new RTCPeerConnection({ iceServers: DEFAULT_ICE_SERVERS });
    this.peerConnections.set(viewerPeerId, pc);

    this.compositeStream.getVideoTracks().forEach((track) => {
      pc.addTrack(track, this.compositeStream);
    });

    pc.onicecandidate = (ev) => {
      if (ev.candidate && this.signalWs?.readyState === WebSocket.OPEN) {
        this.signalWs.send(
          JSON.stringify({
            type: 'ice-candidate',
            targetPeerId: viewerPeerId,
            candidate: ev.candidate.toJSON(),
          }),
        );
      }
    };

    pc.onconnectionstatechange = () => {
      if (pc.connectionState === 'connected') {
        this.callbacks.onWebRtcState('connected');
        this.callbacks.onLog('WEBRTC', `Native WebRTC video feed connected to sink (${viewerPeerId})`);
      } else if (
        pc.connectionState === 'failed' ||
        pc.connectionState === 'disconnected' ||
        pc.connectionState === 'closed'
      ) {
        if (this.peerConnections.size <= 1) {
          this.callbacks.onWebRtcState('signaling');
        }
      }
    };

    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    if (this.signalWs?.readyState === WebSocket.OPEN) {
      this.signalWs.send(
        JSON.stringify({
          type: 'offer',
          targetPeerId: viewerPeerId,
          sdp: pc.localDescription,
        }),
      );
    }
  }

  private closePeer(peerId: string): void {
    const pc = this.peerConnections.get(peerId);
    if (pc) {
      pc.close();
      this.peerConnections.delete(peerId);
    }
  }

  public stop(): void {
    this.stopped = true;
    if (this.heartbeatTimer !== null) {
      window.clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    if (this.recorder && this.recorder.state !== 'inactive') {
      try {
        this.recorder.stop();
      } catch {
        // Ignore stop race
      }
    }
    this.recorder = null;

    for (const peerId of Array.from(this.peerConnections.keys())) {
      this.closePeer(peerId);
    }

    if (this.ingestWs) {
      this.ingestWs.close();
      this.ingestWs = null;
    }
    if (this.signalWs) {
      this.signalWs.close();
      this.signalWs = null;
    }
    this.callbacks.onSinkState('closed');
    this.callbacks.onWebRtcState('idle');
  }
}

export async function fetchSinkStreams(): Promise<StreamSummary[]> {
  const res = await fetch(resolveSinkHttpUrl('/api/ar/streams'), { cache: 'no-store' });
  if (!res.ok) {
    throw new Error(`Sink returned HTTP ${res.status}`);
  }
  return (await res.json()) as StreamSummary[];
}
