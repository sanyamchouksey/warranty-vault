"""Step 4 - turn an email into clean text + the attachments the AI should see.

* HTML body  -> plain text (tables flattened, scripts/styles removed)
* Text PDFs  -> extracted text (cheap, and accurate for e-invoices)
* Scanned PDFs / photos -> passed to Claude as document/image blocks (vision)
* Encrypted PDFs (common for Indian invoices, password = phone/DOB) -> flagged for the user
"""
from __future__ import annotations

import io
from typing import Optional

from bs4 import BeautifulSoup
from pypdf import PdfReader

from app.pipeline.types import NormalizedDoc, RawMessage

MIN_PDF_TEXT_CHARS = 200  # less than this => treat as scanned and use vision


def html_to_text(html: str) -> str:
    soup = BeautifulSoup(html, "html.parser")
    for tag in soup(["script", "style", "head"]):
        tag.decompose()
    for td in soup.find_all(["td", "th"]):
        td.append(" | ")
    text = soup.get_text("\n")
    lines = [ln.strip() for ln in text.splitlines()]
    return "\n".join(ln for ln in lines if ln)


def pdf_text(data: bytes) -> tuple[Optional[str], bool]:
    """Returns (text, is_locked)."""
    reader = PdfReader(io.BytesIO(data))
    if reader.is_encrypted:
        try:
            if not reader.decrypt(""):
                return None, True
        except Exception:
            return None, True
    return "\n".join((p.extract_text() or "") for p in reader.pages), False


def normalize(msg: RawMessage, merchant_hint: Optional[str]) -> NormalizedDoc:
    body = msg.text or (html_to_text(msg.html) if msg.html else "")
    doc = NormalizedDoc(
        message_id=msg.message_id,
        merchant_hint=merchant_hint,
        subject=msg.subject,
        received_at=msg.received_at,
        body_text=body,
    )
    for att in msg.attachments:
        if att.mime_type == "application/pdf":
            text, locked = pdf_text(att.data)
            if locked:
                doc.locked_pdfs.append(att.filename)
            elif text and len(text.strip()) >= MIN_PDF_TEXT_CHARS:
                doc.pdf_texts.append((att.filename, text))
            else:
                doc.pdfs_for_vision.append(att)
        elif att.mime_type in ("image/jpeg", "image/png", "image/webp", "image/gif"):
            doc.images.append(att)
    return doc
