<script setup lang="ts">
import { computed, h, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import {
  NLayout, NLayoutSider, NMenu, NSpace, NText, NModal, NInput, NDrawer, NDrawerContent, NIcon, NDropdown, useMessage,
} from 'naive-ui';
import { NButton } from './ui';
import { setToken, getRole, getUsername, getNickname, setNickname, getAvatar, setAvatar, clearSession, api, req } from './api';
import { icon, icons } from './icons';
import { ADMIN_ONLY, TITLES } from './router';
import PageFinder from './components/PageFinder.vue';
import LogoMark from './components/LogoMark.vue';
import type { ThemeOrigin } from './themeReveal';

const props = defineProps<{ themeMode?: 'dark' | 'light' }>();
const emit = defineEmits<{ 'update:themeMode': [mode: 'dark' | 'light', origin?: ThemeOrigin] }>();

const route = useRoute();
const router = useRouter();
const msg = useMessage();
const collapsed = ref(false);
const showPwd = ref(false);
const showProfile = ref(false);
const showLogout = ref(false);
// 取消退出后把焦点还给账号菜单：NModal 关闭时会把 activeElement 清成 body，
// 键盘用户否则要从页首重新 Tab 回来。post + nextTick 排在弹窗自己的焦点回收之后。
watch(showLogout, (visible) => {
  if (visible) return;
  nextTick(() => document.querySelector<HTMLElement>('.user-chip')?.focus());
}, { flush: 'post' });
const oldPwd = ref('');
const newPwd = ref('');
const pwdBusy = ref(false);
const profileBusy = ref(false);
const editNickname = ref('');
const editAvatar = ref('');
const avatarBusy = ref(false);
const renewing = ref(false);
const fileInput = ref<HTMLInputElement | null>(null);

// .cp-scroll 是常驻容器，不跟着路由重置的话，新页面会继承上一页的滚动位置，
// 用户看到的是"点进去从半截开始"。
const scrollEl = ref<HTMLElement | null>(null);
watch(
  () => route.fullPath,
  () => nextTick(() => { if (scrollEl.value) scrollEl.value.scrollTop = 0; }),
);

const viewport = ref(window.innerWidth);
const isMobile = computed(() => viewport.value <= 900);
const drawer = ref(false);
// 名字/头像已在 api.ts 里改成响应式 ref，换账号会立即刷新；profileTick 只留作
// 「资料弹窗刚关掉」这一拍的兜底依赖，保证保存资料/上传头像后顶栏也不滞后。
const profileTick = ref(0);
watch(showProfile, (v) => { if (!v) profileTick.value += 1; });
const isLogin = computed(() => route.path === '/login');
const isAdmin = computed(() => getRole() === 'admin');
const displayName = computed(() => (profileTick.value, getNickname() || getUsername() || '管理员'));
const avatarUrl = computed(() => (profileTick.value, getAvatar()));
const pageTitle = computed(() =>
  (route.meta.title as string) || TITLES[route.path] || 'choyeon panel',
);
// 二级页高亮所属一级菜单：/apps/3 -> 应用，/backups/files -> 备份
const active = computed(() => {
  const top = `/${route.path.split('/')[1] || ''}`;
  return top === '/apps' || top === '/backups' ? top : route.path;
});
const ico = (name: string, size = 18) => icon(name, size);

function onResize() {
  viewport.value = window.innerWidth;
  if (!isMobile.value) drawer.value = false;
}

// 页脚版本号读 /api/health（公开端点，不需要 token）。取不到就整块不显示，
// 而不是写死一个字符串——那会比"没有版本"更容易骗人。
const panelVersion = ref('');
onMounted(() => {
  onResize();
  window.addEventListener('resize', onResize);
  req('/health').then((d: any) => { if (d?.version) panelVersion.value = String(d.version); }).catch(() => {});
});
onBeforeUnmount(() => window.removeEventListener('resize', onResize));

async function renewNow() {
  renewing.value = true;
  try {
    const r = await api.certbotRenew();
    // 后端按到期日的实际变化给出结论，这里照它说：写死「续期检查完成」会把
    // 「一张都没到期」说成像是续好了。
    msg.success(r.summary || 'certbot 已执行');
  } catch (e: any) {
    msg.error(e.message);
  } finally {
    renewing.value = false;
  }
}

const MENU_ICON: Record<string, string> = {
  '/dashboard': 'SpeedometerOutline',
  '/apps': 'ApplicationsOutline',
  '/services': 'ServerOutline',
  '/db': 'CloudOutline',
  '/sites': 'GlobeOutline',
  '/backups': 'TimeOutline',
  '/alerts': 'AlertCircleOutline',
  '/cron': 'SyncOutline',
  '/logs': 'CodeSlashOutline',
  '/logsearch': 'DocumentTextOutline',
  '/files': 'FolderOpenOutline',
  '/terminal': 'TerminalOutline',
  '/doctor': 'ShieldCheckmarkOutline',
  '/firewall': 'ShieldOutline',
  '/users': 'PeopleOutline',
  '/audit': 'GitNetworkOutline',
  '/settings': 'SettingsOutline',
};

/* 侧栏分组照抄 1Panel 的 Sidebar/SubItem.vue 规则：用**嵌套子菜单**（不是
   el-menu 的 type:'group'，1Panel 根本没有分组标题项），并且"只有一个孩子的父项
   直接升级成普通菜单项"（v-if="children.length > 1" ? sub-menu : item）。
   只读账号下多个分组会只剩一项，如果不升级就会多出一层无意义的折叠。 */
const MENU_GROUPS: { label: string; icon: string; items: string[] }[] = [
  { label: '网站与服务', icon: 'GlobeOutline', items: ['/apps', '/sites', '/services', '/db'] },
  { label: '数据与备份', icon: 'TimeOutline', items: ['/backups', '/cron', '/files'] },
  { label: '日志与告警', icon: 'DocumentTextOutline', items: ['/alerts', '/logs', '/logsearch'] },
  { label: '运维工具', icon: 'BuildOutline', items: ['/firewall', '/terminal', '/doctor'] },
  { label: '面板管理', icon: 'SettingsOutline', items: ['/users', '/audit', '/settings'] },
];

function menuItem(k: string, iconSize = 18) {
  return { label: TITLES[k], key: k, icon: ico(MENU_ICON[k], iconSize) };
}

/* 两级图标不同尺寸：一级是章节块（18px），二级是细项（16px）——图标大小
   也是层级语言的一部分，跟字号/缩进一起把"父强子弱"读出来。 */
const menuOptions = computed(() => {
  const out: any[] = [menuItem('/dashboard')];
  for (const g of MENU_GROUPS) {
    const keys = g.items.filter((k) => !ADMIN_ONLY.includes(k) || isAdmin.value);
    if (!keys.length) continue;
    if (keys.length === 1) out.push(menuItem(keys[0]));
    else {
      out.push({
        label: g.label,
        key: `grp:${g.label}`,
        icon: ico(g.icon, 18),
        children: keys.map((k) => menuItem(k, 16)),
      });
    }
  }
  return out;
});

function go(key: string) {
  if (key.startsWith('grp:')) return; // 父项只做展开，不导航
  drawer.value = false;
  router.push(key);
}

const activeGroup = computed(() => MENU_GROUPS.find(g => g.items.includes(active.value)));
const expandedKeys = ref<string[]>(['grp:网站与服务']);
watch(activeGroup, (group) => {
  if (!group) return;
  const key = `grp:${group.label}`;
  if (!expandedKeys.value.includes(key)) expandedKeys.value.push(key);
}, { immediate: true });

const navLabel = computed(() => isMobile.value ? '打开导航菜单' : collapsed.value ? '展开侧栏' : '收起侧栏');
const destinations = computed(() => menuOptions.value.flatMap(item => item.children ?? [item]));
watch(() => route.path, () => {
  drawer.value = false;
  if (isLogin.value) {
    showPwd.value = showProfile.value = showLogout.value = false;
    expandedKeys.value = ['grp:网站与服务'];
  }
});
watch(showPwd, visible => {
  if (!visible) oldPwd.value = newPwd.value = '';
});

async function doLogout() {
  // 先让服务端吊销 token，再清本地。只清本地的话，那枚签名票据在 TTL（默认 12 小时）内
  // 依然是有效的面板凭证：从开发工具里复制走、共用电脑没退干净，都是这么留下的。
  try {
    await api.logout();
  } catch {
    // 吊销失败不能把人锁在面板里——没有"退出不了"的退出按钮，照样清本地。
    // 但要如实说一句：本地是退干净了，服务端那张票据这一轮没被吊销（默认 12 小时内仍有效），
    // 共用电脑/令牌被复制时这个差别很重要，静默吞掉会让人以为已经彻底失效。
    msg.warning('已退出本机，但服务端未能吊销本次登录凭证，请稍后在用户管理里撤销该账号会话。');
  }
  clearSession();
  router.replace('/login');
}

async function doChangePwd() {
  if (pwdBusy.value || !oldPwd.value || newPwd.value.length < 8) return;
  pwdBusy.value = true;
  try {
    const r = await api.changePassword(oldPwd.value, newPwd.value);
    if (r?.token) setToken(r.token);
    oldPwd.value = newPwd.value = '';
    showPwd.value = false;
    msg.success('密码已修改');
  } catch (e: any) {
    msg.error(e.message);
  } finally {
    pwdBusy.value = false;
  }
}

function openProfile() {
  editNickname.value = getNickname();
  editAvatar.value = getAvatar();
  showProfile.value = true;
}

async function doSaveProfile() {
  profileBusy.value = true;
  try {
    const r = await api.updateProfile(editNickname.value, editAvatar.value);
    setNickname(r.nickname || '');
    setAvatar(r.avatar || '');
    showProfile.value = false;
    msg.success('个人资料已更新');
  } catch (e: any) {
    msg.error(e.message);
  } finally {
    profileBusy.value = false;
  }
}

// ---------- 头像上传：浏览器端裁剪压缩成 256px 方图，再按原始字节 POST ----------
// 不引第三方图库依赖：中心裁剪 + canvas 缩放足够把 4MB 手机照压到 20-80KB，
// 而直接把原图丢给后端既撑体积又让 GET 回读变慢（头像在每页都渲染）。
const AVA_SIDE = 256;

function cropToSquare(file: File, side: number): Promise<Blob> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      const w = img.naturalWidth;
      const hh = img.naturalHeight;
      if (!w || !hh) {
        reject(new Error('图片尺寸为 0，无法处理'));
        return;
      }
      const crop = Math.min(w, hh);
      const cv = document.createElement('canvas');
      cv.width = side;
      cv.height = side;
      const ctx = cv.getContext('2d');
      if (!ctx) {
        reject(new Error('当前浏览器不支持图片处理'));
        return;
      }
      // JPEG 没有透明通道：PNG 直接转会让透明区变黑块，先铺一层底色再画
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, side, side);
      ctx.drawImage(img, (w - crop) / 2, (hh - crop) / 2, crop, crop, 0, 0, side, side);
      cv.toBlob(
        (b) => (b ? resolve(b) : reject(new Error('图片压缩失败'))),
        'image/jpeg',
        0.88,
      );
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('图片无法解码，换一张试试'));
    };
    img.src = url;
  });
}

