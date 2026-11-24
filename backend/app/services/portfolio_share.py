"""Immutable snapshots. Preserve the original encoding for exact legacy replay."""
import base64
import hashlib
import json
import re

from sqlalchemy.exc import IntegrityError

from app.core.db import SessionLocal
from app.models.portfolio_scenario import PortfolioScenario


def save_scenario(payload: str) -> str:
    try:
        raw = base64.urlsafe_b64decode(payload + "=" * (-len(payload) % 4))
        snapshot = json.loads(raw)
        valid = (
            isinstance(snapshot, dict)
            and set(snapshot) == {"version", "captured", "retrieved", "settings", "hidden", "resultCheck"}
            and snapshot["version"] in (1, 2)
            and isinstance(snapshot["captured"], str)
            and isinstance(snapshot["settings"], dict)
            and {"selected", "initial", "regimeKey", "liveInputs"} <= snapshot["settings"].keys()
            and isinstance(snapshot["hidden"], list)
            and isinstance(snapshot["resultCheck"], str)
            and re.fullmatch(r"[0-9a-f]{8}", snapshot["resultCheck"])
        )
    except (ValueError, TypeError, RecursionError):
        valid = False
    if not valid:
        raise ValueError("Invalid scenario snapshot.")

    share_id = base64.urlsafe_b64encode(hashlib.sha256(payload.encode("ascii")).digest()[:12]).decode("ascii")
    with SessionLocal() as db:
        db.add(PortfolioScenario(share_id=share_id, payload=payload))
        try:
            db.commit()
        except IntegrityError:
            db.rollback()
            existing = db.get(PortfolioScenario, share_id)
            if existing is None or existing.payload != payload:
                raise
    return share_id


def load_scenario(share_id: str) -> str | None:
    with SessionLocal() as db:
        row = db.get(PortfolioScenario, share_id)
        return row.payload if row else None
