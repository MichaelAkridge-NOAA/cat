"""Pair the same colony across two projects (e.g. two analysts annotating
one site) for the Compare page's side-by-side view.

Pairing is purely spatial: analysts number and draw colonies in different
orders, so colony ids / drawing order are never used.

Every annotation becomes a "footprint" in local metres:
  * polygon -> its outline;
  * line    -> a disc whose diameter is the line (centre = the line's
               midpoint). Most colonies are measured with a diameter line,
               and two analysts rarely draw it at the same angle; as discs,
               a horizontal and a vertical diameter of one colony coincide;
  * point   -> a small disc.
Two footprints pair by overlap: intersection-over-union (IoU) >= min_iou,
so a line can also pair with a polygon of the same colony. Each colony
pairs at most once, best overlap first. A pair is marked `ambiguous` when
either colony had another candidate almost as good (dense patches), so a
reviewer knows to check it on the map.
"""

import math
from typing import Any, Dict, List, Optional, Tuple

_M_PER_DEG = 111_320.0
_POINT_RADIUS_M = 0.05
_MIN_LINE_RADIUS_M = 0.005
_AMBIGUITY_MARGIN = 0.1


def _shape(geometry: Any):
    from shapely.geometry import shape
    if not isinstance(geometry, dict) or not geometry.get("type"):
        return None
    try:
        geom = shape(geometry)
    except Exception:
        return None
    if geom.is_empty:
        return None
    if geom.geom_type in ("Polygon", "MultiPolygon") and not geom.is_valid:
        geom = geom.buffer(0)
    return None if geom.is_empty else geom


def _to_metres(geom, lat0: float):
    """Lon/lat degrees -> local metres (equirectangular about lat0); exact
    enough at colony scale, and makes discs round and IoU true."""
    import shapely
    k = math.cos(math.radians(lat0))
    return shapely.transform(geom, lambda xy: xy * [_M_PER_DEG * k, _M_PER_DEG])


def footprint(geom):
    """(footprint polygon in metres, kind) for a geometry already in metres."""
    kind = geom.geom_type
    if kind in ("Polygon", "MultiPolygon"):
        return (geom, "polygon") if geom.area > 0 else (None, "polygon")
    if kind in ("LineString", "MultiLineString"):
        radius = max(geom.length / 2.0, _MIN_LINE_RADIUS_M)
        return geom.centroid.buffer(radius, 32), "line"
    if kind in ("Point", "MultiPoint"):
        return geom.centroid.buffer(_POINT_RADIUS_M, 16), "point"
    return None, kind


def match_colonies(
    side_a: List[Tuple[Any, Any]],
    side_b: List[Tuple[Any, Any]],
    min_iou: float = 0.3,
) -> Dict[str, Any]:
    """side_a / side_b: [(annotation_id, GeoJSON lon/lat geometry)].

    Returns {"pairs": [{"a", "b", "score", "method", "ambiguous"}],
    "only_a": [ids], "only_b": [ids]}. score is the footprint IoU (0..1);
    method is "overlap" (two outlines) or "diameter" (a line/point was
    compared as a disc)."""
    from shapely.strtree import STRtree

    raw_a = [(aid, _shape(g)) for aid, g in side_a]
    raw_b = [(bid, _shape(g)) for bid, g in side_b]
    lats = [g.centroid.y for _, g in raw_a + raw_b if g is not None]
    lat0 = sum(lats) / len(lats) if lats else 0.0

    def prep(rows):
        out = []
        for rid, g in rows:
            if g is None:
                continue
            fp, kind = footprint(_to_metres(g, lat0))
            if fp is not None and not fp.is_empty and fp.area > 0:
                out.append((rid, fp, kind))
        return out

    a_fp, b_fp = prep(raw_a), prep(raw_b)
    candidates: List[Tuple[float, Any, Any, str]] = []
    if b_fp:
        tree = STRtree([fp for _, fp, _ in b_fp])
        for aid, fa, ka in a_fp:
            for idx in tree.query(fa):
                bid, fb, kb = b_fp[int(idx)]
                try:
                    inter = fa.intersection(fb).area
                    if inter <= 0:
                        continue
                    iou = inter / fa.union(fb).area
                except Exception:
                    continue
                if iou >= min_iou:
                    method = "overlap" if ka == kb == "polygon" else "diameter"
                    candidates.append((iou, aid, bid, method))

    candidates.sort(key=lambda c: -c[0])
    used_a, used_b = set(), set()
    pairs = []
    for score, aid, bid, method in candidates:
        if aid in used_a or bid in used_b:
            continue
        used_a.add(aid)
        used_b.add(bid)
        rival = any(
            (s >= score - _AMBIGUITY_MARGIN) and (a == aid) != (b == bid)
            for s, a, b, _m in candidates
        )
        pairs.append({"a": aid, "b": bid, "score": round(score, 4), "method": method, "ambiguous": rival})

    return {
        "pairs": pairs,
        "only_a": [aid for aid, _ in side_a if aid not in used_a],
        "only_b": [bid for bid, _ in side_b if bid not in used_b],
    }


def colony_rows(annotations: List[Dict[str, Any]]) -> List[Tuple[Any, Any]]:
    """(annotation_id, geometry) for real colonies: derived rows (SAM3
    diameter lines, tagged derived_from) are left out."""
    out = []
    for ann in annotations:
        props = ann.get("properties") or {}
        if props.get("derived_from"):
            continue
        out.append((ann.get("annotation_id"), ann.get("geometry")))
    return out


def clamp_iou(value: Optional[float]) -> float:
    try:
        v = float(value)
    except (TypeError, ValueError):
        return 0.3
    return min(0.95, max(0.05, v))
