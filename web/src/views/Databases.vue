<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, h } from 'vue';
import {
  NTabs, NTabPane, NDataTable, NSpace, NModal, NInput, NForm, NFormItem,
  NPopconfirm, NCard, NText, NTag, useMessage, NIcon, NGrid, NGridItem, NSkeleton,
  NSelect, NPagination, NTooltip,
} from 'naive-ui';
import { NButton, cutChars, unknownNote } from '../ui';
import { api, getRole } from '../api';
import { icon, icons } from '../icons';
import PageHeader from '../components/PageHeader.vue';
import EmptyBox from '../components/EmptyBox.vue';
import RowEditor from '../components/RowEditor.vue';
import RedisKeyPanel from '../components/RedisKeyPanel.vue';

const msg = useMessage();
// 只读账号：写操作在服务端一律拦 403，所以这一页凡是对 viewer 必然失败的入口都不摆出来
// （新建、删除、改密、SQL 执行、行/键写入），只留读取路径。
const isAdmin = computed(() => getRole() === 'admin');
const dbs = ref<any[]>([]);
const roles = ref<any[]>([]);
const redis = ref<any>(null);
const loading = ref(true);
const dbError = ref('');
const rolesError = ref('');
let loadId = 0;
const sql = ref('');
// 控制台必须有明确的执行库：服务端曾经没有这个参数，语句一律跑在 psql 的默认库上，
// 用户在浏览标签选了业务库、切到控制台查同一张表却报「表不存在」，界面一个字也没提库名。
const sqlDb = ref('postgres');
const sqlOut = ref('');
const sqlBusy = ref(false);
const showDb = ref(false);
const showRole = ref(false);
const dbForm = ref({ name: '', owner: '' });
const roleForm = ref({ name: '', password: '' });
const redisPass = ref('');
const redisSaving = ref(false);
const showPwd = ref(false);
const pwdTarget = ref('');
const pwdValue = ref('');

const ico = (name: string, size = 16) => icon(name, size);

async function load() {
  const id = ++loadId;
  loading.value = true;
  const [databases, users, cache] = await Promise.allSettled([api.pgDbs(), api.pgRoles(), api.redis()]);
  if (id !== loadId) return;
  dbError.value = '';
  rolesError.value = '';
  if (databases.status === 'fulfilled' && Array.isArray(databases.value)) {
    dbs.value = databases.value;
  } else {
    dbs.value = [];
    dbError.value = databases.status === 'rejected' ? databases.reason?.message || '读取失败' : '未获取到数据库列表';
  }
  if (users.status === 'fulfilled' && Array.isArray(users.value)) {
    roles.value = users.value;
  } else {
    roles.value = [];
    rolesError.value = users.status === 'rejected' ? users.reason?.message || '读取失败' : '未获取到角色列表';
  }
  redis.value = cache.status === 'fulfilled' ? cache.value : { error: cache.reason?.message || '读取失败' };
  loading.value = false;
}

const dbCols: any[] = [
  {
    // 弹性列不带 minWidth 时，窄屏下固定列一超过容器它就是 0 宽（同批次㊴/61B）。
    title: '数据库', key: 'name', minWidth: 180,
    render: (r: any) =>
      h('div', { class: 'cell-main' }, [
        h('span', { class: 'cell-ico' }, [h(NIcon, { component: icons.CubeOutline, size: 16, color: 'var(--cp-text-dim)' })]),
        h('div', { class: 'cell-txt' }, [h('span', { class: 'cell-name', title: r.name }, r.name), h('div', { class: 'cell-sub cp-prose' }, `所有者 ${r.owner ?? '—'}`)]),
      ]),
  },
  { title: '大小', key: 'size', width: 96, align: 'right', render: (r: any) => h('span', { class: 'mono-dim' }, r.size ?? '—') },
  {
    title: '连接数', key: 'conns', width: 88, align: 'right',
    render: (r: any) => h('span', { class: 'mono-dim cp-break' }, String(r.conns ?? '—')),
  },
  {
    title: '操作', key: 'ops', width: 70, align: 'center', fixed: 'right' as const,
    render: (r: any) =>
      h(NPopconfirm, { onPositiveClick: () => manage('dropDb', r.name) }, {
        trigger: () => h(NButton, { text: true, size: 'small', type: 'error', class: 'cp-op', title: `删除数据库 ${r.name}` }, { default: () => '删除' }),
        default: () => `确定删除数据库 ${r.name}？数据不可恢复`,
      }),
  },
];
const roleCols: any[] = [
  {
    title: '角色', key: 'name', minWidth: 160,
    render: (r: any) =>
      h('div', { class: 'cell-main' }, [
        h('span', { class: 'cell-ico' }, [h(NIcon, { component: icons.KeyOutline, size: 16, color: r.super ? 'var(--cp-warn)' : 'var(--cp-text-mute)' })]),
        h('div', { class: 'cell-txt' }, [h('span', { class: 'cell-name', title: r.name }, r.name)]),
      ]),
  },
  { title: '登录', key: 'login', width: 88, render: (r: any) => h('span', { class: 'st ' + (r.login ? 'ok' : 'idle') }, [h('span', { class: 'dot ' + (r.login ? 'ok' : 'idle') }), r.login ? '可登录' : '仅组']) },
  { title: '超级用户', key: 'super', width: 92, render: (r: any) => (r.super ? h(NTag, { size: 'small', bordered: false, type: 'warning' }, () => '是') : h('span', { class: 'cell-sub' }, '—')) },
  {
    title: '操作', key: 'ops', width: 110, align: 'center', fixed: 'right' as const,
    render: (r: any) =>
      h('div', { class: 'cp-ops' }, [
        h(NButton, { text: true, size: 'small', type: 'primary', class: 'cp-op', disabled: pgBusy.value !== null, onClick: () => openPwd(r.name) }, () => '改密'),
        h(NPopconfirm, { onPositiveClick: () => manage('dropRole', r.name) }, {
          trigger: () => h(NButton, {
            text: true, size: 'small', type: 'error', class: 'cp-op',
            loading: pgBusy.value === `dropRole:${r.name}`, disabled: pgBusy.value !== null,
            title: `删除角色 ${r.name}`,
          }, { default: () => '删除' }),
          default: () => `删除角色 ${r.name} 及其拥有的所有对象？`,
        }),
      ]),
  },
];

