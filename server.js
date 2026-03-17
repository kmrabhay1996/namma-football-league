'use strict';

const express  = require('express');
const http     = require('http');
const { Server } = require('socket.io');
const path     = require('path');
const fs       = require('fs');

const app    = express();
const server = http.createServer(app);
const io     = new Server(server, { cors: { origin: '*' }, perMessageDeflate: { threshold: 1024 } });

app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

const PORT           = process.env.PORT || 3002;
const DATA_DIR       = path.join(__dirname, 'data');
const TOURNAMENT_FILE = path.join(DATA_DIR, 'tournament.json');
const LEADERBOARD_FILE = path.join(DATA_DIR, 'leaderboard.json');

// ─── Persistence ──────────────────────────────────────────────────────────────
if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });

function loadJSON(file, def) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return def; }
}
function saveJSON(file, data) {
  fs.writeFileSync(file, JSON.stringify(data, null, 2));
}

let tournament  = loadJSON(TOURNAMENT_FILE,  { teams: [], rounds: [], status: 'setup', name: 'Namma Football League' });
let leaderboard = loadJSON(LEADERBOARD_FILE, { scorers: [], lastUpdated: null });

// ─── Round-robin schedule (circle method) ─────────────────────────────────────
function generateRoundRobin(teams) {
  const n = teams.length; // 16
  const rotating = teams.map((_, i) => i).slice(1); // indices 1..15
  const fixed = 0;
  const rounds = [];

  for (let r = 0; r < n - 1; r++) {
    const current = [fixed, ...rotating];
    const matches = [];
    for (let i = 0; i < n / 2; i++) {
      matches.push({
        id:       `R${r + 1}M${i + 1}`,
        round:    r + 1,
        teamA:    current[i],
        teamB:    current[n - 1 - i],
        status:   'pending',  // pending | active | done
        scoreA:   null,
        scoreB:   null,
        roomCode: null,
        goalScorers: [],
        playedAt: null,
      });
    }
    rounds.push({ number: r + 1, matches });
    rotating.unshift(rotating.pop()); // rotate
  }
  return rounds;
}

// ─── Standings ────────────────────────────────────────────────────────────────
function computeStandings() {
  if (!tournament.teams?.length || !tournament.rounds?.length) return [];
  const stats = tournament.teams.map((t, i) => ({
    idx: i, name: t.name, players: t.players,
    P: 0, W: 0, D: 0, L: 0, GF: 0, GA: 0, GD: 0, Pts: 0,
  }));
  tournament.rounds.forEach(round =>
    round.matches.forEach(m => {
      if (m.status !== 'done') return;
      const a = stats[m.teamA], b = stats[m.teamB];
      a.P++; b.P++;
      a.GF += m.scoreA; a.GA += m.scoreB;
      b.GF += m.scoreB; b.GA += m.scoreA;
      if      (m.scoreA > m.scoreB) { a.W++; a.Pts += 3; b.L++; }
      else if (m.scoreB > m.scoreA) { b.W++; b.Pts += 3; a.L++; }
      else                           { a.D++;  b.D++; a.Pts++; b.Pts++; }
    })
  );
  stats.forEach(s => { s.GD = s.GF - s.GA; });
  return stats.sort((a, b) => b.Pts - a.Pts || b.GD - a.GD || b.GF - a.GF);
}

// ─── Game constants ───────────────────────────────────────────────────────────
const GW = 1100, GH = 680, WALL = 42;
const FL = WALL, FR = GW - WALL, FT = WALL, FB = GH - WALL;
const GOAL_H = 165;
const GYT = Math.round((GH - GOAL_H) / 2);
const GYB = GYT + GOAL_H;
const PR = 20, BR = 12, P_SPEED = 8;
const B_FRIC = 0.988, B_MAX = 22;
const MATCH_SECS = 120, TICK_MS = 20;

const TEAM_COLORS = ['#B32942', '#2471a3'];

const SPAWNS = [
  { x: GW/2 - 210, y: GH/2 - 110, team: 0 },
  { x: GW/2 - 210, y: GH/2 + 110, team: 0 },
  { x: GW/2 + 210, y: GH/2 - 110, team: 1 },
  { x: GW/2 + 210, y: GH/2 + 110, team: 1 },
];

