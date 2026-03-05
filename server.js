'use strict';

const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const path = require('path');

const app = express();
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: '*' } });

app.use(express.static(path.join(__dirname, 'public')));

const PORT = process.env.PORT || 3000;

// ─── Game Constants ───────────────────────────────────────────────────────────
const GW   = 900;          // Canvas width
const GH   = 560;          // Canvas height
const WALL = 38;           // Wall thickness

const FL   = WALL;         // Field Left   = 38
const FR   = GW - WALL;    // Field Right  = 862
const FT   = WALL;         // Field Top    = 38
const FB   = GH - WALL;    // Field Bottom = 522

const GOAL_H  = 140;                         // Goal opening height
const GYT     = Math.round((GH - GOAL_H) / 2); // Goal Y top    = 210
const GYB     = GYT + GOAL_H;               // Goal Y bottom = 350

const PR      = 18;    // Player radius
const BR      = 11;    // Ball radius
const P_SPEED = 7;     // Player max px/tick
const B_FRIC  = 0.988; // Ball friction per tick
const B_MAX   = 18;    // Ball max speed

const MATCH_SECS = 120;  // 2-minute match
const TICK_MS    = 33;   // ~30 fps

// Per-team colour palettes  (index = slot on the team, 0-2)
const TEAM_PALETTES = [
  ['#e74c3c', '#e67e22', '#f1c40f'],  // Team 0: Red / Orange / Yellow
  ['#3498db', '#27ae60', '#9b59b6'],  // Team 1: Blue / Green / Purple
];

// ─── Room helpers ─────────────────────────────────────────────────────────────
const rooms = {};

function genCode() {
  return Math.random().toString(36).slice(2, 6).toUpperCase();
}

/** Spawn positions for mode 2 / 4 / 6 */
function spawnPositions(mode) {
  const cx = GW / 2, cy = GH / 2;
  const configs = {
    2: [
      { x: cx - 190, y: cy,       team: 0 },
      { x: cx + 190, y: cy,       team: 1 },
    ],
    4: [
      { x: cx - 190, y: cy - 95,  team: 0 },
      { x: cx - 190, y: cy + 95,  team: 0 },
      { x: cx + 190, y: cy - 95,  team: 1 },
      { x: cx + 190, y: cy + 95,  team: 1 },
    ],
    6: [
      { x: cx - 230, y: cy,       team: 0 },
      { x: cx - 140, y: cy - 110, team: 0 },
      { x: cx - 140, y: cy + 110, team: 0 },
      { x: cx + 230, y: cy,       team: 1 },
      { x: cx + 140, y: cy - 110, team: 1 },
      { x: cx + 140, y: cy + 110, team: 1 },
    ],
  };
  return configs[mode];
}

function makeBall() {
  return { x: GW / 2, y: GH / 2, vx: 0, vy: 0 };
}

function makeRoom(code, mode) {
  return {
    code, mode,
    players: [],
    ball: makeBall(),
    score: [0, 0],
    timer: MATCH_SECS,
    started: false,
    gameLoop: null,
    goalCooldown: 0,
    nearMissCooldown: 0,
    winner: null,
  };
}

/** Reset positions + ball after a goal */
function resetAfterGoal(room) {
  room.ball = makeBall();
  const spawns = spawnPositions(room.mode);
  room.players.forEach((p, i) => {
    if (!spawns[i]) return;
    p.x = spawns[i].x; p.y = spawns[i].y;
    p.px = p.x; p.py = p.y;
    p.tx = p.x; p.ty = p.y;
  });
}

function emitLobby(room) {
  io.to(room.code).emit('lobby', {
    players: room.players.map(p => ({ name: p.name, team: p.team, color: p.color })),
    mode: room.mode,
    code: room.code,
  });
}

function broadcast(room) {
  io.to(room.code).emit('state', {
    players: room.players.map(p => ({
      id:    p.id,
      name:  p.name,
      team:  p.team,
      color: p.color,
      x:     Math.round(p.x * 10) / 10,
      y:     Math.round(p.y * 10) / 10,
      angle: p.angle,
    })),
    ball: {
      x: Math.round(room.ball.x * 10) / 10,
      y: Math.round(room.ball.y * 10) / 10,
    },
    score:        room.score,
    timer:        Math.max(0, room.timer),
    goalCooldown: room.goalCooldown,
    winner:       room.winner,
  });
}

