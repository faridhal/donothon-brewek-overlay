const fs = require('fs');
const http = require('http');
const path = require('path');
const crypto = require('crypto');

const ENV_TEMPLATE = `# Pengaturan Donothon Brewek. Simpan file ini lalu restart app.

# Password dashboard. Wajib kalau dashboard mau dibuka lewat tunnel / dari HP.
ADMIN_PASSWORD=

# Cloudflare Tunnel otomatis (pilih salah satu, atau kosongkan kalau cloudflared sudah jalan sebagai service):
# Named tunnel (URL tetap), token dari Cloudflare Zero Trust > Networks > Tunnels:
TUNNEL_TOKEN=
# Quick tunnel (URL trycloudflare.com berganti setiap start), isi: quick
TUNNEL=

# PORT=3000
`;

// Muat .env sederhana (KEY=VALUE) sebelum modul lain membaca process.env.
// Saat jalan dari exe dan .env belum ada, buat template-nya supaya mudah diisi.
(function loadEnv() {
  const base = process.pkg ? path.dirname(process.execPath) : __dirname;
  const file = path.join(base, '.env');
  if (process.pkg && !fs.existsSync(file)) {
    try {
      fs.writeFileSync(file, ENV_TEMPLATE);
    } catch {
      // folder read-only
    }
  }
  try {
    for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
      const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/i);
      if (m && m[2] && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^(['"])(.*)\1$/, '$2');
    }
  } catch {
    // tidak ada .env
  }
})();

const express = require('express');
const { WebSocketServer } = require('ws');

const config = require('./src/config');
const state = require('./src/state');
const brewek = require('./src/brewek');
const sociabuzz = require('./src/sociabuzz');
const adminAuth = require('./src/admin-auth');
const tunnel = require('./src/tunnel');
const { DATA_DIR } = require('./src/util');

const PORT = Number(process.env.PORT) || 3000;
// Cukup 127.0.0.1: Cloudflare Tunnel (cloudflared) jalan di PC yang sama.
const HOST = process.env.HOST || '127.0.0.1';
const UPLOAD_DIR = path.join(DATA_DIR, 'uploads');

const app = express();
// cloudflared meneruskan request dari localhost dan mengisi X-Forwarded-For.
app.set('trust proxy', 'loopback');

// Request lewat tunnel/jaringan (bukan langsung dari PC ini).
function isRemote(req) {
  if (req.headers['cf-connecting-ip'] || req.headers['x-forwarded-for']) return true;
  const addr = req.socket.remoteAddress || '';
  return !['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(addr);
}

// --- Webhook Sociabuzz (sebelum login & dengan parser body sendiri) ------------

app.post(
  '/webhook/sociabuzz',
  express.json({ limit: '1mb', type: () => true, strict: false }),
  (err, req, res, next) => {
    // Body bukan JSON: coba sebagai form-urlencoded supaya tetap tercatat.
    if (err) req.body = Object.fromEntries(new URLSearchParams(String(err.body || '')));
    next();
  },
  (req, res) => {
    const cfg = config.get();
    const token = cfg.webhookToken ? sociabuzz.verifyToken(req, cfg.webhookToken) : { ok: false, via: null };
    const tokenOk = token.ok || (!cfg.requireToken && !cfg.webhookToken);

    if (!tokenOk) {
      const reason = cfg.webhookToken ? 'token salah / tidak ada' : 'token webhook belum diisi di dashboard';
      sociabuzz.logRaw(req, { result: 'rejected', reason });
      state.setLastWebhook({ ok: false, reason });
      state.changed();
      console.warn(`[webhook] ditolak: ${reason}`);
      return res.status(401).json({ ok: false, error: 'invalid token' });
    }

    const donation = sociabuzz.parsePayload(req.body);
    const fresh = donation.isTest || state.markProcessed(donation.fingerprint);
    if (!fresh) {
      sociabuzz.logRaw(req, { result: 'duplicate', tokenVia: token.via, fingerprint: donation.fingerprint });
      return res.json({ ok: true, duplicate: true });
    }

    const entry = brewek.processDonation(donation);
    const note = donation.convertible ? '' : ` (mata uang ${donation.currency} tanpa nilai IDR, tidak menambah waktu)`;
    sociabuzz.logRaw(req, { result: 'accepted', tokenVia: token.via, parsed: donation, entryId: entry.id });
    state.setLastWebhook({ ok: true, name: donation.name, amountIDR: donation.amountIDR, test: donation.isTest, tokenVia: token.via });
    state.changed();
    console.log(`[webhook] ${donation.name} Rp${donation.amountIDR}${donation.isTest ? ' (TEST)' : ''} +${entry.baseSec}s, ${entry.cards.length} pack${note}`);
    res.json({ ok: true });
  },
);

// --- App & login ----------------------------------------------------------------

app.use(express.json({ limit: '8mb' }));
// Tanpa ADMIN_PASSWORD, dashboard & API ubah-ubah hanya bisa dibuka dari PC ini (bukan lewat tunnel).
app.use((req, res, next) => {
  if (adminAuth.ENABLED || !adminAuth.needsLogin(req) || !isRemote(req)) return next();
  const msg = 'Akses dari luar PC ini butuh ADMIN_PASSWORD. Isi di file .env lalu restart.';
  if (req.path.startsWith('/api/')) return res.status(403).json({ ok: false, error: msg });
  res.status(403).send(msg);
});
app.use(adminAuth.protect);
app.post('/login', adminAuth.login);
app.post('/logout', adminAuth.logout);
app.get('/api/session', (req, res) => res.json(adminAuth.status(req)));
app.get('/', (req, res) => res.redirect('/control.html'));
app.use('/uploads', express.static(UPLOAD_DIR, { maxAge: '1h' }));
app.use(express.static(path.join(__dirname, 'public')));

const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: '/ws' });
wss.on('error', () => {});

