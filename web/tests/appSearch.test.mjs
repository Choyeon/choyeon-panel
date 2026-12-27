import { test } from 'node:test';
import assert from 'node:assert/strict';
import { filterProjects } from '../src/appSearch.ts';

const projects = [
  { id: 1, name: 'Shop', type: 'group' },
  { id: 2, name: 'docs', domain: 'docs.example.org', domains: ['help.example.org'], port: 8080 },
];
const children = new Map([[1, [
  { id: 3, name: 'catalog', type: 'python', port: 8001 },
  { id: 4, name: 'web', domain: 'store.example.org', port: 3001 },
]]]);

test('应用搜索能排除不匹配的项目，清空时恢复原列表', () => {
  assert.deepEqual(filterProjects(projects, children, 'missing'), []);
  assert.deepEqual(filterProjects(projects, children, '  SHOP '), [projects[0]]);
  assert.equal(filterProjects(projects, children, ' '), projects);
});

test('应用搜索匹配主域名、别名和端口', () => {
  for (const term of ['DOCS.EXAMPLE', 'help.', '8080']) {
    assert.deepEqual(filterProjects(projects, children, term), [projects[1]]);
  }
});

test('组件名称、端口、域名或运行时命中后只显示一次所属项目', () => {
  for (const term of ['catalog', '001', 'store.', 'Python']) {
    assert.deepEqual(filterProjects(projects, children, term), [projects[0]]);
  }
});
