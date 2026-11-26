"""Step 6 - merge many emails about the same order into one Order.

One Amazon purchase typically produces 3-5 emails (confirmed, shipped, delivered,
invoice PDF, maybe a return). Each carries a different date we need:
  order_date    <- order_confirmation
  invoice_date  <- tax_invoice      (legal warranty start)
  delivery_date <- delivered        (return-window start)
"""
from __future__ import annotations

import re
from typing import Iterable, Optional

from app.models import DocType, Extraction, ExtractedItem, Order, OrderStatus
from app.pipeline.dates import parse_iso


def _norm(s: Optional[str]) -> str:
    return re.sub(r"[^a-z0-9]", "", (s or "").lower())


def order_key(x: Extraction) -> str:
    if x.order_id:
        return f"{_norm(x.merchant)}:{_norm(x.order_id)}"
    # No order id (e.g. offline receipt): merchant + invoice no., else merchant + first item + date
    if x.invoice_number:
        return f"{_norm(x.merchant)}:inv:{_norm(x.invoice_number)}"
    first = _norm(x.items[0].name)[:24] if x.items else "noitems"
    when = x.invoice_date or x.order_date or "nodate"
    return f"{_norm(x.merchant)}:fuzzy:{first}:{when}"


def _item_key(item: ExtractedItem) -> str:
    return _norm(item.name)[:40]


def _merge_items(existing: list[ExtractedItem], new: list[ExtractedItem]) -> list[ExtractedItem]:
    by_key = {_item_key(i): i for i in existing}
    for item in new:
        k = _item_key(item)
        if k not in by_key:
            by_key[k] = item
            continue
        cur = by_key[k]
        # Keep the richest version of each field (invoice usually has serial + warranty).
        merged = cur.model_copy(update={
            f: getattr(item, f)
            for f in ("brand", "model_number", "serial_number", "warranty_text",
                      "stated_warranty_months", "unit_price", "currency", "return_by_date")
            if getattr(cur, f) in (None, "") and getattr(item, f) not in (None, "")
        })
        by_key[k] = merged
    return list(by_key.values())


_STATUS_RANK = {
    OrderStatus.ORDERED: 0, OrderStatus.SHIPPED: 1, OrderStatus.DELIVERED: 2,
    OrderStatus.RETURNED: 3, OrderStatus.CANCELLED: 3,
}


def resolve_orders(pairs: Iterable[tuple[str, Extraction]]) -> dict[str, Order]:
    """pairs: (message_id, extraction). Returns orders keyed by order_key."""
    orders: dict[str, Order] = {}
    for message_id, x in pairs:
        if x.doc_type == DocType.NOT_A_PURCHASE:
            continue
        key = order_key(x)
        o = orders.setdefault(key, Order(key=key, merchant=x.merchant, order_id=x.order_id))
        o.source_message_ids.append(message_id)
        o.merchant = o.merchant or x.merchant
        o.invoice_number = o.invoice_number or x.invoice_number

        od, inv, dd = parse_iso(x.order_date), parse_iso(x.invoice_date), parse_iso(x.delivery_date)
        if od and (o.order_date is None or od < o.order_date):
            o.order_date = od
        if inv and o.invoice_date is None:
            o.invoice_date = inv
        if dd and (o.delivery_date is None or dd > o.delivery_date):
            o.delivery_date = dd

        if x.doc_type in (DocType.RETURN_OR_REFUND, DocType.CANCELLATION):
            # Item-level: only the named items are gone. No items named => whole order.
            names = [_item_key(i) for i in x.items] or [_item_key(i) for i in o.items]
            o.returned_items.update(names)
            if not x.items or {_item_key(i) for i in o.items} <= o.returned_items:
                o.status = (OrderStatus.CANCELLED if x.doc_type == DocType.CANCELLATION
                            else OrderStatus.RETURNED)
            continue

        o.items = _merge_items(o.items, x.items)
        for i in x.items:
            rb = parse_iso(i.return_by_date)
            if rb:
                o.return_by_dates[_item_key(i)] = rb

        new_status = {
            DocType.SHIPPED: OrderStatus.SHIPPED,
            DocType.DELIVERED: OrderStatus.DELIVERED,
        }.get(x.doc_type)
        if new_status and _STATUS_RANK[new_status] > _STATUS_RANK[o.status]:
            o.status = new_status
    return orders


def active_items(order: Order) -> list[ExtractedItem]:
    return [i for i in order.items if _item_key(i) not in order.returned_items]


def item_key(item: ExtractedItem) -> str:
    return _item_key(item)
