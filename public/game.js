'use strict';

// ─── Constants (must match server.js) ────────────────────────────────────────
const GW     = 1100;
const GH     = 680;
const WALL   = 42;
const FL     = WALL;
const FR     = GW - WALL;
const FT     = WALL;
const FB     = GH - WALL;
const GOAL_H = 165;
const GYT    = Math.round((GH - GOAL_H) / 2);
const GYB    = GYT + GOAL_H;
const PR     = 20;
const BR     = 12;
const P_SPEED_CLIENT = 8; // must match server P_SPEED

// Jersey numbers per team slot
const JERSEY_NUMS = [[7, 9, 11], [1, 3, 5]];

// ─── DOM ──────────────────────────────────────────────────────────────────────
const screens = {
  main:  document.getElementById('main-screen'),
  lobby: document.getElementById('lobby-screen'),
  game:  document.getElementById('game-screen'),
  end:   document.getElementById('end-screen'),
};
function showScreen(name) {
  Object.values(screens).forEach(s => s.classList.remove('active'));
  screens[name].classList.add('active');
}

const canvas = document.getElementById('gameCanvas');
const ctx    = canvas.getContext('2d');
canvas.width  = GW;
canvas.height = GH;

let canvasScale = 1;
function resizeCanvas() {
  const maxW = window.innerWidth  - 16;
  const maxH = window.innerHeight - 70;
  canvasScale = Math.min(maxW / GW, maxH / GH, 1.3);
  canvas.style.width  = (GW * canvasScale) + 'px';
  canvas.style.height = (GH * canvasScale) + 'px';
  document.getElementById('hud').style.width = (GW * canvasScale) + 'px';
}
resizeCanvas();
window.addEventListener('resize', resizeCanvas);

// ─── Logos ────────────────────────────────────────────────────────────────────
const centuryLogo = new Image();
centuryLogo.src = '/assets/Century Logo_White.png';

const bfcLogo = new Image();
bfcLogo.src = '/assets/bfc-logo.png'; // user drops file here; graceful if missing

// ─── State ────────────────────────────────────────────────────────────────────
let socket, myId, myIdx, myTeam;

let gameState = {
  players: [], ball: { x: GW / 2, y: GH / 2 },
  score: [0, 0], timer: 120, goalCooldown: 0, winner: null,
};

// Render state (interpolated)
let renderPlayers = [];
let renderBall    = { x: GW / 2, y: GH / 2 };
// High LERP values work well on office LAN (low latency).
// Own player gets LERP_SELF (very fast) — feels instant.
const LERP_SELF   = 0.82;
const LERP_REMOTE = 0.55;
const LERP_BALL   = 0.72;

// Input
let mouseHeld = false, mouseX = GW / 2, mouseY = GH / 2;
let rafId = null, inputLoop = null;

// Effects
let goalFlash = 0, goalFlashTeam = -1;
let confetti  = [];
let ballTrail = [];

// ─── Audio ────────────────────────────────────────────────────────────────────
let audioCtx = null;
function getAudio() {
  if (!audioCtx) {
    try { audioCtx = new (window.AudioContext || window.webkitAudioContext)(); } catch(e) {}
  }
  return audioCtx;
}

function playGoalSound() {
  const ac = getAudio(); if (!ac) return;
  [261.6, 329.6, 392, 523.3, 659.3].forEach((f, i) => {
    const o = ac.createOscillator(), g = ac.createGain();
    o.connect(g); g.connect(ac.destination);
    o.type = 'triangle'; o.frequency.value = f;
    const t = ac.currentTime + i * 0.1;
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(0.22, t + 0.04);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.45);
    o.start(t); o.stop(t + 0.5);
  });
  const sr = ac.sampleRate, buf = ac.createBuffer(1, sr * 1.8, sr);
  const dat = buf.getChannelData(0);
  for (let i = 0; i < dat.length; i++) dat[i] = (Math.random() * 2 - 1) * 0.12;
  const flt = ac.createBiquadFilter(); flt.type = 'lowpass'; flt.frequency.value = 1200;
  const src = ac.createBufferSource(), gn = ac.createGain();
  src.buffer = buf; src.connect(flt); flt.connect(gn); gn.connect(ac.destination);
  const t0 = ac.currentTime + 0.15;
  gn.gain.setValueAtTime(0.18, t0);
  gn.gain.linearRampToValueAtTime(0.25, t0 + 0.3);
  gn.gain.exponentialRampToValueAtTime(0.001, t0 + 1.8);
  src.start(t0); src.stop(t0 + 1.85);
}

