"""Edit layers mode for transects / segments (annotation page).

Source-level checks in the style of test_user_reported_fixes.py — there is no
JS test runner, so these pin the wiring and the decisions that matter.
"""
from pathlib import Path

REPO = Path(__file__).resolve().parent.parent
WEB = REPO / "cat" / "web"


def _read(rel):
    return (WEB / rel).read_text(encoding="utf-8")


def test_edit_mode_assets_are_loaded_after_overlay_layers():
    html = _read("annotation.html")
    assert "css/annotation-layer-edit.css" in html
    overlays = html.index("js/annotation-overlay-layers.js")
    edit = html.index("js/annotation-layer-edit-mode.js")
    assert overlays < edit
    assert "catToggleLayerEditMode()" in html  # File menu entry


def test_edit_mode_pauses_drawing_tools_and_routes_input_itself():
    js = _read("js/annotation-layer-edit-mode.js")
    assert "window.catStopAllDrawing()" in js          # entering stops annotation tools
    assert "_catLayerEditWrapped" in js                # a tool taking over leaves the mode
    assert "addEventListener('mousedown', onMouseDownCapture, true)" in js
    assert "addEventListener('click', onClickCapture, true)" in js
    # Undo only while the mode is on, and never the annotation undo stack.
    assert "overlayEditUndo()" in js and "overlayEditRedo()" in js


def test_whole_transect_pairing_is_geometric_and_tight():
    js = _read("js/annotation-layer-edit-mode.js")
    assert "const PAIR_TOL_M = 0.5;" in js
    assert "function paired(transectLayerId, segmentLayerId)" in js


def test_segment_rows_show_their_own_id():
    js = _read("js/annotation-overlay-layers.js")
    assert "props.Seg_ID ?? props.Trans_ID ??" in js
    assert "props.Trans_ID ?? props.Seg_ID ??" not in js


def test_resize_joins_the_edit_session_instead_of_saving_directly():
    js = _read("js/annotation-overlay-layers.js")
    resize = js.split("async function _applyOverlayResize(")[1].split("\nfunction _segmentRectFrame(")[0]
    assert "}/width`" not in resize and "fetch(" not in resize
    assert "_overlayPushUndo([layer])" in resize
    assert "_setSegmentRectSize(layer, widthM, lengthM)" in resize


def test_vertex_editing_stays_on_after_each_drag():
    js = _read("js/annotation-overlay-layers.js")
    on_edit = js.split("layer.on('edit', () => {")[1].split("});")[0]
    assert "layer.editing.disable()" not in on_edit


def test_snapshots_and_saves_keep_full_coordinate_precision():
    js = _read("js/annotation-overlay-layers.js")
    # toGeoJSON() rounds to 6 decimals (~0.11 m) — enough to skew a 1 m box.
    assert "snapshots[featureId] = layer.toGeoJSON(false)" in js
    assert "l.toGeoJSON(false), { relock: true" in js


def test_undo_snapshots_copy_properties():
    js = _read("js/annotation-overlay-layers.js")
    clone = js.split("function _overlayCloneGeoJSON(layer) {")[1].split("\n}\n")[0]
    assert "properties: { ..." in clone


def test_edit_mode_css_uses_real_leaflet_pane_classes():
    css = _read("css/annotation-layer-edit.css")
    # Leaflet turns a pane named "shapefilePane" into .leaflet-shapefile-pane.
    assert "body.cat-layer-edit .leaflet-shapefile-pane path" in css
    assert "body.cat-layer-edit .leaflet-annotations-pane path" in css


def test_ctrl_z_never_falls_through_to_annotation_undo_in_edit_mode():
    js = _read("js/annotation-layer-edit-mode.js")
    undo_key = js.split("if (mod && (k === 'z' || k === 'Z')) {")[1].split("return;")[0]
    assert "if (!session()) return" not in undo_key
    assert "stop(e);" in undo_key


def test_edit_mode_keys_leave_open_dialogs_alone():
    js = _read("js/annotation-layer-edit-mode.js")
    assert "if (isTyping() || dialogOpen()) return;" in js


def test_reselecting_a_feature_reuses_its_session_entry():
    js = _read("js/annotation-overlay-layers.js")
    sel = js.split("async function toggleFeatureSelection(layer) {")[1].split("\nfunction clearFeatureSelection()")[0]
    assert "_overlayEditSession.items.find(it => it.layer === layer)" in sel
    assert "if (!existing) {" in sel
