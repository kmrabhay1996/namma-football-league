'use strict';

// ─── Game Constants (must match server.js) ────────────────────────────────────
const GW   = 900;
const GH   = 560;
const WALL = 38;
const FL   = WALL;
const FR   = GW - WALL;
const FT   = WALL;
const FB   = GH - WALL;
const GOAL_H = 140;
const GYT  = Math.round((GH - GOAL_H) / 2);
const GYB  = GYT + GOAL_H;
const PR   = 18;
const BR   = 11;

// ─── DOM refs ─────────────────────────────────────────────────────────────────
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

const canvas   = document.getElementById('gameCanvas');
const ctx      = canvas.getContext('2d');
canvas.width   = GW;
canvas.height  = GH;

// Scale canvas to fit window
let canvasScale = 1;
function resizeCanvas() {
  const margin = 20;
  const hudH   = 56;
  const maxW   = window.innerWidth  - margin;
  const maxH   = window.innerHeight - hudH - 40;
  canvasScale  = Math.min(maxW / GW, maxH / GH, 1.4);
  canvas.style.width  = (GW * canvasScale) + 'px';
  canvas.style.height = (GH * canvasScale) + 'px';
  document.getElementById('hud').style.width = (GW * canvasScale) + 'px';
}
resizeCanvas();
window.addEventListener('resize', resizeCanvas);

// ─── State ────────────────────────────────────────────────────────────────────
let socket, myId, myIdx, myTeam, myColor;
let roomCode = '';

let gameState = {
  players: [],
  ball: { x: GW / 2, y: GH / 2 },
  score: [0, 0],
  timer: 120,
  goalCooldown: 0,
  winner: null,
};

let mouseHeld = false;
let mouseX = GW / 2, mouseY = GH / 2;
let rafId = null;

// Goal flash
let goalFlash = 0;
let goalFlashTeam = -1;

// ─── Century Logo ─────────────────────────────────────────────────────────────
const centuryLogo = new Image();
centuryLogo.src = '/assets/Century Logo_White.png';
// Don't block on load error

// ─── Audio System ─────────────────────────────────────────────────────────────
let audioCtx = null;

function getAudio() {
  if (!audioCtx) {
    try { audioCtx = new (window.AudioContext || window.webkitAudioContext)(); } catch(e) {}
  }
  return audioCtx;
}

function playGoalSound() {
  const ac = getAudio(); if (!ac) return;
  // Rising fanfare arpeggio
  [261.6, 329.6, 392.0, 523.3, 659.3].forEach((freq, i) => {
    const osc  = ac.createOscillator();
    const gain = ac.createGain();
    osc.connect(gain); gain.connect(ac.destination);
    osc.type            = 'triangle';
    osc.frequency.value = freq;
    const t = ac.currentTime + i * 0.10;
    gain.gain.setValueAtTime(0, t);
    gain.gain.linearRampToValueAtTime(0.22, t + 0.04);
    gain.gain.exponentialRampToValueAtTime(0.001, t + 0.45);
    osc.start(t); osc.stop(t + 0.5);
  });

  // Crowd noise burst
  const sr  = ac.sampleRate;
  const buf = ac.createBuffer(1, sr * 1.8, sr);
  const dat = buf.getChannelData(0);
  for (let i = 0; i < dat.length; i++) dat[i] = (Math.random() * 2 - 1) * 0.12;

  // Low-pass filter for "crowd" feel
  const filt = ac.createBiquadFilter();
  filt.type = 'lowpass'; filt.frequency.value = 1200;

  const src  = ac.createBufferSource();
  const gn   = ac.createGain();
  src.buffer = buf;
  src.connect(filt); filt.connect(gn); gn.connect(ac.destination);
  const t0 = ac.currentTime + 0.15;
  gn.gain.setValueAtTime(0.18, t0);
  gn.gain.linearRampToValueAtTime(0.25, t0 + 0.3);
  gn.gain.exponentialRampToValueAtTime(0.001, t0 + 1.8);
  src.start(t0); src.stop(t0 + 1.85);
}

