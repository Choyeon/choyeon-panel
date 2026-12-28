<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import {
  NSpace, useMessage, NInput, NForm, NFormItem, NIcon, NCard,
  NInputNumber, NSwitch, NDrawer, NDrawerContent, NText, NAlert, NSelect, NPopconfirm,
} from 'naive-ui';
import { NButton, uncheckedNote, useDrawerWidth } from '../ui';
import { api, getRole, getUsername, saveLoginData } from '../api';
import { icon, icons } from '../icons';
import PageHeader from '../components/PageHeader.vue';
import CpSettingRow from '../components/CpSettingRow.vue';
import EmptyBox from '../components/EmptyBox.vue';

const msg = useMessage();
const isAdmin = computed(() => getRole() === 'admin');
const settingsSubtitle = computed(() => isAdmin.value
  ? '账号安全、告警、访问边界与证书维护'
  : '管理本账号的登录安全设置');
type SettingsSection = 'security' | 'alerts' | 'access' | 'certificates';
const activeSection = ref<SettingsSection>('security');
const renewing = ref(false);
const renewLog = ref('');
const renewSummary = ref('');
// 面板自己的对外入口。读不到时后端给 unreadable 而不是空 entries：
// 「nginx -T 读不动」和「面板只经 IP:端口 访问」在界面上必须长得不一样。
const panelEntry = ref<any>(null);
const panelEntryError = ref('');
const peOpen = ref(false);
const peDraft = ref('');
const peSaving = ref(false);
// 拒绝文案（证书没签 / 域名被别处占用 / 复核没过已回滚）要留在抽屉里让人整段复制，
// 只弹 toast 飘过去就没了。
const peMsg = ref('');
const peDrawerW = useDrawerWidth(0.3);
// 这一轮没读到（panelEntryError）时也锁住：panelEntry 里还留着上一次成功读到的那份，
// 只看它就等于拿旧读数给「能改」背书。
const canChangePe = computed(() => !!panelEntry.value && !panelEntryError.value
  && !panelEntry.value.unreadable && panelEntry.value.changeable !== false
  && (panelEntry.value.entries || []).length > 0);
const peTone = computed(() => {
  if (panelEntryError.value || panelEntry.value?.unreadable) return 'err';
  return panelEntry.value?.domain ? 'ok' : '';
});
const peStateText = computed(() => {
  if (panelEntryError.value) return '入口没读到';
  const p = panelEntry.value;
  if (!p) return '检测中…';
  if (p.unreadable) return '入口没读到';
  return p.domain || '没有域名入口';
});
// 阈值类配置在库里可能根本没写过（值为空串），巡检侧用的是代码默认值。
// 这里把空值显示成那个默认值，界面和真实生效的阈值才是一致的；保存后就是显式值。
// 默认值和可填区间都不在这个文件里：它们跟着 /api/settings/alerts 的 `limits` 一起给出，
// 出处是 alerts_service.ALERT_LIMITS（巡检读取时用的就是那一份）。
// 过去这里抄了八个默认值、模板里又抄了八对 :min/:max，后端改任何一个数都不会带动它们，
// 于是页面显示 80、告警按 85 响；管理员按页面填的数被保存校验拒绝，或反过来存进去后被
// 读取侧悄悄钳掉。`critStep` 同理——要紧档比配置线高多少只在服务层算一次。
type AlertLimit = { default: number; min: number; max: number };
const alertLimits = ref<Record<string, AlertLimit>>({});
const critStep = ref(0);

function normalizeAlerts(v: any) {
  const out = { ...v };
  const limits = (v?.limits ?? {}) as Record<string, AlertLimit>;
  alertLimits.value = limits;
  critStep.value = Number(v?.crit_step ?? 0);
  Object.entries(limits).forEach(([k, lim]) => {
    if (out[k] === undefined || out[k] === null || out[k] === '') out[k] = lim.default;
    // NInputNumber 只认 number；库里存的是字符串，直接绑会渲染成空框，用户以为没配置。
    out[k] = Number(out[k]);
  });
  return out;
}

const lim = (k: string): AlertLimit => alertLimits.value[k] ?? { default: 0, min: 0, max: 0 };
// 三档「要紧档」提示：配置线是「该发通知了」，页面上的红要再高一档才有意义。
// 数字来自后端，不在这儿写死，否则这条说明会变成第四份出处。
const critHint = (k: string) => {
  const line = Number(alerts.value?.[k] ?? 0);
  if (!line || !critStep.value) return '';
  return `警戒线就是这条配置（当前 ${line}%），要紧档在它上面 ${critStep.value} 个点`
    + '——自检的红档、概览仪表的变色按要紧档，通知按警戒线。';
};

const alerts = ref<any>(normalizeAlerts({}));
const fw = ref<any>(null);
// 两块读失败后各自留下的原因，空串表示这一块这次读到了。
const alertsError = ref('');
const fwError = ref('');
const fwTone = computed(() => {
  if (fwError.value || fw.value?.active == null) return 'idle';
  return fw.value.active ? 'ok' : 'warn';
});
const probeList = ref<{ name: string; expect: string }[]>([]);
const probeDraft = ref({ name: '', expect: '' });
const agentKeys = ref<any[]>([]);
const agentScopes = ref<string[]>([]);
const defaultAgentScopes = ref<string[]>([]);
const expiryDays = ref({ default: 0, min: 0, max: 0 });
const agentKeyError = ref('');
const agentKeyOpen = ref(false);
const agentKeyBusy = ref(false);
const agentKeyDraft = ref({ name: '', scopes: [] as string[], expires_days: 0 });
const newlyCreatedKey = ref('');
const allScopeOptions = [
  { label: '系统读取', value: 'system:read' },
  { label: '应用读取', value: 'apps:read' },
  { label: '应用写入', value: 'apps:write' },
  { label: '部署与回滚', value: 'deploy:write' },
  { label: '站点与证书', value: 'sites:write' },
  { label: '备份读取', value: 'backups:read' },
  { label: '备份执行', value: 'backups:write' },
  { label: '审计读取', value: 'audit:read' },
];
const scopeOptions = computed(() => allScopeOptions.filter((opt) => agentScopes.value.includes(opt.value)));

watch(alerts, (v) => {
  // 空值在服务端就是「没有覆写」（_app_expectation 用 `or` 回落全局期望），
  // 所以列表里也不该出现空行：点删除后那一行必须真的消失，否则看着像没删掉。
  probeList.value = Object.entries(v?.probe_overrides || {})
    .filter(([, expect]) => String(expect).trim())
    .map(([name, expect]) => ({ name, expect: String(expect) }));
});

const ico = (name: string, size = 16) => icon(name, size);

// 1Panel 设置页 <640px 时 label 从左侧改到顶上
const mq = window.matchMedia('(max-width: 640px)');
const isMobile = ref(mq.matches);
const onMq = (e: MediaQueryListEvent) => { isMobile.value = e.matches; };

const settingsSections = computed(() => [
  { key: 'security' as const, label: '账号安全', description: '登录保护与自动化凭证', icon: icons.ShieldCheckmarkOutline },
  ...(isAdmin.value ? [
    { key: 'alerts' as const, label: '告警', description: '通知通道、阈值与探活', icon: icons.AlertCircleOutline },
    { key: 'access' as const, label: '访问边界', description: '防火墙与面板入口', icon: icons.GlobeOutline },
    { key: 'certificates' as const, label: '证书', description: '证书续期与结果', icon: icons.ShieldOutline },
  ] : []),
]);
const activeSettingsSection = computed(() => settingsSections.value.find((item) => item.key === activeSection.value) || settingsSections.value[0]);
watch(isAdmin, (admin) => {
  if (!admin) activeSection.value = 'security';
});

// 敏感值只显示前 4 位，完整值只能在抽屉里看/改
function mask(v: any) {
  const s = String(v ?? '').trim();
  return s ? `${s.slice(0, 4)}****` : '';
}

