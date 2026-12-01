"""Technician Copilot Live bridge: real Gemini Live API (audio + video) over the app WebSocket.

The browser streams microphone audio as 16 kHz PCM16 and camera/AR frames as JPEG; Gemini Live
answers with 24 kHz PCM16 audio plus input/output transcripts. The browser plays the audio
itself, so nothing is re-synthesised server-side.

Client -> server (JSON text or binary):
    <binary JPEG/PNG>            camera or AR-composited frame
    {"type":"audio","data":...}  base64 PCM16 mono @16 kHz
    {"type":"text","text":...}   typed question
    {"type":"stop"}              cut the reply that is still playing/streaming

Server -> client:
    {"type":"ready","model":...}                 session is live
    {"type":"audio","data":...}                  base64 PCM16 mono @24 kHz, play in order
    {"type":"transcript","speaker":"copilot"|"technician","text":...,"final":bool}
    {"type":"interrupted"}                       the model was cut off; drop queued audio
    {"type":"turn_complete"}
    {"type":"error","message":...}
"""

from __future__ import annotations

import asyncio
import base64
import json
import logging
from typing import Any, Optional

from fastapi import APIRouter, WebSocket, WebSocketDisconnect
from starlette.websockets import WebSocketState

from backend.agents.agent_technician_copilot import (
    build_copilot_incident_context,
    build_technician_copilot_system_prompt,
)
from backend.core.blackboard import blackboard
from backend.core.config import settings
from backend.tools.gemini_vision_tool import get_gemini_client

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api/gemini-live", tags=["Technician Copilot"])

# Live audio formats (Gemini Live fixed rates).
INPUT_AUDIO_RATE = 16_000
OUTPUT_AUDIO_RATE = 24_000
INPUT_MIME_TYPE = f"audio/pcm;rate={INPUT_AUDIO_RATE}"

# Frames are ~1 fps from the phone; guard against a client flooding the socket.
MAX_FRAME_BYTES = 1_500_000

AR_GUIDANCE = """LIVE CAMERA:
You are watching the technician's camera. Some frames carry an augmented-reality overlay drawn by the app: a
labelled ring and arrow pointing at the component the technician is about to work on. Treat the highlighted
object as the real part on the machine and describe it as you see it. If the overlay is absent, use the raw
camera view. Ask the technician to move closer or steady the phone when the part is unclear.

Flow: one step at a time, spoken, 2-4 short sentences, and wait for the technician to confirm before the next
step."""


def build_live_system_instruction() -> str:
    """System instruction: spoken copilot persona, incident board and live-camera guidance."""
    state = blackboard.get_state()
    machine = state.suspect_machine or "CNC-02"
    parts = [
        build_technician_copilot_system_prompt(machine),
        AR_GUIDANCE,
        "INCIDENT CONTEXT:\n" + build_copilot_incident_context(state),
    ]
    if state.diagnostic_request:
        parts.append(
            "OPEN TECHNICIAN REQUEST: "
            f"{state.diagnostic_request}\nClose the request only when the technician confirms the fix."
        )
    return "\n\n".join(parts)


def live_enabled() -> bool:
    """Live mode needs a model and either an API key or Vertex AI credentials."""
    if not settings.gemini_live_enabled or settings.ai_provider == "mock":
        return False
    return True


def create_live_client() -> Any:
    """Vertex client pinned to the Live location (Live models are not served from asia-southeast1)."""
    from google import genai

    if settings.gemini_api_key:
        return genai.Client(api_key=settings.gemini_api_key)
    return genai.Client(
        vertexai=True,
        project=settings.gcp_project_id,
        location=settings.gemini_live_location,
    )


def live_config() -> Any:
    """LiveConnectConfig: spoken audio out, transcripts in/out, voice and system instruction."""
    from google.genai import types

    return types.LiveConnectConfig(
        response_modalities=["AUDIO"],
        system_instruction=build_live_system_instruction(),
        input_audio_transcription=types.AudioTranscriptionConfig(),
        output_audio_transcription=types.AudioTranscriptionConfig(),
        speech_config=types.SpeechConfig(
            voice_config=types.VoiceConfig(
                prebuilt_voice_config=types.PrebuiltVoiceConfig(
                    voice_name=settings.gemini_live_voice
                )
            )
        ),
    )


def client_frames(message: Any) -> list[dict[str, Any]]:
    """Translates one LiveServerMessage into the JSON frames the browser understands.

    Pure function (no I/O) so the mapping is unit-tested without a live Gemini session.
    """
    frames: list[dict[str, Any]] = []
    data = getattr(message, "data", None)
    if data:
        frames.append(
            {"type": "audio", "data": base64.b64encode(data).decode("ascii"), "rate": OUTPUT_AUDIO_RATE}
        )

    content = getattr(message, "server_content", None)
    if content is None:
        return frames

    output = getattr(content, "output_transcription", None)
    if output is not None and getattr(output, "text", None):
        frames.append(
            {
                "type": "transcript",
                "speaker": "copilot",
                "text": output.text,
                "final": bool(getattr(output, "finished", False)),
            }
        )

    incoming = getattr(content, "input_transcription", None)
    if incoming is not None and getattr(incoming, "text", None):
        frames.append(
            {
                "type": "transcript",
                "speaker": "technician",
                "text": incoming.text,
                "final": bool(getattr(incoming, "finished", False)),
            }
        )

    if getattr(content, "interrupted", False):
        frames.append({"type": "interrupted"})
    if getattr(content, "turn_complete", False):
        frames.append({"type": "turn_complete"})
    return frames


