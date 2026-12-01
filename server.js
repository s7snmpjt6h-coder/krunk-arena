const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const path = require('path');

const app = express();
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: '*' } });

app.use(express.static(__dirname));

// --- SPIELZUSTAND ---
let gameMode = 'TDM'; // 'TDM' = Team Rot vs Blau | 'FFA' = Jeder gegen Jeden
let targetBotCount = 4;

const players = {}; // socket.id -> Player
const bots = {};    // botId -> Bot

const SPAWNS_RED = [
  { x: -38, z: -38 }, { x: -24, z: -42 }, { x: -42, z: -24 }, { x: 0, z: -42 }
];
const SPAWNS_BLUE = [
  { x: 38, z: 38 }, { x: 24, z: 42 }, { x: 42, z: 24 }, { x: 0, z: 42 }
];
const SPAWNS_ALL = [...SPAWNS_RED, ...SPAWNS_BLUE, { x: -38, z: 38 }, { x: 38, z: -38 }];

const BOT_NAMES = ['[BOT] SniperMax', '[BOT] SlideKing', '[BOT] Shadow', '[BOT] RushB', '[BOT] VoxelPro', '[BOT] Turbo', '[BOT] Blitz', '[BOT] Nova'];

const OBSTACLES = [
  { minX: -5, maxX: 5, minZ: -5, maxZ: 5 },
  { minX: -18, maxX: -14, minZ: -16, maxZ: -12 },
  { minX: 14, maxX: 18, minZ: -16, maxZ: -12 },
  { minX: -18, maxX: -14, minZ: 12, maxZ: 16 },
  { minX: 14, maxX: 18, minZ: 12, maxZ: 16 },
  { minX: -30.5, maxX: -25.5, minZ: -6, maxZ: 6 },
  { minX: 25.5, maxX: 30.5, minZ: -6, maxZ: 6 },
  { minX: -7, maxX: 7, minZ: -30, maxZ: -26 },
  { minX: -7, maxX: 7, minZ: 26, maxZ: 30 }
];

function isBlocked(x, z) {
  if (x < -49 || x > 49 || z < -49 || z > 49) return true;
  for (const o of OBSTACLES) {
    if (x + 0.7 > o.minX && x - 0.7 < o.maxX && z + 0.7 > o.minZ && z - 0.7 < o.maxZ) return true;
  }
  return false;
}

function getBalancedTeam() {
  let red = 0, blue = 0;
  Object.values(players).forEach(p => { if (p.team === 'red') red++; else blue++; });
  Object.values(bots).forEach(b => { if (b.team === 'red') red++; else blue++; });
  return red <= blue ? 'red' : 'blue';
}

function getSpawnForTeam(team) {
  if (gameMode === 'FFA') {
    return SPAWNS_ALL[Math.floor(Math.random() * SPAWNS_ALL.length)];
  }
  const list = team === 'red' ? SPAWNS_RED : SPAWNS_BLUE;
  return list[Math.floor(Math.random() * list.length)];
}

function rebalanceTeams() {
  let i = 0;
  Object.values(players).forEach(p => {
    p.team = gameMode === 'FFA' ? 'ffa' : (i++ % 2 === 0 ? 'red' : 'blue');
  });
  Object.values(bots).forEach(b => {
    b.team = gameMode === 'FFA' ? 'ffa' : (i++ % 2 === 0 ? 'red' : 'blue');
  });
}

function syncBotPopulation() {
  const currentIds = Object.keys(bots);
  while (currentIds.length < targetBotCount) {
    const id = 'bot_' + Math.random().toString(36).slice(2, 8);
    const team = gameMode === 'FFA' ? 'ffa' : getBalancedTeam();
    const sp = getSpawnForTeam(team);
    bots[id] = {
      id,
      name: BOT_NAMES[currentIds.length % BOT_NAMES.length],
      team,
      x: sp.x,
      y: 0,
      z: sp.z,
      yaw: 0,
      hp: 100,
      maxHp: 100,
      kills: 0,
      deaths: 0,
      score: 0,
      shootTimer: 1.2 + Math.random(),
      strafeDir: Math.random() < 0.5 ? -1 : 1
    };
    currentIds.push(id);
  }
  while (currentIds.length > targetBotCount) {
    const remId = currentIds.pop();
    delete bots[remId];
  }
}

syncBotPopulation();

