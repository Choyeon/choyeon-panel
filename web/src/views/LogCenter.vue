<script setup lang="ts">
import { computed, h, ref, watch } from 'vue';
import {
  NAlert, NCard, NDataTable, NGrid, NGridItem, NInput, NSelect, NSpace, NTabPane, NTabs,
  NSwitch, NTag,
} from 'naive-ui';
import { NButton, SERIES_UNREADABLE_NOTE, seriesCappedNote, sourcesCappedNote, tapEllipsis } from '../ui';
import { req } from '../api';
import { icon } from '../icons';
import { fmtBytes, fmtDateTime, fmtShare } from '../composables/useFormat';
import PageHeader from '../components/PageHeader.vue';
import EmptyBox from '../components/EmptyBox.vue';
import InfoList, { type InfoItem } from '../components/InfoList.vue';
import MetricChart from '../components/MetricChart.vue';
import { useCachedFetch } from '../composables/useCachedFetch';
import { useTableHeight } from '../composables/useTableHeight';
import { useVisiblePoll } from '../composables/useVisiblePoll';

type JItem = { ts: string; unit: string; prio: number; text: string };
type JResp = { items: JItem[]; count: number; truncated: boolean };
type SFile = { i: number; label: string; kind: string; site: string };
/** 来源清单的"这是不是被截断的那一份"三个数（服务端 log_source_scan 的账）。 */
type SrcMeta = { filesCapped?: boolean; filesLimit?: number; filesListed?: number };
type NResp = { items: string[]; count: number; source: string; files: SFile[]; truncated: boolean; hint?: string; readError?: string } & SrcMeta;
type LogOpts = {
  lines_default: number; lines_max: number; ladder: number[];
  nginx_tail_bytes: number; stats_minutes: number[]; stats_days: number[];
};
type SResp = {
  hint?: string; readError?: string; files?: SFile[]; source?: string; site?: string; file?: number;
  parsed?: number; outsideWindow?: number; malformed?: number; scannedLines?: number;
  bytesRead?: number; truncatedRead?: boolean; windowMinutes?: number;
  from?: string; to?: string; bytesOut?: number; clients?: number; paths?: number;
  clientsOverflow?: number; pathsOverflow?: number;
  clientsFloored?: boolean; pathsFloored?: boolean;
  status?: Record<string, number>;
  topCodes?: { code: string; count: number }[];
  topPaths?: { path: string; count: number; bytes: number }[];
  topClients?: { key: string; count: number }[];
  methods?: { key: string; count: number }[];
  series?: { ts: number; count: number }[];
} & SrcMeta;
type DSpan = {
  pv: number; uv: number; uvFloored?: boolean; bytes: number; e4xx: number; e5xx: number;
};
type DResp = {
  hint?: string; source?: string; site?: string; file?: number;
  days?: number; anchor?: string; from?: string; prevFrom?: string;
  rows?: { date: string; pv: number; uv: number; uvFloored: boolean; bytes: number; e4xx: number; e5xx: number }[];
  current?: DSpan;
  previous?: DSpan & { days: number; partial: boolean; reason: string };
  comparable?: boolean; deltaPvPct?: number | null;
  parsed?: number; malformed?: number; outside?: number;
  scannedLines?: number; scannedFiles?: number; totalFiles?: number;
  truncatedFiles?: number; unreadableFiles?: number;
  bytesScanned?: number; diskBytes?: number; historyFrom?: string;
  series?: { name: string; gen: number; gz: boolean; bytes: number }[];
  // 世代这一层的账：`totalFiles` 是盘上真实份数，`seriesListed` 是这次翻到的份数，
  // `seriesCapped` 说两者为什么不一样，`seriesUnreadable` 说"连清单都没列出来"。
  seriesListed?: number; seriesTotal?: number; seriesLimit?: number;
  seriesCapped?: boolean; seriesUnreadable?: boolean;
} & SrcMeta;

// 各个查询可以并行返回，错误只属于发起它的那块结果。
const err = ref('');
const tailError = ref('');
const statsError = ref('');
const dailyError = ref('');
const tab = ref<'journal' | 'nginx' | 'stats'>('journal');

const LEVELS = ['emerg', 'alert', 'crit', 'err', 'warning', 'notice', 'info', 'debug'];
const PRIO_CN: Record<string, string> = {
  emerg: '紧急', alert: '警戒', crit: '关键', err: '错误', warning: '注意', notice: '通知', info: '信息', debug: '调试',
};

// limit/lines 先留 0：档位和默认行数是服务端的事（见 /system/log-options），
// 页面拿到清单再回填，避免这里抄一份和后端各说各话的数字。
const jf = ref({ unit: '', since: '30min', until: '', level: '', grep: '', limit: 0 });
const nf = ref({ file: 0, lines: 0, filter: '' });
const jResult = ref<JResp | null>(null);
const nResult = ref<NResp | null>(null);
const journalQuery = ref<typeof jf.value>();
const tailQuery = ref<typeof nf.value>();
const journalChanged = computed(() => journalQuery.value && Object.entries(journalQuery.value)
  .some(([k, v]) => jf.value[k as keyof typeof jf.value] !== v));
const tailChanged = computed(() => tailQuery.value && (tailQuery.value.file !== nf.value.file
  || tailQuery.value.lines !== nf.value.lines || tailQuery.value.filter !== nf.value.filter));
const jLoading = ref(false);
const jRefreshing = ref(false);
const nLoading = ref(false);
const follow = ref(false);
const FOLLOW_MS = 5000;
// 跟随这一档的失败单独记：err 说的是「你刚点的那次检索怎么了」，
// 后台补拉的错误顶到页面顶部横幅，会把正在看访问日志/访问统计的人
// 吓成「那一页也坏了」，而真正的跟随坏掉就埋在另一个页签底下没人看见。
const followErr = ref('');

const { anchor: tableAnchor, heightPx: tableH } = useTableHeight({ reserve: 16, min: 260 });

// unit 候选直接取自系统服务页那份列表：本机有什么 unit 由 systemd 说，前端不写死名单。
// 两份清单都是后台取的（缓存命中时不会重打），失败只会让选择器变短、不会挡检索，
// 所以它们不进 err（err 说的是"这一次检索怎么了"），而是合成一句"这一页现在是降级态"。
const { data: svcData, error: svcError } = useCachedFetch<any[]>({
  key: () => 'services:list',
  loader: () => req('/system/services'),
  maxAge: 60000,
});
const { data: logOpts, error: logOptsError } = useCachedFetch<LogOpts>({
  key: () => 'system:logopts',
  loader: () => req('/system/log-options'),
  maxAge: 300000,
});
const degraded = computed(() => {
  const parts: string[] = [];
  if (svcError.value) parts.push(`服务清单读取失败（${(svcError.value as Error).message || '请求失败'}），仍可按当前条件检索`);
  if (logOptsError.value) parts.push(`查询选项读取失败（${(logOptsError.value as Error).message || '请求失败'}），未指定的行数和时间范围使用服务端默认值`);
  return parts.join('；');
});
const unitOpts = computed(() => {
  const list = (svcData.value || []).map((s: any) => ({ label: s.unit, value: s.unit }));
  return [{ label: '全部 unit', value: '' }, ...list];
});