function makeBall() { return { x: GW/2, y: GH/2, vx: 0, vy: 0 }; }

function makeRoom(code, matchId = null, teamNames = ['Red', 'Blue']) {
  return {
    code, matchId, teamNames,
    players: [], ball: makeBall(),
    score: [0, 0], timer: MATCH_SECS, started: false,
    gameLoop: null, goalCooldown: 0, nearMissCooldown: 0,
    winner: null, lastTouchedById: null, goalScorers: [],
  };
}

// ─── Rooms ────────────────────────────────────────────────────────────────────
const rooms = {};

function genCode() {
  let c;
  do { c = Math.random().toString(36).slice(2, 6).toUpperCase(); } while (rooms[c]);
  return c;
}

// ─── Live count ───────────────────────────────────────────────────────────────
function activePlayers() {
  return Object.values(rooms).reduce(
    (n, r) => n + (r.started && r.winner === null ? r.players.length : 0), 0
  );
}
function broadcastCount() { io.emit('live_count', { count: activePlayers() }); }
setInterval(broadcastCount, 5000);

// ─── Broadcast helpers ────────────────────────────────────────────────────────
function broadcast(room) {
  io.to(room.code).emit('state', {
    players: room.players.map(p => ({
      id: p.id, name: p.name, team: p.team, teamSlot: p.teamSlot,
      color: p.color, jersey: p.jersey,
      x: Math.round(p.x * 10) / 10, y: Math.round(p.y * 10) / 10,
      angle: p.angle, goals: p.goals || 0,
    })),
    ball:         { x: Math.round(room.ball.x*10)/10, y: Math.round(room.ball.y*10)/10 },
    score:        room.score,
    timer:        Math.max(0, room.timer),
    goalCooldown: room.goalCooldown,
    winner:       room.winner,
    teamNames:    room.teamNames,
  });
}

function emitLobby(room) {
  io.to(room.code).emit('lobby', {
    players:   room.players.map(p => ({ name: p.name, team: p.team, color: p.color, teamSlot: p.teamSlot })),
    mode:      4,
    code:      room.code,
    teamNames: room.teamNames,
    matchId:   room.matchId,
    isTournament: !!room.matchId,
  });
}

// ─── Match result recorder ────────────────────────────────────────────────────
function recordResult(room) {
  if (!room.matchId) return;
  let match = null;
  for (const rnd of tournament.rounds) {
    for (const m of rnd.matches) { if (m.id === room.matchId) { match = m; break; } }
    if (match) break;
  }
  if (!match) return;

  match.status     = 'done';
  match.scoreA     = room.score[0];
  match.scoreB     = room.score[1];
  match.goalScorers = room.goalScorers;
  match.playedAt   = new Date().toISOString();
  match.roomCode   = null;

  // Update persistent leaderboard (NEVER resets automatically)
  room.goalScorers.forEach(gs => {
    const ex = leaderboard.scorers.find(s => s.name === gs.name);
    if (ex) { ex.goals += gs.goals; ex.matches = (ex.matches || 0) + 1; }
    else      leaderboard.scorers.push({ name: gs.name, teamName: gs.teamName, goals: gs.goals, matches: 1 });
  });
  leaderboard.scorers.sort((a, b) => b.goals - a.goals);
  leaderboard.lastUpdated = new Date().toISOString();

  saveJSON(TOURNAMENT_FILE, tournament);
  saveJSON(LEADERBOARD_FILE, leaderboard);
  io.emit('tournament_update', { tournament, standings: computeStandings(), leaderboard: leaderboard.scorers });
}

