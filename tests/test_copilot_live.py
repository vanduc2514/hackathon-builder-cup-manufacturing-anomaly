"""Tests for Copilot live mode: the Gemini Live relay socket and its prompt, tool and summary helpers."""

from __future__ import annotations

import asyncio
import base64
import io
import json
from contextlib import asynccontextmanager
from types import SimpleNamespace
from typing import Any, AsyncIterator

import pytest
from google.genai import types
from PIL import Image
from starlette.testclient import TestClient
from starlette.websockets import WebSocketDisconnect

import backend.agents.agent_technician_copilot as copilot_mod
import backend.api.routes_copilot_live as live_mod
from backend.api.main import app
from backend.core.blackboard import blackboard
from backend.core.config import settings
from backend.core.models import CitationReference, IncidentState, RAGSearchResult

SOP_SNIPPET = "Torque the T07 insert clamp screw to 3.5 N·m (marker SOP-LIVE-XYZ)."
VOICE_URL = "/api/gemini-live/voice"


def _jpeg() -> bytes:
    out = io.BytesIO()
    Image.new("RGB", (8, 8), "gray").save(out, format="JPEG")
    return out.getvalue()


def _content(**fields: Any) -> types.LiveServerMessage:
    return types.LiveServerMessage(server_content=types.LiveServerContent(**fields))


class FakeLiveSession:
    """Gemini Live session double: `receive()` replays one scripted turn per call, then holds."""

    def __init__(self, turns: list[list[types.LiveServerMessage]]) -> None:
        self._turns = list(turns)
        self.realtime: list[dict[str, Any]] = []
        self.client_content: list[dict[str, Any]] = []
        self.tool_responses: list[Any] = []

    async def send_realtime_input(self, **kwargs: Any) -> None:
        self.realtime.append(kwargs)

    async def send_client_content(self, **kwargs: Any) -> None:
        self.client_content.append(kwargs)

    async def send_tool_response(self, *, function_responses: Any) -> None:
        self.tool_responses.append(function_responses)

    async def receive(self) -> AsyncIterator[types.LiveServerMessage]:
        if not self._turns:
            await asyncio.Event().wait()
        for msg in self._turns.pop(0):
            yield msg


class FakeLiveClient:
    """google-genai client double for `aio.live.connect` and the summary `generate_content`."""

    def __init__(
        self, sessions: list[FakeLiveSession], summary: str = "- Replaced insert T07"
    ) -> None:
        self._sessions = list(sessions)
        self.sessions: list[FakeLiveSession] = []
        self.connects: list[dict[str, Any]] = []
        self.summary_calls: list[dict[str, Any]] = []
        self._summary = summary
        self.aio = SimpleNamespace(
            live=SimpleNamespace(connect=self._connect),
            models=SimpleNamespace(generate_content=self._generate_content),
        )

    @asynccontextmanager
    async def _connect(self, *, model: str, config: Any) -> AsyncIterator[FakeLiveSession]:
        self.connects.append({"model": model, "config": config})
        session = self._sessions.pop(0)
        self.sessions.append(session)
        yield session

    async def _generate_content(self, *, model: str, contents: Any, config: Any) -> Any:
        self.summary_calls.append({"model": model, "contents": contents})
        return SimpleNamespace(text=self._summary)


@pytest.fixture
def client() -> TestClient:
    return TestClient(app)


@pytest.fixture
def incident(monkeypatch: pytest.MonkeyPatch) -> None:
    blackboard.reset()
    blackboard.update_status(
        "repairing", suspect_machine="CNC-02", suspect_tool="T07", defect_type="scratch_vertical"
    )

    async def fake_search(**kwargs: Any) -> RAGSearchResult:
        return RAGSearchResult(
            defect_symptom="scratch_vertical",
            suspect_asset="CNC-02",
            query=str(kwargs.get("query")),
            citations=[
                CitationReference(
                    document_id="manuals/cnc02.md",
                    title="CNC-02 OEM Manual",
                    page_number=112,
                    snippet=SOP_SNIPPET,
                )
            ],
            confidence=0.9,
        )

    monkeypatch.setattr(copilot_mod, "search_knowledge_base", fake_search)
    monkeypatch.setattr(live_mod, "is_gemini_vision_available", lambda: True)