// PG 的 DDL 一次只让跑一个：DROP ROLE 要连带删它拥有的对象，慢的时候十几秒，
// 连点「删除」会并发两条同样针对该角色的 DDL（第二条报 role does not exist），
// 而 createDb/createRole 的连点会拿到 "already exists"——两条红字盖住已经成功的第一条。
// 弹窗的确定按钮靠 :disabled="pgBusy" 置灰，行内按钮靠同一个标志转圈；
// 早退兜底是给 @keyup.enter 这类不走按钮的入口留的。
const pgBusy = ref<string | null>(null);
async function manage(action: string, name: string, extra: any = {}): Promise<boolean> {
  if (pgBusy.value !== null) return false;
  pgBusy.value = `${action}:${name}`;
  try {
    await api.pgManage({ action, name, ...extra });
    msg.success('完成');
    load();
    return true;
  } catch (e: any) {
    msg.error(e.message);
    return false;
  } finally {
    pgBusy.value = null;
  }
}
async function createDb() {
  if (!dbForm.value.name) return msg.error('请填写名称');
  // 失败时保持弹窗与已填内容不变：以前不管成败都关窗清空，
  // 用户看到红色报错时表单已经空了，只能凭记忆重打一遍。
  if (await manage('createDb', dbForm.value.name, { owner: dbForm.value.owner || undefined })) {
    showDb.value = false;
    dbForm.value = { name: '', owner: '' };
  }
}
async function createRole() {
  if (!roleForm.value.name || !roleForm.value.password) return msg.error('用户名与密码必填');
  if (await manage('createRole', roleForm.value.name, { password: roleForm.value.password })) {
    showRole.value = false;
    roleForm.value = { name: '', password: '' };
  }
}
function openPwd(name: string) {
  pwdTarget.value = name;
  pwdValue.value = '';
  showPwd.value = true;
}
async function confirmPwd() {
  if (!pwdValue.value) return msg.error('密码不能为空');
  if (await manage('setPassword', pwdTarget.value, { password: pwdValue.value })) showPwd.value = false;
}
async function runSql() {
  if (sqlBusy.value) return;
  if (!sql.value.trim()) return;
  sqlBusy.value = true;
  try {
    const r = await api.pgQuery(sql.value, sqlDb.value || 'postgres');
    sqlOut.value = r.result || '(无返回)';
    // 服务端在 ON_ERROR_STOP 下 returncode!=0 会抛错走 catch，能走到这里就是真的执行完了；
    // 结果虽然写进了输出框，但一句「跑完了、在哪个库」的回执让人不用盯着小框确认。
    msg.success(`SQL 已在库「${r.db || sqlDb.value || 'postgres'}」执行完成`);
  } catch (e: any) {
    sqlOut.value = '错误: ' + e.message;
  } finally {
    sqlBusy.value = false;
  }
}
async function saveRedisPass() {
  if (redisSaving.value) return;
  const cleared = !redisPass.value.trim();
  redisSaving.value = true;
  try {
    await api.redisPassword(redisPass.value);
    // 空值现在是"清除"（服务端以前静默忽略空值，界面却照样提示"已保存"，
    // 于是填错口令的人永远改不掉它）；文案要说清楚清掉之后读的是 redis.conf。
    msg.success(cleared ? '已清除，改回读取 redis.conf' : '已保存');
    redisPass.value = '';
    load();
  } catch (e: any) {
    msg.error(e.message);
  } finally {
    redisSaving.value = false;
  }
}

const hitRate = () => {
  const i = redis.value?.info;
  if (!i) return '—';
  // INFO 里的值是字符串，且 keyspace_hits=0 是合法值（旧写法用 `!i.keyspace_hits`
  // 判断，把"一次都没命中"当成缺字段，永远显示 —）；非数字更要挡住，否则渲染出 NaN%。
  const hit = Number(i.keyspace_hits);
  const mis = Number(i.keyspace_misses);
  if (!Number.isFinite(hit) || !Number.isFinite(mis) || hit + mis <= 0) return '—';
  return Math.round((hit / (hit + mis)) * 100) + '%';
};

onMounted(load);

/* ---------- PG 数据浏览 ---------- */
const brDb = ref<string | null>(null);
const tables = ref<any[]>([]);
const tablesBusy = ref(false);
// 「这一轮没读到」与「这个库里一张表也没有」是两种答案，而失败路径把 tables 清成空之后
// 两者在屏幕上同形（批次113）：原因必须留在状态里，不能只飘一条 toast 就丢掉。
const tablesFailed = ref('');
const curTable = ref<any>(null);
const tRows = ref<any[]>([]);
const tCols = ref<string[]>([]);
const tColMeta = ref<any[]>([]);
const tPk = ref<string[]>([]);
const tTotal = ref(0);
const tPage = ref(1);
const tSize = ref(50);
const compactScreen = window.matchMedia('(max-width: 640px)');
const compactPages = ref(compactScreen.matches);
const syncPages = () => { compactPages.value = compactScreen.matches; };
compactScreen.addEventListener('change', syncPages);
onBeforeUnmount(() => compactScreen.removeEventListener('change', syncPages));
const tBusy = ref(false);
const tFailed = ref('');
const showRow = ref(false);
const rowModel = ref<any>(null);
const rowInsert = ref(false);
const rowFocus = ref<string | null>(null);