// ─── Physics tick ─────────────────────────────────────────────────────────────
function tick(room) {
  if (!room.started || room.winner !== null) return;

  room.timer -= TICK_MS / 1000;
  if (room.timer <= 0) {
    room.timer  = 0;
    room.winner = room.score[0] > room.score[1] ? 0
                : room.score[1] > room.score[0] ? 1 : -1;
    broadcast(room);
    clearInterval(room.gameLoop); room.gameLoop = null;
    recordResult(room);
    broadcastCount();
    setTimeout(() => { delete rooms[room.code]; }, 60_000);
    return;
  }

  if (room.goalCooldown > 0) {
    room.goalCooldown -= TICK_MS;
    if (room.goalCooldown <= 0) resetAfterGoal(room);
    broadcast(room); return;
  }

  if (room.nearMissCooldown > 0) room.nearMissCooldown -= TICK_MS;

  // Move players
  room.players.forEach(p => {
    p.px = p.x; p.py = p.y;
    if (!p.held) return;
    const dx = p.tx - p.x, dy = p.ty - p.y, d = Math.hypot(dx, dy);
    if (d < 1) return;
    const spd = Math.min(P_SPEED, d);
    p.x += (dx/d)*spd; p.y += (dy/d)*spd;
    p.angle = Math.atan2(dy, dx);
    p.x = Math.max(FL+PR, Math.min(FR-PR, p.x));
    p.y = Math.max(FT+PR, Math.min(FB-PR, p.y));
  });

  // Ball physics
  const b = room.ball;
  b.x += b.vx; b.y += b.vy;
  b.vx *= B_FRIC; b.vy *= B_FRIC;
  if (Math.abs(b.vx) < 0.04) b.vx = 0;
  if (Math.abs(b.vy) < 0.04) b.vy = 0;
  const spd = Math.hypot(b.vx, b.vy);
  if (spd > B_MAX) { b.vx = b.vx/spd*B_MAX; b.vy = b.vy/spd*B_MAX; }

  // Goal scorer tracking
  function scoreGoal(scoringTeam) {
    room.score[scoringTeam]++;
    const scorer = room.players.find(p => p.id === room.lastTouchedById);
    if (scorer) {
      scorer.goals = (scorer.goals || 0) + 1;
      const gs = room.goalScorers.find(s => s.name === scorer.name);
      if (gs) gs.goals++;
      else room.goalScorers.push({
        name: scorer.name, teamName: room.teamNames[scorer.team],
        goals: 1, team: scorer.team,
      });
    }
    room.goalCooldown = 2500;
    io.to(room.code).emit('goal', { scoringTeam, score: [...room.score], scorer: scorer?.name ?? null });
  }

  // Wall / goal collisions
  if (b.x - BR < FL) {
    if (b.y > GYT && b.y < GYB) scoreGoal(1);
    else {
      b.x = FL + BR; b.vx = Math.abs(b.vx) * 0.75;
      if (room.nearMissCooldown <= 0 && (Math.abs(b.y - GYT) < 55 || Math.abs(b.y - GYB) < 55)) {
        io.to(room.code).emit('nearMiss'); room.nearMissCooldown = 1500;
      }
    }
  }
  if (b.x + BR > FR) {
    if (b.y > GYT && b.y < GYB) scoreGoal(0);
    else {
      b.x = FR - BR; b.vx = -Math.abs(b.vx) * 0.75;
      if (room.nearMissCooldown <= 0 && (Math.abs(b.y - GYT) < 55 || Math.abs(b.y - GYB) < 55)) {
        io.to(room.code).emit('nearMiss'); room.nearMissCooldown = 1500;
      }
    }
  }
  if (b.y - BR < FT) { b.y = FT + BR; b.vy =  Math.abs(b.vy) * 0.75; }
  if (b.y + BR > FB) { b.y = FB - BR; b.vy = -Math.abs(b.vy) * 0.75; }

  // Player ↔ ball
  room.players.forEach(p => {
    const dx = b.x - p.x, dy = b.y - p.y, d = Math.hypot(dx, dy), md = BR + PR;
    if (d < md && d > 0.01) {
      room.lastTouchedById = p.id;
      const nx = dx/d, ny = dy/d;
      b.x = p.x + nx*(md+0.5); b.y = p.y + ny*(md+0.5);
      const pvx = (p.x-p.px)*2.5, pvy = (p.y-p.py)*2.5;
      const relVn = (b.vx-pvx)*nx + (b.vy-pvy)*ny;
      if (relVn < 0) { b.vx -= relVn*nx*1.4; b.vy -= relVn*ny*1.4; }
      b.vx += pvx*0.5; b.vy += pvy*0.5;
    }
  });

  // Player ↔ player
  for (let i = 0; i < room.players.length; i++) {
    for (let j = i+1; j < room.players.length; j++) {
      const a = room.players[i], c = room.players[j];
      const dx = c.x-a.x, dy = c.y-a.y, d = Math.hypot(dx,dy);
      if (d < PR*2 && d > 0.01) {
        const nx = dx/d, ny = dy/d, ov = (PR*2-d)*0.5+0.5;
        a.x -= nx*ov; a.y -= ny*ov; c.x += nx*ov; c.y += ny*ov;
        [a, c].forEach(p => {
          p.x = Math.max(FL+PR, Math.min(FR-PR, p.x));
          p.y = Math.max(FT+PR, Math.min(FB-PR, p.y));
        });
      }
    }
  }

  broadcast(room);
}