// 面板自身的日志是排障第一入口，但 unit 名对不上就没意义：和后端 cron_service.PANEL_SERVICE 同一个值。
const PANEL_UNIT = 'choyeon-panel.service';
const PRESETS = [
  { label: '面板最近 30 分钟', patch: { unit: PANEL_UNIT, since: '30min', until: '', level: '' } },
  { label: '面板只看错误', patch: { unit: PANEL_UNIT, since: '6h', until: '', level: 'err' } },
  { label: 'nginx 最近 1 小时', patch: { unit: 'nginx.service', since: '1h', until: '', level: 'warning' } },
];
function applyPreset(p: { patch: Record<string, string> }) {
  tab.value = 'journal';
  jf.value = { ...jf.value, ...p.patch };
  void searchJournal();
}

const nginxFileOpts = computed(() =>
  (nResult.value?.files || []).map((f) => ({ label: f.label, value: f.i }))
);

// 来源清单是不是被扫描上限截断的，只有服务端知道（它才知道自己为了省一次走盘
// 跳过了后面多少个目录）。三个页签各读自己那份响应里的标记，措辞只有一个出处。
function sourcesCapNote(d?: SrcMeta): string {
  return d && d.filesCapped ? sourcesCappedNote(Number(d.filesLimit) || 0) : '';
}
const tailCap = computed(() => sourcesCapNote(nResult.value ?? undefined));

// 「一次看多少行」由服务端给：档位、默认值、nginx 尾读的字节上限同出一个出处
// （backend/app/util.py 的 LOG_LINES_DEFAULT / HTTP_LOG_LINES_MAX 与 system.py 的 TAIL_BYTES）。
// 页面此前抄的是 200/500/1000/2000 + 默认 500 + 「512KB」，三个数字没有一个是自己算的，
// 上限一改就整体失真，而且失真很安静：下拉里那一档还在，服务端已经截断了。
// 这份清单的声明在上面（和 unit 清单一起，两份失败合成同一条降级提示）。
const ladder = computed(() => (logOpts.value?.ladder || []).filter((n) => Number.isInteger(n) && n >= 1));
const lineOpts = computed(() => ladder.value.map((n) => ({ label: `${n} 行`, value: n })));
const defaultLines = computed(() => {
  const d = Number(logOpts.value?.lines_default) || 0;
  if (ladder.value.includes(d)) return d;
  return ladder.value[0] || 0;
});
const tailKb = computed(() => Math.round(Number(logOpts.value?.nginx_tail_bytes) / 1024) || 0);
const tailNote = computed(() => {
  const only = '只读白名单目录里的 access.log / error.log（CP_LOG_ROOTS 加 CP_FILE_ROOTS，和统计页签同一份清单）。';
  return tailKb.value ? `服务端最多读末尾 ${tailKb.value}KB，且${only}` : only;
});
watch(defaultLines, (v) => {
  if (!v) return;
  if (!jf.value.limit) jf.value.limit = v;
  if (!nf.value.lines) nf.value.lines = v;
}, { immediate: true });

// 手动检索/跟随刷新共用 jResult：回车连按两次会并发两个 journalctl（每个都是
// 全量扫描），而两条响应谁先落地不可控——最后画出来的可能是上一次那条查询的结果。
// 认序号保证"最新那次请求说了算"，和被取代的旧响应不再写画面、也不再解 loading。
let journalSeq = 0;
async function searchJournal(opts: { silent?: boolean } = {}) {
  // silent：跟随模式下的定时刷新。这时候不能盖 loading 遮罩，
  // 否则每 5 秒画面闪一次，而且上一轮还没回来时不能并发再打（会互相覆盖结果）。
  if (opts.silent) {
    if (jRefreshing.value || jLoading.value) return;
    jRefreshing.value = true;
  } else {
    if (jLoading.value) return;
    jLoading.value = true;
  }
  const seq = ++journalSeq;
  if (!opts.silent) err.value = '';
  const q = new URLSearchParams();
  const query = { ...jf.value };
  Object.entries(query).forEach(([k, v]) => { if (v !== '' && v !== null) q.set(k, String(v)); });
  try {
    const r = await req(`/system/logs?${q.toString()}`, { timeout: 60000 });
    if (seq !== journalSeq) return;
    jResult.value = r;
    journalQuery.value = query;
    err.value = '';
    followErr.value = '';
  } catch (e: any) {
    if (seq !== journalSeq) return;
    if (opts.silent) followErr.value = e.message || String(e);
    else { err.value = e.message || String(e); followErr.value = ''; }
    if (!opts.silent) jResult.value = null;
  } finally {
    if (seq === journalSeq) {
      jLoading.value = false;
      jRefreshing.value = false;
    }
  }
}

// 跟随用轮询而不是 SSE：SSE 那条 -f 流是全量转发、不按关键词/级别过滤，
// 挂着不动就占一个 journalctl 进程；轮询复用同一个检索接口，条件所见即所得。
// 标签页隐藏时由 useVisiblePoll 挂起，回到前台立刻补一次，不会错过最新几行。
const followPoll = useVisiblePoll(() => { void searchJournal({ silent: true }); }, FOLLOW_MS);
// 跟随只在系统日志页签跑：NTabPane 的 display-directive="show:lazy" 让切走的页签继续挂着，
// 定时器照旧每 5 秒 fork 一个 journalctl——人在访问统计那一页，机器在为看不见的页签采样。
watch(tab, (t) => {
  if (t !== 'journal') followPoll.stop();
  else if (follow.value) followPoll.start();
});
function toggleFollow(v: boolean) {
  follow.value = v;
  followPoll.stop();
  if (!v) return;
  void searchJournal({ silent: true });
  followPoll.start();
}

async function tailNginx() {
  if (nLoading.value) return;
  nLoading.value = true;
  tailError.value = '';
  const query = { ...nf.value };
  const q = new URLSearchParams({ file: String(query.file), lines: String(query.lines) });
  if (query.filter) q.set('filter', query.filter);
  try {
    nResult.value = await req(`/system/nginx-log?${q.toString()}`, { timeout: 60000 });
    tailQuery.value = query;
  } catch (e: any) {
    tailError.value = e.message || String(e);
  } finally {
    nLoading.value = false;
  }
}

// —— 访问统计（只读：一次有界尾读 + 内存聚合，服务端不返回原始日志行）——
const sf = ref({ file: 0, minutes: 0 });
const sResult = ref<SResp | null>(null);
const sLoading = ref(false);
const showScope = ref(false);

