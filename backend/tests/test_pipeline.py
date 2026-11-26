"""Offline tests: everything except the live Claude / Gmail calls."""
from datetime import date, datetime, timezone

from app.db.store import Store
from app.knowledge import get_kb
from app.models import Category, DocType, Extraction, ExtractedItem, Source
from app.notify.scheduler import due_reminders
from app.pipeline import run as run_mod
from app.pipeline.dates import add_months, warranty_end
from app.pipeline.extractor import EstimatedComponent, WarrantyEstimate, _build_content
from app.pipeline.normalize import normalize
from app.pipeline.order_resolver import active_items, resolve_orders
from app.pipeline.prefilter import prefilter
from app.pipeline.types import RawMessage
from app.pipeline.warranty_resolver import resolve_item

kb = get_kb()
NOW = datetime(2026, 3, 1, tzinfo=timezone.utc)


def item(name="Samsung Galaxy S24", cat=Category.PHONE, **kw):
    return ExtractedItem(name=name, category=cat, brand=kw.pop("brand", "Samsung"), **kw)


def x(doc_type, **kw):
    kw.setdefault("merchant", "Amazon")
    kw.setdefault("order_id", "403-1234567-7654321")
    kw.setdefault("confidence", 0.95)
    return Extraction(doc_type=doc_type, **kw)


# ---- dates ---------------------------------------------------------------
def test_add_months_clamps_month_end():
    assert add_months(date(2026, 1, 31), 1) == date(2026, 2, 28)
    assert add_months(date(2027, 11, 30), 3) == date(2028, 2, 29)


def test_warranty_end_is_inclusive():
    assert warranty_end(date(2026, 3, 15), 12) == date(2027, 3, 14)


# ---- prefilter -----------------------------------------------------------
def test_prefilter_keeps_order_mail_and_drops_promo():
    order = RawMessage("1", "Amazon.in <auto-confirm@amazon.in>", "Your Amazon.in order #403-1234567-7654321",
                       NOW, text="Order ID: 403-1234567-7654321. Thanks for your order.")
    promo = RawMessage("2", "Amazon.in <store-news@amazon.in>", "Great Indian Sale is live!",
                       NOW, text="Up to 70% off on electronics. Deal of the day.")
    assert prefilter(order, kb).keep
    assert not prefilter(promo, kb).keep


def test_normalize_html_and_content_build():
    msg = RawMessage("3", "x@flipkart.com", "Order delivered", NOW,
                     html="<html><style>p{}</style><table><tr><td>Item</td><td>Boat Airdopes</td></tr></table></html>")
    doc = normalize(msg, "Flipkart")
    assert "Boat Airdopes" in doc.body_text and "p{}" not in doc.body_text
    blocks = _build_content(doc)
    assert blocks[-1]["type"] == "text" and "Flipkart" in blocks[-1]["text"]


# ---- order merge + warranty rules ----------------------------------------
def three_email_order():
    return [
        ("m1", x(DocType.ORDER_CONFIRMATION, order_date="2026-02-10", items=[item()])),
        ("m2", x(DocType.DELIVERED, delivery_date="2026-02-13", items=[item()])),
        ("m3", x(DocType.TAX_INVOICE, invoice_date="2026-02-11", invoice_number="IN-99",
                 items=[item(serial_number="R5CX123", stated_warranty_months=12,
                             warranty_text="1 year manufacturer warranty")])),
    ]


def test_three_emails_merge_into_one_order():
    orders = resolve_orders(three_email_order())
    assert len(orders) == 1
    o = next(iter(orders.values()))
    assert (o.order_date, o.invoice_date, o.delivery_date) == (date(2026, 2, 10), date(2026, 2, 11), date(2026, 2, 13))
    assert o.status.value == "delivered"
    assert o.items[0].serial_number == "R5CX123"
    assert o.items[0].stated_warranty_months == 12


