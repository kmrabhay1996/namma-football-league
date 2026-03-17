'use strict';

// ─── Game constants (match server.js) ────────────────────────────────────────
const GW = 1100, GH = 680, WALL = 42;
const FL = WALL, FR = GW - WALL, FT = WALL, FB = GH - WALL;
const GOAL_H = 165;
const GYT = Math.round((GH - GOAL_H) / 2);
const GYB = GYT + GOAL_H;
const PR = 20, BR = 12;
const JERSEY_NUMS = [[7, 9], [1, 3]]; // 2v2: 2 players per team

// ─── Screen system ────────────────────────────────────────────────────────────
const NAV_SCREENS = ['s-home', 's-standings'];

function showScreen(id) {
  document.querySelectorAll('.screen').forEach(s => s.classList.remove('active'));
  document.getElementById(id).classList.add('active');
  const isNav = NAV_SCREENS.includes(id);
  document.getElementById('main-nav').style.display = isNav ? 'flex' : 'none';
  document.getElementById('live-widget').style.display = ['s-game', 's-splash'].includes(id) ? 'none' : 'flex';
  // FAB: hide during game/splash/lobby
  const fab = document.getElementById('tournament-fab');
  if (fab) {
    const hideFab = ['s-game', 's-splash', 's-lobby'].includes(id);
    fab.classList.toggle('fab-hidden', hideFab);
  }
  // Portrait overlay: only relevant during game
  document.body.classList.toggle('game-active', id === 's-game');
  // Nav active state
  document.querySelectorAll('.nav-btn[id^="nav-"]').forEach(b => b.classList.remove('active'));
  const navMap = { 's-home': 'nav-home', 's-standings': 'nav-standings' };
  if (navMap[id]) document.getElementById(navMap[id])?.classList.add('active');
}

// ── Tournament hub helpers ────────────────────────────────────────────────────
function openTournament(tab) {
  showScreen('s-standings');
  switchTTab(tab || 'standings');
  renderStandings(lastTournamentData);
  renderLeaderboard(lastLeaderboard);
  initRegistrationSectionT();
}
function switchTTab(tab) {
  ['register','standings','leaderboard'].forEach(t => {
    const content = document.getElementById('t-' + t);
    const btn     = document.getElementById('tt-' + t);
    if (content) content.style.display = (t === tab) ? '' : 'none';
    if (btn) btn.classList.toggle('active', t === tab);
  });
}

function goHome() { showScreen('s-home'); refreshHome(); }
function goScreen(id) {
  if (id === 's-leaderboard') { openTournament('leaderboard'); return; }
  showScreen(id);
  if (id === 's-standings') { renderStandings(lastTournamentData); renderLeaderboard(lastLeaderboard); initRegistrationSectionT(); }
}
function focusJoin() { setTimeout(() => document.getElementById('inp-code')?.focus(), 80); }

// ─── Canvas & resize ──────────────────────────────────────────────────────────
const canvas = document.getElementById('gameCanvas');
const ctx    = canvas.getContext('2d');
let canvasScale = 1;

function resizeCanvas() {
  const dpr  = Math.min(window.devicePixelRatio || 1, 3);
  const hudH = document.getElementById('hud')?.offsetHeight || 60;
  const hintH = 26;
  const maxW = window.innerWidth;
  const maxH = window.innerHeight - hudH - hintH;
  canvasScale = Math.min(maxW / GW, maxH / GH);

  const physW = Math.round(GW * canvasScale * dpr);
  const physH = Math.round(GH * canvasScale * dpr);
  if (canvas.width !== physW || canvas.height !== physH) {
    canvas.width = physW; canvas.height = physH;
  }
  ctx.setTransform(canvasScale * dpr, 0, 0, canvasScale * dpr, 0, 0);
  canvas.style.width  = (GW * canvasScale) + 'px';
  canvas.style.height = (GH * canvasScale) + 'px';
}
window.addEventListener('resize', resizeCanvas);

// ─── Assets ───────────────────────────────────────────────────────────────────
const centuryLogo = new Image(); centuryLogo.src = '/assets/century-logo.svg';
const bfcLogo     = new Image(); bfcLogo.src     = '/assets/bfc-badge.svg';
const ballImg     = new Image(); let ballImgReady = false;
ballImg.onload    = () => { ballImgReady = true; };
ballImg.src       = '/assets/soccer-ball.svg';

// ─── State ────────────────────────────────────────────────────────────────────
let socket, myId, myIdx, myTeam;
let teamNames = ['Red', 'Blue'];

let gameState = {
  players: [], ball: { x: GW/2, y: GH/2 },
  score: [0, 0], timer: 120, goalCooldown: 0, winner: null, teamNames: ['Red', 'Blue'],
};

let renderPlayers = [];
let renderBall    = { x: GW/2, y: GH/2 };
const LERP_SELF   = 0.82;
const LERP_REMOTE = 0.28;
const LERP_BALL   = 0.45;

let mouseHeld = false, mouseX = GW/2, mouseY = GH/2;
let rafId = null, inputLoop = null;
let goalFlash = 0, goalFlashTeam = -1;
let confetti  = [];
let ballTrail = [];

// Cached tournament + leaderboard data
let lastTournamentData = null;
let lastLeaderboard    = [];

// ─── Audio ────────────────────────────────────────────────────────────────────
let audioCtx = null;
function getAudio() {
  if (!audioCtx) try { audioCtx = new (window.AudioContext || window.webkitAudioContext)(); } catch(e) {}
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
  const sr = ac.sampleRate, buf = ac.createBuffer(1, sr*1.8, sr);
  const dat = buf.getChannelData(0);
  for (let i = 0; i < dat.length; i++) dat[i] = (Math.random()*2-1)*0.12;
  const flt = ac.createBiquadFilter(); flt.type = 'lowpass'; flt.frequency.value = 1200;
  const src = ac.createBufferSource(), gn = ac.createGain();
  src.buffer = buf; src.connect(flt); flt.connect(gn); gn.connect(ac.destination);
  const t0 = ac.currentTime + 0.15;
  gn.gain.setValueAtTime(0.18, t0); gn.gain.linearRampToValueAtTime(0.25, t0+0.3);
  gn.gain.exponentialRampToValueAtTime(0.001, t0+1.8);
  src.start(t0); src.stop(t0+1.85);
}
function playNearMissSound() {
  const ac = getAudio(); if (!ac) return;
  const o = ac.createOscillator(), g = ac.createGain();
  o.connect(g); g.connect(ac.destination); o.type = 'sine';
  const t = ac.currentTime;
  o.frequency.setValueAtTime(480, t); o.frequency.exponentialRampToValueAtTime(220, t+0.55);
  g.gain.setValueAtTime(0.12, t); g.gain.exponentialRampToValueAtTime(0.001, t+0.65);
  o.start(t); o.stop(t+0.7);
}
function playWhistleSound() {
  const ac = getAudio(); if (!ac) return;
  [1480, 1520].forEach((f, i) => {
    const o = ac.createOscillator(), g = ac.createGain();
    o.connect(g); g.connect(ac.destination);
    o.type = 'sine'; o.frequency.value = f;
    const t = ac.currentTime + i*0.52;
    g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(0.28, t+0.03);
    g.gain.setValueAtTime(0.28, t+0.2); g.gain.exponentialRampToValueAtTime(0.001, t+0.45);
    o.start(t); o.stop(t+0.5);
  });
}
document.addEventListener('click',      () => { const ac=getAudio(); if(ac?.state==='suspended') ac.resume(); }, { once: true });
document.addEventListener('touchstart', () => { const ac=getAudio(); if(ac?.state==='suspended') ac.resume(); }, { once: true });

// ─── Confetti ─────────────────────────────────────────────────────────────────
const CONF_COLS = ['#B32942','#457b9d','#f1c40f','#2ecc71','#e67e22','#9b59b6','#fff','#d4a017'];
function spawnConfetti() {
  for (let i = 0; i < 120; i++) {
    confetti.push({
      x: Math.random()*GW, y: -10-Math.random()*80,
      vx: (Math.random()-0.5)*5, vy: Math.random()*4+1.5,
      w: Math.random()*10+5, h: Math.random()*5+3,
      rot: Math.random()*Math.PI*2, rotV: (Math.random()-0.5)*0.2,
      color: CONF_COLS[Math.floor(Math.random()*CONF_COLS.length)], life: 1,
    });
  }
}
function updateConfetti() {
  confetti = confetti.filter(c => c.life > 0.02);
  confetti.forEach(c => { c.x+=c.vx; c.y+=c.vy; c.rot+=c.rotV; c.vx*=0.99; c.life-=0.008; });
}
function drawConfetti() {
  confetti.forEach(c => {
    ctx.save(); ctx.globalAlpha = Math.min(c.life*2,1);
    ctx.translate(c.x,c.y); ctx.rotate(c.rot);
    ctx.fillStyle = c.color; ctx.fillRect(-c.w/2,-c.h/2,c.w,c.h);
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
    const r = BR*0.45*(i/ballTrail.length); if (r < 0.5) return;
    ctx.beginPath(); ctx.arc(t.x,t.y,r,0,Math.PI*2);
    ctx.fillStyle = `rgba(255,255,255,${t.life*0.2})`; ctx.fill();
  });
}

// ─── Helpers ──────────────────────────────────────────────────────────────────
function lightenColor(hex, amt) {
  let r=parseInt(hex.slice(1,3),16), g=parseInt(hex.slice(3,5),16), b=parseInt(hex.slice(5,7),16);
  return `rgb(${Math.min(255,r+amt)},${Math.min(255,g+amt)},${Math.min(255,b+amt)})`;
}
function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x+r,y); ctx.lineTo(x+w-r,y); ctx.quadraticCurveTo(x+w,y,x+w,y+r);
  ctx.lineTo(x+w,y+h-r); ctx.quadraticCurveTo(x+w,y+h,x+w-r,y+h);
  ctx.lineTo(x+r,y+h); ctx.quadraticCurveTo(x,y+h,x,y+h-r);
  ctx.lineTo(x,y+r); ctx.quadraticCurveTo(x,y,x+r,y); ctx.closePath();
}

