"""Subscription and order rules for the experimental Python port.

The Node.js application remains the only running implementation. These pure
functions do not create VPN access, charge money, or modify a database.
"""
from datetime import datetime, timedelta, timezone

ORDER_TRANSITIONS = {
    "pending": frozenset({"cancelled", "paid"}),
    "cancelled": frozenset(),
    "paid": frozenset({"provisioning", "provisioning_failed"}),
    "provisioning": frozenset({"provisioned", "provisioning_failed"}),
    "provisioned": frozenset({"refunded"}),
    "provisioning_failed": frozenset({"provisioning"}),
    "refunded": frozenset(),
}


def _utc(value: datetime) -> datetime:
    if value.tzinfo is None or value.utcoffset() is None:
        raise ValueError("datetime must be timezone-aware")
    return value.astimezone(timezone.utc)


def add_exact_days(start: datetime, days: int) -> datetime:
    if type(days) is not int or days <= 0:
        raise ValueError("duration must be a positive whole number of days")
    return _utc(start) + timedelta(days=days)


def renewal_window(current_expiry: datetime | None, now: datetime, days: int) -> tuple[datetime, datetime]:
    now = _utc(now)
    current = _utc(current_expiry) if current_expiry is not None else now
    start = max(now, current)
    return start, add_exact_days(start, days)


def is_entitlement_expired(expires_at: datetime, now: datetime) -> bool:
    return _utc(expires_at) <= _utc(now)


def should_revoke_entitlement(status: str, expires_at: datetime, now: datetime) -> bool:
    return status == "expired" and is_entitlement_expired(expires_at, now)


def can_transition_order(current: str, target: str) -> bool:
    return target in ORDER_TRANSITIONS.get(current, frozenset())


def transition_order(current: str, target: str) -> str:
    if not can_transition_order(current, target):
        raise ValueError(f"invalid order transition: {current} -> {target}")
    return target
