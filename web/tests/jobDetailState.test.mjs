import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const view = name => readFileSync(new URL(`../src/views/${name}.vue`, import.meta.url), 'utf8');
const backups = view('Backups');
const cron = view('CronTasks');

test('异地目标仅管理员读取，清单不可用不能推断关联已删除', () => {
  assert.match(backups, /loader: \(\) => api\.cloudTargets\(\),\s*maxAge: \d+,\s*immediate: isAdmin/);
  const cell = backups.slice(backups.indexOf("title: '异地'"), backups.indexOf("title: '操作'"));
  assert.match(cell, /if \(!t\)[\s\S]*?tgError\.value \|\| tgLoading\.value \|\| tgRefreshing\.value[\s\S]*?异地目标未能确认[\s\S]*?目标已删除/);
  assert.match(backups, /v-if="error && rows.length"/);
  assert.match(backups, /v-if="tgError && tgList.length"/);
});

test('定时任务输出失败允许原地重试，关闭后丢弃晚到的响应', () => {
  const open = cron.slice(cron.indexOf('async function openLog'), cron.indexOf('function closeLog'));
  assert.match(open, /logError\.value = '';[\s\S]*?if \(seq !== logSeq\) return;\s*logError\.value = e\.message/);
  assert.doesNotMatch(open, /logRow\.value = null/);
  assert.match(cron, /function closeLog\(\) \{\s*\+\+logSeq;/);
  assert.match(cron, /@click="openLog\(logRow\)"[\s\S]*?v-if="logError"[\s\S]*?v-else-if="logData"/);
  assert.match(cron, /if \(res\?\.status === 'ok'\) msg\.success\(done\);\s*else if \(res\?\.status\) msg\.error\(done\)/);
});

test('计划预览在关窗或换表达式后同时忽略旧的成功和错误结果', () => {
  const preview = cron.slice(cron.indexOf('watch(() => showForm.value'), cron.indexOf('function buildArgv'));
  assert.match(preview, /showForm\.value \? form\.value\.expr : null/);
  assert.match(preview, /onCleanup\(\(\) => \{ current = false; window\.clearTimeout\(timer\);/);
  assert.equal(preview.match(/if \(current\) preview\.value =/g)?.length, 2);
});