function send(ws, type, data) {
  if (ws.readyState === ws.OPEN) ws.send(JSON.stringify({ type, data }));
}

function broadcast(type, data) {
  for (const ws of wss.clients) send(ws, type, data);
}

wss.on('connection', (ws) => {
  send(ws, 'state', state.getPublic());
  send(ws, 'config', config.getPublic());
  send(ws, 'tunnel', tunnel.getStatus());
  const playing = brewek.current();
  if (playing) send(ws, 'brewek', { ...playing, serverNow: Date.now() });
});

state.events.on('change', (s) => broadcast('state', s));
state.events.on('alert', (a) => broadcast('alert', a));
state.events.on('brewek-start', (e) => broadcast('brewek', { ...e, serverNow: Date.now() }));
state.events.on('brewek-end', (e) => broadcast('brewek-end', e));
tunnel.events.on('status', (t) => broadcast('tunnel', t));

setInterval(() => state.tick(), 1000);
brewek.init();

// --- REST API -------------------------------------------------------------------

function route(handler) {
  return async (req, res) => {
    try {
      const extra = await handler(req.body || {}, req);
      res.json({ ok: true, state: state.getPublic(), ...(extra || {}) });
    } catch (err) {
      res.status(400).json({ ok: false, error: err.message });
    }
  };
}

function num(value, name) {
  const n = Number(value);
  if (!Number.isFinite(n)) throw new Error(`${name} harus angka`);
  return n;
}

app.get('/api/state', (req, res) => res.json(state.getPublic()));

app.post('/api/timer/start', route(() => state.start()));
app.post('/api/timer/pause', route(() => state.pause()));
app.post('/api/timer/reset', route(() => state.resetTimer()));
app.post('/api/timer/set', route((b) => state.setSeconds(num(b.seconds, 'seconds'))));
app.post('/api/timer/add', route((b) => state.addSeconds(num(b.seconds, 'seconds'))));
app.post('/api/reset-all', route(() => {
  brewek.abortAll();
  state.resetAll();
}));

// Simulasi lewat parser yang sama dengan webhook asli.
app.post('/api/simulate', route((b) => {
  const payload = {
    id: `sim-${Date.now()}`,
    supporter: String(b.name || 'Penonton Tes'),
    amount: num(b.amount, 'amount'),
    currency: String(b.currency || 'IDR'),
    message: String(b.message || ''),
    email_supporter: String(b.email || ''),
    created_at: new Date().toISOString(),
  };
  if (b.amountSettled !== undefined && b.amountSettled !== '') {
    payload.amount_settled = num(b.amountSettled, 'amountSettled');
    payload.currency_settled = 'IDR';
  }
  const donation = sociabuzz.parsePayload(payload);
  const entry = brewek.processDonation(donation, { simulated: true });
  return { entry };
}));

// Buka booster pack manual (cadangan kalau event hilang: PC mati, listrik padam, webhook gagal).
app.post('/api/brewek/manual', route((b) => brewek.manualPacks({
  name: b.name,
  packs: num(b.packs, 'packs'),
  rarity: String(b.rarity || ''),
  countBonus: b.countBonus !== false,
  message: b.message,
})));
app.post('/api/brewek/skip', route(() => brewek.skip()));
app.post('/api/brewek/clear', route(() => brewek.clearQueue()));

// Cek distribusi rarity: roll N kali dengan config saat ini.
app.get('/api/debug/roll', (req, res) => {
  const n = Math.min(100000, Math.max(1, Number(req.query.n) || 10000));
  const { rarities } = config.get().brewek;
  const counts = Object.fromEntries(rarities.map((r) => [r.key, 0]));
  for (let i = 0; i < n; i++) {
    const r = brewek.rollRarity(rarities);
    if (r) counts[r.key] += 1;
  }
  const total = rarities.reduce((s, r) => s + r.percent, 0) || 1;
  res.json({
    n,
    results: rarities.map((r) => ({
      key: r.key,
      expectedPercent: Math.round((r.percent / total) * 10000) / 100,
      actualPercent: Math.round((counts[r.key] / n) * 10000) / 100,
    })),
  });
});

