export type ArObjectType = 'robot' | 'spindle' | 'cube';

export type CameraFacing = 'environment' | 'user';

export type SinkConnectionState = 'idle' | 'connecting' | 'streaming' | 'error' | 'closed';

export type WebRtcState = 'idle' | 'signaling' | 'connecting' | 'connected' | 'disconnected';

export type ArLogLevel = 'info' | 'warn' | 'error';

export type ArLogCategory = 'STORAGE' | 'CAMERA' | 'AR' | 'STREAM' | 'SNAPSHOT' | 'WEBRTC';

export interface ArLogEntry {
  id: string;
  timestamp: string;
  elapsedSec: number;
  level: ArLogLevel;
  category: ArLogCategory;
  message: string;
  meta?: Record<string, string | number | boolean>;
}

export interface ArScreenshotEntry {
  id: string;
  timestamp: string;
  elapsedSec: number;
  arObject: ArObjectType;
  fps: number;
  resolution: string;
  bytesStreamed: number;
  chunksSent: number;
  sinkState: SinkConnectionState;
  webrtcState: WebRtcState;
  dataUrl: string;
}

export interface ArSessionMeta {
  sessionId: string;
  streamId: string;
  cleanedAt: string;
  userAgent: string;
  path: string;
}

export interface ArStorageSnapshot {
  session: ArSessionMeta | null;
  logs: ArLogEntry[];
  screenshots: ArScreenshotEntry[];
  bytesUsed: number;
}

export interface SinkTelemetryAck {
  streamId: string;
  chunksReceived: number;
  bytesReceived: number;
  watchersCount: number;
  webrtcPeersCount: number;
}

export interface StreamSummary {
  stream_id: string;
  active: boolean;
  mime_type: string;
  width: number;
  height: number;
  fps: number;
  ar_object: string;
  bytes_received: number;
  chunks_received: number;
  buffered_bytes: number;
  watchers_count: number;
  webrtc_peers_count: number;
  started_at: string;
  last_chunk_at: string | null;
  latest_snapshot_at: string | null;
  has_latest_frame: boolean;
}

export interface SinkLogEntry {
  id: string;
  timestamp: string;
  level: string;
  event: string;
  stream_id: string;
  detail: string;
}

export interface StreamDetailResponse {
  stream: StreamSummary;
  logs: SinkLogEntry[];
}
