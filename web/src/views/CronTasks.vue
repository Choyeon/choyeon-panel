<script setup lang="ts">
import { computed, h, onMounted, ref, watch } from 'vue';
import {
  NAlert, NCard, NDataTable, NDrawer, NDrawerContent, NForm, NFormItem, NIcon, NInput, NInputNumber, NModal, NSelect, NSpace, NSwitch, NTag, NText, useMessage,
} from 'naive-ui';
import { NButton, UNKNOWN_LABEL, unknownNote, useDrawerWidth } from '../ui';
import { req, getRole } from '../api';
import { icon, icons } from '../icons';
import { useVisiblePoll } from '../composables/useVisiblePoll';
import CpToolbarCard from '../components/CpToolbarCard.vue';
import CpRowActions from '../components/CpRowActions.vue';
import ConfirmActionDialog from '../components/ConfirmActionDialog.vue';
import DescriptionsCard from '../components/DescriptionsCard.vue';
import EmptyBox from '../components/EmptyBox.vue';
import { invalidateCache, useCachedFetch } from '../composables/useCachedFetch';
import { useTableHeight } from '../composables/useTableHeight';
import { fmtDateTime } from '../composables/useFormat';

type Task = {
  id: number; name: string; expr: string; enabled: number; last_run: string; last_status: string;
  log_tail: string; cmd: string; human: string; expr_error: boolean; timer: string;
  timer_active: boolean; timer_next: string; timer_unit_state: string; argv_list: string[];
  running: boolean; last_source: string;
  // systemctl 整轮没答上来时后端给原因（退出码 + 前 80 字）；没有这个键就是真的查到了。
  systemd_unknown?: string;
};
type RunLog = { unit: string; source: string; start: string; status: string; running: boolean; log: string; systemd_unknown?: string };
type Options = {
  allowed: string[];
  presets: any[];
  units: string[];
  note: string;
  lines_min?: number;
  lines_max?: number;
  lines_default?: number;
  output_keep_bytes?: number;
};
type Preview = { expr: string; human: string; oncalendar: string | null; error: string | null };

const err = ref('');
// 写操作的成功走 toast：列表页的错误已经有 err NAlert 就地说明「错在哪」，
// 但「保存好了/这一轮跑完了/开关切了」原来只靠表格自己变，用户得盯着行才看得出动静。
const msg = useMessage();
// 后端 deps.py 对全部 MUTATION 拦 403：新建/编辑/删除/执行/启停对只读账号必然失败，
// 这些入口就不进 DOM（与 Apps / Services / Backups 同一口径）。
const isAdmin = getRole() === 'admin';
const runningId = ref<number | null>(null);
// 启用/停用是另一条独立的写路径，不能借用 runningId：那会让"正在执行"的行点不动开关，
// 而真正该互斥的连点开关照样放行。
const togglingId = ref<number | null>(null);
const saving = ref(false);
const preview = ref<Preview | null>(null);
const options = ref<Options>({ allowed: [], presets: [], units: [], note: '' });
const showForm = ref(false);
const formError = ref('');
let formSeq = 0;
const editing = ref<Task | null>(null);
const logRow = ref<Task | null>(null);
const drawerW = useDrawerWidth(0.5);
// 抽屉内容一律来自 GET /cron/{id}/log，而不是列表行里带的 log_tail：面板库里的尾巴只有
// 手动执行写得出，被定时器唤醒的那一轮在 journald 里，只读 log_tail 会把"天天在跑"显示成"从未执行"。
const logData = ref<RunLog | null>(null);
const logLoading = ref(false);
const logError = ref('');
let logSeq = 0;
// 正在跑的那一轮还没有退出码，按"执行中"显示，而不是空成"未执行"。
const logStatusText = computed(() => (logData.value?.running ? '执行中…' : logData.value?.status || '—'));

