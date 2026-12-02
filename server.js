const express = require('express');
const http = require('http');
const { Server } = require('socket.io');

const app = express();
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: '*' } });

app.use(express.static(__dirname));

let gameMode = 'FFA'; // 'FFA' = Last Car Standing | 'TDM' = Team Rot vs Blau
let targetBotCount = 4;
let roundWinnerText = null;
let roundResetTimer = null;

const players = {};
const bots = {};

const CAR_SPECS = [
  { id: 0, name: 'Crash-Interceptor', maxHp: 120, mass: 1.0, speed: 24, dmgMult: 1.0 },
  { id: 1, name: 'Turbo-Drift', maxHp: 100, mass: 0.85, speed: 28, dmgMult: 0.9 },
  { id: 2, name: 'Titan-Rammer', maxHp: 155, mass: 1.3, speed: 21, dmgMult: 1.35 }
];

const SPAWNS = [
  { x: -34, z: -34, yaw: -Math.PI * 0.75 },
  { x: 34, z: -34, yaw: Math.PI * 0.75 },
  { x: -34, z: 34, yaw: -Math.PI * 0.25 },
  { x: 34, z: 34, yaw: Math.PI * 0.25 },
  { x: 0, z: -38, yaw: Math.PI },
  { x: 0, z: 38, yaw: 0 },
  { x: -38, z: 0, yaw: -Math.PI * 0.5 },
  { x: 38, z: 0, yaw: Math.PI * 0.5 }
];

const BOT_NAMES = [
  '[BOT] CrasherMax', '[BOT] BumperKing', '[BOT] DriftPro', '[BOT] WreckingBall',
  '[BOT] NitroV8', '[BOT] IronClad', '[BOT] Scrapyard', '[BOT] TurboBeast'
];

