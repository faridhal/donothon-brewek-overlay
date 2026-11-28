const path = require('path');
const { APP_DIR, writeJsonAtomic, readJson } = require('./util');

const CONFIG_PATH = path.join(APP_DIR, 'config.json');

const DEFAULT_RARITIES = [
  { key: 'common', name: 'Common', color: '#9aa4b2', percent: 60, bonusSec: 60, image: '' },
  { key: 'rare', name: 'Rare', color: '#3fa9ff', percent: 25, bonusSec: 300, image: '' },
  { key: 'epic', name: 'Epic', color: '#b05cff', percent: 12, bonusSec: 900, image: '' },
  { key: 'legendary', name: 'Legendary', color: '#ffc83d', percent: 3, bonusSec: 1800, image: '' },
];

const DEFAULTS = {
  title: 'DONOTHON',
  // URL publik (Cloudflare Tunnel), hanya untuk ditampilkan di dashboard sebagai URL webhook.
  publicUrl: '',
  webhookToken: '',
  requireToken: true,
  countTestNotifications: false,
  timer: {
    unitAmount: 1000, // setiap Rp1.000 ...
    unitSeconds: 60, // ... = +60 detik
    minDonation: 1000, // donate di bawah ini tidak menambah waktu
    maxDurationSec: 0, // 0 = tanpa batas
  },
  brewek: {
    enabled: true,
    minAmount: 20000, // setiap kelipatan ini = 1 pack
    maxPacksPerDonation: 5,
    accumulateByEmail: true, // donasi kecil dengan email sama dijumlahkan sampai cukup 1 pack
    rarities: DEFAULT_RARITIES,
    packImage: '',
    packLabel: 'BREWEK',
    durations: { opening: 3500, intro: 1800, buildup: 3200, tear: 1300, reveal: 3400, summary: 3500 },
    // Opening sekali per event (bukan per pack). text: "|" memisahkan baris 1 & 2.
    opening: {
      text: 'WILL I GET LUCKY?|OR WILL I GET WRECKED?',
      subtitle: '{name} · {packs} PACK',
      sound: 'sing', // sing | fanfare | arcade | none
      soundFile: '', // /uploads/xxx.mp3, menggantikan preset
    },
  },
};

const clone = (v) => JSON.parse(JSON.stringify(v));

function int(value, fallback, min = 0, max = Number.MAX_SAFE_INTEGER) {
  const n = Math.floor(Number(value));
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function str(value, fallback = '', maxLen = 300) {
  return typeof value === 'string' ? value.trim().slice(0, maxLen) : fallback;
}

function color(value, fallback) {
  return /^#[0-9a-f]{3,8}$/i.test(String(value || '')) ? value : fallback;
}

const OPENING_SOUNDS = ['sing', 'fanfare', 'arcade', 'none'];

// Gambar/audio hanya boleh dari folder upload sendiri (atau kosong).
function imageUrl(value) {
  const v = str(value, '', 500);
  return /^\/uploads\/[\w.-]+(\?v=\d+)?$/.test(v) ? v : '';
}

function slug(value, index) {
  const s = String(value || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  return s || `rarity-${index + 1}`;
}

function normalizeRarities(list) {
  if (!Array.isArray(list) || !list.length) return clone(DEFAULT_RARITIES);
  const seen = new Set();
  return list.slice(0, 12).map((r, i) => {
    const name = str(r && r.name, `Rarity ${i + 1}`, 40) || `Rarity ${i + 1}`;
    let key = slug((r && r.key) || name, i);
    while (seen.has(key)) key = `${key}-${i}`;
    seen.add(key);
    const percent = Number(r && r.percent);
    return {
      key,
      name,
      color: color(r && r.color, '#9aa4b2'),
      percent: Number.isFinite(percent) && percent > 0 ? Math.round(percent * 100) / 100 : 0,
      bonusSec: int(r && r.bonusSec, 0, -86400, 86400 * 7),
      image: imageUrl(r && r.image),
    };
  });
}

function normalize(raw) {
  const c = raw && typeof raw === 'object' ? raw : {};
  const t = c.timer || {};
  const b = c.brewek || {};
  const d = b.durations || {};
  const o = b.opening || {};
  const dop = DEFAULTS.brewek.opening;
  const dt = DEFAULTS.timer;
  const db = DEFAULTS.brewek;
  return {
    title: str(c.title, DEFAULTS.title, 60),
    publicUrl: str(c.publicUrl, '', 300).replace(/\/+$/, ''),
    webhookToken: str(c.webhookToken, '', 300),
    requireToken: c.requireToken !== false,
    countTestNotifications: c.countTestNotifications === true,
    timer: {
      unitAmount: int(t.unitAmount, dt.unitAmount, 1),
      unitSeconds: int(t.unitSeconds, dt.unitSeconds, 0, 86400),
      minDonation: int(t.minDonation, dt.minDonation, 0),
      maxDurationSec: int(t.maxDurationSec, dt.maxDurationSec, 0),
    },
    brewek: {
      enabled: b.enabled !== false,
      minAmount: int(b.minAmount, db.minAmount, 1),
      maxPacksPerDonation: int(b.maxPacksPerDonation, db.maxPacksPerDonation, 1, 50),
      accumulateByEmail: b.accumulateByEmail !== false,
      rarities: normalizeRarities(b.rarities),
      packImage: imageUrl(b.packImage),
      packLabel: str(b.packLabel, db.packLabel, 24),
      opening: {
        text: str(o.text, dop.text, 80),
        subtitle: str(o.subtitle, dop.subtitle, 80),
        sound: OPENING_SOUNDS.includes(o.sound) ? o.sound : dop.sound,
        soundFile: imageUrl(o.soundFile),
      },
      durations: {
        opening: int(d.opening, db.durations.opening, 0, 8000),
        intro: int(d.intro, db.durations.intro, 300, 10000),
        buildup: int(d.buildup, db.durations.buildup, 0, 15000),
        tear: int(d.tear, db.durations.tear, 300, 10000),
        reveal: int(d.reveal, db.durations.reveal, 800, 15000),
        summary: int(d.summary, db.durations.summary, 0, 15000),
      },
    },
  };
}

let current = normalize(readJson(CONFIG_PATH, DEFAULTS));
writeJsonAtomic(CONFIG_PATH, current);

function get() {
  return current;
}

// Versi tanpa rahasia, untuk overlay (WebSocket & GET publik).
function getPublic() {
  const { webhookToken, ...rest } = current;
  return { ...rest, hasWebhookToken: Boolean(webhookToken) };
}

function save(input) {
  // Token kosong dari dashboard = tidak diubah (dashboard tidak pernah menerima token asli lewat WS).
  const merged = { ...current, ...input };
  if (input && input.webhookToken === undefined) merged.webhookToken = current.webhookToken;
  current = normalize(merged);
  writeJsonAtomic(CONFIG_PATH, current);
  return current;
}

module.exports = { get, getPublic, save, normalize, DEFAULTS };
