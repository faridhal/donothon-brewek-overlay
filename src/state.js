const path = require('path');
const { EventEmitter } = require('events');
const config = require('./config');
const { DATA_DIR, writeJsonAtomic, readJson } = require('./util');

const STATE_PATH = path.join(DATA_DIR, 'state.json');
const MAX_HISTORY = 100;
const MAX_PROCESSED_IDS = 2000;
const MAX_DONOR_DONATIONS = 50;

const events = new EventEmitter();

// Timer berjalan disimpan sebagai `endAt` (timestamp), timer pause sebagai `remainingMs`.
// Dengan begitu waktu tetap akurat walau server atau OBS restart.
const state = {
  running: false,
  endAt: 0,
  remainingMs: 0,
  totals: { donations: 0, amount: 0, packs: 0, addedSec: 0 },
  history: [],
  processedIds: [],
  // Antrean event Brewek (lihat brewek.js). Item pertama yang punya startedAt sedang diputar.
  brewekQueue: [],
  // Donatur per email: total donasi & sisa nominal (carry) yang belum jadi pack.
  donors: {},
  lastWebhook: null,
  ...readJson(STATE_PATH, {}),
};
if (!state.donors || typeof state.donors !== 'object') state.donors = {};

function persist() {
  writeJsonAtomic(STATE_PATH, state);
}

function changed() {
  persist();
  events.emit('change', getPublic());
}

function currentRemainingMs(now = Date.now()) {
  return state.running ? Math.max(0, state.endAt - now) : Math.max(0, state.remainingMs);
}

function capMs(ms) {
  const max = config.get().timer.maxDurationSec * 1000;
  return max > 0 ? Math.min(ms, max) : ms;
}

function setRemaining(ms) {
  const value = capMs(Math.max(0, ms));
  if (state.running) state.endAt = Date.now() + value;
  else state.remainingMs = value;
}

function getPublic() {
  return {
    running: state.running,
    endAt: state.endAt,
    remainingMs: currentRemainingMs(),
    totals: state.totals,
    // Email tidak ikut dikirim: state ini publik (overlay & WebSocket tanpa login).
    history: state.history.slice(0, 30).map(({ email, ...h }) => h),
    donorCount: Object.keys(state.donors).length,
    queue: state.brewekQueue.map((e) => ({
      id: e.id,
      name: e.name,
      packs: e.cards.length,
      playing: Boolean(e.startedAt),
    })),
    lastWebhook: state.lastWebhook,
    serverNow: Date.now(),
  };
}

// --- Kontrol timer ---------------------------------------------------------

function start() {
  if (state.running || state.remainingMs <= 0) return;
  state.running = true;
  state.endAt = Date.now() + state.remainingMs;
  changed();
}

function pause() {
  if (!state.running) return;
  state.remainingMs = currentRemainingMs();
  state.running = false;
  changed();
}

function setSeconds(seconds) {
  setRemaining(seconds * 1000);
  changed();
}

function addSeconds(seconds, { silent = false } = {}) {
  setRemaining(currentRemainingMs() + seconds * 1000);
  if (!silent) changed();
}

function resetTimer() {
  state.running = false;
  state.remainingMs = 0;
  state.endAt = 0;
  changed();
}

function tick() {
  if (state.running && Date.now() >= state.endAt) {
    state.running = false;
    state.remainingMs = 0;
    changed();
    events.emit('ended');
  }
}

// --- Donasi -----------------------------------------------------------------

function markProcessed(id) {
  if (state.processedIds.includes(id)) return false;
  state.processedIds.push(id);
  if (state.processedIds.length > MAX_PROCESSED_IDS) {
    state.processedIds.splice(0, state.processedIds.length - MAX_PROCESSED_IDS);
  }
  return true;
}

function addHistory(entry) {
  state.history.unshift(entry);
  state.history.length = Math.min(state.history.length, MAX_HISTORY);
}

function findHistory(id) {
  return state.history.find((h) => h.id === id);
}

// --- Donatur (akumulasi per email) -------------------------------------------

function getDonor(email) {
  return email ? state.donors[email] || null : null;
}

// Catat donasi ke donatur. carryAfter = sisa nominal yang dibawa ke donasi berikutnya.
function recordDonor(email, { name, amountIDR, packs, carryBefore, carryAfter, simulated, entryId }) {
  if (!email) return null;
  const now = Date.now();
  const d = state.donors[email] || (state.donors[email] = {
    email, name, count: 0, total: 0, packs: 0, carry: 0, firstAt: now, lastAt: now, donations: [],
  });
  d.name = name || d.name;
  d.count += 1;
  d.total += amountIDR;
  d.packs += packs;
  d.carry = carryAfter;
  d.lastAt = now;
  d.donations.unshift({ id: entryId, at: now, amountIDR, packs, carryBefore, carryAfter, simulated: Boolean(simulated) });
  d.donations.length = Math.min(d.donations.length, MAX_DONOR_DONATIONS);
  return d;
}

function listDonors() {
  return Object.values(state.donors).sort((a, b) => b.lastAt - a.lastAt);
}

function resetDonorCarry(email) {
  const d = state.donors[email];
  if (!d) throw new Error('Donatur tidak ditemukan');
  d.carry = 0;
  changed();
}

function deleteDonor(email) {
  if (!state.donors[email]) throw new Error('Donatur tidak ditemukan');
  delete state.donors[email];
  changed();
}

function setLastWebhook(info) {
  state.lastWebhook = { at: Date.now(), ...info };
}

// Mulai donothon baru: timer, total, riwayat, antrean, dan data donatur dikosongkan.
// processedIds dipertahankan supaya webhook lama yang dikirim ulang tidak terhitung lagi.
function resetAll() {
  state.running = false;
  state.endAt = 0;
  state.remainingMs = 0;
  state.totals = { donations: 0, amount: 0, packs: 0, addedSec: 0 };
  state.history = [];
  state.brewekQueue = [];
  state.donors = {};
  changed();
}

module.exports = {
  events,
  raw: state,
  getPublic,
  changed,
  start,
  pause,
  setSeconds,
  addSeconds,
  resetTimer,
  tick,
  markProcessed,
  addHistory,
  findHistory,
  setLastWebhook,
  resetAll,
  getDonor,
  recordDonor,
  listDonors,
  resetDonorCarry,
  deleteDonor,
};
