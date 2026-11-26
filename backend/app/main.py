"""HTTP API for the mobile/web client.

Auth is stubbed with an `X-User-Id` header - replace with real sessions/JWT.
Long work (backfill, extraction) should run on a job queue (RQ/Celery/Cloud Tasks);
it's inline here to keep the scaffold readable.
"""
from __future__ import annotations

import uuid
from datetime import datetime, timezone
from typing import Optional

from fastapi import FastAPI, File, Header, HTTPException, UploadFile
from fastapi.responses import RedirectResponse
from pydantic import BaseModel

from app.config import settings
from app.db.store import Store
from app.notify.scheduler import run_daily
from app.pipeline.run import ingest_messages, rebuild_products
from app.pipeline.types import Attachment, RawMessage

app = FastAPI(title="Warranty Vault")
store = Store(settings.database_path)

# In production: a mail_accounts table row, refresh token encrypted with KMS.
_refresh_tokens: dict[str, str] = {}


@app.get("/connect/gmail")
def connect_gmail(x_user_id: str = Header(...)):
    from app.ingest import gmail
    return RedirectResponse(gmail.authorization_url(state=x_user_id))


@app.get("/oauth/google/callback")
def google_callback(code: str, state: str):
    from app.ingest import gmail
    _refresh_tokens[state] = gmail.exchange_code(code)
    return {"connected": True, "next": "POST /sync"}


@app.post("/sync")
def sync(x_user_id: str = Header(...)):
    from app.ingest import gmail
    token = _refresh_tokens.get(x_user_id)
    if not token:
        raise HTTPException(400, "Connect Gmail first")
    stats = ingest_messages(store, x_user_id, gmail.backfill(token))
    stats["products"] = rebuild_products(store, x_user_id)
    return stats


@app.post("/upload")
async def upload(file: UploadFile = File(...), x_user_id: str = Header(...)):
    """Photo or PDF of a paper bill / warranty card (offline purchases)."""
    data = await file.read()
    msg = RawMessage(
        message_id=f"upload-{uuid.uuid4()}", sender="", subject=file.filename or "upload",
        received_at=datetime.now(timezone.utc),
        attachments=[Attachment(file.filename or "upload", file.content_type or "", data)],
    )
    stats = ingest_messages(store, x_user_id, [msg])
    stats["products"] = rebuild_products(store, x_user_id)
    return stats


@app.get("/products")
def products(x_user_id: str = Header(...), needs_review: Optional[bool] = None):
    items = store.list_products(x_user_id)
    if needs_review is not None:
        items = [p for p in items if bool(p["needs_review"]) == needs_review]
    return items


class Confirm(BaseModel):
    name: Optional[str] = None
    brand: Optional[str] = None
    model_number: Optional[str] = None
    purchase_date: Optional[str] = None
    warranty_end: Optional[str] = None
    return_deadline: Optional[str] = None


@app.post("/products/{product_key:path}/confirm")
def confirm(product_key: str, body: Confirm, x_user_id: str = Header(...)):
    store.confirm_product(x_user_id, product_key, body.model_dump(exclude_none=True))
    return {"ok": True}


@app.post("/admin/run-reminders")
def reminders():
    return {"sent": run_daily(store)}
