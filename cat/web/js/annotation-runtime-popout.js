(function() {
    'use strict';
    const _ch = new BroadcastChannel('cat-annotation-v1');
    window._catChannel = _ch;
    const _mode = window._catPopoutMode;

    // The channel is shared by every CAT tab on this origin, whatever project
    // it has open. A save in one project used to trigger a refresh in every
    // other tab. Messages without a project_id (older pages) still count.
    function _isForThisProject(msg) {
      if (msg.project_id == null) return true;
      try {
        return typeof currentProject !== 'undefined' && currentProject &&
          String(currentProject.project_id) === String(msg.project_id);
      } catch (e) {
        return true;
      }
    }

    // ── Shared: the popout's two-state body ──
    // The popout has no map of its own, so until the main window sends a shape
    // there is nothing to fill in a form about. Exactly one of the waiting
    // indicator and the form is visible at a time; this is the single place
    // that decides which, so the two can't drift out of sync.
    //
    // (Previously nothing ever toggled these on 'new-shape', and the post-save
    // path in annotation-runtime-operations.js hid #formSectionContent without
    // anything to show it again — so the popout's form disappeared for good
    // after the first save.)
    function _setPopoutFormState(hasShape) {
      const waiting = document.getElementById('popoutWaitingIndicator');
      // Hide only the field grid, NOT the whole #formSectionContent: the
      // annotations table, its filter and Select-by-Attribute all live inside
      // that section too, so hiding it (as the old save path did) blanked the
      // entire popout between shapes and left nothing to review or edit.
      const fields = document.querySelector('.form-container');
      const section = document.getElementById('formSectionContent');
      if (waiting) waiting.classList.toggle('visible', !hasShape);
      if (fields) fields.style.display = hasShape ? '' : 'none';
      if (section) section.style.display = ''; // undo any older state
    }
    window._catSetPopoutFormState = _setPopoutFormState;

    // ── Popout layout: hide/resize the form, table fills the rest ──
    // Testers asked to shrink or hide the form (and so grow the table) in
    // the popout. A splitter between the two sets the form's height, the
    // "Form" buttons give quick presets and a Hide/Show toggle. The table's
    // own S/M/L presets are hidden here (CSS) since it always fills the
    // remaining space. Choice is remembered per browser.
    const POPOUT_FORM_H_KEY = 'cat_popout_form_h';
    const POPOUT_FORM_HIDDEN_KEY = 'cat_popout_form_hidden';
    function _setupPopoutLayoutControls(panel, statusBar) {
      const formWrap = panel && panel.querySelector(':scope > .form-section-wrap');
      const listWrap = panel && panel.querySelector(':scope > .annotations-list-wrap');
      if (!formWrap || !listWrap) return;

      const splitter = document.createElement('div');
      splitter.id = 'popoutSplitter';
      splitter.title = 'Drag to resize the form and the table';
      formWrap.insertAdjacentElement('afterend', splitter);

      const minH = 40;
      const maxH = () => Math.max(minH, window.innerHeight - 160);
      const presets = { S: 0.25, M: 0.45, L: 0.7 };
      let hidden = false;

      const controls = document.createElement('span');
      controls.className = 'popout-layout-controls';
      controls.innerHTML =
        '<span class="plc-label">Form:</span>' +
        '<button type="button" data-act="toggle" title="Hide the form so the table fills the window">Hide</button>' +
        '<button type="button" data-preset="S" title="Small form, large table">S</button>' +
        '<button type="button" data-preset="M" title="Medium form">M</button>' +
        '<button type="button" data-preset="L" title="Large form, small table">L</button>';
      statusBar.insertBefore(controls, statusBar.firstChild);
      const toggleBtn = controls.querySelector('[data-act="toggle"]');

      // ↻ Refresh: reload this table from the database and ask the main
      // window to run its full in-place refresh (map + overlays + table).
      const refreshBtn = document.createElement('button');
      refreshBtn.type = 'button';
      refreshBtn.title = 'Refresh the table (and the main window map) without reloading';
      refreshBtn.innerHTML = '<span class="popout-refresh-btn">↻</span> Refresh';
      refreshBtn.addEventListener('click', async function() {
        if (refreshBtn.disabled) return;
        refreshBtn.disabled = true;
        const icon = refreshBtn.querySelector('.popout-refresh-btn');
        if (icon) icon.classList.add('is-refreshing');
        try {
          try { _ch.postMessage({ type: 'refresh-request' }); } catch (e) {}
          let ok = false;
          if (typeof refreshAnnotationsFromDb === 'function') ok = await refreshAnnotationsFromDb();
          if (ok && typeof showStatus === 'function') {
            const n = (typeof annotations !== 'undefined' && annotations) ? annotations.length : 0;
            showStatus('✅ Refreshed — ' + n + ' annotation' + (n !== 1 ? 's' : ''), 'success');
          }
        } catch (e) {
          console.warn('Refresh failed:', e);
        } finally {
          refreshBtn.disabled = false;
          if (icon) icon.classList.remove('is-refreshing');
        }
      });
      controls.appendChild(refreshBtn);

      function setHeight(px, persist) {
        const h = Math.round(Math.min(maxH(), Math.max(minH, px)));
        panel.style.setProperty('--popout-form-h', h + 'px');
        if (persist) { try { localStorage.setItem(POPOUT_FORM_H_KEY, String(h)); } catch (e) {} }
        controls.querySelectorAll('[data-preset]').forEach(b => b.classList.remove('active'));
      }
      function setHidden(h) {
        hidden = !!h;
        formWrap.classList.toggle('popout-form-hidden', hidden);
        toggleBtn.textContent = hidden ? 'Show' : 'Hide';
        toggleBtn.title = hidden ? 'Show the annotation form' : 'Hide the form so the table fills the window';
        toggleBtn.classList.toggle('active', hidden);
        try { localStorage.setItem(POPOUT_FORM_HIDDEN_KEY, hidden ? '1' : '0'); } catch (e) {}
      }
      window._catPopoutShowForm = () => { if (hidden) setHidden(false); };

      controls.addEventListener('click', (e) => {
        const btn = e.target.closest('button');
        if (!btn) return;
        if (btn.dataset.act === 'toggle') { setHidden(!hidden); return; }
        const frac = presets[btn.dataset.preset];
        if (frac) {
          setHidden(false);
          setHeight(window.innerHeight * frac, true);
          btn.classList.add('active');
        }
      });

      splitter.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        const startY = e.clientY;
        const startH = formWrap.getBoundingClientRect().height;
        splitter.classList.add('dragging');
        splitter.setPointerCapture && splitter.setPointerCapture(e.pointerId);
        const onMove = (ev) => setHeight(startH + (ev.clientY - startY), false);
        const onUp = () => {
          splitter.classList.remove('dragging');
          splitter.removeEventListener('pointermove', onMove);
          splitter.removeEventListener('pointerup', onUp);
          splitter.removeEventListener('pointercancel', onUp);
          setHeight(formWrap.getBoundingClientRect().height, true);
        };
        splitter.addEventListener('pointermove', onMove);
        splitter.addEventListener('pointerup', onUp);
        splitter.addEventListener('pointercancel', onUp);
      });
      // Double-click the splitter to reset to the default split.
      splitter.addEventListener('dblclick', () => setHeight(window.innerHeight * presets.M, true));

      let saved = NaN;
      try { saved = parseInt(localStorage.getItem(POPOUT_FORM_H_KEY), 10); } catch (e) {}
      if (isFinite(saved)) setHeight(saved, false);
      let savedHidden = false;
      try { savedHidden = localStorage.getItem(POPOUT_FORM_HIDDEN_KEY) === '1'; } catch (e) {}
      setHidden(savedHidden);
    }

    if (_mode) {
      // ── Popout window setup ──
      document.body.classList.add('cat-popout-' + _mode);
      document.title = 'CAT — Annotation Panel';

      // Show the annotation panel
      const panel = document.getElementById('annotationFormPanel');
      if (panel) panel.style.display = '';

      // Both modes show the full panel — form + table both visible

      // Hide pop-out buttons (no need to pop out from within a popout)
      const _pb = document.getElementById('popoutBtn');
      if (_pb) _pb.style.display = 'none';

      // The popout's own navbar (and the timer/save badges that live in it) is
      // entirely display:none (annotation-popout-boot.js), so there was previously
      // no way to see timer/save status here at all - "stay in sync" had nothing to
      // show. Insert a small mirrored readout, fed by 'status-sync' broadcasts from
      // the main window (the authoritative timer/session owner - popouts don't draw
      // shapes, so they never independently start a timer of their own).
      const _statusBar = document.createElement('div');
      _statusBar.id = 'popoutStatusMirror';
      _statusBar.style.cssText = 'display:flex;gap:12px;align-items:center;font-size:12px;' +
        'padding:6px 10px;margin-bottom:8px;background:#f8f9fa;border:1px solid #e5e7eb;' +
        'border-radius:4px;color:#495057;';
      _statusBar.innerHTML =
        '<span id="popoutTimerMirror" style="display:none;font-family:\'Courier New\',monospace;">⏱️ --:--</span>' +
        '<span id="popoutSaveMirror" style="display:none;"></span>' +
        '<span id="popoutLinkMirror" style="margin-left:auto;color:#6c757d;">🔗 waiting for main window…</span>';
      if (panel) panel.insertBefore(_statusBar, panel.firstChild);
      _setupPopoutLayoutControls(panel, _statusBar);

      // Start in the waiting state: nothing has been drawn for this popout yet.
      _setPopoutFormState(false);

      function _setLinkText(text) {
        const el = document.getElementById('popoutLinkMirror');
        if (el) el.textContent = text;
      }

      // Listen for messages from the main window
      _ch.onmessage = function(e) {
        const msg = e.data;
        if (msg.type === 'status-sync') {
          _setLinkText('🔗 linked to main window');
          const t = document.getElementById('popoutTimerMirror');
          const s = document.getElementById('popoutSaveMirror');
          if (t) {
            t.style.display = msg.timerVisible ? 'inline' : 'none';
            t.textContent = '⏱️ ' + (msg.timerText || '--:--');
          }
          if (s) {
            s.style.display = msg.badgeVisible ? 'inline' : 'none';
            s.textContent = msg.badgeText || '';
          }
          // Main window's active timer seconds + attribution mark, so time
          // spent in the pop-out is credited to annotations (core.js).
          if (typeof msg.elapsedSeconds === 'number') {
            const prev = window._catMirroredTimer;
            const mark = typeof msg.attributionMark === 'number' ? msg.attributionMark : 0;
            // Keep a locally consumed mark until the main window catches up.
            window._catMirroredTimer = {
              elapsed: msg.elapsedSeconds,
              mark: (prev && prev.mark > mark && prev.mark <= msg.elapsedSeconds) ? prev.mark : mark
            };
          }
        }
        if (msg.type === 'new-shape') {
          window._popoutGeometry = msg.geometry;
          window._popoutShapeType = msg.shapeType;
          _setPopoutFormState(true);
          if (typeof window._catPopoutShowForm === 'function') window._catPopoutShowForm();
          if (typeof showStatus === 'function') showStatus('Shape received — fill in the form and click Save', 'info');
          // Focus the species field so the user can start typing immediately
          window.focus();
          const spField = document.getElementById('spcode');
          if (spField) { spField.focus(); spField.select(); }
        }
        if (msg.type === 'shape-discarded') {
          // The main window threw away the shape this form was filling in
          // (Escape or the Discard button). Saving now would write an
          // annotation for geometry the analyst already rejected.
          window._popoutGeometry = null;
          window._popoutShapeType = null;
          _setPopoutFormState(false);
          if (typeof showStatus === 'function') showStatus('Shape discarded in the main window', 'info');
        }
        if (msg.type === 'sync-annotations' && Array.isArray(msg.annotations)) {
          // Bulk draw sync — replace local annotations array and refresh table
          if (typeof annotations !== 'undefined' && Array.isArray(annotations)) {
            annotations.length = 0;
            msg.annotations.forEach(function(a) {
              // These are copies of the main window's objects, and saving them
              // is the main window's job. Take them as this window's saved
              // baseline so the popout only saves edits made here — otherwise
              // both windows would PUT (and fight over versions of) the same
              // annotations.
              if (typeof getDbAnnotationId === 'function' && getDbAnnotationId(a)) {
                a._syncStatus = 'synced';
                if (typeof annotationPayloadFingerprint === 'function') {
                  a._syncedFingerprint = annotationPayloadFingerprint(a);
                }
              }
              annotations.push(a);
            });
            if (typeof updateAnnotationTable === 'function') updateAnnotationTable();
          }
        }
        if (msg.type === 'annotations-changed' && _isForThisProject(msg)) {
          // Was gated on `_mode === 'table'`, a mode name that no longer exists (see
          // the saveAnnotation() fix in annotation-runtime-operations.js) - the single
          // 'panel' mode shows the table alongside the form, so it should refresh here too.
          if (typeof refreshAnnotationsFromDb === 'function') {
            refreshAnnotationsFromDb({ auto: true }).catch(function(e) { console.warn('Refresh failed:', e); });
          }
        }
        if (msg.type === 'main-closing') {
          // Without the main window there is no map to receive shapes from and
          // no session owner — say so rather than looking idle forever.
          _setLinkText('🔌 main window closed');
          if (typeof showStatus === 'function') {
            showStatus('Main window closed — reopen CAT to keep annotating', 'error');
          }
        }
      };

      // Announce readiness to main window (so main can send pending shape)
      _ch.postMessage({ type: 'popout-ready', mode: _mode });

      // Typing/clicking/scrolling here is activity for the main window's idle
      // auto-pause (its own listeners only see the main document). Throttled.
      let _lastActivityPing = 0;
      const _pingActivity = function() {
        const now = Date.now();
        if (now - _lastActivityPing < 20000) return;
        _lastActivityPing = now;
        try {
          _ch.postMessage({ type: 'user-activity', project_id: (typeof currentProject !== 'undefined' && currentProject) ? currentProject.project_id : null });
        } catch (e) { /* channel closed */ }
      };
      ['mousemove', 'pointerdown', 'keydown', 'input', 'wheel'].forEach(function(evt) {
        document.addEventListener(evt, _pingActivity, { passive: true, capture: true });
      });

      // Tell main window when this popout closes so it can restore the panel
      window.addEventListener('beforeunload', function() {
        _ch.postMessage({ type: 'popout-closed' });
      });

    } else {
      // ── Main window: listen for popout events ──
      function _broadcastStatus() {
        const timerEl = document.getElementById('annotationTimer');
        const timerText = document.getElementById('timerDisplay');
        const badge = document.getElementById('autoSaveBadge');
        _ch.postMessage({
          type: 'status-sync',
          timerVisible: !!timerEl && getComputedStyle(timerEl).display !== 'none',
          timerText: timerText ? timerText.textContent : null,
          badgeVisible: !!badge && getComputedStyle(badge).display !== 'none',
          badgeText: badge ? badge.textContent : null,
          ...(typeof window.catAttributionState === 'function'
            ? (function() { const a = window.catAttributionState(); return { elapsedSeconds: a.elapsed, attributionMark: a.mark }; })()
            : {})
        });
      }
      window._catBroadcastStatus = _broadcastStatus;

      // Mirror both elements to any open popout: a MutationObserver picks up every
      // update regardless of which of the several call sites changed them (autosave.js,
      // navbar.js, settings-app.js, shell-init.js all touch #autoSaveBadge), and a 1s
      // poll covers the timer's own textContent tick (updateTimerDisplay in core.js).
      const _timerEl = document.getElementById('annotationTimer');
      const _badgeEl = document.getElementById('autoSaveBadge');
      if (_badgeEl) {
        new MutationObserver(_broadcastStatus).observe(_badgeEl, {
          childList: true, characterData: true, subtree: true, attributes: true, attributeFilter: ['style']
        });
      }
      if (_timerEl) {
        setInterval(_broadcastStatus, 1000);
      }

      // Re-send the shape that is currently drawn-but-unsaved, if any.
      //
      // A popout opened AFTER the shape was drawn used to get nothing: the
      // main window broadcast 'new-shape' once, at draw time, into a channel
      // no one was listening on yet, and the replay path was gated on
      // `msg.mode === 'form'` — a mode name that no longer exists (the only
      // mode is 'panel'), so it was unreachable dead code. The popout then sat
      // on "Draw a shape on the main map" with a shape already on the map.
      //
      // Rebuilt from live state rather than from a cached message, so it can
      // never replay a shape that has since been saved or discarded.
      function _replayPendingShape() {
        try {
          if (typeof currentAnnotation === 'undefined' || !currentAnnotation) return;
          const layer = currentAnnotation.layer;
          if (!layer || layer.annotationData) return; // already saved — not pending
          _ch.postMessage({
            type: 'new-shape',
            geometry: currentAnnotation.geometry,
            shapeType: currentAnnotation.type
          });
        } catch (e) {
          // currentAnnotation lives in another script's lexical scope; if that
          // script hasn't run yet there is nothing pending anyway.
        }
      }
      window._catReplayPendingShape = _replayPendingShape;

      // The popout saved the shape the main window is still holding as an
      // unsaved drawing. refreshAnnotations() only removes layers that carry
      // annotationData/objectId, so that raw drawn layer would survive the
      // refresh and sit on top of the freshly-loaded DB copy as a duplicate
      // outline, with the Discard button still offering to delete "it".
      function _clearGhostAfterPopoutSave() {
        try {
          if (typeof currentAnnotation === 'undefined' || !currentAnnotation) return;
          const layer = currentAnnotation.layer;
          if (layer && !layer.annotationData && typeof drawnItems !== 'undefined' && drawnItems) {
            drawnItems.removeLayer(layer);
          }
          currentAnnotation = null;
        } catch (e) { /* nothing drawn */ }
        const discardBtn = document.getElementById('discardAnnotationBtn');
        if (discardBtn) discardBtn.style.display = 'none';
      }

      _ch.onmessage = function(e) {
        const msg = e.data;
        if (msg.type === 'annotations-changed' && _isForThisProject(msg)) {
          _clearGhostAfterPopoutSave();
          if (typeof refreshAnnotations === 'function') {
            refreshAnnotations({ auto: true }).catch(function(e) { console.warn('Refresh failed:', e); });
          }
        }
        if (msg.type === 'user-activity' && _isForThisProject(msg)) {
          if (typeof window.catIdleActivity === 'function') window.catIdleActivity();
        }
        if (msg.type === 'work-activity' && _isForThisProject(msg)) {
          // Work in the pop-out starts/resumes this window's timer; when the
          // pop-out credited the time to an annotation, move our mark past it.
          if (typeof window.catNoteWorkActivity === 'function') window.catNoteWorkActivity();
          if (msg.consumed && typeof window.catTakeActiveSeconds === 'function') window.catTakeActiveSeconds();
          if (typeof window._catBroadcastStatus === 'function') window._catBroadcastStatus();
        }
        if (msg.type === 'refresh-request') {
          // Pop-out's ↻ Refresh: run the full in-place refresh here too.
          if (typeof window.catRefreshAll === 'function') {
            window.catRefreshAll().catch(function(e) { console.warn('Refresh failed:', e); });
          }
        }
        if (msg.type === 'popout-ready') {
          // Send an immediate snapshot so the popout doesn't wait up to 1s for its first paint.
          _broadcastStatus();
          _replayPendingShape();
        }
        if (msg.type === 'popout-closed') {
          // Fast path when the message does arrive; window.closed polling (see
          // openAnnotationPopout) is the reliable fallback that always fires.
          _restoreMainPanel();
        }
      };

      // A popout left open after the main window goes away can't receive shapes
      // and has no session behind it; tell it so it can say as much.
      window.addEventListener('beforeunload', function() {
        try { _ch.postMessage({ type: 'main-closing' }); } catch (e) {}
      });
    }

    // ── Pop-out opener ──
    // Restoring the main panel used to rely solely on the popout's beforeunload
    // handler posting {type:'popout-closed'} over the BroadcastChannel. That message
    // is unreliable during page teardown (browsers may tear the channel down before
    // the send is flushed to other contexts, and it never fires at all if the popout
    // is killed/crashes rather than closed normally) - verified empirically: it was
    // dropped in every run of the popout-close exercise, leaving the main window's
    // annotation panel permanently hidden. Poll window.closed instead, which needs no
    // cooperation from the popout document and catches crashes too. The BroadcastChannel
    // message is kept as a secondary, faster path when it does arrive.
    let _popoutCloseWatcher = null;

    // While the panel is popped out, give the map the space the docked-right
    // panel reserved (body.layout-docked keeps #map's right edge at
    // --panel-width, which left an empty white strip). The dock setting
    // itself is untouched, so the panel docks again when the popout closes.
    function _setPanelPoppedOut(on) {
      const was = document.body.classList.contains('cat-panel-popped-out');
      document.body.classList.toggle('cat-panel-popped-out', !!on);
      if (was !== !!on) {
        setTimeout(() => {
          try { if (typeof map !== 'undefined' && map && map.invalidateSize) map.invalidateSize(); } catch (e) {}
        }, 50);
      }
    }

    function _restoreMainPanel() {
      const mainPanel = document.getElementById('annotationFormPanel');
      if (mainPanel) mainPanel.style.display = '';
      _setPanelPoppedOut(false);
      if (_popoutCloseWatcher) {
        clearInterval(_popoutCloseWatcher);
        _popoutCloseWatcher = null;
      }
    }

    // Resolve the id of the project to hand the popout. DB projects live on
    // `currentProject.project_id`; `currentProjectId` is the copy overlay-layers
    // keeps, and the page URL is the last resort for a popout opened before the
    // snapshot finished loading. Without an id the popout loads an empty shell
    // and every save fails with "no project".
    function _currentProjectIdForPopout() {
      try {
        if (typeof currentProject !== 'undefined' && currentProject && currentProject.project_id) {
          return currentProject.project_id;
        }
      } catch (e) {}
      try {
        if (typeof currentProjectId !== 'undefined' && currentProjectId) return currentProjectId;
      } catch (e) {}
      const p = new URLSearchParams(window.location.search).get('project_id');
      if (p && /^\d+$/.test(p.trim())) return p.trim();
      return null;
    }

    window.openAnnotationPopout = function() {
      if (window._annotationPopout && !window._annotationPopout.closed) { window._annotationPopout.focus(); return; }
      const base = window.location.pathname;
      const id = _currentProjectIdForPopout();
      if (!id && typeof showStatus === 'function') {
        showStatus('Open a project before popping the panel out', 'error');
        return;
      }
      window._annotationPopout = window.open(
        base + '?cat_popout=panel&project_id=' + encodeURIComponent(id),
        'cat-annotation-popout',
        'width=1200,height=800,resizable=yes,scrollbars=yes'
      );
      if (!window._annotationPopout) {
        // Blocked by a popup blocker — leave the main panel visible rather than
        // hiding it in favour of a window that never opened.
        if (typeof showStatus === 'function') {
          showStatus('Pop-out blocked by the browser — allow pop-ups for this site', 'error');
        }
        return;
      }
      // Hide the entire annotation panel while the popout is open
      const mainPanel = document.getElementById('annotationFormPanel');
      if (mainPanel) mainPanel.style.display = 'none';
      _setPanelPoppedOut(true);

      if (_popoutCloseWatcher) clearInterval(_popoutCloseWatcher);
      const popoutRef = window._annotationPopout;
      _popoutCloseWatcher = setInterval(function() {
        if (!popoutRef || popoutRef.closed) {
          _restoreMainPanel();
        }
      }, 400);
    };
    // Keep old names as aliases in case anything still calls them
    window.openFormPopout = window.openAnnotationPopout;
    window.openTablePopout = window.openAnnotationPopout;
  })();