// 预设里只有 `choyeonctl logs` 带一个可调参数（尾读行数）。白名单接受
// `logs --lines N` 和 `logs --lines=N`，但 logs 后面挂第二个参数就会被拒，
// 所以这里给行单独一个数字框，而不是放进"附加参数"自由文本。
const LOGS_HEAD = 'choyeonctl logs';
// 区间、默认值、输出留存字节数都由 /cron/options 下发，前端不抄第二份常量。
// 过去这里自己写死了一份区间和默认值，比后端放行的小，于是界面拦掉了终端里能用的值；
// 帮助文案里那句留存量也是抄的，服务端改了它这里不会跟着变。
// 兜底值只在 /cron/options 还没回来时用，取后端同款。
function optNum(key: 'lines_min' | 'lines_max' | 'lines_default' | 'output_keep_bytes', fallback: number) {
  return computed(() => {
    const v = Number(options.value[key]);
    return Number.isInteger(v) && v > 0 ? v : fallback;
  });
}
const linesMin = optNum('lines_min', 1);
const linesMax = optNum('lines_max', 5000);
const linesDefault = optNum('lines_default', 200);
const keepBytes = optNum('output_keep_bytes', 4096);

const form = ref<{ name: string; expr: string; preset: number; unit: string; lines: number; raw: string[] | null; enabled: boolean }>({
  name: '', expr: '', preset: 0, unit: '', lines: linesDefault.value, raw: null, enabled: true,
});

// 列表与白名单都取一次就够（白名单只在打开表单时才用得上），但写操作后必须作废，
// 否则新建的任务要等 maxAge 才出现，人会以为没保存上。
// error 必须接住：挂载那第一次装载是 composable 自己发的，rejection 被它吞进 error ref，
// 完全不经 reload() 的那句 catch。自动刷新默认是关的，于是过去列表取不到时 err 仍是空，
// 页面把"没取到"显示成"还没有定时任务，点「新建任务」加一条"。
const { data, error: listError, loading, busy, refresh } = useCachedFetch<{ items: Task[] }>({
  key: () => 'cron:list',
  loader: () => req('/cron'),
  maxAge: 20000,
});
const listErr = computed(() => (listError.value
  ? `定时任务列表获取失败：${(listError.value as Error).message || '请求失败'}`
  : ''));
const { load: loadOptions } = useCachedFetch<Options>({
  key: () => 'cron:options',
  loader: () => req('/cron/options'),
  maxAge: 300000,
  immediate: false,
});

const rows = computed<Task[]>(() => data.value?.items ?? []);
const presetOpts = computed(() => {
  const list = (options.value.presets || []).map((p, i) => ({ label: p.label, value: i }));
  // 编辑一条对不上任何预设的任务时，下拉里要有一个能对上当前值的选项，
  // 否则 NSelect 显示空白，而 buildArgv 会拿 presets[0] 拼出一条完全不同的命令。
  if (form.value.raw) list.push({ label: '自定义命令（原样保留，不可改）', value: -1 });
  return list;
});
const unitOpts = computed(() => (options.value.units || []).map((u) => ({ label: u, value: u })));
const curPreset = computed(() => options.value.presets?.[form.value.preset]);
const isLogs = computed(() => !form.value.raw && (curPreset.value?.argv || []).slice(0, 2).join(' ') === LOGS_HEAD);
const needUnit = computed(() => !!curPreset.value?.needs_unit);

const { anchor: tableAnchor, heightPx: tableH } = useTableHeight({ reserve: 16, min: 240 });

async function reload() {
  invalidateCache('cron:list');
  // 读取失败由 listErr 展示，避免恢复后仍留下同一条写操作错误。
  return refresh().catch(() => undefined);
}

// 1Panel TableSetting 自动刷新：0/5/10/30/60/120/300s，localStorage 记忆
const AUTO_OPTS = [0, 5, 10, 30, 60, 120, 300].map((s) => ({ label: s ? `${s} 秒` : '关闭自动刷新', value: s }));
const autoSec = ref(Math.max(0, Number(localStorage.getItem('cron-auto-refresh')) || 0));
const autoPoll = useVisiblePoll(() => void reload(), autoSec.value * 1000);
watch(autoSec, (v) => { localStorage.setItem('cron-auto-refresh', String(v)); autoPoll.every(v * 1000); });
onMounted(autoPoll.start);

async function openCreate() {
  ++formSeq;
  editing.value = null;
  form.value = { name: '', expr: '0 4 * * *', preset: 0, unit: '', lines: linesDefault.value, raw: null, enabled: true };
  preview.value = null;
  showForm.value = true;
  formError.value = '';
  await ensureOptions();
}

async function ensureOptions() {
  if (options.value.presets?.length) return true;
  const seq = formSeq;
  try {
    options.value = (await loadOptions(true)) as Options;
    return true;
  } catch (e: any) {
    if (seq !== formSeq) return false;
    const message = `白名单读取失败：${e.message || String(e)}`;
    if (showForm.value) formError.value = message;
    else msg.error(message);
    return false;
  }
}