// 下拉只列"能统计的"来源：序号空间与尾读页签是同一份（服务端那份排序稳定的列表），
// 但错误日志没有请求行，选它只能得到一个 400。
const statsFileOpts = computed(() => (sResult.value?.files || [])
  .filter((f) => f.kind === 'access')
  .map((f) => ({ label: f.label, value: f.i })));

// 窗口档位来自 /system/log-options（后端 access_stats.WINDOW_LADDER），页面不抄数字：
// 抄一份 15/30/60 就会在上限改动后安静失真——下拉里还有 24 小时，服务端已经截到 720。
const minuteLadder = computed(() =>
  (logOpts.value?.stats_minutes || []).filter((n) => Number.isInteger(n) && n >= 1));
const minuteOpts = computed(() => minuteLadder.value.map((n) => ({
  label: n % 60 === 0 ? `${n / 60} 小时` : `${n} 分钟`,
  value: n,
})));
const defaultMinutes = computed(() => minuteLadder.value.find((n) => n === 60) || minuteLadder.value[0] || 0);
watch(defaultMinutes, (v) => { if (v && !sf.value.minutes) sf.value.minutes = v; }, { immediate: true });
const statsChanged = computed(() => {
  const d = sResult.value;
  return d && ((d.file != null && d.file !== sf.value.file)
    || (d.windowMinutes != null && sf.value.minutes > 0 && d.windowMinutes !== sf.value.minutes));
});
// 范围受限时保留完整说明，避免窄屏把“仅统计部分请求”折叠掉。
const limitedScope = computed(() => {
  const d = sResult.value;
  return !!(d?.truncatedRead || d?.malformed || d?.filesCapped || d?.clientsFloored
    || d?.clientsOverflow || d?.pathsFloored || d?.pathsOverflow);
});

// 同一次统计只允许一份在路上：连点两下会并发两次全量尾读，而先回来的那个
// 会盖掉后回来的那个（和 journal 那条同一个病），所以认序号。
let statsSeq = 0;
async function runStats() {
  if (sLoading.value) return;
  sLoading.value = true;
  const seq = ++statsSeq;
  statsError.value = '';
  const q = new URLSearchParams();
  // 第一枪不带 file：让服务端挑一个「能统计的」来源并回写序号。
  // 写死 0 的话，撞上排序靠前的 error.log 就是「点了统计却报错」。
  if (typeof sResult.value?.file === 'number') q.set('file', String(sf.value.file));
  if (sf.value.minutes) q.set('minutes', String(sf.value.minutes));
  try {
    const r: SResp = await req(`/system/nginx-stats?${q.toString()}`, { timeout: 60000 });
    if (seq !== statsSeq) return;
    sResult.value = r;
    if (typeof r.file === 'number') sf.value.file = r.file;
  } catch (e: any) {
    if (seq !== statsSeq) return;
    statsError.value = e.message || String(e);
  } finally {
    if (seq === statsSeq) sLoading.value = false;
  }
}

// 进页签自动跑一次：这一页没有"还没查"和"查了是空"两种状态的区别，
// 留白只会让人以为统计坏了（和访问日志页签要手点不一样，那边一次尾读几十行是有代价的）。
watch(tab, (t) => { if (t === 'stats' && !sResult.value && !sLoading.value) void runStats(); });

const STATUS_CN: Record<string, string> = {
  '0xx': '无效/其他', '1xx': '信息 1xx', '2xx': '成功 2xx',
  '3xx': '重定向 3xx', '4xx': '客户端 4xx', '5xx': '服务端 5xx',
};
// 类别由服务端给（0xx-5xx 全量），页面只负责排序与配色，不再抄一份键名。
const statusRows = computed(() => {
  const total = sResult.value?.parsed || 0;
  return Object.entries(sResult.value?.status || {})
    .filter(([, n]) => n > 0)
    .sort((a, b) => b[1] - a[1])
    .map(([k, n]) => ({
      k, label: STATUS_CN[k] || k, n, pct: fmtShare(n, total),
      width: total >= n ? (n / total) * 100 : 0,
    }));
});
function statusColor(k: string) {
  if (k === '5xx') return 'var(--cp-err)';
  if (k === '4xx') return 'var(--cp-warn)';
  if (k === '2xx') return 'var(--cp-ok)';
  return 'var(--cp-text-mute)';
}

// 曲线刻度按 UTC 标：from/to 与窗口边界在服务端就是 UTC，
// 用浏览器时区画横轴会让「16:00 那一分钟」在两个时区的屏幕上指不同的请求。
const utcHM = (ts: number) => new Date(ts * 1000).toISOString().slice(11, 16);
const statXs = computed(() => (sResult.value?.series || []).map((p) => utcHM(p.ts)));
const statChart = computed(() => [{
  name: '请求数',
  color: '--cp-brand',
  data: (sResult.value?.series || []).map((p) => p.count),
  area: true,
  straight: true,
}]);

const statsInfo = computed<InfoItem[]>(() => {
  const d = sResult.value;
  if (!d || !d.source) return [];
  const rows: InfoItem[] = [
    { k: '来源', v: d.source, mono: true },
    { k: '站点', v: d.site || '—' },
    { k: '窗口（UTC）', v: `${fmtDateTime(d.from)} → ${fmtDateTime(d.to)} · ${d.windowMinutes} 分钟` },
    {
      k: '扫描范围',
      v: `${d.scannedLines} 行 · ${fmtBytes(d.bytesRead)}${d.truncatedRead ? '（仅读取尾部）' : ''}`,
    },
  ];
  if (d.outsideWindow) rows.push({ k: '窗口外', v: `${d.outsideWindow} 行未计入统计` });
  if (d.clientsFloored || d.clientsOverflow) rows.push({
    k: '客户端上限',
    v: `客户端数为下限${d.clientsOverflow ? `，另有 ${d.clientsOverflow} 次请求的客户端没单独计数` : ''}`,
  });
  if (d.filesCapped) rows.push({ k: '来源清单', v: sourcesCappedNote(Number(d.filesLimit) || 0) });
  if (d.malformed) rows.push({ k: '解析失败', v: `${d.malformed} 行不符合 common/combined 格式或缺少有效时间戳` });
  if (d.pathsOverflow) rows.push({ k: '路径溢出', v: `${d.pathsOverflow} 次请求的路径没进键表（已并入榜单的「…其他」）` });
  if (d.pathsFloored) rows.push({ k: '唯一路径', v: `记满 ${d.paths} 个就停止计数，实际更多` });
  return rows;
});

// —— 按天流量与环比（读 logrotate 轮替出来的世代，比分钟窗口重，所以这一步要人点）——
const df = ref({ days: 0 });
const dResult = ref<DResp | null>(null);
const dLoading = ref(false);

