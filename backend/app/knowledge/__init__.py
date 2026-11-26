"""Loads the curated YAML knowledge base (merchants, warranty defaults, return policies)."""
from __future__ import annotations

from functools import lru_cache
from typing import Optional

import yaml

from app.config import KNOWLEDGE_DIR


def _load(name: str) -> dict:
    with open(KNOWLEDGE_DIR / name, encoding="utf-8") as f:
        return yaml.safe_load(f)


class KnowledgeBase:
    def __init__(self) -> None:
        m = _load("merchants.yaml")
        self.merchants: list[dict] = m["merchants"]
        self.transaction_keywords: list[str] = [k.lower() for k in m["transaction_keywords"]]
        self.promo_keywords: list[str] = [k.lower() for k in m["promo_keywords"]]
        self.warranty = _load("warranty_defaults.yaml")
        self.returns = _load("return_policies.yaml")["policies"]

    # -- merchants ---------------------------------------------------------
    def merchant_for_domain(self, sender_domain: str) -> Optional[dict]:
        sender_domain = sender_domain.lower()
        for m in self.merchants:
            for d in m["domains"]:
                if sender_domain == d or sender_domain.endswith("." + d):
                    return m
        return None

    def merchant_by_name(self, name: Optional[str]) -> Optional[dict]:
        if not name:
            return None
        n = name.strip().lower()
        for m in self.merchants:
            if m["name"].lower() in n or n in m["name"].lower():
                return m
        return None

    # -- warranty ----------------------------------------------------------
    def warranty_components(self, category: str, brand: Optional[str]) -> Optional[list[dict]]:
        """Returns component list, [] for 'no warranty' categories, or None if unknown."""
        if brand:
            override = self.warranty.get("brands", {}).get(brand.strip().lower(), {}).get(category)
            if override is not None:
                return override["components"]
        entry = self.warranty["categories"].get(category)
        return None if entry is None else entry["components"]

    # -- returns -----------------------------------------------------------
    def return_days(self, merchant_name: Optional[str], category: str) -> int:
        m = self.merchant_by_name(merchant_name)
        policy = self.returns.get(m["return_policy"] if m else "default", self.returns["default"])
        return policy.get("by_category", {}).get(category, policy["default"])


@lru_cache(maxsize=1)
def get_kb() -> KnowledgeBase:
    return KnowledgeBase()