// 回填时按"预设自带的固定前缀"切分：前缀之外先是 unit（需要 unit 的预设），
// logs 预设则从 --lines 里读回行数。对不上任何预设（历史数据、或白名单收紧后的残留）
// 就进 raw 模式原样带着这条命令，而不是拿 presets[0] 去拼出一条完全不同的命令。
async function openEdit(r: Task) {
  const seq = ++formSeq;
  formError.value = '';
  if (!await ensureOptions() || seq !== formSeq) return;
  const argv = r.argv_list || [];
  const presets = options.value.presets || [];
  const idx = presets.findIndex((p: any) => (p.argv || []).join(' ') === argv.slice(0, (p.argv || []).length).join(' '));
  editing.value = r;
  showForm.value = true;
  preview.value = null;
  if (idx < 0) {
    // 原样带着这条命令，不再拿 presets[0] 去接它：以前这里会拼出
    // `choyeonctl backup run choyeonctl logs --lines 500` 这种必然被白名单拒掉的命令，
    // 用户只是想改一下执行时间。
    form.value = {
      name: r.name, expr: r.expr, preset: -1, unit: '', lines: linesDefault.value,
      raw: argv.slice(), enabled: !!r.enabled,
    };
  } else {
    const p = presets[idx];
    const base = (p.argv || []).length;
    form.value = {
      name: r.name,
      expr: r.expr,
      preset: idx,
      unit: p.needs_unit ? argv[base] || '' : '',
      lines: linesFromArgv(argv),
      raw: null,
      enabled: !!r.enabled,
    };
  }
}

/** 从 argv 里取尾读行数，`--lines N` 与 `--lines=N` 都认；没写就用 CLI 之外的面板默认值。 */
function linesFromArgv(argv: string[]): number {
  const i = argv.findIndex((a) => a === '--lines' || a.startsWith('--lines='));
  if (i < 0) return linesDefault.value;
  const raw = argv[i].includes('=') ? argv[i].split('=')[1] : argv[i + 1];
  const n = Number(String(raw ?? '').trim());
  return Number.isInteger(n) && n >= 1 && n <= linesMax.value ? n : linesDefault.value;
}

// 表达式回显是人话而不是 OnCalendar：写 cron 的人想确认的是「每周一 4 点」，
// 而不是再去查一遍 systemd 的日历语法。
// 修改表达式或关闭弹窗时，让旧预览和仍在途的响应一起失效。
watch(() => showForm.value ? form.value.expr : null, (expr, _, onCleanup) => {
  preview.value = null;
  if (!expr?.trim()) return;
  let current = true;
  const timer = window.setTimeout(async () => {
    try {
      const result = await req(`/cron/preview?expr=${encodeURIComponent(expr)}`);
      if (current) preview.value = result;
    } catch (e: any) {
      if (current) preview.value = { expr, human: '', oncalendar: null, error: e.message || String(e) };
    }
  }, 350);
  onCleanup(() => { current = false; window.clearTimeout(timer); });
});
// 选了真实预设就退出「原样保留」模式，否则 raw 会一直压着 buildArgv，
// 下拉换成什么都还是提交那条旧命令。
watch(() => form.value.preset, (v) => { if (v >= 0) form.value.raw = null; });

function buildArgv(): string[] {
  if (form.value.raw) return form.value.raw.slice();
  const p = curPreset.value || { argv: [] };
  if (isLogs.value) {
    // 只发 `--lines=N` 一个参数：白名单对 logs 只认「无参数 / --lines N / --lines=N」，
    // 再挂第二个就会被 400 拒掉，而旧写法正是在固定 --lines 200 后又追加一个 --lines。
    // 这里始终显式写出行数，不用 CLI 的 100 行默认值，保持和预设原本 200 行一致。
    return [...(p.argv || []), `--lines=${clampLines(form.value.lines)}`];
  }
  const base = [...(p.argv || [])];
  if (p.needs_unit && form.value.unit) base.push(form.value.unit);
  return base;
}

function clampLines(n: number) {
  const v = Math.floor(Number(n));
  if (!Number.isFinite(v) || v < 1) return linesDefault.value;
  return Math.min(v, linesMax.value);
}

