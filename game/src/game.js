// Inkbound Atlas — a cartographer's maze.
//
// You are mapping a place that refuses to exist until you draw it.
// Walking inks the corridors around you onto your atlas sheet (the
// minimap literally fills in). New ground drinks pen ink; ink wells
// refill it; a dry pen still walks, but the map stays blank and the
// score bleeds. Stamp the three coral atlas seals to unbar the brass
// gate, and mind the Smudge: it follows your wet ink and blots 25
// ink off the page when it touches you.
//
// Three seeded sheets, each bigger and hungrier than the last.
// Keyboard (WASD/arrows), mouse (click a corridor to pathfind there),
// dash on Shift, pause/restart/mute. No assets, no network: every
// pixel is drawn on canvas, every sound is a WebAudio blip.

const $ = (id) => document.getElementById(id);
const board = $("board"), bctx = board.getContext("2d");
const mini = $("minimap"), mctx = mini.getContext("2d");
const params = new URLSearchParams(location.search);

// ------------------------------------------------------------------ RNG
// Small deterministic PRNG so a seed always draws the same sheet —
// shareable runs, reproducible screenshots, fair retries.
function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ------------------------------------------------------------- the sheets
const SHEETS = [
  { name: "Sheet I · The Margin", done: "The Margin, inked.",
    cols: 23, rows: 15, braid: 0.16, wells: 3, smudgeEvery: 460,
    inkStart: 100, blurb: "A gentle first sheet — learn the pen." },
  { name: "Sheet II · The Fold", done: "The Fold, flattened.",
    cols: 27, rows: 17, braid: 0.11, wells: 4, smudgeEvery: 400,
    inkStart: 100, blurb: "Tighter folds. The Smudge is quicker here." },
  { name: "Sheet III · The Unmapped", done: "The Unmapped, mapped.",
    cols: 31, rows: 19, braid: 0.08, wells: 5, smudgeEvery: 350,
    inkStart: 110, blurb: "No one has finished this sheet. Yet." },
];

// ------------------------------------------------------------ maze making
// Recursive-backtracker perfect maze, then "braiding": knocking out a
// few extra walls so loops exist and the Smudge can be out-run around
// a corner instead of only down a dead end.
const DIRS = [
  { dx: 0, dy: -1, wall: 1, opp: 4 }, // N
  { dx: 1, dy: 0, wall: 2, opp: 8 },  // E
  { dx: 0, dy: 1, wall: 4, opp: 1 },  // S
  { dx: -1, dy: 0, wall: 8, opp: 2 }, // W
];

function makeMaze(cols, rows, braid, rng) {
  const walls = new Uint8Array(cols * rows).fill(15);
  const seen = new Uint8Array(cols * rows);
  const stack = [[0, rows - 1]];
  seen[(rows - 1) * cols] = 1;
  while (stack.length) {
    const [x, y] = stack[stack.length - 1];
    const options = DIRS.filter((d) => {
      const nx = x + d.dx, ny = y + d.dy;
      return nx >= 0 && ny >= 0 && nx < cols && ny < rows && !seen[ny * cols + nx];
    });
    if (!options.length) { stack.pop(); continue; }
    const d = options[Math.floor(rng() * options.length)];
    const nx = x + d.dx, ny = y + d.dy;
    walls[y * cols + x] &= ~d.wall;
    walls[ny * cols + nx] &= ~d.opp;
    seen[ny * cols + nx] = 1;
    stack.push([nx, ny]);
  }
  // braid: open some dead ends into loops
  for (let y = 0; y < rows; y++) for (let x = 0; x < cols; x++) {
    const i = y * cols + x;
    const degree = 4 - [1, 2, 4, 8].filter((w) => walls[i] & w).length;
    if (degree === 1 && rng() < braid * 3) {
      const closed = DIRS.filter((d) => {
        const nx = x + d.dx, ny = y + d.dy;
        return nx >= 0 && ny >= 0 && nx < cols && ny < rows && (walls[i] & d.wall);
      });
      if (closed.length) {
        const d = closed[Math.floor(rng() * closed.length)];
        walls[i] &= ~d.wall;
        walls[(y + d.dy) * cols + x + d.dx] &= ~d.opp;
      }
    }
  }
  return walls;
}

// BFS distances / path over open corridors. Used for seal placement
// (far apart, far from start), the Smudge's hunting, and click-to-walk.
function bfs(cols, rows, walls, sx, sy) {
  const dist = new Int32Array(cols * rows).fill(-1);
  const prev = new Int32Array(cols * rows).fill(-1);
  const queue = [sy * cols + sx];
  dist[sy * cols + sx] = 0;
  for (let head = 0; head < queue.length; head++) {
    const cur = queue[head], cx = cur % cols, cy = (cur / cols) | 0;
    for (const d of DIRS) {
      if (walls[cur] & d.wall) continue;
      const nx = cx + d.dx, ny = cy + d.dy;
      if (nx < 0 || ny < 0 || nx >= cols || ny >= rows) continue;
      const ni = ny * cols + nx;
      if (dist[ni] !== -1) continue;
      dist[ni] = dist[cur] + 1;
      prev[ni] = cur;
      queue.push(ni);
    }
  }
  return { dist, prev };
}
function pathTo(prev, cols, tx, ty) {
  const path = [];
  let cur = ty * cols + tx;
  while (cur !== -1) { path.push([cur % cols, (cur / cols) | 0]); cur = prev[cur]; }
  return path.reverse();
}

