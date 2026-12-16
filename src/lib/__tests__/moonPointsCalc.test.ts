import assert from 'node:assert/strict';
import test from 'node:test';
import {
  DEFAULT_MOON_POINTS_SETTINGS as S,
  balanceFromLots,
  checkRedemption,
  consumeLots,
  earnPointsForSale,
  expireLots,
  expiryDateFor,
  isFreeRefillCart,
  moonCategoryOf,
  moonPointsEnabledForShop,
  normalizeMobile,
  normalizeMoonPointsSettings,
  saleReversalEffect,
  stampsProgress,
  type PointsLot,
} from '../moonPointsCalc';

const refill = (ml: number, qty = 1, pricePerMl = 100) => ({
  category: 'e-liquid', saleType: 'refill', refillAmount: ml,
  quantity: qty, unitPrice: ml * pricePerMl, totalPrice: ml * pricePerMl * qty,
});
const bottle = (price = 3000) => ({
  category: 'e-liquid', saleType: 'full_bottle', quantity: 1,
  unitPrice: price, totalPrice: price,
});
const coil = (price = 800) => ({
  category: 'coil', saleType: 'regular', quantity: 1,
  unitPrice: price, totalPrice: price,
});
const device = (price = 4000) => ({
  category: 'device', saleType: 'regular', quantity: 1,
  unitPrice: price, totalPrice: price,
});

test('approved defaults: 3ml refill Rs300 earns 30, 10 refills = 300', () => {
  assert.equal(S.fullRefillMl * S.refillPricePerMl, 300);
  assert.equal(earnPointsForSale([refill(3)], S, 300), 30);
  assert.equal(earnPointsForSale([refill(1)], S, 100), 10);
  assert.equal(earnPointsForSale([refill(0.5)], S, 50), 5);
  assert.equal(earnPointsForSale([refill(3)], S, 300) * 10, S.freeRefillThresholdPoints);
});

test('category earn: bottle/coil/device 5%, service 10%', () => {
  assert.equal(earnPointsForSale([bottle(3000)], S, 3000), 150);
  assert.equal(earnPointsForSale([coil(800)], S, 800), 40);
  assert.equal(earnPointsForSale([coil(900)], S, 900), 45);
  assert.equal(earnPointsForSale([device(4000)], S, 4000), 200);
  const service = { category: 'service', saleType: 'regular', quantity: 1, unitPrice: 500, totalPrice: 500 };
  assert.equal(earnPointsForSale([service], S, 500), 50);
  // 42.5 points floors once on the sale total.
  assert.equal(earnPointsForSale([coil(850)], S, 850), 42);
});

test('no earn on unpaid credit or the redeemed portion', () => {
  // Full credit: nothing paid.
  assert.equal(earnPointsForSale([refill(3)], S, 0), 0);
  // Half cash, half credit: half the points.
  assert.equal(earnPointsForSale([refill(3)], S, 150), 15);
  // Bottle Rs3000, 1000 points redeemed, Rs2000 paid: earn on 2000/3000.
  assert.equal(earnPointsForSale([bottle(3000)], S, 2000), 100);
  // Free refill: nothing paid, nothing earned.
  assert.equal(earnPointsForSale([refill(3)], S, 0), 0);
});

test('category mapping and per-category enable switches', () => {
  assert.equal(moonCategoryOf(refill(3)), 'refill');
  assert.equal(moonCategoryOf(bottle()), 'bottle');
  assert.equal(moonCategoryOf({ category: 'coils', saleType: 'regular' }), 'coil');
  assert.equal(moonCategoryOf({ category: 'devices', saleType: 'regular' }), 'device');
  assert.equal(moonCategoryOf({ category: 'accessory', saleType: 'regular' }), 'other');
  const noCoil = { ...S, coilEnabled: false };
  assert.equal(earnPointsForSale([coil(800)], noCoil, 800), 0);
  assert.equal(earnPointsForSale([refill(3)], { ...S, refillEnabled: false }, 300), 0);
});

test('redemption: min 100, max 50% of bill, balance cap', () => {
  const lines = [bottle(3000)];
  assert.equal(checkRedemption({ points: 99, balancePoints: 500, grossTotal: 3000, lines, settings: S }).ok, false);
  const atCap = checkRedemption({ points: 1500, balancePoints: 2000, grossTotal: 3000, lines, settings: S });
  assert.equal(atCap.ok, true);
  assert.equal(atCap.valueRs, 1500);
  const overCap = checkRedemption({ points: 1501, balancePoints: 2000, grossTotal: 3000, lines, settings: S });
  assert.equal(overCap.ok, false);
  assert.equal(overCap.maxPoints, 1500);
  assert.equal(checkRedemption({ points: 500, balancePoints: 300, grossTotal: 3000, lines, settings: S }).ok, false);
  // Small bill: 50% of Rs300 refill = 150 points max.
  const small = checkRedemption({ points: 200, balancePoints: 500, grossTotal: 300, lines: [refill(3)], settings: S });
  assert.equal(small.ok, false);
  assert.equal(small.maxPoints, 150);
});

test('free refill: exactly one full refill, 300 points, 100% covered', () => {
  assert.equal(isFreeRefillCart([refill(3)], S), true);
  assert.equal(isFreeRefillCart([refill(2)], S), false);
  assert.equal(isFreeRefillCart([refill(3), coil()], S), false);
  assert.equal(isFreeRefillCart([refill(3, 2)], S), false);
  const ok = checkRedemption({
    points: 300, balancePoints: 320, grossTotal: 300,
    lines: [refill(3)], settings: S, freeRefill: true,
  });
  assert.deepEqual([ok.ok, ok.points, ok.valueRs], [true, 300, 300]);
  const short = checkRedemption({
    points: 300, balancePoints: 299, grossTotal: 300,
    lines: [refill(3)], settings: S, freeRefill: true,
  });
  assert.equal(short.ok, false);
});

