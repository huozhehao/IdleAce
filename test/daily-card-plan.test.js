const test = require('node:test');
const assert = require('node:assert/strict');
const { getLocalYmd } = require('../daily-card-plan');

test('getLocalYmd returns YYYY-MM-DD', () => {
  assert.match(getLocalYmd(), /^\d{4}-\d{2}-\d{2}$/);
});