async function onPickAvatar(ev: Event) {
  const input = ev.target as HTMLInputElement;
  const file = input.files?.[0];
  // 清空 value：否则连续选同一个文件不会触发 change，看起来像"按钮没反应"
  input.value = '';
  if (!file) return;
  if (!/^image\/(png|jpe?g|webp|gif)$/.test(file.type)) {
    msg.error('只支持 PNG / JPEG / WebP / GIF');
    return;
  }
  avatarBusy.value = true;
  try {
    const blob = await cropToSquare(file, AVA_SIDE);
    const r = await api.uploadAvatar(blob);
    editAvatar.value = r.avatar;
    setAvatar(r.avatar);
    profileTick.value += 1;
    msg.success(`头像已更新（${Math.round(blob.size / 1024)}KB）`);
  } catch (e: any) {
    msg.error(e.message);
  } finally {
    avatarBusy.value = false;
  }
}

const userOptions = computed(() => [
  { label: '编辑资料', key: 'profile', icon: () => h(NIcon, { size: 16 }, { default: () => h(icons.PersonCircleOutline) }) },
  { label: '修改密码', key: 'password', icon: () => h(NIcon, { size: 16 }, { default: () => h(icons.KeyOutline) }) },
  { type: 'divider', key: 'd1' },
  { label: '退出登录', key: 'logout', icon: () => h(NIcon, { size: 16 }, { default: () => h(icons.ArrowForwardOutline) }) },
]);