test('stamps progress caps at threshold and 10/10', () => {
  assert.deepEqual(stampsProgress(150, S),
    { points: 150, threshold: 300, stamps: 5, totalStamps: 10, label: '5/10' });
  assert.equal(stampsProgress(450, S).label, '10/10');
  assert.equal(stampsProgress(450, S).points, 300);
  assert.equal(stampsProgress(0, S).label, '0/10');
});

const lot = (id: string, points: number, expiresAt: string | null,
  value = 1, shopId: string | null = 'shop-a', earnedAt = '2026-12-01T00:00:00Z'): PointsLot => ({
  id, shopId, pointsRemaining: points, pointValueRs: value, earnedAt, expiresAt,
});
const NOW = new Date('2026-12-17T00:00:00Z');

test('FIFO consumption spends earliest-expiring lots first', () => {
  const lots = [
    lot('late', 100, '2027-06-01T00:00:00Z'),
    lot('early', 80, '2027-01-01T00:00:00Z'),
    lot('mid', 50, '2027-03-01T00:00:00Z'),
  ];
  const { allocations, lots: next, shortfall } = consumeLots(lots, 120, NOW);
  assert.deepEqual(allocations, [
    { lotId: 'early', points: 80 },
    { lotId: 'mid', points: 40 },
  ]);
  assert.equal(shortfall, 0);
  assert.equal(next.find((l) => l.id === 'mid')!.pointsRemaining, 10);
  assert.equal(next.find((l) => l.id === 'late')!.pointsRemaining, 100);
  // Original lots are not mutated.
  assert.equal(lots[1].pointsRemaining, 80);
});

test('sharedCustomers off: only same-shop lots can be spent', () => {
  const lots = [
    lot('a', 100, '2027-06-01T00:00:00Z', 1, 'shop-a'),
    lot('b', 100, '2027-01-01T00:00:00Z', 1, 'shop-b'),
  ];
  const { allocations, shortfall } = consumeLots(lots, 150, NOW, 'shop-a');
  assert.deepEqual(allocations, [{ lotId: 'a', points: 100 }]);
  assert.equal(shortfall, 50);
});

test('expiry: due lots leave the balance, 6 months from earning', () => {
  assert.equal(
    expiryDateFor(new Date('2026-12-17T00:00:00Z'), S).toISOString(),
    '2027-06-17T00:00:00.000Z',
  );
  const lots = [
    lot('due', 60, '2026-12-16T00:00:00Z'),
    lot('live', 40, '2027-06-01T00:00:00Z'),
    lot('debt', -20, null),
  ];
  assert.deepEqual(balanceFromLots(lots, NOW), { points: 20, valueRs: 20 });
  const expired = expireLots(lots, NOW);
  assert.equal(expired.expiredPoints, 60);
  assert.deepEqual(expired.expiredLotIds, ['due']);
  assert.equal(expired.lots.find((l) => l.id === 'due')!.pointsRemaining, 0);
  assert.equal(expired.lots.find((l) => l.id === 'debt')!.pointsRemaining, -20);
});

test('grandfathering: old lots keep their value after a settings change', () => {
  const lots = [
    lot('old', 100, '2027-06-01T00:00:00Z', 1),
    lot('new', 100, '2027-07-01T00:00:00Z', 2),
  ];
  // Point value doubled for new earning; balance value mixes snapshots.
  assert.deepEqual(balanceFromLots(lots, NOW), { points: 200, valueRs: 300 });
  const changed = normalizeMoonPointsSettings({ pointValueRs: 2, pointsPerMl: 5 });
  assert.equal(changed.pointValueRs, 2);
  assert.equal(earnPointsForSale([refill(3)], changed, 300), 15);
  // Unchanged fields keep approved defaults.
  assert.equal(changed.freeRefillThresholdPoints, 300);
  assert.equal(changed.expiryMonths, 6);
});

test('return reversal claws back earn and restores redemption', () => {
  assert.deepEqual(saleReversalEffect({ earnPoints: 30, redeemPoints: 0 }),
    { clawbackPoints: 30, restorePoints: 0, netPoints: -30 });
  assert.deepEqual(saleReversalEffect({ earnPoints: 100, redeemPoints: 500 }),
    { clawbackPoints: 100, restorePoints: 500, netPoints: 400 });
  assert.deepEqual(saleReversalEffect({ earnPoints: 0, redeemPoints: 300 }),
    { clawbackPoints: 0, restorePoints: 300, netPoints: 300 });
});

test('mobile normalisation and shop enable list', () => {
  assert.equal(normalizeMobile('0300-1234567'), '923001234567');
  assert.equal(normalizeMobile('+92 300 1234567'), '923001234567');
  assert.equal(normalizeMobile('3001234567'), '923001234567');
  assert.equal(normalizeMobile('00923001234567'), '923001234567');
  assert.equal(normalizeMobile('12345'), null);
  assert.equal(normalizeMobile(''), null);
  assert.equal(moonPointsEnabledForShop(S, 'any-shop'), true);
  const oneShop = { ...S, enabledShopIds: ['shop-a'] };
  assert.equal(moonPointsEnabledForShop(oneShop, 'shop-a'), true);
  assert.equal(moonPointsEnabledForShop(oneShop, 'shop-b'), false);
  assert.equal(moonPointsEnabledForShop({ ...S, enabled: false }, 'shop-a'), false);
});
