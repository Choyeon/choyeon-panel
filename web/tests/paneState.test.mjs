import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parse } from 'vue/compiler-sfc';

// NTabs 从每个面板的 props 读取 display-directive。放在父级会丢失懒挂载，
// 相同位置的控件还可能沿用另一页的请求回调（如“统计”调用系统日志检索）。
for (const page of ['LogCenter', 'Databases']) {
  test(`${page} 的页签各有独立标识，首次进入时挂载并保留各自的控件`, () => {
    const source = readFileSync(new URL(`../src/views/${page}.vue`, import.meta.url), 'utf8');
    const { descriptor, errors } = parse(source);
    assert.deepEqual(errors, []);
    const panes = new Set();
    function visit(node) {
      if (node.tag === 'NTabPane') {
        const attr = name => node.props.find(p => p.name === name)?.value?.content;
        const key = attr('key');
        assert.ok(key && !panes.has(key));
        assert.equal(attr('name'), key);
        assert.equal(attr('display-directive'), 'show:lazy');
        panes.add(key);
      }
      for (const child of node.children ?? []) visit(child);
    }
    visit(descriptor.template.ast);
    assert.ok(panes.size >= 2);
  });
}

test('Redis 过期时间先校验，再提交。回车不能直接让键立即过期。', () => {
  const source = readFileSync(new URL('../src/components/RedisKeyPanel.vue', import.meta.url), 'utf8');
  assert.match(source, /const raw = ttlDraft\.value\.trim\(\);\s*if \(![^\n]+\.test\(raw\)\) return null;/);
  assert.match(source, /if \(t === null \|\| \(t === 0\) !== confirmExpiry\) return;[\s\S]*?api\.redisTtl/);
  assert.match(source, /@keyup\.enter="saveTtl\(\)"/);
  assert.match(source, /<NPopconfirm v-if="ttlSeconds === 0"[^>]*@positive-click="saveTtl\(true\)"/);
});
