import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const source = readFileSync(new URL('../src/views/Services.vue', import.meta.url), 'utf8');

test('服务检查必须先报告请求状态，有有效载荷才展示检查结果和空表结论', () => {
  for (const [key, data, column] of [
    ['patch', 'patches', 'patch'],
    ['port', 'portData', 'port'],
    ['login', 'loginData', 'finding'],
    ['storage', 'storageData', 'storageFinding'],
    ['mem', 'memData', 'memFinding'],
    ['pend', 'pendData', 'pendFinding'],
    ['ld', 'ldData', 'ldFinding'],
  ]) {
    const start = source.indexOf(`v-if="!${data} && ${key}Busy"`);
    const failure = source.indexOf(`v-else-if="${key}Error"`);
    const verdict = source.indexOf(`v-else-if="${key}Alert"`);
    assert.ok(start !== -1 && start < failure && failure < verdict, key);
    assert.ok(source.slice(failure, verdict).includes(`v-if="${data}">当前显示上次读取的结果`), key);
    const guard = key === 'port' ? 'allPorts.length' : data;
    assert.ok(source.includes(`v-if="${guard}" :columns="${column}Columns"`), key);
  }
  assert.ok(!source.includes('没有异常：'));
});

test('服务刷新重读自启状态，失败的缓存不会在重新进入时冒充成功', () => {
  assert.ok(source.includes('refreshUnitFiles().then('));
  assert.ok(source.includes('err && result.hasData.value'));
  assert.ok(source.includes('invalidateCache(toValue(options.key))'));
  assert.ok(source.includes('!bansError.value && bansData.value?.ok === true'));
  assert.ok(source.includes('if (!d.ports?.length)'));
  assert.ok(source.includes("oomCounterOk.value ? '内核 OOM 计数为 0。' : '内核 OOM 计数未知。'"));
  assert.ok(!/@click="refresh[A-Z]\w+"/.test(source));
});