async function save() {
  if (saving.value || !presetOpts.value.length) return;
  saving.value = true;
  formError.value = '';
  const body: any = {
    name: form.value.name.trim(),
    expr: form.value.expr.trim(),
    argv: buildArgv(),
    enabled: form.value.enabled,
  };
  try {
    if (editing.value) await req(`/cron/${editing.value.id}`, { method: 'PATCH', body, timeout: 60000 });
    else await req('/cron', { body, timeout: 60000 });
    showForm.value = false;
    msg.success(editing.value ? `任务「${body.name}」已更新` : `任务「${body.name}」已创建`);
    await reload();
  } catch (e: any) {
    formError.value = e.message || String(e);
  } finally {
    saving.value = false;
  }
}

async function runNow(r: Task) {
  // 手动执行是 POST /cron/{id}/run：连点两次就是同一任务并跑两轮，
  // 后端的重叠保护会把第二轮判成 skipped，用户看到的是「我点了两次，一次没执行」。
  if (runningId.value !== null || togglingId.value !== null || saving.value) return;
  runningId.value = r.id;
  err.value = '';
  // 这一轮最长跑到 660s：跑完直接把它塞进抽屉是设计（不必回读 journald）。但用户在这十几分钟里
  // 可能点了别的任务的「输出」（openLog 会 ++logSeq），抽屉早就换到 B 了；这一轮的迟到写入会把
  // B 的画面连标题一起换成 A。与 openLog 共用同一把 logSeq，只认领最后一次。
  const seq = ++logSeq;
  try {
    const res = await req(`/cron/${r.id}/run`, { body: {}, timeout: 660000 });
    await reload();
    // 执行结论先说清楚：这一轮到底是 ok、timeout 还是 exit N，用户点完就该知道，
    // 而不是只把输出塞进抽屉、要再点开才看得见。
    // 但「没和定时器那一轮撞上」是后端的 systemd 闸证明的：那道闸本轮读不到时不能说成确认过。
    const done = `「${r.name}」执行完成：${res?.status || '已运行'}`;
    const note = res?.systemd_unknown ? unknownNote('重叠保护', res.systemd_unknown) : '';
    if (note) msg.warning(`${done}，但${note}——定时器这一轮是否同时在跑无法确认`, { duration: 9000 });
    else if (res?.status === 'ok') msg.success(done);
    else if (res?.status) msg.error(done);
    else msg.warning(done);
    if (seq !== logSeq) return;
    // 手动这一轮由面板当场捕获输出，直接放进抽屉，不必再回读 journald（那里没有它）。
    // 开始时间取刷新后的行：run 的响应里没有它，写死空串会让抽屉显示"未执行"。
    const row = rows.value.find((i) => i.id === r.id && !listErr.value && i.last_source !== 'timer');
    logError.value = '';
    logLoading.value = false;
    logData.value = {
      unit: '', source: 'stored', start: row?.last_run || '', status: res?.status || '',
      running: false, log: res?.log || '', systemd_unknown: res?.systemd_unknown || '',
    };
    logRow.value = row || r;
  } catch (e: any) {
    if (seq !== logSeq) return;
    err.value = e.message || String(e);
  } finally {
    runningId.value = null;
  }
}

async function openLog(r: Task) {
  // 连点两行「输出」是两次并发 GET：慢的那条响应回来时抽屉标题早就换成后点的行了，
  // 原来无守卫会把 A 的日志画进标着 B 的抽屉里，而 finally 无条件熄灭 loading 更是把
  // "还在加载"的错觉固化下来——看着像 B 真的跑成了 A 那样。同款单调序号，迟到的直接丢弃。
  const seq = ++logSeq;
  logRow.value = r;
  logData.value = null;
  logLoading.value = true;
  logError.value = '';
  try {
    const data = (await req(`/cron/${r.id}/log`, { timeout: 30000 })) as RunLog;
    if (seq !== logSeq) return;
    logData.value = data;
  } catch (e: any) {
    if (seq !== logSeq) return;
    logError.value = e.message || String(e);
  } finally {
    if (seq === logSeq) logLoading.value = false;
  }
}

function closeLog() {
  ++logSeq;
  logRow.value = null;
  logData.value = null;
  logError.value = '';
  logLoading.value = false;
}

