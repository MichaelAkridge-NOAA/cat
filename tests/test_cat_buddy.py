"""Cat buddy v2: server-side progress route + source checks for the sprite cat.

Backend tests call the route functions directly with the DB helpers
monkeypatched, same pattern as test_user_reported_fixes.py.
"""

from pathlib import Path

import pytest
from fastapi import HTTPException
from pydantic import ValidationError

import cat.api.auth as auth_api

REPO = Path(__file__).resolve().parent.parent
USER = {"user_id": 7, "role": "annotator", "username": "ed"}


def _web(path):
    return (REPO / "cat" / "web" / path).read_text(encoding="utf-8")


@pytest.fixture
def prefs_store(monkeypatch):
    store = {7: {"overlay_style": {"color": "#f00"}, "v2_defaults": {"x": 1}}}
    writes = []

    def get_preferences(uid):
        return dict(store.get(uid, {}))

    def update_preferences(uid, prefs):
        writes.append(prefs)
        store[uid] = prefs
        return prefs

    monkeypatch.setattr(auth_api.auth_db, "get_preferences", get_preferences)
    monkeypatch.setattr(auth_api.auth_db, "update_preferences", update_preferences)
    return store, writes


def test_get_returns_empty_state_when_absent(prefs_store):
    assert auth_api.get_cat_buddy(current_user=USER) == {"success": True, "state": {}}


def test_put_merges_and_keeps_other_preferences(prefs_store):
    store, writes = prefs_store
    payload = auth_api.CatBuddyState(xp=120, level=2, unlocked=["bow"], equipped=["bow"],
                                     today={"date": "2026-12-09", "annotations": 4})
    res = auth_api.put_cat_buddy(payload, current_user=USER)
    assert res["success"] and res["state"]["xp"] == 120
    saved = store[7]
    assert saved["overlay_style"] == {"color": "#f00"} and saved["v2_defaults"] == {"x": 1}
    assert saved["cat_buddy"]["equipped"] == ["bow"]
    assert auth_api.get_cat_buddy(current_user=USER)["state"]["level"] == 2
    assert len(writes) == 1


def test_get_ignores_a_non_dict_value(prefs_store):
    store, _ = prefs_store
    store[7]["cat_buddy"] = "garbage"
    assert auth_api.get_cat_buddy(current_user=USER)["state"] == {}


@pytest.mark.parametrize("bad", [
    {"xp": -1},
    {"level": 0},
    {"unlocked": ["x"] * 51},
])
def test_put_validation_rejects_bad_values(bad):
    with pytest.raises(ValidationError):
        auth_api.CatBuddyState(**bad)


def test_put_rejects_long_names_and_oversize_state(prefs_store):
    with pytest.raises(HTTPException):
        auth_api.put_cat_buddy(auth_api.CatBuddyState(unlocked=["x" * 41]), current_user=USER)
    with pytest.raises(HTTPException):
        auth_api.put_cat_buddy(auth_api.CatBuddyState(today={"blob": "y" * 5000}), current_user=USER)


def test_put_cleans_the_name_and_keeps_seen(prefs_store):
    store, _ = prefs_store
    payload = auth_api.CatBuddyState(name="  Sir\x07 Mochi  ", seen=["santa-2026"])
    auth_api.put_cat_buddy(payload, current_user=USER)
    assert store[7]["cat_buddy"]["name"] == "Sir Mochi"
    assert store[7]["cat_buddy"]["seen"] == ["santa-2026"]
    auth_api.put_cat_buddy(auth_api.CatBuddyState(name="   "), current_user=USER)
    assert store[7]["cat_buddy"]["name"] is None
    with pytest.raises(ValidationError):
        auth_api.CatBuddyState(name="x" * 41)


# ── Admin switches + café ──────────────────────────────────────────────────

ADMIN = {"user_id": 1, "role": "admin", "username": "boss"}


