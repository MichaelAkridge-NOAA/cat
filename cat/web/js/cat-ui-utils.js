/* ================================================
   CAT - UI Utilities
   Styled confirm modal, keyboard shortcuts overlay,
   map view persistence, field validation helpers
   ================================================ */

// ─── Styled Confirm Modal ───────────────────────────────────────────────────
// Drop-in async replacement for window.confirm()
// Usage:  const ok = await catConfirm('Delete this?');
//         const ok = await catConfirm('Really delete?', { danger: true, ok: 'Delete' });

(function () {
  // Inject modal HTML once
  const _modalHTML = `
    <div id="catConfirmOverlay" style="
      display:none; position:fixed; inset:0; z-index:12000;
      background:rgba(0,0,0,0.5); align-items:center; justify-content:center;">
      <div style="
        background:#fff; border-radius:10px; box-shadow:0 8px 30px rgba(0,0,0,0.25);
        max-width:420px; width:92%; padding:0; overflow:hidden;">
        <div id="catConfirmBody" style="padding:22px 24px 14px; font-size:14px; line-height:1.5; color:#333;"></div>
        <div style="display:flex; justify-content:flex-end; gap:8px; padding:12px 20px 16px; border-top:1px solid #eee;">
          <button id="catConfirmCancel" style="
            padding:7px 18px; border:1px solid #d1d5db; border-radius:6px; background:#fff;
            color:#374151; font-size:13px; cursor:pointer;">Cancel</button>
          <button id="catConfirmOk" style="
            padding:7px 18px; border:none; border-radius:6px; color:#fff;
            font-size:13px; font-weight:600; cursor:pointer;">OK</button>
        </div>
      </div>
    </div>`;

  document.addEventListener('DOMContentLoaded', () => {
    document.body.insertAdjacentHTML('beforeend', _modalHTML);
  });

  window.catConfirm = function (message, opts = {}) {
    return new Promise(resolve => {
      const overlay = document.getElementById('catConfirmOverlay');
      const body = document.getElementById('catConfirmBody');
      const okBtn = document.getElementById('catConfirmOk');
      const cancelBtn = document.getElementById('catConfirmCancel');
      if (!overlay) { resolve(confirm(message)); return; } // fallback

      body.textContent = '';
      // Support multiline with \n
      message.split('\n').forEach((line, i) => {
        if (i > 0) body.appendChild(document.createElement('br'));
        body.appendChild(document.createTextNode(line));
      });

      okBtn.textContent = opts.ok || 'OK';
      cancelBtn.textContent = opts.cancel || 'Cancel';
      okBtn.style.background = opts.danger ? '#dc2626' : '#667eea';

      overlay.style.display = 'flex';
      okBtn.focus();

      function cleanup(result) {
        overlay.style.display = 'none';
        okBtn.removeEventListener('click', onOk);
        cancelBtn.removeEventListener('click', onCancel);
        // Must match the capture flag it was added with, or it is never
        // removed: every later Enter/Escape on the page was swallowed and
        // could resolve/close a newer confirm dialog.
        document.removeEventListener('keydown', onKey, { capture: true });
        resolve(result);
      }
      function onOk() { cleanup(true); }
      function onCancel() { cleanup(false); }
      function onKey(e) {
        if (e.key === 'Escape') { e.stopPropagation(); onCancel(); }
        if (e.key === 'Enter') { e.stopPropagation(); onOk(); }
      }
      okBtn.addEventListener('click', onOk);
      cancelBtn.addEventListener('click', onCancel);
      document.addEventListener('keydown', onKey, { capture: true });
    });
  };
})();


// ─── Species Color Map ─────────────────────────────────────────────────────
// Assigns a consistent, distinct color to each species code.
// Colors are visually distinct on both light and dark map backgrounds.
(function () {
  // 20 hand-picked colors that are distinguishable on satellite imagery
  const PALETTE = [
    '#e6194b', '#3cb44b', '#4363d8', '#f58231', '#42d4f4',
    '#f032e6', '#bfef45', '#fabed4', '#469990', '#dcbeff',
    '#9A6324', '#fffac8', '#800000', '#aaffc3', '#000075',
    '#a9a9a9', '#e6beff', '#ffd8b1', '#ffe119', '#00b4d8',
  ];
  const map = {};   // spcode → color
  let nextIdx = 0;

  /**
   * Get a consistent color for a species code.
   * Same species always returns the same color within a session.
   * @param {string} spcode - Species code (case-insensitive)
   * @returns {string} Hex color
   */
  window.catSpeciesColor = function (spcode) {
    if (!spcode || spcode === '-' || spcode === 'Unknown' || spcode === 'Line' || spcode === 'Ann') return '#667eea'; // default purple
    const key = spcode.toUpperCase().trim();
    if (!key) return '#667eea';
    if (!map[key]) {
      map[key] = PALETTE[nextIdx % PALETTE.length];
      nextIdx++;
    }
    return map[key];
  };

  /** Get the full species→color map (for legend rendering) */
  window.catSpeciesColorMap = function () {
    return { ...map };
  };

  /** Reset the color assignments (call when loading a new project) */
  window.catSpeciesColorReset = function () {
    Object.keys(map).forEach(k => delete map[k]);
    nextIdx = 0;
  };
})();


