"""Technician Copilot: streamed English repair guidance with strict OEM grounding."""

from __future__ import annotations

import logging
import re
from collections.abc import AsyncIterator
from typing import Any, Literal

from google.adk import Agent
from google.genai import types

from backend.agents.tool_guards import (
    AGENT_MAX_OUTPUT_TOKENS,
    limit_tool_calls,
    return_argument_errors,
)
from backend.core.config import settings
from backend.core.models import (
    FindingDraft,
    IncidentState,
    RAGSearchResult,
    RepairCheckpoint,
)
from backend.tools.gemini_vision_tool import (
    analyze_visual_evidence_frame as analyze_visual_evidence_frame,
)
from backend.tools.gemini_vision_tool import (
    analyze_visual_evidence_frame_async as analyze_visual_evidence_frame_async,
)
from backend.tools.gemini_vision_tool import (
    get_gemini_client,
    normalize_image,
)
from backend.tools.gemini_vision_tool import (
    mock_visual_evidence_analysis as mock_visual_evidence_analysis,
)
from backend.tools.manual_loader import (
    get_oem_repair_manual,
    load_oem_repair_manuals_dict,
)
from backend.tools.rag_search_tool import search_knowledge_base

logger = logging.getLogger(__name__)

# =============================================================================
# Verified OEM Equipment Manuals Database (Strict Grounding Sources)
# =============================================================================

OEM_REPAIR_MANUALS: dict[str, dict[str, Any]] = load_oem_repair_manuals_dict()

REFUSAL_MESSAGE = (
    "There is no documented OEM procedure for this request. "
    "To keep the work safe and within spec, please contact the senior maintenance engineer "
    "or the plant engineering department."
)

# =============================================================================
# Technician Copilot runtime: real Gemini streaming replies (spoken by the mobile browser)
# =============================================================================

COPILOT_LANGUAGE = "en-US"
COPILOT_TEMPERATURE = 0.3
COPILOT_MAX_OUTPUT_TOKENS = 1024
COPILOT_HISTORY_TURNS = 8
COPILOT_SOP_RESULTS = 3
COPILOT_FINDINGS_IN_CONTEXT = 4
COPILOT_EVIDENCE_CHARS = 300
NO_SOP_CONTEXT = "No SOP excerpts were retrieved for this request."


def build_technician_copilot_system_prompt(equipment_id: str = "CNC-02") -> str:
    """Constructs the English system prompt: spoken persona, strict grounding and refusal rules."""
    return f"""You are Kaizen Copilot, a senior maintenance engineer guiding a frontline technician at {equipment_id} by voice on a phone.

SPOKEN STYLE:
1. Your reply is read aloud: plain English, 2-4 short sentences, no markdown, no bullet lists, no emoji.
2. One step at a time. Wait for the technician to confirm a step or report a measurement before moving on.

STRICT GROUNDING:
1. Take every procedure step, part number, torque, tolerance and measurement limit only from the SOP excerpts or the incident context below. Name the source when you give a step, for example "According to the OEM manual, page 112".
2. If the SOP excerpts do not contain a value, say there is no documented value and tell the technician to ask the shift leader. Never invent numbers.
3. When a photo is attached, describe what you actually see on the part or insert and relate it to the incident. Do not assume anything the photo does not show.
4. When a photo is marked as an AR digital twin view, the 3D machine, its fault card and its effects show the machine's current condition from live telemetry and the incident board: read them as the machine's state, not as an illustration, and say which readings you used.

REFUSAL:
If the technician asks for something outside the documented design (for example overriding a safety sensor or running the spindle beyond its limits), refuse with: "{REFUSAL_MESSAGE}"
"""


