/**
 * Export page: region/year filtered multi-project data export.
 * Consumes GET /api/db/projects/filter-options, GET /api/db/projects
 * (region/year query params), and triggers a download from
 * GET /api/db/projects/export/{geojson,csv}. No chart library and no
 * external network requests — offline / gov-network constraint, same as
 * report.js.
 */
(function () {
  'use strict';

  function $(id) {
    return document.getElementById(id);
  }

  function escapeHtml(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function showError(message) {
    const el = $('exportError');
    if (el) {
      el.textContent = message;
      el.style.display = message ? 'block' : 'none';
    }
  }

  var currentProjects = [];

  function selectedProjectIds() {
    return currentProjects
      .filter(p => {
        const cb = document.getElementById('exportCb_' + p.project_id);
        return cb && cb.checked;
      })
      .map(p => p.project_id);
  }

  function updateSelectedCount() {
    const count = selectedProjectIds().length;
    const el = $('exportSelectedCount');
    if (el) el.textContent = count + ' selected';
    const selectAll = $('exportSelectAll');
    if (selectAll) selectAll.checked = count > 0 && count === currentProjects.length;
    scheduleRowOptions();
  }

  function renderProjects(projects) {
    currentProjects = projects || [];
    const tbody = $('exportProjectRows');
    const empty = $('exportEmpty');
    if (!tbody) return;

    if (!currentProjects.length) {
      tbody.innerHTML = '';
      if (empty) empty.style.display = 'block';
      updateSelectedCount();
      return;
    }
    if (empty) empty.style.display = 'none';

    tbody.innerHTML = currentProjects.map(p => `
      <tr>
        <td class="checkbox-cell">
          <input type="checkbox" id="exportCb_${p.project_id}" onchange="window._catExportUpdateCount()">
        </td>
        <td>${escapeHtml(p.project_name)}</td>
        <td>${escapeHtml(p.region) || '—'}</td>
        <td>${p.year != null ? p.year : '—'}</td>
        <td>${escapeHtml(p.owner_display_name || p.owner_username) || '—'}</td>
      </tr>
    `).join('');
    updateSelectedCount();
  }

  async function loadFilterOptions() {
    try {
      const resp = await fetch('/api/db/projects/filter-options');
      if (!resp.ok) return;
      const data = await resp.json();
      const regionSel = $('exportRegion');
      const yearSel = $('exportYear');
      if (regionSel) {
        (data.regions || []).forEach(r => {
          const opt = document.createElement('option');
          opt.value = r;
          opt.textContent = r;
          regionSel.appendChild(opt);
        });
      }
      if (yearSel) {
        (data.years || []).forEach(y => {
          const opt = document.createElement('option');
          opt.value = y;
          opt.textContent = y;
          yearSel.appendChild(opt);
        });
      }
    } catch (e) {
      console.error('Failed to load filter options:', e);
    }
  }

  async function loadProjects() {
    showError('');
    const region = $('exportRegion') ? $('exportRegion').value : '';
    const year = $('exportYear') ? $('exportYear').value : '';
    const scope = $('exportScope') ? $('exportScope').value : 'mine';

    const params = new URLSearchParams();
    params.set('limit', '500');
    params.set('scope', scope);
    if (region) params.set('region', region);
    if (year) params.set('year', year);

    try {
      const resp = await fetch('/api/db/projects?' + params.toString());
      if (!resp.ok) throw new Error('Failed to load projects (' + resp.status + ')');
      const data = await resp.json();
      renderProjects(data.projects || []);
      scheduleRowOptions();
    } catch (e) {
      console.error('Error loading projects:', e);
      showError('Failed to load projects: ' + e.message);
      renderProjects([]);
    }
  }

  // ── Report builder: columns + row filters ─────────────────────────────
  const COLS_KEY = 'cat.export.columns';
  const MODE_KEY = 'cat.export.mode';
  let catalog = [];                 // [{name, group, standard}] in output order
  let chosenCols = new Set();

  function reportMode() {
    const r = document.querySelector('input[name="rbMode"]:checked');
    return r ? r.value : 'report';
  }

  function saveColumns() {
    try {
      localStorage.setItem(COLS_KEY, JSON.stringify(Array.from(chosenCols)));
      localStorage.setItem(MODE_KEY, reportMode());
    } catch (e) { /* ignore */ }
  }

  function chosenColumnNames() {
    return catalog.filter(c => chosenCols.has(c.name)).map(c => c.name);
  }

  function setPreset(which) {
    if (which === 'standard') chosenCols = new Set(catalog.filter(c => c.standard).map(c => c.name));
    else if (which === 'all') chosenCols = new Set(catalog.map(c => c.name));
    else chosenCols = new Set();
    saveColumns();
    renderColumns();
  }

  function renderColumns() {
    const host = $('rbColumnGroups');
    if (!host) return;
    const groups = [];
    catalog.forEach(c => {
      let g = groups.find(x => x.name === c.group);
      if (!g) { g = { name: c.group, cols: [] }; groups.push(g); }
      g.cols.push(c);
    });
    host.innerHTML = groups.map((g, gi) => {
      const allOn = g.cols.every(c => chosenCols.has(c.name));
      return '<div class="rb-group"><div class="rb-group-title">' + escapeHtml(g.name) +
        '<button type="button" data-group="' + gi + '">' + (allOn ? 'None' : 'All') + '</button></div>' +
        g.cols.map(c =>
          '<label class="rb-col"><input type="checkbox" data-col="' + escapeHtml(c.name) + '"' +
          (chosenCols.has(c.name) ? ' checked' : '') + '>' + escapeHtml(c.name) +
          (c.standard ? '<span class="rb-std" title="Part of the Standard preset">std</span>' : '') + '</label>'
        ).join('') + '</div>';
    }).join('');
    host.querySelectorAll('input[data-col]').forEach(cb => {
      cb.addEventListener('change', () => {
        const name = cb.getAttribute('data-col');
        if (cb.checked) chosenCols.add(name); else chosenCols.delete(name);
        saveColumns();
        renderColumns();
      });
    });
    host.querySelectorAll('button[data-group]').forEach(btn => {
      btn.addEventListener('click', () => {
        const g = groups[Number(btn.getAttribute('data-group'))];
        const allOn = g.cols.every(c => chosenCols.has(c.name));
        g.cols.forEach(c => { if (allOn) chosenCols.delete(c.name); else chosenCols.add(c.name); });
        saveColumns();
        renderColumns();
      });
    });
    const count = $('rbColCount');
    if (count) count.textContent = chosenCols.size + ' of ' + catalog.length + ' columns';
    const body = $('rbColumnsBody');
    if (body) body.classList.toggle('rb-disabled', reportMode() !== 'report');
    updateSummary();
  }

  async function loadCatalog() {
    try {
      const resp = await fetch('/api/db/projects/export/columns');
      if (!resp.ok) throw new Error('HTTP ' + resp.status);
      const data = await resp.json();
      catalog = data.columns || [];
    } catch (e) {
      console.error('Failed to load export columns:', e);
      catalog = [];
    }
    let saved = null;
    try {
      saved = JSON.parse(localStorage.getItem(COLS_KEY) || 'null');
      const mode = localStorage.getItem(MODE_KEY);
      const radio = mode && document.querySelector('input[name="rbMode"][value="' + mode + '"]');
      if (radio) radio.checked = true;
    } catch (e) { saved = null; }
    const known = new Set(catalog.map(c => c.name));
    if (Array.isArray(saved)) chosenCols = new Set(saved.filter(n => known.has(n)));
    else chosenCols = new Set(catalog.filter(c => c.standard).map(c => c.name));
    if (!catalog.length) {
      // No catalog (older server): only the full export is possible.
      const full = document.querySelector('input[name="rbMode"][value="full"]');
      if (full) full.checked = true;
    }
    renderColumns();
  }

  const PICKS = { sites: 'rbSites', analysts: 'rbAnalysts', transects: 'rbTransects' };

  function pickedValues(id) {
    const host = $(id);
    if (!host) return [];
    return Array.from(host.querySelectorAll('input[type="checkbox"]:checked')).map(cb => cb.value);
  }

  function renderPick(id, values) {
    const host = $(id);
    if (!host) return;
    const keep = new Set(pickedValues(id));
    if (!values.length) {
      host.innerHTML = '<div class="rb-pick-empty">—</div>';
      return;
    }
    host.innerHTML = values.map(v =>
      '<label><input type="checkbox" value="' + escapeHtml(v) + '"' + (keep.has(v) ? ' checked' : '') + '>' +
      escapeHtml(v) + '</label>').join('');
    host.querySelectorAll('input').forEach(cb => cb.addEventListener('change', updateSummary));
  }

  let rowOptsTimer = null;
  let rowOptsSeq = 0;
  function scheduleRowOptions() {
    clearTimeout(rowOptsTimer);
    rowOptsTimer = setTimeout(loadRowOptions, 300);
  }

  async function loadRowOptions() {
    const params = selectionParams();
    const seq = ++rowOptsSeq;
    if (!params) {
      Object.values(PICKS).forEach(id => renderPick(id, []));
      updateSummary();
      return;
    }
    try {
      const resp = await fetch('/api/db/projects/export/row-options?' + params.toString());
      if (!resp.ok) throw new Error('HTTP ' + resp.status);
      const data = await resp.json();
      if (seq !== rowOptsSeq) return;
      Object.keys(PICKS).forEach(k => renderPick(PICKS[k], data[k] || []));
    } catch (e) {
      console.error('Failed to load row filter values:', e);
    }
    updateSummary();
  }

  function rowFilterParams(params) {
    Object.keys(PICKS).forEach(k => {
      const vals = pickedValues(PICKS[k]);
      if (vals.length) params.set(k, vals.join(','));
    });
    const ct = $('rbColonyType') ? $('rbColonyType').value : 'all';
    if (ct && ct !== 'all') params.set('colony_type', ct);
  }

  function updateSummary() {
    const el = $('rbSummary');
    if (!el) return;
    const parts = [];
    parts.push(reportMode() === 'report' ? chosenCols.size + ' report column' + (chosenCols.size === 1 ? '' : 's')
                                         : 'all stored fields');
    Object.keys(PICKS).forEach(k => {
      const n = pickedValues(PICKS[k]).length;
      if (n) parts.push(n + ' ' + k);
    });
    const ct = $('rbColonyType') ? $('rbColonyType').value : 'all';
    if (ct && ct !== 'all') parts.push($('rbColonyType').selectedOptions[0].textContent.toLowerCase());
    el.textContent = parts.join(' · ');
  }

  // Project selection (explicit ids, else region/year/scope), or null when
  // that would mean "the whole database".
  function selectionParams() {
    const ids = selectedProjectIds();
    const params = new URLSearchParams();
    if (ids.length) {
      params.set('project_ids', ids.join(','));
      return params;
    }
    const region = $('exportRegion') ? $('exportRegion').value : '';
    const year = $('exportYear') ? $('exportYear').value : '';
    const scope = $('exportScope') ? $('exportScope').value : 'mine';
    if (!region && !year && scope !== 'mine') return null;
    if (region) params.set('region', region);
    if (year) params.set('year', year);
    params.set('scope', scope);
    return params;
  }

  function buildExportUrl(format) {
    // "My projects" alone is already a meaningful, bounded filter; "All
    // projects" with nothing else set would mean "the whole database in one
    // click" and still needs a region/year (or ticked projects) to narrow it.
    const params = selectionParams();
    if (!params) return null;

    if (reportMode() === 'report') params.set('columns', chosenColumnNames().join(','));
    rowFilterParams(params);

    // CSV dates are written in the viewer's time zone (same as Activity export).
    if (format === 'csv') {
      try { params.set('tz', Intl.DateTimeFormat().resolvedOptions().timeZone || ''); } catch (e) { /* offset below */ }
      params.set('tz_offset_min', String(-new Date().getTimezoneOffset()));
    }
    return '/api/db/projects/export/' + format + '?' + params.toString();
  }

  function triggerExport(format) {
    const url = buildExportUrl(format);
    if (!url) {
      showError('Select at least one project, or set a Region/Year filter, before exporting.');
      return;
    }
    if (reportMode() === 'report' && !chosenCols.size) {
      showError('Choose at least one column (or click Standard) before exporting.');
      return;
    }
    showError('');
    // A GET to an endpoint that sends Content-Disposition: attachment
    // downloads without navigating away from this page.
    window.location.href = url;
  }

  function init() {
    loadFilterOptions();
    loadProjects();
    loadCatalog();

    document.querySelectorAll('input[name="rbMode"]').forEach(r =>
      r.addEventListener('change', () => { saveColumns(); renderColumns(); }));
    const std = $('rbPresetStandard');
    if (std) std.addEventListener('click', () => setPreset('standard'));
    const all = $('rbPresetAll');
    if (all) all.addEventListener('click', () => setPreset('all'));
    const none = $('rbPresetNone');
    if (none) none.addEventListener('click', () => setPreset('none'));
    const ct = $('rbColonyType');
    if (ct) ct.addEventListener('change', updateSummary);
    document.querySelectorAll('button[data-clear]').forEach(btn => {
      btn.addEventListener('click', () => {
        const host = $(btn.getAttribute('data-clear'));
        if (host) host.querySelectorAll('input[type="checkbox"]').forEach(cb => { cb.checked = false; });
        updateSummary();
      });
    });

    const regionSel = $('exportRegion');
    const yearSel = $('exportYear');
    const scopeSel = $('exportScope');
    if (regionSel) regionSel.addEventListener('change', loadProjects);
    if (yearSel) yearSel.addEventListener('change', loadProjects);
    if (scopeSel) scopeSel.addEventListener('change', loadProjects);

    const selectAll = $('exportSelectAll');
    if (selectAll) {
      selectAll.addEventListener('change', () => {
        currentProjects.forEach(p => {
          const cb = document.getElementById('exportCb_' + p.project_id);
          if (cb) cb.checked = selectAll.checked;
        });
        updateSelectedCount();
      });
    }

    const geojsonBtn = $('exportGeojsonBtn');
    if (geojsonBtn) geojsonBtn.addEventListener('click', () => triggerExport('geojson'));
    const csvBtn = $('exportCsvBtn');
    if (csvBtn) csvBtn.addEventListener('click', () => triggerExport('csv'));
    const gdbBtn = $('exportGdbBtn');
    if (gdbBtn) gdbBtn.addEventListener('click', () => triggerExport('gdb'));
    const gpkgBtn = $('exportGpkgBtn');
    if (gpkgBtn) gpkgBtn.addEventListener('click', () => triggerExport('gpkg'));
  }

  // Row checkboxes are rendered via innerHTML (see renderProjects), so their
  // onchange can't reach a closure — expose the count updater on window.
  window._catExportUpdateCount = updateSelectedCount;

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