const dbOptions = computed(() => (Array.isArray(dbs.value) ? dbs.value : []).map((d: any) => ({ label: d.name, value: d.name })));

/**
 * 三处计数各有一条「这一轮没读到」的话（批次113）。
 *
 * 三个 loader 的 catch 都把数组清成空再飘一条 toast：接口失败那两轮，页面上写的是
 * 「共 0 张表 / 这个库里没有表」「0 行 · 0 列 / 这张表没有数据」「已加载 0 个 key」——
 * 每一句都是对库内容的断言，而真实情况是那次请求没成。toast 会自己消失，格子上的假结论留着。
 * 只有读成功的那一轮才报数；读不到时把接口给的原因带出来。
 */
const tablesCountText = computed(() => (tablesFailed.value
  ? unknownNote('表清单', tablesFailed.value)
  : `共 ${tables.value.length} 张表`));
const rowsCountText = computed(() => (tFailed.value
  ? unknownNote('表数据', tFailed.value)
  : `${tTotal.value} 行 · ${tCols.value.length} 列`));
const keysCountText = computed(() => (rFailed.value
  ? unknownNote('key 清单', rFailed.value)
  : `已加载 ${rKeys.value.length} 个 key`));

/**
 * Redis 的 INFO 里没这个键就是没读到，「0 小时」是「这个 redis 刚起来」的断言（批次113）；
 * 同排格子读不到写 `—`，跟着同一判法。
 *
 * INFO 的字段全是字符串（服务层 `info: dict[str, str]`，`hitRate` 同一口径），所以这里要 `Number()`；
 * 但 `Number(null)` 是 0、`Number('')` 也是 0，缺字段必须在看板之前就按「没读到」挡掉，
 * 否则接口少给一个键会被念成「这个 redis 跑了 0 小时」。
 */
function uptimeText(info: any): string {
  const raw = info?.uptime_in_seconds;
  if (raw === null || raw === undefined || raw === '') return '—';
  const v = Number(raw);
  return Number.isFinite(v) && v >= 0 ? `${Math.round(v / 3600)} 小时` : '—';
}
// PG 未运行时 dbs 是空数组：控制台至少要有 postgres 可选，否则下拉是空的、执行库显示成空白。
const sqlOptions = computed(() => {
  const o = dbOptions.value;
  return o.some((x: any) => x.value === 'postgres') ? o : [{ label: 'postgres', value: 'postgres' }, ...o];
});
const browseCols: any[] = [
  { title: '表', key: 'name', minWidth: 180, render: (r: any) => h('div', { class: 'cell-main' }, [h('span', { class: 'cell-ico' }, [h(NIcon, { component: icons.DocumentTextOutline, size: 16, color: 'var(--cp-text-dim)' })]), h('div', { class: 'cell-txt' }, [h('span', { class: 'cell-name', title: r.name }, r.name), h('div', { class: 'cell-sub cp-prose', title: r.schema }, r.schema)])]) },
  { title: '估算行数', key: 'row_estimate', width: 112, align: 'right', render: (r: any) => h('span', { class: 'mono-dim' }, String(r.row_estimate ?? '—')) },
  { title: '大小', key: 'size', width: 100, align: 'right', render: (r: any) => h('span', { class: 'mono-dim' }, r.size ?? '—') },
  { title: '操作', key: 'go', width: 96, align: 'center', fixed: 'right', render: (r: any) => h(NButton, { text: true, size: 'small', type: 'primary', class: 'cp-op', onClick: () => pickTable(r) }, () => '查看数据') },
];
const dataCols = computed<any[]>(() => [
  {
    title: '操作', key: 'go', width: 68, fixed: 'left' as const, className: 'row-ops',
    render: (r: any) => h(NButton, { text: true, size: 'small', type: 'primary', class: 'cp-op', onClick: () => openRow(r, false) }, () => '查看'),
  },
  ...tCols.value.map((c: string) => ({
    // 这里的 hover tooltip 是桌面端的补充，不是唯一入口：整行点击（:row-props="rowProps"）
    // 打开的行详情抽屉里有完整值 + 编辑，触屏靠它。测试锁的就是这条通道还在。
    title: c, key: c, ellipsis: { tooltip: true }, width: 180,
    render: (r: any) => fmtCell(r[c], c, r),
  })),
]);
const keyCols: any[] = [
  { type: 'selection' },
  { title: 'Key', key: 'k', minWidth: 220, ellipsis: { tooltip: true }, render: (r: any) => h('span', { class: 'mono-dim' }, r.k) },
  {
    title: '操作', key: 'go', width: 68, fixed: 'right', className: 'row-ops',
    render: (r: any) => h(NButton, { text: true, size: 'small', type: 'primary', class: 'cp-op', onClick: () => inspectKey(r.k) }, () => '查看'),
  },
];

// 操作列/勾选列按角色收起来：留一列必然 403 的按钮，比不给按钮更让人困惑。
const dropOps = (cols: any[]) => cols.filter((c) => isAdmin.value || c.key !== 'ops');
const dbColsV = computed(() => dropOps(dbCols));
const roleColsV = computed(() => dropOps(roleCols));
const keyColsV = computed(() => (isAdmin.value ? keyCols : keyCols.filter((c) => c.type !== 'selection')));

