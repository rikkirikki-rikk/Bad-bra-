// Authoritative game server: HTTP (serves client) + WebSocket (game) on one port.
const http = require('http'), fs = require('fs'), path = require('path');
const { WebSocketServer } = require('ws');
const PORT = process.env.PORT || 3000;

const W = 1600, H = 1000, PR = 22, TICK = 30, MAX_HUMANS = 12;
const walls = [[300,200,40,240],[300,560,40,240],[1260,200,40,240],[1260,560,40,240],
  [700,100,200,40],[700,860,200,40],[740,440,120,120],[480,420,100,40],[1020,540,100,40]];
const bushes = [[120,120,200,140],[1280,740,200,140],[120,740,200,140],[1280,120,200,140],
  [620,300,360,80],[620,620,360,80]];
const B = {
  bolt:    { hp: 3200, speed: 230, dmg: 700,  rate: .45, n: 1, spread: 0,   range: 430, bs: 700 },
  boulder: { hp: 5400, speed: 165, dmg: 380,  rate: .95, n: 5, spread: .55, range: 290, bs: 600 },
  flick:   { hp: 2400, speed: 200, dmg: 1400, rate: 1.1, n: 1, spread: 0,   range: 720, bs: 1100 },
};

const server = http.createServer((req, res) => {
  if (req.url === '/healthz') return res.end('ok');
  fs.readFile(path.join(__dirname, 'public', 'index.html'), (e, d) => {
    if (e) { res.writeHead(500); return res.end('missing client'); }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); res.end(d);
  });
});
const wss = new WebSocketServer({ server });

const players = new Map(); let nextId = 1, bullets = [];
const hitsRect = (x, y, r, [rx, ry, rw, rh]) => {
  const cx = Math.max(rx, Math.min(x, rx + rw)), cy = Math.max(ry, Math.min(y, ry + rh));
  return (x - cx) ** 2 + (y - cy) ** 2 < r * r;
};
const blocked = (x, y, r) => x < r || y < r || x > W - r || y > H - r || walls.some(w => hitsRect(x, y, r, w));

function spawn(p) {
  let x, y; do { x = 60 + Math.random() * (W - 120); y = 60 + Math.random() * (H - 120); } while (blocked(x, y, PR + 6));
  Object.assign(p, { x, y, hp: B[p.b].hp, dead: false, cd: .5 });
}
function addPlayer(name, b, bot) {
  const p = { id: nextId++, n: name, b: B[b] ? b : 'bolt', bot, s: 0, dx: 0, dy: 0, a: 0, fire: false, cd: 0, t: 0, sd: 1 };
  spawn(p); players.set(p.id, p); return p;
}
function balanceBots() {
  const humans = [...players.values()].filter(p => !p.bot).length;
  const bots = [...players.values()].filter(p => p.bot);
  const want = humans ? Math.max(0, 5 - humans) : 0;
  const names = ['Scrapper', 'Gizmo', 'Rustbucket', 'Nova', 'Cogsworth'], kinds = Object.keys(B);
  while (bots.length < want) bots.push(addPlayer(names[bots.length % 5], kinds[bots.length % 3], true));
  while (bots.length > want) players.delete(bots.pop().id);
}
function mv(p, dx, dy) { if (!blocked(p.x + dx, p.y + dy, PR)) { p.x += dx; p.y += dy; } }
function shoot(p) {
  const c = B[p.b];
  for (let i = 0; i < c.n; i++) {
    const a = p.a + (c.n > 1 ? (i / (c.n - 1) - .5) * c.spread : 0);
    bullets.push({ x: p.x + Math.cos(a) * 26, y: p.y + Math.sin(a) * 26, vx: Math.cos(a) * c.bs, vy: Math.sin(a) * c.bs, d: 0, max: c.range, dmg: c.dmg, o: p.id, k: p.b });
  }
}
function ai(p, dt) {
  let t = null, bd = 1e9;
  for (const q of players.values()) if (q !== p && !q.dead) { const d = Math.hypot(q.x - p.x, q.y - p.y); if (d < bd) { bd = d; t = q; } }
  p.t -= dt; if (p.t <= 0) { p.t = .6 + Math.random(); p.sd = Math.random() < .5 ? -1 : 1; }
  if (!t) { p.dx = p.dy = 0; p.fire = false; return; }
  const a = Math.atan2(t.y - p.y, t.x - p.x), c = B[p.b];
  p.a = a + (Math.random() - .5) * .12;
  const f = bd > c.range * .6 ? 1 : -.3;
  p.dx = Math.cos(a) * f + Math.cos(a + 1.57) * p.sd * .7; p.dy = Math.sin(a) * f + Math.sin(a + 1.57) * p.sd * .7;
  p.fire = bd < c.range * .95;
}
function step(dt) {
  const now = Date.now();
  for (const p of players.values()) {
    if (p.dead) { if (now > p.respawn) spawn(p); continue; }
    if (p.bot) ai(p, dt);
    let { dx, dy } = p; const l = Math.hypot(dx, dy); if (l > 1) { dx /= l; dy /= l; }
    const s = B[p.b].speed * dt; mv(p, dx * s, 0); mv(p, 0, dy * s);
    p.cd -= dt; if (p.fire && p.cd <= 0) { shoot(p); p.cd = B[p.b].rate; }
  }
  bullets = bullets.filter(b => {
    const sx = b.vx * dt, sy = b.vy * dt; b.x += sx; b.y += sy; b.d += Math.hypot(sx, sy);
    if (b.d > b.max || blocked(b.x, b.y, 0)) return false;
    for (const p of players.values()) {
      if (p.dead || p.id === b.o) continue;
      if (Math.hypot(p.x - b.x, p.y - b.y) < PR + 4) {
        p.hp -= b.dmg;
        if (p.hp <= 0) { p.dead = true; p.respawn = now + 3000; const o = players.get(b.o); if (o) o.s++; }
        return false;
      }
    }
    return true;
  });
}
function broadcast() {
  const msg = JSON.stringify({ t: 's',
    p: [...players.values()].map(p => ({ id: p.id, x: Math.round(p.x), y: Math.round(p.y), hp: Math.max(0, p.hp), mh: B[p.b].hp, b: p.b, n: p.n, a: +p.a.toFixed(2), s: p.s, d: p.dead })),
    b: bullets.map(b => [Math.round(b.x), Math.round(b.y), b.k]) });
  for (const c of wss.clients) if (c.readyState === 1) c.send(msg);
}

wss.on('connection', ws => {
  let me = null;
  ws.on('message', raw => {
    let m; try { m = JSON.parse(raw); } catch { return; }
    if (m.t === 'join' && !me) {
      if ([...players.values()].filter(p => !p.bot).length >= MAX_HUMANS) return ws.close();
      me = addPlayer(String(m.n || 'Player').slice(0, 12), m.b, false); balanceBots();
      ws.send(JSON.stringify({ t: 'w', id: me.id, W, H, walls, bushes }));
    } else if (m.t === 'in' && me) {
      me.dx = Math.max(-1, Math.min(1, +m.dx || 0)); me.dy = Math.max(-1, Math.min(1, +m.dy || 0));
      me.a = +m.a || 0; me.fire = !!m.f;
    }
  });
  ws.on('close', () => { if (me) { players.delete(me.id); balanceBots(); } });
});

setInterval(() => { if (players.size) { step(1 / TICK); broadcast(); } }, 1000 / TICK);
server.listen(PORT, () => console.log('Scrap Stars Arena on :' + PORT));
