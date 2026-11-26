"""Step 5 - AI classification + extraction, one Claude call per kept document.

A single call both classifies (is this a purchase? which stage?) and extracts the
fields, using structured outputs so the response always matches `Extraction`.
"""
from __future__ import annotations

import base64
import logging
from dataclasses import dataclass
from typing import Optional

import anthropic
from pydantic import BaseModel, Field

from app.config import settings
from app.models import ExtractedItem, Extraction
from app.pipeline import prompts
from app.pipeline.types import NormalizedDoc

log = logging.getLogger(__name__)

_client: Optional[anthropic.Anthropic] = None


def client() -> anthropic.Anthropic:
    global _client
    if _client is None:
        _client = anthropic.Anthropic()  # reads ANTHROPIC_API_KEY
    return _client


@dataclass
class ExtractionOutcome:
    extraction: Optional[Extraction]
    error: Optional[str] = None  # "refusal" | "truncated" | "api_error: ..."


def _build_content(doc: NormalizedDoc) -> list[dict]:
    content: list[dict] = []
    # Vision inputs go first, then the text that refers to them.
    for pdf in doc.pdfs_for_vision:
        content.append({
            "type": "document",
            "source": {
                "type": "base64",
                "media_type": "application/pdf",
                "data": base64.standard_b64encode(pdf.data).decode("ascii"),
            },
            "title": pdf.filename,
        })
    for img in doc.images:
        content.append({
            "type": "image",
            "source": {
                "type": "base64",
                "media_type": img.mime_type,
                "data": base64.standard_b64encode(img.data).decode("ascii"),
            },
        })

    pdf_section = "".join(
        f"\n--- ATTACHMENT: {name} ---\n{text}\n" for name, text in doc.pdf_texts
    )
    locked_section = (
        f"\n(Password-protected attachments not readable: {', '.join(doc.locked_pdfs)})\n"
        if doc.locked_pdfs else ""
    )
    content.append({
        "type": "text",
        "text": prompts.EXTRACTION_USER_TEMPLATE.format(
            received_at=doc.received_at.date().isoformat(),
            merchant_hint=doc.merchant_hint or "unknown",
            subject=doc.subject,
            body=doc.body_text,
            pdf_section=pdf_section,
            locked_section=locked_section,
        ),
    })
    return content


def extract(doc: NormalizedDoc) -> ExtractionOutcome:
    try:
        response = client().beta.messages.parse(
            model=settings.model,
            max_tokens=16000,
            # Server-side fallback: if a safety classifier declines, the API retries on
            # Anthropic's recommended fallback model inside the same call.
            betas=["server-side-fallback-2026-07-01"],
            fallbacks="default",
            output_config={"effort": settings.extraction_effort},
            system=[{
                "type": "text",
                "text": prompts.EXTRACTION_SYSTEM,
                "cache_control": {"type": "ephemeral"},
            }],
            messages=[{"role": "user", "content": _build_content(doc)}],
            output_format=Extraction,
        )
    except anthropic.RateLimitError:
        raise  # let the job queue back off and retry
    except anthropic.APIConnectionError:
        raise
    except anthropic.APIStatusError as e:
        if e.status_code >= 500:
            raise
        log.error("extraction failed for %s: %s", doc.message_id, e.message)
        return ExtractionOutcome(None, f"api_error: {e.message}")

    if response.stop_reason == "refusal":
        return ExtractionOutcome(None, "refusal")
    if response.stop_reason == "max_tokens":
        return ExtractionOutcome(None, "truncated")
    return ExtractionOutcome(response.parsed_output)


# ---------------------------------------------------------------------------
# Step 7c - AI warranty estimate (only when doc + knowledge base are both silent)
# ---------------------------------------------------------------------------
class EstimatedComponent(BaseModel):
    name: str = Field(description="standard, compressor, panel, motor, battery, ...")
    months: int


class WarrantyEstimate(BaseModel):
    components: list[EstimatedComponent]
    confidence: float = Field(description="0.0-1.0")
    rationale: str


def estimate_warranty(item: ExtractedItem) -> Optional[WarrantyEstimate]:
    desc = (
        f"Product: {item.name}\nBrand: {item.brand or 'unknown'}\n"
        f"Model: {item.model_number or 'unknown'}\nCategory: {item.category.value}"
    )
    try:
        response = client().beta.messages.parse(
            model=settings.model,
            max_tokens=4000,
            betas=["server-side-fallback-2026-07-01"],
            fallbacks="default",
            output_config={"effort": "low"},
            system=prompts.WARRANTY_ESTIMATE_SYSTEM,
            messages=[{"role": "user", "content": desc}],
            output_format=WarrantyEstimate,
        )
    except anthropic.APIError as e:
        log.warning("warranty estimate failed: %s", e)
        return None
    if response.stop_reason in ("refusal", "max_tokens"):
        return None
    return response.parsed_output
