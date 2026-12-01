"""Unit tests for the Gemini Live bridge message mapping (no network, no Live API)."""

from __future__ import annotations

import base64
from types import SimpleNamespace

from backend.api.routes_gemini_live_bridge import (
    AR_GUIDANCE,
    build_live_system_instruction,
    client_frames,
    live_status,
)


def test_audio_chunk_is_base64_encoded_for_the_browser() -> None:
    message = SimpleNamespace(data=b"\x01\x02\x03\x04", server_content=None)

    frames = client_frames(message)

    assert len(frames) == 1
    assert frames[0]["type"] == "audio"
    assert frames[0]["rate"] == 24_000
    assert base64.b64decode(frames[0]["data"]) == b"\x01\x02\x03\x04"


def test_transcripts_are_mapped_per_speaker_with_finality() -> None:
    content = SimpleNamespace(
        output_transcription=SimpleNamespace(text="Check the insert.", finished=True),
        input_transcription=SimpleNamespace(text="What now?", finished=False),
        interrupted=False,
        turn_complete=False,
    )

    frames = client_frames(SimpleNamespace(data=None, server_content=content))

    assert {"type": "transcript", "speaker": "copilot", "text": "Check the insert.", "final": True} in frames
    assert {"type": "transcript", "speaker": "technician", "text": "What now?", "final": False} in frames


def test_interruption_and_turn_complete_are_forwarded() -> None:
    content = SimpleNamespace(
        output_transcription=None,
        input_transcription=None,
        interrupted=True,
        turn_complete=True,
    )

    frames = client_frames(SimpleNamespace(data=None, server_content=content))

    assert {"type": "interrupted"} in frames
    assert {"type": "turn_complete"} in frames


def test_system_instruction_carries_the_incident_and_ar_guidance() -> None:
    instruction = build_live_system_instruction()

    assert "Kaizen Copilot" in instruction
    assert "LIVE CAMERA" in instruction
    assert AR_GUIDANCE.strip() in instruction
    assert "INCIDENT CONTEXT" in instruction


def test_live_status_reports_the_configured_model() -> None:
    status = live_status()

    assert set(status) == {"enabled", "model", "location", "voice"}
    assert status["model"]
    assert status["location"] == "global"
