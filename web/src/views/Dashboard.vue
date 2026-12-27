<script setup lang="ts">
import { computed, h, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useRouter } from 'vue-router';
import { NCard, NDropdown, NGrid, NGridItem, NIcon, NSelect, NSpace, NTag, NText } from 'naive-ui';
import { NButton, UNKNOWN_LABEL, bytesText, rateNum, rateText } from '../ui';
import { api, getRole, req } from '../api';
import { icons, icon } from '../icons';
import { fmtAgo, fmtBytes } from '../composables/useFormat';
import { useVisiblePoll } from '../composables/useVisiblePoll';
import EmptyBox from '../components/EmptyBox.vue';
import MetricChart from '../components/MetricChart.vue';
import StatGauge from '../components/StatGauge.vue';
import TweenNumber from '../components/TweenNumber.vue';
import InfoList, { type InfoItem } from '../components/InfoList.vue';

const router = useRouter();
const isAdmin = getRole() === 'admin';
const info = ref<any>({});
const infoError = ref('');
const stat = ref<any>({});
// /system/stats 一直失败时，四个仪表会停在「-」而旁边照样亮着脉冲绿点写「每 3 秒采样」——
// 那是把"这一轮没读到"演成"读到了但是空的"。失败要有失败的样子。
const statError = ref('');
const apps = ref<any[]>([]);
const appsError = ref('');
const failedUnits = ref<string[]>([]);
const sideError = ref('');
const sideLoading = ref(true);
const serviceCount = ref(0);
const procError = ref('');
const procLoading = ref(true);
const rtLoading = ref(true);

// 卸载后 in-flight 请求的回包一律丢弃（api 层不透传 AbortController，仓库不许改它）；
// 定时器在同一处清空，保证卸载后不再有任何新的请求发出。
let disposed = false;

function fmtUptime(s: number) {
  if (!s) return '-';
  const d = Math.floor(s / 86400), hh = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60);
  return d ? `${d}天${hh}小时` : `${hh}小时${m}分`;
}
const rateAxisFmt = (v: number) => {
  const a = Math.abs(v);
  if (a >= 1048576) return `${(v / 1048576).toFixed(1)}M`;
  if (a >= 1024) return `${Math.round(v / 1024)}K`;
  return String(Math.round(v));
};
const rateTipFmt = (v: number) => `${fmtBytes(v)}/s`;

const runningApps = computed(() => apps.value.filter((a) => a.running).length);
const hour = new Date().getHours();
const greet = hour < 6 ? '夜深了' : hour < 12 ? '早上好' : hour < 18 ? '下午好' : '晚上好';

/* ---------- 概览计数（一次请求拿齐，取代各页拉全表再数长度） ---------- */
const ov = ref<any>(null);
const ovError = ref('');
const overviewIcons: Record<string, string> = {
  '/sites': 'GlobeOutline', '/apps': 'ApplicationsOutline', '/cron': 'TimeOutline',
  '/backups': 'LayersOutline', '/alerts': 'AlertCircleOutline',
};
const ovItems = computed(() => {
  const o = ov.value;
  const list: { label: string; to: string; value: number | null; note: string; danger?: boolean }[] = [
    {
      label: '网站', to: '/sites',
      value: o ? o.sites : null,
      // sites 为 null 时后端给了 sitesReason（一般是没有 nginx），显示「—」而不是 0
      note: o ? (o.sites == null ? o.sitesReason || '未检测到站点' : 'nginx 域名数') : ovError.value || '读取中',
    },
    { label: '应用', to: '/apps', value: o?.apps ?? null, note: '已创建应用' },
    { label: '备份任务', to: '/backups', value: o?.backups ?? null, note: '启用中的计划' },
    {
      label: '未确认告警', to: '/alerts', value: o?.openAlerts ?? null,
      note: '等待处理', danger: (o?.openAlerts ?? 0) > 0,
    },
  ];
  // /cron 的每个端点服务端都是 need_admin，只读账号点了只会撞路由守卫弹回总览，
  // 所以这一格干脆不出现，而不是给个按不动的数字。
  if (isAdmin) {
    list.splice(2, 0, {
      label: '定时任务', to: '/cron',
      value: o?.cron ?? null, note: o ? `启用 ${o.cronEnabled} 个` : '启用中的计划',
    });
  }
  return list;
});

async function loadOverview() {
  try {
    const d = await req('/system/overview');
    if (disposed) return;
    ov.value = d;
    ovError.value = '';
  } catch (e: any) {
    if (disposed) return;
    ov.value = null;
    ovError.value = e?.message || '概览计数获取失败';
  }
}

/* ---------- 状态：圆环仪表 ---------- */
const num = (v: any) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const pct = (used: any, total: any) => {
  const u = num(used), t = num(total);
  return u != null && t ? Math.round((u / t) * 10000) / 100 : null;
};
const cpuVal = computed(() => num(stat.value.cpu));
const memVal = computed(() => pct(stat.value.memUsed, stat.value.memTotal));
const diskVal = computed(() => pct(stat.value.diskUsed, stat.value.diskTotal));
const cores = computed(() => num(info.value.cpuCores) ?? num(stat.value.cpuCores) ?? 0);
// 负载按「相对核数」画环：load1 = 核数即 100%，这是 1Panel 把负载放进同一排仪表的口径。
const loadVal = computed(() => {
  const l = num((stat.value.load || [])[0]);
  return l != null && cores.value ? Math.round((l / cores.value) * 10000) / 100 : null;
});
type Tone = 'brand' | 'warn' | 'err';
const TONE_COLOR: Record<Tone, string> = {
  brand: 'var(--cp-brand)', warn: 'var(--cp-warn)', err: 'var(--cp-err)',
};
/**
 * 档位只有一个判法：环的颜色、环外侧那条警戒刻度、越线后的底光全部从这里派生。
 * 再多一处比大小，就会出现「环已经红了、刻度却还画在环内」这种自相矛盾的仪表。
 */
function toneOf(v: number | null, warn: number, err: number): Tone {
  // 阈值 ≤0 一律当作"这一档没给"，不染红：载荷缺字段时宁可中性，也不要一个平白的红仪表。
  if (v == null) return 'brand';
  if (err > 0 && v >= err) return 'err';
  if (warn > 0 && v >= warn) return 'warn';
  return 'brand';
}
const loadWord = computed(() => {
  const v = loadVal.value;
  if (v == null) return rtLoading.value ? '采集中' : UNKNOWN_LABEL;
  return v < 70 ? '运行流畅' : v < 100 ? '有一定压力' : '负载偏高';
});
// 标签报「哪块盘」（挂载点），不报我们从哪个目录量到的：`/root/www/choyeon-panel/data`
// 既读不出是哪块盘，又把面板自己的安装路径摊给每个登录者。挂载表读不到时只写「磁盘」，
// 不许在没有挂载表的那一瞬间自称 `/`；量到的目录退到 note 里，悬停和读屏仍然拿得到。
const diskMount = computed(() => String(stat.value.diskMount || ''));
const diskLabel = computed(() => (diskMount.value ? `磁盘 ${diskMount.value}` : '磁盘'));