// ─── Interpolation ────────────────────────────────────────────────────────────
function updateInterpolation() {
  if (!gameState.players.length) return;
  if (renderPlayers.length !== gameState.players.length)
    renderPlayers = gameState.players.map(p => ({ ...p }));
  gameState.players.forEach((p, i) => {
    if (!renderPlayers[i]) { renderPlayers[i] = { ...p, _phase: 0, _speed: 0 }; return; }
    const alpha = (i === myIdx) ? LERP_SELF : LERP_REMOTE;
    const oldX = renderPlayers[i].x, oldY = renderPlayers[i].y;
    renderPlayers[i].x += (p.x - renderPlayers[i].x) * alpha;
    renderPlayers[i].y += (p.y - renderPlayers[i].y) * alpha;
    const movedDist = Math.hypot(renderPlayers[i].x - oldX, renderPlayers[i].y - oldY);
    renderPlayers[i]._phase = ((renderPlayers[i]._phase || 0) + movedDist * 0.28) % (Math.PI * 40);
    renderPlayers[i]._speed = movedDist;
    ['name','color','team','teamSlot','id','angle','goals','jersey'].forEach(k => { renderPlayers[i][k] = p[k]; });
  });
  renderBall.x += (gameState.ball.x - renderBall.x) * LERP_BALL;
  renderBall.y += (gameState.ball.y - renderBall.y) * LERP_BALL;
}

