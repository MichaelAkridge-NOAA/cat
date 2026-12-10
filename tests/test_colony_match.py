"""Compare side-by-side: pairing the same colony across two projects.

Geometry is built in metres around a real site latitude (American Samoa,
~14 S) and converted to lon/lat, like CAT's stored GeoJSON."""

import math

from cat.api import colony_match as cm

LAT0, LON0 = -14.5377, -168.172
M_LAT = 1 / 111_320.0
M_LON = 1 / (111_320.0 * math.cos(math.radians(LAT0)))


def ll(x, y):
    """Metres east/north of the site origin -> [lon, lat]."""
    return [LON0 + x * M_LON, LAT0 + y * M_LAT]


def square(x, y, size=0.3):
    pts = [ll(x, y), ll(x + size, y), ll(x + size, y + size), ll(x, y + size), ll(x, y)]
    return {"type": "Polygon", "coordinates": [pts]}


def diameter(cx, cy, length, angle_deg):
    """A colony diameter line through (cx, cy) at an angle, in metres."""
    dx = math.cos(math.radians(angle_deg)) * length / 2
    dy = math.sin(math.radians(angle_deg)) * length / 2
    return {"type": "LineString", "coordinates": [ll(cx - dx, cy - dy), ll(cx + dx, cy + dy)]}


def pairs_of(out):
    return {(p["a"], p["b"]) for p in out["pairs"]}


def test_diameter_lines_pair_regardless_of_angle_or_drawing_order():
    # Analyst A measures left-to-right; analyst B measures the same colonies
    # in another order, at other angles, slightly different lengths.
    a = [(1, diameter(0, 0, 0.30, 0)), (2, diameter(1, 0, 0.12, 0)), (3, diameter(2, 0.5, 0.50, 0))]
    b = [(13, diameter(2.02, 0.49, 0.46, 75)), (11, diameter(0.01, 0, 0.28, 90)), (12, diameter(1, 0.01, 0.10, 135))]
    out = cm.match_colonies(a, b, 0.3)
    assert pairs_of(out) == {(1, 11), (2, 12), (3, 13)}
    assert all(p["method"] == "diameter" for p in out["pairs"])
    assert out["only_a"] == [] and out["only_b"] == []


def test_line_pairs_with_polygon_of_the_same_colony():
    out = cm.match_colonies([(1, diameter(0.15, 0.15, 0.32, 30))], [(2, square(0, 0, 0.3))], 0.3)
    assert pairs_of(out) == {(1, 2)} and out["pairs"][0]["method"] == "diameter"


def test_neighbouring_small_colonies_do_not_cross_pair():
    # Two juveniles 15 cm apart: each must pair with its own counterpart.
    a = [(1, diameter(0, 0, 0.04, 0)), (2, diameter(0.15, 0, 0.05, 0))]
    b = [(11, diameter(0.151, 0.002, 0.05, 90)), (12, diameter(0.002, 0.001, 0.04, 45))]
    out = cm.match_colonies(a, b, 0.3)
    assert pairs_of(out) == {(1, 12), (2, 11)}
    assert not any(p["ambiguous"] for p in out["pairs"])


def test_a_colony_missed_by_one_analyst_is_unpaired():
    a = [(1, diameter(0, 0, 0.3, 0)), (2, diameter(3, 3, 0.2, 0))]
    b = [(11, diameter(0, 0, 0.3, 60)), (12, diameter(6, 0, 0.2, 0))]
    out = cm.match_colonies(a, b, 0.3)
    assert pairs_of(out) == {(1, 11)} and out["only_a"] == [2] and out["only_b"] == [12]


def test_overlapping_polygons_pair_best_first_and_once():
    a = [(1, square(0, 0, 1)), (2, square(10, 10, 1)), (3, square(50, 50, 1))]
    b = [(11, square(0.1, 0, 1)), (12, square(0.5, 0, 1)), (13, square(10, 10.2, 1)), (14, square(90, 90, 1))]
    out = cm.match_colonies(a, b, 0.3)
    assert pairs_of(out) == {(1, 11), (2, 13)}       # 1 takes 11 (IoU .82), not 12 (.33)
    assert out["only_a"] == [3] and out["only_b"] == [12, 14]
    assert all(p["method"] == "overlap" for p in out["pairs"])


def test_threshold_rejects_small_overlaps_and_close_calls_are_flagged():
    out = cm.match_colonies([(1, square(0, 0, 1))], [(2, square(0.8, 0, 1))], 0.3)  # IoU ~0.11
    assert out["pairs"] == [] and out["only_a"] == [1] and out["only_b"] == [2]
    # One A outline sits between two near-identical B outlines.
    out = cm.match_colonies([(1, square(0, 0, 1))], [(2, square(0.1, 0, 1)), (3, square(-0.1, 0, 1))], 0.3)
    assert len(out["pairs"]) == 1 and out["pairs"][0]["ambiguous"] is True


def test_bad_geometry_and_derived_rows_are_ignored():
    rows = cm.colony_rows([
        {"annotation_id": 1, "geometry": square(0, 0), "properties": {}},
        {"annotation_id": 2, "geometry": square(0, 0), "properties": {"derived_from": 1}},
    ])
    assert [r[0] for r in rows] == [1]
    out = cm.match_colonies([(1, None), (2, {"type": "Polygon", "coordinates": []})], [(3, square(0, 0))])
    assert out["pairs"] == [] and out["only_a"] == [1, 2]
    assert cm.clamp_iou("x") == 0.3 and cm.clamp_iou(2) == 0.95


def test_endpoint_splits_projects(monkeypatch):
    import cat.api.db_projects as dbp

    anns = [{"annotation_id": 1, "project_id": 5, "geometry": diameter(0, 0, 0.3, 0), "properties": {}},
            {"annotation_id": 2, "project_id": 6, "geometry": diameter(0, 0, 0.3, 90), "properties": {}}]
    monkeypatch.setattr(dbp, "_ensure_oracle_mode", lambda: None)
    monkeypatch.setattr(dbp, "_fetch_export_annotations", lambda ids: ({}, anns))
    out = dbp.compare_match_colonies(5, 6, 0.5, _current_user={"user_id": 1})
    assert pairs_of(out) == {(1, 2)} and out["min_iou"] == 0.5
