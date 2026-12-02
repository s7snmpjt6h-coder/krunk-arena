const express = require('express');
const http = require('http');
const { Server } = require('socket.io');

const app = express();
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: '*' } });

app.use(express.static(__dirname));

let gameMode = 'TDM'; // 'TDM' | 'FFA'
let targetBotCount = 4;
const ROUND_DURATION_SEC = 180; // 3 Minuten pro Runde
let roundTimeLeft = ROUND_DURATION_SEC;
let roundEnded = false;
let roundSummaryText = '';

const players = {};
const bots = {};

const SPAWNS_RED = [
  { x: -38, z: -38 }, { x: -24, z: -42 }, { x: -42, z: -24 }, { x: -12, z: -42 }
];
const SPAWNS_BLUE = [
  { x: 38, z: 38 }, { x: 24, z: 42 }, { x: 42, z: 24 }, { x: 12, z: 42 }
];
const SPAWNS_ALL = [...SPAWNS_RED, ...SPAWNS_BLUE, { x: -38, z: 38 }, { x: 38, z: -38 }, { x: 0, z: 0 }];

const BOT_NAMES = [
  '[BOT] SniperMax', '[BOT] SlideKing', '[BOT] Shadow', '[BOT] RushB',
  '[BOT] VoxelPro', '[BOT] Turbo', '[BOT] Blitz', '[BOT] Nova'
];

const WALLS = [
  // Außenmauern
  { minX: -52, maxX: -50, minZ: -52, maxZ: 52, topY: 9 },
  { minX: 50, maxX: 52, minZ: -52, maxZ: 52, topY: 9 },
  { minX: -52, maxX: 52, minZ: -52, maxZ: -50, topY: 9 },
  { minX: -52, maxX: 52, minZ: 50, maxZ: 52, topY: 9 },

  // Begehbares Haus Nord-West
  { minX: -28, maxX: -14, minZ: -26, maxZ: -25.2, topY: 4.5 },
  { minX: -28, maxX: -14, minZ: -14.8, maxZ: -14, topY: 4.5 },
  { minX: -28, maxX: -27.2, minZ: -25.2, maxZ: -14.8, topY: 4.5 },
  { minX: -14.8, maxX: -14, minZ: -25.2, maxZ: -22, topY: 4.5 },
  { minX: -14.8, maxX: -14, minZ: -18, maxZ: -14.8, topY: 4.5 },

  // Begehbares Haus Süd-Ost
  { minX: 14, maxX: 28, minZ: 14, maxZ: 14.8, topY: 4.5 },
  { minX: 14, maxX: 28, minZ: 25.2, maxZ: 26, topY: 4.5 },
  { minX: 27.2, maxX: 28, minZ: 14.8, maxZ: 25.2, topY: 4.5 },
  { minX: 14, maxX: 14.8, minZ: 14.8, maxZ: 18, topY: 4.5 },
  { minX: 14, maxX: 14.8, minZ: 22, maxZ: 25.2, topY: 4.5 },

  // Begehbare Große Halle Nord-Ost
  { minX: 12, maxX: 34, minZ: -34, maxZ: -33.1, topY: 6.2 },
  { minX: 12, maxX: 12.9, minZ: -33.1, maxZ: -18, topY: 6.2 },
  { minX: 33.1, maxX: 34, minZ: -33.1, maxZ: -18, topY: 6.2 },
  { minX: 12, maxX: 19, minZ: -18.9, maxZ: -18, topY: 6.2 },
  { minX: 27, maxX: 34, minZ: -18.9, maxZ: -18, topY: 6.2 },

  // Begehbare Große Halle Süd-West
  { minX: -34, maxX: -12, minZ: 33.1, maxZ: 34, topY: 6.2 },
  { minX: -34, maxX: -33.1, minZ: 18, maxZ: 33.1, topY: 6.2 },
  { minX: -12.9, maxX: -12, minZ: 18, maxZ: 33.1, topY: 6.2 },
  { minX: -34, maxX: -27, minZ: 18, maxZ: 18.9, topY: 6.2 },
  { minX: -19, maxX: -12, minZ: 18, maxZ: 18.9, topY: 6.2 },

  // Zentrale Deckungsmauern
  { minX: -6, maxX: 6, minZ: -2.2, maxZ: -1.4, topY: 3.4 },
  { minX: -6, maxX: 6, minZ: 1.4, maxZ: 2.2, topY: 3.4 },
  { minX: -6, maxX: -5.2, minZ: -2.2, maxZ: 2.2, topY: 3.4 },
  { minX: 5.2, maxX: 6, minZ: -2.2, maxZ: 2.2, topY: 3.4 }
];

