import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fmtShare } from '../src/composables/useFormat.ts';

test('状态码占比区分少量失败、全成功和零请求', () => {
  assert.equal(fmtShare(1, 10000), '0.01%');
  assert.equal(fmtShare(1, 100000), '<0.01%');
  assert.equal(fmtShare(99999, 100000), '>99.99%');
  assert.equal(fmtShare(9999, 10000), '99.99%');
  assert.equal(fmtShare(3, 3), '100%');
  assert.equal(fmtShare(0, 3), '0%');
  assert.equal(fmtShare(0, 0), '—');
});

test('占比最多两位小数，缺失或矛盾的数量不产生百分比', () => {
  assert.equal(fmtShare(4, 5), '80%');
  assert.equal(fmtShare(1, 3), '33.33%');
  for (const input of [[-1, 3], [4, 3], [NaN, 3], [1, undefined]]) {
    assert.equal(fmtShare(...input), '—');
  }
});
