from __future__ import annotations

import os
from dataclasses import dataclass, field
from pathlib import Path

ROOT = Path(__file__).resolve().parent
KNOWLEDGE_DIR = ROOT / "knowledge"


@dataclass(frozen=True)
class Settings:
    # Claude
    model: str = os.getenv("CLAUDE_MODEL", "claude-opus-5-5")
    extraction_effort: str = os.getenv("EXTRACTION_EFFORT", "medium")

    # Storage
    database_path: str = os.getenv("DATABASE_PATH", "warranty.db")
    documents_dir: str = os.getenv("DOCUMENTS_DIR", "documents")

    # Gmail OAuth (create in Google Cloud Console -> OAuth client, type "Web")
    google_client_id: str = os.getenv("GOOGLE_CLIENT_ID", "")
    google_client_secret: str = os.getenv("GOOGLE_CLIENT_SECRET", "")
    google_redirect_uri: str = os.getenv("GOOGLE_REDIRECT_URI", "http://localhost:8000/oauth/google/callback")
    gmail_backfill_days: int = int(os.getenv("GMAIL_BACKFILL_DAYS", "1095"))  # 3 years

    # Reminders: days before the deadline to notify
    warranty_reminder_offsets: tuple[int, ...] = field(default=(30, 7))
    return_reminder_offsets: tuple[int, ...] = field(default=(2, 0))

    # Below this, an extraction goes to the user's "Needs review" list
    review_confidence_threshold: float = 0.75


settings = Settings()
