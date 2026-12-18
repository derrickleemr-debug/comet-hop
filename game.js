// Comet Hop: tap to launch your comet off its orbit and catch the next planet's orbit ring.
(() => {
'use strict';

// ---------- canvas & scaling ----------
const canvas = document.getElementById('game');
const ctx = canvas.getContext('2d');
const VIEW_H = 960;            // logical height; logical width follows the screen's aspect ratio
const FLY_SPEED = 620;
const SAVE_KEY = 'comethop.save.v1';

let W = 540, H = VIEW_H, scale = 1, dpr = 1;
function resize() {
  dpr = Math.min(window.devicePixelRatio || 1, 2);
  const cw = window.innerWidth, ch = window.innerHeight;
  canvas.width = Math.max(1, Math.round(cw * dpr));
  canvas.height = Math.max(1, Math.round(ch * dpr));
  scale = canvas.height / VIEW_H;
  W = canvas.width / scale;
  H = VIEW_H;
}
window.addEventListener('resize', resize);
resize();

const rand = (a, b) => a + Math.random() * (b - a);
const lerp = (a, b, t) => a + (b - a) * t;
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const fieldW = () => Math.min(560, W - 60);   // planets live in a centered band
const sx = x => W / 2 + x;                    // field x -> screen x

// ---------- save ----------
const save = { best: 0, coins: 0, muted: false, skins: ['comet'], skin: 'comet', runs: 0 };
function loadSave() {
  try { const raw = Portal.getItem(SAVE_KEY); if (raw) Object.assign(save, JSON.parse(raw)); } catch (e) { /* fresh save */ }
  if (!Array.isArray(save.skins) || !save.skins.includes('comet')) save.skins = ['comet'];
  if (!SKINS.some(s => s.id === save.skin && save.skins.includes(s.id))) save.skin = 'comet';
}

// ---------- skins ----------
// hue < 0 means "rainbow": the colour cycles over time.
const SKINS = [
  { id: 'comet',  name: 'Comet',  price: 0,   core: '#ffffff', hue: 190 },
  { id: 'ember',  name: 'Ember',  price: 30,  core: '#fff1d6', hue: 22 },
  { id: 'lime',   name: 'Lime',   price: 60,  core: '#f2ffe0', hue: 105 },
  { id: 'nova',   name: 'Nova',   price: 100, core: '#ffe6f6', hue: 320 },
  { id: 'void',   name: 'Void',   price: 160, core: '#2a1450', hue: 270 },
  { id: 'gold',   name: 'Gold',   price: 250, core: '#fff6c8', hue: 46 },
  { id: 'ice',    name: 'Glacier', price: 350, core: '#e8fbff', hue: 200, sparkle: true },
  { id: 'rainbow', name: 'Rainbow', price: 500, core: '#ffffff', hue: -1 },
];
const skinById = id => SKINS.find(s => s.id === id) || SKINS[0];
const skinHue = (sk, offset = 0) => sk.hue < 0 ? (S.t * 140 + offset) % 360 : sk.hue;
function writeSave() { Portal.setItem(SAVE_KEY, JSON.stringify(save)); }

// ---------- sound (synthesized, no files) ----------
let adActive = false;
const Sound = {
  ac: null, master: null,
  unlock() {
    if (this.ac) { if (this.ac.state === 'suspended') this.ac.resume(); return; }
    try {
      this.ac = new (window.AudioContext || window.webkitAudioContext)();
      this.master = this.ac.createGain();
      this.master.connect(this.ac.destination);
      this.apply();
    } catch (e) { this.ac = null; }
  },
  silent() { return save.muted || adActive || Portal.portalMuted; },
  apply() { if (this.master) this.master.gain.value = this.silent() ? 0 : 0.5; },
  tone(f, dur = 0.12, type = 'sine', vol = 0.3, f2 = 0) {
    if (!this.ac || this.silent()) return;
    const t = this.ac.currentTime;
    const o = this.ac.createOscillator(), g = this.ac.createGain();
    o.type = type;
    o.frequency.setValueAtTime(f, t);
    if (f2) o.frequency.exponentialRampToValueAtTime(f2, t + dur);
    g.gain.setValueAtTime(vol, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + dur);
    o.connect(g); g.connect(this.master);
    o.start(t); o.stop(t + dur + 0.02);
  },
};
const SCALE = [0, 2, 4, 7, 9, 12, 14, 16, 19, 21, 24];
const sfx = {
  hop: () => Sound.tone(520, 0.12, 'triangle', 0.22, 900),
  land: n => Sound.tone(392 * Math.pow(2, SCALE[n % SCALE.length] / 12), 0.18, 'sine', 0.3),
  coin: () => { Sound.tone(1320, 0.07, 'square', 0.1); setTimeout(() => Sound.tone(1760, 0.1, 'square', 0.08), 60); },
  die: () => Sound.tone(320, 0.6, 'sawtooth', 0.22, 50),
  click: () => Sound.tone(700, 0.05, 'triangle', 0.15),
  perfect: n => {
    const f = 523 * Math.pow(2, SCALE[Math.min(n, SCALE.length - 1)] / 12);
    Sound.tone(f, 0.16, 'triangle', 0.25);
    setTimeout(() => Sound.tone(f * 1.5, 0.22, 'sine', 0.22), 70);
  },
  buy: () => { Sound.tone(660, 0.08, 'square', 0.12); setTimeout(() => Sound.tone(990, 0.08, 'square', 0.12), 80); setTimeout(() => Sound.tone(1320, 0.16, 'square', 0.1), 160); },
  nope: () => Sound.tone(180, 0.15, 'square', 0.12),
};

// ---------- world ----------
const bgStars = Array.from({ length: 150 }, () => ({
  x: Math.random(), y: Math.random() * VIEW_H, z: rand(0.04, 0.3), s: Math.random() < 0.15 ? 2.2 : 1.2, tw: rand(0, 6.28),
}));

const S = {
  mode: 'title',          // title | play | dead
  t: 0, score: 0, runCoins: 0,
  planets: [], stars: [], parts: [], texts: [],
  player: null, camY: 0, shake: 0, flyT: 0, deadT: 0,
  continued: false, newBest: false, busy: false,
  streak: 0, trailAcc: 0, prevMode: 'title', shopMsg: '', shopMsgT: 0,
};
let nextIdx = 0;

function difficulty(idx) { return clamp(idx / 45, 0, 1); }

function makePlanet(idx, y) {
  const d = difficulty(idx);
  const r = idx === 0 ? 40 : rand(25, 34) - d * 7;
  const orbit = r + (idx === 0 ? 54 : lerp(52, 38, d));
  const lim = Math.max(0, fieldW() / 2 - orbit);
  const p = {
    idx, y, r, orbit,
    x: idx === 0 ? 0 : rand(-lim, lim),
    speed: (1.55 + d * 1.6) * rand(0.9, 1.12),
    move: null,
    hue: (idx * 47 + 200) % 360,
    spin: rand(0, 6.28),
    ring: Math.random() < 0.3,
  };
  if (idx > 6 && lim > 40 && Math.random() < 0.12 + d * 0.4) {
    p.move = { amp: rand(40, lim), spd: rand(0.5, 0.9 + d), ph: rand(0, 6.28) };
  }
  return p;
}

function ensurePlanets() {
  for (;;) {
    const last = S.planets[S.planets.length - 1];
    if (last && last.y < S.camY - H * 0.7) break;
    const idx = nextIdx++;
    const d = difficulty(idx);
    const y = last ? last.y - (rand(240, 300) + d * 70) : 0;
    const p = makePlanet(idx, y);
    if (last && idx > 1 && Math.random() < 0.6) {
      const t = rand(0.35, 0.65), hw = fieldW() / 2 - 24;
      S.stars.push({ x: clamp(lerp(last.x, p.x, t) + rand(-70, 70), -hw, hw), y: lerp(last.y, p.y, t), a: rand(0, 6), got: false });
    }
    S.planets.push(p);
  }
  const bottom = S.camY + H + 220;
  const keep = S.player && S.player.p;
  S.planets = S.planets.filter(p => p.y < bottom || p === keep);
  S.stars = S.stars.filter(s => !s.got && s.y < bottom);
}

function newRun() {
  S.planets = []; S.stars = []; S.parts = []; S.texts = [];
  nextIdx = 0;
  S.score = 0; S.runCoins = 0; S.continued = false; S.newBest = false; S.flyT = 0; S.streak = 0;
  S.camY = -H * 0.66;
  S.player = null;
  ensurePlanets();
  const p0 = S.planets[0];
  S.player = { state: 'orbit', p: p0, a: -Math.PI / 2, dir: 1, x: 0, y: 0, vx: 0, vy: 0, maxIdx: 0 };
  placeOnOrbit();
}

function placeOnOrbit() {
  const pl = S.player;
  pl.x = pl.p.x + Math.cos(pl.a) * pl.p.orbit;
  pl.y = pl.p.y + Math.sin(pl.a) * pl.p.orbit;
}

// ---------- effects ----------
function burst(x, y, hue, n, spd = 260) {
  for (let i = 0; i < n; i++) {
    const a = rand(0, 6.28), v = rand(spd * 0.3, spd);
    S.parts.push({ x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v, life: rand(0.4, 0.9), max: 0.9, hue, size: rand(2, 5) });
  }
}
function floatText(x, y, txt, color = '#fff') { S.texts.push({ x, y, txt, color, life: 1 }); }

// ---------- actions ----------
function startPlay() {
  S.mode = 'play';
  Portal.gameplayStart();
}

function hop() {
  const pl = S.player;
  if (pl.state !== 'orbit') return;
  const tx = -Math.sin(pl.a) * pl.dir, ty = Math.cos(pl.a) * pl.dir;
  pl.vx = tx * FLY_SPEED; pl.vy = ty * FLY_SPEED;
  pl.state = 'fly'; S.flyT = 0;
  sfx.hop();
}

function capture(p, dx, dy) {
  const pl = S.player;
  const cross = dx * pl.vy - dy * pl.vx;
  // how close the flight line passed to the planet's centre: small = "perfect" catch
  const miss = Math.abs(cross) / FLY_SPEED;
  // which way round to orbit so the motion carries on smoothly
  pl.dir = cross >= 0 ? 1 : -1;
  pl.a = Math.atan2(dy, dx);
  pl.p = p; pl.state = 'orbit';
  placeOnOrbit();
  if (p.idx > pl.maxIdx) {
    const gain = p.idx - pl.maxIdx;
    pl.maxIdx = p.idx;
    const perfect = miss < p.orbit * 0.32;
    S.streak = perfect ? S.streak + 1 : 0;
    const bonus = perfect ? 1 : 0;
    S.score += gain + bonus;
    const ty = p.y - p.orbit - 24;
    if (perfect) {
      floatText(p.x, ty, S.streak > 1 ? `PERFECT x${S.streak}` : 'PERFECT +2', '#7ff');
      if (S.streak >= 3) { save.coins++; S.runCoins++; floatText(p.x, ty - 38, '+★', '#ffd54a'); }
      sfx.perfect(S.streak);
    } else {
      floatText(p.x, ty, gain > 1 ? `SKIP +${gain}` : '+1', gain > 1 ? '#ffd54a' : '#fff');
      sfx.land(S.score);
    }
    burst(pl.x, pl.y, p.hue, perfect ? 30 : gain > 1 ? 26 : 12, perfect ? 280 : 200);
    if (perfect) S.ringFx = { p, t: 0 };
    if (Math.floor(S.score / 10) > Math.floor((S.score - gain - bonus) / 10)) {
      Portal.happy();
      floatText(p.x, p.y + p.orbit + 44, `${Math.floor(S.score / 10) * 10}!`, '#7cf');
    }
  } else {
    sfx.land(0);
  }
}

function die() {
  const pl = S.player;
  S.mode = 'dead'; S.deadT = 0; S.shake = 0.45;
  burst(pl.x, pl.y, 190, 40, 380);
  sfx.die();
  Portal.gameplayStop();
  save.runs++;
  if (S.score > save.best) { save.best = S.score; S.newBest = true; }
  writeSave();
}

async function doContinue() {
  if (S.busy || S.continued) return;
  S.busy = true;
  const ok = await Portal.rewarded();
  S.busy = false;
  if (!ok) { S.shopMsg = 'No ad available right now'; S.shopMsgT = 2.5; return; }
  S.continued = true;
  const pl = S.player;
  pl.state = 'orbit';
  placeOnOrbit();
  S.flyT = 0;
  floatText(pl.p.x, pl.p.y - pl.p.orbit - 20, 'Second chance!', '#8f8');
  startPlay();
}

async function doRetry() {
  if (S.busy) return;
  S.busy = true;
  await Portal.midgame();
  S.busy = false;
  newRun();
  S.mode = 'title';   // the next tap starts play, same as the first run
}

function press() {
  if (S.mode === 'title') { startPlay(); hop(); }
  else if (S.mode === 'play') hop();
  else if (S.mode === 'dead' && S.deadT > 0.7) doRetry();
}

// ---------- update ----------
function update(dt) {
  S.t += dt;
  for (const p of S.planets) {
    if (p.move) p.x = p.move.amp * Math.sin(S.t * p.move.spd + p.move.ph);
    p.spin += dt * 0.4;
  }
  const pl = S.player;

  if (S.mode === 'title' || S.mode === 'play') {
    if (pl.state === 'orbit') {
      pl.a += pl.dir * pl.p.speed * dt;
      placeOnOrbit();
    } else {
      pl.x += pl.vx * dt; pl.y += pl.vy * dt; S.flyT += dt;
      for (const p of S.planets) {
        if (p === pl.p) continue;
        const dx = pl.x - p.x, dy = pl.y - p.y;
        if (dx * dx + dy * dy <= p.orbit * p.orbit) { capture(p, dx, dy); break; }
      }
      if (pl.state === 'fly' && (Math.abs(pl.x) > W / 2 + 30 || pl.y - S.camY > H + 40 || S.flyT > 2.4)) die();
    }
    for (const s of S.stars) {
      if (s.got) continue;
      const dx = pl.x - s.x, dy = pl.y - s.y;
      if (dx * dx + dy * dy < 30 * 30) {
        s.got = true; save.coins++; S.runCoins++;
        burst(s.x, s.y, 48, 14, 180); sfx.coin();
        floatText(s.x, s.y - 20, '+★', '#ffd54a');
      }
    }
    // trail: a fixed number of particles per second, whatever the refresh rate
    S.trailAcc += dt * 55;
    const sk = skinById(save.skin);
    while (S.trailAcc >= 1) {
      S.trailAcc -= 1;
      S.parts.push({ x: pl.x + rand(-3, 3), y: pl.y + rand(-3, 3), vx: rand(-20, 20), vy: rand(-20, 20),
        life: 0.45, max: 0.45, hue: skinHue(sk, rand(0, 40)), size: rand(3, 6), spark: sk.sparkle && Math.random() < 0.3 });
    }
  } else if (S.mode === 'dead') {
    S.deadT += dt;
  }

  // camera: keep the current planet low on screen; follow a comet that flies high
  let target = pl.p.y - H * 0.66;
  if (pl.state === 'fly' && S.mode === 'play') target = Math.min(target, pl.y - H * 0.45);
  S.camY = lerp(S.camY, target, 1 - Math.exp(-dt * 4.5));
  ensurePlanets();

  const damp = Math.pow(0.96, dt * 60);
  for (const p of S.parts) { p.x += p.vx * dt; p.y += p.vy * dt; p.vx *= damp; p.vy *= damp; p.life -= dt; }
  if (S.ringFx) { S.ringFx.t += dt; if (S.ringFx.t > 0.5) S.ringFx = null; }
  if (S.shopMsgT > 0) S.shopMsgT -= dt;
  S.parts = S.parts.filter(p => p.life > 0);
  for (const t of S.texts) { t.y -= 40 * dt; t.life -= dt * 0.9; }
  S.texts = S.texts.filter(t => t.life > 0);
  for (const s of S.stars) s.a += dt * 2;
  S.shake = Math.max(0, S.shake - dt);
}

// ---------- drawing helpers ----------
let buttons = [];
function rr(x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath();
}
function text(str, x, y, size, color = '#fff', align = 'center', weight = '800') {
  ctx.font = `${weight} ${size}px system-ui, -apple-system, "Segoe UI", sans-serif`;
  ctx.textAlign = align; ctx.textBaseline = 'middle';
  ctx.fillStyle = color; ctx.fillText(str, x, y);
}
function button(x, y, w, h, label, color, cb, size = 30) {
  rr(x, y + 6, w, h, 18); ctx.fillStyle = 'rgba(0,0,0,0.35)'; ctx.fill();
  rr(x, y, w, h, 18); ctx.fillStyle = color; ctx.fill();
  text(label, x + w / 2, y + h / 2 + 1, size);
  buttons.push({ x, y, w, h, cb });
}
function starPath(x, y, R, a) {
  ctx.beginPath();
  for (let i = 0; i < 10; i++) {
    const rad = i % 2 ? R * 0.45 : R, ang = a + i * Math.PI / 5 - Math.PI / 2;
    ctx.lineTo(x + Math.cos(ang) * rad, y + Math.sin(ang) * rad);
  }
  ctx.closePath();
}

// ---------- render ----------
function render() {
  buttons = [];
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  const g = ctx.createLinearGradient(0, 0, 0, canvas.height);
  g.addColorStop(0, '#070920'); g.addColorStop(1, '#1d1040');
  ctx.fillStyle = g; ctx.fillRect(0, 0, canvas.width, canvas.height);

  const sh = S.shake * 22;
  ctx.setTransform(scale, 0, 0, scale, rand(-sh, sh) * scale, rand(-sh, sh) * scale);

  // parallax background stars
  for (const s of bgStars) {
    const y = (((s.y - S.camY * s.z) % H) + H) % H;
    ctx.globalAlpha = 0.45 + 0.4 * Math.sin(S.t * 2 + s.tw);
    ctx.fillStyle = '#cfe0ff';
    ctx.fillRect(s.x * W, y, s.s, s.s);
  }
  ctx.globalAlpha = 1;

  drawWorld();
  ctx.setTransform(scale, 0, 0, scale, 0, 0);
  drawTutorial();
  drawHUD();
  if (S.mode === 'title') drawTitle();
  if (S.mode === 'dead' && S.deadT > 0.7) drawGameOver();
  if (S.mode === 'shop') { buttons = []; drawShop(); }
  if (adActive) { ctx.fillStyle = 'rgba(0,0,0,0.6)'; ctx.fillRect(0, 0, W, H); text('Ad playing…', W / 2, H / 2, 32); }
  else if (S.busy) { ctx.fillStyle = 'rgba(0,0,0,0.45)'; ctx.fillRect(0, 0, W, H); text('Loading ad…', W / 2, H / 2, 32); }
}

function drawWorld() {
  const cy = y => y - S.camY;
  const pl = S.player;

  for (const p of S.planets) {
    const X = sx(p.x), Y = cy(p.y);
    if (Y < -200 || Y > H + 200) continue;
    const active = pl.p === p;
    // orbit ring
    ctx.save();
    ctx.setLineDash([7, 11]);
    ctx.lineDashOffset = -S.t * 24;
    ctx.lineWidth = active ? 3 : 2;
    ctx.strokeStyle = active ? 'rgba(255,255,255,0.6)' : `hsla(${p.hue},90%,75%,0.35)`;
    ctx.beginPath(); ctx.arc(X, Y, p.orbit, 0, 6.283); ctx.stroke();
    ctx.restore();
    // glow
    const gl = ctx.createRadialGradient(X, Y, p.r * 0.6, X, Y, p.r * 2);
    gl.addColorStop(0, `hsla(${p.hue},90%,60%,0.35)`); gl.addColorStop(1, `hsla(${p.hue},90%,60%,0)`);
    ctx.fillStyle = gl; ctx.beginPath(); ctx.arc(X, Y, p.r * 2, 0, 6.283); ctx.fill();
    // body
    const bd = ctx.createRadialGradient(X - p.r * 0.4, Y - p.r * 0.4, p.r * 0.1, X, Y, p.r);
    bd.addColorStop(0, `hsl(${p.hue},85%,72%)`); bd.addColorStop(1, `hsl(${p.hue},70%,38%)`);
    ctx.fillStyle = bd; ctx.beginPath(); ctx.arc(X, Y, p.r, 0, 6.283); ctx.fill();
    // craters
    ctx.fillStyle = `hsla(${p.hue},60%,25%,0.35)`;
    for (let i = 0; i < 3; i++) {
      const a = p.spin + i * 2.1, d = p.r * (0.35 + i * 0.12);
      const cx = X + Math.cos(a) * d, cyy = Y + Math.sin(a) * d * 0.6;
      ctx.beginPath(); ctx.arc(cx, cyy, p.r * (0.16 - i * 0.03), 0, 6.283); ctx.fill();
    }
    if (p.ring) {
      ctx.strokeStyle = `hsla(${(p.hue + 60) % 360},80%,80%,0.7)`; ctx.lineWidth = 3;
      ctx.beginPath(); ctx.ellipse(X, Y, p.r * 1.6, p.r * 0.45, -0.35, 0, 6.283); ctx.stroke();
    }
  }

  // collectible stars
  for (const s of S.stars) {
    if (s.got) continue;
    const X = sx(s.x), Y = cy(s.y);
    if (Y < -40 || Y > H + 40) continue;
    const gl = ctx.createRadialGradient(X, Y, 2, X, Y, 26);
    gl.addColorStop(0, 'rgba(255,213,74,0.5)'); gl.addColorStop(1, 'rgba(255,213,74,0)');
    ctx.fillStyle = gl; ctx.beginPath(); ctx.arc(X, Y, 26, 0, 6.283); ctx.fill();
    starPath(X, Y, 14, s.a * 0.4); ctx.fillStyle = '#ffd54a'; ctx.fill();
  }

  // aim guide while orbiting
  if (pl.state === 'orbit' && S.mode !== 'dead') {
    const tx = -Math.sin(pl.a) * pl.dir, ty = Math.cos(pl.a) * pl.dir;
    const len = S.score < 3 ? 260 : S.score < 15 ? 150 : 90;
    for (let d = 24; d < len; d += 20) {
      ctx.globalAlpha = 0.55 * (1 - d / len);
      ctx.fillStyle = '#bff';
      ctx.beginPath(); ctx.arc(sx(pl.x + tx * d), cy(pl.y + ty * d), 3, 0, 6.283); ctx.fill();
    }
    ctx.globalAlpha = 1;
  }

  // particles
  ctx.globalCompositeOperation = 'lighter';
  for (const p of S.parts) {
    ctx.globalAlpha = clamp(p.life / p.max, 0, 1);
    if (p.spark) { ctx.fillStyle = '#fff'; ctx.fillRect(sx(p.x) - 1, cy(p.y) - p.size, 2, p.size * 2); ctx.fillRect(sx(p.x) - p.size, cy(p.y) - 1, p.size * 2, 2); continue; }
    ctx.fillStyle = `hsl(${p.hue},90%,65%)`;
    ctx.beginPath(); ctx.arc(sx(p.x), cy(p.y), p.size, 0, 6.283); ctx.fill();
  }
  ctx.globalAlpha = 1;
  ctx.globalCompositeOperation = 'source-over';

  // perfect-catch shockwave on the orbit ring
  if (S.ringFx) {
    const f = S.ringFx, k = f.t / 0.5;
    ctx.strokeStyle = `rgba(140,255,255,${1 - k})`; ctx.lineWidth = 6 * (1 - k) + 1;
    ctx.beginPath(); ctx.arc(sx(f.p.x), cy(f.p.y), f.p.orbit * (1 + k * 0.5), 0, 6.283); ctx.stroke();
  }

  // comet
  if (S.mode !== 'dead') drawComet(sx(pl.x), cy(pl.y), skinById(save.skin), 1);

  // floating texts
  for (const t of S.texts) {
    ctx.globalAlpha = clamp(t.life * 1.5, 0, 1);
    text(t.txt, sx(t.x), cy(t.y), 30, t.color);
  }
  ctx.globalAlpha = 1;
}

function drawComet(X, Y, sk, k) {
  const h = skinHue(sk);
  const gl = ctx.createRadialGradient(X, Y, 2 * k, X, Y, 26 * k);
  gl.addColorStop(0, `hsla(${h},95%,75%,0.95)`); gl.addColorStop(1, `hsla(${h},95%,70%,0)`);
  ctx.fillStyle = gl; ctx.beginPath(); ctx.arc(X, Y, 26 * k, 0, 6.283); ctx.fill();
  ctx.fillStyle = sk.core; ctx.beginPath(); ctx.arc(X, Y, 9 * k, 0, 6.283); ctx.fill();
  if (sk.id === 'void') { ctx.strokeStyle = `hsl(${h},90%,70%)`; ctx.lineWidth = 2 * k; ctx.stroke(); }
}

function drawHUD() {
  if (S.mode === 'play' || S.mode === 'dead') {
    ctx.save(); ctx.shadowColor = 'rgba(0,0,0,0.5)'; ctx.shadowBlur = 12;
    text(String(S.score), W / 2, 80, 72);
    ctx.restore();
    if (S.streak > 1 && S.mode === 'play') text(`streak x${S.streak}`, W / 2, 130, 26, '#7ff', 'center', '700');
  }
  starPath(40, 44, 15, 0); ctx.fillStyle = '#ffd54a'; ctx.fill();
  text(String(save.coins), 64, 46, 28, '#ffe9a8', 'left');
  // mute button
  const bx = W - 70, by = 16;
  rr(bx, by, 54, 54, 14); ctx.fillStyle = 'rgba(255,255,255,0.12)'; ctx.fill();
  drawSpeaker(bx + 27, by + 27, save.muted);
  buttons.push({ x: bx, y: by, w: 54, h: 54, cb: () => { save.muted = !save.muted; Sound.apply(); writeSave(); } });
}

function drawSpeaker(x, y, muted) {
  ctx.fillStyle = '#fff';
  ctx.beginPath();
  ctx.moveTo(x - 14, y - 6); ctx.lineTo(x - 6, y - 6); ctx.lineTo(x + 3, y - 14); ctx.lineTo(x + 3, y + 14);
  ctx.lineTo(x - 6, y + 6); ctx.lineTo(x - 14, y + 6); ctx.closePath(); ctx.fill();
  ctx.strokeStyle = '#fff'; ctx.lineWidth = 3;
  if (muted) {
    ctx.beginPath(); ctx.moveTo(x + 8, y - 7); ctx.lineTo(x + 18, y + 7); ctx.moveTo(x + 18, y - 7); ctx.lineTo(x + 8, y + 7); ctx.stroke();
  } else {
    ctx.beginPath(); ctx.arc(x + 4, y, 8, -0.9, 0.9); ctx.stroke();
    ctx.beginPath(); ctx.arc(x + 4, y, 14, -0.9, 0.9); ctx.stroke();
  }
}

function drawTitle() {
  const size = Math.min(84, W * 0.15);
  ctx.save(); ctx.shadowColor = 'rgba(120,220,255,0.8)'; ctx.shadowBlur = 24;
  text('COMET HOP', W / 2, H * 0.17, size);
  ctx.restore();
  text('Tap to launch. Catch the next orbit!', W / 2, H * 0.17 + size * 0.85, Math.min(28, W * 0.055), '#bcd', 'center', '600');
  button(W / 2 - 110, H * 0.79, 220, 62, '★  Skins', 'rgba(120,90,220,0.85)', openShop, 28);
  const pulse = 0.6 + 0.4 * Math.sin(S.t * 4);
  ctx.globalAlpha = pulse;
  text('TAP TO PLAY', W / 2, H * 0.895, 42, '#fff');
  ctx.globalAlpha = 1;
  if (save.best > 0) text(`Best ${save.best}`, W / 2, H * 0.95, 28, '#9ab', 'center', '700');
}

// first-run help: highlight the target until the player has scored once
function drawTutorial() {
  if (save.best > 0 || S.score > 0 || !(S.mode === 'title' || S.mode === 'play')) return;
  const pl = S.player;
  const next = S.planets.find(p => p.idx === pl.p.idx + 1);
  if (!next || pl.state !== 'orbit') return;
  const k = (S.t * 1.5) % 1;
  ctx.strokeStyle = `rgba(255,230,120,${0.9 * (1 - k)})`; ctx.lineWidth = 4;
  ctx.beginPath(); ctx.arc(sx(next.x), next.y - S.camY, next.orbit * (0.9 + k * 0.4), 0, 6.283); ctx.stroke();
  if (S.mode === 'play') {
    text('Tap when the dots point', W / 2, H * 0.86, 30, '#ffe9a8', 'center', '700');
    text('at the glowing ring!', W / 2, H * 0.86 + 38, 30, '#ffe9a8', 'center', '700');
  }
}

function drawGameOver() {
  ctx.fillStyle = 'rgba(5,6,20,0.55)'; ctx.fillRect(0, 0, W, H);
  const pw = Math.min(440, W - 40), ph = S.continued ? 470 : 560;
  const px = (W - pw) / 2, py = H * 0.5 - ph / 2;
  rr(px, py, pw, ph, 28); ctx.fillStyle = 'rgba(30,24,70,0.95)'; ctx.fill();
  ctx.strokeStyle = 'rgba(160,200,255,0.35)'; ctx.lineWidth = 2; ctx.stroke();
  text('LOST IN SPACE', W / 2, py + 52, 34, '#bcd');
  text(String(S.score), W / 2, py + 135, 96);
  text(S.newBest ? 'NEW BEST!' : `Best ${save.best}`, W / 2, py + 205, 28, S.newBest ? '#ffd54a' : '#9ab');
  if (S.shopMsgT > 0) text(S.shopMsg, W / 2, py + ph + 30, 26, '#ffb4a8', 'center', '700');
  const bw = pw - 70, bx = px + 35;
  let y = py + 250;
  if (!S.continued) {
    button(bx, y, bw, 76, Portal.adsOff ? '▶  Continue' : '▶  Continue (ad)', '#22a35a', doContinue);
    y += 96;
  }
  button(bx, y, bw, 76, '↻  Play again', '#3b5bdb', doRetry);
  y += 96;
  const nextSkin = SKINS.find(s => !save.skins.includes(s.id));
  const label = nextSkin && save.coins >= nextSkin.price ? '★  New skin ready!' : '★  Skins';
  button(bx, y, bw, 66, label, 'rgba(120,90,220,0.85)', openShop, 28);
}

// ---------- skin shop ----------
function openShop() { S.prevMode = S.mode; S.mode = 'shop'; }
function closeShop() { S.mode = S.prevMode; }

function pickSkin(sk) {
  if (save.skins.includes(sk.id)) { save.skin = sk.id; writeSave(); return; }
  if (save.coins >= sk.price) {
    save.coins -= sk.price; save.skins.push(sk.id); save.skin = sk.id; writeSave();
    sfx.buy(); S.shopMsg = `${sk.name} unlocked!`; S.shopMsgT = 2;
    Portal.happy();
  } else {
    sfx.nope(); S.shopMsg = `Need ${sk.price - save.coins} more ★`; S.shopMsgT = 2;
  }
}

async function freeCoins() {
  if (S.busy || Portal.adsOff) return;
  S.busy = true;
  const ok = await Portal.rewarded();
  S.busy = false;
  if (ok && Portal.adsOff) { S.shopMsg = 'No ads available right now'; S.shopMsgT = 2; }   // never free coins without an ad
  else if (ok) { save.coins += 25; writeSave(); sfx.buy(); S.shopMsg = '+25 ★'; S.shopMsgT = 2; }
  else { S.shopMsg = 'No ad available right now'; S.shopMsgT = 2; }
}

function drawShop() {
  ctx.fillStyle = 'rgba(5,6,20,0.88)'; ctx.fillRect(0, 0, W, H);
  text('SKINS', W / 2, 62, 52);
  starPath(W / 2 - 46, 118, 15, 0); ctx.fillStyle = '#ffd54a'; ctx.fill();
  text(String(save.coins), W / 2 - 22, 120, 32, '#ffe9a8', 'left');

  const cols = W >= 720 ? 4 : 2;
  const gap = 14, cw = Math.min(170, (Math.min(W, 760) - 40 - gap * (cols - 1)) / cols), ch = 132;
  const gx = (W - (cw * cols + gap * (cols - 1))) / 2, gy = 160;
  SKINS.forEach((sk, i) => {
    const x = gx + (i % cols) * (cw + gap), y = gy + Math.floor(i / cols) * (ch + gap);
    const owned = save.skins.includes(sk.id), on = save.skin === sk.id, afford = save.coins >= sk.price;
    rr(x, y, cw, ch, 18);
    ctx.fillStyle = on ? 'rgba(70,140,255,0.35)' : 'rgba(255,255,255,0.07)'; ctx.fill();
    ctx.strokeStyle = on ? '#7cf' : 'rgba(255,255,255,0.15)'; ctx.lineWidth = on ? 3 : 1.5; ctx.stroke();
    ctx.globalAlpha = owned || afford ? 1 : 0.45;
    drawComet(x + cw / 2, y + 44, sk, 1.3);
    text(sk.name, x + cw / 2, y + 88, 24, '#fff', 'center', '700');
    const tag = on ? 'Equipped' : owned ? 'Tap to use' : `★ ${sk.price}`;
    text(tag, x + cw / 2, y + 114, 22, on ? '#7cf' : owned ? '#9ab' : afford ? '#ffd54a' : '#a98', 'center', '700');
    ctx.globalAlpha = 1;
    buttons.push({ x, y, w: cw, h: ch, cb: () => pickSkin(sk) });
  });

  const rows = Math.ceil(SKINS.length / cols);
  let y = gy + rows * (ch + gap) + 10;
  const bw = Math.min(380, W - 60), bx = (W - bw) / 2;
  if (S.shopMsgT > 0) { ctx.globalAlpha = Math.min(1, S.shopMsgT * 2); text(S.shopMsg, W / 2, y + 8, 28, '#ffe9a8', 'center', '700'); ctx.globalAlpha = 1; }
  y += 34;
  if (!Portal.adsOff) { button(bx, y, bw, 66, '▶  +25 ★ (watch ad)', '#22a35a', freeCoins, 28); y += 84; }
  button(bx, y, bw, 66, 'Back', '#3b5bdb', closeShop, 28);
}

// ---------- input ----------
function toLogical(e) {
  const r = canvas.getBoundingClientRect();
  return { x: (e.clientX - r.left) / r.width * W, y: (e.clientY - r.top) / r.height * H };
}
canvas.addEventListener('pointerdown', e => {
  e.preventDefault();
  Sound.unlock();
  if (adActive || S.busy) return;
  const p = toLogical(e);
  for (const b of buttons) {
    if (p.x >= b.x && p.x <= b.x + b.w && p.y >= b.y && p.y <= b.y + b.h) { sfx.click(); b.cb(); return; }
  }
  if (S.mode === 'title' || S.mode === 'play') press();
});
window.addEventListener('keydown', e => {
  if (['Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Enter'].includes(e.code)) e.preventDefault();
  if (e.repeat || adActive || S.busy) return;
  if (S.mode === 'shop') { if (e.code === 'Escape') closeShop(); return; }
  if (e.code === 'Space' || e.code === 'Enter' || e.code === 'ArrowUp') { Sound.unlock(); press(); }
});
window.addEventListener('contextmenu', e => e.preventDefault());

// ---------- boot ----------
Portal.onAdStart = () => { adActive = true; Sound.apply(); };
Portal.onAdEnd = () => { adActive = false; Sound.apply(); };
Portal.onMuteChange = () => Sound.apply();

newRun();
let last = performance.now();
function frame(now) {
  const dt = Math.min((now - last) / 1000, 1 / 20);
  last = now;
  if (!window.__manual) {   // tools/media.html drives update/render itself when recording
    if (!adActive && !document.hidden) update(dt);
    render();
  }
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);

Portal.init().then(() => {
  loadSave();
  Sound.apply();
  Portal.loadingFinished();
});

// test hook for automated checks
window.__comet = { S, press, hop, save, update, render, doContinue, doRetry, openShop, pickSkin, SKINS, newRun, resize };
})();