// --- SOCKET.IO VERBINDUNGEN ---
io.on('connection', (socket) => {
  socket.on('join', ({ name, classIdx }) => {
    const cleanName = (String(name || 'Spieler').trim().slice(0, 16)) || 'Spieler';
    const team = gameMode === 'FFA' ? 'ffa' : getBalancedTeam();
    const sp = getSpawnForTeam(team);
    const maxHp = [100, 75, 100, 95][classIdx] || 100;

    players[socket.id] = {
      id: socket.id,
      name: cleanName,
      team,
      classIdx: classIdx || 0,
      x: sp.x,
      y: 0,
      z: sp.z,
      yaw: 0,
      hp: maxHp,
      maxHp,
      kills: 0,
      deaths: 0,
      score: 0
    };

    socket.emit('init', {
      id: socket.id,
      gameMode,
      targetBotCount,
      spawn: sp,
      team
    });
  });

  socket.on('move', (data) => {
    const p = players[socket.id];
    if (!p) return;
    p.x = data.x;
    p.y = data.y;
    p.z = data.z;
    p.yaw = data.yaw;
    if (typeof data.classIdx === 'number' && p.classIdx !== data.classIdx) {
      p.classIdx = data.classIdx;
      p.maxHp = [100, 75, 100, 95][p.classIdx] || 100;
      p.hp = p.maxHp;
    }
  });

  socket.on('setSettings', ({ mode, botCount }) => {
    if (mode === 'TDM' || mode === 'FFA') {
      gameMode = mode;
      rebalanceTeams();
    }
    if (typeof botCount === 'number') {
      targetBotCount = Math.max(0, Math.min(8, Math.floor(botCount)));
      syncBotPopulation();
    }
    io.emit('settingsUpdated', { gameMode, targetBotCount });
  });

  socket.on('hit', ({ targetId, damage, isHeadshot }) => {
    const attacker = players[socket.id];
    if (!attacker) return;

    const target = players[targetId] || bots[targetId];
    if (!target || target.hp <= 0) return;

    // Im TDM kein Teambeschuss
    if (gameMode === 'TDM' && attacker.team === target.team) return;

    target.hp -= Math.max(1, Math.min(180, Number(damage) || 20));

    if (target.hp <= 0) {
      attacker.kills++;
      attacker.score += isHeadshot ? 150 : 100;
      target.deaths++;

      io.emit('killFeed', {
        killer: attacker.name,
        victim: target.name,
        headshot: !!isHeadshot,
        killerTeam: attacker.team
      });

      const sp = getSpawnForTeam(target.team);
      target.hp = target.maxHp;
      target.x = sp.x;
      target.y = 0;
      target.z = sp.z;

      if (players[targetId]) {
        io.to(targetId).emit('respawn', { spawn: sp, hp: target.maxHp, killer: attacker.name });
      }
    } else if (players[targetId]) {
      io.to(targetId).emit('damaged', { hp: target.hp });
    }
  });

  socket.on('disconnect', () => {
    delete players[socket.id];
  });
});

// --- SERVER-TICK (BOT-KI & STATE-SYNC MIT 20 HZ) ---
setInterval(() => {
  const dt = 0.05;
  const allTargets = [...Object.values(players), ...Object.values(bots)];

  Object.values(bots).forEach(bot => {
    // Nächsten Gegner suchen
    let nearest = null;
    let bestDist = 999;

    for (const t of allTargets) {
      if (t.id === bot.id || t.hp <= 0) continue;
      if (gameMode === 'TDM' && t.team === bot.team) continue;
      const d = Math.hypot(t.x - bot.x, t.z - bot.z);
      if (d < bestDist) {
        bestDist = d;
        nearest = t;
      }
    }

    if (nearest) {
      const dx = nearest.x - bot.x;
      const dz = nearest.z - bot.z;
      bot.yaw = Math.atan2(-dx, -dz);

      if (bestDist > 9) {
        const len = Math.hypot(dx, dz) || 1;
        const dirX = dx / len;
        const dirZ = dz / len;
        const strafeX = -dirZ * bot.strafeDir * 0.45;
        const strafeZ = dirX * bot.strafeDir * 0.45;

        const nx = bot.x + (dirX + strafeX) * 5.4 * dt;
        const nz = bot.z + (dirZ + strafeZ) * 5.4 * dt;
        if (!isBlocked(nx, bot.z)) bot.x = nx;
        else bot.strafeDir *= -1;
        if (!isBlocked(bot.x, nz)) bot.z = nz;
        else bot.strafeDir *= -1;
      }

      bot.shootTimer -= dt;
      if (bot.shootTimer <= 0 && bestDist < 42) {
        bot.shootTimer = 1.15 + Math.random() * 1.1;
        if (Math.random() < 0.48) {
          nearest.hp -= 12;
          if (nearest.hp <= 0) {
            bot.kills++;
            bot.score += 100;
            nearest.deaths++;
            io.emit('killFeed', {
              killer: bot.name,
              victim: nearest.name,
              headshot: false,
              killerTeam: bot.team
            });
            const sp = getSpawnForTeam(nearest.team);
            nearest.hp = nearest.maxHp;
            nearest.x = sp.x;
            nearest.z = sp.z;
            if (players[nearest.id]) {
              io.to(nearest.id).emit('respawn', { spawn: sp, hp: nearest.maxHp, killer: bot.name });
            }
          } else if (players[nearest.id]) {
            io.to(nearest.id).emit('damaged', { hp: nearest.hp });
          }
        }
      }
    }
  });

  io.emit('state', { players, bots, gameMode });
}, 50);

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
  console.log('Krunk-Arena Multiplayer läuft auf Port ' + PORT);
});