function onUserSelect(key: string) {
  if (key === 'profile') openProfile();
  else if (key === 'password') showPwd.value = true;
  else if (key === 'logout') showLogout.value = true;
}

const themeIcon = computed(() => (props.themeMode === 'light' ? 'MoonOutline' : 'SunnyOutline'));
// 圆形动效的圆心取按钮自身位置，所以要把点击事件里的元素几何一起交给 App.vue
function toggleTheme(ev: MouseEvent) {
  const b = (ev.currentTarget as HTMLElement | null)?.getBoundingClientRect();
  const origin = b ? { x: b.left + b.width / 2, y: b.top + b.height / 2 } : undefined;
  emit('update:themeMode', props.themeMode === 'light' ? 'dark' : 'light', origin);
}
</script>

<template>
  <router-view v-if="isLogin" />

  <NLayout v-else class="cp-shell" has-sider>
    <NLayoutSider
      v-if="!isMobile"
      collapse-mode="width"
      :collapsed-width="68"
      :width="208"
      :collapsed="collapsed"
      bordered
      :native-scrollbar="false"
      class="cp-sider"
    >
      <div class="logo" :class="{ mini: collapsed }">
        <LogoMark />
        <span v-if="!collapsed" class="logo-text">choyeon <b>panel</b></span>
      </div>
      <nav class="cp-nav" aria-label="主导航">
        <NMenu
          :indent="18"
          :collapsed-icon-size="19"
          :collapsed="collapsed"
          :collapsed-width="68"
          :value="active"
          :options="menuOptions"
          :expanded-keys="expandedKeys"
          @update:expanded-keys="(k: string[]) => (expandedKeys = k)"
          @update:value="(k: string) => go(k)"
        />
      </nav>
    </NLayoutSider>

    <NDrawer v-else v-model:show="drawer" :width="Math.min(288, Math.floor(viewport * 0.9))" placement="left">
      <NDrawerContent closable :native-scrollbar="false" body-content-style="padding: 0">
        <template #header>
          <div class="logo">
            <LogoMark />
            <span class="logo-text">choyeon <b>panel</b></span>
          </div>
        </template>
        <nav class="cp-nav" aria-label="主导航">
          <NMenu
            :indent="18"
            :value="active"
            :options="menuOptions"
            :expanded-keys="expandedKeys"
            @update:expanded-keys="(k: string[]) => (expandedKeys = k)"
            @update:value="(k: string) => go(k)"
          />
        </nav>
      </NDrawerContent>
    </NDrawer>

    <div class="cp-main">
      <header class="cp-header">
        <div class="cp-location">
          <NButton
            quaternary size="small" :title="navLabel" :aria-label="navLabel"
            :aria-expanded="isMobile ? drawer : !collapsed"
            :icon="ico('MenuOutline', 20)"
            @click="isMobile ? (drawer = true) : (collapsed = !collapsed)"
          />
          <template v-if="activeGroup && !isMobile">
            <span>{{ activeGroup.label }}</span>
            <NIcon :component="icons.ChevronForwardOutline" :size="13" aria-hidden="true" />
          </template>
          <span class="cp-title" aria-current="page">{{ pageTitle }}</span>
        </div>
        <div class="cp-tools">
          <PageFinder :items="destinations" :mobile="isMobile" @select="go" />
          <NButton v-if="isAdmin && !isMobile" size="small" tertiary :loading="renewing" @click="renewNow">
            <template #icon><NIcon :component="icons.ShieldCheckmarkOutline" :size="16" /></template>
            续期证书
          </NButton>

          <NButton
            quaternary circle size="small"
            :title="themeIcon === 'MoonOutline' ? '切换深色模式' : '切换浅色模式'"
            :aria-label="themeIcon === 'MoonOutline' ? '切换深色模式' : '切换浅色模式'"
            @click="toggleTheme"
          >
            <template #icon><NIcon :component="icons[themeIcon]" :size="18" /></template>
          </NButton>

          <NDropdown trigger="click" placement="bottom-end" :options="userOptions" :on-select="onUserSelect">
            <button class="user-chip" type="button" aria-haspopup="menu" :aria-label="`账号菜单，当前：${displayName}`">
              <span class="avatar">
                <img v-if="avatarUrl" :src="avatarUrl" alt="" />
                <NIcon v-else :component="icons.PersonCircleOutline" :size="24" />
              </span>
              <span v-if="!isMobile" class="user-name">{{ displayName }}</span>
              <NIcon v-if="!isMobile" :component="icons.ChevronForwardOutline" :size="12" class="chip-caret" aria-hidden="true" />
            </button>
          </NDropdown>
        </div>
      </header>

      <main ref="scrollEl" class="cp-scroll" :aria-label="pageTitle">
        <router-view v-slot="{ Component }">
          <!-- 不用 mode="out-in"：那会让旧页面先播完再进新页面，切页固定多等一拍（约 200ms 空白）。
               叠层淡出期间旧页面绝对定位，不占高度，新页面立刻接管布局。 -->
          <transition name="page"><component :is="Component" /></transition>
        </router-view>
      </main>
      <footer v-if="!isMobile" class="cp-footer">
        <span class="cp-footer-copy">Copyright © 2026 choyeon</span>
        <span v-if="panelVersion" class="cp-footer-ver">choyeon panel {{ panelVersion }}</span>
      </footer>
    </div>

    <NModal v-model:show="showPwd" preset="card" title="修改密码" style="width: 400px; max-width: 94vw">
      <NSpace vertical :size="12">
        <NInput
          v-model:value="oldPwd"
          type="password"
          placeholder="原密码"
          autocomplete="current-password"
          maxlength="1024"
          :input-props="{ 'aria-label': '原密码' }"
          @keyup.enter="doChangePwd"
        />
        <NInput
          v-model:value="newPwd"
          type="password"
          placeholder="新密码（8–128 位）"
          maxlength="128"
          autocomplete="new-password"
          :input-props="{ 'aria-label': '新密码' }"
          @keyup.enter="doChangePwd"
        />
        <NSpace justify="end" :size="8">
          <NButton tertiary @click="showPwd = false">取消</NButton>
          <NButton type="primary" class="cp-press" :loading="pwdBusy" :disabled="!oldPwd || newPwd.length < 8" @click="doChangePwd">
            确认修改
          </NButton>
        </NSpace>
      </NSpace>
    </NModal>

    <NModal v-model:show="showProfile" preset="card" title="个人资料" style="width: 440px; max-width: 94vw">
      <NSpace vertical :size="16">
        <div class="profile-avatar-preview">
          <span class="avatar-lg">
            <img v-if="editAvatar" :src="editAvatar" alt="" />
            <NIcon v-else :component="icons.PersonCircleOutline" :size="48" color="var(--cp-text-mute)" />
          </span>
        </div>
        <div class="field">
          <label>昵称</label>
          <NInput v-model:value="editNickname" placeholder="显示名称（最多 32 字）" :input-props="{ 'aria-label': '昵称' }" maxlength="32" />
        </div>
        <div class="field">
          <label>头像 URL</label>
          <NSpace :size="8" :wrap="false">
            <NInput v-model:value="editAvatar" placeholder="https://… （留空使用默认头像）" :input-props="{ 'aria-label': '头像 URL' }" maxlength="256" />
            <NButton tertiary :loading="avatarBusy" :icon="ico('CloudUploadOutline', 16)" @click="fileInput?.click()">上传</NButton>
          </NSpace>
          <input ref="fileInput" type="file" accept="image/png,image/jpeg,image/webp,image/gif" class="hidden-file" @change="onPickAvatar" />
          <NText depth="3" class="field-hint">上传自动中心裁剪为 256×256 并压缩到约 50KB，无需图床链接。</NText>
        </div>
        <NSpace justify="end" :size="8">
          <NButton tertiary @click="showProfile = false">取消</NButton>
          <NButton type="primary" class="cp-press" :loading="profileBusy" @click="doSaveProfile">保存</NButton>
        </NSpace>
      </NSpace>
    </NModal>

    <NModal
      v-model:show="showLogout"
      preset="dialog"
      type="warning"
      title="退出登录"
      :aria-label="'退出登录'"
      content="退出会注销该账号的全部登录（包括其他浏览器与设备上的），之后需要重新输入账号密码才能进入面板。"
      positive-text="退出"
      negative-text="取消"
      :positive-button-props="{ type: 'warning' }"
      style="width: 380px; max-width: 94vw"
      @positive-click="doLogout"
    />
  </NLayout>