// ─── Keyboard Shortcuts Overlay ─────────────────────────────────────────────
// Press "?" (when no input focused) to show all shortcuts

(function () {
  const SHORTCUTS = [
    // Drawing
    ['D',          'Activate line (polyline) tool'],
    ['P',          'Activate polygon tool'],
    ['R',          'Activate rectangle tool'],
    ['Ctrl+S',     'Save annotation'],
    ['Escape',     'Cancel drawing / discard unsaved annotation'],
    ['Backspace',  'Undo last vertex while drawing'],
    // Edit
    ['Ctrl+Z',     'Undo last annotation'],
    ['Ctrl+Shift+Z','Redo'],
    ['Delete',     'Delete selected annotation (in edit mode)'],
    // Table
    ['Arrow keys', 'Navigate table cells'],
    ['Enter',      'Move down in table / confirm edit'],
    ['Tab',        'Move right in table'],
    ['Dbl-click',  'Edit a table cell inline'],
    ['Ctrl+C / V', 'Copy / paste table cells'],
    ['Ctrl+D',     'Duplicate cell value down'],
    // General
    ['?',          'Show this shortcuts panel'],
  ];

  const overlayId = 'catShortcutsOverlay';

  // Group shortcuts by section for cleaner display
  const SECTIONS = [
    { label: 'Drawing', keys: SHORTCUTS.slice(0, 6) },
    { label: 'Edit',    keys: SHORTCUTS.slice(6, 9) },
    { label: 'Table',   keys: SHORTCUTS.slice(9, 14) },
    { label: 'General', keys: SHORTCUTS.slice(14) },
  ];

  function buildOverlay() {
    const div = document.createElement('div');
    div.id = overlayId;
    div.style.cssText = 'display:none;position:fixed;inset:0;z-index:13000;background:rgba(0,0,0,0.55);align-items:center;justify-content:center;';
    const rows = SECTIONS.map(s =>
      `<tr><td colspan="2" style="padding:10px 0 4px;font-size:10px;font-weight:700;color:#667eea;text-transform:uppercase;letter-spacing:0.5px;">${s.label}</td></tr>` +
      s.keys.map(([key, desc]) => `
        <tr>
          <td style="padding:4px 12px 4px 0;white-space:nowrap;">
            <kbd style="background:#f3f4f6;padding:2px 7px;border-radius:4px;border:1px solid #d1d5db;font-size:12px;font-family:monospace;">${key}</kbd>
          </td>
          <td style="padding:4px 0;font-size:13px;color:#555;">${desc}</td>
        </tr>`).join('')
    ).join('');
    div.innerHTML = `
      <div style="background:#fff;border-radius:10px;box-shadow:0 8px 30px rgba(0,0,0,0.25);max-width:420px;width:92%;padding:0;overflow:hidden;">
        <div style="padding:16px 22px 10px;border-bottom:2px solid #667eea;display:flex;justify-content:space-between;align-items:center;">
          <h3 style="margin:0;font-size:16px;color:#333;">Keyboard Shortcuts</h3>
          <button id="catShortcutsClose" style="background:none;border:none;font-size:20px;cursor:pointer;color:#666;">&times;</button>
        </div>
        <div style="padding:14px 22px 18px;max-height:70vh;overflow-y:auto;">
          <table style="width:100%;border-collapse:collapse;">
            ${rows}
          </table>
        </div>
      </div>`;
    document.body.appendChild(div);
    document.getElementById('catShortcutsClose').onclick = () => { div.style.display = 'none'; };
    div.onclick = (e) => { if (e.target === div) div.style.display = 'none'; };
    return div;
  }

  function toggleShortcuts() {
    let overlay = document.getElementById(overlayId) || buildOverlay();
    overlay.style.display = overlay.style.display === 'flex' ? 'none' : 'flex';
  }

  // Expose globally so navbar dropdown can call it
  window.catShowShortcuts = toggleShortcuts;

  document.addEventListener('keydown', (e) => {
    const tag = (e.target.tagName || '').toLowerCase();
    if (tag === 'input' || tag === 'textarea' || tag === 'select' || e.target.isContentEditable) return;
    if (e.key !== '?') return;
    e.preventDefault();
    toggleShortcuts();
  });
})();


// ─── Map View Persistence (sessionStorage) ──────────────────────────────────
// Saves zoom + center after each moveend; restores on map init if available.

