// Starwright — Deep-Field Survey.
// A Canvas 2D space-exploration game: pilot the survey ship SS Kestrel
// across three star systems, scan six survey beacons, gather aether
// crystals, mind your fuel and hull, and dock home to finish the survey.
// Pure Canvas 2D + WebAudio, no libraries, no network, no external assets.
//
// Controls: W/Up thrust, A/D or Left/Right turn, S/Down brake,
// Shift boost, Space hard brake, mouse hold steers toward the cursor,
// P pause, M mute, R restart. URL ?shot=cover|survey|belt|station stages
// a deterministic scene for screenshots (the game still runs live).

'use strict';

const canvas = document.getElementById('game');
const ctx = canvas.getContext('2d');
const VIEW_W = 1280, VIEW_H = 720;

// ---------------------------------------------------------------- utils
const TAU = Math.PI * 2;
const clamp = (v, a, b) => v < a ? a : v > b ? b : v;
const lerp = (a, b, t) => a + (b - a) * t;
const dist2 = (ax, ay, bx, by) => { const dx = ax - bx, dy = ay - by; return dx * dx + dy * dy; };
const rand = (a, b) => a + Math.random() * (b - a);
const pick = (arr) => arr[(Math.random() * arr.length) | 0];

// Deterministic RNG for screenshot scenes.
function mulberry32(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6D2B79F5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ---------------------------------------------------------------- audio
// Tiny WebAudio synth: no audio files, everything is oscillators + noise.
const AudioSys = {
  ctx: null, master: null, muted: false, thrustGain: null, thrustSrc: null,
  ensure() {
    if (this.ctx) return;
    try {
      this.ctx = new (window.AudioContext || window.webkitAudioContext)();
      this.master = this.ctx.createGain();
      this.master.gain.value = 0.35;
      this.master.connect(this.ctx.destination);
      // Looping filtered noise for the engine hum.
      const len = this.ctx.sampleRate * 1;
      const buf = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
      const d = buf.getChannelData(0);
      for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
      const src = this.ctx.createBufferSource();
      src.buffer = buf; src.loop = true;
      const filt = this.ctx.createBiquadFilter();
      filt.type = 'lowpass'; filt.frequency.value = 220;
      this.thrustGain = this.ctx.createGain();
      this.thrustGain.gain.value = 0;
      src.connect(filt); filt.connect(this.thrustGain); this.thrustGain.connect(this.master);
      src.start();
      this.thrustSrc = src;
    } catch (e) { this.ctx = null; }
  },
  setThrust(on) {
    if (!this.ctx) return;
    this.thrustGain.gain.setTargetAtTime(on ? 0.14 : 0, this.ctx.currentTime, 0.08);
  },
  blip(freq, dur, type, vol, slideTo) {
    if (!this.ctx || this.muted) return;
    const t = this.ctx.currentTime;
    const o = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    o.type = type || 'sine';
    o.frequency.setValueAtTime(freq, t);
    if (slideTo) o.frequency.exponentialRampToValueAtTime(slideTo, t + dur);
    g.gain.setValueAtTime(vol || 0.2, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + dur);
    o.connect(g); g.connect(this.master);
    o.start(t); o.stop(t + dur + 0.02);
  },
  pickup() { this.blip(660, 0.12, 'sine', 0.22, 990); },
  crystal() { this.blip(880, 0.18, 'triangle', 0.2, 1320); setTimeout(() => this.blip(1320, 0.15, 'sine', 0.12, 1760), 70); },
  scanTick() { this.blip(440, 0.06, 'square', 0.08); },
  scanned() { this.blip(523, 0.1, 'sine', 0.2); setTimeout(() => this.blip(784, 0.16, 'sine', 0.2), 90); },
  warp() { this.blip(180, 0.5, 'sawtooth', 0.16, 1200); },
  thud() { this.blip(90, 0.25, 'sine', 0.3, 45); },
  alarm() { this.blip(220, 0.15, 'square', 0.12, 180); },
  win() { [523, 659, 784, 1046].forEach((f, i) => setTimeout(() => this.blip(f, 0.3, 'triangle', 0.2), i * 130)); },
  toggleMute() {
    this.muted = !this.muted;
    if (this.master) this.master.gain.value = this.muted ? 0 : 0.35;
    return this.muted;
  },
};

// ---------------------------------------------------------------- input
const keys = {};
const mouse = { x: VIEW_W / 2, y: VIEW_H / 2, down: false };
window.addEventListener('keydown', (e) => {
  if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', ' '].includes(e.key)) e.preventDefault();
  keys[e.key.toLowerCase()] = true;
  AudioSys.ensure();
  if (e.key === 'p' || e.key === 'P') Game.togglePause();
  if (e.key === 'm' || e.key === 'M') Game.muted = AudioSys.toggleMute();
  if (e.key === 'r' || e.key === 'R') Game.reset();
  if ((e.key === 'Enter' || e.key === ' ') && Game.state !== 'playing') Game.start();
});
window.addEventListener('keyup', (e) => { keys[e.key.toLowerCase()] = false; });
canvas.addEventListener('mousemove', (e) => {
  const r = canvas.getBoundingClientRect();
  mouse.x = (e.clientX - r.left) / r.width * VIEW_W;
  mouse.y = (e.clientY - r.top) / r.height * VIEW_H;
});
canvas.addEventListener('mousedown', (e) => { mouse.down = true; AudioSys.ensure(); });
window.addEventListener('mouseup', () => { mouse.down = false; });
canvas.addEventListener('click', () => {
  if (Game.state !== 'playing') Game.start();
});

// ---------------------------------------------------------------- world
const WORLD_W = 7200, WORLD_H = 4800;

const SYSTEMS = [
  { name: 'Ember Reach', x: 1250, y: 950, r: 130, color: '#ff7a4d', glow: '#ff4d2e', planets: [
    { name: 'Cinder', x: 1650, y: 620, r: 46, color: '#c96a3b', ring: false },
    { name: 'Ashfall', x: 900, y: 1450, r: 34, color: '#8a6f5c', ring: true },
  ]},
  { name: 'Tessellate Expanse', x: 3650, y: 1150, r: 105, color: '#6db7ff', glow: '#3f8cff', planets: [
    { name: 'Halcyon', x: 4050, y: 800, r: 58, color: '#4fae8d', ring: true },
    { name: 'Vireo', x: 3250, y: 1650, r: 30, color: '#7d9cc9', ring: false },
  ]},
  { name: 'Hollow Verge', x: 5900, y: 3500, r: 85, color: '#e8ecff', glow: '#b9c4ff', planets: [
    { name: 'Pale', x: 6250, y: 3150, r: 40, color: '#b9bfd4', ring: false },
  ]},
];

const STATION = { name: 'Wayfarer Anchorage', x: 720, y: 1620, r: 52 };

// Warp gates link the systems in a ring: Ember -> Tessellate -> Hollow -> Ember.
const GATES = [
  { x: 2300, y: 700, to: 1, label: 'to Tessellate' },
  { x: 4800, y: 900, to: 2, label: 'to Hollow Verge' },
  { x: 5050, y: 3350, to: 0, label: 'to Ember Reach' },
];

const BEACON_SPOTS = [
  { x: 1850, y: 1150, sys: 0 }, { x: 800, y: 700, sys: 0 },
  { x: 3900, y: 1500, sys: 1 }, { x: 3350, y: 750, sys: 1 },
  { x: 6100, y: 3850, sys: 2 }, { x: 5600, y: 3050, sys: 2 },
];

function makeAsteroid(x, y, rng) {
  const r = 14 + rng() * 30;
  const verts = [];
  const n = 8 + ((rng() * 4) | 0);
  for (let i = 0; i < n; i++) verts.push(0.72 + rng() * 0.5);
  return {
    x, y, r, verts, rot: rng() * TAU, spin: (rng() - 0.5) * 0.6,
    vx: (rng() - 0.5) * 26, vy: (rng() - 0.5) * 26,
    shade: 110 + ((rng() * 60) | 0),
  };
}

function buildWorld(rng) {
  const asteroids = [];
  // Sparse field everywhere, dense belt around Hollow Verge.
  for (let i = 0; i < 34; i++) {
    asteroids.push(makeAsteroid(rng() * WORLD_W, rng() * WORLD_H, rng));
  }
  for (let i = 0; i < 22; i++) {
    const a = rng() * TAU, d = 500 + rng() * 700;
    asteroids.push(makeAsteroid(5900 + Math.cos(a) * d, 3500 + Math.sin(a) * d, rng));
  }
  const crystals = [];
  for (let i = 0; i < 14; i++) {
    crystals.push({ x: 300 + rng() * (WORLD_W - 600), y: 300 + rng() * (WORLD_H - 600), taken: false, phase: rng() * TAU });
  }
  const fuels = [];
  for (let i = 0; i < 8; i++) {
    fuels.push({ x: 300 + rng() * (WORLD_W - 600), y: 300 + rng() * (WORLD_H - 600), taken: false, phase: rng() * TAU });
  }
  return {
    asteroids,
    crystals,
    fuels,
    beacons: BEACON_SPOTS.map((b, i) => ({ ...b, id: i, scanned: false, progress: 0 })),
  };
}

// Starfield + nebulae, tiled in screen space so parallax always covers the view.
const starLayers = [];
const TILE_W = 1600, TILE_H = 1000;
function buildStarfield(rng) {
  starLayers.length = 0;
  const defs = [
    { count: 260, size: 1, alpha: 0.5, par: 0.12 },
    { count: 170, size: 1.6, alpha: 0.75, par: 0.25 },
    { count: 90, size: 2.4, alpha: 1, par: 0.45 },
  ];
  for (const d of defs) {
    const stars = [];
    for (let i = 0; i < d.count; i++) {
      stars.push({ x: rng() * TILE_W, y: rng() * TILE_H, r: d.size * (0.6 + rng() * 0.8), tw: rng() * TAU });
    }
    starLayers.push({ ...d, stars });
  }
  // Nebula blobs: soft radial gradients tiled across a larger tile.
  const nebulae = [];
  const cols = ['rgba(94,63,180,', 'rgba(28,110,140,', 'rgba(150,52,90,', 'rgba(40,80,160,'];
  for (let i = 0; i < 14; i++) {
    nebulae.push({
      x: rng() * 2400, y: rng() * 1500, r: 420 + rng() * 520,
      color: pick(cols), alpha: 0.05 + rng() * 0.06,
    });
  }
  return nebulae;
}

// ---------------------------------------------------------------- game
const Game = {
  state: 'title', // title | playing | paused | won | lost
  time: 0,
  score: 0,
  crystalsGot: 0,
  fuel: 100,
  hull: 100,
  elapsed: 0,
  muted: false,
  ship: null,
  world: null,
  nebulae: [],
  particles: [],
  floats: [], // floating score popups
  messages: [],
  cam: { x: 0, y: 0 },
  shake: 0,
  warpCooldown: 0,
  dockTimer: 0,
  damageFlash: 0,
  thrusting: false,
  shotMode: null,

  reset() {
    const rng = Math.random;
    this.world = buildWorld(rng);
    this.nebulae = buildStarfield(rng);
    this.ship = { x: STATION.x + 130, y: STATION.y + 60, vx: 0, vy: 0, angle: -Math.PI / 2, r: 14 };
    this.score = 0; this.crystalsGot = 0;
    this.fuel = 100; this.hull = 100;
    this.elapsed = 0; this.time = 0;
    this.particles = []; this.floats = []; this.messages = [];
    this.warpCooldown = 0; this.dockTimer = 0; this.damageFlash = 0; this.shake = 0;
    this.state = 'title';
    this.say('Survey the three systems. Scan all 6 beacons, then dock home.', 6);
  },

  start() {
    if (this.state === 'playing') return;
    if (this.state === 'won' || this.state === 'lost') this.reset();
    AudioSys.ensure();
    this.state = 'playing';
    if (AudioSys.ctx && AudioSys.ctx.state === 'suspended') AudioSys.ctx.resume();
  },

  togglePause() {
    if (this.state === 'playing') { this.state = 'paused'; AudioSys.setThrust(false); }
    else if (this.state === 'paused') this.state = 'playing';
  },

  say(text, secs) {
    this.messages.push({ text, until: this.time + (secs || 4) });
    if (this.messages.length > 3) this.messages.shift();
  },

  addFloat(x, y, text, color) {
    this.floats.push({ x, y, text, color: color || '#ffd76a', life: 1.4 });
  },

  burst(x, y, n, color, speed) {
    for (let i = 0; i < n; i++) {
      const a = Math.random() * TAU, s = (0.3 + Math.random() * 0.7) * (speed || 160);
      this.particles.push({ x, y, vx: Math.cos(a) * s, vy: Math.sin(a) * s, life: 0.5 + Math.random() * 0.7, max: 1.2, color, r: 1.5 + Math.random() * 2.5 });
    }
  },

  currentSystem() {
    let best = null, bd = Infinity;
    for (const s of SYSTEMS) {
      const d = dist2(this.ship.x, this.ship.y, s.x, s.y);
      if (d < bd) { bd = d; best = s; }
    }
    return best;
  },

  beaconsScanned() { return this.world.beacons.filter((b) => b.scanned).length; },

  update(dt) {
    this.time += dt;
    if (this.state !== 'playing') return;
    this.elapsed += dt;
    const ship = this.ship;

    // --- steering
    const left = keys['a'] || keys['arrowleft'];
    const right = keys['d'] || keys['arrowright'];
    const thrustKey = keys['w'] || keys['arrowup'];
    const brakeKey = keys['s'] || keys['arrowdown'] || keys[' '];
    const boost = keys['shift'];
    if (left) ship.angle -= 3.4 * dt;
    if (right) ship.angle += 3.4 * dt;

    // Mouse hold: turn toward the cursor and thrust.
    let mouseThrust = false;
    if (mouse.down) {
      const wx = mouse.x + this.cam.x, wy = mouse.y + this.cam.y;
      const want = Math.atan2(wy - ship.y, wx - ship.x);
      let diff = want - ship.angle;
      while (diff > Math.PI) diff -= TAU;
      while (diff < -Math.PI) diff += TAU;
      ship.angle += clamp(diff, -3.4 * dt, 3.4 * dt);
      if (Math.abs(diff) < 1.2) mouseThrust = true;
    }

    this.thrusting = false;
    if ((thrustKey || mouseThrust) && this.fuel > 0) {
      const power = boost ? 340 : 210;
      ship.vx += Math.cos(ship.angle) * power * dt;
      ship.vy += Math.sin(ship.angle) * power * dt;
      this.fuel = Math.max(0, this.fuel - dt * (boost ? 7 : 3.2));
      this.thrusting = true;
      // Exhaust particles.
      const ex = ship.x - Math.cos(ship.angle) * 18, ey = ship.y - Math.sin(ship.angle) * 18;
      this.particles.push({
        x: ex, y: ey,
        vx: -Math.cos(ship.angle) * 120 + rand(-20, 20),
        vy: -Math.sin(ship.angle) * 120 + rand(-20, 20),
        life: 0.35, max: 0.35, color: boost ? '#7fd4ff' : '#ffb35c', r: 2.5,
      });
      if (Math.random() < dt * 2) AudioSys.setThrust(true);
    } else {
      AudioSys.setThrust(false);
    }
    if (brakeKey) { ship.vx *= Math.pow(0.12, dt); ship.vy *= Math.pow(0.12, dt); }

    // Gentle drag + speed cap.
    ship.vx *= Math.pow(0.995, dt * 60);
    ship.vy *= Math.pow(0.995, dt * 60);
    const sp = Math.hypot(ship.vx, ship.vy);
    if (sp > 520) { ship.vx *= 520 / sp; ship.vy *= 520 / sp; }
    ship.x += ship.vx * dt;
    ship.y += ship.vy * dt;
    ship.x = clamp(ship.x, 40, WORLD_W - 40);
    ship.y = clamp(ship.y, 40, WORLD_H - 40);
    if (ship.x <= 41 || ship.x >= WORLD_W - 41) ship.vx *= -0.4;
    if (ship.y <= 41 || ship.y >= WORLD_H - 41) ship.vy *= -0.4;

    // --- gravity from stars (weak pull) + star heat
    for (const s of SYSTEMS) {
      const d = Math.sqrt(dist2(ship.x, ship.y, s.x, s.y));
      if (d < 700 && d > 10) {
        const pull = 42000 / Math.max(d, 120); // px/s^2 toward the star
        ship.vx += ((s.x - ship.x) / d) * pull * dt;
        ship.vy += ((s.y - ship.y) / d) * pull * dt;
      }
      if (d < s.r + 26) {
        this.hurt(14 * dt, s.x, s.y);
        if (Math.random() < dt * 3) this.say('Warning: stellar corona — pull away!', 2);
      }
    }

    // --- asteroids: drift, wrap, collide
    for (const a of this.world.asteroids) {
      a.x += a.vx * dt; a.y += a.vy * dt; a.rot += a.spin * dt;
      if (a.x < -60) a.x = WORLD_W + 60; if (a.x > WORLD_W + 60) a.x = -60;
      if (a.y < -60) a.y = WORLD_H + 60; if (a.y > WORLD_H + 60) a.y = -60;
      const d = Math.sqrt(dist2(ship.x, ship.y, a.x, a.y));
      if (d < a.r + ship.r - 2) {
        // Bounce off and take damage scaled by impact speed.
        const nx = (ship.x - a.x) / (d || 1), ny = (ship.y - a.y) / (d || 1);
        const impact = Math.abs(ship.vx * nx + ship.vy * ny);
        ship.vx = nx * Math.max(120, impact * 0.7) + ship.vx * 0.2;
        ship.vy = ny * Math.max(120, impact * 0.7) + ship.vy * 0.2;
        ship.x = a.x + nx * (a.r + ship.r);
        ship.y = a.y + ny * (a.r + ship.r);
        this.hurt(6 + impact * 0.03, a.x, a.y);
        AudioSys.thud();
        this.burst(ship.x, ship.y, 10, '#ffb35c', 200);
      }
    }

    // --- planets: soft collision (bounce, no damage)
    for (const s of SYSTEMS) {
      for (const p of s.planets) {
        const d = Math.sqrt(dist2(ship.x, ship.y, p.x, p.y));
        if (d < p.r + ship.r) {
          const nx = (ship.x - p.x) / (d || 1), ny = (ship.y - p.y) / (d || 1);
          ship.x = p.x + nx * (p.r + ship.r);
          ship.y = p.y + ny * (p.r + ship.r);
          const dot = ship.vx * nx + ship.vy * ny;
          if (dot < 0) { ship.vx -= 2 * dot * nx; ship.vy -= 2 * dot * ny; ship.vx *= 0.6; ship.vy *= 0.6; }
        }
      }
    }

    // --- pickups
    for (const c of this.world.crystals) {
      if (c.taken) continue;
      if (dist2(ship.x, ship.y, c.x, c.y) < 34 * 34) {
        c.taken = true;
        this.crystalsGot++;
        this.score += 250;
        this.addFloat(c.x, c.y, '+250  aether crystal', '#7fe3ff');
        AudioSys.crystal();
        this.burst(c.x, c.y, 14, '#7fe3ff', 180);
        if (this.crystalsGot === 7) this.say('Half the crystals charted. Keep sweeping.', 4);
      }
    }
    for (const f of this.world.fuels) {
      if (f.taken) continue;
      if (dist2(ship.x, ship.y, f.x, f.y) < 36 * 36) {
        f.taken = true;
        this.fuel = Math.min(100, this.fuel + 42);
        this.score += 100;
        this.addFloat(f.x, f.y, '+42 fuel', '#8dff9a');
        AudioSys.pickup();
        this.burst(f.x, f.y, 10, '#8dff9a', 150);
      }
    }

    // --- beacon scanning: hold within range to fill the ring
    for (const b of this.world.beacons) {
      if (b.scanned) continue;
      const d = Math.sqrt(dist2(ship.x, ship.y, b.x, b.y));
      if (d < 110) {
        b.progress += dt / 1.4;
        if (Math.random() < dt * 8) AudioSys.scanTick();
        if (b.progress >= 1) {
          b.scanned = true;
          this.score += 500;
          this.addFloat(b.x, b.y - 30, '+500  beacon scanned', '#ffd76a');
          AudioSys.scanned();
          this.burst(b.x, b.y, 22, '#ffd76a', 240);
          const n = this.beaconsScanned();
          if (n === 6) this.say('All beacons scanned! Dock at Wayfarer Anchorage to finish.', 6);
          else this.say(`Beacon ${n} of 6 scanned.`, 3);
        }
      } else {
        b.progress = Math.max(0, b.progress - dt * 0.5);
      }
    }

    // --- warp gates
    this.warpCooldown = Math.max(0, this.warpCooldown - dt);
    if (this.warpCooldown <= 0) {
      for (const g of GATES) {
        if (dist2(ship.x, ship.y, g.x, g.y) < 70 * 70) {
          const target = SYSTEMS[g.to];
          ship.x = target.x + 260; ship.y = target.y + 260;
          ship.vx *= 0.3; ship.vy *= 0.3;
          this.warpCooldown = 2;
          this.score += 50;
          AudioSys.warp();
          this.burst(g.x, g.y, 30, '#b9c4ff', 320);
          this.say(`Warped to ${target.name}.`, 3);
          break;
        }
      }
    }

    // --- station: refuel, repair, and dock to win
    const sd = Math.sqrt(dist2(ship.x, ship.y, STATION.x, STATION.y));
    if (sd < STATION.r + 60) {
      this.fuel = Math.min(100, this.fuel + 26 * dt);
      this.hull = Math.min(100, this.hull + 9 * dt);
      const speed = Math.hypot(ship.vx, ship.vy);
      if (this.beaconsScanned() === 6 && speed < 60) {
        this.dockTimer += dt;
        if (this.dockTimer > 1.2) {
          // In a staged screenshot scene, hold the docking ring at full
          // instead of ending the game under the win overlay.
          if (this.shotMode) this.dockTimer = 1.0;
          else this.win();
        }
      } else {
        this.dockTimer = 0;
      }
    } else {
      this.dockTimer = 0;
    }

    // --- fuel out: drift only
    if (this.fuel <= 0 && Math.random() < dt * 0.5) {
      this.say('Fuel empty! Drift to the station or a fuel cell.', 3);
    }

    // --- particles / floats / shake decay
    for (const p of this.particles) { p.x += p.vx * dt; p.y += p.vy * dt; p.life -= dt; }
    this.particles = this.particles.filter((p) => p.life > 0);
    for (const f of this.floats) { f.y -= 34 * dt; f.life -= dt; }
    this.floats = this.floats.filter((f) => f.life > 0);
    this.messages = this.messages.filter((m) => m.until > this.time);
    this.shake = Math.max(0, this.shake - dt * 26);
    this.damageFlash = Math.max(0, this.damageFlash - dt * 2.4);

    // --- camera follows the ship
    this.cam.x = clamp(ship.x - VIEW_W / 2, 0, WORLD_W - VIEW_W);
    this.cam.y = clamp(ship.y - VIEW_H / 2, 0, WORLD_H - VIEW_H);
  },

  hurt(amount, sx, sy) {
    if (this.state !== 'playing') return;
    this.hull -= amount;
    this.damageFlash = Math.min(1, this.damageFlash + 0.5);
    this.shake = Math.min(14, this.shake + 6);
    if (this.hull <= 0) {
      this.hull = 0;
      this.state = 'lost';
      AudioSys.setThrust(false);
      this.burst(this.ship.x, this.ship.y, 60, '#ff9a5c', 380);
      this.burst(this.ship.x, this.ship.y, 30, '#ffffff', 260);
      AudioSys.thud();
      this.say('Hull breach — the Kestrel is lost.', 6);
    } else if (this.hull < 30 && Math.random() < 0.02) {
      AudioSys.alarm();
      this.say('Hull critical! Get to the station for repairs.', 3);
    }
  },

  win() {
    this.state = 'won';
    AudioSys.setThrust(false);
    const timeBonus = Math.max(0, 3000 - Math.floor(this.elapsed) * 4);
    const hullBonus = Math.floor(this.hull) * 10;
    this.score += timeBonus + hullBonus;
    AudioSys.win();
    this.burst(this.ship.x, this.ship.y, 50, '#ffd76a', 300);
  },

  fmtTime(s) {
    const m = Math.floor(s / 60), ss = Math.floor(s % 60);
    return `${m}:${ss < 10 ? '0' : ''}${ss}`;
  },
};

// ---------------------------------------------------------------- render
function drawBackground() {
  ctx.fillStyle = '#04060f';
  ctx.fillRect(0, 0, VIEW_W, VIEW_H);
  const cam = Game.cam;
  const wrap = (v, m) => ((v % m) + m) % m;
  // Nebulae (screen-space, slow parallax, tiled).
  for (const n of Game.nebulae) {
    const sx = wrap(n.x - cam.x * 0.15, 2400) - 560;
    const sy = wrap(n.y - cam.y * 0.15, 1500) - 390;
    const g = ctx.createRadialGradient(sx, sy, 0, sx, sy, n.r);
    g.addColorStop(0, n.color + n.alpha + ')');
    g.addColorStop(1, n.color + '0)');
    ctx.fillStyle = g;
    ctx.fillRect(sx - n.r, sy - n.r, n.r * 2, n.r * 2);
  }
  // Parallax star layers, tiled so the view is always covered.
  for (const layer of starLayers) {
    for (const st of layer.stars) {
      const sx = wrap(st.x - cam.x * layer.par, TILE_W) - 160;
      const sy = wrap(st.y - cam.y * layer.par, TILE_H) - 140;
      const tw = 0.7 + 0.3 * Math.sin(Game.time * 1.5 + st.tw);
      ctx.globalAlpha = layer.alpha * tw;
      ctx.fillStyle = '#dfe8ff';
      ctx.beginPath();
      ctx.arc(sx, sy, st.r, 0, TAU);
      ctx.fill();
    }
  }
  ctx.globalAlpha = 1;
}

function drawWorld() {
  const cam = Game.cam;
  ctx.save();
  if (Game.shake > 0) ctx.translate(rand(-Game.shake, Game.shake), rand(-Game.shake, Game.shake));
  ctx.translate(-cam.x, -cam.y);

  // Stars (suns) with glow.
  for (const s of SYSTEMS) {
    const g = ctx.createRadialGradient(s.x, s.y, s.r * 0.2, s.x, s.y, s.r * 3.2);
    g.addColorStop(0, s.glow + 'cc');
    g.addColorStop(0.35, s.glow + '44');
    g.addColorStop(1, s.glow + '00');
    ctx.fillStyle = g;
    ctx.beginPath(); ctx.arc(s.x, s.y, s.r * 3.2, 0, TAU); ctx.fill();
    ctx.fillStyle = s.color;
    ctx.beginPath(); ctx.arc(s.x, s.y, s.r, 0, TAU); ctx.fill();
    const hg = ctx.createRadialGradient(s.x - s.r * 0.25, s.y - s.r * 0.3, 0, s.x - s.r * 0.25, s.y - s.r * 0.3, s.r * 0.7);
    hg.addColorStop(0, 'rgba(255,255,255,0.35)');
    hg.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = hg;
    ctx.beginPath(); ctx.arc(s.x - s.r * 0.25, s.y - s.r * 0.3, s.r * 0.7, 0, TAU); ctx.fill();
    ctx.fillStyle = '#e8ecff';
    ctx.font = '600 15px "Segoe UI", sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText(s.name, s.x, s.y + s.r + 26);
  }

  // Planets with rings.
  for (const s of SYSTEMS) {
    for (const p of s.planets) {
      if (p.ring) {
        ctx.strokeStyle = 'rgba(220,228,255,0.5)';
        ctx.lineWidth = 4;
        ctx.beginPath(); ctx.ellipse(p.x, p.y, p.r * 1.7, p.r * 0.5, -0.4, 0, TAU); ctx.stroke();
      }
      const g = ctx.createRadialGradient(p.x - p.r * 0.35, p.y - p.r * 0.35, p.r * 0.1, p.x, p.y, p.r);
      g.addColorStop(0, p.color);
      g.addColorStop(1, '#0a0d1acc');
      ctx.fillStyle = g;
      ctx.beginPath(); ctx.arc(p.x, p.y, p.r, 0, TAU); ctx.fill();
      ctx.fillStyle = 'rgba(255,255,255,0.22)';
      ctx.beginPath(); ctx.arc(p.x - p.r * 0.3, p.y - p.r * 0.35, p.r * 0.28, 0, TAU); ctx.fill();
      ctx.fillStyle = 'rgba(232,236,255,0.85)';
      ctx.font = '13px "Segoe UI", sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(p.name, p.x, p.y + p.r + 20);
    }
  }

  // Warp gates: twin rotating arcs.
  for (const g of GATES) {
    const pulse = 0.6 + 0.4 * Math.sin(Game.time * 3);
    ctx.save();
    ctx.translate(g.x, g.y);
    ctx.rotate(Game.time * 0.8);
    ctx.strokeStyle = `rgba(185,196,255,${0.5 + 0.4 * pulse})`;
    ctx.lineWidth = 5;
    for (let i = 0; i < 3; i++) {
      ctx.beginPath();
      ctx.arc(0, 0, 52, (i * TAU) / 3, (i * TAU) / 3 + 1.4);
      ctx.stroke();
    }
    ctx.restore();
    ctx.fillStyle = '#b9c4ff';
    ctx.font = '600 13px "Segoe UI", sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('WARP · ' + g.label, g.x, g.y + 78);
  }

  // Home station.
  ctx.save();
  ctx.translate(STATION.x, STATION.y);
  ctx.rotate(Math.sin(Game.time * 0.4) * 0.1);
  ctx.fillStyle = '#2c3a55';
  ctx.strokeStyle = '#7fd4ff';
  ctx.lineWidth = 2;
  ctx.beginPath(); ctx.arc(0, 0, STATION.r, 0, TAU); ctx.fill(); ctx.stroke();
  ctx.fillStyle = '#3d5170';
  ctx.beginPath(); ctx.arc(0, 0, STATION.r * 0.62, 0, TAU); ctx.fill();
  ctx.strokeStyle = '#ffd76a';
  ctx.beginPath(); ctx.arc(0, 0, STATION.r * 0.62, 0, TAU); ctx.stroke();
  ctx.fillStyle = '#ffd76a';
  ctx.beginPath(); ctx.arc(0, 0, 9, 0, TAU); ctx.fill();
  for (let i = 0; i < 4; i++) {
    const a = (i * TAU) / 4 + Game.time * 0.15;
    ctx.fillStyle = '#7fd4ff';
    ctx.fillRect(Math.cos(a) * STATION.r - 4, Math.sin(a) * STATION.r - 4, 8, 8);
  }
  ctx.restore();
  ctx.fillStyle = '#e8ecff';
  ctx.font = '600 14px "Segoe UI", sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText(STATION.name, STATION.x, STATION.y + STATION.r + 24);

  // Survey beacons.
  for (const b of Game.world.beacons) {
    const pulse = 0.6 + 0.4 * Math.sin(Game.time * 4 + b.id);
    ctx.save();
    ctx.translate(b.x, b.y);
    if (!b.scanned) {
      ctx.strokeStyle = `rgba(255,215,106,${pulse})`;
      ctx.lineWidth = 3;
      ctx.beginPath(); ctx.arc(0, 0, 26 + 6 * pulse, 0, TAU); ctx.stroke();
      ctx.fillStyle = '#ffd76a';
      ctx.beginPath(); ctx.arc(0, 0, 7, 0, TAU); ctx.fill();
      if (b.progress > 0) {
        ctx.strokeStyle = '#ffd76a';
        ctx.lineWidth = 5;
        ctx.beginPath(); ctx.arc(0, 0, 34, -Math.PI / 2, -Math.PI / 2 + b.progress * TAU); ctx.stroke();
      }
      ctx.fillStyle = '#ffd76a';
      ctx.font = '600 12px "Segoe UI", sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('SCAN', 0, -38);
    } else {
      ctx.strokeStyle = 'rgba(141,255,154,0.8)';
      ctx.lineWidth = 2;
      ctx.beginPath(); ctx.arc(0, 0, 20, 0, TAU); ctx.stroke();
      ctx.fillStyle = '#8dff9a';
      ctx.font = 'bold 16px "Segoe UI", sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('✓', 0, 6);
    }
    ctx.restore();
  }

  // Crystals.
  for (const c of Game.world.crystals) {
    if (c.taken) continue;
    const bob = Math.sin(Game.time * 2 + c.phase) * 4;
    ctx.save();
    ctx.translate(c.x, c.y + bob);
    ctx.rotate(Game.time * 0.9 + c.phase);
    ctx.fillStyle = '#7fe3ff';
    ctx.beginPath();
    ctx.moveTo(0, -11); ctx.lineTo(8, 0); ctx.lineTo(0, 11); ctx.lineTo(-8, 0);
    ctx.closePath(); ctx.fill();
    ctx.fillStyle = 'rgba(255,255,255,0.8)';
    ctx.beginPath();
    ctx.moveTo(0, -6); ctx.lineTo(4, 0); ctx.lineTo(0, 6); ctx.lineTo(-4, 0);
    ctx.closePath(); ctx.fill();
    ctx.restore();
  }

  // Fuel cells.
  for (const f of Game.world.fuels) {
    if (f.taken) continue;
    const bob = Math.sin(Game.time * 2.4 + f.phase) * 4;
    ctx.save();
    ctx.translate(f.x, f.y + bob);
    ctx.fillStyle = '#22351f';
    ctx.strokeStyle = '#8dff9a';
    ctx.lineWidth = 2;
    ctx.beginPath(); ctx.arc(0, 0, 13, 0, TAU); ctx.fill(); ctx.stroke();
    ctx.fillStyle = '#8dff9a';
    ctx.font = 'bold 13px "Segoe UI", sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('F', 0, 5);
    ctx.restore();
  }

  // Asteroids.
  for (const a of Game.world.asteroids) {
    ctx.save();
    ctx.translate(a.x, a.y);
    ctx.rotate(a.rot);
    ctx.fillStyle = `rgb(${a.shade},${a.shade - 12},${a.shade - 26})`;
    ctx.strokeStyle = 'rgba(0,0,0,0.45)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    for (let i = 0; i < a.verts.length; i++) {
      const ang = (i / a.verts.length) * TAU;
      const rr = a.r * a.verts[i];
      if (i === 0) ctx.moveTo(Math.cos(ang) * rr, Math.sin(ang) * rr);
      else ctx.lineTo(Math.cos(ang) * rr, Math.sin(ang) * rr);
    }
    ctx.closePath(); ctx.fill(); ctx.stroke();
    ctx.fillStyle = 'rgba(255,255,255,0.12)';
    ctx.beginPath(); ctx.arc(-a.r * 0.3, -a.r * 0.3, a.r * 0.25, 0, TAU); ctx.fill();
    ctx.restore();
  }

  // Particles.
  for (const p of Game.particles) {
    ctx.globalAlpha = clamp(p.life / p.max, 0, 1);
    ctx.fillStyle = p.color;
    ctx.beginPath(); ctx.arc(p.x, p.y, p.r, 0, TAU); ctx.fill();
  }
  ctx.globalAlpha = 1;

  // Floating score popups.
  for (const f of Game.floats) {
    ctx.globalAlpha = clamp(f.life, 0, 1);
    ctx.fillStyle = f.color;
    ctx.font = 'bold 16px "Segoe UI", sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText(f.text, f.x, f.y);
  }
  ctx.globalAlpha = 1;

  // The ship.
  drawShip();

  ctx.restore();

  // Damage vignette.
  if (Game.damageFlash > 0) {
    const g = ctx.createRadialGradient(VIEW_W / 2, VIEW_H / 2, VIEW_H * 0.3, VIEW_W / 2, VIEW_H / 2, VIEW_H * 0.75);
    g.addColorStop(0, 'rgba(255,40,30,0)');
    g.addColorStop(1, `rgba(255,40,30,${0.5 * Game.damageFlash})`);
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, VIEW_W, VIEW_H);
  }
}

