import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const view = (name) => readFileSync(new URL(`../src/views/${name}.vue`, import.meta.url), 'utf8');

test('重新对账失败仍能查看旧表，错误和未确认判据必须先于正常结论展示', () => {
  const sites = view('Sites');
  const tone = sites.slice(sites.indexOf('const auditTone ='), sites.indexOf('const findingsEmpty ='));
  assert.match(sites, /if \(loadingAudit\.value\) return;\s*loadingAudit\.value = true/);
  assert.match(sites, /<NAlert v-if="auditErr"[^>]*role="alert"[\s\S]*以下为上次结果/);
  assert.match(tone, /if \(auditErr\.value\).*上次结果[\s\S]*if \(auditBlind\.value\.length\).*未确认[\s\S]*'success'/);
  assert.match(sites, /<EmptyBox :text="findingsEmpty"/);
  assert.doesNotMatch(sites, /反代目标都在监听、证书都覆盖/);
});

test('两步验证尚未读取或读取失败时不提供开关，只有明确返回 false 才显示未开启', () => {
  const settings = view('Settings');
  const card = settings.slice(settings.indexOf('<h2 class="sec-title">两步验证'), settings.indexOf('<h2 class="sec-title">智能体 API'));
  assert.match(settings, /twofa\.value = null;[\s\S]*await api\.twofa\(\);[\s\S]*typeof status\?\.enabled !== 'boolean'/);
  assert.match(card, /v-if="twofaLoading"[\s\S]*v-else-if="twofaError"[^>]*@click="loadTwofa"/);
  assert.match(card, /v-else-if="twofa\?\.enabled === false"[^>]*@click="openTwofa\('enable'\)"/);
  assert.match(card, /v-else-if="twofa\?\.enabled === false"[^>]*>未开启/);
  assert.match(card, /<NAlert v-if="twofaError"[^>]*role="alert"/);
});
