const test = require('node:test');
const assert = require('node:assert/strict');
const {
  REVIEW_POOL_MAX,
  REVIEW_POOL_LOW_WATERMARK,
  GRADUATION_THRESHOLD,
  GRADUATION_MIN_EXPOSURES,
  STAGE_GRADUATION,
  updateStability,
  shouldGraduate,
  getReviewStage,
  computePriority,
  sortActiveCards,
  computeChunkCount,
  shuffleArray,
} = require('../review-queue-utils');

test('pool constants reflect cram-mode defaults', () => {
  assert.equal(REVIEW_POOL_MAX, 300);
  assert.equal(GRADUATION_THRESHOLD, 0.75);
  assert.equal(GRADUATION_MIN_EXPOSURES, 3);
  assert.ok(REVIEW_POOL_LOW_WATERMARK >= 10);
});

test('updateStability: mastered ramps faster (0.40 × (1-s))', () => {
  // 3 次 mastered 应足以毕业
  let s = 0;
  s = updateStability(s, 'mastered'); // 0.40
  s = updateStability(s, 'mastered'); // 0.64
  s = updateStability(s, 'mastered'); // 0.784
  assert.ok(s > 0.75, `expected s > 0.75 after 3 mastered, got ${s}`);
  assert.equal(shouldGraduate({ stability: s, repetitions: 3 }, 'normal'), true);
});

test('updateStability: fuzzy gives small boost (0.15 × (1-s))', () => {
  // 0.5 → 0.5 + 0.15*0.5 = 0.575
  assert.equal(updateStability(0.5, 'fuzzy'), 0.575);
  // 0.0 → 0.0 + 0.15*1.0 = 0.15
  assert.equal(updateStability(0.0, 'fuzzy'), 0.15);
});

test('updateStability: forgot halves with 0.1 floor', () => {
  assert.ok(Math.abs(updateStability(0.8, 'forgot') - 0.32) < 1e-9);
  assert.equal(updateStability(0.2, 'forgot'), 0.1); // floor
});

test('getReviewStage maps days correctly', () => {
  assert.equal(getReviewStage(10), 'normal');
  assert.equal(getReviewStage(7), 'coverage');
  assert.equal(getReviewStage(5), 'coverage');
  assert.equal(getReviewStage(3), 'sprint');
  assert.equal(getReviewStage(1), 'sprint');
  assert.equal(getReviewStage(0), 'examDay');
  assert.equal(getReviewStage(-2), 'examDay');
});

test('shouldGraduate: stage lowers the bar near exam', () => {
  const card = { stability: 0.70, repetitions: 2 };
  assert.equal(shouldGraduate(card, 'normal'), false);
  assert.equal(shouldGraduate(card, 'coverage'), false);
  assert.equal(shouldGraduate(card, 'sprint'), true);
  assert.equal(shouldGraduate(card, 'examDay'), true);
});

test('STAGE_GRADUATION thresholds are monotonically loosening', () => {
  assert.ok(STAGE_GRADUATION.normal.threshold >= STAGE_GRADUATION.coverage.threshold);
  assert.ok(STAGE_GRADUATION.coverage.threshold >= STAGE_GRADUATION.sprint.threshold);
  assert.ok(STAGE_GRADUATION.sprint.threshold >= STAGE_GRADUATION.examDay.threshold);
});

test('computePriority: lower stability ⇒ higher priority', () => {
  const low = { stability: 0.1, lapse_count: 0 };
  const high = { stability: 0.9, lapse_count: 0 };
  // 多采几次抵消 jitter
  let lowSum = 0, highSum = 0;
  for (let i = 0; i < 30; i++) {
    lowSum += computePriority(low, 0);
    highSum += computePriority(high, 0);
  }
  assert.ok(lowSum > highSum, `expected low-stability avg > high; got low=${lowSum} high=${highSum}`);
});

test('computePriority: cooldown penalty actually reduces priority for recent card', () => {
  const recent = { stability: 0.3, lapse_count: 0, _last_review_count: 9 };
  const stale  = { stability: 0.3, lapse_count: 0, _last_review_count: 0 };
  let recentSum = 0, staleSum = 0;
  for (let i = 0; i < 30; i++) {
    recentSum += computePriority(recent, 10); // gap = 1, in cooldown
    staleSum  += computePriority(stale, 10);  // gap = 10, no penalty
  }
  assert.ok(staleSum > recentSum, `expected stale > recent; got stale=${staleSum} recent=${recentSum}`);
});

test('sortActiveCards returns cards ordered by priority descending', () => {
  const cards = [
    { id: 1, stability: 0.9, lapse_count: 0 },
    { id: 2, stability: 0.1, lapse_count: 0 },
    { id: 3, stability: 0.5, lapse_count: 5 },
  ];
  const sorted = sortActiveCards(cards, 0);
  // id=2 应优先（最不熟），id=1 应最末（最熟）
  assert.equal(sorted[0].id, 2);
  assert.equal(sorted[sorted.length - 1].id, 1);
});

test('computeChunkCount stays in [8, 30]', () => {
  assert.equal(computeChunkCount(1), 8);
  assert.equal(computeChunkCount(5), 8);
  assert.equal(computeChunkCount(20), 30);
  assert.equal(computeChunkCount(100), 30);
});

test('shuffleArray preserves elements and length', () => {
  const arr = [1, 2, 3, 4, 5];
  const s = shuffleArray(arr);
  assert.equal(s.length, arr.length);
  assert.deepEqual(s.slice().sort(), arr.slice().sort());
});
