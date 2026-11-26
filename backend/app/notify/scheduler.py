"""Step 9 - daily reminder job (run once a day, e.g. 09:00 IST via cron / Cloud Scheduler).

    warranty:<component>  -> 30 and 7 days before end   (settings.warranty_reminder_offsets)
    return                -> 2 days before and on the day (settings.return_reminder_offsets)

Catch-up rule: if the job missed a day, a reminder still fires as long as the deadline
hasn't passed. `reminders_sent` makes every reminder fire exactly once.
"""
from __future__ import annotations

import logging
from dataclasses import dataclass
from datetime import date
from typing import Iterable, Optional

from app.config import settings
from app.db.store import Store

log = logging.getLogger(__name__)


@dataclass(frozen=True)
class Reminder:
    product_key: str
    product_name: str
    kind: str  # "warranty:standard", "warranty:compressor", "return"
    deadline: date
    days_before: int

    def message(self) -> str:
        left = (self.deadline - date.today()).days
        if self.kind == "return":
            when = "today" if left <= 0 else f"in {left} day{'s' if left != 1 else ''}"
            return f"Return window for {self.product_name} closes {when} ({self.deadline:%d %b})."
        part = self.kind.split(":", 1)[1]
        label = "warranty" if part == "standard" else f"{part} warranty"
        return (f"{self.product_name}: {label} ends on {self.deadline:%d %b %Y} ({left} days). "
                "Book any repairs now, or consider an extended warranty.")


def due_reminders(products: Iterable[dict], today: date) -> list[Reminder]:
    """Pure function: what *should* have fired by today and isn't past its deadline."""
    out: list[Reminder] = []
    for p in products:
        for c in p.get("components", []):
            end = date.fromisoformat(c["end_date"])
            out += _due(p, f"warranty:{c['name']}", end, settings.warranty_reminder_offsets, today)
        if p.get("return_deadline"):
            out += _due(p, "return", date.fromisoformat(p["return_deadline"]),
                        settings.return_reminder_offsets, today)
    return out


def _due(p: dict, kind: str, deadline: date, offsets: tuple[int, ...], today: date) -> list[Reminder]:
    if today > deadline:
        return []
    # Only the closest offset that is already due (avoid sending 30d and 7d together on catch-up).
    due = [o for o in offsets if (deadline - today).days <= o]
    if not due:
        return []
    return [Reminder(p["product_key"], p["name"], kind, deadline, min(due))]


def send(user_id: str, reminder: Reminder) -> None:
    # TODO: FCM / APNs push using users.push_token, with email as fallback.
    log.info("NOTIFY %s: %s", user_id, reminder.message())


def run_daily(store: Store, today: Optional[date] = None) -> int:
    today = today or date.today()
    sent = 0
    for user_id in store.all_user_ids():
        for r in due_reminders(store.list_products(user_id), today):
            if store.mark_sent(user_id, r.product_key, r.kind, r.days_before):
                send(user_id, r)
                sent += 1
    return sent