function drawShip() {
  const s = Game.ship;
  ctx.save();
  ctx.translate(s.x, s.y);
  ctx.rotate(s.angle + Math.PI / 2);
  // Engine flame.
  if (Game.thrusting && Game.state === 'playing') {
    const fl = 16 + Math.random() * 12;
    const g = ctx.createLinearGradient(0, 10, 0, 10 + fl);
    g.addColorStop(0, 'rgba(255,220,120,0.95)');
    g.addColorStop(1, 'rgba(255,90,40,0)');
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.moveTo(-6, 10); ctx.lineTo(0, 10 + fl); ctx.lineTo(6, 10);
    ctx.closePath(); ctx.fill();
  }
  // Hull: sleek survey dart.
  ctx.fillStyle = '#dfe8ff';
  ctx.beginPath();
  ctx.moveTo(0, -18); ctx.lineTo(11, 12); ctx.lineTo(4, 8); ctx.lineTo(0, 12); ctx.lineTo(-4, 8); ctx.lineTo(-11, 12);
  ctx.closePath(); ctx.fill();
  ctx.fillStyle = '#3f8cff';
  ctx.beginPath();
  ctx.moveTo(0, -12); ctx.lineTo(5, 6); ctx.lineTo(-5, 6);
  ctx.closePath(); ctx.fill();
  ctx.fillStyle = '#0b1020';
  ctx.beginPath(); ctx.arc(0, -4, 3.4, 0, TAU); ctx.fill();
  ctx.fillStyle = '#7fd4ff';
  ctx.beginPath(); ctx.arc(0, -4, 1.8, 0, TAU); ctx.fill();
  ctx.restore();
}