function jsonBrief(v: any) {
  if (Array.isArray(v)) return `Array(${v.length})`;
  return `{ ${Object.keys(v || {}).length} 项 }`;
}

function fmtCell(v: any, col = '', row?: any) {
  if (v === null || v === undefined) return h('span', { class: 'cell-sub' }, 'NULL');
  if (typeof v === 'object') {
    // 字典/数组在 180px 网格里只会糊成一串引号：单元格给摘要芯片，
    // 悬停看格式化 JSON，点击直接打开行详情（那里有完整的树 + 编辑）。
    return h(NTooltip, { trigger: 'hover', placement: 'top' }, {
      trigger: () =>
        h('button', {
          type: 'button', class: 'json-chip', 'aria-haspopup': 'dialog',
          'aria-label': `查看 ${col} 列的完整内容`,
          // stopPropagation 拦下整行点击，否则一次点击开两次抽屉；
          // 真正打开的动作在这里做，并把这一列作为焦点交给抽屉。
          onClick: (e: MouseEvent) => {
            e.stopPropagation();
            if (row) openRow(row, false, col);
          },
        }, jsonBrief(v)),
      default: () =>
        // 切在半截的 JSON 看起来像数据坏了；截断由 cutChars 自己说出来，完整内容点开行详情就有。
        h('pre', { class: 'json-tip' }, cutChars(JSON.stringify(v, null, 2), 3000, '点开行详情查看完整内容')),
    });
  }
  return String(v);
}

/** 整行可点开详情，但操作列/勾选框的点击要放行，否则点删除会先弹抽屉。 */
function rowProps(r: any) {
  return {
    class: 'cp-row-click',
    onClick: (e: MouseEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && (t.closest('.row-ops') || t.closest('input') || t.closest('.n-checkbox'))) return;
      openRow(r, false);
    },
  };
}
function keyRowProps(r: any) {
  return {
    class: 'cp-row-click',
    onClick: (e: MouseEvent) => {
      if ((e.target as HTMLElement | null)?.closest('.row-ops, .n-checkbox, input')) return;
      inspectKey(r.k);
    },
  };
}
function openRow(r: any, insert: boolean, focus: string | null = null) {
  rowInsert.value = insert;
  rowModel.value = insert ? null : r;
  rowFocus.value = focus;
  showRow.value = true;
}

// 快速切库时同样要认序号：先发的 pgTables 后到就会把 A 库的表名画在 B 库下面，
// 用户点进去的是「B 库里的 A 表」，报的错看起来像权限问题。和 loadTableData 一个口径。
let tablesSeq = 0;
let tableSeq = 0;
// 离开一张表就让未完成的读请求失效，避免打开下一张表时还在使用上一张表的字段。
function leaveTable() {
  ++tableSeq;
  curTable.value = null;
  showRow.value = false;
  rowModel.value = null;
  tRows.value = [];
  tCols.value = [];
  tColMeta.value = [];
  tPk.value = [];
  tTotal.value = 0;
  tBusy.value = false;
  tFailed.value = '';
}
async function loadTables() {
  const seq = ++tablesSeq;
  leaveTable();
  tables.value = [];
  tablesFailed.value = '';
  if (!brDb.value) { tablesBusy.value = false; return; }
  tablesBusy.value = true;
  try {
    const r = await api.pgTables(brDb.value);
    if (seq !== tablesSeq) return;
    tables.value = r;
  } catch (e: any) {
    if (seq !== tablesSeq) return;
    tables.value = [];
    tablesFailed.value = e.message || '表清单读取失败';
    msg.error(e.message);
  } finally {
    if (seq === tablesSeq) tablesBusy.value = false;
  }
}
async function pickTable(t: any) {
  curTable.value = t;
  tPage.value = 1;
  await loadTableData();
}
// 连点翻页 / 快速切表时，先发的请求可能后到：不比对序号就会把当前页覆盖成
// 上一个请求的结果（看到的是第 2 页的数据、页码却显示第 3 页）。
async function loadTableData() {
  if (!brDb.value || !curTable.value) return;
  const seq = ++tableSeq;
  tBusy.value = true;
  tRows.value = [];
  tFailed.value = '';
  try {
    const r = await api.pgTable(brDb.value, curTable.value.schema, curTable.value.name, tPage.value, tSize.value);
    if (seq !== tableSeq) return;
    tCols.value = r.columns || [];
    tColMeta.value = r.cols || [];
    tPk.value = r.pk || [];
    tRows.value = r.rows || [];
    tTotal.value = r.total || 0;
  } catch (e: any) {
    if (seq !== tableSeq) return;
    tRows.value = [];
    tFailed.value = e.message || '表数据读取失败';
    msg.error(e.message);
  } finally {
    if (seq === tableSeq) tBusy.value = false;
  }
}
async function onRowSaved() {
  // 保存后 tRows 换成一批新对象，抽屉里的 rowModel 还指着旧的那一行：
  // 改过主键（或按 ctid 定位）的行会以旧键再次提交，更新/删除都命中不到，
  // 而只读详情也停在改之前的值上，看着像"保存没生效"。收回列表重选。
  showRow.value = false;
  await loadTableData();
}
function onPage(p: number) {
  tPage.value = p;
  loadTableData();
}

/* ---------- Redis 浏览器 ---------- */
const rPattern = ref('*');
const scannedPattern = ref<string | null>(null);
const patternChanged = computed(() => scannedPattern.value !== null && scannedPattern.value !== (rPattern.value || '*'));
const rKeys = ref<string[]>([]);
const rCursor = ref('0');
const rBusy = ref(false);
const rFailed = ref('');
const rDetail = ref<any>(null);
const rSel = ref<string[]>([]);
const rDetailBusy = ref(false);
const rDetailFailed = ref('');
const deletingKeys = ref(false);
let keySeq = 0;