// 天数档位同样来自 /system/log-options（后端 access_stats.DAY_LADDER）。这里抄一份 3/7/14/30
// 的后果和分钟窗口那版一样：服务端把上限放宽后，下拉里还是老档位，而校验早已放行。
const dayLadder = computed(() => (logOpts.value?.stats_days || []).filter((n) => Number.isInteger(n) && n >= 1));
const dayOpts = computed(() => dayLadder.value.map((n) => ({ label: `${n} 天`, value: n })));
const defaultDays = computed(() => dayLadder.value.find((n) => n === 7) || dayLadder.value[0] || 0);
watch(defaultDays, (v) => { if (v && !df.value.days) df.value.days = v; }, { immediate: true });

// 分钟统计和按天共用服务端那份清单（同一个序号空间），所以"有没有可统计的来源"也只认一次：
// 按天按钮在跑过一次分钟统计（哪怕答案是"白名单里没有访问日志"）之前是灰的，
// 灰的原因是还不知道有哪些来源，而不是按天这个功能坏了。
const hasAccessSource = computed(() => (sResult.value?.files || []).some((f) => f.kind === 'access'));

// 一次按天回看最多读 31 份世代（含解压），比分钟窗口的单份尾读重得多，
// 所以并发同样认序号：连点两下会打两份全量扫描，而先回来的会盖掉后回来的。
let dailySeq = 0;
async function runDaily() {
  if (dLoading.value) return;
  dLoading.value = true;
  const seq = ++dailySeq;
  dailyError.value = '';
  const q = new URLSearchParams();
  // 序号空间与分钟窗口是同一份（服务端 _pick_access_source），所以这里直接跟随下拉当前选的号；
  // 一次统计都没跑过时不带 file，交给服务端挑一个「能统计的」来源。
  if (typeof sResult.value?.file === 'number') q.set('file', String(sf.value.file));
  if (df.value.days) q.set('days', String(df.value.days));
  try {
    const r: DResp = await req(`/system/nginx-daily?${q.toString()}`, { timeout: 120000 });
    if (seq !== dailySeq) return;
    dResult.value = r;
  } catch (e: any) {
    if (seq !== dailySeq) return;
    dailyError.value = e.message || String(e);
  } finally {
    if (seq === dailySeq) dLoading.value = false;
  }
}

// 环比的判词只照抄服务端给的 `comparable` 与 `previous.reason`：
// 「上一周期读满了吗」是扫描侧的事实，页面拿 rows 自己拼只会拼出一个假的涨跌。
const dailyVerdict = computed(() => {
  const d = dResult.value;
  if (!d || !d.current || !d.source) return null;
  if (d.comparable && d.deltaPvPct != null && Number.isFinite(d.deltaPvPct)) {
    const pct = d.deltaPvPct;
    const dir = pct > 0 ? '上升' : pct < 0 ? '下降' : '持平';
    return {
      tone: pct > 0 ? 'up' : pct < 0 ? 'down' : 'flat',
      text: `截至 ${d.anchor} 的 ${d.days} 天内共 ${d.current.pv} 次请求，较上一周期（${d.previous?.pv ?? '—'} 次）${dir}${pct === 0 ? '' : ` ${Math.abs(pct)}%`}`,
    };
  }
  const reason = d.previous?.reason;
  let why = '没有可用的对比数据';
  if (reason === 'unreadable') why = SERIES_UNREADABLE_NOTE;
  else if (reason === 'no-data') why = '未读到带有效时间戳的请求';
  else if (reason === 'clipped') why = '部分日志未完整读取，请查看下方扫描范围';
  else if (reason === 'history') why = `日志最早到 ${d.historyFrom || '—'}，上一周期只有 ${d.previous?.days ?? 0} 天记录`;
  else if (reason === 'full' && d.previous?.pv === 0) why = '上一周期的请求数为 0';
  return { tone: 'none', text: `不做环比，${why}` };
});

// 换了下拉但没重取：这张表还是上一个来源的数字，得说清楚，不能让它顶着新选择的标题装作刚算过。
const dailyStale = computed(() => {
  const d = dResult.value;
  if (!d) return '';
  const sameFile = d.file === sf.value.file || d.file == null;
  const sameDays = d.days === df.value.days || d.days == null || !df.value.days;
  return sameFile && sameDays ? '' : '来源或天数已更改，以下为上次结果。点击“按天回看”更新。';
});

const dailyInfo = computed<InfoItem[]>(() => {
  const d = dResult.value;
  if (!d || !d.source) return [];
  const rows: InfoItem[] = [
    { k: '来源', v: d.source, mono: true },
    { k: '站点', v: d.site || '—' },
  ];
  if (d.current && d.anchor) rows.push(
    { k: '区间', v: `${d.days} 天 · ${d.from} → ${d.anchor}` },
    { k: '请求数', v: `${d.current.pv} 次` },
    { k: '独立客户端', v: `${d.current.uv} 个${d.current.uvFloored ? '（已达计数上限）' : ''}` },
    { k: '出站流量', v: fmtBytes(d.current.bytes) },
    { k: '4xx / 5xx', v: `${d.current.e4xx} / ${d.current.e5xx}` },
  );
  if (!d.seriesUnreadable) rows.push({
    k: '扫描范围',
    v: `${d.scannedFiles ?? 0}/${d.totalFiles ?? 0} 份日志 · ${d.scannedLines ?? 0} 行`
      + `（共 ${fmtBytes(d.diskBytes)}）${d.historyFrom ? `，最早到 ${d.historyFrom}` : ''}`,
  });
  if (d.truncatedFiles) rows.push({ k: '部分读取', v: `${d.truncatedFiles} 份超过读取上限，仅统计已读部分` });
  if (d.unreadableFiles) rows.push({ k: '读取失败', v: `${d.unreadableFiles} 份日志未计入统计` });
  // 「列不出清单」和「清单到顶」是两种不完整：前者一份都没看到，后者看到的是被削短的一段。
  if (d.seriesUnreadable) rows.push({ k: '世代清单', v: SERIES_UNREADABLE_NOTE });
  else if (d.seriesCapped) {
    rows.push({ k: '世代清单', v: seriesCappedNote(Number(d.seriesListed) || 0,
      Number(d.seriesTotal) || 0, Number(d.seriesLimit) || 0) });
  }
  if (d.filesCapped) rows.push({ k: '来源清单', v: sourcesCappedNote(Number(d.filesLimit) || 0) });
  if (d.outside) rows.push({ k: '窗口外', v: `${d.outside} 行比日历天窗口更早，未计入` });
  if (d.malformed) rows.push({ k: '解析失败', v: `${d.malformed} 行不符合 common/combined 格式或缺少有效时间戳` });
  return rows;
});