async function grab(fn: () => Promise<any>, set: (v: any) => void, err?: typeof fwError) {
  // 每个数据块各自兜错：以前是一条链，只读账号在第一步就收到 403，
  // 于是后面的防火墙状态根本没被请求，卡片永远停在"检测中…"。
  // 兜下来的那条错误同时记进 `err`：只弹一条 toast 的话，飘过去之后页面照样是空的，
  // 用户分不清"还没读到"和"读到了但是空的"——告警区间和防火墙状态就正是这两种长相。
  try {
    set(await fn());
    if (err) err.value = '';
  } catch (e: any) {
    if (err) err.value = e.message;
    msg.error(e.message);
  }
}
const pageLoading = ref(false);
async function load() {
  // 四个请求是串行的，没状态也没防连点时，连点「刷新」会叠出四组并发读取。
  if (pageLoading.value) return;
  pageLoading.value = true;
  try {
    // 两步验证是每个账号自己的事，只读账号也要能开：这一条不在 isAdmin 里面。
    await loadTwofa();
    if (isAdmin.value) await grab(() => api.alertSettings(), (v) => (alerts.value = normalizeAlerts(v)), alertsError);
    // 防火墙规则表（开了哪些端口、来源地址）按 admin 收口，与后端 /api/firewall 同一口径；
    // 少了这个判断，只读账号一进设置页就吃到一条 403 报错。
    if (isAdmin.value) await grab(() => api.firewall(), (v) => (fw.value = v), fwError);
    // 面板入口同样是 admin 口径：域名本身就是攻击面信息，后端 GET 也是这么收的。
    if (isAdmin.value) await grab(() => api.panelEntry(), (v) => (panelEntry.value = v), panelEntryError);
    if (isAdmin.value) await grab(() => api.agentKeys(), (v) => {
      agentKeys.value = v.items || [];
      agentScopes.value = v.available_scopes || [];
      defaultAgentScopes.value = v.default_scopes || [];
      expiryDays.value = v.expiry_days || { default: 0, min: 0, max: 0 };
      if (!agentKeyDraft.value.expires_days) agentKeyDraft.value.expires_days = expiryDays.value.default;
      if (!agentKeyDraft.value.scopes.length) agentKeyDraft.value.scopes = [...defaultAgentScopes.value];
    }, agentKeyError);
  } finally {
    pageLoading.value = false;
  }
}

function openAgentKey() {
  newlyCreatedKey.value = '';
  agentKeyDraft.value = {
    name: '',
    scopes: [...defaultAgentScopes.value],
    expires_days: expiryDays.value.default,
  };
  agentKeyOpen.value = true;
}

async function createAgentKey() {
  if (agentKeyBusy.value) return;
  if (!agentKeyDraft.value.name.trim()) return msg.warning('请填写 API Key 名称');
  if (!agentKeyDraft.value.scopes.length) return msg.warning('至少选择一个权限域');
  agentKeyBusy.value = true;
  try {
    const r = await api.createAgentKey({ ...agentKeyDraft.value, name: agentKeyDraft.value.name.trim() });
    newlyCreatedKey.value = r.token || '';
    const { token: _token, ...safeKey } = r;
    agentKeys.value = [safeKey, ...agentKeys.value];
    msg.success('API Key 已创建；完整密钥只显示这一次');
  } catch (e: any) {
    msg.error(e.message);
  } finally {
    agentKeyBusy.value = false;
  }
}

async function revokeAgentKey(row: any) {
  if (agentKeyBusy.value) return;
  agentKeyBusy.value = true;
  try {
    await api.revokeAgentKey(row.id);
    row.revoked_at = new Date().toISOString();
    row.active = false;
    msg.success(`已撤销 ${row.name}`);
  } catch (e: any) {
    msg.error(e.message);
  } finally {
    agentKeyBusy.value = false;
  }
}

async function copyAgentKey() {
  if (!newlyCreatedKey.value) return;
  try {
    await navigator.clipboard.writeText(newlyCreatedKey.value);
    msg.success('API Key 已复制');
  } catch {
    msg.warning('浏览器不允许复制，请手工选中密钥');
  }
}
function openPe() {
  if (!canChangePe.value) return;
  peDraft.value = panelEntry.value?.domain || '';
  peMsg.value = '';
  peOpen.value = true;
}
async function savePe() {
  // 连点会并发两次「写配置 + reload」：第二次拿到的快照是第一次写完的那份，
  // 回滚基准就不是改动前了。
  if (peSaving.value) return;
  const domain = peDraft.value.trim().toLowerCase();
  if (!domain) return;
  peSaving.value = true;
  peMsg.value = '';
  try {
    const r = await api.setPanelDomain(domain);
    await grab(() => api.panelEntry(), (v) => (panelEntry.value = v), panelEntryError);
    peOpen.value = false;
    if (!r.changed) msg.info('域名没变，盘上什么都没写');
    // 回环复核绕过了 DNS：它证明的是本机 443 上的证书与新配置可用，
    // 公网解析有没有指过来是另一件事，不能说成"已经能访问了"。
    else msg.success(`已切到 ${r.domain}：本机回环复核通过；公网解析请自行确认`);
  } catch (e: any) {
    // 拒绝文案带 certbot 命令与被占用的文件名，整段留在抽屉里让人复制
    peMsg.value = e.message;
  } finally {
    peSaving.value = false;
  }
}
async function renew() {
  // 连点会并发拉起两个 certbot，第二个直接被它自己的锁挡下、报一条看不懂的错。
  if (renewing.value) return;
  renewing.value = true;
  try {
    const r = await api.certbotRenew();
    renewLog.value = r.log;
    // 「执行完成」不等于「续到了」：certbot 对没到期的证书同样成功退出，
    // 结论由后端按到期日实际变化算出来，界面照它说，不要自己下判断。
    renewSummary.value = r.summary || '';
    // confirmed=false 是后端没能读到期日清单（certbot 不可用 / 证书目录读不动），
    // 这次既没证明续到、也没证明「没到期」，绝不能按成功绿字弹出（批次98）。
    // 站点页那个续期按钮走的是同一个 renew_certs，两个入口对同一事实必须同一颜色。
    if (r.confirmed === false) msg.warning(`${r.summary}（别当作续期成功，请先到网站页核对证书清单）`, { duration: 8000 });
    else if (r.reloaded === false && r.renewed?.length) msg.warning(`${r.summary}（nginx 重载失败，请手动 reload）`);
    else msg.success(r.summary || 'certbot 已执行');
  } catch (e: any) {
    msg.error(e.message);
  } finally {
    renewing.value = false;
  }
}
// 保存即生效：单项失败把显示值回滚，不留一个"看起来存上了"的假状态
// 阈值是"改了就存"的输入框/开关：按住步进器或连点开关会打出多条 PUT，落点却是同一个键。
// 同值直接丢掉；不同值记成"当前这条写完还要再写一次"，于是既不并发写同一个键，
// 也不会把用户最后一次改动吞掉（早退在这里是错的，被吞的那一次正好是他想要的值）。
const alertInflight = new Map<string, string>();
const alertQueued = new Map<string, string>();

async function saveOne(key: string, value: string, rollback: any) {
  if (alertInflight.has(key)) {
    if (alertQueued.get(key) === value || alertInflight.get(key) === value) return;
    alertQueued.set(key, value);
    return;
  }
  alertInflight.set(key, value);
  try {
    let v = value;
    let rb = rollback;
    for (;;) {
      alertQueued.delete(key);
      try {
        await api.saveAlerts({ [key]: v });
        msg.success('已保存');
      } catch (e: any) {
        alerts.value[key] = rb;
        msg.error(e.message);
      }
      const next = alertQueued.get(key);
      if (next === undefined) break;
      // 排队期间显示值又被改了一次，回滚基准取现在显示的这一个
      rb = alerts.value[key];
      v = next;
      alertInflight.set(key, v);
    }
  } finally {
    alertInflight.delete(key);
    alertQueued.delete(key);
  }
}
async function commitNum(key: string, v: number | null) {
  if (v === null || Number.isNaN(v)) return;
  const prev = alerts.value[key];
  alerts.value[key] = v;
  await saveOne(key, String(v), prev);
}
async function commitProbe(v: boolean) {
  const prev = alerts.value.alert_probe;
  alerts.value.alert_probe = v ? '1' : '0';
  await saveOne('alert_probe', alerts.value.alert_probe, prev);
}
// 文本项走 change（失焦/回车提交），避免逐字符打后端
async function commitExpect(v: string) {
  const prev = alerts.value.alert_probe_expect;
  if (v === prev) return;
  alerts.value.alert_probe_expect = v;
  await saveOne('alert_probe_expect', v, prev);
}

