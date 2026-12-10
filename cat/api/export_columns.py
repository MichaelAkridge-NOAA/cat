"""Export column catalog: the team's standard upper-case export columns
(SITEVISITID, COLONY_ID, ANALYST, ... COLONYLENGTH), extra project/meta
columns, and the row filters used by the Export page's report builder.

Pure functions, no database access. Enrichment lookups (species -> genus
code / taxon name, (site, mission) -> SITEVISITID) are passed in through
`ctx`, built by the caller once per export.
"""

from dataclasses import dataclass
from typing import Any, Callable, Dict, Iterable, List, Optional, Tuple

from cat.api.qc_rules import is_na, norm_code, num

Getter = Callable[[Dict[str, Any], Dict[str, Any], Dict[str, Any], Dict[str, Any]], Any]


@dataclass(frozen=True)
class Column:
    name: str
    group: str
    standard: bool
    get: Getter  # (props, annotation, project, ctx) -> value


def _prop(key: str) -> Getter:
    # Placeholders ("-", "NA", "") export as blank, like a true NULL.
    return lambda p, a, pr, c: None if is_na(p.get(key)) else p.get(key)


def _seg_area(p, a, pr, c):
    length, width = num(p.get("seglength")), num(p.get("segwidth"))
    if length is None or width is None:
        return None
    return round(length * width, 6)


def _species_info(p, c) -> Dict[str, Any]:
    code = norm_code(p.get("spcode"))
    return (c.get("species") or {}).get(code) or {} if code else {}


def _site_visit(p, a, pr, c):
    site = norm_code(p.get("site") or pr.get("site"))
    mission = norm_code(p.get("mission_id"))
    if not site:
        return None
    visits = c.get("site_visits") or {}
    return visits.get((site, mission)) if (site, mission) in visits else visits.get((site, None))


def _colony_length(p, a, pr, c):
    for key in ("line_length_m", "shape_length", "SHAPE_LENGTH"):
        if num(p.get(key)) is not None:
            return p.get(key)
    return None


def _created_at(p, a, pr, c):
    fmt = c.get("format_ts")
    value = a.get("created_at")
    return fmt(value) if fmt else value


def _geometry_type(p, a, pr, c):
    geom = a.get("geometry")
    return geom.get("type") if isinstance(geom, dict) else None


def _std(name: str, group: str, getter: Getter) -> Column:
    return Column(name, group, True, getter)


STANDARD_COLUMNS: List[Column] = [
    _std("SITEVISITID", "Site / visit", _site_visit),
    _std("COLONY_ID", "Colony", lambda p, a, pr, c: a.get("annotation_id")),
    _std("ANALYST", "Site / visit", _prop("analyst")),
    _std("OBS_YEAR", "Site / visit", _prop("obs_year")),
    _std("MISSION_ID", "Site / visit", _prop("mission_id")),
    _std("SITE", "Site / visit", lambda p, a, pr, c: p.get("site") if not is_na(p.get("site")) else pr.get("site")),
    _std("TRANSECT", "Site / visit", _prop("transect")),
    _std("SEGMENT", "Site / visit", _prop("segment")),
    _std("SEGLENGTH", "Site / visit", _prop("seglength")),
    _std("SEGWIDTH", "Site / visit", _prop("segwidth")),
    _std("SEGAREA", "Site / visit", _seg_area),
    _std("NO_COLONY", "Colony", _prop("no_colony")),
    _std("SPCODE", "Colony", _prop("spcode")),
    _std("GENUS_CODE", "Colony", lambda p, a, pr, c: _species_info(p, c).get("gencode") or None),
    _std("JUVENILE", "Colony", _prop("juvenile")),
    _std("JUV_SUBSTRATE", "Colony", _prop("juv_substrate")),
    _std("REMNANT", "Colony", _prop("remnant")),
    _std("MORPH_CODE", "Colony", _prop("morph_code")),
    _std("EX_BOUND", "Colony", _prop("ex_bound")),
    _std("OLD_DEAD", "Colony", _prop("old_dead")),
]
for _n in ("1", "2", "3"):
    STANDARD_COLUMNS += [
        _std(f"RD{_n}", "Recent dead", _prop(f"rdcause{_n}")),
        _std(f"RDEXTENT{_n}", "Recent dead", _prop(f"rd_{_n}")),
    ]
for _n in ("1", "2", "3"):
    STANDARD_COLUMNS += [
        _std(f"CONDITION_{_n}", "Condition", _prop(f"con_{_n}")),
        _std(f"EXTENT_{_n}", "Condition", _prop(f"extent_{_n}")),
        _std(f"SEVERITY_{_n}", "Condition", _prop(f"sev_{_n}")),
    ]
STANDARD_COLUMNS.append(_std("COLONYLENGTH", "Colony", _colony_length))

