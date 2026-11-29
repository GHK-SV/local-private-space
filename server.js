const express = require('express');
const http = require('http');
const crypto = require('crypto');
const { WebSocketServer } = require('ws');
const nodemailer = require('nodemailer');

const PORT = process.env.PORT || 3000;
const BASE_URL = process.env.BASE_URL || `http://localhost:${PORT}`;
const MAX_PEOPLE = 10;
const REQUEST_TTL = 15 * 60 * 1000; // approval links expire after 15 min
const GRACE = 10 * 1000;            // 10 s grace so a refresh isn't "left + joined"
const RATE_MAX = 5;                 // max access requests per IP...
const RATE_WINDOW = 10 * 60 * 1000; // ...per 10 minutes
const hits = new Map();             // ip -> [timestamps]

const mailer = nodemailer.createTransport({
  host: process.env.SMTP_HOST,
  port: Number(process.env.SMTP_PORT || 465),
  secure: Number(process.env.SMTP_PORT || 465) === 465,
  auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS }
});
mailer.verify()
  .then(() => console.log('Email: connected to SMTP server'))
  .catch(err => console.log('Email: NOT working:', err.message));

const app = express();
const server = http.createServer(app);
const wss = new WebSocketServer({ server });

const pending = new Map();  // token -> { name, ws, ip, time, rid }
const sessions = new Map(); // sid -> { name }   (approved people)
const present = new Map();  // sid -> { name, sockets, timer }   (currently in the room)
const outcomes = new Map(); // rid -> { msg, time }  decisions made while the visitor was disconnected

