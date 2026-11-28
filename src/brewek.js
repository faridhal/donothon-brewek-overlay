const crypto = require('crypto');
const config = require('./config');
const state = require('./state');

// Jeda antar event Brewek supaya overlay sempat menghilang dulu.
const GAP_MS = 900;

// --- Perhitungan --------------------------------------------------------------

function baseSeconds(amountIDR, timerCfg) {
  if (amountIDR < timerCfg.minDonation) return 0;
  return Math.floor(amountIDR / timerCfg.unitAmount) * timerCfg.unitSeconds;
}

function packCount(amountIDR, brewekCfg) {
  if (!brewekCfg.enabled || amountIDR < brewekCfg.minAmount) return 0;
  return Math.min(Math.floor(amountIDR / brewekCfg.minAmount), brewekCfg.maxPacksPerDonation);
}

/**
 * Pack dari nominal + sisa donasi sebelumnya dengan email yang sama, supaya donasi kecil yang
 * dikumpulkan tetap bisa membuka pack (mis. minimal 50rb: 5× donasi 10rb = 1 pack).
 * Sisa di bawah minimal dibawa ke donasi berikutnya; kelebihan di atas batas pack per donasi hangus
 * (sama seperti donasi tunggal).
 */
function packsWithCarry(amountIDR, carry, brewekCfg) {
  if (!brewekCfg.enabled) return { packs: 0, carryAfter: carry };
  const pool = amountIDR + Math.max(0, carry || 0);
  return { packs: packCount(pool, brewekCfg), carryAfter: pool % brewekCfg.minAmount };
}

// Persen dipakai sebagai bobot relatif: kalau totalnya bukan 100 tetap jalan (dinormalisasi).
function rollRarity(rarities, rand = Math.random) {
  const pool = rarities.filter((r) => r.percent > 0);
  const total = pool.reduce((sum, r) => sum + r.percent, 0);
  if (!total) return null;
  let x = rand() * total;
  for (const r of pool) {
    x -= r.percent;
    if (x < 0) return r;
  }
  return pool[pool.length - 1];
}

// Tingkat efek animasi: makin kecil peluangnya, makin heboh.
function fxLevel(percent) {
  if (percent <= 5) return 2;
  if (percent <= 15) return 1;
  return 0;
}

// Satu pack = masuk → build-up (pack bergetar makin kencang) → sobek → kartu tampil.
function packStep(d) {
  return d.intro + (d.buildup || 0) + d.tear + d.reveal;
}

// Rarity "puncak" = peluang terkecil (selama masih ada rarity lain yang lebih besar). Dapat efek & suara paling megah.
function isTopRarity(r, rarities) {
  const active = rarities.filter((x) => x.percent > 0);
  const min = Math.min(...active.map((x) => x.percent));
  return r.percent === min && active.some((x) => x.percent > min);
}

// Opening ("Will I get lucky?...") diputar sekali di awal event, sebelum pack pertama.
// Waktu (ms sejak event mulai) kartu ke-i terbuka. Overlay memakai rumus yang sama.
function revealOffset(i, d) {
  return (d.opening || 0) + i * packStep(d) + d.intro + (d.buildup || 0) + d.tear;
}

function totalDuration(n, d) {
  return (d.opening || 0) + n * packStep(d) + d.summary;
}

function makeCard(r, rarities) {
  return { key: r.key, name: r.name, color: r.color, bonusSec: r.bonusSec, image: r.image, fx: isTopRarity(r, rarities) ? 3 : fxLevel(r.percent), applied: false };
}

// Roll n kartu. forcedKey = paksa semua kartu ke rarity tertentu (dipakai buka pack manual).
function rollCards(n, rarities, forcedKey = '') {
  const forced = forcedKey ? rarities.find((r) => r.key === forcedKey) : null;
  if (forcedKey && !forced) throw new Error('Rarity tidak ditemukan');
  const cards = [];
  for (let i = 0; i < n; i++) {
    const r = forced || rollRarity(rarities);
    if (!r) break;
    cards.push(makeCard(r, rarities));
  }
  return cards;
}

