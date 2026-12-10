/**
 * Cross-project QC dashboard renderer.
 * Consumes GET /api/db/projects/filter-options (region/year dropdowns) and
 * GET /api/db/projects/qc (rollup + per-project completeness/consistency
 * flags). No chart library and no external network requests — offline /
 * gov-network constraint, same as report.js / export.js.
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
    const el = $('qcError');
    if (el) {
      el.textContent = message;
      el.style.display = message ? 'block' : 'none';
    }
  }

  // ── Grading ────────────────────────────────────────────────────────────
  // Every flag used to be the same red pill, so a project with 1 of 500
  // annotations missing a condition looked as bad as one missing half its
  // species. Each flag now gets a level from its share of the project's
  // annotations. These are defaults: adjust the percentages here.
  //   level: 'critical' | 'warning' | 'note'  ('ok' = no flags)
  const LEVELS = {
    critical: { rank: 3, icon: '✖', label: 'Critical' },
    warning:  { rank: 2, icon: '⚠', label: 'Warning' },
    note:     { rank: 1, icon: 'ℹ', label: 'Note' },
    ok:       { rank: 0, icon: '✓', label: 'OK' },
  };
  const FLAG_RULES = {
    // share of annotations affected → level (first match wins)
    missing_species:      [{ atLeast: 0.10, level: 'critical' }, { atLeast: 0, level: 'warning' }],
    missing_condition:    [{ atLeast: 0.25, level: 'critical' }, { atLeast: 0, level: 'warning' }],
    unrecognized_species: [{ atLeast: 0.05, level: 'critical' }, { atLeast: 0, level: 'warning' }],
    attribute_issues:     [{ atLeast: 0.05, level: 'critical' }, { atLeast: 0, level: 'warning' }],
    empty:                [{ atLeast: 0, level: 'note' }],
  };
  const FLAG_LABELS = {
    missing_species: 'missing species',
    missing_condition: 'missing condition',
    unrecognized_species: 'unrecognized species code',
    attribute_issues: 'failing attribute checks',
    empty: 'No annotations yet',
  };

  function gradeFlag(flag, total) {
    const share = total > 0 ? (flag.count || 0) / total : 0;
    const rules = FLAG_RULES[flag.type] || [{ atLeast: 0, level: 'warning' }];
    const rule = rules.find(r => share >= r.atLeast) || rules[rules.length - 1];
    return { level: rule.level, share: share };
  }

  function pct(share) {
    if (share > 0 && share < 0.01) return '<1%';
    return Math.round(share * 100) + '%';
  }

  function flagChip(flag, total) {
    const g = gradeFlag(flag, total);
    const lv = LEVELS[g.level];
    let text;
    if (flag.type === 'empty') {
      text = FLAG_LABELS.empty;
    } else {
      text = flag.count + ' ' + (FLAG_LABELS[flag.type] || flag.type) + ' · ' + pct(g.share);
    }
    return {
      level: g.level,
      share: g.share,
      html: '<span class="qc-flag qc-flag--' + g.level + '" title="' + escapeHtml(lv.label + ': ' + flag.message) + '">' +
            '<span class="qc-flag-icon" aria-hidden="true">' + lv.icon + '</span>' +
            '<span class="qc-sr">' + lv.label + ': </span>' + escapeHtml(text) + '</span>',
    };
  }

  function gradeProject(p) {
    const chips = (p.flags || []).map(f => flagChip(f, p.annotation_count));
    let worst = 'ok';
    let worstShare = 0;
    chips.forEach(c => {
      if (LEVELS[c.level].rank > LEVELS[worst].rank) { worst = c.level; worstShare = c.share; }
      else if (c.level === worst) worstShare = Math.max(worstShare, c.share);
    });
    return { chips: chips, worst: worst, worstShare: worstShare };
  }

  function statTile(label, value, sub, level) {
    return (
      '<div class="cat-card stat-tile' + (level ? ' stat-tile--' + level : '') + '">' +
      '<div class="stat-label">' + escapeHtml(label) + '</div>' +
      '<div class="stat-value">' + (level ? '<span class="qc-flag-icon" aria-hidden="true">' + LEVELS[level].icon + '</span> ' : '') +
      escapeHtml(String(value)) + '</div>' +
      (sub ? '<div class="stat-sub">' + escapeHtml(sub) + '</div>' : '') +
      '</div>'
    );
  }

  function tileLevel(type, count, total) {
    if (!count) return null;
    return gradeFlag({ type: type, count: count }, total).level;
  }

  function renderSummary(data) {
    const el = $('qcSummary');
    if (!el) return;
    const rollup = data.rollup || {};
    const total = rollup.annotation_count || 0;
    const missing = rollup.missing_fields || {};
    const unrecognized = rollup.by_unrecognized_species || [];
    const unrecognizedTotal = unrecognized.reduce((sum, u) => sum + u.count, 0);
    const graded = (data.projects || []).map(gradeProject);
    const byLevel = { critical: 0, warning: 0, note: 0, ok: 0 };
    graded.forEach(g => { byLevel[g.worst]++; });
    const complete = rollup.complete_count;

    el.innerHTML = [
      statTile('Projects', (data.projects || []).length,
        byLevel.critical + ' critical · ' + byLevel.warning + ' warning · ' + byLevel.ok + ' OK'),
      statTile('Total annotations', total,
        complete != null && total ? pct(complete / total) + ' complete (species + condition)' : null),
      statTile('Missing species', missing.spcode || 0,
        total ? pct((missing.spcode || 0) / total) + ' of annotations' : null,
        tileLevel('missing_species', missing.spcode, total)),
      statTile('Missing condition', missing.con_1 || 0,
        total ? pct((missing.con_1 || 0) / total) + ' of annotations' : null,
        tileLevel('missing_condition', missing.con_1, total)),
      statTile('Unrecognized species codes', unrecognizedTotal,
        unrecognized.slice(0, 5).map(u => u.spcode + ' (' + u.count + ')').join(', ') || null,
        tileLevel('unrecognized_species', unrecognizedTotal, total)),
    ].join('');
  }

  function completeCell(p) {
    if (!p.annotation_count || p.complete_count == null) return '<td class="qc-complete">—</td>';
    const share = p.complete_count / p.annotation_count;
    return '<td class="qc-complete" title="' + p.complete_count + ' of ' + p.annotation_count +
      ' annotations have species and condition">' +
      '<span class="qc-meter"><span style="width:' + (share * 100).toFixed(1) + '%"></span></span>' +
      '<span class="qc-meter-value">' + pct(share) + '</span></td>';
  }

  function renderProjects(projects) {
    const tbody = $('qcProjectRows');
    const empty = $('qcEmpty');
    if (!tbody) return;

    if (!projects || !projects.length) {
      tbody.innerHTML = '';
      if (empty) empty.style.display = 'block';
      return;
    }
    if (empty) empty.style.display = 'none';

    // Worst level first, then the largest affected share, then name.
    const rows = projects.map(p => ({ p: p, g: gradeProject(p) }));
    rows.sort((a, b) =>
      (LEVELS[b.g.worst].rank - LEVELS[a.g.worst].rank) ||
      (b.g.worstShare - a.g.worstShare) ||
      String(a.p.project_name || '').localeCompare(String(b.p.project_name || '')));

    tbody.innerHTML = rows.map(({ p, g }) => {
      const lv = LEVELS[g.worst];
      const flagsHtml = g.chips.length
        ? g.chips.map(c => c.html).join('')
        : '<span class="qc-flag qc-flag--ok"><span class="qc-flag-icon" aria-hidden="true">✓</span>No issues</span>';
      return (
        '<tr class="qc-row--' + g.worst + '">' +
        '<td class="qc-status"><span class="qc-status-dot qc-status-dot--' + g.worst + '" aria-hidden="true">' + lv.icon + '</span>' + lv.label + '</td>' +
        '<td><a href="/report?project_id=' + p.project_id + '">' + escapeHtml(p.project_name) + '</a></td>' +
        '<td>' + (escapeHtml(p.region) || '—') + '</td>' +
        '<td>' + (p.year != null ? p.year : '—') + '</td>' +
        '<td class="qc-count-cell">' + p.annotation_count + '</td>' +
        completeCell(p) +
        '<td>' + flagsHtml + '</td>' +
        '</tr>'
      );
    }).join('');
  }

  async function loadFilterOptions() {
    try {
      const resp = await fetch('/api/db/projects/filter-options');
      if (!resp.ok) return;
      const data = await resp.json();
      const regionSel = $('qcRegion');
      const yearSel = $('qcYear');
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

  // Rapid filter changes used to fire overlapping requests, and whichever
  // answered LAST won — often an older filter's result. Now: a short debounce,
  // the previous request is cancelled, and only the newest response renders.
  let qcController = null;
  let qcSeq = 0;
  let qcDebounce = null;
  let qcHasData = false;

  function setLoading(on) {
    ['qcSummary', 'qcProjectRows'].forEach(id => {
      const el = $(id);
      if (el) el.style.opacity = on ? '0.45' : '';
    });
    const status = $('qcEmpty');
    if (on && !qcHasData && status) {
      status.textContent = 'Loading…';
      status.style.display = 'block';
    }
  }

  function scheduleLoad() {
    clearTimeout(qcDebounce);
    qcDebounce = setTimeout(loadQc, 250);
  }

  async function loadQc() {
    const region = $('qcRegion') ? $('qcRegion').value : '';
    const year = $('qcYear') ? $('qcYear').value : '';
    const scope = $('qcScope') ? $('qcScope').value : 'all';

    const params = new URLSearchParams();
    if (region) params.set('region', region);
    if (year) params.set('year', year);
    params.set('scope', scope);

    if (qcController) qcController.abort();
    const controller = new AbortController();
    qcController = controller;
    const seq = ++qcSeq;
    setLoading(true);

    try {
      const resp = await fetch('/api/db/projects/qc?' + params.toString(), { signal: controller.signal });
      if (!resp.ok) throw new Error('Failed to load QC data (' + resp.status + ')');
      const data = await resp.json();
      if (seq !== qcSeq) return; // a newer filter's request superseded this one
      showError('');
      const empty = $('qcEmpty');
      if (empty) empty.textContent = 'No projects match these filters.';
      renderSummary(data);
      renderProjects(data.projects || []);
      qcHasData = true;
      loadAttributeChecks();
    } catch (e) {
      if (e.name === 'AbortError' || seq !== qcSeq) return; // expected: superseded
      console.error('Error loading QC dashboard:', e);
      // Keep whatever was shown before (dimmed) rather than silently
      // rendering an empty dashboard that looks like "no problems".
      showError('Failed to load QC dashboard: ' + e.message + (qcHasData ? ' — showing the previous results.' : ''));
      if (!qcHasData) {
        renderSummary({ rollup: {}, projects: [] });
        renderProjects([]);
      }
    } finally {
      if (seq === qcSeq) {
        setLoading(false);
        qcController = null;
      }
    }
  }

  // ── Attribute checks (GET /api/db/projects/qc/annotations) ───────────
  const RULES_KEY = 'cat.qc.activeRules';
  let attrRules = [];       // [{id,label,severity,count,default_on,active,group}]
  let attrGroups = [];      // [{id,label}] — the tabs, in order
  const TAB_KEY = 'cat.qc.tab';
  let attrTab = (function () { try { return localStorage.getItem(TAB_KEY) || 'all'; } catch (e) { return 'all'; } })();
  let attrRows = [];
  let attrTruncated = false;
  let attrController = null;
  let attrSeq = 0;

  function savedActiveRules() {
    try {
      const raw = localStorage.getItem(RULES_KEY);
      const ids = raw ? JSON.parse(raw) : null;
      return Array.isArray(ids) ? ids : null;
    } catch (e) { return null; }
  }

  function currentFilterParams() {
    const params = new URLSearchParams();
    const region = $('qcRegion') ? $('qcRegion').value : '';
    const year = $('qcYear') ? $('qcYear').value : '';
    if (region) params.set('region', region);
    if (year) params.set('year', year);
    params.set('scope', $('qcScope') ? $('qcScope').value : 'all');
    return params;
  }

  function ruleLabel(id) {
    const r = attrRules.find(x => x.id === id);
    return r ? r.label : id;
  }

  function ruleSeverity(id) {
    const r = attrRules.find(x => x.id === id);
    return r ? r.severity : 'warning';
  }

  function activeRuleIds() {
    return attrRules.filter(r => r.active).map(r => r.id);
  }

  // Active rules shown on the current tab ('all' = every group).
  function tabRuleIds(tab) {
    tab = tab || attrTab;
    return attrRules.filter(r => r.active && (tab === 'all' || r.group === tab)).map(r => r.id);
  }

  function rowsFailing(ruleIds) {
    const set = new Set(ruleIds);
    return attrRows.filter(r => (r.rule_ids || []).some(id => set.has(id)));
  }

  function groupLevel(groupId) {
    const ids = new Set(tabRuleIds(groupId));
    const hit = attrRules.filter(r => ids.has(r.id) && r.count > 0);
    if (hit.some(r => r.severity === 'critical')) return 'critical';
    return hit.length ? 'warning' : 'ok';
  }

  function setTab(tab) {
    attrTab = tab;
    try { localStorage.setItem(TAB_KEY, tab); } catch (e) { /* ignore */ }
    renderAttributeChecks();
  }

  function renderTabs() {
    const el = $('qcTabs');
    if (!el) return;
    const tabs = [{ id: 'all', label: 'All checks' }].concat(attrGroups);
    el.innerHTML = tabs.map(t => {
      const n = rowsFailing(tabRuleIds(t.id)).length;
      const lv = groupLevel(t.id);
      const on = t.id === attrTab;
      return '<button type="button" role="tab" class="qc-tab' + (on ? ' active' : '') + '" aria-selected="' + on +
        '" data-tab="' + escapeHtml(t.id) + '">' + escapeHtml(t.label) +
        '<span class="qc-tab-count' + (n ? ' has-' + lv : '') + '" title="' + n + ' annotation(s) flagged">' + n + '</span></button>';
    }).join('');
    el.querySelectorAll('button[data-tab]').forEach(b => b.addEventListener('click', () => setTab(b.dataset.tab)));
  }

  // "All checks" tab: one card per group instead of 30+ rule chips.
  function renderGroupCards() {
    const el = $('qcRules');
    el.className = 'qc-group-list';
    el.innerHTML = attrGroups.map(g => {
      const rules = attrRules.filter(r => r.group === g.id);
      const on = rules.filter(r => r.active);
      const n = rowsFailing(on.map(r => r.id)).length;
      const failing = on.filter(r => r.count > 0).length;
      const lv = groupLevel(g.id);
      return '<button type="button" class="qc-group-card lv-' + lv + '" data-tab="' + escapeHtml(g.id) + '">' +
        '<div class="g-name">' + escapeHtml(g.label) + '</div>' +
        '<div class="g-num">' + (lv === 'ok' ? '<span class="qc-flag-icon" style="color:var(--qc-ok)">✓</span> ' : '') + n + '</div>' +
        '<div class="g-sub">' + (n === 1 ? 'annotation' : 'annotations') + ' flagged · ' + failing + ' of ' + on.length +
        ' checks failing' + (on.length < rules.length ? ' · ' + (rules.length - on.length) + ' off' : '') + '</div></button>';
    }).join('');
    el.querySelectorAll('button[data-tab]').forEach(b => b.addEventListener('click', () => setTab(b.dataset.tab)));
  }

  async function loadAttributeChecks() {
    const params = currentFilterParams();
    const saved = savedActiveRules();
    // An empty saved list means "all off"; send a value the server ignores
    // would revert to defaults, so short-circuit instead.
    if (saved && !saved.length && attrRules.length) {
      attrRules.forEach(r => { r.active = false; });
      attrRows = [];
      renderAttributeChecks();
      return;
    }
    if (saved && saved.length) params.set('rules', saved.join(','));

    if (attrController) attrController.abort();
    const controller = new AbortController();
    attrController = controller;
    const seq = ++attrSeq;
    const tbody = $('qcAttrRows');
    if (tbody) tbody.style.opacity = '0.45';
    try {
      const resp = await fetch('/api/db/projects/qc/annotations?' + params.toString(), { signal: controller.signal });
      if (!resp.ok) throw new Error('Failed to load attribute checks (' + resp.status + ')');
      const data = await resp.json();
      if (seq !== attrSeq) return;
      attrRules = data.rules || [];
      attrGroups = data.groups || [];
      if (attrTab !== 'all' && !attrGroups.some(g => g.id === attrTab)) attrTab = 'all';
      attrRows = data.rows || [];
      attrTruncated = !!data.truncated;
      renderAttributeChecks(data.flagged_count);
    } catch (e) {
      if (e.name === 'AbortError' || seq !== attrSeq) return;
      console.error('Error loading attribute checks:', e);
      showError('Failed to load attribute checks: ' + e.message);
    } finally {
      if (seq === attrSeq) {
        if (tbody) tbody.style.opacity = '';
        attrController = null;
      }
    }
  }

  function toggleRule(id) {
    const rule = attrRules.find(r => r.id === id);
    if (!rule) return;
    rule.active = !rule.active;
    try { localStorage.setItem(RULES_KEY, JSON.stringify(activeRuleIds())); } catch (e) { /* ignore */ }
    loadAttributeChecks();
  }

  function renderRuleChips() {
    const el = $('qcRules');
    if (!el) return;
    const hint = $('qcTabHint');
    if (attrTab === 'all') {
      if (hint) hint.textContent = 'Every check that is on. Open a tab to see its checks and switch them on or off.';
      renderGroupCards();
      return;
    }
    if (hint) hint.textContent = 'Click a check to switch it on or off. The list shows annotations failing any check on this tab.';
    el.className = 'qc-rules';
    el.innerHTML = attrRules.filter(r => r.group === attrTab).map(r => {
      const level = r.severity === 'critical' ? 'critical' : 'warning';
      const cls = 'qc-rule qc-rule--' + level + (r.count ? ' is-hit' : '') + (r.active ? '' : ' is-off');
      const title = (r.active ? 'On' : 'Off') + ' — click to turn ' + (r.active ? 'off' : 'on') +
        '. ' + r.count + ' annotation(s) fail this check.' +
        (r.default_on ? '' : ' Off by default: juvenile is stored as 0/-1, so read literally this matches every colony with old dead.');
      return '<button type="button" class="' + cls + '" data-rule="' + escapeHtml(r.id) + '" aria-pressed="' + (r.active ? 'true' : 'false') +
        '" title="' + escapeHtml(title) + '">' +
        '<span class="qc-flag-icon" aria-hidden="true">' + LEVELS[level].icon + '</span>' +
        '<span>' + escapeHtml(r.label) + '</span><span class="qc-rule-count">' + r.count + '</span></button>';
    }).join('');
    el.querySelectorAll('button[data-rule]').forEach(btn => {
      btn.addEventListener('click', () => toggleRule(btn.getAttribute('data-rule')));
    });
  }

  function rowText(r) {
    return [r.project_name, r.colony_id, r.analyst, r.site, r.transect, r.segment, r.spcode]
      .concat((r.rule_ids || []).map(ruleLabel)).join(' ').toLowerCase();
  }

  function visibleAttrRows() {
    const q = ($('qcAttrFilter') ? $('qcAttrFilter').value : '').trim().toLowerCase();
    const active = new Set(tabRuleIds());
    return attrRows.filter(r => (r.rule_ids || []).some(id => active.has(id)) && (!q || rowText(r).includes(q)));
  }

  let lastFlaggedCount = null;

  function renderAttributeChecks(flaggedCount) {
    if (flaggedCount != null) lastFlaggedCount = flaggedCount;
    flaggedCount = lastFlaggedCount;
    renderTabs();
    renderRuleChips();
    const tbody = $('qcAttrRows');
    const empty = $('qcAttrEmpty');
    const count = $('qcAttrCount');
    if (!tbody) return;
    const active = new Set(tabRuleIds());
    const rows = visibleAttrRows();
    if (count) {
      let text = rows.length + ' flagged annotation' + (rows.length === 1 ? '' : 's');
      if (attrTruncated && flaggedCount != null) text += ' (showing the first ' + attrRows.length + ' of ' + flaggedCount + ')';
      count.textContent = text;
    }
    if (empty) empty.style.display = rows.length ? 'none' : 'block';
    tbody.innerHTML = rows.map(r => {
      const chips = (r.rule_ids || []).filter(id => active.has(id)).map(id => {
        const level = ruleSeverity(id) === 'critical' ? 'critical' : 'warning';
        return '<span class="qc-flag qc-flag--' + level + '"><span class="qc-flag-icon" aria-hidden="true">' +
          LEVELS[level].icon + '</span>' + escapeHtml(ruleLabel(id)) + '</span>';
      }).join('');
      const href = '/annotation.html?project_id=' + encodeURIComponent(r.project_id) +
        '&annotation_id=' + encodeURIComponent(r.annotation_id);
      const dash = v => (v == null || v === '' ? '—' : escapeHtml(v));
      return '<tr>' +
        '<td>' + dash(r.project_name) + '</td>' +
        '<td>' + dash(r.colony_id) + '</td>' +
        '<td>' + dash(r.analyst) + '</td>' +
        '<td>' + dash(r.site) + '</td>' +
        '<td>' + dash(r.transect) + '</td>' +
        '<td>' + dash(r.segment) + '</td>' +
        '<td>' + dash(r.spcode) + '</td>' +
        '<td class="qc-rule-cell">' + chips + '</td>' +
        '<td><a href="' + href + '" target="_blank" rel="noopener">Open</a></td>' +
        '</tr>';
    }).join('');
  }

  function csvCell(v) {
    const s = v == null ? '' : String(v);
    return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  }

  function downloadFlaggedCsv() {
    const active = new Set(tabRuleIds());
    const header = ['project_id', 'project_name', 'annotation_id', 'colony_id', 'analyst', 'site', 'transect',
      'segment', 'spcode', 'failed_checks'];
    const lines = [header.join(',')].concat(visibleAttrRows().map(r => [
      r.project_id, r.project_name, r.annotation_id, r.colony_id, r.analyst, r.site, r.transect, r.segment, r.spcode,
      (r.rule_ids || []).filter(id => active.has(id)).map(ruleLabel).join('; '),
    ].map(csvCell).join(',')));
    const blob = new Blob([lines.join('\r\n')], { type: 'text/csv' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'cat_qc_flagged_' + new Date().toISOString().slice(0, 10) + '.csv';
    document.body.appendChild(a);
    a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 0);
  }

  function init() {
    loadFilterOptions();
    loadQc();

    const attrFilter = $('qcAttrFilter');
    if (attrFilter) attrFilter.addEventListener('input', () => renderAttributeChecks());
    const attrCsv = $('qcAttrCsv');
    if (attrCsv) attrCsv.addEventListener('click', downloadFlaggedCsv);

    const regionSel = $('qcRegion');
    const yearSel = $('qcYear');
    const scopeSel = $('qcScope');
    if (regionSel) regionSel.addEventListener('change', scheduleLoad);
    if (yearSel) yearSel.addEventListener('change', scheduleLoad);
    if (scopeSel) scopeSel.addEventListener('change', scheduleLoad);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