// ─── Crowd silhouettes ────────────────────────────────────────────────────────
function drawCrowd() {
  const headR = 4.5;
  const rowDefs = [
    { yOff: 7,  skinTone: '#c8a882', spread: 13 },
    { yOff: 17, skinTone: '#b5896d', spread: 12 },
    { yOff: 27, skinTone: '#d4b49a', spread: 14 },
  ];
  ctx.save(); ctx.globalAlpha = 0.26;
  rowDefs.forEach(({ yOff, skinTone, spread }) => {
    for (let x = spread / 2; x < GW; x += spread) {
      const hue = (x * 41 + yOff * 17) % 360;
      const lit = 28 + ((x * 13 + yOff * 7) % 24);
      // Top wall
      ctx.fillStyle = `hsl(${hue},55%,${lit}%)`;
      ctx.beginPath(); ctx.ellipse(x, yOff + headR * 1.7, headR * 0.85, headR * 0.6, 0, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = skinTone;
      ctx.beginPath(); ctx.arc(x, yOff, headR, 0, Math.PI * 2); ctx.fill();
      // Bottom wall
      const fy = GH - yOff;
      ctx.fillStyle = `hsl(${hue},55%,${lit}%)`;
      ctx.beginPath(); ctx.ellipse(x, fy - headR * 1.7, headR * 0.85, headR * 0.6, 0, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = skinTone;
      ctx.beginPath(); ctx.arc(x, fy, headR, 0, Math.PI * 2); ctx.fill();
    }
  });
  ctx.restore();
}

// ─── Corner flags ─────────────────────────────────────────────────────────────
function drawCornerFlags() {
  const poleH = 20, flagW = 13, flagH = 9;
  [[FL,FT,1,1],[FR,FT,-1,1],[FL,FB,1,-1],[FR,FB,-1,-1]].forEach(([cx,cy,dx,dy]) => {
    ctx.save(); ctx.globalAlpha = 0.25; ctx.strokeStyle = '#000'; ctx.lineWidth = 2.5;
    ctx.beginPath(); ctx.moveTo(cx+2, cy); ctx.lineTo(cx+2, cy - dy*poleH); ctx.stroke(); ctx.restore();
    ctx.strokeStyle = '#e8e0d0'; ctx.lineWidth = 2.5;
    ctx.beginPath(); ctx.moveTo(cx, cy); ctx.lineTo(cx, cy - dy*poleH); ctx.stroke();
    ctx.fillStyle = '#f1c40f';
    ctx.beginPath();
    ctx.moveTo(cx,             cy - dy * poleH);
    ctx.lineTo(cx + dx*flagW,  cy - dy * poleH + dy * flagH * 0.5);
    ctx.lineTo(cx,             cy - dy * (poleH - flagH));
    ctx.closePath(); ctx.fill();
    ctx.strokeStyle = 'rgba(0,0,0,0.25)'; ctx.lineWidth = 0.5; ctx.stroke();
  });
}

// ─── Arena drawing ────────────────────────────────────────────────────────────
function drawArena() {
  // === BACKGROUND: Deep stadium dark ===
  ctx.fillStyle = '#040c18';
  ctx.fillRect(0, 0, GW, GH);

  // === STADIUM SEATING SECTIONS (top & bottom walls) ===
  // Top wall seating
  const seatGradT = ctx.createLinearGradient(0, 0, 0, FT);
  seatGradT.addColorStop(0, '#0a1520');
  seatGradT.addColorStop(0.6, '#0f2040');
  seatGradT.addColorStop(1, '#122550');
  ctx.fillStyle = seatGradT;
  ctx.fillRect(0, 0, GW, FT);

  // Bottom wall seating
  const seatGradB = ctx.createLinearGradient(0, FB, 0, GH);
  seatGradB.addColorStop(0, '#122550');
  seatGradB.addColorStop(0.4, '#0f2040');
  seatGradB.addColorStop(1, '#0a1520');
  ctx.fillStyle = seatGradB;
  ctx.fillRect(0, FB, GW, GH - FB);

  // Side walls (left & right of field)
  ctx.fillStyle = '#0c1a34';
  ctx.fillRect(0, FT, FL, GYT - FT); ctx.fillRect(0, GYB, FL, FB - GYB);
  ctx.fillRect(FR, FT, WALL, GYT - FT); ctx.fillRect(FR, GYB, WALL, FB - GYB);

  // === CROWD ===
  drawCrowd();

  // Seat rows - pixel grid to simulate stadium seats
  ctx.save(); ctx.globalAlpha = 0.06;
  const rowH = 6;
  for (let y = 2; y < FT - 2; y += rowH) {
    ctx.fillStyle = y % 12 === 0 ? 'rgba(255,255,255,0.8)' : 'rgba(255,255,255,0.3)';
    ctx.fillRect(0, y, GW, 1);
  }
  for (let y = FB + 2; y < GH - 2; y += rowH) {
    ctx.fillStyle = y % 12 === 0 ? 'rgba(255,255,255,0.8)' : 'rgba(255,255,255,0.3)';
    ctx.fillRect(0, y, GW, 1);
  }
  ctx.restore();

  // === GOAL NET BACKGROUNDS (before turf) ===
  // Left goal net - gradient depth
  const netGradL = ctx.createLinearGradient(0, 0, FL, 0);
  netGradL.addColorStop(0, 'rgba(179,41,66,0.12)');
  netGradL.addColorStop(1, 'rgba(179,41,66,0.04)');
  ctx.fillStyle = netGradL;
  ctx.fillRect(0, GYT, FL, GOAL_H);

  // Right goal net
  const netGradR = ctx.createLinearGradient(FR, 0, GW, 0);
  netGradR.addColorStop(0, 'rgba(69,123,157,0.04)');
  netGradR.addColorStop(1, 'rgba(69,123,157,0.12)');
  ctx.fillStyle = netGradR;
  ctx.fillRect(FR, GYT, WALL, GOAL_H);

  // === TURF: Radial gradient + alternating stripes ===
  const tg = ctx.createRadialGradient(GW/2, GH/2, 40, GW/2, GH/2, 480);
  tg.addColorStop(0, '#2db854');
  tg.addColorStop(0.45, '#1e9440');
  tg.addColorStop(1, '#0f6028');
  ctx.fillStyle = tg;
  ctx.fillRect(FL, FT, FR - FL, FB - FT);

  // Alternating mow stripes (more visible)
  const nSt = 20, sw = (FR - FL) / nSt;
  for (let i = 0; i < nSt; i++) {
    ctx.fillStyle = i % 2 === 0 ? 'rgba(0,0,0,0.09)' : 'rgba(255,255,255,0.05)';
    ctx.fillRect(FL + i * sw, FT, sw, FB - FT);
  }

  // Turf vignette edges for depth
  const vign = 40;
  [['left',FL,FT,vign,FB-FT],['right',FR-vign,FT,vign,FB-FT],
   ['top',FL,FT,FR-FL,vign],['bottom',FL,FB-vign,FR-FL,vign]].forEach(([s,x,y,w,h]) => {
    let g;
    if (s==='left')   { g=ctx.createLinearGradient(x,0,x+w,0); g.addColorStop(0,'rgba(0,0,0,0.35)'); g.addColorStop(1,'rgba(0,0,0,0)'); }
    if (s==='right')  { g=ctx.createLinearGradient(x,0,x+w,0); g.addColorStop(0,'rgba(0,0,0,0)'); g.addColorStop(1,'rgba(0,0,0,0.35)'); }
    if (s==='top')    { g=ctx.createLinearGradient(0,y,0,y+h); g.addColorStop(0,'rgba(0,0,0,0.35)'); g.addColorStop(1,'rgba(0,0,0,0)'); }
    if (s==='bottom') { g=ctx.createLinearGradient(0,y,0,y+h); g.addColorStop(0,'rgba(0,0,0,0)'); g.addColorStop(1,'rgba(0,0,0,0.35)'); }
    ctx.fillStyle = g; ctx.fillRect(x, y, w, h);
  });

  // === FIELD MARKINGS ===
  ctx.save();
  ctx.strokeStyle = 'rgba(255,255,255,0.82)'; ctx.lineWidth = 2.2; ctx.lineJoin = 'round';
  ctx.fillStyle   = 'rgba(255,255,255,0.82)';
  // Boundary
  ctx.strokeRect(FL + 1, FT + 1, FR - FL - 2, FB - FT - 2);
  // Half line
  ctx.beginPath(); ctx.moveTo(GW/2, FT); ctx.lineTo(GW/2, FB); ctx.stroke();
  // Center circle
  ctx.beginPath(); ctx.arc(GW/2, GH/2, 75, 0, Math.PI*2); ctx.stroke();
  // Center spot
  ctx.beginPath(); ctx.arc(GW/2, GH/2, 5, 0, Math.PI*2); ctx.fill();
  // Penalty boxes
  const paw=110, pah=260, pay=GH/2-pah/2;
  ctx.strokeRect(FL+1, pay, paw, pah); ctx.strokeRect(FR-paw-1, pay, paw, pah);
  // 6-yard boxes
  const sbw=46, sbh=140, sby=GH/2-sbh/2;
  ctx.strokeRect(FL+1, sby, sbw, sbh); ctx.strokeRect(FR-sbw-1, sby, sbw, sbh);
  // Penalty spots
  ctx.beginPath(); ctx.arc(FL+72, GH/2, 4, 0, Math.PI*2); ctx.fill();
  ctx.beginPath(); ctx.arc(FR-72, GH/2, 4, 0, Math.PI*2); ctx.fill();
  // Penalty arcs
  ctx.beginPath(); ctx.arc(FL+72, GH/2, 60, -Math.PI*0.42, Math.PI*0.42); ctx.stroke();
  ctx.beginPath(); ctx.arc(FR-72, GH/2, 60, Math.PI*0.58, Math.PI*1.42); ctx.stroke();
  // Corner arcs
  const ca = 18;
  ctx.beginPath(); ctx.arc(FL, FT, ca, 0, Math.PI/2); ctx.stroke();
  ctx.beginPath(); ctx.arc(FR, FT, ca, Math.PI/2, Math.PI); ctx.stroke();
  ctx.beginPath(); ctx.arc(FL, FB, ca, -Math.PI/2, 0); ctx.stroke();
  ctx.beginPath(); ctx.arc(FR, FB, ca, Math.PI, Math.PI*1.5); ctx.stroke();
  ctx.restore();

  // Corner flags
  drawCornerFlags();

  // === GOAL FRAMES (3D-style with posts and crossbar) ===
  const gpW = 10;
  // Left goal frame (maroon/red)
  ctx.fillStyle = '#7a1c30';
  ctx.fillRect(0, GYT - 4, FL, 5);          // top bar
  ctx.fillRect(0, GYB - 1, FL, 5);          // bottom bar
  ctx.fillStyle = '#B32942';
  [GYT, GYB].forEach(y => {
    ctx.fillRect(FL - gpW/2, y - 5, gpW, 10);
    // Post highlight
    ctx.fillStyle = 'rgba(255,255,255,0.25)';
    ctx.fillRect(FL - gpW/2, y - 5, 3, 10);
    ctx.fillStyle = '#B32942';
  });
  // Left goal depth bars (net frame)
  ctx.strokeStyle = 'rgba(179,41,66,0.5)'; ctx.lineWidth = 2;
  ctx.beginPath(); ctx.moveTo(0, GYT); ctx.lineTo(0, GYB); ctx.stroke();

  // Right goal frame (blue)
  ctx.fillStyle = '#1e4d6b';
  ctx.fillRect(FR, GYT - 4, WALL, 5);
  ctx.fillRect(FR, GYB - 1, WALL, 5);
  ctx.fillStyle = '#457b9d';
  [GYT, GYB].forEach(y => {
    ctx.fillRect(FR - gpW/2, y - 5, gpW, 10);
    ctx.fillStyle = 'rgba(255,255,255,0.25)';
    ctx.fillRect(FR - gpW/2, y - 5, 3, 10);
    ctx.fillStyle = '#457b9d';
  });
  ctx.strokeStyle = 'rgba(69,123,157,0.5)'; ctx.lineWidth = 2;
  ctx.beginPath(); ctx.moveTo(GW, GYT); ctx.lineTo(GW, GYB); ctx.stroke();

  // === NET MESH (crosshatch pattern for realism) ===
  ctx.save(); ctx.strokeStyle = 'rgba(255,255,255,0.14)'; ctx.lineWidth = 0.8;
  const ns = 12;
  // Left goal horizontal
  for (let y = GYT; y <= GYB; y += ns) {
    ctx.beginPath(); ctx.moveTo(1, y); ctx.lineTo(FL, y); ctx.stroke();
  }
  // Left goal vertical
  for (let x = 0; x <= FL; x += ns) {
    ctx.beginPath(); ctx.moveTo(x, GYT); ctx.lineTo(x, GYB); ctx.stroke();
  }
  // Left goal diagonal (adds depth)
  ctx.strokeStyle = 'rgba(255,255,255,0.06)';
  for (let d = -GOAL_H; d <= FL; d += ns * 1.8) {
    ctx.beginPath(); ctx.moveTo(Math.max(0, d), GYT); ctx.lineTo(Math.min(FL, d + GOAL_H), Math.min(GYB, GYT + GOAL_H)); ctx.stroke();
  }
  // Right goal horizontal
  ctx.strokeStyle = 'rgba(255,255,255,0.14)';
  for (let y = GYT; y <= GYB; y += ns) {
    ctx.beginPath(); ctx.moveTo(FR, y); ctx.lineTo(GW - 1, y); ctx.stroke();
  }
  // Right goal vertical
  for (let x = FR; x <= GW; x += ns) {
    ctx.beginPath(); ctx.moveTo(x, GYT); ctx.lineTo(x, GYB); ctx.stroke();
  }
  // Right goal diagonal
  ctx.strokeStyle = 'rgba(255,255,255,0.06)';
  for (let d = FR; d <= GW + GOAL_H; d += ns * 1.8) {
    ctx.beginPath(); ctx.moveTo(Math.max(FR, d - GOAL_H), GYT); ctx.lineTo(Math.min(GW, d), GYB); ctx.stroke();
  }
  ctx.restore();

  // === FLOODLIGHT RAYS from 4 corners ===
  [[FL, FT], [FR, FT], [FL, FB], [FR, FB]].forEach(([cx, cy]) => {
    const gl = ctx.createRadialGradient(cx, cy, 0, cx, cy, 240);
    gl.addColorStop(0, 'rgba(255,255,235,0.13)');
    gl.addColorStop(0.4, 'rgba(255,255,235,0.05)');
    gl.addColorStop(1, 'rgba(255,255,235,0)');
    ctx.fillStyle = gl;
    ctx.fillRect(cx - 240, cy - 240, 480, 480);
  });

  // Center spotlight (dramatic effect)
  const centerGlow = ctx.createRadialGradient(GW/2, GH/2, 0, GW/2, GH/2, 200);
  centerGlow.addColorStop(0, 'rgba(255,255,255,0.04)');
  centerGlow.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = centerGlow;
  ctx.fillRect(GW/2 - 200, GH/2 - 200, 400, 400);

  drawWallBranding();
}

function drawWallBranding() {
  const cReady = centuryLogo.complete && centuryLogo.naturalWidth > 0;
  const bReady = bfcLogo.complete && bfcLogo.naturalWidth > 0;
  const topY = FT/2, botY = FB + (GH - FB)/2, wallH = FT;
  const logoH = Math.round(wallH * 0.72);

  ctx.save();

  // "NAMMA FL" text branding on walls
  ctx.font = `bold ${Math.round(wallH * 0.38)}px "Segoe UI", sans-serif`;
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.fillStyle = 'rgba(212,160,23,0.22)';
  ctx.fillText('NAMMA FL', GW * 0.5, topY);
  ctx.fillText('NAMMA FL', GW * 0.5, botY);

  if (cReady) {
    const lw = logoH * (centuryLogo.naturalWidth / centuryLogo.naturalHeight);
    ctx.globalAlpha = 0.60;
    [GW * 0.18, GW * 0.82].forEach(xc => {
      ctx.drawImage(centuryLogo, xc - lw/2, topY - logoH/2, lw, logoH);
      ctx.drawImage(centuryLogo, xc - lw/2, botY - logoH/2, lw, logoH);
    });
  }
  if (bReady) {
    const lw = logoH * (bfcLogo.naturalWidth / bfcLogo.naturalHeight);
    ctx.globalAlpha = 0.65;
    ctx.drawImage(bfcLogo, GW * 0.32 - lw/2, topY - logoH/2, lw, logoH);
    ctx.drawImage(bfcLogo, GW * 0.68 - lw/2, topY - logoH/2, lw, logoH);
    ctx.drawImage(bfcLogo, GW * 0.32 - lw/2, botY - logoH/2, lw, logoH);
    ctx.drawImage(bfcLogo, GW * 0.68 - lw/2, botY - logoH/2, lw, logoH);
  }
  if (cReady) {
    const lh = 55, lw = lh * (centuryLogo.naturalWidth / centuryLogo.naturalHeight);
    ctx.globalAlpha = 0.08;
    ctx.drawImage(centuryLogo, GW/2 - lw/2, GH/2 - lh/2, lw, lh);
  }
  ctx.restore();
}

// ─── Ball ─────────────────────────────────────────────────────────────────────
function drawBall(b) {
  drawBallTrail();
  ctx.save();
  ctx.shadowColor = 'rgba(0,0,0,0.55)'; ctx.shadowBlur = 10; ctx.shadowOffsetX = 3; ctx.shadowOffsetY = 5;
  ctx.beginPath(); ctx.arc(b.x,b.y,BR,0,Math.PI*2); ctx.fillStyle = '#fff'; ctx.fill();
  ctx.shadowColor = 'transparent';
  ctx.beginPath(); ctx.arc(b.x,b.y,BR,0,Math.PI*2); ctx.clip();
  if (ballImgReady) {
    ctx.drawImage(ballImg, b.x-BR, b.y-BR, BR*2, BR*2);
  } else {
    const bg = ctx.createRadialGradient(b.x-BR*0.3,b.y-BR*0.3,1,b.x,b.y,BR);
    bg.addColorStop(0,'#fff'); bg.addColorStop(0.6,'#e8e8e8'); bg.addColorStop(1,'#bbb');
    ctx.fillStyle = bg; ctx.fill();
  }
  ctx.restore();
}

// ─── Player (humanoid top-down) ───────────────────────────────────────────────
function drawPlayer(p) {
  const isMe = p.id === myId;
  const r = PR;

  // Running animation
  const phase     = p._phase || 0;
  const spd       = p._speed || 0;
  const isRunning = spd > 0.25;
  const swingAmt  = isRunning ? Math.min(spd / 3.5, 1) : 0;
  const swing     = Math.sin(phase) * swingAmt;
  const headBob   = isRunning ? Math.abs(Math.sin(phase * 2)) * r * 0.04 : 0;
  const bFwdL = swing * r * 0.30;
  const bFwdR = -bFwdL;

  // "Me" — pulsing glow ring on ground (world-space, drawn before rotation)
  if (isMe) {
    const t = Date.now() / 600;
    const pulseR = r * 1.55 + Math.sin(t) * r * 0.18;
    const glowRing = ctx.createRadialGradient(p.x, p.y, pulseR * 0.55, p.x, p.y, pulseR);
    glowRing.addColorStop(0, 'rgba(212,160,23,0.30)');
    glowRing.addColorStop(1, 'rgba(212,160,23,0)');
    ctx.beginPath(); ctx.arc(p.x, p.y, pulseR, 0, Math.PI*2);
    ctx.fillStyle = glowRing; ctx.fill();
  }

  ctx.save();
  ctx.translate(p.x, p.y);
  ctx.rotate((p.angle ?? 0) + Math.PI/2);
  if (isMe) { ctx.shadowColor = p.color; ctx.shadowBlur = 16; }

  // Shadow — speed-scaled opacity
  ctx.save(); ctx.shadowBlur = 0;
  ctx.globalAlpha = 0.12 + Math.min(spd, 2) * 0.04; ctx.fillStyle = '#000';
  ctx.beginPath(); ctx.ellipse(3, 5, r*1.08, r*0.60, 0, 0, Math.PI*2); ctx.fill();
  ctx.restore();

  // Boots (dark, animated)
  ctx.fillStyle = '#1e1e1e';
  ctx.beginPath(); ctx.ellipse(-r*0.27, r*0.76 + bFwdL, r*0.18, r*0.24, -0.15 - swing*0.35, 0, Math.PI*2); ctx.fill();
  ctx.beginPath(); ctx.ellipse( r*0.27, r*0.76 + bFwdR, r*0.18, r*0.24,  0.15 + swing*0.35, 0, Math.PI*2); ctx.fill();
  // Boot sole highlight
  ctx.strokeStyle = 'rgba(255,255,255,0.20)'; ctx.lineWidth = 1;
  ctx.beginPath(); ctx.ellipse(-r*0.27, r*0.76 + bFwdL, r*0.16, r*0.10, -0.15 - swing*0.35, Math.PI, Math.PI*2); ctx.stroke();
  ctx.beginPath(); ctx.ellipse( r*0.27, r*0.76 + bFwdR, r*0.16, r*0.10,  0.15 + swing*0.35, Math.PI, Math.PI*2); ctx.stroke();

  // Socks (team colored with white top band)
  const sockCol = p.team === 0 ? '#B32942' : '#1f44aa';
  ctx.fillStyle = sockCol;
  ctx.beginPath(); ctx.ellipse(-r*0.265, r*0.60 + bFwdL*0.75, r*0.155, r*0.22, -0.12, 0, Math.PI*2); ctx.fill();
  ctx.beginPath(); ctx.ellipse( r*0.265, r*0.60 + bFwdR*0.75, r*0.155, r*0.22,  0.12, 0, Math.PI*2); ctx.fill();
  // Sock top stripe (white)
  ctx.strokeStyle = 'rgba(255,255,255,0.72)'; ctx.lineWidth = 2.2;
  ctx.beginPath(); ctx.ellipse(-r*0.265, r*0.52 + bFwdL*0.65, r*0.14, r*0.04, -0.12, 0, Math.PI*2); ctx.stroke();
  ctx.beginPath(); ctx.ellipse( r*0.265, r*0.52 + bFwdR*0.65, r*0.14, r*0.04,  0.12, 0, Math.PI*2); ctx.stroke();

  // Shorts (follow legs at half amplitude)
  const shortsCol = p.team === 0 ? '#7a1515' : '#152870';
  ctx.fillStyle = shortsCol;
  ctx.beginPath(); ctx.ellipse(-r*0.25, r*0.44 + bFwdL*0.45, r*0.21, r*0.30, -0.12, 0, Math.PI*2); ctx.fill();
  ctx.beginPath(); ctx.ellipse( r*0.25, r*0.44 + bFwdR*0.45, r*0.21, r*0.30,  0.12, 0, Math.PI*2); ctx.fill();
  // Shorts side highlight stripe
  ctx.strokeStyle = 'rgba(255,255,255,0.22)'; ctx.lineWidth = 1.5;
  ctx.beginPath(); ctx.ellipse(-r*0.36, r*0.46 + bFwdL*0.45, r*0.055, r*0.26, -0.12, 0, Math.PI*2); ctx.stroke();
  ctx.beginPath(); ctx.ellipse( r*0.36, r*0.46 + bFwdR*0.45, r*0.055, r*0.26,  0.12, 0, Math.PI*2); ctx.stroke();

  // Arms (counter-swing to legs)
  const armCol   = lightenColor(p.color, 18);
  const armSwing = swing * 0.50;
  ctx.fillStyle  = armCol;
  ctx.beginPath(); ctx.ellipse(-r*0.72, r*0.02, r*0.21, r*0.34,  0.28 - armSwing, 0, Math.PI*2); ctx.fill();
  ctx.beginPath(); ctx.ellipse( r*0.72, r*0.02, r*0.21, r*0.34, -0.28 + armSwing, 0, Math.PI*2); ctx.fill();
  // Arm highlight
  ctx.strokeStyle = 'rgba(255,255,255,0.18)'; ctx.lineWidth = 1;
  ctx.beginPath(); ctx.ellipse(-r*0.76, r*0.0, r*0.10, r*0.20,  0.28 - armSwing, 0, Math.PI*2); ctx.stroke();
  ctx.beginPath(); ctx.ellipse( r*0.76, r*0.0, r*0.10, r*0.20, -0.28 + armSwing, 0, Math.PI*2); ctx.stroke();

  // Jersey body
  const jg = ctx.createRadialGradient(-r*0.18, -r*0.18, 0, 0, r*0.08, r*0.72);
  jg.addColorStop(0, lightenColor(p.color, 72)); jg.addColorStop(0.45, lightenColor(p.color, 32)); jg.addColorStop(1, p.color);
  ctx.fillStyle = jg;
  ctx.beginPath();
  ctx.moveTo(0, -r*0.56);
  ctx.bezierCurveTo( r*0.52, -r*0.52,  r*0.56, r*0.22,  r*0.42, r*0.50);
  ctx.bezierCurveTo( r*0.22,  r*0.60, -r*0.22, r*0.60, -r*0.42, r*0.50);
  ctx.bezierCurveTo(-r*0.56,  r*0.22, -r*0.52, -r*0.52, 0, -r*0.56);
  ctx.closePath(); ctx.fill();
  ctx.strokeStyle = isMe ? 'rgba(255,255,255,0.95)' : 'rgba(255,255,255,0.55)';
  ctx.lineWidth = isMe ? 2.2 : 1.6; ctx.stroke();

  // Jersey — gloss highlight + chest band (clipped)
  ctx.save();
  ctx.beginPath();
  ctx.moveTo(0,-r*0.56); ctx.bezierCurveTo(r*0.52,-r*0.52,r*0.56,r*0.22,r*0.42,r*0.50);
  ctx.bezierCurveTo(r*0.22,r*0.60,-r*0.22,r*0.60,-r*0.42,r*0.50);
  ctx.bezierCurveTo(-r*0.56,r*0.22,-r*0.52,-r*0.52,0,-r*0.56); ctx.closePath(); ctx.clip();
  const gloss = ctx.createLinearGradient(-r*0.3, -r*0.55, r*0.15, r*0.1);
  gloss.addColorStop(0, 'rgba(255,255,255,0.20)'); gloss.addColorStop(0.5, 'rgba(255,255,255,0.06)'); gloss.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = gloss; ctx.fillRect(-r, -r, r*2, r*2);
  ctx.fillStyle = 'rgba(255,255,255,0.10)'; ctx.fillRect(-r*1.2, -r*0.18, r*2.4, r*0.28);
  ctx.restore();

  // V-collar
  ctx.beginPath(); ctx.moveTo(-r*0.19, -r*0.50); ctx.lineTo(0, -r*0.24); ctx.lineTo(r*0.19, -r*0.50);
  ctx.strokeStyle = 'rgba(255,255,255,0.88)'; ctx.lineWidth = 2.4; ctx.lineJoin = 'round'; ctx.stroke();

  // Century logo on chest
  const cReady = centuryLogo.complete && centuryLogo.naturalWidth > 0;
  if (cReady) {
    const lh = r*0.40, lw = lh*(centuryLogo.naturalWidth/centuryLogo.naturalHeight);
    ctx.save(); ctx.globalAlpha = 0.90; ctx.drawImage(centuryLogo, -lw/2-r*0.12, -r*0.12, lw, lh); ctx.restore();
  }

  // Jersey number
  const num = p.jersey ?? JERSEY_NUMS[p.team]?.[p.teamSlot] ?? (p.teamSlot+1);
  ctx.save();
  ctx.font = `bold ${Math.round(r*0.48)}px "Segoe UI", sans-serif`;
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.fillStyle = 'rgba(255,255,255,0.92)';
  ctx.fillText(num, r*0.32, r*0.30);
  ctx.restore();

  // Head shadow
  ctx.save(); ctx.globalAlpha = 0.16; ctx.fillStyle = '#000';
  ctx.beginPath(); ctx.arc(2, -r*0.82 + headBob, r*0.32, 0, Math.PI*2); ctx.fill(); ctx.restore();

  // Skin
  const hY = -r*0.80 + headBob;
  const skinG = ctx.createRadialGradient(-r*0.07, hY - r*0.10, 0, 0, hY, r*0.30);
  skinG.addColorStop(0, '#f8d4b0'); skinG.addColorStop(1, '#d4916e');
  ctx.fillStyle = skinG; ctx.beginPath(); ctx.arc(0, hY, r*0.28, 0, Math.PI*2); ctx.fill();

  // Forehead highlight
  ctx.save(); ctx.globalAlpha = 0.32; ctx.fillStyle = '#fff';
  ctx.beginPath(); ctx.ellipse(-r*0.06, hY - r*0.16, r*0.11, r*0.065, -0.3, 0, Math.PI*2); ctx.fill();
  ctx.restore();

  // Eyes (dark pupils + white highlight)
  ctx.fillStyle = '#1a0e06';
  ctx.beginPath(); ctx.arc(-r*0.10, hY + r*0.04, r*0.075, 0, Math.PI*2); ctx.fill();
  ctx.beginPath(); ctx.arc( r*0.10, hY + r*0.04, r*0.075, 0, Math.PI*2); ctx.fill();
  ctx.fillStyle = 'rgba(255,255,255,0.80)';
  ctx.beginPath(); ctx.arc(-r*0.088, hY + r*0.02, r*0.028, 0, Math.PI*2); ctx.fill();
  ctx.beginPath(); ctx.arc( r*0.088, hY + r*0.02, r*0.028, 0, Math.PI*2); ctx.fill();

  // Hair
  ctx.save();
  ctx.beginPath(); ctx.arc(0, hY, r*0.28, Math.PI*1.08, Math.PI*1.92);
  ctx.lineTo(0, hY); ctx.closePath(); ctx.fillStyle = '#231409'; ctx.fill();
  ctx.restore();

  ctx.restore(); // end rotate

  // Name label (world-space, unrotated)
  ctx.save();
  ctx.font = 'bold 12px "Segoe UI", sans-serif';
  ctx.textAlign = 'center'; ctx.textBaseline = 'bottom';
  const nm = p.name.slice(0, 12);
  const nw = ctx.measureText(nm).width + 14, nh = 18;
  ctx.fillStyle = isMe ? 'rgba(212,160,23,0.94)'
                       : (p.team === 0 ? 'rgba(179,41,66,0.92)' : 'rgba(30,90,160,0.90)');
  roundRect(ctx, p.x-nw/2, p.y-r-25, nw, nh, 5); ctx.fill();
  ctx.strokeStyle = isMe ? 'rgba(255,220,100,0.6)'
                         : (p.team === 0 ? 'rgba(255,100,100,0.4)' : 'rgba(100,160,255,0.4)');
  ctx.lineWidth = 1; roundRect(ctx, p.x-nw/2, p.y-r-25, nw, nh, 5); ctx.stroke();
  ctx.fillStyle = '#fff'; ctx.fillText(nm, p.x, p.y-r-8);
  ctx.restore();

  // "Me" indicator arrow with glow
  if (isMe) {
    ctx.save();
    ctx.font = `bold ${Math.round(r*0.42)}px sans-serif`;
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillStyle = '#d4a017';
    ctx.shadowColor = 'rgba(212,160,23,0.8)'; ctx.shadowBlur = 8;
    ctx.fillText('▶', p.x, p.y-r-38);
    ctx.restore();
  }
}

// ─── Goal flash ───────────────────────────────────────────────────────────────
function drawGoalFlash() {
  if (goalFlash <= 0) return;
  ctx.save(); ctx.globalAlpha = goalFlash*0.28;
  ctx.fillStyle = goalFlashTeam === 0 ? '#B32942' : '#457b9d';
  ctx.fillRect(0,0,GW,GH); ctx.restore();
  goalFlash -= 0.022;
}

// ─── Render ───────────────────────────────────────────────────────────────────
function render() {
  ctx.clearRect(0,0,GW,GH);
  drawArena(); drawBallTrail(); drawBall(renderBall);
  renderPlayers.forEach(drawPlayer); drawConfetti(); drawGoalFlash();
}
function gameLoop() {
  updateInterpolation(); updateBallTrail(renderBall.x, renderBall.y); updateConfetti(); render();
  rafId = requestAnimationFrame(gameLoop);
}
function stopGameLoop() {
  if (rafId)     { cancelAnimationFrame(rafId); rafId = null; }
  if (inputLoop) { clearInterval(inputLoop); inputLoop = null; }
}

// ─── HUD update ───────────────────────────────────────────────────────────────
function updateHUD(state) {
  document.getElementById('hud-score0').textContent = state.score[0];
  document.getElementById('hud-score1').textContent = state.score[1];
  const secs = Math.ceil(state.timer);
  const m = Math.floor(secs/60), s = secs%60;
  const el = document.getElementById('hud-timer');
  el.textContent = `${m}:${s<10?'0':''}${s}`;
  el.classList.toggle('urgent', state.timer <= 15);
  if (state.teamNames) {
    document.getElementById('hud-name0').textContent = state.teamNames[0];
    document.getElementById('hud-name1').textContent = state.teamNames[1];
    // player names under team names
    const t0players = state.players.filter(p=>p.team===0).map(p=>p.name).join(' · ');
    const t1players = state.players.filter(p=>p.team===1).map(p=>p.name).join(' · ');
    document.getElementById('hud-players0').textContent = t0players;
    document.getElementById('hud-players1').textContent = t1players;
  }
}

// ─── Goal banner ──────────────────────────────────────────────────────────────
function showGoalBanner(team) {
  const gb = document.getElementById('goal-banner');
  const gt = document.getElementById('goal-text');
  gt.style.color = team === 0 ? '#B32942' : '#457b9d';
  gt.textContent = 'GOAL!';
  gb.classList.add('show');
  setTimeout(() => gb.classList.remove('show'), 2200);
}

// ─── Countdown ────────────────────────────────────────────────────────────────
function showCountdown(fromNum) {
  const ov = document.getElementById('countdown-overlay');
  const nm = document.getElementById('cnt-num');
  let n = fromNum; ov.classList.add('show'); nm.textContent = n;
  const tick = () => {
    n--; if (n <= 0) { ov.classList.remove('show'); return; }
    nm.textContent = n; nm.style.animation='none'; void nm.offsetWidth; nm.style.animation='';
    setTimeout(tick, 1000);
  };
  setTimeout(tick, 1000);
}

// ─── Input ────────────────────────────────────────────────────────────────────
function getGameXY(cx, cy) {
  const r = canvas.getBoundingClientRect();
  return { x: (cx-r.left)/canvasScale, y: (cy-r.top)/canvasScale };
}
function sendInput() { if (socket) socket.emit('input', { held: mouseHeld, tx: mouseX, ty: mouseY }); }
canvas.addEventListener('mousedown', e => {
  if (e.button!==0) return; mouseHeld=true;
  const p=getGameXY(e.clientX,e.clientY); mouseX=p.x; mouseY=p.y; sendInput();
});
document.addEventListener('mousemove', e => {
  const p=getGameXY(e.clientX,e.clientY); mouseX=p.x; mouseY=p.y; if (mouseHeld) sendInput();
});
document.addEventListener('mouseup', () => { mouseHeld=false; sendInput(); });
canvas.addEventListener('touchstart', e => {
  e.preventDefault(); mouseHeld=true;
  const p=getGameXY(e.touches[0].clientX,e.touches[0].clientY); mouseX=p.x; mouseY=p.y; sendInput();
}, { passive:false });
canvas.addEventListener('touchmove', e => {
  e.preventDefault();
  const p=getGameXY(e.touches[0].clientX,e.touches[0].clientY); mouseX=p.x; mouseY=p.y; sendInput();
}, { passive:false });
canvas.addEventListener('touchend', e => { e.preventDefault(); mouseHeld=false; sendInput(); }, { passive:false });

// ─── Tournament data rendering ────────────────────────────────────────────────
function renderStandings(data) {
  if (!data) return;
  const tbody = document.getElementById('standings-tbody');
  const empty = document.getElementById('standings-empty');
  if (!data.teams?.length) {
    tbody.innerHTML = ''; if (empty) empty.style.display = 'block'; return;
  }
  if (empty) empty.style.display = 'none';
  const standings = data._standings || [];
  tbody.innerHTML = standings.map((s, i) => {
    const rankClass = i===0?'top1':i===1?'top2':i===2?'top3':'';
    return `<tr>
      <td><span class="rank-num ${rankClass}">${i+1}</span></td>
      <td><div class="team-cell">
        <div><div class="t-name">${s.name}</div>
        <div class="t-players">${(s.players||[]).join(' · ')}</div></div>
      </div></td>
      <td>${s.P}</td><td>${s.W}</td><td>${s.D}</td><td>${s.L}</td>
      <td>${s.GF}</td><td>${s.GA}</td>
      <td style="color:${s.GD>0?'#22c55e':s.GD<0?'#ef4444':'inherit'}">${s.GD>0?'+':''}${s.GD}</td>
      <td class="pts-cell">${s.Pts}</td>
    </tr>`;
  }).join('');

  // Schedule
  const schedList = document.getElementById('schedule-list');
  const schedEmpty = document.getElementById('schedule-empty');
  const rounds = data.rounds || [];
  if (!rounds.length) {
    if (schedList) schedList.innerHTML = '';
    if (schedEmpty) schedEmpty.style.display = 'block';
    return;
  }
  if (schedEmpty) schedEmpty.style.display = 'none';
  if (!schedList) return;
  const teams = data.teams || [];
  schedList.innerHTML = rounds.map(round => {
    const matchesHtml = round.matches.map(m => {
      const tA = teams[m.teamA]?.name || `Team ${m.teamA+1}`;
      const tB = teams[m.teamB]?.name || `Team ${m.teamB+1}`;
      const badgeCls = m.status==='done'?'badge-done':m.status==='active'?'badge-active':'badge-pending';
      const badgeTxt = m.status==='done'?'DONE':m.status==='active'?'LIVE':'UPCOMING';
      const score = m.status==='done' ? `${m.scoreA} – ${m.scoreB}` : '–';
      return `<div class="match-row">
        <div class="m-teams">${tA} <span style="color:var(--muted)">vs</span> ${tB}</div>
        <div style="display:flex;align-items:center;gap:10px">
          ${m.status==='done'?`<span class="m-score">${score}</span>`:''}
          <span class="match-badge ${badgeCls}">${badgeTxt}</span>
        </div>
      </div>`;
    }).join('');
    return `<div class="round-header">Round ${round.number}</div>${matchesHtml}`;
  }).join('');
}

function renderLeaderboard(scorers) {
  const tbody  = document.getElementById('scorer-tbody');
  const empty  = document.getElementById('scorer-empty');
  const podium = document.getElementById('podium-wrap');
  if (!scorers?.length) {
    tbody.innerHTML = '';
    if (empty)  empty.style.display  = 'block';
    if (podium) podium.style.display = 'none';
    return;
  }
  if (empty)  empty.style.display  = 'none';

  // Podium (top 3)
  const top3 = scorers.slice(0,3);
  if (podium && top3.length >= 2) {
    podium.style.display = 'flex';
    const order = top3.length>=3 ? [top3[1], top3[0], top3[2]] : [top3[0], top3[1]];
    const classes = top3.length>=3 ? ['p2','p1','p3'] : ['p1','p2'];
    const icons   = top3.length>=3 ? ['🥈','🥇','🥉'] : ['🥇','🥈'];
    const goals   = top3.length>=3 ? [top3[1].goals, top3[0].goals, top3[2].goals] : [top3[0].goals, top3[1].goals];
    podium.innerHTML = order.map((s, i) => `
      <div class="podium-item ${classes[i]}">
        <div class="podium-icon">${icons[i]}</div>
        <div class="podium-name">${s.name.slice(0,14)}</div>
        <div class="podium-team">${s.teamName||''}</div>
        <div class="podium-goals">${goals[i]} ⚽</div>
        <div class="podium-block"></div>
      </div>`).join('');
  }

  tbody.innerHTML = scorers.map((s, i) => {
    const rankClass = i===0?'rank-num top1':i===1?'rank-num top2':i===2?'rank-num top3':'rank-num';
    return `<tr>
      <td><span class="${rankClass}">${i+1}</span></td>
      <td style="font-weight:700">${s.name.slice(0,20)}</td>
      <td style="color:var(--muted);font-size:12px">${(s.teamName||'').slice(0,20)}</td>
      <td style="color:var(--muted)">${s.matches||0}</td>
      <td class="scorer-goals-cell">${s.goals}</td>
    </tr>`;
  }).join('');
}

function refreshHome() {
  fetch('/api/state').then(r=>r.json()).then(data => {
    lastTournamentData = data.tournament;
    lastTournamentData._standings = data.standings;
    lastLeaderboard = data.leaderboard || [];

    // Tournament name
    if (data.tournament?.name) document.getElementById('home-title').textContent = data.tournament.name;

    // Stats
    document.getElementById('st-teams').textContent    = data.tournament?.teams?.length || 0;
    const played = (data.tournament?.rounds||[]).flatMap(r=>r.matches).filter(m=>m.status==='done');
    document.getElementById('st-matches').textContent  = played.length;
    const totalGoals = (data.leaderboard||[]).reduce((n,s)=>n+s.goals,0);
    document.getElementById('st-goals').textContent    = totalGoals;
    document.getElementById('st-live').textContent     = data.liveCount || 0;

    // Registration section gating — only visible when admin has set up the tournament
    const tournamentOpen = data.tournament?.status === 'active';
    const lockedEl = document.getElementById('reg-locked-state');
    const activeEl = document.getElementById('reg-active-state');
    if (lockedEl) lockedEl.style.display = tournamentOpen ? 'none' : 'block';
    if (activeEl) activeEl.style.display = tournamentOpen ? 'block' : 'none';

    // Recent results
    const recent = played.slice(-6).reverse();
    const teams  = data.tournament?.teams || [];
    const rEl = document.getElementById('recent-results');
    if (recent.length) {
      rEl.innerHTML = recent.map(m => {
        const tA = teams[m.teamA]?.name || `T${m.teamA+1}`;
        const tB = teams[m.teamB]?.name || `T${m.teamB+1}`;
        const rnd = m.id?.split('M')[0] || '';
        return `<div class="result-row">
          <div>
            <div class="result-teams">${tA} vs ${tB}</div>
            <div class="result-round">${rnd}</div>
          </div>
          <div class="result-score">${m.scoreA} – ${m.scoreB}</div>
        </div>`;
      }).join('');
    } else {
      rEl.innerHTML = '<div class="no-results">No matches played yet</div>';
    }
  }).catch(()=>{});
}

// ─── Lobby rendering ──────────────────────────────────────────────────────────
function renderLobby(data) {
  const grid    = document.getElementById('slot-grid');
  const statusEl= document.getElementById('lobby-status-txt');
  if (!grid) return;

  document.getElementById('lobby-team0').textContent = data.teamNames?.[0] || 'Red';
  document.getElementById('lobby-team1').textContent = data.teamNames?.[1] || 'Blue';
  document.getElementById('lobby-match-tag').textContent = data.isTournament ? '⚽ Tournament Match' : 'Free Play';

  const capacity = data.capacity || 4;
  const mode = data.mode || 2;
  grid.innerHTML = '';
  for (let i = 0; i < capacity; i++) {
    const p = data.players[i];
    const isMe = p && data.players[myIdx] && p.name === data.players[myIdx]?.name && i === myIdx;
    const div = document.createElement('div');
    const isBot = p?.isBot;
    div.className = 'slot-item ' + (p ? 'filled' : 'slot-empty') + (isMe ? ' me' : '') + (isBot ? ' bot-slot' : '');
    const teamName = i < mode ? (data.teamNames?.[0]||'Red') : (data.teamNames?.[1]||'Blue');
    div.innerHTML = `
      <div class="slot-dot" style="background:${p?.color||'rgba(255,255,255,0.1)'}"></div>
      <div class="slot-info">
        <div class="slot-name">${p ? (isBot ? '🤖 ' : '') + p.name : `Slot ${i+1}`}</div>
        <div class="slot-team" style="color:${p?.color||'var(--muted)'}">${p ? '● '+teamName : 'Waiting…'}</div>
      </div>`;
    grid.appendChild(div);
  }
  const humanPlayers = data.players.filter(p => !p.isBot).length;
  const waiting = capacity - data.players.length;
  statusEl.textContent = waiting > 0 ? `Waiting for ${waiting} more player${waiting>1?'s':''}…` : 'Full — starting soon!';
}

// ─── End screen ───────────────────────────────────────────────────────────────
function showEndScreen(state) {
  stopGameLoop();
  const isDraw = state.winner === -1;
  const tn = state.teamNames || teamNames;
  document.getElementById('end-trophy').textContent  = isDraw ? '🤝' : '🏆';
  document.getElementById('end-label').textContent   = isDraw ? "It's a Draw!" : 'Winner';
  const wName = isDraw ? 'Evenly Matched!' : tn[state.winner];
  const el = document.getElementById('end-winner');
  el.textContent = wName;
  el.style.cssText = '';
  if (!isDraw) {
    el.style.color = state.winner===0 ? '#B32942' : '#457b9d';
    el.style.webkitTextFillColor = state.winner===0 ? '#B32942' : '#457b9d';
    el.style.backgroundImage = 'none';
  }
  document.getElementById('end-score').textContent = `${state.score[0]} — ${state.score[1]}`;
  document.getElementById('end-score').style.color = '';

  // Scorers
  const scDiv = document.getElementById('end-scorers');
  if (state.players?.length) {
    const sorted = [...state.players].sort((a,b)=>(b.goals||0)-(a.goals||0));
    scDiv.innerHTML = '<div class="end-scorers-title">⚽ Goal Scorers</div>' +
      sorted.map(p => {
        const goals = p.goals||0;
        return `<div class="scorer-row" style="border-left-color:${p.color}">
          <div class="sc-dot" style="background:${p.color}"></div>
          <div class="sc-name">${p.name.slice(0,16)}</div>
          <div class="sc-goals" style="color:${goals>0?p.color:'var(--muted)'}">
            ${goals>0?'⚽ ':''}${goals}
          </div>
        </div>`;
      }).join('');
  }
  playWhistleSound();
  setTimeout(() => spawnConfetti(), 300);
  setTimeout(() => showScreen('s-end'), 600);
}

// ─── Actions ──────────────────────────────────────────────────────────────────
let _selectedMode = 2;
function selectMode(n) {
  _selectedMode = n;
  document.querySelectorAll('#mode-selector .mode-btn').forEach(btn => {
    btn.classList.toggle('active', parseInt(btn.dataset.mode) === n);
  });
}
function doCreate() {
  const profile = loadProfile();
  const name = document.getElementById('inp-create-name').value.trim() || profile?.name || '';
  if (!name) return showCreateErr('Please enter your name.');
  const useBots = document.getElementById('chk-bots')?.checked ?? false;
  if (!socket || !socket.connected) initSocket();
  socket.emit('create_room', { name, jersey: profile?.jersey ?? null, mode: _selectedMode, useBots });
}
function showCreateErr(msg) {
  const el = document.getElementById('create-err');
  if (!el) return;
  el.textContent = msg; el.style.display = 'block';
  setTimeout(() => { el.style.display = 'none'; }, 4000);
}
function doJoin() {
  const profile = loadProfile();
  const name = document.getElementById('inp-name').value.trim() || profile?.name || '';
  const code = document.getElementById('inp-code').value.trim().toUpperCase();
  if (!name) return showHomeErr('Please enter your name.');
  if (code.length !== 4) return showHomeErr('Enter the 4-letter room code.');
  if (!socket || !socket.connected) initSocket();
  socket.emit('join', { name, code, jersey: profile?.jersey ?? null });
}
function leaveRoom() {
  if (socket) { socket.disconnect(); socket = null; }
  goHome();
}
function playAgain() {
  stopGameLoop();
  if (socket) { socket.disconnect(); socket = null; }
  myId = myIdx = myTeam = null;
  gameState = { players:[], ball:{x:GW/2,y:GH/2}, score:[0,0], timer:120, goalCooldown:0, winner:null };
  confetti=[]; ballTrail=[];
  showScreen('s-home'); focusJoin();
}
function handleDCBack() {
  document.getElementById('dc-overlay').classList.remove('show');
  if (socket) { socket.disconnect(); socket=null; }
  stopGameLoop(); goHome();
}
function showHomeErr(msg) {
  const el = document.getElementById('home-err');
  if (!el) return;
  el.textContent = msg; el.style.display = 'block';
  setTimeout(() => { el.style.display = 'none'; }, 4000);
}

// ─── Input listeners ──────────────────────────────────────────────────────────
document.getElementById('inp-code').addEventListener('input', function () {
  this.value = this.value.toUpperCase().replace(/[^A-Z0-9]/g,'');
});
document.getElementById('inp-code').addEventListener('keydown', e => { if (e.key==='Enter') doJoin(); });
document.getElementById('inp-name').addEventListener('keydown', e => { if (e.key==='Enter') document.getElementById('inp-code').focus(); });
document.getElementById('lobby-copy-btn').addEventListener('click', () => {
  const code = document.getElementById('lobby-code').textContent;
  navigator.clipboard.writeText(code).then(() => {
    document.getElementById('lobby-copy-btn').textContent = '✓ Copied!';
    setTimeout(()=>{ document.getElementById('lobby-copy-btn').textContent='📋 Click to copy'; }, 2000);
  });
});

// ─── Socket ───────────────────────────────────────────────────────────────────
function initSocket() {
  if (socket && socket.connected) return;
  socket = io();

  socket.on('joined', d => {
    myId=d.myId; myIdx=d.idx; myTeam=d.team;
    teamNames = d.teamNames || ['Red','Blue'];
    document.getElementById('lobby-code').textContent = d.code;
    showScreen('s-lobby');
  });

  socket.on('lobby', data => renderLobby(data));

  socket.on('starting', d => { showCountdown(d.in); playWhistleSound(); });

  socket.on('start', () => {
    mouseHeld=false; confetti=[]; ballTrail=[]; goalFlash=0;
    renderPlayers=[]; renderBall={x:GW/2,y:GH/2};
    document.getElementById('goal-banner').classList.remove('show');
    if (inputLoop) clearInterval(inputLoop);
    inputLoop = setInterval(sendInput, 50);
    showScreen('s-game');
    resizeCanvas();
    gameLoop();
  });

  socket.on('state', state => {
    gameState = state;
    if (state.teamNames) teamNames = state.teamNames;
    updateHUD(state);
    if (state.winner !== null) showEndScreen(state);
  });

  socket.on('goal', d => {
    goalFlash=1; goalFlashTeam=d.scoringTeam;
    showGoalBanner(d.scoringTeam);
    spawnConfetti(); playGoalSound();
  });

  socket.on('nearMiss', () => playNearMissSound());

  socket.on('abandoned', d => {
    if (document.getElementById('s-end').classList.contains('active')) return;
    stopGameLoop();
    document.getElementById('dc-msg').textContent = `${d.name} disconnected. Match ended.`;
    document.getElementById('dc-overlay').classList.add('show');
  });

  socket.on('err', msg => showHomeErr(msg));

  socket.on('disconnect', () => {
    const inGame = document.getElementById('s-game').classList.contains('active');
    const inLob  = document.getElementById('s-lobby').classList.contains('active');
    if (document.getElementById('s-end').classList.contains('active')) return;
    if (inGame || inLob) {
      stopGameLoop();
      document.getElementById('dc-msg').textContent = 'Connection to server lost.';
      document.getElementById('dc-overlay').classList.add('show');
    }
  });

  socket.on('live_count', ({ count }) => updateLiveWidget(count));

  socket.on('tournament_update', data => {
    lastTournamentData = data.tournament;
    if (lastTournamentData) lastTournamentData._standings = data.standings;
    lastLeaderboard = data.leaderboard || [];
    // Update home stats if visible
    if (document.getElementById('s-home').classList.contains('active')) refreshHome();
    // Update standings if visible
    if (document.getElementById('s-standings').classList.contains('active')) renderStandings(lastTournamentData);
    // Update leaderboard if visible
    if (document.getElementById('s-leaderboard').classList.contains('active')) renderLeaderboard(lastLeaderboard);
  });
}

function updateLiveWidget(count) {
  const num = document.getElementById('live-num');
  const wid = document.getElementById('live-widget');
  const statEl = document.getElementById('st-live');
  if (num) num.textContent = count;
  if (wid) wid.classList.toggle('zero', count === 0);
  if (statEl) statEl.textContent = count;
}

// ─── Player Profile (localStorage) ───────────────────────────────────────────
const PROFILE_KEY = 'kickrush_profile';
function loadProfile()    { try { return JSON.parse(localStorage.getItem(PROFILE_KEY)); } catch { return null; } }
function saveProfile(d)   { localStorage.setItem(PROFILE_KEY, JSON.stringify(d)); }
function clearProfile()   { localStorage.removeItem(PROFILE_KEY); }

// ─── Server config (caches LAN URL for WhatsApp) ──────────────────────────────
let _serverConfig = null;
async function getServerConfig() {
  if (_serverConfig) return _serverConfig;
  try { _serverConfig = await (await fetch('/api/config')).json(); } catch { _serverConfig = { serverUrl: location.origin }; }
  return _serverConfig;
}

// ─── Registration section ─────────────────────────────────────────────────────
function switchRegTab(tab) {
  // Works on tournament panel (-t IDs)
  const isCreate = tab === 'create';
  document.getElementById('tab-create-t')?.classList.toggle('active', isCreate);
  document.getElementById('tab-join-t')?.classList.toggle('active', !isCreate);
  const cp = document.getElementById('reg-panel-create-t');
  const jp = document.getElementById('reg-panel-join-t');
  if (cp) cp.style.display = isCreate ? '' : 'none';
  if (jp) jp.style.display = isCreate ? 'none' : '';
}

async function renderRegSection(profile) {
  const notReg  = document.getElementById('reg-not-reg');
  const regDone = document.getElementById('reg-registered');
  const card    = document.getElementById('my-team-card');
  if (!notReg) return;

  if (!profile) {
    notReg.style.display  = '';
    regDone.style.display = 'none';
    return;
  }

  notReg.style.display  = 'none';
  regDone.style.display = '';

  // Fetch live team status
  let teamData = null;
  try { teamData = await (await fetch('/api/register/team/' + profile.teamCode)).json(); } catch {}

  const isComplete = teamData?.status === 'complete';
  const teammate   = teamData?.players?.find(p => p.role !== profile.role) || null;

  const cfg     = await getServerConfig();
  const inviteUrl = `${cfg.serverUrl}/?join=${profile.teamCode}`;
  const waText  = encodeURIComponent(`Join my team *${profile.teamName}* 🏆 for Namma Football League!\nTap here to join: ${inviteUrl}`);
  const waUrl   = `https://wa.me/?text=${waText}`;

  const roleLabel = profile.role === 'captain' ? '⭐ Captain' : 'Player 2';

  card.innerHTML = `
    <div class="jersey-badge">
      <div class="j-num">#${profile.jersey}</div>
      <div class="j-lbl">Jersey</div>
    </div>
    <div class="my-team-info">
      <div class="my-team-name">${profile.teamName}</div>
      <div class="my-team-player">${profile.name} · ${roleLabel}</div>
      <div class="team-status-row">
        <div class="status-pip ${isComplete ? 'green' : 'amber'}"></div>
        <span style="color:${isComplete ? '#22c55e' : '#f59e0b'}">${isComplete ? 'Team Ready ✓' : 'Waiting for teammate…'}</span>
      </div>
      ${teammate ? `<div class="mate-slot"><div class="mate-dot joined"></div><b>${teammate.name}</b>&nbsp;· Jersey #${teammate.jersey}</div>`
                 : (!isComplete ? `<div class="mate-slot"><div class="mate-dot waiting"></div><span style="color:var(--muted)">Teammate slot open — share your invite</span></div>` : '')}
    </div>
    <div class="my-team-actions">
      ${!isComplete && profile.role === 'captain' ? `
        <div class="reg-invite-box">
          <div class="reg-invite-label">Your Invite Code</div>
          <div class="reg-invite-code">${profile.teamCode}</div>
        </div>
        <a href="${waUrl}" class="wa-btn" target="_blank">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor">
            <path d="M17.472 14.382c-.297-.149-1.758-.867-2.03-.967-.273-.099-.471-.148-.67.15-.197.297-.767.966-.94 1.164-.173.199-.347.223-.644.075-.297-.15-1.255-.463-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.298-.347.446-.52.149-.174.198-.298.298-.497.099-.198.05-.371-.025-.52-.075-.149-.669-1.612-.916-2.207-.242-.579-.487-.5-.669-.51-.173-.008-.371-.01-.57-.01-.198 0-.52.074-.792.372-.272.297-1.04 1.016-1.04 2.479 0 1.462 1.065 2.875 1.213 3.074.149.198 2.096 3.2 5.077 4.487.709.306 1.262.489 1.694.625.712.227 1.36.195 1.871.118.571-.085 1.758-.719 2.006-1.413.248-.694.248-1.289.173-1.413z"/><path d="M12 2C6.48 2 2 6.48 2 12c0 1.77.46 3.44 1.27 4.88L2 22l5.25-1.24A9.96 9.96 0 0012 22c5.52 0 10-4.48 10-10S17.52 2 12 2zm0 18c-1.62 0-3.13-.44-4.43-1.2l-.32-.19-3.12.74.78-3.02-.21-.33A7.94 7.94 0 014 12c0-4.42 3.58-8 8-8s8 3.58 8 8-3.58 8-8 8z"/>
          </svg>
          Invite via WhatsApp
        </a>` : ''}
      <button class="clear-reg" onclick="clearReg()">Change registration</button>
    </div>`;
}

async function doCreateTeam() {
  const name  = document.getElementById('reg-cap-name').value.trim();
  const tname = document.getElementById('reg-team-name').value.trim();
  const errEl = document.getElementById('reg-create-err');
  const btn   = document.getElementById('reg-create-btn');
  errEl.classList.remove('show');
  if (!name)  { errEl.textContent = 'Enter your name.';       errEl.classList.add('show'); return; }
  if (!tname) { errEl.textContent = 'Enter a team name.';     errEl.classList.add('show'); return; }
  btn.disabled = true; btn.textContent = 'Creating…';
  try {
    const r = await fetch('/api/register/team', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ captainName: name, teamName: tname }),
    });
    const d = await r.json();
    if (!r.ok) { errEl.textContent = d.error || 'Error'; errEl.classList.add('show'); return; }
    const profile = { playerId: d.playerId, name, teamCode: d.teamCode, teamName: d.teamName, jersey: d.jersey, role: 'captain' };
    saveProfile(profile);
    const inp = document.getElementById('inp-name');
    if (inp && !inp.value) inp.value = name;
    renderRegSection(profile);
  } catch { errEl.textContent = 'Connection error. Try again.'; errEl.classList.add('show'); }
  finally   { btn.disabled = false; btn.textContent = 'Create Team →'; }
}

async function doJoinTeam() {
  const name  = document.getElementById('reg-join-name').value.trim();
  const code  = document.getElementById('reg-join-code').value.trim().toUpperCase();
  const errEl = document.getElementById('reg-join-err');
  const btn   = document.getElementById('reg-join-btn');
  errEl.classList.remove('show');
  if (!name)           { errEl.textContent = 'Enter your name.';              errEl.classList.add('show'); return; }
  if (code.length !== 4){ errEl.textContent = 'Enter the 4-letter invite code.'; errEl.classList.add('show'); return; }
  btn.disabled = true; btn.textContent = 'Joining…';
  try {
    const r = await fetch('/api/register/join', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ playerName: name, teamCode: code }),
    });
    const d = await r.json();
    if (!r.ok) { errEl.textContent = d.error || 'Error'; errEl.classList.add('show'); return; }
    const profile = { playerId: d.playerId, name, teamCode: d.teamCode, teamName: d.teamName, jersey: d.jersey, role: 'member' };
    saveProfile(profile);
    const inp = document.getElementById('inp-name');
    if (inp && !inp.value) inp.value = name;
    renderRegSection(profile);
  } catch { errEl.textContent = 'Connection error. Try again.'; errEl.classList.add('show'); }
  finally   { btn.disabled = false; btn.textContent = 'Join Team →'; }
}

function clearReg() {
  if (!confirm('Clear your registration? You can re-register anytime.')) return;
  clearProfile();
  document.getElementById('inp-name').value = '';
  renderRegSection(null);
}

// Handle ?join=CODE URL param and init registration
function initRegistrationSection() {
  const profile = loadProfile();
  if (profile?.name) {
    const inp = document.getElementById('inp-name');
    if (inp && !inp.value) inp.value = profile.name;
  }
  // Auto-switch to join tab if ?join=CODE in URL
  const params = new URLSearchParams(location.search);
  const joinCode = params.get('join');
  if (joinCode) {
    switchRegTab('join');
    const jc = document.getElementById('reg-join-code');
    if (jc) jc.value = joinCode.toUpperCase().slice(0, 4);
    // Scroll to registration section
    setTimeout(() => document.getElementById('team-reg-section')?.scrollIntoView({ behavior: 'smooth', block: 'center' }), 300);
  }
  renderRegSection(profile);
}

// ─── Tournament panel registration ────────────────────────────────────────────
function initRegistrationSectionT() {
  fetch('/api/state').then(r => r.json()).then(data => {
    const open = data.tournament?.status === 'active';
    const lockedEl = document.getElementById('reg-locked-state-t');
    const activeEl = document.getElementById('reg-active-state-t');
    if (lockedEl) lockedEl.style.display = open ? 'none' : 'block';
    if (activeEl) activeEl.style.display = open ? 'block' : 'none';
    if (open) renderRegSectionT(loadProfile());
  }).catch(() => {});
}

async function renderRegSectionT(profile) {
  const notReg  = document.getElementById('reg-not-reg-t');
  const regDone = document.getElementById('reg-registered-t');
  const card    = document.getElementById('my-team-card-t');
  if (!notReg) return;
  if (!profile) { notReg.style.display = ''; regDone.style.display = 'none'; return; }
  notReg.style.display = 'none'; regDone.style.display = '';
  let teamData = null;
  try { teamData = await (await fetch('/api/register/team/' + profile.teamCode)).json(); } catch {}
  const isComplete = teamData?.status === 'complete';
  const teammate   = teamData?.players?.find(p => p.role !== profile.role) || null;
  const cfg        = await getServerConfig();
  const inviteUrl  = `${cfg.serverUrl}/?join=${profile.teamCode}`;
  const waText     = encodeURIComponent(`Join my team *${profile.teamName}* 🏆 for Namma Football League!\nTap here to join: ${inviteUrl}`);
  const waUrl      = `https://wa.me/?text=${waText}`;
  const roleLabel  = profile.role === 'captain' ? '⭐ Captain' : 'Player 2';
  card.innerHTML = `
    <div class="jersey-badge"><div class="j-num">#${profile.jersey}</div><div class="j-lbl">Jersey</div></div>
    <div class="my-team-info">
      <div class="my-team-name">${profile.teamName}</div>
      <div class="my-team-player">${profile.name} · ${roleLabel}</div>
      <div class="team-status-row">
        <div class="status-pip ${isComplete ? 'green' : 'amber'}"></div>
        <span style="color:${isComplete ? '#22c55e' : '#f59e0b'}">${isComplete ? 'Team Ready ✓' : 'Waiting for teammate…'}</span>
      </div>
      ${teammate ? `<div class="mate-slot"><div class="mate-dot joined"></div><b>${teammate.name}</b>&nbsp;· Jersey #${teammate.jersey}</div>`
                 : (!isComplete ? `<div class="mate-slot"><div class="mate-dot waiting"></div><span style="color:var(--muted)">Teammate slot open — share invite</span></div>` : '')}
    </div>
    <div class="my-team-actions">
      ${!isComplete && profile.role === 'captain' ? `
        <div class="reg-invite-box">
          <div class="reg-invite-label">Invite Code</div>
          <div class="reg-invite-code">${profile.teamCode}</div>
        </div>
        <a href="${waUrl}" class="wa-btn" target="_blank">📲 Invite via WhatsApp</a>` : ''}
      <button class="clear-reg" onclick="clearRegT()">Change registration</button>
    </div>`;
}

function clearRegT() {
  if (!confirm('Clear your registration? You can re-register anytime.')) return;
  clearProfile();
  renderRegSectionT(null);
}

async function doCreateTeamT() {
  const name  = document.getElementById('reg-cap-name-t').value.trim();
  const tname = document.getElementById('reg-team-name-t').value.trim();
  const errEl = document.getElementById('reg-create-err-t');
  const btn   = document.getElementById('reg-create-btn-t');
  errEl.classList.remove('show');
  if (!name)  { errEl.textContent = 'Enter your name.';   errEl.classList.add('show'); return; }
  if (!tname) { errEl.textContent = 'Enter a team name.'; errEl.classList.add('show'); return; }
  btn.disabled = true; btn.textContent = 'Creating…';
  try {
    const r = await fetch('/api/register/team', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ captainName: name, teamName: tname }),
    });
    const d = await r.json();
    if (!r.ok) { errEl.textContent = d.error || 'Error'; errEl.classList.add('show'); return; }
    const profile = { playerId: d.playerId, name, teamCode: d.teamCode, teamName: d.teamName, jersey: d.jersey, role: 'captain' };
    saveProfile(profile);
    renderRegSectionT(profile);
  } catch { errEl.textContent = 'Connection error.'; errEl.classList.add('show'); }
  finally   { btn.disabled = false; btn.textContent = 'Create Team →'; }
}

async function doJoinTeamT() {
  const name  = document.getElementById('reg-join-name-t').value.trim();
  const code  = document.getElementById('reg-join-code-t').value.trim().toUpperCase();
  const errEl = document.getElementById('reg-join-err-t');
  const btn   = document.getElementById('reg-join-btn-t');
  errEl.classList.remove('show');
  if (!name)            { errEl.textContent = 'Enter your name.';              errEl.classList.add('show'); return; }
  if (code.length !== 4){ errEl.textContent = 'Enter the 4-letter invite code.'; errEl.classList.add('show'); return; }
  btn.disabled = true; btn.textContent = 'Joining…';
  try {
    const r = await fetch('/api/register/join', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ playerName: name, teamCode: code }),
    });
    const d = await r.json();
    if (!r.ok) { errEl.textContent = d.error || 'Error'; errEl.classList.add('show'); return; }
    const profile = { playerId: d.playerId, name, teamCode: d.teamCode, teamName: d.teamName, jersey: d.jersey, role: 'member' };
    saveProfile(profile);
    renderRegSectionT(profile);
  } catch { errEl.textContent = 'Connection error.'; errEl.classList.add('show'); }
  finally   { btn.disabled = false; btn.textContent = 'Join Team →'; }
}

// Input sanitization for registration code fields
document.addEventListener('DOMContentLoaded', () => {
  document.getElementById('reg-join-code')?.addEventListener('input', function() {
    this.value = this.value.toUpperCase().replace(/[^A-Z0-9]/g, '');
  });
  document.getElementById('reg-join-code-t')?.addEventListener('input', function() {
    this.value = this.value.toUpperCase().replace(/[^A-Z0-9]/g, '');
  });
});

// ─── Init ─────────────────────────────────────────────────────────────────────
resizeCanvas();
showScreen('s-splash');
initSocket();
refreshHome();
initRegistrationSection();
setInterval(refreshHome, 15000); // refresh home stats every 15s