@pytest.fixture
def settings_store(monkeypatch):
    import cat.db.app_settings as app_settings_db
    rows = {}
    monkeypatch.setattr(app_settings_db, "fetch_all",
                        lambda sql, params: [{"setting_key": k, "setting_value": v} for k, v in rows.items()])

    def execute(sql, params):
        rows[params["setting_key"]] = params["setting_value"]
    monkeypatch.setattr(app_settings_db, "execute", execute)
    return rows


def test_app_settings_defaults_and_admin_update(settings_store):
    assert auth_api.get_app_settings(_current_user=USER)["settings"] == {
        "cat_buddy_enabled": True, "cat_cafe_enabled": False}
    res = auth_api.put_app_settings(auth_api.AppSettingsUpdate(cat_cafe_enabled=True), admin=ADMIN)
    # Only the switch that was sent changes; the cat buddy stays on.
    assert res["settings"] == {"cat_buddy_enabled": True, "cat_cafe_enabled": True}
    auth_api.put_app_settings(auth_api.AppSettingsUpdate(cat_buddy_enabled=False), admin=ADMIN)
    assert auth_api.get_app_settings(_current_user=USER)["settings"] == {
        "cat_buddy_enabled": False, "cat_cafe_enabled": True}


def test_settings_fall_back_to_defaults_if_table_missing(monkeypatch):
    import cat.db.app_settings as app_settings_db

    def boom(sql, params):
        raise RuntimeError("ORA-00942: table or view does not exist")
    monkeypatch.setattr(app_settings_db, "fetch_all", boom)
    assert app_settings_db.get_all() == {"cat_buddy_enabled": True, "cat_cafe_enabled": False}


def test_preferences_page_cannot_roll_the_cat_back(prefs_store, monkeypatch):
    store, _ = prefs_store
    store[7]["cat_buddy"] = {"xp": 500, "level": 5, "adopted": "2026-12-01"}
    # The page sends back the stale blob it loaded an hour ago.
    stale = {"overlay_style": {"color": "#0f0"}, "cat_buddy": {"xp": 10, "level": 1}}
    import types
    monkeypatch.setattr(auth_api.auth_db, "update_profile", lambda *a, **k: None)
    auth_api.put_preferences(types.SimpleNamespace(preferences=stale, display_name=None, first_name=None,
                                                   last_name=None, initials=None), current_user=USER)
    assert store[7]["cat_buddy"]["xp"] == 500
    assert store[7]["overlay_style"] == {"color": "#0f0"}
    # And a page that never knew about the cat doesn't delete it either.
    auth_api.put_preferences(types.SimpleNamespace(preferences={"default_species": "ACAC"}, display_name=None,
                                                   first_name=None, last_name=None, initials=None), current_user=USER)
    assert store[7]["cat_buddy"]["xp"] == 500


def test_unknown_setting_is_refused(settings_store):
    import cat.db.app_settings as app_settings_db
    with pytest.raises(ValueError):
        app_settings_db.set_value("drop_tables", True)


def _cafe_users(monkeypatch):
    import json as _json
    users = [
        {"user_id": 7, "username": "ed", "display_name": "Ed", "is_active": 1,
         "preferences_json": _json.dumps({"cat_buddy": {"adopted": "2026-12-02", "level": 3, "name": "Mochi",
                                                        "xp": 999, "today": {"annotations": 50}, "equipped": ["bow"]}})},
        {"user_id": 8, "username": "al", "display_name": None, "is_active": 1,
         "preferences_json": _json.dumps({"cat_buddy": {"adopted": "2026-12-01", "level": 1}})},
        {"user_id": 9, "username": "nobox", "display_name": "N", "is_active": 1,
         "preferences_json": _json.dumps({"cat_buddy": {"xp": 5}})},
        {"user_id": 10, "username": "gone", "display_name": "G", "is_active": 0,
         "preferences_json": _json.dumps({"cat_buddy": {"adopted": "2026-11-01"}})},
        {"user_id": 11, "username": "broken", "display_name": "B", "is_active": 1, "preferences_json": "{not json"},
    ]
    monkeypatch.setattr(auth_api.auth_db, "list_users", lambda limit=200, offset=0: users)