// ---------------------------------------------------------------- HUD
function bar(x, y, w, h, frac, color, label) {
  ctx.fillStyle = 'rgba(4,8,18,0.72)';
  ctx.fillRect(x, y, w, h);
  ctx.fillStyle = color;
  ctx.fillRect(x + 2, y + 2, (w - 4) * clamp(frac, 0, 1), h - 4);
  ctx.strokeStyle = 'rgba(223,232,255,0.35)';
  ctx.lineWidth = 1;
  ctx.strokeRect(x + 0.5, y + 0.5, w, h);
  ctx.fillStyle = '#e8ecff';
  ctx.font = '600 12px "Segoe UI", sans-serif';
  ctx.textAlign = 'left';
  ctx.fillText(label, x + 6, y + h - 5);
}

function drawHUD() {
  // Top-left panel.
  ctx.fillStyle = 'rgba(4,8,18,0.66)';
  ctx.fillRect(14, 14, 300, 132);
  ctx.strokeStyle = 'rgba(127,212,255,0.35)';
  ctx.strokeRect(14.5, 14.5, 300, 132);
  ctx.fillStyle = '#ffd76a';
  ctx.font = 'bold 22px "Segoe UI", sans-serif';
  ctx.textAlign = 'left';
  ctx.fillText('SCORE ' + Game.score.toLocaleString('en-US'), 26, 44);
  ctx.fillStyle = '#9fb2d8';
  ctx.font = '13px "Segoe UI", sans-serif';
  ctx.fillText('Beacons  ' + Game.beaconsScanned() + ' / 6      Crystals  ' + Game.crystalsGot + ' / 14', 26, 66);
  ctx.fillText('Time  ' + Game.fmtTime(Game.elapsed) + '      ' + Game.currentSystem().name, 26, 86);
  bar(26, 100, 130, 16, Game.hull / 100, Game.hull < 30 ? '#ff5a4d' : '#5ce08a', 'HULL ' + Math.ceil(Game.hull));
  bar(168, 100, 130, 16, Game.fuel / 100, Game.fuel < 25 ? '#ff9a4d' : '#7fd4ff', 'FUEL ' + Math.ceil(Game.fuel));
  ctx.fillStyle = '#9fb2d8';
  ctx.font = '12px "Segoe UI", sans-serif';
  ctx.fillText('Objective: scan 6 beacons, then dock home', 26, 136);

  // Minimap (top-right).
  const mw = 210, mh = 140, mx = VIEW_W - mw - 16, my = 16;
  ctx.fillStyle = 'rgba(4,8,18,0.66)';
  ctx.fillRect(mx, my, mw, mh);
  ctx.strokeStyle = 'rgba(127,212,255,0.35)';
  ctx.strokeRect(mx + 0.5, my + 0.5, mw, mh);
  const sx = mw / WORLD_W, sy = mh / WORLD_H;
  for (const s of SYSTEMS) {
    ctx.fillStyle = s.color;
    ctx.beginPath(); ctx.arc(mx + s.x * sx, my + s.y * sy, 4, 0, TAU); ctx.fill();
  }
  ctx.fillStyle = '#ffd76a';
  ctx.fillRect(mx + STATION.x * sx - 3, my + STATION.y * sy - 3, 6, 6);
  for (const b of Game.world.beacons) {
    ctx.fillStyle = b.scanned ? '#8dff9a' : '#ffd76a';
    ctx.beginPath(); ctx.arc(mx + b.x * sx, my + b.y * sy, b.scanned ? 2 : 3, 0, TAU); ctx.fill();
  }
  for (const g of GATES) {
    ctx.strokeStyle = '#b9c4ff';
    ctx.beginPath(); ctx.arc(mx + g.x * sx, my + g.y * sy, 4, 0, TAU); ctx.stroke();
  }
  // Viewport + ship dot.
  ctx.strokeStyle = 'rgba(223,232,255,0.4)';
  ctx.strokeRect(mx + Game.cam.x * sx, my + Game.cam.y * sy, VIEW_W * sx, VIEW_H * sy);
  ctx.fillStyle = '#ffffff';
  ctx.beginPath(); ctx.arc(mx + Game.ship.x * sx, my + Game.ship.y * sy, 3, 0, TAU); ctx.fill();

  // Dock progress ring around the ship.
  if (Game.dockTimer > 0) {
    const sx = Game.ship.x - Game.cam.x, sy = Game.ship.y - Game.cam.y;
    ctx.strokeStyle = '#8dff9a';
    ctx.lineWidth = 5;
    ctx.beginPath();
    ctx.arc(sx, sy, 34, -Math.PI / 2, -Math.PI / 2 + (Game.dockTimer / 1.2) * TAU);
    ctx.stroke();
    ctx.fillStyle = '#8dff9a';
    ctx.font = 'bold 14px "Segoe UI", sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('DOCKING…', sx, sy - 48);
  }

  // Toast messages (bottom-center).
  ctx.textAlign = 'center';
  let yy = VIEW_H - 52;
  for (let i = Game.messages.length - 1; i >= 0; i--) {
    const m = Game.messages[i];
    ctx.fillStyle = 'rgba(4,8,18,0.66)';
    const w = ctx.measureText(m.text).width + 28;
    ctx.fillRect(VIEW_W / 2 - w / 2, yy - 18, w, 26);
    ctx.fillStyle = '#ffd76a';
    ctx.font = '600 14px "Segoe UI", sans-serif';
    ctx.fillText(m.text, VIEW_W / 2, yy);
    yy -= 32;
  }
  if (Game.muted) {
    ctx.fillStyle = '#9fb2d8';
    ctx.font = '12px "Segoe UI", sans-serif';
    ctx.textAlign = 'right';
    ctx.fillText('muted (M)', VIEW_W - 18, VIEW_H - 16);
  }
}

