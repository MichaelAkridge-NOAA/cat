  // ============================================================
  //  Timer Settings + Auto-save Preferences
  // ============================================================
  (function () {
    'use strict';

    const TS_KEY = 'cat_timer_settings';
    const AS_KEY = 'cat_autosave_settings';

    const TIMER_DEFAULTS = {
      showTimer: true,
      autoStart: false,
      allowPause: true,
      idlePause: true, // v19: on by default (5 min) so time stays honest when someone walks away
      idleDelaySec: 300,
      perAnnotation: true,
    };
    const AUTOSAVE_DEFAULTS = {
      enabled: true,
      intervalMs: 60000,
      showBadge: true,
      maxRetries: 3,
    };

    // ── Persistence helpers ──
    function _loadJson(key, defaults) {
      try {
        const raw = localStorage.getItem(key);
        return raw ? { ...defaults, ...JSON.parse(raw) } : { ...defaults };
      } catch (_) { return { ...defaults }; }
    }
    // Timer settings saved before v19 all carry idlePause:false — the old
    // default, not a choice — so the stored value only counts once the user
    // has saved Settings -> Timer again (which writes idlePauseV: 2).
    function _loadTimerSettings() {
      const s = _loadJson(TS_KEY, TIMER_DEFAULTS);
      if (s.idlePauseV !== 2) s.idlePause = TIMER_DEFAULTS.idlePause;
      return s;
    }
    function _saveJson(key, obj) {
      try { localStorage.setItem(key, JSON.stringify(obj)); } catch (_) {}
    }

    // ================================================================
    //  TIMER SETTINGS
    // ================================================================
    let _idleTimeout = null;
    let _idleListenersAttached = false;

    window.openTimerSettings = function () {
      const s = _loadTimerSettings();
      document.getElementById('tsShowTimer').checked = s.showTimer;
      document.getElementById('tsAutoStart').checked = s.autoStart;
      document.getElementById('tsAllowPause').checked = s.allowPause;
      document.getElementById('tsIdlePause').checked = s.idlePause;
      document.getElementById('tsIdleDelay').value = String(s.idleDelaySec);
      document.getElementById('tsPerAnnotation').checked = s.perAnnotation;
      _toggleIdleDelayRow();
      _updateTimerStatus();
      document.getElementById('tsIdlePause').onchange = _toggleIdleDelayRow;
      document.getElementById('timerSettingsModal').style.display = 'flex';
    };
    window.closeTimerSettings = function () {
      document.getElementById('timerSettingsModal').style.display = 'none';
    };
    window.saveTimerSettings = function () {
      const s = {
        showTimer: document.getElementById('tsShowTimer').checked,
        autoStart: document.getElementById('tsAutoStart').checked,
        allowPause: document.getElementById('tsAllowPause').checked,
        idlePause: document.getElementById('tsIdlePause').checked,
        idleDelaySec: parseInt(document.getElementById('tsIdleDelay').value, 10),
        perAnnotation: document.getElementById('tsPerAnnotation').checked,
        idlePauseV: 2,
      };
      _saveJson(TS_KEY, s);
      _applyTimerSettings(s);
      closeTimerSettings();
      if (typeof showStatus === 'function') showStatus('✅ Timer settings saved', 'success');
    };
    window.resetTimerSettings = function () {
      document.getElementById('tsShowTimer').checked = TIMER_DEFAULTS.showTimer;
      document.getElementById('tsAutoStart').checked = TIMER_DEFAULTS.autoStart;
      document.getElementById('tsAllowPause').checked = TIMER_DEFAULTS.allowPause;
      document.getElementById('tsIdlePause').checked = TIMER_DEFAULTS.idlePause;
      document.getElementById('tsIdleDelay').value = String(TIMER_DEFAULTS.idleDelaySec);
      document.getElementById('tsPerAnnotation').checked = TIMER_DEFAULTS.perAnnotation;
      _toggleIdleDelayRow();
    };

    function _toggleIdleDelayRow() {
      const show = document.getElementById('tsIdlePause').checked;
      document.getElementById('tsIdleDelayRow').style.display = show ? 'block' : 'none';
    }
    function _updateTimerStatus() {
      const el = document.getElementById('tsStatusText');
      if (!el) return;
      if (typeof timerState === 'undefined') { el.textContent = 'Timer module not loaded'; return; }
      if (timerState.isRunning && timerState.isPaused) {
        el.innerHTML = '⏸️ Timer is <strong>paused</strong>';
      } else if (timerState.isRunning) {
        el.innerHTML = '▶️ Timer is <strong>running</strong> — ' + (timerState.elapsedSeconds || 0) + 's elapsed';
      } else {
        el.textContent = '⏹️ Timer is not running';
      }
    }

    function _applyTimerSettings(s) {
      // Expose for timer module — startTimer()/pauseTimer() (annotation-runtime-
      // core.js) read window._timerSettings.showTimer to decide whether they're
      // allowed to reveal the badge, so this must be set before anything below
      // touches badge.style.display.
      window._timerSettings = s;

      const badge = document.getElementById('annotationTimer');
      if (badge) {
        // "Show timer" is a visibility preference, not a tracking one: turning
        // it off hides the badge but does NOT stop time from being recorded —
        // it only stops it being displayed for people who don't want to watch
        // it tick. Hide unconditionally here regardless of running state; the
        // running/idle "show" paths (startTimer/pauseTimer/showIdleTimerBadge)
        // each re-check the same flag before showing it again, so a save that
        // flips this off takes effect immediately even mid-session.
        if (!s.showTimer) {
          badge.style.display = 'none';
        } else if (typeof timerState !== 'undefined' && (timerState.isRunning || timerState.elapsedSeconds > 0)) {
          // A save that flips "show timer" back ON mid-session should
          // re-reveal a timer that was already going, not wait for the next
          // start/pause click to do it.
          badge.style.display = 'inline-block';
        }
        // Pause control: make badge non-clickable if pause disabled
        badge.style.cursor = s.allowPause ? 'pointer' : 'default';
        if (s.allowPause) {
          // Only override the title with the generic pause/resume text when
          // the badge isn't actively showing a more specific one (idle
          // "click to start" vs. running "click to pause") — otherwise this
          // runs on every settings save and clobbers that state-specific copy.
          if (typeof timerState === 'undefined' || !timerState.isRunning) {
            badge.title = 'Click to start timer';
          }
        } else {
          badge.title = 'Timer (pause disabled in settings)';
        }
      }

      // Idle auto-pause watcher
      _clearIdleWatcher();
      if (s.idlePause) _startIdleWatcher(s.idleDelaySec);
    }

    // ── Idle watcher ──
    // wheel/pointerdown/input: scrolling the table or typing in a cell doesn't
    // bubble a document 'scroll', so table-only work looked idle.
    const IDLE_EVENTS = ['mousemove', 'mousedown', 'pointerdown', 'keydown', 'input', 'wheel', 'scroll', 'touchstart'];
    function _onActivity() {
      // If timer was auto-paused by idle, resume it
      if (window._idleAutoPaused && typeof timerState !== 'undefined' && timerState.isPaused) {
        window._idleAutoPaused = false;
        if (typeof startTimer === 'function') startTimer();
        if (typeof showStatus === 'function') showStatus('▶️ Timer resumed (activity detected)', 'info');
      }
      if (!window._timerSettings || !window._timerSettings.idlePause) return;
      // Reset idle countdown
      if (_idleTimeout) clearTimeout(_idleTimeout);
      const delay = (window._timerSettings?.idleDelaySec || 300) * 1000;
      _idleTimeout = setTimeout(_onIdle, delay);
    }
    function _onIdle() {
      if (typeof timerState !== 'undefined' && timerState.isRunning && !timerState.isPaused) {
        if (typeof pauseTimer === 'function') pauseTimer();
        window._idleAutoPaused = true;
        if (typeof showStatus === 'function') showStatus('⏸️ Timer auto-paused (idle)', 'warning');
      }
    }
    // Activity that doesn't come from this document's own events: edits
    // (catNoteWorkActivity) and the pop-out window's 'user-activity' pings.
    window.catIdleActivity = _onActivity;

    function _startIdleWatcher(delaySec) {
      if (!_idleListenersAttached) {
        IDLE_EVENTS.forEach(evt => document.addEventListener(evt, _onActivity, { passive: true }));
        _idleListenersAttached = true;
      }
      _idleTimeout = setTimeout(_onIdle, delaySec * 1000);
    }
    function _clearIdleWatcher() {
      if (_idleTimeout) { clearTimeout(_idleTimeout); _idleTimeout = null; }
      window._idleAutoPaused = false;
    }

    // ================================================================
    //  AUTO-SAVE SETTINGS
    // ================================================================
    window.openAutoSaveSettings = function () {
      const s = _loadJson(AS_KEY, AUTOSAVE_DEFAULTS);
      document.getElementById('asEnabled').checked = true; // always on
      document.querySelectorAll('input[name="asInterval"]').forEach(r => {
        r.checked = (parseInt(r.value, 10) === s.intervalMs);
      });
      document.getElementById('asShowBadge').checked = s.showBadge;
      document.getElementById('asMaxRetries').value = String(s.maxRetries);
      _updateAutoSaveStatus();
      document.getElementById('autoSaveSettingsModal').style.display = 'flex';
    };
    window.closeAutoSaveSettings = function () {
      document.getElementById('autoSaveSettingsModal').style.display = 'none';
    };
    window.saveAutoSaveSettings = function () {
      const checkedRadio = document.querySelector('input[name="asInterval"]:checked');
      const s = {
        enabled: document.getElementById('asEnabled').checked,
        intervalMs: checkedRadio ? parseInt(checkedRadio.value, 10) : 60000,
        showBadge: document.getElementById('asShowBadge').checked,
        maxRetries: parseInt(document.getElementById('asMaxRetries').value, 10),
      };
      _saveJson(AS_KEY, s);
      _applyAutoSaveSettings(s);
      closeAutoSaveSettings();
      if (typeof showStatus === 'function') showStatus('✅ Auto-save preferences saved', 'success');
    };
    window.resetAutoSaveSettings = function () {
      document.getElementById('asEnabled').checked = AUTOSAVE_DEFAULTS.enabled;
      document.querySelectorAll('input[name="asInterval"]').forEach(r => {
        r.checked = (parseInt(r.value, 10) === AUTOSAVE_DEFAULTS.intervalMs);
      });
      document.getElementById('asShowBadge').checked = AUTOSAVE_DEFAULTS.showBadge;
      document.getElementById('asMaxRetries').value = String(AUTOSAVE_DEFAULTS.maxRetries);
    };

    function _updateAutoSaveStatus() {
      const el = document.getElementById('asStatusText');
      if (!el) return;
      const isOracle = typeof storageBackend !== 'undefined' && storageBackend === 'oracle';
      if (!isOracle) {
        el.innerHTML = '📁 <strong>File mode</strong> — auto-save is not available (use 💾 Save to download)';
        return;
      }
      const running = typeof autoSaveIntervalId !== 'undefined' && autoSaveIntervalId !== null;
      if (running) {
        const intervalSec = (typeof AUTO_SAVE_INTERVAL_MS !== 'undefined' ? AUTO_SAVE_INTERVAL_MS : 60000) / 1000;
        el.innerHTML = `✅ Auto-save is <strong>active</strong> — saving every ${intervalSec}s`;
      } else {
        el.innerHTML = '⏹️ Auto-save is <strong>stopped</strong>';
      }
    }

    function _applyAutoSaveSettings(s) {
      // Update the global interval constant (used by startAutoSave)
      if (typeof AUTO_SAVE_INTERVAL_MS !== 'undefined') {
        // AUTO_SAVE_INTERVAL_MS is declared with const, so we override via a
        // module-level setter if available, or restart the interval directly.
      }

      // Apply badge visibility
      const badge = document.getElementById('autoSaveBadge');
      if (badge && !s.showBadge) {
        badge.style.display = 'none';
      }
      window._autoSaveSettings = s;

      // If Oracle mode, restart auto-save with new interval
      const isOracle = typeof storageBackend !== 'undefined' && storageBackend === 'oracle';
      if (isOracle) {
        // Stop existing
        if (typeof stopAutoSave === 'function') stopAutoSave();

        // Always on in database mode: turning auto-save off meant nothing
        // saved new drawings until a manual Save, and was one of the ways
        // work was lost. The interval setting is still honoured.
        {
          // Restart with new interval
          if (typeof autoSaveIntervalId !== 'undefined') {
            autoSaveIntervalId = setInterval(function () {
              if (typeof runAutoSave === 'function') runAutoSave();
            }, s.intervalMs);
            if (typeof setAutoSaveBadge === 'function') {
              setAutoSaveBadge('saved', '✅ Auto-save on (' + (s.intervalMs / 1000) + 's)');
            }
            if (typeof startChangePolling === 'function') startChangePolling();
          }
        }
      }
    }

    // ================================================================
    //  APPLY ON LOAD — read saved prefs and apply them
    // ================================================================
    function _initSettingsOnLoad() {
      // Timer settings
      const ts = _loadTimerSettings();
      _applyTimerSettings(ts);

      // Once a project loads: either start the timer (if auto-start is on)
      // or just reveal it at rest so there's something visible to click.
      // Previously this whole block was gated on `ts.autoStart`, so with
      // auto-start off (the default) the badge stayed display:none from the
      // page's own inline style until EITHER the auto-start-on-first-draw
      // fallback (annotation-runtime-shell-init.js) or a click on... nothing,
      // since nothing was on screen to click. There was no way to discover
      // or manually start the timer before drawing something.
      if (ts.autoStart || ts.showTimer) {
        const _waitForProject = setInterval(() => {
          if (typeof currentProject !== 'undefined' && currentProject) {
            clearInterval(_waitForProject);
            if (ts.autoStart) {
              if (typeof startTimer === 'function' && (typeof timerState === 'undefined' || !timerState.isRunning)) {
                startTimer();
              }
            } else if (typeof showIdleTimerBadge === 'function') {
              showIdleTimerBadge();
            }
          }
        }, 500);
        // Give up after 30s
        setTimeout(() => clearInterval(_waitForProject), 30000);
      }

      // Auto-save settings
      const as = _loadJson(AS_KEY, AUTOSAVE_DEFAULTS);
      window._autoSaveSettings = as;
      // The actual auto-save is started by the runtime when an Oracle project loads,
      // so we just expose the settings for it to read.
    }

    // Patch the pause-click handler to respect allowPause setting
    const _origTimerBadgeSetup = setInterval(() => {
      const badge = document.getElementById('annotationTimer');
      if (!badge) return;
      clearInterval(_origTimerBadgeSetup);
      // Wrap the existing click handler
      badge.addEventListener('click', function (e) {
        const s = window._timerSettings || TIMER_DEFAULTS;
        if (!s.allowPause) {
          e.stopImmediatePropagation();
          if (typeof showStatus === 'function') showStatus('⏸️ Pause is disabled in Timer settings', 'warning');
        }
      }, true); // capture phase — fires before the existing handler
    }, 200);

    // Run on DOMContentLoaded or immediately if already loaded
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', _initSettingsOnLoad);
    } else {
      _initSettingsOnLoad();
    }

    // ================================================================
    //  Task 9 fix: Escape closes any open settings modal.
    // ================================================================
    // None of the 4 settings modals (Species Filters, Map & Display, Timer,
    // Auto-save) had any keydown handling at all - only the X button and Cancel/Save
    // closed them. The page's one global Escape handler (annotation-runtime-shell-init.js)
    // is dedicated to cancelling in-progress drawing and doesn't know these modals
    // exist, so Escape silently did nothing while any of them was open (confirmed via
    // the harness: all 4 failed an Escape-close check before this fix). Listed here
    // rather than in each modal's own file since it's one small, shared concern
    // spanning multiple files/modules.
    const _SETTINGS_MODALS = [
      { id: 'speciesFilterModal', close: 'closeSpeciesFilterModal' },
      { id: 'mapDisplaySettingsModal', close: 'closeMapDisplaySettings' },
      { id: 'timerSettingsModal', close: 'closeTimerSettings' },
      { id: 'autoSaveSettingsModal', close: 'closeAutoSaveSettings' },
    ];
    document.addEventListener('keydown', function (e) {
      if (e.key !== 'Escape') return;
      for (const m of _SETTINGS_MODALS) {
        const el = document.getElementById(m.id);
        if (el && getComputedStyle(el).display !== 'none' && typeof window[m.close] === 'function') {
          e.stopPropagation();
          window[m.close]();
          return; // close only the topmost/first match - these modals aren't stacked
        }
      }
    });
  })();