function playNearMissSound() {
  const ac = getAudio(); if (!ac) return;
  const o = ac.createOscillator(), g = ac.createGain();
  o.connect(g); g.connect(ac.destination);
  o.type = 'sine';
  const t = ac.currentTime;
  o.frequency.setValueAtTime(480, t);
  o.frequency.exponentialRampToValueAtTime(220, t + 0.55);
  g.gain.setValueAtTime(0.12, t);
  g.gain.exponentialRampToValueAtTime(0.001, t + 0.65);
  o.start(t); o.stop(t + 0.7);
}

function playWhistleSound() {
  const ac = getAudio(); if (!ac) return;
  [1480, 1520].forEach((f, i) => {
    const o = ac.createOscillator(), g = ac.createGain();
    o.connect(g); g.connect(ac.destination);
    o.type = 'sine'; o.frequency.value = f;
    const t = ac.currentTime + i * 0.52;
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(0.28, t + 0.03);
    g.gain.setValueAtTime(0.28, t + 0.2);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.45);
    o.start(t); o.stop(t + 0.5);
  });
}

// ─── Confetti ─────────────────────────────────────────────────────────────────
const CONF_COLS = ['#e74c3c','#3498db','#f1c40f','#2ecc71','#e67e22','#9b59b6','#fff'];
function spawnConfetti() {
  for (let i = 0; i < 120; i++) {
    confetti.push({
      x: Math.random() * GW, y: -10 - Math.random() * 80,
      vx: (Math.random() - 0.5) * 5, vy: Math.random() * 4 + 1.5,
      w: Math.random() * 10 + 5, h: Math.random() * 5 + 3,
      rot: Math.random() * Math.PI * 2, rotV: (Math.random() - 0.5) * 0.2,
      color: CONF_COLS[Math.floor(Math.random() * CONF_COLS.length)],
      life: 1,
    });
  }
}
function updateConfetti() {
  confetti = confetti.filter(c => c.life > 0.02);
  confetti.forEach(c => {
    c.x += c.vx; c.y += c.vy;
    c.rot += c.rotV; c.vx *= 0.99; c.life -= 0.008;
  });
}
function drawConfetti() {
  confetti.forEach(c => {
    ctx.save();
    ctx.globalAlpha = Math.min(c.life * 2, 1);
    ctx.translate(c.x, c.y); ctx.rotate(c.rot);
    ctx.fillStyle = c.color;
    ctx.fillRect(-c.w / 2, -c.h / 2, c.w, c.h);
    ctx.restore();
  });
}

// ─── Ball trail ───────────────────────────────────────────────────────────────
function updateBallTrail(bx, by) {
  ballTrail.push({ x: bx, y: by, life: 1 });
  if (ballTrail.length > 10) ballTrail.shift();
  ballTrail.forEach(t => { t.life -= 0.12; });
  ballTrail = ballTrail.filter(t => t.life > 0);
}
function drawBallTrail() {
  ballTrail.forEach((t, i) => {
    const r = BR * 0.45 * (i / ballTrail.length);
    if (r < 0.5) return;
    ctx.beginPath();
    ctx.arc(t.x, t.y, r, 0, Math.PI * 2);
    ctx.fillStyle = `rgba(255,255,255,${t.life * 0.2})`;
    ctx.fill();
  });
}

// ─── Helpers ──────────────────────────────────────────────────────────────────
function lightenColor(hex, amt) {
  let r = parseInt(hex.slice(1,3),16), g = parseInt(hex.slice(3,5),16), b = parseInt(hex.slice(5,7),16);
  return `rgb(${Math.min(255,r+amt)},${Math.min(255,g+amt)},${Math.min(255,b+amt)})`;
}
function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x+r,y); ctx.lineTo(x+w-r,y);
  ctx.quadraticCurveTo(x+w,y,x+w,y+r); ctx.lineTo(x+w,y+h-r);
  ctx.quadraticCurveTo(x+w,y+h,x+w-r,y+h); ctx.lineTo(x+r,y+h);
  ctx.quadraticCurveTo(x,y+h,x,y+h-r); ctx.lineTo(x,y+r);
  ctx.quadraticCurveTo(x,y,x+r,y); ctx.closePath();
}

// ─── Interpolation ────────────────────────────────────────────────────────────
// No client-side prediction — on office LAN the server tick (20 ms) is faster
// than human perception, so pure LERP gives the smoothest result.
function updateInterpolation() {
  if (!gameState.players.length) return;

  if (renderPlayers.length !== gameState.players.length) {
    renderPlayers = gameState.players.map(p => ({ ...p }));
  }

  gameState.players.forEach((p, i) => {
    if (!renderPlayers[i]) { renderPlayers[i] = { ...p }; return; }
    const alpha = (i === myIdx) ? LERP_SELF : LERP_REMOTE;
    renderPlayers[i].x     += (p.x - renderPlayers[i].x) * alpha;
    renderPlayers[i].y     += (p.y - renderPlayers[i].y) * alpha;
    renderPlayers[i].name     = p.name;
    renderPlayers[i].color    = p.color;
    renderPlayers[i].team     = p.team;
    renderPlayers[i].teamSlot = p.teamSlot;
    renderPlayers[i].id       = p.id;
    renderPlayers[i].angle    = p.angle;
  });

  renderBall.x += (gameState.ball.x - renderBall.x) * LERP_BALL;
  renderBall.y += (gameState.ball.y - renderBall.y) * LERP_BALL;
}