// --- Donasi ------------------------------------------------------------------

/**
 * Terapkan satu donasi (dari webhook atau simulasi).
 * Waktu dasar langsung masuk; bonus kartu masuk saat kartunya terbuka di antrean Brewek.
 */
function processDonation(d, { simulated = false } = {}) {
  const cfg = config.get();
  const counted = !d.isTest || cfg.countTestNotifications;
  const amountIDR = d.amountIDR || 0;
  const base = baseSeconds(amountIDR, cfg.timer);
  // Akumulasi per email hanya untuk donasi yang dihitung (bukan Test Notifikasi).
  const email = counted ? d.email || '' : '';
  const accumulate = Boolean(email && cfg.brewek.accumulateByEmail);
  const donor = state.getDonor(email);
  const carryBefore = accumulate && donor ? donor.carry : 0;
  const { packs, carryAfter } = accumulate
    ? packsWithCarry(amountIDR, carryBefore, cfg.brewek)
    : { packs: packCount(amountIDR, cfg.brewek), carryAfter: 0 };

  const cards = rollCards(packs, cfg.brewek.rarities);

  const id = `don-${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}`;
  const entry = {
    id,
    at: Date.now(),
    name: d.name,
    message: d.message,
    amount: d.amount,
    currency: d.currency,
    amountIDR,
    baseSec: counted ? base : 0,
    bonusSec: 0,
    cards: cards.map(({ key, name, color, bonusSec }) => ({ key, name, color, bonusSec })),
    test: Boolean(d.isTest),
    counted,
    simulated,
    email,
    accumulated: accumulate,
    carryBefore,
    carryAfter,
  };

  if (counted) {
    state.addSeconds(base, { silent: true });
    const t = state.raw.totals;
    t.donations += 1;
    t.amount += amountIDR;
    t.packs += cards.length;
    t.addedSec += base;
    state.recordDonor(email, { name: d.name, amountIDR, packs: cards.length, carryBefore, carryAfter, simulated, entryId: id });
  }
  state.addHistory(entry);

  if (cards.length) {
    state.raw.brewekQueue.push({
      id,
      name: d.name,
      message: d.message,
      amountIDR,
      cards,
      dryRun: !counted,
      startedAt: null,
    });
  }
  state.changed();
  state.events.emit('alert', {
    kind: 'donation',
    id,
    author: d.name,
    seconds: counted ? base : 0,
    amountIDR,
    currency: d.currency,
    amount: d.amount,
    packs: cards.length,
    test: entry.test,
  });
  pump();
  return entry;
}

/**
 * Buka booster pack manual dari dashboard, mis. untuk mengganti event yang hilang karena PC mati
 * atau webhook gagal masuk. Tidak menambah waktu dasar / statistik donasi, hanya pack + bonus kartu.
 */
function manualPacks({ name, packs, rarity = '', countBonus = true, message = '' }) {
  const cfg = config.get();
  const n = Math.min(20, Math.max(1, Math.floor(Number(packs) || 0)));
  const cards = rollCards(n, cfg.brewek.rarities, rarity);
  if (!cards.length) throw new Error('Tidak ada rarity dengan peluang > 0');
  const who = String(name || '').trim().slice(0, 60) || 'Brewek manual';
  const id = `man-${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}`;
  state.addHistory({
    id,
    at: Date.now(),
    name: who,
    message: String(message || '').slice(0, 300),
    amount: 0,
    currency: 'IDR',
    amountIDR: 0,
    baseSec: 0,
    bonusSec: 0,
    cards: cards.map(({ key, name: n2, color, bonusSec }) => ({ key, name: n2, color, bonusSec })),
    test: false,
    counted: Boolean(countBonus),
    manual: true,
  });
  if (countBonus) state.raw.totals.packs += cards.length;
  state.raw.brewekQueue.push({ id, name: who, message: '', amountIDR: 0, cards, dryRun: !countBonus, startedAt: null });
  state.changed();
  pump();
  return { id, packs: cards.length };
}