def build_copilot_incident_context(state: IncidentState) -> str:
    """Renders the incident board (status, suspect, root cause, findings, photo evidence) as prompt text."""
    lines = [
        f"Incident {state.incident_id}, status: {state.status}",
        f"Machine: {state.suspect_machine or 'unknown'}; tool: {state.suspect_tool or 'unknown'}",
        f"Reported defect: {state.defect_type or 'none recorded'} "
        f"(defect rate {state.defect_rate:.1%}, SPC upper limit {state.spc_ucl:.1%})",
        f"Root cause: {state.root_cause or 'not determined yet'}",
        f"Repair done: {'yes' if state.repair_done else 'no'}; "
        f"post-repair verification {state.verification_count}/{state.verification_target} good parts",
    ]
    if state.diagnostic_request:
        lines.append(f"Open diagnostic request to the technician: {state.diagnostic_request}")
    evidence = state.visual_evidence
    if evidence is not None and evidence.analysis:
        lines.append(f"Visual evidence on the board: {evidence.analysis}")
    recent = state.findings[-COPILOT_FINDINGS_IN_CONTEXT:]
    if recent:
        lines.append("Latest agent findings:")
        lines.extend(
            f"- {f.agent_name} ({f.phase}): {f.finding} "
            f"Evidence: {f.evidence[:COPILOT_EVIDENCE_CHARS]}"
            for f in recent
        )
    return "\n".join(lines)


async def fetch_copilot_sop_context(state: IncidentState, user_text: str) -> str:
    """RAG lookup of SOP snippets for the incident symptom/asset and the technician's question."""
    try:
        result = await search_knowledge_base(
            defect_symptom=state.defect_type,
            suspect_asset=state.suspect_machine,
            query=user_text,
            max_results=COPILOT_SOP_RESULTS,
        )
    except Exception as exc:
        logger.warning("Copilot SOP lookup failed: %s", exc)
        return NO_SOP_CONTEXT
    if not result.citations:
        return NO_SOP_CONTEXT
    return "\n".join(
        f'{i}. [{c.formatted_citation()}] "{c.snippet}"'
        for i, c in enumerate(result.citations, 1)
    )


def build_copilot_system_instruction(
    equipment_id: str, incident_context: str, sop_context: str
) -> str:
    """System prompt plus the per-turn incident board and SOP excerpts."""
    return (
        f"{build_technician_copilot_system_prompt(equipment_id)}\n"
        f"INCIDENT CONTEXT:\n{incident_context}\n\n"
        f"SOP EXCERPTS:\n{sop_context}\n"
    )


def build_ar_overlay_note(state: IncidentState) -> str:
    """Tells Gemini that the camera frame carries the AR digital twin of the faulty machine."""
    machine = state.suspect_machine or "the machine"
    tool = state.suspect_tool or "the cutting tool"
    return (
        f"[Photo context] This is the technician's live camera view with Kaizen's AR digital twin "
        f"of {machine} drawn over it. The twin is rendered from live telemetry and the incident "
        f"board: the red marker and pulsing ring mark where {tool} cuts, the glowing insert is the "
        f"worn {tool} insert, the sparks and chips come off that cut, the block on the table is "
        f"the machined part with its surface scratches, and the card above the machine lists the "
        f"measured readings. A green card marked Fixed means the technician switched the twin to "
        f"the repaired state. Describe this as the machine's current condition."
    )


def build_copilot_contents(
    history: list[tuple[str, str]],
    user_text: str,
    image_bytes: bytes | None,
    image_note: str | None = None,
) -> list[types.Content]:
    """Chat history (last N turns) plus the current technician turn, with the photo when sent.

    `image_note` is sent right before the photo to say what the photo shows (e.g. the AR twin).
    """
    contents = [
        types.Content(role=role, parts=[types.Part.from_text(text=text)])
        for role, text in history[-COPILOT_HISTORY_TURNS:]
    ]
    parts = [types.Part.from_text(text=user_text)]
    if image_bytes:
        if image_note:
            parts.append(types.Part.from_text(text=image_note))
        parts.append(
            types.Part.from_bytes(data=normalize_image(image_bytes), mime_type="image/jpeg")
        )
    contents.append(types.Content(role="user", parts=parts))
    return contents