interface GaugeRow {
  key: string;
  label: string;
  percent: number | null;
  text: string;
  unit: string;
  detail: string;
  note: string;
  warn: number | null;
  crit: number | null;
}
const gaugeText = (v: number | null) => (v == null ? UNKNOWN_LABEL : String(v));
const gauges = computed(() => {
  const rows: GaugeRow[] = [
    {
      key: 'cpu', label: 'CPU', percent: cpuVal.value, text: gaugeText(cpuVal.value),
      unit: '%', detail: `${cores.value || '?'} 核`, note: '',
      warn: num(stat.value.cpuWarnPct), crit: num(stat.value.cpuCritPct),
    },
    {
      key: 'mem', label: '内存', percent: memVal.value, text: gaugeText(memVal.value),
      unit: '%', detail: `${bytesText(stat.value.memUsed)} / ${bytesText(stat.value.memTotal)}`,
      note: '',
      warn: num(stat.value.memWarnPct), crit: num(stat.value.memCritPct),
    },
    {
      key: 'load', label: '负载', percent: loadVal.value, text: loadWord.value, unit: '',
      // 首轮采样还没到货时 text 是"采集中"，detail 不能同时写 "1min 0.00"——
      // 同一格里两个互相矛盾的读数，用户会以为负载真的是 0。
      detail: stat.value.load?.length ? `1min ${Number(stat.value.load[0]).toFixed(2)}` : '1min —',
      note: '',
      // 这一格的两档是物理口径（相对核数：70% 已排队、100% 每核一个），不是设置页那条线：
      // alert_load1_x 存的是饱和之上的倍数（默认 ×2 → 环要冲到 200% 才出声），
      // 拿它当变色档位等于让负载环永远不会红。详见 alerts_service.resource_thresholds()。
      warn: 70, crit: 100,
    },
    {
      key: 'disk', label: diskLabel.value, percent: diskVal.value,
      text: gaugeText(diskVal.value),
      unit: '%', detail: `${bytesText(stat.value.diskUsed)} / ${bytesText(stat.value.diskTotal)}`,
      note: stat.value.diskPath ? `量自数据目录 ${stat.value.diskPath}` : '',
      warn: num(stat.value.diskWarnPct), crit: num(stat.value.diskCritPct),
    },
  ];
  // 判档只在 toneOf 一次，颜色和底光用的是同一个返回值——不是各自再比一遍
  return rows.map((r) => {
    const tone = toneOf(r.percent, r.warn ?? 0, r.crit ?? 0);
    return { ...r, tone, color: TONE_COLOR[tone] };
  });
});

/* ---------- 监控：网卡选择 + 流量/磁盘 IO 段选 + 拖动条曲线 ---------- */
type MonMode = 'net' | 'io';
const monMode = ref<MonMode>('net');
const ALL_NIC = '__all';
const monNic = ref(ALL_NIC);
// 每网卡速率是后端每 3s 现算的增量，历史不入库；这里在客户端攒环形缓冲，
// 一次请求都不多发，切网卡也能立刻画出各自曲线。
const MON_CAP = 240;
interface MonPoint {
  t: number;
  net: Record<string, [number | null, number | null]>;
  all: [number | null, number | null];
  ioR: number | null;
  ioW: number | null;
}
const monBuf = ref<MonPoint[]>([]);

const nicList = computed<any[]>(() => stat.value.nics || []);
const nicOpts = computed(() => [
  { label: '全部网卡', value: ALL_NIC },
  ...nicList.value.map((n: any) => ({ label: n.up ? n.name : `${n.name}（已断开）`, value: n.name })),
]);
// 网卡热插拔/重命名后原名就没了，选中项必须自己回到「全部网卡」，
// 否则曲线会静止在一条 0 线上，看着像链路断了。
watch(nicList, (list) => {
  if (monNic.value !== ALL_NIC && !list.some((n: any) => n.name === monNic.value)) monNic.value = ALL_NIC;
});

const monXs = computed(() => monBuf.value.map((p) => new Date(p.t).toLocaleTimeString()));
const monSeries = computed(() => {
  const buf = monBuf.value;
  // 1Panel 的监控曲线是**直连折线**（不平滑）：网速尖峰要能看出毛刺，平滑会把峰抹平。
  if (monMode.value === 'io') {
    return [
      { name: '读取', color: '--cp-ok', data: buf.map((p) => p.ioR), area: true, straight: true },
      { name: '写入', color: '--cp-warn', data: buf.map((p) => p.ioW), area: true, straight: true },
    ];
  }
  // 选中的网卡这一轮没有速率（例如刚启动的第一帧）时留 null，曲线在这一格断开：
  // 写成 0 会让「没测到」和「链路真的没流量」长成同一条贴底直线。
  const pick = (p: MonPoint, i: 0 | 1) => (monNic.value === ALL_NIC ? p.all[i] : p.net[monNic.value]?.[i] ?? null);
  return [
    { name: '上行', color: '--cp-ok', data: buf.map((p) => pick(p, 1)), area: true, straight: true },
    { name: '下行', color: '--cp-warn', data: buf.map((p) => pick(p, 0)), area: true, straight: true },
  ];
});
const monChips = computed(() => {
  const s = stat.value;
  // 速率格一律走 rateText：分母不成立时后端给的是 null，短名由 ui.ts 的 UNKNOWN_LABEL 给，
  // 不许 `${fmtBytes(null || 0)}/s` 把没测到印成 0 B/s。
  if (monMode.value === 'io') {
    return [
      { k: '读取', v: rateText(s.ioRead) },
      { k: '写入', v: rateText(s.ioWrite) },
    ];
  }
  const one = monNic.value === ALL_NIC ? null : nicList.value.find((n: any) => n.name === monNic.value);
  if (one) {
    return [
      { k: '上行', v: rateText(one.tx) }, { k: '下行', v: rateText(one.rx) },
      { k: '总发送', v: bytesText(one.totalTx) }, { k: '总接收', v: bytesText(one.totalRx) },
    ];
  }
  return [
    { k: '上行', v: rateText(s.netTx) }, { k: '下行', v: rateText(s.netRx) },
    { k: '总发送', v: bytesText(s.netTotalTx) }, { k: '总接收', v: bytesText(s.netTotalRx) },
  ];
});
const monNicDown = computed(() => {
  const one = monNic.value === ALL_NIC ? null : nicList.value.find((n: any) => n.name === monNic.value);
  return one && !one.up;
});

