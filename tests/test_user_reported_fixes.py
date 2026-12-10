"""Regression coverage for the Dec 2026 tester-reported fixes.

1. line_length_m follows a line's geometry on create/update (it was only
   computed by the browser when the line was first drawn).
2. Server CSV export dates use the app-wide 'YYYY-MM-DD HH:MM' format.
5/6. Segment boxes carry Length_m (Height), resize always sets it, and the
   generated segment layer is border-only by default.
7. Bulk update starts blank and always confirms (source checks).

Backend tests call route functions directly with the DB helpers
monkeypatched, same pattern as test_annotation_save_safety.py.
"""

import json
from datetime import datetime, timedelta, timezone
from pathlib import Path

import pytest

import cat.api.db_projects as dbp

REPO = Path(__file__).resolve().parent.parent
EDITOR = {"user_id": 7, "role": "annotator", "display_name": "Ed"}

# ~111 m of latitude per degree: this line is ~11.1 m long.
LINE = {"type": "LineString", "coordinates": [[-155.0, 19.0], [-155.0, 19.0001]]}
LINE_FEATURE = {"type": "Feature", "geometry": LINE, "properties": {}}
LONG_LINE = {"type": "LineString", "coordinates": [[-155.0, 19.0], [-155.0, 19.0002]]}


@pytest.fixture
def editor(monkeypatch):
    monkeypatch.setattr(dbp, "_ensure_oracle_mode", lambda: None)
    monkeypatch.setattr(dbp, "_require_project_role", lambda project_id, user, role: "editor")
    monkeypatch.setattr(dbp, "_log_activity", lambda *a, **k: None)


# ------------------------------------------------------------- line length

def test_refresh_line_length_replaces_a_stale_value():
    out = dbp._refresh_line_length(LINE_FEATURE, {"spcode": "X", "line_length_m": 99.0})
    assert out["line_length_m"] == pytest.approx(11.13, abs=0.05)
    assert out["spcode"] == "X"


def test_refresh_line_length_keeps_a_client_value_within_tolerance():
    props = {"line_length_m": 11.12}  # Leaflet's radius differs by ~0.1%
    assert dbp._refresh_line_length(LINE_FEATURE, props) is props


def test_refresh_line_length_fills_a_missing_value_and_handles_multiline():
    multi = {"type": "MultiLineString", "coordinates": [LINE["coordinates"], LINE["coordinates"]]}
    out = dbp._refresh_line_length(multi, {})
    assert out["line_length_m"] == pytest.approx(22.26, abs=0.1)


def test_refresh_line_length_ignores_polygons_and_missing_geometry():
    poly = {"type": "Polygon", "coordinates": [[[0, 0], [0, 1], [1, 1], [0, 0]]]}
    props = {"line_length_m": 5}
    assert dbp._refresh_line_length(poly, props) is props
    assert dbp._refresh_line_length(None, props) is props


def _live_row(**overrides):
    row = {
        "annotation_id": 42, "project_id": 3, "version": 5, "deleted_at": None,
        "properties_json": json.dumps({"spcode": "ACUR", "line_length_m": 11.13}),
        "feature_geojson": json.dumps(LINE_FEATURE),
    }
    row.update(overrides)
    return row


def _capture_update(monkeypatch):
    calls = []
    monkeypatch.setattr(dbp, "fetch_one", lambda sql, params=None: _live_row())
    monkeypatch.setattr(dbp, "execute_rowcount", lambda sql, params=None: calls.append((sql, params)) or 1)
    return calls


def test_update_with_edited_line_writes_the_new_length(editor, monkeypatch):
    calls = _capture_update(monkeypatch)
    feature = {"type": "Feature", "geometry": LONG_LINE, "properties": {}}
    # Client sent the edited geometry but the old (stale) length.
    dbp.update_annotation(
        3, 42,
        dbp.AnnotationUpdate(feature=feature, properties={"spcode": "ACUR", "line_length_m": 11.13}, version=5),
        current_user=EDITOR,
    )
    saved = json.loads(calls[0][1]["properties_json"])
    assert saved["line_length_m"] == pytest.approx(22.26, abs=0.1)


