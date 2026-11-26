"""Run the real pipeline (live Claude calls) on a folder of invoices.

Accepts, per file:
  .eml               saved emails (Gmail: open email -> ⋮ -> "Download message")
  .pdf               invoice PDFs (treated like a manual upload)
  .jpg/.jpeg/.png    photos of paper bills

Usage (from backend/):
  python scripts/try_invoices.py samples/            # all files in folder
  python scripts/try_invoices.py samples/ --dry-run  # prefilter + normalize only, no API calls

Writes results to a throwaway DB (samples_run.db) and prints:
  1. what the prefilter and AI made of each file
  2. the final product list with purchase date, warranty end and return deadline
"""
from __future__ import annotations

import argparse
import email
import email.policy
import json
import mimetypes
import os
import sys
from datetime import datetime, timezone
from email.utils import parsedate_to_datetime
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))


def load_env() -> None:
    env = ROOT / ".env"
    if not env.exists():
        return
    for line in env.read_text().splitlines():
        line = line.strip()
        if line and not line.startswith("#") and "=" in line:
            k, v = line.split("=", 1)
            if v.strip():
                os.environ.setdefault(k.strip(), v.strip())


load_env()

from app.db.store import Store  # noqa: E402
from app.knowledge import get_kb  # noqa: E402
from app.pipeline import run as run_mod  # noqa: E402
from app.pipeline.normalize import normalize  # noqa: E402
from app.pipeline.prefilter import prefilter  # noqa: E402
from app.pipeline.types import Attachment, RawMessage  # noqa: E402


def from_eml(path: Path) -> RawMessage:
    msg = email.message_from_bytes(path.read_bytes(), policy=email.policy.default)
    html = text = None
    atts: list[Attachment] = []
    for part in msg.walk():
        if part.is_multipart():
            continue
        ctype = part.get_content_type()
        fname = part.get_filename()
        if fname:
            atts.append(Attachment(fname, ctype, part.get_payload(decode=True) or b""))
        elif ctype == "text/html" and html is None:
            html = part.get_content()
        elif ctype == "text/plain" and text is None:
            text = part.get_content()
    try:
        received = parsedate_to_datetime(msg["Date"])
    except Exception:
        received = datetime.now(timezone.utc)
    return RawMessage(
        message_id=f"eml:{path.name}", sender=str(msg["From"] or ""),
        subject=str(msg["Subject"] or ""), received_at=received,
        html=html, text=None if html else text, attachments=atts,
    )


def from_file(path: Path) -> RawMessage:
    mime = mimetypes.guess_type(path.name)[0] or "application/octet-stream"
    return RawMessage(
        message_id=f"file:{path.name}", sender="", subject=path.name,
        received_at=datetime.fromtimestamp(path.stat().st_mtime, tz=timezone.utc),
        attachments=[Attachment(path.name, mime, path.read_bytes())],
    )


def load(folder: Path) -> list[RawMessage]:
    out = []
    for p in sorted(folder.iterdir()):
        ext = p.suffix.lower()
        if ext == ".eml":
            out.append(from_eml(p))
        elif ext in (".pdf", ".jpg", ".jpeg", ".png", ".webp"):
            out.append(from_file(p))
    return out


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("folder", type=Path)
    ap.add_argument("--dry-run", action="store_true", help="no API calls")
    ap.add_argument("--db", default=str(ROOT / "samples_run.db"))
    args = ap.parse_args()

    msgs = load(args.folder)
    if not msgs:
        sys.exit(f"No .eml/.pdf/.jpg/.png files in {args.folder}")
    kb = get_kb()

    print(f"\n{len(msgs)} file(s)\n" + "-" * 78)
    for m in msgs:
        pf = prefilter(m, kb)
        doc = normalize(m, pf.merchant)
        how = (f"{len(doc.pdf_texts)} text-pdf, {len(doc.pdfs_for_vision)} scanned-pdf, "
               f"{len(doc.images)} image, {len(doc.locked_pdfs)} locked")
        print(f"{'KEEP' if pf.keep else 'SKIP'} score={pf.score:<3} {m.message_id[:40]:<40} {how}")
    if args.dry_run:
        return

    if not os.environ.get("ANTHROPIC_API_KEY"):
        sys.exit("\nANTHROPIC_API_KEY is not set. Add it to backend/.env or export it.")

    Path(args.db).unlink(missing_ok=True)
    store = Store(args.db)
    user = "local-test"
    stats = run_mod.ingest_messages(store, user, msgs)
    print(f"\nIngest: {stats}\n" + "-" * 78)

    for row in store.conn.execute(
        "SELECT message_id, stage, reason, extraction_json FROM messages WHERE user_id=?", (user,)
    ):
        print(f"\n## {row['message_id']}  [{row['stage']}] {row['reason'] or ''}")
        if row["extraction_json"]:
            print(json.dumps(json.loads(row["extraction_json"]), indent=2, ensure_ascii=False))

    n = run_mod.rebuild_products(store, user)
    print("\n" + "=" * 78 + f"\nPRODUCTS ({n})\n" + "=" * 78)
    for p in store.list_products(user):
        print(f"\n• {p['name']}  [{p['category']}]")
        print(f"  purchase date : {p['purchase_date']}  (from {p['purchase_date_basis']})")
        for c in p["components"]:
            print(f"  warranty      : {c['name']:<11} {c['months']:>3} mo  ->  {c['end_date']}  "
                  f"(source: {c['source']}, conf {c['confidence']:.2f})")
        print(f"  return by     : {p['return_deadline']}  (source: {p['return_source']})")
        if p["needs_review"] or p["review_reasons"]:
            print(f"  review        : {'NEEDS REVIEW - ' if p['needs_review'] else ''}"
                  f"{'; '.join(p['review_reasons'])}")


if __name__ == "__main__":
    main()
