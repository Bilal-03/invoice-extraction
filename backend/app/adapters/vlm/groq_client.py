"""Free-tier Groq REST adapter (OpenAI-compatible) for grounded invoice Q&A.

Groq serves fast Llama 3.3 70B text inference on a generous free tier. It is
used as a grounded Q&A fallback when Gemini/Ollama vision isn't configured;
``extract_fields`` raises cleanly so the extraction pipeline preserves its
deterministic OCR/rules result instead of failing.
"""

from __future__ import annotations

from typing import Any

import httpx
import numpy as np

from app.adapters.vlm.base import VLMClient
from app.adapters.vlm.ollama_client import invoice_assistant_prompt
from app.adapters.vlm.structured import parse_json_response
from app.core.config import get_settings
from app.domain.schemas import InvoiceExtraction, InvoiceQuestionResponse

_GROQ_CHAT_URL = "https://api.groq.com/openai/v1/chat/completions"


class GroqClient(VLMClient):
    """Groq OpenAI-compatible client for grounded invoice Q&A."""

    def __init__(self, api_key: str | None = None, model: str | None = None):
        settings = get_settings()
        self.api_key = api_key or settings.groq_api_key or ""
        self.model = model or settings.groq_model

    @property
    def name(self) -> str:
        return f"groq/{self.model}"

    async def extract_fields(
        self,
        image: np.ndarray,
        existing_extraction: InvoiceExtraction | None = None,
    ) -> InvoiceExtraction:
        raise NotImplementedError(
            f"{self.name} is configured for grounded Q&A only; OCR/rules handle image extraction"
        )

    async def answer_question(
        self,
        question: str,
        invoice_json: dict[str, Any],
        ocr_text: str,
    ) -> InvoiceQuestionResponse:
        if not self.api_key:
            raise RuntimeError("GROQ_API_KEY is not configured")
        payload = {
            "model": self.model,
            "temperature": 0,
            "response_format": {"type": "json_object"},
            "messages": [
                {
                    "role": "system",
                    "content": (
                        "Return strict JSON with keys 'answer' (string) and 'evidence' "
                        "(array of short JSON field paths or 'ocr_text'). Never invent values."
                    ),
                },
                {
                    "role": "user",
                    "content": invoice_assistant_prompt(question, invoice_json, ocr_text),
                },
            ],
        }
        async with httpx.AsyncClient(timeout=30.0) as client:
            response = await client.post(
                _GROQ_CHAT_URL,
                headers={"Authorization": f"Bearer {self.api_key}"},
                json=payload,
            )
            response.raise_for_status()
        data = response.json()
        text = data.get("choices", [{}])[0].get("message", {}).get("content", "")
        parsed = parse_json_response(text)
        answer = parsed.get("answer")
        if not isinstance(answer, str) or not answer.strip():
            raise ValueError("Groq invoice assistant returned no answer")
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
        return bool(self.api_key.strip())
