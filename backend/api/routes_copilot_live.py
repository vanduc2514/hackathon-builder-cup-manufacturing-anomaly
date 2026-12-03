"""API Route: Copilot live mode, a WebSocket relay between the technician's phone and Gemini Live."""

from __future__ import annotations

import asyncio
import base64
import binascii
import contextlib
import json
import logging
from typing import Any, Optional

from fastapi import APIRouter, WebSocket, WebSocketDisconnect
from google.genai import types
from pydantic import ValidationError
from starlette.websockets import WebSocketState

from backend.agents.agent_technician_copilot import (
    build_copilot_live_config,
    build_machine_view_note,
    run_live_tool_call,
    summarize_live_session,
)
from backend.api.routes_gemini_live import (
    OFFLINE_MESSAGE,
    REQUEST_FAILED_MESSAGE,
    is_image_bytes,
)
from backend.core.blackboard import blackboard
from backend.core.config import settings
from backend.core.models import (
    CopilotLiveClientMessage,
    GeminiLiveServerMessage,
    IncidentState,
)
from backend.tools.gemini_vision_tool import (
    get_gemini_client,
    is_gemini_vision_available,
    normalize_image,
)

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api/gemini-live", tags=["Technician Copilot"])

AUDIO_IN_MIME = "audio/pcm;rate=16000"
VIDEO_MIME = "image/jpeg"
TOOL_ACTIVITY_LABEL = "Checking the OEM manual…"
SESSION_ENDED_MESSAGE = "The live session ended. Tap Live to start again."
MAX_SERVER_RECONNECTS = 3


class LiveRelay:
    """One phone socket bridged to a Gemini Live session (re-opened on `go_away`)."""

    def __init__(self, websocket: WebSocket, state: IncidentState) -> None:
        self.websocket = websocket
        self.state = state
        self.session: Any = None
        self.session_ready = asyncio.Event()
        self.resumption_handle: Optional[str] = None
        # Machine condition last reported to Gemini for AR frames (None until the first one).
        self.machine_view: Optional[str] = None
        # (role, text) with role "user" or "model"; consecutive chunks of one speaker are merged.
        self.transcript: list[tuple[str, str]] = []

    async def send(self, msg_type: str, **fields: Any) -> None:
        if self.websocket.client_state == WebSocketState.CONNECTED:
            message = GeminiLiveServerMessage(type=msg_type, **fields)
            await self.websocket.send_text(json.dumps(message.model_dump()))

    async def send_audio(self, data: bytes) -> None:
        if self.websocket.client_state == WebSocketState.CONNECTED:
            await self.websocket.send_bytes(data)

    def add_transcript(self, role: str, text: str) -> None:
        if self.transcript and self.transcript[-1][0] == role:
            self.transcript[-1] = (role, self.transcript[-1][1] + text)
        else:
            self.transcript.append((role, text))

    async def _session(self) -> Any:
        await self.session_ready.wait()
        return self.session

    async def handle_control(self, raw: str) -> bool:
        """Handles one JSON message from the phone; returns True on `finish`."""
        try:
            payload = json.loads(raw)
            msg = CopilotLiveClientMessage.model_validate(payload)
        except (json.JSONDecodeError, ValidationError) as exc:
            await self.send("error", error_message=f"Invalid live message: {exc}")
            return False
        if msg.type == "finish":
            return True
        try:
            image = base64.b64decode(msg.image_base64 or "", validate=True)
        except (binascii.Error, ValueError):
            await self.send("error", error_message="Invalid camera frame: not base64.")
            return False
        if not is_image_bytes(image):
            await self.send("error", error_message="Invalid camera frame: not a JPEG, PNG or WebP.")
            return False
        jpeg = await asyncio.to_thread(normalize_image, image)
        session = await self._session()
        await session.send_realtime_input(video=types.Blob(data=jpeg, mime_type=VIDEO_MIME))
        if msg.ar_overlay:
            view = msg.ar_state or "fault"
            if view != self.machine_view:
                self.machine_view = view
                await session.send_client_content(
                    turns=types.Content(
                        role="user",
                        parts=[
                            types.Part.from_text(text=build_machine_view_note(self.state, view))
                        ],
                    ),
                    turn_complete=False,
                )
        return False

    async def pump_phone(self) -> str:
        """Forwards microphone audio and camera frames to Gemini; returns `finish` or `disconnect`."""
        while True:
            message = await self.websocket.receive()
            if message.get("type") == "websocket.disconnect":
                return "disconnect"
            if message.get("bytes"):
                session = await self._session()
                await session.send_realtime_input(
                    audio=types.Blob(data=message["bytes"], mime_type=AUDIO_IN_MIME)
                )
            elif message.get("text") and await self.handle_control(message["text"]):
                return "finish"

    async def handle_tool_call(self, session: Any, tool_call: Any) -> None:
        await self.send("tool_activity", text=TOOL_ACTIVITY_LABEL)
        responses = []
        for call in tool_call.function_calls or []:
            result = await run_live_tool_call(self.state, call.name, call.args)
            responses.append(types.FunctionResponse(id=call.id, name=call.name, response=result))
        if responses:
            await session.send_tool_response(function_responses=responses)

    async def handle_content(self, content: Any) -> None:
        if content.interrupted:
            await self.send("interrupted", interrupted=True)
        if content.input_transcription and content.input_transcription.text:
            self.add_transcript("user", content.input_transcription.text)
            await self.send("input_transcript", text=content.input_transcription.text)
        if content.output_transcription and content.output_transcription.text:
            self.add_transcript("model", content.output_transcription.text)
            await self.send("output_transcript", text=content.output_transcription.text)
        if content.model_turn:
            for part in content.model_turn.parts or []:
                if part.inline_data and part.inline_data.data:
                    await self.send_audio(part.inline_data.data)
        if content.turn_complete:
            await self.send("turn_complete", model=settings.copilot_live_model)

    async def pump_gemini(self, session: Any) -> bool:
        """Relays Gemini output to the phone; returns True when Gemini asks to reconnect."""
        while True:
            received = False
            async for msg in session.receive():
                received = True
                update = msg.session_resumption_update
                if update and update.resumable and update.new_handle:
                    self.resumption_handle = update.new_handle
                if msg.tool_call:
                    await self.handle_tool_call(session, msg.tool_call)
                if msg.server_content:
                    await self.handle_content(msg.server_content)
                if msg.go_away:
                    return True
            if not received:
                return False