function playNearMissSound() {
  const ac = getAudio(); if (!ac) return;
  // Descending "awww"
  const osc  = ac.createOscillator();
  const gain = ac.createGain();
  osc.connect(gain); gain.connect(ac.destination);
  osc.type = 'sine';
  const t = ac.currentTime;
  osc.frequency.setValueAtTime(480, t);
  osc.frequency.exponentialRampToValueAtTime(220, t + 0.55);
  gain.gain.setValueAtTime(0.12, t);
  gain.gain.exponentialRampToValueAtTime(0.001, t + 0.65);
  osc.start(t); osc.stop(t + 0.7);

  // Crowd noise too (softer)
  const sr  = ac.sampleRate;
  const buf = ac.createBuffer(1, sr * 0.9, sr);
  const dat = buf.getChannelData(0);
  for (let i = 0; i < dat.length; i++) dat[i] = (Math.random() * 2 - 1) * 0.08;
  const filt = ac.createBiquadFilter();
  filt.type = 'lowpass'; filt.frequency.value = 900;
  const src  = ac.createBufferSource();
  const gn   = ac.createGain();
  src.buffer = buf;
  src.connect(filt); filt.connect(gn); gn.connect(ac.destination);
  gn.gain.setValueAtTime(0.1, t + 0.1);
  gn.gain.exponentialRampToValueAtTime(0.001, t + 0.9);
  src.start(t + 0.1); src.stop(t + 0.95);
}

function playWhistleSound() {
  const ac = getAudio(); if (!ac) return;
  const osc  = ac.createOscillator();
  const gain = ac.createGain();
  osc.connect(gain); gain.connect(ac.destination);
  osc.type = 'sine'; osc.frequency.value = 1480;
  const t = ac.currentTime;
  gain.gain.setValueAtTime(0, t);
  gain.gain.linearRampToValueAtTime(0.28, t + 0.03);
  gain.gain.setValueAtTime(0.28, t + 0.18);
  gain.gain.exponentialRampToValueAtTime(0.001, t + 0.38);
  osc.start(t); osc.stop(t + 0.4);
  // Second blast
  const osc2  = ac.createOscillator();
  const gain2 = ac.createGain();
  osc2.connect(gain2); gain2.connect(ac.destination);
  osc2.type = 'sine'; osc2.frequency.value = 1520;
  const t2 = t + 0.5;
  gain2.gain.setValueAtTime(0, t2);
  gain2.gain.linearRampToValueAtTime(0.25, t2 + 0.03);
  gain2.gain.setValueAtTime(0.25, t2 + 0.22);
  gain2.gain.exponentialRampToValueAtTime(0.001, t2 + 0.48);
  osc2.start(t2); osc2.stop(t2 + 0.5);
}

// ─── Confetti ─────────────────────────────────────────────────────────────────
const CONF_COLORS = ['#e74c3c','#3498db','#f1c40f','#2ecc71','#e67e22','#9b59b6','#1abc9c','#fff'];
let confetti = [];

function spawnConfetti() {
  for (let i = 0; i < 110; i++) {
    confetti.push({
      x:    Math.random() * GW,
      y:    -10 - Math.random() * 80,
      vx:   (Math.random() - 0.5) * 5,
      vy:   Math.random() * 3.5 + 1.5,
      w:    Math.random() * 9 + 4,
      h:    Math.random() * 5 + 3,
      rot:  Math.random() * Math.PI * 2,
      rotV: (Math.random() - 0.5) * 0.18,
      color: CONF_COLORS[Math.floor(Math.random() * CONF_COLORS.length)],
      life: 1,
    });
  }
}

function updateConfetti() {
  confetti = confetti.filter(c => c.life > 0.02);
  confetti.forEach(c => {
    c.x   += c.vx;
    c.y   += c.vy;
    c.rot += c.rotV;
    c.vx  *= 0.99;
    c.life -= 0.009;
  });
}

function drawConfetti() {
  confetti.forEach(c => {
    ctx.save();
    ctx.globalAlpha = Math.min(c.life * 2, 1);
    ctx.translate(c.x, c.y);
    ctx.rotate(c.rot);
    ctx.fillStyle = c.color;
    ctx.fillRect(-c.w / 2, -c.h / 2, c.w, c.h);
    ctx.restore();
  });
}

// ─── Ball sparkle ─────────────────────────────────────────────────────────────
let ballTrail = [];

function updateBallTrail(bx, by) {
  ballTrail.push({ x: bx, y: by, life: 1 });
  if (ballTrail.length > 8) ballTrail.shift();
  ballTrail.forEach(t => { t.life -= 0.14; });
  ballTrail = ballTrail.filter(t => t.life > 0);
}

