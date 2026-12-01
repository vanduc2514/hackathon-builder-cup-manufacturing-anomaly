"""Core Config: Application settings, read from env vars provided by mise."""

from __future__ import annotations

import os
from typing import Any, Literal

from pydantic import computed_field, model_validator
from pydantic_settings import BaseSettings

from backend.core.models import AuthAccount

# Mock/local-data fallbacks that default to off when APP_ENV=production.
PRODUCTION_FALLBACK_FLAGS = (
    "bigquery_fallback_to_mock",
    "rag_fallback_to_local",
    "gemini_vision_fallback_to_mock",
    "firestore_fallback_to_memory",
)


class Settings(BaseSettings):
    """Reads each field from the same-named env var (case-insensitive)."""

    app_name: str = "Kaizen Agent Platform"
    version: str = "0.1.0"
    log_level: str = "INFO"
    app_env: str = "development"
    # Scripted demo mode: real Gemini calls, but results that miss the curated expectation
    # (preset catalog / scenario script) are retried once and then replaced by the expected
    # result, marked source="fallback". Off: model output is shown as returned.
    demo_scripted: bool = False
    host: str = "0.0.0.0"
    port: int = 8000
    # Comma-separated browser origins allowed to call the API cross-origin (the Firebase
    # Hosting sites open SSE directly against Cloud Run); empty disables CORS.
    cors_origins: str = ""
    gcp_project_id: str = "kaizen-local"
    gcp_region: str = "asia-southeast1"

    # Login accounts: JSON list of AuthAccount objects; empty disables login (every /api call 401s).
    auth_users: list[AuthAccount] = []
    # HS256 signing key for API tokens (>= 32 chars); empty disables login.
    auth_secret: str = ""
    auth_token_ttl_hours: int = 12

    # Rate limits (backend/core/rate_limit.py) per signed-in user; calls without a valid token
    # are not limited. In-process state: valid while Cloud Run runs a single instance.
    rate_limit_enabled: bool = True
    rate_limit_per_minute: int = 300
    rate_limit_write_per_minute: int = 30
    # Concurrent SSE / Gemini Live WebSocket connections per caller.
    rate_limit_max_streams: int = 100

    # BigQuery / Emulator settings
    bigquery_emulator_host: str | None = None
    bigquery_dataset: str = "manufacturing"
    bigquery_fallback_to_mock: bool = True

    # Google Cloud Pub/Sub / Emulator settings
    pubsub_emulator_host: str | None = None
    pubsub_telemetry_topic: str = "telemetry"
    pubsub_traceability_topic: str = "traceability"
    pubsub_quality_events_topic: str = "quality-events"
    pubsub_telemetry_sub: str = "telemetry-sub"
    pubsub_traceability_sub: str = "traceability-sub"
    pubsub_quality_events_sub: str = "quality-events-sub"
    pubsub_fallback_to_direct: bool = True

    # Firestore / Emulator settings
    firestore_emulator_host: str | None = None
    firestore_collection: str = "incidents"
    firestore_fallback_to_memory: bool = True

    # Vertex AI Search / Discovery Engine settings
    vertex_search_datastore_id: str = "kaizen-knowledge-store"
    vertex_search_location: str = "global"
    vertex_search_collection: str = "default_collection"
    vertex_search_serving_config: str = "default_search"
    rag_fallback_to_local: bool = True
    # Knowledge-base staging bucket (terraform output kb_bucket). The Continuous
    # Learning approval hook (#334) uploads learned__<incident_id>.txt blobs here and
    # incrementally imports them into the Vertex AI Search datastore.
    kb_gcs_bucket: str = "kaizen-lab-kb"

    # Google Drive API v3 settings
    gdrive_folder_id: str | None = None
    gdrive_base_folder: str = "💻 Competition | AI Builder Cup"
    gdrive_service_account_path: str | None = None
    gdrive_cache_dir: str = ".cache/gdrive"
    # Document export (#333): GCS bucket receiving the approved incident documents
    # (work order, 8D report, SOP proposal, impact card) as Markdown under
    # incidents/<incident_id>/. Non-production runs write artifacts/documents/ instead.
    documents_bucket: str = "kaizen-lab-kb"

    # Gemini API key (Technician Copilot and vision calls use `gemini_model` / `gemini_vision_model`)
    gemini_api_key: str | None = None

    # Gemini Vision settings
    gemini_vision_model: str = "gemini-3.5-flash"
    gemini_vision_fallback_to_mock: bool = True

    # Gemini Live API (real-time bidi audio/video Copilot, Technician Copilot "Live" mode).
    # Live models are only served from the `global` Vertex location: the regional endpoints
    # answer 1008 (model not found) for every gemini-live-* id.
    gemini_live_enabled: bool = True
    gemini_live_model: str = "gemini-live-2.5-flash"
    gemini_live_location: str = "global"
    gemini_live_voice: str = "Puck"

    # EMQX MQTT Settings
    mqtt_broker_host: str = "broker.emqx.io"
    mqtt_broker_port: int = 1883
    mqtt_broker_ws_port: int = 8084
    mqtt_base_topic: str = "aibuilder/factory01/line01"
    mqtt_keepalive: int = 60
    mqtt_reconnect_min_delay: float = 1.0
    mqtt_reconnect_max_delay: float = 60.0
    mqtt_anomaly_threshold: float = 0.70

    # LLM provider switch (mock for offline local dev/ci, ollama for local LLM, gemini for deploy).
    # Ollama endpoint: LiteLLM reads OLLAMA_API_BASE directly (default http://localhost:11434).
    ai_provider: Literal["ollama", "gemini", "mock"] = "mock"
    ollama_model: str = "gemma2:2b"
    gemini_model: str = "gemini-3.5-flash"
    google_genai_use_vertexai: bool = False

    # Pause between simulated conveyor verification batches (seconds)
    simulation_step_delay: float = 0.4
    # Post-repair verification parts classified from real catalog images (Gemini Vision),
    # spread over the first `verification_target` parts; the rest come from the conveyor model.
    streak_gemini_samples: int = 3
    # Maximum seconds to await physical/preset visual evidence before timeout
    evidence_wait_seconds: float = 90.0
    repair_wait_seconds: float = 900.0

    # Factory Simulator service integration.
    # TKT-073 / #288: backend -> factory auth switched from shared X-API-Key to
    # central JWT minted by /api/auth/login. ``factory_service_url`` stays; the
    # bearer token is cached in :mod:`backend.tools.factory_client` and refreshed
    # transparently on 401. Operator credentials are sourced from the matching
    # env vars (set on backend Cloud Run by infra/terraform/cloud_run.tf).
    factory_service_url: str | None = None
    factory_timeout_seconds: float = 3.0
    factory_operator_account: str | None = None
    factory_operator_password: str | None = None
    # Base URL the backend uses to call itself for the operator login.
    # Defaults to ``backend_public_url``; falls back to ``backend_url`` (or empty
    # string, which disables factory calls — see ``factory_client``).
    backend_public_url: str | None = None
    backend_url: str | None = None
    quality_event_max_age_seconds: int = 60
    quality_event_dedup_ttl_seconds: int = 300
    quality_event_debounce_seconds: float = 10.0

    # Planned production targets & cell availability
    planned_availability: float = 0.92
    mttr_target_minutes: int = 15
    oee_target: float = 0.85

    @model_validator(mode="before")
    @classmethod
    def _resolve_network_settings(cls, data: Any) -> Any:
        if isinstance(data, dict):
            # Resolve port: PORT takes precedence (Cloud Run), followed by API_PORT
            if "port" not in data:
                port_env = os.environ.get("PORT") or os.environ.get("API_PORT")
                if port_env is not None:
                    try:
                        data["port"] = int(port_env)
                    except ValueError:
                        pass
            # Resolve host: HOST or API_HOST
            if "host" not in data:
                host_env = os.environ.get("HOST") or os.environ.get("API_HOST")
                if host_env is not None:
                    data["host"] = host_env
        return data

    @computed_field
    @property
    def is_production(self) -> bool:
        """Indicates whether running in a production deployment environment."""
        return self.app_env.lower() == "production"

    @property
    def cors_origin_list(self) -> list[str]:
        """CORS_ORIGINS split on commas, blanks dropped."""
        return [origin.strip() for origin in self.cors_origins.split(",") if origin.strip()]

    @computed_field
    @property
    def llm_model(self) -> str:
        """ADK model string: ``ollama_chat/...`` resolves to LiteLlm, ``gemini-...`` to Gemini, ``mock`` to MockLlm."""
        if self.ai_provider == "ollama":
            # `ollama_chat/` (not `ollama/`) avoids tool-call loops in LiteLLM.
            return f"ollama_chat/{self.ollama_model}"
        if self.ai_provider == "mock":
            return "mock"
        return self.gemini_model

    @model_validator(mode="after")
    def _require_gemini_key(self) -> Settings:
        if self.ai_provider == "gemini":
            use_vertex = (
                self.google_genai_use_vertexai
                or os.environ.get("GOOGLE_GENAI_USE_VERTEXAI", "").lower() in ("true", "1")
                or self.is_production
            )
            if not use_vertex and not (
                os.environ.get("GOOGLE_API_KEY") or os.environ.get("GEMINI_API_KEY")
            ):
                raise ValueError("AI_PROVIDER=gemini requires GOOGLE_API_KEY")
        return self

    @model_validator(mode="after")
    def _disable_mock_fallbacks_in_production(self) -> Settings:
        """APP_ENV=production never substitutes mock/local data unless the flag is set explicitly.

        The fallback flags default to True for offline dev/CI. In production a missing backend
        must surface as an error, so any flag the operator did not set via env/kwargs becomes False.
        """
        if self.is_production:
            for name in PRODUCTION_FALLBACK_FLAGS:
                if name not in self.model_fields_set:
                    setattr(self, name, False)
        return self


settings = Settings()