async def run_live_sessions(relay: LiveRelay, client: Any, phone: asyncio.Task[str]) -> str:
    """Keeps a Gemini Live session open until the phone finishes or leaves; returns the outcome."""
    reconnects = 0
    while True:
        config = build_copilot_live_config(relay.state, relay.resumption_handle)
        async with client.aio.live.connect(
            model=settings.copilot_live_model, config=config
        ) as session:
            relay.session = session
            relay.session_ready.set()
            if reconnects == 0:
                await relay.send("setup_complete", model=settings.copilot_live_model)
            gemini = asyncio.create_task(relay.pump_gemini(session))
            done, _ = await asyncio.wait({phone, gemini}, return_when=asyncio.FIRST_COMPLETED)
            relay.session_ready.clear()
            if phone in done:
                gemini.cancel()
                with contextlib.suppress(asyncio.CancelledError):
                    await gemini
                return phone.result()
            go_away = gemini.result()
        if not go_away or relay.resumption_handle is None or reconnects >= MAX_SERVER_RECONNECTS:
            await relay.send("error", error_message=SESSION_ENDED_MESSAGE)
            return "ended"
        reconnects += 1
        logger.info("Copilot live session reconnecting with resumption handle (%d)", reconnects)


@router.websocket("/voice")
async def copilot_live_websocket(websocket: WebSocket) -> None:
    """Live mode: binary PCM16 16 kHz audio and JSON frames in; PCM16 24 kHz audio and JSON out."""
    await websocket.accept()
    if not is_gemini_vision_available():
        await websocket.send_text(
            json.dumps(
                GeminiLiveServerMessage(type="offline", error_message=OFFLINE_MESSAGE).model_dump()
            )
        )
        await websocket.close()
        return

    relay = LiveRelay(websocket, blackboard.get_state())
    client = get_gemini_client(location=settings.copilot_live_location)
    phone = asyncio.create_task(relay.pump_phone())
    outcome = "ended"
    try:
        outcome = await run_live_sessions(relay, client, phone)
    except WebSocketDisconnect:
        outcome = "disconnect"
    except Exception as exc:
        logger.error("Copilot live session failed: %s", exc, exc_info=True)
        await relay.send("error", error_message=REQUEST_FAILED_MESSAGE)
    finally:
        if not phone.done():
            phone.cancel()
            with contextlib.suppress(asyncio.CancelledError, Exception):
                await phone

    if outcome == "finish":
        try:
            summary = await summarize_live_session(
                relay.state, relay.transcript, get_gemini_client()
            )
        except Exception as exc:
            logger.error("Copilot live summary failed: %s", exc, exc_info=True)
            summary = ""
        await relay.send("summary", text=summary)
    if websocket.client_state == WebSocketState.CONNECTED:
        await websocket.close()