async function toggle(r: Task, val: boolean) {
  // 这一列的按钮原来只跟着 runningId（执行）走，切换启用态压根没有互斥：
  // 连点两下就是两条 PATCH，enabled 被翻回原点，而 reload 之后用户看到的是
  // "我明明点了停用，它还是启用"。systemd 侧 timer 也随之被 enable/disable 两遍。
  if (togglingId.value !== null) return;
  err.value = '';
  togglingId.value = r.id;
  try {
    await req(`/cron/${r.id}`, { method: 'PATCH', body: { enabled: val }, timeout: 60000 });
    msg.success(val ? `「${r.name}」已启用` : `「${r.name}」已停用`);
    await reload();
  } catch (e: any) {
    err.value = e.message || String(e);
    await reload();
  } finally {
    togglingId.value = null;
  }
}

const delDialog = ref<InstanceType<typeof ConfirmActionDialog> | null>(null);
function confirmDel(r: Task) {
  delDialog.value?.acceptParams({
    title: '确认删除定时任务',
    names: [r.name],
    msg: `删除后 ${r.timer} 会一起从 systemd 摘掉，操作不可撤销。`,
    api: async () => {
      await req(`/cron/${r.id}`, { method: 'DELETE', timeout: 60000 });
      await reload();
    },
    successMsg: '已删除',
  });
}

function statusTag(r: Task) {
  const s = r.last_status || '';
  // 「未执行」写在时间列，这一列只放执行器留下的结论 token（ok / timeout / exit N）。
  // 备份页与这一页是同一句话的两种说法时，读的人要先到第二页才知道"原来同一个意思"。
  if (!s) return h('span', { class: 'cell-sub' }, '—');
  const type = s === 'ok' ? 'success' : s === 'timeout' ? 'error' : 'warning';
  return h(NTag, { size: 'tiny', bordered: false, round: true, type: type as any }, { default: () => s });
}

// 1Panel cronjob 上次执行列：状态图标 + 绝对时间（无相对时间）
function lastRunCell(r: Task) {
  const s = r.last_status || '';
  const icoName = !s ? 'InformationCircleOutline' : s === 'ok' ? 'CheckmarkCircleOutline' : 'CloseCircleOutline';
  // 成功用 --cp-ok（和其它页的"正常"同源）；--cp-node 是给节点/chip 用的另一套绿，
  // 混在这里会出现"同一个意思两种绿"。
  const color = !s ? 'var(--cp-text-mute)' : s === 'ok' ? 'var(--cp-ok)' : 'var(--cp-err)';
  // 来源必须标出来：timer 那一轮的结果是 systemd 报的（退出码来自 unit），面板库里并没有这行
  const src = r.last_source === 'timer' ? '·定时' : r.last_source === 'manual' ? '·手动' : '';
  // systemctl 整轮没答上来时不许写「未执行」：定时器可能天天在跑，只是这一轮读不到。
  // 库里那次（手动跑过的）照旧显示，但 title 要补上这一侧无法核对。
  const why = r.systemd_unknown ? unknownNote('执行记录', r.systemd_unknown) : '';
  const text = r.running ? '执行中…' : r.last_run ? fmtDateTime(r.last_run) + src : (why ? UNKNOWN_LABEL : '未执行');
  return h('div', { class: 'cell-lastrun' }, [
    h(NIcon, { component: icons[icoName], size: 14, color: why && !r.last_run ? 'var(--cp-warn)' : color }),
    h('span', { class: 'mono-dim cp-prose', title: [r.last_run ? `${r.last_run} (本地)${src}` : '', why].filter(Boolean).join('；') }, text),
  ]);
}