(function () {
  const KEY = 'cat_mapView';

  window.catMapSaveView = function (map) {
    if (!map) return;
    map.on('moveend', () => {
      const c = map.getCenter();
      sessionStorage.setItem(KEY, JSON.stringify({
        lat: c.lat, lng: c.lng, zoom: map.getZoom()
      }));
    });
  };

  window.catMapRestoreView = function (map) {
    try {
      const saved = JSON.parse(sessionStorage.getItem(KEY));
      if (saved && saved.lat !== undefined) {
        map.setView([saved.lat, saved.lng], saved.zoom);
        return true;
      }
    } catch (_) {}
    return false;
  };
})();


// ─── Field-Level Validation ─────────────────────────────────────────────────
// Highlights required fields that are empty and returns true if all valid.

window.catValidateRequired = function (fieldIds) {
  let allValid = true;
  fieldIds.forEach(id => {
    const el = document.getElementById(id);
    if (!el) return;
    const val = el.value ? el.value.trim() : '';
    if (!val) {
      el.style.border = '2px solid #dc2626';
      el.style.boxShadow = '0 0 0 2px rgba(220,38,38,0.15)';
      allValid = false;
      // Clear on next input
      const clearErr = () => { el.style.border = ''; el.style.boxShadow = ''; el.removeEventListener('input', clearErr); };
      el.addEventListener('input', clearErr);
    }
  });
  return allValid;
};


// ─── Overlay State Persistence (localStorage) ───────────────────────────────

(function () {
  const KEY = 'cat_overlayState';

  window.catSaveOverlayState = function (layerId, opacity, visible) {
    try {
      const state = JSON.parse(localStorage.getItem(KEY) || '{}');
      state[layerId] = { opacity, visible };
      localStorage.setItem(KEY, JSON.stringify(state));
    } catch (_) {}
  };

  window.catGetOverlayState = function (layerId) {
    try {
      const state = JSON.parse(localStorage.getItem(KEY) || '{}');
      return state[layerId] || null;
    } catch (_) { return null; }
  };
})();


// ─── Table Sort Persistence (localStorage) ──────────────────────────────────

(function () {
  const KEY = 'cat_tableSort';

  window.catSaveTableSort = function (column, direction) {
    try { localStorage.setItem(KEY, JSON.stringify({ column, direction })); } catch (_) {}
  };

  window.catGetTableSort = function () {
    try { return JSON.parse(localStorage.getItem(KEY)); } catch (_) { return null; }
  };
})();


// ─── Uniform API fetch error handling ───────────────────────────────────────
// fetch() with uniform failure UX: toast + loading-overlay dismissal.
// Rethrows so call sites keep control flow. `context` names the action
// for the user, e.g. "Saving annotation".
// (window._catToast is defined in annotation-runtime-navbar.js and is the
// app's real toast function; window.showStatus is an alias for it.)

async function catFetch(url, options, context) {
  const label = context || 'Request';
  let resp;
  try {
    resp = await fetch(url, options);
  } catch (err) {
    _catFetchFail(label, 'network error — is the server reachable?');
    throw err;
  }
  if (!resp.ok) {
    let detail = resp.statusText;
    try {
      const body = await resp.clone().json();
      if (body && body.detail) detail = String(body.detail);
    } catch (_) { /* non-JSON body */ }
    _catFetchFail(label, detail + ' (HTTP ' + resp.status + ')');
    throw new Error(label + ' failed: ' + detail);
  }
  return resp;
}

function _catFetchFail(label, detail) {
  const overlay = document.getElementById('fullLoadingOverlay');
  if (overlay) overlay.style.display = 'none';
  if (typeof window._catToast === 'function') {
    window._catToast(label + ' failed: ' + detail, 'error');
  }
}
window.catFetch = catFetch;


// ─── Minimap ────────────────────────────────────────────────────────────────
// Lightweight overview minimap showing current viewport on a zoomed-out view.
// Call catInitMinimap(mainMap) after the main map is ready.

