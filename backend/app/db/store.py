"""Thin SQLite repository. Swap for SQLAlchemy/Postgres in production; same methods."""
from __future__ import annotations

import json
import sqlite3
from pathlib import Path
from typing import Iterator, Optional

from app.models import Extraction, ExtractedItem, Order, WarrantyPlan

SCHEMA = Path(__file__).with_name("schema.sql")


class Store:
    def __init__(self, path: str) -> None:
        self.conn = sqlite3.connect(path)
        self.conn.row_factory = sqlite3.Row
        self.conn.executescript(SCHEMA.read_text())

    # -- messages -----------------------------------------------------------
    def seen(self, user_id: str, message_id: str) -> bool:
        row = self.conn.execute(
            "SELECT stage FROM messages WHERE user_id=? AND message_id=?", (user_id, message_id)
        ).fetchone()
        return row is not None and row["stage"] != "failed"  # failed ones get retried

    def record_message(self, user_id: str, message_id: str, received_at: str, sender: str,
                       subject: str, stage: str, reason: Optional[str] = None,
                       extraction: Optional[Extraction] = None) -> None:
        self.conn.execute(
            """INSERT OR REPLACE INTO messages
               (message_id, user_id, received_at, sender, subject, stage, reason, extraction_json)
               VALUES (?,?,?,?,?,?,?,?)""",
            (message_id, user_id, received_at, sender, subject, stage, reason,
             extraction.model_dump_json() if extraction else None),
        )
        self.conn.commit()

    def extractions(self, user_id: str) -> Iterator[tuple[str, Extraction]]:
        rows = self.conn.execute(
            """SELECT message_id, extraction_json FROM messages
               WHERE user_id=? AND stage='extracted' ORDER BY received_at""",
            (user_id,),
        )
        for r in rows:
            yield r["message_id"], Extraction.model_validate_json(r["extraction_json"])

    # -- documents ----------------------------------------------------------
    def add_document(self, doc_id: str, user_id: str, message_id: str, filename: str,
                     mime_type: str, storage_path: str, sha256: str, locked: bool) -> None:
        self.conn.execute(
            "INSERT OR IGNORE INTO documents VALUES (?,?,?,?,?,?,?,?)",
            (doc_id, user_id, message_id, filename, mime_type, storage_path, sha256, int(locked)),
        )
        self.conn.commit()

    # -- orders & products --------------------------------------------------
    def upsert_order(self, user_id: str, o: Order) -> None:
        self.conn.execute(
            """INSERT OR REPLACE INTO orders VALUES (?,?,?,?,?,?,?,?,?,?)""",
            (user_id, o.key, o.merchant, o.order_id, o.invoice_number,
             _d(o.order_date), _d(o.invoice_date), _d(o.delivery_date), o.status.value,
             json.dumps(o.source_message_ids)),
        )

    def is_locked(self, user_id: str, product_key: str) -> bool:
        row = self.conn.execute(
            "SELECT user_locked FROM products WHERE user_id=? AND product_key=?",
            (user_id, product_key),
        ).fetchone()
        return bool(row and row["user_locked"])

    def upsert_product(self, user_id: str, product_key: str, order_key: str,
                       item: ExtractedItem, plan: WarrantyPlan) -> None:
        if self.is_locked(user_id, product_key):
            return
        self.conn.execute(
            """INSERT OR REPLACE INTO products VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,0)""",
            (user_id, product_key, order_key, item.name, item.brand, item.model_number,
             item.category.value, item.serial_number, item.unit_price, item.currency,
             _d(plan.start_date), plan.start_basis, _d(plan.primary_end),
             _d(plan.return_deadline), plan.return_source.value if plan.return_source else None,
             int(plan.needs_review), json.dumps(plan.review_reasons)),
        )
        self.conn.execute(
            "DELETE FROM warranty_components WHERE user_id=? AND product_key=?",
            (user_id, product_key),
        )
        for c in plan.components:
            self.conn.execute(
                "INSERT INTO warranty_components VALUES (?,?,?,?,?,?,?,?)",
                (user_id, product_key, c.name, c.months, _d(c.start), _d(c.end),
                 c.source.value, c.confidence),
            )
        self.conn.commit()

    def delete_products_not_in(self, user_id: str, keep: set[str]) -> None:
        """Remove products whose order was cancelled/returned (unless user-locked)."""
        rows = self.conn.execute(
            "SELECT product_key FROM products WHERE user_id=? AND user_locked=0", (user_id,)
        ).fetchall()
        for r in rows:
            if r["product_key"] not in keep:
                self.conn.execute("DELETE FROM products WHERE user_id=? AND product_key=?",
                                  (user_id, r["product_key"]))
                self.conn.execute("DELETE FROM warranty_components WHERE user_id=? AND product_key=?",
                                  (user_id, r["product_key"]))
        self.conn.commit()

    def confirm_product(self, user_id: str, product_key: str, updates: dict) -> None:
        allowed = {"name", "brand", "model_number", "purchase_date", "warranty_end", "return_deadline"}
        sets = {k: v for k, v in updates.items() if k in allowed}
        cols = ", ".join(f"{k}=?" for k in sets)
        sql = f"UPDATE products SET {cols + ', ' if cols else ''}needs_review=0, user_locked=1 " \
              "WHERE user_id=? AND product_key=?"
        self.conn.execute(sql, (*sets.values(), user_id, product_key))
        if "warranty_end" in sets:
            self.conn.execute(
                """UPDATE warranty_components SET end_date=?, source='user', confidence=1.0
                   WHERE user_id=? AND product_key=? AND name='standard'""",
                (sets["warranty_end"], user_id, product_key),
            )
        self.conn.commit()

    def list_products(self, user_id: str) -> list[dict]:
        rows = self.conn.execute(
            "SELECT * FROM products WHERE user_id=? ORDER BY warranty_end IS NULL, warranty_end",
            (user_id,),
        ).fetchall()
        out = []
        for r in rows:
            p = dict(r)
            p["review_reasons"] = json.loads(p["review_reasons"] or "[]")
            p["components"] = [dict(c) for c in self.conn.execute(
                "SELECT name, months, start_date, end_date, source, confidence "
                "FROM warranty_components WHERE user_id=? AND product_key=?",
                (user_id, p["product_key"]),
            )]
            out.append(p)
        return out

    # -- AI estimate cache --------------------------------------------------
    def get_estimate(self, key: str) -> Optional[str]:
        row = self.conn.execute(
            "SELECT estimate_json FROM warranty_estimates WHERE lookup_key=?", (key,)
        ).fetchone()
        return row["estimate_json"] if row else None

    def put_estimate(self, key: str, value_json: str) -> None:
        self.conn.execute("INSERT OR REPLACE INTO warranty_estimates VALUES (?,?)", (key, value_json))
        self.conn.commit()

    # -- reminders ----------------------------------------------------------
    def all_user_ids(self) -> list[str]:
        return [r["user_id"] for r in self.conn.execute("SELECT DISTINCT user_id FROM products")]

    def mark_sent(self, user_id: str, product_key: str, kind: str, days_before: int) -> bool:
        """Returns False if this reminder was already sent (idempotent)."""
        cur = self.conn.execute(
            "INSERT OR IGNORE INTO reminders_sent (user_id, product_key, kind, days_before) VALUES (?,?,?,?)",
            (user_id, product_key, kind, days_before),
        )
        self.conn.commit()
        return cur.rowcount == 1


def _d(v) -> Optional[str]:
    return v.isoformat() if v else None