def test_warranty_from_invoice_and_return_from_delivery():
    o = next(iter(resolve_orders(three_email_order()).values()))
    plan = resolve_item(o.items[0], o, kb)
    assert plan.start_basis == "invoice_date"
    std = plan.components[0]
    assert std.source == Source.DOCUMENT and std.end == date(2027, 2, 10)
    # Amazon phone return window from KB, counted from delivery
    assert plan.return_deadline == date(2026, 2, 20) and plan.return_source == Source.KNOWLEDGE_BASE
    assert not plan.needs_review


def test_kb_extra_components_for_ac():
    ac = item("LG 1.5 Ton Split AC", Category.AIR_CONDITIONER, brand="LG")
    o = next(iter(resolve_orders([("m", x(DocType.TAX_INVOICE, invoice_date="2026-04-01", items=[ac]))]).values()))
    plan = resolve_item(o.items[0], o, kb)
    names = {c.name: c for c in plan.components}
    assert set(names) == {"standard", "compressor"}
    assert names["compressor"].source == Source.KNOWLEDGE_BASE


def test_ai_estimate_only_when_unknown_and_flags_review():
    weird = item("Mystery Gadget", Category.OTHER, brand="Acme")
    o = next(iter(resolve_orders([("m", x(DocType.TAX_INVOICE, invoice_date="2026-04-01", items=[weird]))]).values()))
    est = WarrantyEstimate(components=[EstimatedComponent(name="standard", months=6)], confidence=0.4, rationale="t")
    plan = resolve_item(o.items[0], o, kb, estimator=lambda i: est)
    assert plan.components[0].source == Source.AI_ESTIMATE and plan.needs_review


def test_return_removes_item():
    pairs = three_email_order() + [("m4", x(DocType.RETURN_OR_REFUND, items=[item()]))]
    o = next(iter(resolve_orders(pairs).values()))
    assert active_items(o) == [] and o.status.value == "returned"


def test_promo_extractions_ignored():
    assert resolve_orders([("p", x(DocType.NOT_A_PURCHASE, order_id=None))]) == {}


# ---- reminders -----------------------------------------------------------
def test_reminder_offsets_and_catch_up():
    p = {"product_key": "k", "name": "Phone", "return_deadline": "2026-02-20",
         "components": [{"name": "standard", "end_date": "2027-02-10"}]}
    assert due_reminders([p], date(2027, 1, 9)) == []  # 32 days out: nothing yet
    assert due_reminders([p], date(2027, 1, 12))[0].days_before == 30
    # Job was down until 5 days before: only the 7-day reminder fires, not both.
    r = due_reminders([p], date(2027, 2, 5))
    assert [x.days_before for x in r] == [7]
    assert [x.kind for x in due_reminders([p], date(2026, 2, 18))] == ["return"]
    assert due_reminders([p], date(2027, 2, 11)) == []


# ---- end to end with a fake extractor ------------------------------------
def test_end_to_end(tmp_path, monkeypatch):
    store = Store(str(tmp_path / "t.db"))
    fake = {mid: ex for mid, ex in three_email_order()}
    monkeypatch.setattr(run_mod.extractor, "extract",
                        lambda doc: run_mod.extractor.ExtractionOutcome(fake[doc.message_id]))
    msgs = [RawMessage(mid, "Amazon.in <auto-confirm@amazon.in>", f"Your order #403-1234567-7654321 ({mid})",
                       NOW, text="Order ID: 403-1234567-7654321 invoice") for mid in fake]
    stats = run_mod.ingest_messages(store, "u1", msgs)
    assert stats["extracted"] == 3
    assert run_mod.rebuild_products(store, "u1") == 1
    [p] = store.list_products("u1")
    assert p["warranty_end"] == "2027-02-10" and p["purchase_date_basis"] == "invoice_date"
    # Idempotent re-run
    assert run_mod.ingest_messages(store, "u1", msgs)["seen"] == 0
    # User confirmation locks the product against pipeline overwrites
    store.confirm_product("u1", p["product_key"], {"warranty_end": "2028-02-10"})
    run_mod.rebuild_products(store, "u1")
    assert store.list_products("u1")[0]["warranty_end"] == "2028-02-10"