// ─── Arena ────────────────────────────────────────────────────────────────────
function drawArena() {
  // Dark arena bg
  ctx.fillStyle = '#0a1428';
  ctx.fillRect(0, 0, GW, GH);

  // Goal net areas
  ctx.fillStyle = 'rgba(255,255,255,0.04)';
  ctx.fillRect(0, GYT, FL, GOAL_H);
  ctx.fillRect(FR, GYT, WALL, GOAL_H);

  // Walls (dark) — non-goal sections
  const wc = '#111d33';
  ctx.fillStyle = wc;
  ctx.fillRect(0, 0, GW, FT);
  ctx.fillRect(0, FB, GW, GH - FB);
  ctx.fillRect(0, FT, FL, GYT - FT);
  ctx.fillRect(0, GYB, FL, FB - GYB);
  ctx.fillRect(FR, FT, WALL, GYT - FT);
  ctx.fillRect(FR, GYB, WALL, FB - GYB);

  // Field turf
  const grad = ctx.createLinearGradient(FL, FT, FL, FB);
  grad.addColorStop(0,   '#1a6b30');
  grad.addColorStop(0.5, '#1e7a35');
  grad.addColorStop(1,   '#1a6b30');
  ctx.fillStyle = grad;
  ctx.fillRect(FL, FT, FR - FL, FB - FT);

  // Lawn stripes
  const sw = (FR - FL) / 12;
  ctx.fillStyle = 'rgba(0,0,0,0.04)';
  for (let i = 0; i < 12; i += 2) ctx.fillRect(FL + i * sw, FT, sw, FB - FT);

  // ── Field lines ──
  ctx.save();
  ctx.strokeStyle = 'rgba(255,255,255,0.65)';
  ctx.lineWidth   = 2;

  ctx.strokeRect(FL + 1, FT + 1, FR - FL - 2, FB - FT - 2);

  // Centre line
  ctx.beginPath();
  ctx.moveTo(GW / 2, FT); ctx.lineTo(GW / 2, FB); ctx.stroke();

  // Centre circle
  ctx.beginPath(); ctx.arc(GW / 2, GH / 2, 75, 0, Math.PI * 2); ctx.stroke();

  // Centre dot
  ctx.fillStyle = 'rgba(255,255,255,0.65)';
  ctx.beginPath(); ctx.arc(GW / 2, GH / 2, 5, 0, Math.PI * 2); ctx.fill();

  // Penalty areas
  const paw = 110, pah = 260, pay = GH / 2 - pah / 2;
  ctx.strokeRect(FL + 1, pay, paw, pah);
  ctx.strokeRect(FR - paw - 1, pay, paw, pah);

  // Penalty spots
  ctx.fillStyle = 'rgba(255,255,255,0.65)';
  ctx.beginPath(); ctx.arc(FL + 72, GH / 2, 4, 0, Math.PI * 2); ctx.fill();
  ctx.beginPath(); ctx.arc(FR - 72, GH / 2, 4, 0, Math.PI * 2); ctx.fill();

  ctx.restore();

  // ── Goal posts ──
  const gpW = 8;
  ctx.fillStyle = '#fff';
  [GYT, GYB].forEach(y => {
    ctx.fillRect(FL - gpW / 2, y - 4, gpW, 8);
    ctx.fillRect(FR - gpW / 2, y - 4, gpW, 8);
  });

  // ── Goal net ──
  ctx.strokeStyle = 'rgba(255,255,255,0.15)';
  ctx.lineWidth = 1;
  ctx.beginPath(); ctx.moveTo(1, GYT); ctx.lineTo(1, GYB); ctx.stroke();
  ctx.beginPath(); ctx.moveTo(GW - 1, GYT); ctx.lineTo(GW - 1, GYB); ctx.stroke();
  for (let y = GYT + 15; y < GYB; y += 15) {
    ctx.beginPath(); ctx.moveTo(1, y); ctx.lineTo(FL, y); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(FR, y); ctx.lineTo(GW - 1, y); ctx.stroke();
  }

  // ── Branding on walls ──
  drawWallBranding();
}