function drawBallTrail() {
  ballTrail.forEach((t, i) => {
    const r = BR * 0.5 * (i / ballTrail.length);
    ctx.beginPath();
    ctx.arc(t.x, t.y, Math.max(r, 1), 0, Math.PI * 2);
    ctx.fillStyle = `rgba(255,255,255,${t.life * 0.25})`;
    ctx.fill();
  });
}

// ─── Rendering ────────────────────────────────────────────────────────────────
function drawArena() {
  // ── Overall dark arena background ──
  ctx.fillStyle = '#0a1428';
  ctx.fillRect(0, 0, GW, GH);

  // ── Left goal net area ──
  ctx.fillStyle = 'rgba(255,255,255,0.04)';
  ctx.fillRect(0, GYT, FL, GOAL_H);

  // ── Right goal net area ──
  ctx.fillStyle = 'rgba(255,255,255,0.04)';
  ctx.fillRect(FR, GYT, WALL, GOAL_H);

  // ── Wall colour (covers top/bottom & non-goal side strips) ──
  const wc = '#111d33';
  ctx.fillStyle = wc;
  ctx.fillRect(0, 0, GW, FT);                        // top wall
  ctx.fillRect(0, FB, GW, GH - FB);                  // bottom wall
  ctx.fillRect(0, FT, FL, GYT - FT);                 // left-wall top segment
  ctx.fillRect(0, GYB, FL, FB - GYB);                // left-wall bottom segment
  ctx.fillRect(FR, FT, WALL, GYT - FT);              // right-wall top segment
  ctx.fillRect(FR, GYB, WALL, FB - GYB);             // right-wall bottom segment

  // ── Field turf ──
  const fw = FR - FL, fh = FB - FT;
  const grad = ctx.createLinearGradient(FL, FT, FL, FB);
  grad.addColorStop(0,   '#1a6b30');
  grad.addColorStop(0.5, '#1e7a35');
  grad.addColorStop(1,   '#1a6b30');
  ctx.fillStyle = grad;
  ctx.fillRect(FL, FT, fw, fh);

  // Lawn stripe overlay
  const stripes = 10;
  const sw = fw / stripes;
  ctx.fillStyle = 'rgba(0,0,0,0.04)';
  for (let i = 0; i < stripes; i += 2) {
    ctx.fillRect(FL + i * sw, FT, sw, fh);
  }

  // ── Field lines ──
  ctx.save();
  ctx.strokeStyle = 'rgba(255,255,255,0.65)';
  ctx.lineWidth   = 2;

  // Field border
  ctx.strokeRect(FL + 1, FT + 1, fw - 2, fh - 2);

  // Centre line
  ctx.beginPath();
  ctx.moveTo(GW / 2, FT); ctx.lineTo(GW / 2, FB);
  ctx.stroke();

  // Centre circle
  ctx.beginPath();
  ctx.arc(GW / 2, GH / 2, 65, 0, Math.PI * 2);
  ctx.stroke();

  // Centre dot
  ctx.fillStyle = 'rgba(255,255,255,0.65)';
  ctx.beginPath(); ctx.arc(GW / 2, GH / 2, 4, 0, Math.PI * 2); ctx.fill();

  // Penalty areas
  const paw = 90, pah = 220;
  const pay = GH / 2 - pah / 2;
  ctx.strokeRect(FL + 1, pay, paw, pah);
  ctx.strokeRect(FR - paw - 1, pay, paw, pah);

  // Penalty spots
  ctx.fillStyle = 'rgba(255,255,255,0.65)';
  ctx.beginPath(); ctx.arc(FL + 60, GH / 2, 3, 0, Math.PI * 2); ctx.fill();
  ctx.beginPath(); ctx.arc(FR - 60, GH / 2, 3, 0, Math.PI * 2); ctx.fill();

  ctx.restore();

  // ── Goal posts ──
  const gpW = 7;
  ctx.fillStyle = '#ffffff';
  // Left goal: top post
  ctx.fillRect(FL - gpW / 2, GYT - 3, gpW, 6);
  // Left goal: bottom post
  ctx.fillRect(FL - gpW / 2, GYB - 3, gpW, 6);
  // Right goal: top post
  ctx.fillRect(FR - gpW / 2, GYT - 3, gpW, 6);
  // Right goal: bottom post
  ctx.fillRect(FR - gpW / 2, GYB - 3, gpW, 6);

  // ── Goal net lines ──
  ctx.strokeStyle = 'rgba(255,255,255,0.18)';
  ctx.lineWidth   = 1;
  // Left net vertical back line
  ctx.beginPath(); ctx.moveTo(1, GYT); ctx.lineTo(1, GYB); ctx.stroke();
  // Left net horizontals
  for (let y = GYT + 14; y < GYB; y += 14) {
    ctx.beginPath(); ctx.moveTo(1, y); ctx.lineTo(FL, y); ctx.stroke();
  }
  // Right net vertical back line
  ctx.beginPath(); ctx.moveTo(GW - 1, GYT); ctx.lineTo(GW - 1, GYB); ctx.stroke();
  // Right net horizontals
  for (let y = GYT + 14; y < GYB; y += 14) {
    ctx.beginPath(); ctx.moveTo(FR, y); ctx.lineTo(GW - 1, y); ctx.stroke();
  }

  // ── Wall edge highlight ──
  ctx.strokeStyle = 'rgba(255,255,255,0.08)';
  ctx.lineWidth   = 1;
  ctx.strokeRect(0.5, 0.5, GW - 1, GH - 1);

  // ── Century branding on top & bottom walls ──
  drawWallBranding();
}