(function () {
  let miniMap = null;
  let viewRect = null;

  window.catInitMinimap = function (mainMap) {
    if (!mainMap || !L) return;

    // Experiment (annotation-layout-experiment branch): this used to float
    // over the map's bottom-left corner, which is exactly where the
    // float-mode annotation form sits most of the time -- and raising its
    // z-index above the form to compensate still risked covering a form
    // field. It now lives inside the Map Layers panel's own "Overview"
    // section (annotation.html) instead, so it only ever competes for
    // space the user opened on purpose, not a corner of the map itself.
    const container = document.getElementById('catMinimapContainer');
    if (!container) return;

    // The panel starts hidden/collapsed, so this container can be 0x0 when
    // the Leaflet map below is created -- Leaflet bakes in whatever size it
    // measures at construction time. Re-measure whenever the container's
    // actual size changes (panel opened, section expanded, sidebar
    // resized). Debounced since the CSS collapse is a 0.3s max-height
    // transition, not an instant flip -- no need to invalidate every frame.
    if (window.ResizeObserver) {
      let debounce = null;
      new ResizeObserver(function () {
        clearTimeout(debounce);
        debounce = setTimeout(function () {
          if (miniMap) miniMap.invalidateSize();
        }, 200);
      }).observe(container);
    }

    // Create mini Leaflet map (no controls)
    miniMap = L.map(container, {
      zoomControl: false,
      attributionControl: false,
      dragging: false,
      scrollWheelZoom: false,
      doubleClickZoom: false,
      boxZoom: false,
      keyboard: false,
      tap: false,
      touchZoom: false
    }).setView(mainMap.getCenter(), Math.max(mainMap.getZoom() - 5, 0));

    // Offline-safe minimap background: mirror same-origin COG tile layers
    // from the main map instead of an external basemap (gov networks).
    // url -> mirrored layer, so a mirror can be removed when its main-map layer
    // is removed. Without that, every COG settings change (each one a new tile
    // URL) left the previous mirror stacked on the minimap forever.
    const _miniMirrors = new Map();
    const _miniBaseUrls = { has: (u) => _miniMirrors.has(u), add: () => {} };
    function _unmirrorTileLayer(lyr) {
      if (!(lyr instanceof L.TileLayer) || !lyr._url) return;
      const mirror = _miniMirrors.get(lyr._url);
      if (mirror) {
        try { miniMap.removeLayer(mirror); } catch (err) { /* already gone */ }
        _miniMirrors.delete(lyr._url);
      }
    }
    function _mirrorTileLayer(lyr) {
      if (lyr instanceof L.TileLayer && lyr._url && lyr._url.indexOf('/tiles/') !== -1
          && !_miniBaseUrls.has(lyr._url)) {
        // The main map's custom panes (cogProjectPane, demPane, ...) don't
        // exist on the minimap; a layer pointing at a missing pane throws in
        // onAdd. That throw happens inside the main map's 'layeradd' event, so
        // it also aborted the main layer's own load. Use the default pane here,
        // and never let a minimap failure break the main map.
        const opts = Object.assign({}, lyr.options, { attribution: '' });
        delete opts.pane;
        try {
          const mirror = L.tileLayer(lyr._url, opts).addTo(miniMap);
          _miniMirrors.set(lyr._url, mirror);
        } catch (err) {
          console.warn('Minimap could not mirror tile layer:', err);
        }
      }
    }
    mainMap.eachLayer(_mirrorTileLayer);
    mainMap.on('layeradd', function (e) { _mirrorTileLayer(e.layer); });
    mainMap.on('layerremove', function (e) { _unmirrorTileLayer(e.layer); });

    // Viewport rectangle
    viewRect = L.rectangle(mainMap.getBounds(), {
      color: '#667eea', weight: 2, fillOpacity: 0.15, interactive: false
    }).addTo(miniMap);

    // Sync minimap when main map moves
    function syncMinimap() {
      const bounds = mainMap.getBounds();
      viewRect.setBounds(bounds);
      // Keep minimap centered on main view, zoomed out
      const targetZoom = Math.max(mainMap.getZoom() - 5, 0);
      miniMap.setView(mainMap.getCenter(), targetZoom, { animate: false });
    }

    mainMap.on('moveend zoomend', syncMinimap);

    // Click on minimap to pan main map
    miniMap.on('click', function (e) {
      mainMap.panTo(e.latlng);
    });
  };
})();

// ─── Line length ───────────────────────────────────────────────────────────
// Geodesic length in metres of a LineString / MultiLineString GeoJSON
// geometry (or Feature), rounded to 3 dp. null for any other type. Used at
// create time AND after every geometry edit so line_length_m never goes stale.
window.computeLineLengthM = function (geometry) {
  const g = geometry && geometry.type === 'Feature' ? geometry.geometry : geometry;
  if (!g || !g.coordinates || typeof L === 'undefined') return null;
  const lineLen = coords => {
    let m = 0;
    for (let i = 0; i < coords.length - 1; i++) {
      m += L.latLng(coords[i][1], coords[i][0]).distanceTo(L.latLng(coords[i + 1][1], coords[i + 1][0]));
    }
    return m;
  };
  let meters;
  if (g.type === 'LineString') {
    if (g.coordinates.length < 2) return null;
    meters = lineLen(g.coordinates);
  } else if (g.type === 'MultiLineString') {
    meters = g.coordinates.reduce((sum, c) => sum + (c && c.length >= 2 ? lineLen(c) : 0), 0);
  } else {
    return null;
  }
  return parseFloat(meters.toFixed(3));
};
