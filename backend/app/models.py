"""Domain models.

Two layers:
  * `Extraction` / `ExtractedItem`  -> exactly what the AI returns for ONE email/document
    (used as the structured-output schema, so keep it flat and nullable).
  * `Order` / `Product` / `WarrantyPlan` -> what the app stores after merging many
    documents about the same order and applying warranty rules.
"""
from __future__ import annotations

from datetime import date
from enum import Enum
from typing import Optional

from pydantic import BaseModel, Field


# ---------------------------------------------------------------------------
# AI output schema (one document)
# ---------------------------------------------------------------------------
class DocType(str, Enum):
    ORDER_CONFIRMATION = "order_confirmation"
    SHIPPED = "shipped"
    DELIVERED = "delivered"
    TAX_INVOICE = "tax_invoice"
    WARRANTY_CARD = "warranty_card"
    RETURN_OR_REFUND = "return_or_refund"
    CANCELLATION = "cancellation"
    NOT_A_PURCHASE = "not_a_purchase"  # promo, newsletter, OTP, etc.


class Category(str, Enum):
    PHONE = "phone"
    LAPTOP = "laptop"
    TABLET = "tablet"
    TV = "tv"
    REFRIGERATOR = "refrigerator"
    WASHING_MACHINE = "washing_machine"
    AIR_CONDITIONER = "air_conditioner"
    SMALL_APPLIANCE = "small_appliance"  # mixer, kettle, iron, vacuum...
    AUDIO = "audio"  # earbuds, headphones, speakers
    WEARABLE = "wearable"
    CAMERA = "camera"
    COMPUTER_ACCESSORY = "computer_accessory"  # keyboard, mouse, monitor, router
    PHONE_ACCESSORY = "phone_accessory"  # charger, cable, power bank, case
    FURNITURE = "furniture"
    APPAREL = "apparel"
    CONSUMABLE = "consumable"  # grocery, cosmetics, books
    OTHER = "other"


class ExtractedItem(BaseModel):
    name: str = Field(description="Product name as written on the bill, cleaned of seller noise")
    brand: Optional[str] = None
    model_number: Optional[str] = None
    category: Category
    quantity: int = 1
    unit_price: Optional[float] = None
    currency: Optional[str] = Field(None, description="ISO code, e.g. INR")
    serial_number: Optional[str] = Field(None, description="Serial / IMEI if printed")
    warranty_text: Optional[str] = Field(
        None, description="Verbatim warranty sentence from the document, if any"
    )
    stated_warranty_months: Optional[int] = Field(
        None, description="Months of warranty ONLY if the document states it explicitly"
    )
    return_by_date: Optional[str] = Field(
        None, description="YYYY-MM-DD, ONLY if the document states a return deadline"
    )


class Extraction(BaseModel):
    doc_type: DocType
    merchant: Optional[str] = Field(None, description="Retailer, e.g. Amazon, Flipkart, Croma")
    seller: Optional[str] = Field(None, description="Marketplace seller name if different")
    order_id: Optional[str] = None
    invoice_number: Optional[str] = None
    order_date: Optional[str] = Field(None, description="YYYY-MM-DD")
    invoice_date: Optional[str] = Field(None, description="YYYY-MM-DD")
    delivery_date: Optional[str] = Field(None, description="YYYY-MM-DD, actual (not estimated)")
    items: list[ExtractedItem] = Field(default_factory=list)
    confidence: float = Field(description="0.0-1.0, your confidence in the extracted fields")
    notes: Optional[str] = Field(None, description="Anything ambiguous a human should check")


# ---------------------------------------------------------------------------
# Stored domain objects (after merging + rules)
# ---------------------------------------------------------------------------
class Source(str, Enum):
    DOCUMENT = "document"  # printed on the bill / warranty card
    KNOWLEDGE_BASE = "knowledge_base"  # curated category/brand defaults
    AI_ESTIMATE = "ai_estimate"  # model's best guess, needs confirmation
    USER = "user"  # user confirmed or edited


class WarrantyComponent(BaseModel):
    name: str  # "standard", "compressor", "panel", "battery", "extended"
    months: int
    start: date
    end: date
    source: Source
    confidence: float


class WarrantyPlan(BaseModel):
    start_date: Optional[date]
    start_basis: Optional[str]  # "invoice_date" | "delivery_date" | "order_date"
    components: list[WarrantyComponent] = Field(default_factory=list)
    return_deadline: Optional[date] = None
    return_source: Optional[Source] = None
    needs_review: bool = False
    review_reasons: list[str] = Field(default_factory=list)

    @property
    def primary_end(self) -> Optional[date]:
        std = [c for c in self.components if c.name == "standard"]
        return std[0].end if std else None


class OrderStatus(str, Enum):
    ORDERED = "ordered"
    SHIPPED = "shipped"
    DELIVERED = "delivered"
    CANCELLED = "cancelled"
    RETURNED = "returned"


class Order(BaseModel):
    key: str  # merchant + order_id (or a fuzzy fallback key)
    merchant: Optional[str]
    order_id: Optional[str]
    invoice_number: Optional[str] = None
    order_date: Optional[date] = None
    invoice_date: Optional[date] = None
    delivery_date: Optional[date] = None
    status: OrderStatus = OrderStatus.ORDERED
    items: list[ExtractedItem] = Field(default_factory=list)
    return_by_dates: dict[str, date] = Field(default_factory=dict)  # item name -> date
    returned_items: set[str] = Field(default_factory=set)
    source_message_ids: list[str] = Field(default_factory=list)
