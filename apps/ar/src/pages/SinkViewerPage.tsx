import React, { useCallback, useEffect, useRef, useState } from 'react';
import NavBar, { type ArRoute } from '../components/NavBar';
import { formatBytes } from '../lib/storage';
import { fetchSinkStreams, resolveSinkHttpUrl, resolveSinkWsUrl } from '../lib/streamSink';
import type { StreamDetailResponse, StreamSummary } from '../types/ar';

interface SinkViewerPageProps {
  onNavigate: (route: ArRoute) => void;
}

const DEFAULT_ICE_SERVERS: RTCIceServer[] = [
  { urls: 'stun:stun.l.google.com:19302' },
  { urls: 'stun:stun1.l.google.com:19302' },
];

export default function SinkViewerPage({ onNavigate }: SinkViewerPageProps): React.ReactElement {
  const webrtcVideoRef = useRef<HTMLVideoElement | null>(null);
  const mseVideoRef = useRef<HTMLVideoElement | null>(null);

  const [streams, setStreams] = useState<StreamSummary[]>([]);
  const [selectedStreamId, setSelectedStreamId] = useState<string>('kaizen-ar-live');
  const [detail, setDetail] = useState<StreamDetailResponse | null>(null);
  const [webrtcStatus, setWebrtcStatus] = useState<string>('Waiting for publisher');
  const [hasWebRtcStream, setHasWebRtcStream] = useState(false);
  const [mseStatus, setMseStatus] = useState<string>('Idle');
  const [frameTick, setFrameTick] = useState(0);
  const [sinkError, setSinkError] = useState<string | null>(null);

  const loadStreams = useCallback(async () => {
    try {
      const list = await fetchSinkStreams();
      setStreams(list);
      setSinkError(null);
      if (list.length > 0 && !list.some((s) => s.stream_id === selectedStreamId)) {
        setSelectedStreamId(list[0].stream_id);
      }
    } catch (err) {
      setSinkError(err instanceof Error ? err.message : 'Unable to reach Cloud Run sink');
    }
  }, [selectedStreamId]);

  const loadDetail = useCallback(async () => {
    if (!selectedStreamId) return;
    try {
      const res = await fetch(
        resolveSinkHttpUrl(`/api/ar/streams/${encodeURIComponent(selectedStreamId)}`),
        { cache: 'no-store' },
      );
      if (res.ok) {
        const body = (await res.json()) as StreamDetailResponse;
        setDetail(body);
        setFrameTick((t) => t + 1);
      } else if (res.status === 404) {
        setDetail(null);
      }
    } catch {
      // Ignore transient polling error
    }
  }, [selectedStreamId]);

  useEffect(() => {
    void loadStreams();
    void loadDetail();
    const id = window.setInterval(() => {
      void loadStreams();
      void loadDetail();
    }, 3000);
    return () => window.clearInterval(id);
  }, [loadDetail, loadStreams]);

  // Connect WebRTC viewer signaling to receive native MediaStream video track.
  useEffect(() => {
    if (!selectedStreamId || typeof RTCPeerConnection === 'undefined') return;
    setHasWebRtcStream(false);
    setWebrtcStatus('Connecting signaling...');

    let pc: RTCPeerConnection | null = null;
    const sigUrl = resolveSinkWsUrl(
      `/api/ar/ws/signal/${encodeURIComponent(selectedStreamId)}?role=viewer`,
    );
    const ws = new WebSocket(sigUrl);

    const ensurePeer = (): RTCPeerConnection => {
      if (pc) pc.close();
      const nextPc = new RTCPeerConnection({ iceServers: DEFAULT_ICE_SERVERS });
      pc = nextPc;

      nextPc.ontrack = (ev) => {
        const stream = ev.streams[0];
        if (stream && webrtcVideoRef.current) {
          webrtcVideoRef.current.srcObject = stream;
          void webrtcVideoRef.current.play().catch(() => undefined);
          setHasWebRtcStream(true);
          setWebrtcStatus('Receiving native WebRTC MediaStream');
        }
      };

      nextPc.onicecandidate = (ev) => {
        if (ev.candidate && ws.readyState === WebSocket.OPEN) {
          ws.send(
            JSON.stringify({
              type: 'ice-candidate',
              candidate: ev.candidate.toJSON(),
            }),
          );
        }
      };

      nextPc.onconnectionstatechange = () => {
        if (nextPc.connectionState === 'connected') {
          setWebrtcStatus('Native WebRTC Live');
        } else if (nextPc.connectionState === 'failed' || nextPc.connectionState === 'disconnected') {
          setWebrtcStatus(`WebRTC ${nextPc.connectionState} (using Sink WS relay)`);
        }
      };

      return nextPc;
    };

    ws.onopen = () => {
      setWebrtcStatus('Waiting for mobile publisher...');
    };

    ws.onmessage = async (event) => {
      if (typeof event.data !== 'string') return;
      let msg: {
        type?: string;
        sdp?: RTCSessionDescriptionInit;
        candidate?: RTCIceCandidateInit;
      };
      try {
        msg = JSON.parse(event.data);
      } catch {
        return;
      }

      if (msg.type === 'offer' && msg.sdp) {
        const activePc = ensurePeer();
        await activePc.setRemoteDescription(new RTCSessionDescription(msg.sdp));
        const answer = await activePc.createAnswer();
        await activePc.setLocalDescription(answer);
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: 'answer', sdp: activePc.localDescription }));
        }
      } else if (msg.type === 'ice-candidate' && msg.candidate && pc) {
        await pc.addIceCandidate(new RTCIceCandidate(msg.candidate));
      }
    };

    return () => {
      pc?.close();
      ws.close();
    };
  }, [selectedStreamId]);

  // Connect Cloud Run WebSocket watcher for MSE video relay playback.
  useEffect(() => {
    if (!selectedStreamId) return;
    const watchUrl = resolveSinkWsUrl(`/api/ar/ws/watch/${encodeURIComponent(selectedStreamId)}`);
    const ws = new WebSocket(watchUrl);
    ws.binaryType = 'arraybuffer';

    let mediaSource: MediaSource | null = null;
    let sourceBuffer: SourceBuffer | null = null;
    const pendingChunks: Uint8Array[] = [];
    let objectUrl: string | null = null;
    let mseReady = false;

    const flushQueue = (): void => {
      if (!sourceBuffer || sourceBuffer.updating || pendingChunks.length === 0) return;
      const next = pendingChunks.shift();
      if (!next) return;
      try {
        sourceBuffer.appendBuffer(next.buffer as ArrayBuffer);
      } catch {
        // Ignore append race if MSE resets
      }
    };

    const initMse = (mime: string): void => {
      if (
        typeof MediaSource === 'undefined' ||
        !MediaSource.isTypeSupported(mime) ||
        !mseVideoRef.current
      ) {
        setMseStatus(`Relay active (codec ${mime} not MSE-playable in this browser; use Download or WebRTC)`);
        return;
      }
      mediaSource = new MediaSource();
      objectUrl = URL.createObjectURL(mediaSource);
      mseVideoRef.current.src = objectUrl;
      mediaSource.addEventListener('sourceopen', () => {
        if (!mediaSource || mediaSource.readyState !== 'open') return;
        try {
          sourceBuffer = mediaSource.addSourceBuffer(mime);
          sourceBuffer.mode = 'sequence';
          sourceBuffer.addEventListener('updateend', flushQueue);
          mseReady = true;
          setMseStatus(`Cloud Run WS relay live (${mime})`);
          flushQueue();
        } catch {
          setMseStatus('MSE buffer init skipped');
        }
      });
    };

    ws.onmessage = (event) => {
      if (typeof event.data === 'string') {
        try {
          const msg = JSON.parse(event.data) as { type?: string; stream?: StreamSummary };
          if (msg.type === 'metadata' && msg.stream?.mime_type && !mediaSource) {
            initMse(msg.stream.mime_type);
          }
        } catch {
          // Ignore malformed JSON
        }
        return;
      }

      if (event.data instanceof ArrayBuffer) {
        if (!mediaSource) {
          initMse('video/webm;codecs=vp8');
        }
        pendingChunks.push(new Uint8Array(event.data as ArrayBuffer));
        if (mseReady) {
          flushQueue();
        }
      }
    };

    return () => {
      ws.close();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [selectedStreamId]);

  const activeSummary = detail?.stream;
  const recordingUrl = resolveSinkHttpUrl(
    `/api/ar/streams/${encodeURIComponent(selectedStreamId)}/recording`,
  );
  const latestFrameUrl = resolveSinkHttpUrl(
    `/api/ar/streams/${encodeURIComponent(selectedStreamId)}/latest-frame?t=${frameTick}`,
  );

  return (
    <div className="ar-page-wrap">
      <div className="app-backdrop" />
      <div className="ar-page-content">
        <header className="ar-page-header glass-card">
          <div>
            <p className="ar-eyebrow">CLOUD RUN VIDEO SINK · /SINK</p>
            <h1 className="ar-page-title">Live Native AR Video Feed Sink</h1>
            <p className="ar-page-sub">
              Receives the mobile AR composite <code>MediaStream</code> via WebRTC and live
              encoded chunks via Cloud Run WebSocket ingest.
            </p>
          </div>
          <NavBar currentRoute="/sink" onNavigate={onNavigate} />
        </header>

        {sinkError && (
          <div className="glass-card ar-error-card">
            <span className="material-symbols-outlined">cloud_off</span>
            <span>{sinkError}</span>
          </div>
        )}

        {/* Stream Selector */}
        <section className="glass-card ar-section-card">
          <div className="ar-section-head">
            <h2 className="ar-section-title">Active &amp; Recent Sink Streams</h2>
            <button type="button" className="ar-btn-secondary" onClick={() => void loadStreams()}>
              <span className="material-symbols-outlined">refresh</span>
              <span>Refresh</span>
            </button>
          </div>

          <div className="ar-stream-pills">
            {streams.length === 0 ? (
              <span className="ar-page-sub">
                No streams connected yet. Open <code>/</code> on mobile and tap Turn On Video &amp;
                AR.
              </span>
            ) : (
              streams.map((s) => (
                <button
                  key={s.stream_id}
                  type="button"
                  className={`ar-filter-pill ${selectedStreamId === s.stream_id ? 'is-active' : ''}`}
                  onClick={() => setSelectedStreamId(s.stream_id)}
                >
                  {s.active ? '● LIVE ' : ''}
                  {s.stream_id} ({formatBytes(s.bytes_received)})
                </button>
              ))
            )}
          </div>
        </section>

        {/* Dual Native Video Players */}
        <section className="ar-sink-grid">
          <div className="glass-card ar-section-card">
            <div className="ar-section-head">
              <h3>1. WebRTC Native MediaStream Feed</h3>
              <span className={`ar-chip ${hasWebRtcStream ? 'is-success' : 'is-neutral'}`}>
                {webrtcStatus}
              </span>
            </div>
            <video
              ref={webrtcVideoRef}
              className="ar-sink-video"
              playsInline
              muted
              autoPlay
              controls
            />
          </div>

          <div className="glass-card ar-section-card">
            <div className="ar-section-head">
              <h3>2. Cloud Run WS Relay Video Feed</h3>
              <span className="ar-chip is-accent">{mseStatus}</span>
            </div>
            <video
              ref={mseVideoRef}
              className="ar-sink-video"
              playsInline
              muted
              autoPlay
              controls
            />
          </div>
        </section>

        {/* Sink Stats + Latest 5s Frame + Recording Link */}
        {activeSummary && (
          <section className="glass-card ar-section-card">
            <div className="ar-section-head">
              <div>
                <h2 className="ar-section-title">Sink Stream Telemetry: {activeSummary.stream_id}</h2>
                <p className="ar-page-sub">
                  Codec: <code>{activeSummary.mime_type}</code> · {activeSummary.width}x
                  {activeSummary.height} @ {activeSummary.fps} fps · AR Object:{' '}
                  <strong>{activeSummary.ar_object}</strong>
                </p>
              </div>
              {activeSummary.bytes_received > 0 && (
                <a
                  href={recordingUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="ar-btn-primary"
                >
                  <span className="material-symbols-outlined">download</span>
                  <span>Play / Download Buffered Feed</span>
                </a>
              )}
            </div>

            <div className="ar-kpi-grid">
              <div className="ar-kpi-card ar-inset">
                <span className="ar-eyebrow">BYTES RECEIVED</span>
                <strong className="ar-kpi-value">
                  {formatBytes(activeSummary.bytes_received)}
                </strong>
              </div>
              <div className="ar-kpi-card ar-inset">
                <span className="ar-eyebrow">CHUNKS</span>
                <strong className="ar-kpi-value">{activeSummary.chunks_received}</strong>
              </div>
              <div className="ar-kpi-card ar-inset">
                <span className="ar-eyebrow">WATCHERS / RTC</span>
                <strong className="ar-kpi-value">
                  {activeSummary.watchers_count} / {activeSummary.webrtc_peers_count}
                </strong>
              </div>
              <div className="ar-kpi-card ar-inset">
                <span className="ar-eyebrow">STATUS</span>
                <strong className="ar-kpi-value">
                  {activeSummary.active ? 'LIVE' : 'ENDED'}
                </strong>
              </div>
            </div>

            {activeSummary.has_latest_frame && (
              <div className="ar-latest-frame-box">
                <span className="ar-eyebrow">LATEST 5S SNAPSHOT AT SINK</span>
                <img
                  src={latestFrameUrl}
                  alt="Latest 5-second verification snapshot at sink"
                  className="ar-sink-thumb"
                />
              </div>
            )}

            <div className="ar-log-list">
              {(detail?.logs ?? [])
                .slice()
                .reverse()
                .map((log) => (
                  <div key={log.id} className={`ar-log-row is-${log.level}`}>
                    <span className="ar-mono-sm">
                      {new Date(log.timestamp).toLocaleTimeString()}
                    </span>
                    <span className="ar-chip is-neutral">{log.event}</span>
                    <span className="ar-log-text">{log.detail}</span>
                  </div>
                ))}
            </div>
          </section>
        )}
      </div>
    </div>
  );
}
