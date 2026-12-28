<script setup lang="ts">
import { computed, h, ref, watch } from 'vue';
import { NCard, NSpace, NTag, NInput, NPopconfirm, NText, NDataTable, useMessage } from 'naive-ui';
import { NButton, cutChars, tapEllipsis } from '../ui';
import { api, getRole } from '../api';
import { icon } from '../icons';
import JsonView from './JsonView.vue';
import EmptyBox from './EmptyBox.vue';

/**
 * Redis key 详情面板：查看 + 在线修改。
 * string 改值、hash/list/set/zset 按条目增删、TTL 单独编辑。
 * 每次写成功后让父级重拉一次详情，TTL/内存/长度这些派生值才不会是旧的。
 */
const props = defineProps<{ detail: any; reading?: boolean }>();
// 只读账号看 key 的内容，但改值/增删条目/改 TTL/删 key 在服务端一律拦 403，这里不摆入口。
const isAdmin = computed(() => getRole() === 'admin');
const emit = defineEmits<{ refresh: []; deleted: [k: string] }>();

const editing = ref(false);
const draft = ref('');
const busy = ref(false);
const ttlDraft = ref('');
const ttlSeconds = computed(() => {
  // Number('') 等于 0，键盘回车也要先验证。0 会立即删除键。
  const raw = ttlDraft.value.trim();
  if (!/^(?:-1|\d+)$/.test(raw)) return null;
  const seconds = Number(raw);
  return Number.isSafeInteger(seconds) ? seconds : null;
});
const addForm = ref({ field: '', value: '', score: '' });
const editField = ref('');
const editValue = ref('');

const type = computed(() => String(props.detail?.type || ''));
const isMember = computed(() => ['hash', 'list', 'set', 'zset'].includes(type.value));
const editIco = icon('PencilOutline', 16);
const saveIco = icon('SaveOutline', 16);
const addIco = icon('AddOutline', 16);
const trashIco = icon('TrashOutline', 16);
const refreshIco = icon('RefreshOutline', 16);