const cols: any[] = [
  {
    title: '任务', key: 'name', minWidth: 170,
    render: (r: Task) => h('div', { class: 'cell-txt' }, [
      h('span', { class: 'cell-name', title: r.name }, r.name),
      h('span', { class: 'cell-sub mono-dim cp-break', title: r.timer || '' }, r.timer),
    ]),
  },
  {
    title: '计划', key: 'expr', minWidth: 210,
    render: (r: Task) => h('div', { class: 'cell-txt' }, [
      r.expr_error
        ? h(NTag, { size: 'tiny', bordered: false, round: true, type: 'error' }, { default: () => '表达式无法解析' })
        : h('span', { class: 'cell-name', title: `${r.expr} → ${r.human}` }, r.human || r.expr),
      h('span', { class: 'cell-sub mono-dim cp-break', title: r.expr }, r.expr),
    ]),
  },
  {
    title: '命令', key: 'cmd', minWidth: 240,
    // 命令行可能很长：这里必须 word-break，否则整列把表格撑出横向滚动，
    // 后面的状态列就看不见（这一列的文字本身也是运维信息，不做 tooltip 隐藏）。
    render: (r: Task) => h('span', { class: 'mono-dim cp-break', style: { fontSize: 'var(--fs-xs)' } }, r.cmd || '—'),
  },
  {
    // 1Panel Status operate 模式：启用/停用是可点的圆角小按钮，点击直发 PATCH
    title: '启用', key: 'enabled', width: 90,
    render: (r: Task) => isAdmin
      ? h(NButton, {
          size: 'tiny', round: true, tertiary: true, type: r.enabled ? 'success' : 'info',
          loading: togglingId.value === r.id,
          disabled: runningId.value === r.id || togglingId.value !== null,
          onClick: () => toggle(r, !r.enabled),
        }, { default: () => (r.enabled ? '启用' : '停用') })
      // 只读账号：给状态不给按钮
      : h(NTag, { size: 'small', round: true, bordered: false, type: r.enabled ? 'success' : 'default' }, { default: () => (r.enabled ? '启用' : '停用') }),
  },
  {
    title: 'Timer', key: 'timer', width: 116,
    // 颜色类只有 ok/err/warn/idle 四档（style.css 的 .st/.dot），以前写的 `run` 根本不存在，
    // 「已挂表」于是渲染成无色文字 + 一颗透明点，看起来和"没挂表"一模一样。
    // 第三档是这批补的：systemctl 没答上来时既不能点绿也不能断言「未挂表」——那是替 systemd
    // 说了一句它根本没说的话，而启用中的任务被这样标出来，管理员会去重建一个本来就在跑的表。
    render: (r: Task) => r.systemd_unknown
      ? h('span', { class: 'st warn', title: unknownNote('定时器状态', r.systemd_unknown) }, [
          h('span', { class: 'dot warn' }),
          UNKNOWN_LABEL,
        ])
      : h('span', { class: `st ${r.timer_active ? 'ok' : 'idle'}`, title: r.timer_next ? `下次：${r.timer_next}` : '下次执行时间未取到' }, [
          h('span', { class: `dot ${r.timer_active ? 'ok' : 'idle'}` }),
          r.timer_active ? '已挂表' : (r.enabled ? '未挂表' : '已停用'),
        ]),
  },
  { title: '上次执行', key: 'last_run', width: 180, render: lastRunCell },
  { title: '结果', key: 'last_status', width: 96, render: statusTag },
  {
    title: '操作', key: 'ops', width: 200, align: 'center', fixed: 'right' as const,
    render: (r: Task) => h(CpRowActions, {
      ellipsis: 3,
      // 顺序是 [执行, 输出, 编辑, 删除]：CpRowActions 平铺前 3 个、剩下的收进「更多」，
      // 删除（唯一不可逆的那个）正好落在菜单里，需要多点一下确认。
      // 「输出」不限角色：它只读。这一组接口后端本来就只给 admin（列表带完整命令行与
      // 输出），viewer 拿不到数据，所以这里的差别只在于「执行/编辑/删除」三个写操作。
      buttons: [
        ...(isAdmin ? [
          { label: runningId.value === r.id ? '执行中…' : '执行', run: () => runNow(r), disabled: runningId.value !== null || r.running },
        ] : []),
        { label: '输出', run: () => openLog(r), disabled: !r.last_run && !r.running },
        ...(isAdmin ? [
          { label: '编辑', run: () => openEdit(r) },
          { label: '删除', danger: true, run: () => confirmDel(r) },
        ] : []),
      ],
    }),
  },
];
</script>