// --- Antrean Brewek -------------------------------------------------------------
// Server yang menentukan hasil & waktu. Overlay hanya memutar animasi sesuai startedAt,
// jadi bonus tetap masuk walaupun overlay Brewek sedang tidak dibuka di OBS.

let playing = null;
let timers = [];

function playPayload(ev) {
  const cfg = config.get().brewek;
  return {
    id: ev.id,
    name: ev.name,
    message: ev.message,
    amountIDR: ev.amountIDR,
    cards: ev.cards.map(({ applied, ...c }) => c),
    durations: ev.durations,
    startedAt: ev.startedAt,
    dryRun: ev.dryRun,
    packImage: cfg.packImage,
    packLabel: cfg.packLabel,
    opening: cfg.opening,
  };
}

function current() {
  return playing ? playPayload(playing) : null;
}

function revealCard(ev, i) {
  const card = ev.cards[i];
  if (!card || card.applied) return;
  card.applied = true;
  if (!ev.dryRun) {
    state.addSeconds(card.bonusSec, { silent: true });
    state.raw.totals.addedSec += card.bonusSec;
    const h = state.findHistory(ev.id);
    if (h) h.bonusSec += card.bonusSec;
  }
  state.changed();
  state.events.emit('alert', {
    kind: 'bonus',
    id: `${ev.id}-${i}`,
    author: ev.name,
    seconds: ev.dryRun ? 0 : card.bonusSec,
    rarity: { name: card.name, color: card.color },
    test: ev.dryRun,
  });
}

function finish(ev, { skipped = false } = {}) {
  timers.forEach(clearTimeout);
  timers = [];
  ev.cards.forEach((_, i) => revealCard(ev, i)); // kartu yang belum terbuka (skip) tetap dihitung
  const q = state.raw.brewekQueue;
  const idx = q.findIndex((e) => e.id === ev.id);
  if (idx >= 0) q.splice(idx, 1);
  playing = null;
  state.changed();
  state.events.emit('brewek-end', { id: ev.id, skipped });
  setTimeout(pump, skipped ? 200 : GAP_MS);
}

function pump() {
  if (playing) return;
  const ev = state.raw.brewekQueue[0];
  if (!ev) return;
  playing = ev;
  // Restart di tengah animasi: putar ulang dari awal, kartu yang sudah terbuka tidak dihitung lagi.
  ev.durations = { ...config.get().brewek.durations };
  ev.startedAt = Date.now();
  state.changed();
  state.events.emit('brewek-start', playPayload(ev));

  ev.cards.forEach((_, i) => {
    timers.push(setTimeout(() => revealCard(ev, i), revealOffset(i, ev.durations)));
  });
  timers.push(setTimeout(() => finish(ev), totalDuration(ev.cards.length, ev.durations)));
}

function skip() {
  if (playing) finish(playing, { skipped: true });
}

function clearQueue() {
  if (playing) {
    timers.forEach(clearTimeout);
    timers = [];
    playing.cards.forEach((_, i) => revealCard(playing, i));
    state.events.emit('brewek-end', { id: playing.id, skipped: true });
    playing = null;
  }
  // Event yang belum diputar: bonusnya tetap dimasukkan supaya tidak ada waktu yang hilang.
  for (const ev of state.raw.brewekQueue) ev.cards.forEach((_, i) => revealCard(ev, i));
  state.raw.brewekQueue = [];
  state.changed();
}

// Dipanggil setelah reset-all supaya timer yang tertunda tidak menambah waktu lagi.
function abortAll() {
  timers.forEach(clearTimeout);
  timers = [];
  if (playing) state.events.emit('brewek-end', { id: playing.id, skipped: true });
  playing = null;
}

function init() {
  for (const ev of state.raw.brewekQueue) ev.startedAt = null;
  setTimeout(pump, 1500);
}

module.exports = {
  baseSeconds,
  packCount,
  packsWithCarry,
  rollRarity,
  fxLevel,
  isTopRarity,
  rollCards,
  manualPacks,
  packStep,
  revealOffset,
  totalDuration,
  processDonation,
  current,
  skip,
  clearQueue,
  abortAll,
  init,
};
