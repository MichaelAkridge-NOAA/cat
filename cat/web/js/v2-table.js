// ============================================================
//  CAT v2 — Enhanced Table Features
//  Sortable columns, resizable panel, arrow-key navigation,
//  batch/bulk column fill, column visibility manager
// ============================================================

(function () {
  'use strict';

  // ── Sort persistence ──
  const _SORT_KEY = 'cat_table_sort';
  function _loadSort() {
    try { return JSON.parse(localStorage.getItem(_SORT_KEY) || 'null'); } catch (_) { return null; }
  }
  function _saveSort(col, dir) {
    try { localStorage.setItem(_SORT_KEY, JSON.stringify({ column: col, direction: dir })); } catch (_) {}
  }

  // ── State ──
  let _filterQuery = '';        // active search string
  const _savedSort = _loadSort();
  let sortColumn = _savedSort ? _savedSort.column : null;
  let sortDirection = _savedSort ? _savedSort.direction : 'asc';
  let kbRow = -1;               // keyboard-nav row index
  let kbCol = -1;               // keyboard-nav col index
  let tableSizeMode = 'md';     // 'sm' | 'md' | 'lg' | 'xl'
  let clipboard = null;         // copy/paste buffer
  let selectedCells = [];       // multi-select cells {row, col, value}
  let selectedRows = new Set(); // multi-row selection for bulk update
  let _lastCheckedIdx = -1;    // for shift+click range selection

  const TABLE_SIZES = {
    sm: 120,
    md: 200,
    lg: 350,
    xl: 550,
    max: 900
  };

  // Column definitions — field name → header display name
  // Order matches the <th> elements in the HTML
  const DEFAULT_COLUMNS = [
    { field: 'id',            label: 'ID',            sortable: true,  batchFill: false, visible: true  },
    { field: 'type',          label: 'Type',          sortable: true,  batchFill: false, visible: false },
    { field: 'site',          label: 'Site',          sortable: true,  batchFill: false, visible: true  },
    { field: 'spcode',        label: 'Species',       sortable: true,  batchFill: true,  visible: true  },
    { field: 'juvenile',      label: 'Juvenile',      sortable: true,  batchFill: true,  visible: true  },
    { field: 'juv_substrate', label: 'JUV_SUBSTRATE', sortable: true,  batchFill: true,  visible: true  },
    { field: 'analyst',       label: 'Analyst',       sortable: true,  batchFill: true,  visible: false },
    { field: 'obs_year',      label: 'Year',          sortable: true,  batchFill: true,  visible: false },
    { field: 'mission_id',    label: 'Mission',       sortable: true,  batchFill: true,  visible: false },
    { field: 'segment',       label: 'Segment',       sortable: true,  batchFill: true,  visible: true  },
    { field: 'transect',      label: 'Transect',      sortable: true,  batchFill: true,  visible: true  },
    { field: 'morph_code',    label: 'Morph',         sortable: true,  batchFill: true,  visible: true  },
    { field: 'old_dead',      label: 'Old Dead %',    sortable: true,  batchFill: true,  visible: false },
    { field: 'remnant',       label: 'Remnant',       sortable: true,  batchFill: true,  visible: false },
    { field: 'ex_bound',      label: 'Ex Bound',      sortable: true,  batchFill: true,  visible: false },
    { field: 'no_colony',     label: 'No Colony',     sortable: true,  batchFill: true,  visible: false },
    { field: 'seglength',     label: 'Seg Length',     sortable: true,  batchFill: true,  visible: false },
    { field: 'segwidth',      label: 'Seg Width',      sortable: true,  batchFill: true,  visible: false },
    { field: 'line_length_m', label: 'Line Length (m)', sortable: true, batchFill: false, visible: false },
    { field: 'annotation_time_seconds', label: 'Draw Time', sortable: true, batchFill: false, visible: false },
    { field: 'edit_time_seconds', label: 'Edit Time', sortable: true, batchFill: false, visible: false },
    { field: 'rdcause1',      label: 'RD Cause 1',    sortable: true,  batchFill: true,  visible: false },
    { field: 'rd_1',          label: 'RD 1 %',        sortable: true,  batchFill: true,  visible: false },
    { field: 'rdcause2',      label: 'RD Cause 2',    sortable: true,  batchFill: true,  visible: false },
    { field: 'rd_2',          label: 'RD 2 %',        sortable: true,  batchFill: true,  visible: false },
    { field: 'rdcause3',      label: 'RD Cause 3',    sortable: true,  batchFill: true,  visible: false },
    { field: 'rd_3',          label: 'RD 3 %',        sortable: true,  batchFill: true,  visible: false },
    { field: 'con_1',         label: 'Condition 1',    sortable: true,  batchFill: true,  visible: false },
    { field: 'extent_1',      label: 'Extent 1',      sortable: true,  batchFill: true,  visible: false },
    { field: 'sev_1',         label: 'Severity 1',    sortable: true,  batchFill: true,  visible: false },
    { field: 'con_2',         label: 'Condition 2',    sortable: true,  batchFill: true,  visible: false },
    { field: 'extent_2',      label: 'Extent 2',      sortable: true,  batchFill: true,  visible: false },
    { field: 'sev_2',         label: 'Severity 2',    sortable: true,  batchFill: true,  visible: false },
    { field: 'con_3',         label: 'Condition 3',    sortable: true,  batchFill: true,  visible: false },
    { field: 'extent_3',      label: 'Extent 3',      sortable: true,  batchFill: true,  visible: false },
    { field: 'sev_3',         label: 'Severity 3',    sortable: true,  batchFill: true,  visible: false },
    { field: 'actions',       label: 'Actions',       sortable: false, batchFill: false, visible: true  },
    { field: 'created_at',    label: 'Created',       sortable: true,  batchFill: false, visible: false }
  ];

  // Load saved visibility from localStorage, falling back to defaults
  const COL_VIS_KEY = 'cat_column_visibility';
  const COLUMNS = DEFAULT_COLUMNS.map(col => {
    const saved = loadColumnVisibility();
    if (saved && col.field in saved) {
      return { ...col, visible: saved[col.field] };
    }
    return { ...col };
  });

  function loadColumnVisibility() {
    try {
      const raw = localStorage.getItem(COL_VIS_KEY);
      return raw ? JSON.parse(raw) : null;
    } catch (e) { return null; }
  }

  function saveColumnVisibility() {
    const vis = {};
    COLUMNS.forEach(c => { vis[c.field] = c.visible; });
    try { localStorage.setItem(COL_VIS_KEY, JSON.stringify(vis)); } catch (e) { /* ignore */ }
  }

  // ── Checkbox column offset helper ──
  // Returns 1 when the row-select checkbox column has been injected, 0 otherwise.
  // All positional column logic (visibility, sort, headers) must add this offset.
  function _cbOff() {
    return document.querySelector('#annotationTable thead .row-select-th') ? 1 : 0;
  }

  // ===================================================================
  //  SORT — click header to sort annotation table
  // ===================================================================
  function initSortableHeaders() {
    // We hook into updateAnnotationTable to re-apply sort after table refresh
    const origUpdate = window.updateAnnotationTable;
    if (typeof origUpdate === 'function') {
      let _deferredRebuild = null;
      window.updateAnnotationTable = function () {
        // Never rebuild the table under an open cell editor: an autosave
        // finishing mid-edit used to wipe the editor (and what was being
        // typed), and broke Tab-to-next-cell. Retry once the edit is done.
        if (document.querySelector('#annotationTable td.editing')) {
          if (!_deferredRebuild) {
            _deferredRebuild = setInterval(() => {
              if (document.querySelector('#annotationTable td.editing')) return;
              clearInterval(_deferredRebuild);
              _deferredRebuild = null;
              window.updateAnnotationTable();
            }, 300);
          }
          return;
        }
        origUpdate.apply(this, arguments);
        if (typeof window.catRefreshRowSaveStates === 'function') window.catRefreshRowSaveStates();
        injectRowCheckboxes();          // add checkbox column (must be first)
        applyColumnVisibility();
        applySortableHeaders();
        applyTableSize();
        if (_filterQuery) _applyFilter(_filterQuery); // re-apply active filter
        if (sortColumn) {
          sortTableByColumn(sortColumn, sortDirection, false);
        }
        updateSelectionUI();
      };
    }
  }

  function applySortableHeaders() {
    const table = document.getElementById('annotationTable');
    if (!table) return;
    const headers = table.querySelectorAll('thead th');
    const off = _cbOff();

    headers.forEach((th, idx) => {
      const col = COLUMNS[idx - off];
      if (!col || !col.sortable) return;

      th.classList.add('sortable');
      if (col.batchFill) {
        th.classList.add('batch-fillable');
        // Add batch-fill button
        if (!th.querySelector('.batch-fill-btn')) {
          const btn = document.createElement('button');
          btn.className = 'batch-fill-btn';
          btn.title = `Batch fill "${col.label}" for all rows`;
          btn.textContent = '⬇';
          btn.addEventListener('click', (e) => {
            e.stopPropagation();
            openBatchFillModal(col.field, col.label);
          });
          th.style.position = 'relative';
          th.appendChild(btn);
        }
      }

      // Update sort indicator
      th.classList.remove('sort-asc', 'sort-desc');
      if (sortColumn === col.field) {
        th.classList.add(sortDirection === 'asc' ? 'sort-asc' : 'sort-desc');
      }

      // Click handler
      th.onclick = () => {
        if (sortColumn === col.field) {
          sortDirection = sortDirection === 'asc' ? 'desc' : 'asc';
        } else {
          sortColumn = col.field;
          sortDirection = 'asc';
        }
        sortTableByColumn(sortColumn, sortDirection, true);
        _saveSort(sortColumn, sortDirection);
      };
    });
  }

  function sortTableByColumn(field, direction, reRender) {
    const table = document.getElementById('annotationTable');
    if (!table) return;
    const tbody = table.querySelector('tbody');
    if (!tbody) return;

    const rows = Array.from(tbody.querySelectorAll('tr'));
    if (rows.length <= 1 && rows[0] && rows[0].cells.length === 1) return; // "no annotations" row

    rows.sort((a, b) => {
      const colIdx = COLUMNS.findIndex(c => c.field === field);
      if (colIdx === -1) return 0;
      const cellIdx = colIdx + _cbOff();
      const aText = (a.cells[cellIdx]?.textContent || '').trim();
      const bText = (b.cells[cellIdx]?.textContent || '').trim();

      // Date sort for created_at
      if (field === 'created_at' || field === 'annotation_time_seconds' || field === 'edit_time_seconds') {
        // Sort on the raw timestamp in data-sort, not the displayed text
        // (re-parsing a formatted date is locale/browser dependent).
        const aT = Number(a.cells[cellIdx]?.dataset.sort) || 0;
        const bT = Number(b.cells[cellIdx]?.dataset.sort) || 0;
        return direction === 'asc' ? aT - bT : bT - aT;
      }
      // Try numeric sort
      const aNum = parseFloat(aText);
      const bNum = parseFloat(bText);
      if (!isNaN(aNum) && !isNaN(bNum)) {
        return direction === 'asc' ? aNum - bNum : bNum - aNum;
      }
      // String sort
      const cmp = aText.localeCompare(bText, undefined, { numeric: true, sensitivity: 'base' });
      return direction === 'asc' ? cmp : -cmp;
    });

    rows.forEach(row => tbody.appendChild(row));

    // Update header indicators
    applySortableHeaders();
  }

  // ===================================================================
  //  TABLE SIZE — resizable annotation panel
  // ===================================================================
  function injectTableSizeControls() {
    const waitForPanel = setInterval(() => {
      const listHeader = document.querySelector('#annotationsListSectionContent')?.previousElementSibling;
      if (!listHeader) return;
      clearInterval(waitForPanel);

      // Insert size buttons
      const controls = document.createElement('div');
      controls.className = 'table-size-controls';
      controls.id = 'v2TableSizeControls';
      controls.innerHTML = `
        <button class="table-size-btn" data-size="sm" title="Small table">S</button>
        <button class="table-size-btn active" data-size="md" title="Medium table">M</button>
        <button class="table-size-btn" data-size="lg" title="Large table">L</button>
        <button class="table-size-btn" data-size="xl" title="Extra-large table">XL</button>
        <button class="table-size-btn" data-size="max" title="Maximum table">MAX</button>
      `;

      // Append next to the h3
      const h3 = listHeader.querySelector('h3') || listHeader.querySelector('div');
      if (h3) {
        h3.parentElement.appendChild(controls);
      }

      controls.addEventListener('click', (e) => {
        const btn = e.target.closest('.table-size-btn');
        if (!btn) return;
        e.stopPropagation(); // Prevent parent section collapse toggle
        tableSizeMode = btn.dataset.size;
        controls.querySelectorAll('.table-size-btn').forEach(b => b.classList.remove('active'));
        btn.classList.add('active');
        // A preset means "size by the table again": drop any dragged height.
        const fp = document.getElementById('annotationFormPanel');
        if (fp) _clearFloatPanelHeight(fp);
        applyTableSize();
      });

      // Also add drag-resize handle to annotation panel
      const panel = document.getElementById('annotationFormPanel');
      if (panel && !panel.querySelector('.resize-handle')) {
        // Deliberately NOT setting panel.style.position here. `.annotation-panel`
        // is already position:absolute in annotation-panels.css, so the inline
        // write was redundant in the default float layout — and because inline
        // styles beat stylesheets it permanently defeated the two layouts that
        // reposition the panel: dock-right's position:fixed, and the popout's
        // position:static (which only survived by shouting !important at it).
        const handle = document.createElement('div');
        handle.className = 'resize-handle';
        handle.title = 'Drag to resize';
        panel.insertBefore(handle, panel.firstChild);

        // Dragging sets a real panel HEIGHT (via --float-panel-h + the
        // .panel-user-sized class), and the table grows to fill it. It used
        // to set only max-height, so the panel could never get taller than
        // its content: with few or no annotations the drag stopped short.
        // A CSS variable rather than inline height/max-height so the docked
        // and pop-out layouts (which size the panel themselves) are never
        // overridden. Double-click the handle to go back to automatic size.
        handle.title = 'Drag to resize · double-click to reset';
        handle.addEventListener('pointerdown', (e) => {
          e.preventDefault();
          e.stopPropagation(); // Prevent parent handlers
          const startY = e.clientY;
          const startH = panel.getBoundingClientRect().height;
          handle.classList.add('dragging');
          handle.setPointerCapture && handle.setPointerCapture(e.pointerId);
          const onMove = (ev) => _setFloatPanelHeight(panel, startH + (startY - ev.clientY), false);
          const onUp = () => {
            handle.classList.remove('dragging');
            handle.removeEventListener('pointermove', onMove);
            handle.removeEventListener('pointerup', onUp);
            handle.removeEventListener('pointercancel', onUp);
            if (panel.classList.contains('panel-user-sized')) {
              _setFloatPanelHeight(panel, panel.getBoundingClientRect().height, true);
            }
          };
          handle.addEventListener('pointermove', onMove);
          handle.addEventListener('pointerup', onUp);
          handle.addEventListener('pointercancel', onUp);
        });
        handle.addEventListener('dblclick', (e) => { e.stopPropagation(); _clearFloatPanelHeight(panel); });

        // Restore the last dragged height; keep it inside the window.
        let saved = NaN;
        try { saved = parseInt(localStorage.getItem(FLOAT_PANEL_H_KEY), 10); } catch (err) {}
        if (isFinite(saved) && saved > 0) _setFloatPanelHeight(panel, saved, false);
        window.addEventListener('resize', () => {
          if (panel.classList.contains('panel-user-sized')) {
            _setFloatPanelHeight(panel, parseFloat(panel.style.getPropertyValue('--float-panel-h')) || 0, false);
          }
        });
      }
    }, 300);
  }

  const FLOAT_PANEL_H_KEY = 'cat_float_panel_h';
  // Between a usable minimum and the full window below the top navbar.
  function _setFloatPanelHeight(panel, px, persist) {
    const maxH = Math.max(120, window.innerHeight - 60);
    const h = Math.round(Math.max(120, Math.min(maxH, px)));
    panel.style.setProperty('--float-panel-h', h + 'px');
    panel.classList.add('panel-user-sized');
    if (persist) { try { localStorage.setItem(FLOAT_PANEL_H_KEY, String(h)); } catch (e) {} }
  }
  function _clearFloatPanelHeight(panel) {
    panel.classList.remove('panel-user-sized');
    panel.style.removeProperty('--float-panel-h');
    try { localStorage.removeItem(FLOAT_PANEL_H_KEY); } catch (e) {}
  }

  function applyTableSize() {
    const container = document.querySelector('.annotation-table-container');
    if (container) {
      container.style.maxHeight = TABLE_SIZES[tableSizeMode] + 'px';
      container.style.minHeight = Math.min(80, TABLE_SIZES[tableSizeMode]) + 'px';
    }
  }

  // ===================================================================
  //  COLUMN VISIBILITY — show/hide columns, persisted to localStorage
  // ===================================================================
  function applyColumnVisibility() {
    const table = document.getElementById('annotationTable');
    if (!table) return;

    const headers = table.querySelectorAll('thead th');
    const rows = table.querySelectorAll('tbody tr');
    const off = _cbOff();

    COLUMNS.forEach((col, idx) => {
      const display = col.visible ? '' : 'none';
      const cellIdx = idx + off;
      if (headers[cellIdx]) headers[cellIdx].style.display = display;
      rows.forEach(row => {
        if (row.cells[cellIdx]) row.cells[cellIdx].style.display = display;
      });
    });
  }

  function injectColumnPicker() {
    const waitForPanel = setInterval(() => {
      const listHeader = document.querySelector('#annotationsListSectionContent')?.previousElementSibling;
      if (!listHeader) return;
      clearInterval(waitForPanel);

      if (document.getElementById('v2ColPickerBtn')) return;

      // Gear button
      const btn = document.createElement('button');
      btn.id = 'v2ColPickerBtn';
      btn.className = 'v2-tool-btn';
      btn.title = 'Show/hide table columns';
      btn.textContent = '⚙ Columns';
      btn.style.cssText = 'margin-left:8px;padding:3px 8px;font-size:11px;background:#f1f5f9;border:1px solid #cbd5e1;border-radius:4px;cursor:pointer;font-weight:600;color:#475569;';

      // Column chooser is a centred popup, not a dropdown. The old dropdown
      // hung off the button with a fixed 400px height; with the table docked
      // at the bottom of the screen it opened below the window edge and the
      // panel clipped it, so most of the ~35 columns were unreachable.
      // position:fixed + a multi-column grid sized to the viewport keeps
      // every column on screen. It lives inside #annotationFormPanel (not
      // <body>) so it also works in the pop-out window, which hides every
      // other body child.
      const overlay = document.createElement('div');
      overlay.id = 'v2ColPickerDropdown';
      overlay.className = 'v2-colpicker-overlay';
      overlay.style.display = 'none';
      overlay.innerHTML = `
        <div class="v2-colpicker" role="dialog" aria-modal="true" aria-labelledby="v2ColPickerTitle">
          <div class="v2-colpicker-head">
            <h3 id="v2ColPickerTitle">Visible columns <span class="v2-colpicker-count"></span></h3>
            <button type="button" class="v2-colpicker-close" title="Close (Esc)">✕</button>
          </div>
          <div class="v2-colpicker-tools">
            <input type="search" class="v2-colpicker-search" placeholder="Filter columns…" autocomplete="off">
            <span class="v2-colpicker-presets">
              <button type="button" data-preset="all">Show all</button>
              <button type="button" data-preset="none">Hide all</button>
              <button type="button" data-preset="core">Core</button>
              <button type="button" data-preset="minimal">Minimal</button>
            </span>
          </div>
          <div class="v2-colpicker-grid"></div>
          <div class="v2-colpicker-foot">
            <span class="v2-colpicker-hint">Changes apply right away and are remembered in this browser.</span>
            <button type="button" class="btn btn-primary btn-sm v2-colpicker-done">Done</button>
          </div>
        </div>`;
      const grid = overlay.querySelector('.v2-colpicker-grid');
      const search = overlay.querySelector('.v2-colpicker-search');
      const countEl = overlay.querySelector('.v2-colpicker-count');

      const updateCount = () => {
        const pickable = COLUMNS.filter(c => c.field !== 'actions');
        countEl.textContent = `(${pickable.filter(c => c.visible).length} of ${pickable.length})`;
      };

      // Column checkboxes
      COLUMNS.forEach((col, idx) => {
        if (col.field === 'actions') return; // always visible
        const item = document.createElement('label');
        item.className = 'v2-colpicker-item';
        item.dataset.label = (col.label || col.field).toLowerCase();
        const cb = document.createElement('input');
        cb.type = 'checkbox';
        cb.checked = col.visible;
        cb.dataset.colIdx = idx;
        cb.addEventListener('change', () => {
          COLUMNS[idx].visible = cb.checked;
          saveColumnVisibility();
          applyColumnVisibility();
          updateCount();
        });
        item.appendChild(cb);
        item.appendChild(document.createTextNode(col.label));
        grid.appendChild(item);
      });

      const openPicker = () => {
        overlay.querySelectorAll('input[data-col-idx]').forEach(cb => { cb.checked = !!COLUMNS[+cb.dataset.colIdx].visible; });
        search.value = '';
        grid.querySelectorAll('.v2-colpicker-item').forEach(it => { it.style.display = ''; });
        updateCount();
        overlay.style.display = 'flex';
        setTimeout(() => search.focus(), 30);
      };
      const closePicker = () => { overlay.style.display = 'none'; };

      // Stop propagation so clicks don't bubble to the section header's
      // onclick (which would collapse the annotations list).
      const wrapper = document.createElement('div');
      wrapper.style.cssText = 'position:relative;display:inline-block;';
      wrapper.addEventListener('click', (e) => e.stopPropagation());
      wrapper.appendChild(btn);
      overlay.addEventListener('click', (e) => {
        e.stopPropagation();
        if (e.target === overlay) closePicker(); // backdrop click
      });
      overlay.querySelector('.v2-colpicker-close').addEventListener('click', closePicker);
      overlay.querySelector('.v2-colpicker-done').addEventListener('click', closePicker);
      overlay.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closePicker(); }
      });
      search.addEventListener('input', () => {
        const q = search.value.trim().toLowerCase();
        grid.querySelectorAll('.v2-colpicker-item').forEach(it => {
          it.style.display = !q || it.dataset.label.includes(q) ? '' : 'none';
        });
      });
      (document.getElementById('annotationFormPanel') || document.body).appendChild(overlay);

      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        overlay.style.display === 'none' ? openPicker() : closePicker();
      });

      // Preset handlers
      overlay.querySelector('.v2-colpicker-presets').addEventListener('click', (e) => {
        const presetBtn = e.target.closest('button[data-preset]');
        if (!presetBtn) return;
        const preset = presetBtn.dataset.preset;

        const coreFields = ['id', 'site', 'spcode', 'juvenile', 'juv_substrate', 'segment', 'transect', 'morph_code', 'actions'];
        const minimalFields = ['id', 'site', 'spcode', 'morph_code', 'actions'];

        COLUMNS.forEach((col, idx) => {
          if (col.field === 'actions') { col.visible = true; return; }
          if (preset === 'all') col.visible = true;
          else if (preset === 'none') col.visible = col.field === 'id'; // keep a row identifier
          else if (preset === 'core') col.visible = coreFields.includes(col.field);
          else if (preset === 'minimal') col.visible = minimalFields.includes(col.field);
          // Update checkbox
          const cb = overlay.querySelector(`input[data-col-idx="${idx}"]`);
          if (cb) cb.checked = col.visible;
        });
        saveColumnVisibility();
        applyColumnVisibility();
        updateCount();
      });

      // Insert after size controls or into header
      const sizeControls = document.getElementById('v2TableSizeControls');
      if (sizeControls) {
        sizeControls.parentElement.appendChild(wrapper);
      } else {
        const h3 = listHeader.querySelector('h3') || listHeader.querySelector('div');
        if (h3) h3.parentElement.appendChild(wrapper);
      }
    }, 300);
  }

  // ===================================================================
  //  ARROW KEY NAV — move between editable cells with arrow keys
  // ===================================================================
  function initArrowKeyNav() {
    document.addEventListener('keydown', function (e) {
      const table = document.getElementById('annotationTable');
      if (!table) return;

      // Copy/Paste shortcuts
      if ((e.ctrlKey || e.metaKey) && e.key === 'c') {
        handleCopy(e);
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key === 'v') {
        handlePaste(e);
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key === 'd') {
        e.preventDefault();
        handleDuplicateDown(e);
        return;
      }

      // Arrow key navigation
      if (!['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Enter', 'Tab'].includes(e.key)) return;

      // Only activate if we have a focused cell or the table is focused
      const activeCell = table.querySelector('td.kb-focus');
      // The element being edited is the event's target (more reliable than
      // document.activeElement, which isn't the input if the window lost focus).
      const editingEl = (e.target && (e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT'))
        ? e.target : document.activeElement;
      const editingInTable = !!(editingEl && (editingEl.tagName === 'INPUT' || editingEl.tagName === 'SELECT') &&
        editingEl.closest && editingEl.closest('#annotationTable'));
      // A key from an editor that has already closed itself on this same
      // keypress (e.g. species autocomplete saves on Enter and swaps the input
      // for text) arrives with a detached input as target. It was handled —
      // don't treat it as "Enter on the focused cell" and reopen the editor.
      const fromEditor = !!(e.target && ['INPUT', 'SELECT', 'TEXTAREA'].includes(e.target.tagName));
      if (fromEditor && !editingInTable) return;
      if (!editingInTable && !activeCell && document.activeElement.tagName !== 'TD') return;
      // Typing in any other field (form, filter box…): leave the keys alone.
      const ae = document.activeElement;
      if (!editingInTable && ae && (ae.tagName === 'INPUT' || ae.tagName === 'SELECT' || ae.tagName === 'TEXTAREA' || ae.isContentEditable)) return;
      if (editingInTable) {
        // Tab / Shift+Tab while editing: save this cell, then open the
        // next / previous EDITABLE cell's editor (spreadsheet-style).
        if (e.key === 'Tab') {
          const td = editingEl.closest('td');
          if (td && td.dataset && td.dataset.field) {
            e.preventDefault();
            const target = _neighbourEditableKey(table, td, e.shiftKey);
            // Commit the edit (may rebuild the table). The species
            // autocomplete may already have saved on this same Tab.
            if (editingEl.isConnected) {
              if (document.activeElement === editingEl) editingEl.blur();
              // blur() fires no event when the window itself isn't focused;
              // if the cell is still in edit mode, commit it explicitly.
              if (editingEl.isConnected && td.classList.contains('editing')) {
                editingEl.dispatchEvent(new FocusEvent('blur'));
              }
            }
            if (target) setTimeout(() => _focusEditableByKey(target, true), 0);
          }
          return;
        }
        // Allow Enter to move down after editing
        if (e.key === 'Enter') {
          e.preventDefault();
          const td = document.activeElement.closest('td');
          if (td) {
            document.activeElement.blur();
            const row = td.parentElement;
            const cells = Array.from(row.cells);
            const colIdx = cells.indexOf(td);
            const rows = Array.from(table.querySelector('tbody').querySelectorAll('tr'));
            const rowIdx = rows.indexOf(row);
            
            if (e.key === 'Tab') {
              // Tab moves right (or to next row)
              if (e.shiftKey) {
                navigateToCell(table, rowIdx, colIdx - 1);
              } else {
                navigateToCell(table, rowIdx, colIdx + 1);
              }
            } else {
              // Enter moves down
              navigateToCell(table, rowIdx + 1, colIdx);
            }
          }
        }
        return;
      }

      e.preventDefault();

      // Tab on a focused (not editing) cell: move to the next / previous
      // editable cell. It used to be swallowed and do nothing.
      if (e.key === 'Tab') {
        const from = activeCell || (document.activeElement.tagName === 'TD' ? document.activeElement : null);
        const target = from ? _neighbourEditableKey(table, from, e.shiftKey) : null;
        if (target) _focusEditableByKey(target, false);
        return;
      }
      // Enter on a focused editable cell opens its editor.
      if (e.key === 'Enter' && activeCell && activeCell.classList.contains('editable') &&
          typeof window.makeTableCellEditable === 'function') {
        window.makeTableCellEditable(activeCell);
        return;
      }

      const tbody = table.querySelector('tbody');
      if (!tbody) return;
      const rows = Array.from(tbody.querySelectorAll('tr'));
      if (rows.length === 0) return;

      // Get editable cells
      if (activeCell) {
        kbRow = rows.indexOf(activeCell.parentElement);
        kbCol = Array.from(activeCell.parentElement.cells).indexOf(activeCell);
      }

      // Move
      if (e.key === 'ArrowUp')    kbRow = Math.max(0, kbRow - 1);
      if (e.key === 'ArrowDown')  kbRow = Math.min(rows.length - 1, kbRow + 1);
      if (e.key === 'ArrowLeft')  kbCol = Math.max(0, kbCol - 1);
      if (e.key === 'ArrowRight') kbCol = Math.min((rows[kbRow]?.cells.length || 1) - 1, kbCol + 1);

      navigateToCell(table, kbRow, kbCol);
    });

    // Click on cell to focus
    document.addEventListener('click', (e) => {
      const td = e.target.closest('td');
      if (!td) return;
      const table = td.closest('table');
      if (!table || table.id !== 'annotationTable') return;

      // Clear previous focus unless Ctrl is held (multi-select)
      if (!e.ctrlKey && !e.metaKey) {
        table.querySelectorAll('td.kb-focus').forEach(cell => cell.classList.remove('kb-focus'));
      }

      td.classList.add('kb-focus');
      const row = td.parentElement;
      const tbody = table.querySelector('tbody');
      const rows = Array.from(tbody.querySelectorAll('tr'));
      kbRow = rows.indexOf(row);
      kbCol = Array.from(row.cells).indexOf(td);
    });
  }

  // Tab order = editable cells only, row by row. Cells are identified by
  // (annotation index, field) rather than DOM position, because committing
  // an edit rebuilds the whole table — the old code looked the row up again
  // afterwards, got -1, and jumped to row 0.
  function _neighbourEditableKey(table, fromTd, backwards) {
    const cells = Array.from(table.querySelectorAll('tbody td.editable'));
    if (cells.length === 0) return null;
    // If the table was rebuilt under us, find the same cell in the new one.
    if (!fromTd.isConnected && fromTd.dataset && fromTd.dataset.field) {
      const again = table.querySelector(`tbody td.editable[data-index="${fromTd.dataset.index}"][data-field="${fromTd.dataset.field}"]`);
      if (again) fromTd = again;
    }
    let i = cells.indexOf(fromTd);
    if (i === -1) {
      // Starting from a non-editable cell: take the nearest editable one
      // after (or before) it in document order.
      const pos = (c) => fromTd.compareDocumentPosition(c) & Node.DOCUMENT_POSITION_FOLLOWING;
      const next = backwards ? [...cells].reverse().find(c => !pos(c)) : cells.find(c => pos(c));
      return next ? { index: next.dataset.index, field: next.dataset.field } : null;
    }
    const target = cells[i + (backwards ? -1 : 1)];
    return target ? { index: target.dataset.index, field: target.dataset.field } : null;
  }

  function _focusEditableByKey(key, openEditor) {
    const table = document.getElementById('annotationTable');
    if (!table || !key) return;
    const td = table.querySelector(`tbody td.editable[data-index="${key.index}"][data-field="${key.field}"]`);
    if (!td) return;
    table.querySelectorAll('td.kb-focus').forEach(c => c.classList.remove('kb-focus'));
    td.classList.add('kb-focus');
    td.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    const rows = Array.from(table.querySelectorAll('tbody tr'));
    kbRow = rows.indexOf(td.parentElement);
    kbCol = Array.from(td.parentElement.cells).indexOf(td);
    if (openEditor && typeof window.makeTableCellEditable === 'function') {
      window.makeTableCellEditable(td);
    } else {
      td.focus();
    }
  }

  function navigateToCell(table, rowIdx, colIdx) {
    const tbody = table.querySelector('tbody');
    const rows = Array.from(tbody.querySelectorAll('tr'));
    
    // Wrap to next/prev row if out of bounds
    if (colIdx < 0 && rowIdx > 0) {
      rowIdx--;
      const prevRow = rows[rowIdx];
      colIdx = prevRow ? prevRow.cells.length - 1 : 0;
    } else if (colIdx >= (rows[rowIdx]?.cells.length || 0) && rowIdx < rows.length - 1) {
      rowIdx++;
      colIdx = 0;
    }

    // Clamp to valid range
    rowIdx = Math.max(0, Math.min(rows.length - 1, rowIdx));
    const targetRow = rows[rowIdx];
    if (!targetRow) return;
    colIdx = Math.max(0, Math.min(targetRow.cells.length - 1, colIdx));

    // Clear all highlights
    table.querySelectorAll('td.kb-focus').forEach(td => td.classList.remove('kb-focus'));

    // Apply new focus
    const cell = targetRow.cells[colIdx];
    if (cell) {
      cell.classList.add('kb-focus');
      cell.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      cell.focus();
      kbRow = rowIdx;
      kbCol = colIdx;
    }
  }

  // ===================================================================
  //  COPY / PASTE / DUPLICATE
  // ===================================================================
  function handleCopy(e) {
    const table = document.getElementById('annotationTable');
    if (!table) return;

    const focusedCells = Array.from(table.querySelectorAll('td.kb-focus'));
    if (focusedCells.length === 0) return;

    e.preventDefault();

    // Get cell values
    const values = focusedCells.map(td => {
      const input = td.querySelector('input, select');
      return input ? input.value : td.textContent.trim();
    });

    clipboard = values;
    focusedCells.forEach(td => {
      td.classList.remove('copied');
      // restart animation
      void td.offsetWidth;
      td.classList.add('copied');
    });

    // Copy to system clipboard as well
    const textToCopy = values.join('\t');
    if (e.clipboardData) {
      e.clipboardData.setData('text/plain', textToCopy);
    }
    navigator.clipboard.writeText(textToCopy).then(() => {
      showToast(`📋 Copied ${values.length} cell(s)`, 'info');
    }).catch(() => {
      showToast(`📋 Copied ${values.length} cell(s) (internal only)`, 'info');
    });
  }

  function handlePaste(e) {
    const table = document.getElementById('annotationTable');
    if (!table) return;

    const focusedCell = table.querySelector('td.kb-focus');
    if (!focusedCell) return;

    e.preventDefault();

    // Prefer clipboard payload from the current paste event
    const eventText = e.clipboardData?.getData('text/plain');
    if (eventText) {
      const values = eventText.split(/\r?\n|\t/).filter(v => v !== '');
      pasteValues(focusedCell, values.length ? values : [eventText]);
      return;
    }

    // Try to get from system clipboard first
    if (navigator.clipboard && navigator.clipboard.readText) {
      navigator.clipboard.readText().then(text => {
      const values = text.split('\t');
      pasteValues(focusedCell, values.length === 1 ? clipboard || values : values);
      }).catch(() => {
        // Fall back to internal clipboard
        if (clipboard && clipboard.length > 0) {
          pasteValues(focusedCell, clipboard);
        }
      });
    } else if (clipboard && clipboard.length > 0) {
      pasteValues(focusedCell, clipboard);
    }
  }

  function pasteValues(startCell, values) {
    if (!values || values.length === 0) return;

    const table = startCell.closest('table');
    const tbody = table.querySelector('tbody');
    const rows = Array.from(tbody.querySelectorAll('tr'));
    const startRow = startCell.parentElement;
    const startRowIdx = rows.indexOf(startRow);
    const startColIdx = Array.from(startRow.cells).indexOf(startCell);

    let pastedCount = 0;

    // If single value, paste to all focused cells
    const focusedCells = Array.from(table.querySelectorAll('td.kb-focus'));
    if (values.length === 1 && focusedCells.length > 1) {
      focusedCells.forEach(td => {
        if (setCellValue(td, values[0])) pastedCount++;
      });
    } else {
      // Paste values sequentially down the column
      for (let i = 0; i < values.length && startRowIdx + i < rows.length; i++) {
        const targetRow = rows[startRowIdx + i];
        const targetCell = targetRow.cells[startColIdx];
        if (targetCell && setCellValue(targetCell, values[i])) {
          pastedCount++;
        }
      }
    }

    if (pastedCount > 0) {
      showToast(`📥 Pasted to ${pastedCount} cell(s)`, 'success');
      // Trigger save
      if (typeof hasUnsavedChanges !== 'undefined') {
        hasUnsavedChanges = true;
      }
    }
  }

  function handleDuplicateDown(e) {
    const table = document.getElementById('annotationTable');
    if (!table) return;

    const focusedCell = table.querySelector('td.kb-focus');
    if (!focusedCell) return;

    const input = focusedCell.querySelector('input, select');
    const field = focusedCell.dataset.field;
    let value = input ? input.value : (focusedCell.textContent || '').trim();
    if (!input && field === 'old_dead') value = value.replace('%', '').trim();
    if (!input && field === 'juvenile') {
      if (value.toLowerCase() === 'yes') value = '-1';
      if (value.toLowerCase() === 'no') value = '0';
      if (value === '-') value = '';
    }
    if (!value) return;

    // Find all rows below and fill the same column
    const tbody = table.querySelector('tbody');
    const rows = Array.from(tbody.querySelectorAll('tr'));
    const startRow = focusedCell.parentElement;
    const startRowIdx = rows.indexOf(startRow);
    const colIdx = Array.from(startRow.cells).indexOf(focusedCell);

    let filledCount = 0;
    for (let i = startRowIdx + 1; i < rows.length; i++) {
      const targetCell = rows[i].cells[colIdx];
      if (targetCell && setCellValue(targetCell, value)) {
        filledCount++;
      }
    }

    if (filledCount > 0) {
      showToast(`⬇ Duplicated "${value}" to ${filledCount} cell(s) below`, 'success');
      if (typeof hasUnsavedChanges !== 'undefined') {
        hasUnsavedChanges = true;
      }
    }
  }

  function setCellValue(td, value) {
    const input = td.querySelector('input');
    const select = td.querySelector('select');

    if (input) {
      input.value = value;
      input.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    } else if (select) {
      // Try to match the value or text
      const option = Array.from(select.options).find(opt => 
        opt.value === value || opt.text === value
      );
      if (option) {
        select.value = option.value;
        select.dispatchEvent(new Event('change', { bubbles: true }));
        return true;
      }
    }

    // Static table cell mode (most v2 cells render as text until edited)
    if (td.classList.contains('editable') && typeof window.makeTableCellEditable === 'function') {
      window.makeTableCellEditable(td);
      const editor = td.querySelector('input, select');
      if (!editor) return false;

      const rawValue = (value ?? '').toString().trim();
      if (editor.tagName === 'SELECT') {
        const option = Array.from(editor.options).find(opt => opt.value === rawValue || opt.text === rawValue);
        editor.value = option ? option.value : rawValue;
      } else {
        editor.value = rawValue === '-' ? '' : rawValue;
      }

      editor.dispatchEvent(new Event('input', { bubbles: true }));
      editor.dispatchEvent(new Event('change', { bubbles: true }));
      editor.dispatchEvent(new Event('blur', { bubbles: true }));
      return true;
    }

    return false;
  }

  function showToast(message, type) {
    if (typeof window.showStatus === 'function') {
      window.showStatus(message, type);
    } else {
      console.log(message);
    }
  }

  // ===================================================================
  //  BATCH FILL MODAL — fill a column for all (or selected) rows
  // ===================================================================
  function injectBatchFillModal() {
    const modal = document.createElement('div');
    modal.className = 'batch-fill-modal';
    modal.id = 'v2BatchFillModal';
    modal.innerHTML = `
      <div class="batch-fill-content">
        <h3>⬇ Batch Fill: <span id="batchFillColName"></span></h3>
        <div class="batch-scope">
          <label id="batchScopeSelectedLabel"><input type="radio" name="batchScope" value="selected"> Selected rows (<span id="batchScopeSelectedCount">0</span>)</label>
          <label><input type="radio" name="batchScope" value="empty"> Empty cells only</label>
          <label><input type="radio" name="batchScope" value="all"> All rows</label>
        </div>
        <div class="batch-input-row">
          <div id="batchFillInputContainer" style="flex:1;"></div>
        </div>
        <div class="batch-fill-actions">
          <button class="btn btn-secondary" onclick="document.getElementById('v2BatchFillModal').classList.remove('active')">Cancel</button>
          <button class="btn btn-primary" id="batchFillApplyBtn">⬇ Apply</button>
        </div>
      </div>
    `;
    document.body.appendChild(modal);

    // Close on backdrop click
    modal.addEventListener('click', (e) => {
      if (e.target === modal) modal.classList.remove('active');
    });
  }

  let currentBatchField = null;

  // Fields with team-lead-configured option lists (docs/team-lead-config-plan.md,
  // Phase 3). No "current value" to preserve here — batch-fill sets a NEW
  // value onto every selected row, so only enabled options are ever offered
  // (unlike editing a single existing annotation, where a disabled value the
  // row already has must still be selectable/visible).
  const CONFIGURED_DROPDOWN_FIELDS = ['morph_code', 'transect', 'segment', 'juvenile', 'no_colony', 'remnant', 'ex_bound'];
  const BLANK_FIRST_FIELDS = { morph_code: true, transect: true, segment: true };

  // Fixed dropdown fields, plus cause/condition/severity once a team lead
  // has given them a list (annotation-runtime-field-options.js).
  function _isDropdownField(field) {
    if (window.CatFieldOptions) return window.CatFieldOptions.isSelectField(field);
    return CONFIGURED_DROPDOWN_FIELDS.includes(field);
  }

  function _configuredDropdownOptionsHtml(field) {
    if (window.CatFieldOptions) return window.CatFieldOptions.buildOptionsHtml(field, '');
    const opts = [];
    const blank = BLANK_FIRST_FIELDS[field] ? '<option value="">- Select -</option>' : '';
    return blank + opts.map(o => `<option value="${o.value}">${o.label}</option>`).join('');
  }

  function openBatchFillModal(field, label) {
    currentBatchField = field;
    document.getElementById('batchFillColName').textContent = label;
    const container = document.getElementById('batchFillInputContainer');

    if (_isDropdownField(field)) {
      container.innerHTML = `<select id="batchFillValue" style="width:100%; padding:8px; border:1px solid #d1d5db; border-radius:6px; font-size:13px;">${_configuredDropdownOptionsHtml(field)}</select>`;
    } else {
      container.innerHTML = `<input type="text" id="batchFillValue" placeholder="Enter value for all rows" style="width:100%; padding:8px; border:1px solid #d1d5db; border-radius:6px; font-size:13px;">`;
      if (window.CatFieldOptions) window.CatFieldOptions.attachSuggestions(document.getElementById('batchFillValue'), field);
    }

    // Scope never defaults to "All rows" any more (it used to, and wrote the
    // value over every annotation in the project with no confirmation):
    // selected rows if there are any, otherwise empty cells only.
    const nSel = selectedRows.size;
    const selLabel = document.getElementById('batchScopeSelectedLabel');
    const selRadio = document.querySelector('input[name="batchScope"][value="selected"]');
    document.getElementById('batchScopeSelectedCount').textContent = nSel;
    if (selLabel) selLabel.style.display = nSel > 0 ? '' : 'none';
    const defScope = nSel > 0 ? 'selected' : 'empty';
    const defRadio = document.querySelector(`input[name="batchScope"][value="${defScope}"]`);
    if (defRadio) defRadio.checked = true;
    if (selRadio) selRadio.disabled = nSel === 0;

    // Wire apply button
    document.getElementById('batchFillApplyBtn').onclick = () => applyBatchFill();

    document.getElementById('v2BatchFillModal').classList.add('active');
    setTimeout(() => document.getElementById('batchFillValue')?.focus(), 100);
  }

  let _batchFillApplying = false;
  async function applyBatchFill() {
    if (!currentBatchField || _batchFillApplying) return;
    const valueEl = document.getElementById('batchFillValue');
    if (!valueEl) return;
    let value = valueEl.value;

    // Check if uppercase mode is on (for text fields)
    const isAllCaps = document.body.classList.contains('v2-allcaps');
    if (isAllCaps && typeof value === 'string') {
      value = value.toUpperCase();
    }

    const scope = document.querySelector('input[name="batchScope"]:checked')?.value || 'empty';

    if (typeof annotations === 'undefined') return;

    const isEmpty = (ann) => (ann[currentBatchField] ?? '') === '';
    let targets;
    if (scope === 'selected') {
      targets = [...selectedRows].map(i => annotations[i]).filter(Boolean);
    } else {
      // Include layers whose annotation isn't in the table array (shouldn't
      // happen, but never leave a layer out of step with what's saved).
      const all = new Set(annotations);
      if (typeof drawnItems !== 'undefined') {
        drawnItems.eachLayer(layer => { if (layer.annotationData) all.add(layer.annotationData); });
      }
      targets = [...all].filter(ann => scope !== 'empty' || isEmpty(ann));
    }
    const count = targets.length;
    if (count === 0) {
      if (typeof showStatus === 'function') showStatus('No rows match that scope — nothing changed', 'warning');
      return;
    }

    const blank = String(value).trim() === '';
    const scopeText = scope === 'selected' ? 'selected' : scope === 'empty' ? 'empty' : 'ALL';
    const colLabel = document.getElementById('batchFillColName')?.textContent || currentBatchField;
    const msg = blank
      ? `Clear "${colLabel}" on ${count} ${scopeText} row${count !== 1 ? 's' : ''}?`
      : `Set "${colLabel}" = "${value}" on ${count} ${scopeText} row${count !== 1 ? 's' : ''}?`;
    _batchFillApplying = true;
    let ok = false;
    try {
      ok = typeof window.catConfirm === 'function'
        ? await window.catConfirm(msg, { ok: `Update ${count} row${count !== 1 ? 's' : ''}`, danger: blank || scope === 'all' })
        : window.confirm(msg);
    } finally {
      _batchFillApplying = false;
    }
    if (!ok) return;

    // Flat fields are what gets saved; keep any nested copy in step. Each
    // changed annotation is marked pending — batch fill used to only flip
    // the page-wide flag, so autosave skipped every row it touched.
    const snap = (typeof _undoSnapshot === 'function') ? _undoSnapshot : (a => JSON.parse(JSON.stringify(a)));
    const undoItems = [];
    if (typeof window.catAddEditTime === "function") window.catAddEditTime(targets);
    targets.forEach(ann => {
      const prev = snap(ann);
      ann[currentBatchField] = value;
      if (ann.properties && typeof ann.properties === 'object') ann.properties[currentBatchField] = value;
      if (ann._syncStatus === 'synced') ann._syncStatus = 'pending';
      undoItems.push({ target: ann, prev, next: snap(ann) });
    });
    if (typeof window.undoPushBatchEdit === 'function') window.undoPushBatchEdit(undoItems, `batch fill of "${currentBatchField}"`);

    // Mark unsaved
    if (typeof hasUnsavedChanges !== 'undefined') {
      hasUnsavedChanges = true;
    }
    if (count > 0 && typeof saveProject === "function") saveProject();

    // Update table
    if (typeof updateAnnotationTable === 'function') {
      updateAnnotationTable();
    }

    document.getElementById('v2BatchFillModal').classList.remove('active');

    // Show toast
    if (typeof showStatus === 'function') {
      showStatus(`⬇ Batch filled "${currentBatchField}" → "${value}" (${count} rows)`, 'success');
    }
  }

  // ===================================================================
  //  KEYBOARD SHORTCUTS HINT
  // ===================================================================
  function injectKeyboardHelpHint() {
    // Add small hint badge near the table
    const waitForTable = setInterval(() => {
      const table = document.getElementById('annotationTable');
      if (!table) return;
      clearInterval(waitForTable);

      if (document.getElementById('v2TableShortcutsHint')) return;

      const hint = document.createElement('div');
      hint.id = 'v2TableShortcutsHint';
      hint.className = 'kb-shortcuts-hint';
      const isCollapsed = localStorage.getItem('v2.tableShortcuts.collapsed') === '1';
      hint.innerHTML = `
        <div class="kb-shortcuts-header" style="display:flex; align-items:center; justify-content:space-between; gap:8px; cursor:pointer;">
          <div style="font-size: 11px; font-weight: 600;">⌨️ Table Shortcuts</div>
          <button type="button" id="v2TableShortcutsToggle" style="border:none; background:#fff; border-radius:4px; padding:2px 8px; font-size:11px; cursor:pointer;">${isCollapsed ? '▶' : '▼'}</button>
        </div>
        <div id="v2TableShortcutsBody" style="font-size: 10px; line-height: 1.6; color: rgba(0,0,0,0.7); margin-top:6px; ${isCollapsed ? 'display:none;' : ''}">
          <div><kbd>↑↓←→</kbd> Navigate • <kbd>Enter/Tab</kbd> Next cell</div>
          <div><kbd>Ctrl+C</kbd> Copy • <kbd>Ctrl+V</kbd> Paste • <kbd>Ctrl+D</kbd> Duplicate down</div>
          <div>Click <strong>⬇</strong> on header to batch-fill column</div>
        </div>
      `;

      // Insert above the table
      const container = table.closest('.annotation-table-container');
      if (container && container.parentElement) {
        container.parentElement.insertBefore(hint, container);
      }

      const toggleBtn = document.getElementById('v2TableShortcutsToggle');
      const body = document.getElementById('v2TableShortcutsBody');
      const setCollapsed = (collapsed) => {
        if (!toggleBtn || !body) return;
        body.style.display = collapsed ? 'none' : 'block';
        toggleBtn.textContent = collapsed ? '▶' : '▼';
        localStorage.setItem('v2.tableShortcuts.collapsed', collapsed ? '1' : '0');
      };

      hint.querySelector('.kb-shortcuts-header')?.addEventListener('click', (evt) => {
        evt.stopPropagation();
        const collapsedNow = body.style.display === 'none';
        setCollapsed(!collapsedNow);
      });

      // Expose for bulk mode automation
      window.setTableShortcutsCollapsed = setCollapsed;
    }, 300);
  }

  function initClipboardEvents() {
    document.addEventListener('copy', (e) => {
      const table = document.getElementById('annotationTable');
      if (!table || !table.querySelector('td.kb-focus')) return;
      handleCopy(e);
    });

    document.addEventListener('paste', (e) => {
      const table = document.getElementById('annotationTable');
      if (!table || !table.querySelector('td.kb-focus')) return;
      handlePaste(e);
    });
  }

  // ===================================================================
  //  ROW CHECKBOXES — multi-select for bulk update
  // ===================================================================
  function injectRowCheckboxes() {
    const table = document.getElementById('annotationTable');
    if (!table) return;
    const thead = table.querySelector('thead tr');
    if (!thead) return;

    // ── Header checkbox (only inject once — thead survives tbody rebuilds) ──
    if (!thead.querySelector('.row-select-th')) {
      const th = document.createElement('th');
      th.className = 'row-select-th';
      th.style.cssText = 'width:30px; min-width:30px; text-align:center; padding:4px;';
      const selectAllCb = document.createElement('input');
      selectAllCb.type = 'checkbox';
      selectAllCb.title = 'Select all rows';
      selectAllCb.style.cursor = 'pointer';
      selectAllCb.addEventListener('change', () => {
        const rows = table.querySelectorAll('tbody tr[data-index]');
        rows.forEach(row => {
          const idx = parseInt(row.dataset.index);
          const cb = row.querySelector('.row-select-cb');
          if (isNaN(idx) || !cb) return;
          cb.checked = selectAllCb.checked;
          if (selectAllCb.checked) { selectedRows.add(idx); row.classList.add('bulk-selected'); }
          else { selectedRows.delete(idx); row.classList.remove('bulk-selected'); }
        });
        updateSelectionUI();
      });
      th.appendChild(selectAllCb);
      thead.insertBefore(th, thead.firstChild);
    }

    // ── Body checkboxes (always re-inject — tbody is rebuilt each time) ──
    table.querySelectorAll('tbody tr[data-index]').forEach(row => {
      const idx = parseInt(row.dataset.index);
      if (isNaN(idx)) return;
      const td = document.createElement('td');
      td.style.cssText = 'text-align:center; padding:2px 4px;';
      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.className = 'row-select-cb';
      cb.dataset.index = idx;
      cb.checked = selectedRows.has(idx);
      cb.style.cursor = 'pointer';
      if (cb.checked) row.classList.add('bulk-selected');

      cb.addEventListener('click', (e) => {
        e.stopPropagation();
        if (e.shiftKey && _lastCheckedIdx >= 0) {
          // Shift+click: select visual range
          const allRows = Array.from(table.querySelectorAll('tbody tr[data-index]'));
          const lastPos = allRows.findIndex(r => parseInt(r.dataset.index) === _lastCheckedIdx);
          const currPos = allRows.findIndex(r => parseInt(r.dataset.index) === idx);
          if (lastPos >= 0 && currPos >= 0) {
            const lo = Math.min(lastPos, currPos), hi = Math.max(lastPos, currPos);
            for (let i = lo; i <= hi; i++) {
              const rIdx = parseInt(allRows[i].dataset.index);
              if (!isNaN(rIdx)) {
                selectedRows.add(rIdx);
                const rCb = allRows[i].querySelector('.row-select-cb');
                if (rCb) rCb.checked = true;
                allRows[i].classList.add('bulk-selected');
              }
            }
          }
        } else {
          if (cb.checked) { selectedRows.add(idx); row.classList.add('bulk-selected'); }
          else { selectedRows.delete(idx); row.classList.remove('bulk-selected'); }
        }
        _lastCheckedIdx = idx;
        updateSelectionUI();
      });
      td.appendChild(cb);
      row.insertBefore(td, row.firstChild);
    });

    // Handle the "no annotations" placeholder row (no data-index)
    table.querySelectorAll('tbody tr:not([data-index])').forEach(row => {
      const td = document.createElement('td');
      td.style.cssText = 'padding:0;';
      row.insertBefore(td, row.firstChild);
    });
  }

  // Bulk/lasso selection only ever surfaced as a table-row highlight — while
  // dragging a lasso on the map (table not visible), there was no way to see
  // what got picked. DOM-level styling (not layer.setStyle) so it can't be
  // clobbered by the opacity/line-width sliders, which unconditionally
  // restyle every layer.
  function _syncMapSelectionHighlight() {
    if (typeof drawnItems === 'undefined' || typeof annotations === 'undefined') return;
    // Index once per call instead of annotations.indexOf() per layer inside
    // eachLayer — that's O(layers * annotations), which gets very slow on
    // large projects since this runs on every selection change.
    const idxByData = new Map();
    annotations.forEach((a, i) => idxByData.set(a, i));
    drawnItems.eachLayer(layer => {
      if (!layer.annotationData) return;
      const idx = idxByData.get(layer.annotationData);
      const selected = idx !== undefined && selectedRows.has(idx);
      const el = layer._path || layer._icon;
      // Class (stroke recolour), not a double drop-shadow filter: filters are
      // repainted per frame and hang the tab when many are selected. The
      // rule lives in annotation-overlay-layers.js (#catSelHighlightStyle);
      // add it here too if that script isn't loaded.
      if (el) {
        if (!document.getElementById('catSelHighlightStyle')) {
          const s = document.createElement('style');
          s.id = 'catSelHighlightStyle';
          s.textContent = 'path.cat-annotation-selected { stroke: #3b82f6 !important; stroke-opacity: 1 !important; }' +
            'img.cat-annotation-selected { outline: 2px solid #3b82f6; outline-offset: 1px; border-radius: 50%; }';
          document.head.appendChild(s);
        }
        el.classList.toggle('cat-annotation-selected', selected);
        el.style.filter = ''; // clear any glow left from an older build
      }
    });
  }

  function updateSelectionUI() {
    _syncMapSelectionHighlight();
    const bar = document.getElementById('v2SelectionBar');
    if (!bar) return;
    const count = selectedRows.size;
    const countEl = document.getElementById('v2SelectionCount');
    if (countEl) countEl.textContent = `${count} row${count !== 1 ? 's' : ''} selected`;
    bar.style.display = count > 0 ? 'flex' : 'none';

    // Update select-all checkbox
    const selectAllCb = document.querySelector('#annotationTable thead .row-select-th input');
    const total = document.querySelectorAll('#annotationTable tbody tr[data-index]').length;
    if (selectAllCb) {
      selectAllCb.checked = count > 0 && count >= total;
      selectAllCb.indeterminate = count > 0 && count < total;
    }

    // Show "N selected / M total" in stats bar
    const statsDiv = document.getElementById('annotationStats');
    if (statsDiv && statsDiv.style.display !== 'none') {
      let selSpan = document.getElementById('v2StatsSelected');
      if (count > 0) {
        if (!selSpan) {
          selSpan = document.createElement('span');
          selSpan.id = 'v2StatsSelected';
          selSpan.style.cssText = 'margin-left:8px; padding:2px 7px; background:#eff6ff; color:#1d4ed8; border-radius:10px; font-size:11px; font-weight:600;';
          statsDiv.appendChild(selSpan);
        }
        selSpan.textContent = `${count} selected`;
      } else if (selSpan) {
        selSpan.remove();
      }
    }
  }

  // ===================================================================
  //  SELECTION BAR — toolbar above table when rows are selected
  // ===================================================================
  function injectSelectionBar() {
    const waitFor = setInterval(() => {
      const tableContainer = document.querySelector('.annotation-table-container');
      if (!tableContainer) return;
      clearInterval(waitFor);
      if (document.getElementById('v2SelectionBar')) return;

      const bar = document.createElement('div');
      bar.id = 'v2SelectionBar';
      bar.style.cssText = 'display:none; align-items:center; gap:10px; padding:6px 12px; background:linear-gradient(135deg,#dbeafe,#ede9fe); border:1px solid #93c5fd; border-radius:6px; margin-bottom:6px; font-size:12px; font-weight:600; color:#1e40af;';
      bar.innerHTML = `
        <span id="v2SelectionCount">0 rows selected</span>
        <button id="v2BulkUpdateBtn" style="padding:4px 12px; background:#3b82f6; color:#fff; border:none; border-radius:4px; font-size:11px; font-weight:600; cursor:pointer;">Bulk Update</button>
        <button id="v2BulkDeleteBtn" style="padding:4px 12px; background:#b91c1c; color:#fff; border:none; border-radius:4px; font-size:11px; font-weight:600; cursor:pointer;">Delete selected</button>
        <button id="v2ClearSelectionBtn" style="padding:4px 10px; background:#e2e8f0; color:#475569; border:1px solid #cbd5e1; border-radius:4px; font-size:11px; cursor:pointer;">Clear</button>
      `;
      tableContainer.parentElement.insertBefore(bar, tableContainer);

      document.getElementById('v2BulkUpdateBtn').addEventListener('click', (e) => {
        e.stopPropagation();
        openBulkUpdateModal();
      });
      document.getElementById('v2BulkDeleteBtn').addEventListener('click', (e) => {
        e.stopPropagation();
        deleteSelectedAnnotations();
      });
      document.getElementById('v2ClearSelectionBtn').addEventListener('click', (e) => {
        e.stopPropagation();
        selectedRows.clear();
        document.querySelectorAll('.row-select-cb').forEach(c => { c.checked = false; });
        document.querySelectorAll('#annotationTable tbody tr').forEach(r => r.classList.remove('bulk-selected'));
        updateSelectionUI();
      });
    }, 300);
  }

  async function deleteSelectedAnnotations() {
    if (selectedRows.size === 0 || window.catReadOnly) return;
    if (typeof annotations === 'undefined') return;

    const selected = [...selectedRows]
      .map(index => ({ index, annotation: annotations[index] }))
      .filter(item => item.annotation);
    if (selected.length === 0) return;

    const noun = selected.length === 1 ? 'annotation' : 'annotations';
    if (!await catConfirm(`Delete ${selected.length} selected ${noun}?`, { danger: true, ok: 'Delete' })) return;

    const isOracle = typeof isOracleProjectMode === 'function' && isOracleProjectMode();
    const deleted = [];
    const failed = [];
    const deleteBtn = document.getElementById('v2BulkDeleteBtn');
    if (deleteBtn) deleteBtn.disabled = true;

    try {
      // One request for the whole selection instead of one per annotation.
      const dbOutcome = isOracle && typeof deleteAnnotationsFromDb === 'function'
        ? await deleteAnnotationsFromDb(selected.map(item => item.annotation))
        : new Map();
      for (const item of selected) {
        const err = dbOutcome.get(item.annotation);
        if (err) failed.push({ ...item, error: err });
        else deleted.push(item);
      }

      if (typeof drawnItems !== 'undefined') {
        const deletedAnnotations = new Set(deleted.map(item => item.annotation));
        const layersToRemove = [];
        drawnItems.eachLayer(layer => {
          if (deletedAnnotations.has(layer.annotationData)) layersToRemove.push(layer);
        });
        layersToRemove.forEach(layer => {
          if (typeof removeAnnotationLabel === 'function') removeAnnotationLabel(layer._leaflet_id);
          drawnItems.removeLayer(layer);
        });
      }

      deleted.sort((a, b) => b.index - a.index).forEach(item => annotations.splice(item.index, 1));
      if (typeof getProjectAnnotations === 'function') {
        const projectAnnotations = getProjectAnnotations();
        if (projectAnnotations && projectAnnotations !== annotations) {
          deleted.forEach(item => {
            const index = projectAnnotations.indexOf(item.annotation);
            if (index !== -1) projectAnnotations.splice(index, 1);
          });
        }
      }

      selectedRows.clear();
      failed.forEach(item => {
        const currentIndex = annotations.indexOf(item.annotation);
        if (currentIndex !== -1) selectedRows.add(currentIndex);
      });
      _lastCheckedIdx = -1;

      if (!isOracle && deleted.length > 0 && typeof hasUnsavedChanges !== 'undefined') {
        hasUnsavedChanges = true;
      }
      if (typeof updateAnnotationTable === 'function') updateAnnotationTable();
      if (isOracle && deleted.length > 0 && window._catChannel) {
        window._catChannel.postMessage({ type: 'annotations-changed', project_id: (typeof currentProject !== 'undefined' && currentProject) ? currentProject.project_id : null });
      }

      if (failed.length > 0) {
        const firstError = failed[0].error?.message || 'Delete request failed';
        showStatus(`Deleted ${deleted.length}; failed to delete ${failed.length}: ${firstError}`, 'error');
      } else {
        showStatus(`Deleted ${deleted.length} ${noun}`, 'success');
      }
    } finally {
      if (deleteBtn) deleteBtn.disabled = false;
    }
  }

  // ===================================================================
  //  BULK UPDATE MODAL — set one or more fields across the selected rows
  // ===================================================================
  const BULK_NUMERIC_FIELDS = ['obs_year', 'old_dead', 'segment', 'juvenile', 'remnant', 'ex_bound', 'no_colony',
    'rd_1', 'rd_2', 'rd_3', 'extent_1', 'extent_2', 'extent_3', 'sev_1', 'sev_2', 'sev_3', 'seglength', 'segwidth'];
  const BU_INPUT_STYLE = 'width:100%; padding:7px 8px; border:1px solid #d1d5db; border-radius:6px; font-size:13px; box-sizing:border-box;';

  function injectBulkUpdateModal() {
    if (document.getElementById('v2BulkUpdateModal')) return;
    const modal = document.createElement('div');
    modal.className = 'batch-fill-modal';
    modal.id = 'v2BulkUpdateModal';
    modal.innerHTML = `
      <div class="batch-fill-content" style="max-width:560px;">
        <h3 style="margin:0 0 6px; font-size:16px; color:#1e293b;">
          Bulk Update <span id="bulkUpdateCount" style="color:#3b82f6;">0</span> rows
        </h3>
        <div style="font-size:11px; color:#64748b; margin-bottom:12px;">
          Choose a field and a value to set on every selected row. To blank a field out, tick "Clear". You'll be asked to confirm, and Ctrl+Z undoes the whole update.
        </div>
        <div id="bulkUpdateRows" style="display:flex; flex-direction:column; gap:8px; margin-bottom:10px;"></div>
        <button type="button" id="bulkUpdateAddFieldBtn" style="padding:4px 10px; background:#f1f5f9; color:#334155; border:1px dashed #94a3b8; border-radius:4px; font-size:12px; cursor:pointer; margin-bottom:16px;">+ Add field</button>
        <div class="batch-fill-actions">
          <button class="btn btn-secondary" id="bulkUpdateCancelBtn">Cancel</button>
          <button class="btn btn-primary" id="bulkUpdateApplyBtn" disabled>Apply</button>
        </div>
      </div>
    `;
    document.body.appendChild(modal);
    modal.addEventListener('click', (e) => { if (e.target === modal) modal.classList.remove('active'); });
    document.getElementById('bulkUpdateCancelBtn').addEventListener('click', () => modal.classList.remove('active'));
    document.getElementById('bulkUpdateApplyBtn').addEventListener('click', applyBulkUpdate);
    document.getElementById('bulkUpdateAddFieldBtn').addEventListener('click', () => _addBulkUpdateRow());
    // Re-check whether Apply is allowed whenever anything in the rows changes.
    const rowsEl = document.getElementById('bulkUpdateRows');
    rowsEl.addEventListener('input', _refreshBulkApplyState);
    rowsEl.addEventListener('change', _refreshBulkApplyState);
    rowsEl.addEventListener('click', () => setTimeout(_refreshBulkApplyState, 0));
    // Ctrl/Cmd+Enter applies from anywhere in the dialog.
    modal.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); applyBulkUpdate(); }
      else if (e.key === 'Escape') { e.stopPropagation(); modal.classList.remove('active'); }
    });
  }

  function _bulkFieldColumns() { return COLUMNS.filter(c => c.batchFill); }

  function _bulkChosenFields(exceptRow) {
    return Array.from(document.querySelectorAll('#bulkUpdateRows .bu-row'))
      .filter(r => r !== exceptRow)
      .map(r => r.querySelector('.bu-field').value)
      .filter(Boolean);
  }

  // The changes the dialog would make right now: only rows with a field
  // chosen AND either a value or an explicit "Clear" tick. A blank value no
  // longer silently clears the field on every selected row.
  function _collectBulkChanges() {
    const allCaps = document.body.classList.contains('v2-allcaps');
    const changes = [];
    document.querySelectorAll('#bulkUpdateRows .bu-row').forEach(row => {
      const field = row.querySelector('.bu-field').value;
      const valueEl = row.querySelector('.bu-value');
      const clear = !!row.querySelector('.bu-clear')?.checked;
      if (!field || !valueEl) return;
      let value = clear ? '' : valueEl.value;
      if (!clear && String(value).trim() === '') return;
      if (allCaps && typeof value === 'string') value = value.toUpperCase();
      // Store numbers the way the table's cell editor does.
      if (BULK_NUMERIC_FIELDS.includes(field) && String(value).trim() !== '') {
        const num = parseFloat(value);
        if (!isNaN(num)) value = num;
      }
      const col = COLUMNS.find(c => c.field === field);
      changes.push({ field, value, clear, label: (col && col.label) || field });
    });
    return changes;
  }

  function _refreshBulkApplyState() {
    const btn = document.getElementById('bulkUpdateApplyBtn');
    if (!btn) return;
    const n = _collectBulkChanges().length;
    btn.disabled = n === 0;
    btn.title = n === 0 ? 'Choose a field and enter a value (or tick Clear) first' : '';
  }

  // Grey out fields already used by another row so each field appears once.
  function _refreshBulkFieldOptions() {
    document.querySelectorAll('#bulkUpdateRows .bu-row').forEach(row => {
      const taken = new Set(_bulkChosenFields(row));
      row.querySelectorAll('.bu-field option').forEach(o => { o.disabled = taken.has(o.value); });
    });
    const addBtn = document.getElementById('bulkUpdateAddFieldBtn');
    if (addBtn) addBtn.style.display = _bulkChosenFields(null).length >= _bulkFieldColumns().length ? 'none' : '';
  }

  // Rows start with NO field chosen. It used to pre-pick the first fillable
  // column (Species) with an empty value, so one stray Apply blanked the
  // species of every selected row.
  function _addBulkUpdateRow(field) {
    const cols = _bulkFieldColumns();
    field = field || '';
    const row = document.createElement('div');
    row.className = 'bu-row';
    row.style.cssText = 'display:grid; grid-template-columns: 170px 1fr 64px 28px; gap:8px; align-items:start;';
    row.innerHTML = `
      <select class="bu-field" style="${BU_INPUT_STYLE}">
        <option value=""${field ? '' : ' selected'} disabled>— Choose a field —</option>
        ${cols.map(c => `<option value="${c.field}"${c.field === field ? ' selected' : ''}>${c.label}</option>`).join('')}
      </select>
      <div class="bu-value-wrap"></div>
      <label class="bu-clear-wrap" title="Blank out this field on every selected row" style="display:flex; align-items:center; gap:4px; height:32px; font-size:12px; color:#b91c1c; cursor:pointer;">
        <input type="checkbox" class="bu-clear" style="margin:0;"> Clear
      </label>
      <button type="button" class="bu-remove" title="Remove this field" style="height:32px; border:1px solid #e2e8f0; background:#fff; color:#94a3b8; border-radius:6px; cursor:pointer;">✕</button>`;
    document.getElementById('bulkUpdateRows').appendChild(row);
    row.querySelector('.bu-field').addEventListener('change', () => {
      row.querySelector('.bu-clear').checked = false;
      _buildBulkValueInput(row); _refreshBulkFieldOptions(); _refreshBulkApplyState();
    });
    row.querySelector('.bu-clear').addEventListener('change', (e) => {
      const v = row.querySelector('.bu-value');
      if (v) { v.disabled = e.target.checked; if (e.target.checked) v.value = ''; }
      _refreshBulkApplyState();
    });
    row.querySelector('.bu-remove').addEventListener('click', () => {
      row.remove();
      if (!document.querySelector('#bulkUpdateRows .bu-row')) _addBulkUpdateRow();
      _refreshBulkFieldOptions();
      _refreshBulkApplyState();
    });
    _buildBulkValueInput(row);
    _refreshBulkFieldOptions();
    _refreshBulkApplyState();
    if (!field) setTimeout(() => row.querySelector('.bu-field')?.focus(), 50);
  }

  function openBulkUpdateModal() {
    if (selectedRows.size === 0 || window.catReadOnly) return;
    injectBulkUpdateModal();
    document.getElementById('bulkUpdateCount').textContent = selectedRows.size;
    document.getElementById('bulkUpdateRows').innerHTML = '';
    _addBulkUpdateRow();
    document.getElementById('bulkUpdateApplyBtn').textContent = `Apply to ${selectedRows.size} row${selectedRows.size !== 1 ? 's' : ''}`;
    document.getElementById('v2BulkUpdateModal').classList.add('active');
  }

  function _buildBulkValueInput(row) {
    const field = row.querySelector('.bu-field').value;
    const wrap = row.querySelector('.bu-value-wrap');
    const clearWrap = row.querySelector('.bu-clear-wrap');
    if (clearWrap) clearWrap.style.visibility = field ? '' : 'hidden';
    if (!field) {
      wrap.innerHTML = `<div style="padding:7px 8px; font-size:12px; color:#94a3b8; font-style:italic;">Choose a field first</div>`;
      return;
    }
    if (_isDropdownField(field)) {
      wrap.innerHTML = `<select class="bu-value" style="${BU_INPUT_STYLE}">${_configuredDropdownOptionsHtml(field)}</select>`;
    } else if (field === 'spcode') {
      wrap.innerHTML = `
        <div style="position:relative;">
          <input type="text" class="bu-value" placeholder="Search species code or name..." autocomplete="off" style="${BU_INPUT_STYLE}">
          <div class="bu-sp-dropdown" style="display:none; position:absolute; left:0; right:0; top:100%; z-index:10000; background:#fff; border:1px solid #d1d5db; border-radius:0 0 6px 6px; box-shadow:0 4px 12px rgba(0,0,0,0.15); max-height:200px; overflow-y:auto;"></div>
        </div>`;
      _setupBulkSpeciesAutocomplete(wrap.querySelector('.bu-value'), wrap.querySelector('.bu-sp-dropdown'));
    } else {
      wrap.innerHTML = `<input type="text" class="bu-value" placeholder="New value" style="${BU_INPUT_STYLE}">`;
      // Team list (e.g. JUV_SUBSTRATE) or values used in this project.
      if (window.CatFieldOptions) window.CatFieldOptions.attachSuggestions(wrap.querySelector('.bu-value'), field);
    }
    setTimeout(() => wrap.querySelector('.bu-value')?.focus(), 50);
  }

  function _setupBulkSpeciesAutocomplete(input, dd) {
    if (!input || !dd) return;
    let timer = null, results = [], selIdx = 0;

    input.addEventListener('input', () => {
      clearTimeout(timer);
      const q = input.value.trim();
      if (q.length < 2) { dd.style.display = 'none'; return; }
      timer = setTimeout(() => {
        const fqs = typeof window.getSpeciesFilterQueryString === 'function' ? window.getSpeciesFilterQueryString() : '';
        fetch(`/api/coral/species/search?q=${encodeURIComponent(q)}&limit=10${fqs}&cache=1`)
          .then(r => r.json())
          .then(data => {
            results = data.results || [];
            selIdx = 0;
            dd.innerHTML = results.length === 0
              ? '<div style="padding:8px 12px; color:#6b7280; font-size:12px;">No matches</div>'
              : results.map((sp, i) => `
                <div class="bu-sp-item${i === 0 ? ' bu-sp-sel' : ''}" data-i="${i}"
                     style="padding:6px 12px; cursor:pointer; font-size:12px; border-bottom:1px solid #f3f4f6;">
                  <strong style="color:#3b82f6;">${sp.code}</strong>
                  <span style="color:#374151;"> ${sp.taxon_name || sp.genus || ''}</span>
                  ${sp.scientific_name ? `<span style="color:#9ca3af; font-style:italic;"> ${sp.scientific_name}</span>` : ''}
                </div>`).join('');
            dd.querySelectorAll('.bu-sp-item').forEach(el => {
              el.addEventListener('click', () => { input.value = results[parseInt(el.dataset.i)].code; dd.style.display = 'none'; });
              el.addEventListener('mouseover', () => { dd.querySelectorAll('.bu-sp-item').forEach(x => x.classList.remove('bu-sp-sel')); el.classList.add('bu-sp-sel'); selIdx = parseInt(el.dataset.i); });
            });
            dd.style.display = 'block';
          }).catch(() => {
            dd.innerHTML = '<div style="padding:8px 12px; color:#dc2626; font-size:12px;">Search failed</div>';
            dd.style.display = 'block';
          });
      }, 150);
    });

    input.addEventListener('keydown', (e) => {
      if (dd.style.display === 'none') return;
      if (e.key === 'ArrowDown') { e.preventDefault(); selIdx = Math.min(selIdx + 1, results.length - 1); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); selIdx = Math.max(selIdx - 1, 0); }
      else if (e.key === 'Enter' && !(e.ctrlKey || e.metaKey) && results[selIdx]) {
        e.preventDefault(); input.value = results[selIdx].code; dd.style.display = 'none'; return;
      }
      else if (e.key === 'Escape') { e.stopPropagation(); dd.style.display = 'none'; return; }
      else return;
      dd.querySelectorAll('.bu-sp-item').forEach((el, i) => el.classList.toggle('bu-sp-sel', i === selIdx));
    });
  }

  let _bulkApplying = false;
  async function applyBulkUpdate() {
    if (typeof annotations === 'undefined' || window.catReadOnly || _bulkApplying) return;
    const changes = _collectBulkChanges();
    if (!changes.length) {
      if (typeof showStatus === 'function') showStatus('Choose a field and enter a value (or tick Clear) first', 'warning');
      return;
    }

    const targets = [];
    selectedRows.forEach(idx => { if (annotations[idx]) targets.push(annotations[idx]); });
    if (!targets.length) return;

    // Always confirm: a bulk update rewrites every selected row at once.
    const lines = changes.map(c => c.clear ? `• Clear ${c.label} (set to blank)` : `• Set ${c.label} = ${c.value}`);
    const anyClear = changes.some(c => c.clear);
    const n = targets.length;
    const msg = `Update ${n} selected row${n !== 1 ? 's' : ''}?\n\n${lines.join('\n')}`;
    _bulkApplying = true;
    let ok = false;
    try {
      ok = typeof window.catConfirm === 'function'
        ? await window.catConfirm(msg, { ok: `Update ${n} row${n !== 1 ? 's' : ''}`, danger: anyClear })
        : window.confirm(msg);
    } finally {
      _bulkApplying = false;
    }
    if (!ok) return;
    const snap = (typeof _undoSnapshot === 'function') ? _undoSnapshot : (a => JSON.parse(JSON.stringify(a)));
    const undoItems = [];
    // Time spent since the last edit, split across the updated rows.
    if (typeof window.catAddEditTime === "function") window.catAddEditTime(targets);
    targets.forEach(ann => {
      const prev = snap(ann);
      changes.forEach(({ field, value }) => {
        ann[field] = value;
        if (ann.properties) ann.properties[field] = value;
      });
      // Mark dirty so autosave persists it (its dirty check is per annotation).
      ann._syncStatus = 'pending';
      undoItems.push({ target: ann, prev, next: snap(ann) });
    });

    // Restyle + relabel the touched shapes on the map.
    if (typeof drawnItems !== 'undefined') {
      const touched = new Set(targets);
      const refreshLabels = typeof labelsVisible !== 'undefined' && labelsVisible
                         && typeof addLabelToAnnotation === 'function';
      drawnItems.eachLayer(layer => {
        if (!touched.has(layer.annotationData)) return;
        if (refreshLabels) addLabelToAnnotation(layer);
        if (layer.setStyle && typeof getAnnotationLayerStyle === 'function') {
          layer.setStyle(getAnnotationLayerStyle(layer.annotationData));
        }
      });
    }

    const label = changes.length === 1 ? `"${changes[0].field}"` : `${changes.length} fields`;
    if (typeof window.undoPushBatchEdit === 'function') window.undoPushBatchEdit(undoItems, `bulk update of ${label}`);
    if (typeof hasUnsavedChanges !== 'undefined') hasUnsavedChanges = true;
    selectedRows.clear();
    _lastCheckedIdx = -1;
    if (typeof updateAnnotationTable === 'function') updateAnnotationTable();
    updateSelectionUI();
    document.getElementById('v2BulkUpdateModal').classList.remove('active');
    if (typeof saveProject === 'function') saveProject();
    if (typeof showStatus === 'function') showStatus(`Updated ${label} on ${targets.length} row${targets.length !== 1 ? 's' : ''}`, 'success');
  }

  // Shift/Ctrl/Cmd+click on an annotation on the map adds it to (or removes
  // it from) the table selection instead of opening its popup — so shapes
  // can be picked one by one on the map, alongside the lasso, then bulk
  // updated. showAnnotationPopup() asks this first.
  let _selectClickAt = 0;
  document.addEventListener('click', (e) => {
    _selectClickAt = (e.shiftKey || e.ctrlKey || e.metaKey) ? Date.now() : 0;
  }, true);
  window.catMapSelectClick = function (layer) {
    if (!_selectClickAt || Date.now() - _selectClickAt > 500) return false;
    _selectClickAt = 0;
    if (typeof annotations === 'undefined' || !layer || !layer.annotationData) return false;
    const idx = annotations.indexOf(layer.annotationData);
    if (idx < 0) return false;
    if (selectedRows.has(idx)) selectedRows.delete(idx); else selectedRows.add(idx);
    _syncRowCheckboxes();
    updateSelectionUI();
    if (typeof showStatus === 'function') {
      showStatus(`${selectedRows.size} selected — press B or "Bulk Update" to edit them`, 'info');
    }
    return true;
  };

  // Tick/untick the existing row checkboxes to match selectedRows without
  // re-injecting them (injectRowCheckboxes adds a cell per call, so it may
  // only run right after a tbody rebuild).
  function _syncRowCheckboxes() {
    document.querySelectorAll('#annotationTable tbody tr[data-index]').forEach(row => {
      const on = selectedRows.has(parseInt(row.dataset.index, 10));
      row.classList.toggle('bulk-selected', on);
      const cb = row.querySelector('.row-select-cb');
      if (cb) cb.checked = on;
    });
  }

  // ===================================================================
  //  INIT
  // ===================================================================
  function init() {
    // Inject styles for multi-select and bulk update
    const style = document.createElement('style');
    style.textContent = `
      tr.bulk-selected { background: #eff6ff !important; }
      tr.bulk-selected:hover { background: #dbeafe !important; }
      .bu-sp-sel { background: #eff6ff !important; }
      .v2-row-cb { width: 16px; height: 16px; cursor: pointer; accent-color: #3b82f6; }
    `;
    document.head.appendChild(style);

    initSortableHeaders();
    injectTableSizeControls();
    injectColumnPicker();
    initArrowKeyNav();
    initClipboardEvents();
    injectBatchFillModal();
    injectSelectionBar();
    injectBulkUpdateModal();
    injectSelectByAttributeModal();
    initKeyboardShortcuts();
    // Apply initial column visibility
    setTimeout(applyColumnVisibility, 150);
    console.log('🔧 v2-table.js loaded — Sort, Resize, Column Picker, Arrow Keys, Copy/Paste, Batch Fill, Multi-Select, Filter, Export, Shortcuts');
  }

  // ===================================================================
  //  FILTER — real-time search across all annotation fields
  // ===================================================================
  function _applyFilter(query) {
    const q = (query || '').trim().toLowerCase();
    const rows = document.querySelectorAll('#annotationTableBody tr[data-index]');
    rows.forEach(row => {
      if (!q) { row.style.display = ''; return; }
      const idx = parseInt(row.dataset.index);
      if (isNaN(idx) || typeof annotations === 'undefined') { row.style.display = ''; return; }
      const ann = annotations[idx];
      if (!ann) { row.style.display = 'none'; return; }
      // Search all string/number values on the annotation object
      const haystack = Object.values(ann)
        .filter(v => v !== null && v !== undefined && typeof v !== 'object')
        .join(' ').toLowerCase();
      row.style.display = haystack.includes(q) ? '' : 'none';
    });
    // Show placeholder if all hidden
    const visible = document.querySelectorAll('#annotationTableBody tr[data-index]:not([style*="none"])').length;
    let placeholder = document.getElementById('v2FilterPlaceholder');
    if (q && visible === 0) {
      if (!placeholder) {
        placeholder = document.createElement('tr');
        placeholder.id = 'v2FilterPlaceholder';
        placeholder.innerHTML = `<td colspan="99" style="text-align:center; padding:16px; color:#9ca3af; font-size:12px;">No annotations match "<strong></strong>"</td>`;
        document.getElementById('annotationTableBody')?.appendChild(placeholder);
      }
      placeholder.querySelector('strong').textContent = q;
      placeholder.style.display = '';
    } else if (placeholder) {
      placeholder.style.display = 'none';
    }
  }

  // Exposed on window so the HTML oninput handler can call it
  window.filterAnnotationTable = function (query) {
    _filterQuery = query || '';
    _applyFilter(_filterQuery);
  };

  // ===================================================================
  //  SELECT BY ATTRIBUTE — add every row matching field=value to the
  //  existing bulk-selection Set (selectedRows), reusing the same
  //  checkbox/row-highlight update and bulk-update/delete/export code
  //  paths the checkbox and lasso selections already use.
  // ===================================================================
  function injectSelectByAttributeModal() {
    if (document.getElementById('v2SelectByAttrModal')) return;
    const modal = document.createElement('div');
    modal.className = 'batch-fill-modal';
    modal.id = 'v2SelectByAttrModal';
    modal.innerHTML = `
      <div class="batch-fill-content" style="max-width:400px;">
        <h3 style="margin:0 0 16px; font-size:16px; color:#1e293b;">Select by Attribute</h3>
        <div style="margin-bottom:12px;">
          <label style="display:block; font-size:12px; font-weight:600; color:#374151; margin-bottom:4px;">Field:</label>
          <select id="selectByAttrField" style="width:100%; padding:8px; border:1px solid #d1d5db; border-radius:6px; font-size:13px;"></select>
        </div>
        <div style="margin-bottom:16px;">
          <label style="display:block; font-size:12px; font-weight:600; color:#374151; margin-bottom:4px;">Equals value:</label>
          <input type="text" id="selectByAttrValue" placeholder="e.g. ACER" style="width:100%; padding:8px; border:1px solid #d1d5db; border-radius:6px; font-size:13px;">
        </div>
        <div class="batch-fill-actions">
          <button class="btn btn-secondary" id="selectByAttrCancelBtn">Cancel</button>
          <button class="btn btn-primary" id="selectByAttrApplyBtn">Select Matches</button>
        </div>
      </div>
    `;
    document.body.appendChild(modal);
    modal.addEventListener('click', (e) => { if (e.target === modal) modal.classList.remove('active'); });
    document.getElementById('selectByAttrCancelBtn').addEventListener('click', () => modal.classList.remove('active'));
    document.getElementById('selectByAttrApplyBtn').addEventListener('click', _applySelectByAttribute);
    document.getElementById('selectByAttrValue').addEventListener('keydown', (e) => {
      if (e.key === 'Enter') _applySelectByAttribute();
    });
  }

  window.openSelectByAttributeModal = function () {
    injectSelectByAttributeModal();
    const select = document.getElementById('selectByAttrField');
    select.innerHTML = COLUMNS
      .filter(c => c.field !== 'actions')
      .map(c => `<option value="${c.field}">${c.label}</option>`)
      .join('');
    document.getElementById('selectByAttrValue').value = '';
    document.getElementById('v2SelectByAttrModal').classList.add('active');
    setTimeout(() => document.getElementById('selectByAttrValue')?.focus(), 100);
  };

  function _applySelectByAttribute() {
    const field = document.getElementById('selectByAttrField').value;
    const value = document.getElementById('selectByAttrValue').value.trim().toLowerCase();
    if (!value) {
      if (typeof showStatus === 'function') showStatus('Enter a value to match', 'warning');
      return;
    }
    if (typeof annotations === 'undefined') return;

    let matched = 0;
    annotations.forEach((ann, idx) => {
      const raw = ann ? ann[field] : undefined;
      const cellValue = (raw === null || raw === undefined) ? '' : String(raw).trim().toLowerCase();
      if (cellValue !== value) return;
      matched++;
      selectedRows.add(idx);
      const row = document.querySelector(`#annotationTableBody tr[data-index="${idx}"]`);
      if (row) {
        row.classList.add('bulk-selected');
        const cb = row.querySelector('.row-select-cb');
        if (cb) cb.checked = true;
      }
    });

    updateSelectionUI();
    document.getElementById('v2SelectByAttrModal').classList.remove('active');
    if (typeof showStatus === 'function') {
      showStatus(`Selected ${matched} annotation${matched !== 1 ? 's' : ''} matching ${field} = "${value}"`,
        matched > 0 ? 'success' : 'warning');
    }
  }

  // ===================================================================
  //  EXPORT CSV
  // ===================================================================
  // CSV field list — all COLUMNS except actions, plus created_at
  const _CSV_FIELDS = COLUMNS
    .filter(c => c.field !== 'actions')
    .map(c => ({ field: c.field, label: c.label }));

  function exportAnnotationsCsv(selectedOnly) {
    if (typeof annotations === 'undefined' || annotations.length === 0) {
      if (typeof showStatus === 'function') showStatus('No annotations to export', 'warning');
      return;
    }

    const rows = selectedOnly && selectedRows.size > 0
      ? [...selectedRows].sort((a, b) => a - b).map(i => annotations[i]).filter(Boolean)
      : annotations;

    if (rows.length === 0) return;

    const escape = v => {
      if (v === null || v === undefined) return '';
      const s = String(v);
      return s.includes(',') || s.includes('"') || s.includes('\n')
        ? `"${s.replace(/"/g, '""')}"` : s;
    };

    // Time columns show m:ss in the table but export raw seconds.
    const header = _CSV_FIELDS.map(f => escape(/_time_seconds$/.test(f.field) ? f.label + ' (s)' : f.label)).join(',');
    const body = rows.map(ann =>
      _CSV_FIELDS.map(f => {
        const v = ann[f.field];
        if (f.field === 'created_at' && v) return escape(catFormatDateTime(v));
        return escape(v);
      }).join(',')
    ).join('\n');

    const csv = header + '\n' + body;
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `annotations_${selectedOnly && selectedRows.size > 0 ? 'selected_' : ''}${catFormatDate(new Date())}.csv`;
    a.click();
    URL.revokeObjectURL(url);
    if (typeof showStatus === 'function') showStatus(`Exported ${rows.length} annotation${rows.length !== 1 ? 's' : ''} to CSV`, 'success');
  }

  // Also expose for keyboard shortcut / menu access
  window.exportAnnotationsCsv = exportAnnotationsCsv;

  // ===================================================================
  //  KEYBOARD SHORTCUTS
  // ===================================================================
  function initKeyboardShortcuts() {
    document.addEventListener('keydown', (e) => {
      // Never fire when typing in an input/textarea/select
      if (['INPUT','TEXTAREA','SELECT'].includes(e.target.tagName)) return;
      if (e.target.isContentEditable) return;

      // Ctrl+A — select all visible table rows
      if ((e.ctrlKey || e.metaKey) && e.key === 'a') {
        const table = document.getElementById('annotationTable');
        if (!table) return;
        const visibleRows = table.querySelectorAll('tbody tr[data-index]:not([style*="none"])');
        if (visibleRows.length === 0) return;
        e.preventDefault();
        visibleRows.forEach(row => {
          const idx = parseInt(row.dataset.index);
          if (!isNaN(idx)) {
            selectedRows.add(idx);
            row.classList.add('bulk-selected');
            const cb = row.querySelector('.row-select-cb');
            if (cb) cb.checked = true;
          }
        });
        updateSelectionUI();
        return;
      }

      // B — open bulk update (only when rows selected)
      if (e.key === 'b' || e.key === 'B') {
        if (selectedRows.size > 0) { e.preventDefault(); openBulkUpdateModal(); }
        return;
      }

      // L — toggle lasso
      if (e.key === 'l' || e.key === 'L') {
        e.preventDefault();
        if (window.v2Lasso) window.v2Lasso.toggle();
        return;
      }

      // Escape — clear selection (lasso Escape is handled in v2-lasso.js)
      if (e.key === 'Escape' && selectedRows.size > 0 && !(window.v2Lasso && window.v2Lasso.active)) {
        selectedRows.clear();
        document.querySelectorAll('.row-select-cb').forEach(c => { c.checked = false; });
        document.querySelectorAll('#annotationTable tbody tr').forEach(r => r.classList.remove('bulk-selected'));
        updateSelectionUI();
      }
    });
  }

  // ── Public API for other modules (e.g. v2-lasso.js) ──
  window.v2Table = {
    get selectedRows() { return selectedRows; },
    addToSelection(idx) { selectedRows.add(idx); },
    clearSelection() { selectedRows.clear(); _lastCheckedIdx = -1; },
    refreshUI() { _syncRowCheckboxes(); updateSelectionUI(); },
    openBulkUpdate() { openBulkUpdateModal(); },
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    // Delay slightly to let v1 modules register first
    setTimeout(init, 100);
  }

})();