def test_geometry_only_update_refreshes_the_stored_length(editor, monkeypatch):
    calls = _capture_update(monkeypatch)
    feature = {"type": "Feature", "geometry": LONG_LINE, "properties": {}}
    dbp.update_annotation(3, 42, dbp.AnnotationUpdate(feature=feature, version=5), current_user=EDITOR)
    sql, params = calls[0]
    assert "properties_json = :properties_json" in sql
    saved = json.loads(params["properties_json"])
    assert saved["line_length_m"] == pytest.approx(22.26, abs=0.1)
    assert saved["spcode"] == "ACUR"


def test_batch_sync_update_writes_the_new_length(editor, monkeypatch):
    calls = _capture_update(monkeypatch)
    feature = {"type": "Feature", "geometry": LONG_LINE, "properties": {}}
    out = dbp.batch_sync_annotations(
        3,
        dbp.AnnotationBatchSync(items=[dbp.AnnotationSyncItem(
            annotation_id=42, feature=feature, properties={"spcode": "ACUR", "line_length_m": 1}, version=5)]),
        current_user=EDITOR,
    )
    assert out["results"][0]["status"] == 200
    saved = json.loads(calls[0][1]["properties_json"])
    assert saved["line_length_m"] == pytest.approx(22.26, abs=0.1)


def test_create_stores_the_computed_length(editor, monkeypatch):
    captured = {}
    monkeypatch.setattr(dbp, "_existing_by_client_uuid", lambda *a: None)
    monkeypatch.setattr(dbp, "fetch_one", lambda sql, params=None: _live_row())

    def returning(sql, params, id_column=None):
        captured.update(params)
        return 42

    monkeypatch.setattr(dbp, "execute_returning_id", returning)
    dbp.create_annotation(3, dbp.AnnotationCreate(feature=LINE_FEATURE, properties={"spcode": "X"}), current_user=EDITOR)
    assert json.loads(captured["properties_json"])["line_length_m"] == pytest.approx(11.13, abs=0.05)


# ------------------------------------------------------------------ dates

def test_export_timestamp_format_utc_and_viewer_zone():
    naive_utc = datetime(2026, 12, 5, 14, 30, 59)
    zone, _ = dbp._export_tz(None, None)
    assert dbp._format_export_ts(naive_utc, zone) == "2026-12-05 14:30"
    zone, _ = dbp._export_tz(None, -600)  # HST
    assert dbp._format_export_ts(naive_utc, zone) == "2026-12-05 04:30"
    assert dbp._format_export_ts("2026-12-05T14:30:00Z", timezone(timedelta(0))) == "2026-12-05 14:30"
    assert dbp._format_export_ts(None, zone) == ""


# ---------------------------------------------------- segment boxes (5, 6)

def _segment_row():
    # 1 m wide x 2.5 m long box, corners in _build_transect_geometry order.
    lat0, lon0 = 19.0, -155.0
    dlat = 2.5 / 111_000
    dlon = 1.0 / (111_000 * 0.9455)  # cos(19deg)
    ring = [
        [lon0 - dlon / 2, lat0], [lon0 - dlon / 2, lat0 + dlat],
        [lon0 + dlon / 2, lat0 + dlat], [lon0 + dlon / 2, lat0], [lon0 - dlon / 2, lat0],
    ]
    props = {"Seg_ID": "S1", "Trans_ID": "T1H", "Width_m": 1.0, "Area_m2": 2.5}
    return {
        "feature_geojson": json.dumps({"type": "Feature", "geometry": {"type": "Polygon", "coordinates": [ring]}, "properties": props}),
        "properties_json": json.dumps(props),
    }


