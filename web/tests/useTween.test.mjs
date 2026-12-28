import { test } from 'node:test';
import assert from 'node:assert/strict';
import { effectScope, nextTick, ref } from 'vue';
import { useTweenNumber } from '../src/composables/useTween.ts';

test('首次有效读数直接显示，后续变化才补间，数据中断时取消旧帧', async (t) => {
  const frames = new Map();
  let id = 0;
  globalThis.window = { matchMedia: () => ({ matches: false }) };
  globalThis.document = { hidden: false };
  globalThis.requestAnimationFrame = (fn) => { frames.set(++id, fn); return id; };
  globalThis.cancelAnimationFrame = (key) => frames.delete(key);
  const scope = effectScope();
  t.after(() => {
    scope.stop();
    for (const k of ['window', 'document', 'requestAnimationFrame', 'cancelAnimationFrame']) delete globalThis[k];
  });

  const sample = ref(null);
  const shown = scope.run(() => useTweenNumber(sample, 900));
  assert.equal(shown.value, null);
  sample.value = 95;
  await nextTick();
  assert.equal(shown.value, 95);
  assert.equal(frames.size, 0);

  sample.value = 98;
  await nextTick();
  assert.equal(frames.size, 1);
  sample.value = null;
  await nextTick();
  assert.equal(shown.value, null);
  assert.equal(frames.size, 0);
  sample.value = 17;
  await nextTick();
  assert.equal(shown.value, 17);
  assert.equal(frames.size, 0);
});