// 通道类配置（值都是"怎么联系到管理员"）。`secret` 决定列表行遮不遮、抽屉用不用密码框：
// token 和 SMTP 口令遮成 "1234****" 是对的，主机名和收件人遮成 "smtp****" 只是让人看不见
// 自己填了什么。后端下发时的掩码另由 ALERT_SECRET_KEYS 决定（只读账号一律空串）。
const CHAN_META = {
  alert_telegram_bot: { label: 'Telegram Bot Token', placeholder: '如 123456:ABC-DEF…', secret: true },
  alert_telegram_chat: { label: 'Telegram Chat ID', placeholder: '如 987654321', secret: true },
  alert_webhook_url: { label: '通用 Webhook URL', placeholder: 'POST {text}，兼容主流机器人网关', secret: true },
  alert_email_host: { label: '邮件服务器', placeholder: '只填主机名，如 smtp.example.com（端口另有一行）', secret: false },
  alert_email_from: { label: '发件人', placeholder: '如 panel@example.com，只能一个地址', secret: false },
  alert_email_to: { label: '收件人', placeholder: '逗号分隔，最多 8 个，如 ops@example.com, oncall@example.com', secret: false },
  alert_email_user: { label: 'SMTP 用户名', placeholder: '留空表示这台服务器允许匿名发送', secret: false },
  alert_email_pass: { label: 'SMTP 口令', placeholder: '建议用应用专用口令，不要用账号登录口令', secret: true },
} as const;
type ChanKey = keyof typeof CHAN_META;
const chanOpen = ref(false);
const chanDrawerW = useDrawerWidth(0.3);
const twDrawerW = useDrawerWidth(0.32);
const chanKey = ref<ChanKey>('alert_telegram_bot');
const chanDraft = ref('');
const chanSaving = ref(false);
const chanMeta = computed(() => CHAN_META[chanKey.value]);
// 列表行的显示值按 CHAN_META.secret 走，不在模板里各写一遍 mask/原值。
function chanText(key: ChanKey) {
  const v = alerts.value[key] ?? '';
  return CHAN_META[key].secret ? mask(v) : String(v);
}
function openChan(key: ChanKey) {
  chanKey.value = key;
  chanDraft.value = alerts.value[key] ?? '';
  chanOpen.value = true;
}
async function saveChan() {
  if (chanSaving.value) return;
  const key = chanKey.value;
  chanSaving.value = true;
  try {
    await api.saveAlerts({ [key]: chanDraft.value });
    alerts.value[key] = chanDraft.value;
    msg.success('已保存');
    chanOpen.value = false;
  } catch (e: any) {
    msg.error(e.message);
  } finally {
    chanSaving.value = false;
  }
}

// 探活期望状态码按应用覆写：键名由后端给的前缀 + 应用名拼出，服务端会核对应用是否存在，
// 所以这里不做本地白名单，写错了会被 400 挡回来并显示原因。
// 三个动作各自要认「在哪一行上」：行内保存/删除按 name 记账，新增按整个草稿记账，
// 否则连点会在同一个键上叠两次写、弹两条「已保存」。
const probeRowBusy = ref<string | null>(null);
const probeAdding = ref(false);
const checking = ref(false);
const testing = ref(false);
async function saveProbeRow(entry: { name: string; expect: string }) {
  if (probeRowBusy.value !== null) return false;
  probeRowBusy.value = entry.name;
  try {
    // 前缀由后端随载荷给出（probe_prefix）：页面自己拼一份的话，改名后写进去的键
    // 在服务端一律查不到，而未知的告警键是静默忽略的——保存回 200、覆写永不生效。
    const pfx = String(alerts.value?.probe_prefix ?? '');
    if (!pfx) {
      msg.error('后端没有给出覆写键前缀，已拒绝保存（否则这条覆写永远读不回来）');
      return false;
    }
    await api.saveAlerts({ [`${pfx}${entry.name}`]: (entry.expect || '').trim() });
    msg.success(`已保存 ${entry.name} 的期望状态码`);
    await load();
    return true;
  } catch (e: any) {
    msg.error(e.message);
    return false;
  } finally {
    probeRowBusy.value = null;
  }
}

async function addProbeRow() {
  const name = probeDraft.value.name.trim();
  if (probeAdding.value) return;
  if (!name) { msg.warning('先填应用名'); return; }
  // 空期望 = 没有覆写，存下去也不会生效，列表又会把它过滤掉：
  // 让用户点了「新增覆写」却看到行凭空消失，比直接提示更糟。
  if (!probeDraft.value.expect.trim()) { msg.warning('先填期望状态码，留空等于不覆写'); return; }
  if (probeList.value.some((r) => r.name === name)) { msg.warning('这个应用已经有覆写了，直接改上面那行'); return; }
  probeAdding.value = true;
  try {
    await saveProbeRow({ name, expect: probeDraft.value.expect });
    probeDraft.value = { name: '', expect: '' };
  } finally {
    probeAdding.value = false;
  }
}

async function dropProbeRow(name: string) {
  // 空值就是"取消覆写"：服务端存空串，巡检侧回落全局期望，不为删一行配置新增端点。
  await saveProbeRow({ name, expect: '' });
}
async function runChecks() {
  // 巡检一轮要跑几十次探活，连点等于让同机同时并跑两遍；成功后还会各推一条通知。
  if (checking.value) return;
  checking.value = true;
  try {
    const r = await api.alertRunChecks();
    // 上一轮还在跑时后端直接跳过本轮、一份历史都不写，只回一句 skipped。这里不转述，
    // 按钮就会报「巡检已执行」：管理员以为阈值刚核对过，实际这一轮什么都没读。
    if (r?.skipped) msg.warning(`这次没有执行巡检：${r.skipped}`, { duration: 8000 });
    // 没查成的节照样要说：告警页点的是同一轮巡检，两处共用同一句说法（ui.ts）。
    else {
      const note = uncheckedNote(r?.unchecked);
      if (note) msg.warning(`巡检已执行，但${note}`, { duration: 9000 });
      else msg.success('巡检已执行，若触发阈值会立即推送');
    }
  } catch (e: any) {
    msg.error(e.message);
  } finally {
    checking.value = false;
  }
}
async function testAlert() {
  if (testing.value) return;
  testing.value = true;
  try {
    // 这里只发测试，不顺手 PUT 整个 alerts 对象：每一个字段在改动时就已经各自存过了，
    // 而 normalizeAlerts 会把「库里从没写过」的键填成后端默认值再发回去，
    // 一次点测试就把默认值落成了显式配置——以后后端改默认值对这台机器就不再生效。
    // 更糟的是 saveAlerts 全量校验（要么全合法要么全拒），某个键今天不再合法时，
    // 这句会先抛错，测试通知一条都发不出去，用户看到的却是一条配置报错。
    await api.alertTest();
    msg.success('测试通知已发送（若未收到请检查配置/通道）');
  } catch (e: any) {
    msg.error(e.message);
  } finally {
    testing.value = false;
  }
}

// ---------- 两步验证（只管当前登录的这个账号） ----------
// digits/period/issuer 全部来自 GET /api/auth/2fa，出处是 backend/app/totp.py：
// 这里抄一个"6"，改参数那天就是"输入框只让填 6 位、校验要 8 位"这种没人看得懂的坏法。
const twofa = ref<any>(null);
const twofaLoading = ref(false);
const twofaError = ref('');

async function loadTwofa() {
  if (twofaLoading.value) return;
  twofaLoading.value = true;
  twofa.value = null;
  twofaError.value = '';
  try {
    const status = await api.twofa();
    if (typeof status?.enabled !== 'boolean') throw new Error('响应中缺少开启状态');
    twofa.value = status;
  } catch (e: any) {
    twofaError.value = e?.message || '请稍后重试';
  } finally {
    twofaLoading.value = false;
  }
}

