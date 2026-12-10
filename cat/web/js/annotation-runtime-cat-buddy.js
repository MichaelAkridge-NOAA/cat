// 🐱 Cat buddy v2 — an always-on pixel-art cat that keeps you company while
// you annotate, levels up as you work, and nudges you to take breaks.
//
// Pieces: cat-buddy-sprites.js (art + per-user genome), cat-buddy-engine.js
// (canvas animation), and this file (behaviour, progression, saving, UI).
//
// Where it lives: at the bottom of the docked Map Layers sidebar when there
// is one; otherwise as a small cat next to the timer.
//
// Break logic (unchanged from v1): "continuous" time = the timer's active
// time since the last real break (a pause of BREAK_MINUTES or more). After
// the chosen minutes the cat gets sleepier, then grumpier. Feed it = take a
// break (pauses the timer). Breaks earn more XP than anything else.
//
// Progress (XP, level, unlocks, today's stats) is saved to the server
// (GET/PUT /api/auth/cat-buddy) when logged in, else to localStorage.
(function () {
  'use strict';
  if (window._catPopoutMode) return; // the popout mirrors the main window's timer
  if (!window.CatSprites || !window.CatSprite) return;

  const KEY_OFF = 'cat_buddy_off';
  const KEY_MIN = 'cat_buddy_minutes';
  const KEY_PETS = 'cat_buddy_pets';   // v1 pet count, carried into the new state
  const KEY_SEED = 'cat_buddy_seed';   // random id for cats without a username
  const BREAK_MINUTES = 3;
  const MILESTONE = 50;
  const SAVE_EVERY_MS = 60000;
  const STREAK_SAVES = 5, STREAK_WINDOW_MS = 3 * 60 * 1000;
  const PET_XP_PER_DAY = 10;
  // XP table: quality over speed (see scanAnnotations).
  const XP = { finished: 1, tidy: 2, breakDue: 15, breakEarly: 8, pet: 2 };
  const API = '/api/auth/cat-buddy';

  const read = (k, d) => { try { const v = localStorage.getItem(k); return v == null ? d : v; } catch (e) { return d; } };
  const write = (k, v) => { try { localStorage.setItem(k, String(v)); } catch (e) { /* ignore */ } };
  const status = (msg) => { if (typeof showStatus === 'function') showStatus(msg, 'info'); };

  let enabled = read(KEY_OFF, '0') !== '1';
  let thresholdMin = Math.max(1, Math.min(480, parseInt(read(KEY_MIN, '30'), 10) || 30)); // v19: wakes after 30 min by default (was 60)
  let breakMarkSeconds = 0;       // timer active-seconds at the last real break
  let snoozeUntil = 0;
  let pauseSeenAt = null;
  let pauseCredited = false;      // this pause already counted as a break
  let lastMilestone = 0;
  let celebrateUntil = 0;
  let lastNagAt = 0;
  let saveTimes = [];
  let lastStreakAt = 0;
  let boxToastShown = false;
  let adminOff = false;           // admin switched the cat off deployment-wide
  let cafeOpen = false;           // admin opened the Cat Cafe
  let renaming = false;          // the card's name box is open
  const annSeen = new Map();      // annotation key → was it complete last time we looked
  const tidyCredited = new Set(); // annotations already rewarded for being finished

  // Identity + saved progress.
  let seed = null, genome = null, previewGenome = null;
  let state = null, serverMode = false, dirty = false, ready = false;

  const MOODS = [
    { after: 0,  anim: 'idle',   say: m => `${m} min in — nice focus! A quick stretch soon? 🐟` },
    { after: 30, anim: 'sleepy', say: m => `${m} min straight… my eyes are getting heavy. Look at something far away for 20 s? 👀` },
    { after: 60, anim: 'grumpy', say: m => `${m} minutes without a break! Feed me — take 5! 🐟🐟` }
  ];

  // ── Time helpers ─────────────────────────────────────────────────────────
  function activeSeconds() {
    return (typeof timerState !== 'undefined' && timerState) ? (timerState.elapsedSeconds || 0) : 0;
  }
  function timerRunning() { return typeof timerState !== 'undefined' && timerState && timerState.isRunning; }
  function timerPaused() { return timerRunning() && timerState.isPaused; }
  // Snooze scales with the interval: half of it, between 1 and 30 min.
  function snoozeMinutes() { return Math.max(1, Math.min(30, Math.round(thresholdMin / 2))); }
  function continuousMinutes() {
    return Math.floor(Math.max(0, activeSeconds() - breakMarkSeconds) / 60);
  }
  function moodFor(mins) {
    const over = mins - thresholdMin;
    let mood = MOODS[0];
    MOODS.forEach(m => { if (over >= m.after) mood = m; });
    return mood;
  }
  function todayKey() {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  }
  function projectLoaded() {
    if (typeof currentProject !== 'undefined' && currentProject) return true;
    const t = document.getElementById('annotationTimer');
    return !!(t && t.style.display !== 'none');
  }

  // ── Progression ──────────────────────────────────────────────────────────
  // Reaching level n+1 takes 25·n·(n+1) XP in total: 50, 150, 300, 500…
  const xpToReach = (n) => 25 * (n - 1) * n;
  function levelFor(xp) { let n = 1; while (xp >= xpToReach(n + 1)) n++; return n; }

  // Unlocked by level, or a seasonal item that's in season today.
  function wearable(s, id) { return s.unlocked.includes(id) || CatSprites.seasonalNow().includes(id); }
  function cleanName(n) {
    if (typeof n !== 'string') return null;
    const t = Array.from(n).filter(ch => ch >= ' ' && ch !== '\u007f').join('').trim().slice(0, 24);
    return t || null;
  }
  const catName = () => (previewGenome ? previewGenome.name : (state && state.name) || (genome && genome.name) || 'Cat');
  const esc = (s) => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  function freshToday() { return { date: todayKey(), annotations: 0, breaks: 0, focusMin: 0, pets: 0, xp: 0 }; }
  function rollToday() {
    if (!state.today || state.today.date !== todayKey()) state.today = freshToday();
  }
  function normalize(s) {
    s = (s && typeof s === 'object') ? s : {};
    const out = {
      v: 1,
      xp: Math.max(0, parseInt(s.xp, 10) || 0),
      pets: Math.max(0, parseInt(s.pets, 10) || 0),
      unlocked: [], equipped: Array.isArray(s.equipped) ? s.equipped.filter(x => typeof x === 'string') : [],
      today: (s.today && typeof s.today === 'object') ? Object.assign(freshToday(), s.today) : freshToday(),
      adopted: typeof s.adopted === 'string' ? s.adopted : null,
      name: cleanName(s.name),
      seen: Array.isArray(s.seen) ? s.seen.filter(x => typeof x === 'string').slice(-20) : []
    };
    out.level = levelFor(out.xp);
    out.unlocked = CatSprites.UNLOCKS.filter(u => u.level <= out.level).map(u => u.item);
    out.equipped = out.equipped.filter(id => wearable(out, id));
    if (out.today.date !== todayKey()) out.today = freshToday();
    return out;
  }

  function addXp(n) {
    if (!state || !state.adopted || n <= 0) return;
    rollToday();
    state.xp += n;
    state.today.xp += n;
    const lv = levelFor(state.xp);
    if (lv > state.level) {
      state.level = lv;
      const fresh = CatSprites.UNLOCKS.filter(u => u.level <= lv && !state.unlocked.includes(u.item));
      fresh.forEach(u => {
        state.unlocked.push(u.item);
        // Wear a new item straight away if its slot is free.
        const slot = CatSprites.ACCESSORIES[u.item].slot;
        if (!state.equipped.some(id => CatSprites.ACCESSORIES[id].slot === slot)) state.equipped.push(u.item);
      });
      const names = fresh.map(u => CatSprites.ACCESSORIES[u.item].label).join(', ');
      status(`🎉 ${catName()} reached level ${lv}!${names ? ` Unlocked: ${names}` : ''}`);
      playEvent('party', true);
    }
    markDirty();
  }

  // ── Saving ───────────────────────────────────────────────────────────────
  const localKey = () => `cat_buddy_state:${seed}`;
  function markDirty() {
    dirty = true;
    write(localKey(), JSON.stringify(state)); // cheap local cache, every change
    refreshViews();
  }
  function flush(keepalive) {
    if (!state || !dirty || !serverMode) return;
    dirty = false;
    fetch(API, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(state),
      keepalive: !!keepalive,
      credentials: 'same-origin'
    }).then(r => {
      if (r.status === 401) serverMode = false; // logged out: keep going locally
      else if (!r.ok) dirty = true;
    }).catch(() => { dirty = true; /* retried next minute */ });
  }

  async function init() {
    let username = null;
    try {
      const data = (window.CatAuth && typeof CatAuth.fetchCurrentUser === 'function') ? await CatAuth.fetchCurrentUser() : null;
      username = data && data.user && data.user.username;
    } catch (e) { /* file mode */ }
    // Deployment-wide switches (User Management → Cat buddy). File mode: defaults.
    if (username) {
      try {
        const r = await fetch('/api/auth/app-settings', { credentials: 'same-origin' });
        if (r.ok) {
          const s = (await r.json()).settings || {};
          adminOff = s.cat_buddy_enabled === false;
          cafeOpen = !!s.cat_cafe_enabled;
        }
      } catch (e) { /* keep defaults */ }
    }
    syncMenu();
    if (adminOff) return; // an admin turned the cat off for everyone
    if (username) seed = username;
    else {
      seed = read(KEY_SEED, '');
      if (!seed) { seed = `cat-${Math.random().toString(36).slice(2, 10)}`; write(KEY_SEED, seed); }
    }
    genome = CatSprites.genomeFromSeed(seed);

    let local = null;
    try { local = JSON.parse(read(localKey(), 'null')); } catch (e) { local = null; }
    let remote = null;
    if (username) {
      try {
        const r = await fetch(API, { credentials: 'same-origin' });
        if (r.ok) { serverMode = true; remote = (await r.json()).state; }
      } catch (e) { /* offline or file mode: local only */ }
    }
    // Whichever copy has more progress wins (covers saves made offline).
    const remoteXp = remote && remote.xp || 0, localXp = local && local.xp || 0;
    const chosen = (remote && Object.keys(remote).length && (remoteXp >= localXp || !local)) ? remote : local;
    state = normalize(chosen);
    if (!chosen) state.pets = parseInt(read(KEY_PETS, '0'), 10) || 0;
    if (serverMode && localXp > remoteXp) dirty = true;
    ready = true;
    applySeasonal();
    applyGenome();
    tick();
  }

  // Put this season's hat on once per season, if no hat is being worn.
  function applySeasonal() {
    if (!state || !state.adopted) return;
    const year = new Date().getFullYear();
    CatSprites.seasonalNow().forEach(id => {
      const key = `${id}-${year}`;
      if (state.seen.includes(key)) return;
      state.seen = state.seen.concat(key).slice(-20);
      const hatOn = state.equipped.some(x => CatSprites.ACCESSORIES[x] && CatSprites.ACCESSORIES[x].slot === 'hat');
      if (!hatOn) {
        state.equipped.push(id);
        const s = CatSprites.SEASONAL[id];
        status(`${s.emoji} ${catName()} put on a ${s.label.toLowerCase()} for the season! (Swap it in the wardrobe.)`);
      }
      markDirty();
    });
  }

  // ── Quality XP ───────────────────────────────────────────────────────────
  // A finished annotation (species filled in) earns XP; a bare shape doesn't,
  // and finishing an incomplete one later earns a little more. Speed alone
  // (streaks) earns nothing, so the cat never rewards rushing.
  const annKey = (a) => a.annotation_id ?? a.id ?? a.client_uuid ?? null;
  function isComplete(a) {
    const sp = a && (a.spcode ?? (a.properties && a.properties.spcode));
    return !!(sp && sp !== '-' && String(sp).trim() !== '');
  }
  function annotationList() {
    return (typeof annotations !== 'undefined' && Array.isArray(annotations)) ? annotations : [];
  }
  // Compare each annotation with last time; credit incomplete → complete once.
  function scanAnnotations() {
    let tidied = 0;
    annotationList().forEach(a => {
      const k = annKey(a);
      if (k == null || a.deleted_at) return;
      const now = isComplete(a);
      const before = annSeen.get(k);
      if (before === false && now && !tidyCredited.has(k)) { tidyCredited.add(k); tidied += 1; }
      annSeen.set(k, now);
    });
    if (tidied && state && state.adopted) {
      rollToday();
      state.today.tidied = (state.today.tidied || 0) + tidied;
      addXp(XP.tidy * tidied);
      playEvent('purr');
    }
  }

  // ── Views: sidebar home, toolbar mini, card, adoption ────────────────────
  let mini = null, miniSprite = null;        // toolbar
  let home = null, homeSprite = null;        // sidebar
  let card = null, cardSprite = null;        // stats card (#catBuddyBubble)
  let homeWhere = null;                      // 'sidebar' | 'toolbar' | null
  let wanderX = 40;

  function injectStyle() {
    if (document.getElementById('catBuddyStyle')) return;
    const s = document.createElement('style');
    s.id = 'catBuddyStyle';
    s.textContent = `
      #catBuddy { display: none; align-items: center; margin-left: 6px; cursor: pointer; user-select: none; }
      #catBuddy canvas, #catBuddyHome canvas, #catBuddyBubble canvas, #catAdopt canvas { image-rendering: pixelated; image-rendering: crisp-edges; display: block; }
      #catBuddy canvas { width: 36px; height: 36px; margin: -6px 0; }
      #catBuddy.due canvas { filter: drop-shadow(0 0 3px #ff2d6f); }

      #catBuddyHome { display: none; flex: 0 0 auto; position: relative; border-top: 2px dashed #d6cfc0;
        background: linear-gradient(#fffdf6, #fbf3df); font-family: ui-monospace, 'Cascadia Mono', Consolas, monospace; color: #2b2233; user-select: none; }
      body.layers-docked:not(.layers-rail) #catBuddyHome.on { display: block; }
      #catBuddyHome .cbh-top { display: flex; align-items: center; gap: 8px; padding: 6px 10px 0; font-size: 11px; }
      #catBuddyHome .cbh-name { font-weight: 700; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 55%; }
      #catBuddyHome .cbh-lv { font-weight: 700; color: #6d597a; }
      #catBuddyHome .cbh-stage { position: relative; height: 84px; cursor: pointer;
        background: linear-gradient(transparent 76px, #e4d7b8 76px, #e4d7b8 78px, #efe5cc 78px); }
      #catBuddyHome .cbh-stage canvas { position: absolute; bottom: 4px; width: 72px; height: 72px;
        transition: left 1.6s steps(8, end); }
      #catBuddyHome .cbh-say { position: absolute; top: 6px; right: 8px; max-width: 52%; font-size: 10.5px; line-height: 1.35;
        background: #fff; border: 2px solid #2b2233; box-shadow: 2px 2px 0 #2b2233; padding: 4px 6px; display: none; }
      #catBuddyHome.due .cbh-say { display: block; }
      #catBuddyHome .cbh-hint { position: absolute; left: 10px; bottom: 10px; font-size: 10px; color: #8a7f6b; pointer-events: none; }

      .cb-xp { flex: 1; height: 8px; border: 2px solid #2b2233; background: #fff; position: relative; min-width: 50px; }
      .cb-xp > i { position: absolute; inset: 0 auto 0 0; background: repeating-linear-gradient(90deg, #ffbe0b 0 6px, #fb8500 6px 8px); }

      #catBuddyBubble { position: fixed; z-index: 10060; width: 290px; background: #fff8e7; color: #2b2233; border: 3px solid #2b2233;
        box-shadow: 5px 5px 0 #2b2233; padding: 10px 12px; font: 12px/1.45 ui-monospace, 'Cascadia Mono', Consolas, monospace; display: none; }
      #catBuddyBubble .cb-hero { display: flex; gap: 10px; align-items: center; }
      #catBuddyBubble .cb-hero canvas { width: 96px; height: 96px; background: #f3e9cf; border: 2px solid #2b2233; flex: 0 0 auto; }
      #catBuddyBubble .cb-name { font-weight: 800; font-size: 14px; }
      #catBuddyBubble .cb-edit { text-decoration: none; font-size: 11px; opacity: .55; }
      #catBuddyBubble .cb-edit:hover { opacity: 1; }
      #catBuddyBubble .cb-rename { display: flex; gap: 3px; }
      #catBuddyBubble .cb-rename input { width: 100%; min-width: 0; font: inherit; font-weight: 700; padding: 1px 4px; border: 2px solid #2b2233; background: #fff; }
      #catBuddyBubble .cb-rename button { font: inherit; font-size: 10.5px; padding: 0 5px; border: 2px solid #2b2233; background: #ffbe0b; cursor: pointer; }
      #catBuddyBubble .cb-sub { font-size: 11px; color: #6b5e4a; }
      #catBuddyBubble .cb-lvrow { display: flex; align-items: center; gap: 6px; margin-top: 6px; font-size: 11px; font-weight: 700; }
      #catBuddyBubble .cb-say { margin: 8px 0; padding: 6px 8px; background: #fff; border: 2px solid #2b2233; }
      #catBuddyBubble .cb-stats { display: grid; grid-template-columns: 1fr 1fr; gap: 4px 10px; font-size: 11px; }
      #catBuddyBubble .cb-stats b { float: right; }
      #catBuddyBubble h5 { margin: 8px 0 4px; font-size: 10px; letter-spacing: .12em; text-transform: uppercase; color: #6d597a; }
      #catBuddyBubble .cb-items { display: flex; flex-wrap: wrap; gap: 4px; }
      #catBuddyBubble .cb-items button { font: inherit; font-size: 10.5px; padding: 2px 6px; border: 2px solid #2b2233; background: #fff; cursor: pointer; }
      #catBuddyBubble .cb-items button.on { background: #ffbe0b; }
      #catBuddyBubble .cb-items button[disabled] { color: #8a7f6b; background: #f3ead4; cursor: default; border-style: dashed; border-color: #b3a78f; }
      #catBuddyBubble .cb-actions { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 10px; }
      #catBuddyBubble .cb-actions button { font: inherit; font-size: 11px; padding: 3px 8px; border: 2px solid #2b2233; background: #fff; cursor: pointer; box-shadow: 2px 2px 0 #2b2233; }
      #catBuddyBubble .cb-actions button:active { transform: translate(2px, 2px); box-shadow: none; }
      #catBuddyBubble .cb-actions button.primary { background: #ff2d6f; color: #fff; }
      #catBuddyBubble .cb-meta { color: #8a7f6b; font-size: 10.5px; margin-top: 8px; }

      #catAdopt { position: fixed; inset: 0; z-index: 10070; background: rgba(20, 14, 30, .62); display: flex; align-items: center; justify-content: center; }
      #catAdopt .ca-panel { background: #fff8e7; border: 4px solid #2b2233; box-shadow: 8px 8px 0 #2b2233; padding: 18px 22px; width: 340px; text-align: center;
        font: 13px/1.5 ui-monospace, 'Cascadia Mono', Consolas, monospace; color: #2b2233; }
      #catAdopt canvas { width: 192px; height: 192px; margin: 6px auto; background: radial-gradient(#fff3d1, #f3e3bb); border: 2px solid #2b2233; }
      #catAdopt .ca-title { font-weight: 800; font-size: 15px; }
      #catAdopt .ca-big { font-weight: 800; font-size: 20px; margin: 4px 0; }
      #catAdopt .ca-traits { text-align: left; display: inline-grid; grid-template-columns: auto auto; gap: 2px 12px; font-size: 12px; margin: 6px 0; }
      #catAdopt .ca-sw { display: inline-block; width: 10px; height: 10px; border: 1px solid #2b2233; vertical-align: -1px; margin-right: 2px; }
      #catAdopt button { font: inherit; font-weight: 700; padding: 6px 14px; margin: 6px 4px 0; border: 3px solid #2b2233; background: #ffbe0b; cursor: pointer; box-shadow: 3px 3px 0 #2b2233; }
      #catAdopt button.ghost { background: #fff; font-weight: 400; }
      #catAdopt button:active { transform: translate(3px, 3px); box-shadow: none; }
      #catAdopt .ca-reveal { display: none; }
      #catAdopt.revealed .ca-reveal { display: block; animation: caPop .35s steps(4, end); }
      #catAdopt.revealed .ca-intro { display: none; }
      @keyframes caPop { from { transform: scale(.6); opacity: 0 } to { transform: none; opacity: 1 } }
      @media (prefers-reduced-motion: reduce) { #catBuddyHome .cbh-stage canvas { transition: none; } #catAdopt.revealed .ca-reveal { animation: none; } }
    `;
    document.head.appendChild(s);
  }

  const activeGenome = () => previewGenome || genome;

  function ensureMini() {
    if (mini) return mini;
    const timer = document.getElementById('annotationTimer');
    if (!timer || !timer.parentElement) return null;
    mini = document.createElement('span');
    mini.id = 'catBuddy';
    mini.title = 'Cat buddy';
    mini.innerHTML = '<canvas id="catBuddyCanvas"></canvas>';
    timer.parentElement.insertBefore(mini, timer.nextSibling);
    mini.addEventListener('click', (e) => { e.stopPropagation(); onCatClick(mini); });
    miniSprite = CatSprite.create(mini.querySelector('canvas'), activeGenome(), { scale: 1 });
    miniSprite.pause();
    return mini;
  }

  function ensureHome() {
    if (home) return home;
    const panel = document.getElementById('mapLayersPanel');
    if (!panel) return null;
    home = document.createElement('div');
    home.id = 'catBuddyHome';
    home.innerHTML = `
      <div class="cbh-top"><span class="cbh-name"></span><span class="cbh-lv"></span><span class="cb-xp"><i></i></span></div>
      <div class="cbh-stage" title="Click your cat">
        <canvas id="catBuddyHomeCanvas"></canvas>
        <div class="cbh-say"></div>
        <div class="cbh-hint"></div>
      </div>`;
    panel.appendChild(home);
    home.querySelector('.cbh-stage').addEventListener('click', (e) => { e.stopPropagation(); onCatClick(home.querySelector('canvas')); });
    homeSprite = CatSprite.create(home.querySelector('canvas'), activeGenome(), { scale: 3 });
    homeSprite.pause();
    placeHomeCat();
    return home;
  }

  function placeHomeCat() {
    if (!home) return;
    const c = home.querySelector('canvas');
    c.style.left = `calc(${wanderX}% - 36px)`;
  }

  function sidebarAvailable() {
    const b = document.body;
    const panel = document.getElementById('mapLayersPanel');
    return b.classList.contains('layers-docked') && !b.classList.contains('layers-rail') &&
      panel && getComputedStyle(panel).display !== 'none';
  }

  function sprites() { return [miniSprite, homeSprite, cardSprite].filter(Boolean); }
  function visibleSprite() { return homeWhere === 'sidebar' ? homeSprite : homeWhere === 'toolbar' ? miniSprite : null; }

  function applyGenome() {
    const g = activeGenome();
    sprites().forEach(sp => { sp.setGenome(g); sp.setEquipped(state ? state.equipped : []); });
    refreshViews();
  }

  // Which looping animation fits right now.
  function baseAnim() {
    if (!state || !state.adopted) return 'box';
    if (!timerRunning() || timerPaused()) return 'sleep';
    const mins = continuousMinutes();
    if (mins < thresholdMin || Date.now() < snoozeUntil) return 'idle';
    return moodFor(mins).anim;
  }

  function playEvent(name, force) {
    sprites().forEach(sp => { if (force || !sp.busy()) sp.play(name); });
  }

  function moodText() {
    const mins = continuousMinutes();
    if (Date.now() < celebrateUntil) return `🎉 ${lastMilestone} annotations this session! Amazing work!`;
    if (!timerRunning()) return 'Zzz… start the timer and I\'ll keep you company.';
    if (timerPaused()) return 'Napping while you take a breather. 😴';
    if (mins >= thresholdMin && Date.now() >= snoozeUntil) return moodFor(mins).say(mins);
    return `Purring along… ${mins} min since your last break. I'll nudge you at ${thresholdMin} min.`;
  }

  function isDue() {
    return timerRunning() && !timerPaused() && continuousMinutes() >= thresholdMin && Date.now() >= snoozeUntil;
  }

  function refreshViews() {
    if (!ready) return;
    const g = activeGenome();
    const due = isDue();
    if (home) {
      const adopted = !!state.adopted;
      home.querySelector('.cbh-name').textContent = adopted ? catName() : '📦 A mysterious box…';
      home.querySelector('.cbh-lv').textContent = adopted ? `Lv ${state.level}` : '';
      home.querySelector('.cb-xp').style.display = adopted ? '' : 'none';
      home.querySelector('.cb-xp > i').style.width = `${xpPct()}%`;
      home.querySelector('.cbh-say').textContent = moodText();
      home.querySelector('.cbh-hint').textContent = adopted ? '' : 'click to open';
      home.classList.toggle('due', due && adopted);
    }
    if (mini) {
      mini.classList.toggle('due', due && !!state.adopted);
      mini.title = state.adopted ? `${catName()} — ${moodText()}` : 'A mysterious box… click to open';
    }
    if (card && card.style.display === 'block' && !renaming) renderCard(false);
  }

  function xpPct() {
    const lo = xpToReach(state.level), hi = xpToReach(state.level + 1);
    return Math.max(0, Math.min(100, Math.round(((state.xp - lo) / (hi - lo)) * 100)));
  }

  // ── Stats card ───────────────────────────────────────────────────────────
  function ensureCard() {
    if (card) return card;
    card = document.createElement('div');
    card.id = 'catBuddyBubble';
    document.body.appendChild(card);
    card.addEventListener('click', (e) => {
      const b = e.target.closest('[data-act]');
      if (!b) return;
      e.preventDefault(); e.stopPropagation();
      act(b.dataset.act);
    });
    document.addEventListener('click', (e) => { if (card.style.display === 'block' && !card.contains(e.target)) closeCard(); });
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && card.style.display === 'block') closeCard(); });
    return card;
  }

  function closeCard() {
    renaming = false;
    if (!card) return;
    card.style.display = 'none';
    if (cardSprite) { cardSprite.destroy(); cardSprite = null; }
  }

  function renderCard(fresh) {
    const g = activeGenome();
    const t = state.today;
    const next = xpToReach(state.level + 1);
    const wearBtn = (id, label) => {
      const on = state.equipped.includes(id);
      return `<button data-act="equip:${id}" class="${on ? 'on' : ''}" title="${on ? 'Take off' : 'Wear'}">${label}</button>`;
    };
    const seasonal = CatSprites.seasonalNow().map(id => {
      const s = CatSprites.SEASONAL[id];
      return wearBtn(id, `${s.emoji} ${s.label}`);
    }).join('');
    const items = seasonal + CatSprites.UNLOCKS.map(u => state.unlocked.includes(u.item)
      ? wearBtn(u.item, CatSprites.ACCESSORIES[u.item].label)
      : `<button disabled title="Unlocks at level ${u.level}">🔒 Lv ${u.level}</button>`).join('');
    const nameHtml = renaming
      ? `<div class="cb-rename"><input type="text" maxlength="24" value="${esc(catName())}" aria-label="Cat name" placeholder="${esc(genome.name)}">
           <button data-act="rename-save">Save</button><button data-act="rename-cancel">✕</button></div>`
      : `<div class="cb-name">${esc(catName())} <a href="#" data-act="rename" class="cb-edit" title="Rename">✏️</a></div>`;
    const html = `
      <div class="cb-hero">
        <canvas></canvas>
        <div>
          ${nameHtml}
          <div class="cb-sub">${g.breedLabel}<br>${g.description}</div>
          <div class="cb-lvrow">Lv ${state.level} <span class="cb-xp"><i style="width:${xpPct()}%"></i></span></div>
          <div class="cb-sub">${state.xp} / ${next} XP</div>
        </div>
      </div>
      <div class="cb-say">${moodText()}</div>
      <h5>Today</h5>
      <div class="cb-stats">
        <span>✏️ Annotations <b>${t.annotations}</b></span>
        <span>🐟 Breaks <b>${t.breaks}</b></span>
        <span>⏱️ Longest focus <b>${t.focusMin}m</b></span>
        <span>🤚 Pets <b>${t.pets}</b></span>
        <span>🧹 Finished later <b>${t.tidied || 0}</b></span>
      </div>
      <h5>Wardrobe</h5>
      <div class="cb-items">${items}</div>
      <div class="cb-actions">
        <button class="primary" data-act="feed">🐟 Feed me (take a break)</button>
        <button data-act="pet">🤚 Pet</button>
        <button data-act="snooze">💤 Snooze ${snoozeMinutes()} min</button>
      </div>
      <div class="cb-meta">XP: +${XP.finished} per finished annotation (species set) · +${XP.tidy} for finishing one later · +${XP.breakDue} for a break when I ask.
        Wakes after ${thresholdMin} min · <a href="#" data-act="settings">settings</a>${cafeOpen ? ' · <a href="/cafe" target="_blank" rel="noopener">☕ Visit the café</a>' : ''}</div>`;
    if (fresh || !cardSprite) {
      card.innerHTML = html;
      if (cardSprite) cardSprite.destroy();
      cardSprite = CatSprite.create(card.querySelector('canvas'), g, { scale: 4 });
      cardSprite.setEquipped(state.equipped);
      cardSprite.setBase(baseAnim());
    } else {
      // Keep the live canvas; refresh everything around it.
      const canvas = card.querySelector('canvas');
      card.innerHTML = html;
      card.querySelector('canvas').replaceWith(canvas);
    }
    const input = renaming && card.querySelector('.cb-rename input');
    if (input) {
      input.focus(); input.select();
      input.addEventListener('keydown', (e) => {
        e.stopPropagation(); // keep the map's keyboard shortcuts out of the name box
        if (e.key === 'Enter') { e.preventDefault(); act('rename-save'); }
        else if (e.key === 'Escape') { e.preventDefault(); act('rename-cancel'); }
      });
    }
  }

  function toggleCard(anchor, forceOpen) {
    ensureCard();
    if (!forceOpen && card.style.display === 'block') { closeCard(); return; }
    renderCard(card.style.display !== 'block');
    card.style.display = 'block';
    const r = (anchor || mini || home || document.body).getBoundingClientRect();
    const w = 296, h = card.offsetHeight;
    let left = Math.max(8, Math.min(window.innerWidth - w - 8, r.left - 20));
    let top = r.bottom + 8;
    if (top + h > window.innerHeight - 8) top = Math.max(8, r.top - h - 8);
    card.style.left = `${Math.round(left)}px`;
    card.style.top = `${Math.round(top)}px`;
  }

  function onCatClick(anchor) {
    if (!ready) return;
    if (!state.adopted) { openAdoption(); return; }
    toggleCard(anchor);
  }

  // ── Adoption ─────────────────────────────────────────────────────────────
  let adoptEl = null, adoptSprite = null;
  // demoGenome: preview another seed's unboxing; adopting it then saves nothing.
  function openAdoption(demoGenome) {
    if (adoptEl) return;
    closeCard();
    const g = demoGenome || genome;
    adoptEl = document.createElement('div');
    adoptEl.id = 'catAdopt';
    const sw = (c) => `<span class="ca-sw" style="background:${c}"></span>`;
    const eyes = g.palette[5] === g.palette[8] ? sw(g.palette[5]) : `${sw(g.palette[5])}${sw(g.palette[8])} odd-eyed!`;
    adoptEl.innerHTML = `
      <div class="ca-panel" role="dialog" aria-label="Adopt your cat buddy">
        <div class="ca-intro">
          <div class="ca-title">📦 Someone left a box for you…</div>
          <div>It's wobbling. Something inside is purring.</div>
        </div>
        <canvas></canvas>
        <div class="ca-intro">
          <button data-ca="open">Open the box</button>
          <button class="ghost" data-ca="later">Later</button>
        </div>
        <div class="ca-reveal">
          <div>It's a ${g.breedLabel}!</div>
          <div class="ca-big">Meet ${g.name}</div>
          <div class="ca-traits">
            <span>Coat</span><span>${sw(g.palette[2])}${sw(g.palette[3])} ${g.description}</span>
            <span>Eyes</span><span>${eyes}</span>
            <span>Likes</span><span>fish, breaks, tidy polygons</span>
          </div>
          <div style="font-size:11px;color:#6b5e4a">${g.name} levels up as you annotate and take breaks,<br>and unlocks a wardrobe along the way.</div>
          <button data-ca="adopt">Adopt ${g.name} 💕</button>
        </div>
      </div>`;
    document.body.appendChild(adoptEl);
    adoptSprite = CatSprite.create(adoptEl.querySelector('canvas'), g, { scale: 8 });
    adoptSprite.setBase('box');
    adoptEl.addEventListener('click', (e) => {
      const b = e.target.closest('[data-ca]');
      if (e.target === adoptEl) { closeAdoption(); return; }
      if (!b) return;
      if (b.dataset.ca === 'later') closeAdoption();
      else if (b.dataset.ca === 'open') {
        b.parentElement.style.visibility = 'hidden';
        adoptSprite.play('unbox', () => {
          adoptSprite.setBase('idle');
          adoptSprite.play('party');
          adoptEl.classList.add('revealed');
        });
      } else if (b.dataset.ca === 'adopt') { if (demoGenome) closeAdoption(); else adopt(); }
    });
  }
  function closeAdoption() {
    if (adoptSprite) { adoptSprite.destroy(); adoptSprite = null; }
    if (adoptEl) { adoptEl.remove(); adoptEl = null; }
  }
  function adopt() {
    state.adopted = todayKey();
    markDirty();
    flush(false);
    closeAdoption();
    status(`🐱 ${catName()} moved in! Click them any time for stats and the wardrobe.`);
    tick();
    playEvent('party', true);
  }

  // ── Actions ──────────────────────────────────────────────────────────────
  function recordBreak() {
    const mins = continuousMinutes();
    if (state && state.adopted && mins >= 5) {
      rollToday();
      state.today.breaks += 1;
      addXp(mins >= thresholdMin ? XP.breakDue : XP.breakEarly);
    }
    breakMarkSeconds = activeSeconds();
  }

  function act(what) {
    if (what === 'feed') {
      recordBreak();
      pauseCredited = true;
      if (typeof pauseTimer === 'function') pauseTimer();
      closeCard();
      playEvent('eat', true);
      status('🐟 Nom nom — timer paused. Stretch, blink, grab water. Click the timer to resume.');
    } else if (what === 'pet') {
      rollToday();
      state.pets += 1;
      state.today.pets += 1;
      write(KEY_PETS, state.pets);
      if (state.today.pets <= PET_XP_PER_DAY) addXp(XP.pet); else markDirty();
      playEvent('purr', true);
    } else if (what === 'snooze') {
      snoozeUntil = Date.now() + snoozeMinutes() * 60 * 1000;
      closeCard();
      playEvent('stretch', true);
    } else if (what === 'settings') {
      status('Cat buddy settings are in View → 🐱 Cat buddy.');
      closeCard();
      return;
    } else if (what === 'rename') {
      renaming = true;
      renderCard(false);
      return;
    } else if (what === 'rename-cancel') {
      renaming = false;
      renderCard(false);
      return;
    } else if (what === 'rename-save') {
      const input = card && card.querySelector('.cb-rename input');
      const name = cleanName(input ? input.value : '');
      renaming = false;
      // Blank (or the generated name) = back to the generated name.
      state.name = name && name !== genome.name ? name : null;
      markDirty();
      flush(false);
      renderCard(false);
      status(`🐱 Your cat is now called ${catName()}.`);
      return;
    } else if (what.startsWith('equip:')) {
      const id = what.slice(6);
      const a = CatSprites.ACCESSORIES[id];
      if (!a || !wearable(state, id)) return;
      if (state.equipped.includes(id)) state.equipped = state.equipped.filter(x => x !== id);
      else state.equipped = state.equipped.filter(x => CatSprites.ACCESSORIES[x].slot !== a.slot).concat(id);
      sprites().forEach(sp => sp.setEquipped(state.equipped));
      markDirty();
      return;
    }
    tick();
  }

  // Each saved annotation: pounce; XP only if it's finished (species set).
  // Streaks still get a party, but no XP, so speed alone isn't rewarded.
  window.addEventListener('cat:annotation-saved', () => {
    if (!ready || !enabled || adminOff || !state.adopted) return;
    rollToday();
    state.today.annotations += 1;
    const list = annotationList();
    const last = list[list.length - 1];
    const finished = isComplete(last);
    if (last && annKey(last) != null) annSeen.set(annKey(last), finished);
    if (finished) addXp(XP.finished); else markDirty();
    const now = Date.now();
    saveTimes = saveTimes.filter(t => now - t < STREAK_WINDOW_MS);
    saveTimes.push(now);
    if (saveTimes.length >= STREAK_SAVES && now - lastStreakAt > STREAK_WINDOW_MS) {
      lastStreakAt = now;
      playEvent('party', true);
    } else {
      playEvent('pounce');
    }
  });

  // ── Main loop (every 5 s) ────────────────────────────────────────────────
  function tick() {
    if (!ready) return;
    injectStyle();
    ensureMini();
    ensureHome();
    rollToday();
    if (state.adopted) scanAnnotations();
    const running = timerRunning();

    // A pause long enough to count as a break resets the clock (once per pause).
    if (running && timerState.isPaused) {
      if (!pauseSeenAt) pauseSeenAt = Date.now();
      if (!pauseCredited && Date.now() - pauseSeenAt >= BREAK_MINUTES * 60 * 1000) {
        pauseCredited = true;
        recordBreak();
      }
    } else {
      pauseSeenAt = null;
      pauseCredited = false;
    }

    // Milestones: every MILESTONE annotations saved this session.
    const count = (typeof timerState !== 'undefined' && timerState) ? (timerState.annotationCount || 0) : 0;
    const milestone = Math.floor(count / MILESTONE) * MILESTONE;
    if (milestone > 0 && milestone > lastMilestone) {
      lastMilestone = milestone;
      celebrateUntil = Date.now() + 8000;
      playEvent('party', true);
    }

    const mins = continuousMinutes();
    if (state.adopted && running && !timerPaused() && mins > state.today.focusMin) { state.today.focusMin = mins; markDirty(); }

    // Where should the cat be?
    const show = enabled && projectLoaded();
    const where = !show ? null : (home && sidebarAvailable()) ? 'sidebar' : 'toolbar';
    if (where !== homeWhere) {
      homeWhere = where;
      if (home) home.classList.toggle('on', where === 'sidebar');
      if (mini) mini.style.display = where === 'toolbar' ? 'inline-flex' : 'none';
      [homeSprite, miniSprite].forEach(sp => sp && sp.pause());
      const sp = visibleSprite();
      if (sp) sp.resume();
    }
    if (!where) { refreshViews(); return; }

    if (!state.adopted && !boxToastShown) {
      boxToastShown = true;
      status(where === 'sidebar' ? '📦 A mysterious box appeared at the bottom of the layers panel… click it!' : '📦 A mysterious box appeared next to the timer… click it!');
    }

    const base = baseAnim();
    sprites().forEach(sp => sp.setBase(base));

    // Little bits of life when nothing else is going on.
    const sp = visibleSprite();
    if (sp && !sp.busy() && state.adopted) {
      const r = Math.random();
      if (base === 'idle') {
        if (where === 'sidebar' && r < 0.12) {
          wanderX = 12 + Math.round(Math.random() * 60);
          placeHomeCat();
          sp.play('hop', () => sp.play('hop'));
        } else if (r < 0.2) sp.play('look');
        else if (r < 0.24) sp.play('stretch');
      }
      // Attention hop when a break is due, about every 2 minutes.
      if (isDue() && Date.now() - lastNagAt > 120000) { lastNagAt = Date.now(); sp.play('hop'); }
    }
    refreshViews();
  }

  // ── View-menu hooks ──────────────────────────────────────────────────────
  // Hide the View-menu cat controls when an admin turned the cat off, and show
  // the café link when the café is open.
  function syncMenu() {
    document.querySelectorAll('.cat-buddy-menu').forEach(el => { el.style.display = adminOff ? 'none' : ''; });
    if (adminOff) document.querySelectorAll('.cat-buddy-menu-extra').forEach(el => { el.style.display = 'none'; });
    document.querySelectorAll('.cat-cafe-menu').forEach(el => { el.style.display = cafeOpen ? '' : 'none'; });
    if (!adminOff) syncMinutesControls();
  }

  window.catBuddyToggle = function () {
    enabled = !enabled;
    write(KEY_OFF, enabled ? '0' : '1');
    status(enabled ? '🐱 Cat buddy is on' : '🐱 Cat buddy is off');
    if (!enabled) closeCard();
    tick();
    return enabled;
  };
  // Keep the View-menu controls in step with the saved value: a preset
  // shows in the dropdown, anything else shows as "Custom…" + the number.
  function syncMinutesControls() {
    const sel = document.getElementById('catBuddyMinutes');
    const row = document.getElementById('catBuddyCustomRow');
    const input = document.getElementById('catBuddyCustomMinutes');
    if (!sel) return;
    const preset = Array.from(sel.options).some(o => o.value === String(thresholdMin));
    sel.value = preset ? String(thresholdMin) : 'custom';
    if (row) row.style.display = preset ? 'none' : '';
    if (input) input.value = String(thresholdMin);
  }

  window.catBuddySetMinutes = function (m) {
    if (m === 'custom') {
      // Show the number box; keep the current value until one is typed.
      const row = document.getElementById('catBuddyCustomRow');
      const input = document.getElementById('catBuddyCustomMinutes');
      if (row) row.style.display = '';
      if (input) { input.value = String(thresholdMin); input.focus(); }
      return;
    }
    // More frequent breaks are allowed (down to 1 min) for anyone who wants them.
    thresholdMin = Math.max(1, Math.min(480, parseInt(m, 10) || 30));
    write(KEY_MIN, thresholdMin);
    syncMinutesControls();
    status(`🐱 Cat buddy will remind you after ${thresholdMin} min without a break`);
    tick();
  };
  window.catBuddyOpenCard = function () {
    if (!ready) return;
    const anchor = homeWhere === 'sidebar' ? home.querySelector('canvas') : mini;
    onCatClick(anchor);
  };
  window.catBuddyState = function () {
    return {
      enabled, thresholdMin, continuousMinutes: continuousMinutes(), home: homeWhere, serverMode,
      name: catName(), adminOff, cafeOpen, breed: genome && genome.breedLabel,
      level: state && state.level, xp: state && state.xp, adopted: state && state.adopted,
      today: state && Object.assign({}, state.today)
    };
  };
  // For demos/testing: pretend the break was N minutes ago.
  window.catBuddyDemo = function (minutesAgo) {
    breakMarkSeconds = activeSeconds() - Math.max(0, minutesAgo) * 60;
    snoozeUntil = 0;
    tick();
    window.catBuddyOpenCard();
  };
  // For demos: preview the cat another seed (username) would get. Nothing is saved.
  window.catBuddyDemoSeed = function (s) {
    previewGenome = s == null ? null : CatSprites.genomeFromSeed(s);
    applyGenome();
    const g = activeGenome();
    return g && { name: g.name, breed: g.breedLabel, coat: g.description, pattern: g.pattern };
  };
  // For demos: play an animation, or try on accessories without saving.
  window.catBuddyDemoAnim = function (name) { playEvent(name, true); };
  window.catBuddyDemoWear = function (list) { sprites().forEach(sp => sp.setEquipped(list || (state ? state.equipped : []))); };
  window.catBuddyDemoAdopt = function (s) { openAdoption(s == null ? null : CatSprites.genomeFromSeed(s)); };

  document.addEventListener('DOMContentLoaded', () => {
    syncMinutesControls();
    const lbl = document.getElementById('catBuddyToggleLabel');
    if (lbl) lbl.textContent = enabled ? 'on' : 'off';
    setInterval(tick, 5000);
    setInterval(() => flush(false), SAVE_EVERY_MS);
    window.addEventListener('pagehide', () => flush(true));
    // React promptly when the sidebar is docked, undocked or railed.
    new MutationObserver(() => { if (ready) tick(); }).observe(document.body, { attributes: true, attributeFilter: ['class'] });
    init();
  });
})();
