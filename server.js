const express = require('express');
const http = require('http');
const { Server } = require('socket.io');

const app = express();
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: '*' } });

app.use(express.static(__dirname));

let gameMode = 'TDM'; // 'TDM' | 'FFA'
let targetBotCount = 4;

const players = {};
const bots = {};

const SPAWNS_RED = [
  { x: -38, z: -38 }, { x: -24, z: -42 }, { x: -42, z: -24 }, { x: 0, z: -42 }
];
const SPAWNS_BLUE = [
  { x: 38, z: 38 }, { x: 24, z: 42 }, { x: 42, z: 24 }, { x: 0, z: 42 }
];
const SPAWNS_ALL = [...SPAWNS_RED, ...SPAWNS_BLUE, { x: -38, z: 38 }, { x: 38, z: -38 }];

const BOT_NAMES = [
  '[BOT] SniperMax', '[BOT] SlideKing', '[BOT] Shadow', '[BOT] RushB',
  '[BOT] VoxelPro', '[BOT] Turbo', '[BOT] Blitz', '[BOT] Nova'
];

const OBSTACLES = [
  { minX: -5, maxX: 5, minZ: -5, maxZ: 5, topY: 3.2 },
  { minX: -18, maxX: -14, minZ: -16, maxZ: -12, topY: 3.0 },
  { minX: 14, maxX: 18, minZ: -16, maxZ: -12, topY: 3.0 },
  { minX: -18, maxX: -14, minZ: 12, maxZ: 16, topY: 3.0 },
  { minX: 14, maxX: 18, minZ: 12, maxZ: 16, topY: 3.0 },
  { minX: -30.5, maxX: -25.5, minZ: -6, maxZ: 6, topY: 4.5 },
  { minX: 25.5, maxX: 30.5, minZ: -6, maxZ: 6, topY: 4.5 },
  { minX: -7, maxX: 7, minZ: -30, maxZ: -26, topY: 3.5 },
  { minX: -7, maxX: 7, minZ: 26, maxZ: 30, topY: 3.5 }
];

