"""Standalone FastAPI WebSocket + HTTP Video Sink for the mobile AR webapp."""

from __future__ import annotations

import asyncio
import base64
import json
import logging
import os
import uuid
from collections import deque
from datetime import datetime, timezone
from typing import Any, Optional

from fastapi import FastAPI, HTTPException, Query, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import Response

from ar_sink.models import (
    SinkHealthResponse,
    SinkLogEntry,
    StreamDetailResponse,
    StreamSummary,
)

LOG_LEVEL = os.getenv("LOG_LEVEL", "INFO").upper()
logging.basicConfig(level=LOG_LEVEL)
logger = logging.getLogger("ar_sink.server")

MAX_STREAMS = 8
MAX_BUFFER_BYTES_PER_STREAM = 32 * 1024 * 1024  # 32 MiB bounded ring per stream
MAX_LOGS_PER_STREAM = 120


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def _parse_cors_origins() -> list[str]:
    raw = os.getenv("CORS_ORIGINS", "*").strip()
    if not raw or raw == "*":
        return ["*"]
    return [origin.strip() for origin in raw.split(",") if origin.strip()]


class StreamSession:
    """In-memory state, bounded video buffer, and pub/sub sockets for one AR stream."""

    def __init__(self, stream_id: str) -> None:
        self.stream_id: str = stream_id
        self.active: bool = True
        self.mime_type: str = "video/webm"
        self.width: int = 720
        self.height: int = 1280
        self.fps: int = 30
        self.ar_object: str = "robot"
        self.user_agent: str = ""
        self.started_at: str = _now_iso()
        self.last_chunk_at: Optional[str] = None
        self.latest_snapshot_at: Optional[str] = None
        self.latest_frame_bytes: Optional[bytes] = None
        self.latest_frame_mime: str = "image/jpeg"

        self.bytes_received: int = 0
        self.chunks_received: int = 0

        # Preserve chunk 0 (container init segment) separately so newly connected
        # watchers and recording downloads always receive a valid header.
        self.init_chunk: Optional[bytes] = None
        self.media_chunks: deque[bytes] = deque()
        self.buffered_media_bytes: int = 0

        self.watchers: set[WebSocket] = set()
        self.publisher_signal_ws: Optional[WebSocket] = None
        self.viewer_signal_sockets: dict[str, WebSocket] = {}
        self.logs: deque[SinkLogEntry] = deque(maxlen=MAX_LOGS_PER_STREAM)

    def add_log(self, event: str, detail: str, level: str = "info") -> None:
        """Records a structured server-side log entry for this stream."""
        self.logs.append(
            SinkLogEntry(
                id=uuid.uuid4().hex[:10],
                timestamp=_now_iso(),
                level=level,
                event=event,
                stream_id=self.stream_id,
                detail=detail,
            )
        )

    def reset_media_buffer(self) -> None:
        """Clears buffered media chunks when a new publisher session starts."""
        self.init_chunk = None
        self.media_chunks.clear()
        self.buffered_media_bytes = 0
        self.bytes_received = 0
        self.chunks_received = 0
        self.started_at = _now_iso()
        self.last_chunk_at = None
        self.active = True

    def append_chunk(self, chunk: bytes) -> None:
        """Appends a binary MediaRecorder chunk while enforcing the memory cap."""
        self.chunks_received += 1
        self.bytes_received += len(chunk)
        self.last_chunk_at = _now_iso()

        if self.init_chunk is None:
            self.init_chunk = chunk
            return

        max_tail = max(0, MAX_BUFFER_BYTES_PER_STREAM - len(self.init_chunk))
        if len(chunk) > max_tail:
            return

        while self.buffered_media_bytes + len(chunk) > max_tail and self.media_chunks:
            dropped = self.media_chunks.popleft()
            self.buffered_media_bytes -= len(dropped)

        self.media_chunks.append(chunk)
        self.buffered_media_bytes += len(chunk)

    def recording_bytes(self) -> bytes:
        """Returns the full buffered native video container bytes."""
        if self.init_chunk is None:
            return b""
        return b"".join([self.init_chunk, *self.media_chunks])

    def to_summary(self) -> StreamSummary:
        """Builds a public summary snapshot of this stream."""
        total_buffered = (
            len(self.init_chunk) if self.init_chunk else 0
        ) + self.buffered_media_bytes
        return StreamSummary(
            stream_id=self.stream_id,
            active=self.active,
            mime_type=self.mime_type,
            width=self.width,
            height=self.height,
            fps=self.fps,
            ar_object=self.ar_object,
            bytes_received=self.bytes_received,
            chunks_received=self.chunks_received,
            buffered_bytes=total_buffered,
            watchers_count=len(self.watchers),
            webrtc_peers_count=len(self.viewer_signal_sockets),
            started_at=self.started_at,
            last_chunk_at=self.last_chunk_at,
            latest_snapshot_at=self.latest_snapshot_at,
            has_latest_frame=self.latest_frame_bytes is not None,
        )


