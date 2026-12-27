"""Free-tier Google Gemini Flash REST adapter for vision verification & grounded Q&A.

Uses ``httpx`` directly against the Gemini REST API to avoid heavy SDK bloat
in the lightweight Render deployment image. Responses pass through the exact
same ``LocalVLMResponse`` Pydantic contract before entering the domain model.
"""

from __future__ import annotations

from typing import Any

import httpx
import numpy as np

from app.adapters.vlm.base import VLMClient
from app.adapters.vlm.ollama_client import invoice_assistant_prompt
from app.adapters.vlm.structured import (
    image_b64,
    map_to_extraction,
    parse_json_response,
    prompt_for,
    token_count,
    zero_cost,
)
from app.core.config import get_settings
from app.core.logging import get_logger
from app.domain.schemas import ExtractionSource, InvoiceExtraction, InvoiceQuestionResponse

logger = get_logger(__name__)

_GEMINI_BASE = "https://generativelanguage.googleapis.com/v1beta/models"


class GeminiVLMClient(VLMClient):
    """Gemini Flash client implementing both field verification and grounded Q&A."""

    def __init__(self, api_key: str | None = None, model: str | None = None):
        settings = get_settings()
        self.api_key = api_key or settings.gemini_api_key or ""
        self.model = model or settings.gemini_model

    @property
    def name(self) -> str:
        return f"gemini/{self.model}"

    def _endpoint(self) -> str:
        return f"{_GEMINI_BASE}/{self.model}:generateContent"

    async def extract_fields(
        self,
        image: np.ndarray,
        existing_extraction: InvoiceExtraction | None = None,
    ) -> InvoiceExtraction:
        if not self.api_key:
            raise RuntimeError("GEMINI_API_KEY is not configured")
        payload = {
            "contents": [
                {
                    "parts": [
                        {"text": prompt_for(existing_extraction)},
                        {
                            "inline_data": {
                                "mime_type": "image/jpeg",
                                "data": image_b64(image),
                            }
                        },
                    ]
                }
            ],
            "generationConfig": {
                "temperature": 0,
                "responseMimeType": "application/json",
            },
        }
        async with httpx.AsyncClient(timeout=45.0) as client:
            response = await client.post(
                self._endpoint(),
                params={"key": self.api_key},
                json=payload,
            )
            response.raise_for_status()
        data = response.json()
        text = (
            data.get("candidates", [{}])[0].get("content", {}).get("parts", [{}])[0].get("text", "")
        )
        extraction = map_to_extraction(parse_json_response(text))
        extraction.extraction_source = ExtractionSource.VLM_FALLBACK
        usage = data.get("usageMetadata") or {}
        extraction.vlm_input_tokens = token_count(usage.get("promptTokenCount"))
        extraction.vlm_output_tokens = token_count(usage.get("candidatesTokenCount"))
        extraction.estimated_cost_usd = zero_cost()
        return extraction

    async def answer_question(
        self,
        question: str,
        invoice_json: dict[str, Any],
        ocr_text: str,
    ) -> InvoiceQuestionResponse:
        if not self.api_key:
            raise RuntimeError("GEMINI_API_KEY is not configured")
        payload = {
            "contents": [
                {
                    "parts": [
                        {"text": invoice_assistant_prompt(question, invoice_json, ocr_text)},
                    ]
                }
            ],
            "generationConfig": {
                "temperature": 0,
                "responseMimeType": "application/json",
            },
        }
        async with httpx.AsyncClient(timeout=30.0) as client:
            response = await client.post(
                self._endpoint(),
                params={"key": self.api_key},
                json=payload,
            )
            response.raise_for_status()
        data = response.json()
        text = (
            data.get("candidates", [{}])[0].get("content", {}).get("parts", [{}])[0].get("text", "")
        )
        parsed = parse_json_response(text)
        answer = parsed.get("answer")
        if not isinstance(answer, str) or not answer.strip():
            raise ValueError("Gemini invoice assistant returned no answer")
        raw_evidence = parsed.get("evidence", [])
        evidence = (
            [str(item)[:120] for item in raw_evidence if item not in (None, "")][:8]
            if isinstance(raw_evidence, list)
            else []
        )
        return InvoiceQuestionResponse(
            question=question,
            answer=answer.strip(),
            evidence=evidence or ["invoice_json", "ocr_text"],
            provider=self.name,
            grounded=True,
        )

    async def health_check(self) -> bool:
        """Consider Gemini available when a key is configured (no billed probe)."""
        return bool(self.api_key.strip())