/* ---------- 实时：3s 轮询 /system/stats 的内存曲线 ---------- */
const rtHistory = computed(() => (stat.value.history || []).slice(-60));
const rtXs = computed<string[]>(() => rtHistory.value.map((x: any) => new Date(x.t).toLocaleTimeString()));
const rtSeries = computed(() => [
  { name: 'CPU %', color: '--cp-brand', data: rtHistory.value.map((x: any) => x.cpu) as (number | null)[], area: true },
  {
    name: '内存 GB', color: '--cp-ok', axis: 1,
    // memUsed 是字节，1GB = 1024*1024*1024；除以 1048576 得到的是 MB，轴上会显示"3000G"
    data: rtHistory.value.map((x: any) => Math.round((x.memUsed / 1073741824) * 10) / 10) as (number | null)[],
  },
]);

/* ---------- 系统信息 ---------- */
const sysItems = computed<InfoItem[]>(() => [
  { k: '主机名', v: info.value.hostname || '' },
  { k: '系统', v: info.value.prettyName || info.value.platform || '' },
  // 1Panel 的系统信息卡把「内核版本」单列一行；后端的 platform 就是 "Linux <release>"
  { k: '内核版本', v: String(info.value.platform || '').split(' ').slice(1).join(' ') },
  { k: '架构', v: info.value.arch || '' },
  { k: 'CPU', v: info.value.cpuModel || '', mono: false },
  { k: '核心数', v: cores.value ? String(cores.value) : '' },
  { k: '负载', v: (stat.value.load || []).map((x: number) => x.toFixed(2)).join(' / ') },
  { k: '运行时长', v: stat.value.uptime ? fmtUptime(stat.value.uptime) : '' },
  { k: '解释器', v: info.value.node || '', mono: true },
  { k: '采样方式', v: stat.value.source === 'psutil' ? 'psutil' : stat.value.source ? '/proc 直读' : '' },
]);

/* ---------- 历史：持久化行 /system/history ---------- */
const RANGES = ['1h', '6h', '24h', '7d'] as const;
type RangeKey = (typeof RANGES)[number];
const histRange = ref<RangeKey>('6h');
const hist = ref<any>(null);
const histLoading = ref(true);
const histError = ref('');
const mstat = ref<any>(null);
const mstatError = ref('');
const samplerTag = computed(() => {
  // 探针失败时不能拿上一帧的 samplerAlive 画成绿色"运行中"，也不能反过来
  // 断言"未运行"——那一刻我们对采样器一无所知，就照实说未知。
  if (mstatError.value) return { type: 'warning' as const, text: '采样器状态未知' };
  // 第一帧还没回来同样不能断言：此刻既不是"运行中"也不是"未运行"，是"还没问到"。
  if (!mstat.value) return { type: 'default' as const, text: '检查中' };
  if (mstat.value?.samplerAlive) return { type: 'success' as const, text: '采样器运行中' };
  return { type: 'warning' as const, text: '采样器未运行' };
});
let histSeq = 0;
const histPoints = computed<number>(() => hist.value?.meta?.points ?? 0);
const histEmpty = computed(() => !histError.value && !histLoading.value && histPoints.value === 0);

const histXs = computed<string[]>(() => {
  const ts: number[] = hist.value?.ts || [];
  const useDate = histRange.value === '7d';
  return ts.map((t) => {
    const d = new Date(t);
    return useDate
      ? `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, '0')}:00`
      : d.toLocaleTimeString();
  });
});
const netSeries = computed(() => [
  { name: '↓ 入向', color: '--cp-brand', data: (hist.value?.netRx || []) as (number | null)[], area: true },
  { name: '↑ 出向', color: '--cp-brand-accent', data: (hist.value?.netTx || []) as (number | null)[] },
]);
const ioSeries = computed(() => [
  { name: '读', color: '--cp-brand', data: (hist.value?.ioR || []) as (number | null)[] },
  { name: '写', color: '--cp-warn', data: (hist.value?.ioW || []) as (number | null)[] },
]);
const diskSeries = computed(() => {
  const used: (number | null)[] = hist.value?.diskUsed || [];
  const total: (number | null)[] = hist.value?.diskTotal || [];
  const data = used.map((u, i) => {
    const t = total[i];
    return u != null && t ? Math.round((u / t) * 1000) / 10 : null;
  });
  return [{ name: '使用率 %', color: '--cp-warn', data, area: true }];
});
// 历史那条线采的是同一个目录所在的那块盘，标题就报同一个名字——
// 上面仪表说 `/`、下面曲线说别的，等于一页两个口径，读的人不知道信谁。
const diskHistTitle = computed(() => `磁盘使用率（%）${diskMount.value ? ` · ${diskMount.value}` : ''}`);
const loadSeries = computed(() => [
  { name: 'load1', color: '--cp-brand-accent', data: (hist.value?.load1 || []) as (number | null)[], area: true },
  { name: '进程数', color: '--cp-text-dim', data: (hist.value?.procs || []) as (number | null)[], axis: 1 },
]);

/* ---------- 进程列表（前 10 条常显，其余折叠）/ 最近告警（诚实占位） ---------- */
const procs = ref<any[]>([]);
/* 折叠态从"完全收起来只给一行摘要"改成"默认摊开前 10 条，多的折在后面"。
   一行摘要读不出"到底哪些进程在吃 CPU"——那正是这张卡存在的理由；
   真要收起全部，页面已经有很多别的地方能收了。 */
const PROCS_FOLD = 10;
const procsOpen = ref(false);
const alertsState = ref<'loading' | 'ready' | 'absent' | 'error'>('loading');
const alertsMsg = ref('');
const openAlerts = ref<any[]>([]);
const alertTotal = ref(0);

async function tick() {
  try {
    const s = await api.stats();
    if (disposed) return;
    stat.value = s;
    statError.value = '';
    const net: Record<string, [number | null, number | null]> = {};
    for (const n of s.nics || []) net[n.name] = [rateNum(n.rx), rateNum(n.tx)];
    // 「全部网卡」这一格读后端算好的总速率，不在浏览器里把各卡再加一遍：两种算法只差
    // 舍入，而首帧各卡都是 null 时自己加会得出一个 0——那是"量不出"被加成了一条真实流量。
    const point: MonPoint = {
      t: Date.now(), net, all: [rateNum(s.netRx), rateNum(s.netTx)],
      ioR: rateNum(s.ioRead), ioW: rateNum(s.ioWrite),
    };
    monBuf.value = [...monBuf.value.slice(-(MON_CAP - 1)), point];
  } catch (e: any) {
    // 401 时 api 层已跳转登录；网络抖动等下个周期自动恢复。
    // 但不许什么都不留：这一轮失败时 stat 保持上一帧（首帧就是空对象），
    // 而旁边照样亮着脉冲绿点写「每 3 秒采样」，读起来像"采样正常、只是没负载"。
    if (!disposed) statError.value = e?.message || '状态采样获取失败';
    return;
  } finally {
    if (!disposed) rtLoading.value = false;
  }
}