</template>

<style scoped>
.cp-shell { height: var(--viewport-h); }
.cp-nav { padding: var(--space-4) 0; }
.cp-nav :deep(.n-menu) {
  padding: 0 var(--menu-pad-x);
  --n-item-text-color: var(--cp-text) !important;
  --n-item-icon-color: var(--cp-text-dim) !important;
  --n-arrow-color: var(--cp-text-mute) !important;
}
.cp-nav :deep(.n-menu--collapsed) { padding-inline: 0; }
.cp-nav :deep(.n-menu-item) { margin-top: 4px; }
.cp-nav :deep(.n-menu-item-content) { border-radius: 8px; }
.cp-nav :deep(.n-menu-item-content:hover) { background: var(--cp-hover); }
.cp-nav :deep(.n-menu-item-content--selected) { background: var(--cp-selected); }
.cp-nav :deep(.n-menu-item-content--selected::after) {
  content: '';
  position: absolute;
  left: 0;
  top: 25%;
  width: 3px;
  height: 50%;
  border-radius: var(--radius-pill);
  background: var(--cp-brand);
}
.cp-nav :deep(.n-menu:not(.n-menu--collapsed) .n-menu-item-content) { padding-left: 14px !important; }
.cp-nav :deep(.n-menu:not(.n-menu--collapsed) .n-submenu-children .n-menu-item-content) { padding-left: 30px !important; }
.cp-nav :deep(.n-submenu-children .n-menu-item),
.cp-nav :deep(.n-submenu-children .n-menu-item-content) { height: 36px; }
.cp-nav :deep(.n-menu-item-content-header) { font-size: var(--fs-md); font-weight: 550; }
.cp-nav :deep(.n-submenu-children .n-menu-item-content-header) { font-size: var(--fs-sm); font-weight: 400; }
.cp-nav :deep(.n-menu-item-content--selected .n-menu-item-content-header) { font-weight: 650; }
.logo {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 0 22px;
  height: var(--header-h);
  border-bottom: 1px solid var(--cp-border);
  white-space: nowrap;
}
.logo.mini { padding: 0; justify-content: center; }
.logo-text { font-size: 17px; font-weight: 650; letter-spacing: -0.025em; color: var(--cp-text-strong); }
.logo-text b { color: var(--cp-brand); }
.cp-main {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  height: var(--viewport-h);
  overflow: hidden;
}
.cp-header {
  height: var(--header-h);
  min-height: var(--header-h);
  flex-shrink: 0;
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 0 var(--space-5);
  gap: var(--space-3);
  border-bottom: 1px solid var(--cp-border);
  background: var(--cp-bg-1);
}
.cp-location, .cp-tools {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
}
.cp-tools { flex-shrink: 0; }
.cp-location { color: var(--cp-text-mute); font-size: var(--fs-sm); }
.cp-title { color: var(--cp-text-strong); font-size: var(--fs-md); font-weight: 600; }
.cp-scroll {
  min-width: 0;
  min-height: 0;
  /* 内边距抽成变量：淡出中的旧页面绝对定位时，要用同一个值对齐新页面的起点
     （绝对定位的 inset:0 落在 padding box 上，直接写 inset:0 会偏移一个 padding）。
     桌面档对齐 1Panel 的 .app-main { padding: 7px 20px }，与 --page-pad 同一个值，
     表格高度 calc(--table-h) 依赖的就是它。 */
  --pad-scroll: var(--page-pad);
  flex: 1;
  overflow: auto;
  position: relative;
  padding: var(--pad-scroll);
}
.cp-footer {
  flex-shrink: 0;
  min-height: var(--footer-h);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-3);
  padding: 6px var(--space-5);
  border-top: 1px solid var(--cp-border);
  background: var(--cp-bg);
  font-size: var(--fs-xs);
  color: var(--cp-text-mute);
  letter-spacing: 0.02em;
}
.cp-footer-ver { font-variant-numeric: tabular-nums; }
/* 切页叠层：旧页面绝对定位后不占高度，新页面立即接管布局，中间没有空窗期。
   动效本身（opacity/transform）定义在 style.css 的 .page-* 全局块里。 */
