"""Attribute QC rules (cat/api/qc_rules.py): each rule fires on the bad
combination, not on a clean colony, and follows SQL/NA semantics."""

import json

import pytest

from cat.api import qc_rules as q

CTX = q.make_context(["PMEA", "MCAP"])

# A clean adult colony: passes every rule.
CLEAN = {
    "analyst": "ABC", "obs_year": 2026, "mission_id": "SE2602", "site": "ROS-5365",
    "transect": "A", "segment": 0, "seglength": 2.5, "segwidth": 1,
    "no_colony": 0, "juvenile": 0, "remnant": 0, "spcode": "PMEA", "morph_code": "BR",
    "old_dead": 10, "rdcause1": "GAST", "rd_1": 5, "con_1": "BLE", "extent_1": 20, "sev_1": 2,
    "line_length_m": 0.3,
}


def fails(**overrides):
    return q.evaluate({**CLEAN, **overrides}, CTX, q.ALL)


def test_clean_colony_passes_every_default_rule():
    assert q.evaluate(CLEAN, CTX) == []


def test_literal_juvenile_not_na_rule_is_opt_in():
    # juvenile is 0/-1 in CAT, so read literally it matches any adult with old dead.
    assert "juv_set_old_dead" not in q.DEFAULT_RULE_IDS
    assert q.evaluate(CLEAN, CTX, q.ALL) == ["juv_set_old_dead"]


@pytest.mark.parametrize("overrides, rule", [
    ({"juvenile": -1, "seglength": 1, "old_dead": 5}, "juv_old_dead"),
    ({"remnant": -1, "old_dead": 50}, "rem_old_dead"),
    ({"remnant": -1, "juvenile": -1, "seglength": 1, "old_dead": 0}, "rem_and_juv"),
    ({"juvenile": -1, "seglength": 2.5, "old_dead": 0}, "juv_seglength"),
    ({"seglength": 1}, "adult_seglength"),
    ({"rd_1": 0}, "rdcause_no_pct_1"),
    ({"rdcause2": "PRED", "rd_2": 0}, "rdcause_no_pct_2"),
    ({"rdcause1": None, "rd_1": 15}, "pct_no_rdcause_1"),
    ({"rdcause3": "-", "rd_3": 15}, "pct_no_rdcause_3"),
    ({"extent_1": 0}, "con_no_extent_1"),
    ({"sev_1": 0}, "ble_no_sev_1"),
    ({"con_2": "DIS", "extent_2": 5, "sev_2": 3}, "nonble_sev_2"),
    ({"spcode": "XXXX"}, "bad_spcode"),
    ({"morph_code": "ZZ"}, "bad_morph"),
    ({"no_colony": -1}, "no_colony_attrs"),
    ({"line_length_m": 0.01, "juvenile": None, "remnant": None}, "tiny_shape"),
    ({"old_dead": 5}, "juv_set_old_dead"),
    ({"old_dead": 60, "rd_1": 40}, "dead_ge_100"),
    ({"analyst": ""}, "missing_analyst"),
    ({"obs_year": None}, "missing_obs_year"),
    ({"segment": None}, "missing_segment"),
    ({"seglength": " "}, "missing_seglength"),
    ({"transect": "-"}, "missing_transect"),
    ({"mission_id": "NA"}, "missing_mission_id"),
])
def test_each_rule_fires(overrides, rule):
    assert rule in fails(**overrides)


