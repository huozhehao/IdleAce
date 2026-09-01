const test = require('node:test');
const assert = require('node:assert/strict');
const {
  mapReviewRatingToQuality,
  normalizeExamQuestion,
  answersMatch,
} = require('../review-utils');

test('mapReviewRatingToQuality maps ratings to expected quality', () => {
  assert.equal(mapReviewRatingToQuality('mastered'), 5);
  assert.equal(mapReviewRatingToQuality('fuzzy'), 3);
  assert.equal(mapReviewRatingToQuality('forgot'), 1);
  assert.equal(mapReviewRatingToQuality('unknown'), 3);
});

test('normalizeExamQuestion normalizes true_false answer', () => {
  const normalized = normalizeExamQuestion({
    questionType: 'true_false',
    question: 'TCP是面向连接协议',
    options: ['正确', '错误'],
    answer: 'A',
  });
  assert.equal(normalized.questionType, 'true_false');
  assert.deepEqual(normalized.options, ['true', 'false']);
  assert.equal(normalized.answer, 'true');
});

test('answersMatch supports single choice and true/false normalization', () => {
  assert.equal(
    answersMatch('B', 'b', 'single_choice', ['x', 'y', 'z', 'w']),
    true
  );
  assert.equal(
    answersMatch('正确', 'true', 'true_false', ['true', 'false']),
    true
  );
  assert.equal(
    answersMatch('A', 'B', 'single_choice', ['x', 'y', 'z', 'w']),
    false
  );
});