def _use(monkeypatch: pytest.MonkeyPatch, fake: FakeLiveClient) -> list[dict[str, Any]]:
    """Serves `fake` for every client request; returns the kwargs of each request."""
    requests: list[dict[str, Any]] = []

    def get_client(**kwargs: Any) -> FakeLiveClient:
        requests.append(kwargs)
        return fake

    monkeypatch.setattr(live_mod, "get_gemini_client", get_client)
    return requests


def _receive_until(ws: Any, msg_type: str) -> list[Any]:
    """Collects JSON messages and binary audio frames up to the first message of `msg_type`."""
    got: list[Any] = []
    while True:
        message = ws.receive()
        if message.get("bytes") is not None:
            got.append(message["bytes"])
            continue
        msg = json.loads(message["text"])
        got.append(msg)
        if msg["type"] == msg_type:
            return got


def _text_of(content: Any) -> str:
    return " ".join(p.text for p in content.parts if p.text)


def _finish(ws: Any) -> str:
    ws.send_json({"type": "finish"})
    return _receive_until(ws, "summary")[-1]["text"]


# --- prompt, tool and summary helpers -------------------------------------------------------


def test_live_instruction_has_incident_oem_procedure_and_one_step_rule() -> None:
    state = IncidentState(suspect_machine="CNC-02", suspect_tool="T07", root_cause="T07 worn")
    text = copilot_mod.build_copilot_live_instruction(state)
    assert "T07 worn" in text
    assert "Step 1:" in text and "p.112" in text
    assert "QUESTIONS COME FIRST" in text
    assert "first answer the question, then give the next step" in text
    assert "never use it as a reason to skip" in text
    assert "only the next single step" in text
    assert "Finish repair" in text
    assert "FIXED condition" in text and "do not restart the procedure" in text
    assert "Never read several steps or the whole procedure" in text
    assert 'Never say "AR"' in text


@pytest.mark.parametrize("view", ["fault", "fixed"])
def test_machine_view_note_treats_the_view_as_the_real_machine(view: str) -> None:
    note = copilot_mod.build_machine_view_note(
        IncidentState(suspect_machine="CNC-02", suspect_tool="T07"), view
    )
    assert note.startswith("[Machine view]") and "CNC-02" in note
    assert f"Condition: {view.upper()}" in note
    for word in ("AR ", "augmented", "twin", "3D", "overlay", "render", "simulation"):
        assert word not in note
    # The fault note does not claim what the insert looks like: Gemini reads that from the frame.
    assert "worn" not in note


def test_live_instruction_without_manual_says_so() -> None:
    text = copilot_mod.build_copilot_live_instruction(IncidentState(suspect_machine="ZZ-99"))
    assert copilot_mod.NO_OEM_PROCEDURE in text


def test_live_config_speaks_with_transcripts_tool_and_resumption() -> None:
    config = copilot_mod.build_copilot_live_config(IncidentState(), resumption_handle="h-1")
    assert config.response_modalities == [types.Modality.AUDIO]
    assert config.input_audio_transcription is not None
    assert config.output_audio_transcription is not None
    assert config.session_resumption.handle == "h-1"
    # Recognition and the spoken reply are pinned to English (no auto language detection).
    assert config.input_audio_transcription.language_codes == ["en-US"]
    assert config.output_audio_transcription.language_codes == ["en-US"]
    assert config.speech_config.language_code == "en-US"
    names = [d.name for t in config.tools for d in t.function_declarations]
    assert names == [copilot_mod.LIVE_SEARCH_TOOL]


@pytest.mark.parametrize(
    ("name", "args", "key"),
    [
        ("search_sop", {"query": "clamp torque"}, "result"),
        ("search_sop", {}, "error"),
        ("rm", {}, "error"),
    ],
)
def test_run_live_tool_call(incident: None, name: str, args: dict[str, Any], key: str) -> None:
    result = asyncio.run(copilot_mod.run_live_tool_call(blackboard.get_state(), name, args))
    assert key in result
    if key == "result":
        assert SOP_SNIPPET in result["result"]


def test_summary_is_empty_without_a_transcript() -> None:
    fake = FakeLiveClient([])
    assert asyncio.run(copilot_mod.summarize_live_session(IncidentState(), [], fake)) == ""
    assert fake.summary_calls == []