// 服务端算速率靠的是"上一次采样的全局快照"（system_metrics.snapshot 的 _prev），
// 所以同一时刻只允许有一个 /system/stats 在飞：交叠的第二个请求 dt≈0，
// _rate 归零，曲线上就留下一个真实的 0 采样点并一直挂在 12 分钟窗口里，
// 网速/IO 芯片同时也会闪一下 0 B/s。tick 每 3s 发一次、请求偶尔超过 3s 就必然交叠。
let tickInflight: Promise<void> | null = null;
function tickSingleton(): Promise<void> {
  // 复用同一个 promise：手动刷新撞上轮询时不是"跳过"，而是等这一轮真正拿回数据，
  // 否则刷新按钮会秒回、画面却什么都没变。
  if (!tickInflight) {
    tickInflight = tick().finally(() => { tickInflight = null; });
  }
  return tickInflight;
}

async function loadHistory() {
  // 区间切换/30s 轮询/手动刷新会并发打同一条 history：两个请求的返回顺序没有保证，
  // 后发先至时画面就停在旧区间上（要等下一次轮询才纠正），而且 histXs 是按
  // histRange 格式化时间的，标签与数据会对不上。用自增序号只认最后一次。
  const seq = ++histSeq;
  histLoading.value = true;
  histError.value = '';
  // history 和 metrics-status 是两个不相干的请求，过去捆在一个 Promise.all 里共享同一个
  // catch：采样器状态探针（只喂右上角一行小字）失败时会把已经到手的历史曲线整段抹掉，
  // 并让四张曲线卡一起喊"历史数据获取失败"——它在指责一个其实成功了的请求。
  // allSettled 分开落账，谁失败谁自己解释。
  const [h, s] = await Promise.allSettled([
    req(`/system/history?range=${histRange.value}`),
    req('/system/metrics-status'),
  ]);
  if (disposed || seq !== histSeq) return;
  if (h.status === 'fulfilled') hist.value = h.value;
  else {
    hist.value = null;
    histError.value = h.reason?.message || '历史数据获取失败';
  }
  if (s.status === 'fulfilled') {
    mstat.value = s.value;
    mstatError.value = '';
  } else {
    mstatError.value = s.reason?.message || '采样器状态获取失败';
  }
  histLoading.value = false;
}

function pickRange(r: RangeKey) {
  if (histRange.value === r) return;
  histRange.value = r;
  loadHistory();
}

async function loadSide() {
  // 同 loadHistory：应用列表和服务列表是两张卡片，Promise.all 让 /system/services
  // 的超时把已经拿到的 apps 一起丢掉，"应用"卡片转而说「应用列表获取失败」。
  const [a, sv] = await Promise.allSettled([api.apps(), api.services()]);
  if (disposed) return;
  sideLoading.value = false;
  if (a.status === 'fulfilled') {
    apps.value = a.value;
    appsError.value = '';
  } else {
    apps.value = [];
    appsError.value = a.reason?.message || '应用列表获取失败';
  }
  if (sv.status === 'fulfilled') {
    serviceCount.value = sv.value.length;
    failedUnits.value = sv.value.filter((x: any) => x.active === 'failed').map((x: any) => x.unit);
    sideError.value = '';
  } else {
    // 拉不到就必须显式说"未知"：failedUnits 留空会被渲染成绿色"服务正常"，
    // 等于把 /system/services 的 500 或超时读成一切正常。
    failedUnits.value = [];
    sideError.value = sv.reason?.message || '服务状态获取失败';
  }
}

async function loadInfo() {
  try {
    const d = await api.info();
    if (disposed) return;
    info.value = d;
    infoError.value = '';
  } catch (e: any) {
    if (disposed) return;
    // 过去这里只有一个空 catch，hero 那行会永远停在"加载中"——一个早失败的请求
    // 装作还在飞，而且没有任何东西会再试它。
    infoError.value = e?.message || '系统信息获取失败';
  }
}

async function loadProcs() {
  try {
    // 取 50 条（后端上限）：前 10 条常显，剩下的是"可折叠的部分"，
    // 不取够的话折叠区永远是空的，这个"展开"按钮就成了摆设。
    const d = await req('/system/processes?limit=50');
    if (disposed) return;
    procs.value = d.items || [];
    procError.value = '';
  } catch (e: any) {
    if (!disposed) procError.value = e?.message || '进程列表读取失败';
  } finally {
    if (!disposed) procLoading.value = false;
  }
}

async function probeAlerts() {
  try {
    const d = await req('/alerts/open?limit=6');
    if (disposed) return;
    openAlerts.value = d.rows || [];
    alertTotal.value = Number(d.total || 0);
    alertsState.value = 'ready';
  } catch (e: any) {
    if (disposed) return;
    const m = String(e?.message || '');
    alertsState.value = /404|not found/i.test(m) ? 'absent' : 'error';
    alertsMsg.value = m;
  }
}

const refreshing = ref(false);
async function refresh() {
  refreshing.value = true;
  try {
    await Promise.all([tickSingleton(), loadHistory(), loadSide(), loadProcs(), probeAlerts(), loadOverview(), loadInfo()]);
  } finally {
    if (!disposed) refreshing.value = false;
  }
}

const appCardTitle = computed(() => (sideLoading.value || appsError.value ? '应用' : `应用（${runningApps.value}/${apps.value.length} 运行中）`));

/* 进程列表分两段：常显前 10 条，展开后露出其余（后端最多给 50 条）。
   procsOpen 控制的只是"多的那一段"，不是整张卡——整张卡现在默认就是摊开的。 */
const procsHead = computed(() => procs.value.slice(0, PROCS_FOLD));
const procsRest = computed(() => procs.value.slice(PROCS_FOLD));
const procsShown = computed(() => (procsOpen.value ? procs.value : procsHead.value));

const quickOpts = [
  ...(isAdmin ? [{ label: '打开终端', key: 'term', icon: 'TerminalOutline', to: '/terminal' }] : []),
  { label: '查看备份', key: 'bk', icon: 'TimeOutline', to: '/backups' },
  { label: '查看告警', key: 'alerts', icon: 'AlertCircleOutline', to: '/alerts' },
];
const quickMenu = quickOpts.map((o) => ({
  label: o.label,
  key: o.key,
  icon: () => h(NIcon, { component: icons[o.icon], size: 16 }),
}));
// 选项级 onClick 不在 DropdownOption 上，naive-ui 只认 NDropdown 的 :on-select。
function quickGo(key: string) {
  const to = quickOpts.find((o) => o.key === key)?.to;
  if (to) router.push(to);
}