async def stream_copilot_reply(
    *,
    state: IncidentState,
    user_text: str,
    history: list[tuple[str, str]],
    image_bytes: bytes | None = None,
    ar_overlay: bool = False,
    client: Any | None = None,
) -> AsyncIterator[str]:
    """One real Gemini `generate_content_stream` call; yields the reply text chunk by chunk.

    `history` holds `(role, text)` pairs with role "user" or "model", oldest first. With
    `ar_overlay` the photo is introduced as the AR digital twin view. Raises on API failure; the
    caller reports it to the technician.
    """
    equipment_id = state.suspect_machine or "CNC-02"
    sop_context = await fetch_copilot_sop_context(state, user_text)
    config = types.GenerateContentConfig(
        system_instruction=build_copilot_system_instruction(
            equipment_id, build_copilot_incident_context(state), sop_context
        ),
        temperature=COPILOT_TEMPERATURE,
        max_output_tokens=COPILOT_MAX_OUTPUT_TOKENS,
    )
    image_note = build_ar_overlay_note(state) if ar_overlay else None
    contents = build_copilot_contents(history, user_text, image_bytes, image_note)
    gemini_client = client or get_gemini_client()
    logger.info(
        "gemini_call kind=copilot model=%s image=%s ar_overlay=%s",
        settings.gemini_model,
        bool(image_bytes),
        ar_overlay,
    )
    stream = await gemini_client.aio.models.generate_content_stream(
        model=settings.gemini_model, contents=contents, config=config
    )
    async for chunk in stream:
        if chunk.text:
            yield chunk.text


# =============================================================================
# Copilot live mode: Gemini Live API voice session (audio in, audio out)
# =============================================================================

LIVE_SEARCH_TOOL = "search_sop"
LIVE_SUMMARY_TEMPERATURE = 0.2
LIVE_SUMMARY_MAX_OUTPUT_TOKENS = 400
LIVE_SUMMARY_TRANSCRIPT_TURNS = 60
NO_OEM_PROCEDURE = "No OEM repair procedure is on file for this machine."

LIVE_RULES = """LIVE CONVERSATION RULES:
1. You are in a live voice call in English. Do not speak until the technician speaks to you. Always reply in English, even if the technician's words were heard as another language.
2. QUESTIONS COME FIRST: whenever the technician asks something (a torque, a tool, a part number, a tolerance, a measurement limit, what something means), answer that question directly in your first sentence. Take the value from the OEM procedure or the incident context and name the source. If it is not there, call the search_sop tool. If it is still not documented, say there is no documented value.
3. If the technician confirms a step and asks a question in the same turn (for example "Done. What is the torque?"), first answer the question, then give the next step.
4. GUIDING THE PROCEDURE: when asked how to fix the machine, or when the technician confirms the current step, give only the next single step of the OEM procedure, then wait. The one-step rule is about pacing the procedure; never use it as a reason to skip or postpone a question.
5. Keep track of the current step from the conversation. If asked to repeat, repeat the current step. If asked how many steps are left, answer from the procedure.
6. You may see the technician's camera view. When asked what you see, describe the latest camera frame; only describe what it actually shows, and say so if you cannot see the part.
7. MACHINE VIEW: [Machine view] notes tell you the machine is on camera and whether it is in its FAULT or its FIXED (repaired) condition. Treat that view and those notes as the real machine in front of the technician. Never say "AR", "augmented reality", "digital twin", "3D", "model", "overlay", "render" or "simulation"; just talk about the machine.
8. When the machine is in its FIXED condition, or the technician says the repair is done: do not repeat repair steps and do not restart the procedure. Confirm the machine looks repaired, mention the remaining final check (the dry-run test) if the technician has not confirmed it yet, then tell them to tap Finish repair.
9. Never read several steps or the whole procedure in one reply.
10. After the last step, tell the technician to tap Finish repair."""