async function scanKeys(more = false) {
  // 「加载更多」连点会拿同一个 cursor 要两页，两份同样的键名都 append 进列表：
  // 键重复显示一遍，条数也对不上 r.dbsize。
  if (rBusy.value || (more && (patternChanged.value || rCursor.value === '0'))) return;
  rBusy.value = true;
  if (!more) {
    // 扫描结果、选中项、游标和详情属于同一次查询。
    ++keySeq;
    rDetailBusy.value = false;
    rDetailFailed.value = '';
    rDetail.value = null;
    rSel.value = [];
    rKeys.value = [];
    rCursor.value = '0';
    rFailed.value = '';
    scannedPattern.value = rPattern.value || '*';
  }
  try {
    const r = await api.redisKeys(rCursor.value, scannedPattern.value ?? '*');
    rKeys.value = [...new Set<string>([...rKeys.value, ...(r.keys || [])])];
    rCursor.value = r.cursor || '0';
  } catch (e: any) {
    // 只有第一页失败才让「已加载 N 个 key」作废：续页失败时屏幕上那批键名是真的读到的。
    if (!more) { rKeys.value = []; rFailed.value = e.message || 'key 扫描失败'; }
    msg.error(e.message);
  } finally {
    rBusy.value = false;
  }
}
async function inspectKey(k: string) {
  const seq = ++keySeq;
  if (rDetail.value?.key !== k) rDetail.value = null;
  rDetailBusy.value = true;
  rDetailFailed.value = '';
  try {
    const d = await api.redisKey(k);
    if (seq !== keySeq) return;
    rDetail.value = d;
  } catch (e: any) {
    if (seq !== keySeq) return;
    rDetail.value = null;
    rDetailFailed.value = e.message || '读取失败';
  } finally {
    if (seq === keySeq) rDetailBusy.value = false;
  }
}
function refreshDetail() {
  if (rDetail.value?.key) void inspectKey(rDetail.value.key);
}
async function delKeys(keys: string[]) {
  // 批量删 key 是唯一不可撤销的操作：连点会发两次 DEL，第二次报「已删除 0 个 key」，
  // 让人怀疑第一次是不是也没删掉。用 rBusy 之外的独立标志——删除进行中时扫描按钮也该置灰。
  if (deletingKeys.value || rBusy.value) return;
  deletingKeys.value = true;
  try {
    const r = await api.redisDel(keys);
    msg.success(`已删除 ${r.deleted} 个 key`);
    rSel.value = [];
    if (rDetail.value && keys.includes(rDetail.value.key)) rDetail.value = null;
    await scanKeys(false);
  } catch (e: any) {
    msg.error(e.message);
  } finally {
    deletingKeys.value = false;
  }
}
</script>