let n = 0;
// 后台标签页继续 3s 一跳等于白跑 systemctl/journalctl 子进程，见 useVisiblePoll
const poll = useVisiblePoll(() => {
  tickSingleton();
  if (++n % 5 === 0) { loadSide(); loadProcs(); }   // 侧栏/进程 15s，随 tick 自动重试失败态
  // 主机信息只在挂载时取过一次：它平时不用轮（都是文件读），但一次失败过去就永久停在
  // "加载中"，连刷新按钮都不管它。失败态才重试，成功之后不再花这个请求。
  if (infoError.value && n % 5 === 0) loadInfo();
  // 概览"未确认告警"计数 30s 一跳，但"最近告警"列表过去只在挂载时拉过一次：
  // 挂着页面时新告警进来，计数 +1 而列表不出新行，两个口径互相打脸。同频一起刷。
  if (n % 10 === 0) { loadHistory(); loadOverview(); probeAlerts(); }
}, 3000);

onMounted(() => {
  // 挂载期全部并发取数，不再串行瀑布
  loadInfo();
  Promise.all([tickSingleton(), loadHistory(), loadSide(), loadProcs(), probeAlerts(), loadOverview()]);
  poll.start();
});

onBeforeUnmount(() => {
  disposed = true;
  poll.stop();
});
</script>