const twOpen = ref(false);
const twMode = ref<'enable' | 'disable'>('enable');
const twStep = ref<'password' | 'scan'>('password');
const twBusy = ref(false);
const twDraft = ref({ password: '', code: '' });
// setup 下发的密钥只活在这个抽屉的内存里：不落 localStorage、不进日志、关掉即清空。
const twSecret = ref({ secret: '', otpauth: '' });
const twQr = ref('');

function openTwofa(mode: 'enable' | 'disable') {
  twMode.value = mode;
  twStep.value = 'password';
  twBusy.value = false;
  twDraft.value = { password: '', code: '' };
  twSecret.value = { secret: '', otpauth: '' };
  twQr.value = '';
  twOpen.value = true;
}
watch(twOpen, (v) => {
  // 抽屉还能被 ESC 和遮罩关掉，所以清空只写在这一处：离开这个流程就把口令、密钥、二维码一起丢掉。
  if (v) return;
  twDraft.value = { password: '', code: '' };
  twSecret.value = { secret: '', otpauth: '' };
  twQr.value = '';
  twBusy.value = false;
});

async function renderQr(otpauth: string) {
  // 二维码库只在绑定这一步用得上：静态 import 会把它算进首屏 chunk，
  // 而绝大多数账号一辈子不会打开这个抽屉。动态 import 让它单独一块，点开才下载。
  try {
    const { default: QRCode } = await import('qrcode');
    twQr.value = await QRCode.toDataURL(otpauth, { margin: 1, width: 220 });
  } catch {
    // 库没加载成也不挡流程：下面还给了能手工录入的密钥与 otpauth 文本。
    // 但「二维码那块空白」必须点破，否则用户以为绑定还没开始。
    twQr.value = '';
    msg.warning('二维码组件没能加载，请用下方密钥在验证器里手工添加账号');
  }
}

async function startTwofa() {
  if (twBusy.value) return;
  if (!twDraft.value.password) return msg.warning('先输入本账号口令');
  twBusy.value = true;
  try {
    const r = await api.twofaSetup(twDraft.value.password);
    twSecret.value = { secret: String(r.secret ?? ''), otpauth: String(r.otpauth ?? '') };
    twStep.value = 'scan';
    await renderQr(twSecret.value.otpauth);
    // 二维码出现本身就是画面变了，但这句话交代清楚「这一步只是生成密钥、还没生效」，
    // 用户不会以为扫完码就开好了而关掉抽屉。
    msg.success('验证密钥已生成，请在 App 里扫码后填入动态口令');
  } catch (e: any) {
    msg.error(e.message);
  } finally {
    twBusy.value = false;
  }
}

async function commitTwofa() {
  // enable 连点会打到"该账号已开启"；disable 同理。twBusy 在两个函数里都是同步先置位。
  if (twBusy.value) return;
  if (!twDraft.value.password) return msg.warning('先输入本账号口令');
  if (!twDraft.value.code) return msg.warning('先填验证器里的动态口令');
  twBusy.value = true;
  try {
    // 开与关都会吊销这个账号其它已签发的会话，并给本浏览器换发一枚新 token（服务端与写库
    // 同一次事务）。新 token 必须落地——旧票已经随那次事务失效，不存就是下一个请求 401、
    // 网页终端被 4401 关掉，而这句话刚说过「已开启」。
    let r: any = null;
    if (twMode.value === 'enable') {
      r = await api.twofaEnable(twDraft.value.password, twSecret.value.secret, twDraft.value.code);
      msg.success('两步验证已开启，下次登录起需要动态口令；这个账号其它地方的登录态已作废');
    } else {
      r = await api.twofaDisable(twDraft.value.password, twDraft.value.code);
      msg.success('两步验证已关闭；这个账号其它地方的登录态已作废，请用口令重新登录');
    }
    if (r?.token) saveLoginData(r);
    twOpen.value = false;
    await loadTwofa();
  } catch (e: any) {
    // 失败要重读一次状态：enable 服务端可能已经写库而响应没送到（比如反向代理超时），
    // 界面停在"未开启"会让人再点一次，而第二次会被告知"该账号已开启"，更看不懂。
    await loadTwofa();
    // 未能确认状态或操作已经生效时，不能在旧抽屉里重复提交。
    if (!twofa.value || twofa.value.enabled === (twMode.value === 'enable')) twOpen.value = false;
    msg.error(e.message);
  } finally {
    twBusy.value = false;
  }
}

async function copyTw(text: string, label: string) {
  try {
    await navigator.clipboard.writeText(text);
    msg.success(`${label}已复制`);
  } catch {
    msg.warning(`浏览器不允许直接复制${label}，请手工选中`);
  }
}

onMounted(() => {
  mq.addEventListener('change', onMq);
  load();
});
onBeforeUnmount(() => mq.removeEventListener('change', onMq));
</script>