def test_resize_sets_width_and_height(editor, monkeypatch):
    pytest.importorskip("pyproj")
    pytest.importorskip("shapely")
    writes = []
    monkeypatch.setattr(dbp, "fetch_one", lambda sql, params=None: _segment_row())
    monkeypatch.setattr(dbp, "execute", lambda sql, params=None: writes.append(params))

    out = dbp.resize_overlay_feature_width(
        3, 1, 9, dbp.OverlayFeatureResizeRequest(width_m=2.0, length_m=4.0), current_user=EDITOR)
    props = out["feature"]["properties"]
    assert props["Width_m"] == 2.0
    assert props["Length_m"] == 4.0
    assert props["Area_m2"] == 8.0
    assert writes


def test_resize_width_only_still_records_current_height(editor, monkeypatch):
    pytest.importorskip("pyproj")
    pytest.importorskip("shapely")
    monkeypatch.setattr(dbp, "fetch_one", lambda sql, params=None: _segment_row())
    monkeypatch.setattr(dbp, "execute", lambda sql, params=None: None)
    out = dbp.resize_overlay_feature_width(
        3, 1, 9, dbp.OverlayFeatureResizeRequest(width_m=1.5), current_user=EDITOR)
    assert out["feature"]["properties"]["Length_m"] == pytest.approx(2.5, abs=0.05)


def test_generated_segments_carry_length_and_layer_is_border_only():
    src = (REPO / "cat" / "api" / "db_projects.py").read_text(encoding="utf-8")
    assert '"Length_m": segment_length_m,\n                "Area_m2"' in src
    assert '"fillOpacity": 0, "borderOnly": True' in src
    assert '"fillOpacity": 0.25' not in src


def test_frontend_resize_popup_always_offers_height():
    js = (REPO / "cat" / "web" / "js" / "annotation-overlay-layers.js").read_text(encoding="utf-8")
    assert "Height (m):" in js
    assert "hasLength ?" not in js


# ------------------------------------------------------------ bulk update

def test_bulk_update_starts_blank_and_confirms():
    js = (REPO / "cat" / "web" / "js" / "v2-table.js").read_text(encoding="utf-8")
    assert "— Choose a field —" in js
    assert "Leave a value empty to clear" not in js
    apply_src = js.split("async function applyBulkUpdate()")[1].split("\n  }\n")[0]
    assert "catConfirm" in apply_src
    fill_src = js.split("async function applyBatchFill()")[1].split("\n  }\n")[0]
    assert "catConfirm" in fill_src
    assert 'value="all" checked' not in js


def test_confirm_dialog_key_listener_is_removed():
    js = (REPO / "cat" / "web" / "js" / "cat-ui-utils.js").read_text(encoding="utf-8")
    assert "removeEventListener('keydown', onKey, { capture: true })" in js


def test_column_chooser_is_a_viewport_popup_not_a_clipped_dropdown():
    js = (REPO / "cat" / "web" / "js" / "v2-table.js").read_text(encoding="utf-8")
    css = (REPO / "cat" / "web" / "css" / "annotation-v2.css").read_text(encoding="utf-8")
    picker = js.split("function injectColumnPicker()")[1].split("function initArrowKeyNav")[0]
    assert "max-height:400px" not in picker          # the old clipped dropdown
    assert "v2-colpicker-overlay" in picker
    assert "v2-colpicker-search" in picker
    assert ".v2-colpicker-overlay {\n  position: fixed;" in css


def test_float_panel_drag_sets_real_height_not_just_max_height():
    js = (REPO / "cat" / "web" / "js" / "v2-table.js").read_text(encoding="utf-8")
    css = (REPO / "cat" / "web" / "css" / "annotation-v2.css").read_text(encoding="utf-8")
    sizing = js.split("function injectTableSizeControls()")[1].split("function applyTableSize()")[0]
    assert "panel.style.maxHeight = newH" not in sizing   # the old max-height-only drag
    assert "window.innerHeight * 0.85" not in sizing
    assert "--float-panel-h" in sizing and "panel-user-sized" in sizing
    assert "height: var(--float-panel-h);" in css
    # Docked / pop-out layouts must stay untouched by the dragged height.
    assert "body:not(.layout-docked) .annotation-panel.panel-user-sized {" in css