<template>
  <NSpace vertical :size="16">
    <header class="hero cp-rise">
      <div class="host-info">
        <h1>{{ greet }}，欢迎回到 choyeon panel</h1>
        <div class="hero-host">
          <NIcon :component="icons.ServerOutline" :size="16" />
          <span class="cp-prose">{{ info.hostname || '本机' }} · {{ info.prettyName || info.platform || (infoError || '加载中') }}</span>
          <span v-if="sideLoading" class="st idle">正在检查服务…</span>
          <span v-else-if="sideError || !serviceCount" class="st warn"><span class="dot warn"></span>服务状态未知</span>
          <span v-else-if="!failedUnits.length" class="st ok"><span class="dot ok"></span>服务正常</span>
          <span v-else class="st err"><span class="dot err"></span>{{ failedUnits.length }} 个服务异常</span>
        </div>
      </div>
      <div class="hero-actions">
        <NButton v-if="isAdmin" type="primary" size="small" :icon="icon('AddOutline')"
                 @click="router.push({ path: '/apps', query: { create: '1' } })">新建应用</NButton>
        <NButton v-else type="primary" size="small" @click="router.push('/apps')">查看应用</NButton>
        <NButton size="small" :loading="refreshing" :icon="icon('RefreshOutline', 16)" title="立即刷新状态" @click="refresh">刷新</NButton>
        <NDropdown trigger="click" :options="quickMenu" :on-select="quickGo">
          <NButton size="small" aria-haspopup="menu">
            快捷操作 <NIcon :component="icons.ChevronForwardOutline" class="quick-caret" :size="13" />
          </NButton>
        </NDropdown>
      </div>
    </header>

    <section class="overview cp-rise" aria-label="概览">
      <div class="ov-row">
        <router-link v-for="it in ovItems" :key="it.to" class="ov-item" :class="{ danger: it.danger }"
                     :to="it.to" :aria-label="`${it.label} ${it.value ?? '未知'}，前往${it.label}页面`">
          <span class="ov-label">
            <NIcon :component="icons[overviewIcons[it.to]]" :size="17" />{{ it.label }}
          </span>
          <span class="ov-num">
            <TweenNumber v-if="it.value != null" :value="it.value" />
            <template v-else>—</template>
          </span>
          <span v-if="!ovError" class="ov-note cp-prose">{{ ov ? it.note : '读取中' }}</span>
          <NIcon :component="icons.ChevronForwardOutline" class="ov-arrow" :size="14" aria-hidden="true" />
        </router-link>
      </div>
      <p v-if="ovError" class="ov-error cp-help-warn" role="status">概览读取失败，30 秒后自动重试。{{ ovError }}</p>
    </section>

    <div class="home-grid">
      <div class="home-main">
        <NCard size="small" class="cp-rise" style="--i:2">
          <template #header>
            <div class="cp-card-head">
              <span class="section-title">资源占用</span>
            </div>
          </template>
          <template #header-extra>
            <NText v-if="rtLoading" depth="3" class="sfoot">正在采样…</NText>
            <NText v-else-if="statError" depth="3" class="sfoot" :title="statError">
              <span class="dot err" aria-hidden="true"></span>{{ monBuf.length ? '采样中断，显示上次结果' : '采样失败，等待重试' }}
            </NText>
            <NText v-else depth="3" class="sfoot"><span class="dot ok live" aria-hidden="true"></span>每 3 秒采样</NText>
          </template>
          <div class="gauge-row">
            <StatGauge
              v-for="(g, gi) in gauges" :key="g.key" class="cp-rise" :style="`--i:${gi}`"
              :percent="g.percent" :text="g.text" :unit="g.unit" :label="g.label" :detail="g.detail"
              :color="g.color" :tone="g.tone" :warn="g.warn" :crit="g.crit" :note="g.note"
            />
          </div>
        </NCard>

        <NCard size="small" class="cp-rise" style="--i:3">
          <template #header><span class="section-title">监控</span></template>
          <template #header-extra>
            <NSpace align="center" :size="8">
              <NSelect
                v-if="monMode === 'net'"
                v-model:value="monNic" size="tiny" class="nic-select" :options="nicOpts"
                aria-label="选择网卡"
              />
              <div class="cp-seg" role="group" aria-label="监控指标">
                <button type="button" :aria-pressed="monMode === 'net'" @click="monMode = 'net'">流量</button>
                <button type="button" :aria-pressed="monMode === 'io'" @click="monMode = 'io'">磁盘 IO</button>
              </div>
            </NSpace>
          </template>
          <div class="chip-row">
            <span v-for="c in monChips" :key="c.k" class="cp-chip">{{ c.k }} <b>{{ c.v }}</b></span>
            <span v-if="monMode === 'net' && monNicDown" class="cp-chip down">{{ monNic }} 链路已断开，速率仅供占位</span>
            <span v-else-if="monMode === 'net' && !rtLoading && !statError && !nicList.length" class="cp-chip down">未识别到物理网卡</span>
          </div>
          <MetricChart
            :xs="monXs" :series="monSeries" height="clamp(220px, 30dvh, 320px)" :loading="rtLoading" :anim-key="monMode"
            :y-fmt="rateAxisFmt" :tip-fmt="rateTipFmt" y-name="( B/s )" data-zoom legend
          />
          <NText depth="3" class="chart-foot">
            实时窗口最多 {{ MON_CAP * 3 / 60 }} 分钟（{{ MON_CAP }} 个 3 秒采样点），底部滑块可框选回看。
          </NText>
        </NCard>
      </div>

      <div class="home-aside">
        <NCard size="small" class="cp-rise" style="--i:1">
          <template #header>
            <div class="cp-card-head">
              <span class="section-title">系统信息</span>
            </div>
          </template>
          <InfoList :items="sysItems" />
          <div v-if="infoError" class="cp-help">系统信息获取失败：{{ infoError }}——上面几行为空是因为没取到，不是这台机器没有该项</div>
        </NCard>

        <NCard size="small" class="cp-rise" style="--i:2">
          <template #header>
            <div class="cp-card-head">
              <span class="section-title">{{ appCardTitle }}</span>
            </div>
          </template>
          <template #header-extra>
            <NButton text type="primary" size="tiny" aria-label="查看全部应用" @click="router.push('/apps')">全部 <NIcon :component="icons.ChevronForwardOutline" /></NButton>
          </template>
          <div v-for="(a, ai) in apps.slice(0, 6)" :key="a.id" class="app-row cp-rise" :style="`--i:${ai}`" role="button" tabindex="0"
               :aria-label="`查看应用 ${a.name}`"
               @click="router.push(`/apps/${a.id}`)" @keyup.enter="router.push(`/apps/${a.id}`)" @keyup.space.prevent="router.push(`/apps/${a.id}`)">
            <NIcon :component="a.type === 'node' ? icons.LogoElectron : a.type === 'python' ? icons.LogoPython : icons.CubeOutline" :size="18" :color="a.type === 'node' ? 'var(--cp-node)' : 'var(--cp-python)'" />
            <span class="app-name cp-prose" :title="a.name">{{ a.name }}</span>
            <span class="dot" :class="a.running ? 'ok' : a.deploying ? 'warn' : 'idle'"></span>
            <NText depth="3" style="font-size: var(--fs-xs)">{{ a.running ? '运行中' : a.deploying ? '部署中' : '已停止' }}</NText>
          </div>
          <p v-if="sideLoading" class="sfoot">正在读取应用…</p>
          <EmptyBox v-else-if="!apps.length" :text="appsError ? `${appsError}，下个刷新周期自动重试` : '暂无应用'" />
        </NCard>

        <NCard size="small" class="cp-rise" style="--i:3" :class="{ 'cp-card-danger': failedUnits.length }">
          <template #header>
            <div class="cp-card-head">
              <span class="section-title">服务健康</span>
            </div>
          </template>
          <template #header-extra>
            <NButton text type="primary" size="tiny" aria-label="查看全部服务" @click="router.push('/services')">全部 <NIcon :component="icons.ChevronForwardOutline" /></NButton>
          </template>
          <p v-if="sideLoading" class="sfoot">正在检查服务…</p>
          <EmptyBox v-else-if="sideError" :text="`服务状态获取失败：${sideError}`" />
          <EmptyBox v-else-if="!serviceCount" text="暂未获取到系统服务" />
          <div v-else-if="!failedUnits.length" class="healthy">
            <NIcon :component="icons.CheckmarkCircleOutline" :size="18" />已检查 {{ serviceCount }} 个服务，未发现失败单元
          </div>
          <div v-else>
            <div v-for="u in failedUnits.slice(0, 6)" :key="u" class="app-row" role="button" tabindex="0"
                 :aria-label="`查看异常服务 ${u}`"
                 @click="router.push('/services')" @keyup.enter="router.push('/services')" @keyup.space.prevent="router.push('/services')">
              <NIcon :component="icons.AlertCircleOutline" :size="18" color="var(--cp-err)" />
              <span class="app-name cp-prose">{{ u }}</span>
              <span class="st err"><span class="dot err"></span>failed</span>
            </div>
          </div>
        </NCard>
      </div>
    </div>

    <!-- 实时：CPU + 内存双轴折线 -->
    <NCard size="small">
      <template #header><span class="section-title">实时 · CPU / 内存（3s 轮询）</span></template>
      <MetricChart :xs="rtXs" :series="rtSeries" height="220px" :loading="rtLoading"
                   :y-fmt="(v: number) => v + '%'" :y2-fmt="(v: number) => v + 'G'" />
    </NCard>

    <!-- 历史曲线（持久化行） -->
    <div class="hist-head">
      <span class="section-title">历史曲线 · 网络 / 磁盘 / 负载</span>
      <NSpace align="center" :size="8">
        <span v-if="mstat?.lastSampleTs && !mstatError" class="sfoot">最近采样 {{ new Date(mstat.lastSampleTs * 1000).toLocaleTimeString() }}</span>
        <NTag size="small" :bordered="false" :type="samplerTag.type">{{ samplerTag.text }}</NTag>
        <div class="cp-seg" role="group" aria-label="历史区间">
          <button v-for="r in RANGES" :key="r" type="button" :aria-pressed="histRange === r" @click="pickRange(r)">{{ r }}</button>
        </div>
      </NSpace>
    </div>
    <NGrid cols="1 m:2" :x-gap="16" :y-gap="16" responsive="screen" item-responsive>
      <NGridItem span="1">
        <NCard size="small">
          <template #header><span class="section-title">网络流量（bytes/s）</span></template>
          <EmptyBox v-if="histError" :text="`历史数据获取失败：${histError}，下个周期自动重试`" />
          <EmptyBox v-else-if="histEmpty" text="暂无历史数据：需采样器运行约 30 秒后出现首点" />
          <MetricChart v-else :xs="histXs" :series="netSeries" height="200px" :loading="histLoading" :anim-key="histRange"
                       :y-fmt="rateAxisFmt" :tip-fmt="rateTipFmt" data-zoom legend />
        </NCard>
      </NGridItem>
      <NGridItem span="1">
        <NCard size="small">
          <template #header><span class="section-title">{{ diskHistTitle }}</span></template>
          <EmptyBox v-if="histError" :text="`历史数据获取失败：${histError}`" />
          <EmptyBox v-else-if="histEmpty" text="暂无历史数据：等待采样器写入首点" />
          <MetricChart v-else :xs="histXs" :series="diskSeries" height="200px" :loading="histLoading" :anim-key="histRange"
                       :y-fmt="(v: number) => v + '%'" data-zoom legend />
        </NCard>
      </NGridItem>
      <NGridItem span="1">
        <NCard size="small">
          <template #header><span class="section-title">磁盘 IO（bytes/s）</span></template>
          <EmptyBox v-if="histError" :text="`历史数据获取失败：${histError}`" />
          <EmptyBox v-else-if="histEmpty" text="暂无历史数据：等待采样器写入首点" />
          <MetricChart v-else :xs="histXs" :series="ioSeries" height="200px" :loading="histLoading" :anim-key="histRange"
                       :y-fmt="rateAxisFmt" :tip-fmt="rateTipFmt" data-zoom legend />
        </NCard>
      </NGridItem>
      <NGridItem span="1">
        <NCard size="small">
          <template #header><span class="section-title">负载与进程数</span></template>
          <EmptyBox v-if="histError" :text="`历史数据获取失败：${histError}`" />
          <EmptyBox v-else-if="histEmpty" text="暂无历史数据：等待采样器写入首点" />
          <MetricChart v-else :xs="histXs" :series="loadSeries" height="200px" :loading="histLoading" :anim-key="histRange" data-zoom legend />
        </NCard>
      </NGridItem>
    </NGrid>

    <!-- 进程 Top 10 + 最近告警 -->
    <NGrid cols="1 m:2" :x-gap="16" :y-gap="16" responsive="screen" item-responsive>
      <NGridItem span="1">
        <NCard size="small">
          <template #header>
            <div class="cp-card-head">
              <span class="section-title">{{ procs.length > PROCS_FOLD ? `进程 Top ${PROCS_FOLD}` : '进程' }}</span>
            </div>
          </template>
          <template #header-extra>
            <!-- 只有真有多余进程时才给折叠入口；只有 10 条时给个点不动的"收起"是骗人的按钮 -->
            <NButton v-if="procsRest.length" text type="primary" size="tiny" :aria-expanded="procsOpen" @click="procsOpen = !procsOpen">
              {{ procsOpen ? '收起' : `展开其余 ${procsRest.length} 条` }}
              <NIcon :component="icons.ChevronForwardOutline" class="proc-chev" :style="procsOpen ? 'transform: rotate(90deg)' : ''" />
            </NButton>
          </template>
          <!-- 折叠只做进出挂载，不给它套 out-in 模式的 <Transition>：out-in 要等离场那一拍播完才挂新内容，
               而 transitionend 依赖帧调度——页面拿不到帧时列表就永远不出现（Shell.vue 也因「多等一拍」
               明确不用 out-in）。展开走 cp-rise 逐行错峰，收起瞬时，不需要戏。 -->
          <div v-if="procError" class="cp-help cp-help-warn" role="status">{{ procError }}{{ procs.length ? '，显示上次结果' : '，等待重试' }}</div>
          <div v-if="procLoading" class="sfoot">正在读取进程…</div>
          <div v-else-if="!procs.length && !procError" class="sfoot">暂无进程数据</div>
          <div v-if="procs.length">
            <div class="proc-row proc-head">
              <span>PID</span><span>进程</span><span class="proc-user">用户</span><span class="num">CPU</span><span class="num">内存</span>
            </div>
            <div v-for="(p, pi) in procsShown" :key="p.pid" class="proc-row cp-rise" :style="`--i:${pi}`">
              <span class="proc-pid">{{ p.pid }}</span>
              <span class="proc-name cp-break">{{ p.name }}</span>
              <span class="proc-user">{{ p.user }}</span>
              <span class="num">{{ p.cpu }}%</span>
              <span class="num">{{ p.memMb }} MB</span>
            </div>
          </div>
        </NCard>
      </NGridItem>
      <NGridItem span="1">
        <NCard size="small">
          <template #header>
            <div class="cp-card-head">
              <NSpace align="center" :size="8" :wrap="false">
                <span class="section-title">最近告警</span>
                <NTag size="tiny" :bordered="false" :type="alertsState === 'ready' ? 'success' : alertsState === 'error' ? 'warning' : 'default'">
                  {{ alertsState === 'ready' ? '正常读取' : alertsState === 'absent' ? '接口缺失' : alertsState === 'error' ? '获取失败' : '检查中' }}
                </NTag>
              </NSpace>
            </div>
          </template>
          <template #header-extra>
            <NButton text type="primary" size="tiny" aria-label="前往告警中心" @click="router.push('/alerts')">告警中心 <NIcon :component="icons.ChevronForwardOutline" /></NButton>
          </template>
          <EmptyBox v-if="alertsState === 'absent'" text="当前服务端暂不支持查看未确认告警" />
          <EmptyBox v-else-if="alertsState === 'error'" :text="`未确认告警获取失败：${alertsMsg}`" />
          <EmptyBox v-else-if="alertsState === 'loading'" text="正在读取未确认告警…" />
          <template v-else>
            <div v-for="(a, ai) in openAlerts" :key="a.id" class="alert-row cp-rise" :style="`--i:${ai}`" :title="a.message">
              <span class="dot" :class="a.level === 'crit' ? 'err' : a.level === 'warn' ? 'warn' : 'ok'"></span>
              <span class="alert-msg cp-prose">{{ a.message }}</span>
              <NText depth="3" class="alert-ts">{{ fmtAgo(a.ts) }}</NText>
            </div>
            <EmptyBox v-if="!openAlerts.length" text="没有未确认告警" />
            <NText v-if="alertTotal > openAlerts.length" depth="3" class="alert-more">
              另有 {{ alertTotal - openAlerts.length }} 条未确认，去告警中心查看
            </NText>
          </template>
        </NCard>
      </NGridItem>
    </NGrid>
  </NSpace>