<template>
  <div>
    <PageHeader title="系统设置" :sub="settingsSubtitle">
      <template #actions>
        <NButton size="small" tertiary :icon="ico('RefreshOutline')" :loading="pageLoading" :disabled="pageLoading" @click="load">刷新</NButton>
      </template>
    </PageHeader>

    <div class="settings-workspace">
      <nav v-if="isAdmin" class="settings-nav" aria-label="设置分类">
        <button
          v-for="item in settingsSections"
          :key="item.key"
          type="button"
          :aria-current="activeSection === item.key ? 'page' : undefined"
          :class="{ active: activeSection === item.key }"
          @click="activeSection = item.key"
        >
          <NIcon :component="item.icon" :size="16" />
          <span>{{ item.label }}</span>
        </button>
      </nav>

      <div class="settings-main">
        <header class="settings-pane-head">
          <div>
            <h2>{{ activeSettingsSection.label }}</h2>
            <p>{{ activeSettingsSection.description }}</p>
          </div>
        </header>

        <div v-if="activeSection === 'security'" class="settings-grid">
      <NCard size="small" class="settings-panel">
      <section>
        <div class="sec-head">
          <h2 class="sec-title">两步验证</h2>
          <NText v-if="twofaLoading" depth="3" role="status">正在读取…</NText>
          <NButton v-else-if="twofaError" size="small" tertiary :icon="ico('RefreshOutline')" @click="loadTwofa">重新读取</NButton>
          <NButton
            v-else-if="twofa?.enabled === false"
            size="small"
            type="primary"
            tertiary
            :icon="ico('KeyOutline')"
            @click="openTwofa('enable')"
          >开启</NButton>
          <NButton v-else-if="twofa?.enabled" size="small" tertiary type="warning" :icon="ico('ShieldOutline')" @click="openTwofa('disable')">关闭</NButton>
        </div>
        <NAlert v-if="twofaError" type="error" :bordered="false" size="small" class="tw-alert" role="alert">
          <span class="cp-break">两步验证状态读取失败。{{ twofaError }}</span>
        </NAlert>
        <span class="cp-help">
          登录时需要口令和验证器动态码。开启/关闭需重新验证口令；关闭还需当前动态码。第二因子一换会使其他会话失效，绑定密钥只在流程中显示一次。
        </span>
        <NSpace vertical :size="8" style="margin-top: var(--space-3)">
          <NText v-if="twofa?.enabled" depth="3" style="font-size: var(--fs-xs)">
            已开启：签发方 {{ twofa.issuer }}，每 {{ twofa.period }} 秒换一枚 {{ twofa.digits }} 位口令。
          </NText>
          <NText v-else-if="twofa?.enabled === false" depth="3" style="font-size: var(--fs-xs)">未开启，当前仅需口令即可登录。</NText>
          <NText depth="3">
            验证器丢失时，root 可执行 <span class="mono-dim cp-break">choyeonctl user 2fa-disable &lt;用户名&gt; --yes</span>，并吊销该账号所有会话。
          </NText>
        </NSpace>
      </section>
      </NCard>
      <NCard v-if="isAdmin" size="small" class="settings-panel">
      <section>
        <div class="sec-head">
          <h2 class="sec-title">智能体 API</h2>
          <NButton size="small" type="primary" tertiary :icon="ico('KeyOutline')" @click="openAgentKey">创建 API Key</NButton>
        </div>
        <span class="cp-help">按权限域创建可过期、可撤销的凭证。完整密钥只显示一次；撤销后立即失效。</span>
        <NAlert v-if="agentKeyError" type="error" :show-icon="false" style="margin-top: var(--space-3)" :title="agentKeyError">API Key 列表读取失败，点上方刷新重试。</NAlert>
        <NSpace v-else-if="agentKeys.length" vertical :size="8" style="margin-top: var(--space-3)">
          <div v-for="row in agentKeys" :key="row.id" class="agent-key-row">
            <div class="agent-key-main">
              <NText strong>{{ row.name }}</NText>
              <NText depth="3" class="mono-dim cp-break">cp_live_{{ row.public_id }} · {{ row.active ? '有效' : '已撤销/过期' }}</NText>
              <NText depth="3" class="cp-break">{{ (row.scopes || []).join(' · ') }} · 到期 {{ row.expires_at || '无' }}</NText>
            </div>
            <NPopconfirm v-if="row.active" @positive-click="revokeAgentKey(row)">
              <template #trigger><NButton size="tiny" tertiary type="error" :loading="agentKeyBusy">撤销</NButton></template>
              撤销后使用这个密钥的智能体会立即失去访问权限，继续吗？
            </NPopconfirm>
          </div>
        </NSpace>
        <EmptyBox v-else text="还没有智能体 API Key" hint="创建后把密钥保存到智能体的安全凭证存储，不要写入仓库或日志。" />
      </section>
      </NCard>
        </div>

        <div v-if="isAdmin && activeSection === 'alerts'" class="settings-grid settings-grid-single">
      <NCard size="small" class="settings-panel">
      <section>
        <div class="sec-head">
          <h2 class="sec-title">告警通知</h2>
          <NSpace :size="8">
            <NButton size="small" tertiary :icon="ico('PulseOutline')" :loading="checking" :disabled="checking" @click="runChecks">立即巡检</NButton>
            <NButton size="small" tertiary :icon="ico('CloudUploadOutline')" :loading="testing" :disabled="testing" @click="testAlert">发送测试通知</NButton>
          </NSpace>
        </div>
        <span class="cp-help">每 30 分钟检查系统资源、服务、证书和应用探活；达到条件后通过 Telegram、Webhook 或邮件通知。历史会保留每轮结果。</span>
        <!-- 阈值区间跟 /api/settings/alerts 的 limits 一起下发；这一轮没读到时下面八个数字框
             既没有值也没有可填区间（lim() 只能回退成 0..0），步进器点了不动。不说清楚，
             看起来像"这个页面坏了"或"这些阈值就是 0"。 -->
        <NAlert v-if="alertsError" type="error" :show-icon="false" style="margin-top: var(--space-3)" :title="alertsError">
          告警配置这一轮没读到，下面的阈值区间是空的、暂时改不了。刷新这一页或等后端恢复后再来；
          这期间巡检仍然按服务端的默认阈值跑，不会因为页面显示不出来就不告警。
        </NAlert>
        <NForm class="cp-set-form alerts-form" size="small" label-placement="top" style="margin-top: var(--space-4)">
          <section class="alert-form-section">
            <div class="alert-section-head">
              <h3 class="alert-section-title">通知渠道</h3>
              <span>设置一种或多种通知方式，配置会分别保存。</span>
            </div>
            <div class="alert-fields-grid">
              <CpSettingRow label="Telegram Bot Token" :value="mask(alerts.alert_telegram_bot)" @edit="openChan('alert_telegram_bot')" />
              <CpSettingRow label="Telegram Chat ID" :value="mask(alerts.alert_telegram_chat)" @edit="openChan('alert_telegram_chat')" />
              <CpSettingRow label="通用 Webhook URL" :value="mask(alerts.alert_webhook_url)" @edit="openChan('alert_webhook_url')" />
              <CpSettingRow label="邮件服务器" :value="chanText('alert_email_host')" @edit="openChan('alert_email_host')" />
              <CpSettingRow label="SMTP 端口" help="465 走隐式 TLS；其余端口必须服务器支持 STARTTLS，否则面板不会把口令带上明文连接。">
                <template #control>
                  <NInputNumber :value="alerts.alert_email_port" :min="lim('alert_email_port').min" :max="lim('alert_email_port').max" style="width: 148px; max-width: 100%" :input-props="{ 'aria-label': 'SMTP 端口' }" @update:value="commitNum('alert_email_port', $event)" />
                </template>
              </CpSettingRow>
              <CpSettingRow label="发件人" :value="chanText('alert_email_from')" @edit="openChan('alert_email_from')" />
              <CpSettingRow label="收件人" :value="chanText('alert_email_to')" @edit="openChan('alert_email_to')" />
              <CpSettingRow label="SMTP 用户名" :value="chanText('alert_email_user')" @edit="openChan('alert_email_user')" />
              <CpSettingRow label="SMTP 口令" :value="chanText('alert_email_pass')" @edit="openChan('alert_email_pass')" />
            </div>
          </section>

          <section class="alert-form-section">
            <div class="alert-section-head">
              <h3 class="alert-section-title">资源与证书阈值</h3>
              <span>达到阈值时发送通知。</span>
            </div>
            <div class="alert-fields-grid">
              <CpSettingRow label="磁盘阈值 %" :help="critHint('alert_disk_pct')">
                <template #control>
                  <NInputNumber :value="alerts.alert_disk_pct" :min="lim('alert_disk_pct').min" :max="lim('alert_disk_pct').max" style="width: 148px; max-width: 100%" :input-props="{ 'aria-label': '磁盘使用率阈值百分比' }" @update:value="commitNum('alert_disk_pct', $event)" />
                </template>
              </CpSettingRow>
              <CpSettingRow label="CPU 阈值 %" :help="critHint('alert_cpu_pct')">
                <template #control>
                  <NInputNumber :value="alerts.alert_cpu_pct" :min="lim('alert_cpu_pct').min" :max="lim('alert_cpu_pct').max" style="width: 148px; max-width: 100%" :input-props="{ 'aria-label': 'CPU 使用率阈值百分比' }" @update:value="commitNum('alert_cpu_pct', $event)" />
                </template>
              </CpSettingRow>
              <CpSettingRow label="内存阈值 %" :help="critHint('alert_mem_pct')">
                <template #control>
                  <NInputNumber :value="alerts.alert_mem_pct" :min="lim('alert_mem_pct').min" :max="lim('alert_mem_pct').max" style="width: 148px; max-width: 100%" :input-props="{ 'aria-label': '内存使用率阈值百分比' }" @update:value="commitNum('alert_mem_pct', $event)" />
                </template>
              </CpSettingRow>
              <CpSettingRow label="load1 ×核数" help="这一条只决定告警。概览的负载环按物理饱和度变色（满一格是每核一个排队任务），不会跟着这个倍数走。">
                <template #control>
                  <NInputNumber :value="alerts.alert_load1_x" :min="lim('alert_load1_x').min" :max="lim('alert_load1_x').max" style="width: 148px; max-width: 100%" :input-props="{ 'aria-label': '一分钟负载阈值倍数' }" @update:value="commitNum('alert_load1_x', $event)" />
                </template>
              </CpSettingRow>
              <CpSettingRow label="SSL 剩余天数">
                <template #control>
                  <NInputNumber :value="alerts.alert_ssl_days" :min="lim('alert_ssl_days').min" :max="lim('alert_ssl_days').max" style="width: 148px; max-width: 100%" :input-props="{ 'aria-label': 'SSL 剩余天数阈值' }" @update:value="commitNum('alert_ssl_days', $event)" />
                </template>
              </CpSettingRow>
            </div>
          </section>

          <section class="alert-form-section">
            <div class="alert-section-head">
              <h3 class="alert-section-title">应用探活</h3>
              <span>连不上或超时才算异常；收到 4xx / 5xx 仍表示应用有响应。</span>
            </div>
            <div class="alert-fields-grid alert-probe-fields">
              <CpSettingRow label="启用应用探活">
                <template #control>
                  <NSwitch :value="String(alerts.alert_probe) !== '0'" size="small" aria-label="是否启用应用 HTTP 探活" @update:value="commitProbe" />
                </template>
              </CpSettingRow>
              <CpSettingRow label="全局期望状态码" help="失焦或回车即保存">
                <template #control>
                  <NInput :value="alerts.alert_probe_expect" size="small" style="width: 148px; max-width: 100%" placeholder="2xx/3xx" :input-props="{ 'aria-label': '全局探活期望状态码' }" @change="commitExpect" />
                </template>
              </CpSettingRow>
            </div>
            <div class="alert-override-block">
              <div class="alert-override-head">
                <h4>按应用覆写期望状态码</h4>
                <p>覆写值留空时使用上方的全局期望状态码。</p>
              </div>
              <div class="alert-override-list">
                <div v-for="row in probeList" :key="row.name" class="alert-probe-row">
                  <span class="mono-dim cp-break alert-probe-name">{{ row.name }}</span>
                  <NInput :value="row.expect" size="tiny" style="width: 132px; max-width: 100%" placeholder="200 204" :input-props="{ 'aria-label': `${row.name} 的期望状态码` }" @update:value="(v: string) => { row.expect = v; }" />
                  <div class="alert-probe-actions">
                    <NButton size="tiny" tertiary :icon="ico('SaveOutline', 12)" :loading="probeRowBusy === row.name" :disabled="probeRowBusy !== null || probeAdding" @click="saveProbeRow(row)">保存</NButton>
                    <NButton size="tiny" tertiary :icon="ico('TrashOutline', 12)" aria-label="删除该覆写" :loading="probeRowBusy === row.name" :disabled="probeRowBusy !== null || probeAdding" @click="dropProbeRow(row.name)">删除</NButton>
                  </div>
                </div>
                <div v-if="!probeList.length" class="alert-override-empty">
                  <EmptyBox text="还没有按应用覆写，默认全部走全局期望状态码" />
                </div>
                <div class="alert-probe-add">
                  <NInput v-model:value="probeDraft.name" size="tiny" style="width: 148px; max-width: 100%" placeholder="应用名" :input-props="{ 'aria-label': '新增覆写的应用名' }" @keyup.enter="addProbeRow" />
                  <NInput v-model:value="probeDraft.expect" size="tiny" style="width: 132px; max-width: 100%" placeholder="200 204" :input-props="{ 'aria-label': '新增覆写的期望状态码' }" @keyup.enter="addProbeRow" />
                  <NButton size="tiny" tertiary :icon="ico('AddOutline', 12)" :loading="probeAdding" :disabled="probeAdding || probeRowBusy !== null" @click="addProbeRow">新增覆写</NButton>
                </div>
              </div>
            </div>
          </section>

          <section class="alert-form-section">
            <div class="alert-section-head">
              <h3 class="alert-section-title">历史留存</h3>
              <span>限制告警记录的保存时间与数量。</span>
            </div>
            <div class="alert-fields-grid">
              <CpSettingRow label="历史保留天数">
                <template #control>
                  <NInputNumber :value="alerts.alert_keep_days" :min="lim('alert_keep_days').min" :max="lim('alert_keep_days').max" style="width: 148px; max-width: 100%" :input-props="{ 'aria-label': '告警历史保留天数' }" @update:value="commitNum('alert_keep_days', $event)" />
                </template>
              </CpSettingRow>
              <CpSettingRow label="历史上限行">
                <template #control>
                  <NInputNumber :value="alerts.alert_keep_rows" :min="lim('alert_keep_rows').min" :max="lim('alert_keep_rows').max" :step="100" style="width: 148px; max-width: 100%" :input-props="{ 'aria-label': '告警历史最多保留行数' }" @update:value="commitNum('alert_keep_rows', $event)" />
                </template>
              </CpSettingRow>
            </div>
          </section>
        </NForm>
      </section>
      </NCard>
        </div>

        <div v-if="isAdmin && activeSection === 'access'" class="settings-grid">
      <NCard size="small" class="settings-panel">
      <section>
        <div class="sec-head">
          <h2 class="sec-title">防火墙</h2>
          <span class="st" :class="fwTone"><span class="dot" :class="fwTone"></span>{{ fw ? `${fw.tool === 'firewalld' ? 'firewalld' : fw.tool === 'ufw' ? 'ufw' : '未检测到'} ${fw.active ? '已启用' : '未启用'}` : fwError ? '状态没读到' : '检测中…' }}</span>
        </div>
        <span class="cp-help">防火墙规则与启停状态在独立的「防火墙」页面管理；此处仅显示后端检测结果。</span>
        <NSpace vertical :size="12" style="margin-top: var(--space-3)">
          <div v-if="fw?.output" class="log-view" style="max-height: 220px">{{ fw.output }}</div>
          <!-- 摘要读不到时这里不能空着：空着和「还没读到」长得一样，而这一页只给摘要，
               真正的规则表在防火墙页，所以要点明去那一页看得到逐条原因。 -->
          <EmptyBox v-else-if="fwError" text="防火墙状态这一轮没读到，这里只能留空" :hint="fwError" />
          <EmptyBox v-else-if="fw?.tool === 'none'" text="未检测到防火墙工具，请安装 ufw 或 firewalld 后再管理规则" />
          <EmptyBox v-else-if="fw" text="暂无防火墙摘要，可前往防火墙页查看规则" />
        </NSpace>
      </section>
      </NCard>
      <NCard size="small" class="settings-panel">
      <section>
        <div class="sec-head">
          <h2 class="sec-title">面板入口</h2>
          <span class="st" :class="peTone"><span class="dot" :class="peTone"></span>{{ peStateText }}</span>
          <NButton size="small" tertiary type="primary" :icon="ico('GlobeOutline')" :disabled="!canChangePe" @click="openPe">更换域名</NButton>
        </div>
        <span class="cp-help">只更新面板入口的域名与证书引用，不改监听和反代目标。变更会先校验配置、热加载并回环复核；新域名须已有证书且已解析到本机。</span>
        <NSpace vertical :size="12" style="margin-top: var(--space-3)">
          <EmptyBox v-if="panelEntryError" text="面板入口这一轮没读到" :hint="panelEntryError" />
          <NAlert v-else-if="panelEntry?.unreadable" type="warning" :bordered="false" size="small">{{ panelEntry.reason }}</NAlert>
          <EmptyBox v-else-if="panelEntry && !Array.isArray(panelEntry.entries)" text="未获取到入口配置清单，请刷新重试" />
          <EmptyBox v-else-if="panelEntry && !panelEntry.entries.length" text="没有哪份配置反代到面板端口" :hint="panelEntry.reason" />
          <template v-else-if="panelEntry">
            <div v-for="e in panelEntry.entries" :key="e.file" class="pe-row">
              <div class="pe-line"><span class="pe-k">域名</span><span class="cp-break">{{ e.names.join(' ') || '（没有 server_name，只按默认站点服务）' }}</span></div>
              <div class="pe-line"><span class="pe-k">配置</span><span class="cp-break">{{ e.file }}</span></div>
              <div class="pe-line"><span class="pe-k">证书</span><span class="cp-break">{{ e.ssl ? (e.lineage ? `certbot · ${e.lineage}` : '不是 certbot 管的证书，改域名会被拒绝') : '没有 TLS' }}</span></div>
              <div class="pe-line"><span class="pe-k">80 跳转</span><span>{{ e.httpsRedirect ? '有（明文跳 443）' : '没有（明文直通面板）' }}</span></div>
              <div v-if="e.state !== 'ok'" class="pe-line"><span class="pe-k">状态</span><span>{{ e.state === 'missing' ? '文件已不在盘上（nginx 加载的是旧副本）' : `读不动：${e.reason || '未知原因'}` }}</span></div>
            </div>
            <NText v-for="(n, i) in panelEntry.notes || []" :key="i" depth="3" style="font-size: var(--fs-xs)">· {{ n }}</NText>
          </template>
          <EmptyBox v-else text="正在读取面板入口…" />
        </NSpace>
      </section>
      </NCard>
        </div>

        <div v-if="isAdmin && activeSection === 'certificates'" class="settings-grid settings-grid-single">
      <NCard size="small" class="settings-panel settings-panel-narrow">
      <section>
        <div class="sec-head">
          <h2 class="sec-title">证书维护</h2>
          <NButton size="small" tertiary type="primary" :loading="renewing" :disabled="renewing" :icon="ico('SyncOutline')" @click="renew">立即续期</NButton>
        </div>
        <span class="cp-help">手动运行 certbot renew 并核对证书是否实际更新；自动续期状态见安全自检。</span>
        <NSpace vertical :size="12" style="margin-top: var(--space-3)">
          <NText v-if="renewSummary" depth="3" style="font-size: var(--fs-xs)">{{ renewSummary }}</NText>
          <div v-if="renewLog" class="log-view" style="max-height: 220px">{{ renewLog }}</div>
          <EmptyBox v-else text="本次会话还没有执行过续期，点击上方按钮后即可看到 certbot 输出" />
        </NSpace>
      </section>
      </NCard>
        </div>
      </div>
    </div>

    <NDrawer v-model:show="peOpen" :width="peDrawerW">
      <NDrawerContent title="更换面板入口域名" closable>
        <NForm label-placement="top" size="small">
          <NFormItem label="新域名">
            <NInput v-model:value="peDraft" placeholder="panel.example.com" :input-props="{ 'aria-label': '新的面板域名', autocomplete: 'off' }" @keyup.enter="savePe" />
          </NFormItem>
          <NAlert v-if="peMsg" type="error" :bordered="false" size="small" class="pe-alert">{{ peMsg }}</NAlert>
          <NText depth="3" style="font-size: var(--fs-xs)">
            切换后旧域名不再由面板这份配置服务（它自己的 vhost 不会被删）。新域名必须已经有证书，
            并且公网解析已经指向本机——面板的回环复核绕过了 DNS，它证明不了域名在外面能不能解析到这台机器。
          </NText>
        </NForm>
        <template #footer>
          <NSpace justify="end" :size="8">
            <NButton size="small" @click="peOpen = false">取消</NButton>
            <NButton size="small" type="primary" :loading="peSaving" :disabled="peSaving || !peDraft.trim()" @click="savePe">切换</NButton>
          </NSpace>
        </template>
      </NDrawerContent>
    </NDrawer>
    <NDrawer
      v-model:show="agentKeyOpen"
      :width="peDrawerW"
      @update:show="(show: boolean) => { if (!show) newlyCreatedKey = ''; }"
    >
      <NDrawerContent title="创建智能体 API Key" closable>
        <NForm label-placement="top" size="small">
          <NFormItem label="名称"><NInput v-model:value="agentKeyDraft.name" placeholder="例如 deploy-bot" maxlength="64" /></NFormItem>
          <NFormItem label="权限域"><NSelect v-model:value="agentKeyDraft.scopes" multiple :options="scopeOptions" :max-tag-count="isMobile ? 1 : 4" :disabled="!agentScopes.length" /></NFormItem>
          <NFormItem label="有效期（天）">
            <NInputNumber
              v-model:value="agentKeyDraft.expires_days"
              :min="expiryDays.min"
              :max="expiryDays.max"
              style="width: 140px; max-width: 100%"
            />
          </NFormItem>
          <NAlert v-if="newlyCreatedKey" type="warning" :show-icon="false">
            <div>完整密钥只显示一次，请立即复制并保存到智能体的密钥管理器。</div>
            <div class="agent-token">{{ newlyCreatedKey }}</div>
            <NButton size="small" tertiary :icon="ico('CopyOutline')" @click="copyAgentKey">复制完整密钥</NButton>
          </NAlert>
        </NForm>
        <template #footer>
          <NSpace justify="end" :size="8">
            <NButton size="small" @click="agentKeyOpen = false">关闭</NButton>
            <NButton v-if="!newlyCreatedKey" size="small" type="primary" :loading="agentKeyBusy" :disabled="agentKeyBusy || !expiryDays.max || !agentScopes.length" @click="createAgentKey">创建</NButton>
          </NSpace>
        </template>
      </NDrawerContent>
    </NDrawer>
    <NDrawer v-model:show="chanOpen" :width="chanDrawerW">
      <NDrawerContent :title="chanMeta.label" closable>
        <NForm label-placement="top" size="small">
          <NFormItem :label="chanMeta.label">
            <NInput v-model:value="chanDraft" :type="chanMeta.secret ? 'password' : 'text'" :show-password-on="chanMeta.secret ? 'click' : undefined" :placeholder="chanMeta.placeholder" :input-props="{ 'aria-label': chanMeta.label }" />
          </NFormItem>
        </NForm>
        <template #footer>
          <NSpace justify="end" :size="8">
            <NButton size="small" @click="chanOpen = false">取消</NButton>
            <NButton size="small" type="primary" :disabled="chanSaving" @click="saveChan">确定</NButton>
          </NSpace>
        </template>
      </NDrawerContent>
    </NDrawer>
    <NDrawer v-model:show="twOpen" :width="twDrawerW">
      <NDrawerContent :title="twMode === 'enable' ? '开启两步验证' : '关闭两步验证'" closable>
        <NForm label-placement="top" size="small">
          <NAlert v-if="twMode === 'disable'" type="warning" :bordered="false" size="small" class="tw-alert">
            关闭之后这个账号只用口令就能登录，其它设备上的登录态会一起作废（本浏览器不用重登）。验证器不在手边就别在这里绕：
            让 root 在服务器上执行 choyeonctl user 2fa-disable {{ getUsername() }} --yes，它同样会吊销该账号的全部会话。
          </NAlert>
          <NFormItem label="本账号口令">
            <NInput
              v-model:value="twDraft.password"
              type="password"
              show-password-on="click"
              placeholder="再核对一次"
              :input-props="{ 'aria-label': '本账号口令', autocomplete: 'current-password' }"
            />
          </NFormItem>
          <template v-if="twMode === 'enable' && twStep === 'scan'">
            <div class="tw-qr">
              <img v-if="twQr" :src="twQr" width="220" height="220" style="max-width: 100%; height: auto" alt="两步验证绑定二维码" />
              <NText v-else depth="3" style="font-size: var(--fs-xs)">二维码没出来，用验证器的手工录入填下面两行。</NText>
            </div>
            <div class="tw-key">
              <span class="tw-key-label">密钥（手工录入）</span>
              <code class="mono">{{ twSecret.secret }}</code>
              <NButton size="tiny" tertiary :icon="ico('CopyOutline', 12)" aria-label="复制密钥" @click="copyTw(twSecret.secret, '密钥')">复制</NButton>
            </div>
            <div class="tw-key">
              <span class="tw-key-label">otpauth 链接</span>
              <code class="mono">{{ twSecret.otpauth }}</code>
              <NButton size="tiny" tertiary :icon="ico('CopyOutline', 12)" aria-label="复制 otpauth 链接" @click="copyTw(twSecret.otpauth, '链接')">复制</NButton>
            </div>
          </template>
          <!-- 动态口令只在"能填了"的时候出现：enable 要等密钥生成完（否则框在、验证器里却还没有
               这个账号，填什么都错），disable 则要立刻填。 -->
          <NFormItem
            v-if="twMode === 'disable' || twStep === 'scan'"
            :label="`动态口令（每 ${twofa?.period || 30} 秒换一枚）`"
          >
            <NInput
              v-model:value="twDraft.code"
              :maxlength="twofa?.digits"
              placeholder="验证器里当前那一枚"
              :input-props="{ 'aria-label': '动态口令', inputmode: 'numeric', autocomplete: 'one-time-code' }"
              @keyup.enter="commitTwofa"
            />
          </NFormItem>
          <NText v-if="twMode === 'enable' && twStep === 'scan'" depth="3" class="tw-note">
            这一刻请让验证器和这个页面同时开着：密钥只在本次响应里给一次，没扫完就关掉抽屉只能重新生成。
          </NText>
        </NForm>
        <template #footer>
          <NSpace justify="end" :size="8">
            <NButton size="small" @click="twOpen = false">取消</NButton>
            <NButton
              v-if="twMode === 'enable' && twStep === 'password'"
              size="small"
              type="primary"
              :loading="twBusy"
              :disabled="twBusy"
              @click="startTwofa"
            >生成密钥</NButton>
            <NButton v-else size="small" type="primary" :loading="twBusy" :disabled="twBusy" @click="commitTwofa">
              {{ twMode === 'enable' ? '开启' : '确认关闭' }}
            </NButton>
          </NSpace>
        </template>
      </NDrawerContent>
    </NDrawer>
  </div>