function drawWallBranding() {
  const cReady = centuryLogo.complete && centuryLogo.naturalWidth > 0;
  const bReady = bfcLogo.complete && bfcLogo.naturalWidth > 0;

  const topY = FT / 2;                // centre of top wall strip
  const botY = FB + (GH - FB) / 2;   // centre of bottom wall strip
  const wallH = FT;                   // height of each wall = 42 px

  ctx.save();

  // ── Top & bottom wall logos ──
  // Layout: [Century] ........... [BFC] ........... [Century]
  //         at x=22%              centre              at x=78%
  const logoH = Math.round(wallH * 0.55);   // ~23 px — fits wall height

  if (cReady) {
    const lw = logoH * (centuryLogo.naturalWidth / centuryLogo.naturalHeight);
    const xs = [GW * 0.22, GW * 0.78];
    ctx.globalAlpha = 0.6;
    xs.forEach(xc => {
      ctx.drawImage(centuryLogo, xc - lw / 2, topY - logoH / 2, lw, logoH);
      ctx.drawImage(centuryLogo, xc - lw / 2, botY - logoH / 2, lw, logoH);
    });
  }

  if (bReady) {
    const lw = logoH * (bfcLogo.naturalWidth / bfcLogo.naturalHeight);
    ctx.globalAlpha = 0.65;
    ctx.drawImage(bfcLogo, GW / 2 - lw / 2, topY - logoH / 2, lw, logoH);
    ctx.drawImage(bfcLogo, GW / 2 - lw / 2, botY - logoH / 2, lw, logoH);
  }

  // ── Centre-circle watermark ──
  if (cReady) {
    const lh = 50, lw = lh * (centuryLogo.naturalWidth / centuryLogo.naturalHeight);
    ctx.globalAlpha = 0.1;
    ctx.drawImage(centuryLogo, GW / 2 - lw / 2, GH / 2 - lh / 2, lw, lh);
  }

  ctx.restore();

  // Fallback text when logo file is missing
  if (!cReady) {
    ctx.save();
    ctx.font = 'bold 10px "Segoe UI", sans-serif';
    ctx.fillStyle = 'rgba(243,156,18,0.5)';
    ctx.textAlign = 'center';
    ctx.fillText('CENTURY REALTY', GW * 0.22, topY + 4);
    ctx.fillText('CENTURY REALTY', GW * 0.78, topY + 4);
    ctx.fillText('CENTURY REALTY', GW * 0.22, botY + 4);
    ctx.fillText('CENTURY REALTY', GW * 0.78, botY + 4);
    ctx.restore();
  }
}