def test_summary_prompt_carries_the_conversation() -> None:
    fake = FakeLiveClient([], summary="- Torqued screw to 3.5 N·m")
    transcript = [("user", "Torque is done, 3.5"), ("model", "Good, next close the guard.")]
    summary = asyncio.run(copilot_mod.summarize_live_session(IncidentState(), transcript, fake))
    assert summary == "- Torqued screw to 3.5 N·m"
    prompt = fake.summary_calls[0]["contents"]
    assert "Technician: Torque is done, 3.5" in prompt
    assert "Copilot: Good, next close the guard." in prompt


# --- live socket ----------------------------------------------------------------------------


def test_offline_when_gemini_is_not_configured(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(live_mod, "is_gemini_vision_available", lambda: False)
    with client.websocket_connect(VOICE_URL) as ws:
        assert ws.receive_json()["type"] == "offline"


def test_audio_is_relayed_both_ways_with_transcripts_and_summary(
    client: TestClient, monkeypatch: pytest.MonkeyPatch, incident: None
) -> None:
    turn = [
        _content(input_transcription=types.Transcription(text="How do I fix it?")),
        _content(output_transcription=types.Transcription(text="Step one: press the E-Stop.")),
        _content(
            model_turn=types.Content(
                role="model",
                parts=[types.Part(inline_data=types.Blob(data=b"\x01\x02", mime_type="audio/pcm"))],
            )
        ),
        _content(turn_complete=True),
    ]
    session = FakeLiveSession([turn])
    fake = FakeLiveClient([session])
    requests = _use(monkeypatch, fake)
    with client.websocket_connect(VOICE_URL) as ws:
        assert ws.receive_json()["type"] == "setup_complete"
        ws.send_bytes(b"\x00\x10" * 160)
        got = _receive_until(ws, "turn_complete")
        assert {"type": "input_transcript", "text": "How do I fix it?"}.items() <= got[0].items()
        assert got[1]["type"] == "output_transcript"
        assert got[2] == b"\x01\x02"
        assert _finish(ws) == "- Replaced insert T07"

    assert fake.connects[0]["model"] == settings.copilot_live_model
    audio = session.realtime[0]["audio"]
    assert audio.mime_type == live_mod.AUDIO_IN_MIME and audio.data == b"\x00\x10" * 160
    prompt = fake.summary_calls[0]["contents"]
    assert "Technician: How do I fix it?" in prompt
    # Live runs in the Live-capable region; the summary uses the default client.
    assert requests == [{"location": settings.copilot_live_location}, {}]


def test_interruption_is_forwarded(
    client: TestClient, monkeypatch: pytest.MonkeyPatch, incident: None
) -> None:
    fake = FakeLiveClient([FakeLiveSession([[_content(interrupted=True, turn_complete=True)]])])
    _use(monkeypatch, fake)
    with client.websocket_connect(VOICE_URL) as ws:
        ws.receive_json()
        got = _receive_until(ws, "turn_complete")
        assert got[0]["type"] == "interrupted"


def test_tool_call_runs_the_sop_lookup(
    client: TestClient, monkeypatch: pytest.MonkeyPatch, incident: None
) -> None:
    call = types.LiveServerMessage(
        tool_call=types.LiveServerToolCall(
            function_calls=[
                types.FunctionCall(id="c1", name="search_sop", args={"query": "clamp torque"})
            ]
        )
    )
    session = FakeLiveSession([[call, _content(turn_complete=True)]])
    _use(monkeypatch, FakeLiveClient([session]))
    with client.websocket_connect(VOICE_URL) as ws:
        ws.receive_json()
        got = _receive_until(ws, "turn_complete")
        assert got[0] == {**got[0], "type": "tool_activity", "text": live_mod.TOOL_ACTIVITY_LABEL}
    response = session.tool_responses[0][0]
    assert response.id == "c1" and SOP_SNIPPET in response.response["result"]


def test_camera_frames_go_to_gemini_without_touching_evidence(
    client: TestClient, monkeypatch: pytest.MonkeyPatch, incident: None
) -> None:
    session = FakeLiveSession([])
    _use(monkeypatch, FakeLiveClient([session]))
    frame = base64.b64encode(_jpeg()).decode()
    with client.websocket_connect(VOICE_URL) as ws:
        ws.receive_json()
        ws.send_json({"type": "video_frame", "image_base64": frame, "ar_overlay": True})
        ws.send_json({"type": "video_frame", "image_base64": frame, "ar_overlay": True})
        ws.send_json({"type": "video_frame", "image_base64": base64.b64encode(b"nope").decode()})
        assert "not a JPEG" in _receive_until(ws, "error")[-1]["error_message"]
        _finish(ws)

    videos = [c["video"] for c in session.realtime if "video" in c]
    assert len(videos) == 2 and videos[0].mime_type == "image/jpeg"
    # The machine view note is sent once, as context without ending the technician's turn.
    assert len(session.client_content) == 1
    assert session.client_content[0]["turn_complete"] is False
    assert "Condition: FAULT" in _text_of(session.client_content[0]["turns"])
    assert blackboard.get_state().visual_evidence is None


def test_switching_the_machine_to_fixed_tells_gemini_once(
    client: TestClient, monkeypatch: pytest.MonkeyPatch, incident: None
) -> None:
    session = FakeLiveSession([])
    _use(monkeypatch, FakeLiveClient([session]))
    frame = base64.b64encode(_jpeg()).decode()
    with client.websocket_connect(VOICE_URL) as ws:
        ws.receive_json()
        for ar_state in ("fault", "fault", "fixed", "fixed"):
            ws.send_json(
                {
                    "type": "video_frame",
                    "image_base64": frame,
                    "ar_overlay": True,
                    "ar_state": ar_state,
                }
            )
        ws.send_json({"type": "video_frame", "image_base64": frame, "ar_state": "broken"})
        assert _receive_until(ws, "error")[-1]["error_message"].startswith("Invalid live message")
        _finish(ws)

    notes = [_text_of(c["turns"]) for c in session.client_content]
    assert len(notes) == 2
    assert "Condition: FAULT" in notes[0]
    assert "Condition: FIXED" in notes[1] and "Treat the repair as done" in notes[1]


def test_plain_camera_frames_send_no_machine_view_note(
    client: TestClient, monkeypatch: pytest.MonkeyPatch, incident: None
) -> None:
    session = FakeLiveSession([])
    _use(monkeypatch, FakeLiveClient([session]))
    frame = base64.b64encode(_jpeg()).decode()
    with client.websocket_connect(VOICE_URL) as ws:
        ws.receive_json()
        ws.send_json({"type": "video_frame", "image_base64": frame, "ar_state": "fixed"})
        _finish(ws)
    assert session.client_content == []
    assert len([c for c in session.realtime if "video" in c]) == 1


def test_invalid_control_message_is_reported(
    client: TestClient, monkeypatch: pytest.MonkeyPatch, incident: None
) -> None:
    _use(monkeypatch, FakeLiveClient([FakeLiveSession([])]))
    with client.websocket_connect(VOICE_URL) as ws:
        ws.receive_json()
        ws.send_json({"type": "video_frame"})
        assert _receive_until(ws, "error")[-1]["error_message"].startswith("Invalid live message")


def test_go_away_reconnects_with_the_resumption_handle(
    client: TestClient, monkeypatch: pytest.MonkeyPatch, incident: None
) -> None:
    first = FakeLiveSession(
        [
            [
                types.LiveServerMessage(
                    session_resumption_update=types.LiveServerSessionResumptionUpdate(
                        new_handle="resume-1", resumable=True
                    )
                ),
                types.LiveServerMessage(go_away=types.LiveServerGoAway()),
            ]
        ]
    )
    second = FakeLiveSession([])
    fake = FakeLiveClient([first, second])
    _use(monkeypatch, fake)
    with client.websocket_connect(VOICE_URL) as ws:
        assert ws.receive_json()["type"] == "setup_complete"
        _finish(ws)
    assert len(fake.connects) == 2
    assert fake.connects[1]["config"].session_resumption.handle == "resume-1"


def test_gemini_failure_is_reported(
    client: TestClient, monkeypatch: pytest.MonkeyPatch, incident: None
) -> None:
    class Broken(FakeLiveClient):
        @asynccontextmanager
        async def _connect(self, *, model: str, config: Any) -> AsyncIterator[FakeLiveSession]:
            raise RuntimeError("quota")
            yield  # pragma: no cover

    _use(monkeypatch, Broken([]))
    with client.websocket_connect(VOICE_URL) as ws:
        msg = ws.receive_json()
    assert msg["type"] == "error"
    assert msg["error_message"] == live_mod.REQUEST_FAILED_MESSAGE


@pytest.mark.real_auth
def test_live_socket_requires_login(client: TestClient) -> None:
    with pytest.raises(WebSocketDisconnect) as exc, client.websocket_connect(VOICE_URL):
        pass
    assert exc.value.code == 1008
