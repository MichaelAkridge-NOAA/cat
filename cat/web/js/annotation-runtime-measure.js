// Standalone measure tool: distance/area ruler independent of drawing and
// saving an annotation. Reuses Leaflet.Draw's Polyline/Polygon handlers
// directly (not through the toolbar) so the sub-meter-precision readout
// already configured in annotation-runtime-shell-init.js (L.GeometryUtil.
// readableDistance override) applies here too. The real annotation
// draw:created handler in shell-init.js checks window.catMeasureModeActive
// and bails out early so a measurement never becomes a saved annotation.
//
// v19: it used to live only at the bottom of the View menu, and the result
// was a toast that faded while the measured line vanished. Now:
//   - a 📏 ruler button on the map toolbar (Distance / Area / Clear) + Alt+M
//   - finished measurements stay on the map, labelled, until "Clear"
// Measurements are never saved, synced, exported or added to undo.
(function () {
  'use strict';
  if (window._catPopoutMode) return; // the pop-out has no map

  let handler = null;
  let kind = null; // 'distance' | 'area' | null
  let listenersWired = false;
  let measureLayer = null; // finished measurements (kept until cleared)
  let menuEl = null;

  const STYLE = { color: '#dc2626', weight: 3, opacity: 0.95, fillOpacity: 0.08, dashArray: '6 4' };

  function ringLength(latlngs, closeRing) {
    let total = 0;
    for (let i = 0; i < latlngs.length - 1; i++) {
      total += map.distance(latlngs[i], latlngs[i + 1]);
    }
    if (closeRing && latlngs.length > 2) {
      total += map.distance(latlngs[latlngs.length - 1], latlngs[0]);
    }
    return total;
  }

  function ensureMeasureLayer() {
    if (measureLayer) return measureLayer;
    if (!map.getPane('catMeasurePane')) {
      map.createPane('catMeasurePane');
      map.getPane('catMeasurePane').style.zIndex = 640; // above imagery/annotations, below popups
    }
    measureLayer = L.featureGroup().addTo(map);
    return measureLayer;
  }

  function measurementCount() {
    return measureLayer ? measureLayer.getLayers().filter(l => l.options && l.options.catMeasure).length : 0;
  }

  function updateMenuCount() {
    const n = measurementCount();
    const btn = menuEl && menuEl.querySelector('[data-act="clear"]');
    if (btn) {
      btn.disabled = n === 0;
      btn.textContent = n ? `✕ Clear measurements (${n})` : '✕ Clear measurements';
    }
  }

  function stopMeasure() {
    if (handler) {
      try { handler.disable(); } catch (_) { /* already disabled */ }
      handler = null;
    }
    kind = null;
    window.catMeasureModeActive = false;
    const btn = document.getElementById('catMeasureBtn');
    if (btn) btn.classList.remove('active');
  }

  function clearMeasurements() {
    if (measureLayer) measureLayer.clearLayers();
    updateMenuCount();
  }

  function wireListenersOnce() {
    if (listenersWired || typeof map === 'undefined' || !map || !window.L || !L.Draw) return;
    listenersWired = true;

    map.on(L.Draw.Event.CREATED, function (e) {
      if (!kind) return; // a real annotation draw, not a measurement — ignore
      const layer = e.layer;
      const latlngs = layer.getLatLngs();
      let resultText, labelText, labelAt;
      if (kind === 'area') {
        const ring = Array.isArray(latlngs[0]) ? latlngs[0] : latlngs;
        const area = L.GeometryUtil.geodesicArea(ring);
        const perimeter = ringLength(ring, true);
        labelText = `${L.GeometryUtil.readableArea(area, true)} · perimeter ${L.GeometryUtil.readableDistance(perimeter, true)}`;
        resultText = `Area: ${L.GeometryUtil.readableArea(area, true)} · Perimeter: ${L.GeometryUtil.readableDistance(perimeter, true)}`;
        labelAt = L.polygon(ring).getBounds().getCenter();
      } else {
        const d = L.GeometryUtil.readableDistance(ringLength(latlngs, false), true);
        labelText = d;
        resultText = `Distance: ${d}`;
        labelAt = latlngs[latlngs.length - 1];
      }

      // Keep it on the map with a permanent label until the user clears it.
      const group = ensureMeasureLayer();
      const shape = (kind === 'area' ? L.polygon(layer.getLatLngs(), STYLE) : L.polyline(latlngs, STYLE));
      shape.options.pane = 'catMeasurePane';
      shape.options.catMeasure = true;
      shape.options.interactive = false;
      group.addLayer(shape);
      const label = L.tooltip({
        permanent: true, direction: kind === 'area' ? 'center' : 'right', offset: kind === 'area' ? [0, 0] : [8, 0],
        className: 'cat-measure-label', pane: 'catMeasurePane'
      }).setLatLng(labelAt).setContent('📏 ' + labelText);
      group.addLayer(label);

      if (typeof showStatus === 'function') showStatus('📏 ' + resultText + ' — stays on the map until you clear it (📏 → Clear)', 'success');
      stopMeasure();
      updateMenuCount();
    });

    // Covers Escape / toolbar cancel of the ad-hoc handler itself.
    map.on(L.Draw.Event.DRAWSTOP, function () {
      if (kind) stopMeasure();
    });
  }

  function startMeasure(newKind) {
    if (typeof map === 'undefined' || !map || !window.L || !L.Draw) return;
    if (window.v2BulkMode && window.v2BulkMode.enabled) {
      if (typeof showStatus === 'function') showStatus('Exit Bulk Draw mode before measuring.', 'warning');
      return;
    }
    wireListenersOnce();
    if (typeof window.catStopAllDrawing === 'function') window.catStopAllDrawing();
    stopMeasure();
    hideMenu();
    kind = newKind;
    window.catMeasureModeActive = true;
    const HandlerCtor = kind === 'area' ? L.Draw.Polygon : L.Draw.Polyline;
    handler = new HandlerCtor(map, {
      shapeOptions: STYLE,
      metric: true,
      showLength: true,
      showArea: kind === 'area',
      allowIntersection: true
    });
    handler.enable();
    const btn = document.getElementById('catMeasureBtn');
    if (btn) btn.classList.add('active');
    if (typeof showStatus === 'function') {
      showStatus(kind === 'area'
        ? '📐 Click to trace an area, click the first point (or double-click) to finish, Esc to cancel. Not saved.'
        : '📏 Click points along the distance, double-click to finish, Esc to cancel. Not saved.', 'info');
    }
  }

  // ── Map toolbar control: 📏 with a small Distance / Area / Clear menu ──
  function hideMenu() { if (menuEl) menuEl.style.display = 'none'; }
  function toggleMenu() {
    if (!menuEl) return;
    const show = menuEl.style.display === 'none';
    menuEl.style.display = show ? 'block' : 'none';
    if (show) updateMenuCount();
  }

  function addToolbarControl() {
    if (document.getElementById('catMeasureBtn')) return;
    const Ctl = L.Control.extend({
      options: { position: 'topright' },
      onAdd: function () {
        const wrap = L.DomUtil.create('div', 'leaflet-bar cat-measure-control');
        wrap.innerHTML =
          '<a href="#" id="catMeasureBtn" role="button" title="Measure distance or area (Alt+M) — not saved" aria-label="Measure">📏</a>' +
          '<div class="cat-measure-menu" style="display:none;">' +
            '<button type="button" data-act="distance">📏 Measure distance</button>' +
            '<button type="button" data-act="area">📐 Measure area</button>' +
            '<button type="button" data-act="clear" disabled>✕ Clear measurements</button>' +
            '<div class="cat-measure-hint">Alt+M · not saved</div>' +
          '</div>';
        menuEl = wrap.querySelector('.cat-measure-menu');
        L.DomEvent.disableClickPropagation(wrap);
        L.DomEvent.disableScrollPropagation(wrap);
        wrap.querySelector('#catMeasureBtn').addEventListener('click', function (e) {
          e.preventDefault();
          if (kind) { stopMeasure(); return; } // second click cancels an active measure
          toggleMenu();
        });
        menuEl.addEventListener('click', function (e) {
          const act = e.target.closest('button') && e.target.closest('button').dataset.act;
          if (act === 'distance') startMeasure('distance');
          else if (act === 'area') startMeasure('area');
          else if (act === 'clear') { clearMeasurements(); hideMenu(); }
        });
        document.addEventListener('click', function (e) { if (!wrap.contains(e.target)) hideMenu(); });
        return wrap;
      }
    });
    map.addControl(new Ctl());
  }

  // Alt+M opens the ruler menu (ignored while typing in a field).
  document.addEventListener('keydown', function (e) {
    if (!e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
    if ((e.key || '').toLowerCase() !== 'm' && e.code !== 'KeyM') return;
    const t = e.target;
    if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
    if (typeof map === 'undefined' || !map || !map.getContainer || !map.getContainer()) return;
    e.preventDefault();
    if (kind) { stopMeasure(); return; }
    if (menuEl) toggleMenu(); else startMeasure('distance');
  });

  // The map is created by shell-init after this script loads.
  const _wait = setInterval(function () {
    if (typeof map === 'undefined' || !map || !window.L || !L.Draw || !L.Control || typeof map.addControl !== 'function' || !map.getContainer || !map.getContainer()) return;
    clearInterval(_wait);
    try { addToolbarControl(); wireListenersOnce(); } catch (e) { console.warn('Measure control not added:', e); }
  }, 300);
  setTimeout(function () { clearInterval(_wait); }, 60000);

  window.catStartMeasureDistance = function () { startMeasure('distance'); };
  window.catStartMeasureArea = function () { startMeasure('area'); };
  window.catCancelMeasure = stopMeasure;
  window.catClearMeasurements = clearMeasurements;
})();