type DRow = NonNullable<DResp['rows']>[number];
const dailyXs = computed(() => (dResult.value?.rows || []).map((r) => r.date.slice(5)));
const dailyChart = computed(() => {
  const rows = dResult.value?.rows || [];
  return [
    { name: '请求数', color: '--cp-brand', data: rows.map((r) => r.pv), area: true, straight: true },
    { name: '独立客户端', color: '--cp-ok', data: rows.map((r) => r.uv), axis: 1, thin: true },
  ];
});
const dCols: any[] = [
  { title: '日期', key: 'date', minWidth: 96, render: (r: DRow) => h('span', { class: 'mono-dim' }, r.date) },
  { title: '请求', key: 'pv', width: 76, align: 'right' },
  {
    // 封顶那天如实写「2000+」：写成 2000 会让人以为客户端数刚好摸到上限。
    title: '独立客户端', key: 'uv', width: 100, align: 'right',
    render: (r: DRow) => (r.uvFloored ? `${r.uv}+` : String(r.uv)),
  },
  { title: '下行', key: 'bytes', width: 92, align: 'right', render: (r: DRow) => fmtBytes(r.bytes) },
  { title: '4xx', key: 'e4xx', width: 66, align: 'right' },
  { title: '5xx', key: 'e5xx', width: 66, align: 'right' },
];

const pCols: any[] = [
  {
    title: '路径（不含查询串）', key: 'path', minWidth: 200, ellipsis: tapEllipsis,
    render: (r: { path: string }) => h('span', { class: 'mono-dim', title: r.path }, r.path),
  },
  { title: '次数', key: 'count', width: 74, align: 'right' },
  { title: '字节', key: 'bytes', width: 92, align: 'right', render: (r: { bytes: number }) => fmtBytes(r.bytes) },
];
const cCols: any[] = [
  {
    title: '客户端', key: 'key', minWidth: 130, ellipsis: tapEllipsis,
    render: (r: { key: string }) => h('span', { class: 'mono-dim', title: r.key }, r.key),
  },
  { title: '次数', key: 'count', width: 74, align: 'right' },
];

// 命中高亮只做纯文本切分：日志内容里可能带 < > 与口令片段，走 v-html 既不安全也没必要。
function highlight(line: string, needle: string) {
  const k = (needle || '').trim().toLowerCase();
  if (!k) return line;
  const out: any[] = [];
  const low = line.toLowerCase();
  let i = 0;
  let guard = 0;
  while (i < line.length && guard < 400) {
    const at = low.indexOf(k, i);
    if (at < 0) break;
    guard++;
    if (at > i) out.push(line.slice(i, at));
    out.push(h('mark', { class: 'lg-hit' }, line.slice(at, at + k.length)));
    i = at + k.length;
  }
  out.push(line.slice(i));
  return out;
}

function prioTag(p: number) {
  // journal 的 PRIORITY 就是 syslog 级别数字（0 最严重）；解析不出来的按未知处理，不猜。
  const name = ['emerg', 'alert', 'crit', 'err', 'warning', 'notice', 'info', 'debug'][p];
  const label = name ? PRIO_CN[name] : '未知';
  const type = p < 0 ? 'default' : p <= 3 ? 'error' : p === 4 ? 'warning' : 'success';
  return h(NTag, { size: 'tiny', bordered: false, type: type as any }, { default: () => label });
}

const jCols: any[] = [
  // 后端 _journal_items 用 time.localtime 格式化，和下方 since/until 的「按服务器本地时区解析」
  // 是同一套口径；这里如果只写「时间」，用户会拿它和审计页的 UTC 列对表。
  { title: '时间（本地）', key: 'ts', width: 158, render: (r: JItem) => h('span', { class: 'mono-dim', title: r.ts }, r.ts || '—') },
  {
    title: '来源', key: 'unit', width: 180,
    render: (r: JItem) => h('span', { class: 'mono-dim cp-break', style: { fontSize: 'var(--fs-xs)' } }, r.unit || '—'),
  },
  { title: '级别', key: 'prio', width: 78, render: (r: JItem) => prioTag(r.prio) },
  {
    title: '内容', key: 'text', minWidth: 420,
    render: (r: JItem) => h('span', { class: 'mono lg-text' }, highlight(r.text, journalQuery.value?.grep || '')),
  },
];

const nCols: any[] = [
  {
    title: '日志行', key: 'line', minWidth: 900,
    render: (r: { line: string }) => h('span', { class: 'mono lg-text' }, highlight(r.line, tailQuery.value?.filter || '')),
  },
];

// 虚拟滚动要求稳定 row-key：journal 行本身没有 id，同一份结果里序号是稳定的，
// 用数组下标当 key 会让滚动时行内容错位复用。
const jRows = computed(() => (jResult.value?.items || []).map((it, i) => ({ ...it, i })));
const nRows = computed(() => (nResult.value?.items || []).map((line, i) => ({ i, line })));

// 空表格里那一格写什么：读不到、没命中、还没读，是三件事，写成一句就有一句是谎话。
// "这段日志里没有命中行"尤其不能顶替"读不到"——它会把权限问题说成日志内容问题。
const nEmptyText = computed(() => {
  if (nLoading.value) return '正在读取日志…';
  if (tailError.value) return '日志读取失败，请重新读取';
  if (nResult.value?.readError) return '这个来源读不到，请检查日志路径和读取权限。';
  if (nResult.value?.hint) return '暂无可读的日志来源';
  if (nResult.value) return '没有匹配的日志，试试更换过滤词或增加行数。';
  return '点击“读取末尾”查看日志';
});
</script>

