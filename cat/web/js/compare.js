// Team-lead compare view: several projects from one site layered on a single
// map, coloured by annotator / species / project, one line style per project,
// with optional labels and the projects' transect/segment layers. Read-only.
(function () {
  'use strict';

  const API = window.location.origin + '/api/db';

  // Same palette + hash as annotation-runtime-symbology.js, so an annotator
  // has the same colour here as with "Color by Annotator" on the map page.
  const PALETTE = [
    '#e6194b', '#3cb44b', '#4363d8', '#f58231', '#911eb4',
    '#46f0f0', '#f032e6', '#bcf60c', '#008080', '#9a6324',
    '#800000', '#808000', '#000075', '#e6beff', '#fabebe',
    '#ffd8b1', '#aaffc3', '#ffe119', '#1f77b4', '#d62728',
    '#2ca02c', '#8c564b', '#17becf', '#7f7f7f'
  ];
  function colorFor(value) {
    const key = String(value || '').trim().toUpperCase();
    let h = 2166136261;
    for (let i = 0; i < key.length; i++) { h ^= key.charCodeAt(i); h = Math.imul(h, 16777619) >>> 0; }
    return PALETTE[h % PALETTE.length];
  }
  const NO_SPECIES = '(no species)';
  const NO_SPECIES_COLOR = '#667eea'; // the annotation page's colour for "no species yet"
  // One stroke pattern per project (cycled), so overlapping projects stay
  // distinguishable even when the same person annotated both.
  const DASHES = [null, '10 6', '2 6', '14 4 2 4', '6 3'];
  // Overlay colours when a layer has none saved (same as the annotation page's badges).
  const OVERLAY_TYPE_COLORS = { transect: '#ff8c00', segment: '#1e90ff' };
  // Labels are DOM elements; drawing thousands at once makes panning crawl.
  // Only what is on screen is labelled, up to this many.
  const LABEL_CAP = 600;

  const map = L.map('cmpMap', { zoomControl: true, maxZoom: 2000 }).setView([0, 0], 2);
  map.createPane('imagery').style.zIndex = 250;
  map.createPane('overlays').style.zIndex = 350;      // transects/segments, under annotations
  const labelPane = map.createPane('cmpLabels');
  labelPane.style.zIndex = 650;
  labelPane.style.pointerEvents = 'none';
  const labelLayer = L.layerGroup().addTo(map);

  const state = {
    site: '',
    projects: [],                 // from /compare/site-projects
    selected: new Set(),          // project ids shown
    hiddenAnnotators: new Set(),  // annotator names hidden
    hiddenSpecies: new Set(),     // species codes hidden
    layers: new Map(),            // project id -> L.GeoJSON
    tab: 'map',                   // 'map' | 'attributes'
    attrSort: { key: null, dir: 1 },
    features: new Map(),          // project id -> features (cached)
    overlayMeta: new Map(),       // project id -> overlay layer rows
    overlayOn: new Set(),         // overlay layer ids shown
    overlayLayers: new Map(),     // overlay layer id -> L.GeoJSON
    overlayFeatures: new Map(),   // overlay layer id -> features (cached)
    colorBy: 'annotator',
    showLabels: false,
    labelMode: 'species_id',
    lineWidth: 4,
    imagery: null
  };

  const $ = (id) => document.getElementById(id);
  const esc = (v) => String(v == null ? '' : v).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const status = (msg) => { $('cmpStatus').textContent = msg || ''; };

  async function getJson(url) {
    const resp = await fetch(url, { credentials: 'same-origin' });
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    return resp.json();
  }

  function annotatorOf(props) {
    return props.creator_display_name || props.created_by || props.analyst || 'Unknown';
  }
  function speciesOf(props) {
    const sp = props.spcode || props.SPCODE || props.species_code || props.SPECIES_CODE || '';
    return String(sp).trim().toUpperCase() || NO_SPECIES;
  }
  function speciesColor(sp) { return sp === NO_SPECIES ? NO_SPECIES_COLOR : colorFor(sp); }
  function projectIndex(pid) { return state.projects.findIndex(p => p.project_id === pid); }
  function projectColor(idx) { return PALETTE[Math.max(0, idx) % PALETTE.length]; }
  function idOf(feature) {
    const p = feature.properties || {};
    return p.colony_id || p.COLONY_ID || feature.id || p.annotation_id || '';
  }

  // ---------------------------------------------------------------- sites
  async function loadSites() {
    try {
      const data = await getJson(`${API}/compare/sites`);
      const sel = $('cmpSite');
      const sites = data.sites || [];
      sel.innerHTML = '<option value="">— choose a site —</option>' + sites.map(s =>
        `<option value="${esc(s.site)}">${esc(s.site)} (${s.project_count} project${s.project_count === 1 ? '' : 's'}, ${s.annotation_count} annotations)</option>`
      ).join('');
      const fromUrl = new URLSearchParams(location.search).get('site');
      if (fromUrl) { sel.value = fromUrl.toUpperCase(); if (sel.value) selectSite(sel.value); }
    } catch (e) {
      $('cmpSite').innerHTML = '<option value="">Could not load sites</option>';
      status(`Could not load sites: ${e.message}`);
    }
  }

  async function selectSite(site) {
    state.site = site;
    state.layers.forEach(l => map.removeLayer(l));
    state.layers.clear();
    state.features.clear();
    state.overlayLayers.forEach(l => map.removeLayer(l));
    state.overlayLayers.clear();
    state.overlayFeatures.clear();
    state.overlayMeta.clear();
    state.overlayOn.clear();
    state.selected.clear();
    state.hiddenAnnotators.clear();
    state.hiddenSpecies.clear();
    labelLayer.clearLayers();
    if (!site) { renderProjects(); renderAnnotators(); renderSpecies(); renderOverlayList(); renderAttributes(); return; }
    status('Loading projects…');
    try {
      const data = await getJson(`${API}/compare/site-projects?site=${encodeURIComponent(site)}`);
      state.projects = data.projects || [];
      state.projects.forEach(p => state.selected.add(p.project_id));
      const url = new URL(location.href); url.searchParams.set('site', site); history.replaceState(null, '', url);
      renderProjects();
      renderImageryChoices();
      await refreshLayers(true);
    } catch (e) {
      status(`Could not load projects: ${e.message}`);
    }
  }

  // ------------------------------------------------------------- projects
  function renderProjects() {
    const box = $('cmpProjects');
    if (!state.projects.length) { box.className = 'cmp-empty'; box.textContent = state.site ? 'No projects at this site.' : 'Pick a site.'; return; }
    box.className = '';
    box.innerHTML = state.projects.map((p, i) => {
      const dash = DASHES[i % DASHES.length];
      const line = (dash ? 'border-top-style:dashed;' : '') +
        (state.colorBy === 'project' ? `border-top-color:${projectColor(i)};` : '');
      const who = (p.annotators || []).map(a => a.annotator).join(', ') || 'no annotations yet';
      return `
        <label class="cmp-row">
          <input type="checkbox" data-project="${p.project_id}" ${state.selected.has(p.project_id) ? 'checked' : ''}>
          <span class="cmp-line" style="${line}" title="Line style for this project"></span>
          <span class="grow">
            <div>${esc(p.project_name)} ${p.year ? `<span class="sub">(${esc(p.year)})</span>` : ''}</div>
            <div class="sub">${esc(who)}</div>
          </span>
          <span class="count">${p.annotation_count}</span>
          <a href="/annotation.html?project_id=${p.project_id}" target="_blank" title="Open this project" style="text-decoration:none;">↗</a>
        </label>`;
    }).join('');
    box.querySelectorAll('input[data-project]').forEach(cb => cb.addEventListener('change', () => {
      const id = Number(cb.dataset.project);
      if (cb.checked) state.selected.add(id); else state.selected.delete(id);
      refreshLayers(false);
    }));
  }

  // ----------------------------------------------- annotators and species
  function countsBy(keyFn) {
    const counts = new Map();
    state.selected.forEach(pid => {
      (state.features.get(pid) || []).forEach(f => {
        const key = keyFn(f.properties || {});
        counts.set(key, (counts.get(key) || 0) + 1);
      });
    });
    return [...counts.entries()].sort((a, b) => b[1] - a[1]);
  }

  function renderToggleList(boxId, entries, hiddenSet, swatchFn, onChange) {
    const box = $(boxId);
    if (!entries.length) { box.className = 'cmp-empty'; box.textContent = '—'; return; }
    box.className = '';
    box.innerHTML = entries.map(([key, n]) => {
      const swatch = swatchFn(key);
      return `
      <label class="cmp-row">
        <input type="checkbox" data-key="${esc(key)}" ${hiddenSet.has(key) ? '' : 'checked'}>
        <span class="cmp-swatch" style="background:${swatch || 'transparent'};${swatch ? '' : 'border-style:dashed;'}"></span>
        <span class="grow">${esc(key)}</span>
        <span class="count">${n}</span>
      </label>`;
    }).join('');
    box.querySelectorAll('input[data-key]').forEach(cb => cb.addEventListener('change', () => {
      if (cb.checked) hiddenSet.delete(cb.dataset.key); else hiddenSet.add(cb.dataset.key);
      onChange();
    }));
  }

  // Swatches show the colour on the map only for the active "Color by".
  function renderAnnotators() {
    renderToggleList('cmpAnnotators', countsBy(annotatorOf), state.hiddenAnnotators,
      who => state.colorBy === 'annotator' ? colorFor(who) : null, restyle);
  }
  function renderSpecies() {
    renderToggleList('cmpSpecies', countsBy(speciesOf), state.hiddenSpecies,
      sp => state.colorBy === 'species' ? speciesColor(sp) : null, restyle);
  }

  // --------------------------------------------------------------- layers
  function isShown(feature) {
    const p = feature.properties || {};
    return !state.hiddenAnnotators.has(annotatorOf(p)) && !state.hiddenSpecies.has(speciesOf(p));
  }

  function colorOf(feature, idx) {
    const p = feature.properties || {};
    if (state.colorBy === 'species') return speciesColor(speciesOf(p));
    if (state.colorBy === 'project') return projectColor(idx);
    return colorFor(annotatorOf(p));
  }

  function styleFor(feature, idx) {
    const shown = isShown(feature);
    return {
      color: colorOf(feature, idx),
      weight: state.lineWidth,
      opacity: shown ? 0.9 : 0,
      fillOpacity: shown ? 0.2 : 0,
      dashArray: DASHES[idx % DASHES.length]
    };
  }

  function restyle() {
    state.layers.forEach((layer, pid) => {
      const idx = projectIndex(pid);
      layer.setStyle(f => styleFor(f, idx));
    });
    scheduleLabels();
    renderAttributes();
  }

  function popupFor(feature, project) {
    const p = feature.properties || {};
    return `<div style="font-size:12px;line-height:1.5;">
      <strong>${esc(p.spcode || p.SPCODE || '(no species)')}</strong><br>
      Annotator: ${esc(annotatorOf(p))}<br>
      Project: ${esc(project.project_name)}<br>
      ${p.morph_code ? `Morph: ${esc(p.morph_code)}<br>` : ''}
      ${p.created_at ? `Created: ${esc(catFormatDateTime(p.created_at))}<br>` : ''}
      #${esc(feature.id || p.annotation_id)}
    </div>`;
  }

  async function refreshLayers(fit) {
    const wanted = state.projects.filter(p => state.selected.has(p.project_id));
    // Remove unticked projects
    state.layers.forEach((layer, pid) => {
      if (!state.selected.has(pid)) { map.removeLayer(layer); state.layers.delete(pid); }
    });
    status(wanted.length ? 'Loading annotations…' : '');
    for (const project of wanted) {
      if (state.layers.has(project.project_id)) continue;
      let features = state.features.get(project.project_id);
      if (!features) {
        try {
          const fc = await getJson(`${API}/projects/${project.project_id}/annotations/geojson`);
          features = (fc.features || []).filter(f => f && f.geometry);
          state.features.set(project.project_id, features);
        } catch (e) {
          status(`Could not load ${project.project_name}: ${e.message}`);
          continue;
        }
      }
      const idx = state.projects.indexOf(project);
      const layer = L.geoJSON({ type: 'FeatureCollection', features }, {
        style: f => styleFor(f, idx),
        pointToLayer: (f, latlng) => L.circleMarker(latlng, { radius: 5 }),
        onEachFeature: (f, l) => { featureLayer.set(f, l); l.bindPopup(() => popupFor(f, project)); }
      }).addTo(map);
      state.layers.set(project.project_id, layer);
    }
    renderAnnotators();
    renderSpecies();
    const total = wanted.reduce((n, p) => n + (state.features.get(p.project_id) || []).length, 0);
    status(`${wanted.length} project(s), ${total} annotation(s) shown`);
    if (fit) fitToData();
    renderAttributes();
    await refreshOverlays();
    scheduleLabels();
  }

  function fitToData() {
    const group = L.featureGroup([...state.layers.values()]);
    const b = group.getBounds();
    if (b.isValid()) map.fitBounds(b, { padding: [30, 30], maxZoom: 24 });
  }

  // ------------------------------------------------------- attributes tab
  const featureLayer = new WeakMap();  // feature -> Leaflet layer (for row click)

  // The data-entry fields, in the annotation form's order and with its labels
  // (annotation.html), so the comparison reads like the form people fill in.
  const FIELDS = [
    { key: 'analyst', label: 'Analyst', group: 'Site & segment' },
    { key: 'obs_year', label: 'Year', group: 'Site & segment' },
    { key: 'mission_id', label: 'Mission ID', group: 'Site & segment' },
    { key: 'site', label: 'Site', group: 'Site & segment' },
    { key: 'transect', label: 'Transect', group: 'Site & segment' },
    { key: 'segment', label: 'Segment', group: 'Site & segment', num: true },
    { key: 'seglength', label: 'Seg Length', group: 'Site & segment', num: true },
    { key: 'segwidth', label: 'Seg Width', group: 'Site & segment', num: true },
    { key: 'spcode', label: 'Species', group: 'Colony' },
    { key: 'morph_code', label: 'Morphology', group: 'Colony' },
    { key: 'no_colony', label: 'No Colony', group: 'Colony', yn: true },
    { key: 'juvenile', label: 'Juvenile', group: 'Colony', yn: true },
    { key: 'juv_substrate', label: 'JUV_SUBSTRATE', group: 'Colony' },
    { key: 'remnant', label: 'Remnant', group: 'Colony', yn: true },
    { key: 'fragment', label: 'Fragment', group: 'Colony', yn: true },
    { key: 'ex_bound', label: 'Ex. Bound', group: 'Colony', yn: true },
    { key: 'old_dead', label: 'Old Dead %', group: 'Colony', num: true },
    { key: 'rdcause1', label: 'RD Cause 1', group: 'Recent dead' }, { key: 'rd_1', label: 'RD 1 %', group: 'Recent dead', num: true },
    { key: 'rdcause2', label: 'RD Cause 2', group: 'Recent dead' }, { key: 'rd_2', label: 'RD 2 %', group: 'Recent dead', num: true },
    { key: 'rdcause3', label: 'RD Cause 3', group: 'Recent dead' }, { key: 'rd_3', label: 'RD 3 %', group: 'Recent dead', num: true },
    { key: 'con_1', label: 'Condition 1', group: 'Condition' }, { key: 'extent_1', label: 'Extent 1 %', group: 'Condition', num: true },
    { key: 'sev_1', label: 'Severity 1', group: 'Condition', num: true },
    { key: 'con_2', label: 'Condition 2', group: 'Condition' }, { key: 'extent_2', label: 'Extent 2 %', group: 'Condition', num: true },
    { key: 'sev_2', label: 'Severity 2', group: 'Condition', num: true },
    { key: 'con_3', label: 'Condition 3', group: 'Condition' }, { key: 'extent_3', label: 'Extent 3 %', group: 'Condition', num: true },
    { key: 'sev_3', label: 'Severity 3', group: 'Condition', num: true },
    { key: 'line_length_m', label: 'Line Length (m)', group: 'Measured', num: true },
  ];
  const DEFAULT_FIELDS = ['spcode', 'morph_code', 'juvenile', 'remnant', 'line_length_m', 'old_dead',
    'rdcause1', 'rd_1', 'rdcause2', 'rd_2', 'rdcause3', 'rd_3',
    'con_1', 'extent_1', 'sev_1', 'con_2', 'extent_2', 'sev_2', 'con_3', 'extent_3', 'sev_3'];
  const FIELDS_KEY = 'cat.compare.fields';
  const VIEW_KEY = 'cat.compare.attrView';

  function loadPref(key, fallback) {
    try { const v = JSON.parse(localStorage.getItem(key)); return v == null ? fallback : v; } catch (e) { return fallback; }
  }
  function savePref(key, value) { try { localStorage.setItem(key, JSON.stringify(value)); } catch (e) { /* ignore */ } }

  state.fields = new Set(loadPref(FIELDS_KEY, DEFAULT_FIELDS).filter(k => FIELDS.some(f => f.key === k)));
  state.attrView = loadPref(VIEW_KEY, 'pairs') === 'list' ? 'list' : 'pairs';
  state.pair = { a: null, b: null, iou: '0.3', show: 'all' };
  const matchCache = new Map();          // "a:b:iou" -> server match result

  function numOrNull(v) {
    if (v == null || v === '') return null;
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  }
  const yes = v => numOrNull(v) === -1;
  const blank = v => v == null || String(v).trim() === '' || ['-', 'NA', 'N/A', 'NULL', 'NONE'].includes(String(v).trim().toUpperCase());

  function display(field, v) {
    if (blank(v)) return '';
    if (field.yn) return numOrNull(v) === -1 ? 'Yes' : (numOrNull(v) === 0 ? 'No' : String(v));
    return String(v);
  }
  // Same value as entered? "5" == 5, "pmea" == "PMEA", "-" == blank.
  function norm(field, v) {
    if (blank(v)) return '';
    if (field.num || field.yn) { const n = numOrNull(v); if (n != null) return String(n); }
    return String(v).trim().toUpperCase();
  }
  const chosenFields = () => FIELDS.filter(f => state.fields.has(f.key));
  const featureId = f => String(f.id ?? (f.properties || {}).annotation_id);

  function setTab(tab) {
    state.tab = tab;
    document.querySelectorAll('.cmp-tab').forEach(b => {
      const on = b.dataset.tab === tab;
      b.classList.toggle('active', on);
      b.setAttribute('aria-selected', on ? 'true' : 'false');
    });
    $('cmpMap').classList.toggle('is-hidden', tab !== 'map');
    $('cmpAttributes').classList.toggle('active', tab === 'attributes');
    if (tab === 'map') { map.invalidateSize(); scheduleLabels(); } else renderAttributes();
  }

  function setView(view) {
    state.attrView = view;
    savePref(VIEW_KEY, view);
    renderAttributes();
  }

  function renderFieldChooser() {
    const groups = [];
    FIELDS.forEach(f => {
      let g = groups.find(x => x.name === f.group);
      if (!g) { g = { name: f.group, fields: [] }; groups.push(g); }
      g.fields.push(f);
    });
    $('cmpFieldGroups').innerHTML = groups.map(g => `<div><h3>${esc(g.name)}</h3>` + g.fields.map(f =>
      `<label><input type="checkbox" data-field="${esc(f.key)}" ${state.fields.has(f.key) ? 'checked' : ''}>${esc(f.label)}</label>`
    ).join('') + '</div>').join('');
    $('cmpFieldCount').textContent = `(${state.fields.size} of ${FIELDS.length} shown)`;
  }

  function setFields(keys) {
    state.fields = new Set(keys);
    savePref(FIELDS_KEY, [...state.fields]);
    renderAttributes();
  }

  function renderAttributes() {
    if (state.tab !== 'attributes') return;   // rendered when the tab opens
    document.querySelectorAll('.cmp-seg button').forEach(b => b.classList.toggle('active', b.dataset.view === state.attrView));
    $('cmpViewPairs').style.display = state.attrView === 'pairs' ? '' : 'none';
    $('cmpViewList').style.display = state.attrView === 'list' ? '' : 'none';
    renderFieldChooser();
    if (state.attrView === 'list') renderList(); else renderPairs();
  }

  function downloadCsv(name, header, rows) {
    const cell = v => {
      const s = v == null ? '' : String(v);
      return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
    };
    const lines = [header.map(cell).join(',')].concat(rows.map(r => r.map(cell).join(',')));
    const blob = new Blob([lines.join('\r\n')], { type: 'text/csv' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `${name}_${(state.site || 'site').replace(/[^A-Za-z0-9_-]/g, '_')}.csv`;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 0);
  }

  async function ensureFeatures(pid) {
    if (state.features.has(pid)) return state.features.get(pid);
    const fc = await getJson(`${API}/projects/${pid}/annotations/geojson`);
    const features = (fc.features || []).filter(f => f && f.geometry);
    state.features.set(pid, features);
    return features;
  }

  // Put these features on the map (ticking their projects if needed), zoom
  // to all of them and open the first one's popup.
  async function showOnMap(items) {
    const pids = [...new Set(items.map(i => i.project.project_id))];
    const missing = pids.filter(pid => !state.selected.has(pid));
    if (missing.length) {
      missing.forEach(pid => state.selected.add(pid));
      renderProjects();
      await refreshLayers(false);
    }
    const layers = items.map(i => featureLayer.get(i.f)).filter(Boolean);
    if (!layers.length) return;
    setTab('map');
    const bounds = L.featureGroup(layers).getBounds();
    if (bounds.isValid()) map.fitBounds(bounds, { padding: [60, 60], maxZoom: 24 });
    layers[0].openPopup();
  }

  // ---- side by side ----
  let pairRows = [];
  let pairSeq = 0;

  function projectLabel(p) {
    const who = (p.annotators || []).map(a => a.annotator).join(', ');
    return `${p.project_name}${who ? ' — ' + who : ''} (${p.annotation_count})`;
  }

  function fillPairSelects() {
    const withData = state.projects.filter(p => p.annotation_count > 0);
    const ids = withData.map(p => p.project_id);
    const ticked = ids.filter(id => state.selected.has(id));
    if (!ids.includes(state.pair.a)) state.pair.a = ticked[0] ?? ids[0] ?? null;
    if (!ids.includes(state.pair.b) || state.pair.b === state.pair.a) {
      state.pair.b = [...ticked, ...ids].find(id => id !== state.pair.a) ?? null;
    }
    const opts = sel => withData.map(p =>
      `<option value="${p.project_id}" ${p.project_id === sel ? 'selected' : ''}>${esc(projectLabel(p))}</option>`).join('');
    $('cmpPairA').innerHTML = opts(state.pair.a);
    $('cmpPairB').innerHTML = opts(state.pair.b);
    return withData.length;
  }

  async function renderPairs() {
    const table = $('cmpPairTable');
    const stats = $('cmpPairStats');
    const n = fillPairSelects();
    if (n < 2 || state.pair.a == null || state.pair.b == null || state.pair.a === state.pair.b) {
      table.innerHTML = '';
      pairRows = [];
      stats.innerHTML = `<span class="cmp-empty">${state.site
        ? 'Side by side needs two projects with annotations at this site' + (n < 2 ? ' — this site has ' + n + '.' : '; pick two different ones.')
        : 'Pick a site.'}</span>`;
      return;
    }
    const seq = ++pairSeq;
    const pa = state.projects.find(p => p.project_id === state.pair.a);
    const pb = state.projects.find(p => p.project_id === state.pair.b);
    const key = `${pa.project_id}:${pb.project_id}:${state.pair.iou}`;
    stats.textContent = 'Pairing colonies…';
    let match, fa, fb;
    try {
      [fa, fb] = await Promise.all([ensureFeatures(pa.project_id), ensureFeatures(pb.project_id)]);
      match = matchCache.get(key);
      if (!match) {
        match = await getJson(`${API}/compare/match?project_a=${pa.project_id}&project_b=${pb.project_id}&min_iou=${state.pair.iou}`);
        matchCache.set(key, match);
      }
    } catch (e) {
      if (seq === pairSeq) stats.textContent = `Could not pair colonies: ${e.message}`;
      return;
    }
    if (seq !== pairSeq || state.attrView !== 'pairs' || state.tab !== 'attributes') return;

    const byIdA = new Map(fa.map(f => [featureId(f), f]));
    const byIdB = new Map(fb.map(f => [featureId(f), f]));
    // Fields nobody filled in on either side only add width: hide them.
    const chosen = chosenFields();
    const pairedFeats = fa.concat(fb);
    const fields = chosen.filter(f => pairedFeats.some(ft => !blank((ft.properties || {})[f.key])));
    const hiddenEmpty = chosen.filter(f => !fields.includes(f));
    const all = [];
    match.pairs.forEach(m => {
      const a = byIdA.get(String(m.a)), b = byIdB.get(String(m.b));
      if (!a || !b) return;
      const diffs = fields.filter(f => norm(f, a.properties[f.key]) !== norm(f, b.properties[f.key])).map(f => f.key);
      all.push({ kind: diffs.length ? 'diff' : 'same', a, b, score: m.score, method: m.method, ambiguous: !!m.ambiguous,
        diffs: new Set(diffs) });
    });
    match.only_a.forEach(id => { const a = byIdA.get(String(id)); if (a) all.push({ kind: 'only_a', a, b: null, diffs: new Set() }); });
    match.only_b.forEach(id => { const b = byIdB.get(String(id)); if (b) all.push({ kind: 'only_b', a: null, b, diffs: new Set() }); });
    const order = { diff: 0, same: 1, only_a: 2, only_b: 3 };
    const idNum = f => (f ? Number(idOf(f)) || 0 : 0);
    all.sort((x, y) => (order[x.kind] - order[y.kind]) || (y.diffs.size - x.diffs.size) ||
      (idNum(x.a || x.b) - idNum(y.a || y.b)));

    const count = k => all.filter(r => r.kind === k).length;
    const closeCalls = all.filter(r => r.ambiguous).length;
    const perField = fields.map(f => ({ f, n: all.filter(r => r.diffs.has(f.key)).length })).filter(x => x.n)
      .sort((x, y) => y.n - x.n);
    stats.innerHTML =
      `<span><b>${count('diff') + count('same')}</b> paired</span>` +
      `<span><b>${count('diff')}</b> with differences</span>` +
      `<span><b>${count('same')}</b> identical</span>` +
      `<span><b>${count('only_a')}</b> only in A</span>` +
      `<span><b>${count('only_b')}</b> only in B</span>` +
      (closeCalls ? `<span title="Another colony overlapped almost as well — check these on the map"><b>${closeCalls}</b> close call(s) ?</span>` : '') +
      (perField.length ? `<span>Most disagreement: ${perField.slice(0, 4).map(x => `${esc(x.f.label)} (${x.n})`).join(', ')}</span>` : '') +
      (hiddenEmpty.length ? `<span class="cmp-empty" title="${esc(hiddenEmpty.map(f => f.label).join(', '))}">` +
        `${hiddenEmpty.length} field(s) blank in both projects hidden</span>` : '');

    pairRows = state.pair.show === 'all' ? all
      : state.pair.show === 'close' ? all.filter(r => r.ambiguous)
        : all.filter(r => r.kind === state.pair.show);
    const tag = { diff: '≠ differs', same: '= same', only_a: 'only A', only_b: 'only B' };
    const nDiff = new Map(perField.map(x => [x.f.key, x.n]));
    const head1 = `<tr><th rowspan="2">Match</th><th rowspan="2" title="Outline overlap (intersection ÷ union)">Overlap</th>` +
      `<th class="grp" colspan="2">Colony ID</th>` +
      fields.map(f => `<th class="grp" colspan="2" title="${nDiff.get(f.key) || 0} paired colonies differ">${esc(f.label)}` +
        `${nDiff.get(f.key) ? ` <span style="color:var(--cat-error)">(${nDiff.get(f.key)})</span>` : ''}</th>`).join('') + '</tr>';
    const head2 = '<tr>' + ['Colony ID'].concat(fields.map(f => f.key)).map(() => '<th class="side">A</th><th>B</th>').join('') + '</tr>';
    const cell = (f, feat, diff, isA) => {
      const v = feat ? display(f, feat.properties[f.key]) : '';
      const cls = [isA ? 'a' : '', diff ? 'diff' : '', v === '' ? 'blank' : '', f.num ? 'num' : ''].join(' ').trim();
      return `<td${cls ? ` class="${cls}"` : ''}>${v === '' ? '—' : esc(v)}</td>`;
    };
    const body = pairRows.map((r, i) => {
      const overlap = r.score == null ? '—'
        : `<span title="${r.method === 'overlap' ? 'Outline overlap' : 'Overlap of the circles the diameter lines span'}${
          r.ambiguous ? ' — close call: another colony overlapped almost as well; check on the map' : ''}">` +
          `${Math.round(r.score * 100)}%${r.method === 'diameter' ? ' ⌀' : ''}${r.ambiguous ? ' <b style="color:var(--cat-error)">?</b>' : ''}</span>`;
      return `<tr data-pair="${i}" class="${r.kind.startsWith('only') ? 'only' : ''}">` +
        `<td class="tag">${tag[r.kind]}</td><td class="num">${overlap}</td>` +
        `<td class="a num">${r.a ? esc(idOf(r.a)) : '—'}</td><td class="num">${r.b ? esc(idOf(r.b)) : '—'}</td>` +
        fields.map(f => cell(f, r.a, r.diffs.has(f.key), true) + cell(f, r.b, r.diffs.has(f.key), false)).join('') + '</tr>';
    }).join('');
    table.innerHTML = `<thead>${head1}${head2}</thead><tbody>${body ||
      `<tr><td colspan="${4 + fields.length * 2}" class="blank">No rows.</td></tr>`}</tbody>`;
  }

  function pairCsv() {
    const fields = chosenFields();
    const pa = state.projects.find(p => p.project_id === state.pair.a) || {};
    const pb = state.projects.find(p => p.project_id === state.pair.b) || {};
    const header = ['match', 'overlap', 'pairing', 'close_call', 'A_project', 'A_colony_id', 'B_project', 'B_colony_id']
      .concat(...fields.map(f => [`A_${f.label}`, `B_${f.label}`]), ['fields_differing']);
    const rows = pairRows.map(r => [r.kind, r.score == null ? '' : r.score, r.method || '', r.ambiguous ? 'yes' : '',
      r.a ? pa.project_name : '', r.a ? idOf(r.a) : '',
      r.b ? pb.project_name : '', r.b ? idOf(r.b) : '']
      .concat(...fields.map(f => [r.a ? display(f, r.a.properties[f.key]) : '', r.b ? display(f, r.b.properties[f.key]) : '']),
        [fields.filter(f => r.diffs.has(f.key)).map(f => f.label).join('; ')]));
    downloadCsv('cat_compare_pairs', header, rows);
  }

  // ---- all colonies ----
  function attrRows() {
    const rows = [];
    state.projects.forEach((project, idx) => {
      if (!state.selected.has(project.project_id)) return;
      (state.features.get(project.project_id) || []).forEach(f => {
        if (isShown(f)) rows.push({ f, project, idx, p: f.properties || {} });
      });
    });
    return rows;
  }

  function tableColumns() {
    return [
      { key: '__project', label: 'Project', get: r => r.project.project_name },
      { key: '__annotator', label: 'Annotator', get: r => annotatorOf(r.p) },
      { key: '__id', label: 'Colony ID', get: r => idOf(r.f), num: true },
    ].concat(chosenFields());
  }

  function getCell(col, r) { return col.get ? col.get(r) : display(col, r.p[col.key]); }

  function renderSummary(rows) {
    const table = $('cmpSummaryTable');
    const empty = $('cmpSummaryEmpty');
    const byProject = new Map();
    rows.forEach(r => {
      if (!byProject.has(r.project.project_id)) byProject.set(r.project.project_id, { project: r.project, rows: [] });
      byProject.get(r.project.project_id).rows.push(r);
    });
    if (!byProject.size) {
      table.innerHTML = '';
      empty.textContent = state.site ? 'No annotations shown — tick projects, annotators or species in the sidebar.' : 'Pick a site.';
      return;
    }
    empty.textContent = '';
    const mean = arr => arr.length ? (arr.reduce((a, b) => a + b, 0) / arr.length) : null;
    const fmt = v => v == null ? '—' : (Math.round(v * 10) / 10).toString();
    const body = [...byProject.values()].map(({ project, rows: pr }) => {
      const colonies = pr.filter(r => !yes(r.p.no_colony));
      const species = new Map();
      const conds = new Map();
      colonies.forEach(r => {
        const sp = speciesOf(r.p);
        if (sp !== NO_SPECIES) species.set(sp, (species.get(sp) || 0) + 1);
        ['con_1', 'con_2', 'con_3'].forEach(k => {
          if (!blank(r.p[k])) { const c = String(r.p[k]).trim().toUpperCase(); conds.set(c, (conds.get(c) || 0) + 1); }
        });
      });
      const withSp = colonies.filter(r => speciesOf(r.p) !== NO_SPECIES).length;
      const oldDead = colonies.map(r => numOrNull(r.p.old_dead)).filter(v => v != null);
      const rdTotal = colonies.map(r => ['rd_1', 'rd_2', 'rd_3'].map(k => numOrNull(r.p[k]))).filter(a => a.some(v => v != null))
        .map(a => a.reduce((s, v) => s + (v || 0), 0));
      const top = [...species.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([k, n]) => `${k} (${n})`).join(', ');
      const condText = [...conds.entries()].sort((a, b) => b[1] - a[1]).map(([k, n]) => `${k} ${n}`).join(', ');
      const annotators = [...new Set(pr.map(r => annotatorOf(r.p)))].join(', ');
      return `<tr>
        <td>${esc(project.project_name)}</td><td>${esc(annotators)}</td>
        <td class="num">${pr.length}</td><td class="num">${colonies.length}</td>
        <td class="num">${colonies.filter(r => yes(r.p.juvenile)).length}</td>
        <td class="num">${colonies.filter(r => yes(r.p.remnant)).length}</td>
        <td class="num">${pr.length - colonies.length}</td>
        <td class="num">${colonies.length ? Math.round(100 * withSp / colonies.length) + '%' : '—'}</td>
        <td class="num">${species.size}</td>
        <td class="num">${fmt(mean(oldDead))}</td><td class="num">${fmt(mean(rdTotal))}</td>
        <td>${esc(top) || '—'}</td><td>${esc(condText) || '—'}</td></tr>`;
    }).join('');
    table.innerHTML = `<thead><tr>
      <th>Project</th><th>Annotators</th><th title="Rows shown">Rows</th><th title="Rows not marked No Colony">Colonies</th>
      <th>Juveniles</th><th>Remnants</th><th>No Colony</th><th>With species</th><th>Species</th>
      <th title="Mean Old Dead % over colonies with a value">Mean Old Dead %</th>
      <th title="Mean RD 1 % + RD 2 % + RD 3 % over colonies with any RD value">Mean recent dead %</th>
      <th>Top species</th><th>Conditions (any slot)</th></tr></thead><tbody>${body}</tbody>`;
  }

  function compareCells(a, b) {
    const na = numOrNull(a), nb = numOrNull(b);
    if (na != null && nb != null) return na - nb;
    if (blank(a)) return blank(b) ? 0 : 1;   // blanks and "-"/"NA" placeholders last
    if (blank(b)) return -1;
    return String(a).localeCompare(String(b), undefined, { numeric: true });
  }

  let visibleAttrRows = [];

  function renderList() {
    const all = attrRows();
    renderSummary(all);
    const cols = tableColumns();
    const q = ($('cmpAttrFilter').value || '').trim().toLowerCase();
    let rows = q ? all.filter(r => cols.some(c => String(getCell(c, r)).toLowerCase().includes(q))) : all;
    const sortCol = cols.find(c => c.key === state.attrSort.key);
    if (sortCol) rows = rows.slice().sort((a, b) => state.attrSort.dir * compareCells(getCell(sortCol, a), getCell(sortCol, b)));
    visibleAttrRows = rows;
    $('cmpAttrCount').textContent = `${rows.length} of ${all.length} row(s)`;
    const head = cols.map(c => {
      const sorted = c.key === state.attrSort.key;
      return `<th data-sort="${esc(c.key)}" class="${sorted ? 'sorted' : ''}" data-dir="${sorted ? (state.attrSort.dir > 0 ? '▲' : '▼') : ''}"
        aria-sort="${sorted ? (state.attrSort.dir > 0 ? 'ascending' : 'descending') : 'none'}">${esc(c.label)}</th>`;
    }).join('');
    const body = rows.map((r, i) => `<tr data-row="${i}">` + cols.map(c => {
      const v = getCell(c, r);
      const isBlank = v === '' || v == null;
      const cls = [c.num ? 'num' : '', isBlank ? 'blank' : ''].join(' ').trim();
      const swatch = c.key === '__project'
        ? `<span class="cmp-line" style="display:inline-block;vertical-align:middle;margin-right:6px;width:18px;${DASHES[r.idx % DASHES.length] ? 'border-top-style:dashed;' : ''}border-top-color:${projectColor(r.idx)};"></span>` : '';
      return `<td${cls ? ` class="${cls}"` : ''}>${swatch}${isBlank ? '—' : esc(v)}</td>`;
    }).join('') + '</tr>').join('');
    const table = $('cmpAttrTable');
    table.innerHTML = `<thead><tr>${head}</tr></thead><tbody>${body}</tbody>`;
    table.querySelectorAll('th[data-sort]').forEach(th => th.addEventListener('click', () => {
      const key = th.dataset.sort;
      state.attrSort = { key, dir: state.attrSort.key === key ? -state.attrSort.dir : 1 };
      renderAttributes();
    }));
  }

  function downloadAttrCsv() {
    const cols = tableColumns();
    downloadCsv('cat_compare', cols.map(c => c.label), visibleAttrRows.map(r => cols.map(c => getCell(c, r))));
  }

  // ---------------------------------------------- transects and segments
  function overlayColor(meta) {
    const style = meta.style || {};
    return style.color || OVERLAY_TYPE_COLORS[meta.layer_type] || '#00b050';
  }

  // Seg_ID first: segments also carry their transect's Trans_ID.
  function overlayLabelOf(props) {
    return props.Seg_ID ?? props.Trans_ID ?? props.name ?? props.Name ?? props.id ?? '';
  }

  async function refreshOverlays() {
    // Layer lists for newly selected projects; the ones switched on in the
    // project itself (is_active) start switched on here too.
    for (const pid of state.selected) {
      if (state.overlayMeta.has(pid)) continue;
      try {
        const data = await getJson(`${API}/projects/${pid}/overlay-layers`);
        const layers = data.layers || [];
        state.overlayMeta.set(pid, layers);
        layers.forEach(l => { if (l.is_active) state.overlayOn.add(l.layer_id); });
      } catch (e) {
        state.overlayMeta.set(pid, []);
      }
    }
    // Remove overlays that are off or whose project is no longer shown.
    const wanted = new Map();
    state.selected.forEach(pid => (state.overlayMeta.get(pid) || []).forEach(meta => {
      if (state.overlayOn.has(meta.layer_id)) wanted.set(meta.layer_id, { meta, pid });
    }));
    state.overlayLayers.forEach((layer, id) => {
      if (!wanted.has(id)) { map.removeLayer(layer); state.overlayLayers.delete(id); }
    });
    for (const [id, { meta, pid }] of wanted) {
      if (state.overlayLayers.has(id)) continue;
      let features = state.overlayFeatures.get(id);
      if (!features) {
        try {
          const data = await getJson(`${API}/projects/${pid}/overlay-layers/${id}/features`);
          features = (data.features || []).filter(f => f && f.feature).map(f => {
            const feat = f.feature.type === 'Feature' ? f.feature : { type: 'Feature', geometry: f.feature, properties: {} };
            return { ...feat, properties: { ...(feat.properties || {}), ...(f.properties || {}) } };
          });
          state.overlayFeatures.set(id, features);
        } catch (e) {
          status(`Could not load layer ${meta.layer_name}: ${e.message}`);
          continue;
        }
      }
      const color = overlayColor(meta);
      const project = state.projects.find(p => p.project_id === pid) || {};
      const layer = L.geoJSON({ type: 'FeatureCollection', features }, {
        pane: 'overlays',
        style: { color, weight: (meta.style || {}).weight || 2, opacity: 0.85, fillOpacity: 0.12 },
        pointToLayer: (f, latlng) => L.circleMarker(latlng, { radius: 4, pane: 'overlays' }),
        onEachFeature: (f, l) => {
          l._cmpOverlayLabel = overlayLabelOf(f.properties || {});
          l.bindPopup(() => `<div style="font-size:12px;line-height:1.5;">
            <strong>${esc(l._cmpOverlayLabel || meta.layer_name)}</strong><br>
            Layer: ${esc(meta.layer_name)}${meta.layer_type ? ` (${esc(meta.layer_type)})` : ''}<br>
            Project: ${esc(project.project_name || '#' + pid)}
          </div>`);
        }
      }).addTo(map);
      state.overlayLayers.set(id, layer);
    }
    renderOverlayList();
    scheduleLabels();
  }

  function renderOverlayList() {
    const box = $('cmpOverlays');
    const rows = [];
    state.projects.forEach(p => {
      if (!state.selected.has(p.project_id)) return;
      (state.overlayMeta.get(p.project_id) || []).forEach(meta => rows.push({ p, meta }));
    });
    if (!rows.length) { box.className = 'cmp-empty'; box.textContent = state.selected.size ? 'No layers in the shown projects.' : '—'; return; }
    box.className = '';
    box.innerHTML = rows.map(({ p, meta }) => {
      const badge = meta.layer_type
        ? `<span class="cmp-badge" style="background:${OVERLAY_TYPE_COLORS[meta.layer_type] || '#64748b'}">${esc(meta.layer_type)}</span>` : '';
      const n = (state.overlayFeatures.get(meta.layer_id) || []).length;
      return `
        <label class="cmp-row">
          <input type="checkbox" data-overlay="${meta.layer_id}" ${state.overlayOn.has(meta.layer_id) ? 'checked' : ''}>
          <span class="cmp-swatch" style="background:${overlayColor(meta)}"></span>
          <span class="grow">
            <div>${esc(meta.layer_name)} ${badge}</div>
            <div class="sub">${esc(p.project_name)}</div>
          </span>
          <span class="count">${n || ''}</span>
        </label>`;
    }).join('');
    box.querySelectorAll('input[data-overlay]').forEach(cb => cb.addEventListener('change', () => {
      const id = Number(cb.dataset.overlay);
      if (cb.checked) state.overlayOn.add(id); else state.overlayOn.delete(id);
      refreshOverlays();
    }));
  }

  // --------------------------------------------------------------- labels
  function labelText(feature) {
    const p = feature.properties || {};
    const sp = speciesOf(p);
    const spText = sp === NO_SPECIES ? (feature.geometry && /LineString/.test(feature.geometry.type) ? 'Line' : 'Ann') : sp;
    if (state.labelMode === 'species') return spText;
    if (state.labelMode === 'annotator') return annotatorOf(p);
    if (state.labelMode === 'id') return `#${idOf(feature)}`;
    return `${spText} #${idOf(feature)}`;
  }

  function centerOf(layer) {
    if (layer.getLatLng) return layer.getLatLng();
    try { return layer.getCenter(); } catch (e) { /* not on the map yet */ }
    return layer.getBounds ? layer.getBounds().getCenter() : null;
  }

  function addLabel(latlng, text, background, extraClass) {
    L.marker(latlng, {
      pane: 'cmpLabels',
      interactive: false,
      keyboard: false,
      icon: L.divIcon({
        className: 'cmp-label' + (extraClass ? ' ' + extraClass : ''),
        html: `<div${background ? ` style="background:${background}"` : ''}>${esc(text)}</div>`,
        iconSize: null
      })
    }).addTo(labelLayer);
  }

  let labelFrame = null;
  function scheduleLabels() {
    if (labelFrame) return;
    labelFrame = requestAnimationFrame(() => { labelFrame = null; renderLabels(); });
  }

  function renderLabels() {
    labelLayer.clearLayers();
    if (!state.showLabels) return;
    const view = map.getBounds().pad(0.05);
    let drawn = 0;
    let skipped = 0;
    const tryAdd = (layer, text, color, cls) => {
      const c = centerOf(layer);
      if (!c || !view.contains(c)) return;
      if (drawn >= LABEL_CAP) { skipped++; return; }
      addLabel(c, text, color, cls);
      drawn++;
    };
    state.overlayLayers.forEach(group => group.eachLayer(l => {
      if (l._cmpOverlayLabel !== '' && l._cmpOverlayLabel != null) tryAdd(l, l._cmpOverlayLabel, null, 'overlay');
    }));
    state.layers.forEach((group, pid) => {
      const idx = projectIndex(pid);
      group.eachLayer(l => {
        const f = l.feature;
        if (!f || !isShown(f)) return;
        tryAdd(l, labelText(f), colorOf(f, idx));
      });
    });
    if (skipped) status(`Showing ${LABEL_CAP} labels — zoom in to label the rest (${skipped} more in view).`);
  }

  // -------------------------------------------------------------- imagery
  function renderImageryChoices() {
    const sel = $('cmpImagery');
    const opts = ['<option value="">None</option>'];
    state.projects.forEach(p => (p.assets || []).forEach(a => {
      opts.push(`<option value="${esc(a.cog_url)}">${esc(p.project_name)} — ${esc(a.asset_name)}</option>`);
    }));
    sel.innerHTML = opts.join('');
    // Default to the first orthomosaic (not a DEM) if there is one.
    const first = state.projects.flatMap(p => p.assets || []).find(a => !/dem/i.test(a.asset_type || '') && !/dem/i.test(a.asset_name || ''));
    sel.value = first ? first.cog_url : '';
    setImagery(sel.value);
  }

  async function setImagery(cogUrl) {
    if (state.imagery) { map.removeLayer(state.imagery); state.imagery = null; }
    if (!cogUrl) return;
    let path = cogUrl.startsWith('gs://') ? '/vsigs/' + cogUrl.slice(5) : cogUrl;
    try {
      // Same LOCAL_CS handling as the annotation page: use the server's VRT.
      const crs = await getJson(`${window.location.origin}/api/check-cog-crs?url=${encodeURIComponent(cogUrl)}`);
      if (crs && crs.is_local_cs && crs.vrt_path) path = crs.vrt_path;
    } catch (e) { /* fall back to the plain COG */ }
    state.imagery = L.tileLayer(`${window.location.origin}/tiles/WebMercatorQuad/{z}/{x}/{y}.png?url=${encodeURIComponent(path)}`, {
      pane: 'imagery', maxZoom: 2000
    }).addTo(map);
    if (!state.layers.size) {
      try {
        const b = await getJson(`${window.location.origin}/bounds?url=${encodeURIComponent(path)}`);
        if (b && b.bounds) map.fitBounds([[b.bounds[1], b.bounds[0]], [b.bounds[3], b.bounds[2]]]);
      } catch (e) { /* no bounds — keep the view */ }
    }
  }

  // ---------------------------------------------------------------- wire
  $('cmpSite').addEventListener('change', e => selectSite(e.target.value));
  $('cmpImagery').addEventListener('change', e => setImagery(e.target.value));
  $('cmpAllProjects').addEventListener('click', () => { state.projects.forEach(p => state.selected.add(p.project_id)); renderProjects(); refreshLayers(false); });
  $('cmpNoProjects').addEventListener('click', () => { state.selected.clear(); renderProjects(); refreshLayers(false); });
  $('cmpAllSpecies').addEventListener('click', () => { state.hiddenSpecies.clear(); renderSpecies(); restyle(); });
  $('cmpNoSpecies').addEventListener('click', () => { countsBy(speciesOf).forEach(([sp]) => state.hiddenSpecies.add(sp)); renderSpecies(); restyle(); });
  $('cmpColorBy').addEventListener('change', e => {
    state.colorBy = e.target.value;
    renderProjects(); renderAnnotators(); renderSpecies(); restyle();
  });
  $('cmpShowLabels').addEventListener('change', e => { state.showLabels = e.target.checked; scheduleLabels(); });
  $('cmpLabelMode').addEventListener('change', e => { state.labelMode = e.target.value; scheduleLabels(); });
  $('cmpLineWidth').addEventListener('input', e => {
    state.lineWidth = Number(e.target.value) || 4;
    $('cmpLineWidthValue').textContent = state.lineWidth;
    restyle();
  });
  map.on('moveend', scheduleLabels);
  document.querySelectorAll('.cmp-tab').forEach(b => b.addEventListener('click', () => setTab(b.dataset.tab)));
  $('cmpAttrFilter').addEventListener('input', () => renderAttributes());
  $('cmpAttrCsv').addEventListener('click', downloadAttrCsv);
  $('cmpAttrTable').addEventListener('click', e => {
    const tr = e.target.closest('tbody tr[data-row]');
    const r = tr && visibleAttrRows[Number(tr.dataset.row)];
    if (r) showOnMap([{ f: r.f, project: r.project }]);
  });
  document.querySelectorAll('.cmp-seg button').forEach(b => b.addEventListener('click', () => setView(b.dataset.view)));
  $('cmpFieldGroups').addEventListener('change', e => {
    const cb = e.target.closest('input[data-field]');
    if (!cb) return;
    if (cb.checked) state.fields.add(cb.dataset.field); else state.fields.delete(cb.dataset.field);
    setFields([...state.fields]);
  });
  document.querySelectorAll('button[data-fields]').forEach(b => b.addEventListener('click', () => {
    const which = b.dataset.fields;
    setFields(which === 'all' ? FIELDS.map(f => f.key) : which === 'none' ? [] : DEFAULT_FIELDS);
  }));
  $('cmpPairA').addEventListener('change', e => { state.pair.a = Number(e.target.value); renderAttributes(); });
  $('cmpPairB').addEventListener('change', e => { state.pair.b = Number(e.target.value); renderAttributes(); });
  $('cmpPairSwap').addEventListener('click', () => {
    [state.pair.a, state.pair.b] = [state.pair.b, state.pair.a];
    renderAttributes();
  });
  $('cmpPairIou').addEventListener('change', e => { state.pair.iou = e.target.value; renderAttributes(); });
  $('cmpPairShow').addEventListener('change', e => { state.pair.show = e.target.value; renderAttributes(); });
  $('cmpPairCsv').addEventListener('click', pairCsv);
  $('cmpPairTable').addEventListener('click', e => {
    const tr = e.target.closest('tbody tr[data-pair]');
    const r = tr && pairRows[Number(tr.dataset.pair)];
    if (!r) return;
    const pa = state.projects.find(p => p.project_id === state.pair.a);
    const pb = state.projects.find(p => p.project_id === state.pair.b);
    showOnMap([r.a && { f: r.a, project: pa }, r.b && { f: r.b, project: pb }].filter(Boolean));
  });

  loadSites();
})();