function resetAfterGoal(room) {
  room.ball = makeBall();
  room.players.forEach(p => {
    const sp = SPAWNS[p.slotIdx];
    p.x = sp.x; p.y = sp.y; p.px = p.x; p.py = p.y; p.tx = p.x; p.ty = p.y;
  });
}

function startGame(room) {
  room.started = true; room.timer = MATCH_SECS;
  room.score = [0,0]; room.winner = null; room.goalCooldown = 0; room.goalScorers = [];
  room.players.forEach(p => {
    const sp = SPAWNS[p.slotIdx];
    p.x = sp.x; p.y = sp.y; p.px = p.x; p.py = p.y; p.tx = p.x; p.ty = p.y;
    p.team = sp.team; p.angle = p.team === 1 ? Math.PI : 0;
  });
  room.ball = makeBall();
  room.gameLoop = setInterval(() => tick(room), TICK_MS);
}

// ─── REST API ─────────────────────────────────────────────────────────────────

app.get('/api/state', (req, res) => {
  res.json({
    tournament,
    standings:   computeStandings(),
    leaderboard: leaderboard.scorers,
    liveCount:   activePlayers(),
  });
});

// Admin: setup tournament with 16 teams
app.post('/api/admin/setup', (req, res) => {
  const { teams, name } = req.body;
  if (!teams || teams.length !== 16)
    return res.status(400).json({ error: 'Exactly 16 teams required.' });
  tournament.name   = name || 'Namma Football League';
  tournament.teams  = teams;
  tournament.rounds = generateRoundRobin(teams);
  tournament.status = 'active';
  tournament.createdAt = new Date().toISOString();
  saveJSON(TOURNAMENT_FILE, tournament);
  io.emit('tournament_update', { tournament, standings: computeStandings(), leaderboard: leaderboard.scorers });
  res.json({ ok: true, rounds: tournament.rounds.length, totalMatches: tournament.rounds.reduce((n,r)=>n+r.matches.length,0) });
});

// Admin: reset tournament (leaderboard preserved)
app.post('/api/admin/reset', (req, res) => {
  // Cancel any active rooms
  Object.values(rooms).forEach(r => { clearInterval(r.gameLoop); delete rooms[r.code]; });
  tournament = { teams: [], rounds: [], status: 'setup', name: 'Namma Football League' };
  saveJSON(TOURNAMENT_FILE, tournament);
  io.emit('tournament_update', { tournament, standings: [], leaderboard: leaderboard.scorers });
  res.json({ ok: true });
});

// Admin: start a match → returns room code
app.post('/api/admin/match/start', (req, res) => {
  const { matchId } = req.body;
  let match = null;
  for (const rnd of tournament.rounds) {
    for (const m of rnd.matches) { if (m.id === matchId) { match = m; break; } }
    if (match) break;
  }
  if (!match) return res.status(404).json({ error: 'Match not found.' });
  if (match.status === 'done') return res.status(400).json({ error: 'Match already played.' });
  if (match.status === 'active' && match.roomCode && rooms[match.roomCode])
    return res.json({ ok: true, code: match.roomCode, teamA: tournament.teams[match.teamA].name, teamB: tournament.teams[match.teamB].name });

  const teamA = tournament.teams[match.teamA];
  const teamB = tournament.teams[match.teamB];
  const code = genCode();
  const room = makeRoom(code, matchId, [teamA.name, teamB.name]);
  rooms[code] = room;
  match.status   = 'active';
  match.roomCode = code;
  saveJSON(TOURNAMENT_FILE, tournament);
  io.emit('tournament_update', { tournament, standings: computeStandings(), leaderboard: leaderboard.scorers });
  res.json({ ok: true, code, teamA: teamA.name, teamB: teamB.name });
});