def _is_image(raw: bytes) -> bool:
    return (
        raw.startswith(b"\xff\xd8\xff")
        or raw.startswith(b"\x89PNG")
        or b"WEBP" in raw[:16]
    )


async def _send_json(websocket: WebSocket, payload: dict[str, Any]) -> None:
    if websocket.client_state == WebSocketState.CONNECTED:
        await websocket.send_text(json.dumps(payload))


async def _browser_to_gemini(websocket: WebSocket, live: Any) -> None:
    """Forwards mic audio, camera/AR frames and typed text from the browser into the Live session."""
    from google.genai import types

    while True:
        message = await websocket.receive()
        if message.get("type") == "websocket.disconnect":
            return

        raw = message.get("bytes")
        if raw:
            if len(raw) > MAX_FRAME_BYTES:
                await _send_json(websocket, {"type": "error", "message": "Frame too large"})
                continue
            if _is_image(raw):
                await live.send_realtime_input(video=types.Blob(mime_type=_image_mime(raw), data=raw))
            else:
                await live.send_realtime_input(
                    audio=types.Blob(mime_type=INPUT_MIME_TYPE, data=raw)
                )
            continue

        text = message.get("text")
        if not text:
            continue
        try:
            payload = json.loads(text)
        except json.JSONDecodeError:
            await _send_json(websocket, {"type": "error", "message": "Invalid JSON"})
            continue

        kind = payload.get("type")
        if kind == "audio":
            try:
                chunk = base64.b64decode(payload.get("data") or "")
            except ValueError:
                await _send_json(websocket, {"type": "error", "message": "Invalid audio chunk"})
                continue
            if chunk:
                await live.send_realtime_input(
                    audio=types.Blob(mime_type=INPUT_MIME_TYPE, data=chunk)
                )
        elif kind == "text":
            ask = (payload.get("text") or "").strip()
            if ask:
                await live.send_client_content(
                    turns={"role": "user", "parts": [{"text": ask}]}, turn_complete=True
                )
        elif kind == "stop":
            await live.send_client_content(turn_complete=True)


def _image_mime(raw: bytes) -> str:
    if raw.startswith(b"\x89PNG"):
        return "image/png"
    if b"WEBP" in raw[:16]:
        return "image/webp"
    return "image/jpeg"


async def _gemini_to_browser(websocket: WebSocket, live: Any) -> None:
    """Streams model audio and transcripts back to the browser until the session ends."""
    async for message in live.receive():
        for frame in client_frames(message):
            await _send_json(websocket, frame)


@router.websocket("/live")
async def technician_live_socket(websocket: WebSocket) -> None:
    """Bidirectional Live API bridge for the technician app (audio, camera/AR video, transcripts)."""
    await websocket.accept()

    if not live_enabled():
        await _send_json(
            websocket,
            {"type": "error", "message": "Live Copilot is not configured on this backend."},
        )
        await websocket.close()
        return

    client = create_live_client()
    try:
        async with client.aio.live.connect(
            model=settings.gemini_live_model, config=live_config()
        ) as live:
            await _send_json(
                websocket,
                {
                    "type": "ready",
                    "model": settings.gemini_live_model,
                    "input_rate": INPUT_AUDIO_RATE,
                    "output_rate": OUTPUT_AUDIO_RATE,
                },
            )
            upstream = asyncio.create_task(_browser_to_gemini(websocket, live))
            downstream = asyncio.create_task(_gemini_to_browser(websocket, live))
            done, pending = await asyncio.wait(
                {upstream, downstream}, return_when=asyncio.FIRST_COMPLETED
            )
            for task in pending:
                task.cancel()
            for task in done:
                exc = task.exception()
                if exc is not None and not isinstance(exc, WebSocketDisconnect):
                    logger.warning("Live bridge task ended: %s", exc)
    except WebSocketDisconnect:
        return
    except Exception as exc:  # noqa: BLE001 - surface the reason to the app, never crash the worker
        logger.error("Gemini Live session failed: %s", exc, exc_info=True)
        await _send_json(websocket, {"type": "error", "message": f"Live session failed: {exc}"})
    finally:
        logger.info("Live Copilot session closed")


def live_status() -> dict[str, Optional[Any]]:
    """Small status payload for `/api/gemini-live/status` consumers."""
    return {
        "enabled": live_enabled(),
        "model": settings.gemini_live_model,
        "location": settings.gemini_live_location,
        "voice": settings.gemini_live_voice,
    }
