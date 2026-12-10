"""Deployment-wide switches an admin can flip (table cat_app_settings).

Only the keys in DEFAULTS exist; each is stored as JSON text so a setting
can be a bool today and something richer later. A missing row means the
default.
"""

import json
import logging
from typing import Any, Dict, Optional

from .oracle import execute, fetch_all

logger = logging.getLogger(__name__)

DEFAULTS: Dict[str, Any] = {
    "cat_buddy_enabled": True,   # the pixel cat on the annotation page
    "cat_cafe_enabled": False,   # the shared Cat Cafe page (admins opt in)
}


def get_all() -> Dict[str, Any]:
    settings = dict(DEFAULTS)
    try:
        rows = fetch_all("SELECT setting_key, setting_value FROM cat_app_settings", {})
    except Exception as exc:  # table missing (bootstrap off / not yet migrated): defaults
        logger.warning("cat_app_settings unreadable, using defaults: %s", exc)
        return settings
    for row in rows:
        key = row.get("setting_key")
        if key not in DEFAULTS:
            continue
        try:
            settings[key] = json.loads(row.get("setting_value") or "null")
        except (TypeError, ValueError):
            pass
    return settings


def set_value(key: str, value: Any, user_id: Optional[int] = None) -> None:
    if key not in DEFAULTS:
        raise ValueError(f"Unknown setting: {key}")
    execute(
        """
        MERGE INTO cat_app_settings dst
        USING (SELECT :setting_key AS k FROM DUAL) src
        ON (dst.setting_key = src.k)
        WHEN MATCHED THEN UPDATE SET setting_value = :setting_value,
            updated_at = CURRENT_TIMESTAMP, updated_by_user_id = :user_id
        WHEN NOT MATCHED THEN INSERT (setting_key, setting_value, updated_by_user_id)
            VALUES (:setting_key, :setting_value, :user_id)
        """,
        {"setting_key": key, "setting_value": json.dumps(value), "user_id": user_id},
    )