// Admin: cancel active match
app.post('/api/admin/match/cancel', (req, res) => {
  const { matchId } = req.body;
  for (const rnd of tournament.rounds) {
    for (const m of rnd.matches) {
      if (m.id === matchId && m.status === 'active') {
        if (m.roomCode && rooms[m.roomCode]) {
          clearInterval(rooms[m.roomCode].gameLoop);
          io.to(m.roomCode).emit('abandoned', { name: 'Admin' });
          delete rooms[m.roomCode];
        }
        m.status = 'pending'; m.roomCode = null;
        saveJSON(TOURNAMENT_FILE, tournament);
        io.emit('tournament_update', { tournament, standings: computeStandings(), leaderboard: leaderboard.scorers });
        return res.json({ ok: true });
      }
    }
  }
  res.status(404).json({ error: 'Active match not found.' });
});

// Admin: manually enter result
app.post('/api/admin/match/result', (req, res) => {
  const { matchId, scoreA, scoreB, goalScorers } = req.body;
  for (const rnd of tournament.rounds) {
    for (const m of rnd.matches) {
      if (m.id === matchId) {
        if (m.roomCode && rooms[m.roomCode]) {
          clearInterval(rooms[m.roomCode].gameLoop);
          delete rooms[m.roomCode];
        }
        m.status = 'done'; m.scoreA = scoreA; m.scoreB = scoreB;
        m.goalScorers = goalScorers || []; m.roomCode = null;
        m.playedAt = new Date().toISOString();
        (goalScorers || []).forEach(gs => {
          const teamName = tournament.teams[gs.team]?.name || '';
          const ex = leaderboard.scorers.find(s => s.name === gs.name);
          if (ex) { ex.goals += gs.goals; ex.matches = (ex.matches||0)+1; }
          else     leaderboard.scorers.push({ name: gs.name, teamName, goals: gs.goals, matches: 1 });
        });
        leaderboard.scorers.sort((a,b) => b.goals-a.goals);
        leaderboard.lastUpdated = new Date().toISOString();
        saveJSON(TOURNAMENT_FILE, tournament);
        saveJSON(LEADERBOARD_FILE, leaderboard);
        io.emit('tournament_update', { tournament, standings: computeStandings(), leaderboard: leaderboard.scorers });
        return res.json({ ok: true });
      }
    }
  }
  res.status(404).json({ error: 'Match not found.' });
});

// Admin: clear leaderboard only
app.post('/api/admin/leaderboard/clear', (req, res) => {
  leaderboard = { scorers: [], lastUpdated: new Date().toISOString() };
  saveJSON(LEADERBOARD_FILE, leaderboard);
  io.emit('tournament_update', { tournament, standings: computeStandings(), leaderboard: [] });
  res.json({ ok: true });
});

// ─── Team Registrations ───────────────────────────────────────────────────────
const REGISTRATIONS_FILE = path.join(DATA_DIR, 'registrations.json');
let registrations = loadJSON(REGISTRATIONS_FILE, { teams: [], nextJersey: 1 });
function saveRegistrations() { saveJSON(REGISTRATIONS_FILE, registrations); }

function genTeamCode() {
  const A = 'ABCDEFGHJKLMNPQRSTUVWXYZ', D = '23456789';
  let c;
  do {
    c = A[Math.floor(Math.random()*A.length)] + A[Math.floor(Math.random()*A.length)] +
        D[Math.floor(Math.random()*D.length)] + D[Math.floor(Math.random()*D.length)];
  } while (registrations.teams.find(t => t.code === c));
  return c;
}

