"""Step 3 - deterministic prefilter. Runs before any AI call.

Goal: drop the ~95% of mailbox noise (promos, newsletters, OTPs) for free, and
keep anything that *might* be a purchase. When unsure, KEEP: the AI step can still
label it `not_a_purchase`; a dropped invoice is a lost warranty.
"""
from __future__ import annotations

import re
from dataclasses import dataclass
from typing import Optional

from app.knowledge import KnowledgeBase
from app.pipeline.types import RawMessage

ORDER_ID_RE = re.compile(r"\b(order|invoice)\s*(id|no\.?|number|#)\s*[:#]?\s*[A-Z0-9-]{6,}", re.I)


@dataclass
class PrefilterResult:
    keep: bool
    score: int
    merchant: Optional[str]
    reason: str


def prefilter(msg: RawMessage, kb: KnowledgeBase) -> PrefilterResult:
    merchant = kb.merchant_for_domain(msg.sender_domain)
    haystack = f"{msg.subject}\n{(msg.text or msg.html or '')[:5000]}".lower()

    score = 0
    if merchant:
        score += 2
    if any(k in haystack for k in kb.transaction_keywords):
        score += 2
    if ORDER_ID_RE.search(haystack):
        score += 3
    if any(a.mime_type == "application/pdf" for a in msg.attachments):
        score += 2
    if any(a.filename.lower().find("invoice") >= 0 for a in msg.attachments):
        score += 3
    if any(k in haystack for k in kb.promo_keywords):
        score -= 3

    name = merchant["name"] if merchant else None
    if not msg.sender:  # manual upload: always keep
        return PrefilterResult(True, 99, None, "manual upload")
    if score >= 4:
        return PrefilterResult(True, score, name, "likely transaction")
    return PrefilterResult(False, score, name, "below threshold")


def gmail_search_query(kb: KnowledgeBase, newer_than_days: int) -> str:
    """Server-side Gmail filter so we never even download most of the mailbox."""
    domains = sorted({d for m in kb.merchants for d in m["domains"]})
    from_clause = " OR ".join(f"from:{d}" for d in domains)
    subject_clause = 'subject:(invoice OR order OR receipt OR warranty OR delivered OR shipped)'
    return (
        f"newer_than:{newer_than_days}d "
        f"(({from_clause}) OR {subject_clause} OR (has:attachment filename:pdf invoice)) "
        "-category:promotions"
    )
