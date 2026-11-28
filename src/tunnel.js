const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { EventEmitter } = require('events');
const { APP_DIR } = require('./util');

// Menjalankan Cloudflare Tunnel otomatis bersama app (opsional, diatur lewat .env):
//   TUNNEL_TOKEN=eyJ...   → named tunnel dari dashboard Cloudflare (URL tetap)
//   TUNNEL=quick          → quick tunnel trycloudflare.com (URL berganti tiap start)
// Kalau cloudflared sudah dipasang sebagai Windows service, biarkan keduanya kosong.

const events = new EventEmitter();
const status = { mode: 'off', running: false, url: '', error: '' };
let child = null;
let stopping = false;
let restartTimer = null;

function setStatus(patch) {
  Object.assign(status, patch);
  events.emit('status', getStatus());
}

function getStatus() {
  return { ...status };
}

// cloudflared.exe di samping app, di PATH, atau di lokasi install winget.
function findBinary() {
  if (process.env.CLOUDFLARED_PATH) return process.env.CLOUDFLARED_PATH;
  const candidates = [
    path.join(APP_DIR, 'cloudflared.exe'),
    'C:\\Program Files (x86)\\cloudflared\\cloudflared.exe',
    'C:\\Program Files\\cloudflared\\cloudflared.exe',
  ];
  return candidates.find((p) => fs.existsSync(p)) || 'cloudflared';
}

// Cari URL quick tunnel di output cloudflared.
function parseQuickUrl(text) {
  const m = String(text).match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/i);
  return m ? m[0] : '';
}

function launch(port) {
  const token = process.env.TUNNEL_TOKEN;
  const mode = token ? 'named' : 'quick';
  const args = token
    ? ['tunnel', '--no-autoupdate', 'run', '--token', token]
    : ['tunnel', '--no-autoupdate', '--url', `http://localhost:${port}`];

  const bin = findBinary();
  setStatus({ mode, running: false, url: mode === 'quick' ? '' : status.url, error: '' });
  console.log(`[tunnel] menjalankan cloudflared (${mode === 'named' ? 'named tunnel' : 'quick tunnel'})…`);

  try {
    child = spawn(bin, args, { windowsHide: true });
  } catch (err) {
    setStatus({ error: `cloudflared gagal dijalankan: ${err.message}` });
    return;
  }

  const onOutput = (buf) => {
    const text = buf.toString();
    if (mode === 'quick' && !status.url) {
      const url = parseQuickUrl(text);
      if (url) {
        setStatus({ url, running: true });
        console.log(`[tunnel] URL publik: ${url}`);
        console.log(`[tunnel] Webhook Sociabuzz: ${url}/webhook/sociabuzz`);
      }
    }
    if (mode === 'named' && /Registered tunnel connection/i.test(text) && !status.running) {
      setStatus({ running: true });
      console.log('[tunnel] terhubung ke Cloudflare.');
    }
  };
  child.stdout.on('data', onOutput);
  child.stderr.on('data', onOutput);

  child.on('error', (err) => {
    const msg = err.code === 'ENOENT'
      ? 'cloudflared tidak ditemukan. Install: winget install --id Cloudflare.cloudflared, atau taruh cloudflared.exe di samping app.'
      : err.message;
    setStatus({ running: false, error: msg });
    console.warn(`[tunnel] ${msg}`);
    child = null;
  });

  child.on('exit', (code) => {
    const wasMissing = status.error.startsWith('cloudflared tidak ditemukan');
    child = null;
    setStatus({ running: false });
    if (stopping || wasMissing) return;
    setStatus({ error: `cloudflared berhenti (kode ${code}), mencoba lagi dalam 10 detik…` });
    console.warn(`[tunnel] cloudflared berhenti (kode ${code}), mencoba lagi dalam 10 detik.`);
    restartTimer = setTimeout(() => launch(port), 10000);
  });
}

function start(port) {
  if (process.env.TUNNEL_TOKEN || String(process.env.TUNNEL || '').toLowerCase() === 'quick') launch(port);
}

function stop() {
  stopping = true;
  clearTimeout(restartTimer);
  if (child) child.kill();
}

// Pastikan cloudflared ikut mati saat jendela app ditutup.
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGBREAK']) {
  process.on(sig, () => {
    stop();
    process.exit(0);
  });
}
process.on('exit', stop);

module.exports = { start, stop, getStatus, events, parseQuickUrl };