function isBlocked(x, z, y = 0, radius = 0.65) {
  for (const w of WALLS) {
    if (
      x + radius > w.minX &&
      x - radius < w.maxX &&
      z + radius > w.minZ &&
      z - radius < w.maxZ &&
      y < w.topY - 0.25
    ) {
      return true;
    }
  }
  return false;
}

function segmentHitsWall(ax, ay, az, bx, by, bz) {
  const steps = 24;
  for (let i = 1; i <= steps; i++) {
    const t = i / steps;
    const px = ax + (bx - ax) * t;
    const py = ay + (by - ay) * t;
    const pz = az + (bz - az) * t;
    for (const w of WALLS) {
      if (
        px >= w.minX && px <= w.maxX &&
        pz >= w.minZ && pz <= w.maxZ &&
        py >= 0 && py <= w.topY
      ) {
        return { x: px, y: py, z: pz };
      }
    }
  }
  return null;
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

function startNewRound() {
  roundTimeLeft = ROUND_DURATION_SEC;
  roundEnded = false;
  roundSummaryText = '';

  Object.values(players).forEach(p => {
    p.kills = 0;
    p.deaths = 0;
    p.score = 0;
    p.streak = 0;
    p.hp = p.maxHp;
    const sp = getSpawnForTeam(p.team);
    p.x = sp.x; p.y = 0; p.z = sp.z;
    io.to(p.id).emit('respawn', { spawn: sp, hp: p.maxHp });
  });

  Object.values(bots).forEach(b => {
    b.kills = 0;
    b.deaths = 0;
    b.score = 0;
    b.streak = 0;
    b.hp = b.maxHp;
    const sp = getSpawnForTeam(b.team);
    b.x = sp.x; b.y = 0; b.z = sp.z;
  });

  io.emit('roundResetBanner');
}

function finishRound() {
  if (roundEnded) return;
  roundEnded = true;

  const all = [...Object.values(players), ...Object.values(bots)];
  if (gameMode === 'TDM') {
    let redKills = 0, blueKills = 0;
    all.forEach(e => {
      if (e.team === 'red') redKills += e.kills;
      if (e.team === 'blue') blueKills += e.kills;
    });
    const winTeam = redKills > blueKills ? 'red' : (blueKills > redKills ? 'blue' : null);
    roundSummaryText = winTeam === 'red'
      ? `TEAM ROT GEWINNT (${redKills} : ${blueKills}) • +120 € Sieger-Bonus!`
      : winTeam === 'blue'
      ? `TEAM BLAU GEWINNT (${blueKills} : ${redKills}) • +120 € Sieger-Bonus!`
      : `UNENTSCHIEDEN (${redKills} : ${blueKills}) • +50 € Teilnahmebonus!`;

    Object.values(players).forEach(p => {
      const reward = winTeam && p.team === winTeam ? 120 : 50;
      p.money = (p.money || 0) + reward;
      io.to(p.id).emit('moneyUpdate', { money: p.money, delta: reward, reason: 'Rundenende' });
    });
  } else {
    all.sort((a, b) => b.kills - a.kills || b.score - a.score);
    const top = all[0];
    roundSummaryText = top
      ? `${top.name} GEWINNT DIE RUNDE (${top.kills} Kills) • +120 € Sieger-Bonus!`
      : 'RUNDE BEENDET';

    Object.values(players).forEach(p => {
      const reward = top && p.id === top.id ? 120 : 50;
      p.money = (p.money || 0) + reward;
      io.to(p.id).emit('moneyUpdate', { money: p.money, delta: reward, reason: 'Rundenende' });
    });
  }

  io.emit('roundOver', { summary: roundSummaryText });

  setTimeout(() => {
    startNewRound();
  }, 6500);
}

function handleElimination(killerEntity, victimEntity, isHeadshot = false) {
  if (roundEnded) return;
  killerEntity.kills++;
  killerEntity.streak = (killerEntity.streak || 0) + 1;
  killerEntity.score += isHeadshot ? 150 : 100;
  victimEntity.deaths++;
  victimEntity.streak = 0;

  if (players[killerEntity.id]) {
    const payout = isHeadshot ? 75 : 50;
    players[killerEntity.id].money = (players[killerEntity.id].money || 0) + payout;
    io.to(killerEntity.id).emit('moneyUpdate', {
      money: players[killerEntity.id].money,
      delta: payout,
      reason: isHeadshot ? 'Headshot-Kill' : 'Eliminierung'
    });
  }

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
  socket.on('join', ({ name, classIdx, maxHp }) => {
    const cleanName = (String(name || 'Spieler').trim().slice(0, 16)) || 'Spieler';
    const safeClass = [0, 1, 2, 3].includes(Number(classIdx)) ? Number(classIdx) : 0;
    const team = gameMode === 'FFA' ? 'ffa' : getBalancedTeam();
    const sp = getSpawnForTeam(team);
    const baseHp = [100, 75, 100, 95][safeClass];
    const finalMaxHp = Math.max(baseHp, Math.min(225, Number(maxHp) || baseHp));

    const existingMoney = players[socket.id]?.money ?? 100; // Startkapital 100 €

    players[socket.id] = {
      id: socket.id,
      name: cleanName,
      team,
      classIdx: safeClass,
      x: sp.x,
      y: 0,
      z: sp.z,
      yaw: 0,
      hp: finalMaxHp,
      maxHp: finalMaxHp,
      kills: 0,
      deaths: 0,
      score: 0,
      streak: 0,
      money: existingMoney
    };

    socket.emit('init', {
      id: socket.id,
      gameMode,
      targetBotCount,
      spawn: sp,
      team,
      money: existingMoney,
      roundTimeLeft
    });
  });

  socket.on('move', (data) => {
    const p = players[socket.id];
    if (!p || typeof data !== 'object') return;
    p.x = Math.max(-50, Math.min(50, Number(data.x) || 0));
    p.y = Math.max(0, Math.min(15, Number(data.y) || 0));
    p.z = Math.max(-50, Math.min(50, Number(data.z) || 0));
    p.yaw = Number(data.yaw) || 0;
    if (typeof data.maxHp === 'number' && data.maxHp >= 75 && data.maxHp <= 250) {
      const diff = data.maxHp - p.maxHp;
      p.maxHp = data.maxHp;
      if (diff > 0) p.hp = Math.min(p.maxHp, p.hp + diff);
    }
    if (typeof data.healTo === 'number') {
      p.hp = Math.max(p.hp, Math.min(p.maxHp, data.healTo));
    }
    if ([0, 1, 2, 3].includes(Number(data.classIdx)) && p.classIdx !== Number(data.classIdx)) {
      p.classIdx = Number(data.classIdx);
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
      startNewRound();
    }
    if (typeof botCount === 'number') {
      targetBotCount = Math.max(0, Math.min(8, Math.floor(botCount)));
      syncBotPopulation();
    }
    io.emit('settingsUpdated', { gameMode, targetBotCount });
  });

  socket.on('hit', ({ targetId, damage, isHeadshot }) => {
    if (roundEnded) return;
    const attacker = players[socket.id];
    if (!attacker) return;

    const target = players[targetId] || bots[targetId];
    if (!target || target.hp <= 0) return;
    if (gameMode === 'TDM' && attacker.team === target.team) return;

    target.hp = Math.max(0, target.hp - Math.max(1, Math.min(220, Number(damage) || 20)));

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

// --- SERVER-TICK (50ms) & RUNDEN-TIMER ---
let secAccum = 0;

setInterval(() => {
  const dt = 0.05;
  secAccum += dt;
  if (secAccum >= 1) {
    secAccum -= 1;
    if (!roundEnded && Object.keys(players).length > 0) {
      roundTimeLeft = Math.max(0, roundTimeLeft - 1);
      if (roundTimeLeft === 0) {
        finishRound();
      }
    }
  }

  const allTargets = [...Object.values(players), ...Object.values(bots)];

  if (!roundEnded) {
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

          const start = { x: bot.x, y: 1.5, z: bot.z };
          const aimTarget = {
            x: nearest.x + (Math.random() - 0.5) * 1.4,
            y: 1.4 + (Math.random() - 0.5) * 0.7,
            z: nearest.z + (Math.random() - 0.5) * 1.4
          };

          const wallHit = segmentHitsWall(start.x, start.y, start.z, aimTarget.x, aimTarget.y, aimTarget.z);
          const end = wallHit || aimTarget;

          io.emit('remoteShot', { shooterId: bot.id, start, end, team: bot.team });

          if (!wallHit && Math.random() < 0.46) {
            nearest.hp = Math.max(0, nearest.hp - 12);
            if (nearest.hp <= 0) {
              handleElimination(bot, nearest, false);
            } else if (players[nearest.id]) {
              io.to(nearest.id).emit('damaged', { hp: nearest.hp });
            }
          }
        }
      }
    });
  }

  io.emit('state', { players, bots, gameMode, roundTimeLeft, roundEnded });
}, 50);

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
  console.log('Krunk-Arena mit Geld & Shop läuft auf Port ' + PORT);
});
