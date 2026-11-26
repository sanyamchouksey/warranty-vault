"""Transport objects passed between pipeline stages."""
from __future__ import annotations

from dataclasses import dataclass, field
from datetime import datetime
from typing import Optional


@dataclass
class Attachment:
    filename: str
    mime_type: str
    data: bytes


@dataclass
class RawMessage:
    """One email (or one manual upload, which we model as a message with no sender)."""
    message_id: str
    sender: str  # "Amazon.in <auto-confirm@amazon.in>"
    subject: str
    received_at: datetime
    html: Optional[str] = None
    text: Optional[str] = None
    attachments: list[Attachment] = field(default_factory=list)

    @property
    def sender_domain(self) -> str:
        addr = self.sender.split("<")[-1].rstrip(">").strip()
        return addr.split("@")[-1].lower() if "@" in addr else ""


@dataclass
class NormalizedDoc:
    message_id: str
    merchant_hint: Optional[str]
    subject: str
    received_at: datetime
    body_text: str
    pdf_texts: list[tuple[str, str]] = field(default_factory=list)  # (filename, text)
    pdfs_for_vision: list[Attachment] = field(default_factory=list)  # scanned / image-only PDFs
    images: list[Attachment] = field(default_factory=list)  # photos of paper bills
    locked_pdfs: list[str] = field(default_factory=list)  # password-protected, ask user