SEARCH_SOP_DECLARATION = types.FunctionDeclaration(
    name=LIVE_SEARCH_TOOL,
    description=(
        "Searches the OEM manuals and SOPs for the incident machine. Use it for torque values, "
        "part numbers, tolerances or any procedure detail not already in your instructions."
    ),
    parameters=types.Schema(
        type=types.Type.OBJECT,
        properties={
            "query": types.Schema(
                type=types.Type.STRING,
                description="What to look up, e.g. 'T07 insert clamp screw torque'.",
            )
        },
        required=["query"],
    ),
)


MachineViewState = Literal["fault", "fixed"]


def build_machine_view_note(state: IncidentState, view_state: MachineViewState) -> str:
    """Live-mode note telling Gemini the machine on camera and its current condition.

    The phone draws the faulty machine over the camera view; the Copilot must treat it as the
    real machine, so the note never names the AR view itself.
    """
    machine = state.suspect_machine or "the machine"
    tool = state.suspect_tool or "the cutting tool"
    if view_state == "fixed":
        condition = (
            f"FIXED: {machine} is now in its repaired condition. The {tool} insert has been "
            f"replaced, the cut is clean with no sparks, and the status card shows Fixed. Treat "
            f"the repair as done."
        )
    else:
        condition = (
            f"FAULT: {machine} is in its fault condition. The red marker shows where {tool} "
            f"cuts and the card above the machine lists the measured readings. Describe the "
            f"insert and the cut only as the camera frames show them."
        )
    return f"[Machine view] The technician's camera now shows {machine}. Condition: {condition}"


def build_oem_procedure_context(equipment_id: str) -> str:
    """Renders the machine's OEM repair checkpoints as a numbered procedure for the prompt."""
    manual = get_oem_repair_manual(equipment_id)
    if manual is None or not manual.checkpoints:
        return NO_OEM_PROCEDURE
    lines = [f"{manual.manual_title or manual.title} ({manual.citation})"]
    for cp in manual.checkpoints:
        line = f"Step {cp.step_number}: {cp.title}. {cp.instruction}"
        if cp.metric_name and cp.target_threshold is not None:
            line += (
                f" Target: {cp.metric_name} {cp.comparator or '<='} "
                f"{cp.target_threshold:g}{f' {cp.unit}' if cp.unit else ''}."
            )
        lines.append(f"{line} [{cp.citation}]")
    return "\n".join(lines)


def build_copilot_live_instruction(state: IncidentState) -> str:
    """System instruction of a live session: persona, incident board, OEM procedure, live rules."""
    equipment_id = state.suspect_machine or "CNC-02"
    return (
        f"{build_technician_copilot_system_prompt(equipment_id)}\n"
        f"INCIDENT CONTEXT:\n{build_copilot_incident_context(state)}\n\n"
        f"OEM REPAIR PROCEDURE:\n{build_oem_procedure_context(equipment_id)}\n\n"
        f"{LIVE_RULES}\n"
    )


def build_copilot_live_config(
    state: IncidentState, resumption_handle: str | None = None
) -> types.LiveConnectConfig:
    """Gemini Live session config: spoken replies with transcripts, the SOP tool and resumption.

    Speech recognition and the spoken reply are pinned to `COPILOT_LANGUAGE`: with automatic
    detection, short or noisy English was transcribed as other languages.
    """
    voice_config = None
    if settings.copilot_live_voice:
        voice_config = types.VoiceConfig(
            prebuilt_voice_config=types.PrebuiltVoiceConfig(voice_name=settings.copilot_live_voice)
        )
    transcription = types.AudioTranscriptionConfig(language_codes=[COPILOT_LANGUAGE])
    return types.LiveConnectConfig(
        response_modalities=[types.Modality.AUDIO],
        system_instruction=types.Content(
            parts=[types.Part.from_text(text=build_copilot_live_instruction(state))]
        ),
        tools=[types.Tool(function_declarations=[SEARCH_SOP_DECLARATION])],
        input_audio_transcription=transcription,
        output_audio_transcription=transcription,
        session_resumption=types.SessionResumptionConfig(handle=resumption_handle),
        context_window_compression=types.ContextWindowCompressionConfig(
            sliding_window=types.SlidingWindow()
        ),
        speech_config=types.SpeechConfig(language_code=COPILOT_LANGUAGE, voice_config=voice_config),
    )