function overlay(title, lines, accent) {
  ctx.fillStyle = 'rgba(3,5,12,0.72)';
  ctx.fillRect(0, 0, VIEW_W, VIEW_H);
  ctx.textAlign = 'center';
  ctx.fillStyle = accent || '#ffd76a';
  ctx.font = 'bold 54px "Segoe UI", sans-serif';
  ctx.fillText(title, VIEW_W / 2, VIEW_H / 2 - 96);
  ctx.fillStyle = '#e8ecff';
  ctx.font = '20px "Segoe UI", sans-serif';
  lines.forEach((ln, i) => ctx.fillText(ln, VIEW_W / 2, VIEW_H / 2 - 44 + i * 32));
  ctx.fillStyle = '#9fb2d8';
  ctx.font = '16px "Segoe UI", sans-serif';
  ctx.fillText('Press Enter or click to fly  ·  R to restart', VIEW_W / 2, VIEW_H / 2 - 44 + lines.length * 32 + 36);
}

function drawOverlays() {
  if (Game.state === 'title') {
    overlay('STARWRIGHT', [
      'Deep-field survey of three star systems.',
      'Scan all 6 beacons, gather aether crystals,',
      'watch your fuel and hull — then dock home.',
      '',
      'WASD / arrows to fly · Shift to boost · Space to brake',
      'Mouse hold steers toward the cursor · Warp gates jump systems',
    ], '#ffd76a');
  } else if (Game.state === 'paused') {
    overlay('PAUSED', ['The survey waits. P to resume.'], '#7fd4ff');
  } else if (Game.state === 'won') {
    overlay('SURVEY COMPLETE', [
      `Final score  ${Game.score.toLocaleString('en-US')}   ·   Time  ${Game.fmtTime(Game.elapsed)}`,
      `Beacons 6 / 6   ·   Crystals ${Game.crystalsGot} / 14   ·   Hull ${Math.ceil(Game.hull)}%`,
      'The Kestrel docks at Wayfarer Anchorage. The charts are yours.',
    ], '#8dff9a');
  } else if (Game.state === 'lost') {
    overlay('SHIP LOST', [
      'The Kestrel broke apart among the rocks.',
      `Score  ${Game.score.toLocaleString('en-US')}   ·   Beacons ${Game.beaconsScanned()} / 6`,
      'Press R to launch a fresh survey.',
    ], '#ff5a4d');
  }
}