class StreamRegistry:
    """Bounded registry holding active and recent AR video stream sessions."""

    def __init__(self) -> None:
        self._streams: dict[str, StreamSession] = {}

    def get_or_create(self, stream_id: str) -> StreamSession:
        """Fetches an existing stream session or creates a new one (evicting oldest idle)."""
        if stream_id in self._streams:
            return self._streams[stream_id]

        if len(self._streams) >= MAX_STREAMS:
            evict_id = next(
                (sid for sid, sess in self._streams.items() if not sess.active),
                next(iter(self._streams)),
            )
            self._streams.pop(evict_id, None)

        session = StreamSession(stream_id=stream_id)
        self._streams[stream_id] = session
        return session

    def get(self, stream_id: str) -> Optional[StreamSession]:
        """Returns a stream session if it exists."""
        return self._streams.get(stream_id)

    def list_summaries(self) -> list[StreamSummary]:
        """Returns summaries sorted with active streams first, newest first."""
        sessions = sorted(
            self._streams.values(),
            key=lambda s: (s.active, s.started_at),
            reverse=True,
        )
        return [s.to_summary() for s in sessions]

    def active_count(self) -> int:
        """Returns the number of currently publishing streams."""
        return sum(1 for s in self._streams.values() if s.active)

    def total_count(self) -> int:
        """Returns total tracked streams in memory."""
        return len(self._streams)


registry = StreamRegistry()

app = FastAPI(
    title="kAIzen AR Video Sink",
    version="0.1.0",
    description="Standalone WebSocket + WebRTC signaling video sink for the mobile AR webapp.",
)

cors_origins = _parse_cors_origins()
app.add_middleware(
    CORSMiddleware,
    allow_origins=cors_origins,
    allow_credentials=False,
    allow_methods=["GET", "POST", "OPTIONS"],
    allow_headers=["*"],
)


@app.get("/health", response_model=SinkHealthResponse, include_in_schema=False)
@app.get("/healthz", response_model=SinkHealthResponse, include_in_schema=False)
async def health() -> SinkHealthResponse:
    """Fast Cloud Run liveness and startup probe."""
    return SinkHealthResponse(
        status="healthy",
        service="kaizen-ar-sink",
        active_streams=registry.active_count(),
        total_streams=registry.total_count(),
    )


@app.get("/api/ar/streams", response_model=list[StreamSummary])
async def list_streams() -> list[StreamSummary]:
    """Lists active and recent AR video streams received by the sink."""
    return registry.list_summaries()


@app.get("/api/ar/streams/{stream_id}", response_model=StreamDetailResponse)
async def get_stream_detail(stream_id: str) -> StreamDetailResponse:
    """Returns status metrics and server-side logs for a specific stream."""
    session = registry.get(stream_id)
    if session is None:
        raise HTTPException(status_code=404, detail=f"Stream '{stream_id}' not found")
    return StreamDetailResponse(stream=session.to_summary(), logs=list(session.logs))


@app.get("/api/ar/streams/{stream_id}/recording")
async def get_stream_recording(stream_id: str) -> Response:
    """Downloads or plays the buffered native video stream received by the sink."""
    session = registry.get(stream_id)
    if session is None:
        raise HTTPException(status_code=404, detail=f"Stream '{stream_id}' not found")
    data = session.recording_bytes()
    if not data:
        raise HTTPException(status_code=404, detail="No video chunks received yet")
    base_mime = session.mime_type.split(";")[0].strip() or "video/webm"
    ext = "mp4" if "mp4" in base_mime else "webm"
    return Response(
        content=data,
        media_type=base_mime,
        headers={
            "Content-Disposition": f'inline; filename="{stream_id}.{ext}"',
            "Cache-Control": "no-store",
        },
    )


@app.get("/api/ar/streams/{stream_id}/latest-frame")
async def get_latest_frame(stream_id: str) -> Response:
    """Returns the latest verification JPEG frame received from the AR publisher."""
    session = registry.get(stream_id)
    if session is None or session.latest_frame_bytes is None:
        raise HTTPException(status_code=404, detail="No verification frame available")
    return Response(
        content=session.latest_frame_bytes,
        media_type=session.latest_frame_mime,
        headers={"Cache-Control": "no-store"},
    )


