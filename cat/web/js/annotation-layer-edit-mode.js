/**
 * Edit layers mode — direct editing of transect / segment overlay layers.
 *
 * Overlay layers are a reference while annotating, so plain map clicks
 * belong to annotation. This mode is the one deliberate switch into
 * "I'm adjusting the layers now":
 *
 *   • click anywhere on or inside a transect / segment to select it
 *     (a whole generated transect — its line pieces, ticks and segment
 *     boxes — comes along by default; "Single piece" picks one shape)
 *   • Shift/Cmd-click adds or removes; Shift-drag on empty map box-selects;
 *     the Lasso button draws a freehand selection; plain drag on empty map
 *     still pans
 *   • drag a selection to move it, drag the round knob to rotate it,
 *     drag a segment's edge handles to change its width / length
 *     (Shift keeps the opposite edge still), drag a line's vertices
 *   • arrow keys nudge 0.1 m (Shift 1 m), [ and ] rotate 1° (Shift 5°)
 *   • Cmd/Ctrl+Z undo, Shift+Cmd/Ctrl+Z or Ctrl+Y redo, Esc deselects /
 *     leaves the mode
 *
 * Every change goes into the same edit session as before
 * (annotation-overlay-layers.js: _overlayEditSession), so Save / Cancel,
 * locking and the before-unload warning all work unchanged. Input is
 * routed through one capture-phase listener on the map container while the
 * mode is on, so the overlay features' own popup / shift-click / dblclick /
 * drag handlers never fire and annotation clicks are paused.
 *
 * Relies on globals from annotation-overlay-layers.js (loaded first):
 * overlayLayers, _overlayEditSession, _selectedFeatures, toggleFeatureSelection,
 * saveOverlayEdit, cancelOverlayEdit, _beginTransform, _offsetLayer,
 * _rotateLayer, _setSegmentRectSize, _segmentRectFrame, _overlayPushUndo,
 * overlayEditUndo / overlayEditRedo, _refreshSizePropsFromGeometry,
 * _overlaySizeMetrics, _formatOverlaySize, _setFeatureSelectedStyle.
 */