<template>
  <div>
    <PageHeader title="日志中心" sub="只读查询系统与网站日志，按时段统计访问量。" />

    <NAlert v-if="degraded" type="warning" :bordered="false" size="small" role="status" style="margin-bottom: var(--space-3)">{{ degraded }}</NAlert>

    <!-- 懒挂载属于各个面板。给每页独立的 key，避免同位置的筛选控件沿用另一页的事件。 -->
    <NTabs v-model:value="tab" type="line" size="small" class="lg-tabs">
      <NTabPane key="journal" name="journal" tab="系统日志检索" display-directive="show:lazy">
        <NAlert v-if="err" type="error" :bordered="false" size="small" role="alert">检索失败。{{ err }}</NAlert>
        <div class="log-filters">
          <NSelect
            :value="jf.unit" size="small" style="width: 210px; max-width: 100%" filterable aria-label="按 unit 过滤"
            :options="unitOpts" placeholder="全部 unit"
            @update:value="(v: string) => { jf.unit = v; }"
          />
          <NInput :value="jf.since" size="small" style="width: 152px; max-width: 100%" placeholder="起始 30min/6h" :input-props="{ 'aria-label': '起始时间' }" @update:value="(v: string) => { jf.since = v; }" />
          <NInput :value="jf.until" size="small" style="width: 152px; max-width: 100%" placeholder="结束（留空=现在）" :input-props="{ 'aria-label': '结束时间' }" @update:value="(v: string) => { jf.until = v; }" />
          <NSelect
            :value="jf.level" size="small" style="width: 132px; max-width: 100%" clearable aria-label="按级别过滤" placeholder="全部级别"
            :options="LEVELS.map((l) => ({ label: `${PRIO_CN[l] || l} (${l})`, value: l }))"
            @update:value="(v: string) => { jf.level = v || ''; }"
          />
          <NInput :value="jf.grep" size="small" style="width: 220px; max-width: 100%" placeholder="正则关键词" title="支持 PCRE 正则表达式" :input-props="{ 'aria-label': '关键词' }" @update:value="(v: string) => { jf.grep = v; }" @keyup.enter="searchJournal()" />
          <NSelect
            :value="jf.limit || null" size="small" style="width: 122px; max-width: 100%" aria-label="返回行数"
            :options="lineOpts" placeholder="行数"
            @update:value="(v: number) => { jf.limit = v; }"
          />
          <NButton size="small" type="primary" :loading="jLoading || jRefreshing" :disabled="jLoading" :icon="icon('SearchOutline', 16)" @click="searchJournal()">检索</NButton>
          <span class="lg-follow">
            <NSwitch size="small" :value="follow" aria-label="跟随最新日志" @update:value="toggleFollow" />
            <span>跟随最新日志，每 {{ FOLLOW_MS / 1000 }} 秒刷新</span>
          </span>
          <NAlert v-if="followErr" type="warning" :bordered="false" size="small" style="width: 100%">
            跟随的这一轮没取回日志（{{ followErr }}）。{{ jResult ? '保留上次结果。' : '' }}{{ follow ? '将自动重试。' : '已停止跟随。' }}
          </NAlert>
        </div>
        <div class="lg-presets" role="group" aria-label="快捷检索">
          <NButton v-for="p in PRESETS" :key="p.label" size="small" tertiary :disabled="jLoading" @click="applyPreset(p)">{{ p.label }}</NButton>
        </div>
        <div v-if="jResult && journalChanged && !jLoading" class="lg-notice" role="status">检索条件已更改，以下为上次结果。</div>
        <div v-if="jResult" class="cp-help" style="margin-bottom: var(--space-2)">
          命中 {{ jResult.count }} 行{{ jResult.truncated ? '（已达上限，仅显示最近的记录）' : '' }} · 按服务器本地时间查询，支持 30min、6h、2d 或完整日期时间。
        </div>
        <NDataTable
          ref="tableAnchor"
          :columns="jCols" :data="jRows" size="small" :bordered="false" :loading="jLoading"
          :scroll-x="'auto'" :max-height="tableH" :virtual-scroll="true"
          :row-key="(r: any) => r.i"
        >
          <template #empty>
            <EmptyBox v-if="!jLoading" :text="jResult ? '未找到匹配的记录，试试放宽时间范围或去掉关键词。' : (err || followErr ? '日志读取失败，请重新检索' : '设置条件后点击“检索”')" />
          </template>
        </NDataTable>
      </NTabPane>

      <NTabPane key="nginx" name="nginx" tab="访问/错误日志" display-directive="show:lazy">
        <div class="log-filters">
          <!-- 两个下拉的初值都是 0，而 0 在没有对应选项时会被 naive 直接画成"0"：
               候选文件还没取、行数清单还没回来时，框里是一个孤零零的数字而不是提示语。
               文件那个 0 是合法序号（第一个候选），所以要按"有没有候选"判，不能按真假判。 -->
          <NSelect
            :value="nginxFileOpts.length ? nf.file : null" size="small" style="width: 260px; max-width: 100%" :options="nginxFileOpts" :disabled="!nginxFileOpts.length"
            filterable placeholder="读取后可选择日志文件" aria-label="日志文件"
            @update:value="(v: number) => { nf.file = v; }"
          />
          <NInput :value="nf.filter" size="small" style="width: 220px; max-width: 100%" placeholder="过滤词" title="按子串匹配，忽略大小写" :input-props="{ 'aria-label': '过滤词' }" @update:value="(v: string) => { nf.filter = v; }" @keyup.enter="tailNginx" />
          <NSelect
            :value="nf.lines || null" size="small" style="width: 122px; max-width: 100%" aria-label="尾读行数"
            :options="lineOpts" placeholder="行数"
            @update:value="(v: number) => { nf.lines = v; }"
          />
          <NButton size="small" type="primary" :loading="nLoading" :disabled="nLoading" :icon="icon('SearchOutline', 16)" @click="tailNginx">读取末尾</NButton>
        </div>
        <NAlert v-if="tailError" type="error" :bordered="false" size="small" role="alert">
          读取失败。{{ nResult ? '以下为上次结果。' : '' }}{{ tailError }}
        </NAlert>
        <div v-else-if="tailChanged && !nLoading" class="lg-notice" role="status">条件已更改，点击“读取末尾”更新结果。</div>
        <NAlert v-if="nResult?.readError" type="warning" :bordered="false" size="small">{{ nResult.source }}：{{ nResult.readError }}</NAlert>
        <NAlert v-else-if="nResult?.hint" type="info" :bordered="false" size="small">{{ nResult.hint }}</NAlert>
        <div v-else-if="nResult" class="cp-help" style="margin-bottom: var(--space-2)">
          {{ nResult.source }} · 返回 {{ nResult.count }} 行{{ nResult.truncated ? '（已到上限）' : '' }}；
          {{ tailNote }}
        </div>
        <!-- 清单触顶说的是"下拉框外还有别的日志"，与这一份读得动读不动无关，所以单独一条 -->
        <NAlert v-if="tailCap" type="warning" :bordered="false" size="small" style="margin-bottom: var(--space-2)">{{ tailCap }}</NAlert>
        <NDataTable
          :columns="nCols" :data="nRows" size="small" :bordered="false" :loading="nLoading"
          :scroll-x="'auto'" :max-height="tableH" :virtual-scroll="true" class="cp-tbl tbl-log"
          :row-key="(r: { i: number }) => r.i"
        >
          <template #empty><EmptyBox :text="nEmptyText" /></template>
        </NDataTable>
      </NTabPane>

      <NTabPane key="stats" name="stats" tab="访问统计" display-directive="show:lazy">
        <div class="log-filters">
          <NSelect
            :value="statsFileOpts.length ? sf.file : null" size="small" style="width: 260px; max-width: 100%"
            :options="statsFileOpts" :disabled="sLoading || !statsFileOpts.length" filterable
            placeholder="统计后可选择来源" aria-label="统计来源"
            @update:value="(v: number) => { sf.file = v; }"
          />
          <NSelect
            :value="sf.minutes || null" size="small" style="width: 132px; max-width: 100%"
            :options="minuteOpts" :disabled="sLoading" placeholder="时间窗口" aria-label="统计窗口"
            @update:value="(v: number) => { sf.minutes = v; }"
          />
          <NButton size="small" type="primary" :loading="sLoading" :disabled="sLoading" :icon="icon('SearchOutline', 16)" @click="runStats">统计</NButton>
          <span class="lg-note">仅返回汇总数据，原始请求行留在服务器上。</span>
        </div>

        <NAlert v-if="statsError" type="error" :bordered="false" size="small" role="alert">
          统计失败。{{ sResult ? '以下为上次结果。' : '' }}{{ statsError }}
        </NAlert>
        <div v-else-if="sLoading" class="lg-notice" role="status">{{ sResult ? '正在更新统计，以下为上次结果…' : '正在统计访问日志…' }}</div>
        <div v-else-if="statsChanged" class="lg-notice" role="status">来源或时间窗口已更改，以下为上次结果。点击“统计”更新。</div>
        <NAlert v-if="sResult?.readError" type="warning" :bordered="false" size="small">{{ sResult.source }}：{{ sResult.readError }}</NAlert>
        <NAlert v-else-if="sResult?.hint" type="info" :bordered="false" size="small">{{ sResult.hint }}</NAlert>

        <template v-else-if="sResult">
          <div v-if="!sResult.parsed" class="cp-help" style="margin-bottom: var(--space-3)">
            该时段未解析到请求，请检查 access.log 格式或扩大时间窗口。
          </div>
          <div class="lg-overview">
            <NCard size="small">
              <template #header><span class="section-title">访问概况</span></template>
              <dl class="lg-summary">
                <div><dt>请求数</dt><dd>{{ sResult.parsed ?? '—' }}</dd></div>
                <div><dt>独立客户端</dt><dd>{{ sResult.clients ?? '—' }}{{ sResult.clientsFloored ? '+' : '' }}</dd></div>
                <div><dt>出站流量</dt><dd>{{ fmtBytes(sResult.bytesOut) }}</dd></div>
              </dl>
              <button v-if="!limitedScope" type="button" class="lg-scope-toggle"
                      aria-controls="lg-scope" :aria-expanded="showScope" @click="showScope = !showScope">
                <span class="cp-break">{{ sResult.source }} · {{ sResult.windowMinutes }} 分钟</span>
                <span>{{ showScope ? '收起' : '统计口径' }}</span>
              </button>
              <InfoList id="lg-scope" :class="{ 'lg-scope-compact': !limitedScope && !showScope }" :items="statsInfo" />
            </NCard>
            <NCard size="small">
              <template #header><span class="section-title">状态码分布</span></template>
              <div v-if="!statusRows.length" class="cp-help">该时段没有可统计的响应。</div>
              <template v-else>
                <div class="ls-distribution">
                  <div v-for="row in statusRows" :key="row.k" class="ls-row">
                    <span>{{ row.label }}</span>
                    <span class="ls-bar" aria-hidden="true"><i v-if="row.width" :style="{ width: row.width + '%', background: statusColor(row.k) }" /></span>
                    <span class="ls-n">{{ row.n }}</span>
                    <span class="ls-pct" :class="{ 'is-error': row.k === '5xx' }">{{ row.pct }}</span>
                  </div>
                </div>
                <div v-if="sResult.topCodes?.length" class="ls-detail">
                  <span>状态码</span>
                  <span v-for="c in sResult.topCodes" :key="c.code">{{ c.code }} <b>{{ c.count }}</b></span>
                </div>
                <div v-if="sResult.methods?.length" class="ls-detail">
                  <span>请求方法</span>
                  <span v-for="m in sResult.methods" :key="m.key">{{ m.key }} <b>{{ m.count }}</b></span>
                </div>
              </template>
            </NCard>
          </div>

          <NCard size="small" style="margin-bottom: var(--space-4)">
            <template #header><span class="section-title">每分钟请求数（UTC）</span></template>
            <MetricChart v-if="statXs.length" :xs="statXs" :series="statChart" height="clamp(200px, 28vh, 320px)" :loading="sLoading" />
            <EmptyBox v-else text="该时段暂无请求趋势" />
          </NCard>

          <NGrid cols="1 m:2" :x-gap="16" :y-gap="16" responsive="screen" item-responsive>
            <NGridItem span="1 m:1">
              <NCard size="small">
                <template #header><span class="section-title">访问路径排行</span></template>
                <NDataTable
                  :columns="pCols" :data="sResult.topPaths || []" size="small" :bordered="false"
                  :scroll-x="'auto'" :max-height="tableH"
                >
                  <template #empty><EmptyBox text="这个窗口里没有请求行" /></template>
                </NDataTable>
              </NCard>
            </NGridItem>
            <NGridItem span="1 m:1">
              <NCard size="small">
                <template #header><span class="section-title">客户端排行</span></template>
                <NDataTable
                  :columns="cCols" :data="sResult.topClients || []" size="small" :bordered="false"
                  :scroll-x="'auto'" :max-height="tableH"
                >
                  <template #empty><EmptyBox text="这个窗口里没有请求行" /></template>
                </NDataTable>
              </NCard>
            </NGridItem>
          </NGrid>
        </template>

        <NCard size="small" class="lg-daily">
          <template #header><span class="section-title">按天流量与环比</span></template>
          <NSpace :size="8" wrap align="center" style="margin-bottom: var(--space-3)">
            <NSelect
              :value="df.days || null" size="small" style="width: 104px; max-width: 100%"
              :options="dayOpts" placeholder="天数" aria-label="回看天数"
              @update:value="(v: number) => { df.days = v; }"
            />
            <NButton
              size="small" :loading="dLoading" :disabled="dLoading || !hasAccessSource"
              :icon="icon('SearchOutline', 16)" @click="runDaily"
            >按天回看</NButton>
            <span class="lg-note">
              {{ hasAccessSource
                ? '手动读取轮换日志（含 .gz），可能需要一些时间。'
                : '请先通过“统计”获取可用的访问日志。' }}
            </span>
          </NSpace>

          <NAlert v-if="dailyError" type="error" :bordered="false" size="small" role="alert">
            按天回看失败。{{ dResult ? '以下为上次结果。' : '' }}{{ dailyError }}
          </NAlert>
          <div v-else-if="dLoading" class="lg-notice" role="status">{{ dResult ? '正在更新，以下为上次结果…' : '正在读取历史日志…' }}</div>
          <div v-else-if="dailyStale" class="lg-notice" role="status">{{ dailyStale }}</div>
          <NAlert v-if="dResult?.hint" type="info" :bordered="false" size="small">{{ dResult.hint }}</NAlert>
          <template v-else-if="dResult && dResult.source">
            <div v-if="dailyVerdict" class="lg-verdict" :class="`t-${dailyVerdict.tone}`">
              {{ dailyVerdict.text }}
            </div>
            <NGrid cols="1 m:2" :x-gap="16" :y-gap="16" responsive="screen" item-responsive>
              <NGridItem span="1 m:1">
                <div class="lg-sub">回看口径</div>
                <InfoList :items="dailyInfo" />
              </NGridItem>
              <NGridItem span="1 m:1">
                <div class="lg-sub">按天请求数与独立客户端</div>
                <MetricChart v-if="dailyXs.length" :xs="dailyXs" :series="dailyChart" height="224px" :loading="dLoading" legend />
                <EmptyBox v-else text="暂无可绘制的按天数据" />
              </NGridItem>
            </NGrid>
            <div class="lg-sub" style="margin-top: var(--space-4)">按天明细</div>
            <NDataTable
              :columns="dCols" :data="dResult.rows || []" size="small" :bordered="false"
              :scroll-x="'auto'" :max-height="tableH" :row-key="(r: { date: string }) => r.date"
            >
              <template #empty>
                <EmptyBox :text="dResult.seriesUnreadable
                  ? '历史日志清单读取失败，无法确认访问量'
                  : '未找到该时段的有效记录'" />
              </template>
            </NDataTable>
          </template>
          <EmptyBox v-else-if="!dLoading && !dailyError && hasAccessSource" text="选择来源与天数后点击“按天回看”" />
        </NCard>
      </NTabPane>
    </NTabs>
  </div>