const newToken = () => crypto.randomBytes(24).toString('hex');
const esc = s => String(s).replace(/[&<>"']/g, c =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const page = body => `<!doctype html><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<body style="font-family:sans-serif;max-width:480px;margin:40px auto;padding:0 16px">${body}</body>`;

function send(ws, obj) { if (ws && ws.readyState === 1) ws.send(JSON.stringify(obj)); }
function broadcast(obj) { wss.clients.forEach(c => send(c, obj)); }
const onlineNames = () => [...present.values()].map(p => p.name);

function deliver(p, msg) {
  if (p.ws) { p.ws.pendingToken = null; send(p.ws, msg); }
  else outcomes.set(p.rid, { msg, time: Date.now() });
}

function rateLimited(ip) {
  const now = Date.now();
  const list = (hits.get(ip) || []).filter(t => now - t < RATE_WINDOW);
  if (list.length >= RATE_MAX) { hits.set(ip, list); return true; }
  list.push(now);
  hits.set(ip, list);
  return false;
}

function emailModerator(name, ip, link) {
  return mailer.sendMail({
    from: process.env.SMTP_USER,
    to: process.env.MODERATOR_EMAIL,
    subject: `Access request from ${name}`,
    text: `${name} wants to join.\nIP: ${ip}\nTime: ${new Date().toLocaleString()}\n\nDecide here (valid 15 minutes):\n${link}`,
    html: `<p><b>${esc(name)}</b> wants to join.</p>
           <p>IP: ${esc(ip)}<br>Time: ${esc(new Date().toLocaleString())}</p>
           <p><a href="${link}">Open to approve or deny</a> (valid 15 minutes)</p>`
  });
}

// ---------- moderator pages ----------
// The link shows a page with buttons. Approving needs a click (POST), so
// email scanners that "preview" links can't approve anyone by accident.
app.get('/decide/:token', (req, res) => {
  const p = pending.get(req.params.token);
  if (!p) return res.send(page('<h2>This link has expired or was already used.</h2>'));
  const t = req.params.token;
  res.send(page(`<h2>Access request</h2>
    <p><b>${esc(p.name)}</b> wants to join.</p>
    <p>IP: ${esc(p.ip)}<br>Time: ${esc(new Date(p.time).toLocaleString())}</p>
    <form method="post" action="/approve/${t}" style="display:inline"><button>Approve</button></form>
    <form method="post" action="/deny/${t}" style="display:inline"><button>Deny</button></form>`));
});

app.post('/approve/:token', (req, res) => {
  const p = pending.get(req.params.token);
  if (!p) return res.send(page('<h2>This link has expired or was already used.</h2>'));
  if (present.size >= MAX_PEOPLE) return res.send(page('<h2>The room is full (10 people).</h2>'));
  pending.delete(req.params.token);
  const sid = newToken();
  sessions.set(sid, { name: p.name });
  // test line
  console.log('APPROVED', p.name, '| visitor connected:', !!p.ws);
  deliver(p, { type: 'approved', sid });
  res.send(page(`<h2>Approved: ${esc(p.name)}</h2>`));
});

app.post('/deny/:token', (req, res) => {
  const p = pending.get(req.params.token);
  if (!p) return res.send(page('<h2>This link has expired or was already used.</h2>'));
  pending.delete(req.params.token);
  deliver(p, { type: 'denied' });
  res.send(page(`<h2>Denied: ${esc(p.name)}</h2>`));
});

app.use(express.static('public'));

// ---------- live connections ----------
wss.on('connection', (ws, req) => {
  ws.ip = req.headers['cf-connecting-ip'] || req.socket.remoteAddress;
  send(ws, { type: 'presence', online: onlineNames() });

  ws.on('message', raw => {
    let m;
    try { m = JSON.parse(raw); } catch { return; }
    if (m.type === 'request') handleRequest(ws, m);
    else if (m.type === 'resume') handleResume(ws, m);
    else if (m.type === 'join') handleJoin(ws, m);
    else if (m.type === 'leave') handleLeave(ws);
  });

  ws.on('close', () => {
    if (ws.pendingToken) { const p = pending.get(ws.pendingToken); if (p) p.ws = null; }
    if (ws.sid) scheduleLeave(ws);
  });
});

function handleRequest(ws, m) {
  const name = String(m.name || '').trim().slice(0, 30);
  if (!name) return send(ws, { type: 'error', message: 'Please enter a name.' });
  const rid = String(m.rid || '').slice(0, 64);
  if (!rid) return send(ws, { type: 'error', message: 'Please reload the page.' });
  if (present.size >= MAX_PEOPLE) return send(ws, { type: 'error', message: 'The room is full (10 people).' });
  if (ws.pendingToken) return;
  if (rateLimited(ws.ip)) return send(ws, { type: 'error', message: 'Too many requests. Please try again later.' });
  const t = newToken();
  const link = `${BASE_URL}/decide/${t}`;
  pending.set(t, { name, ws, ip: ws.ip, time: Date.now(), rid });
  ws.pendingToken = t;
  console.log(`\nAccess request from "${name}" (${ws.ip})\nDecide link: ${link}\n`);
  emailModerator(name, ws.ip, link)
    .then(() => console.log('Email sent to moderator'))
    .catch(err => console.log('Email FAILED:', err.message));
  send(ws, { type: 'waiting' });
}

function handleResume(ws, m) {
  const rid = String(m.rid || '');
  const o = outcomes.get(rid);
  //test line B:
  console.log('RESUME | stored decision found:', !!o);
  if (o) { outcomes.delete(rid); return send(ws, o.msg); }
  for (const [t, p] of pending) {
    if (p.rid === rid) { p.ws = ws; ws.pendingToken = t; return send(ws, { type: 'waiting' }); }
  }
  send(ws, { type: 'none' });
}

function handleJoin(ws, m) {
  //test line C
  console.log('JOIN | session known to server:', sessions.has(m.sid));
  const s = sessions.get(m.sid);
  if (!s) return send(ws, { type: 'invalid' });
  let p = present.get(m.sid);
  if (!p) {
    if (present.size >= MAX_PEOPLE) return send(ws, { type: 'full' });
    p = { name: s.name, sockets: new Set(), timer: null };
    present.set(m.sid, p);
    ws.sid = m.sid;
    p.sockets.add(ws);
    send(ws, { type: 'joined', name: s.name });
    broadcast({ type: 'presence', online: onlineNames(), event: { kind: 'joined', name: s.name } });
  } else {
    clearTimeout(p.timer); // came back within the grace period: no announcement
    p.timer = null;
    ws.sid = m.sid;
    p.sockets.add(ws);
    send(ws, { type: 'joined', name: s.name });
    send(ws, { type: 'presence', online: onlineNames() });
  }
}

function scheduleLeave(ws) {
  const p = present.get(ws.sid);
  if (!p) return;
  p.sockets.delete(ws);
  if (p.sockets.size === 0) p.timer = setTimeout(() => removePresence(ws.sid), GRACE);
}

function removePresence(sid) {
  const p = present.get(sid);
  if (!p) return;
  clearTimeout(p.timer);
  present.delete(sid);
  broadcast({ type: 'presence', online: onlineNames(), event: { kind: 'left', name: p.name } });
}

function handleLeave(ws) {
  if (!ws.sid) return;
  const sid = ws.sid;
  sessions.delete(sid); // pressing Leave means you need approval again
  removePresence(sid);
  send(ws, { type: 'left' });
}

// drop approval requests that nobody answered
setInterval(() => {
  const now = Date.now();
  for (const [t, p] of pending) {
    if (now - p.time > REQUEST_TTL) {
      pending.delete(t);
      if (p.ws) { p.ws.pendingToken = null; send(p.ws, { type: 'expired' }); }
    }
  }
  for (const [rid, o] of outcomes) if (now - o.time > REQUEST_TTL) outcomes.delete(rid);
}, 30000);

// keep-alive so tunnels and proxies don't drop quiet connections
setInterval(() => wss.clients.forEach(c => { if (c.readyState === 1) c.ping(); }), 25000);

server.listen(PORT, () => console.log(`Running at ${BASE_URL}`));
