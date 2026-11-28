const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

// Pakai folder sementara supaya tes tidak menyentuh config/data asli.
process.env.APP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'donothon-test-'));

const { parsePayload, verifyToken, toNumber } = require('../src/sociabuzz');
const brewek = require('../src/brewek');
const config = require('../src/config');

test('parsePayload: donasi IDR', () => {
  const d = parsePayload({ id: 'x', supporter: 'Budi', amount: 25000, currency: 'IDR', message: 'semangat' });
  assert.equal(d.name, 'Budi');
  assert.equal(d.amountIDR, 25000);
  assert.equal(d.isTest, false);
});

test('parsePayload: non-IDR pakai amount_settled', () => {
  const d = parsePayload({ supporter: 'Ali', amount: 25, currency: 'MYR', amount_settled: 87000, currency_settled: 'IDR' });
  assert.equal(d.amountIDR, 87000);
  const e = parsePayload({ supporter: 'Ali', amount: 25, currency: 'MYR' });
  assert.equal(e.amountIDR, 0);
  assert.equal(e.convertible, false);
});

test('parsePayload: test notifikasi dikenali', () => {
  const d = parsePayload({ supporter: 'Jessica', email_supporter: 'jessica@example.com', amount: 10000, message: 'Ini hanya test notifikasi' });
  assert.equal(d.isTest, true);
});

test('toNumber: format rupiah string', () => {
  assert.equal(toNumber('25.000'), 25000);
  assert.equal(toNumber('Rp1.250.000'), 1250000);
  assert.equal(toNumber('25000.00'), 25000);
});

test('verifyToken: header sb-webhook-token', () => {
  assert.deepEqual(verifyToken({ headers: { 'sb-webhook-token': 'abc' }, body: {} }, 'abc'), { ok: true, via: 'header:sb-webhook-token' });
  assert.equal(verifyToken({ headers: { 'sb-webhook-token': 'zzz' }, body: {} }, 'abc').ok, false);
  assert.equal(verifyToken({ headers: {}, body: { token: 'abc' } }, 'abc').ok, true);
  assert.equal(verifyToken({ headers: { 'sb-webhook-token': 'abc' }, body: {} }, '').ok, false);
});

test('waktu dasar & jumlah pack', () => {
  const t = { unitAmount: 1000, unitSeconds: 60, minDonation: 1000 };
  assert.equal(brewek.baseSeconds(25000, t), 1500);
  assert.equal(brewek.baseSeconds(500, t), 0);
  const b = { enabled: true, minAmount: 20000, maxPacksPerDonation: 5 };
  assert.equal(brewek.packCount(19999, b), 0);
  assert.equal(brewek.packCount(60000, b), 3);
  assert.equal(brewek.packCount(1000000, b), 5);
  assert.equal(brewek.packCount(60000, { ...b, enabled: false }), 0);
});

test('rollRarity mengikuti persentase', () => {
  const rarities = config.normalize({}).brewek.rarities;
  const counts = {};
  const n = 50000;
  for (let i = 0; i < n; i++) {
    const r = brewek.rollRarity(rarities);
    counts[r.key] = (counts[r.key] || 0) + 1;
  }
  for (const r of rarities) assert.ok(Math.abs((counts[r.key] / n) * 100 - r.percent) < 1.5, r.key);
  assert.equal(brewek.rollRarity([{ key: 'a', percent: 0 }]), null);
});

test('timeline reveal', () => {
  const d = { intro: 1000, tear: 500, reveal: 2000, summary: 1000 };
  assert.equal(brewek.revealOffset(0, d), 1500);
  assert.equal(brewek.revealOffset(2, d), 8500);
  assert.equal(brewek.totalDuration(3, d), 11500);
});

test('parseQuickUrl: ambil URL trycloudflare dari log cloudflared', () => {
  const { parseQuickUrl } = require('../src/tunnel');
  const log = '2026-11-28T10:00:00Z INF |  https://lucky-cat-abc-123.trycloudflare.com                               |';
  assert.equal(parseQuickUrl(log), 'https://lucky-cat-abc-123.trycloudflare.com');
  assert.equal(parseQuickUrl('INF Starting tunnel'), '');
});

test('timeline dengan build-up', () => {
  const d = { intro: 1000, buildup: 2000, tear: 500, reveal: 2000, summary: 1000 };
  assert.equal(brewek.packStep(d), 5500);
  assert.equal(brewek.revealOffset(0, d), 3500);
  assert.equal(brewek.revealOffset(1, d), 9000);
  assert.equal(brewek.totalDuration(2, d), 12000);
});