.page-leave-active {
  position: absolute;
  top: var(--pad-scroll);
  left: var(--pad-scroll);
  right: var(--pad-scroll);
  pointer-events: none;
}
.user-chip {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  padding: 4px var(--space-2);
  border-radius: var(--radius-pill);
  border: 1px solid transparent;
  background: transparent;
  color: var(--cp-text-dim);
  cursor: pointer;
  /* 不写 transition: all —— 这个胶囊的高度由断点规则给（窄屏 min-height:44px），
     `all` 会把宽高内边距一起补间，转场那一帧整条顶栏跟着抖。只补 hover 真会改的三样。 */
  transition: background-color var(--dur) var(--ease), border-color var(--dur) var(--ease),
    color var(--dur) var(--ease);
  font-family: inherit;
  font-size: var(--fs-sm);
  line-height: 1;
}
.user-chip:hover {
  background: var(--cp-selected);
  border-color: var(--cp-brand);
  color: var(--cp-brand);
}
.avatar {
  width: 28px;
  height: 28px;
  border-radius: 50%;
  overflow: hidden;
  display: flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  background: var(--cp-selected);
  color: var(--cp-brand);
}
.avatar img {
  width: 100%;
  height: 100%;
  object-fit: cover;
}
.user-name {
  font-size: var(--fs-sm);
  font-weight: 500;
  max-width: 120px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.chip-caret {
  transform: rotate(90deg);
  opacity: 0.55;
}
.hidden-file {
  display: none;
}
.field-hint {
  display: block;
  margin-top: var(--space-1);
  font-size: var(--fs-xs);
  line-height: 1.5;
}

.profile-avatar-preview {
  display: flex;
  justify-content: center;
}
.avatar-lg {
  width: 64px;
  height: 64px;
  border-radius: 50%;
  overflow: hidden;
  display: flex;
  align-items: center;
  justify-content: center;
  background: var(--cp-hover);
  border: 2px solid var(--cp-border);
}
.avatar-lg img {
  width: 100%;
  height: 100%;
  object-fit: cover;
}
.field label {
  display: block;
  font-size: var(--fs-xs);
  color: var(--cp-text-dim);
  margin-bottom: var(--space-1);
}
@media (max-width: 900px) {
  .cp-header {
    padding: 0 max(10px, env(safe-area-inset-right)) 0 max(10px, env(safe-area-inset-left));
    gap: var(--space-1);
  }
  .cp-location, .cp-tools { gap: var(--space-1); }
  .user-chip { width: 44px; height: 44px; justify-content: center; padding: 0; }
  .cp-scroll {
    padding-inline: max(var(--pad-scroll), env(safe-area-inset-left)) max(var(--pad-scroll), env(safe-area-inset-right));
    padding-bottom: calc(var(--pad-scroll) + env(safe-area-inset-bottom));
  }
  .logo { padding: 0; height: auto; border: none; }
  .cp-nav :deep(.n-menu .n-menu-item),
  .cp-nav :deep(.n-menu .n-menu-item-content) { height: 48px; }
}
@media (max-width: 360px) {
  .cp-title { font-size: var(--fs-sm); }
}
</style>