(function () {
  'use strict';

  const BLUE = '#0A84FF';
  const PANE = 'catLayerEditPane';
  const LINK_KEY = 'cat.layerEdit.linkMode';
  const DRAG_PX = 4;
  const PAIR_TOL_M = 0.5;   // a segment sits on its transect chord — keep tight
  const MAX_UNIT = 80;      // a "whole transect" bigger than this falls back to one piece

  const S = {
    active: false,
    entering: false,
    sel: [],                // selected Leaflet feature layers (a subset of the session)
    linkMode: (function () { try { return localStorage.getItem(LINK_KEY) || 'whole'; } catch (e) { return 'whole'; } })(),
    visuals: [],            // frame + handle layers currently on the map
    handles: [],            // {kind, latlng, ...}
    frame: null,            // last computed frame
    hoverPaths: [],
    hoverRaf: null,
    lastMouse: null,
    down: null,             // in-flight pointer gesture
    spaceDown: false,
    lassoArmed: false,
    listenersOn: false,
    pairCache: new Map(),
    pending: new Set(),     // selected optimistically, unlock request still in flight
    known: new Set(),       // session keys already seen (so sidebar ticks join the selection)
    unsavedPrompt: false,
  };

  // ── small utilities ─────────────────────────────────────────────────────
  function status(msg, kind) { if (typeof showStatus === 'function') showStatus(msg, kind || 'info'); }
  function hasMap() { return typeof map !== 'undefined' && map && map.getContainer && map.getContainer(); }
  function session() { return (typeof _overlayEditSession !== 'undefined') ? _overlayEditSession : null; }
  function keyOf(l) { return `${l._overlayLayerId}:${l._overlayFeatureId}`; }
  function isSelected(l) { return S.sel.indexOf(l) !== -1; }
  function noteWork() { if (typeof window.catNoteWorkActivity === 'function') window.catNoteWorkActivity(); }
  // A dialog (Manage Layers, a confirm box, a settings modal) owns the keyboard
  // while it is open — Esc must close it, not clear the selection.
  function dialogOpen() {
    if (document.getElementById('editModal')?.classList.contains('active')) return true;
    const els = document.querySelectorAll('#catConfirmOverlay, .modal-overlay, [role="dialog"], [aria-modal="true"]');
    for (const el of els) {
      if (el.closest('#catLeBar')) continue;
      const cs = getComputedStyle(el);
      if (cs.display !== 'none' && cs.visibility !== 'hidden' && el.getClientRects().length) return true;
    }
    return false;
  }
  function isTyping() {
    const a = document.activeElement;
    return !!(a && (a.tagName === 'INPUT' || a.tagName === 'TEXTAREA' || a.tagName === 'SELECT' || a.isContentEditable));
  }

  // Flat metre grid around a reference point — accurate at transect scale.
  const R = 6371008.8, RAD = Math.PI / 180;
  function grid(ref) {
    const k = Math.cos(ref.lat * RAD);
    return {
      toXY: ll => ({ x: (ll.lng - ref.lng) * RAD * R * k, y: (ll.lat - ref.lat) * RAD * R }),
      toLL: p => L.latLng(ref.lat + p.y / (RAD * R), ref.lng + p.x / (RAD * R * k)),
    };
  }

  // Every path (polyline part / polygon ring) of a feature as LatLng arrays.
  function pathsOf(layer) {
    const out = [];
    const walk = (a) => {
      if (!Array.isArray(a) || a.length === 0) return;
      if (a[0] && typeof a[0].lat === 'number') { out.push(a); return; }
      a.forEach(walk);
    };
    if (layer.getLatLngs) walk(layer.getLatLngs());
    else if (layer.getLatLng) out.push([layer.getLatLng()]);
    return out;
  }
  function verticesOf(layer) { return pathsOf(layer).flat(); }
  function isPoly(layer) { return typeof L !== 'undefined' && layer instanceof L.Polygon; }
  function isLine(layer) { return layer instanceof L.Polyline && !(layer instanceof L.Polygon); }

  function centroidOf(layer) {
    const v = verticesOf(layer);
    if (!v.length) return null;
    let a = 0, b = 0;
    v.forEach(p => { a += p.lat; b += p.lng; });
    return L.latLng(a / v.length, b / v.length);
  }

  function distPtSeg(p, a, b) {
    const dx = b.x - a.x, dy = b.y - a.y;
    const len2 = dx * dx + dy * dy;
    let t = len2 ? ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2 : 0;
    t = Math.max(0, Math.min(1, t));
    const x = a.x + t * dx, y = a.y + t * dy;
    return { d: Math.hypot(p.x - x, p.y - y), t, x, y };
  }
  function pip(p, ring) {
    let inside = false;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const xi = ring[i].x, yi = ring[i].y, xj = ring[j].x, yj = ring[j].y;
      if (((yi > p.y) !== (yj > p.y)) && (p.x < (xj - xi) * (p.y - yi) / (yj - yi) + xi)) inside = !inside;
    }
    return inside;
  }

  // ── features on the map ─────────────────────────────────────────────────
  function visibleLayerIds() {
    if (typeof overlayLayers === 'undefined') return [];
    return Object.keys(overlayLayers).filter(id => {
      const d = overlayLayers[id];
      return d && d.layerGroup && d.visible !== false && map.hasLayer(d.layerGroup);
    });
  }
  function featuresOfLayer(layerId) {
    const d = overlayLayers[layerId];
    const out = [];
    if (!d || !d.layerGroup) return out;
    d.layerGroup.eachLayer(g => {
      const push = (sub) => { if (sub._overlayFeatureId != null) out.push(sub); };
      if (g.eachLayer) g.eachLayer(push); else push(g);
    });
    return out;
  }
  function allFeatures() {
    const out = [];
    visibleLayerIds().forEach(id => featuresOfLayer(id).forEach(f => out.push(f)));
    return out;
  }

  function kindOf(layer) {
    const d = overlayLayers[layer._overlayLayerId];
    const props = (layer.feature && layer.feature.properties) || {};
    if (d && d.layerType === 'segment') return 'segment';
    if (d && d.layerType === 'transect') return 'transect';
    if (props.Seg_ID != null && isPoly(layer)) return 'segment';
    if (props.Trans_ID != null && isLine(layer)) return 'transect';
    return null;
  }
  function layerKind(layerId) {
    const feats = featuresOfLayer(layerId);
    const counts = { segment: 0, transect: 0 };
    feats.forEach(f => { const k = kindOf(f); if (k) counts[k]++; });
    if (!counts.segment && !counts.transect) return null;
    return counts.segment >= counts.transect ? 'segment' : 'transect';
  }

  // A transect layer and a segment layer belong together when the segments
  // sit on the transect's line pieces with the same Trans_ID. Matched by
  // geometry, not by ID alone: every generated transect reuses T1H…T4H.
  function paired(transectLayerId, segmentLayerId) {
    const tg = overlayLayers[transectLayerId] && overlayLayers[transectLayerId].layerGroup;
    const sg = overlayLayers[segmentLayerId] && overlayLayers[segmentLayerId].layerGroup;
    if (!tg || !sg) return false;
    const ck = `${transectLayerId}|${segmentLayerId}`;
    const cached = S.pairCache.get(ck);
    if (cached && cached.tg === tg && cached.sg === sg) return true;
    // Layers made together by "Create Segments & Transects" share a name
    // stamp — "Transect (2026-12-05 21:12)" / "Segments (2026-12-05 21:12)" —
    // which keeps them paired even after a piece was moved off its line.
    const stamp = id => {
      const m = String((overlayLayers[id] && overlayLayers[id].name) || '').match(/^(?:Transect|Segments)\s*\(([^)]+)\)\s*$/);
      return m ? m[1] : null;
    };
    if (stamp(transectLayerId) && stamp(transectLayerId) === stamp(segmentLayerId)) {
      S.pairCache.set(ck, { tg, sg });
      return true;
    }
    const lines = featuresOfLayer(transectLayerId).filter(isLine);
    const segs = featuresOfLayer(segmentLayerId).filter(isPoly);
    if (!lines.length || !segs.length) return false;
    let matched = 0;
    segs.forEach(seg => {
      const c = centroidOf(seg);
      if (!c) return;
      const g = grid(c);
      const sid = seg.feature && seg.feature.properties && seg.feature.properties.Trans_ID;
      const ok = lines.some(line => {
        const tid = line.feature && line.feature.properties && line.feature.properties.Trans_ID;
        if (sid != null && tid != null && String(sid) !== String(tid)) return false;
        return pathsOf(line).some(path => {
          const pts = path.map(g.toXY);
          for (let i = 1; i < pts.length; i++) {
            if (distPtSeg({ x: 0, y: 0 }, pts[i - 1], pts[i]).d <= PAIR_TOL_M) return true;
          }
          return false;
        });
      });
      if (ok) matched++;
    });
    const isPair = matched > 0 && matched >= Math.ceil(segs.length / 2);
    if (isPair) S.pairCache.set(ck, { tg, sg });
    return isPair;
  }

  function pieceNumber(layer) {
    const p = (layer.feature && layer.feature.properties) || {};
    const m = String(p.Seg_ID != null ? p.Seg_ID : (p.Trans_ID != null ? p.Trans_ID : '')).match(/(\d+)/);
    return m ? m[1] : null;
  }

  // What one click selects.
  function unitOf(layer) {
    if (S.linkMode === 'single') return [layer];
    const kind = kindOf(layer);
    if (!kind) return [layer];
    const ownId = String(layer._overlayLayerId);
    const ids = [ownId];
    visibleLayerIds().forEach(id => {
      if (id === ownId) return;
      const k = layerKind(id);
      if (kind === 'transect' && k === 'segment' && paired(ownId, id)) ids.push(id);
      if (kind === 'segment' && k === 'transect' && paired(id, ownId)) ids.push(id);
    });
    let unit = [];
    ids.forEach(id => featuresOfLayer(id).forEach(f => unit.push(f)));
    if (unit.length > MAX_UNIT) {
      // A big uploaded layer holding many transects: take the matching piece
      // (T3H, its tick T3V and segment S3) instead of the whole file.
      const n = pieceNumber(layer);
      unit = n == null ? [layer] : unit.filter(f => pieceNumber(f) === n);
      if (unit.indexOf(layer) === -1) unit.push(layer);
    }
    return unit;
  }

  // ── hit testing (screen pixels) ─────────────────────────────────────────
  function hitTest(cp) {
    let best = null;
    const consider = (layer, prio, score) => {
      if (!best || prio < best.prio || (prio === best.prio && score < best.score)) best = { layer, prio, score };
    };
    allFeatures().forEach(layer => {
      if (layer.getBounds) {
        const b = layer.getBounds();
        if (!b.isValid()) return;
        const nw = map.latLngToContainerPoint(b.getNorthWest());
        const se = map.latLngToContainerPoint(b.getSouthEast());
        if (cp.x < Math.min(nw.x, se.x) - 14 || cp.x > Math.max(nw.x, se.x) + 14 ||
            cp.y < Math.min(nw.y, se.y) - 14 || cp.y > Math.max(nw.y, se.y) + 14) return;
      }
      const paths = pathsOf(layer).map(p => p.map(ll => map.latLngToContainerPoint(ll)));
      if (!paths.length) return;
      if (!layer.getLatLngs) {                       // a point feature
        const d = Math.hypot(paths[0][0].x - cp.x, paths[0][0].y - cp.y);
        if (d <= 12) consider(layer, 0, d);
        return;
      }
      let edge = Infinity;
      const poly = isPoly(layer);
      paths.forEach(pts => {
        const n = pts.length;
        for (let i = 1; i < n + (poly ? 1 : 0); i++) {
          edge = Math.min(edge, distPtSeg(cp, pts[i - 1], pts[i % n]).d);
        }
      });
      if (poly) {
        const inside = paths.some(ring => pip(cp, ring));
        if (inside || edge <= 8) {
          let area = 0;
          const ring = paths[0];
          for (let i = 0; i < ring.length; i++) {
            const a = ring[i], b = ring[(i + 1) % ring.length];
            area += a.x * b.y - b.x * a.y;
          }
          consider(layer, 1, Math.abs(area) / 2);   // smallest shape under the cursor wins
        }
      } else if (edge <= 4) {
        consider(layer, 0, edge);                   // right on a line beats the box around it
      } else if (edge <= 12) {
        consider(layer, 2, edge);
      }
    });
    return best ? best.layer : null;
  }

  function hitHandle(cp) {
    let best = null;
    S.handles.forEach(h => {
      const p = map.latLngToContainerPoint(h.latlng);
      const d = Math.hypot(p.x - cp.x, p.y - cp.y);
      if (d <= (h.kind === 'rotate' ? 12 : 10) && (!best || d < best.d)) best = { h, d };
    });
    return best ? best.h : null;
  }

  function insideFrame(cp) {
    if (!S.frame || !S.frame.corners) return false;
    return pip(cp, S.frame.corners.map(ll => map.latLngToContainerPoint(ll)));
  }

  // ── selection ───────────────────────────────────────────────────────────
  function sessionItemsFor(layers) {
    const s = session();
    if (!s) return [];
    return s.items.filter(it => layers.indexOf(it.layer) !== -1);
  }

  async function select(layers, additive) {
    if (window.catReadOnly) return;
    layers = layers.filter((l, i) => l && layers.indexOf(l) === i);
    if (!additive) {
      const drop = S.sel.filter(l => layers.indexOf(l) === -1);
      drop.forEach(l => deselectOne(l));
    }
    hideHover();
    layers.forEach(l => { if (!isSelected(l)) S.sel.push(l); });
    const need = layers.filter(l => !_selectedFeatures.has(keyOf(l)));
    need.forEach(l => { S.pending.add(l); S.known.add(keyOf(l)); });
    refresh();
    if (need.length) {
      await Promise.all(need.map(l => toggleFeatureSelection(l)));
      need.forEach(l => S.pending.delete(l));
      // Anything that failed to unlock can't be edited — drop it.
      S.sel = S.sel.filter(l => _selectedFeatures.has(keyOf(l)));
      refresh();
    }
  }

  function deselectOne(layer) {
    S.sel = S.sel.filter(l => l !== layer);
    _setFeatureSelectedStyle(layer, false);
    // An untouched feature goes straight back to locked; one with changes
    // stays in the session until Save / Cancel.
    if (_selectedFeatures.has(keyOf(layer)) && !layer._catTouched) toggleFeatureSelection(layer);
  }

  function clearSelection() {
    S.sel.slice().forEach(deselectOne);
    S.sel = [];
    refresh();
  }

  // ── frame & handles ─────────────────────────────────────────────────────
  function metresPerPixel() {
    const c = map.getSize().divideBy(2);
    const a = map.containerPointToLatLng(c);
    const b = map.containerPointToLatLng(c.add([100, 0]));
    return map.distance(a, b) / 100 || 0.01;
  }

  function computeFrame() {
    if (!S.sel.length) return null;
    // One segment box: its own axes, exactly.
    if (S.sel.length === 1 && typeof _segmentRectFrame === 'function') {
      const f = _segmentRectFrame(S.sel[0]);
      if (f) {
        const hl = f.length / 2, hw = f.width / 2, c = f.centre, u = f.u, p = f.p;
        const at = (su, sp) => f.toLL({ x: c.x + u.x * hl * su + p.x * hw * sp, y: c.y + u.y * hl * su + p.y * hw * sp });
        return {
          kind: 'segment', layer: S.sel[0], u, p, toLL: f.toLL, toXY: f.toXY,
          centre: f.toLL(c), length: f.length, width: f.width,
          corners: [at(-1, -1), at(1, -1), at(1, 1), at(-1, 1)],
          edges: { start: at(-1, 0), end: at(1, 0), plus: at(0, 1), minus: at(0, -1) },
        };
      }
    }
    const verts = [];
    S.sel.forEach(l => verticesOf(l).forEach(v => verts.push(v)));
    if (!verts.length) return null;
    let lat = 0, lng = 0;
    verts.forEach(v => { lat += v.lat; lng += v.lng; });
    const ref = L.latLng(lat / verts.length, lng / verts.length);
    const g = grid(ref);
    // Orientation: along the transect line(s) in the selection if there are
    // any, otherwise the main direction of everything selected.
    const lineVerts = [];
    S.sel.filter(isLine).forEach(l => verticesOf(l).forEach(v => lineVerts.push(v)));
    const axisPts = (lineVerts.length >= 2 ? lineVerts : verts).map(g.toXY);
    let mx = 0, my = 0;
    axisPts.forEach(p => { mx += p.x; my += p.y; });
    mx /= axisPts.length; my /= axisPts.length;
    let sxx = 0, syy = 0, sxy = 0;
    axisPts.forEach(p => { const dx = p.x - mx, dy = p.y - my; sxx += dx * dx; syy += dy * dy; sxy += dx * dy; });
    const th = 0.5 * Math.atan2(2 * sxy, sxx - syy);
    let u = { x: Math.cos(th), y: Math.sin(th) };
    // Point the axis the way the line was drawn (first vertex -> last).
    if (axisPts.length >= 2) {
      const a = axisPts[0], b = axisPts[axisPts.length - 1];
      if ((b.x - a.x) * u.x + (b.y - a.y) * u.y < 0) u = { x: -u.x, y: -u.y };
    }
    const p = { x: -u.y, y: u.x };
    let minU = Infinity, maxU = -Infinity, minP = Infinity, maxP = -Infinity;
    verts.map(g.toXY).forEach(q => {
      const a = q.x * u.x + q.y * u.y, b = q.x * p.x + q.y * p.y;
      minU = Math.min(minU, a); maxU = Math.max(maxU, a); minP = Math.min(minP, b); maxP = Math.max(maxP, b);
    });
    const pad = 8 * metresPerPixel();
    minU -= pad; maxU += pad; minP -= pad; maxP += pad;
    const at = (a, b) => g.toLL({ x: u.x * a + p.x * b, y: u.y * a + p.y * b });
    return {
      kind: 'multi', u, p, toLL: g.toLL, toXY: g.toXY,
      centre: at((minU + maxU) / 2, (minP + maxP) / 2),
      length: maxU - minU, width: maxP - minP,
      corners: [at(minU, minP), at(maxU, minP), at(maxU, maxP), at(minU, maxP)],
    };
  }

  function clearVisuals() {
    S.visuals.forEach(v => { try { map.removeLayer(v); } catch (e) { /* gone */ } });
    S.visuals = [];
    S.handles = [];
  }

  function addHandle(kind, latlng, extra) {
    const isKnob = kind === 'rotate';
    const m = L.circleMarker(latlng, {
      pane: PANE, interactive: false, radius: isKnob ? 7 : (kind === 'vertex' ? 5 : 5.5),
      color: BLUE, weight: isKnob ? 2 : 1.5, fillColor: '#ffffff', fillOpacity: 1,
      className: 'cat-le-handle cat-le-handle--' + kind,
    }).addTo(map);
    S.visuals.push(m);
    S.handles.push(Object.assign({ kind, latlng, marker: m }, extra || {}));
  }

  function drawFrame() {
    clearVisuals();
    S.frame = null;
    if (!S.active || !S.sel.length || !hasMap()) return;
    const f = computeFrame();
    if (!f) return;
    S.frame = f;
    const poly = L.polygon(f.corners, {
      pane: PANE, interactive: false, color: BLUE, weight: 1.5, opacity: 0.95,
      fill: true, fillColor: BLUE, fillOpacity: 0.05, className: 'cat-le-frame',
    }).addTo(map);
    S.visuals.push(poly);

    // Rotate knob: off the edge that faces up on screen, on a short stem.
    const cps = f.corners.map(ll => map.latLngToContainerPoint(ll));
    const sides = [[0, 1], [1, 2], [2, 3], [3, 0]].map(([i, j]) => ({
      mid: L.point((cps[i].x + cps[j].x) / 2, (cps[i].y + cps[j].y) / 2),
    }));
    const top = sides.reduce((a, b) => (b.mid.y < a.mid.y ? b : a));
    const cc = map.latLngToContainerPoint(f.centre);
    let dir = top.mid.subtract(cc);
    const dl = Math.hypot(dir.x, dir.y) || 1;
    dir = L.point(dir.x / dl, dir.y / dl);
    const knobPt = top.mid.add(dir.multiplyBy(26));
    const knob = map.containerPointToLatLng(knobPt);
    const stem = L.polyline([map.containerPointToLatLng(top.mid), knob], {
      pane: PANE, interactive: false, color: BLUE, weight: 1.5, opacity: 0.9, className: 'cat-le-stem',
    }).addTo(map);
    S.visuals.push(stem);
    addHandle('rotate', knob);

    if (f.kind === 'segment') {
      addHandle('edge', f.edges.start, { edge: 'start', axis: 'u' });
      addHandle('edge', f.edges.end, { edge: 'end', axis: 'u' });
      addHandle('edge', f.edges.plus, { edge: 'plus', axis: 'p' });
      addHandle('edge', f.edges.minus, { edge: 'minus', axis: 'p' });
    } else if (S.sel.length === 1 && isLine(S.sel[0])) {
      const ll = S.sel[0].getLatLngs();
      if (ll.length && typeof ll[0].lat === 'number' && ll.length <= 60) {
        ll.forEach((v, i) => addHandle('vertex', v, { index: i }));
      }
    }
  }

  // ── readout (size / angle while dragging) ───────────────────────────────
  function showReadout(text) {
    let el = document.getElementById('catLeReadout');
    if (!el) {
      el = document.createElement('div');
      el.id = 'catLeReadout';
      el.className = 'cat-le-readout';
      el.setAttribute('role', 'status');
      document.body.appendChild(el);
    }
    el.textContent = text;
  }
  function hideReadout() {
    const el = document.getElementById('catLeReadout');
    if (el) el.remove();
  }

  // ── floating bar ────────────────────────────────────────────────────────
  function fmt(n) { return (Math.round(n * 100) / 100).toFixed(2); }

  function selectionLabel() {
    if (!S.sel.length) return 'Click a transect or segment to select it';
    const segs = S.sel.filter(l => kindOf(l) === 'segment').length;
    const lines = S.sel.filter(l => kindOf(l) === 'transect').length;
    const other = S.sel.length - segs - lines;
    if (S.sel.length === 1) {
      const p = (S.sel[0].feature && S.sel[0].feature.properties) || {};
      const id = p.Seg_ID != null ? p.Seg_ID : (p.Trans_ID != null ? p.Trans_ID : (p.name || p.Name || ''));
      const what = segs ? 'Segment' : (lines ? 'Transect piece' : 'Shape');
      return id !== '' ? `${what} ${id}` : what;
    }
    const parts = [];
    if (lines) parts.push(`${lines} line${lines > 1 ? 's' : ''}`);
    if (segs) parts.push(`${segs} segment${segs > 1 ? 's' : ''}`);
    if (other) parts.push(`${other} shape${other > 1 ? 's' : ''}`);
    return parts.join(' · ');
  }

  function bearingOf(f) {
    if (!f) return null;
    let b = Math.atan2(f.u.x, f.u.y) / RAD;   // clockwise from north
    if (b < 0) b += 360;
    return b;
  }

  function renderBar() {
    let bar = document.getElementById('catLeBar');
    if (!S.active) { if (bar) bar.remove(); hideReadout(); return; }
    if (S.unsavedPrompt) return;
    const s = session();
    const dirty = !!(s && s.dirty);
    const canUndo = !!(s && s.undo && s.undo.length);
    const canRedo = !!(s && s.redo && s.redo.length);
    const f = S.frame;
    let fields = '';
    if (f && f.kind === 'segment') {
      // Labels follow what the user sees on screen (like the Resize box):
      // "Width" is the box's horizontal side, "Height" its vertical side.
      const layer = f.layer;
      const along = (typeof _segmentAlongIsHorizontal === 'function') ? _segmentAlongIsHorizontal(layer.toGeoJSON()) : true;
      const across = `<input class="cat-le-input" id="catLeWidth" type="number" min="0.1" step="0.1" value="${fmt(f.width)}" title="Across the transect (Width_m)" aria-label="Across the transect, metres">`;
      const alongIn = `<input class="cat-le-input" id="catLeLength" type="number" min="0.1" step="0.1" value="${fmt(f.length)}" title="Along the transect (Length_m)" aria-label="Along the transect, metres">`;
      fields = along
        ? `<label class="cat-le-field">W ${alongIn}</label><label class="cat-le-field">H ${across}</label>`
        : `<label class="cat-le-field">W ${across}</label><label class="cat-le-field">H ${alongIn}</label>`;
    }
    if (f) {
      fields += `<label class="cat-le-field" title="Direction of the selection, degrees clockwise from north">↻ <input class="cat-le-input" id="catLeBearing" type="number" step="1" value="${Math.round(bearingOf(f))}" aria-label="Bearing in degrees">°</label>`;
    }
    const html = `
      <span class="cat-le-badge"><span class="cat-le-dot"></span>Edit layers</span>
      <span class="cat-le-label" id="catLeSelLabel">${selectionLabel()}</span>
      <div class="cat-le-seg" role="group" aria-label="What a click selects">
        <button type="button" data-link="whole" aria-pressed="${S.linkMode === 'whole'}" title="A click picks the whole transect with its segments">Whole transect</button>
        <button type="button" data-link="single" aria-pressed="${S.linkMode === 'single'}" title="A click picks just that one line or segment">Single piece</button>
      </div>
      ${fields ? `<span class="cat-le-fields">${fields}</span>` : ''}
      <span class="cat-le-sep"></span>
      <button type="button" class="cat-le-btn cat-le-icon" data-act="undo" ${canUndo ? '' : 'disabled'} title="Undo (Ctrl/Cmd+Z)" aria-label="Undo">↶</button>
      <button type="button" class="cat-le-btn cat-le-icon" data-act="redo" ${canRedo ? '' : 'disabled'} title="Redo (Shift+Ctrl/Cmd+Z)" aria-label="Redo">↷</button>
      <button type="button" class="cat-le-btn ${S.lassoArmed ? 'is-on' : ''}" data-act="lasso" title="Draw around shapes to select them (Shift+drag draws a box)">Lasso</button>
      <span class="cat-le-sep"></span>
      <button type="button" class="cat-le-btn" data-act="cancel" ${s ? '' : 'disabled'} title="Throw away all unsaved layer changes">Cancel</button>
      <button type="button" class="cat-le-btn cat-le-primary" data-act="save" ${dirty ? '' : 'disabled'} title="Save all layer changes">Save</button>
      <button type="button" class="cat-le-btn" data-act="done" title="Leave Edit layers (Esc)">Done</button>`;
    if (!bar) {
      bar = document.createElement('div');
      bar.id = 'catLeBar';
      bar.className = 'cat-le-bar';
      bar.setAttribute('role', 'toolbar');
      bar.setAttribute('aria-label', 'Edit layers');
      document.body.appendChild(bar);
      bar.addEventListener('click', onBarClick);
      bar.addEventListener('change', onBarChange);
      bar.addEventListener('keydown', onBarKey);
    }
    // Don't rebuild under a field the user is typing in.
    const focused = document.activeElement && bar.contains(document.activeElement) && document.activeElement.tagName === 'INPUT';
    if (focused) {
      const lab = document.getElementById('catLeSelLabel');
      if (lab) lab.textContent = selectionLabel();
      return;
    }
    bar.innerHTML = html;
  }

  function onBarClick(e) {
    const linkBtn = e.target.closest('[data-link]');
    if (linkBtn) {
      S.linkMode = linkBtn.getAttribute('data-link');
      try { localStorage.setItem(LINK_KEY, S.linkMode); } catch (err) { /* private mode */ }
      renderBar();
      return;
    }
    const btn = e.target.closest('[data-act]');
    if (!btn || btn.disabled) return;
    const act = btn.getAttribute('data-act');
    if (act === 'undo') doUndo();
    else if (act === 'redo') doRedo();
    else if (act === 'lasso') { S.lassoArmed = !S.lassoArmed; setCursor(S.lassoArmed ? 'crosshair' : ''); renderBar(); if (S.lassoArmed) status('Lasso: draw around the shapes you want', 'info'); }
    else if (act === 'save') doSave();
    else if (act === 'cancel') doCancel();
    else if (act === 'done') exit();
    else if (act === 'prompt-save') { S.unsavedPrompt = false; doSave().then(() => { if (!session()) exit(); else renderBar(); }); }
    else if (act === 'prompt-discard') { S.unsavedPrompt = false; doCancel().then(() => exit()); }
    else if (act === 'prompt-keep') { S.unsavedPrompt = false; renderBar(); }
  }

  function onBarChange(e) {
    const t = e.target;
    if (!t || t.tagName !== 'INPUT') return;
    const v = parseFloat(t.value);
    if (!isFinite(v)) return;
    if (t.id === 'catLeWidth' || t.id === 'catLeLength') {
      const f = S.frame;
      if (!f || f.kind !== 'segment' || v <= 0) { renderBar(); return; }
      _overlayPushUndo([f.layer]);
      if (t.id === 'catLeWidth') _setSegmentRectSize(f.layer, v, null);
      else _setSegmentRectSize(f.layer, null, v);
      afterEdit();
    } else if (t.id === 'catLeBearing') {
      const cur = bearingOf(S.frame);
      if (cur == null) return;
      let delta = v - cur;
      delta = ((delta % 360) + 540) % 360 - 180;
      if (Math.abs(delta) < 1e-6) return;
      rotateSelection(delta, null);
    }
  }

  function onBarKey(e) {
    if (e.key === 'Enter' && e.target.tagName === 'INPUT') { e.preventDefault(); e.target.blur(); }
    else if (e.key === 'Escape' && e.target.tagName === 'INPUT') { e.preventDefault(); e.stopPropagation(); e.target.blur(); renderBar(); }
  }

  function showUnsavedPrompt() {
    const bar = document.getElementById('catLeBar');
    if (!bar) return;
    S.unsavedPrompt = true;
    bar.innerHTML = `
      <span class="cat-le-badge"><span class="cat-le-dot cat-le-dot--warn"></span>Unsaved layer changes</span>
      <button type="button" class="cat-le-btn" data-act="prompt-keep">Keep editing</button>
      <button type="button" class="cat-le-btn" data-act="prompt-discard">Discard</button>
      <button type="button" class="cat-le-btn cat-le-primary" data-act="prompt-save">Save</button>`;
    const b = bar.querySelector('[data-act="prompt-save"]');
    if (b) b.focus();
  }

  // ── actions ─────────────────────────────────────────────────────────────
  function afterEdit() {
    const s = session();
    if (s) s.dirty = true;
    S.sel.forEach(l => {
      if (typeof _updateCentroidMarkerPosition === 'function') _updateCentroidMarkerPosition(l);
    });
    noteWork();
    refresh();
  }

  function doUndo() {
    if (overlayEditUndo()) { pruneSel(); refresh(); status('↶ Undone', 'info'); }
    else status('Nothing to undo in the layers', 'info');
  }
  function doRedo() {
    if (overlayEditRedo()) { pruneSel(); refresh(); status('↷ Redone', 'info'); }
    else status('Nothing to redo in the layers', 'info');
  }
  async function doSave() {
    if (!session()) return;
    await saveOverlayEdit();
    pruneSel();
    refresh();
  }
  async function doCancel() {
    if (!session()) return;
    await cancelOverlayEdit();
    S.sel = [];
    refresh();
  }

  function selectionLayersForEdit() {
    return S.sel.filter(l => _selectedFeatures.has(keyOf(l)));
  }

  function nudge(dxM, dyM) {
    const layers = selectionLayersForEdit();
    if (!layers.length) return;
    _overlayPushUndo(layers, { coalesceKey: 'nudge' });
    const c = S.frame ? S.frame.centre : centroidOf(layers[0]);
    const dLat = dyM / (RAD * R);
    const dLng = dxM / (RAD * R * Math.cos(c.lat * RAD));
    layers.forEach(l => _offsetLayer(l, dLat, dLng));
    afterEdit();
  }

  // deltaDeg clockwise; coalesceKey groups repeated key presses into one undo step.
  function rotateSelection(deltaDeg, coalesceKey) {
    const layers = selectionLayersForEdit();
    if (!layers.length || !S.frame) return;
    _overlayPushUndo(layers, coalesceKey ? { coalesceKey } : undefined);
    const centre = S.frame.centre;
    layers.forEach(l => _rotateLayer(l, centre, deltaDeg * RAD));
    afterEdit();
  }

  // ── pointer routing ─────────────────────────────────────────────────────
  function setCursor(c) {
    if (!hasMap()) return;
    map.getContainer().style.cursor = c || '';
  }

  function isMapContent(target) {
    if (!target || !target.closest) return false;
    if (target.closest('.leaflet-control-container, .leaflet-popup, .leaflet-control')) return false;
    return !!target.closest('.leaflet-container');
  }

  function stop(e) {
    e.stopPropagation();
    if (e.stopImmediatePropagation) e.stopImmediatePropagation();
    e.preventDefault();
  }

  function onPointerDownCapture(e) {
    // Leaflet's touch emulation listens to pointer events; keep it from
    // seeing a press this mode is handling.
    if (!S.active || e.button !== 0 || !isMapContent(e.target)) return;
    if (S.down && S.down.claimed) e.stopPropagation();
  }

  function onMouseDownCapture(e) {
    if (!S.active || S.unsavedPrompt) return;
    if (e.button !== 0 || !isMapContent(e.target)) return;
    if ((window.v2Lasso && window.v2Lasso.active) || (typeof _transformState !== 'undefined' && _transformState)) return;
    if (S.spaceDown) return;                         // Space+drag pans
    const cp = map.mouseEventToContainerPoint(e);
    const ll = map.containerPointToLatLng(cp);
    const additive = e.shiftKey || e.metaKey || e.ctrlKey;

    if (S.lassoArmed) { stop(e); startLasso(cp); return; }

    const h = hitHandle(cp);
    if (h) { stop(e); startHandleDrag(h, cp, ll, e); return; }

    const hit = hitTest(cp);
    if (hit && additive) {
      stop(e);
      const unit = unitOf(hit);
      if (isSelected(hit)) unit.forEach(l => deselectOne(l));
      else select(unit, true);
      refresh();
      return;
    }
    if ((hit && isSelected(hit)) || (!hit && insideFrame(cp))) {
      stop(e);
      // A click (no drag) on one member of a bigger selection narrows it to
      // what that click would pick on its own.
      const narrow = hit ? () => {
        const unit = unitOf(hit);
        if (unit.length < S.sel.length) select(unit, false);
      } : null;
      armMove(cp, ll, Promise.resolve(), e.altKey, narrow);
      return;
    }
    if (hit) {
      stop(e);
      armMove(cp, ll, select(unitOf(hit), false), e.altKey);
      return;
    }
    if (e.shiftKey) { stop(e); startBox(cp); return; }
    // Empty map: let Leaflet pan; a click without a drag clears the selection.
    S.down = { kind: 'empty', start: cp, claimed: false };
    document.addEventListener('mouseup', onEmptyUp, true);
  }

  function onEmptyUp(e) {
    document.removeEventListener('mouseup', onEmptyUp, true);
    const d = S.down;
    S.down = null;
    if (!d || d.kind !== 'empty' || !hasMap()) return;
    const cp = map.mouseEventToContainerPoint(e);
    if (cp.distanceTo(d.start) < DRAG_PX && S.sel.length) clearSelection();
  }

  function onClickCapture(e) {
    // Popups, annotation selection and draw clicks stay paused in this mode.
    if (!S.active || !isMapContent(e.target)) return;
    stop(e);
  }

  function onDblClickCapture(e) {
    if (!S.active || !isMapContent(e.target)) return;
    const cp = map.mouseEventToContainerPoint(e);
    const hit = hitTest(cp);
    if (!hit) return;                                // empty map: normal double-click zoom
    stop(e);
    // Double-click on a lone selected line inserts a vertex there.
    if (S.sel.length === 1 && S.sel[0] === hit && isLine(hit)) insertVertex(hit, cp);
  }

  function armMove(cp, ll, ready, rotate, onClickOnly) {
    const down = { kind: 'armed', start: cp, startLL: ll, claimed: true, up: false, began: false };
    S.down = down;
    const onMove = (ev) => {
      const p = map.mouseEventToContainerPoint(ev);
      if (down.began || p.distanceTo(cp) < DRAG_PX) return;
      down.began = true;
      document.removeEventListener('mousemove', onMove, true);
      ready.then(() => {
        if (down.up || S.down !== down) return;
        beginMove(ll, rotate);
      });
    };
    const onUp = () => {
      down.up = true;
      document.removeEventListener('mousemove', onMove, true);
      document.removeEventListener('mouseup', onUp, true);
      if (S.down === down) S.down = null;
      if (!down.began && onClickOnly) onClickOnly();
    };
    document.addEventListener('mousemove', onMove, true);
    document.addEventListener('mouseup', onUp, true);
  }

  function beginMove(startLL, rotate) {
    const layers = selectionLayersForEdit();
    const items = sessionItemsFor(layers);
    if (!items.length) return;
    hideHover();
    _beginTransform(rotate ? 'rotateSelection' : 'moveSelection', null, null, null, null, startLL, {
      items, quiet: true,
      centroid: S.frame ? S.frame.centre : null,
      extraVisuals: S.visuals.slice(),
      onEnd: () => { hideReadout(); afterEdit(); },
    });
    showReadout(rotate ? '↻ Rotating…' : 'Moving…');
  }

  // Handle drags: rotate knob, segment edges, line vertices.
  function startHandleDrag(h, cp, ll, e) {
    const layers = selectionLayersForEdit();
    if (!layers.length || !S.frame) return;
    if (h.kind === 'rotate') {
      const items = sessionItemsFor(layers);
      const centre = S.frame.centre;
      const cc = map.latLngToContainerPoint(centre);
      const a0 = Math.atan2(cp.y - cc.y, cp.x - cc.x);
      const start0 = bearingOf(S.frame);
      _beginTransform('rotateSelection', null, null, null, null, ll, {
        items, quiet: true, centroid: centre, extraVisuals: S.visuals.slice(),
        onEnd: () => { document.removeEventListener('mousemove', onRotMove, true); hideReadout(); afterEdit(); },
      });
      const onRotMove = (ev) => {
        const p = map.mouseEventToContainerPoint(ev);
        const deg = (Math.atan2(p.y - cc.y, p.x - cc.x) - a0) / RAD;
        let b = (start0 + deg) % 360; if (b < 0) b += 360;
        showReadout(`↻ ${deg >= 0 ? '+' : ''}${deg.toFixed(1)}°  ·  bearing ${b.toFixed(0)}°`);
      };
      document.addEventListener('mousemove', onRotMove, true);
      showReadout('↻ 0.0°');
      return;
    }
    const layer = h.kind === 'edge' ? S.frame.layer : layers[0];
    _overlayPushUndo([layer]);
    const draggingWas = map.dragging.enabled();
    map.dragging.disable();
    let raf = null, last = null;
    const apply = () => {
      raf = null;
      if (!last) return;
      const p = map.mouseEventToContainerPoint(last);
      const pl = map.containerPointToLatLng(p);
      if (h.kind === 'edge') {
        const f = _segmentRectFrame(layer);
        if (!f) return;
        const q = f.toXY(pl);
        const rel = { x: q.x - f.centre.x, y: q.y - f.centre.y };
        const shift = last.shiftKey;
        if (h.axis === 'u') {
          const d = rel.x * f.u.x + rel.y * f.u.y;
          let len, anchor = null;
          if (shift) { anchor = h.edge === 'end' ? 'start' : 'end'; len = h.edge === 'end' ? d + f.length / 2 : f.length / 2 - d; }
          else len = 2 * Math.abs(d);
          _setSegmentRectSize(layer, null, Math.max(0.1, len), anchor);
        } else {
          const d = rel.x * f.p.x + rel.y * f.p.y;
          let wid, anchor = null;
          if (shift) { anchor = h.edge === 'plus' ? 'minus' : 'plus'; wid = h.edge === 'plus' ? d + f.width / 2 : f.width / 2 - d; }
          else wid = 2 * Math.abs(d);
          _setSegmentRectSize(layer, Math.max(0.1, wid), null, anchor);
        }
        const m = _overlaySizeMetrics(layer);
        if (m) showReadout(_formatOverlaySize(m));
      } else if (h.kind === 'vertex') {
        const pts = layer.getLatLngs().slice();
        pts[h.index] = pl;
        layer.setLatLngs(pts);
        if (typeof _resyncEditingLatLngs === 'function') _resyncEditingLatLngs(layer);
        const m = _overlaySizeMetrics(layer);
        if (m) showReadout(_formatOverlaySize(m));
      }
      drawFrame();
    };
    const onMove = (ev) => { last = ev; if (raf == null) raf = requestAnimationFrame(apply); };
    const onUp = () => {
      document.removeEventListener('mousemove', onMove, true);
      document.removeEventListener('mouseup', onUp, true);
      if (raf != null) { cancelAnimationFrame(raf); apply(); }
      if (draggingWas) map.dragging.enable();
      S.down = null;
      if (h.kind === 'vertex') _refreshSizePropsFromGeometry(layer);
      hideReadout();
      afterEdit();
    };
    S.down = { kind: 'handle', claimed: true };
    document.addEventListener('mousemove', onMove, true);
    document.addEventListener('mouseup', onUp, true);
    const m = _overlaySizeMetrics(layer);
    if (m) showReadout(_formatOverlaySize(m));
  }

  function insertVertex(layer, cp) {
    const pts = layer.getLatLngs();
    if (!pts.length || typeof pts[0].lat !== 'number') return;
    const px = pts.map(ll => map.latLngToContainerPoint(ll));
    let best = null;
    for (let i = 1; i < px.length; i++) {
      const r = distPtSeg(cp, px[i - 1], px[i]);
      if (!best || r.d < best.d) best = Object.assign({ i }, r);
    }
    if (!best || best.d > 14) return;
    _overlayPushUndo([layer]);
    const next = pts.slice();
    next.splice(best.i, 0, map.containerPointToLatLng(L.point(best.x, best.y)));
    layer.setLatLngs(next);
    if (typeof _resyncEditingLatLngs === 'function') _resyncEditingLatLngs(layer);
    _refreshSizePropsFromGeometry(layer);
    afterEdit();
    status('Point added — drag it to reshape the line', 'info');
  }

  // Box (Shift+drag) and freehand lasso selection.
  function startBox(cp) { startArea(cp, 'box'); }
  function startLasso(cp) { startArea(cp, 'lasso'); }

  function startArea(cp, mode) {
    const pts = [cp];
    let shape = null;
    const draggingWas = map.dragging.enabled();
    map.dragging.disable();
    S.down = { kind: mode, claimed: true };
    const ring = (cur) => mode === 'box'
      ? [cp, L.point(cur.x, cp.y), cur, L.point(cp.x, cur.y)]
      : pts;
    const draw = (cur) => {
      const r = ring(cur).map(p => map.containerPointToLatLng(p));
      if (r.length < 3) return;
      if (!shape) {
        shape = L.polygon(r, { pane: PANE, interactive: false, color: BLUE, weight: 1, dashArray: '4 3', fillColor: BLUE, fillOpacity: 0.08, className: 'cat-le-marquee' }).addTo(map);
      } else shape.setLatLngs(r);
    };
    const onMove = (ev) => {
      const p = map.mouseEventToContainerPoint(ev);
      if (mode === 'lasso') pts.push(p);
      draw(p);
    };
    const onUp = (ev) => {
      document.removeEventListener('mousemove', onMove, true);
      document.removeEventListener('mouseup', onUp, true);
      if (draggingWas) map.dragging.enable();
      S.down = null;
      if (shape) map.removeLayer(shape);
      const end = map.mouseEventToContainerPoint(ev);
      const poly = ring(end);
      if (mode === 'lasso') { S.lassoArmed = false; setCursor(''); }
      if (poly.length < 3 || (mode === 'box' && end.distanceTo(cp) < DRAG_PX)) { renderBar(); return; }
      const found = [];
      allFeatures().forEach(l => {
        const inside = verticesOf(l).some(v => pip(map.latLngToContainerPoint(v), poly));
        if (inside) found.push(l);
      });
      let picked = [];
      found.forEach(l => unitOf(l).forEach(u => { if (picked.indexOf(u) === -1) picked.push(u); }));
      if (!picked.length) { status('Nothing inside the selection', 'info'); renderBar(); return; }
      select(picked, ev.shiftKey || ev.metaKey || ev.ctrlKey || mode === 'box');
    };
    document.addEventListener('mousemove', onMove, true);
    document.addEventListener('mouseup', onUp, true);
  }

  // ── hover feedback ──────────────────────────────────────────────────────
  function hideHover() {
    S.hoverPaths.forEach(el => el.classList.remove('cat-le-hover'));
    S.hoverPaths = [];
  }

  function onHoverMove(e) {
    if (!S.active) return;
    S.lastMouse = e;
    if (S.hoverRaf != null) return;
    S.hoverRaf = requestAnimationFrame(() => {
      S.hoverRaf = null;
      const ev = S.lastMouse;
      if (!ev || !S.active || S.down || (typeof _transformState !== 'undefined' && _transformState)) return;
      if (!isMapContent(ev.target)) { hideHover(); return; }
      if (S.spaceDown) { setCursor('grab'); return; }
      if (S.lassoArmed) { setCursor('crosshair'); return; }
      const cp = map.mouseEventToContainerPoint(ev);
      const h = hitHandle(cp);
      hideHover();
      if (h) { setCursor(handleCursor(h)); return; }
      const hit = hitTest(cp);
      if (hit) {
        setCursor(isSelected(hit) ? 'move' : 'pointer');
        if (!isSelected(hit)) {
          unitOf(hit).forEach(l => { if (l._path) { l._path.classList.add('cat-le-hover'); S.hoverPaths.push(l._path); } });
        }
        return;
      }
      setCursor(insideFrame(cp) ? 'move' : '');
    });
  }

  function handleCursor(h) {
    if (h.kind === 'rotate') return 'grab';
    if (h.kind === 'vertex') return 'crosshair';
    const f = S.frame;
    const v = h.axis === 'u' ? f.u : f.p;
    // Screen direction of the handle's axis (y grows downward on screen).
    let a = Math.atan2(-v.y, v.x) / RAD;
    a = ((a % 180) + 180) % 180;
    if (a < 22.5 || a >= 157.5) return 'ew-resize';
    if (a < 67.5) return 'nesw-resize';
    if (a < 112.5) return 'ns-resize';
    return 'nwse-resize';
  }

  // ── keyboard ────────────────────────────────────────────────────────────
  function onKeyDown(e) {
    if (!S.active) return;
    if (S.unsavedPrompt) {
      if (e.key === 'Escape') { stop(e); S.unsavedPrompt = false; renderBar(); }
      return;
    }
    if (isTyping() || dialogOpen()) return;
    const mod = e.metaKey || e.ctrlKey;
    const k = e.key;
    if (k === 'Escape') {
      stop(e);
      if (S.down) return;
      if (S.lassoArmed) { S.lassoArmed = false; setCursor(''); renderBar(); return; }
      if (S.sel.length) { clearSelection(); return; }
      exit();
      return;
    }
    // Undo / redo always belong to the layers while this mode is on — even
    // with nothing to undo, Ctrl+Z must never fall through to the annotation
    // undo stack and silently undo an unrelated annotation.
    if (mod && (k === 'z' || k === 'Z')) {
      stop(e);
      if (e.shiftKey) doRedo(); else doUndo();
      return;
    }
    if (mod && (k === 'y' || k === 'Y')) {
      stop(e);
      doRedo();
      return;
    }
    if (k === ' ') {
      stop(e);
      if (!S.spaceDown) { S.spaceDown = true; setCursor('grab'); }
      return;
    }
    if (mod || e.altKey || !S.sel.length || S.down) return;
    const step = e.shiftKey ? 1 : 0.1;
    if (k === 'ArrowLeft') { stop(e); nudge(-step, 0); }
    else if (k === 'ArrowRight') { stop(e); nudge(step, 0); }
    else if (k === 'ArrowUp') { stop(e); nudge(0, step); }
    else if (k === 'ArrowDown') { stop(e); nudge(0, -step); }
    else if (k === '[' || k === '{') { stop(e); rotateSelection(-(e.shiftKey ? 5 : 1), 'rot'); }
    else if (k === ']' || k === '}') { stop(e); rotateSelection(e.shiftKey ? 5 : 1, 'rot'); }
  }

  function onKeyUp(e) {
    if (!S.active) return;
    if (e.key === ' ' && S.spaceDown) { S.spaceDown = false; setCursor(''); stop(e); }
  }

  // ── keep the selection honest ───────────────────────────────────────────
  function pruneSel() {
    S.sel = S.sel.filter(l => l._map && (_selectedFeatures.has(keyOf(l)) || S.pending.has(l)));
  }

  // Features that joined the session some other way (a sidebar checkbox,
  // "Select all") become part of the selection.
  function adoptNewSessionItems() {
    const s = session();
    const keys = new Set();
    if (s) s.items.forEach(it => {
      const k = keyOf(it.layer);
      keys.add(k);
      if (!S.known.has(k) && !isSelected(it.layer)) S.sel.push(it.layer);
    });
    S.pending.forEach(l => keys.add(keyOf(l)));
    S.known = keys;
  }

  function refresh() {
    if (!S.active) return;
    adoptNewSessionItems();
    pruneSel();
    // Selected = highlighted; changed-but-not-selected stays dashed only.
    const s = session();
    if (s) s.items.forEach(it => _setFeatureSelectedStyle(it.layer, isSelected(it.layer)));
    drawFrame();
    renderBar();
  }

  // ── enter / exit ────────────────────────────────────────────────────────
  function wrapStopAllDrawing() {
    const orig = window.catStopAllDrawing;
    if (typeof orig !== 'function' || orig._catLayerEditWrapped) return;
    const wrapped = function () {
      // Any drawing / measuring tool taking over the map ends this mode;
      // unsaved layer edits stay pending in the classic Save/Cancel bar.
      if (S.active && !S.entering) exit({ keepSession: true });
      return orig.apply(this, arguments);
    };
    wrapped._catLayerEditWrapped = true;
    window.catStopAllDrawing = wrapped;
  }

  function onLassoButtonCapture(e) {
    if (S.active && e.target && e.target.closest && e.target.closest('#v2LassoBtn')) exit({ keepSession: true });
  }

  function addListeners() {
    if (S.listenersOn) return;
    const c = map.getContainer();
    c.addEventListener('pointerdown', onPointerDownCapture, true);
    c.addEventListener('mousedown', onMouseDownCapture, true);
    c.addEventListener('click', onClickCapture, true);
    c.addEventListener('dblclick', onDblClickCapture, true);
    c.addEventListener('mousemove', onHoverMove, true);
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('keyup', onKeyUp, true);
    document.addEventListener('click', onLassoButtonCapture, true);
    map.on('zoomend moveend', drawFrame);
    S.listenersOn = true;
  }

  function removeListeners() {
    if (!S.listenersOn) return;
    const c = map.getContainer();
    c.removeEventListener('pointerdown', onPointerDownCapture, true);
    c.removeEventListener('mousedown', onMouseDownCapture, true);
    c.removeEventListener('click', onClickCapture, true);
    c.removeEventListener('dblclick', onDblClickCapture, true);
    c.removeEventListener('mousemove', onHoverMove, true);
    window.removeEventListener('keydown', onKeyDown, true);
    window.removeEventListener('keyup', onKeyUp, true);
    document.removeEventListener('click', onLassoButtonCapture, true);
    map.off('zoomend moveend', drawFrame);
    S.listenersOn = false;
  }

  function setToggleUi(on) {
    document.body.classList.toggle('cat-layer-edit', on);
    const btn = document.getElementById('catLayerEditToggleBtn');
    if (btn) {
      btn.setAttribute('aria-pressed', on ? 'true' : 'false');
      btn.classList.toggle('is-on', on);
      btn.textContent = on ? '✓ Editing layers' : '✏️ Edit layers';
    }
  }

  function enter() {
    if (S.active || !hasMap()) return;
    if (window.catReadOnly) { status('View-only project — layers cannot be edited', 'warning'); return; }
    if (typeof overlayLayers === 'undefined' || !Object.keys(overlayLayers).length) {
      status('No overlay layers loaded yet — create or upload transects first', 'warning');
      return;
    }
    wrapStopAllDrawing();
    S.entering = true;
    try {
      if (typeof window.catStopAllDrawing === 'function') window.catStopAllDrawing();
      if (typeof _transectDrawState !== 'undefined' && _transectDrawState && typeof cancelTransectDrawMode === 'function') cancelTransectDrawMode();
      if (window.v2Lasso && window.v2Lasso.active) window.v2Lasso.deactivate();
    } finally {
      S.entering = false;
    }
    map.closePopup();
    if (!map.getPane(PANE)) {
      map.createPane(PANE);
      map.getPane(PANE).style.zIndex = 660;
      map.getPane(PANE).style.pointerEvents = 'none';
    }
    // Leftover classic vertex editing would fight the new handles.
    const s = session();
    if (s) {
      s.items.forEach(({ layer: l }) => {
        if (l.editing && l.editing.enabled()) { l.editing.disable(); _removeStaleEditHandles(l); }
        if (l._catExitEdit) { document.removeEventListener('keydown', l._catExitEdit, true); l._catExitEdit = null; }
      });
    }
    if (typeof _closeResizePopupDom === 'function') _closeResizePopupDom();
    if (typeof _hideLiveSize === 'function') _hideLiveSize();
    const classic = document.getElementById('overlayEditBar');
    if (classic) classic.remove();

    S.active = true;
    S.sel = s ? s.items.map(it => it.layer) : [];
    S.known = new Set(S.sel.map(keyOf));
    S.pending = new Set();
    setToggleUi(true);
    addListeners();
    refresh();
    status('Edit layers on — click a transect or segment to select it. Esc to finish.', 'info');
  }

  // opts.keepSession: another tool is taking over — leave unsaved edits in
  // the classic Save/Cancel bar instead of asking.
  function exit(opts) {
    if (!S.active) return;
    opts = opts || {};
    const s = session();
    if (s && s.dirty && !opts.keepSession && !opts.force) { showUnsavedPrompt(); return; }
    S.active = false;
    S.unsavedPrompt = false;
    S.lassoArmed = false;
    S.spaceDown = false;
    removeListeners();
    hideHover();
    clearVisuals();
    S.frame = null;
    hideReadout();
    setCursor('');
    setToggleUi(false);
    const bar = document.getElementById('catLeBar');
    if (bar) bar.remove();
    S.sel = [];
    if (s && s.dirty) {
      // Pending edits: back to the classic bar, everything in the session highlighted.
      s.items.forEach(it => _setFeatureSelectedStyle(it.layer, true));
      _openOverlayEditBarDom(`✏️ ${s.items.length} feature${s.items.length > 1 ? 's' : ''} with unsaved changes — Save or Cancel`);
      status('Layer edits are still unsaved — Save or Cancel in the bar', 'warning');
    } else if (s) {
      cancelOverlayEdit();      // nothing changed: just relock what was selected
    }
  }

  function toggle() { if (S.active) exit(); else enter(); }

  window.catToggleLayerEditMode = toggle;
  window.catLayerEdit = {
    get active() { return S.active; },
    enter, exit, toggle, refresh, clearSelection,
  };
})();