function isBlocked(x, z, y = 0) {
  if (x < -49.5 || x > 49.5 || z < -49.5 || z > 49.5) return true;
  for (const o of OBSTACLES) {
    if (x + 0.7 > o.minX && x - 0.7 < o.maxX && z + 0.7 > o.minZ && z - 0.7 < o.maxZ && y < o.topY - 0.35) {
      return true;
    }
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
  const ids = Object.keys(bots);
  while (ids.length < targetBotCount) {
    const id = 'bot_' + Math.random().toString(36).slice(2, 8);
    const team = gameMode === 'FFA' ? 'ffa' : getBalancedTeam();
    const sp = getSpawnForTeam(team);
    bots[id] = {
      id,
      name: BOT_NAMES[ids.length % BOT_NAMES.length],
      team,
      classIdx: ids.length % 4,
      x: sp.x,
      y: 0,
      z: sp.z,
      yaw: 0,
      hp: 100,
      maxHp: 100,
      kills: 0,
      deaths: 0,
      score: 0,
      streak: 0,
      shootTimer: 1.1 + Math.random(),
      strafeDir: Math.random() < 0.5 ? -1 : 1
    };
    ids.push(id);
  }
  while (ids.length > targetBotCount) {
    const remId = ids.pop();
    delete bots[remId];
  }
}

syncBotPopulation();

function handleElimination(killerEntity, victimEntity, isHeadshot = false) {
  killerEntity.kills++;
  killerEntity.streak = (killerEntity.streak || 0) + 1;
  killerEntity.score += isHeadshot ? 150 : 100;
  victimEntity.deaths++;
  victimEntity.streak = 0;

  io.emit('killFeed', {
    killer: killerEntity.name,
    victim: victimEntity.name,
    headshot: !!isHeadshot,
    killerTeam: killerEntity.team,
    streak: killerEntity.streak
  });

  const sp = getSpawnForTeam(victimEntity.team);
  victimEntity.hp = victimEntity.maxHp;
  victimEntity.x = sp.x;
  victimEntity.y = 0;
  victimEntity.z = sp.z;

  if (players[victimEntity.id]) {
    io.to(victimEntity.id).emit('respawn', { spawn: sp, hp: victimEntity.maxHp });
  }
}

io.on('connection', (socket) => {
  socket.on('join', ({ name, classIdx }) => {
    const cleanName = (String(name || 'Spieler').trim().slice(0, 16)) || 'Spieler';
    const safeClass = [0, 1, 2, 3].includes(Number(classIdx)) ? Number(classIdx) : 0;
    const team = gameMode === 'FFA' ? 'ffa' : getBalancedTeam();
    const sp = getSpawnForTeam(team);
    const maxHp = [100, 75, 100, 95][safeClass];

    players[socket.id] = {
      id: socket.id,
      name: cleanName,
      team,
      classIdx: safeClass,
      x: sp.x,
      y: 0,
      z: sp.z,
      yaw: 0,
      hp: maxHp,
      maxHp,
      kills: 0,
      deaths: 0,
      score: 0,
      streak: 0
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
    if (!p || typeof data !== 'object') return;
    p.x = Math.max(-50, Math.min(50, Number(data.x) || 0));
    p.y = Math.max(0, Math.min(15, Number(data.y) || 0));
    p.z = Math.max(-50, Math.min(50, Number(data.z) || 0));
    p.yaw = Number(data.yaw) || 0;
    if ([0, 1, 2, 3].includes(Number(data.classIdx)) && p.classIdx !== Number(data.classIdx)) {
      p.classIdx = Number(data.classIdx);
      p.maxHp = [100, 75, 100, 95][p.classIdx];
      p.hp = Math.min(p.hp, p.maxHp);
    }
  });

  socket.on('shotFired', ({ start, end }) => {
    const p = players[socket.id];
    if (!p || !start || !end) return;
    socket.broadcast.emit('remoteShot', {
      shooterId: socket.id,
      start,
      end,
      team: p.team
    });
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
    if (gameMode === 'TDM' && attacker.team === target.team) return;

    target.hp -= Math.max(1, Math.min(180, Number(damage) || 20));

    if (target.hp <= 0) {
      handleElimination(attacker, target, !!isHeadshot);
    } else if (players[targetId]) {
      io.to(targetId).emit('damaged', { hp: target.hp });
    }
  });

  socket.on('disconnect', () => {
    delete players[socket.id];
  });
});

// --- SERVER-TICK (BOT-KI & STATE-SYNC) ---
setInterval(() => {
  const dt = 0.05;
  const allTargets = [...Object.values(players), ...Object.values(bots)];

  Object.values(bots).forEach(bot => {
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

      if (bestDist > 8.5) {
        const len = Math.hypot(dx, dz) || 1;
        const dirX = dx / len;
        const dirZ = dz / len;
        const strafeX = -dirZ * bot.strafeDir * 0.45;
        const strafeZ = dirX * bot.strafeDir * 0.45;

        const nx = bot.x + (dirX + strafeX) * 5.6 * dt;
        const nz = bot.z + (dirZ + strafeZ) * 5.6 * dt;
        if (!isBlocked(nx, bot.z, bot.y)) bot.x = nx;
        else bot.strafeDir *= -1;
        if (!isBlocked(bot.x, nz, bot.y)) bot.z = nz;
        else bot.strafeDir *= -1;
      }

      bot.shootTimer -= dt;
      if (bot.shootTimer <= 0 && bestDist < 45) {
        bot.shootTimer = 1.1 + Math.random() * 1.0;

        // Sichtbaren Bot-Schuss an alle senden
        const start = { x: bot.x, y: 1.5, z: bot.z };
        const end = {
          x: nearest.x + (Math.random() - 0.5) * 1.6,
          y: 1.4 + (Math.random() - 0.5) * 0.8,
          z: nearest.z + (Math.random() - 0.5) * 1.6
        };
        io.emit('remoteShot', { shooterId: bot.id, start, end, team: bot.team });

        if (Math.random() < 0.46) {
          nearest.hp -= 12;
          if (nearest.hp <= 0) {
            handleElimination(bot, nearest, false);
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
  console.log('Krunk-Arena 2.0 läuft auf Port ' + PORT);
});
