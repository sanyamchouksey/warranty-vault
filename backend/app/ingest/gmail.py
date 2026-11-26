"""Steps 1-2 - Gmail connection and sync.

Scope: `gmail.readonly` only. It is a Google "restricted" scope: a public app needs
OAuth verification + an annual CASA security assessment. Until then you can run with
up to 100 test users, or offer the forwarding-address route (see README).

Sync strategy:
  * Backfill: messages.list with a server-side search query (prefilter.gmail_search_query)
    so we download only candidate mail, not the whole inbox.
  * Incremental: store the mailbox historyId; later syncs call history.list from it.
    (Production: Gmail push via Pub/Sub `users.watch` instead of polling.)
"""
from __future__ import annotations

import base64
from datetime import datetime, timezone
from typing import Iterator, Optional

from google.auth.transport.requests import Request
from google.oauth2.credentials import Credentials
from google_auth_oauthlib.flow import Flow
from googleapiclient.discovery import build

from app.config import settings
from app.knowledge import get_kb
from app.pipeline.prefilter import gmail_search_query
from app.pipeline.types import Attachment, RawMessage

SCOPES = ["https://www.googleapis.com/auth/gmail.readonly"]


def _flow() -> Flow:
    return Flow.from_client_config(
        {"web": {
            "client_id": settings.google_client_id,
            "client_secret": settings.google_client_secret,
            "auth_uri": "https://accounts.google.com/o/oauth2/auth",
            "token_uri": "https://oauth2.googleapis.com/token",
            "redirect_uris": [settings.google_redirect_uri],
        }},
        scopes=SCOPES,
        redirect_uri=settings.google_redirect_uri,
    )


def authorization_url(state: str) -> str:
    url, _ = _flow().authorization_url(access_type="offline", prompt="consent",
                                       include_granted_scopes="true", state=state)
    return url


def exchange_code(code: str) -> str:
    """Returns the refresh token. Encrypt before storing."""
    flow = _flow()
    flow.fetch_token(code=code)
    return flow.credentials.refresh_token


def _service(refresh_token: str):
    creds = Credentials(
        None, refresh_token=refresh_token, token_uri="https://oauth2.googleapis.com/token",
        client_id=settings.google_client_id, client_secret=settings.google_client_secret,
        scopes=SCOPES,
    )
    creds.refresh(Request())
    return build("gmail", "v1", credentials=creds, cache_discovery=False)


def _header(headers: list[dict], name: str) -> str:
    return next((h["value"] for h in headers if h["name"].lower() == name.lower()), "")


def _walk(svc, msg_id: str, part: dict, out: dict) -> None:
    mime = part.get("mimeType", "")
    body = part.get("body", {})
    if part.get("parts"):
        for p in part["parts"]:
            _walk(svc, msg_id, p, out)
        return
    filename = part.get("filename")
    if filename:
        data = body.get("data")
        if not data and body.get("attachmentId"):
            data = svc.users().messages().attachments().get(
                userId="me", messageId=msg_id, id=body["attachmentId"]).execute()["data"]
        if data:
            out["attachments"].append(Attachment(filename, mime, base64.urlsafe_b64decode(data)))
    elif mime == "text/html" and body.get("data"):
        out["html"] = base64.urlsafe_b64decode(body["data"]).decode("utf-8", "replace")
    elif mime == "text/plain" and body.get("data"):
        out["text"] = base64.urlsafe_b64decode(body["data"]).decode("utf-8", "replace")


def _fetch(svc, msg_id: str) -> RawMessage:
    m = svc.users().messages().get(userId="me", id=msg_id, format="full").execute()
    headers = m["payload"].get("headers", [])
    out = {"html": None, "text": None, "attachments": []}
    _walk(svc, msg_id, m["payload"], out)
    return RawMessage(
        message_id=m["id"],
        sender=_header(headers, "From"),
        subject=_header(headers, "Subject"),
        received_at=datetime.fromtimestamp(int(m["internalDate"]) / 1000, tz=timezone.utc),
        html=out["html"], text=out["text"], attachments=out["attachments"],
    )


def backfill(refresh_token: str, days: Optional[int] = None) -> Iterator[RawMessage]:
    svc = _service(refresh_token)
    q = gmail_search_query(get_kb(), days or settings.gmail_backfill_days)
    token = None
    while True:
        resp = svc.users().messages().list(userId="me", q=q, pageToken=token, maxResults=100).execute()
        for ref in resp.get("messages", []):
            yield _fetch(svc, ref["id"])
        token = resp.get("nextPageToken")
        if not token:
            break


def current_history_id(refresh_token: str) -> str:
    return _service(refresh_token).users().getProfile(userId="me").execute()["historyId"]


def incremental(refresh_token: str, start_history_id: str) -> Iterator[RawMessage]:
    svc = _service(refresh_token)
    token = None
    while True:
        resp = svc.users().history().list(
            userId="me", startHistoryId=start_history_id, historyTypes=["messageAdded"],
            pageToken=token).execute()
        for h in resp.get("history", []):
            for added in h.get("messagesAdded", []):
                yield _fetch(svc, added["message"]["id"])
        token = resp.get("nextPageToken")
        if not token:
            break