</template>

<style scoped>
.log-filters { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin-bottom: var(--space-3); }
@media (max-width: 640px) {
  .log-filters > :deep(.n-input), .log-filters > :deep(.n-select) { flex: 1 1 126px; min-width: 0; }
  .log-filters > :deep(.n-select:first-child) { flex-basis: 100%; }
}
.lg-tabs :deep(.n-tabs-nav) { margin-bottom: var(--space-3); }
.lg-follow, .lg-presets { display: flex; align-items: center; gap: var(--space-2); }
.lg-presets { flex-wrap: wrap; margin-bottom: var(--space-3); }
.lg-follow, .lg-note { font-size: var(--fs-sm); color: var(--cp-text-dim); }
.lg-tabs :deep(.n-alert), .lg-notice { margin-bottom: var(--space-3); overflow-wrap: anywhere; }
.lg-notice { font-size: var(--fs-sm); color: var(--cp-warn); }
.lg-overview {
  display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 344px), 1fr));
  gap: var(--space-4); margin-bottom: var(--space-4);
}
.lg-summary {
  display: flex; flex-wrap: wrap; gap: var(--space-2); justify-content: space-between;
  margin: 0 0 var(--space-2); padding-bottom: var(--space-3); border-bottom: 1px solid var(--cp-line);
}
.lg-summary dt { font-size: var(--fs-xs); color: var(--cp-text-dim); }
.lg-summary dd {
  font-size: clamp(16px, 2vw, 20px); font-weight: 600; margin: 0;
  font-variant-numeric: tabular-nums; color: var(--cp-text-strong);
}
.lg-overview :deep(.info-v), .lg-daily :deep(.info-v) { display: block; overflow-wrap: anywhere; }
.lg-scope-toggle { display: none; }
@media (max-width: 640px) {
  .lg-overview .lg-scope-compact { display: none; }
  .lg-scope-toggle {
    display: flex; justify-content: space-between; align-items: center; gap: var(--space-2);
    width: 100%; min-height: 44px; border: 0; background: transparent; padding: 0;
    color: var(--cp-text-dim); text-align: start; font: inherit; font-size: var(--fs-xs); cursor: pointer;
  }
  .lg-scope-toggle > :last-child { flex-shrink: 0; color: var(--cp-brand); }
  .lg-scope-toggle:focus-visible { outline: 2px solid var(--cp-brand); outline-offset: 2px; }
  .lg-summary { margin-bottom: 0; }
}
/* h() 生成的单元格拿不到本组件的 data-v 作用域（scoped 纯 class 规则一条都不命中），
必须从模板上的类走 :deep。 这两条一旦失效，日志会丢掉 pre-wrap（缩进与换行被折叠成一行）、
   grep 命中也变成看不见的高亮——两个都是静默的。 */