async def _broadcast_bytes(session: StreamSession, payload: bytes) -> None:
    if not session.watchers:
        return
    dead: list[WebSocket] = []
    for watcher in list(session.watchers):
        try:
            await watcher.send_bytes(payload)
        except Exception:
            dead.append(watcher)
    for ws in dead:
        session.watchers.discard(ws)


async def _broadcast_text(session: StreamSession, payload: dict[str, Any]) -> None:
    if not session.watchers:
        return
    text = json.dumps(payload)
    dead: list[WebSocket] = []
    for watcher in list(session.watchers):
        try:
            await watcher.send_text(text)
        except Exception:
            dead.append(watcher)
    for ws in dead:
        session.watchers.discard(ws)


def _decode_data_url(data_url: str) -> tuple[str, bytes]:
    if not data_url.startswith("data:") or "," not in data_url:
        raise ValueError("Invalid image data URL")
    header, encoded = data_url.split(",", 1)
    mime = header[5:].split(";")[0] or "image/jpeg"
    return mime, base64.b64decode(encoded)


@app.websocket("/api/ar/ws/ingest/{stream_id}")
async def ingest_stream(websocket: WebSocket, stream_id: str) -> None:
    """Receives live MediaRecorder video chunks and metadata from the mobile AR app."""
    await websocket.accept()
    session = registry.get_or_create(stream_id)
    session.reset_media_buffer()
    session.add_log("INGEST_CONNECTED", f"Publisher connected to sink for stream '{stream_id}'")
    logger.info("Ingest connected: stream=%s", stream_id)

    try:
        while True:
            message = await websocket.receive()
            msg_type = message.get("type")
            if msg_type == "websocket.disconnect":
                break

            raw_bytes = message.get("bytes")
            raw_text = message.get("text")

            if raw_bytes is not None:
                session.append_chunk(raw_bytes)
                await _broadcast_bytes(session, raw_bytes)
                if session.chunks_received == 1 or session.chunks_received % 5 == 0:
                    await websocket.send_text(
                        json.dumps(
                            {
                                "type": "ack",
                                "streamId": stream_id,
                                "chunksReceived": session.chunks_received,
                                "bytesReceived": session.bytes_received,
                                "watchersCount": len(session.watchers),
                                "webrtcPeersCount": len(session.viewer_signal_sockets),
                            }
                        )
                    )
            elif raw_text is not None:
                try:
                    data = json.loads(raw_text)
                except json.JSONDecodeError:
                    continue

                event_type = data.get("type")
                if event_type == "metadata":
                    session.mime_type = str(data.get("mimeType") or session.mime_type)
                    session.width = int(data.get("width") or session.width)
                    session.height = int(data.get("height") or session.height)
                    session.fps = int(data.get("fps") or session.fps)
                    session.ar_object = str(data.get("arObject") or session.ar_object)
                    session.user_agent = str(data.get("userAgent") or "")
                    session.add_log(
                        "STREAM_METADATA",
                        (
                            f"codec={session.mime_type} res={session.width}x{session.height} "
                            f"fps={session.fps} arObject={session.ar_object}"
                        ),
                    )
                    await _broadcast_text(
                        session,
                        {"type": "metadata", "stream": session.to_summary().model_dump()},
                    )
                elif event_type == "snapshot":
                    image_url = data.get("imageDataUrl")
                    if isinstance(image_url, str):
                        try:
                            mime, img_bytes = _decode_data_url(image_url)
                            session.latest_frame_mime = mime
                            session.latest_frame_bytes = img_bytes
                            session.latest_snapshot_at = _now_iso()
                            elapsed = data.get("elapsedSec", 0)
                            session.add_log(
                                "SNAPSHOT_RECEIVED",
                                f"5s verification frame at t+{elapsed}s ({len(img_bytes)} B)",
                            )
                        except ValueError:
                            session.add_log(
                                "SNAPSHOT_INVALID", "Malformed snapshot data URL", "warn"
                            )
                elif event_type == "heartbeat":
                    await websocket.send_text(
                        json.dumps(
                            {
                                "type": "ack",
                                "streamId": stream_id,
                                "chunksReceived": session.chunks_received,
                                "bytesReceived": session.bytes_received,
                                "watchersCount": len(session.watchers),
                                "webrtcPeersCount": len(session.viewer_signal_sockets),
                            }
                        )
                    )
    except WebSocketDisconnect:
        pass
    except Exception as exc:
        logger.warning("Ingest error for stream=%s: %s", stream_id, exc)
        session.add_log("INGEST_ERROR", str(exc), "error")
    finally:
        session.active = False
        session.add_log(
            "INGEST_DISCONNECTED",
            f"Stream ended ({session.chunks_received} chunks, {session.bytes_received} bytes)",
        )
        await _broadcast_text(session, {"type": "stream_ended", "streamId": stream_id})
        logger.info("Ingest disconnected: stream=%s", stream_id)