test('rarity puncak = peluang terkecil', () => {
  const rarities = config.normalize({}).brewek.rarities;
  const top = rarities.filter((r) => brewek.isTopRarity(r, rarities)).map((r) => r.key);
  assert.deepEqual(top, ['legendary']);
  const same = [{ key: 'a', percent: 50 }, { key: 'b', percent: 50 }];
  assert.equal(brewek.isTopRarity(same[0], same), false);
});

test('rollCards: rarity dipaksa (buka pack manual)', () => {
  const rarities = config.normalize({}).brewek.rarities;
  const cards = brewek.rollCards(3, rarities, 'legendary');
  assert.equal(cards.length, 3);
  assert.ok(cards.every((c) => c.key === 'legendary' && c.fx === 3 && !c.applied));
  assert.equal(brewek.rollCards(2, rarities).length, 2);
  assert.throws(() => brewek.rollCards(1, rarities, 'nope'));
});

test('parsePayload: email donatur dinormalisasi', () => {
  assert.equal(parsePayload({ supporter: 'A', amount: 1000, email_supporter: '  Budi@Mail.COM ' }).email, 'budi@mail.com');
  assert.equal(parsePayload({ supporter: 'A', amount: 1000, email_supporter: 'bukan-email' }).email, '');
  assert.equal(parsePayload({ supporter: 'A', amount: 1000 }).email, '');
});

test('packsWithCarry: donasi kecil dengan email sama dijumlahkan', () => {
  const b = { enabled: true, minAmount: 50000, maxPacksPerDonation: 5 };
  let carry = 0;
  const packs = [];
  for (let i = 0; i < 5; i++) {
    const r = brewek.packsWithCarry(10000, carry, b);
    packs.push(r.packs);
    carry = r.carryAfter;
  }
  assert.deepEqual(packs, [0, 0, 0, 0, 1]);
  assert.equal(carry, 0);
  assert.deepEqual(brewek.packsWithCarry(30000, 40000, b), { packs: 1, carryAfter: 20000 });
  // Kelebihan di atas batas pack hangus, sisa di bawah minimal tetap dibawa.
  assert.deepEqual(brewek.packsWithCarry(1000000, 10000, b), { packs: 5, carryAfter: 10000 });
  assert.deepEqual(brewek.packsWithCarry(30000, 40000, { ...b, enabled: false }), { packs: 0, carryAfter: 40000 });
});

test('processDonation: akumulasi per email & tidak untuk email lain', () => {
  const state = require('../src/state');
  config.save({ brewek: { ...config.get().brewek, minAmount: 50000, accumulateByEmail: true } });
  const don = (email, amount) => brewek.processDonation({ name: 'X', amount, currency: 'IDR', amountIDR: amount, email, isTest: false });
  for (let i = 0; i < 4; i++) assert.equal(don('a@x.com', 10000).cards.length, 0);
  assert.equal(don('b@x.com', 10000).cards.length, 0);
  assert.equal(don('a@x.com', 10000).cards.length, 1);
  assert.equal(state.getDonor('a@x.com').count, 5);
  assert.equal(state.getDonor('a@x.com').total, 50000);
  assert.equal(state.getDonor('a@x.com').carry, 0);
  assert.equal(state.getDonor('b@x.com').carry, 10000);
  assert.equal(don('', 10000).cards.length, 0); // tanpa email tidak diakumulasi
  assert.ok(!('email' in state.getPublic().history[0]));
  brewek.abortAll();
  state.resetAll();
  assert.equal(state.listDonors().length, 0);
});

test('timeline dengan opening: sekali per event, bukan per pack', () => {
  const d = { opening: 3000, intro: 1000, buildup: 2000, tear: 500, reveal: 2000, summary: 1000 };
  assert.equal(brewek.revealOffset(0, d), 3000 + 3500);
  assert.equal(brewek.revealOffset(2, d), 3000 + 2 * 5500 + 3500);
  assert.equal(brewek.totalDuration(3, d), 3000 + 3 * 5500 + 1000);
  assert.equal(brewek.totalDuration(3, { ...d, opening: 0 }), 3 * 5500 + 1000);
});

test('config opening: default & validasi', () => {
  const c = config.normalize({}).brewek;
  assert.equal(c.durations.opening, 3500);
  assert.equal(c.opening.text, 'WILL I GET LUCKY?|OR WILL I GET WRECKED?');
  const bad = config.normalize({ brewek: { opening: { sound: 'xx', soundFile: 'http://evil/x.mp3' }, durations: { opening: 99999 } } }).brewek;
  assert.equal(bad.opening.sound, 'sing');
  assert.equal(bad.opening.soundFile, '');
  assert.equal(bad.durations.opening, 8000);
  assert.equal(config.normalize({ brewek: { opening: { soundFile: '/uploads/ab-12.mp3' } } }).brewek.opening.soundFile, '/uploads/ab-12.mp3');
});