// Gleiche Arena-Wände wie im Grundaufbau (Häuser, Hallen, Mitteldeckung, Außenmauern)
const WALLS = [
  { minX: -52, maxX: -50, minZ: -52, maxZ: 52, topY: 9 },
  { minX: 50, maxX: 52, minZ: -52, maxZ: 52, topY: 9 },
  { minX: -52, maxX: 52, minZ: -52, maxZ: -50, topY: 9 },
  { minX: -52, maxX: 52, minZ: 50, maxZ: 52, topY: 9 },

  // Haus Nord-West (Eingang Ost z: -22..-18)
  { minX: -28, maxX: -14, minZ: -26, maxZ: -25.2, topY: 4.5 },
  { minX: -28, maxX: -14, minZ: -14.8, maxZ: -14, topY: 4.5 },
  { minX: -28, maxX: -27.2, minZ: -25.2, maxZ: -14.8, topY: 4.5 },
  { minX: -14.8, maxX: -14, minZ: -25.2, maxZ: -22, topY: 4.5 },
  { minX: -14.8, maxX: -14, minZ: -18, maxZ: -14.8, topY: 4.5 },

  // Haus Süd-Ost (Eingang West z: 18..22)
  { minX: 14, maxX: 28, minZ: 14, maxZ: 14.8, topY: 4.5 },
  { minX: 14, maxX: 28, minZ: 25.2, maxZ: 26, topY: 4.5 },
  { minX: 27.2, maxX: 28, minZ: 14.8, maxZ: 25.2, topY: 4.5 },
  { minX: 14, maxX: 14.8, minZ: 14.8, maxZ: 18, topY: 4.5 },
  { minX: 14, maxX: 14.8, minZ: 22, maxZ: 25.2, topY: 4.5 },

  // Große Halle Nord-Ost (Tor Süd x: 19..27)
  { minX: 12, maxX: 34, minZ: -34, maxZ: -33.1, topY: 6.2 },
  { minX: 12, maxX: 12.9, minZ: -33.1, maxZ: -18, topY: 6.2 },
  { minX: 33.1, maxX: 34, minZ: -33.1, maxZ: -18, topY: 6.2 },
  { minX: 12, maxX: 19, minZ: -18.9, maxZ: -18, topY: 6.2 },
  { minX: 27, maxX: 34, minZ: -18.9, maxZ: -18, topY: 6.2 },

  // Große Halle Süd-West (Tor Nord x: -27..-19)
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

function isBlocked(x, z, radius = 1.25) {
  for (const w of WALLS) {
    if (x + radius > w.minX && x - radius < w.maxX && z + radius > w.minZ && z - radius < w.maxZ) {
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

function rebalanceTeams() {
  let i = 0;
  Object.values(players).forEach(p => {
    p.team = gameMode === 'FFA' ? 'ffa' : (i++ % 2 === 0 ? 'red' : 'blue');
  });
  Object.values(bots).forEach(b => {
    b.team = gameMode === 'FFA' ? 'ffa' : (i++ % 2 === 0 ? 'red' : 'blue');
  });
}

function resetRoundCars() {
  roundWinnerText = null;
  let idx = 0;
  Object.values(players).forEach(p => {
    const sp = SPAWNS[idx++ % SPAWNS.length];
    const spec = CAR_SPECS[p.carIdx] || CAR_SPECS[0];
    p.x = sp.x; p.z = sp.z; p.yaw = sp.yaw; p.speed = 0;
    p.hp = spec.maxHp; p.maxHp = spec.maxHp;
    p.alive = true;
    io.to(p.id).emit('roundReset', { x: p.x, z: p.z, yaw: p.yaw, hp: p.hp, maxHp: p.maxHp });
  });
  Object.values(bots).forEach(b => {
    const sp = SPAWNS[idx++ % SPAWNS.length];
    const spec = CAR_SPECS[b.carIdx] || CAR_SPECS[0];
    b.x = sp.x; b.z = sp.z; b.yaw = sp.yaw; b.speed = 0;
    b.hp = spec.maxHp; b.maxHp = spec.maxHp;
    b.alive = true;
  });
  io.emit('roundStart');
}

function scheduleNextRound(winnerLabel) {
  if (roundWinnerText) return;
  roundWinnerText = winnerLabel;
  io.emit('roundWon', { winnerText: winnerLabel });
  clearTimeout(roundResetTimer);
  roundResetTimer = setTimeout(() => {
    resetRoundCars();
  }, 4500);
}

function checkWinCondition() {
  if (roundWinnerText) return;
  const all = [...Object.values(players), ...Object.values(bots)];
  const alive = all.filter(e => e.alive);
  if (all.length < 2) return;

  if (gameMode === 'TDM') {
    const redAlive = alive.filter(e => e.team === 'red').length;
    const blueAlive = alive.filter(e => e.team === 'blue').length;
    if (redAlive === 0 && blueAlive > 0) {
      all.filter(e => e.team === 'blue').forEach(w => w.wins++);
      scheduleNextRound('TEAM BLAU GEWINNT DIE RUNDE!');
    } else if (blueAlive === 0 && redAlive > 0) {
      all.filter(e => e.team === 'red').forEach(w => w.wins++);
      scheduleNextRound('TEAM ROT GEWINNT DIE RUNDE!');
    } else if (alive.length === 0) {
      scheduleNextRound('UNENTSCHIEDEN – ALLE AUTOS SCHROTT!');
    }
  } else {
    if (alive.length === 1) {
      alive[0].wins++;
      alive[0].score += 250;
      scheduleNextRound(`${alive[0].name} ÜBERLEBT & GEWINNT!`);
    } else if (alive.length === 0) {
      scheduleNextRound('DOPPEL-CRASH – KEIN AUTO ÜBRIG!');
    }
  }
}

function syncBotPopulation() {
  const ids = Object.keys(bots);
  while (ids.length < targetBotCount) {
    const id = 'bot_' + Math.random().toString(36).slice(2, 8);
    const team = gameMode === 'FFA' ? 'ffa' : getBalancedTeam();
    const sp = SPAWNS[ids.length % SPAWNS.length];
    const carIdx = ids.length % CAR_SPECS.length;
    const spec = CAR_SPECS[carIdx];
    bots[id] = {
      id,
      name: BOT_NAMES[ids.length % BOT_NAMES.length],
      team,
      carIdx,
      x: sp.x,
      z: sp.z,
      yaw: sp.yaw,
      speed: 0,
      hp: spec.maxHp,
      maxHp: spec.maxHp,
      alive: true,
      crashes: 0,
      wins: 0,
      score: 0,
      steerDir: Math.random() < 0.5 ? 1 : -1
    };
    ids.push(id);
  }
  while (ids.length > targetBotCount) {
    const remId = ids.pop();
    delete bots[remId];
  }
}

syncBotPopulation();

function applyCrashDamage(attacker, defender, impactSpeed) {
  if (!attacker || !defender || !attacker.alive || !defender.alive) return;
  if (gameMode === 'TDM' && attacker.team === defender.team) return;

  const specA = CAR_SPECS[attacker.carIdx] || CAR_SPECS[0];
  const specD = CAR_SPECS[defender.carIdx] || CAR_SPECS[0];
  const rawDmg = Math.round(Math.max(8, impactSpeed * 1.45 * specA.dmgMult * (specA.mass / specD.mass)));

  defender.hp = Math.max(0, defender.hp - rawDmg);
  attacker.score += Math.min(80, rawDmg);

  const midX = (attacker.x + defender.x) / 2;
  const midZ = (attacker.z + defender.z) / 2;
  io.emit('crashEvent', { x: midX, z: midZ, dmg: rawDmg, attackerName: attacker.name, defenderName: defender.name });

  if (players[defender.id]) {
    io.to(defender.id).emit('carDamaged', { hp: defender.hp, dmg: rawDmg, by: attacker.name });
  }

  if (defender.hp <= 0 && defender.alive) {
    defender.alive = false;
    defender.speed = 0;
    attacker.crashes++;
    attacker.score += 150;

    io.emit('wreckedEvent', {
      attackerName: attacker.name,
      defenderName: defender.name,
      team: attacker.team
    });

    if (players[defender.id]) {
      io.to(defender.id).emit('carWrecked', { by: attacker.name });
    }
    checkWinCondition();
  }
}

io.on('connection', (socket) => {
  socket.on('join', ({ name, carIdx }) => {
    const cleanName = (String(name || 'Fahrer').trim().slice(0, 16)) || 'Fahrer';
    const safeCar = [0, 1, 2].includes(Number(carIdx)) ? Number(carIdx) : 0;
    const spec = CAR_SPECS[safeCar];
    const team = gameMode === 'FFA' ? 'ffa' : getBalancedTeam();
    const sp = SPAWNS[Object.keys(players).length % SPAWNS.length];

    players[socket.id] = {
      id: socket.id,
      name: cleanName,
      team,
      carIdx: safeCar,
      x: sp.x,
      z: sp.z,
      yaw: sp.yaw,
      speed: 0,
      hp: spec.maxHp,
      maxHp: spec.maxHp,
      alive: true,
      crashes: 0,
      wins: 0,
      score: 0
    };

    socket.emit('init', {
      id: socket.id,
      gameMode,
      targetBotCount,
      spawn: sp,
      team,
      hp: spec.maxHp,
      maxHp: spec.maxHp
    });
  });

  socket.on('carState', (data) => {
    const p = players[socket.id];
    if (!p || typeof data !== 'object') return;
    p.x = Math.max(-49, Math.min(49, Number(data.x) || 0));
    p.z = Math.max(-49, Math.min(49, Number(data.z) || 0));
    p.yaw = Number(data.yaw) || 0;
    p.speed = Number(data.speed) || 0;
    if ([0, 1, 2].includes(Number(data.carIdx)) && p.carIdx !== Number(data.carIdx)) {
      p.carIdx = Number(data.carIdx);
      const spec = CAR_SPECS[p.carIdx];
      p.maxHp = spec.maxHp;
      p.hp = Math.min(p.hp, p.maxHp);
    }
  });

  // Crash zwischen zwei Spielern / Bots melden
  socket.on('reportCrash', ({ otherId, impactSpeed }) => {
    const me = players[socket.id];
    if (!me || !me.alive || roundWinnerText) return;
    const other = players[otherId] || bots[otherId];
    if (!other || !other.alive) return;
    const spd = Math.max(4, Math.min(40, Number(impactSpeed) || 12));
    applyCrashDamage(me, other, spd);
  });

  socket.on('setSettings', ({ mode, botCount }) => {
    if (mode === 'TDM' || mode === 'FFA') {
      gameMode = mode;
      rebalanceTeams();
      resetRoundCars();
    }
    if (typeof botCount === 'number') {
      targetBotCount = Math.max(0, Math.min(8, Math.floor(botCount)));
      syncBotPopulation();
    }
    io.emit('settingsUpdated', { gameMode, targetBotCount });
  });

  socket.on('disconnect', () => {
    delete players[socket.id];
    checkWinCondition();
  });
});

// --- SERVER-TICK (BOT-FAHRER & KOLLISIONEN) ---
setInterval(() => {
  const dt = 0.05;
  const allCars = [...Object.values(players), ...Object.values(bots)];

  Object.values(bots).forEach(bot => {
    if (!bot.alive || roundWinnerText) return;
    const spec = CAR_SPECS[bot.carIdx] || CAR_SPECS[0];

    // Nächstes fahrfähiges Ziel suchen
    let target = null;
    let bestDist = 999;
    for (const c of allCars) {
      if (c.id === bot.id || !c.alive) continue;
      if (gameMode === 'TDM' && c.team === bot.team) continue;
      const dist = Math.hypot(c.x - bot.x, c.z - bot.z);
      if (dist < bestDist) {
        bestDist = dist;
        target = c;
      }
    }

    if (target) {
      const desiredYaw = Math.atan2(-(target.x - bot.x), -(target.z - bot.z));
      let diff = desiredYaw - bot.yaw;
      while (diff > Math.PI) diff -= Math.PI * 2;
      while (diff < -Math.PI) diff += Math.PI * 2;
      bot.yaw += Math.max(-2.4 * dt, Math.min(2.4 * dt, diff));
    } else {
      bot.yaw += bot.steerDir * 1.2 * dt;
    }

    bot.speed = Math.min(spec.speed * 0.78, bot.speed + 18 * dt);
    const nx = bot.x - Math.sin(bot.yaw) * bot.speed * dt;
    const nz = bot.z - Math.cos(bot.yaw) * bot.speed * dt;

    if (!isBlocked(nx, bot.z, 1.35)) bot.x = nx;
    else { bot.speed *= -0.35; bot.yaw += 0.9 * bot.steerDir; }

    if (!isBlocked(bot.x, nz, 1.35)) bot.z = nz;
    else { bot.speed *= -0.35; bot.yaw += 0.9 * bot.steerDir; }
  });

  // Bot-zu-Spieler & Bot-zu-Bot Rammschaden prüfen
  if (!roundWinnerText) {
    Object.values(bots).forEach(bot => {
      if (!bot.alive) return;
      for (const other of allCars) {
        if (other.id === bot.id || !other.alive) continue;
        if (gameMode === 'TDM' && other.team === bot.team) continue;
        const dist = Math.hypot(other.x - bot.x, other.z - bot.z);
        if (dist < 2.65) {
          const relSpeed = Math.max(8, Math.abs(bot.speed) + Math.abs(other.speed || 0) * 0.5);
          if (Math.random() < 0.28) {
            applyCrashDamage(bot, other, relSpeed);
          }
        }
      }
    });
  }

  io.emit('state', { players, bots, gameMode, roundWinnerText });
}, 50);

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
  console.log('Crash-Derby Arena läuft auf Port ' + PORT);
});