def test_refresh_map_and_table_in_place():
    web = REPO / "cat" / "web"
    ops = (web / "js" / "annotation-runtime-operations.js").read_text(encoding="utf-8")
    html = (web / "annotation.html").read_text(encoding="utf-8")
    popout = (web / "js" / "annotation-runtime-popout.js").read_text(encoding="utf-8")
    overlays = (web / "js" / "annotation-overlay-layers.js").read_text(encoding="utf-8")
    refresh_all = ops.split("async function catRefreshAll()")[1].split("window.catRefreshAll = catRefreshAll")[0]
    # Never navigates; reuses the safe annotation refresh and stops if it was cancelled.
    assert "location.reload" not in refresh_all
    assert "await refreshAnnotations()" in refresh_all and "if (ok === false) return false;" in refresh_all
    assert "loadExistingOverlays(pid)" in refresh_all
    assert "catOverlayEditInProgress" in refresh_all and "window.catOverlayEditInProgress = function" in overlays
    assert 'id="refreshAllBtn"' in html and "catRefreshAll()" in html
    assert "type: 'refresh-request'" in popout and "msg.type === 'refresh-request'" in popout
    # Pop-out has no visible map: labels must not abort its table refresh.
    refresh = ops.split("async function refreshAnnotations(opts)")[1].split("async function catRefreshAll()")[0]
    assert "labelsVisible && !window._catPopoutMode" in refresh


def _web(path):
    return (REPO / "cat" / "web" / path).read_text(encoding="utf-8")


def test_timer_follows_editing_work_and_uses_active_time():
    core = _web("js/annotation-runtime-core.js")
    assert "function catNoteWorkActivity()" in core and "function catAddEditTime(anns)" in core
    # Per-annotation time is active timer seconds, not wall clock since the last save.
    get_time = core.split("function getAnnotationTime()")[1].split("function resetAnnotationTimer()")[0]
    assert "Date.now() - timerState.annotationStartTime" not in get_time
    assert "_attributionMark" in get_time
    anns = _web("js/annotation-runtime-annotations.js")
    # table cell (x2, change-checked), edit dialog, Save Geometry
    assert anns.count("_cellValueChanged(_oldValue, annotation[field]) && typeof window.catAddEditTime") == 2
    assert anns.count("window.catAddEditTime(") >= 4
    assert "window.catAddEditTime(layer.annotationData)" in _web("js/annotation-runtime-operations.js")
    assert _web("js/v2-table.js").count("window.catAddEditTime(targets)") == 2  # bulk update + batch fill
    assert _web("js/annotation-overlay-layers.js").count("window.catNoteWorkActivity()") >= 2
    popout = _web("js/annotation-runtime-popout.js")
    assert "type: 'user-activity'" in popout and "msg.type === 'work-activity'" in popout


def test_idle_pause_defaults_on_and_ignores_old_saved_default():
    js = _web("js/annotation-runtime-settings-app.js")
    assert "idlePause: true" in js
    assert "if (s.idlePauseV !== 2) s.idlePause = TIMER_DEFAULTS.idlePause;" in js
    assert "idlePauseV: 2," in js
    assert "'input', 'wheel'" in js


def test_cat_buddy_defaults_to_30_minutes():
    js = _web("js/annotation-runtime-cat-buddy.js")
    assert "read(KEY_MIN, '30')" in js and "read(KEY_MIN, '60')" not in js


def test_draw_measurement_tooltip_is_high_contrast_and_measure_tool_persists():
    css = _web("css/annotation-v2.css")
    assert ".leaflet-container .leaflet-draw-tooltip-subtext {\n  color: #fde047;" in css
    js = _web("js/annotation-runtime-measure.js")
    assert "addToolbarControl" in js and "catMeasureBtn" in js
    assert "permanent: true" in js and "function clearMeasurements()" in js
    assert "fetch(" not in js  # measurements are never saved