</template>

<style scoped>
.hero, .hero-host, .hero-actions, .healthy {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--space-2);
}
.hero { justify-content: space-between; gap: var(--space-4); }
.host-info { min-width: 0; }
.hero h1 { margin: 0; font-size: 23px; line-height: 1.4; font-weight: 650; letter-spacing: -0.02em; color: var(--cp-text-strong); }
.hero-host { font-size: var(--fs-sm); color: var(--cp-text-dim); margin-top: 6px; }
.hero-host .st { padding-left: 12px; margin-left: 4px; border-left: 1px solid var(--cp-border-strong); }
.quick-caret { transform: rotate(90deg); margin-left: 6px; }
.healthy { color: var(--cp-ok); font-size: var(--fs-sm); }
.sfoot { font-size: var(--fs-xs); color: var(--cp-text-mute); }
.overview {
  border: 1px solid var(--cp-border);
  border-radius: 12px;
  overflow: hidden;
  box-shadow: var(--shadow-card);
  background: var(--cp-bg-1);
}
.ov-row { display: flex; flex-wrap: wrap; gap: 1px; background: var(--cp-line); }
.ov-item {
  position: relative;
  display: grid;
  align-content: start;
  flex: 1 1 134px;
  gap: 4px;
  min-width: 0;
  padding: 18px clamp(16px, 1.6vw, 28px);
  background: var(--cp-bg-1);
  text-decoration: none;
  transition: background-color var(--dur) var(--ease);
}
.ov-item:hover, .ov-item:focus-visible { background: var(--cp-hover); }
.ov-item:focus-visible { outline-offset: -2px; }
.ov-label { display: flex; gap: 8px; align-items: center; font-size: var(--fs-sm); font-weight: 500; color: var(--cp-text-dim); }
.ov-label i { color: var(--cp-brand); }
.ov-item .ov-arrow { position: absolute; top: 21px; right: 14px; color: var(--cp-text-mute); }
.ov-num {
  font-size: 28px;
  line-height: 1.25;
  letter-spacing: -0.02em;
  font-weight: 650;
  color: var(--cp-text-strong);
  font-variant-numeric: tabular-nums;
  overflow-wrap: anywhere;
}
.ov-item:hover .ov-num { color: var(--cp-brand); }
.ov-item.danger .ov-num, .ov-item.danger .ov-label i { color: var(--cp-err); }
.ov-note { font-size: var(--fs-xs); color: var(--cp-text-mute); }
.ov-error { margin: 0; padding: var(--space-3); overflow-wrap: anywhere; }
.home-grid { display: grid; grid-template-columns: minmax(0, 2fr) minmax(290px, 1fr); gap: var(--space-4); align-items: start; }
.home-main, .home-aside { display: flex; flex-direction: column; gap: var(--space-4); min-width: 0; }
.gauge-row { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 10px; }
.chip-row { display: flex; flex-wrap: wrap; gap: 10px; margin-bottom: var(--space-3); }
.cp-chip.down {
  background: color-mix(in srgb, var(--cp-err) 9%, transparent);
  border-color: color-mix(in srgb, var(--cp-err) 42%, transparent);
  color: var(--cp-err);
}
.cp-chip.down b { color: var(--cp-err); }
.nic-select { width: 200px; }
.chart-foot { display: block; margin-top: var(--space-2); font-size: var(--fs-xs); line-height: 1.5; }
@media (max-width: 1120px) {
  .home-grid { grid-template-columns: minmax(0, 1fr); }
  .home-aside { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); align-items: start; }
  .home-aside > :first-child { grid-row: span 2; }
}
@media (max-width: 760px) {
  .home-aside { display: flex; }
  .ov-item { flex-basis: 30%; padding: 12px; }
  .ov-item .ov-arrow { display: none; }
  .ov-label { gap: 5px; font-size: var(--fs-xs); }
  .ov-num { font-size: 23px; }
  .ov-row:not(:has(> :nth-child(5))) .ov-item { flex-basis: 40%; }
}
@media (max-width: 640px) {
  .hero h1 { font-size: 19px; }
  .hero { gap: 12px; }
  .hero-host .st { margin-left: 0; padding: 0; border: 0; }
  .hero-host { font-size: var(--fs-xs); }
  .hero-actions { width: 100%; }
  .hero-actions :deep(.n-button) { flex: auto; padding-inline: 8px; }
  .nic-select { width: 130px; }
  .gauge-row { grid-template-columns: repeat(2, minmax(0, 1fr)); row-gap: 14px; }
  .chip-row { gap: 6px; }
}
@media (max-width: 380px) {
  .ov-item { padding: 10px 8px; }
  .ov-label i { display: none; }
  .nic-select { width: 112px; }
}

