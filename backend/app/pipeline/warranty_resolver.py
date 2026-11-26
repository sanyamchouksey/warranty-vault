"""Step 7 - decide the warranty and return window for each product.

Purchase date (warranty start), in order of preference:
  1. invoice_date  - what service centres actually check
  2. delivery_date - some brands count from delivery/installation
  3. order_date    - last resort, flagged for review

Warranty duration, in order of preference (every result is labelled with its source):
  a. stated on the bill / warranty card         -> Source.DOCUMENT
  b. curated category/brand defaults (YAML)     -> Source.KNOWLEDGE_BASE
  c. AI estimate for this brand + model         -> Source.AI_ESTIMATE (always needs review)

Return window: deadline printed in the email, else delivery_date + merchant policy days.
"""
from __future__ import annotations

from datetime import date, timedelta
from typing import Callable, Optional

from app.config import settings
from app.knowledge import KnowledgeBase
from app.models import ExtractedItem, Order, Source, WarrantyComponent, WarrantyPlan
from app.pipeline.dates import warranty_end
from app.pipeline.order_resolver import item_key

# Signature of extractor.estimate_warranty, injectable so tests don't call the API.
Estimator = Callable[[ExtractedItem], Optional[object]]


def pick_start(order: Order) -> tuple[Optional[date], Optional[str]]:
    if order.invoice_date:
        return order.invoice_date, "invoice_date"
    if order.delivery_date:
        return order.delivery_date, "delivery_date"
    if order.order_date:
        return order.order_date, "order_date"
    return None, None


def _component(name: str, months: int, start: date, source: Source, conf: float) -> WarrantyComponent:
    return WarrantyComponent(
        name=name, months=months, start=start, end=warranty_end(start, months),
        source=source, confidence=conf,
    )


def resolve_item(
    item: ExtractedItem,
    order: Order,
    kb: KnowledgeBase,
    extraction_confidence: float = 1.0,
    estimator: Optional[Estimator] = None,
) -> WarrantyPlan:
    start, basis = pick_start(order)
    plan = WarrantyPlan(start_date=start, start_basis=basis)

    if extraction_confidence < settings.review_confidence_threshold:
        plan.needs_review = True
        plan.review_reasons.append("low extraction confidence")
    if basis == "order_date":
        plan.needs_review = True
        plan.review_reasons.append("no invoice or delivery date; using order date")

    # ---- warranty ---------------------------------------------------------
    if start is None:
        plan.needs_review = True
        plan.review_reasons.append("no purchase date found")
    else:
        kb_components = kb.warranty_components(item.category.value, item.brand)
        if item.stated_warranty_months:
            plan.components.append(
                _component("standard", item.stated_warranty_months, start, Source.DOCUMENT, 0.95)
            )
            # Keep KB extras (e.g. compressor) the bill didn't mention, labelled as KB.
            for c in kb_components or []:
                if c["name"] != "standard":
                    plan.components.append(_component(c["name"], c["months"], start, Source.KNOWLEDGE_BASE, 0.6))
        elif kb_components is not None:
            for c in kb_components:
                plan.components.append(_component(c["name"], c["months"], start, Source.KNOWLEDGE_BASE, 0.7))
            if kb_components:
                plan.review_reasons.append("warranty is a typical value, not from the bill")
        elif estimator is not None:
            est = estimator(item)
            if est is not None:
                for c in est.components:
                    plan.components.append(_component(c.name, c.months, start, Source.AI_ESTIMATE, est.confidence))
            plan.needs_review = True
            plan.review_reasons.append("warranty estimated by AI")
        else:
            plan.needs_review = True
            plan.review_reasons.append("warranty unknown")

    # ---- return window ----------------------------------------------------
    printed = order.return_by_dates.get(item_key(item))
    if printed:
        plan.return_deadline, plan.return_source = printed, Source.DOCUMENT
    elif order.delivery_date:
        days = kb.return_days(order.merchant, item.category.value)
        if days > 0:
            plan.return_deadline = order.delivery_date + timedelta(days=days)
            plan.return_source = Source.KNOWLEDGE_BASE
    return plan
