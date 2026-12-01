"""Tests for the standalone AR Video Stream Sink service."""

from __future__ import annotations

import base64

from fastapi.testclient import TestClient

from ar_sink.server import app, registry


def test_health_endpoints() -> None:
    """Both /health and /healthz return healthy status for Cloud Run probes."""
    client = TestClient(app)
    for path in ("/health", "/healthz"):
        resp = client.get(path)
        assert resp.status_code == 200
        body = resp.json()
        assert body["status"] == "healthy"
        assert body["service"] == "kaizen-ar-sink"


def test_ingest_watch_and_recording_flow() -> None:
    """Binary video chunks, metadata, and 5s snapshots are relayed and recorded."""
    registry._streams.clear()
    client = TestClient(app)

    tiny_jpeg = base64.b64encode(b"\xff\xd8\xff\xe0MOCKJPEG").decode("ascii")
    data_url = f"data:image/jpeg;base64,{tiny_jpeg}"

    with client.websocket_connect("/api/ar/ws/ingest/test-room") as ingest_ws:
        ingest_ws.send_json(
            {
                "type": "metadata",
                "mimeType": "video/webm;codecs=vp8",
                "width": 720,
                "height": 1280,
                "fps": 30,
                "arObject": "robot",
            }
        )
        ingest_ws.send_bytes(b"WEBM_INIT_HEADER_")
        ack = ingest_ws.receive_json()
        assert ack["type"] == "ack"
        assert ack["chunksReceived"] == 1

        with client.websocket_connect("/api/ar/ws/watch/test-room") as watch_ws:
            meta_msg = watch_ws.receive_json()
            assert meta_msg["type"] == "metadata"
            assert meta_msg["stream"]["stream_id"] == "test-room"

            init_bytes = watch_ws.receive_bytes()
            assert init_bytes == b"WEBM_INIT_HEADER_"

            ingest_ws.send_bytes(b"CHUNK_PAYLOAD_1")
            live_chunk = watch_ws.receive_bytes()
            assert live_chunk == b"CHUNK_PAYLOAD_1"

        ingest_ws.send_json({"type": "snapshot", "elapsedSec": 5, "imageDataUrl": data_url})
        ingest_ws.send_json({"type": "heartbeat"})
        hb_ack = ingest_ws.receive_json()
        assert hb_ack["chunksReceived"] == 2

    streams_resp = client.get("/api/ar/streams")
    assert streams_resp.status_code == 200
    streams = streams_resp.json()
    assert len(streams) == 1
    assert streams[0]["stream_id"] == "test-room"
    assert streams[0]["chunks_received"] == 2
    assert streams[0]["has_latest_frame"] is True

    detail_resp = client.get("/api/ar/streams/test-room")
    assert detail_resp.status_code == 200
    events = [entry["event"] for entry in detail_resp.json()["logs"]]
    assert "INGEST_CONNECTED" in events
    assert "STREAM_METADATA" in events
    assert "SNAPSHOT_RECEIVED" in events
    assert "INGEST_DISCONNECTED" in events

    rec_resp = client.get("/api/ar/streams/test-room/recording")
    assert rec_resp.status_code == 200
    assert rec_resp.content == b"WEBM_INIT_HEADER_CHUNK_PAYLOAD_1"

    frame_resp = client.get("/api/ar/streams/test-room/latest-frame")
    assert frame_resp.status_code == 200
    assert frame_resp.content == b"\xff\xd8\xff\xe0MOCKJPEG"


def test_webrtc_signaling_relay() -> None:
    """Publisher and viewer exchange SDP offers/answers through signaling WebSocket."""
    registry._streams.clear()
    client = TestClient(app)

    with client.websocket_connect("/api/ar/ws/signal/rtc-room?role=publisher&peer_id=pub1") as pub:
        with client.websocket_connect(
            "/api/ar/ws/signal/rtc-room?role=viewer&peer_id=view1"
        ) as view:
            joined = pub.receive_json()
            assert joined == {"type": "viewer-joined", "peerId": "view1"}

            pub.send_json({"type": "offer", "targetPeerId": "view1", "sdp": "v=0..."})
            offer = view.receive_json()
            assert offer["type"] == "offer"
            assert offer["fromPeerId"] == "pub1"

            view.send_json({"type": "answer", "sdp": "v=0-ans..."})
            answer = pub.receive_json()
            assert answer["type"] == "answer"
            assert answer["fromPeerId"] == "view1"
