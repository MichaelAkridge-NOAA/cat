"""Export report builder (cat/api/export_columns.py): standard column names
and order, derived columns, enrichment, and row filters."""

import csv
import io

from cat.api import export_columns as ec

STANDARD = [
    "SITEVISITID", "COLONY_ID", "ANALYST", "OBS_YEAR", "MISSION_ID", "SITE", "TRANSECT", "SEGMENT",
    "SEGLENGTH", "SEGWIDTH", "SEGAREA", "NO_COLONY", "SPCODE", "GENUS_CODE", "JUVENILE", "JUV_SUBSTRATE",
    "REMNANT", "MORPH_CODE", "EX_BOUND", "OLD_DEAD", "RD1", "RDEXTENT1", "RD2", "RDEXTENT2", "RD3",
    "RDEXTENT3", "CONDITION_1", "EXTENT_1", "SEVERITY_1", "CONDITION_2", "EXTENT_2", "SEVERITY_2",
    "CONDITION_3", "EXTENT_3", "SEVERITY_3", "COLONYLENGTH",
]

ANN = {
    "annotation_id": 42, "project_id": 7, "created_by": "abc", "geometry": {"type": "Polygon"},
    "properties": {
        "analyst": "ABC", "obs_year": 2026, "mission_id": "SE2602", "site": "ros-5365", "transect": "A",
        "segment": 5, "seglength": 2.5, "segwidth": 1, "no_colony": 0, "spcode": "pmea", "juvenile": 0,
        "juv_substrate": None, "remnant": 0, "morph_code": "BR", "ex_bound": 0, "old_dead": 10,
        "rdcause1": "GAST", "rd_1": 5, "con_1": "BLE", "extent_1": 20, "sev_1": 2, "rdcause2": "-",
        "line_length_m": 0.31,
    },
}
CTX = {
    "species": {"PMEA": {"taxon_name": "Pocillopora meandrina", "gencode": "POSP"}},
    "site_visits": {("ROS-5365", "SE2602"): "SV-1"},
}


def test_standard_columns_are_the_team_list_in_order():
    assert [c.name for c in ec.STANDARD_COLUMNS] == STANDARD
    assert [c.name for c in ec.resolve_columns(["STANDARD"])] == STANDARD


def test_resolve_keeps_catalog_order_and_ignores_unknown():
    cols = ec.resolve_columns(["SPCODE", "nope", "colony_id", "PROJECT_NAME"])
    assert [c.name for c in cols] == ["COLONY_ID", "SPCODE", "PROJECT_NAME"]


def test_build_row_maps_and_derives():
    row = ec.build_row(ANN, {"name": "P7"}, CTX, ec.resolve_columns(["STANDARD", "PROJECT_NAME", "TAXON_NAME"]))
    assert row["COLONY_ID"] == 42
    assert row["SITEVISITID"] == "SV-1"
    assert row["SEGAREA"] == 2.5
    assert row["GENUS_CODE"] == "POSP"
    assert row["TAXON_NAME"] == "Pocillopora meandrina"
    assert (row["RD1"], row["RDEXTENT1"]) == ("GAST", 5)
    assert row["RD2"] is None  # placeholder exports blank
    assert (row["CONDITION_1"], row["EXTENT_1"], row["SEVERITY_1"]) == ("BLE", 20, 2)
    assert row["COLONYLENGTH"] == 0.31
    assert row["OLD_DEAD"] == 10 and row["JUVENILE"] == 0
    assert row["PROJECT_NAME"] == "P7"


def test_missing_enrichment_is_blank_not_an_error():
    ann = {**ANN, "properties": {**ANN["properties"], "segwidth": None, "mission_id": "OTHER"}}
    row = ec.build_row(ann, {}, {}, ec.resolve_columns(["STANDARD"]))
    assert row["SEGAREA"] is None and row["SITEVISITID"] is None and row["GENUS_CODE"] is None


def test_site_visit_falls_back_to_single_visit_per_site():
    ctx = {"site_visits": {("ROS-5365", None): "SV-9"}}
    ann = {**ANN, "properties": {**ANN["properties"], "mission_id": None}}
    assert ec.build_row(ann, {}, ctx, ec.resolve_columns(["SITEVISITID"]))["SITEVISITID"] == "SV-9"


def _a(i, **p):
    return {"annotation_id": i, "project_id": 1, "properties": p}


def test_row_filters():
    anns = [
        _a(1, site="ROS-1", analyst="abc", transect="A", juvenile=0, remnant=0),
        _a(2, site="ROS-1", analyst="DEF", transect="B", juvenile=-1, remnant=0),
        _a(3, site="TUT-2", analyst="ABC", transect="A", juvenile=0, remnant=-1),
        _a(4, analyst="ABC", transect="A", no_colony=-1),
    ]
    ids = lambda rows: [r["annotation_id"] for r in rows]
    assert ids(ec.filter_rows(anns)) == [1, 2, 3, 4]
    assert ids(ec.filter_rows(anns, sites=["ros-1"])) == [1, 2]
    assert ids(ec.filter_rows(anns, sites=["TUT-9"], project_sites={1: "TUT-9"})) == [4]
    assert ids(ec.filter_rows(anns, analysts=["ABC"])) == [1, 3, 4]
    assert ids(ec.filter_rows(anns, transects=["B"])) == [2]
    assert ids(ec.filter_rows(anns, colony_type="juvenile")) == [2]
    assert ids(ec.filter_rows(anns, colony_type="remnant")) == [3]
    assert ids(ec.filter_rows(anns, colony_type="adult")) == [1]
    assert ids(ec.filter_rows(anns, colony_type="no_colony")) == [4]
    assert ec.distinct_values(anns, {1: "X-1"}) == {
        "sites": ["ROS-1", "TUT-2", "X-1"], "analysts": ["ABC", "DEF"], "transects": ["A", "B"]}


def test_csv_report_endpoint_writes_chosen_columns(monkeypatch):
    import cat.api.db_projects as dbp

    monkeypatch.setattr(dbp, "_ensure_oracle_mode", lambda: None)
    monkeypatch.setattr(dbp, "_resolve_export_project_ids", lambda *a, **k: [7])
    monkeypatch.setattr(dbp, "_fetch_export_annotations",
                        lambda ids: ({7: {"name": "P7", "site": "ROS-5365"}}, [ANN]))
    monkeypatch.setattr(dbp, "_export_report_context", lambda zone=None: CTX)

    resp = dbp.export_projects_csv(columns="SPCODE,COLONY_ID,GENUS_CODE", analysts="abc",
                                   current_user={"user_id": 1, "role": "admin"})
    rows = list(csv.reader(io.StringIO(resp.body.decode())))
    assert rows == [["COLONY_ID", "SPCODE", "GENUS_CODE"], ["42", "pmea", "POSP"]]

    resp = dbp.export_projects_csv(columns="SPCODE", analysts="nobody", current_user={"user_id": 1, "role": "admin"})
    assert list(csv.reader(io.StringIO(resp.body.decode()))) == [["SPCODE"]]


def test_gis_layers_use_report_columns():
    import cat.api.db_projects as dbp

    ann = {**ANN, "geometry": {"type": "Point", "coordinates": [0, 0]}}
    layers, skipped = dbp._build_gis_layers({7: {}}, [ann], {}, ec.resolve_columns(["COLONY_ID", "SPCODE"]), CTX)
    assert skipped == 0
    assert [c for c in layers["cat_points"].columns if c != "geometry"] == ["COLONY_ID", "SPCODE"]