/* ---------- 列表行 ---------- */
.hist-head {
  display: flex; align-items: center; justify-content: space-between;
  gap: var(--space-3); flex-wrap: wrap; margin-top: var(--space-2);
}
.hist-head .sfoot { margin-top: 0; }
/* 应用行做成 1Panel 的 h-app-card 那种带描边小卡（8px 10px 内边距、10px 圆角、
   hover 换成主色描边）；图标格按侧栏宽度缩到 38px，58px 在 320px 栏里会挤掉名字。 */
.app-row {
  display: flex; align-items: center; gap: var(--space-3);
  padding: 8px 10px; min-height: 48px;
  border: 1px solid var(--cp-border); border-radius: var(--radius-xl);
  cursor: pointer;
  transition: border-color var(--dur) var(--ease), background var(--dur) var(--ease),
    transform var(--dur) var(--ease), box-shadow var(--dur) var(--ease);
}
.app-row + .app-row { margin-top: var(--space-2); }
.app-row .dot { margin-right: -6px; flex-shrink: 0; }
.app-row :deep(.n-text) { white-space: nowrap; }
/* hover 抬起 1px + 同色薄影：位移走 transform，不进布局，所以同一列其它行不会跟着跳。
   键盘焦点给同一档，否则只用键盘的人整页读不到"这行能点"。 */
.app-row:hover, .app-row:focus-visible {
  border-color: var(--cp-brand); background: var(--cp-hover);
  transform: translateY(-1px); box-shadow: 0 3px 12px color-mix(in srgb, var(--cp-brand) 14%, transparent);
}
/* 应用名 / failed 单元名交给 .cp-prose：这一格原先写着 overflow:hidden + text-overflow:ellipsis
   却没有 nowrap，所以它一直是「自然折行、永远裁不到」——那两条声明是死的，却会在下一次有人
   补上 nowrap 时立刻生效，把长单元名（unattended-upgrades.service）切成读不懂的半截。
   现在折行方式由全局类唯一决定，三行封顶，行高靠 .app-row 的 min-height 托住。 */
.app-name { font-size: var(--fs-md); font-weight: 600; color: var(--cp-text-strong); flex: 1; }
.alert-row {
  display: flex; align-items: center; gap: var(--space-3);
  padding: var(--space-2); border-radius: var(--radius);
}
/* 告警内容与进程名都交给全局的 .cp-prose / .cp-break：这两格原先是 nowrap + ellipsis，
   而告警判词整句就在这一行里（「磁盘 / 已用 92%（阈值 90%）」），手机上没有 hover，
   title 那条退路等于不存在；进程名原先连 title 都没有，截半截就再也读不到全名。
   本地规则因此只留布局，不再声明折行方式——组件 scoped 样式排在 style.css 之后，
   同特异度时它赢，写在这里的 nowrap 会把全局那两条直接按回去。 */
.alert-msg { flex: 1; min-width: 0; font-size: var(--fs-sm); color: var(--cp-text); }
.alert-ts { font-size: var(--fs-2xs); flex-shrink: 0; }
.alert-more { display: block; margin-top: var(--space-2); font-size: var(--fs-2xs); }
.proc-row {
  display: grid; grid-template-columns: 56px minmax(0, 1fr) 72px 64px 72px;
  gap: var(--space-2); align-items: center;
  padding: var(--space-1) var(--space-2);
  font-size: var(--fs-xs); color: var(--cp-text);
}
.proc-row .num { text-align: right; }
.proc-head { color: var(--cp-text-mute); font-size: var(--fs-2xs); border-bottom: 1px solid var(--cp-line); }
.proc-pid { color: var(--cp-text-mute); }
.proc-name { min-width: 0; }
/* 展开箭头跟着转 90°：它指的方向就是列表出现的方向，瞬跳会让人觉得是换了个图标 */
.proc-chev { transition: transform var(--dur) var(--ease); }
/* 「每 3 秒采样」旁边那颗呼吸点：颜色沿用全站唯一的 .dot.ok，这里只加"它在动"。
   这一屏确实是活的（tick 每 3s 到货），轮询在后台标签页会停，但那会儿这张屏根本不可见，
   不会有人读到「停在原地却还在呼吸」。 */
.dot.live { animation: live-beat 2.4s var(--ease) infinite; }
@keyframes live-beat {
  0%, 100% { opacity: 0.3; transform: scale(0.78); }
  50% { opacity: 1; transform: scale(1); }
}
/* 手机档五列硬挤：固定四列 264px + 4×8 gap 后，进程名只剩 ~20px，整列白搭。
   ≤640px 藏掉「用户」列（PID 已能定位进程），把 72px+gap 还给进程名。 */
@media (max-width: 640px) {
  .proc-row { grid-template-columns: 56px minmax(0, 1fr) 60px 64px; }
  .proc-user { display: none; }
}
</style>