:deep(.lg-text) { font-family: var(--font-mono); font-size: var(--fs-sm); line-height: 1.6; word-break: break-all; white-space: pre-wrap; }
:deep(.lg-hit) { background: var(--cp-code-hl); color: inherit; border-radius: 3px; padding: 0 1px; }
/* 各行共用同一条刻度，窄屏优先保留次数与精确占比。 */
.ls-distribution { display: table; width: 100%; margin-bottom: var(--space-2); }
.ls-row { display: table-row; font-size: var(--fs-sm); font-variant-numeric: tabular-nums; }
.ls-row > span { display: table-cell; vertical-align: middle; padding-block: var(--space-1); white-space: nowrap; }
.ls-bar { width: 100%; padding-inline: var(--space-3); }
.ls-bar::before { content: ''; display: block; height: 8px; border-radius: 4px; background: var(--cp-bg-soft); }
.ls-bar > i { display: block; height: 8px; min-width: 2px; margin-top: -8px; border-radius: 4px; }
.ls-n, .ls-pct { text-align: right; }
.ls-n { font-weight: 500; color: var(--cp-text-strong); }
.ls-pct { color: var(--cp-text-dim); padding-left: var(--space-3); }
.ls-pct.is-error { color: var(--cp-err); font-weight: 600; }
.ls-detail {
  display: flex; flex-wrap: wrap; gap: var(--space-1) var(--space-4); align-items: baseline;
  padding-top: var(--space-2); color: var(--cp-text-dim); font-size: var(--fs-xs); overflow-wrap: anywhere;
}
.ls-distribution + .ls-detail { border-top: 1px solid var(--cp-line); }
.ls-detail b { color: var(--cp-text-strong); margin-left: 4px; font-size: var(--fs-sm); font-weight: 500; font-variant-numeric: tabular-nums; }
@media (max-width: 480px) {
  .ls-bar { padding-inline: var(--space-2); }
  .ls-pct { padding-left: var(--space-2); }
  .lg-presets > * { flex: 1 1 auto; }
}
/* 按天回看自成一块（它读的是轮替出来的世代，代价和分钟窗口不是一个量级）。
   判词紧贴工具条：这一屏最要紧的是"比上一周期涨还是跌、还是根本没比成"，
   要人滚到表格里才发现没环比，等于把诚实的结论藏起来了。 */
.lg-daily { margin-top: var(--space-4); }
.lg-sub { font-size: var(--fs-xs); color: var(--cp-text-dim); margin-bottom: var(--space-2); }
.lg-verdict {
  margin-bottom: var(--space-4); padding-left: var(--space-3);
  border-left: 3px solid currentColor; font-size: var(--fs-md);
  font-variant-numeric: tabular-nums; overflow-wrap: anywhere;
}
.lg-verdict.t-up { color: var(--cp-brand); }
.lg-verdict.t-down { color: var(--cp-text); }
.lg-verdict.t-flat { color: var(--cp-text-dim); }
.lg-verdict.t-none { color: var(--cp-warn); }
</style>