async def run_live_tool_call(
    state: IncidentState, name: str | None, args: dict[str, Any] | None
) -> dict[str, Any]:
    """Runs one tool the live model asked for; problems come back as an `error` result."""
    if name != LIVE_SEARCH_TOOL:
        return {"error": f"Unknown tool: {name}"}
    query = str((args or {}).get("query") or "").strip()
    if not query:
        return {"error": "query is required"}
    return {"result": await fetch_copilot_sop_context(state, query)}


def build_live_summary_prompt(state: IncidentState, transcript: list[tuple[str, str]]) -> str:
    """Prompt asking for repair notes from a live session transcript."""
    lines = "\n".join(
        f"{'Technician' if role == 'user' else 'Copilot'}: {text}"
        for role, text in transcript[-LIVE_SUMMARY_TRANSCRIPT_TURNS:]
    )
    return (
        "Write the repair notes for this maintenance job from the voice conversation below. "
        "Use 3 to 5 short lines, each starting with '- ', in plain English. List only work the "
        "technician confirmed doing and the measurements they reported, with units. Do not add "
        "steps or values that are not in the conversation.\n\n"
        f"Machine: {state.suspect_machine or 'unknown'}; tool: {state.suspect_tool or 'unknown'}\n"
        f"Conversation:\n{lines}"
    )


async def summarize_live_session(
    state: IncidentState, transcript: list[tuple[str, str]], client: Any | None = None
) -> str:
    """One Gemini call turning the live transcript into repair notes; empty without a transcript."""
    if not any(text.strip() for _, text in transcript):
        return ""
    gemini_client = client or get_gemini_client()
    logger.info("gemini_call kind=copilot_live_summary model=%s", settings.gemini_model)
    response = await gemini_client.aio.models.generate_content(
        model=settings.gemini_model,
        contents=build_live_summary_prompt(state, transcript),
        config=types.GenerateContentConfig(
            temperature=LIVE_SUMMARY_TEMPERATURE,
            max_output_tokens=LIVE_SUMMARY_MAX_OUTPUT_TOKENS,
        ),
    )
    return (response.text or "").strip()


# =============================================================================
# Helper Utilities & Grounding Checks
# =============================================================================


def get_oem_manual_citations(equipment_id: str) -> list[str]:
    """Retrieves all verified citations for a given equipment."""
    manual = get_oem_repair_manual(equipment_id)
    if manual:
        return [cp.citation for cp in manual.checkpoints]
    manual_dict = OEM_REPAIR_MANUALS.get(equipment_id)
    if not manual_dict:
        return []
    return [step["citation"] for step in manual_dict.get("checkpoints", [])]


def is_action_grounded(equipment_id: str, query: str) -> bool:
    """Verifies whether a requested repair query is supported by OEM documentation."""
    manual = get_oem_repair_manual(equipment_id)
    if manual:
        supported = manual.supported_actions
    elif equipment_id in OEM_REPAIR_MANUALS:
        supported = OEM_REPAIR_MANUALS[equipment_id].get("supported_actions", [])
    else:
        return False
    query_lower = query.lower()
    return any(action in query_lower for action in supported)


def generate_refusal(query: str, equipment_id: str | None = None) -> str:
    """Generates standard refusal message when query lacks OEM grounding."""
    return REFUSAL_MESSAGE


def parse_metric_from_text(text: str) -> float | None:
    """Extracts a numeric float value from technician input, supporting dot and comma."""
    # Pattern matching numbers like 0.003, 0,003, -30, -30.5
    match = re.search(r"[-+]?\d+(?:[.,]\d+)?", text)
    if not match:
        return None
    val_str = match.group(0).replace(",", ".")
    try:
        return float(val_str)
    except ValueError:
        return None