// GET /api/config  — server URL for invite links (supports LAN and internet)
app.get('/api/config', (req, res) => {
  const host = req.headers.host || `localhost:${PORT}`;
  const proto = req.headers['x-forwarded-proto'] || 'http';
  const serverUrl = process.env.SERVER_URL || `${proto}://${host}`;
  res.json({ serverUrl, tournamentName: tournament.name || 'Namma Football League' });
});

// POST /api/register/team   { captainName, teamName }
app.post('/api/register/team', (req, res) => {
  const { captainName, teamName } = req.body;
  if (!captainName?.trim() || !teamName?.trim())
    return res.status(400).json({ error: 'Name and team name required.' });
  const name  = captainName.trim().slice(0, 25);
  const tname = teamName.trim().slice(0, 30);
  if (registrations.teams.find(t => t.name.toLowerCase() === tname.toLowerCase()))
    return res.status(400).json({ error: 'Team name already taken. Pick another.' });
  const code     = genTeamCode();
  const jerseyA  = registrations.nextJersey++;
  const jerseyB  = registrations.nextJersey++;
  const playerId = Math.random().toString(36).slice(2, 10).toUpperCase();
  const team = {
    code, name: tname, jerseys: [jerseyA, jerseyB],
    players: [{ id: playerId, name, role: 'captain', jersey: jerseyA, joinedAt: new Date().toISOString() }],
    status: 'forming', createdAt: new Date().toISOString(),
  };
  registrations.teams.push(team);
  saveRegistrations();
  res.json({ ok: true, teamCode: code, teamName: tname, jersey: jerseyA, playerId, role: 'captain' });
});

// POST /api/register/join   { playerName, teamCode }
app.post('/api/register/join', (req, res) => {
  const { playerName, teamCode } = req.body;
  if (!playerName?.trim() || !teamCode?.trim())
    return res.status(400).json({ error: 'Name and team code required.' });
  const name = playerName.trim().slice(0, 25);
  const code = teamCode.trim().toUpperCase();
  const team = registrations.teams.find(t => t.code === code);
  if (!team) return res.status(404).json({ error: 'Team not found. Check the invite code.' });
  if (team.status === 'complete') return res.status(400).json({ error: 'Team already has 2 players.' });
  const playerId = Math.random().toString(36).slice(2, 10).toUpperCase();
  const jersey   = team.jerseys[1];
  team.players.push({ id: playerId, name, role: 'member', jersey, joinedAt: new Date().toISOString() });
  team.status = 'complete';
  saveRegistrations();
  io.emit('team_update', { code: team.code, name: team.name, status: 'complete' });
  res.json({ ok: true, teamCode: code, teamName: team.name, jersey, playerId, role: 'member' });
});

// GET /api/register/team/:code
app.get('/api/register/team/:code', (req, res) => {
  const team = registrations.teams.find(t => t.code === req.params.code.toUpperCase());
  if (!team) return res.status(404).json({ error: 'Team not found.' });
  res.json({
    code: team.code, name: team.name, status: team.status,
    players: team.players.map(p => ({ name: p.name, jersey: p.jersey, role: p.role })),
  });
});

// GET /api/register/all
app.get('/api/register/all', (req, res) => {
  res.json({ teams: registrations.teams.map(t => ({
    code: t.code, name: t.name, status: t.status,
    players: t.players.map(p => ({ name: p.name, jersey: p.jersey, role: p.role })),
  })) });
});

