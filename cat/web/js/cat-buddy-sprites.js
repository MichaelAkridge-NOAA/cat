// 🐱 Cat buddy sprites — hand-made pixel art + the per-user "genome".
//
// Every sprite is a list of strings; each character is a palette slot, so one
// set of frames can be recoloured for every cat:
//   .  transparent        1  outline           2  coat (patterns paint over it)
//   3  pattern colour     4  belly / muzzle     5  left eye   8  right eye
//   6  pink (nose, ears)  7  eye shine          9  second pattern colour
// Accessories and particles carry their own colours (see `colors`).
//
// A cat is drawn by composing parts on a 24×24 grid: tail, body, head, eyes,
// then accessories. The genome (from a seed, usually the username) picks the
// coat, pattern, breed, eyes and name, so everyone gets their own cat and it
// looks the same on any machine.
(function () {
  'use strict';

  const SIZE = 24;

  // ── Parts ────────────────────────────────────────────────────────────────
  // Head: 14 wide. Ear rows (0-2) differ by breed.
  const HEAD_BASE = [
    null, null, null,            // ears go here
    '12222222222221',
    '12222222222221',
    '12222222222221',
    '12222222222221',
    '12222266222221',
    '.122241142221.',
    '..1144444411..',
    '....111111....'
  ];
  const EARS = {
    pointy: ['..1........1..', '.161......161.', '.166111111661.'],
    tufted: ['.11........11.', '.161......161.', '.166111111661.'],
    fold:   ['..............', '.111......111.', '.122111111221.'],
    big:    ['1............1', '161........161', '16611111111661']
  };
  // Long-haired cats get cheek fluff, drawn just behind the head (16 wide).
  const CHEEK_FLUFF = [
    '................', '................', '................', '................',
    '................', '................',
    '1..............1',
    '21............12',
    '.1............1.'
  ];

  // Eyes overlay the head (14 wide, rows 4-6). '5' = left eye, '8' = right eye.
  const EYES = {
    open:   [null, null, null, null, '..............', '...57....87...', '...51....81...'],
    look_l: [null, null, null, null, '..............', '..57....87....', '..51....81....'],
    look_r: [null, null, null, null, '..............', '....57....87..', '....51....81..'],
    blink:  [null, null, null, null, '..............', '..............', '...11....11...'],
    sleepy: [null, null, null, null, '..............', '...11....11...', '...55....88...'],
    happy:  [null, null, null, null, '..............', '....1.....1...', '...1.1...1.1..'],
    angry:  [null, null, null, null, '..11......11..', '....1....1....', '...55....88...'],
    wide:   [null, null, null, null, '...55....88...', '...57....87...', '...51....81...']
  };

  // Body: 16 wide, sitting, facing out.
  const BODY = [
    '...1222222221...',
    '..122244442221..',
    '..122444444221..',
    '.12224444442221.',
    '.12224444442221.',
    '.12224444442221.',
    '1222224444222221',
    '1222222442222221',
    '1222144114412221',
    '.11111111111111.'
  ];

  // Tails: 6 wide, to the right of the body.
  const TAILS = {
    up:    ['...11.', '..1221', '..1221', '..1221', '.12221', '12221.', '1221..', '121...'],
    swish: ['....11', '...121', '..1221', '..1221', '.12221', '12221.', '1221..', '121...'],
    puff:  ['..111.', '.12221', '122221', '122221', '122221', '12221.', '1221..', '121...'],
    bob:   ['......', '......', '......', '......', '..111.', '.12221', '12221.', '1221..'],
    bobpuff: ['......', '......', '......', '.1111.', '122221', '122221', '12221.', '1221..']
  };

  // Curled-up sleeping cat, 20 wide (its own complete pose).
  const SLEEP = [
    '..1...1.............',
    '.161.161..11111111..',
    '.1661661112222222211',
    '12222222212222222221',
    '12112211222222222221',
    '12226622222222222221',
    '14442222222222222221',
    '14444122222222222221',
    '.1111122222222222221',
    '......1111111111111.'
  ];

  // Layout on the 24×24 grid.
  const LAYOUT = {
    tail: { x: 16, y: 9 },
    body: { x: 4, y: 13 },
    head: { x: 5, y: 4 },
    sleep: { x: 2, y: 13 },
    // Where a 14-wide head's top-left would be for the sleeping pose, so
    // hats line up with the sleeping head.
    sleepHead: { x: -1, y: 11 }
  };

  // ── Accessories (unlockables) ────────────────────────────────────────────
  // slot: only one item per slot is worn. at: head-relative or absolute.
  const ACCESSORIES = {
    bow:        { label: 'Bow',        slot: 'hat',   rel: 'head', x: 9, y: 0,
                  rows: ['a...a', 'aabaa', 'a...a'], colors: { a: '#ef476f', b: '#b5179e' } },
    bandana:    { label: 'Bandana',    slot: 'neck',  rel: 'head', x: 2, y: 10, sit: true,
                  rows: ['rrrrrrrrrr', '.rrwrrwrr.', '..rrrrrr..', '....rr....'], colors: { r: '#e63946', w: '#fff1e6' } },
    fish:       { label: 'Fish toy',   slot: 'toy',   rel: 'abs',  x: 0, y: 20,
                  rows: ['.bbb..b', 'bkbbbbb', '.bbb..b'], colors: { b: '#4cc9f0', k: '#14213d' } },
    bed:        { label: 'Cushion',    slot: 'bed',   rel: 'abs',  x: 1, y: 20, under: true,
                  rows: ['..cccccccccccccccccc..', '.cddddddddddddddddddc.', 'cddddddddddddddddddddc', '.cccccccccccccccccccc.'],
                  colors: { c: '#6d597a', d: '#b56576' } },
    sunglasses: { label: 'Shades',     slot: 'face',  rel: 'head', x: 0, y: 5, sit: true,
                  rows: ['..kkkkkkkkkk..', '...kk....kk...'], colors: { k: '#111111' } },
    wizard:     { label: 'Wizard hat', slot: 'hat',   rel: 'head', x: 3, y: -3,
                  rows: ['....p...', '...ppp..', '...pyp..', '..ppppp.', '..ppppp.', 'pppppppp'], colors: { p: '#5a189a', y: '#ffd60a' } },
    crown:      { label: 'Crown',      slot: 'hat',   rel: 'head', x: 4, y: -1,
                  rows: ['y.yy.y', 'yyyyyy', 'yryyry'], colors: { y: '#ffc300', r: '#d00000' } }
  };
  // Seasonal hats: anyone can wear these during their dates (MM-DD, inclusive;
  // a range may wrap past New Year).
  const SEASONAL = {
    witch:    { label: 'Witch hat',      emoji: '🎃', from: '10-24', to: '10-31', slot: 'hat', rel: 'head', x: 3, y: -2,
                rows: ['....k...', '...kkk..', '...kkk..', '..ooooo.', 'kkkkkkkk'], colors: { k: '#2d1b3d', o: '#f77f00' } },
    santa:    { label: 'Santa hat',      emoji: '🎄', from: '12-01', to: '12-30', slot: 'hat', rel: 'head', x: 2, y: -2,
                rows: ['.......ww.', '....rrrww.', '...rrrrr..', '..rrrrrr..', 'wwwwwwwwww'], colors: { r: '#d62828', w: '#ffffff' } },
    partyhat: { label: 'Party hat',      emoji: '🎉', from: '12-31', to: '01-02', slot: 'hat', rel: 'head', x: 4, y: -3,
                rows: ['...y...', '..pbp..', '..bpb..', '.pbpbp.', 'pbpbpbp'], colors: { p: '#ff4d9d', b: '#4cc9f0', y: '#ffd60a' } },
    hearts:   { label: 'Heart headband', emoji: '💘', from: '02-07', to: '02-14', slot: 'hat', rel: 'head', x: 0, y: -1,
                rows: ['.hh.hh..hh.hh.', '.hhhhh..hhhhh.', '..hhh....hhh..'], colors: { h: '#ff4d6d' } },
    shamrock: { label: 'Shamrock hat',   emoji: '☘️', from: '03-14', to: '03-17', slot: 'hat', rel: 'head', x: 3, y: -3,
                rows: ['..gggg..', '..gggg..', '..gyyg..', 'gggggggg'], colors: { g: '#2a9d4b', y: '#ffd60a' } }
  };
  Object.assign(ACCESSORIES, SEASONAL);
  function mmdd(d) { return `${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; }
  // Seasonal items wearable on this date.
  function seasonalNow(date) {
    const t = mmdd(date || new Date());
    return Object.keys(SEASONAL).filter(id => {
      const s = SEASONAL[id];
      return s.from <= s.to ? (t >= s.from && t <= s.to) : (t >= s.from || t <= s.to);
    });
  }

  // Level → item unlocked on reaching it.
  const UNLOCKS = [
    { level: 2, item: 'bow' },
    { level: 3, item: 'bandana' },
    { level: 4, item: 'fish' },
    { level: 5, item: 'bed' },
    { level: 6, item: 'sunglasses' },
    { level: 8, item: 'wizard' },
    { level: 10, item: 'crown' }
  ];

  // Small particle glyphs drawn above the cat.
  const GLYPHS = {
    z:       { rows: ['kkk', '.k.', 'kkk'], colors: { k: '#64748b' } },
    heart:   { rows: ['.h.h.', 'hhhhh', '.hhh.', '..h..'], colors: { h: '#ff4d6d' } },
    sparkle: { rows: ['.s.', 'sss', '.s.'], colors: { s: '#ffd60a' } },
    anger:   { rows: ['r.r', '.r.', 'r.r'], colors: { r: '#e63946' } },
    bowl:    { rows: ['1........1', '1ffffffff1', '.11111111.'], colors: { 1: '#3d405b', f: '#f4a261' } },
    bang:    { rows: ['r', 'r', '.', 'r'], colors: { r: '#e63946' } },
    // Adoption box: lid (18 wide) + box (16 wide), drawn at x=3/4.
    boxLid:  { rows: ['111111111111111111', '1LLLLLLLttLLLLLLL1', '111111111111111111'],
               colors: { 1: '#5c3d2e', L: '#d39b5f', t: '#efe3c2' } },
    boxBody: { rows: ['1BBBBBBttBBBBBB1', '1BBBBBBttBBBBBB1', '1BBoBBBttBBBoBB1', '1BBBBBBttBBBBBB1',
                      '1BBBBBBttBBBBBB1', '1BBBBBBttBBBBBB1', '1BBBBBBttBBBBBB1', '1111111111111111'],
               colors: { 1: '#5c3d2e', B: '#b9824b', t: '#efe3c2', o: '#3b2a20' } },
    peek:    { rows: ['.1......1.', '161....161', '1661111661'], colors: { 1: '#2b2233', 6: '#f29bb0' } },
    q:       { rows: ['.qq.', 'q..q', '..q.', '.q..', '....', '.q..'], colors: { q: '#ffd60a' } }
  };

  // ── Genome ───────────────────────────────────────────────────────────────
  // FNV-1a string hash → mulberry32 PRNG: deterministic per seed.
  function hashString(str) {
    let h = 0x811c9dc5;
    for (let i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 0x01000193);
    }
    return h >>> 0;
  }
  function mulberry32(a) {
    return function () {
      a |= 0; a = (a + 0x6D2B79F5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  const pick = (rnd, list) => list[Math.floor(rnd() * list.length)];
  function weighted(rnd, entries) {
    const total = entries.reduce((s, e) => s + e.w, 0);
    let r = rnd() * total;
    for (const e of entries) { if ((r -= e.w) < 0) return e; }
    return entries[entries.length - 1];
  }

  const DARK = '#2b2233';
  const COATS = [
    { name: 'Ginger',     w: 10, base: '#e8913a', p1: '#b8621b', belly: '#f8e1c0' },
    { name: 'Grey',       w: 10, base: '#8d939b', p1: '#5d636b', belly: '#e5e7ea' },
    { name: 'Black',      w: 8,  base: '#34303a', p1: '#1c1920', belly: '#4f4858', outline: '#0e0b12' },
    { name: 'White',      w: 6,  base: '#f4f1ea', p1: '#d9d3c7', belly: '#ffffff', outline: '#4b4453' },
    { name: 'Cream',      w: 7,  base: '#f1d7a7', p1: '#d9b17a', belly: '#fff4df' },
    { name: 'Brown',      w: 8,  base: '#8a5c38', p1: '#5a3a22', belly: '#e2c39c' },
    { name: 'Blue',       w: 6,  base: '#7c8ca3', p1: '#5b6a80', belly: '#c9d2de' },
    { name: 'Chocolate',  w: 5,  base: '#6b4434', p1: '#4a2d22', belly: '#c89f84' },
    // Rare "arcade" coats.
    { name: 'Bubblegum',  w: 2,  base: '#f5a3c7', p1: '#d46a9a', belly: '#ffe4f0' },
    { name: 'Mint',       w: 2,  base: '#8fd9b6', p1: '#4fae86', belly: '#e6fff4' },
    { name: 'Lavender',   w: 2,  base: '#b9a3e8', p1: '#8a6fcf', belly: '#efe8ff' },
    { name: 'Sky',        w: 2,  base: '#8cc8f0', p1: '#4f9bd1', belly: '#e8f6ff' },
    { name: 'Gold',       w: 1,  base: '#f2c94c', p1: '#c99a1e', belly: '#fff3c4' },
    { name: 'Coral',      w: 2,  base: '#ff7f6e', p1: '#e0503f', belly: '#ffe1da' }
  ];
  const EYE_COLORS = ['#4caf50', '#f0a020', '#3fa7f5', '#c56a2b', '#d9c93a', '#2ec4b6', '#9b5de5'];
  const PATTERNS = [
    { id: 'solid', w: 4, label: 'Solid' },
    { id: 'tabby', w: 6, label: 'Tabby' },
    { id: 'tuxedo', w: 3, label: 'Tuxedo' },
    { id: 'socks', w: 3, label: 'Socks' },
    { id: 'calico', w: 2, label: 'Calico' },
    { id: 'spotted', w: 2, label: 'Spotted' }
  ];
  const BREEDS = [
    { id: 'shorthair', w: 10, label: 'Domestic Shorthair', ears: 'pointy', tail: 'long' },
    { id: 'mainecoon', w: 4,  label: 'Maine Coon',         ears: 'tufted', tail: 'long', fluff: true },
    { id: 'persian',   w: 3,  label: 'Persian',            ears: 'fold',   tail: 'long', fluff: true },
    { id: 'fold',      w: 3,  label: 'Scottish Fold',      ears: 'fold',   tail: 'long' },
    { id: 'sphynx',    w: 2,  label: 'Sphynx',             ears: 'big',    tail: 'long', coat: { name: 'Peach', base: '#e8c1b0', p1: '#d49e8a', belly: '#f6dfd4' }, pattern: 'solid' },
    { id: 'bobtail',   w: 3,  label: 'Japanese Bobtail',   ears: 'pointy', tail: 'bob' },
    { id: 'siamese',   w: 3,  label: 'Siamese',            ears: 'big',    tail: 'long', coat: { name: 'Seal point', base: '#f3e6cf', p1: '#4a3428', belly: '#fbf5ea' }, pattern: 'point', eyes: '#3fa7f5' }
  ];
  const NAMES = ['Mochi', 'Biscuit', 'Pixel', 'Nori', 'Tofu', 'Pepper', 'Miso', 'Waffles', 'Noodle', 'Pumpkin',
    'Luna', 'Ziggy', 'Bean', 'Sprocket', 'Clementine', 'Dumpling', 'Pickles', 'Cosmo', 'Juniper', 'Marble',
    'Sushi', 'Toast', 'Basil', 'Olive', 'Pudding', 'Sardine', 'Kelp', 'Barnacle', 'Pearl', 'Reef',
    'Nemo', 'Coral', 'Shrimp', 'Chowder', 'Muffin', 'Gizmo', 'Bitsy', 'Turbo', 'Fig', 'Truffle'];
  const SYLLABLES = ['mo', 'chi', 'pip', 'bis', 'nu', 'mi', 'tof', 'lu', 'na', 'zu', 'ki', 'bo', 'pud', 'wa', 'ree', 'fen', 'tia', 'bix'];
  const TITLES = ['Sir', 'Lady', 'Captain', 'Professor', 'Little', 'Duchess', 'Agent', 'Admiral', 'Doctor'];
  const EPITHETS = ['the Bold', 'the Sleepy', 'of the Reef', 'the Curious', 'the Magnificent', 'the Snack-Seeker'];

  function makeName(rnd) {
    let name;
    if (rnd() < 0.6) name = pick(rnd, NAMES);
    else {
      name = pick(rnd, SYLLABLES) + pick(rnd, SYLLABLES);
      name = name[0].toUpperCase() + name.slice(1);
    }
    const r = rnd();
    if (r < 0.25) name = `${pick(rnd, TITLES)} ${name}`;
    else if (r < 0.35) name = `${name} ${pick(rnd, EPITHETS)}`;
    return name;
  }

  function genomeFromSeed(seed) {
    const rnd = mulberry32(hashString(String(seed || 'cat')));
    const breed = weighted(rnd, BREEDS);
    let coat = breed.coat || weighted(rnd, COATS);
    let pattern = breed.pattern || weighted(rnd, PATTERNS).id;
    let p2 = null;
    if (pattern === 'calico') {
      // Calico: white base with ginger + dark patches, whatever the roll.
      coat = { name: 'Calico', base: '#f6f1e7', p1: '#e8913a', belly: '#ffffff', outline: '#4b4453' };
      p2 = '#3a3440';
    }
    const eyeL = breed.eyes || pick(rnd, EYE_COLORS);
    const odd = !breed.eyes && rnd() < 0.08; // odd-eyed, rare
    const eyeR = odd ? pick(rnd, EYE_COLORS.filter(c => c !== eyeL)) : eyeL;
    const name = makeName(rnd);
    const noiseSeed = Math.floor(rnd() * 1e9);
    const patternLabel = (PATTERNS.find(p => p.id === pattern) || { label: 'Point' }).label;
    const desc = breed.coat ? breed.coat.name : (pattern === 'calico' ? 'Calico' : `${coat.name} ${patternLabel.toLowerCase()}`);
    return {
      seed: String(seed),
      name,
      breed: breed.id,
      breedLabel: breed.label,
      description: desc,
      ears: breed.ears,
      tail: breed.tail,
      fluff: !!breed.fluff,
      pattern,
      noiseSeed,
      palette: {
        1: coat.outline || DARK,
        2: coat.base,
        3: coat.p1,
        4: pattern === 'tuxedo' || pattern === 'socks' ? '#fbfbf8' : coat.belly,
        5: eyeL,
        8: eyeR,
        6: '#f29bb0',
        7: '#ffffff',
        9: p2 || coat.p1
      }
    };
  }

  // ── Patterns ─────────────────────────────────────────────────────────────
  // Return a palette slot to paint instead of the coat ('2'), or null.
  function noise(x, y, s) {
    let h = Math.imul(x * 374761393 + y * 668265263 + s, 1274126177);
    h ^= h >>> 13;
    return ((Math.imul(h, 1274126177) >>> 0) % 1000) / 1000;
  }
  function patternAt(g, part, x, y, gx, gy) {
    switch (g.pattern) {
      case 'tabby':
        if (part === 'head') return (y === 3 && (x === 4 || x === 6 || x === 7 || x === 9)) || (y === 4 && (x === 5 || x === 8)) || ((y === 6 || y === 7) && (x === 1 || x === 12)) ? '3' : null;
        if (part === 'body') return (y % 2 === 1 && (x <= 3 || x >= 12)) ? '3' : null;
        if (part === 'tail' || part === 'sleep') return (part === 'tail' ? y % 2 === 0 : (x > 9 && x % 3 === 0)) ? '3' : null;
        return null;
      case 'tuxedo':
        if (part === 'head') return (y >= 7 && x >= 4 && x <= 9) ? '4' : null;
        if (part === 'body') return (x >= 6 && x <= 9) || y >= 8 ? '4' : null;
        return null;
      case 'socks':
        if (part === 'body') return y >= 8 ? '4' : null;
        if (part === 'tail') return y <= 1 ? '4' : null;
        return null;
      case 'calico': {
        const n = noise(gx >> 2, gy >> 2, g.noiseSeed);
        return n < 0.28 ? '3' : n < 0.5 ? '9' : null;
      }
      case 'spotted':
        if (part === 'head' && y < 7) return null;
        return noise(gx, gy, g.noiseSeed) < 0.12 ? '3' : null;
      case 'point':
        if (part === 'head') return (y <= 3) || (y >= 6 && x >= 4 && x <= 9) ? '3' : null;
        if (part === 'tail') return '3';
        if (part === 'body') return y >= 8 ? '3' : null;
        if (part === 'sleep') return (x <= 8 && (y <= 2 || y >= 5)) || x >= 16 ? '3' : null;
        return null;
      default:
        return null;
    }
  }

  // ── Composition ──────────────────────────────────────────────────────────
  // A frame describes a pose; `compose` turns it into a list of draw layers
  // the engine paints in order. Frame fields:
  //   pose: 'sit' | 'sleep'   dx, dy: whole-cat offset   headDy: head bob
  //   eyes: key of EYES       tail: key of TAILS ('auto' = breed tail)
  //   fx: [{ g: glyph, x, y }] particles in grid coords
  function headRows(g) {
    const ears = EARS[g.ears] || EARS.pointy;
    return HEAD_BASE.map((r, i) => (i < 3 ? ears[i] : r));
  }
  function tailRows(g, tail) {
    if (g.tail === 'bob') return TAILS[tail === 'puff' ? 'bobpuff' : 'bob'];
    return TAILS[tail] || TAILS.up;
  }

  // The adoption box. frame.box = { lid: lid y-offset or null (gone),
  // peekY: ears peeking at this row, cat: cat inside (drawn behind the front) }.
  function boxLayers(frame, g) {
    const B = frame.box;
    const bx = B.cat ? 0 : (frame.dx || 0);
    const L = [];
    if (B.peekY != null) L.push({ part: 'head', rows: headRows(g).slice(0, 3), x: 5, y: B.peekY });
    if (B.cat) L.push(...compose(g, Object.assign({}, frame, { box: null, fx: [] }), []));
    L.push({ rows: GLYPHS.boxBody.rows, colors: GLYPHS.boxBody.colors, x: 4 + bx, y: 15 });
    if (B.lid != null) L.push({ rows: GLYPHS.boxLid.rows, colors: GLYPHS.boxLid.colors, x: 3 + bx, y: 12 + B.lid });
    (frame.fx || []).forEach(p => { const gl = GLYPHS[p.g]; if (gl) L.push({ rows: gl.rows, colors: gl.colors, x: p.x, y: p.y }); });
    return L;
  }

  function compose(g, frame, equipped) {
    if (frame.box) return boxLayers(frame, g);
    const layers = [];
    const dx = frame.dx || 0, dy = frame.dy || 0;
    if (frame.boxBehind) layers.push({ rows: GLYPHS.boxBody.rows, colors: GLYPHS.boxBody.colors, x: 4, y: 15 });
    const items = (equipped || []).map(id => ACCESSORIES[id]).filter(Boolean);
    let headAt;
    items.filter(a => a.under).forEach(a => layers.push({ rows: a.rows, colors: a.colors, x: a.x, y: a.y }));
    if (frame.pose === 'sleep') {
      layers.push({ part: 'sleep', rows: SLEEP, x: LAYOUT.sleep.x + dx, y: LAYOUT.sleep.y + dy });
      headAt = { x: LAYOUT.sleepHead.x + dx, y: LAYOUT.sleepHead.y + dy };
    } else {
      const hdy = frame.headDy || 0;
      layers.push({ part: 'tail', rows: tailRows(g, frame.tail || 'up'), x: LAYOUT.tail.x + dx, y: LAYOUT.tail.y + dy });
      layers.push({ part: 'body', rows: BODY, x: LAYOUT.body.x + dx, y: LAYOUT.body.y + dy });
      headAt = { x: LAYOUT.head.x + dx, y: LAYOUT.head.y + dy + hdy };
      if (g.fluff) layers.push({ part: 'head', rows: CHEEK_FLUFF, x: headAt.x - 1, y: headAt.y });
      layers.push({ part: 'head', rows: headRows(g), x: headAt.x, y: headAt.y });
      layers.push({ part: 'eyes', rows: EYES[frame.eyes || 'open'] || EYES.open, x: headAt.x, y: headAt.y });
    }
    items.filter(a => !a.under).forEach(a => {
      if (a.sit && frame.pose === 'sleep') return; // shades/bandana only fit the sitting pose
      const base = a.rel === 'head' ? headAt : { x: dx, y: dy };
      const y = a.rel === 'abs' ? a.y : base.y + a.y;
      layers.push({ rows: a.rows, colors: a.colors, x: base.x + a.x, y });
    });
    (frame.fx || []).forEach(p => {
      const gl = GLYPHS[p.g];
      if (gl) layers.push({ rows: gl.rows, colors: gl.colors, x: p.x + (p.abs ? 0 : dx), y: p.y + (p.abs ? 0 : dy) });
    });
    return layers;
  }

  // Width check for the art (used by tests in the browser console).
  function validate() {
    const bad = [];
    const check = (name, rows) => {
      const w = (rows.find(r => r) || '').length;
      rows.forEach((r, i) => { if (r && r.length !== w) bad.push(`${name}[${i}] is ${r.length}, expected ${w}`); });
    };
    check('head', headRows({ ears: 'pointy' }));
    Object.keys(EARS).forEach(k => check(`ears.${k}`, EARS[k]));
    Object.keys(EYES).forEach(k => check(`eyes.${k}`, EYES[k]));
    Object.keys(TAILS).forEach(k => check(`tail.${k}`, TAILS[k]));
    Object.keys(ACCESSORIES).forEach(k => check(`acc.${k}`, ACCESSORIES[k].rows));
    Object.keys(GLYPHS).forEach(k => check(`glyph.${k}`, GLYPHS[k].rows));
    check('body', BODY); check('sleep', SLEEP); check('fluff', CHEEK_FLUFF);
    return bad;
  }

  window.CatSprites = {
    SIZE, ACCESSORIES, UNLOCKS, GLYPHS, SEASONAL, seasonalNow,
    genomeFromSeed, compose, patternAt, validate, hashString
  };
})();