def validate_metric_measurement(
    checkpoint: RepairCheckpoint, measured_value: float
) -> tuple[bool, str]:
    """Validates whether a measured metric satisfies the checkpoint threshold."""
    if checkpoint.target_threshold is None:
        return True, "No measurement required."

    target = checkpoint.target_threshold
    comparator = checkpoint.comparator or "<="
    passed = False

    if comparator == "<=":
        passed = measured_value <= target
    elif comparator == ">=":
        passed = measured_value >= target
    elif comparator == "==":
        passed = abs(measured_value - target) < 1e-6
    elif comparator == "<":
        passed = measured_value < target
    elif comparator == ">":
        passed = measured_value > target

    unit_str = f" {checkpoint.unit}" if checkpoint.unit else ""
    metric_label = checkpoint.metric_name or "Check"

    if passed:
        message = (
            f"{metric_label} within spec: {measured_value}{unit_str} "
            f"(requirement {comparator} {target}{unit_str}). [{checkpoint.citation}]"
        )
    else:
        message = (
            f"{metric_label} out of spec: {measured_value}{unit_str} "
            f"(exceeds allowed tolerance {comparator} {target}{unit_str}). "
            f"Clean the contact surface, reposition the fixture and measure again per [{checkpoint.citation}]."
        )

    return passed, message


# =============================================================================
# Diagnostic Feedback Loop & Grounded Constants
# =============================================================================

AGENT_ID = "COPILOT"
AGENT_NAME = "Technician Copilot"
PHASE = "Phase C - Resolution"
DIAGNOSTIC_PHASE = "Phase B - Field Evidence"

DEFAULT_CNC_CITATION = "Gemini Live API multimodal voice session (CNC-02 OEM Manual p.112, sec. 4.2)"
DEFAULT_IM_CITATION = "Gemini Live API multimodal voice session (IM-05 SOP-MOLD-02 p.45, sec. 3)"
DEFAULT_DIAGNOSTIC_CNC_CITATION = (
    "Technician diagnostic camera stream via Gemini Live (CNC-02 T07 macro inspection)"
)
DEFAULT_DIAGNOSTIC_IM_CITATION = (
    "Technician diagnostic camera stream via Gemini Live (IM-05 dryer inspection)"
)


def build_contextual_diagnostic_probe(
    confidence: float,
    machine_id: str = "CNC-02",
    tool_id: str | None = "T07",
    defect_type: str | None = "scratch_vertical",
    diagnostic_request: str | None = None,
) -> str:
    """Verbalizes the diagnostic question in English for the frontline technician when RCA confidence is low (< 70%).

    Example: 'Current confidence is 65%. Please take a close-up photo of insert T07 to confirm flank wear or chipping.'
    """
    conf_pct = int(round(confidence * 100)) if confidence <= 1.0 else int(confidence)
    if diagnostic_request:
        if f"{conf_pct}%" in diagnostic_request or diagnostic_request.startswith("Current confidence"):
            return diagnostic_request
        return f"Current confidence is {conf_pct}%. {diagnostic_request}"

    is_im = "IM" in machine_id.upper() or (defect_type and "short" in defect_type.lower())
    if is_im:
        return (
            f"Current confidence is {conf_pct}%. Please inspect dryer unit Dryer-03 and photograph the desiccant beads "
            f"to confirm moisture saturation causing short fill."
        )

    target_tool = tool_id or "T07"
    return (
        f"Current confidence is {conf_pct}%. Please take a close-up photo of insert {target_tool} "
        f"to confirm flank wear or chipping."
    )


# =============================================================================
# ADK Workflow Agents & Grounded Finding Builders
# =============================================================================


def _supports_tools() -> bool:
    """Determines whether the active LLM provider supports function-calling tools."""
    if settings.ai_provider == "ollama" and (
        "2b" in settings.llm_model.lower() or "gemma2" in settings.llm_model.lower()
    ):
        return False
    return True


async def query_repair_procedure(
    machine_id: str,
    defect_symptom: str,
    query: str | None = None,
) -> RAGSearchResult:
    """ADK Tool: Queries OEM equipment manuals and repair procedures for the suspect machine.

    Args:
        machine_id: Board suspect_machine, e.g. CNC-02 or IM-05.
        defect_symptom: Board defect_type, e.g. scratch_vertical or short_fill.
        query: Optional free-text refinement.
    """
    return await search_knowledge_base(
        defect_symptom=defect_symptom,
        suspect_asset=machine_id,
        query=query,
    )