<template>
  <div>
    <NAlert v-if="err" type="error" :bordered="false" size="small" role="alert" closable style="margin-bottom: var(--space-3)" @close="err = ''">{{ err }}</NAlert>

    <CpToolbarCard title="定时任务">
      <template #left>
        <NButton v-if="isAdmin" size="small" type="primary" :icon="icon('AddOutline', 16)" @click="openCreate">新建任务</NButton>
      </template>
      <template #right>
        <NSelect v-model:value="autoSec" :options="AUTO_OPTS" size="small" style="width: 130px; max-width: 100%" aria-label="自动刷新间隔" />
        <NButton size="small" tertiary :loading="busy" :icon="icon('RefreshOutline', 16)" @click="reload">刷新</NButton>
      </template>

      <div class="cp-context">
        {{ options.note || '定时任务以 root 直接执行固定参数，不经过 shell；不在白名单内的命令不会被保存。' }}
        systemd 定时器按计划运行任务。备份计划和保留份数在“备份”中单独管理。
      </div>

      <NAlert v-if="listErr" type="error" :bordered="false" size="small" role="alert" style="margin-bottom: var(--space-3)">
        {{ listErr }}<span v-if="rows.length">。当前显示上次读取的执行记录。</span>
      </NAlert>
      <NDataTable
        ref="tableAnchor"
        :columns="cols" :data="rows" size="small" :bordered="false" :loading="loading"
        :scroll-x="'auto'" :max-height="tableH"
        :row-key="(r: Task) => r.id"
      >
        <template #empty>
          <EmptyBox :text="loading ? '正在读取定时任务…' : listErr ? '定时任务获取失败，点上方「刷新」重试' : (isAdmin ? '暂无定时任务，可在上方新建' : '暂无定时任务')" />
        </template>
      </NDataTable>
    </CpToolbarCard>

    <NModal v-model:show="showForm" preset="card" :title="editing ? `编辑任务：${editing.name}` : '新建定时任务'" style="width: 640px; max-width: 94vw">
      <NSpace vertical :size="12">
        <NAlert v-if="formError" type="error" :bordered="false" role="alert">{{ formError }}</NAlert>
        <NForm label-placement="top" :show-feedback="false" class="cr-form">
          <NCard size="small" title="基本信息" :bordered="true">
            <NSpace :size="12" align="start" style="width: 100%">
              <NFormItem label="任务名" style="flex: 1 1 220px; min-width: 0">
                <NSpace vertical :size="2" style="width: 100%">
                  <NInput v-model:value="form.name" :disabled="!!editing" placeholder="如 daily-backup" :input-props="{ 'aria-label': '任务名' }" maxlength="39" />
                  <span class="cp-help">任务名保存后不可修改。</span>
                </NSpace>
              </NFormItem>
              <NFormItem label="启用" style="flex: 0 0 90px">
                <!-- naive 的 NFormItem label 不做 for 关联，开关自身必须带可访问名 -->
                <NSwitch v-model:value="form.enabled" size="small" aria-label="启用该定时任务" />
              </NFormItem>
            </NSpace>
          </NCard>
          <NCard size="small" title="计划" :bordered="true">
            <NFormItem label="计划表达式（分 时 日 月 周）">
              <NSpace vertical :size="4" style="width: 100%">
                <NInput v-model:value="form.expr" placeholder="0 4 * * 1" maxlength="80" />
                <span class="cp-help">支持 *、数字、a-b、列表与 /步长；星期 0=周日，不支持 @daily 这类宏。</span>
              </NSpace>
            </NFormItem>
            <div class="cr-preview" role="status">
              <template v-if="preview?.error">
                <NText type="error" style="font-size: var(--fs-xs)">{{ preview.error }}</NText>
              </template>
              <template v-else-if="preview">
                <NText style="font-size: var(--fs-sm)">{{ preview.human }}</NText>
                <NText class="mono-dim cp-break" style="font-size: var(--fs-xs)">OnCalendar: {{ preview.oncalendar || '—' }}</NText>
              </template>
              <NText v-else class="cell-sub" style="font-size: var(--fs-xs)">等待有效的计划表达式…</NText>
            </div>
          </NCard>
          <NCard size="small" title="命令" :bordered="true">
            <NFormItem label="白名单预设">
              <NSpace vertical :size="2" style="width: 100%">
                <NSelect
                  v-model:value="form.preset" :options="presetOpts"
                  :disabled="!presetOpts.length" :placeholder="formError && !presetOpts.length ? '白名单读取失败，请重新打开' : '正在读取白名单…'"
                />
                <span class="cp-help">白名单在服务端逐条校验（命令名、子命令、参数个数与取值范围），不合格会被拒绝且不会保存。</span>
              </NSpace>
            </NFormItem>
            <NFormItem v-if="form.raw" label="原命令（不在预设内）">
              <NSpace vertical :size="2" style="width: 100%">
                <span class="mono-dim cp-break">{{ form.raw.join(' ') }}</span>
                <span class="cp-help">这条任务的命令对不上当前白名单预设，保存时原样提交；改选一个预设即可换成预设命令。</span>
              </NSpace>
            </NFormItem>
            <template v-else>
              <NFormItem v-if="needUnit" label="要重启的 unit">
                <NSelect v-model:value="form.unit" :options="unitOpts" filterable placeholder="只能选面板纳管的 unit" />
              </NFormItem>
              <NFormItem v-if="isLogs" label="尾读行数">
                <NSpace vertical :size="2" style="width: 100%">
                  <NInputNumber
                    :value="form.lines" :min="linesMin" :max="linesMax" style="width: 140px; max-width: 100%"
                    aria-label="尾读行数" @update:value="(v: number | null) => { form.lines = v ?? linesDefault; }"
                  />
                  <span class="cp-help">拼成 choyeonctl logs --lines=N，取值 {{ linesMin }}-{{ linesMax }}，区间由服务端白名单下发；logs 之后不再接受其它参数，定时任务的输出服务端只保留最后 {{ keepBytes }} 字节。</span>
                </NSpace>
              </NFormItem>
            </template>
            <span class="cp-help">将执行：<span class="mono-dim cp-break">{{ buildArgv().join(' ') || '（命令不完整）' }}</span></span>
          </NCard>
        </NForm>
        <NSpace justify="end" :size="8">
          <NButton tertiary :disabled="saving" @click="showForm = false">返回</NButton>
          <NButton
            type="primary" class="cp-press" :loading="saving"
            :disabled="saving || !presetOpts.length || !form.name.trim() || !form.expr.trim() || (!!needUnit && !form.unit)"
            @click="save"
          >确定</NButton>
        </NSpace>
      </NSpace>
    </NModal>

    <NDrawer :show="!!logRow" :width="drawerW" @update:show="(v: boolean) => { if (!v) closeLog(); }">
      <NDrawerContent :title="`最近一次输出 · ${logRow?.name || ''}`" closable>
        <NSpace v-if="logRow" vertical :size="12" style="width: 100%">
          <NButton size="small" tertiary :icon="icon('RefreshOutline', 16)" :loading="logLoading" :disabled="logLoading" @click="openLog(logRow)">重新读取</NButton>
          <NAlert v-if="logError" type="error" :bordered="false" role="alert">
            <span class="cp-break">输出读取失败。{{ logError }}</span>
          </NAlert>
          <span v-else-if="logLoading" class="cp-help" role="status">正在读取执行记录…</span>
          <template v-else-if="logData">
            <DescriptionsCard
              label-width="32%"
              :items="[
                { label: '开始时间', value: logData.start ? fmtDateTime(logData.start) : (logData.systemd_unknown || logData.status || logData.running ? UNKNOWN_LABEL : '未执行') },
                { label: '状态', value: logStatusText },
                { label: '来源', value: logData?.source === 'journal' ? 'systemd timer（journald）' : logData?.source === 'stored' ? '面板手动执行记录' : '—' },
              ]"
            />
            <!-- 退到库里那一份是"退"，不是"查过了"：不说的话，界面等于把面板记的那一次
                 当成这台机器上唯一的一次，而 timer 那一轮（常常正是失败的那轮）只是读不到。 -->
            <NAlert v-if="logData?.systemd_unknown" type="warning" :bordered="false" size="small">
              {{ unknownNote('systemd 这一侧', logData.systemd_unknown) }}——这里只有面板自己那一份记录，定时器那一轮跑没跑过无法核对。
            </NAlert>
            <span class="cp-help">口令和连接串已脱敏。手动执行保留最后 {{ keepBytes }} 字节，定时执行读取 journald。</span>
            <pre class="log-view log-drawer" tabindex="0" aria-label="定时任务输出">{{ logData.log || '（无输出）' }}</pre>
          </template>
        </NSpace>
      </NDrawerContent>
    </NDrawer>

    <ConfirmActionDialog ref="delDialog" />
  </div>
</template>

<style scoped>
/* `.cell-lastrun` 现在在 style.css 里：h() 生成的单元格拿不到本组件的 data-v 作用域，
   而备份页要复用同一个形状，规则写在 scoped 块里就只有这一页能用。 */
.cr-form { display: grid; grid-template-columns: minmax(0, 1fr); gap: var(--space-3); }
.cr-preview {
  display: flex; flex-direction: column; gap: 4px; min-height: 44px;
  padding: var(--space-3); border: 1px solid var(--cp-border); border-radius: var(--radius);
  background: var(--cp-code-bg);
}
</style>