@app.websocket("/api/ar/ws/watch/{stream_id}")
async def watch_stream(websocket: WebSocket, stream_id: str) -> None:
    """Relays live native MediaRecorder video chunks to Sink Viewer clients."""
    await websocket.accept()
    session = registry.get_or_create(stream_id)
    session.watchers.add(websocket)
    session.add_log("WATCHER_JOINED", f"Sink viewer connected (total={len(session.watchers)})")

    try:
        await websocket.send_text(
            json.dumps({"type": "metadata", "stream": session.to_summary().model_dump()})
        )
        # Send container header + latest buffered chunks so MSE viewers can start immediately.
        if session.init_chunk is not None:
            await websocket.send_bytes(session.init_chunk)
            for buffered in list(session.media_chunks)[-8:]:
                await websocket.send_bytes(buffered)

        while True:
            await asyncio.wait_for(websocket.receive_text(), timeout=60.0)
    except (WebSocketDisconnect, asyncio.TimeoutError):
        pass
    except Exception as exc:
        logger.debug("Watcher error for stream=%s: %s", stream_id, exc)
    finally:
        session.watchers.discard(websocket)
        session.add_log("WATCHER_LEFT", f"Sink viewer disconnected (total={len(session.watchers)})")


@app.websocket("/api/ar/ws/signal/{stream_id}")
async def signal_webrtc(
    websocket: WebSocket,
    stream_id: str,
    role: str = Query(..., pattern="^(publisher|viewer)$"),
    peer_id: Optional[str] = Query(default=None),
) -> None:
    """WebRTC signaling relay for direct native MediaStream transport to Sink Viewers."""
    await websocket.accept()
    session = registry.get_or_create(stream_id)
    pid = peer_id or f"{role}-{uuid.uuid4().hex[:8]}"

    if role == "publisher":
        session.publisher_signal_ws = websocket
        session.add_log("WEBRTC_PUBLISHER_READY", f"WebRTC signaling publisher online ({pid})")
        for viewer_id, vws in list(session.viewer_signal_sockets.items()):
            try:
                await vws.send_text(json.dumps({"type": "publisher-ready", "peerId": pid}))
            except Exception:
                session.viewer_signal_sockets.pop(viewer_id, None)
        for viewer_id in list(session.viewer_signal_sockets.keys()):
            await websocket.send_text(json.dumps({"type": "viewer-joined", "peerId": viewer_id}))
    else:
        session.viewer_signal_sockets[pid] = websocket
        session.add_log("WEBRTC_VIEWER_JOINED", f"WebRTC sink viewer joined ({pid})")
        if session.publisher_signal_ws is not None:
            try:
                await session.publisher_signal_ws.send_text(
                    json.dumps({"type": "viewer-joined", "peerId": pid})
                )
            except Exception:
                session.publisher_signal_ws = None

    try:
        while True:
            raw = await websocket.receive_text()
            try:
                msg = json.loads(raw)
            except json.JSONDecodeError:
                continue

            target_peer = msg.get("targetPeerId")
            msg["fromPeerId"] = pid

            if role == "publisher":
                if target_peer and target_peer in session.viewer_signal_sockets:
                    await session.viewer_signal_sockets[target_peer].send_text(json.dumps(msg))
                elif not target_peer:
                    for vws in list(session.viewer_signal_sockets.values()):
                        await vws.send_text(json.dumps(msg))
            else:
                if session.publisher_signal_ws is not None:
                    await session.publisher_signal_ws.send_text(json.dumps(msg))
    except WebSocketDisconnect:
        pass
    except Exception as exc:
        logger.debug("Signaling error stream=%s role=%s: %s", stream_id, role, exc)
    finally:
        if role == "publisher":
            if session.publisher_signal_ws is websocket:
                session.publisher_signal_ws = None
            session.add_log("WEBRTC_PUBLISHER_LEFT", f"WebRTC publisher disconnected ({pid})")
        else:
            session.viewer_signal_sockets.pop(pid, None)
            if session.publisher_signal_ws is not None:
                try:
                    await session.publisher_signal_ws.send_text(
                        json.dumps({"type": "viewer-left", "peerId": pid})
                    )
                except Exception:
                    pass
            session.add_log("WEBRTC_VIEWER_LEFT", f"WebRTC viewer disconnected ({pid})")