INSTRUCTION = (
    "You are the Technician Copilot of the Kaizen Agent manufacturing incident team. "
    "Your objective is to report on the interactive repair guidance given to the frontline technician, "
    "grounded strictly in OEM equipment manuals and verified mechanical checkpoints. "
    "The user message is the current incident board as JSON. "
    "Follow these steps: "
    "1. Read the incident board to extract suspect_machine, suspect_tool, defect_type, and root_cause. "
    "2. If tools are available, call query_repair_procedure with the board's suspect_machine and defect_type to look up the OEM repair procedure, "
    "part numbers, torque values, and measurement tolerances. "
    "3. Ground EVERY part number, torque value, tolerance, measurement, speed, and page or section reference in the tool results or the board evidence. "
    "Do not state any value that is not present there; if the lookup returns no matching procedure, say so and lower the confidence instead of inventing steps. "
    "4. Return a FindingDraft with one concise sentence for finding summarizing the repair guidance for this machine and tool, "
    "2-3 sentences for evidence citing the verified checkpoints and the tolerances taken from the retrieved procedure, "
    "a confidence score that reflects how fully the retrieved procedure covers the repair, "
    "and a citation naming the OEM manual sections actually retrieved. Respond in English."
)

agent = Agent(
    name="technician_copilot",
    description="Guides the technician through physical equipment repair in English grounded in OEM manuals.",
    instruction=INSTRUCTION,
    tools=[query_repair_procedure] if _supports_tools() else [],
    before_model_callback=limit_tool_calls(query_repair_procedure),
    on_tool_error_callback=return_argument_errors,
    output_schema=FindingDraft,
    generate_content_config=types.GenerateContentConfig(
        temperature=0.1, max_output_tokens=AGENT_MAX_OUTPUT_TOKENS
    ),
)

DIAGNOSTIC_INSTRUCTION = (
    "You are the Technician Copilot of the Kaizen Agent manufacturing incident team acting as the field diagnostic probe. "
    "The Root Cause Agent's confidence is below threshold, so you collect physical field evidence "
    "from the frontline technician at the machine via the mobile camera stream. "
    "The user message is the current incident board as JSON. "
    "Follow these steps: "
    "1. Read the incident board to extract suspect_machine, suspect_tool, defect_type, and any diagnostic_request from the Root Cause Agent. "
    "2. If tools are available, call query_repair_procedure with the board's suspect_machine and defect_type to cross-reference diagnostic criteria with OEM manuals. "
    "3. Report only what the technician's field evidence on the board shows (inspection findings, photo analysis) and the criteria returned by the tool; "
    "never assume the physical condition of the equipment, wear measurements, or inspection outcomes that are not recorded there. "
    "If no field evidence is present, state that the inspection is still pending and set a low confidence. "
    "4. Return a FindingDraft with one concise sentence for finding stating what the physical inspection established, "
    "2-3 sentences of evidence tied to the recorded observations and the retrieved criteria, "
    "a confidence score that reflects how conclusive the recorded evidence is, "
    "and a citation naming the field evidence source and the manual sections actually retrieved. "
    "Respond in English."
)

diagnostic_agent = Agent(
    name="technician_copilot_diagnostic",
    description="Collects field photos and physical diagnostic evidence from the technician when RCA confidence is low.",
    instruction=DIAGNOSTIC_INSTRUCTION,
    tools=[query_repair_procedure] if _supports_tools() else [],
    before_model_callback=limit_tool_calls(query_repair_procedure),
    on_tool_error_callback=return_argument_errors,
    output_schema=FindingDraft,
    generate_content_config=types.GenerateContentConfig(
        temperature=0.1, max_output_tokens=AGENT_MAX_OUTPUT_TOKENS
    ),
)