<template>
  <div>
    <PageHeader title="数据库" sub="管理 PostgreSQL 数据库、角色和密码，执行 SQL 或浏览 Redis 键值。">
      <template #actions>
        <NButton size="small" tertiary :loading="loading" :icon="ico('RefreshOutline')" @click="load">刷新</NButton>
      </template>
    </PageHeader>

    <NCard size="small" :content-style="{ padding: '0' }">
      <!-- show:lazy：五个标签各有一张大表，进页就全挂载等于一次性建五份 DOM；没点开的标签等点击时再挂。 -->
      <NTabs type="line" animated :tabs-padding="16" pane-style="padding: var(--space-4)">
        <NTabPane key="pg" name="pg" tab="PostgreSQL" display-directive="show:lazy">
          <NSpace vertical size="medium">
            <NSpace justify="space-between" align="center" style="width: 100%">
              <span class="section-title"><NIcon :component="icons.ServerOutline" :size="16" color="var(--cp-text-dim)" /> 数据库列表</span>
              <NSpace :size="8">
                <NButton v-if="isAdmin" size="small" type="primary" :icon="ico('AddOutline')" @click="showDb = true">新建数据库</NButton>
              </NSpace>
            </NSpace>
            <!-- 两个列表同屏，这里不用 --table-h 撑满视口（角色表已有 320 固定上限），保持自然高度 -->
            <NDataTable size="small" :bordered="false" :loading="loading" :columns="dbColsV" :data="Array.isArray(dbs) ? dbs : []" :row-key="(r: any) => r.name" :scroll-x="'auto'">
              <template #empty><EmptyBox :text="loading ? '正在读取数据库…' : dbError ? '数据库列表读取失败' : '暂无数据库'" :hint="!loading ? dbError : ''" /></template>
            </NDataTable>

            <NSpace justify="space-between" align="center" style="width: 100%; margin-top: var(--space-2)">
              <span class="section-title"><NIcon :component="icons.KeyOutline" :size="16" color="var(--cp-text-dim)" /> 用户与角色</span>
              <NButton v-if="isAdmin" size="small" :icon="ico('AddOutline')" @click="showRole = true">新建用户</NButton>
            </NSpace>
            <NDataTable size="small" :bordered="false" :loading="loading" :columns="roleColsV" :data="Array.isArray(roles) ? roles : []" :row-key="(r: any) => r.name" :max-height="320" :scroll-x="'auto'">
              <template #empty><EmptyBox :text="loading ? '正在读取角色…' : rolesError ? '角色列表读取失败' : '暂无角色'" :hint="!loading ? rolesError : ''" /></template>
            </NDataTable>
          </NSpace>
        </NTabPane>

        <NTabPane v-if="isAdmin" key="sql" name="sql" tab="SQL 控制台" display-directive="show:lazy">
          <NSpace vertical :size="12" style="width: 100%">
            <NSpace align="center" :size="8">
              <NText depth="3" style="font-size: var(--fs-xs)">执行库</NText>
              <NSelect v-model:value="sqlDb" :options="sqlOptions" size="small" style="width: 200px; max-width: 100%" placeholder="选择数据库" aria-label="SQL 执行的数据库" />
            </NSpace>
            <NInput
              v-model:value="sql" type="textarea" :autosize="{ minRows: 4, maxRows: 9 }"
              placeholder="SELECT * FROM some_table LIMIT 20;"
              :input-props="{ class: 'mono', 'aria-label': 'SQL 语句', style: 'font-size: var(--fs-sm)' }"
              @keydown.ctrl.enter="runSql"
            />
            <div class="db-tools">
              <NButton type="primary" class="cp-press" :loading="sqlBusy" :disabled="sqlBusy || !sql.trim()" :icon="ico('PlayOutline')" @click="runSql">执行</NButton>
              <span class="db-note"><kbd>Ctrl</kbd> + <kbd>Enter</kbd> 执行</span>
              <span class="db-note">将以超级用户 postgres 在 {{ sqlDb || 'postgres' }} 中执行，请谨慎操作。</span>
            </div>
            <div class="log-view" style="max-height: 380px" role="region" aria-live="polite" aria-label="SQL 执行结果">{{ sqlOut || '结果将显示在这里…' }}</div>
          </NSpace>
        </NTabPane>

        <NTabPane key="browse" name="browse" tab="PG 数据浏览" display-directive="show:lazy">
          <NSpace vertical :size="12">
            <div class="db-tools">
              <span class="db-note">数据库</span>
              <NSelect v-model:value="brDb" :options="dbOptions" size="small" style="width: 200px; max-width: 100%" placeholder="选择数据库" aria-label="浏览的数据库" @update:value="loadTables" />
              <span v-if="brDb && !tablesBusy" class="db-note" role="status">{{ tablesCountText }}</span>
            </div>
            <NDataTable v-if="!curTable" size="small" :bordered="false" :columns="browseCols" :data="tables" :loading="tablesBusy" :row-key="(r: any) => `${r.schema}.${r.name}`" class="cp-tbl tbl-dbs-browse" max-height="var(--table-h)" :scroll-x="'auto'">
              <template #empty>
                <EmptyBox v-if="!brDb && dbError" text="数据库列表读取失败" :hint="dbError" />
                <EmptyBox v-else :text="brDb ? (tablesBusy ? '正在读取表清单…' : (tablesFailed ? unknownNote('表清单', tablesFailed) : '这个库里没有表')) : '先选择一个数据库'">
                  <NButton v-if="tablesFailed" size="small" tertiary @click="loadTables">重试</NButton>
                </EmptyBox>
              </template>
            </NDataTable>
            <template v-else>
              <div class="db-tools">
                <NButton size="small" tertiary :icon="ico('ArrowBackOutline')" @click="leaveTable">表列表</NButton>
                <span class="table-name">{{ curTable.schema }}.{{ curTable.name }}</span>
                <NButton size="small" tertiary :icon="ico('RefreshOutline')" :loading="tBusy" @click="loadTableData">刷新</NButton>
                <NButton v-if="isAdmin" size="small" type="primary" :icon="ico('AddOutline')" :disabled="tBusy || !!tFailed || !tColMeta.length" @click="openRow(null, true)">新增行</NButton>
              </div>
              <div v-if="tRows.length || tTotal > tSize" class="db-tools table-pages">
                <span v-if="tRows.length" class="db-note">{{ rowsCountText }} · 点击任意行{{ isAdmin ? '查看或编辑' : '查看详情' }}</span>
                <NPagination v-if="tTotal > tSize" v-model:page="tPage" :simple="compactPages" :page-count="Math.ceil(tTotal / tSize)" :page-size="tSize" size="small" :show-quick-jumper="false" @update:page="onPage" />
              </div>
              <NDataTable size="small" :bordered="false" :columns="dataCols" :data="tRows" :loading="tBusy" class="cp-tbl tbl-dbs-data" :max-height="'var(--table-h)'" :row-key="(r: any) => r._ctid" :row-props="rowProps" :scroll-x="'auto'">
                <template #empty>
                  <EmptyBox v-if="tBusy" text="正在读取表数据…" />
                  <EmptyBox v-else :text="tFailed ? unknownNote('表数据', tFailed) : '这张表没有数据'" />
                </template>
              </NDataTable>
            </template>
          </NSpace>
        </NTabPane>

        <NTabPane key="rbr" name="rbr" tab="Redis 浏览器" display-directive="show:lazy">
          <NSpace vertical :size="12">
            <div class="db-tools">
              <NInput v-model:value="rPattern" size="small" placeholder="匹配模式，如 cache:*" class="pattern" :disabled="deletingKeys || rBusy" :input-props="{ 'aria-label': 'Redis key 匹配模式', class: 'mono' }" @keyup.enter="scanKeys(false)" />
              <NButton size="small" type="primary" :loading="rBusy" :disabled="rBusy || deletingKeys" :icon="ico('SearchOutline')" @click="scanKeys(false)">扫描</NButton>
              <NButton v-if="rCursor !== '0' && !patternChanged" size="small" tertiary :loading="rBusy" :disabled="deletingKeys" :icon="ico('RefreshCircleOutline')" @click="scanKeys(true)">加载更多</NButton>
              <span v-if="patternChanged" class="db-note" role="status">匹配模式已更改，请重新扫描。</span>
              <span v-else-if="scannedPattern !== null && !rBusy && !rFailed" class="db-note" role="status">{{ keysCountText }}</span>
              <NPopconfirm v-if="isAdmin && rSel.length" @positive-click="delKeys(rSel)">
                <template #trigger>
                  <NButton size="small" tertiary type="error" :loading="deletingKeys" :disabled="deletingKeys || rBusy || patternChanged" :icon="ico('TrashOutline')">删除选中（{{ rSel.length }}）</NButton>
                </template>
                删除这 {{ rSel.length }} 个 key？UNLINK 异步回收，不可恢复。
              </NPopconfirm>
            </div>
            <div class="rbr-flex">
              <div class="rk-list">
                <NDataTable
                  size="small" :bordered="false"
                  :columns="keyColsV"
                  :data="rKeys.map((k) => ({ k }))"
                  :row-key="(r: any) => r.k"
                  v-model:checked-row-keys="rSel"
                  :loading="rBusy"
                  :row-props="keyRowProps"
                  :row-class-name="(r: any) => (r.k === rDetail?.key ? 'row-active' : '')"
                  :max-height="380"
                  :scroll-x="'auto'"
                >
                  <template #empty>
                    <EmptyBox v-if="rBusy" text="正在扫描…" />
                    <EmptyBox v-else-if="scannedPattern === null" text="输入匹配模式后点击“扫描”" hint="使用 * 匹配所有键。" />
                    <EmptyBox v-else-if="rFailed" text="Redis 扫描失败" :hint="rFailed" />
                    <EmptyBox v-else-if="rCursor !== '0'" text="本批次未找到匹配的键" hint="点击“加载更多”继续扫描。" />
                    <EmptyBox v-else text="没有匹配的键" hint="更换匹配模式后重新扫描。" />
                  </template>
                </NDataTable>
              </div>
              <RedisKeyPanel
                v-if="rDetail" :key="rDetail.key" :detail="rDetail" :reading="rDetailBusy"
                @refresh="refreshDetail" @deleted="(k: string) => delKeys([k])"
              />
              <NSkeleton v-else-if="rDetailBusy" height="220px" class="cp-shimmer" style="flex: 1 1 340px; border-radius: var(--radius-lg)" />
              <EmptyBox v-else-if="rDetailFailed" class="rk-detail" text="键详情读取失败" :hint="rDetailFailed" />
              <div v-else-if="rKeys.length" class="rk-hint">
                <NIcon :component="icons.EyeOutline" :size="16" color="var(--cp-text-mute)" />
                <span>选择一个键查看详情</span>
              </div>
            </div>
          </NSpace>
        </NTabPane>

        <NTabPane key="redis" name="redis" tab="Redis" display-directive="show:lazy">
          <EmptyBox v-if="redis?.error" :text="`Redis 连接失败：${redis.error}`" />
          <template v-else-if="redis">
            <!-- 手机档两列小卡各 ~150px，「standalone / 面板密码」这类组合值被折得没法读；
                 ≤640px（默认档）收成一列。 -->
            <NGrid cols="1 s:2 m:4" :x-gap="16" :y-gap="16" responsive="screen" item-responsive>
              <NGridItem span="1 s:1 m:1"><NCard size="small" class="rstat"><div class="rk">版本</div><div class="rv">{{ redis.info?.redis_version || '—' }}</div></NCard></NGridItem>
              <NGridItem span="1 s:1 m:1"><NCard size="small" class="rstat"><div class="rk">运行模式</div><div class="rv">{{ redis.info?.redis_mode || '—' }} / {{ redis.authed ? '面板密码' : 'redis.conf' }}</div></NCard></NGridItem>
              <NGridItem span="1 s:1 m:1"><NCard size="small" class="rstat"><div class="rk">连接客户端</div><div class="rv">{{ redis.info?.connected_clients ?? '—' }}</div></NCard></NGridItem>
              <NGridItem span="1 s:1 m:1"><NCard size="small" class="rstat"><div class="rk">Key 总数</div><div class="rv">{{ redis.dbsize ?? '—' }}</div></NCard></NGridItem>
              <NGridItem span="1 s:1 m:1"><NCard size="small" class="rstat"><div class="rk">内存占用</div><div class="rv">{{ redis.info?.used_memory_human || '—' }}</div></NCard></NGridItem>
              <NGridItem span="1 s:1 m:1"><NCard size="small" class="rstat"><div class="rk">运行时长</div><div class="rv">{{ uptimeText(redis.info) }}</div></NCard></NGridItem>
              <NGridItem span="1 s:1 m:1"><NCard size="small" class="rstat"><div class="rk">累计命令</div><div class="rv">{{ redis.info?.total_commands_processed ?? '—' }}</div></NCard></NGridItem>
              <NGridItem span="1 s:1 m:1"><NCard size="small" class="rstat"><div class="rk">命中率</div><div class="rv" :style="{ color: 'var(--cp-ok)' }">{{ hitRate() }}</div></NCard></NGridItem>
            </NGrid>
            <NSpace v-if="isAdmin" align="center" :size="12" wrap style="margin-top: var(--space-4)">
              <!-- 输入框里的 placeholder 不滚动也不换行：24 个中文字在 320px 里必然被裁成半截。
                   说明挪到框外用文字写清楚，框内只留能看全的短提示。 -->
              <NInput v-model:value="redisPass" type="password" show-password-on="click" placeholder="Redis 密码" style="width: 240px; max-width: 100%" size="small" :input-props="{ 'aria-label': 'Redis 密码' }" />
              <NButton size="small" :loading="redisSaving" :disabled="redisSaving" :icon="ico('SaveOutline')" @click="saveRedisPass">保存</NButton>
              <NText depth="3" style="font-size: var(--fs-xs)">留空保存＝清除面板密码，改回读取 redis.conf</NText>
            </NSpace>
          </template>
          <NSpace v-else vertical :size="12" style="width: 100%">
            <NSkeleton v-for="i in 4" :key="i" height="52px" class="cp-shimmer" style="border-radius: var(--radius-lg)" />
          </NSpace>
        </NTabPane>
      </NTabs>
    </NCard>

    <NModal v-model:show="showDb" preset="card" title="新建数据库" style="width: 400px; max-width: 94vw">
      <NForm label-placement="left" label-width="70">
        <NSpace vertical :size="12">
          <NFormItem label="名称"><NInput v-model:value="dbForm.name" placeholder="小写/下划线" :input-props="{ 'aria-label': '数据库名称' }" /></NFormItem>
          <NFormItem label="所有者"><NInput v-model:value="dbForm.owner" placeholder="可选，已存在的角色" :input-props="{ 'aria-label': '数据库属主角色' }" /></NFormItem>
          <NButton type="primary" block class="cp-press" :loading="pgBusy === `createDb:${dbForm.name}`" :disabled="pgBusy !== null" :icon="ico('AddOutline')" @click="createDb">创建</NButton>
        </NSpace>
      </NForm>
    </NModal>
    <NModal v-model:show="showRole" preset="card" title="新建用户" style="width: 400px; max-width: 94vw">
      <NForm label-placement="left" label-width="70">
        <NSpace vertical :size="12">
          <NFormItem label="用户名"><NInput v-model:value="roleForm.name" :input-props="{ 'aria-label': '数据库用户名' }" /></NFormItem>
          <NFormItem label="密码"><NInput v-model:value="roleForm.password" type="password" show-password-on="click" :input-props="{ 'aria-label': '数据库用户密码' }" /></NFormItem>
          <NButton type="primary" block class="cp-press" :loading="pgBusy === `createRole:${roleForm.name}`" :disabled="pgBusy !== null" :icon="ico('AddOutline')" @click="createRole">创建</NButton>
        </NSpace>
      </NForm>
    </NModal>
    <NModal v-model:show="showPwd" preset="card" :title="`重置密码 · ${pwdTarget}`" style="width: 400px; max-width: 94vw">
      <NSpace vertical :size="12">
        <NInput v-model:value="pwdValue" type="password" show-password-on="click" placeholder="新密码" :input-props="{ 'aria-label': '新密码' }" @keyup.enter="confirmPwd" />
        <NSpace justify="end">
          <NButton tertiary @click="showPwd = false">取消</NButton>
          <NButton type="primary" class="cp-press" :loading="pgBusy === `setPassword:${pwdTarget}`" :disabled="pgBusy !== null" :icon="ico('SaveOutline')" @click="confirmPwd">确认修改</NButton>
        </NSpace>
      </NSpace>
    </NModal>

    <RowEditor
      v-if="brDb && curTable" v-model:show="showRow" :db="brDb"
      :schema="curTable.schema" :table="curTable.name"
      :cols="tColMeta" :pk="tPk" :row="rowModel" :insert="rowInsert" :focus="rowFocus"
      @saved="onRowSaved"
    />
  </div>