// ------------------------------------------------------------------ state
const S = {
  sheet: 0, seed: 0, cols: 0, rows: 0, walls: null,
  inked: null, inkedCount: 0,
  player: { x: 0, y: 0, px: 0, py: 0, face: 1, moving: null },
  smudge: { x: 0, y: 0, px: 0, py: 0, timer: 0, stun: 0 },
  seals: [], wells: [], gate: { x: 0, y: 0 }, start: { x: 0, y: 0 },
  ink: 100, steps: 0, score: 0, sealsGot: 0,
  timeMs: 0, totalMs: 0, running: false, paused: false, over: false,
  queue: [], particles: [], muted: false, dashCd: 0, hurtFlash: 0,
  log: [], startedAt: 0, shotMode: params.has("shot"),
};

function logLine(text) {
  S.log.unshift(text);
  S.log = S.log.slice(0, 5);
  $("log").innerHTML = S.log.map((l) => `<li>${l}</li>`).join("");
}
let toastTimer = 0;
function toast(text) {
  const el = $("toast");
  el.textContent = text;
  el.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove("show"), 2400);
}

// ------------------------------------------------------------------ sound
let audio = null;
function blip(freq, dur = 0.09, type = "sine", gain = 0.05, slide = 0) {
  if (S.muted) return;
  try {
    audio ??= new (window.AudioContext || window.webkitAudioContext)();
    const t = audio.currentTime;
    const osc = audio.createOscillator(), g = audio.createGain();
    osc.type = type; osc.frequency.setValueAtTime(freq, t);
    if (slide) osc.frequency.exponentialRampToValueAtTime(Math.max(40, freq + slide), t + dur);
    g.gain.setValueAtTime(gain, t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    osc.connect(g).connect(audio.destination);
    osc.start(t); osc.stop(t + dur);
  } catch { /* sound is decoration; never break the game for it */ }
}
const sfx = {
  step: () => blip(320 + Math.random() * 60, 0.045, "triangle", 0.018),
  seal: () => { blip(660, 0.12, "sine", 0.06); setTimeout(() => blip(990, 0.16, "sine", 0.06), 90); },
  well: () => blip(440, 0.2, "sine", 0.05, 330),
  hurt: () => blip(160, 0.22, "sawtooth", 0.05, -90),
  gate: () => { blip(523, 0.14); setTimeout(() => blip(784, 0.2), 120); },
  win: () => [523, 659, 784, 1047].forEach((f, i) => setTimeout(() => blip(f, 0.22, "triangle", 0.06), i * 130)),
  dash: () => blip(900, 0.12, "triangle", 0.04, -500),
};

// ------------------------------------------------------------- sheet setup
function startSheet(index, keepScore = true) {
  const spec = SHEETS[index];
  S.sheet = index;
  S.cols = spec.cols; S.rows = spec.rows;
  S.seed = (Number(params.get("seed")) || 20261212) + index * 7919;
  const rng = mulberry32(S.seed);
  S.walls = makeMaze(S.cols, S.rows, spec.braid, rng);
  S.inked = new Uint8Array(S.cols * S.rows);
  S.inkedCount = 0;
  S.start = { x: 0, y: S.rows - 1 };
  S.gate = { x: S.cols - 1, y: 0 };
  S.player = { x: S.start.x, y: S.start.y, px: S.start.x, py: S.start.y, face: 1, moving: null };
  S.queue = [];
  S.ink = spec.inkStart;
  S.steps = 0; S.sealsGot = 0; S.timeMs = 0;
  if (!keepScore) { S.score = 0; S.totalMs = 0; }
  S.paused = false; S.over = false; S.running = true;
  S.particles = []; S.dashCd = 0; S.hurtFlash = 0;

  // Seals: far from start and far from each other, so the sheet must
  // actually be crossed, not skimmed along one wall.
  const { dist } = bfs(S.cols, S.rows, S.walls, S.start.x, S.start.y);
  const far = [];
  for (let y = 0; y < S.rows; y++) for (let x = 0; x < S.cols; x++) {
    const d = dist[y * S.cols + x];
    if (d > (S.cols + S.rows) * 0.55 && !(x === S.gate.x && y === S.gate.y))
      far.push({ x, y, d });
  }
  far.sort((a, b) => b.d - a.d);
  S.seals = [];
  for (const cand of far) {
    if (S.seals.length >= 3) break;
    if (S.seals.every((s) => Math.abs(s.x - cand.x) + Math.abs(s.y - cand.y) > S.cols * 0.45))
      S.seals.push({ x: cand.x, y: cand.y, got: false });
  }
  while (S.seals.length < 3 && far.length)
    S.seals.push({ ...far[S.seals.length * 7 % far.length], got: false });

  // Ink wells: mid-distance, spread out, never on a seal or the gate.
  const taken = new Set([...S.seals.map((s) => s.y * S.cols + s.x),
    S.gate.y * S.cols + S.gate.x, S.start.y * S.cols + S.start.x]);
  S.wells = [];
  let guard = 0;
  while (S.wells.length < spec.wells && guard++ < 4000) {
    const x = Math.floor(rng() * S.cols), y = Math.floor(rng() * S.rows);
    const i = y * S.cols + x;
    if (taken.has(i) || dist[i] < 6) continue;
    if (S.wells.some((w) => Math.abs(w.x - x) + Math.abs(w.y - y) < 7)) continue;
    taken.add(i);
    S.wells.push({ x, y, full: true });
  }

  // The Smudge wakes at the gate and comes looking for wet ink.
  S.smudge = { x: S.gate.x, y: S.gate.y, px: S.gate.x, py: S.gate.y, timer: 0, stun: 0 };

  $("levelName").textContent = spec.name;
  $("objective").innerHTML =
    `Stamp <b>3 atlas seals</b>, then reach the <span class="gateWord">brass gate</span>. ` +
    `Ink wells refill your pen.`;
  $("banner").hidden = true;
  reveal(S.player.x, S.player.y, true);
  logLine(`${spec.name} unrolled. ${spec.blurb}`);
  toast(spec.blurb);
  syncHud();
}

// Inking: corridors within sight of the player get drawn onto the
// sheet. Fresh ink costs pen ink — that is the whole economy.
function reveal(cx, cy, free = false) {
  const R = 3;
  let fresh = 0;
  for (let y = Math.max(0, cy - R); y <= Math.min(S.rows - 1, cy + R); y++)
    for (let x = Math.max(0, cx - R); x <= Math.min(S.cols - 1, cx + R); x++) {
      if (Math.abs(x - cx) + Math.abs(y - cy) > R + 1) continue;
      const i = y * S.cols + x;
      if (!S.inked[i]) { S.inked[i] = 1; S.inkedCount++; fresh++; }
    }
  if (!free && fresh > 0) {
    S.lastFreshAt = performance.now(); // wet ink is what the Smudge smells
    if (S.ink > 0) S.ink = Math.max(0, S.ink - fresh * 0.42);
    else S.score = Math.max(0, S.score - fresh); // dry pen: score bleeds
  }
  return fresh;
}

// --------------------------------------------------------------- movement
const KEY_DIRS = {
  ArrowUp: DIRS[0], KeyW: DIRS[0], ArrowRight: DIRS[1], KeyD: DIRS[1],
  ArrowDown: DIRS[2], KeyS: DIRS[2], ArrowLeft: DIRS[3], KeyA: DIRS[3],
};
const held = new Set();

function canGo(x, y, d) {
  const nx = x + d.dx, ny = y + d.dy;
  return nx >= 0 && ny >= 0 && nx < S.cols && ny < S.rows &&
    !(S.walls[y * S.cols + x] & d.wall);
}

function tryStep(d, dashing = false) {
  const p = S.player;
  if (p.moving || S.paused || S.over) return false;
  if (!canGo(p.x, p.y, d)) return false;
  p.moving = {
    fx: p.x, fy: p.y, tx: p.x + d.dx, ty: p.y + d.dy,
    t: 0, dur: dashing ? 70 : 128,
  };
  if (d.dx) p.face = d.dx;
  return true;
}

function arrive() {
  const p = S.player;
  p.x = p.moving.tx; p.y = p.moving.ty; p.moving = null;
  S.steps++;
  const fresh = reveal(p.x, p.y);
  if (fresh) S.score += fresh * 2;
  sfx.step();
  spawnInk(p.x, p.y, fresh ? 3 : 1);

  for (const seal of S.seals) {
    if (!seal.got && seal.x === p.x && seal.y === p.y) {
      seal.got = true; S.sealsGot++;
      S.score += 300; S.ink = Math.min(120, S.ink + 18);
      sfx.seal(); spawnInk(p.x, p.y, 26, "#e4572e");
      logLine(`Seal stamped (${S.sealsGot}/3). +300, pen +18 ink.`);
      toast(S.sealsGot === 3 ? "All seals stamped — the brass gate is open!"
        : `Seal ${S.sealsGot} of 3 stamped.`);
      if (S.sealsGot === 3) sfx.gate();
    }
  }
  for (const well of S.wells) {
    if (well.full && well.x === p.x && well.y === p.y) {
      well.full = false;
      S.ink = Math.min(120, S.ink + 55);
      sfx.well(); spawnInk(p.x, p.y, 18, "#177e70");
      logLine("Ink well dipped. Pen +55.");
      toast("Ink well — pen refilled.");
    }
  }
  if (p.x === S.gate.x && p.y === S.gate.y) {
    if (S.sealsGot >= 3) finishSheet();
    else {
      toast(`The gate is barred — ${3 - S.sealsGot} seal(s) still missing.`);
      logLine("Gate reached too early; the seals bar it.");
    }
  }
  checkSmudgeTouch();
  syncHud();
}

function checkSmudgeTouch() {
  const p = S.player, m = S.smudge;
  if (S.over || m.stun > 0) return;
  if (p.x === m.x && p.y === m.y) {
    S.ink = Math.max(0, S.ink - 25);
    S.score = Math.max(0, S.score - 120);
    S.hurtFlash = 1;
    m.stun = 2600; // it stops to lick the page; you get away
    sfx.hurt(); spawnInk(p.x, p.y, 30, "#2b2135");
    logLine("The Smudge blotted you! −25 ink, −120 score.");
    toast("Blotted by the Smudge! −25 ink");
    // shove the player back toward start a couple of cells if possible
    const { prev } = bfs(S.cols, S.rows, S.walls, S.start.x, S.start.y);
    const back = pathTo(prev, S.cols, p.x, p.y);
    const cell = back[Math.max(0, back.length - 3)];
    if (cell) { p.x = cell[0]; p.y = cell[1]; p.px = p.x; p.py = p.y; }
    syncHud();
  }
}

// The Smudge hunts by BFS over corridors — but only while your ink is
// wet. Stand still in already-inked ground and it loses the scent and
// wanders; keep drawing fresh lines and it knows exactly where you are.
function moveSmudge(dt) {
  const m = S.smudge, spec = SHEETS[S.sheet];
  if (m.stun > 0) { m.stun -= dt; return; }
  m.timer += dt;
  if (m.timer < spec.smudgeEvery) return;
  m.timer = 0;
  const p = S.player;
  const scented = S.steps > 0 && (performance.now() - S.lastFreshAt < 5200);
  let next = null;
  if (scented) {
    const { prev } = bfs(S.cols, S.rows, S.walls, m.x, m.y);
    const path = pathTo(prev, S.cols, p.x, p.y);
    if (path.length > 1) next = path[1];
  }
  if (!next) {
    const options = DIRS.filter((d) => canGo(m.x, m.y, d));
    if (options.length) {
      const d = options[Math.floor(Math.random() * options.length)];
      next = [m.x + d.dx, m.y + d.dy];
    }
  }
  if (next) { m.x = next[0]; m.y = next[1]; }
  checkSmudgeTouch();
}
S.lastFreshAt = 0;

// -------------------------------------------------------------- particles
function spawnInk(cx, cy, n, color = "#1d2a4a") {
  for (let i = 0; i < n; i++) {
    S.particles.push({
      x: cx + 0.5 + (Math.random() - 0.5) * 0.5,
      y: cy + 0.5 + (Math.random() - 0.5) * 0.5,
      vx: (Math.random() - 0.5) * 1.6,
      vy: -Math.random() * 1.4 - 0.3,
      life: 1, color, r: 0.05 + Math.random() * 0.09,
    });
  }
  if (S.particles.length > 420) S.particles.splice(0, S.particles.length - 420);
}
function stepParticles(dt) {
  const k = dt / 1000;
  for (const pt of S.particles) {
    pt.x += pt.vx * k; pt.y += pt.vy * k;
    pt.vy += 2.6 * k; pt.life -= k * 1.5;
  }
  S.particles = S.particles.filter((pt) => pt.life > 0);
}

// ------------------------------------------------------------ sheet ending
function fmtTime(ms) {
  const s = ms / 1000;
  return `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}.${Math.floor((s % 1) * 10)}`;
}
function finishSheet() {
  S.over = true; S.running = false;
  S.totalMs += S.timeMs;
  const inkedPct = Math.round((S.inkedCount / (S.cols * S.rows)) * 100);
  const timeBonus = Math.max(0, 900 - Math.floor(S.timeMs / 1000) * 4);
  const inkBonus = Math.round(S.ink) * 3;
  S.score += 500 + timeBonus + inkBonus;
  sfx.win();
  spawnInk(S.gate.x, S.gate.y, 60, "#b8860b");
  const last = S.sheet === SHEETS.length - 1;
  $("bannerKicker").textContent = last ? "ATLAS COMPLETE" : "SHEET COMPLETE";
  $("bannerTitle").textContent = last
    ? "The Unmapped, mapped. 🏆" : SHEETS[S.sheet].done;
  $("bannerBody").innerHTML = last
    ? `Three sheets, one pen. Total time <b>${fmtTime(S.totalMs)}</b> — ` +
      `the atlas is yours, cartographer.`
    : `Gate reached with all three seals. Time bonus <b>+${timeBonus}</b>, ` +
      `leftover ink <b>+${inkBonus}</b>. The next sheet is bigger.`;
  $("bannerStats").innerHTML = `
    <div><label>TIME</label><strong>${fmtTime(S.timeMs)}</strong></div>
    <div><label>STEPS</label><strong>${S.steps}</strong></div>
    <div><label>MAP INKED</label><strong>${inkedPct}%</strong></div>
    <div><label>SCORE</label><strong>${S.score}</strong></div>`;
  $("bannerBtn").textContent = last ? "Draw a new atlas ↺" : "Next sheet →";
  $("banner").hidden = false;
  logLine(`${SHEETS[S.sheet].name} complete in ${fmtTime(S.timeMs)}, ${inkedPct}% inked.`);
  syncHud();
}
$("bannerBtn").addEventListener("click", () => {
  if (S.sheet === SHEETS.length - 1) startSheet(0, false);
  else startSheet(S.sheet + 1, true);
  board.focus();
});

// -------------------------------------------------------------------- HUD
function syncHud() {
  $("time").textContent = fmtTime(S.timeMs);
  $("steps").textContent = S.steps;
  $("score").textContent = S.score;
  $("inked").textContent =
    `${Math.round((S.inkedCount / Math.max(1, S.cols * S.rows)) * 100)}%`;
  const ink = Math.round(S.ink);
  $("inkText").textContent = ink;
  const bar = $("inkBar");
  bar.style.width = `${Math.min(100, (S.ink / 120) * 100)}%`;
  bar.classList.toggle("low", S.ink < 28);
  $("inkHint").textContent = S.ink <= 0
    ? "Pen dry! Find an ink well — the map has stopped filling."
    : S.ink < 28 ? "Pen running dry — an ink well would help."
    : "New ground drinks ink. Dry pen = blank map.";
  $("sealText").textContent = `${S.sealsGot} / 3 seals`;
  document.querySelectorAll(".seal").forEach((el, i) =>
    el.classList.toggle("got", !!S.seals[i]?.got));
  $("mapState").textContent = S.sealsGot === 3
    ? "gate open!" : `${Math.round((S.inkedCount / Math.max(1, S.cols * S.rows)) * 100)}% drawn`;
}

// ----------------------------------------------------------------- render
// The board is a sheet of paper: un-inked ground is blank with faint
// survey grid, inked corridors are drawn in navy with hand-ruled
// walls, and everything the player has earned shows in coral/brass.
function cellGeom() {
  const pad = 14;
  const cw = (board.width - pad * 2) / S.cols;
  const ch = (board.height - pad * 2) / S.rows;
  const cell = Math.min(cw, ch);
  return {
    cell,
    ox: (board.width - cell * S.cols) / 2,
    oy: (board.height - cell * S.rows) / 2,
  };
}
const INK = "#1d2a4a", CORAL = "#e4572e", TEAL = "#177e70", BRASS = "#b8860b";

function drawBoard(now) {
  const { cell, ox, oy } = cellGeom();
  const ctx = bctx;
  // paper
  const grad = ctx.createLinearGradient(0, 0, board.width, board.height);
  grad.addColorStop(0, "#f9f0d8"); grad.addColorStop(1, "#f1e2ba");
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, board.width, board.height);
  // faint survey grid on the blank paper
  ctx.strokeStyle = "rgba(29,42,74,.07)";
  ctx.lineWidth = 1;
  ctx.beginPath();
  for (let x = 0; x <= S.cols; x++) {
    ctx.moveTo(ox + x * cell, oy); ctx.lineTo(ox + x * cell, oy + S.rows * cell);
  }
  for (let y = 0; y <= S.rows; y++) {
    ctx.moveTo(ox, oy + y * cell); ctx.lineTo(ox + S.cols * cell, oy + y * cell);
  }
  ctx.stroke();
  // sheet border + corner ticks, like a real atlas plate
  ctx.strokeStyle = "rgba(29,42,74,.55)";
  ctx.lineWidth = 2;
  ctx.strokeRect(ox - 5, oy - 5, S.cols * cell + 10, S.rows * cell + 10);
  ctx.fillStyle = "rgba(29,42,74,.55)";
  ctx.font = "italic 11px Georgia, serif";
  ctx.textAlign = "right";
  ctx.fillText(SHEETS[S.sheet].name.toLowerCase(),
    ox + S.cols * cell + 2, oy + S.rows * cell + 16);
  ctx.textAlign = "left";

  const p = S.player;
  // inked corridors: warm wash + trail dots
  for (let y = 0; y < S.rows; y++) for (let x = 0; x < S.cols; x++) {
    if (!S.inked[y * S.cols + x]) continue;
    const px = ox + x * cell, py = oy + y * cell;
    const near = Math.abs(x - p.x) + Math.abs(y - p.y) <= 4;
    ctx.fillStyle = near ? "rgba(255,214,140,.55)" : "rgba(238,220,175,.75)";
    ctx.fillRect(px + 1, py + 1, cell - 2, cell - 2);
  }
  // walls of inked cells, hand-ruled double stroke
  ctx.lineCap = "round";
  for (let y = 0; y < S.rows; y++) for (let x = 0; x < S.cols; x++) {
    if (!S.inked[y * S.cols + x]) continue;
    const w = S.walls[y * S.cols + x];
    const px = ox + x * cell, py = oy + y * cell;
    ctx.strokeStyle = INK;
    ctx.lineWidth = Math.max(2.4, cell * 0.13);
    ctx.beginPath();
    if (w & 1) { ctx.moveTo(px, py); ctx.lineTo(px + cell, py); }
    if (w & 2) { ctx.moveTo(px + cell, py); ctx.lineTo(px + cell, py + cell); }
    if (w & 4) { ctx.moveTo(px, py + cell); ctx.lineTo(px + cell, py + cell); }
    if (w & 8) { ctx.moveTo(px, py); ctx.lineTo(px, py + cell); }
    ctx.stroke();
  }

  const cx = (x) => ox + (x + 0.5) * cell;
  const cy = (y) => oy + (y + 0.5) * cell;
  const pulse = 1 + Math.sin(now / 280) * 0.12;

  // start flag
  ctx.fillStyle = TEAL;
  ctx.beginPath();
  ctx.moveTo(cx(S.start.x) - cell * 0.18, cy(S.start.y) + cell * 0.3);
  ctx.lineTo(cx(S.start.x) - cell * 0.18, cy(S.start.y) - cell * 0.34);
  ctx.lineTo(cx(S.start.x) + cell * 0.3, cy(S.start.y) - cell * 0.16);
  ctx.lineTo(cx(S.start.x) - cell * 0.18, cy(S.start.y) + cell * 0.02);
  ctx.fill();

  // ink wells
  for (const well of S.wells) {
    if (!S.inked[well.y * S.cols + well.x]) continue;
    const x = cx(well.x), y = cy(well.y);
    ctx.fillStyle = well.full ? TEAL : "rgba(23,126,112,.3)";
    ctx.beginPath();
    ctx.arc(x, y, cell * 0.3 * (well.full ? pulse : 1), 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = "#fdf3d8";
    ctx.font = `bold ${Math.max(10, cell * 0.42)}px Georgia, serif`;
    ctx.textAlign = "center"; ctx.textBaseline = "middle";
    ctx.fillText("✒", x, y + 1);
  }

  // seals: coral wax stamps
  for (const seal of S.seals) {
    if (seal.got || !S.inked[seal.y * S.cols + seal.x]) continue;
    const x = cx(seal.x), y = cy(seal.y);
    ctx.save();
    ctx.translate(x, y); ctx.rotate(-0.14);
    ctx.fillStyle = CORAL;
    ctx.beginPath(); ctx.arc(0, 0, cell * 0.36 * pulse, 0, Math.PI * 2); ctx.fill();
    ctx.strokeStyle = "rgba(255,240,210,.8)"; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.arc(0, 0, cell * 0.26 * pulse, 0, Math.PI * 2); ctx.stroke();
    ctx.fillStyle = "#fff7e6";
    ctx.font = `bold ${Math.max(11, cell * 0.44)}px Georgia, serif`;
    ctx.textAlign = "center"; ctx.textBaseline = "middle";
    ctx.fillText("✦", 0, 1);
    ctx.restore();
  }

  // brass gate: arch + bars that lift when the seals are stamped
  {
    const x = cx(S.gate.x), y = cy(S.gate.y), open = S.sealsGot >= 3;
    const seenGate = S.inked[S.gate.y * S.cols + S.gate.x];
    ctx.save();
    ctx.globalAlpha = seenGate ? 1 : 0.45;
    ctx.fillStyle = open ? "rgba(242,192,61,.5)" : "rgba(184,134,11,.28)";
    ctx.fillRect(x - cell * 0.42, y - cell * 0.46, cell * 0.84, cell * 0.92);
    ctx.strokeStyle = BRASS; ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(x - cell * 0.42, y + cell * 0.46);
    ctx.lineTo(x - cell * 0.42, y - cell * 0.1);
    ctx.arc(x, y - cell * 0.1, cell * 0.42, Math.PI, 0);
    ctx.lineTo(x + cell * 0.42, y + cell * 0.46);
    ctx.stroke();
    if (!open) {
      ctx.strokeStyle = "rgba(29,42,74,.75)"; ctx.lineWidth = 2.4;
      for (const f of [-0.24, 0, 0.24]) {
        ctx.beginPath();
        ctx.moveTo(x + cell * f, y - cell * 0.38);
        ctx.lineTo(x + cell * f, y + cell * 0.44);
        ctx.stroke();
      }
    } else {
      ctx.fillStyle = BRASS;
      ctx.font = `bold ${Math.max(12, cell * 0.5)}px Georgia, serif`;
      ctx.textAlign = "center"; ctx.textBaseline = "middle";
      ctx.fillText("➜", x, y + 2);
    }
    ctx.restore();
  }

  // the Smudge: a living ink blot with eyes
  {
    const m = S.smudge;
    const x = cx(m.px), y = cy(m.py);
    const wob = Math.sin(now / 130) * cell * 0.05;
    ctx.fillStyle = m.stun > 0 ? "rgba(43,33,53,.55)" : "#2b2135";
    ctx.beginPath();
    for (let i = 0; i < 9; i++) {
      const a = (i / 9) * Math.PI * 2;
      const r = cell * (0.34 + 0.09 * Math.sin(a * 3 + now / 160));
      const bx = x + Math.cos(a) * r, by = y + Math.sin(a) * r + wob * 0.3;
      i === 0 ? ctx.moveTo(bx, by) : ctx.lineTo(bx, by);
    }
    ctx.closePath(); ctx.fill();
    ctx.fillStyle = "#fdf3d8";
    for (const f of [-0.13, 0.13]) {
      ctx.beginPath(); ctx.arc(x + cell * f, y - cell * 0.05, cell * 0.085, 0, Math.PI * 2); ctx.fill();
    }
    ctx.fillStyle = INK;
    for (const f of [-0.13, 0.13]) {
      ctx.beginPath();
      ctx.arc(x + cell * f + Math.sign(p.x - m.x) * 1.6, y - cell * 0.04, cell * 0.04, 0, Math.PI * 2);
      ctx.fill();
    }
    if (m.stun > 0) {
      ctx.fillStyle = CORAL;
      ctx.font = `bold ${Math.max(11, cell * 0.5)}px Georgia, serif`;
      ctx.textAlign = "center";
      ctx.fillText("✳", x, y - cell * 0.48);
    }
  }

  // the cartographer: white pawn, navy outline, coral scarf, big pen
  {
    const x = cx(p.px), y = cy(p.py);
    const bob = p.moving ? Math.abs(Math.sin(now / 70)) * cell * 0.07 : 0;
    ctx.fillStyle = "rgba(29,42,74,.25)";
    ctx.beginPath(); ctx.ellipse(x, y + cell * 0.34, cell * 0.3, cell * 0.11, 0, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = "#fffaf0";
    ctx.strokeStyle = INK; ctx.lineWidth = 2.6;
    ctx.beginPath(); ctx.arc(x, y - bob, cell * 0.34, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
    ctx.fillStyle = CORAL;
    ctx.beginPath();
    ctx.arc(x, y - bob + cell * 0.16, cell * 0.34, 0.25, Math.PI - 0.25);
    ctx.lineTo(x, y - bob + cell * 0.3); ctx.closePath(); ctx.fill();
    ctx.fillStyle = INK;
    for (const f of [-0.12, 0.12]) {
      ctx.beginPath();
      ctx.arc(x + cell * f + p.face * 1.8, y - bob - cell * 0.06, cell * 0.045, 0, Math.PI * 2);
      ctx.fill();
    }
    // pen in hand, pointing the way you face
    ctx.save();
    ctx.translate(x + p.face * cell * 0.34, y - bob + cell * 0.12);
    ctx.rotate(p.face * 0.7);
    ctx.fillStyle = BRASS;
    ctx.beginPath();
    ctx.moveTo(0, cell * 0.3); ctx.lineTo(-cell * 0.11, -cell * 0.05);
    ctx.lineTo(cell * 0.11, -cell * 0.05); ctx.closePath(); ctx.fill();
    ctx.fillStyle = INK;
    ctx.fillRect(-cell * 0.07, -cell * 0.42, cell * 0.14, cell * 0.38);
    ctx.restore();
  }

  // particles
  for (const pt of S.particles) {
    ctx.globalAlpha = Math.max(0, pt.life);
    ctx.fillStyle = pt.color;
    ctx.beginPath();
    ctx.arc(ox + pt.x * cell, oy + pt.y * cell, Math.max(1.4, pt.r * cell), 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.globalAlpha = 1;

  // hurt vignette
  if (S.hurtFlash > 0) {
    ctx.fillStyle = `rgba(228,87,46,${0.16 * S.hurtFlash})`;
    ctx.fillRect(0, 0, board.width, board.height);
  }
  if (S.paused && !S.over) {
    ctx.fillStyle = "rgba(246,236,212,.72)";
    ctx.fillRect(0, 0, board.width, board.height);
    ctx.fillStyle = INK;
    ctx.font = "bold 34px Georgia, serif";
    ctx.textAlign = "center";
    ctx.fillText("— paused —", board.width / 2, board.height / 2);
    ctx.font = "italic 15px Georgia, serif";
    ctx.fillText("the ink is drying… press P to keep drawing", board.width / 2, board.height / 2 + 30);
  }
}

// Minimap: only what you have inked exists. This is the sheet filling.
function drawMinimap() {
  const ctx = mctx;
  ctx.fillStyle = "#fbf3dc";
  ctx.fillRect(0, 0, mini.width, mini.height);
  const cell = Math.min(mini.width / S.cols, mini.height / S.rows);
  const ox = (mini.width - cell * S.cols) / 2;
  const oy = (mini.height - cell * S.rows) / 2;
  for (let y = 0; y < S.rows; y++) for (let x = 0; x < S.cols; x++) {
    if (!S.inked[y * S.cols + x]) continue;
    ctx.fillStyle = "#e9d9ae";
    ctx.fillRect(ox + x * cell, oy + y * cell, cell, cell);
    const w = S.walls[y * S.cols + x];
    ctx.strokeStyle = "rgba(29,42,74,.8)";
    ctx.lineWidth = 1.1;
    ctx.beginPath();
    const px = ox + x * cell, py = oy + y * cell;
    if (w & 1) { ctx.moveTo(px, py); ctx.lineTo(px + cell, py); }
    if (w & 2) { ctx.moveTo(px + cell, py); ctx.lineTo(px + cell, py + cell); }
    if (w & 4) { ctx.moveTo(px, py + cell); ctx.lineTo(px + cell, py + cell); }
    if (w & 8) { ctx.moveTo(px, py); ctx.lineTo(px, py + cell); }
    ctx.stroke();
  }
  const dot = (x, y, color, r = 3.2) => {
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(ox + (x + 0.5) * cell, oy + (y + 0.5) * cell, r, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = INK; ctx.lineWidth = 1; ctx.stroke();
  };
  for (const well of S.wells)
    if (well.full && S.inked[well.y * S.cols + well.x]) dot(well.x, well.y, TEAL);
  for (const seal of S.seals)
    if (!seal.got && S.inked[seal.y * S.cols + seal.x]) dot(seal.x, seal.y, CORAL, 3.8);
  dot(S.gate.x, S.gate.y, BRASS, 4);
  dot(S.smudge.x, S.smudge.y, "#2b2135", 3.6);
  dot(S.player.x, S.player.y, "#ffffff", 4.2);
}

// ------------------------------------------------------------------ input
function setPaused(v) {
  if (S.over) return;
  S.paused = v;
  $("pauseBtn").textContent = v ? "Resume" : "Pause";
}
window.addEventListener("keydown", (e) => {
  if (e.code === "KeyP" || e.code === "Escape") { setPaused(!S.paused); return; }
  if (e.code === "KeyM") { toggleMute(); return; }
  if (e.code === "KeyR") { startSheet(S.sheet, S.sheet > 0); return; }
  if (e.code === "ShiftLeft" || e.code === "ShiftRight") held.add(e.code);
  if (KEY_DIRS[e.code]) {
    e.preventDefault();
    held.add(e.code);
    S.queue = []; // manual steering cancels click-to-walk
  }
  if (e.code === "Space" || e.code === "Enter") {
    if (!$("banner").hidden) { $("bannerBtn").click(); e.preventDefault(); }
  }
});
window.addEventListener("keyup", (e) => held.delete(e.code));

function toggleMute() {
  S.muted = !S.muted;
  $("soundBtn").textContent = S.muted ? "Sound off" : "Sound on";
}
$("pauseBtn").addEventListener("click", () => { setPaused(!S.paused); board.focus(); });
$("restartBtn").addEventListener("click", () => { startSheet(S.sheet, S.sheet > 0); board.focus(); });
$("soundBtn").addEventListener("click", () => { toggleMute(); board.focus(); });

// Click a corridor: BFS pathfind there, one honest step at a time
// (the Smudge still gets its turns while you walk).
board.addEventListener("pointerdown", (e) => {
  board.focus();
  if (S.paused || S.over) return;
  const rect = board.getBoundingClientRect();
  const { cell, ox, oy } = cellGeom();
  const gx = Math.floor((((e.clientX - rect.left) / rect.width) * board.width - ox) / cell);
  const gy = Math.floor((((e.clientY - rect.top) / rect.height) * board.height - oy) / cell);
  if (gx < 0 || gy < 0 || gx >= S.cols || gy >= S.rows) return;
  const { prev, dist } = bfs(S.cols, S.rows, S.walls, S.player.x, S.player.y);
  if (dist[gy * S.cols + gx] < 0) return;
  S.queue = pathTo(prev, S.cols, gx, gy).slice(1);
  if (S.queue.length) toast(`Walking ${S.queue.length} step(s) — any key takes the pen back.`);
});

// ------------------------------------------------------------------- loop
let lastTs = performance.now();
function frame(ts) {
  const dt = Math.min(100, ts - lastTs);
  lastTs = ts;
  if (S.running && !S.paused && !S.over) {
    S.timeMs += dt;
    if (S.dashCd > 0) S.dashCd -= dt;
    if (S.hurtFlash > 0) S.hurtFlash = Math.max(0, S.hurtFlash - dt / 450);

    const p = S.player;
    if (p.moving) {
      p.moving.t += dt;
      const k = Math.min(1, p.moving.t / p.moving.dur);
      const ease = k * k * (3 - 2 * k);
      p.px = p.moving.fx + (p.moving.tx - p.moving.fx) * ease;
      p.py = p.moving.fy + (p.moving.ty - p.moving.fy) * ease;
      if (k >= 1) { p.px = p.moving.tx; p.py = p.moving.ty; arrive(); }
    } else {
      const dashing = (held.has("ShiftLeft") || held.has("ShiftRight")) &&
        S.dashCd <= 0 && S.ink >= 4;
      let moved = false;
      for (const code of held) {
        const d = KEY_DIRS[code];
        if (d && tryStep(d, dashing)) { moved = true; break; }
      }
      if (!moved && S.queue.length) {
        const [nx, ny] = S.queue[0];
        const d = DIRS.find((dd) => p.x + dd.dx === nx && p.y + dd.dy === ny);
        if (d && tryStep(d, false)) S.queue.shift();
        else S.queue = [];
      }
      if (moved && dashing) {
        S.ink = Math.max(0, S.ink - 4);
        S.dashCd = 650;
        S.smudge.stun = Math.max(S.smudge.stun, 700);
        sfx.dash(); spawnInk(p.x, p.y, 10, "#f2a03d");
      }
    }
    // smudge glides between cells
    const m = S.smudge;
    m.px += (m.x - m.px) * Math.min(1, dt / 160);
    m.py += (m.y - m.py) * Math.min(1, dt / 160);
    moveSmudge(dt);
    stepParticles(dt);
    if (Math.floor(ts / 100) !== Math.floor((ts - dt) / 100)) syncHud();
  }
  drawBoard(ts);
  drawMinimap();
  requestAnimationFrame(frame);
}

// ------------------------------------------------------- screenshot states
// ?shot=1..4 renders honest, reproducible mid-game states for the
// entry screenshots: the same code path a player reaches, reached by
// walking the maze programmatically instead of by hand.
function walkPathTo(tx, ty, maxSteps = 999) {
  const { prev } = bfs(S.cols, S.rows, S.walls, S.player.x, S.player.y);
  const path = pathTo(prev, S.cols, tx, ty).slice(1, 1 + maxSteps);
  for (const [x, y] of path) {
    S.player.x = x; S.player.y = y; S.player.px = x; S.player.py = y;
    S.steps++;
    const fresh = reveal(x, y);
    S.score += fresh * 2;
    for (const seal of S.seals)
      if (!seal.got && seal.x === x && seal.y === y) {
        seal.got = true; S.sealsGot++; S.score += 300;
        S.ink = Math.min(120, S.ink + 18);
      }
    for (const well of S.wells)
      if (well.full && well.x === x && well.y === y) {
        well.full = false; S.ink = Math.min(120, S.ink + 55);
      }
  }
}
function setupShot(n) {
  S.muted = true;
  if (n === 1) {
    // early sheet: some ink down, first seal in sight of the route
    walkPathTo(S.seals[0].x, S.seals[0].y, 46);
    S.timeMs = 24_300;
    logLine("First corridors inked. The sheet is waking up.");
  } else if (n === 2) {
    // mid sheet: two seals stamped, map half drawn, Smudge closing in
    walkPathTo(S.seals[0].x, S.seals[0].y);
    walkPathTo(S.seals[1].x, S.seals[1].y);
    walkPathTo(S.seals[2].x, S.seals[2].y, 6);
    if (S.sealsGot > 2) { // the route brushed the third seal; un-stamp it
      const third = S.seals.find((s) => s.got && s !== S.seals[0] && s !== S.seals[1]);
      if (third) { third.got = false; S.sealsGot = 2; S.score -= 300; }
    }
    S.timeMs = 71_800;
    const { prev } = bfs(S.cols, S.rows, S.walls, S.player.x, S.player.y);
    const near = pathTo(prev, S.cols, S.gate.x, S.gate.y);
    const cell = near[Math.min(6, near.length - 1)] || [S.gate.x, S.gate.y];
    S.smudge.x = cell[0]; S.smudge.y = cell[1];
    S.smudge.px = cell[0]; S.smudge.py = cell[1];
    logLine("Two seals stamped. Something is following the wet ink…");
  } else if (n === 3) {
    // gate run: all seals, gate open, almost home
    for (const seal of S.seals) walkPathTo(seal.x, seal.y);
    walkPathTo(S.gate.x, S.gate.y, 999);
    // step back a few cells so the open gate is in frame, not finished
    const { prev } = bfs(S.cols, S.rows, S.walls, S.start.x, S.start.y);
    const back = pathTo(prev, S.cols, S.gate.x, S.gate.y);
    const cell = back[Math.max(0, back.length - 5)];
    S.player.x = cell[0]; S.player.y = cell[1];
    S.player.px = cell[0]; S.player.py = cell[1];
    reveal(cell[0], cell[1], true);
    S.timeMs = 118_400;
    S.over = false; S.running = true;
    $("banner").hidden = true;
    logLine("All seals stamped — the brass gate stands open.");
    toast("All seals stamped — the brass gate is open!");
  } else {
    // sheet II, fresh and bigger
    startSheet(1, true);
    S.score = 1840;
    walkPathTo(S.seals[0].x, S.seals[0].y, 52);
    S.timeMs = 19_600;
    logLine("Sheet II unrolled. Tighter folds, quicker Smudge.");
  }
  S.lastFreshAt = performance.now();
  syncHud();
}

// -------------------------------------------------------------------- go
startSheet(0, false);
if (S.shotMode) setupShot(Math.min(4, Math.max(1, Number(params.get("shot")) || 1)));
board.focus();
requestAnimationFrame(frame);