@pytest.mark.parametrize("overrides, rule", [
    # Comparisons with NA are false (SQL semantics).
    ({"juvenile": -1, "seglength": 1, "old_dead": None}, "juv_old_dead"),
    ({"seglength": None}, "adult_seglength"),
    ({"rd_1": None}, "rdcause_no_pct_1"),
    ({"rdcause1": None, "rd_1": None}, "pct_no_rdcause_1"),
    ({"rdcause1": None, "rd_1": 0}, "pct_no_rdcause_1"),
    ({"extent_1": None}, "con_no_extent_1"),
    ({"sev_1": None}, "ble_no_sev_1"),
    ({"con_2": None, "sev_2": 3}, "nonble_sev_2"),
    ({"spcode": None}, "bad_spcode"),
    ({"spcode": " pmea "}, "bad_spcode"),
    ({"morph_code": "br"}, "bad_morph"),
    ({"no_colony": -1, "spcode": None}, "no_colony_attrs"),
    ({"line_length_m": 0.01}, "tiny_shape"),  # juvenile/remnant are set
    ({"line_length_m": None, "juvenile": None, "remnant": None}, "tiny_shape"),
    ({"old_dead": 0}, "juv_set_old_dead"),
    ({"old_dead": 50, "rd_1": 49}, "dead_ge_100"),
    ({"old_dead": None, "rd_1": None, "rdcause1": None}, "dead_ge_100"),
])
def test_rule_does_not_fire(overrides, rule):
    assert rule not in fails(**overrides)


def test_dead_total_counts_blanks_as_zero():
    assert "dead_ge_100" in fails(old_dead=None, rd_1=100)


def test_shape_length_falls_back_to_imported_field():
    props = {**CLEAN, "juvenile": None, "remnant": None}
    del props["line_length_m"]
    props["SHAPE_LENGTH"] = 0.02
    assert "tiny_shape" in q.evaluate(props, CTX)


def test_derived_rows_are_skipped_and_rules_can_be_limited():
    assert q.evaluate({**CLEAN, "spcode": "XXXX", "derived_from": 7}, CTX) == []
    assert q.evaluate({**CLEAN, "spcode": "XXXX", "seglength": 1}, CTX, ["bad_spcode"]) == ["bad_spcode"]


def test_rule_ids_are_unique_and_labels_present():
    ids = [r.id for r in q.RULES]
    assert len(ids) == len(set(ids))
    assert all(r.label and r.severity in ("critical", "warning") for r in q.RULES)


def test_every_group_has_rules():
    groups = {q.group_of(r.id) for r in q.RULES}
    assert groups == {g for g, _ in q.GROUPS}
    assert q.group_of("missing_analyst") == "general" and q.group_of("nonble_sev_2") == "condition"
    assert q.group_of("pct_no_rdcause_3") == "recent_dead" and q.group_of("rem_and_juv") == "colony"


def test_qc_annotations_endpoint_lists_offenders(monkeypatch):
    import cat.api.db_projects as dbp

    rows = [
        {"annotation_id": 1, "project_id": 5, "properties_json": json.dumps(CLEAN), "feature_geojson": None},
        {"annotation_id": 2, "project_id": 5, "properties_json": json.dumps({**CLEAN, "spcode": "XXXX"}),
         "feature_geojson": None},
    ]

    def fetch_all(sql, params=None):
        if "FROM cat_projects" in sql:
            return [{"project_id": 5, "project_name": "P5"}]
        if "cat_annotation_field_options" in sql:
            return [{"option_value": "BR"}]
        return []

    monkeypatch.setattr(dbp, "_ensure_oracle_mode", lambda: None)
    monkeypatch.setattr(dbp, "_resolve_export_project_ids", lambda *a, **k: [5])
    monkeypatch.setattr(dbp, "_load_aggregate_inputs", lambda ids: (rows, {"PMEA": {}}, {}))
    monkeypatch.setattr(dbp, "fetch_all", fetch_all)

    out = dbp.projects_qc_annotations(current_user={"user_id": 1, "role": "admin"})
    assert out["flagged_count"] == 1
    assert [r["annotation_id"] for r in out["rows"]] == [2]
    assert out["rows"][0]["rule_ids"] == ["bad_spcode", "juv_set_old_dead"]
    counts = {r["id"]: r["count"] for r in out["rules"]}
    assert counts["bad_spcode"] == 1 and counts["juv_set_old_dead"] == 2

    out = dbp.projects_qc_annotations(rules="juv_set_old_dead", current_user={"user_id": 1, "role": "admin"})
    assert [r["annotation_id"] for r in out["rows"]] == [1, 2]
    assert out["truncated"] is False