</template>

<style scoped>
.db-tools { display: flex; flex-wrap: wrap; align-items: center; gap: var(--space-2); min-width: 0; }
.db-tools > * { max-width: 100%; }
.db-note { font-size: var(--fs-sm); color: var(--cp-text-dim); overflow-wrap: anywhere; }
.db-note kbd { font: inherit; font-family: var(--font-mono); border: 1px solid var(--cp-border); border-radius: var(--radius-sm); padding: 0 4px; }
.table-name { flex: 1 1 200px; color: var(--cp-text-strong); font: 600 var(--fs-md)/1.6 var(--font-mono); overflow-wrap: anywhere; }
.table-pages { justify-content: space-between; }
.pattern { flex: 0 1 220px; }
@media (max-width: 640px) {
  .pattern { flex: 1 1 144px; }
  .table-name { flex-basis: calc(100% - 108px); }
}
.rstat :deep(.n-card__content) { padding: var(--space-3) var(--space-4); }
.rk { font-size: var(--fs-2xs); color: var(--cp-text-mute); margin-bottom: var(--space-1); }
.rv { font-size: 20px; font-weight: 600; line-height: 1.4; color: var(--cp-text-strong); font-variant-numeric: tabular-nums; overflow-wrap: anywhere; }
/* 窄容器（侧栏展开/窗口收窄）下 key 列表与详情上下堆叠，避免横向溢出裁切 */
.rbr-flex { display: flex; flex-wrap: wrap; gap: 12px; align-items: flex-start; }
.rk-list { flex: 1 1 320px; min-width: 0; }
.rk-detail { flex: 1 1 340px; min-width: 0; }
/* 占位提示自己占住详情列的宽度：以前它是个裸 NText，被 flex 挤到容器外沿、文字裁半截 */
.rk-hint {
  flex: 1 1 340px; min-width: 0; align-self: stretch;
  display: flex; align-items: center; justify-content: center; gap: var(--space-2);
  padding: var(--space-6) var(--space-4);
  border: 1px dashed var(--cp-border, rgba(128, 128, 128, 0.28));
  border-radius: var(--radius-lg, 12px);
  color: var(--cp-text-mute); font-size: var(--fs-xs);
}
</style>
