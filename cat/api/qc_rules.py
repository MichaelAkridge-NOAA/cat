"""Attribute-level QC rules for annotations (the Oracle-style cross-field
checks team leads run on the final tables).

Pure functions, no database access, so every rule is unit-testable.

Semantics follow SQL/Oracle, because that is where these checks come from:
"NA" means blank (None, "", or a placeholder such as "-" / "NA"), and a
comparison involving NA is false -- `old_dead != 0` does not fire when
old_dead is blank. Only an explicit `== NA` / `!= NA` test looks at blanks.
"""

from dataclasses import dataclass
from typing import Any, Callable, Dict, Iterable, List, Optional, Set

# Values annotators type for "not recorded" -- treated as missing, not as a
# species/condition called "-".
PLACEHOLDER_CODES = {"", "-", "--", "UNKNOWN", "NONE", "N/A", "NA", "NULL"}

DEFAULT_MORPH_CODES = ("BR", "CO", "EN", "FO", "FL", "LA", "MD", "MA", "PL", "SM", "SO", "TB")


def norm_code(value: Any) -> Optional[str]:
    """Trimmed, upper-case code, or None when blank/placeholder, so "pmea",
    " PMEA" and "PMEA" are one species and "-" is missing."""
    if value is None:
        return None
    text = str(value).strip().upper()
    return None if text in PLACEHOLDER_CODES else text


def is_na(value: Any) -> bool:
    return norm_code(value) is None


def num(value: Any) -> Optional[float]:
    """Numeric value, or None when blank / not a number."""
    if isinstance(value, bool):
        return -1.0 if value else 0.0
    if is_na(value):
        return None
    try:
        return float(str(value).strip())
    except (TypeError, ValueError):
        return None


# SQL-style comparisons: anything involving NA is False.
def _eq(value: Any, target: float) -> bool:
    n = num(value)
    return n is not None and abs(n - target) < 1e-9


def _ne(value: Any, target: float) -> bool:
    n = num(value)
    return n is not None and abs(n - target) >= 1e-9


def _lt(value: Any, target: float) -> bool:
    n = num(value)
    return n is not None and n < target


def _shape_length(props: Dict[str, Any]) -> Any:
    for key in ("line_length_m", "shape_length", "SHAPE_LENGTH", "Shape_Length", "SHAPE_LENG"):
        if not is_na(props.get(key)):
            return props.get(key)
    return None


@dataclass(frozen=True)
class Rule:
    id: str
    label: str
    severity: str  # "critical" | "warning"
    check: Callable[[Dict[str, Any], Dict[str, Any]], bool]
    # Off unless asked for. CAT stores juvenile as 0/-1 (never blank), so
    # "Juvenile != NA & old_dead != 0" read literally matches every adult
    # with old dead; it stays available for data imported with blanks.
    default_on: bool = True


def _dead_total(p: Dict[str, Any], _ctx: Dict[str, Any]) -> bool:
    values = [p.get(k) for k in ("rd_1", "rd_2", "rd_3", "old_dead")]
    nums = [num(v) for v in values]
    if all(n is None for n in nums):
        return False
    return sum(n or 0.0 for n in nums) >= 100


_REQUIRED = ("analyst", "obs_year", "segment", "seglength", "transect", "mission_id")
_REQUIRED_LABELS = {"analyst": "Analyst", "obs_year": "Obs_year", "segment": "Segment",
                    "seglength": "Seglength", "transect": "Transect", "mission_id": "Mission_id"}