EXTRA_COLUMNS: List[Column] = [
    Column("PROJECT_ID", "Project / meta", False, lambda p, a, pr, c: a.get("project_id")),
    Column("PROJECT_NAME", "Project / meta", False, lambda p, a, pr, c: pr.get("name")),
    Column("REGION", "Project / meta", False, lambda p, a, pr, c: pr.get("region")),
    Column("PROJECT_YEAR", "Project / meta", False, lambda p, a, pr, c: pr.get("year")),
    Column("ANNOTATION_ID", "Project / meta", False, lambda p, a, pr, c: a.get("annotation_id")),
    Column("TAXON_NAME", "Colony", False, lambda p, a, pr, c: _species_info(p, c).get("taxon_name") or None),
    Column("FRAGMENT", "Colony", False, _prop("fragment")),
    Column("GEOMETRY_TYPE", "Project / meta", False, _geometry_type),
    Column("CREATED_AT", "Project / meta", False, _created_at),
    Column("CREATED_BY", "Project / meta", False, lambda p, a, pr, c: a.get("created_by")),
]

ALL_COLUMNS: List[Column] = STANDARD_COLUMNS + EXTRA_COLUMNS
_BY_NAME: Dict[str, Column] = {c.name.upper(): c for c in ALL_COLUMNS}


def catalog() -> List[Dict[str, Any]]:
    return [{"name": c.name, "group": c.group, "standard": c.standard} for c in ALL_COLUMNS]


def parse_list(value: Optional[str]) -> List[str]:
    if not value:
        return []
    return [v.strip() for v in str(value).split(",") if v.strip()]


def resolve_columns(names: Iterable[str]) -> List[Column]:
    """Known columns among `names`, in catalog order (unknown names are
    ignored; "STANDARD" expands to the standard set)."""
    wanted = {n.strip().upper() for n in names if n and n.strip()}
    if "STANDARD" in wanted:
        wanted |= {c.name.upper() for c in STANDARD_COLUMNS}
    return [c for c in ALL_COLUMNS if c.name.upper() in wanted]


def build_row(annotation: Dict[str, Any], project: Dict[str, Any], ctx: Dict[str, Any],
              columns: List[Column]) -> Dict[str, Any]:
    props = annotation.get("properties") or {}
    out: Dict[str, Any] = {}
    for col in columns:
        try:
            out[col.name] = col.get(props, annotation, project or {}, ctx)
        except Exception:
            out[col.name] = None
    return out


COLONY_TYPES = ("all", "adult", "juvenile", "remnant", "no_colony")


def _yes(value: Any) -> bool:
    n = num(value)
    return n is not None and n == -1


def filter_rows(annotations: List[Dict[str, Any]], sites: Iterable[str] = (), analysts: Iterable[str] = (),
                transects: Iterable[str] = (), colony_type: Optional[str] = None,
                project_sites: Optional[Dict[Any, Any]] = None) -> List[Dict[str, Any]]:
    """Row filters for the report builder. Matching is case-insensitive;
    an empty filter keeps everything."""
    want_sites = {norm_code(s) for s in sites if norm_code(s)}
    want_analysts = {norm_code(s) for s in analysts if norm_code(s)}
    want_transects = {norm_code(s) for s in transects if norm_code(s)}
    ctype = (colony_type or "all").lower()
    project_sites = project_sites or {}
    out = []
    for ann in annotations:
        p = ann.get("properties") or {}
        if want_sites:
            site = norm_code(p.get("site")) or norm_code(project_sites.get(ann.get("project_id")))
            if site not in want_sites:
                continue
        if want_analysts and norm_code(p.get("analyst")) not in want_analysts:
            continue
        if want_transects and norm_code(p.get("transect")) not in want_transects:
            continue
        if ctype != "all":
            juv, rem, noc = _yes(p.get("juvenile")), _yes(p.get("remnant")), _yes(p.get("no_colony"))
            if ctype == "juvenile" and not juv:
                continue
            if ctype == "remnant" and not rem:
                continue
            if ctype == "no_colony" and not noc:
                continue
            if ctype == "adult" and (juv or rem or noc):
                continue
        out.append(ann)
    return out


def distinct_values(annotations: List[Dict[str, Any]], project_sites: Optional[Dict[Any, Any]] = None
                    ) -> Dict[str, List[str]]:
    """Distinct site / analyst / transect values, for the row-filter pickers."""
    project_sites = project_sites or {}
    sites, analysts, transects = set(), set(), set()
    for ann in annotations:
        p = ann.get("properties") or {}
        site = norm_code(p.get("site")) or norm_code(project_sites.get(ann.get("project_id")))
        if site:
            sites.add(site)
        if norm_code(p.get("analyst")):
            analysts.add(norm_code(p.get("analyst")))
        if norm_code(p.get("transect")):
            transects.add(norm_code(p.get("transect")))
    return {"sites": sorted(sites), "analysts": sorted(analysts), "transects": sorted(transects)}


def site_visit_key(site: Any, mission: Any) -> Tuple[Optional[str], Optional[str]]:
    return norm_code(site), norm_code(mission)