</template>

<style scoped>
/* 分类、面板与表单分组依次递减。 */
.sec-head { display: flex; align-items: center; justify-content: space-between; gap: var(--space-3); flex-wrap: wrap; }
.sec-title { margin: 0; font-size: 16px; font-weight: 600; line-height: var(--lh-title); color: var(--cp-text-strong); }
.tw-alert { margin-bottom: var(--space-3); }
/* 二维码要留够边距且别被抽屉挤扁：220px 是验证器在 30cm 外能稳定扫出的下限附近，再小就要凑近镜头 */
.tw-qr { display: flex; justify-content: center; padding: var(--space-3) 0; }
.tw-qr img { width: 220px; height: 220px; max-width: 100%; border-radius: var(--radius-md); }
.tw-key { display: flex; align-items: center; gap: var(--space-2); flex-wrap: wrap; margin: 0 0 var(--space-3); }
.tw-key-label { flex: 0 0 auto; font-size: var(--fs-xs); color: var(--cp-text-dim); }
/* user-select: all 点一下就整段选中：密钥和 otpauth 都是要一次抄走的串，逐字符选反而麻烦 */
.tw-key code { flex: 1 1 auto; min-width: 0; font-size: var(--fs-xs); line-height: 1.6; color: var(--cp-text-strong); word-break: break-all; user-select: all; }
.tw-note { display: block; margin-top: var(--space-2); font-size: var(--fs-xs); }
/* 面板入口：一项一行，标签定宽、值可折断（配置路径与域名列表都长） */
.pe-row { display: flex; flex-direction: column; gap: 2px; }
.pe-line { display: flex; gap: var(--space-3); font-size: var(--fs-xs); line-height: 1.7; min-width: 0; }
.pe-k { flex: 0 0 56px; color: var(--cp-text-dim); }
/* 拒绝文案里有 certbot 命令，必须原样可读可复制 */
.pe-alert { white-space: pre-wrap; word-break: break-word; }
.agent-key-row { display: flex; align-items: center; justify-content: space-between; gap: var(--space-3); padding: var(--space-3); border: 1px solid var(--cp-border); border-radius: var(--radius-md); background: var(--cp-bg-soft); }
.agent-key-main { display: flex; min-width: 0; flex-direction: column; gap: 2px; }
.agent-token { margin: var(--space-2) 0; padding: var(--space-2); border-radius: var(--radius-sm); background: var(--cp-bg-soft); color: var(--cp-text-strong); font-family: var(--font-mono); font-size: var(--fs-xs); overflow-wrap: anywhere; user-select: all; }
.settings-workspace { display: grid; grid-template-columns: 196px minmax(0, 1fr); align-items: start; gap: var(--space-4); min-width: 0; }
.settings-nav { position: sticky; top: var(--space-3); display: flex; flex-direction: column; gap: 4px; min-width: 0; padding: var(--space-2); border: 1px solid var(--cp-border); border-radius: 12px; background: var(--cp-bg-1); }
.settings-nav > button { display: flex; align-items: center; justify-content: flex-start; gap: var(--space-2); width: 100%; min-width: 0; min-height: 40px; padding: 0 var(--space-3); border: 0; border-radius: var(--radius); background: transparent; color: var(--cp-text-dim); font: inherit; font-size: var(--fs-sm); text-align: left; cursor: pointer; transition: background-color var(--dur) var(--ease), color var(--dur) var(--ease); }
.settings-nav > button > span { min-width: 0; overflow-wrap: anywhere; }
.settings-nav > button[aria-current="page"] { background: var(--cp-selected); color: var(--cp-brand); font-weight: 600; }
.settings-nav > button:focus-visible { outline: 2px solid var(--cp-brand); outline-offset: 2px; }
.settings-nav > button:hover:not([aria-current="page"]) { color: var(--cp-text); background: var(--cp-hover); }
.settings-main { min-width: 0; }
.settings-main:only-child { grid-column: 1 / -1; }
.settings-grid > :only-child { grid-column: 1 / -1; }
.settings-pane-head { display: flex; align-items: flex-end; justify-content: space-between; gap: var(--space-3); margin: 0 0 var(--space-4); padding: 0 0 var(--space-3); border-bottom: 1px solid var(--cp-border); }
.settings-pane-head h2 { margin: 0; color: var(--cp-text-strong); font-size: 20px; line-height: 1.4; font-weight: 600; }
.settings-pane-head p { margin: var(--space-1) 0 0; color: var(--cp-text-mute); font-size: var(--fs-xs); }
.settings-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); align-items: start; gap: var(--space-3); min-width: 0; }
.settings-grid-single { grid-template-columns: minmax(0, 900px); }
.settings-panel { min-width: 0; }
.settings-panel :deep(.n-card__content) { padding: 20px; }
.settings-panel-narrow { max-width: 900px; }
.settings-panel .sec-head { margin-bottom: var(--space-2); }
.alerts-form { width: 100%; max-width: none; display: flex; flex-direction: column; gap: 24px; }
.alert-form-section { min-width: 0; }
.alert-section-head { display: flex; align-items: baseline; flex-wrap: wrap; gap: 4px 12px; margin-bottom: 16px; padding-bottom: 8px; border-bottom: 1px solid var(--cp-border); }
.alert-section-title { margin: 0; color: var(--cp-text-strong); font-size: 15px; font-weight: 600; line-height: 1.4; }
.alert-section-head > span { color: var(--cp-text-mute); font-size: var(--fs-xs); line-height: 1.5; }
.alert-fields-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); column-gap: 28px; row-gap: 20px; }
.alert-fields-grid :deep(.n-form-item) { margin-bottom: 0; }
.alert-fields-grid :deep(.n-form-item-label) { color: var(--cp-text-dim); font-size: var(--fs-sm); font-weight: 500; line-height: 1.5; padding-bottom: 4px; }
.alert-fields-grid :deep(.cp-set-main) { gap: 2px; }
.alert-override-block { margin-top: 24px; padding-top: 16px; border-top: 1px solid var(--cp-border); }
.alert-override-head h4 { margin: 0; color: var(--cp-text-strong); font-size: var(--fs-sm); font-weight: 600; }
.alert-override-head p { margin: 4px 0 0; color: var(--cp-text-mute); font-size: var(--fs-xs); line-height: 1.5; }
.alert-override-list { display: grid; gap: 8px; margin-top: 12px; }
.alert-probe-row { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; min-width: 0; padding: 8px 12px; border: 1px solid var(--cp-border); border-radius: var(--radius-sm); background: color-mix(in srgb, var(--cp-bg-soft) 55%, transparent); }
.alert-probe-name { flex: 1 1 148px; }
.alert-probe-actions { display: inline-flex; align-items: center; gap: 4px; }
.alert-override-empty { padding: 8px 0; color: var(--cp-text-mute); }
.alert-probe-add { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; padding-top: 4px; }
.alert-fields-grid :deep(.n-form-item-feedback-wrapper) { min-height: 0; }
@media (max-width: 1100px) {
  .settings-workspace { grid-template-columns: minmax(0, 1fr); gap: var(--space-3); }
  .settings-nav { position: static; display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); padding: var(--space-1); }
  .settings-nav > button { min-height: 44px; justify-content: center; padding-inline: var(--space-2); font-size: var(--fs-xs); }
}
@media (max-width: 640px) {
  .agent-key-row { align-items: flex-start; flex-wrap: wrap; }
  .settings-grid { grid-template-columns: minmax(0, 1fr); }
  .settings-nav { gap: 2px; }
  .settings-nav > button { min-height: 56px; flex-direction: column; gap: 4px; padding-inline: 4px; line-height: 1.4; }
  .settings-pane-head { align-items: flex-start; }
  .settings-pane-head h2 { font-size: var(--fs-lg); }
  .settings-panel :deep(.n-card__content) { padding: var(--space-3); }
}
@media (max-width: 640px) {
  .alerts-form { gap: 20px; }
  .alert-section-head { align-items: flex-start; flex-direction: column; gap: 4px; margin-bottom: 12px; }
  .alert-fields-grid { grid-template-columns: minmax(0, 1fr); row-gap: 16px; }
  .alert-probe-row { align-items: flex-start; }
  .alert-probe-name { flex-basis: 100%; }
  .alert-probe-add > :deep(.n-input) { flex: 1 1 130px; }
}
</style>