function drawWallBranding() {
  const logoReady = centuryLogo.complete && centuryLogo.naturalWidth > 0;

  // Top wall brand strip
  ctx.save();
  ctx.globalAlpha = 0.30;
  if (logoReady) {
    const lh = 20;
    const lw = lh * (centuryLogo.naturalWidth / centuryLogo.naturalHeight);
    // Top wall — centre and two sides
    ctx.drawImage(centuryLogo, GW / 2 - lw / 2, (FT - lh) / 2, lw, lh);
    ctx.drawImage(centuryLogo, FL + 60 - lw / 2, (FT - lh) / 2, lw, lh);
    ctx.drawImage(centuryLogo, FR - 60 - lw / 2, (FT - lh) / 2, lw, lh);
    // Bottom wall
    const by = FB + (GH - FB - lh) / 2;
    ctx.drawImage(centuryLogo, GW / 2 - lw / 2, by, lw, lh);
    ctx.drawImage(centuryLogo, FL + 60 - lw / 2, by, lw, lh);
    ctx.drawImage(centuryLogo, FR - 60 - lw / 2, by, lw, lh);
    // Centre circle (very faint watermark)
    ctx.globalAlpha = 0.10;
    const clh = 36;
    const clw = clh * (centuryLogo.naturalWidth / centuryLogo.naturalHeight);
    ctx.drawImage(centuryLogo, GW / 2 - clw / 2, GH / 2 - clh / 2, clw, clh);
  } else {
    // Fallback text branding
    ctx.font = 'bold 11px "Segoe UI", sans-serif';
    ctx.fillStyle = 'rgba(243,156,18,0.5)';
    ctx.textAlign = 'center';
    ctx.fillText('CENTURY REALTY', GW / 2, FT / 2 + 4);
    ctx.fillText('CENTURY REALTY', GW / 2, FB + (GH - FB) / 2 + 4);
    ctx.globalAlpha = 0.06;
    ctx.font = 'bold 18px "Segoe UI", sans-serif';
    ctx.fillText('CENTURY', GW / 2, GH / 2 + 6);
  }
  ctx.restore();
}

