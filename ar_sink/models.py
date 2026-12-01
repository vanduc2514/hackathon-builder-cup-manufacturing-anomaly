"""Pydantic schemas for the standalone AR Video Stream Sink service."""

from __future__ import annotations

from typing import Optional

from pydantic import BaseModel, Field


class SinkHealthResponse(BaseModel):
    """Health check response for Cloud Run liveness and startup probes."""

    status: str = "healthy"
    service: str = "kaizen-ar-sink"
    active_streams: int = 0
    total_streams: int = 0


class StreamMetadata(BaseModel):
    """Metadata describing an incoming native AR video stream."""

    stream_id: str
    mime_type: str = "video/webm"
    width: int = 720
    height: int = 1280
    fps: int = 30
    ar_object: str = "robot"
    user_agent: str = ""
    started_at: str = ""


class SinkLogEntry(BaseModel):
    """Structured server-side ingest/signaling log entry for a stream."""

    id: str
    timestamp: str
    level: str = "info"
    event: str
    stream_id: str
    detail: str


class StreamSummary(BaseModel):
    """Public summary of an active or recently received AR video stream."""

    stream_id: str
    active: bool
    mime_type: str
    width: int
    height: int
    fps: int
    ar_object: str
    bytes_received: int = 0
    chunks_received: int = 0
    buffered_bytes: int = 0
    watchers_count: int = 0
    webrtc_peers_count: int = 0
    started_at: str
    last_chunk_at: Optional[str] = None
    latest_snapshot_at: Optional[str] = None
    has_latest_frame: bool = False


class StreamDetailResponse(BaseModel):
    """Detailed view of a single stream including recent server-side logs."""

    stream: StreamSummary
    logs: list[SinkLogEntry] = Field(default_factory=list)
