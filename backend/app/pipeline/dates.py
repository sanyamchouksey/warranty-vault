from __future__ import annotations

import calendar
from datetime import date
from typing import Optional


def parse_iso(value: Optional[str]) -> Optional[date]:
    if not value:
        return None
    try:
        return date.fromisoformat(value[:10])
    except ValueError:
        return None


def add_months(d: date, months: int) -> date:
    """Calendar-aware: 31 Jan + 1 month -> 28/29 Feb."""
    total = d.month - 1 + months
    year, month = d.year + total // 12, total % 12 + 1
    day = min(d.day, calendar.monthrange(year, month)[1])
    return date(year, month, day)


def warranty_end(start: date, months: int) -> date:
    """Last day covered. A 12-month warranty from 2026-03-15 covers through 2027-03-14."""
    from datetime import timedelta
    return add_months(start, months) - timedelta(days=1)
