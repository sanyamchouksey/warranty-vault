"""The orchestrator: messages in -> product list out.

    ingest ─► prefilter ─► normalize ─► AI extract ─► merge orders ─► warranty rules ─► store
                 (free)                  (1 call)       (code)          (code + KB,
                                                                      AI only if unknown)

Re-running is safe: messages are recorded by id, and orders/products are rebuilt
from all stored extractions each run (cheap - it's code, not AI).
"""
from __future__ import annotations

import hashlib
import logging
import uuid
from pathlib import Path
from typing import Iterable

from app.config import settings
from app.db.store import Store
from app.knowledge import get_kb
from app.models import Extraction
from app.pipeline import extractor
from app.pipeline.extractor import WarrantyEstimate
from app.pipeline.normalize import normalize
from app.pipeline.order_resolver import active_items, item_key, resolve_orders
from app.pipeline.prefilter import prefilter
from app.pipeline.types import RawMessage
from app.pipeline.warranty_resolver import resolve_item

log = logging.getLogger(__name__)


def _save_attachments(store: Store, user_id: str, msg: RawMessage, locked: list[str]) -> None:
    if not msg.attachments:
        return
    root = Path(settings.documents_dir) / user_id
    root.mkdir(parents=True, exist_ok=True)
    for att in msg.attachments:
        digest = hashlib.sha256(att.data).hexdigest()
        path = root / f"{digest[:16]}_{Path(att.filename).name}"
        if not path.exists():
            path.write_bytes(att.data)
        store.add_document(str(uuid.uuid4()), user_id, msg.message_id, att.filename,
                           att.mime_type, str(path), digest, att.filename in locked)


def ingest_messages(store: Store, user_id: str, messages: Iterable[RawMessage]) -> dict:
    kb = get_kb()
    stats = {"seen": 0, "skipped": 0, "extracted": 0, "failed": 0}
    for msg in messages:
        if store.seen(user_id, msg.message_id):
            continue
        stats["seen"] += 1
        common = (user_id, msg.message_id, msg.received_at.isoformat(), msg.sender, msg.subject)

        pf = prefilter(msg, kb)
        if not pf.keep:
            store.record_message(*common, stage="skipped", reason=pf.reason)
            stats["skipped"] += 1
            continue

        doc = normalize(msg, pf.merchant)
        outcome = extractor.extract(doc)
        if outcome.extraction is None:
            store.record_message(*common, stage="failed", reason=outcome.error)
            stats["failed"] += 1
            continue

        x: Extraction = outcome.extraction
        if not x.merchant and pf.merchant:
            x.merchant = pf.merchant
        store.record_message(*common, stage="extracted", extraction=x)
        if x.doc_type.value != "not_a_purchase":
            _save_attachments(store, user_id, msg, doc.locked_pdfs)
        stats["extracted"] += 1
    return stats


def _cached_estimator(store: Store):
    def estimate(item):
        key = f"{item.category.value}|{(item.brand or '').lower()}|{(item.model_number or '').lower()}"
        cached = store.get_estimate(key)
        if cached:
            return WarrantyEstimate.model_validate_json(cached)
        est = extractor.estimate_warranty(item)
        if est is not None:
            store.put_estimate(key, est.model_dump_json())
        return est
    return estimate


def rebuild_products(store: Store, user_id: str) -> int:
    kb = get_kb()
    pairs = list(store.extractions(user_id))
    confidence_by_msg = {mid: x.confidence for mid, x in pairs}
    orders = resolve_orders(pairs)
    estimator = _cached_estimator(store)

    keep: set[str] = set()
    for order in orders.values():
        store.upsert_order(user_id, order)
        conf = min((confidence_by_msg[m] for m in order.source_message_ids), default=1.0)
        for item in active_items(order):
            pkey = f"{order.key}/{item_key(item)}"
            plan = resolve_item(item, order, kb, extraction_confidence=conf, estimator=estimator)
            store.upsert_product(user_id, pkey, order.key, item, plan)
            keep.add(pkey)
    store.delete_products_not_in(user_id, keep)
    return len(keep)