function drawBall(b) {
  drawBallTrail();

  // Shadow
  ctx.save();
  ctx.globalAlpha = 0.3;
  ctx.fillStyle = '#000';
  ctx.beginPath();
  ctx.ellipse(b.x + 3, b.y + 4, BR * 0.9, BR * 0.55, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();

  // Ball body
  const ballGrad = ctx.createRadialGradient(b.x - BR * 0.3, b.y - BR * 0.3, 1, b.x, b.y, BR);
  ballGrad.addColorStop(0,   '#ffffff');
  ballGrad.addColorStop(0.6, '#e8e8e8');
  ballGrad.addColorStop(1,   '#bbb');
  ctx.beginPath();
  ctx.arc(b.x, b.y, BR, 0, Math.PI * 2);
  ctx.fillStyle = ballGrad;
  ctx.fill();

  // Pentagon pattern (simplified — 5 dark patches)
  ctx.fillStyle = 'rgba(30,30,30,0.75)';
  ctx.strokeStyle = 'rgba(30,30,30,0.75)';
  ctx.lineWidth = 0.8;
  const patches = 5;
  const patchR  = BR * 0.34;
  for (let i = 0; i < patches; i++) {
    const ang = (i / patches) * Math.PI * 2 - Math.PI / 2;
    const px  = b.x + Math.cos(ang) * BR * 0.56;
    const py  = b.y + Math.sin(ang) * BR * 0.56;
    ctx.beginPath();
    ctx.arc(px, py, patchR, 0, Math.PI * 2);
    ctx.fill();
  }
  // Centre patch
  ctx.beginPath(); ctx.arc(b.x, b.y, patchR, 0, Math.PI * 2); ctx.fill();

  // Shine
  ctx.fillStyle = 'rgba(255,255,255,0.55)';
  ctx.beginPath();
  ctx.ellipse(b.x - BR * 0.28, b.y - BR * 0.28, BR * 0.28, BR * 0.18, -0.5, 0, Math.PI * 2);
  ctx.fill();
}

function drawPlayer(p) {
  const isMe = p.id === myId;

  ctx.save();
  ctx.translate(p.x, p.y);

  // Outer glow for my player
  if (isMe) {
    ctx.shadowColor  = p.color;
    ctx.shadowBlur   = 14;
  }

  // Shadow
  ctx.save();
  ctx.shadowBlur = 0;
  ctx.globalAlpha = 0.25;
  ctx.fillStyle = '#000';
  ctx.beginPath();
  ctx.ellipse(3, 5, PR * 0.85, PR * 0.5, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();

  // Jersey (main body — slightly octagonal for "low poly" feel)
  ctx.beginPath();
  const sides = 8;
  for (let i = 0; i < sides; i++) {
    const ang = (i / sides) * Math.PI * 2 - Math.PI / 2;
    const r   = i % 2 === 0 ? PR : PR * 0.88;
    const x   = Math.cos(ang) * r;
    const y   = Math.sin(ang) * r;
    i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y);
  }
  ctx.closePath();

  const bodyGrad = ctx.createRadialGradient(-PR * 0.25, -PR * 0.25, 1, 0, 0, PR);
  bodyGrad.addColorStop(0, lightenColor(p.color, 40));
  bodyGrad.addColorStop(1, p.color);
  ctx.fillStyle   = bodyGrad;
  ctx.fill();
  ctx.strokeStyle = 'rgba(255,255,255,0.5)';
  ctx.lineWidth   = isMe ? 2.5 : 1.5;
  ctx.stroke();

  // Jersey stripes (horizontal)
  ctx.save();
  ctx.clip();
  ctx.globalAlpha = 0.15;
  ctx.fillStyle   = '#fff';
  ctx.fillRect(-PR, -PR * 0.15, PR * 2, PR * 0.3);
  ctx.restore();

  // Direction indicator (small triangle pointing in movement direction)
  if (p.angle !== undefined) {
    ctx.save();
    ctx.rotate(p.angle);
    ctx.beginPath();
    ctx.moveTo(PR * 0.65, 0);
    ctx.lineTo(PR * 0.35, -PR * 0.25);
    ctx.lineTo(PR * 0.35,  PR * 0.25);
    ctx.closePath();
    ctx.fillStyle = 'rgba(255,255,255,0.7)';
    ctx.fill();
    ctx.restore();
  }

  // "Me" crown indicator
  if (isMe) {
    ctx.fillStyle = '#f39c12';
    ctx.font = `bold ${PR * 0.7}px sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('★', 0, 0);
  }

  ctx.restore(); // undo translate + shadow

  // Name label above player
  const nameY = p.y - PR - 18;
  ctx.save();
  ctx.font         = `bold 11px "Segoe UI", sans-serif`;
  ctx.textAlign    = 'center';
  ctx.textBaseline = 'bottom';

  // Name background pill
  const nm    = p.name.split(' ')[0]; // first name only to save space
  const nw    = ctx.measureText(nm).width + 12;
  const nh    = 16;
  const nx    = p.x - nw / 2;
  const ny    = nameY - nh;

  ctx.fillStyle   = 'rgba(0,0,0,0.55)';
  roundRect(ctx, nx, ny, nw, nh, 5);
  ctx.fill();

  ctx.fillStyle = p.id === myId ? '#f39c12' : '#fff';
  ctx.fillText(nm, p.x, nameY);
  ctx.restore();
}

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + r);
  ctx.lineTo(x + w, y + h - r);
  ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  ctx.lineTo(x + r, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
}

function lightenColor(hex, amt) {
  let r = parseInt(hex.slice(1, 3), 16);
  let g = parseInt(hex.slice(3, 5), 16);
  let b = parseInt(hex.slice(5, 7), 16);
  r = Math.min(255, r + amt);
  g = Math.min(255, g + amt);
  b = Math.min(255, b + amt);
  return `rgb(${r},${g},${b})`;
}

// ─── Goal flash overlay ───────────────────────────────────────────────────────
function drawGoalFlash() {
  if (goalFlash <= 0) return;
  const teamColor = goalFlashTeam === 0 ? '#e74c3c' : '#3498db';
  ctx.save();
  ctx.globalAlpha = goalFlash * 0.28;
  ctx.fillStyle   = teamColor;
  ctx.fillRect(0, 0, GW, GH);
  ctx.restore();
  goalFlash -= 0.025;
}

// ─── Main render loop ─────────────────────────────────────────────────────────
function render() {
  ctx.clearRect(0, 0, GW, GH);
  drawArena();
  drawBallTrail();
  drawBall(gameState.ball);
  gameState.players.forEach(drawPlayer);
  drawConfetti();
  drawGoalFlash();
  updateConfetti();
  updateBallTrail(gameState.ball.x, gameState.ball.y);
}

function gameLoop() {
  render();
  rafId = requestAnimationFrame(gameLoop);
}

function stopGameLoop() {
  if (rafId) { cancelAnimationFrame(rafId); rafId = null; }
}

// ─── HUD Updates ─────────────────────────────────────────────────────────────
function updateHUD(state) {
  document.getElementById('score0').textContent = state.score[0];
  document.getElementById('score1').textContent = state.score[1];

  const secs  = Math.ceil(state.timer);
  const m     = Math.floor(secs / 60);
  const s     = secs % 60;
  const timerEl = document.getElementById('timer-display');
  timerEl.textContent = `${m}:${s < 10 ? '0' : ''}${s}`;
  timerEl.classList.toggle('urgent', state.timer <= 15);
}

// ─── Goal Banner ──────────────────────────────────────────────────────────────
const goalBanner = document.getElementById('goal-banner');
const goalText   = document.getElementById('goal-text');

function showGoalBanner(scoringTeam) {
  const color = scoringTeam === 0 ? '#e74c3c' : '#3498db';
  goalText.textContent  = 'GOAL!';
  goalText.style.color  = color;
  goalBanner.classList.add('show');
  setTimeout(() => goalBanner.classList.remove('show'), 2200);
}

// ─── Countdown ────────────────────────────────────────────────────────────────
const cntOverlay = document.getElementById('countdown-overlay');
const cntNum     = document.getElementById('cnt-num');

function showCountdown(fromNum, callback) {
  let n = fromNum;
  cntOverlay.classList.add('show');
  cntNum.textContent = n;

  const tick = () => {
    n--;
    if (n <= 0) {
      cntOverlay.classList.remove('show');
      if (callback) callback();
      return;
    }
    cntNum.textContent = n;
    // Re-trigger animation
    cntNum.style.animation = 'none';
    void cntNum.offsetWidth;
    cntNum.style.animation = '';
    setTimeout(tick, 1000);
  };
  setTimeout(tick, 1000);
}

// ─── Mouse / Touch input ──────────────────────────────────────────────────────
function getGameXY(clientX, clientY) {
  const rect = canvas.getBoundingClientRect();
  return {
    x: (clientX - rect.left) / canvasScale,
    y: (clientY - rect.top)  / canvasScale,
  };
}

function sendInput() {
  if (!socket) return;
  socket.emit('input', { held: mouseHeld, tx: mouseX, ty: mouseY });
}

canvas.addEventListener('mousedown', e => {
  if (e.button !== 0) return;
  mouseHeld = true;
  const p = getGameXY(e.clientX, e.clientY);
  mouseX = p.x; mouseY = p.y;
  sendInput();
});

canvas.addEventListener('mousemove', e => {
  const p = getGameXY(e.clientX, e.clientY);
  mouseX = p.x; mouseY = p.y;
  if (mouseHeld) sendInput();
});

canvas.addEventListener('mouseup',    () => { mouseHeld = false; sendInput(); });
canvas.addEventListener('mouseleave', () => { mouseHeld = false; sendInput(); });

// Touch support
canvas.addEventListener('touchstart', e => {
  e.preventDefault();
  mouseHeld = true;
  const t = e.touches[0];
  const p = getGameXY(t.clientX, t.clientY);
  mouseX = p.x; mouseY = p.y;
  sendInput();
}, { passive: false });

canvas.addEventListener('touchmove', e => {
  e.preventDefault();
  const t = e.touches[0];
  const p = getGameXY(t.clientX, t.clientY);
  mouseX = p.x; mouseY = p.y;
  sendInput();
}, { passive: false });

canvas.addEventListener('touchend', e => {
  e.preventDefault();
  mouseHeld = false;
  sendInput();
}, { passive: false });

// ─── Socket.io setup ──────────────────────────────────────────────────────────
function initSocket() {
  socket = io();

  socket.on('joined', data => {
    myId     = data.myId;
    myIdx    = data.idx;
    myTeam   = data.team;
    myColor  = data.color;
    roomCode = data.code;

    document.getElementById('lobby-code').textContent = data.code;
    showScreen('lobby');
  });

  socket.on('lobby', data => {
    renderLobbySlots(data);
  });

  socket.on('starting', data => {
    showCountdown(data.in);
    playWhistleSound();
  });

  socket.on('start', () => {
    mouseHeld = false;
    confetti  = [];
    ballTrail = [];
    goalFlash = 0;
    document.getElementById('goal-banner').classList.remove('show');
    showScreen('game');
    gameLoop();
  });

  socket.on('state', state => {
    gameState = state;
    updateHUD(state);
    if (state.winner !== null) {
      showEndScreen(state);
    }
  });

  socket.on('goal', data => {
    goalFlash     = 1;
    goalFlashTeam = data.scoringTeam;
    showGoalBanner(data.scoringTeam);
    spawnConfetti();
    playGoalSound();
  });

  socket.on('nearMiss', () => {
    playNearMissSound();
  });

  socket.on('abandoned', data => {
    stopGameLoop();
    document.getElementById('dc-msg').textContent =
      `${data.name} disconnected. The game has ended.`;
    document.getElementById('dc-overlay').classList.add('show');
  });

  socket.on('err', msg => {
    showError('main-error', msg);
  });

  socket.on('disconnect', () => {
    if (screens.game.classList.contains('active') || screens.lobby.classList.contains('active')) {
      stopGameLoop();
      document.getElementById('dc-msg').textContent = 'Connection to server lost.';
      document.getElementById('dc-overlay').classList.add('show');
    }
  });
}

// ─── Lobby slots rendering ────────────────────────────────────────────────────
function renderLobbySlots(data) {
  const grid = document.getElementById('player-slots-grid');
  const statusEl = document.getElementById('lobby-status-text');
  grid.innerHTML = '';

  const total = data.mode;
  for (let i = 0; i < total; i++) {
    const p   = data.players[i];
    const div = document.createElement('div');
    div.className = 'player-slot ' + (p ? (p.name === (data.players[myIdx]?.name) && i === myIdx ? 'me filled' : 'filled') : 'slot-empty');

    const dot = document.createElement('div');
    dot.className = 'slot-dot';
    dot.style.background = p ? p.color : 'rgba(255,255,255,0.1)';
    div.appendChild(dot);

    const info = document.createElement('div');
    const nm   = document.createElement('div');
    nm.className = 'slot-name';
    nm.textContent = p ? p.name.split(' ')[0] : `Player ${i + 1}`;
    const tm = document.createElement('div');
    tm.className = 'slot-team';
    tm.textContent = p ? (p.team === 0 ? '● Red Team' : '● Blue Team') : 'Waiting…';
    if (p) tm.style.color = p.color;
    info.appendChild(nm); info.appendChild(tm);
    div.appendChild(info);
    grid.appendChild(div);
  }

  const waiting = total - data.players.length;
  statusEl.textContent = waiting > 0
    ? `Waiting for ${waiting} more player${waiting > 1 ? 's' : ''}…`
    : 'Room full — starting soon!';
}

// ─── End screen ───────────────────────────────────────────────────────────────
function showEndScreen(state) {
  stopGameLoop();

  const isDraw = state.winner === -1;

  document.getElementById('end-trophy').textContent = isDraw ? '🤝' : '🏆';
  document.getElementById('end-title').textContent  = isDraw ? 'It\'s a Draw!' : 'Winner';

  if (isDraw) {
    document.getElementById('end-winner-name').textContent  = 'Evenly Matched!';
  } else {
    document.getElementById('end-winner-name').textContent  =
      state.winner === 0 ? 'Red Team Wins!' : 'Blue Team Wins!';
    document.getElementById('end-winner-name').style.background =
      `linear-gradient(135deg, ${state.winner === 0 ? '#e74c3c, #e67e22' : '#3498db, #27ae60'})`;
    document.getElementById('end-winner-name').style.webkitBackgroundClip = 'text';
    document.getElementById('end-winner-name').style.webkitTextFillColor  = 'transparent';
  }

  document.getElementById('end-score').textContent =
    `${state.score[0]} — ${state.score[1]}`;

  const chip0 = document.getElementById('end-chip0');
  const chip1 = document.getElementById('end-chip1');
  chip0.textContent   = 'Red Team';
  chip0.style.background  = 'rgba(231,76,60,0.2)';
  chip0.style.color       = '#e74c3c';
  chip0.style.border      = '1px solid rgba(231,76,60,0.4)';
  chip1.textContent   = 'Blue Team';
  chip1.style.background  = 'rgba(52,152,219,0.2)';
  chip1.style.color       = '#3498db';
  chip1.style.border      = '1px solid rgba(52,152,219,0.4)';

  playWhistleSound();
  setTimeout(() => spawnConfetti(), 300);

  // Render one more frame of confetti on the end screen after a short pause
  setTimeout(() => showScreen('end'), 600);
}

// ─── Error helper ─────────────────────────────────────────────────────────────
function showError(id, msg) {
  const el = document.getElementById(id);
  el.textContent = msg;
  el.classList.add('show');
  setTimeout(() => el.classList.remove('show'), 4000);
}

// ─── Button listeners ─────────────────────────────────────────────────────────
document.getElementById('btn-create').addEventListener('click', () => {
  const name = document.getElementById('sel-name').value;
  const mode = document.getElementById('sel-mode').value;
  if (!name) return showError('main-error', 'Please select a player name first.');
  if (!socket) initSocket();
  socket.emit('create', { name, mode });
});

document.getElementById('btn-join').addEventListener('click', () => {
  const name = document.getElementById('sel-name').value;
  const code = document.getElementById('inp-code').value.trim().toUpperCase();
  if (!name) return showError('main-error', 'Please select a player name first.');
  if (code.length !== 4) return showError('main-error', 'Enter the 4-letter room code.');
  if (!socket) initSocket();
  socket.emit('join', { name, code });
});

document.getElementById('inp-code').addEventListener('input', function() {
  this.value = this.value.toUpperCase().replace(/[^A-Z0-9]/g, '');
});

document.getElementById('btn-back-lobby').addEventListener('click', () => {
  if (socket) socket.disconnect();
  socket = null;
  showScreen('main');
});

document.getElementById('copy-code-btn').addEventListener('click', () => {
  const code = document.getElementById('lobby-code').textContent;
  navigator.clipboard.writeText(code).then(() => {
    document.getElementById('copy-code-btn').textContent = '✓ Copied!';
    setTimeout(() => {
      document.getElementById('copy-code-btn').textContent = '📋 Click to copy';
    }, 2000);
  });
});

document.getElementById('btn-play-again').addEventListener('click', () => {
  if (socket) socket.disconnect();
  socket = null;
  myId = myIdx = myTeam = myColor = null;
  gameState = { players: [], ball: { x: GW/2, y: GH/2 }, score: [0,0], timer: 120, goalCooldown: 0, winner: null };
  confetti  = [];
  ballTrail = [];
  showScreen('main');
});

document.getElementById('btn-dc-back').addEventListener('click', () => {
  document.getElementById('dc-overlay').classList.remove('show');
  if (socket) { socket.disconnect(); socket = null; }
  stopGameLoop();
  showScreen('main');
});

// Wake up audio context on first user interaction (browser autoplay policy)
document.addEventListener('click', () => { getAudio(); }, { once: true });