// Donatur per email (butuh login: berisi email).
app.get('/api/donors', (req, res) => {
  const c = config.get().brewek;
  res.json({ donors: state.listDonors(), minAmount: c.minAmount, accumulate: c.accumulateByEmail, enabled: c.enabled });
});
app.post('/api/donors/reset-carry', route((b) => state.resetDonorCarry(String(b.email || ''))));
app.post('/api/donors/delete', route((b) => state.deleteDonor(String(b.email || ''))));

app.get('/api/raw-log', (req, res) => res.json(sociabuzz.readRawLog(Number(req.query.limit) || 20)));

app.get('/api/config', (req, res) => {
  const c = config.get();
  res.json({ ...c, webhookToken: '', hasWebhookToken: Boolean(c.webhookToken) });
});
app.post('/api/config', (req, res) => {
  try {
    const input = { ...(req.body || {}) };
    // Token: kosong = tidak diubah, kecuali clearWebhookToken.
    if (!input.webhookToken) delete input.webhookToken;
    if (input.clearWebhookToken) input.webhookToken = '';
    delete input.clearWebhookToken;
    config.save(input);
    broadcast('config', config.getPublic());
    state.changed();
    const c = config.get();
    res.json({ ok: true, config: { ...c, webhookToken: '', hasWebhookToken: Boolean(c.webhookToken) } });
  } catch (err) {
    res.status(400).json({ ok: false, error: err.message });
  }
});

// Upload gambar pack/kartu atau audio opening: { dataUrl: "data:image/png;base64,..." }
const UPLOAD_TYPES = {
  'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif',
  'audio/mpeg': 'mp3', 'audio/mp3': 'mp3', 'audio/wav': 'wav', 'audio/x-wav': 'wav', 'audio/wave': 'wav', 'audio/ogg': 'ogg',
};
app.post('/api/upload', route((b) => {
  const m = String(b.dataUrl || '').match(/^data:((?:image|audio)\/[a-z0-9.+-]+);base64,([A-Za-z0-9+/=]+)$/);
  if (!m || !UPLOAD_TYPES[m[1]]) throw new Error('Format harus gambar PNG/JPG/WEBP/GIF atau audio MP3/WAV/OGG (M4A/AAC: konversi dulu ke MP3)');
  const buf = Buffer.from(m[2], 'base64');
  if (buf.length > 5 * 1024 * 1024) throw new Error('File maksimal 5 MB');
  fs.mkdirSync(UPLOAD_DIR, { recursive: true });
  const file = `${Date.now().toString(36)}-${crypto.randomBytes(4).toString('hex')}.${UPLOAD_TYPES[m[1]]}`;
  fs.writeFileSync(path.join(UPLOAD_DIR, file), buf);
  return { url: `/uploads/${file}` };
}));

// --- Start ------------------------------------------------------------------------

const IS_EXE = Boolean(process.pkg);
const CONTROL_URL = `http://localhost:${PORT}/control.html`;

function openControlPanel() {
  // Exe dan start.bat (OPEN_BROWSER=1) membuka dashboard otomatis setelah server siap.
  if ((!IS_EXE && process.env.OPEN_BROWSER !== '1') || process.env.NO_OPEN === '1') return;
  require('child_process').spawn('cmd', ['/c', 'start', '', CONTROL_URL], { detached: true, stdio: 'ignore' }).unref();
}

function exitAfterKeypress(code) {
  if (!IS_EXE) process.exit(code);
  console.log('\nTekan Enter untuk menutup jendela ini.');
  process.stdin.resume();
  process.stdin.once('data', () => process.exit(code));
}

server.on('error', (err) => {
  if (err.code === 'EADDRINUSE') {
    console.log(`Port ${PORT} sudah dipakai, kemungkinan Donothon sudah berjalan.`);
    if (IS_EXE || process.env.OPEN_BROWSER === '1') {
      openControlPanel();
      setTimeout(() => process.exit(0), 1500);
      return;
    }
  } else {
    console.error('Server gagal berjalan:', err.message);
  }
  exitAfterKeypress(1);
});

server.listen(PORT, HOST, () => {
  const base = `http://localhost:${PORT}`;
  console.log('Donothon Brewek berjalan:');
  console.log(`  Dashboard      : ${base}/control.html`);
  console.log(`  Overlay timer  : ${base}/overlay-timer.html`);
  console.log(`  Overlay brewek : ${base}/overlay-brewek.html`);
  console.log(`  Webhook        : ${base}/webhook/sociabuzz  (pakai URL tunnel di Sociabuzz)`);
  if (!adminAuth.ENABLED) console.log('  ! ADMIN_PASSWORD belum diisi: dashboard hanya bisa dibuka dari PC ini.');
  if (!config.get().webhookToken) console.log('  ! Token webhook belum diisi: webhook akan menolak semua request.');
  tunnel.start(PORT);
  if (IS_EXE || process.env.OPEN_BROWSER === '1') {
    console.log('\nJangan tutup jendela ini selama live. Tutup jendela untuk mematikan app (dan tunnel).');
  }
  openControlPanel();
});