// 只有没截断的 string 才尝试按 JSON 解析成树：截断后的文本必然解析失败
const parsed = computed(() => {
  if (type.value !== 'string' || props.detail?.truncated) return null;
  const v = props.detail?.value;
  if (typeof v !== 'string' || !/^\s*[[{]/.test(v)) return null;
  try {
    return JSON.parse(v);
  } catch {
    return null;
  }
});

// 非 UTF-8 的 value（序列化对象、gzip、msgpack）在后端是 errors="replace" 解码的，
// 页面上看到的文本已经不等于原值。基于它点保存会把替换符写回 Redis，
// 原值就此损坏且不可恢复——和截断同理，一律不开放编辑。
const LOSSY = "\uFFFD";
const hasLossy = (v: any) => typeof v === "string" && v.includes(LOSSY);
const lossy = computed(() => type.value === "string" && hasLossy(props.detail?.value));

// 截断说明按类型成句，数字取自详情里的 read_limits（与服务端发命令用的是同一对常数）。
// 过去这一句不分类型都写「仅读取前 64KB」，而 hash/list/set/zset 是按条目数截断的，
// 后半句「截断状态下不开放编辑」也只对 string 成立——集合类型没有"整值覆盖"这条路，
// 条目该增删仍然可用。数字缺失（旧响应）时降级成不带数字的说法，不写 undefined。
const truncNote = computed(() => {
  if (!props.detail?.truncated) return '';
  const lim = props.detail?.read_limits || {};
  const bytes = Number(lim.value_bytes) || 0;
  const items = Number(lim.range_items) || 0;
  if (type.value === 'string') {
    const size = bytes > 0 ? (bytes >= 1024 ? `${Math.round(bytes / 1024)}KB` : `${bytes}B`) : '';
    const head = size ? `值较大，仅读取前 ${size}` : '值较大，只读取了其中一部分';
    return `${head}；未读取的字节不在页面上，此时保存会把这份截断文本覆盖成整个值，因此截断状态下不开放编辑`;
  }
  const head = items > 0 ? `条目较多，仅读取前 ${items} 条` : '条目较多，只读取了其中一部分';
  return `${head}；未列出的条目仍然在 Redis 里，新增与按条目删除都只作用于列出的这些，需要全貌请回 CLI`;
});

const memberData = computed<any[]>(() => {
  const v = props.detail?.value;
  if (!Array.isArray(v)) return [];
  if (type.value === 'hash') return v.map((p: any) => ({ ...p }));
  // zset 后端按 ZRANGE WITHSCORES 的顺序回 {field: member, value: score}，
  // 而下面列定义用 v=member、field=score，这里统一转一次。
  if (type.value === 'zset') return v.map((p: any) => ({ v: p.field, field: p.value }));
  return v.map((x: any, i: number) => ({ i, v: x }));
});

const memberCols = computed<any[]>(() => {
  const ops = (render: (r: any) => any) => ({ title: '操作', key: 'ops', width: 116, className: 'row-ops', render, fixed: 'right' as const });
  const cols: any[] = [];
  if (type.value === 'hash') {
    cols.push({ title: 'field', key: 'field', width: 140, ellipsis: tapEllipsis, render: (r: any) => hText(r.field) });
    cols.push({
      title: 'value', key: 'value', minWidth: 240, ellipsis: tapEllipsis,
      render: (r: any) =>
        editField.value === r.field
          ? h(NInput, {
            value: editValue.value, size: 'tiny',
            'input-props': { 'aria-label': `字段 ${r.field} 的新值` },
            'onUpdate:value': (v: string) => { editValue.value = v; },
          })
          : hText(String(r.value ?? '')),
    });
    if (isAdmin.value) cols.push(ops((r: any) =>
      editField.value === r.field
        ? h('div', { class: 'cp-ops' }, [
            h(NButton, { size: 'tiny', text: true, type: 'primary', class: 'cp-op', onClick: () => saveField(r) }, { default: () => '保存' }),
            h(NButton, { size: 'tiny', text: true, class: 'cp-op', onClick: () => { editField.value = ''; } }, { default: () => '取消' }),
          ])
        : h('div', { class: 'cp-ops' }, [
            h(NButton, { size: 'tiny', text: true, class: 'cp-op', onClick: () => startFieldEdit(r) }, { default: () => '编辑' }),
            h(NPopconfirm, { onPositiveClick: () => delMember('', r.field) }, {
              trigger: () => h(NButton, { size: 'tiny', text: true, type: 'error', class: 'cp-op' }, { default: () => '删除' }),
              default: () => `HDEL ${r.field}？`,
            }),
          ])));
    return cols;
  }
  if (type.value === 'list') cols.push({ title: '#', key: 'i', width: 56 });
  cols.push({
    title: type.value === 'zset' ? 'member' : 'value', key: 'v', ellipsis: tapEllipsis,
    render: (r: any) => hText(String(r.v ?? '')),
  });
  if (type.value === 'zset') cols.push({ title: 'score', key: 'field', width: 90 });
  if (isAdmin.value) cols.push(ops((r: any) =>
    h(NPopconfirm, { onPositiveClick: () => delMember(String(r.v), '') }, {
      trigger: () => h(NButton, { size: 'tiny', text: true, type: 'error', class: 'cp-op' }, { default: () => '删除' }),
      default: () => `从 ${type.value} 中删除该条目？`,
    })));
  return cols;
});

const VALUE_CELL_MAX = 500;

function hText(s: string) {
  // 单元格里是 nowrap + ellipsis（列宽所限），全文靠 tapEllipsis 的点按浮层看：
  // 只读账号在这张表里没有别的入口，而 hover 在手机上不存在。
  // 浮层拿到的是这里渲染的文本，所以截断必须写进文本本身（本文件顶部的截断说明
  // 只讲整条 key，不讲单个成员）。
  const cut = cutChars(s, VALUE_CELL_MAX, '完整值请用 CLI 读取');
  return h('span', { class: 'mono-dim', title: cut }, cut);
}

watch(() => props.detail?.key, () => {
  editing.value = false;
  editField.value = '';
  ttlDraft.value = '';
  addForm.value = { field: '', value: '', score: '' };
});

const msg = useMessage();

async function act(fn: () => Promise<any>, ok: string | ((r: any) => string)) {
  // 六个写入口（改值 / 改字段 / 删成员 / 加成员 / 改 TTL）全走这里，互斥就只在这一处做：
  // 连点「新增条目」会往 list 里塞两条相同值，而 Redis 的 list 没有"撤销上一条"，
  // 用户只能看见多出来的一行不知道是谁写的。
  if (busy.value) return false;
  if (props.reading) return false;
  busy.value = true;
  try {
    const r = await fn();
    msg.success(typeof ok === 'function' ? ok(r) : ok);
    emit('refresh');
    return true;
  } catch (e: any) {
    msg.error(e?.message || String(e));
    return false;
  } finally {
    busy.value = false;
  }
}

function startEdit() {
  draft.value = typeof props.detail?.value === 'string' ? props.detail.value : '';
  editing.value = true;
}
async function saveString() {
  if (await act(() => api.redisSet(props.detail.key, draft.value), '已保存值，TTL 保持不变')) editing.value = false;
}
function startFieldEdit(r: any) {
  if (hasLossy(r.value)) {
    msg.warning('该字段含非 UTF-8 字节，页面显示的不是原值，编辑保存会写坏数据，已禁止');
    return;
  }
  editField.value = r.field;
  editValue.value = String(r.value ?? '');
}
async function saveField(r: any) {
  if (await act(() => api.redisMember({ key: props.detail.key, type: 'hash', op: 'add', field: r.field, value: editValue.value }), '已更新该字段')) editField.value = '';
}
async function delMember(value: string, field: string) {
  // list 走 LREM key 0 <value>：它删掉的是**所有**相同条目，只报"已删除该条目"
  // 会让人以为列表只少了一行，实际可能少了好几行。
  await act(
    () => api.redisMember({ key: props.detail.key, type: type.value, op: 'del', value, field }),
    (r) => (type.value === 'list' && Number(r?.n || 1) > 1 ? `已删除 ${r.n} 个相同条目` : '已删除该条目'),
  );
}
async function addMember() {
  const f = addForm.value;
  if (type.value === 'hash' && !f.field) return msg.error('请填写 field');
  if (type.value !== 'hash' && !f.value) return msg.error('请填写要新增的值');
  if (await act(() => api.redisMember({ key: props.detail.key, type: type.value, op: 'add', field: f.field, value: f.value, score: f.score }), '已新增条目')) {
    addForm.value = { field: '', value: '', score: '' };
  }
}
async function saveTtl(confirmExpiry = false) {
  const t = ttlSeconds.value;
  if (t === null || (t === 0) !== confirmExpiry) return;
  const saved = await act(async () => {
    const result = await api.redisTtl(props.detail.key, t);
    if (result.applied === false) throw new Error('过期时间未更改，请重新读取该键。');
  }, t === 0 ? '键已立即过期' : t === -1 ? '已设为不过期' : `已设置为 ${t} 秒后过期`);
  if (saved) ttlDraft.value = '';
}
</script>

<template>
  <NCard size="small" class="rk-detail" :aria-busy="reading || busy">
    <template #header><span class="rk-name">{{ detail.key }}</span></template>
    <template #header-extra>
      <div class="rk-meta">
        <NTag size="small" :bordered="false">{{ detail.type }}</NTag>
        <span>{{ detail.ttl === -1 ? '永不过期' : (detail.ttl === -2 || detail.ttl == null ? '剩余时间未知' : `剩余 ${detail.ttl} 秒`) }}</span>
        <span>{{ detail.mem == null ? '内存未知' : `${detail.mem} B` }}</span>
        <NButton size="small" tertiary :loading="reading" :disabled="busy || reading" aria-label="重新读取该 key" :icon="refreshIco" @click="emit('refresh')">刷新</NButton>
      </div>
    </template>

    <NSpace vertical :size="12">
      <NText v-if="truncNote" depth="3" style="font-size: var(--fs-xs)">{{ truncNote }}</NText>
      <NText v-else-if="lossy" depth="3" style="font-size: var(--fs-xs)">该值是二进制/非 UTF-8 内容，页面显示的文本已含替换符、不等于原值，因此不开放编辑：保存会把这份文本当成新值写回，原数据不可恢复</NText>

      <template v-if="type === 'string'">
        <NInput
          v-if="editing" v-model:value="draft" type="textarea" :autosize="{ minRows: 4, maxRows: 16 }"
          :input-props="{ class: 'mono', 'aria-label': '该 key 的新值' }"
        />
        <JsonView v-else-if="parsed !== null" :value="parsed" />
        <pre v-else class="mono-pre">{{ detail.value }}</pre>
        <NSpace v-if="isAdmin" justify="end" :size="8">
          <template v-if="editing">
            <NButton size="tiny" tertiary :disabled="busy" @click="editing = false">取消</NButton>
            <NButton size="tiny" type="primary" class="cp-press" :loading="busy" :disabled="busy" :icon="saveIco" @click="saveString">保存值</NButton>
          </template>
          <NButton v-else-if="!detail.truncated && !lossy" size="tiny" tertiary :icon="editIco" @click="startEdit">编辑值</NButton>
        </NSpace>
      </template>

      <template v-else-if="isMember">
        <NDataTable
          size="small" :bordered="false" :max-height="300" :scroll-x="'auto'"
          :columns="memberCols" :data="memberData" :row-key="(r: any) => `${r.i ?? ''}|${r.field ?? ''}|${r.v ?? ''}`"
        >
          <template #empty><EmptyBox text="这个 key 里还没有条目" /></template>
        </NDataTable>
        <NSpace v-if="isAdmin" align="end" :size="8" wrap>
          <NInput
            v-if="type === 'hash'" v-model:value="addForm.field" size="tiny" placeholder="field"
            style="width: 140px; max-width: 100%" :input-props="{ class: 'mono', 'aria-label': '新增条目的 field' }"
          />
          <NInput
            v-model:value="addForm.value" size="tiny" :placeholder="type === 'hash' ? 'value' : '要新增的值'"
            style="width: 190px; max-width: 100%" :input-props="{ class: 'mono', 'aria-label': '新增条目的值' }"
            @keyup.enter="addMember"
          />
          <NInput
            v-if="type === 'zset'" v-model:value="addForm.score" size="tiny" placeholder="score"
            style="width: 90px; max-width: 100%" :input-props="{ class: 'mono', 'aria-label': 'sorted set 的 score' }"
          />
          <NButton size="tiny" tertiary type="primary" :loading="busy" :disabled="busy" :icon="addIco" @click="addMember">新增条目</NButton>
        </NSpace>
      </template>

      <NText v-else depth="3" style="font-size: var(--fs-xs)">该类型暂不支持在线查看（{{ detail.type }}）</NText>

      <div v-if="isAdmin" class="ttl-row">
        <NText depth="3" class="ttl-label">过期时间</NText>
        <NInput
          v-model:value="ttlDraft" size="small" class="ttl-input" :disabled="reading || busy"
          placeholder="秒数，如 3600"
          :input-props="{ class: 'mono', 'aria-label': 'TTL 秒数' }"
          @keyup.enter="saveTtl()"
        />
        <NPopconfirm v-if="ttlSeconds === 0" positive-text="确认立即过期" @positive-click="saveTtl(true)">
          <template #trigger>
            <NButton size="small" type="error" :loading="busy" :disabled="busy || reading">立即过期</NButton>
          </template>
          设为 0 秒将立即删除该键，无法恢复。确认继续吗？
        </NPopconfirm>
        <NButton v-else size="small" tertiary :loading="busy" :disabled="busy || reading || ttlSeconds === null" @click="saveTtl()">应用</NButton>
        <span class="ttl-help" :class="{ 'cp-help-warn': ttlDraft.trim() && (ttlSeconds === null || ttlSeconds === 0) }" role="status">
          {{ ttlSeconds === 0 ? '0 秒会立即删除该键。' : ttlDraft.trim() && ttlSeconds === null ? '请输入整数秒，最小值为 -1。' : '-1 表示永不过期' }}
        </span>
      </div>

      <NSpace v-if="isAdmin" justify="end">
        <NPopconfirm @positive-click="emit('deleted', detail.key)">
          <template #trigger>
            <NButton size="small" tertiary type="error" :disabled="busy || reading" :icon="trashIco">删除此 key</NButton>
          </template>
          UNLINK {{ detail.key }}？不可恢复。
        </NPopconfirm>
      </NSpace>
    </NSpace>
  </NCard>
</template>

<style scoped>
.rk-detail :deep(.n-card-header) { flex-direction: column; align-items: stretch; gap: var(--space-2); }
.rk-detail :deep(.n-card-header__main) { min-width: 0; flex: auto; }
.rk-name { display: block; font: 600 var(--fs-md)/1.6 var(--font-mono); overflow-wrap: anywhere; }
.rk-meta {
  width: 100%; display: flex; flex-wrap: wrap; align-items: center; gap: var(--space-2);
  color: var(--cp-text-dim); font-size: var(--fs-sm); font-variant-numeric: tabular-nums;
}
.rk-meta .n-button { margin-left: auto; }
.mono-pre {
  margin: 0; padding: var(--space-3); max-height: 300px; overflow: auto;
  background: var(--cp-bg-soft);
  border: 1px solid var(--cp-border);
  border-radius: var(--radius-md);
  font-family: var(--font-mono); font-size: var(--fs-xs);
  white-space: pre-wrap; word-break: break-all; color: var(--cp-text);
}
.ttl-row {
  display: flex; align-items: center; gap: var(--space-2); flex-wrap: wrap;
  padding-top: var(--space-2); border-top: 1px solid var(--cp-border, rgba(128, 128, 128, 0.14));
}
.ttl-label { font-size: var(--fs-xs); min-width: 4em; }
.ttl-input { flex: 1 1 112px; min-width: 0; max-width: 160px; }
.ttl-help { font-size: var(--fs-xs); }
.ttl-help:not(.cp-help-warn) { color: var(--cp-text-dim); }
</style>