// ─── Physics tick ─────────────────────────────────────────────────────────────
function tick(room) {
  if (!room.started || room.winner !== null) return;

  room.timer -= TICK_MS / 1000;
  if (room.timer <= 0) {
    room.timer = 0;
    room.winner = room.score[0] > room.score[1] ? 0
                : room.score[1] > room.score[0] ? 1
                : -1; // draw
    broadcast(room);
    clearInterval(room.gameLoop);
    room.gameLoop = null;
    setTimeout(() => { delete rooms[room.code]; }, 60_000);
    return;
  }

  // ── Goal cooldown (freeze state while celebrating) ──
  if (room.goalCooldown > 0) {
    room.goalCooldown -= TICK_MS;
    if (room.goalCooldown <= 0) resetAfterGoal(room);
    broadcast(room);
    return;
  }

  if (room.nearMissCooldown > 0) room.nearMissCooldown -= TICK_MS;

  // ── Move players toward mouse target ──
  room.players.forEach(p => {
    p.px = p.x; p.py = p.y;       // save previous
    if (!p.held) return;
    const dx = p.tx - p.x, dy = p.ty - p.y;
    const d = Math.hypot(dx, dy);
    if (d < 1) return;
    const spd = Math.min(P_SPEED, d);
    p.x += (dx / d) * spd;
    p.y += (dy / d) * spd;
    p.angle = Math.atan2(dy, dx);
    // Clamp inside field
    p.x = Math.max(FL + PR, Math.min(FR - PR, p.x));
    p.y = Math.max(FT + PR, Math.min(FB - PR, p.y));
  });

  // ── Ball physics ──
  const b = room.ball;
  b.x += b.vx;
  b.y += b.vy;
  b.vx *= B_FRIC;
  b.vy *= B_FRIC;
  if (Math.abs(b.vx) < 0.05) b.vx = 0;
  if (Math.abs(b.vy) < 0.05) b.vy = 0;

  // Speed cap
  const spd = Math.hypot(b.vx, b.vy);
  if (spd > B_MAX) { b.vx = b.vx / spd * B_MAX; b.vy = b.vy / spd * B_MAX; }

  // ── Wall / goal collisions ──
  // Left wall
  if (b.x - BR < FL) {
    if (b.y > GYT && b.y < GYB) {
      // Goal for team 1
      room.score[1]++;
      room.goalCooldown = 2500;
      io.to(room.code).emit('goal', { scoringTeam: 1, score: [...room.score] });
    } else {
      b.x = FL + BR;
      b.vx = Math.abs(b.vx) * 0.75;
      if (room.nearMissCooldown <= 0 &&
          (Math.abs(b.y - GYT) < 50 || Math.abs(b.y - GYB) < 50)) {
        io.to(room.code).emit('nearMiss');
        room.nearMissCooldown = 1500;
      }
    }
  }

  // Right wall
  if (b.x + BR > FR) {
    if (b.y > GYT && b.y < GYB) {
      // Goal for team 0
      room.score[0]++;
      room.goalCooldown = 2500;
      io.to(room.code).emit('goal', { scoringTeam: 0, score: [...room.score] });
    } else {
      b.x = FR - BR;
      b.vx = -Math.abs(b.vx) * 0.75;
      if (room.nearMissCooldown <= 0 &&
          (Math.abs(b.y - GYT) < 50 || Math.abs(b.y - GYB) < 50)) {
        io.to(room.code).emit('nearMiss');
        room.nearMissCooldown = 1500;
      }
    }
  }

  // Top / bottom walls
  if (b.y - BR < FT) { b.y = FT + BR; b.vy =  Math.abs(b.vy) * 0.75; }
  if (b.y + BR > FB) { b.y = FB - BR; b.vy = -Math.abs(b.vy) * 0.75; }

  // ── Player ↔ ball collisions ──
  room.players.forEach(p => {
    const dx = b.x - p.x, dy = b.y - p.y;
    const d  = Math.hypot(dx, dy);
    const md = BR + PR;
    if (d < md && d > 0.01) {
      const nx = dx / d, ny = dy / d;
      // Push ball out of overlap
      b.x = p.x + nx * (md + 0.5);
      b.y = p.y + ny * (md + 0.5);
      // Player velocity this tick
      const pvx = (p.x - p.px) * 2.5;
      const pvy = (p.y - p.py) * 2.5;
      // Reflect + add player momentum
      const relVn = (b.vx - pvx) * nx + (b.vy - pvy) * ny;
      if (relVn < 0) {
        b.vx -= relVn * nx * 1.4;
        b.vy -= relVn * ny * 1.4;
      }
      b.vx += pvx * 0.5;
      b.vy += pvy * 0.5;
    }
  });

  // ── Player ↔ player collisions ──
  for (let i = 0; i < room.players.length; i++) {
    for (let j = i + 1; j < room.players.length; j++) {
      const a = room.players[i], c = room.players[j];
      const dx = c.x - a.x, dy = c.y - a.y;
      const d  = Math.hypot(dx, dy);
      if (d < PR * 2 && d > 0.01) {
        const nx = dx / d, ny = dy / d;
        const ov = (PR * 2 - d) * 0.5 + 0.5;
        a.x -= nx * ov; a.y -= ny * ov;
        c.x += nx * ov; c.y += ny * ov;
        // Re-clamp
        a.x = Math.max(FL + PR, Math.min(FR - PR, a.x));
        a.y = Math.max(FT + PR, Math.min(FB - PR, a.y));
        c.x = Math.max(FL + PR, Math.min(FR - PR, c.x));
        c.y = Math.max(FT + PR, Math.min(FB - PR, c.y));
      }
    }
  }

  broadcast(room);
}

