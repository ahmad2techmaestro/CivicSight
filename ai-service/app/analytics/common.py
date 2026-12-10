from __future__ import annotations
from datetime import datetime, timezone

DAY = 86400.0

def parse_t(s: str) -> float:
    """ISO-8601 -> epoch seconds (UTC)."""
    d = datetime.fromisoformat(s.replace("Z", "+00:00"))
    if d.tzinfo is None:
        d = d.replace(tzinfo=timezone.utc)
    return d.timestamp()

def iso(ts: float) -> str:
    return datetime.fromtimestamp(ts, tz=timezone.utc).isoformat().replace("+00:00", "Z")

def clip01(x: float, lo=0.0, hi=100.0) -> float:
    return float(min(hi, max(lo, x)))

def insufficient(reason: str, **extra):
    return {"status": "insufficient_data", "reason": reason, **extra}
