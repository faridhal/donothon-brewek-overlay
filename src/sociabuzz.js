const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { DATA_DIR } = require('./util');

// Sociabuzz tidak punya dokumentasi webhook publik. Bentuk payload di bawah berasal dari
// integrasi pihak ketiga dan hasil "Test Notifikasi":
//   { id, amount, currency, amount_settled, currency_settled, supporter, email_supporter,
//     message, media_type, media_url, item, level, vote, content, created_at }
// Token dikirim di header `sb-webhook-token`. Karena belum resmi, parser dibuat toleran dan
// semua payload mentah dicatat ke data/raw-webhooks.log untuk dicek.

const RAW_LOG = path.join(DATA_DIR, 'raw-webhooks.log');
const RAW_LOG_MAX_BYTES = 5 * 1024 * 1024;
const TOKEN_HEADERS = ['sb-webhook-token', 'x-sociabuzz-webhook-token', 'x-sociabuzz-token', 'x-webhook-token'];
const TOKEN_BODY_FIELDS = ['sb_webhook_token', 'webhook_token', 'token'];
const TEST_MESSAGE = 'ini hanya test notifikasi';

const sha = (s) => crypto.createHash('sha256').update(String(s)).digest();
const same = (a, b) => crypto.timingSafeEqual(sha(a), sha(b));

/**
 * Cari token di header/body. Return { ok, via } — `via` = nama header/field tempat token cocok,
 * dicatat di log supaya ketahuan Sociabuzz memakai yang mana.
 */
function verifyToken(req, expected) {
  if (!expected) return { ok: false, via: null };
  const h = req.headers || {};
  for (const name of TOKEN_HEADERS) {
    if (h[name] && same(String(h[name]).trim(), expected)) return { ok: true, via: `header:${name}` };
  }
  const auth = String(h.authorization || '');
  if (auth && same(auth.replace(/^Bearer\s+/i, '').trim(), expected)) return { ok: true, via: 'header:authorization' };
  const body = req.body && typeof req.body === 'object' ? req.body : {};
  for (const name of TOKEN_BODY_FIELDS) {
    if (body[name] && same(String(body[name]).trim(), expected)) return { ok: true, via: `body:${name}` };
  }
  // Cadangan: nama header belum pasti, jadi cek semua header lain.
  for (const [name, value] of Object.entries(h)) {
    if (typeof value === 'string' && value.length <= 300 && same(value.trim(), expected)) {
      return { ok: true, via: `header:${name}` };
    }
  }
  return { ok: false, via: null };
}

function first(obj, keys) {
  for (const k of keys) {
    if (obj[k] !== undefined && obj[k] !== null && obj[k] !== '') return obj[k];
  }
  return undefined;
}

function toNumber(v) {
  if (typeof v === 'number') return v;
  if (typeof v !== 'string') return NaN;
  // "25.000" / "Rp25.000" / "25000.00"
  const cleaned = v.replace(/[^\d.,-]/g, '');
  if (/^\d{1,3}(\.\d{3})+$/.test(cleaned)) return Number(cleaned.replace(/\./g, ''));
  return Number(cleaned.replace(/,/g, ''));
}

// Email dipakai sebagai identitas donatur untuk akumulasi pack. Kosong kalau tidak valid.
function normalizeEmail(v) {
  const e = String(v || '').trim().toLowerCase().slice(0, 120);
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e) ? e : '';
}

/**
 * Ubah body webhook jadi donasi yang seragam.
 * amountIDR = nilai rupiah yang dipakai untuk menghitung waktu (0 kalau tidak diketahui).
 */
function parsePayload(body) {
  const p = body && typeof body === 'object' ? body : {};
  const name = String(first(p, ['supporter', 'supporter_name', 'name', 'donator_name']) || 'Anonim').trim().slice(0, 60) || 'Anonim';
  const message = String(first(p, ['message', 'supporter_message', 'note']) || '').trim().slice(0, 300);
  const amount = toNumber(first(p, ['amount', 'total', 'nominal', 'amount_raw']));
  const currency = String(first(p, ['currency', 'currency_code']) || 'IDR').trim().toUpperCase();
  const settled = toNumber(first(p, ['amount_settled']));
  const currencySettled = String(first(p, ['currency_settled']) || '').trim().toUpperCase();

  let amountIDR = 0;
  if (currencySettled === 'IDR' && Number.isFinite(settled)) amountIDR = settled;
  else if (currency === 'IDR' && Number.isFinite(amount)) amountIDR = amount;
  amountIDR = Math.max(0, Math.round(amountIDR));

  const email = normalizeEmail(first(p, ['email_supporter', 'supporter_email', 'email']));
  const isTest = message.toLowerCase().includes(TEST_MESSAGE) || email === 'jessica@example.com';

  // `id` dari Sociabuzz tidak bisa diandalkan (sama di setiap test), jadi pakai sidik jari isi donasi.
  const fingerprint = crypto
    .createHash('sha1')
    .update([p.id, p.created_at, name, amount, currency, message].map((v) => String(v ?? '')).join('|'))
    .digest('hex');

  return {
    name,
    message,
    amount: Number.isFinite(amount) ? amount : 0,
    currency,
    amountIDR,
    email,
    convertible: amountIDR > 0 || currency === 'IDR',
    isTest,
    fingerprint,
    createdAt: p.created_at || null,
  };
}

function redactHeaders(headers, tokenVia) {
  const out = {};
  for (const [k, v] of Object.entries(headers || {})) {
    if (k === 'cookie') continue;
    const isTokenHeader = TOKEN_HEADERS.includes(k) || k === 'authorization' || (tokenVia && tokenVia === `header:${k}`);
    out[k] = isTokenHeader ? '[disembunyikan]' : v;
  }
  return out;
}

function redactBody(body) {
  if (!body || typeof body !== 'object') return body;
  const copy = { ...body };
  for (const f of TOKEN_BODY_FIELDS) if (copy[f]) copy[f] = '[disembunyikan]';
  return copy;
}

function logRaw(req, extra) {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    try {
      if (fs.statSync(RAW_LOG).size > RAW_LOG_MAX_BYTES) fs.renameSync(RAW_LOG, `${RAW_LOG}.old`);
    } catch {
      // belum ada file log
    }
    const line = {
      at: new Date().toISOString(),
      ip: req.ip,
      headers: redactHeaders(req.headers, extra && extra.tokenVia),
      body: redactBody(req.body),
      ...extra,
    };
    fs.appendFileSync(RAW_LOG, `${JSON.stringify(line)}\n`);
  } catch (err) {
    console.warn('[webhook] gagal menulis log:', err.message);
  }
}

function readRawLog(limit = 20) {
  try {
    const lines = fs.readFileSync(RAW_LOG, 'utf8').trim().split('\n').filter(Boolean);
    return lines.slice(-limit).reverse().map((l) => {
      try {
        return JSON.parse(l);
      } catch {
        return { raw: l };
      }
    });
  } catch {
    return [];
  }
}

module.exports = { verifyToken, parsePayload, logRaw, readRawLog, toNumber, normalizeEmail };
