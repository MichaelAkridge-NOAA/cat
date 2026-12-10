// 🐱 Cat buddy engine — draws CatSprites frames on a <canvas>, old-console style.
//
// Animations are short lists of frames (see cat-buddy-sprites.js `compose`)
// played at a few frames per second. A looping "base" animation reflects the
// cat's mood; one-shots (pounce, party, eat…) play over it and then return.
// Ticks run on setTimeout at the animation's fps (4–8), skip work while the
// tab is hidden, and honour prefers-reduced-motion (no idle cycling).
(function () {
  'use strict';
  const S = window.CatSprites;
  if (!S) return;

  const reducedMotion = () => !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);

  // Frame helpers.
  const f = (o) => Object.assign({ pose: 'sit', eyes: 'open', tail: 'up' }, o);
  const rep = (n, o) => Array.from({ length: n }, () => f(o));

  const ANIMS = {
    // Loops ------------------------------------------------------------------
    idle: { fps: 4, loop: true, frames: [
      ...rep(6, {}), ...rep(3, { tail: 'swish' }), f({ eyes: 'blink', tail: 'swish' }),
      ...rep(5, {}), ...rep(2, { tail: 'swish' }), ...rep(3, {}), f({ eyes: 'blink' })
    ] },
    sleepy: { fps: 3, loop: true, frames: [
      ...rep(4, { eyes: 'sleepy' }), f({ eyes: 'blink' }), f({ eyes: 'blink', headDy: 1 }),
      ...rep(3, { eyes: 'sleepy', headDy: 1, fx: [{ g: 'z', x: 18, y: 2 }] }), f({ eyes: 'sleepy' })
    ] },
    grumpy: { fps: 5, loop: true, frames: [
      f({ eyes: 'angry', tail: 'puff' }), f({ eyes: 'angry', tail: 'puff', dx: 1 }),
      f({ eyes: 'angry', tail: 'puff' }), f({ eyes: 'angry', tail: 'puff', dx: -1 }),
      ...rep(4, { eyes: 'angry', tail: 'puff', fx: [{ g: 'anger', x: 18, y: 2 }] })
    ] },
    sleep: { fps: 2, loop: true, frames: [
      f({ pose: 'sleep' }), f({ pose: 'sleep', fx: [{ g: 'z', x: 15, y: 8 }] }),
      f({ pose: 'sleep', fx: [{ g: 'z', x: 16, y: 5 }] }), f({ pose: 'sleep', dy: 0, fx: [{ g: 'z', x: 17, y: 2 }] })
    ] },
    // One-shots --------------------------------------------------------------
    pounce: { fps: 8, frames: [
      f({ eyes: 'wide', headDy: 1, fx: [{ g: 'bang', x: 20, y: 2 }] }), f({ eyes: 'wide', headDy: 1 }),
      f({ eyes: 'wide', dy: -2, tail: 'swish' }), f({ eyes: 'wide', dy: -3, tail: 'swish' }),
      f({ eyes: 'happy', dy: -2 }), f({ eyes: 'happy', dy: 0 }), f({ eyes: 'happy', headDy: 1 }), f({})
    ] },
    party: { fps: 8, frames: [].concat(...Array.from({ length: 3 }, (_, i) => [
      f({ eyes: 'happy', dy: 0, fx: [{ g: 'sparkle', x: 1 + i, y: 3 }] }),
      f({ eyes: 'happy', dy: -2, tail: 'swish', fx: [{ g: 'sparkle', x: 20 - i, y: 1 }] }),
      f({ eyes: 'happy', dy: -3, tail: 'swish', fx: [{ g: 'sparkle', x: 2, y: 9 - i }, { g: 'sparkle', x: 19, y: 7 }] }),
      f({ eyes: 'happy', dy: -1 })
    ])).concat([f({})]) },
    eat: { fps: 5, frames: [].concat(...Array.from({ length: 4 }, () => [
      f({ eyes: 'happy', headDy: 2, fx: [{ g: 'bowl', x: 7, y: 20, abs: true }] }),
      f({ eyes: 'blink', headDy: 3, fx: [{ g: 'bowl', x: 7, y: 20, abs: true }] })
    ])).concat([f({ eyes: 'happy', fx: [{ g: 'heart', x: 18, y: 1 }] }), f({ eyes: 'happy' })]) },
    purr: { fps: 5, frames: [
      f({ eyes: 'happy', fx: [{ g: 'heart', x: 18, y: 4 }] }), f({ eyes: 'happy', dx: 1, fx: [{ g: 'heart', x: 18, y: 2 }] }),
      f({ eyes: 'happy', fx: [{ g: 'heart', x: 1, y: 3 }] }), f({ eyes: 'happy', dx: 1, fx: [{ g: 'heart', x: 1, y: 1 }] }),
      f({ eyes: 'happy', fx: [{ g: 'heart', x: 18, y: 0 }] }), f({ eyes: 'happy' })
    ] },
    stretch: { fps: 4, frames: [
      f({ eyes: 'happy', headDy: 1 }), f({ eyes: 'happy', headDy: 2, tail: 'swish' }), f({ eyes: 'happy', headDy: 2, tail: 'swish' }),
      f({ eyes: 'blink', headDy: 1 }), f({ eyes: 'open', dy: -1 }), f({})
    ] },
    look: { fps: 3, frames: [
      f({ eyes: 'look_l' }), f({ eyes: 'look_l' }), f({}), f({ eyes: 'look_r' }), f({ eyes: 'look_r' }), f({})
    ] },
    hop: { fps: 8, frames: [f({ headDy: 1 }), f({ dy: -2 }), f({ dy: -3, tail: 'swish' }), f({ dy: -1 }), f({})] },
    // Adoption ---------------------------------------------------------------
    box: { fps: 4, loop: true, frames: [
      f({ box: { lid: 0 } }), f({ box: { lid: 0 } }), f({ box: { lid: 0 } }),
      f({ box: { lid: -1 }, dx: 1 }), f({ box: { lid: 0 }, dx: -1 }), f({ box: { lid: -1 }, dx: 1 }),
      f({ box: { lid: 0 }, fx: [{ g: 'q', x: 19, y: 4 }] }), f({ box: { lid: 0 }, fx: [{ g: 'q', x: 19, y: 3 }] })
    ] },
    unbox: { fps: 8, frames: [
      f({ box: { lid: 0 }, dx: 1 }), f({ box: { lid: 0 }, dx: -1 }), f({ box: { lid: 0 }, dx: 1 }),
      f({ box: { lid: -2 } }), f({ box: { lid: -5 } }), f({ box: { lid: -9, peekY: 14 } }),
      f({ box: { lid: -14, peekY: 12 } }), f({ box: { lid: null, peekY: 12 } }), f({ box: { lid: null, peekY: 12 } }),
      f({ box: { lid: null, cat: true }, dy: 7, eyes: 'wide' }), f({ box: { lid: null, cat: true }, dy: 3, eyes: 'wide' }),
      f({ boxBehind: true, dy: -3, eyes: 'happy', tail: 'swish', fx: [{ g: 'sparkle', x: 1, y: 3 }, { g: 'sparkle', x: 20, y: 1 }] }),
      f({ boxBehind: true, dy: -2, eyes: 'happy', fx: [{ g: 'sparkle', x: 2, y: 8 }, { g: 'sparkle', x: 19, y: 6 }] }),
      f({ boxBehind: true, dy: 0, eyes: 'happy', fx: [{ g: 'heart', x: 18, y: 1 }] }),
      f({ boxBehind: true, eyes: 'happy', fx: [{ g: 'heart', x: 18, y: 0 }] }),
      f({ eyes: 'happy' })
    ] }
  };

  function draw(ctx, scale, genome, layers) {
    ctx.imageSmoothingEnabled = false;
    ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height);
    const pal = genome.palette;
    for (const L of layers) {
      for (let y = 0; y < L.rows.length; y++) {
        const row = L.rows[y];
        if (!row) continue;
        const gy = L.y + y;
        if (gy < 0 || gy >= S.SIZE) continue;
        for (let x = 0; x < row.length; x++) {
          const ch = row[x];
          if (ch === '.') continue;
          const gx = L.x + x;
          if (gx < 0 || gx >= S.SIZE) continue;
          let color;
          if (L.colors) color = L.colors[ch];
          else {
            let slot = ch;
            if (ch === '2' && L.part) slot = S.patternAt(genome, L.part, x, y, gx, gy) || '2';
            color = pal[slot];
          }
          if (!color) continue;
          ctx.fillStyle = color;
          ctx.fillRect(gx * scale, gy * scale, scale, scale);
        }
      }
    }
  }

  function create(canvas, genome, opts) {
    opts = opts || {};
    const scale = opts.scale || 2;
    canvas.width = S.SIZE * scale;
    canvas.height = S.SIZE * scale;
    const ctx = canvas.getContext('2d');
    let g = genome;
    let equipped = [];
    let base = 'idle';
    let current = null;   // { name, i, onDone }
    let timer = null;
    let lastKey = '';
    let dead = false;
    let paused = false;   // hidden views stop ticking until resumed

    function frameOf() {
      const a = ANIMS[current ? current.name : base] || ANIMS.idle;
      const i = current ? current.i : (baseI % a.frames.length);
      return { a, frame: a.frames[Math.min(i, a.frames.length - 1)] };
    }
    let baseI = 0;

    function render(force) {
      const { frame } = frameOf();
      const key = JSON.stringify(frame) + '|' + equipped.join(',');
      if (!force && key === lastKey) return;
      lastKey = key;
      draw(ctx, scale, g, S.compose(g, frame, equipped));
    }

    function schedule() {
      clearTimeout(timer);
      if (dead || paused) return;
      const { a } = frameOf();
      const still = reducedMotion() && !current;
      timer = setTimeout(step, still ? 1000 : Math.round(1000 / a.fps));
    }

    function step() {
      if (dead) return;
      if (document.hidden) { schedule(); return; }
      if (current) {
        const a = ANIMS[current.name];
        const reduce = reducedMotion();
        current.i += 1;
        // Reduced motion: hold a one-shot's middle frame for a beat, then end.
        if (reduce ? current.i > 3 : current.i >= a.frames.length) {
          const done = current.onDone;
          current = null;
          if (done) try { done(); } catch (e) { /* ignore */ }
        } else if (reduce) {
          current.i = Math.max(current.i, Math.floor(a.frames.length / 2));
        }
      } else if (!reducedMotion()) {
        baseI += 1;
      }
      render();
      schedule();
    }

    const api = {
      setBase(name) {
        if (!ANIMS[name] || name === base) return;
        base = name; baseI = 0;
        if (!current) { render(); schedule(); }
      },
      play(name, onDone) {
        if (!ANIMS[name]) return;
        current = { name, i: 0, onDone };
        render(); schedule();
      },
      busy() { return !!current; },
      setEquipped(list) { equipped = Array.isArray(list) ? list.slice() : []; render(true); },
      setGenome(next) { g = next; render(true); },
      // Draw an arbitrary list of layers (used by the adoption box).
      drawLayers(layers) { draw(ctx, scale, g, layers); lastKey = ''; },
      pause() { paused = true; clearTimeout(timer); },
      resume() { paused = false; render(true); schedule(); },
      destroy() { dead = true; clearTimeout(timer); }
    };
    render(true);
    schedule();
    return api;
  }

  window.CatSprite = { create, draw, ANIMS };
})();
