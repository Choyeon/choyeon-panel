/* ===========================================================
   naive-ui themeOverrides 单一来源：与 style.css 的 CSS 变量对齐。
   改品牌/语义色时只改这里 + style.css，不要在组件里再写字面量。
   =========================================================== */
import { type GlobalThemeOverrides } from 'naive-ui';

// 需要由组件库计算透明度、按压和悬停色，传入具体颜色而非 var()。
const darkSemantic = {
  brand: '#82b2ff', brandHover: '#a3c8ff', brandPressed: '#6ca3ff',
  ok: '#61d4aa', warn: '#f8c573', err: '#ff9299', info: '#82b2ff',
};
const lightSemantic = {
  brand: '#2059d2', brandHover: '#194fc6', brandPressed: '#143fa4',
  ok: '#087650', warn: '#905505', err: '#c23243', info: '#2059d2',
};

const surfaces = {
  dark: {
    bg: '#101722', card: '#182230', soft: '#202d3e', hover: '#233349',
    border: '#2b3a4e', control: '#445670', text1: '#f1f5fc', text2: '#ced8e7',
    text3: '#a6b5cb', placeholder: '#95a7bf', disabled: '#788ba7',
  },
  light: {
    bg: '#f4f7fb', card: '#ffffff', soft: '#f6f8fc', hover: '#edf4ff',
    border: '#e1e7f0', control: '#cbd5e3', text1: '#17243a', text2: '#394b64',
    text3: '#566780', placeholder: '#64748b', disabled: '#8592a6',
  },
};

/* 侧栏菜单：两级共用同一套"行"语言（常态无底、hover 淡底、选中品牌淡底 + 左侧竖条），
   层级只由字号/字重/缩进/图标尺寸表达。形状（圆角/间距/字号/缩进）在 Shell.vue 用
   :deep() 补，底色也在那里画。

   底色分工（这一条是重构的关键，改之前先读）：
   naive 把 hover / 选中两档底色画在 `.n-menu-item-content::before` 上，而且那一层
   默认左右各缩 8px —— 一旦我们自己给菜单项画常态底色，这层就会变成"浮在胶囊中间
   的一条窄带"，看着像 hover 不全。所以这里把 naive 的三个状态底色变量一律设成
   transparent：**所有底色都由 Shell.vue 画在菜单项元素自身上**，两级共用同一套规则。
   文字色仍走 naive 的变量（--n-item-text-color 等），naive 运行时注入的 style 排在
   构建 CSS 之后，同权重时它赢，颜色就别在 CSS 里跟它抢。 */
const menuFor = (p: typeof darkSemantic): GlobalThemeOverrides['Menu'] => ({
  itemHeight: '42px',
  borderRadius: '8px',
  color: 'rgba(0,0,0,0)',
  itemColorHover: 'transparent',
  itemColorActive: 'transparent',
  itemColorActiveHover: 'transparent',
  itemColorActiveCollapsed: 'transparent',
  itemTextColorActive: p.brand,
  itemIconColorActive: p.brand,
  itemTextColorChildActive: p.brand,
  itemIconColorChildActive: p.brand,
  itemTextColorHover: p.brand,
  itemIconColorHover: p.brand,
  arrowColorActive: p.brand,
});

function panelTheme(p: typeof darkSemantic, s: typeof surfaces.light): GlobalThemeOverrides {
  return {
    common: {
      primaryColor: p.brand, primaryColorHover: p.brandHover,
      primaryColorPressed: p.brandPressed, primaryColorSuppl: p.brand,
      infoColor: p.info, successColor: p.ok, warningColor: p.warn, errorColor: p.err,
      textColor1: s.text1, textColor2: s.text2, textColor3: s.text3,
      placeholderColor: s.placeholder, placeholderColorDisabled: s.disabled,
      bodyColor: s.bg, cardColor: s.card, modalColor: s.card, popoverColor: s.card,
      inputColor: s.card, borderColor: s.control, dividerColor: s.border,
      tableColor: s.card, tableHeaderColor: s.soft, tableColorHover: s.hover,
      borderRadius: '7px', borderRadiusSmall: '5px',
      fontFamily: "'Inter','PingFang SC','HarmonyOS Sans SC','Microsoft YaHei',system-ui,sans-serif",
    },
    Card: {
      borderRadius: '12px', borderColor: s.border, color: s.card,
      titleFontWeight: '600', paddingSmall: '16px 18px',
    },
    DataTable: {
      thColor: s.soft, thFontWeight: '600', thTextColor: s.text2, tdColor: s.card,
      tdColorHover: s.hover, borderColor: s.border, borderRadius: '8px',
      tdPaddingSmall: '10px 12px', thPaddingSmall: '11px 12px',
    },
    Tag: { borderRadius: '5px' },
    Button: { fontWeight: '500', heightSmall: '32px', borderRadiusSmall: '7px' },
    Input: { color: s.card, borderRadius: '7px', heightSmall: '32px' },
    Layout: {
      color: s.bg, siderColor: s.card, siderBorderColor: s.border,
      headerColor: s.card, headerBorderColor: s.border,
    },
    Menu: menuFor(p),
  };
}

export const darkOverrides = panelTheme(darkSemantic, surfaces.dark);
export const lightOverrides = panelTheme(lightSemantic, surfaces.light);

/** 运行时读取当前主题的 CSS 变量（供 canvas / xterm 等 JS 侧配色使用） */
export function cssVar(name: string, fallback = ''): string {
  const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  return v || fallback;
}