// ---------------------------------------------------------------- shots
// Deterministic scenes for screenshots: ?shot=cover|survey|belt|station
function stageShot(kind) {
  const rng = mulberry32(kind === 'cover' ? 41 : kind === 'survey' ? 97 : kind === 'belt' ? 153 : 211);
  Game.world = buildWorld(rng);
  Game.nebulae = buildStarfield(rng);
  Game.state = 'playing';
  Game.messages = [];
  Game.floats = [];
  if (kind === 'cover') {
    Game.ship = { x: 1250, y: 620, vx: 60, vy: -20, angle: -0.6, r: 14 };
    Game.score = 1250; Game.crystalsGot = 5; Game.fuel = 78; Game.hull = 92; Game.elapsed = 212;
    Game.world.beacons[0].scanned = true; Game.world.beacons[0].progress = 1;
    Game.world.beacons[1].progress = 0.6;
    Game.cam.x = clamp(Game.ship.x - VIEW_W / 2, 0, WORLD_W - VIEW_W);
    Game.cam.y = clamp(Game.ship.y - VIEW_H / 2, 0, WORLD_H - VIEW_H);
    Game.say('Beacon 1 of 6 scanned. Two more in Ember Reach.', 99);
  } else if (kind === 'survey') {
    Game.ship = { x: 3450, y: 950, vx: -30, vy: -20, angle: -2.2, r: 14 };
    Game.score = 3400; Game.crystalsGot = 9; Game.fuel = 64; Game.hull = 81; Game.elapsed = 486;
    Game.world.beacons[0].scanned = true; Game.world.beacons[1].scanned = true;
    Game.world.beacons[2].scanned = true; Game.world.beacons[3].progress = 0.75;
    Game.cam.x = clamp(Game.ship.x - VIEW_W / 2, 0, WORLD_W - VIEW_W);
    Game.cam.y = clamp(Game.ship.y - VIEW_H / 2, 0, WORLD_H - VIEW_H);
    Game.say('Scanning beacon… hold position.', 99);
  } else if (kind === 'belt') {
    Game.ship = { x: 5700, y: 3200, vx: -90, vy: 40, angle: 2.6, r: 14 };
    Game.score = 5100; Game.crystalsGot = 12; Game.fuel = 41; Game.hull = 58; Game.elapsed = 733;
    for (let i = 0; i < 5; i++) Game.world.beacons[i].scanned = true;
    Game.cam.x = clamp(Game.ship.x - VIEW_W / 2, 0, WORLD_W - VIEW_W);
    Game.cam.y = clamp(Game.ship.y - VIEW_H / 2, 0, WORLD_H - VIEW_H);
    Game.say('Asteroid belt — hull at 58%. Thread carefully.', 99);
  } else { // station
    Game.ship = { x: 800, y: 1600, vx: -18, vy: 6, angle: Math.PI, r: 14 };
    Game.score = 8750; Game.crystalsGot = 14; Game.fuel = 88; Game.hull = 96; Game.elapsed = 941;
    for (const b of Game.world.beacons) b.scanned = true;
    Game.dockTimer = 0.7;
    Game.cam.x = clamp(Game.ship.x - VIEW_W / 2, 0, WORLD_W - VIEW_W);
    Game.cam.y = clamp(Game.ship.y - VIEW_H / 2, 0, WORLD_H - VIEW_H);
    Game.say('All beacons scanned! Dock at Wayfarer Anchorage to finish.', 99);
  }
  Game.thrusting = true;
  Game.burst(Game.ship.x, Game.ship.y, 12, '#ffb35c', 120);
}

// ---------------------------------------------------------------- loop
let last = performance.now();
function frame(now) {
  const dt = Math.min(0.05, (now - last) / 1000 || 0.016);
  last = now;
  if (Game.state === 'playing') Game.update(dt);
  else Game.time += dt;
  drawBackground();
  drawWorld();
  drawHUD();
  drawOverlays();
  requestAnimationFrame(frame);
}

// Boot.
(function boot() {
  const params = new URLSearchParams(location.search);
  const shot = params.get('shot');
  Game.reset();
  if (shot) {
    Game.shotMode = shot;
    stageShot(shot);
    // Keep the scene alive without player input: gentle drift only.
    Game.state = 'playing';
  }
  requestAnimationFrame(frame);
})();