// ─── Socket.io ────────────────────────────────────────────────────────────────
io.on('connection', socket => {
  socket.data.room = null;
  socket.data.idx  = -1;

  // Send current state to new connection
  socket.emit('live_count', { count: activePlayers() });

  socket.on('create_room', ({ name, jersey }) => {
    const code   = genCode();
    const room   = makeRoom(code, null, ['Red', 'Blue']);
    rooms[code]  = room;
    const sp     = SPAWNS[0];
    const player = {
      id: socket.id, name: String(name).slice(0, 20),
      team: 0, teamSlot: 0, color: TEAM_COLORS[0], slotIdx: 0, goals: 0,
      jersey: (Number.isInteger(jersey) && jersey >= 1 && jersey <= 99) ? jersey : null,
      x: sp.x, y: sp.y, px: sp.x, py: sp.y, tx: sp.x, ty: sp.y,
      angle: 0, held: false,
    };
    room.players.push(player);
    socket.join(code); socket.data.room = code; socket.data.idx = 0;
    socket.emit('joined', { code, idx: 0, team: 0, teamSlot: 0, color: player.color, myId: socket.id, teamNames: room.teamNames, isTournament: false });
    emitLobby(room);
    broadcastCount();
  });

  socket.on('join', ({ name, code, jersey }) => {
    const key  = (code || '').trim().toUpperCase();
    const room = rooms[key];
    if (!room) return socket.emit('err', 'Room not found. Check the code.');
    if (room.started) return socket.emit('err', 'Match already in progress.');
    if (room.players.length >= 4) return socket.emit('err', 'Room is full (4/4).');

    const takenIdxs = new Set(room.players.map(p => p.slotIdx));
    let idx = -1;
    for (let i = 0; i < 4; i++) { if (!takenIdxs.has(i)) { idx = i; break; } }
    if (idx === -1) return socket.emit('err', 'Room is full.');

    const sp       = SPAWNS[idx];
    const team     = sp.team;
    const teamSlot = room.players.filter(p => p.team === team).length;

    const player = {
      id: socket.id, name: String(name).slice(0, 20),
      team, teamSlot, color: TEAM_COLORS[team], slotIdx: idx, goals: 0,
      jersey: (Number.isInteger(jersey) && jersey >= 1 && jersey <= 99) ? jersey : null,
      x: sp.x, y: sp.y, px: sp.x, py: sp.y, tx: sp.x, ty: sp.y,
      angle: team === 1 ? Math.PI : 0, held: false,
    };
    room.players.push(player);
    socket.join(key); socket.data.room = key; socket.data.idx = idx;

    socket.emit('joined', { code: key, idx, team, teamSlot, color: player.color, myId: socket.id, teamNames: room.teamNames, isTournament: !!room.matchId });
    emitLobby(room);

    if (room.players.length >= 4) {
      io.to(key).emit('starting', { in: 3 });
      setTimeout(() => {
        if (!rooms[key]) return;
        startGame(room);
        io.to(key).emit('start');
        broadcastCount();
      }, 3000);
    }
  });

  socket.on('input', ({ held, tx, ty }) => {
    const room = rooms[socket.data.room];
    if (!room) return;
    const p = room.players.find(p => p.id === socket.id);
    if (!p) return;
    p.held = held; p.tx = tx; p.ty = ty;
  });

  socket.on('disconnect', () => {
    const room = rooms[socket.data.room];
    if (!room) return;
    if (room.winner !== null) { delete rooms[room.code]; return; }
    clearInterval(room.gameLoop);
    const pname = room.players.find(p => p.id === socket.id)?.name || 'A player';
    io.to(room.code).emit('abandoned', { name: pname });
    if (room.matchId) {
      for (const rnd of tournament.rounds) {
        for (const m of rnd.matches) {
          if (m.id === room.matchId) { m.status = 'pending'; m.roomCode = null; }
        }
      }
      saveJSON(TOURNAMENT_FILE, tournament);
      io.emit('tournament_update', { tournament, standings: computeStandings(), leaderboard: leaderboard.scorers });
    }
    delete rooms[room.code];
    broadcastCount();
  });
});

// ─── Start ────────────────────────────────────────────────────────────────────
server.listen(PORT, '0.0.0.0', () => {
  const os = require('os');
  let localIP = 'localhost';
  Object.values(os.networkInterfaces()).flat()
    .forEach(i => { if (i.family === 'IPv4' && !i.internal) localIP = i.address; });
  console.log('\n  ⚽  Namma Football League');
  console.log(`  Game:    http://localhost:${PORT}`);
  console.log(`  Network: http://${localIP}:${PORT}`);
  console.log(`  Admin:   http://${localIP}:${PORT}/admin.html\n`);
});