def test_cafe_is_closed_by_default(settings_store, monkeypatch):
    _cafe_users(monkeypatch)
    with pytest.raises(HTTPException) as exc:
        auth_api.get_cat_cafe(current_user=USER)
    assert exc.value.status_code == 403


def test_cafe_lists_adopted_active_cats_without_stats(settings_store, monkeypatch):
    _cafe_users(monkeypatch)
    auth_api.put_app_settings(auth_api.AppSettingsUpdate(cat_cafe_enabled=True), admin=ADMIN)
    cats = auth_api.get_cat_cafe(current_user=USER)["cats"]
    assert [c["username"] for c in cats] == ["al", "ed"]  # by adoption date, not level
    ed = cats[1]
    assert ed == {"username": "ed", "owner": "Ed", "is_me": True, "name": "Mochi", "level": 3,
                  "equipped": ["bow"], "adopted": "2026-12-02"}
    assert cats[0]["owner"] == "al" and cats[0]["is_me"] is False


def test_cafe_and_admin_pages_are_wired():
    import cat.server as server_mod
    src = Path(server_mod.__file__).read_text(encoding="utf-8")
    assert '@app.get("/cafe"' in src and "cat_cafe.html" in src
    cafe = _web("cat_cafe.html")
    assert "/api/auth/cat-cafe" in cafe and "esc(name)" in cafe and "esc(c.owner)" in cafe
    admin = _web("user_admin.html")
    assert "/api/auth/admin/app-settings" in admin and 'id="setCatCafe"' in admin
    schema = (REPO / "cat" / "db" / "schema.py").read_text(encoding="utf-8")
    assert "CREATE TABLE cat_app_settings" in schema and "'0020'" in schema


def test_buddy_rewards_quality_not_speed():
    buddy = _web("js/annotation-runtime-cat-buddy.js")
    assert "const XP = { finished: 1, tidy: 2" in buddy
    saved = buddy.split("window.addEventListener('cat:annotation-saved'")[1].split("// ── Main loop")[0]
    assert "if (finished) addXp(XP.finished)" in saved
    assert "addXp(1 + 5)" not in buddy  # streaks earn no XP
    assert "esc(catName())" in buddy  # user-chosen names are escaped
    sprites = _web("js/cat-buddy-sprites.js")
    for hat in ("santa", "witch", "partyhat", "hearts", "shamrock"):
        assert f"    {hat}:" in sprites


def test_admin_switch_can_hide_every_view_menu_cat_control():
    import re
    html = _web("annotation.html")
    # A second class="" on one tag is ignored by browsers, silently un-hiding it.
    assert not re.search(r'<[^>]*\sclass="[^"]*"[^>]*\sclass="', html)
    assert 'cat-buddy-menu-extra" id="catBuddyCustomRow"' in html
    assert html.count("cat-buddy-menu\"") + html.count("cat-buddy-menu ") >= 4


def test_cat_buddy_scripts_load_in_order():
    html = _web("annotation.html")
    sprites = html.index("js/cat-buddy-sprites.js")
    engine = html.index("js/cat-buddy-engine.js")
    buddy = html.index("js/annotation-runtime-cat-buddy.js")
    assert sprites < engine < buddy


def test_saves_notify_the_cat():
    core = _web("js/annotation-runtime-core.js")
    inc = core.split("function incrementAnnotationCount()")[1].split("function ")[0]
    assert "cat:annotation-saved" in inc


def test_cat_buddy_source_contract():
    sprites = _web("js/cat-buddy-sprites.js")
    assert "function genomeFromSeed(" in sprites
    buddy = _web("js/annotation-runtime-cat-buddy.js")
    assert "if (window._catPopoutMode) return;" in buddy
    assert "/api/auth/cat-buddy" in buddy and "keepalive" in buddy
    for hook in ("catBuddyToggle", "catBuddySetMinutes", "catBuddyState", "catBuddyDemo", "catBuddyDemoSeed"):
        assert f"window.{hook} = function" in buddy
    engine = _web("js/cat-buddy-engine.js")
    assert "prefers-reduced-motion" in engine and "imageSmoothingEnabled = false" in engine