def _build_rules() -> List[Rule]:
    rules: List[Rule] = [
        Rule("juv_old_dead", "Juvenile == -1 & old_dead != 0", "warning",
             lambda p, c: _eq(p.get("juvenile"), -1) and _ne(p.get("old_dead"), 0)),
        Rule("rem_old_dead", "Remnant == -1 & old_dead != 0", "warning",
             lambda p, c: _eq(p.get("remnant"), -1) and _ne(p.get("old_dead"), 0)),
        Rule("rem_and_juv", "Remnant == -1 & juvenile == -1", "critical",
             lambda p, c: _eq(p.get("remnant"), -1) and _eq(p.get("juvenile"), -1)),
        Rule("juv_seglength", "Juvenile == -1 & seglength != 1", "warning",
             lambda p, c: _eq(p.get("juvenile"), -1) and _ne(p.get("seglength"), 1)),
        Rule("adult_seglength", "Juvenile == 0 & seglength != 2.5", "warning",
             lambda p, c: _eq(p.get("juvenile"), 0) and _ne(p.get("seglength"), 2.5)),
    ]
    for n in ("1", "2", "3"):
        rules += [
            Rule(f"rdcause_no_pct_{n}", f"RDcause{n} != NA & RD_{n} == 0", "warning",
                 lambda p, c, n=n: not is_na(p.get(f"rdcause{n}")) and _eq(p.get(f"rd_{n}"), 0)),
            Rule(f"pct_no_rdcause_{n}", f"RDcause{n} == NA & RD_{n} != 0", "warning",
                 lambda p, c, n=n: is_na(p.get(f"rdcause{n}")) and _ne(p.get(f"rd_{n}"), 0)),
        ]
    for n in ("1", "2", "3"):
        rules += [
            Rule(f"con_no_extent_{n}", f"CON_{n} != NA & Extent_{n} == 0", "warning",
                 lambda p, c, n=n: not is_na(p.get(f"con_{n}")) and _eq(p.get(f"extent_{n}"), 0)),
            Rule(f"ble_no_sev_{n}", f"CON_{n} == BLE & SEV_{n} == 0", "warning",
                 lambda p, c, n=n: norm_code(p.get(f"con_{n}")) == "BLE" and _eq(p.get(f"sev_{n}"), 0)),
            Rule(f"nonble_sev_{n}", f"CON_{n} != BLE & SEV_{n} != 0", "warning",
                 lambda p, c, n=n: norm_code(p.get(f"con_{n}")) not in (None, "BLE") and _ne(p.get(f"sev_{n}"), 0)),
        ]
    rules += [
        Rule("bad_spcode", "Spcode != a listed 4-letter code", "critical",
             lambda p, c: not is_na(p.get("spcode")) and norm_code(p.get("spcode")) not in c.get("species", set())),
        Rule("bad_morph", "Morph_code != a listed 2-letter code", "critical",
             lambda p, c: not is_na(p.get("morph_code")) and norm_code(p.get("morph_code")) not in c.get("morph", set())),
        Rule("no_colony_attrs",
             "No_colony == -1 & spcode != NA & morph_code != NA & remnant != NA & juvenile != NA", "critical",
             lambda p, c: _eq(p.get("no_colony"), -1) and not is_na(p.get("spcode"))
             and not is_na(p.get("morph_code")) and not is_na(p.get("remnant")) and not is_na(p.get("juvenile"))),
        Rule("tiny_shape", "Shape_length < 0.05 & juvenile == NA & remnant == NA", "warning",
             lambda p, c: _lt(_shape_length(p), 0.05) and is_na(p.get("juvenile")) and is_na(p.get("remnant"))),
        Rule("juv_set_old_dead", "Juvenile != NA & old_dead != 0", "warning",
             lambda p, c: not is_na(p.get("juvenile")) and _ne(p.get("old_dead"), 0), default_on=False),
        Rule("dead_ge_100", "RD_1 + RD_2 + RD_3 + old_dead >= 100", "critical", _dead_total),
    ]
    # "Analyst == NA | Obs_year == NA | ... | mission_id == NA", one rule per
    # field so the flag says which value is missing.
    rules += [
        Rule(f"missing_{k}", f"{_REQUIRED_LABELS[k]} == NA", "critical",
             lambda p, c, k=k: is_na(p.get(k)))
        for k in _REQUIRED
    ]
    return rules


RULES: List[Rule] = _build_rules()

# Tabs on the QC page, in display order: (group id, label).
GROUPS = [
    ("general", "General"),
    ("codes", "Species & morph codes"),
    ("colony", "Juvenile / remnant / colony"),
    ("recent_dead", "Recent & old dead"),
    ("condition", "Condition"),
]


def group_of(rule_id: str) -> str:
    if rule_id.startswith("missing_"):
        return "general"
    if rule_id in ("bad_spcode", "bad_morph"):
        return "codes"
    if rule_id.startswith(("rdcause_no_pct", "pct_no_rdcause")) or rule_id == "dead_ge_100":
        return "recent_dead"
    if rule_id.startswith(("con_no_extent", "ble_no_sev", "nonble_sev")):
        return "condition"
    return "colony"
RULES_BY_ID: Dict[str, Rule] = {r.id: r for r in RULES}
DEFAULT_RULE_IDS: List[str] = [r.id for r in RULES if r.default_on]


def make_context(species_codes: Iterable[str], morph_codes: Optional[Iterable[str]] = None) -> Dict[str, Any]:
    species: Set[str] = {c for c in (norm_code(s) for s in species_codes) if c}
    morph: Set[str] = {c for c in (norm_code(m) for m in (morph_codes or DEFAULT_MORPH_CODES)) if c}
    return {"species": species, "morph": morph}


def evaluate(props: Dict[str, Any], ctx: Dict[str, Any], rule_ids: Optional[Iterable[str]] = None) -> List[str]:
    """Ids of the rules this annotation fails (default: the rules that are on
    by default; pass rule_ids=ALL for every rule). Derived rows (SAM3
    diameter lines, tagged derived_from) are not colonies and are skipped."""
    if not isinstance(props, dict) or props.get("derived_from"):
        return []
    if rule_ids is None:
        rule_ids = DEFAULT_RULE_IDS
    rules = [RULES_BY_ID[r] for r in rule_ids if r in RULES_BY_ID]
    failed = []
    for rule in rules:
        try:
            if rule.check(props, ctx):
                failed.append(rule.id)
        except Exception:
            continue
    return failed


ALL: List[str] = [r.id for r in RULES]