// ─── Start game ───────────────────────────────────────────────────────────────
function startGame(room) {
  room.started     = true;
  room.timer       = MATCH_SECS;
  room.score       = [0, 0];
  room.winner      = null;
  room.goalCooldown = 0;

  const spawns = spawnPositions(room.mode);
  room.players.forEach((p, i) => {
    if (!spawns[i]) return;
    p.x = spawns[i].x; p.y = spawns[i].y;
    p.px = p.x; p.py = p.y;
    p.tx = p.x; p.ty = p.y;
    p.team  = spawns[i].team;
    p.angle = p.team === 0 ? 0 : Math.PI;
  });

  room.ball = makeBall();
  room.gameLoop = setInterval(() => tick(room), TICK_MS);
}

// ─── Socket.io ────────────────────────────────────────────────────────────────
io.on('connection', socket => {
  socket.data.room = null;
  socket.data.idx  = -1;

  // ── Create room ──
  socket.on('create', ({ name, mode }) => {
    const code   = genCode();
    const iMode  = parseInt(mode, 10);
    const room   = makeRoom(code, iMode);
    rooms[code]  = room;

    const spawns = spawnPositions(iMode);
    const player = {
      id: socket.id, name,
      team:  0,
      color: TEAM_PALETTES[0][0],
      x: spawns[0].x, y: spawns[0].y,
      px: spawns[0].x, py: spawns[0].y,
      tx: spawns[0].x, ty: spawns[0].y,
      angle: 0, held: false,
    };
    room.players.push(player);
    socket.join(code);
    socket.data.room = code;
    socket.data.idx  = 0;

    socket.emit('joined', { code, idx: 0, team: 0, color: player.color, myId: socket.id });
    emitLobby(room);
  });

  // ── Join room ──
  socket.on('join', ({ name, code }) => {
    const key  = code.trim().toUpperCase();
    const room = rooms[key];

    if (!room)                           return socket.emit('err', 'Room not found. Check the code and try again.');
    if (room.started)                    return socket.emit('err', 'Game already in progress.');
    if (room.players.length >= room.mode) return socket.emit('err', 'Room is full.');

    const idx    = room.players.length;
    const spawns = spawnPositions(room.mode);
    const team   = spawns[idx].team;
    const slot   = room.players.filter(p => p.team === team).length;
    const color  = TEAM_PALETTES[team][slot] || TEAM_PALETTES[team][0];

    const player = {
      id: socket.id, name, team, color,
      x: spawns[idx].x, y: spawns[idx].y,
      px: spawns[idx].x, py: spawns[idx].y,
      tx: spawns[idx].x, ty: spawns[idx].y,
      angle: team === 1 ? Math.PI : 0,
      held: false,
    };
    room.players.push(player);
    socket.join(key);
    socket.data.room = key;
    socket.data.idx  = idx;

    socket.emit('joined', { code: key, idx, team, color, myId: socket.id });
    emitLobby(room);

    // Auto-start when full
    if (room.players.length >= room.mode) {
      io.to(key).emit('starting', { in: 3 });
      setTimeout(() => {
        if (!rooms[key]) return;
        startGame(room);
        io.to(key).emit('start');
      }, 3000);
    }
  });

  // ── Player input ──
  socket.on('input', ({ held, tx, ty }) => {
    const room = rooms[socket.data.room];
    if (!room) return;
    const p = room.players[socket.data.idx];
    if (!p) return;
    p.held = held;
    p.tx   = tx;
    p.ty   = ty;
  });

  // ── Disconnect ──
  socket.on('disconnect', () => {
    const room = rooms[socket.data.room];
    if (!room) return;
    clearInterval(room.gameLoop);
    const name = room.players[socket.data.idx]?.name || 'A player';
    io.to(room.code).emit('abandoned', { name });
    delete rooms[room.code];
  });
});

// ─── Start server ─────────────────────────────────────────────────────────────
server.listen(PORT, '0.0.0.0', () => {
  const os = require('os');
  const ifaces = os.networkInterfaces();
  let localIP = 'localhost';
  Object.values(ifaces).flat().forEach(i => {
    if (i.family === 'IPv4' && !i.internal) localIP = i.address;
  });
  console.log('\n  ⚽  Century Mini Football Server');
  console.log(`  Local:   http://localhost:${PORT}`);
  console.log(`  Network: http://${localIP}:${PORT}  ← share this on WiFi\n`);
});