// ─── Ball ─────────────────────────────────────────────────────────────────────
function drawBall(b) {
  drawBallTrail();

  // Shadow
  ctx.save();
  ctx.globalAlpha = 0.25;
  ctx.fillStyle = '#000';
  ctx.beginPath();
  ctx.ellipse(b.x + 3, b.y + 5, BR * 0.9, BR * 0.55, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();

  // Body
  const bg = ctx.createRadialGradient(b.x - BR*0.3, b.y - BR*0.3, 1, b.x, b.y, BR);
  bg.addColorStop(0, '#fff'); bg.addColorStop(0.6, '#e8e8e8'); bg.addColorStop(1, '#bbb');
  ctx.beginPath(); ctx.arc(b.x, b.y, BR, 0, Math.PI * 2);
  ctx.fillStyle = bg; ctx.fill();

  // Pentagon patches
  ctx.fillStyle = 'rgba(25,25,25,0.75)';
  for (let i = 0; i < 5; i++) {
    const a = (i / 5) * Math.PI * 2 - Math.PI / 2;
    ctx.beginPath();
    ctx.arc(b.x + Math.cos(a)*BR*0.56, b.y + Math.sin(a)*BR*0.56, BR*0.33, 0, Math.PI*2);
    ctx.fill();
  }
  ctx.beginPath(); ctx.arc(b.x, b.y, BR*0.33, 0, Math.PI*2); ctx.fill();

  // Shine
  ctx.fillStyle = 'rgba(255,255,255,0.55)';
  ctx.beginPath();
  ctx.ellipse(b.x - BR*0.28, b.y - BR*0.28, BR*0.28, BR*0.18, -0.5, 0, Math.PI*2);
  ctx.fill();
}

// ─── Player — humanoid top-down view ─────────────────────────────────────────
function drawPlayer(p) {
  const isMe = p.id === myId;
  const r    = PR; // 20

  // ── Rotated body — player faces their movement direction ──
  ctx.save();
  ctx.translate(p.x, p.y);
  // angle=0 means moving right; +π/2 makes local "up" (y<0) align with that direction
  ctx.rotate((p.angle ?? 0) + Math.PI / 2);
  if (isMe) { ctx.shadowColor = p.color; ctx.shadowBlur = 14; }

  // Ground shadow
  ctx.save(); ctx.shadowBlur = 0;
  ctx.globalAlpha = 0.18;
  ctx.fillStyle = '#000';
  ctx.beginPath(); ctx.ellipse(2, 4, r * 1.05, r * 0.62, 0, 0, Math.PI * 2); ctx.fill();
  ctx.restore();

  // ── Boots (white, behind body) ──
  ctx.fillStyle = '#f0f0f0';
  ctx.beginPath(); ctx.ellipse(-r*0.27, r*0.76, r*0.18, r*0.24, -0.15, 0, Math.PI*2); ctx.fill();
  ctx.beginPath(); ctx.ellipse( r*0.27, r*0.76, r*0.18, r*0.24,  0.15, 0, Math.PI*2); ctx.fill();

  // ── Shorts / thighs ──
  const shortsCol = p.team === 0 ? '#7a1515' : '#152870';
  ctx.fillStyle = shortsCol;
  ctx.beginPath(); ctx.ellipse(-r*0.25, r*0.44, r*0.21, r*0.30, -0.12, 0, Math.PI*2); ctx.fill();
  ctx.beginPath(); ctx.ellipse( r*0.25, r*0.44, r*0.21, r*0.30,  0.12, 0, Math.PI*2); ctx.fill();

  // ── Arms (same hue as jersey, spread sideways) ──
  const armCol = lightenColor(p.color, 18);
  ctx.fillStyle = armCol;
  ctx.beginPath(); ctx.ellipse(-r*0.72, r*0.02, r*0.21, r*0.34,  0.28, 0, Math.PI*2); ctx.fill();
  ctx.beginPath(); ctx.ellipse( r*0.72, r*0.02, r*0.21, r*0.34, -0.28, 0, Math.PI*2); ctx.fill();

  // ── Jersey body ──
  const jg = ctx.createRadialGradient(-r*0.18, -r*0.18, 0, 0, r*0.08, r*0.72);
  jg.addColorStop(0, lightenColor(p.color, 68));
  jg.addColorStop(0.5, lightenColor(p.color, 28));
  jg.addColorStop(1, p.color);
  ctx.fillStyle = jg;
  ctx.beginPath();
  ctx.moveTo(0, -r*0.56);
  ctx.bezierCurveTo( r*0.52, -r*0.52,  r*0.56,  r*0.22,  r*0.42,  r*0.50);
  ctx.bezierCurveTo( r*0.22,  r*0.60, -r*0.22,  r*0.60, -r*0.42,  r*0.50);
  ctx.bezierCurveTo(-r*0.56,  r*0.22, -r*0.52, -r*0.52,  0,       -r*0.56);
  ctx.closePath();
  ctx.fill();
  // Jersey outline
  ctx.strokeStyle = isMe ? 'rgba(255,255,255,0.95)' : 'rgba(255,255,255,0.5)';
  ctx.lineWidth   = isMe ? 2.2 : 1.6;
  ctx.stroke();

  // V-collar
  ctx.beginPath();
  ctx.moveTo(-r*0.19, -r*0.50);
  ctx.lineTo(0,        -r*0.24);
  ctx.lineTo( r*0.19, -r*0.50);
  ctx.strokeStyle = 'rgba(255,255,255,0.85)';
  ctx.lineWidth = 2.2; ctx.lineJoin = 'round';
  ctx.stroke();

  // Chest stripe (subtle)
  ctx.save();
  ctx.beginPath();
  ctx.moveTo(0, -r*0.56);
  ctx.bezierCurveTo( r*0.52, -r*0.52,  r*0.56,  r*0.22,  r*0.42,  r*0.50);
  ctx.bezierCurveTo( r*0.22,  r*0.60, -r*0.22,  r*0.60, -r*0.42,  r*0.50);
  ctx.bezierCurveTo(-r*0.56,  r*0.22, -r*0.52, -r*0.52,  0,       -r*0.56);
  ctx.closePath();
  ctx.clip();
  ctx.fillStyle = 'rgba(255,255,255,0.10)';
  ctx.fillRect(-r*1.2, -r*0.18, r*2.4, r*0.28);
  ctx.restore();

  // ── Century logo on chest ──
  const cReady = centuryLogo.complete && centuryLogo.naturalWidth > 0;
  if (cReady) {
    const lh = r * 0.40, lw = lh * (centuryLogo.naturalWidth / centuryLogo.naturalHeight);
    ctx.save(); ctx.globalAlpha = 0.85;
    ctx.drawImage(centuryLogo, -lw/2 - r*0.12, -r*0.12, lw, lh);
    ctx.restore();
  }

  // ── Jersey number ──
  const num = JERSEY_NUMS[p.team]?.[p.teamSlot] ?? (p.teamSlot + 1);
  ctx.save();
  ctx.font = `bold ${Math.round(r * 0.48)}px "Segoe UI", sans-serif`;
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.fillStyle = 'rgba(255,255,255,0.9)';
  ctx.fillText(num, r * 0.32, r * 0.30);
  ctx.restore();

  // ── Head ──
  // Head shadow
  ctx.save(); ctx.globalAlpha = 0.14; ctx.fillStyle = '#000';
  ctx.beginPath(); ctx.arc(1.5, -r*0.82, r*0.31, 0, Math.PI*2); ctx.fill();
  ctx.restore();
  // Skin
  const skinG = ctx.createRadialGradient(-r*0.07, -r*0.90, 0, 0, -r*0.80, r*0.30);
  skinG.addColorStop(0, '#f6cfa8');
  skinG.addColorStop(1, '#d4916e');
  ctx.fillStyle = skinG;
  ctx.beginPath(); ctx.arc(0, -r*0.80, r*0.28, 0, Math.PI*2); ctx.fill();
  // Hair (dark arc over the top half of head)
  ctx.save();
  ctx.beginPath();
  ctx.arc(0, -r*0.80, r*0.28, Math.PI*1.08, Math.PI*1.92);
  ctx.lineTo(0, -r*0.80);
  ctx.closePath();
  ctx.fillStyle = '#281808';
  ctx.fill();
  ctx.restore();

  ctx.restore(); // ── end rotated section ──

  // ── Name label (world-space, never rotated) ──
  ctx.save();
  ctx.font = 'bold 12px "Segoe UI", sans-serif';
  ctx.textAlign = 'center'; ctx.textBaseline = 'bottom';
  const nm  = p.name.slice(0, 12);
  const nw  = ctx.measureText(nm).width + 12;
  const nh  = 17;
  ctx.fillStyle = isMe ? 'rgba(243,156,18,0.92)'
                       : (p.team === 0 ? 'rgba(185,30,30,0.88)' : 'rgba(20,72,200,0.88)');
  roundRect(ctx, p.x - nw/2, p.y - r - 24, nw, nh, 5);
  ctx.fill();
  ctx.fillStyle = '#fff';
  ctx.fillText(nm, p.x, p.y - r - 8);
  ctx.restore();

  // ── "Me" gold marker ──
  if (isMe) {
    ctx.save();
    ctx.font = `bold ${Math.round(r * 0.42)}px sans-serif`;
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillStyle = '#f1c40f';
    ctx.fillText('▶', p.x, p.y - r - 36);
    ctx.restore();
  }
}

// ─── Goal flash ───────────────────────────────────────────────────────────────
function drawGoalFlash() {
  if (goalFlash <= 0) return;
  ctx.save();
  ctx.globalAlpha = goalFlash * 0.28;
  ctx.fillStyle   = goalFlashTeam === 0 ? '#e74c3c' : '#3498db';
  ctx.fillRect(0, 0, GW, GH);
  ctx.restore();
  goalFlash -= 0.022;
}

// ─── Render loop ─────────────────────────────────────────────────────────────
function render() {
  ctx.clearRect(0, 0, GW, GH);
  drawArena();
  drawBallTrail();
  drawBall(renderBall);
  renderPlayers.forEach(drawPlayer);
  drawConfetti();
  drawGoalFlash();
}

function gameLoop() {
  updateInterpolation();
  updateBallTrail(renderBall.x, renderBall.y);
  updateConfetti();
  render();
  rafId = requestAnimationFrame(gameLoop);
}
function stopGameLoop() {
  if (rafId)     { cancelAnimationFrame(rafId); rafId = null; }
  if (inputLoop) { clearInterval(inputLoop);    inputLoop = null; }
}

// ─── HUD ──────────────────────────────────────────────────────────────────────
function updateHUD(state) {
  document.getElementById('score0').textContent = state.score[0];
  document.getElementById('score1').textContent = state.score[1];
  const secs = Math.ceil(state.timer);
  const m = Math.floor(secs / 60), s = secs % 60;
  const el = document.getElementById('timer-display');
  el.textContent = `${m}:${s < 10 ? '0' : ''}${s}`;
  el.classList.toggle('urgent', state.timer <= 15);
}

// ─── Goal banner ──────────────────────────────────────────────────────────────
const goalBanner = document.getElementById('goal-banner');
const goalText   = document.getElementById('goal-text');
function showGoalBanner(team) {
  goalText.style.color = team === 0 ? '#e74c3c' : '#3498db';
  goalText.textContent = 'GOAL!';
  goalBanner.classList.add('show');
  setTimeout(() => goalBanner.classList.remove('show'), 2200);
}

// ─── Countdown ────────────────────────────────────────────────────────────────
const cntOverlay = document.getElementById('countdown-overlay');
const cntNum     = document.getElementById('cnt-num');
function showCountdown(fromNum) {
  let n = fromNum; cntOverlay.classList.add('show'); cntNum.textContent = n;
  const tick = () => {
    n--;
    if (n <= 0) { cntOverlay.classList.remove('show'); return; }
    cntNum.textContent = n;
    cntNum.style.animation = 'none'; void cntNum.offsetWidth; cntNum.style.animation = '';
    setTimeout(tick, 1000);
  };
  setTimeout(tick, 1000);
}

// ─── Mouse / Touch ───────────────────────────────────────────────────────────
function getGameXY(cx, cy) {
  const r = canvas.getBoundingClientRect();
  return { x: (cx - r.left) / canvasScale, y: (cy - r.top) / canvasScale };
}
function sendInput() {
  if (socket) socket.emit('input', { held: mouseHeld, tx: mouseX, ty: mouseY });
}

canvas.addEventListener('mousedown', e => {
  if (e.button !== 0) return;
  mouseHeld = true;
  const p = getGameXY(e.clientX, e.clientY); mouseX = p.x; mouseY = p.y;
  sendInput();
});
canvas.addEventListener('mousemove', e => {
  const p = getGameXY(e.clientX, e.clientY); mouseX = p.x; mouseY = p.y;
  if (mouseHeld) sendInput();
});
canvas.addEventListener('mouseup',    () => { mouseHeld = false; sendInput(); });
canvas.addEventListener('mouseleave', () => { mouseHeld = false; sendInput(); });

canvas.addEventListener('touchstart', e => {
  e.preventDefault(); mouseHeld = true;
  const p = getGameXY(e.touches[0].clientX, e.touches[0].clientY);
  mouseX = p.x; mouseY = p.y; sendInput();
}, { passive: false });
canvas.addEventListener('touchmove', e => {
  e.preventDefault();
  const p = getGameXY(e.touches[0].clientX, e.touches[0].clientY);
  mouseX = p.x; mouseY = p.y; sendInput();
}, { passive: false });
canvas.addEventListener('touchend', e => {
  e.preventDefault(); mouseHeld = false; sendInput();
}, { passive: false });

// ─── Socket ───────────────────────────────────────────────────────────────────
function initSocket() {
  socket = io();

  socket.on('joined', d => {
    myId = d.myId; myIdx = d.idx; myTeam = d.team;
    document.getElementById('lobby-code').textContent = d.code;
    showScreen('lobby');
  });

  socket.on('lobby', data => renderLobbySlots(data));

  socket.on('starting', d => { showCountdown(d.in); playWhistleSound(); });

  socket.on('start', () => {
    mouseHeld = false; confetti = []; ballTrail = []; goalFlash = 0;
    renderPlayers = []; renderBall = { x: GW / 2, y: GH / 2 };
    // Send inputs at 50 fps (matches server tick) — minimises perceived lag on LAN
    if (inputLoop) clearInterval(inputLoop);
    inputLoop = setInterval(sendInput, 20);
    document.getElementById('goal-banner').classList.remove('show');
    showScreen('game');
    gameLoop();
  });

  socket.on('state', state => {
    gameState = state;
    updateHUD(state);
    if (state.winner !== null) showEndScreen(state);
  });

  socket.on('goal', d => {
    goalFlash = 1; goalFlashTeam = d.scoringTeam;
    showGoalBanner(d.scoringTeam);
    spawnConfetti(); playGoalSound();
  });

  socket.on('nearMiss', () => playNearMissSound());

  socket.on('abandoned', d => {
    stopGameLoop();
    document.getElementById('dc-msg').textContent = `${d.name} disconnected. Game ended.`;
    document.getElementById('dc-overlay').classList.add('show');
  });

  socket.on('err', msg => showError('main-error', msg));

  socket.on('disconnect', () => {
    if (screens.game.classList.contains('active') || screens.lobby.classList.contains('active')) {
      stopGameLoop();
      document.getElementById('dc-msg').textContent = 'Connection to server lost.';
      document.getElementById('dc-overlay').classList.add('show');
    }
  });
}

// ─── Lobby slots ──────────────────────────────────────────────────────────────
function renderLobbySlots(data) {
  const grid = document.getElementById('player-slots-grid');
  const statusEl = document.getElementById('lobby-status-text');
  grid.innerHTML = '';

  for (let i = 0; i < data.mode; i++) {
    const p   = data.players[i];
    const div = document.createElement('div');
    div.className = 'player-slot ' + (p ? 'filled' : 'slot-empty');
    if (p && data.players[myIdx] && p.name === data.players[myIdx].name && i === myIdx)
      div.classList.add('me');

    const dot = document.createElement('div');
    dot.className  = 'slot-dot';
    dot.style.background = p ? p.color : 'rgba(255,255,255,0.1)';
    div.appendChild(dot);

    const info = document.createElement('div');
    const nm   = document.createElement('div'); nm.className = 'slot-name';
    nm.textContent = p ? p.name : `Player ${i + 1}`;
    const tm   = document.createElement('div'); tm.className = 'slot-team';
    tm.textContent = p ? (p.team === 0 ? '● Red Team' : '● Blue Team') : 'Waiting…';
    if (p) tm.style.color = p.color;
    info.appendChild(nm); info.appendChild(tm); div.appendChild(info);
    grid.appendChild(div);
  }

  const waiting = data.mode - data.players.length;
  statusEl.textContent = waiting > 0
    ? `Waiting for ${waiting} more player${waiting > 1 ? 's' : ''}…`
    : 'Room full — starting soon!';
}

// ─── End screen ───────────────────────────────────────────────────────────────
function showEndScreen(state) {
  stopGameLoop();
  const isDraw = state.winner === -1;
  document.getElementById('end-trophy').textContent    = isDraw ? '🤝' : '🏆';
  document.getElementById('end-title').textContent     = isDraw ? "It's a Draw!" : 'Winner';
  document.getElementById('end-winner-name').textContent =
    isDraw ? 'Evenly Matched!' : (state.winner === 0 ? 'Red Team Wins!' : 'Blue Team Wins!');
  document.getElementById('end-winner-name').style.color =
    isDraw ? '#f39c12' : (state.winner === 0 ? '#e74c3c' : '#3498db');
  document.getElementById('end-score').textContent = `${state.score[0]} — ${state.score[1]}`;

  const c0 = document.getElementById('end-chip0');
  const c1 = document.getElementById('end-chip1');
  c0.textContent = 'Red Team';   c0.style.cssText = 'background:rgba(231,76,60,0.2);color:#e74c3c;border:1px solid rgba(231,76,60,0.4);padding:6px 16px;border-radius:20px;font-size:13px;font-weight:700';
  c1.textContent = 'Blue Team';  c1.style.cssText = 'background:rgba(52,152,219,0.2);color:#3498db;border:1px solid rgba(52,152,219,0.4);padding:6px 16px;border-radius:20px;font-size:13px;font-weight:700';

  playWhistleSound();
  setTimeout(() => spawnConfetti(), 300);
  setTimeout(() => showScreen('end'), 600);
}

// ─── Errors ───────────────────────────────────────────────────────────────────
function showError(id, msg) {
  const el = document.getElementById(id);
  el.textContent = msg; el.classList.add('show');
  setTimeout(() => el.classList.remove('show'), 4000);
}

// ─── Buttons ──────────────────────────────────────────────────────────────────
document.getElementById('btn-create').addEventListener('click', () => {
  const name = document.getElementById('inp-name').value.trim();
  const mode = document.getElementById('sel-mode').value;
  if (!name) return showError('main-error', 'Please enter your name first.');
  if (!socket) initSocket();
  socket.emit('create', { name, mode });
});

document.getElementById('btn-join').addEventListener('click', () => {
  const name = document.getElementById('inp-name').value.trim();
  const code = document.getElementById('inp-code').value.trim().toUpperCase();
  if (!name) return showError('main-error', 'Please enter your name first.');
  if (code.length !== 4) return showError('main-error', 'Enter the 4-letter room code.');
  if (!socket) initSocket();
  socket.emit('join', { name, code });
});

document.getElementById('inp-code').addEventListener('input', function () {
  this.value = this.value.toUpperCase().replace(/[^A-Z0-9]/g, '');
});

document.getElementById('btn-back-lobby').addEventListener('click', () => {
  if (socket) socket.disconnect(); socket = null; showScreen('main');
});

document.getElementById('copy-code-btn').addEventListener('click', () => {
  const code = document.getElementById('lobby-code').textContent;
  navigator.clipboard.writeText(code).then(() => {
    document.getElementById('copy-code-btn').textContent = '✓ Copied!';
    setTimeout(() => { document.getElementById('copy-code-btn').textContent = '📋 Click to copy'; }, 2000);
  });
});

document.getElementById('btn-play-again').addEventListener('click', () => {
  stopGameLoop();
  if (socket) socket.disconnect(); socket = null;
  myId = myIdx = myTeam = null;
  gameState = { players: [], ball: { x: GW/2, y: GH/2 }, score: [0,0], timer: 120, goalCooldown: 0, winner: null };
  confetti = []; ballTrail = [];
  showScreen('main');
});

document.getElementById('btn-dc-back').addEventListener('click', () => {
  document.getElementById('dc-overlay').classList.remove('show');
  if (socket) { socket.disconnect(); socket = null; }
  stopGameLoop(); showScreen('main');
});

// Unlock AudioContext on first user interaction (works on iOS Safari too)
function unlockAudio() { const ac = getAudio(); if (ac && ac.state === 'suspended') ac.resume(); }
document.addEventListener('click',      unlockAudio, { once: true });
document.addEventListener('touchstart', unlockAudio, { once: true });
