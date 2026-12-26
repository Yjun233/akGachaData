/**
 * Vue 渲染核对：用 Vite 的 SSR 加载 + Vue 服务端渲染把**八个页面**（卡池列表 / 跨服卡池对比 /
 * 出率提升记录 / 首次UP间隔·图表版 / 首次UP间隔·表格版 / UP 历史一览 / 干员UP预测 / AI卡池预测）真正渲染出来，
 * 再检查结构 / 数据是否与原型一致。
 *
 * 为什么不用无头浏览器：本机 Chrome / Edge 的无头模式起不来（见 akGachaDocs/site/开发文档.md 的
 * 「为什么用 SSR 而不是无头浏览器核对」），而 SSR 渲染同样会执行组件、store、数据层，
 * 足以验证「页面没有走样」。
 *
 * 用法：node scripts/verify-render.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
/* 纯函数工具可以直接 import（无 import.meta.env / .vue 依赖），不必绕 vite */
import { shiftDays, shiftYears, localToday } from '../src/lib/date.js';
/* 配色常量（纯模块，可直接 import）—— 断言的期望值直接引用它，避免抄错色值；
   同理排序标签也从 `UP_SORT_ROWS` 取，别写死文案 */
import { CAT_COLOR, SHOP, UP_SORT_ROWS } from '../src/lib/constants.js';
/* 干员列的**自适应字号**（纯函数模块，可直接 import）—— 断言要用它的常量与算法 */
import {
  OP_NAME_COL_W, OP_NAME_PAD, OP_NAME_MAX_FS, OP_NAME_MIN_FS, opNameWidth, opNameFontSize,
} from '../src/lib/opNameFit.js';
/* 干员日英名（悬停 title / 下拉别名，纯模块可直接 import） */
import { opAlias } from '../src/lib/opFields.js';
/* 框架包用 Node 原生 import（Vite SSR 会把它们外部化，与组件里用的是同一份实例）；
   只有 .vue / 业务模块才走 vite.ssrLoadModule。 */
import { createSSRApp } from 'vue';
import { renderToString } from 'vue/server-renderer';
import { createPinia } from 'pinia';
import { createRouter, createMemoryHistory } from 'vue-router';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** matchMedia 的最小替身 */
const makeMQ = (matches) => ({
  matches,
  media: '',
  addEventListener() {},
  removeEventListener() {},
});

/* ---------- 浏览器环境 stub ----------
   只补 window.matchMedia（composables/useLayout.js 在模块顶层就调用它）。
   注意**不要**定义 globalThis.document —— Vue 的 runtime-dom 会检测到它存在，
   进而调用 document.createElement 而崩溃；SSR 渲染本来也不需要 DOM。 */
globalThis.window = {
  matchMedia: () => makeMQ(false), // 默认：非停靠、非手机宽度 → 宽屏表格视图
  addEventListener() {},
  removeEventListener() {},
};

/* ---------- fetch stub：直接读磁盘，不发网络请求 ----------
   站点在 **dev 读本地**（`public/{data,avatars}` 目录联接）、**build 才走 CDN**（见 src/lib/resource.js）。
   SSR 走的是 Vite 的 `import.meta.env.DEV` 分支，所以这里收到的多半是相对路径（如 `/data/operators.json`）；
   但为稳妥起见，绝对地址（`https://cdn.jsdelivr.net/gh/…@main/data/operators.json`）也一并兼容。
   把 `data/` 或 `avatars/` 之后的路径截出来，直接到**资源仓库的真身**里读，
   这样核对脚本既不依赖网络、也不依赖 public/ 下的目录联接。 */
const RES_ROOT = path.resolve(ROOT, '..', 'akGachaResource');
globalThis.fetch = async (url) => {
  const s = String(url);
  /* ⚠️ 必须**连查询串一起去掉**：数据文件现在挂着缓存版本号 `?v=…`（见 src/lib/resource.js），
     不剥掉的话下面拼出来的文件路径会带上 `?v=`，`existsSync` 一律落空 → 整站降级成「不可用」。 */
  const m = s.match(/(data|avatars)\/([^?#]+)/);
  const file = m
    ? path.join(RES_ROOT, m[1], m[2])
    : path.join(ROOT, 'public', s.replace(/^\/+/, ''));
  if (!fs.existsSync(file)) return { ok: false, status: 404, json: async () => ({}) };
  const text = fs.readFileSync(file, 'utf8');
  return { ok: true, status: 200, json: async () => JSON.parse(text) };
};

/* ---------- 渲染 ---------- */
const vite = await createServer({
  root: ROOT,
  server: { middlewareMode: true },
  appType: 'custom',
  logLevel: 'error',
});

const results = [];
/* 样式表文本：配色 / sticky / 最小宽度这些"是否成立"的关键只能从 CSS 里断言 */
const cssAll = fs.readFileSync(path.join(ROOT, 'src/styles/main.css'), 'utf8');

const check = (label, actual, expected) => {
  results.push({ ok: String(actual) === String(expected), label, actual, expected });
};
const count = (s, re) => (s.match(re) || []).length;
/** Vue SSR 的属性转义（干员 title 里可能出现撇号 / 引号，如 Ch'en / Kal'tsit） */
const escAttr = (s) => String(s).replace(/[&<>"']/g, (c) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
}[c]));
/** 把字符串转义成可安全塞进 `new RegExp(...)` 的片段 */
const reEsc = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** 某个 `<input>` 的 value 属性 —— 日期框「初始有没有填上默认值」只能这样验 */
const dateVal = (html, id) => {
  const tag = (new RegExp(`<input[^>]*id="${id}"[^>]*>`).exec(html) || [''])[0];
  return (tag.match(/value="([^"]*)"/) || [])[1] || '';
};

/**
 * 取「包含某段文本的那个 `<button>`」的 class 值，用于断言导航项高亮。
 *
 * ⚠️ 为什么不能直接写 `class="navitem active"`：**Vue SSR 渲染 class 时
 * 「动态类在前、静态类在后」** —— `class="navitem"` + `:class="{active:…}"` 出来的是
 * `class="active navitem"`，直接照 HTML 源码里的属性顺序写就会匹配不上（踩过一次）。
 * 所以这里把 class 值取出来按**词**判，与顺序无关。
 */
/**
 * 取指定文本的按钮 class。
 * @param {string} html
 * @param {string} text 按钮里的文本（正则会直接拼进去，别传含特殊字符的）
 * @param {number} [nth] 同名按钮取第几个（0 起）。2026-11-15 起左栏有**两组**二级菜单
 *        （跨服 / 首次UP），「表格版」「图表版」各出现两次 —— 首次UP那组是**第 2 个**。
 */
const btnClass = (html, text, nth = 0) => {
  const re = new RegExp(`<button[^>]*class="([^"]*)"[^>]*>((?:(?!</button>)[\\s\\S])*?)${text}`, 'g');
  let m;
  let i = 0;
  while ((m = re.exec(html))) {
    if (i === nth) return m[1];
    i += 1;
  }
  return '';
};
/** class 值里是否**同时**含这些类名（按词比，不看顺序） */
const clsHas = (cls, ...names) => {
  const list = cls.split(/\s+/);
  return names.every((n) => list.includes(n));
};

try {
  const { default: App } = await vite.ssrLoadModule('/src/App.vue');
  const { useSiteStore } = await vite.ssrLoadModule('/src/stores/site.js');

  const renderRoute = async (routePath, mutate) => {
    const app = createSSRApp(App);
    const pinia = createPinia();
    app.use(pinia);
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: '/', name: 'banners', component: (await vite.ssrLoadModule('/src/views/BannerListView.vue')).default },
        { path: '/operators', name: 'stats', component: (await vite.ssrLoadModule('/src/views/StatsView.vue')).default },
        { path: '/first-up', name: 'firstUp', component: (await vite.ssrLoadModule('/src/views/FirstUpView.vue')).default },
        { path: '/first-up/table', name: 'firstUpTable', component: (await vite.ssrLoadModule('/src/views/FirstUpTableView.vue')).default },
        { path: '/up-history', name: 'upHistory', component: (await vite.ssrLoadModule('/src/views/UpHistoryView.vue')).default },
        { path: '/predictions', name: 'predictions', component: (await vite.ssrLoadModule('/src/views/PredictionsView.vue')).default },
        { path: '/ai-predictions', name: 'aiPredictions', component: (await vite.ssrLoadModule('/src/views/AiPredictionsView.vue')).default },
        { path: '/cross-server', name: 'crossServer', component: (await vite.ssrLoadModule('/src/views/CrossServerView.vue')).default },
        /* 跨服对比的图表版（2026-11-15 起是**另一条并列路由**，与 src/router/index.js 保持一致） */
        { path: '/cross-server/chart', name: 'crossServerChart', component: (await vite.ssrLoadModule('/src/views/CrossServerChartView.vue')).default },
        /* 与 src/router/index.js 保持一致：老路径的前端跳转（核对脚本也要能走这条） */
        { path: '/shop-interval', redirect: '/first-up' },
      ],
    });
    app.use(router);
    const store = useSiteStore(pinia);
    await store.load();
    /* 可选：渲染前改状态（用于验证「图片模式」「口径切换」等分支）。
       ⚠️ 允许传 async（预测页要在渲染前 await 单独加载预测文件）。 */
    if (typeof mutate === 'function') await mutate(store);
    router.push(routePath);
    await router.isReady();
    const html = await renderToString(app);
    return { html, store };
  };

  /* ---------------- 首页：卡池列表 ---------------- */
  const banners = await renderRoute('/');
  const bh = banners.html;

  /* ⚠️ 卡池数 / 快照日会随每次数据更新而变，**不要写死** —— 写成从 metadata 派生的期望值。
     （曾写死 430 / 2026-09-29，2026-09-30 数据更新到 431 后一堆断言集体变红。） */
  const META = banners.store.meta;
  /* ⚠️ 「常驻中坚寻访 + 中坚甄选」现在放在**单独一个文件**里（`banners_cla_<server>.json`，
     来自官方解包数据），由站点侧 `loadData.js` 合并 —— 所以「卡池列表行数」的期望值
     = `metadata.bannerCount`（各脚本抓到的条数，**不含中坚**）+ 该文件里的中坚条数。 */
  const extraCount = (prefix, srv) => {
    try {
      const j = JSON.parse(fs.readFileSync(path.join(ROOT, 'public/data', `${prefix}_${srv}.json`), 'utf8'));
      return Object.keys(j.banners || {}).length;
    } catch {
      return 0;
    }
  };
  const claCount = (srv) => extraCount('banners_cla', srv);
  const othCount = (srv) => extraCount('banners_oth', srv);
  /* 网站自定义卡池（2026-12-18 起资源仓库**总是**产出这三份）—— 卡池列表 / 左栏计数 / `banners`
     都是「已公布 + 自定义」，所以期望值必须把它加进来。此前这三份文件不存在，期望值恰好对得上；
     一旦有数据（甚至只有空壳）不加就会差出条数。 */
  const customCount = (srv) => extraCount('banners_custom', srv);
  const BANNER_N = META.servers.find((x) => x.id === 'sc').bannerCount
    + claCount('sc') + othCount('sc') + customCount('sc');
  /* 干员总数从 metadata 派生（**不写死** —— 会随新干员入库增长；头像数应与它一致） */
  const OP_N = META.operatorCount;
  const SNAP = META.generatedAt;
  /* 参考日期的初始值 = 打开页面的**真实当天**（2026-10-01 口径调整；以前取数据快照日 SNAP）。
     三个服务器的「数据更新日」只用于左栏展示，不再参与计算。 */
  const TODAY = localToday();
  /* 「可见卡池」= 开始日不晚于当天的卡池数。**统计页**的参考日期是当天，所以已公布、
     但还没到开始日的卡池（繁中服就有，国服将来也可能有）不进统计表 —— 别拿 bannerCount 直接比。
     ⚠️ 卡池列表**不**受这条影响：它的结束日期默认取数据最晚结束日（2026-10-04 只把 UP 历史 /
     首次UP间隔改成「今天」），所以列表照常列出预告池，行数仍等于 bannerCount。 */
  const visibleOf = (store) => store.banners.filter((b) => b.startDate <= TODAY).length;

  check('数据层加载成功', banners.store.error, '');
  check('卡池总数 = metadata.bannerCount + 中坚 + 其他寻访 + 网站自定义',
    banners.store.banners.length, BANNER_N);
  check('干员总数', banners.store.operatorCount, OP_N);
  check('默认服务器', banners.store.server, 'sc');
  check('参考日期初始值 = 打开页面的当天', banners.store.refDate, TODAY);

  check('卡池列表页渲染出卡片/表格', count(bh, /class="grid floating"/g) >= 1, true);
  check('卡池数据行数 = 卡池总数',
    count(bh.slice(bh.indexOf('<tbody>'), bh.indexOf('</tbody>')), /<tr[\s>]/g), BANNER_N);
  check('表头：出率提升（6★）', count(bh, /出率提升（6★）/g), 1);
  check('表头：出率提升（5★）', count(bh, /出率提升（5★）/g), 1);
  /* ⚠️ 别再用 `includes('width:1120px')` —— `min-width:1120px` 里也含这个子串，
     断言会一直「通过」，哪怕表格早就不这么排版了。这里按实际写法分别匹配。
     ⚠️ 2026-11-03 由 1225 改成 1120：删掉「大类」列（105px），表格从七列变六列。 */
  check('卡池表：铺满可用宽度 + 1120px 兜底下限',
    /width:100%;min-width:1120px/.test(bh.replace(/\s+/g, '')), true);
  /* 「大类」列已经删掉，那套配色改套在「类型」徽章上 —— 表头不该再有这两个字 */
  check('卡池表：「大类」列已删除（表头没有它、列数 7 → 6）',
    !/<th[^>]*data-sort="cat"/.test(bh) && !/>大类<span class="arw">/.test(bh)
    && (bh.match(/<col /g) || []).length === 6, true);
  check('「进行中」胶囊', count(bh, /pill-live/g) >= 1, true);
  /* 标记的**字**是「店」（2026-10-19 用户要求由「兑」改来）—— 这里钉字面量，
     因为这是个纯文案改动，光数 `mk-shop` 的个数是抓不到「改了但没生效」的。 */
  check('商店兑换标记「店」（2026-10-19 由「兑」改来）',
    count(bh, /mk-shop[^>]*>店</g) >= 1 && !/mk-shop[^>]*>兑</.test(bh), true);
  check('限定标记「限」', count(bh, /mk-lim/g) >= 1, true);
  check('结果提示（命中 N / M）',
    new RegExp(`命中 ${BANNER_N} / ${BANNER_N} 个卡池`).test(bh), true);
  /* 日期范围框**初始就有值**：值为空时浏览器只画「年/月/日」，看不出可用范围。
     默认 = 本服卡池的完整跨度，它与「不限」等价 → 所以上面那条命中数仍是全部卡池。
     ⚠️ 2026-10-04：结束日期默认 = 「今天」只改了 UP 历史 / 首次UP间隔，卡池列表仍取数据上界。 */
  check('卡池列表右栏：开始 / 结束日期框初始填上本服完整跨度（结束日期 ≠ 今天口径）',
    dateVal(bh, 'f-from') === banners.store.fullBannerRange.from
    && dateVal(bh, 'f-to') === banners.store.fullBannerRange.to
    && !!dateVal(bh, 'f-from'), true);
  check(`左栏元信息：干员 ${OP_N} 位`, new RegExp(`干员 <b>${OP_N}<\\/b> 位`).test(bh), true);
  check('左栏元信息：卡池数', new RegExp(`卡池 <b>${BANNER_N}</b> 个`).test(bh), true);

  /* ---------------- 卡池列表：点名称复制这个卡池的信息（2026-10-19 加） ----------------
     格式 = **多行「字段：值」**（与表格那七列一一对应），干员名后带「（限）/（店）」标记。
     ⚠️ 这里**真跑** `bannerText()` 钉文案；点击后的剪贴板行为测不了（SSR 没有 navigator /
        document），所以那部分只能读源码钉接线（与「复制按钮」那组同样的取舍）。 */
  {
    const { bannerText } = await vite.ssrLoadModule('/src/lib/bannerCopy.js');
    const j = (s) => JSON.stringify(s);
    const sample = {
      id: 'x', scName: '测试卡池', type: 'limcel', startDate: '2026-10-01', endDate: '2026-10-15',
      upOperators: [
        { scCharName: '甲', rarity: 6, isLimited: true, isShop: true },
        { scCharName: '乙', rarity: 6 },
        { scCharName: '丙', rarity: 5, isShop: true },
      ],
    };
    /* ⚠️ 2026-11-03 起**不再输出「大类」** —— 表格里那一列删了，类型本身就唯一决定大类。
       所以是六行，与表格六列一一对应。 */
    check('点名称复制：多行「字段：值」，字段与表格六列一一对应（无「大类」行）',
      j(bannerText(sample)), j([
        '卡池名称：测试卡池', '类型：限定寻访·庆典',
        '开始日期：2026-10-01', '结束日期：2026-10-15',
        '出率提升 6★：甲（限·店）、乙', '出率提升 5★：丙（店）',
      ].join('\n')));
    check('点名称复制：某星级 UP 为空 → 该行给「—」（与表格的空列一致）',
      /出率提升 5★：—$/m.test(bannerText(
        { scName: '甲', type: 'classic', startDate: '2026-01-01', endDate: '2026-01-14' },
      )), true);
    check('点名称复制：缺字段也不炸（空对象照样输出六行）',
      bannerText(null).split('\n').length, 6);
  }
  check('卡池列表：每个卡池名称都是一个可点击的按钮（宽屏表格）',
    count(bh, /class="bn-name"/g), BANNER_N);
  check('卡池列表：名称按钮带「点击复制」提示，且默认不渲染「已复制」',
    /title="点击复制这个卡池的信息"/.test(bh) && count(bh, /class="copy-tip/g), 0);
  /* 窄屏卡片视图**真跑**一次：切 `useLayout().isCard`，渲完**立刻还原**——
     后面那些断言全按宽屏表格写，忘了还原会连环变红。 */
  {
    const { useLayout } = await vite.ssrLoadModule('/src/composables/useLayout.js');
    useLayout().isCard.value = true;
    const cards = await renderRoute('/');
    useLayout().isCard.value = false;
    check('卡池列表（窄屏卡片）：名称同样可点击复制（与表格共用同一套交互）',
      count(cards.html, /class="bcard-name bn-name"/g) === BANNER_N
      && count(cards.html, /class="grid floating"/g) === 0, true);
  }
  /* 接线（读源码）：两个视图都走同一个 composable，剪贴板走带兜底的 copyText */
  {
    const btSrc = fs.readFileSync(path.join(ROOT, 'src/components/BannerTable.vue'), 'utf8');
    const bcSrc = fs.readFileSync(path.join(ROOT, 'src/components/BannerCards.vue'), 'utf8');
    const ubcSrc = fs.readFileSync(path.join(ROOT, 'src/composables/useBannerCopy.js'), 'utf8');
    check('点名称复制：两个视图都接到 useBannerCopy（不是各写一套状态机）',
      /useBannerCopy\(\)/.test(btSrc) && /useBannerCopy\(\)/.test(bcSrc)
      && /copyBanner\(b\)/.test(btSrc)
      && /copyBanner\(b\)/.test(bcSrc), true);
    /* ⚠️ 2026-11-03 起 `bannerText()` **不再收 categories** —— 复制文本里没有「大类」行了
       （表格那一列删掉，类型本身就决定大类），所以这里钉的是单参调用。 */
    check('点名称复制：写剪贴板走 copyText（带 execCommand 兜底，局域网 http 也能用）',
      /import \{ copyText \} from '\.\.\/lib\/clipboard\.js'/.test(ubcSrc)
      && /copyText\(bannerText\(banner\)\)/.test(ubcSrc), true);
    check('点名称复制：提示 1.6 秒后自动消失，卸载时清定时器',
      /const TIP_MS = 1600/.test(ubcSrc) && /onBeforeUnmount\(\(\) => clearTimeout\(timer\)\)/.test(ubcSrc), true);
    check('点名称复制：按钮与提示都有配套样式（不是裸按钮 / 裸文字）',
      /\.bn-name\{/.test(cssAll) && /\.bn-name:hover\{/.test(cssAll)
      && /\.copy-tip\{/.test(cssAll) && /\.copy-tip\.ok\{/.test(cssAll)
      && /\.copy-tip\.fail\{/.test(cssAll), true);
  }

  /* ---------------- 卡池列表：UP 干员**多选**（名字 / 全拼 / 首字母搜索） ----------------
     分两层守：① 右栏控件结构（搜索框 + 已选 chip）；② 选中后确实按「精确名 OR」筛。
     候选列表本身依赖输入框里的字（SSR 里打不了字），它的匹配 / 排序 / 去重在 verify-data 里测。 */
  const opPool = [...new Set(banners.store.banners.flatMap((b) => b.upOperators.map((o) => o.scCharName)))];
  const opA = opPool[0];
  const opB = opPool[1];

  const opSel = await renderRoute('/', (s) => s.toggleBannerOp(opA));
  check('卡池列表右栏：UP 干员改成搜索式多选（搜索框 + 已选 chips）',
    /id="f-op"/.test(opSel.html)
    && count(opSel.html, /class="opchips"/g) === 1
    && count(opSel.html, /class="opchip"/g) === 1, true);
  check('卡池列表右栏：搜索框提示写明支持拼音 / 首字母',
    /名字 \/ 全拼 \/ 首字母/.test(opSel.html), true);
  check('卡池列表右栏：已选干员 chip 的悬停提示含日文名 / 英文名 + 移除动作',
    (() => {
      const alias = opAlias(banners.store.operators[opA]);
      return alias !== '' && opSel.html.includes(`title="${escAttr(alias)} · 移除 ${opA}"`);
    })(), true);
  check('卡池列表：选中一位干员 = 该干员 UP 过的卡池数',
    opSel.store.bannerRows.length,
    opSel.store.banners.filter((b) => b.upOperators.some((o) => o.scCharName === opA)).length);

  const opTwo = await renderRoute('/', (s) => { s.toggleBannerOp(opA); s.toggleBannerOp(opB); });
  check('卡池列表：多选两位 = 命中任意一位的卡池（OR 并集）',
    opTwo.store.bannerRows.length,
    opTwo.store.banners.filter((b) => b.upOperators.some((o) => o.scCharName === opA || o.scCharName === opB)).length);
  check('卡池列表：多选两位后右栏有两个可移除的 chip',
    count(opTwo.html, /class="opchip"/g) === 2, true);

  /* 再点一次同一个干员 = 取消（chip 上那个 × 走的就是这个动作），回到全部卡池 */
  const opOff = await renderRoute('/', (s) => { s.toggleBannerOp(opA); s.toggleBannerOp(opA); });
  check('卡池列表：再点一次同一个干员即取消（chip 消失、回到全部）',
    opOff.store.bannerRows.length === BANNER_N && !/class="opchip"/.test(opOff.html), true);

  /* 样式契约：chips 与候选列表都要有配套样式，否则是裸按钮 */
  check('卡池列表：UP 干员 chips / 候选列表有配套样式',
    /\.opchip\{/.test(cssAll) && /\.opsug\{/.test(cssAll) && /\.opsug-item\{/.test(cssAll), true);


  /* ---------------- 统计页 ---------------- */
  const stats = await renderRoute('/operators');
  const sh = stats.html;
  /* 分节切片：断言要落到「那张表」里数，**不能在全页 HTML 上数列名** ——
     右栏那几个复选框的文案里就带「中坚次数 / 总次数 / 标准次数」这几个词。
     取 `id="s-x-y"` 到下一个分节为止（最后一个分节取到结尾；右栏在正文之前渲染，不会混进来）。 */
  const sectionHtml = (html, anchor, next) => {
    const a = html.indexOf(`id="${anchor}"`);
    return html.slice(a, next ? html.indexOf(`id="${next}"`) : html.length);
  };
  const mid6Section = sectionHtml(sh, 's-6-mid', 's-5-std');
  const mid5Section = sectionHtml(sh, 's-5-mid');

  check('统计页：四张表', count(sh, /class="grid floating stat-tbl"/g), 4);
  check('统计页：两个并排容器', count(sh, /class="pair"/g), 2);
  check('统计页：四个分节标题', count(sh, /class="sec-title[ "]/g), 4);
  check('统计页：锚点 id 齐全',
    ['s-6-std', 's-6-mid', 's-5-std', 's-5-mid'].every((id) => sh.includes(`id="${id}"`)), true);
  check('统计页：中坚表有「中坚次数」列（2 表 × 出率提升/商店兑换）',
    count(mid6Section, /中坚次数/g) + count(mid5Section, /中坚次数/g), 4);

  /* 参考日期的三个快捷键：今天 / 标准最晚 / 中坚最晚（后两个 2026-10-29 加）。
     ⚠️ 按**按钮**数（`<button` + 文案），不数全页出现次数 —— 右栏的提示文字里也有这两个词。 */
  check('统计页右栏：参考日期有「今天 / 标准最晚 / 中坚最晚」三个按钮',
    ['今天', '标准最晚', '中坚最晚'].every((t) => new RegExp(`<button[^>]*>${t}</button>`).test(sh)), true);
  {
    const fdSrc = fs.readFileSync(path.join(ROOT, 'src/components/FilterDrawer.vue'), 'utf8');
    check('「标准最晚 / 中坚最晚」接到 store 的对应 getter，且取不到值时置灰',
      /@click="site\.setRefDate\(site\.stdLatestDate\)"/.test(fdSrc)
      && /@click="site\.setRefDate\(site\.midLatestDate\)"/.test(fdSrc)
      && /:disabled="!site\.stdLatestDate"/.test(fdSrc)
      && /:disabled="!site\.midLatestDate"/.test(fdSrc), true);
    const siteSrc = fs.readFileSync(path.join(ROOT, 'src/stores/site.js'), 'utf8');
    check('store：两个 getter 都走 `latestEndDate(this.banners, …)`（当前口径 → 随 customInStats 变）',
      /stdLatestDate\(s\)\s*\{[\s\S]{0,120}latestEndDate\(this\.banners, s\.categories, \['标准寻访', '限定寻访'\]\)/.test(siteSrc)
      && /midLatestDate\(s\)\s*\{[\s\S]{0,120}latestEndDate\(this\.banners, s\.categories, \['中坚寻访'\]\)/.test(siteSrc), true);
    /* 三个按钮挤在一行：抽屉内容宽 ~221px → 各 ~70px，「标准最晚」默认内边距下会折两行
       （实测高度 50px）。`.ref-row` 收紧 padding / 字号并禁换行（实测回到 32px）。 */
    check('统计页右栏：三个快捷按钮所在行用 `.ref-row`（收紧内边距 + nowrap，避免折行）',
      /class="btn-row ref-row"/.test(fdSrc)
      && /\.btn-row\.ref-row \.btn\{[^}]*white-space:nowrap\}/.test(cssAll), true);
  }

  /* ---------------- 全站配色（大类三色 / 商店兑换绿色） ----------------
     一套颜色要同时落在 卡池列表徽章、统计页表与标题、UP 历史标记 上，
     所以断言分两层：常量正确 + 各处确实引用了它 + CSS 里的落地色值。 */
  check('配色常量：大类配色', JSON.stringify(CAT_COLOR),
    JSON.stringify({
      标准寻访: '#FFD524', 中坚寻访: '#0098DC', 限定寻访: '#8b5cf6', 其他寻访: '#64748b',
    }));
  check('配色常量：商店兑换 = 绿色', SHOP.color, '#15803d');
  /* 2026-11-03：「大类」列删掉后，那套三色改套在**「类型」徽章**上（`.badge cat` + CAT_CLASS）。
     断言从「出现这三个类名」升级成「**同一个 class 里既有 `badge cat` 又有大类色**」——
     否则有人把类型徽章改回中性色、只在别处留着 c-std，这条还会假绿。
     ⚠️ 别写成 `class="badge cat c-std"`：Vue SSR 会把 `:class` 排在静态 class **前面**，
        实际是 `class="c-std badge cat"` —— 只能按 token 判，不能按顺序拼。 */
  {
    const badgeCls = [...bh.matchAll(/class="([^"]*\bbadge cat\b[^"]*)"/g)].map((m) => m[1]);
    check('卡池列表：「类型」徽章穿大类配色（同一个 .badge.cat 上带 c-std / c-mid / c-lim / c-oth）',
      ['c-std', 'c-mid', 'c-lim', 'c-oth'].every((c) => badgeCls.some((x) => x.includes(c)))
      && badgeCls.length === BANNER_N, true);
  }
  check('卡池列表：「店」标记走全站绿色变量',
    /\.mk-shop\{background:var\(--shop-600\)\}/.test(cssAll)
    && /--shop-600:#15803d/.test(cssAll), true);
  check('统计页：分节标题按大类着色（标准 = 黄 / 中坚 = 蓝）',
    count(sh, /class="sec-title c-std"/g) === 2 && count(sh, /class="sec-title c-mid"/g) === 2, true);
  /* 「复制」按钮（2026-10-11）：四张表各一个，挂在**表格标题行**（`.sec-title`）里。
     ⚠️ 复制内容在 HTML 里看不到（点击时才算）→ 另见文件末尾「剪贴板」那一组的行为断言。 */
  /* 2026-11-15：每张表的复制动作由 1 个变 3 个；2026-11-21 统计页又多一个「编辑模式」
     （`editable` 只给统计页）→ 4 张表 × 4 = 16 个按钮，四种 data-act 各 4 个。 */
  check('统计页：每张表四个动作（编辑模式 / 屏蔽模式 / 复制 / 截图 = 4 张表 × 4 = 16）',
    count(sh, /class="copy-btn"/g) === 16
    && ['edit', 'mode', 'text', 'image']
      .every((k) => count(sh, new RegExp(`data-act="${k}"`, 'g')) === 4), true);
  /* ⚠️ 按**文本节点**数（`>编辑模式<`）：`title` 里也有「进入编辑模式…」，直接数整串会翻倍。 */
  check('统计页：按钮文案已改短（编辑模式 / 屏蔽模式 / 复制 / 截图）',
    count(sh, />编辑模式</g) === 4 && count(sh, />屏蔽模式</g) === 4
    && count(sh, />复制</g) === 4 && count(sh, />截图</g) === 4
    && !/复制为文本/.test(sh) && !/复制为图片/.test(sh) && !/>复制模式</.test(sh), true);
  check('统计页：「编辑模式」在「屏蔽模式」**左侧**（用户指定顺序）',
    count(sh, /data-act="edit"[\s\S]{0,900}?data-act="mode"/g) === 4, true);
  check('统计页：复制按钮组挂在**标题行**里（不是表格上方的工具条）',
    count(sh, /class="sec-title[^"]*"[^>]*>[\s\S]{0,140}?class="copy-actions"/g) === 4
    && count(sh, /class="tbl-tools"/g) === 0, true);
  /* 屏蔽模式（2026-11-15）：选中某行只复制「表头 + 该行及以上 / 及以下」。
     两个方向是用户按页面分别指定的 —— 统计页 above、首次UP表格版 below。 */
  {
    const { sliceCopyRows, copyRangeIndexes } = await vite.ssrLoadModule('/src/lib/tableCopy.js');
    const fx = [['头'], ['a'], ['b'], ['c'], ['d']];
    check('屏蔽模式：统计页口径 = 表头 + 该行及以上',
      sliceCopyRows(fx, 1, 'above').map((r) => r[0]).join(''), '头ab');
    check('屏蔽模式：首次UP表格版口径 = 表头 + 该行及以下',
      sliceCopyRows(fx, 1, 'below').map((r) => r[0]).join(''), '头bcd');
    check('屏蔽模式：没选行 = 整表（仍含表头）', sliceCopyRows(fx, null, 'below').length, 5);
    check('屏蔽模式：行下标越界也不炸（夹到末行）', sliceCopyRows(fx, 99, 'above').length, 5);
    check('接线：统计页 range=above、表格版 range=below',
      /range="above"/.test(fs.readFileSync(path.join(ROOT, 'src/views/StatsView.vue'), 'utf8'))
      && /range="below"/.test(fs.readFileSync(path.join(ROOT, 'src/views/FirstUpTableView.vue'), 'utf8')), true);

    /* 页面上涂的暗色必须与「会复制到哪几行」是同一个范围（算法同一份，这里钉住它） */
    check('屏蔽模式：高亮范围 = 复制范围（above：首行到选中行）',
      copyRangeIndexes(5, 2, 'above').join('~'), '0~2');
    check('屏蔽模式：高亮范围（below：选中行到末行）',
      copyRangeIndexes(5, 2, 'below').join('~'), '2~4');
    check('屏蔽模式：没选行时高亮整表 / 空表不越界',
      `${copyRangeIndexes(5, null, 'below').join('~')}|${copyRangeIndexes(0, 0, 'above').join('~')}`,
      '0~4|-1~-1');
    /* 2026-11-15 用户改口径：只染**范围外**的行；表头与选中行都不染（染色会被带进截图） */
    check('屏蔽模式：只染范围外的行，表头与选中行都不染',
      /\.tbl-scroll tbody tr\.row-out td\{[^}]*background/.test(cssAll)
      && !/\.tbl-scroll\.has-sel thead th/.test(cssAll)
      && !/tr\.row-sel td\{[^}]*background/.test(cssAll), true);

    /* ⚠️ 2026-11-15 真踩过：StatsView 传的是 `table-id="6-std"`，而 StatTable 的容器 id 是
       `tbl-6-std` → `getElementById` 拿到 null，屏蔽模式**点了行毫无反应、也不报错**。
       这里拿 SSR 产出的真实 id 对撞：每个复制按钮的 table-id 都必须在页面上存在。
       （`table-id` 是声明过的 prop，不会作为属性渲染进 HTML，所以只能从视图源码里读。） */
    const statsSrc = fs.readFileSync(path.join(ROOT, 'src/views/StatsView.vue'), 'utf8');
    /* 只看 `<CopyButton … />` 自己的 table-id —— `<StatTable table-id="6-std">` 那个是另一种口径
       （组件内部再拼 `tbl-` 前缀），混在一起数会把两条都算进来 */
    const ids = [...statsSrc.matchAll(/<CopyButton[\s\S]*?\/>/g)]
      .map((m) => (/table-id="([^"]+)"/.exec(m[0]) || [])[1])
      .filter(Boolean);
    const missing = ids.filter((id) => !new RegExp(`id="${id}"`).test(sh));
    check('统计页：四个复制按钮的 table-id 都指向真实存在的表格容器',
      `${ids.length}|${missing.join(',') || '无'}`, '4|无');
    /* 表格版是动态 id，静态对不上 SSR —— 只钉「两边拼的是同一个字符串」 */
    const fupSrc = fs.readFileSync(path.join(ROOT, 'src/views/FirstUpTableView.vue'), 'utf8');
    check('表格版：复制按钮与表格容器的 id 是同一个表达式（tbl-fup-${sec.key}）',
      (fupSrc.match(/`tbl-fup-\$\{sec\.key\}`/g) || []).length >= 2, true);
    check('屏蔽模式：排序（rows 引用变化）会作废选中',
      /watch\(\(\) => props\.rows/.test(fs.readFileSync(path.join(ROOT, 'src/components/CopyButton.vue'), 'utf8')), true);
  }

  /* 截图：先写剪贴板，真写不进去才下载（用户 2026-11-15「我希望复制到剪贴板而不是下载」） */
  {
    const shotSrc = fs.readFileSync(path.join(ROOT, 'src/lib/tableShot.js'), 'utf8');
    check('截图：有 copyImage 兜底链（异步剪贴板 → execCommand → 下载）',
      /export async function copyImage\(/.test(shotSrc)
      && /export async function copyImageByDom\(/.test(shotSrc)
      && /execCommand\('copy'\)/.test(shotSrc), true);
    check('截图：表格与跨服弹窗都走 copyImage（不是直接下载）',
      /copyImage\(blob\)/.test(fs.readFileSync(path.join(ROOT, 'src/components/CopyButton.vue'), 'utf8'))
      && /copyImage\(blob\)/.test(fs.readFileSync(path.join(ROOT, 'src/components/CrossServerUpDialog.vue'), 'utf8')), true);
    /* 截图里不能出现「因为选中而染的色」—— 也不能出现按钮自己（用户 2026-11-15 两次反馈） */
    check('截图：截图前摘掉屏蔽模式的染色，截完补回',
      /querySelectorAll\('tbody tr\.row-out'\)/.test(shotSrc)
      && /classList\.remove\('row-out'\)/.test(shotSrc)
      && /classList\.add\('row-out'\)/.test(shotSrc), true);
    check('截图：截图期间藏掉弹窗自己的按钮（✕ 与「截图」）',
      /\.shot-capturing \.xup-shot\{display:none/.test(cssAll), true);
  }

  check('统计页：样式表里两套标题配色存在',
    /\.sec-title\.c-std\{[\s\S]*?#FFD524/.test(cssAll)
    && /\.sec-title\.c-mid\{[\s\S]*?#0098DC/.test(cssAll), true);
  check('统计页：「商店兑换」组表头走绿色',
    count(sh, /class="group grp-shop"/g) === 4
    && /th\.group\.grp-shop\{background:var\(--shop-100\);color:var\(--shop-700\)\}/.test(cssAll), true);
  check('统计页：商店兑换的列头带 shopcol（绿色字）',
    count(sh, /class="num shopcol"/g) >= 12
    && /th\.shopcol\{color:var\(--shop-700\)\}/.test(cssAll), true);
  /* 2026-09-30 起卡片头与分组标题合并：不再有「六星干员 / 五星干员」两个大字分隔，
     改为四个分节标题自带星级（分隔块只剩一个纯占位）。 */
  check('统计页：四个分节标题自带星级',
    ['六星干员·标准寻访', '六星干员·中坚寻访', '五星干员·标准寻访', '五星干员·中坚寻访']
      .every((t) => sh.includes(t)), true);
  check('统计页：只剩一个分隔块（星级已并入分节标题）',
    count(sh, /class="grp-sep"/g), 1);

  /* 每张表的行数：与原型一致（2026-12-04 数据更新后 47 / 48 / 47 / 68 ——
     新增干员让两张标准表各 +1 行；2026-11-02 那次是 46 / 48 / 46 / 68，
     2026-10-10 是 45 / 48 / 45 / 68，再往前 44 / 48 / 44 / 68） */
  const tableRows = (html, anchor) => {
    const start = html.indexOf(`id="${anchor}"`);
    const t = html.indexOf('<tbody>', start);
    const e = html.indexOf('</tbody>', t);
    return count(html.slice(t, e), /<tr[\s>]/g);
  };
  const sizes = ['s-6-std', 's-6-mid', 's-5-std', 's-5-mid'].map((a) => tableRows(sh, a));
  check('统计页：四张表行数 47 / 48 / 47 / 68', sizes.join(','), '47,48,47,68');
  check('统计页总行数 = 参与统计干员数',
    sizes.reduce((a, b) => a + b, 0), 210);

  /* 参考日期往回拨 → 中坚 / 标准的分组要跟着动（2026-10-31 用户报的 bug）：
     那些「后来才迁入中坚」的干员，回看时应该还在标准表里。
     以前分组只看 `everMid`（现在是否属于中坚体系），完全不看参考日期。 */
  {
    const past = await renderRoute('/operators', (s) => s.setRefDate('2025-06-01'));
    const pastSizes = ['s-6-std', 's-6-mid', 's-5-std', 's-5-mid'].map((a) => tableRows(past.html, a));
    check('统计页：参考日期回到 2025-06 时，中坚两张表都变少（那批人当时还没迁入）',
      `${pastSizes[1] < sizes[1]}/${pastSizes[3] < sizes[3]}`, 'true/true');
    /* ⚠️ 别断言「标准表变多 / 总数不变」：`computeStats` 的行是**从可见卡池里攒出来的**，
       参考日期越早、参与统计的干员越少（那时还没 UP 过的人根本不进表）——
       总数只会变少，这是既有口径，不是这次改动带来的。 */
    check('统计页：回看时总行数只会更少（还没 UP 过的人不参与统计），不会凭空多出来',
      pastSizes.reduce((a, b) => a + b, 0) <= 210, true);
    /* 2026-03-26 才迁入中坚那批（六星：号角/多萝西/澄闪/老鲤/艾丽妮/菲亚梅塔/黑键）
       —— 2025-06 时还在标准寻访里 */
    const SAMPLE = '澄闪';
    check('统计页：2025-06 时，2026-03 才迁入的「澄闪」在中坚表里',
      sectionHtml(past.html, 's-6-mid', 's-5-std').includes(SAMPLE), false);
    check('统计页：同一时刻他在**标准**表里',
      sectionHtml(past.html, 's-6-std', 's-6-mid').includes(SAMPLE), true);
    check('统计页：按最新参考日期时，他确实在中坚表里（对照，证明上一条不是恰好没数据）',
      mid6Section.includes(SAMPLE), true);
  }

  /* 抽样：与原型逐格核对过的干员应出现在统计页 */
  check('统计页：包含「推进之王」', sh.includes('推进之王'), true);
  check('统计页：结果提示含参考日期，且等于当天', new RegExp(`参考日期 ${TODAY}`).test(sh), true);
  /* 「可见卡池」= 开始日不晚于参考日期的卡池数（visibleOf 定义见上，与卡池列表同一口径）。 */
  check('统计页：可见卡池数 = 开始日不晚于当天的卡池数',
    new RegExp(`可见卡池 ${visibleOf(banners.store)} 个`).test(sh), true);
  /* 参与统计的干员数只在新干员入库时才会变（不像卡池数每周都动），保留字面量当黄金值。
     2026-12-04：208 → 210；2026-11-02：206 → 208（感谢庆典快照新增 冻河 6★ / 奥尔佳 5★；
     塔露拉是限定，不计入）。2026-10-10：204 → 206（快照新增 克莱门莎 / 德·托莱多）。 */
  check('统计页：参与统计干员 210 位', /参与统计干员 210 位/.test(sh), true);

  /* ---------------- 出率提升记录：右栏「高亮干员」（2026-10-16 用户加） ----------------
     纯视觉标记：命中的行加**浅黄底**（`.hl`），**不筛行、不改次数、不进复制内容**。
     这里**真跑**一次带高亮的渲染 —— 直接改 store 的 `statHighlightOps` 再 renderToString。
     高亮状态**不持久化**（刷新即清）；**切服务器会清空**（名单按干员名存、名字分服，
     见 store 的 `setServer`）—— 而「甄选计入」「只看中坚」两个统计开关本身不重置。 */
  check('高亮干员：默认不选 → store 里是空数组', JSON.stringify(stats.store.statHighlightOps), '[]');
  check('高亮干员：右栏有这个控件（label + OpPicker 都渲染出来了）',
    sh.includes('高亮干员') && count(sh, /class="oppick"/g) === 2, true);

  let hlPicked = [];
  const hlRendered = await renderRoute('/operators', (s) => {
    /* ⚠️ 从 statRows 里现取名字，别写死 —— 表里的干员会随数据变 */
    const names = s.statRows.map((r) => r.name);
    hlPicked = [names[0], names[Math.floor(names.length / 2)]];
    s.statHighlightOps = hlPicked;
  });
  const hlHtml = hlRendered.html;
  /** 取某张表 tbody 里带指定 class 的行数 */
  const rowsWithClass = (html, anchor, cls) => {
    const start = html.indexOf(`id="${anchor}"`);
    const t = html.indexOf('<tbody>', start);
    const e = html.indexOf('</tbody>', t);
    return count(html.slice(t, e), new RegExp(`<tr class="${cls}"`, 'g'));
  };
  const hlPerTable = ['s-6-std', 's-6-mid', 's-5-std', 's-5-mid']
    .map((a) => rowsWithClass(hlHtml, a, 'hl'));
  check('高亮干员：选中的两位各命中一行（四张表合计 2 行）',
    hlPerTable.reduce((a, b) => a + b, 0), 2);
  check('高亮干员：命中的正是选中的那两位',
    hlPicked.every((n) => new RegExp(`<tr class="hl">[\\s\\S]{0,260}?>${n}</b>`).test(hlHtml)), true);
  check('高亮干员：**不筛行** —— 四张表行数仍是 47 / 48 / 47 / 68',
    ['s-6-std', 's-6-mid', 's-5-std', 's-5-mid'].map((a) => tableRows(hlHtml, a)).join(','),
    '47,48,47,68');

  /* ⚠️ 底色是加在 **`<tr>`** 上的：前两列是 sticky 冻结列、走 `background:inherit`，
     所以只要给行设底色，冻结列会自动跟上 —— 这两条 CSS 约定缺一不可。 */
  check('高亮干员：浅黄底加在行上，hover 时再深一档（不与 warn 黄字 / 商店绿混）',
    /table\.grid\.stat-tbl tbody tr\.hl\{background:#fff3c4\}/.test(cssAll)
    && /table\.grid\.stat-tbl tbody tr\.hl:hover\{background:#ffedaa\}/.test(cssAll), true);
  /* ⚠️ **顺序敏感**：`.hl` 与 `tr:hover` 特异性同为 (0,3,3)，只能靠先后取胜；
     `tr:hover` 写在后面会把它盖掉 —— 表现为「鼠标划过时高亮突然消失」。 */
  check('高亮干员：.hl 规则排在 tr:hover **之后**',
    cssAll.indexOf('tbody tr.hl{') > cssAll.indexOf('tbody tr:hover{')
    && cssAll.indexOf('tbody tr:hover{') > 0, true);
  check('高亮干员：冻结的前两列走 background:inherit（行底色会自动跟上）',
    /tbody td:nth-child\(-n\+2\)\{z-index:2;background:inherit\}/.test(cssAll), true);

  /* 接线：右栏复用 OpPicker；候选池只给「当前统计口径下真的会出现在表里」的干员
     （不在池里的选了也永远高亮不到） */
  const storeSrc = fs.readFileSync(path.join(ROOT, 'src/stores/site.js'), 'utf8');
  const fdSrc = fs.readFileSync(path.join(ROOT, 'src/components/FilterDrawer.vue'), 'utf8');
  check('高亮干员：右栏用 OpPicker 多选，并接到 store 的 setStatHighlightOps',
    /<OpPicker[\s\S]{0,220}?setStatHighlightOps/.test(fdSrc), true);
  check('高亮干员：候选池取自统计表的行（选了必然能高亮到）',
    /hlPool = computed\(\(\) => site\.statRows\.map\(\(r\) => r\.name\)\)/.test(fdSrc), true);
  check('高亮干员：store 有初值（空数组）+ setStatHighlightOps',
    /statHighlightOps: \[\]/.test(storeSrc) && /setStatHighlightOps\(list\) \{/.test(storeSrc), true);

  /* ---------------- 出率提升记录：右栏「置灰干员」（2026-11-17 用户加） ----------------
     与「高亮干员」同一套交互，但那一行**盖灰罩**（`.mute`，取屏蔽模式遮罩原来的 #eceff4）。
     ⚠️ 两边**互斥**：同一个干员不能既高亮又置灰（store 的 setter 里「谁后选归谁」）。 */
  check('置灰干员：默认不选 → store 里是空数组', JSON.stringify(stats.store.statHideOps), '[]');
  check('置灰干员：右栏有这个控件',
    sh.includes('置灰干员') && count(sh, /class="oppick"/g) === 2, true);

  const allNames = stats.store.statRows.map((r) => r.name);
  const muteRendered = await renderRoute('/operators', (s) => {
    s.statHideOps = [allNames[2], allNames[4]];
  });
  const muteHtml = muteRendered.html;
  check('置灰干员：选中的两位各命中一行（四张表合计 2 行）',
    ['s-6-std', 's-6-mid', 's-5-std', 's-5-mid']
      .map((a) => rowsWithClass(muteHtml, a, 'mute')).reduce((a, b) => a + b, 0), 2);
  check('置灰干员：灰罩只落在这两位身上',
    [allNames[2], allNames[4]].every((n) => new RegExp(`<tr class="mute">[\\s\\S]{0,260}?>${n}</b>`).test(muteHtml)), true);
  check('置灰干员：**不筛行**（四张表行数仍是 47 / 48 / 47 / 68）',
    ['s-6-std', 's-6-mid', 's-5-std', 's-5-mid'].map((a) => tableRows(muteHtml, a)).join(','),
    '47,48,47,68');

  /* 互斥：后选的一边把同名条目从另一边摘掉（两个方向都验） */
  const mutexA = await renderRoute('/operators', (s) => {
    const n = s.statRows.map((r) => r.name);
    s.setStatHighlightOps([n[0], n[1]]);
    s.setStatHideOps([n[1]]);
  });
  check('置灰干员：与高亮互斥 —— 先高亮再置灰，高亮里那个会被摘掉',
    `${mutexA.store.statHighlightOps.join(',')}|${mutexA.store.statHideOps.join(',')}`,
    `${allNames[0]}|${allNames[1]}`);
  const mutexB = await renderRoute('/operators', (s) => {
    const n = s.statRows.map((r) => r.name);
    s.setStatHideOps([n[0]]);
    s.setStatHighlightOps([n[0]]);
  });
  check('置灰干员：反向同理 —— 先置灰再高亮，置灰里那个会被摘掉',
    `${mutexB.store.statHideOps.length}|${mutexB.store.statHighlightOps.join(',')}`,
    `0|${allNames[0]}`);

  /* ---------------- 「隐藏被置灰的干员」（2026-11-21 用户加） ----------------
     勾上后 `statHideOps` 里的人**整行不渲染**（表格 / 复制 / 截图同源：都在 `statGroups` 里滤）。
     与「编辑模式」互斥：进编辑模式自动取消隐藏，反之亦然。 */
  {
    check('隐藏置灰：右栏有这个复选框（紧跟在「合并中坚寻访三个次数」下面）',
      /合并中坚寻访三个次数[\s\S]{0,500}?隐藏被置灰的干员/.test(sh)
      && count(sh, />隐藏被置灰的干员</g) === 1, true);
    check('隐藏置灰：默认关（表格行数不变）',
      `${stats.store.statGrayedHidden}|${tableRows(sh, 's-6-std')}`, `false|47`);

    const libC = await vite.ssrLoadModule('/src/lib/stats.js');
    const hidden = await renderRoute('/operators', (s) => {
      const ref = s.refDate || s.today;
      const sixStd = s.statRows.filter((r) => r.rarity === 6 && !libC.isMidAt(r, ref)).map((r) => r.name);
      s.setStatHideOps(sixStd.slice(0, 3));
      s.setStatGrayedHidden(true);
    });
    check('隐藏置灰：那 3 位所在的表少 3 行，其余表不受影响',
      `${tableRows(hidden.html, 's-6-std')}|${tableRows(hidden.html, 's-6-mid')}|`
      + `${tableRows(hidden.html, 's-5-std')}|${tableRows(hidden.html, 's-5-mid')}`,
      '44|48|47|68');
    check('隐藏置灰：被藏的行**根本没渲染**（不是染色），且表格里一个 mute 都不剩',
      count(hidden.html, /<tr class="mute"/g), 0);
    check('隐藏置灰：复制数据同源 —— `statGroups` 也跟着少 3 位',
      hidden.store.statGroups['6-std'].length, 44);
    check('隐藏置灰：只影响显示 —— `statRows`（统计口径 / 一键置灰规则用的全量）一行没少',
      `${hidden.store.statRows.length}|${stats.store.statRows.length}`,
      `${stats.store.statRows.length}|${stats.store.statRows.length}`);

    const mutexHidden = await renderRoute('/operators', (s) => {
      s.setStatEditMode(true);
      s.setStatGrayedHidden(true);
    });
    check('隐藏置灰：勾上隐藏会自动退出「编辑模式」',
      `${mutexHidden.store.statGrayedHidden}|${mutexHidden.store.statEditMode}`, 'true|false');
    const mutexEdit = await renderRoute('/operators', (s) => {
      s.setStatGrayedHidden(true);
      s.setStatEditMode(true);
    });
    check('隐藏置灰：进「编辑模式」会自动取消隐藏（否则藏起来的行点不到、改不回来）',
      `${mutexEdit.store.statEditMode}|${mutexEdit.store.statGrayedHidden}`, 'true|false');
  }

  /* ---------------- 统计页「编辑模式」（2026-11-21 用户加） ----------------
     标题行最左那个按钮开着时，点某一行循环「普通 → 置灰 → 高亮 → 普通」。
     三个状态就是 store 里已有的两个互斥名单，所以 cycle 只改名单、不引入第三份状态。 */
  {
    const first = stats.store.statRows[0].name;
    check('编辑模式：默认关（`statEditMode = false`，行不响应点击）',
      `${stats.store.statEditMode}|${count(sh, /class="tbl-scroll plain edit-mode"/g)}`, 'false|0');
    const once = await renderRoute('/operators', (s) => { s.cycleStatOp(first); });
    check('编辑模式：第 1 次点击 → 置灰',
      `${once.store.statHideOps.join()}|${once.store.statHighlightOps.length}`, `${first}|0`);
    const twice = await renderRoute('/operators', (s) => {
      s.cycleStatOp(first); s.cycleStatOp(first);
    });
    check('编辑模式：第 2 次点击 → 高亮（从置灰名单里摘掉）',
      `${twice.store.statHideOps.length}|${twice.store.statHighlightOps.join()}`, `0|${first}`);
    const thrice = await renderRoute('/operators', (s) => {
      s.cycleStatOp(first); s.cycleStatOp(first); s.cycleStatOp(first);
    });
    check('编辑模式：第 3 次点击 → 回到普通（两个名单都空）',
      `${thrice.store.statHideOps.length}|${thrice.store.statHighlightOps.length}`, '0|0');
    const on = await renderRoute('/operators', (s) => { s.setStatEditMode(true); });
    check('编辑模式：开着时四张表格都挂上 `.edit-mode`（行可点 + 手型光标）',
      `${count(on.html, /class="tbl-scroll plain edit-mode"/g)}`
      + `|${/\.tbl-scroll\.edit-mode tbody tr\{cursor:pointer\}/.test(cssAll)}`, '4|true');
    const tblSrc = fs.readFileSync(path.join(ROOT, 'src/components/StatTable.vue'), 'utf8');
    check('编辑模式：行点击只在开模式时生效（`onRowClick` 里挡了一道）',
      /@click="onRowClick\(r\.name\)"/.test(tblSrc)
      && /if \(editMode\.value\) site\.cycleStatOp\(name\)/.test(tblSrc), true);
  }

  /* ---------------- 「一键置灰」五个批量按钮（2026-11-21 用户加） ----------------
     规则的**口径**在 verify-data 用假数据钉（`bulk*` 纯函数）；这里验三件事：
       ① 右栏确实有 5 条规则、默认值就是用户给的那五个；
       ② 点一次 → 结果与「按同一口径重算」的一致（追加，不清掉已手动置灰的）；
       ③ 与「高亮干员」互斥（批量置灰后，高亮里同名的不再生效）。 */
  {
    const libB = await vite.ssrLoadModule('/src/lib/stats.js');
    check('一键置灰：右栏 5 条规则 + 默认值 71 / 6 / 2019-04-30 / 2-6 / 2-4',
      `${count(sh, /class="btn sm"/g)}|${/value="71"/.test(sh)}|${/value="6"/.test(sh)}`
      + `|${/value="2019-04-30"/.test(sh)}|${count(sh, /value="2"/g)}|${count(sh, /value="4"/g)}`,
      '5|true|true|true|2|1');
    /* 两个门限写「≤」不是「＜」（2026-11-22 用户改）—— 标签文案一起钉住，别只改比较符 */
    check('一键置灰：两个门限的标签写「≤」（距今≤N 天 / 标准实装≤日期）',
      `${count(sh, /距今≤/g)}|${count(sh, /标准实装≤/g)}|${count(sh, /距今＜/g)}|${count(sh, /标准实装＜/g)}`,
      '1|1|0|0');
    /* ④⑤ 是**名次区间**（2026-11-22）：两行各两个窄数字框，④ 默认 2-6、⑤ 默认 2-4。
       ⚠️ 标签是用户 2026-11-22 改的「首次UP队列 / 首次进店队列」（原来的「首次UP / 首次进店」、
      末尾的单位「名」都去掉了）；数它要按**文本节点边界**（`>首次UP队列<`）——
      「首次UP间隔」在导航里也出现。 */
    check('一键置灰：④⑤ 各有两个名次输入框（默认 2-6 / 2-4，含两端）',
      `${count(sh, /class="q-num q-num2"/g)}|${count(sh, />首次UP队列</g)}|${count(sh, />首次进店队列</g)}`
      + `|${count(sh, /q-dash/g)}|${count(sh, /名起/g)}|${count(sh, />名</g)}`,
      /* 最后的 `>名<` 只剩「进店等待前 N 名」那一处 —— ④⑤ 两行末尾的单位「名」已被用户去掉 */
      '4|1|1|2|0|1');

    /* ① 距今≤71 天：先全高亮 + 手动置灰一位，再批量 → 高亮被摘、手动那位保留 */
    const bulkA = await renderRoute('/operators', (s) => {
      const n = s.statRows.map((r) => r.name);
      s.setStatHighlightOps(n);
      s.setStatHideOps([n[0]]);
      s.hideRecentDays('up', 71);
    });
    const stA = bulkA.store;
    const refA = stA.refDate || stA.today;
    const wantRecent = stA.statRows
      .filter((r) => {
        const v = libB.daysSortValue(libB.viewEndInfo(r, 'up', refA, stA.statMidOnly));
        return v >= 0 && v <= 71;
      })
      .map((r) => r.name);
    const hidA = new Set(stA.statHideOps);
    check('一键置灰①：命中 = 出率提升距今 **≤ 71 天**的全部（含正好 71 天，一处不漏、一处不多）',
      `${wantRecent.every((n) => hidA.has(n))}|${stA.statHideOps.filter((n) => !wantRecent.includes(n)).length}`,
      `true|1`);
    check('一键置灰：**追加**语义 —— 已手动置灰的那位还在',
      hidA.has(stA.statRows[0].name), true);
    check('一键置灰：与高亮互斥 —— 批量置灰的人全部从高亮里摘掉',
      stA.statHighlightOps.filter((n) => hidA.has(n)).length, 0);

    /* 名次类规则要**四张表分别算**（2026-11-21 用户追加）—— 测试侧自己按
       星级 × 是否中坚 切一遍，别直接调被测函数，否则等于自证。 */
    const splitRows = (rows, ref) => {
      const order = ['6-std', '6-mid', '5-std', '5-mid'];
      const m = new Map(order.map((k) => [k, []]));
      for (const r of rows) {
        const k = `${r.rarity === 5 ? 5 : 6}-${libB.isMidAt(r, ref) ? 'mid' : 'std'}`;
        if (!m.has(k)) m.set(k, []);
        m.get(k).push(r);
      }
      return order.map((k) => m.get(k) || []);
    };

    /* ② 进店等待前 6 名：**每张表**各取商店兑换距今天数最大的 6 位（只认真实天数） */
    const bulkB = await renderRoute('/operators', (s) => { s.hideShopWaitingTop(6); });
    const stB = bulkB.store;
    const refB = stB.refDate || stB.today;
    const wantTopShop = splitRows(stB.statRows, refB).flatMap((bucket) => bucket
      .map((r) => ({ n: r.name, v: libB.daysSortValue(libB.viewEndInfo(r, 'shop', refB, stB.statMidOnly)) }))
      .filter((x) => x.v > 0)
      .sort((a, b) => (b.v - a.v) || a.n.localeCompare(b.n))
      .slice(0, 6).map((x) => x.n));
    check('一键置灰②：每张表各取「商店兑换距今最大的 6 位」（四张表合计相加，不是全局前 6）',
      `${stB.statHideOps.length}|${stB.statHideOps.join(',') === wantTopShop.join(',')}`,
      `${wantTopShop.length}|true`);

    /* ③ 标准干员实装 **≤ 2019-04-30**：只可能是标准侧、且实装日不晚于该日 */
    const bulkC = await renderRoute('/operators', (s) => { s.hideStdBefore('2019-04-30'); });
    const stC = bulkC.store;
    const refC = stC.refDate || stC.today;
    const byNameC = new Map(stC.statRows.map((r) => [r.name, r]));
    check('一键置灰③：命中的都是标准侧（当时还没进中坚）且实装日 ≤ 2019-04-30（含当天）',
      stC.statHideOps.every((n) => {
        const r = byNameC.get(n);
        return r && libB.isMidAt(r, refC) === false && r.releaseDate && r.releaseDate <= '2019-04-30';
      }), true);
    /* 默认值 = 开服日，含等号后「当天实装的 35 位」在条件上会命中 —— 但那批**已全部迁入中坚**，
       按标准侧过滤后仍是 0。这条同时守住「含等号」与「isMidAt 判标准」两件事。 */
    check('一键置灰③：默认值 2019-04-30 在**真实数据**上仍一位都不命中（开服那批已全进中坚）',
      (await renderRoute('/operators', (s) => { s.hideStdBefore('2019-04-30'); })).store.statHideOps.length, 0);

    /* ④ 取「第 2 ~ 6 名」（2026-11-22 由「第 N 名起」改成区间，默认 2-6）：
       每张表各排各的「仅 1 次」队列，取第 2 到第 6 位（不足就截断、放过最早的 1 位）。
       ⑤ 的区间默认是 2-4（同日用户单独把终点改成 4），见下一条。 */
    const bulkD = await renderRoute('/operators', (s) => { s.hideUpOnceRange(2, 6); });
    const stD = bulkD.store;
    const wantSingleUp = splitRows(stD.statRows, stD.refDate || stD.today).flatMap((bucket) => bucket
      .filter((r) => r.upAll.length === 1).sort(libB.defaultStatSort).slice(1, 6).map((r) => r.name));
    check('一键置灰④：每张表各自取「第 2~6 名」（放过最早的 1 位，第 7 名往后不要）',
      `${stD.statHideOps.length}|${stD.statHideOps.join(',') === wantSingleUp.join(',')}`,
      `${wantSingleUp.length}|true`);
    check('一键置灰④：次数 0 / ≥2 的干员一位都不在结果里',
      stD.statHideOps.filter((n) => {
        const r = stD.statRows.find((x) => x.name === n);
        return r && r.upAll.length !== 1;
      }).length, 0);
    const bulkE = await renderRoute('/operators', (s) => { s.hideShopNoneRange(2, 4); });
    const stE = bulkE.store;
    /* ⑤ 与④相反：挑的是**一次都没进过店（次数 = 0）**的那批，取第 2~4 名
       （2026-11-22 用户把 ⑤ 的默认终点改成 4，④ 仍是 6） */
    const wantShopNone = splitRows(stE.statRows, stE.refDate || stE.today).flatMap((bucket) => bucket
      .filter((r) => r.shopAll.length === 0).sort(libB.defaultStatSort).slice(1, 4).map((r) => r.name));
    check('一键置灰⑤：只挑「商店兑换次数 = 0」的那批（每张表各取第 2~4 名）',
      `${stE.statHideOps.length}|${stE.statHideOps.join(',') === wantShopNone.join(',')}`,
      `${wantShopNone.length}|true`);
    check('一键置灰⑤：进过店的（次数 ≥1）一位都不在结果里',
      stE.statHideOps.filter((n) => {
        const r = stE.statRows.find((x) => x.name === n);
        return r && r.shopAll.length !== 0;
      }).length, 0);

    /* 「清除全部」（2026-11-21 用户加）：高亮 / 置灰各一个，空名单时禁用；
       置灰那个还要顺手清掉「一键置灰」的提示（`clearHideOps()`）。 */
    check('高亮 / 置灰干员：各有一个「清除全部」，默认（空名单）两个都禁用',
      `${count(sh, /清除全部/g)}|${count(sh, /class="btn sm clear-all"/g)}`
      + `|${count(sh, /class="btn sm clear-all" type="button" disabled/g)}`,
      '2|2|2');
    check('高亮 / 置灰干员：清除全部接的是各自 setter（置灰那个额外清提示，走 `clearHideOps()`）',
      /@click="site\.setStatHighlightOps\(\[\]\)"/.test(
        fs.readFileSync(path.join(ROOT, 'src/components/FilterDrawer.vue'), 'utf8'),
      )
      && /function clearHideOps\(\) \{[\s\S]{0,120}setStatHideOps\(\[\]\)[\s\S]{0,60}bulkMsg\.value = ''/.test(
        fs.readFileSync(path.join(ROOT, 'src/components/FilterDrawer.vue'), 'utf8'),
      ), true);
    const cleared = await renderRoute('/operators', (s) => {
      const n = s.statRows.map((r) => r.name);
      s.setStatHighlightOps(n.slice(0, 3));
      s.setStatHideOps(n.slice(3, 5));
      s.setStatHighlightOps([]);   // = 点「清除全部」
      s.setStatHideOps([]);
    });
    check('高亮 / 置灰干员：清除后两个名单都空（不互相影响）',
      `${cleared.store.statHighlightOps.length}|${cleared.store.statHideOps.length}`, '0|0');

    /* 不持久化：与手动置灰同一份 state（切服会清空，见 store 的 `setServer`），
       这里只钉「没写进 localStorage」 */
    check('一键置灰：不持久化（写本地存储的只有自设卡池）',
      !/statHideOps/.test(fs.readFileSync(path.join(ROOT, 'src/lib/customBanners.js'), 'utf8')), true);
  }

  /* ---------------- 干员选择框的「默认候选」（2026-11-17 用户加） ----------------
     没输入文本时，浮层里直接给「出率提升距今天数最久」的 6 标准 + 6 中坚；
     顺序平时标准在前，自定义卡池里卡池类型选到中坚类时反过来（见下文弹窗那条）。 */
  {
    const g = stats.store.opSuggestGroups;
    const lib = await vite.ssrLoadModule('/src/lib/stats.js');
    const st = stats.store;
    const refDate = st.refDate || st.today;
    /* 用与 store 同一套 lib 重算「标准里天数最大的那位」，对撞第一名 */
    const topStd = st.statRows
      .filter((r) => lib.isMidAt(r, refDate) === false)
      .map((r) => ({ n: r.name, v: lib.daysSortValue(lib.viewEndInfo(r, 'up', refDate, st.statMidOnly)) }))
      .sort((a, b) => b.v - a.v)[0];
    check('默认候选：标准 6 位 + 中坚 6 位', `${g.std.length}|${g.mid.length}`, '6|6');
    check('默认候选：按「出率提升距今天数」降序（第一位 = 标准里天数最久的那位）',
      `${g.std[0]}|${topStd.n}`, `${topStd.n}|${topStd.n}`);
    check('默认候选：两组不重叠（一位干员只属于一个表）',
      g.std.some((n) => g.mid.includes(n)), false);
    check('默认候选：默认顺序 = 标准在前，中坚在后',
      `${st.opSuggest.length}|${st.opSuggest.slice(0, 6).join() === g.std.join()}|`
      + `${st.opSuggest.slice(6).join() === g.mid.join()}`, '12|true|true');
    /* 按星级取（2026-11-17 补）：自定义卡池弹窗的六星 / 五星框**池子按星级切开**，
       喂不分星级的 6+6 会在 `pool` 过滤后只剩两三位（中坚每期只有 2 六星 + 3 五星）。 */
    const byR = st.opSuggestGroupsByRarity;
    const rar = (n) => st.operators[n]?.rarity;
    check('默认候选：按星级分组同样是各 6 位',
      [byR[6].std, byR[6].mid, byR[5].std, byR[5].mid].map((a) => a.length).join('|'), '6|6|6|6');
    check('默认候选：六星组里全是六星、五星组里全是五星',
      [...byR[6].std, ...byR[6].mid].every((n) => rar(n) === 6)
      && [...byR[5].std, ...byR[5].mid].every((n) => rar(n) === 5), true);
    /* 六星标准组的第一位 = 六星标准行里天数最大的那位（同样用 lib 重算，验「只加了星级筛」） */
    const topStd6 = st.statRows
      .filter((r) => lib.isMidAt(r, refDate) === false && r.rarity === 6)
      .map((r) => ({ n: r.name, v: lib.daysSortValue(lib.viewEndInfo(r, 'up', refDate, st.statMidOnly)) }))
      .sort((a, b) => b.v - a.v)[0];
    check('默认候选：六星组同样按天数降序（第一位 = 六星里天数最久的）',
      `${byR[6].std[0]}|${topStd6.n}`, `${topStd6.n}|${topStd6.n}`);
    check('默认候选：星级版两组互不重叠（一位干员不会同时进六星组与五星组）',
      [...byR[6].std, ...byR[6].mid].some((n) => byR[5].std.includes(n) || byR[5].mid.includes(n)), false);
    /* 自定义卡池弹窗：卡池类型是中坚类时六星 / 五星两个框**反过来**（「进店」框不再按天数给建议） */
    const cbdSrc = fs.readFileSync(path.join(ROOT, 'src/components/CustomBannerDialog.vue'), 'utf8');
    check('默认候选：弹窗里中坚类型 → 六星 / 五星两个框反过来（中坚在前）',
      /const isMidType = computed\(\(\) => BANNER_CATEGORIES\[form\.type\] === '中坚寻访'\)/.test(cbdSrc)
      && /opSuggestSix = computed[\s\S]{0,60}site\.opSuggestSixMidFirst/.test(cbdSrc)
      && /opSuggestFive = computed[\s\S]{0,60}site\.opSuggestFiveMidFirst/.test(cbdSrc), true);
    check('默认候选：弹窗六星框接 `opSuggestSix`、五星框接 `opSuggestFive`',
      /:pool="sixPool"[^>]*:suggest="opSuggestSix"/.test(cbdSrc)
      && /:pool="fivePool"[^>]*:suggest="opSuggestFive"/.test(cbdSrc), true);
    /* 「进店」框（2026-11-17 用户改）：默认候选 = **上面已选的全部干员**，先六星后五星（`shopPool`），
       不再按「出率提升距今天数」给 6+6 —— 进店只能从这两组里挑，全摆出来更省事。 */
    check('默认候选：弹窗「进店」框给的是已选的全部干员（`:suggest="shopPool"`，先六星后五星）',
      /:pool="shopPool" :suggest="shopPool"/.test(cbdSrc)
      && /const shopPool = computed\(\(\) => \[\.\.\.form\.star6, \.\.\.form\.star5\]\)/.test(cbdSrc), true);
    /* 候选个数不再由组件截断（进店框可能有几十位）—— 上限交给调用方给的 suggest */
    const opSrc2 = fs.readFileSync(path.join(ROOT, 'src/components/OpPicker.vue'), 'utf8');
    check('默认候选：`OpPicker` 不再把候选截到 12 个（进店框可能几十位，`.opsug` 自己滚）',
      !/slice\(0, 12\)/.test(opSrc2), true);
    /* 接线：每个 OpPicker 都把 suggest 传进去了（否则组件里那套默认候选永远是空的） */
    const fdSrc2 = fs.readFileSync(path.join(ROOT, 'src/components/FilterDrawer.vue'), 'utf8');
    const countIn = (src) => (src.match(/<OpPicker/g) || []).length;
    const suggestIn = (src) => (src.match(/:suggest=/g) || []).length;
    check('默认候选：右栏 5 个 / 弹窗 3 个 OpPicker 全都接了 `:suggest`',
      `${countIn(fdSrc2)}|${suggestIn(fdSrc2)}|${countIn(cbdSrc)}|${suggestIn(cbdSrc)}`, '5|5|3|3');
  }

  /* 样式：置灰 = 屏蔽模式**原来**那一档 (#eceff4)；屏蔽模式后来加深到 #dde2ea 以便区分 */
  check('置灰干员：灰罩用 #eceff4（行底色 + 文字压暗，冻结列 follow inherit）',
    /table\.grid\.stat-tbl tbody tr\.mute\{background:#eceff4\}/.test(cssAll)
    && /table\.grid\.stat-tbl tbody tr\.mute td\{color:var\(--muted\)\}/.test(cssAll), true);
  check('屏蔽模式：遮罩加深到 #dde2ea（与置灰的 #eceff4 拉开）',
    /\.tbl-scroll tbody tr\.row-out td\{background:#dde2ea !important/.test(cssAll)
    && !/#eceff4 !important/.test(cssAll), true);
  /* 切服**清空**高亮 / 置灰名单（2026-11-21 用户要求改：原来是不重置）——
     名字是分服的，换服后旧名字在新服多半不存在。 */
  const setServerAt = storeSrc.indexOf('setServer(id)');
  const setServerBody = storeSrc.slice(setServerAt, setServerAt + 1600);
  check('高亮 / 置灰：切服**清空两个名单**（名字分服，换服后旧名多半不存在）',
    `${setServerBody.length > 200}|${setServerBody.includes('this.statHighlightOps = []')}`
    + `|${setServerBody.includes('this.statHideOps = []')}`, 'true|true|true');
  check('高亮 / 置灰：切服**不动**「编辑模式」与「隐藏被置灰」两个开关（它们描述「怎么看」）',
    `|${/this\.statEditMode = /.test(setServerBody)}|${/this\.statGrayedHidden = /.test(setServerBody)}`,
    '|false|false');
  /* 真跑一遍：两个名单里有名字、切到另一服 → 都空；两个开关保持原样 */
  {
    const before2 = stats.store;
    const names2 = before2.statRows.map((r) => r.name);
    const sw = await renderRoute('/operators', (s) => {
      s.setStatHighlightOps(names2.slice(0, 2));
      s.setStatHideOps(names2.slice(2, 5));
      s.setStatEditMode(true);
      s.setServer('en');
    });
    check('高亮 / 置灰：切服后两个名单都空（各服干员名不同，留着会指向别人 / 指向没人）',
      `${sw.store.statHighlightOps.length}|${sw.store.statHideOps.length}`, '0|0');
    check('高亮 / 置灰：切服后「编辑模式」开关仍是开着的（只清名单，不关模式）',
      `${sw.store.server}|${sw.store.statEditMode}`, 'en|true');
    /* 名单被清空了，「一键置灰」那句「已新增 N 位」也得跟着消失（右栏 watch 切服） */
    check('高亮 / 置灰：切服时右栏的「已新增置灰 N 位」提示一起清掉',
      /watch\(\(\) => site\.server, \(\) => \{ bulkMsg\.value = ''; \}\)/.test(
        fs.readFileSync(path.join(ROOT, 'src/components/FilterDrawer.vue'), 'utf8'),
      ), true);
  }
  check('高亮干员：不进复制内容（tableCopy 不读高亮状态）',
    !/highlight/i.test(fs.readFileSync(path.join(ROOT, 'src/lib/tableCopy.js'), 'utf8')), true);

  /* ---------------- 中坚表的**默认结构**（每组 5 列：结束时间 / 距今天数 / 总次数 / 中坚次数 / 标准次数） ----------------
     ⚠️ 「中坚寻访不看标准次数」那个开关已于 2026-11-22 **删除**（用户要求，由「合并中坚寻访三个次数」取代）——
        这里只留「默认形态」的断言，外加一条「别把开关放回来」的守卫。
     ⚠️ 断言**不能在全页 HTML 上直接数「标准次数」** —— 右栏那个合并开关的**文案**里就带这几个字，
        必须按分节切片（`sectionHtml`，见上面统计页开头）落到具体那张表里数。 */
  const firstRowCells = (html) => {
    const t = html.indexOf('<tbody>');
    return count(html.slice(t, html.indexOf('</tr>', t)), /<td[\s>]/g);
  };

  check('中坚表默认结构：每组 5 列，带「总次数 / 标准次数」（每组各一个）',
    count(mid6Section, /总次数/g) === 2 && count(mid6Section, /标准次数/g) === 2
    && count(mid5Section, /总次数/g) === 2, true);
  check('中坚表默认结构：组头 colspan=5、数据行 12 个 td（2 + 5 + 5）',
    count(mid6Section, /class="group[^"]*"[^>]*colspan="5"/g) === 2
    && firstRowCells(mid6Section) === 12, true);
  check('「中坚寻访不看标准次数」已彻底删除（store 状态 / setter / 右栏复选框都别复活）',
    `${/statMidNoStd:/.test(storeSrc)}|${/setStatMidNoStd\(/.test(storeSrc)}|${/site\.statMidNoStd/.test(fdSrc)}`,
    'false|false|false');

  const svSrc = fs.readFileSync(path.join(ROOT, 'src/views/StatsView.vue'), 'utf8');

  /* ---------------- 出率提升记录：右栏「合并中坚寻访三个次数」（2026-11-22 用户加） ----------------
     勾上后中坚表把「总次数 / 中坚次数 / 标准次数」并成**一列「次数」**，
     值写成 `总/中坚/标准`（中坚蓝 / 标准黄），排序**以中坚次数为准**（表头挂 upMid / shopMid）。
     ⚠️ 它**取代**了同日删掉的「中坚寻访不看标准次数」。 */
  check('合并三个次数：右栏有这个复选框，并接到 store 的 setStatMidMergeCounts',
    /合并中坚寻访三个次数/.test(fdSrc)
    && /setStatMidMergeCounts\(\$event\.target\.checked\)/.test(fdSrc), true);

  const mergeR = await renderRoute('/operators', (s2) => { s2.statMidMergeCounts = true; });
  const mh = mergeR.html;
  const mStd6 = sectionHtml(mh, 's-6-std', 's-6-mid');
  const mMid6 = sectionHtml(mh, 's-6-mid', 's-5-std');
  const mMid5 = sectionHtml(mh, 's-5-mid');
  check('合并三个次数：中坚表不再有「总次数 / 中坚次数 / 标准次数」三个列头',
    !/总次数/.test(mMid6) && !/中坚次数/.test(mMid6) && !/标准次数/.test(mMid6)
    && !/总次数/.test(mMid5) && !/中坚次数/.test(mMid5), true);
  check('合并三个次数：中坚表每组组头 colspan 收到 3、数据行 8 个 td（2 + 3 + 3）',
    count(mMid6, /class="group[^"]*"[^>]*colspan="3"/g) === 2 && firstRowCells(mMid6) === 8, true);
  check('合并三个次数：合并列的表头就叫「次数」（每表 2 处：出率提升 / 商店兑换）',
    count(mMid6, />次数<span class="arw">/g) === 2 && count(mMid5, />次数<span class="arw">/g) === 2, true);
  /* 排序：合并列的 data-sort 必须是 upMid / shopMid —— 即**以中坚次数为准** */
  check('合并三个次数：合并列排序挂中坚 key（data-sort=upMid / shopMid）',
    /* ⚠️ 别按 `class="num" data-sort=...` 整串匹配 —— Vue SSR 会把**动态 class 排在静态前面**
       （排序生效时是 `class="sort-asc num"`），按 data-sort + 文本节点匹配才稳。 */
    /<th[^>]*data-sort="upMid"[^>]*>次数<span class="arw">/.test(mMid6)
    && /<th[^>]*data-sort="shopMid"[^>]*>次数<span class="arw">/.test(mMid6), true);
  check('合并三个次数：单元格写成 总/中坚/标准 三段（斜杠 + 两个标色 span，外面套 .cnt-box）',
    /<td class="num cnt-merge"><span class="cnt-box"><span class="cnt-all">\d+<\/span><span class="cnt-sep">\/<\/span><span class="cnt-mid">\d+<\/span><span class="cnt-sep">\/<\/span><span class="cnt-std">\d+<\/span><\/span><\/td>/.test(mMid6), true);
  /* 三段**各自垂直对齐 + 与斜杠的左右间距一致 + 整串在格子里水平/垂直居中**
     （2026-11-22 用户要求，三轮调整后的最终形态）：数字段 `min-width:2ch` 居中（同位数位置相同），
     间距统一给 `column-gap`，grid 挂在内层 `.cnt-box` 上（td 保持 table-cell 才有垂直居中）。 */
  check('合并三个次数：三段等宽居中 + 统一 gap，且 grid 挂在内层 .cnt-box（td 保持 table-cell）',
    /* ⚠️ CSS 里那条规则是**多行**的（`{` 后换行再写属性），别按 `{display` 整串匹配 */
    /\.cnt-merge > \.cnt-box\{[\s\S]{0,80}?grid-template-columns:repeat\(5, auto\);column-gap:[.]35ch/.test(cssAll)
    && /\.cnt-box > span\{text-align:center\}/.test(cssAll)
    && /\.cnt-merge \.cnt-std\{min-width:2ch\}/.test(cssAll.replace(/\n\s*/g, ' '))
    && /\.cnt-merge\{text-align:center\}/.test(cssAll)
    /* 内层 inline-grid 要显式 middle（默认 baseline 会差 1px 偏上） */
    && /\.cnt-merge > \.cnt-box\{[\s\S]{0,260}?vertical-align:middle/.test(cssAll)
    && /font-variant-numeric:tabular-nums/.test(cssAll), true);
  /* ⚠️ 防复发：`display:inline-grid` 一旦写到 td 上，vertical-align:middle 失效、整串贴底
     （2026-11-22 用户报过一次）—— 这里直接钉住「td 那条规则里不许出现 display」。 */
  check('合并三个次数：td 那条规则**不设 display**（否则丢掉 table-cell 的垂直居中）',
    !/\.cnt-merge\{[^}]*display:/.test(cssAll), true);
  check('合并三个次数：中坚段是蓝、标准段是黄（样式在 main.css，浅底取深一档的黄）',
    /\.cnt-merge \.cnt-mid\{color:#0098DC/.test(cssAll)
    && /\.cnt-merge \.cnt-std\{color:#a97400/.test(cssAll), true);
  check('合并三个次数：标准寻访表完全不受影响（仍是「次数」一列、没有 cnt-merge）',
    !/cnt-merge/.test(mStd6) && count(mStd6, />次数<span class="arw">/g) === 2, true);
  check('合并三个次数：**不筛行**（四张表行数仍是 47 / 48 / 47 / 68）',
    ['s-6-std', 's-6-mid', 's-5-std', 's-5-mid'].map((a) => tableRows(mh, a)).join(','),
    '47,48,47,68');
  /* 防复发：别把「总次数 / 标准次数」等关键词写进模板注释（SSR 会原样输出） */
  check('合并三个次数：渲染出的 HTML 里没有夹带次数关键词的模板注释',
    !/<!--[^>]*(?:总次数|标准次数|中坚次数)/.test(mh), true);

  check('合并三个次数：**切服不重置**（setServer 里没动它）',
    `${setServerBody.includes('statMidMergeCounts')}`, 'false');

  /* 复制：合并后是**一列文本** `总/中/标`（颜色带不进 Excel，顺序保留） */
  {
    const { statCopyRows: cp2 } = await vite.ssrLoadModule('/src/lib/tableCopy.js');
    const ban2 = (a, b) => ({ startDate: a, endDate: b });
    const row2 = {
      name: '甲', releaseDate: '2020-01-01',
      upAll: [ban2('2026-09-01', '2026-09-15')],
      upMid: [ban2('2026-09-01', '2026-09-15')],
      upStd: [ban2('2026-06-01', '2026-06-10'), ban2('2026-07-01', '2026-07-10')],
      shopAll: [ban2('2026-10-01', '2026-10-20')],
      shopMid: [ban2('2026-10-01', '2026-10-20')],
      shopStd: [ban2('2026-05-01', '2026-05-10')],
    };
    const rr2 = cp2([row2], { split: true, refDate: '2026-10-11', merge: true });
    check('合并三个次数：复制的中坚表头 8 列、列名叫「次数」',
      JSON.stringify(rr2[0]), JSON.stringify(['实装时间', '干员',
        '出率提升 结束时间', '出率提升 距今天数', '出率提升 次数',
        '商店兑换 结束时间', '商店兑换 距今天数', '商店兑换 次数']));
    check('合并三个次数：复制出来的次数就是「总/中坚/标准」纯文本',
      JSON.stringify(rr2[1]), JSON.stringify(['2020-01-01', '甲',
        '2026-09-15', 27, '1/1/2', '2026-10-20', '进行中', '1/1/1']));
    check('合并三个次数：StatsView 把 `merge` 传给中坚表（复制与屏幕一致）',
      /const merge = site\.statMidMergeCounts/.test(svSrc)
      && /statCopyRows\(g\['6-mid'\], \{ split: true, refDate, midOnly, merge \}\)/.test(svSrc), true);
  }

  /* 顶部定位按钮（统计页才有）—— 文案与 StatsView 的分节标题保持一致 */
  check('顶栏定位按钮 六星干员·标准寻访', /六星干员·标准寻访/.test(sh), true);

  /* 首页不应出现统计表；统计页不应出现卡池表 */
  check('首页没有统计表', count(bh, /stat-tbl/g), 0);
  check('统计页没有卡池表（无 1120px 兜底下限）',
    /min-width:1120px/.test(bh) && !/min-width:1120px/.test(sh), true);

  /* ---------------- 首次UP间隔 ---------------- */
  const fup = await renderRoute('/first-up');
  const ph = fup.html;

  /* 页面内不再重复渲染 h2 大标题，标题只在顶栏出现一次（2026-09-30 去重） */
  check('首次UP间隔页：页面内不再重复标题（顶栏那份负责）',
    !/<h2>/.test(ph) && /首次UP间隔/.test(ph), true);
  check('首次UP间隔页：卡片头统计（六星 N 位 · 五星 N 位）',
    /六星 \d+ 位 · 五星 \d+ 位/.test(ph), true);
  check('首次UP间隔页：两个分节', count(ph, /class="grp-sep"/g), 2);
  check('首次UP间隔页：六星 / 五星分节标题（默认统计模式 = 首次进店）',
    ph.includes('六星干员 · 首次进店间隔') && ph.includes('五星干员 · 首次进店间隔'), true);
  /* ⚠️ 命中数与日期上下限都**会随数据更新变**（新增进店记录就变），不能写死 ——
     期望值一律从 store 的 firstUp 派生（它算的就是同一份数据）。 */
  const FS = fup.store.firstUp;
  check('首次UP间隔页：命中数 = firstUp 的六星 / 五星行数',
    ph.includes(`六星 ${FS.six.length} 位 · 五星 ${FS.five.length} 位`), true);
  /* ⚠️ 结束日期输入的 `max` 取「首次日期上界」与「今天」里较晚的那个（2026-10-04）：
     结束日期默认值就是今天，上限再压着数据上界的话原生选择器够不到自己默认填的值。 */
  check('首次UP间隔页：日期输入带上下限（开始 = firstUp.bounds.min，结束 = max(bounds.max, 今天)）',
    ph.includes(`min="${FS.bounds.min}"`)
    && ph.includes(`max="${Math.max(TODAY, FS.bounds.max || TODAY)}"`), true);
  check('首次UP间隔页：两个图表容器', count(ph, /class="echart"/g), 2);
  check('首次UP间隔页：图表外层可横向滚动', count(ph, /class="chart-scroll"/g), 2);
  check('首次UP间隔页：SSR 下不初始化 echarts（无 canvas）', count(ph, /<canvas/g), 0);
  /* 页内说明块已移除，横轴 / 纵轴的口径改由卡片头一行带过 */
  check('首次UP间隔页：卡片头写明横轴 / 纵轴口径',
    /横轴(按实装日期|按首次进店日期|按首次轮换日期)/.test(ph)
    && /纵轴(距实装日|距上个首次进店|距上个首次轮换)/.test(ph), true);
  check('首次UP间隔页：两侧固定刻度条（六星 + 五星各左右一条）',
    count(ph, /class="ybar ybar-l"/g) === 2 && count(ph, /class="ybar ybar-r"/g) === 2, true);
  check('首次UP间隔页：刻度条带单位标注', count(ph, /class="unit"/g), 4);
  const tickVals = [...ph.matchAll(/class="tk"[^>]*>(\d+)</g)].map((m) => Number(m[1]));
  check('首次UP间隔页：刻度存在且都是 14 的倍数',
    tickVals.length > 0 && tickVals.every((v) => v % 14 === 0), true);
  check('首次UP间隔页：刻度从 0 起', tickVals.includes(0), true);
  check('首次UP间隔页：右栏「近 N 年」输入框', ph.includes('id="fup-years"'), true);
  check('首次UP间隔页：快速填入标题', ph.includes('快速填入日期范围'), true);
  /* 快捷预设（2026-10-04 加）：「近 N 年」下面两枚，默认口径那枚置灰 */
  check('首次UP间隔页：两枚快捷预设（最早~今天 / 最早~最晚）',
    count(ph, />最早 ~ (今天|最晚)<\/button>/g), 2);
  check('首次UP间隔页：默认口径（最早 ~ 今天）那枚置灰、「最早 ~ 最晚」可点',
    /<button[^>]*disabled[^>]*>最早 ~ 今天<\/button>/.test(ph)
    && !/<button[^>]*disabled[^>]*>最早 ~ 最晚<\/button>/.test(ph), true);
  check('首次UP间隔页：三个「确认」按钮（近 N 年 / 起始日 / 结束日）',
    count(ph, />确认<\/button>/g), 3);
  check('首次UP间隔页：未修改时不描红', !/dirty/.test(ph), true);

  const rangedFup = await renderRoute('/first-up', (s) => s.setFirstUpRange('2024-01-01', '2026-01-01'));
  check('已应用的日期范围会同步进输入框',
    rangedFup.html.includes('2024-01-01') && rangedFup.html.includes('2026-01-01'), true);

  /* ---- 卡池类型切换（标准 / 中坚，2026-10-31 用户加）----
     中坚 = 只看「常驻中坚寻访」（`classic`），刻意不含中坚甄选。 */
  {
    check('卡池类型：右栏有切换组与两个按钮（默认「标准寻访」）',
      /卡池类型/.test(ph)
      && count(ph, /class="on">标准寻访<\/button>/g) === 1
      && count(ph, />中坚寻访<\/button>/g) === 1, true);

    const midFup = await renderRoute('/first-up', (s) => s.setFirstUpPool('mid'));
    const MS = midFup.store.firstUp;
    check('卡池类型：切到中坚后分节标题变成「首次中坚进店间隔」',
      midFup.html.includes('六星干员 · 首次中坚进店间隔')
      && midFup.html.includes('五星干员 · 首次中坚进店间隔'), true);
    check('卡池类型：中坚模式下卡片头口径也带「中坚」',
      /横轴按首次中坚进店日期/.test(midFup.html)
      && /纵轴距上个首次中坚进店/.test(midFup.html), true);
    check('卡池类型：中坚的人数比标准少（只看常驻中坚）',
      MS.six.length < FS.six.length && MS.five.length < FS.five.length, true);
    check('卡池类型：中坚的两条序列都非空',
      MS.six.length > 0 && MS.five.length > 0, true);
    /* 用户明确：切换卡池类型时**日期范围保持不动**（代价是切到中坚左边会空一段） */
    check('卡池类型：切换**不动**日期范围（与标准模式完全一致）',
      `${midFup.store.firstUpRange.from}/${midFup.store.firstUpRange.to}`,
      `${fup.store.firstUpRange.from}/${fup.store.firstUpRange.to}`);

    const midRot = await renderRoute('/first-up', (s) => {
      s.setFirstUpPool('mid');
      s.setFirstUpMode('rotation');
    });
    check('卡池类型：中坚 + 首次轮换 = 首次出现在常驻中坚（人比进店多）',
      midRot.store.firstUp.rows.length > MS.rows.length, true);

    /* 中坚模式下那两个「实装日」口径换成「迁入前最后一次在标准池露面」（2026-11-01 用户指定）。
       ⚠️ 2026-11-03 用户把按钮文案精简成「…日」（原「…日期」）—— 卡片的横轴 / 纵轴说明
         仍是 `axisLabel()` 出的完整说法（「按实装日期」），两边故意不同，别一起改。 */
    check('卡池类型：中坚模式下横轴 / 纵轴按钮换成「最后标准进店日」',
      midFup.html.includes('按最后标准进店日') && midFup.html.includes('距最后标准进店日'), true);
    check('卡池类型：标准模式仍是「按实装日 / 距实装日」',
      ph.includes('按实装日') && ph.includes('距实装日'), true);
    check('卡池类型：中坚 + 轮换时那个词是「UP」（用户写的是 进店/UP）',
      midRot.html.includes('按最后标准UP日') && midRot.html.includes('距最后标准UP日'), true);
    /* 数据侧：切到「按最后标准…」时，横轴标签与排序都用 lastStdDate */
    const midAxisBase = await renderRoute('/first-up', (s) => {
      s.setFirstUpPool('mid');
      s.setFirstUpAxis('release');
    });
    check('卡池类型：中坚 + 按最后标准日期时，轴标签用的是 lastStdDate 而不是实装日',
      midAxisBase.store.firstUp.six.every((r) => r.xLabel === r.lastStdDate
        && r.xLabel !== r.releaseDate), true);

    const midTable = await renderRoute('/first-up/table', (s) => s.setFirstUpPool('mid'));
    check('卡池类型：表格版也跟着变（分节标题 + 表头列名）',
      midTable.html.includes('首次中坚进店间隔')
      && midTable.html.includes('首次中坚进店日'), true);
    check('卡池类型：表格版的基准列换名（实装日 → 最后标准日，距实装 → 距最后标准进店）',
      midTable.html.includes('最后标准日') && midTable.html.includes('距最后标准进店')
      && !midTable.html.includes('>实装日</th>'), true);
    check('卡池类型：标准表格版仍是「实装日 / 距实装」',
      ph.includes('实装日') && (await renderRoute('/first-up/table')).html.includes('>实装日</th>'), true);
  }

  /* 筛选范围变化 → 纵轴范围与刻度跟着变（用户明确要求） */
  const ticksOf = (html) => [...html.matchAll(/class="tk"[^>]*>(-?\d+)</g)].map((m) => Number(m[1]));
  const wideTicks = ticksOf(ph);
  const narrowTicks = ticksOf(rangedFup.html);
  check('筛选范围变化后纵轴刻度随之变化',
    JSON.stringify(wideTicks) !== JSON.stringify(narrowTicks), true);
  check('刻度仍以 14 天为基准（或跨度小时降到 7）',
    wideTicks.every((v) => v % 7 === 0) && narrowTicks.every((v) => v % 7 === 0), true);

  const y3 = await renderRoute('/first-up', (s) => s.applyFirstUpYears(3));
  /* 「近 N 年」默认从**当前结束日期**（此处 = 今天）往前推，所以期望值按 store 的 today 算 */
  check('近 3 年：区间 = 今天往前 3 年', y3.store.firstUpRange.from, shiftYears(y3.store.today, -3));
  check('近 3 年：结束端为今天', y3.store.firstUpRange.to, y3.store.today);

  /* ⚠️ 2026-10-04：「近 N 年」改为从**右栏当前的结束日期**倒推（以前固定以今天为上界）。
     结束日期被调过之后，「近 N 年」就该以那个时点收尾 —— 这两条守住新口径。 */
  const yBase = await renderRoute('/first-up', (s) => {
    s.setFirstUpRange('2019-01-01', '2026-01-01');
    s.applyFirstUpYears(2);
  });
  check('近 N 年：从当前结束日期倒推（不再固定用今天）',
    `${yBase.store.firstUpRange.from}~${yBase.store.firstUpRange.to}`, '2024-01-01~2026-01-01');

  /* 右栏两枚快捷预设（最早~今天 / 最早~最晚，2026-10-04 加） */
  const fupPresetFull = await renderRoute('/first-up', (s) => s.setFirstUpRangePreset('full'));
  check('首次UP间隔：「最早 ~ 最晚」= 数据里最晚的首次日期',
    `${fupPresetFull.store.firstUpRange.from}~${fupPresetFull.store.firstUpRange.to}`,
    `${FS.bounds.min}~${FS.bounds.max}`);
  const fupPresetToday = await renderRoute('/first-up', (s) => s.setFirstUpRangePreset('today'));
  check('首次UP间隔：「最早 ~ 今天」= 默认口径',
    `${fupPresetToday.store.firstUpRange.from}~${fupPresetToday.store.firstUpRange.to}`,
    `${FS.bounds.min}~${TODAY}`);

  /* 纵轴起点贴合数据：筛到近 2 年后，能在近两年进店的干员都等了很多年 */
  const sinceFup = await renderRoute('/first-up', (s) => {
    s.setFirstUpMetric('sinceRelease');
    s.setFirstUpRange('2024-09-29', '2026-09-29');
  });
  const sinceTicks = ticksOf(sinceFup.html);
  check('纵轴=距实装 + 近 2 年：起点贴合数据（不再从 0 起）', Math.min(...sinceTicks) > 0, true);
  /* 每条刻度条内部应当是等差（条与条之间起点不同，所以按条分别看） */
  const tickGroups = [...sinceFup.html.matchAll(/class="ybar ybar-[lr]"[^>]*>([\s\S]*?)<\/div>/g)]
    .map((m) => [...m[1].matchAll(/class="tk"[^>]*>(-?\d+)</g)].map((x) => Number(x[1])));
  check('纵轴=距实装 + 近 2 年：四条刻度条各自等差',
    tickGroups.length === 4 && tickGroups.every((g) => g.length >= 3
      && g.every((v, i) => i === 0 || v - g[i - 1] === g[1] - g[0])), true);
  check('纵轴=距实装 + 近 2 年：刻度里不再出现 0 刻度',
    count(sinceFup.html, /class="tk"[^>]*>0</g), 0);
  check('首次UP间隔页：顶栏标题已切换', /首次UP间隔/.test(ph) && !/出率提升记录<\/span>/.test(ph.slice(0, ph.indexOf('<main'))), true);

  /* 左栏导航共七个**顶级**项；其中两个带**二级菜单**（2026-11-15 起）：
     「跨服卡池对比」= 表格版（上）→ 图表版（下）；「首次UP间隔」= 图表版（上）→ 表格版（下）。 */
  const NAV_TOP = ['卡池列表', '跨服卡池对比', '出率提升记录', '首次UP间隔', 'UP 历史一览', '干员UP预测', 'AI卡池预测'];
  const NAV_SUB = ['图表版', '表格版'];
  check('左栏导航：七个顶级项',
    NAV_TOP.every((t) => ph.includes(t)), true);
  check('左栏导航：两组二级菜单（跨服对比 / 首次UP间隔），各两个子项',
    NAV_SUB.every((t) => ph.includes(t))
    && count(ph, /navsubitem/g) === 4 && count(ph, /class="navsub"/g) === 2, true);
  /* 两组二级菜单的**顺序相反**（用户 2026-11-15 指定）—— 钉在源码上，两种顺序都别搞混 */
  /* 两组二级菜单的**顺序相反**（用户 2026-11-15 指定）—— 直接从渲染出的 `.navsub` 块里取，
     不去读源码：SSR 会把模板注释原样输出，按 indexOf 找关键词会被注释里的字带偏。
     块顺序 = 模板顺序：**跨服那组在前**（顶级项里它也排在「首次UP间隔」之前）。 */
  {
    const navsubs = [...ph.matchAll(/<div class="navsub">([\s\S]*?)<\/div>/g)].map((m) => m[1]);
    check('左栏：跨服「表格版→图表版」，首次UP「图表版→表格版」',
      navsubs.length === 2
      && navsubs[0].indexOf('表格版') >= 0
      && navsubs[0].indexOf('表格版') < navsubs[0].indexOf('图表版')
      && navsubs[1].indexOf('图表版') >= 0
      && navsubs[1].indexOf('图表版') < navsubs[1].indexOf('表格版'), true);
  }
  /* 二级菜单的样式契约：缩进 + 左侧引导线（父子层级要看得出来），子项有自己的高亮态 */
  check('左栏二级菜单：缩进 + 左侧引导线 + 子项高亮态',
    /\.navsub\{[^}]*border-left/.test(cssAll) && /\.navsubitem\.active\{/.test(cssAll), true);
  check('首次UP间隔页：右栏标题为日期范围', /首次进店日期范围/.test(ph), true);
  check('首次UP间隔页：右栏两个日期输入',
    ph.includes('id="fup-from"') && ph.includes('id="fup-to"'), true);
  check('首次UP间隔页：两个日期框初始填上默认范围（结束日期 = 今天）',
    dateVal(ph, 'fup-from') === fup.store.fullFirstUpRange.from
    && dateVal(ph, 'fup-to') === fup.store.fullFirstUpRange.to
    && !!dateVal(ph, 'fup-to'), true);
  check('首次UP间隔页：结束日期默认值 = 真实今天',
    fup.store.fullFirstUpRange.to === TODAY && fup.store.firstUpRange.to === TODAY, true);
  /* 「全部」按钮走 useRangeDraft 的 reset（客户端点击，SSR 点不到）→ 读源码把它钉住：
     必须回到调用方给的默认范围，而不是清成空框 */
  {
    const filterDrawerSrc = fs.readFileSync(path.join(ROOT, 'src/components/FilterDrawer.vue'), 'utf8');
    const rangeDraftSrc = fs.readFileSync(path.join(ROOT, 'src/composables/useRangeDraft.js'), 'utf8');
    check('日期范围「全部」回到默认范围（不是清成空框）',
      /\(\) => site\.fullFirstUpRange/.test(filterDrawerSrc)
      && /\(\) => site\.fullUpRange/.test(filterDrawerSrc)
      && /const d = defaultRange \? defaultRange\(\) : null;/.test(rangeDraftSrc), true);
  }
  /* 重置类动作同样要回到默认范围（store 侧可验） */
  const fupReset = await renderRoute('/first-up', (s) => {
    s.setFirstUpRange('2024-01-01', '2025-01-01');
    s.resetFirstUpRange();
  });
  check('首次UP间隔：「全部」后回到默认范围（结束日期 = 今天，日期框不回空）',
    fupReset.store.firstUpRange.from === fupReset.store.fullFirstUpRange.from
    && fupReset.store.firstUpRange.to === fupReset.store.fullFirstUpRange.to
    && fupReset.store.firstUpRange.to === TODAY, true);
  check('首次UP间隔页：右栏命中提示（= firstUp 六星 / 五星行数）',
    new RegExp(`命中 六星 ${FS.six.length} 位 / 五星 ${FS.five.length} 位`).test(ph), true);
  check('首次UP间隔页：不显示卡池筛选表单', !ph.includes('id="f-type"'), true);
  check('统计页右栏不再显示进店筛选', !sh.includes('id="fup-from"'), true);

  /* ---------------- 口径切换（右栏，仅首次UP间隔页） ---------------- */
  /* ⚠️ 2026-11-03 用户精简过这批按钮：`…日期` → `…日`，纵轴「gap」那个不再带模式词、
     改成静态的「距上一个干员」（卡片头里仍是 `metricShort()` 出的完整说法，两边不同）。 */
  check('首次UP间隔页：右栏有横轴口径按钮',
    ph.includes('按首次进店日') && ph.includes('按实装日'), true);
  check('首次UP间隔页：右栏有纵轴口径按钮',
    ph.includes('距上一个干员') && ph.includes('距实装日'), true);
  check('统计页右栏没有口径切换', !sh.includes('距上一个干员'), true);

  const relFup = await renderRoute('/first-up', (s) => {
    s.setFirstUpAxis('release');
    s.setFirstUpMetric('sinceRelease');
  });
  check('口径切换：头信息跟随', /横轴按实装日期/.test(relFup.html) && /纵轴距实装日/.test(relFup.html), true);
  check('口径切换：卡片头切到「纵轴距实装日」', /纵轴距实装日/.test(relFup.html), true);
  check('口径切换：按钮高亮跟随状态', count(relFup.html, /class="on"/g) >= 2, true);

  /* ---------------- 统计模式切换（首次进店 / 首次轮换，2026-10-02 加） ----------------
     两种模式共用同一套横轴 / 纵轴口径，只是「首次日期」换了来源；
     口径见 akGachaDocs/site/工作指令.md 5.7 与 src/lib/firstUp.js 文件头。 */
  check('首次UP间隔页：右栏有统计模式切换（首次进店 / 首次轮换）',
    ph.includes('统计模式') && ph.includes('>首次进店</button>') && ph.includes('>首次轮换</button>'), true);
  check('首次UP间隔页：默认统计模式 = 首次进店', fup.store.firstUpMode, 'shop');
  check('首次UP间隔页：mode / axis / metric 都回传给数据层',
    `${fup.store.firstUp.mode}/${fup.store.firstUp.axis}/${fup.store.firstUp.metric}`, 'shop/first/gap');

  const rotFup = await renderRoute('/first-up', (s) => s.setFirstUpMode('rotation'));
  check('统计模式=首次轮换：卡片头横轴 / 纵轴换词',
    /横轴按首次轮换日期/.test(rotFup.html) && /纵轴距上个首次轮换/.test(rotFup.html), true);
  check('统计模式=首次轮换：分节标题跟随模式',
    rotFup.html.includes('六星干员 · 首次轮换间隔')
    && rotFup.html.includes('五星干员 · 首次轮换间隔'), true);
  check('统计模式=首次轮换：右栏标题跟随模式', /首次轮换日期范围/.test(rotFup.html), true);
  check('统计模式=首次轮换：命中数 = 轮换口径的六星 / 五星行数',
    rotFup.html.includes(`六星 ${rotFup.store.firstUp.six.length} 位`)
    && rotFup.html.includes(`五星 ${rotFup.store.firstUp.five.length} 位`), true);
  /* 轮换口径比进店宽（进店 ⊆ 轮换，见 verify-data 的不变量断言） */
  check('统计模式=首次轮换：覆盖的干员不少于进店口径',
    rotFup.store.firstUp.rows.length >= fup.store.firstUp.rows.length, true);
  check('统计模式=首次轮换：日期输入上下限跟着模式变',
    rotFup.html.includes(`min="${rotFup.store.firstUp.bounds.min}"`)
    && rotFup.html.includes(`max="${Math.max(TODAY, rotFup.store.firstUp.bounds.max || TODAY)}"`), true);
  /* 浮窗多一行「所在卡池」（该次「首次」发生在哪个卡池；用户 2026-10-03 加）。
     ⚠️ tooltip 的 formatter 由 echarts **在客户端**调用，SSR 出的 HTML 里不含它，
     所以只能查组件源码把这句话钉住（改坏了会红）。数据字段的「同源」由 verify-data 守。
     ⚠️ 两种统计模式**共用同一个 formatter** → 进店模式也会显示这一行
     （都是「那次首次所在的卡池」，两种模式下都成立）。 */
  const fupSrc = fs.readFileSync(path.join(ROOT, 'src/views/FirstUpView.vue'), 'utf8');
  check('首次UP间隔页：浮窗里多一行「所在卡池」（取该次首次所在的那个卡池）',
    /所在卡池：\$\{r\.firstBanner/.test(fupSrc), true);
  check('首次UP间隔页：浮窗的「所在卡池」放在「首次日期」之后（同一场卡池的两条信息相邻）',
    /`\$\{firstLabel\.value\}：\$\{r\.firstDate\}`,[\s\S]{0,200}?`所在卡池：/.test(fupSrc), true);

  /* ---------------- 图表浮窗：挂到全屏固定图层 + 手机竖屏放进「可用带」+ 互斥 ----------------
     （用户 2026-10-03 提：手机竖屏下浮窗经常被遮挡；随后要求「上方不压横轴」「统一放图表标题
      高度」「点一处另一处要消失」）
     浮窗是 echarts 在客户端建的 DOM，SSR 出的 HTML 里什么都没有 → 只能查源码把关键
     契约钉住。这里刻意**不写死像素**（TIP_GAP / z-index 都可能调），只断言「结构」：
     挂载点、坐标口径、可用带（band）的 flip/bottom 判据、互斥、以及两个图表页各自的带子。 */
  const ttSrc = fs.readFileSync(path.join(ROOT, 'src/lib/chartTooltip.js'), 'utf8');
  const chartCmp = fs.readFileSync(path.join(ROOT, 'src/components/EChart.vue'), 'utf8');
  const tlSrc = fs.readFileSync(path.join(ROOT, 'src/lib/upTimeline.js'), 'utf8');

  check('浮窗：挂载点是 position:fixed 的全屏图层（图层坐标系 = 视口坐标系）',
    /position:fixed;inset:0/.test(ttSrc), true);
  check('浮窗：图层 z-index 压过固定顶栏（顶栏 70）与抽屉（75）',
    Number((ttSrc.match(/LAYER_Z\s*=\s*(\d+)/) || [])[1]) > 75, true);
  check('浮窗：补丁关掉 confine（它夹的是「图表范围」，而图表比屏幕宽 → 等于放任浮窗出屏）',
    /confine:\s*false/.test(ttSrc), true);
  check('浮窗：只有贴边模式才接管 position，否则交回 echarts 默认的「贴光标」',
    /if \(isPin\(\)\) return pinAt\(/.test(ttSrc)
    && /return typeof base === 'function' \? base\(point, params, el, rect, size\) : base/.test(ttSrc), true);
  /* 贴边「可用带」（band）：视图给一条「不能压」的竖直区间，浮窗落进去 */
  check('浮窗贴边：`flip` 模式点在屏幕下半 → 贴带子上沿；在上半 → 贴带子下沿',
    /screenY > vh \/ 2 \? lo : maxY/.test(ttSrc), true);
  check('浮窗贴边：`bottom` 模式恒定贴带子下沿（首次UP间隔用：统一落在图表标题那一带）',
    /band\.mode === 'bottom'\) y = maxY/.test(ttSrc), true);
  check('浮窗贴边：带子上下沿缺项时用「顶栏下方 / 屏幕下方」兜底',
    /Number\.isFinite\(band\.top\) \? band\.top : topbarHeight\(\) \+ TIP_GAP/.test(ttSrc)
    && /Number\.isFinite\(band\.bottom\) \? band\.bottom : vh - TIP_GAP/.test(ttSrc), true);
  check('浮窗贴边：把 y 夹回带子内（带子比浮窗矮时以上沿为准，别顶出屏幕）',
    /y = clamp\(y, minY, maxY\)/.test(ttSrc), true);
  check('浮窗贴边：横向以点位居中并夹在屏幕内（图表比屏幕宽，不夹就会被推出屏幕）',
    /clamp\(hostRect\.left \+ px - tw \/ 2, TIP_GAP, Math\.max\(TIP_GAP, vw - tw - TIP_GAP\)\)/.test(ttSrc), true);
  check('浮窗贴边：返回的是**图表内**坐标（要减掉图表容器的 rect，echarts 再换算到图层）',
    /return \[x - hostRect\.left, y - hostRect\.top\]/.test(ttSrc), true);
  check('浮窗：窄屏把浮窗收一档（否则塞不进「图表标题那一带」，见 NARROW_CSS）',
    /const NARROW_CSS/.test(ttSrc) && /\(pinned \? NARROW_CSS : ''\)/.test(ttSrc), true);
  check('浮窗：图层挂 body（免得将来有祖先带 transform，又把 fixed 抓回去被 overflow 裁）',
    /document\.body\.appendChild\(layer\)/.test(ttSrc), true);
  check('浮窗：EChart.vue 首次、每次 setOption、断点变化都重打补丁（共 3 处）',
    count(chartCmp, /setOption\(patchOption\(/g), 3);
  check('浮窗：贴边与否读的是响应式断点、可用带透传视图（传函数，转屏后立刻跟着变）',
    /isPin: \(\) => isNarrow\.value/.test(chartCmp)
    && /band: props\.tipBand/.test(chartCmp), true);
  check('浮窗：EChart.vue 卸载时把图层摘掉',
    /disposeTooltipLayer\(el\.value\)/.test(chartCmp), true);
  check('浮窗：滚动时把浮窗收起来（固定图层不会跟着滚，不收就与已滚走的那根条脱节）',
    /dispatchAction\(\{ type: 'hideTip' \}\)/.test(chartCmp)
    && count(chartCmp, /addEventListener\('scroll', onAnyScroll, true\)/g) === 1
    && count(chartCmp, /removeEventListener\('scroll', onAnyScroll, true\)/g) === 1, true);
  check('浮窗互斥：某图的浮窗一显示就把别的图收起来（手机上点完六星再点五星不留两个）',
    /chart\.on\('showTip'/.test(ttSrc)
    && /c\.dispatchAction\(\{ type: 'hideTip' \}\)/.test(ttSrc), true);
  check('浮窗：EChart.vue 注册 / 注销图表（互斥名单跟着组件生命周期走）',
    /\bregisterChart\(chart\)/.test(chartCmp) && /\bunregisterChart\(chart\)/.test(chartCmp), true);
  check('浮窗：两个图表页的 tooltip 都不再自带 confine（统一交给补丁）',
    !/confine:\s*true/.test(fupSrc) && !/confine:\s*true/.test(tlSrc), true);

  /* 两个图表页各自的「可用带」契约 */
  const upViewSrc = fs.readFileSync(path.join(ROOT, 'src/views/UpHistoryView.vue'), 'utf8');
  check('UP历史页：浮窗带子上沿 = sticky 横轴刻度条（.tl-head）下沿（上方不压横轴）',
    /querySelector\('\.tl-head'\)/.test(upViewSrc)
    && /top: headBottom \+ TIP_GAP/.test(upViewSrc), true);
  check('UP历史页：浮窗带子下沿 = 滚动区下沿（下方不出滚动区）',
    /bottom: r\.bottom - TIP_GAP/.test(upViewSrc), true);
  check('UP历史页：浮窗带子传给图表',
    /<EChart[^>]*:tip-band="tipBand"/.test(upViewSrc), true);
  check('首次UP间隔页：浮窗带子下沿 = 绘图区顶（图表标题那一带），模式 bottom',
    /host\.getBoundingClientRect\(\)\.top \+ GRID\.top/.test(fupSrc)
    && /mode: 'bottom'/.test(fupSrc), true);
  check('首次UP间隔页：两张图（六星 / 五星）都带上浮窗带子',
    count(fupSrc, /:tip-band="tipBand"/g), 2);

  /* 头像预加载的**触发点**（2026-10-29 修的 bug）：图片模式下改筛选 / 切服务器都会换一批干员，
     必须重新预加载，否则新出现的干员头像永远停在首字占位（canvas 是同步渲染的，
     不会自己补请求）。SSR 没有 Image，只能把「接线」钉在源码上。 */
  check('UP历史页：行集合变化（改筛选）也会重新预加载头像',
    /watch\(\(\) => rows\.value\.map\(\(r\) => r\.name\)\.join\('\|'\)[\s\S]{0,60}preloadVisible\(\)/.test(upViewSrc), true);
  check('首次UP间隔页：切服务器也会重新预加载头像',
    /watch\(\(\) => site\.server[\s\S]{0,60}preloadVisible\(\)/.test(fupSrc), true);
  check('两个图表页：切到图片模式都会预加载（原来就有，别在重构时丢掉）',
    count(upViewSrc, /watch\(isImage, \(on\) => \{ if \(on\) preloadVisible\(\); \}\)/) === 1
    && count(fupSrc, /watch\(isImage, \(on\) => \{ if \(on\) preloadVisible\(\); \}\)/) === 1, true);

  /* 日期框的粘贴增强（2026-10-30）：在 document 上挂一次捕获阶段的 paste 监听，
     所有 `<input type="date">` 都吃「2026-10-29」以及整段复制出来的卡池信息。
     ⚠️ 用户说的是「电脑网页端的所有日期框」→ 装在 main.js 里，别再逐个框去挂。 */
  {
    const mainSrc = fs.readFileSync(path.join(ROOT, 'src/main.js'), 'utf8');
    const dpSrc = fs.readFileSync(path.join(ROOT, 'src/lib/datePaste.js'), 'utf8');
    check('日期框粘贴：main.js 统一装上 installDatePaste()（所有日期框一次生效）',
      /from '\.\/lib\/datePaste\.js'/.test(mainSrc) && /installDatePaste\(\);/.test(mainSrc), true);
    check('日期框粘贴：监听挂了捕获阶段、只认 input[type=date]、认不出就放行',
      /addEventListener\('paste', onPaste, true\)/.test(dpSrc)
      && /el\.type !== 'date'/.test(dpSrc)
      && /if \(!date\) return;/.test(dpSrc), true);
    check('日期框粘贴：「结束日期」那种框（id 以 -to 结尾）取文本里**最后一个**日期',
      /return \/-to\$\/i\.test\(el\.id \|\| ''\) \? 'last' : 'first';/.test(dpSrc), true);
  }

  /* 切换模式**不动**已设的时间范围（用户指定）；范围按新的「首次日期」重新筛 */
  const rotKeep = await renderRoute('/first-up', (s) => {
    s.setFirstUpRange('2024-01-01', '2026-01-01');
    s.setFirstUpMode('rotation');
  });
  check('统计模式切换：已设的时间范围原样保留',
    `${rotKeep.store.firstUpRange.from}~${rotKeep.store.firstUpRange.to}`, '2024-01-01~2026-01-01');
  check('统计模式切换：区间按新的「首次轮换日」重新筛',
    rotKeep.store.firstUp.rows.every((r) => r.firstDate >= '2024-01-01' && r.firstDate <= '2026-01-01'), true);
  check('统计模式切换：右栏命中文案用「轮换」的词', /有轮换记录/.test(rotKeep.html), true);

  /* 老路径（页面还叫「首次进店间隔」时的 `/shop-interval`）保留一条前端跳转 ——
     线上被分享 / 收藏过的旧链接不该直接落到首页（catch-all 的 redirect 会让人以为"打开就回首页"）。 */
  const legacyFup = await renderRoute('/shop-interval');
  check('老路径 /shop-interval 会跳到首次UP间隔页（而不是落到首页）',
    /首次UP间隔/.test(legacyFup.html)
    && /六星干员 · 首次进店间隔/.test(legacyFup.html), true);

  /* ---------------- 首次UP间隔 · **表格版**（/first-up/table，左栏二级菜单） ----------------
     与图表版**同一份数据**（`site.firstUp`）、同一套右栏筛选，只是换成表格呈现。
     断言只守「结构契约」（分节 / 列头 / 行数 / 首位空间隔 / 无 canvas），
     不写死会随数据更新的数字 —— 行数一律从 store 派生。 */
  const ft = await renderRoute('/first-up/table');
  const ftHtml = ft.html;
  const ftStore = ft.store.firstUp;
  const ftRows = ftStore.six.length + ftStore.five.length;

  check('表格版：顶栏标题区分出版本（· 表格版）', /首次UP间隔 · 表格版/.test(ftHtml), true);
  check('图表版：顶栏标题也带版本名（· 图表版）', /首次UP间隔 · 图表版/.test(ph), true);
  /* ⚠️ 「表格版」「图表版」在左栏各出现**两次**（跨服那组在前、首次UP那组在后），
     这里要看的是**首次UP那组** → nth = 1 */
  check('表格版：左栏「表格版」子项高亮',
    clsHas(btnClass(ftHtml, '表格版', 1), 'navsubitem', 'active'), true);
  check('图表版：左栏「图表版」子项高亮',
    clsHas(btnClass(ph, '图表版', 1), 'navsubitem', 'active'), true);
  check('表格版：父项「首次UP间隔」在子页面仍高亮',
    clsHas(btnClass(ftHtml, '首次UP间隔'), 'navitem', 'active'), true);

  check('表格版：两个分节（与图表版一一对应）', count(ftHtml, /class="grp-sep"/g), 2);
  /* 「复制」按钮（2026-10-11）：两个分节各一个，挂在**分节标题行**（`.grp-sep`）里 */
  check('表格版：两个分节各三个复制动作（6 个）',
    count(ftHtml, /class="copy-btn"/g) === 6
    && ['text', 'mode', 'image'].every((k) => count(ftHtml, new RegExp(`data-act="${k}"`, 'g')) === 2), true);
  check('表格版：复制按钮组挂在**分节标题行**里（不是表格上方的工具条）',
    count(ftHtml, /class="grp-sep"[\s\S]{0,180}?class="copy-actions"/g) === 2
    && count(ftHtml, /class="tbl-tools"/g) === 0, true);
  check('表格版：分节标题与图表版同款',
    /六星干员 · 首次进店间隔/.test(ftHtml) && /五星干员 · 首次进店间隔/.test(ftHtml), true);
  /* ⚠️ 六星 / 五星放进 .pair 后，分节标题成了 `.pair-col` 的第一个子元素，
     会被 `.grp-sep:first-child{border-top:none}`（为单列布局写的）抹掉上边线 ——
     必须用更高特异性补回来，否则两列标题会「贴」在卡片头上。 */
  check('表格版：六星 / 五星放进 .pair（宽够并排、不够自动竖排）+ 标题上边线补回',
    count(ftHtml, /class="pair"/g) === 1
    && count(ftHtml, /class="pair-col"/g) === 2
    && /\.pair\s*>\s*\.pair-col\s*>\s*\.grp-sep\{[^}]*border-top:2px solid/.test(cssAll), true);
  /* 两列顺序必须还是先六星后五星（.pair 只是并排，不改顺序） */
  check('表格版：并排顺序仍是六星在左、五星在右',
    ftHtml.indexOf('六星干员 · 首次进店间隔') < ftHtml.indexOf('五星干员 · 首次进店间隔'), true);
  check('表格版：两张表（六星 / 五星各一张）且不初始化 echarts（无 canvas）',
    count(ftHtml, /class="grid floating fup-tbl"/g) === 2 && count(ftHtml, /<canvas/g) === 0, true);
  check('表格版：七列（干员 / 实装日 / 首次X日 / 所在卡池 / 距上行 / 距实装 / 累计数）',
    count((/<thead>[\s\S]*?<\/thead>/.exec(ftHtml) || [''])[0], /<th\b/g), 7);
  /* 列头文案：**只有「首次X日」**跟统计模式换词；「距上行」「累计数」是用户
     2026-10-03 特意改短的固定文案，别按右栏那套长文案去改它们 */
  check('表格版：列头文案（除「首次X日」外都是固定短文案）',
    ['实装日', '首次进店日', '所在卡池', '距上行', '距实装', '累计数']
      .every((t) => ftHtml.includes(t)), true);
  check('表格版：行数 = 六星 + 五星位数（数据层派生，不写死）',
    count(ftHtml, /<td class="opcell">/g), ftRows);
  check('表格版：每个分节的第一行「距上行」是 —（组内首位没有前序）',
    count(ftHtml, /class="dash"/g) >= 2, true);
  check('表格版：卡片头写明行序口径与高亮列（措辞与图表版同一套）',
    /行序按首次进店日期/.test(ftHtml) && /高亮列距上个首次进店/.test(ftHtml), true);
  check('表格版：当前纵轴口径那一列加底色（默认纵轴 = gap，即「距上行」列）',
    count(ftHtml, /metric-on/g) > 3, true);
  check('表格版：右栏复用图表版那一套筛选（统计模式 / 横轴 / 纵轴 / 日期范围）',
    ftHtml.includes('id="fup-from"') && ftHtml.includes('id="fup-to"')
    && ftHtml.includes('按实装日') && ftHtml.includes('距实装日'), true);
  /* 表格样式契约：自己一套 .fup-tbl（内容自适应 + inset 竖线 + sticky 表头），别去蹭 .stat-tbl
     —— 那套是**两行表头**、定宽与 sticky 选择器都限定 `tr:first-child`，混用会互相误伤。
     （2026-10-16 起两边**都有**冻结前两列，但仍是各自一套规则。） */
  check('表格版：表格样式走 .fup-tbl（自适应列宽 + inset 竖线 + sticky 表头）',
    /table\.grid\.fup-tbl\{[^}]*table-layout:auto/.test(cssAll)
    && /table\.grid\.fup-tbl thead th\{[^}]*box-shadow/.test(cssAll), true);
  /* ⚠️ 高亮列的选择器必须写到 tbody 一级 —— 写浅了会被偶数行底色压过（隔一行断一次） */
  check('表格版：高亮列选择器写到 tbody 一级（否则偶数行底色会把它压过）',
    /table\.grid\.fup-tbl tbody td\.metric-on\{/.test(cssAll), true);

  /* 行序跟随右栏「横轴」口径 —— 与图表版同一个开关，换成表格后改的是**行顺序** */
  const ftRel = await renderRoute('/first-up/table', (s) => s.setFirstUpAxis('release'));
  check('表格版：卡片头行序跟随「横轴」口径',
    /行序按实装日期/.test(ftRel.html), true);
  /* ⚠️ 干员名那个 `<b>` 现在带 `style="font-size:…"`（自适应字号，见 lib/opNameFit.js）
     → 正则要**容忍属性**，别写死 `<b>名字</b>`（2026-10-16 因此红过一次）。 */
  check('表格版：行序确实重排了（首行干员 = 数据层按实装排序后的第一个）',
    new RegExp(`<td class="opcell">\\s*<b(?:\\s[^>]*)?>${ftRel.store.firstUp.six[0].name}</b>`)
      .test(ftRel.html), true);

  /* 统计模式切换：「首次X日」与分节标题跟着换词；「距上行 / 累计数」不跟
     （卡片头那一行仍走 lib 的 metricShort，出现「距上个首次轮换」是正常的，别一起断言） */
  const ftRot = await renderRoute('/first-up/table', (s) => s.setFirstUpMode('rotation'));
  check('表格版：切成「首次轮换」后「首次X日」与分节标题换词、固定列头不变',
    /首次轮换日/.test(ftRot.html)
    && /六星干员 · 首次轮换间隔/.test(ftRot.html)
    && /距上行/.test(ftRot.html) && /累计数/.test(ftRot.html)
    && !/累计轮换次数/.test(ftRot.html), true);

  /* 图片模式：干员列换成**长方形蒙版头像** —— 与「出率提升记录」同款，共用 `.avt-img` 那套
     几何（用户 2026-10-03 指定；此前是 26px 的圆形头像）。
     ⚠️ 2026-10-09 起 `<img>` 由 `<AvatarImg>` 渲染，class 变成 `avt-rect avt-real`
     （真实素材那层带 `avt-real`）—— 所以按**类名 token** 匹配，别再写 `class="avt-rect"` 整串。 */
  const ftImg = await renderRoute('/first-up/table', (s) => s.setAvatarMode('image'));
  check('表格版：图片模式下行内出现头像图片',
    count(ftImg.html, /class="avt-rect[ "]/g), ftRows);
  check('表格版：图片模式下不再渲染干员名（<b> 标签）',
    count(ftImg.html, /<td class="opcell">\s*<b>/g), 0);
  /* ⚠️ 干员格必须是**定位元素**（图片模式的 img 绝对定位以它为参照），否则头像会脱位、
     干员列会塌到只剩表头宽度。2026-10-16 起这条由「冻结前两列」的 `position:sticky` 满足
     （sticky 同样是定位元素），原先那行 `td.opcell{position:relative}` 已随之删掉。 */
  check('表格版图片模式：干员格是定位包含块（img 绝对定位的参照）',
    /fup-tbl tbody td:nth-child\(-n\+2\)\{position:sticky/.test(cssAll), true);
  /* 干员列**定宽 84px**（内边距 12px + 内容区 72px ≈ 5.5 个汉字）。
     ⚠️ **2026-10-16 由 103px 收到 84px** —— 103px 是按「7 个汉字」定的（为最长名留位），
     而超字数的名字现在改由**自适应字号**处理（`lib/opNameFit.js`：13 → 11 → 10px），
     不再靠列宽去兜。宽度真源 = `OP_NAME_COL_W`，main.css 与 `<colgroup>` 都要跟它一致。
     width / min / max **三处必须一致**（真源 = main.css 的 .opcell）。 */
  const opColCss = (cssAll.match(/fup-tbl \.opcell\{[\s\S]*?\}/) || [''])[0].replace(/\s+/g, '');
  const opColW = Number((opColCss.match(/[;{]width:(\d+(?:\.\d+)?)px/) || [])[1]);
  check('表格版：干员列定宽 84px（内边距 + 内容区），width/min/max 三处一致',
    opColW === OP_NAME_COL_W
    && opColCss.includes(`width:${opColW}px`)
    && opColCss.includes(`min-width:${opColW}px`)
    && opColCss.includes(`max-width:${opColW}px`), true);
  /* 干员列的定宽按**类名**选择：认列名比认列位置稳，也不会被 DOM 顺序变动带偏 */
  const fupTableSrc = fs.readFileSync(path.join(ROOT, 'src/views/FirstUpTableView.vue'), 'utf8');
  check('表格版：干员列的 th / td 都挂 opcell（按类名定位，不靠 :first-child）',
    /<th class="opcell">干员<\/th>/.test(fupTableSrc)
    && /<td class="opcell">/.test(fupTableSrc), true);
  /* 表头**一律居中**（用户 2026-10-03）：列头不跟着数据格的对齐走，
     所以规则必须写到 `thead th` 才压得过全局的 `th.num{text-align:right}`；
     「所在卡池」的表头也不再挂 tl（它的数据格仍是左对齐）。 */
  check('表格版：表头一律居中（数字列只让数据格右对齐）',
    /fup-tbl thead th\{text-align:center\}/.test(cssAll)
    && !/<th class="tl">/.test(fupTableSrc), true);

  /* ---------------- 干员展示模式（简洁 / 图片） ---------------- */
  check('左栏底部有干员展示切换', ph.includes('简洁模式') && ph.includes('图片模式'), true);
  check('「干员展示」排在「服务器」上面',
    ph.indexOf('干员展示') > 0 && ph.indexOf('干员展示') < ph.indexOf('>服务器<'), true);
  check('默认简洁模式：卡池列表仍是名字标签',
    count(bh, /class="tag r/g) > 0 && !/class="av[ "]/.test(bh), true);

  const imgBanners = await renderRoute('/', (s) => s.setAvatarMode('image'));
  /* ⚠️ 头像 `<img>`（`<AvatarImg>` 渲染）的 class 现在是 `av avt-real` —— 按类名 token 匹配 */
  check('图片模式：卡池列表换成头像', count(imgBanners.html, /class="av[ "]/g) > 400, true);
  check('图片模式：头像带「限」「店」角标（两个标记走同一条路径，字也跟着换）',
    count(imgBanners.html, /class="corners"/g) > 0
    && count(imgBanners.html, /mk-shop[^>]*>店</g) >= 1, true);
  check('图片模式：不再渲染名字标签', count(imgBanners.html, /class="tag r/g), 0);
  /* 头像是真的素材了（不是内联占位图 —— 占位图只在素材缺失时兜底）。
     ⚠️ 来源随环境变：**dev 走本地**（`/avatars/...`，方便直接看本地新素材），
     构建产物才固定指向 jsDelivr 上某个 sha。所以这里只断言「是 avatars/ 下的真素材」，
     主机名由针对 resource.js 源码的断言守住。 */
  check('图片模式：头像用真实素材（不是内联占位图）',
    /src="(?:https:\/\/cdn\.jsdelivr\.net\/gh\/Yjun233\/akGachaResource@[0-9a-f]{40}\/|\/)avatars\/char_[A-Za-z0-9_]+\.png"/.test(imgBanners.html)
    && !/src="data:image\/svg\+xml/.test(imgBanners.html), true);

  const imgStats = await renderRoute('/operators', (s) => s.setAvatarMode('image'));
  /* 统计页用**长方形蒙版**（.avt-rect，宽是高 2 倍），与卡池列表的方形头像 .av 区分开。
     ⚠️ 类名 token 匹配（真图那层 class = `avt-rect avt-real`）。 */
  check('图片模式：统计表每人一个长方形蒙版头像', count(imgStats.html, /class="avt-rect[ "]/g), 210);
  check('图片模式：统计表不再渲染干员名', !/<b>推进之王<\/b>/.test(imgStats.html), true);
  check('图片模式：统计表仍保留次数数字', /class="num"/.test(imgStats.html), true);
  /* ⚠️ 行高一致性靠 `img-mode` 那句钩子 + `.avt-rect` 的绝对定位：
     没有它，干员格失去行流内容 → 行高从 37.8px 掉到 29.8px（实测），与简洁模式对不上。 */
  check('图片模式：统计表带 img-mode 钩子（补回干员格的行框高度）',
    /<table class="img-mode grid floating stat-tbl">/.test(imgStats.html), true);

  /* ---------------- 图片模式：加载中 / 加载失败 → 干员名首字占位（2026-10-09） ----------------
     用户要求：「加载中或加载失败的图片能否用干员名字首字占位」。
     做法 = `<AvatarImg>` 在外层 `.avt-img` 里叠两层：真图 `.avt-real`（上）+ 首字占位
     `.avt-fallback`（下）。占位图就是 `placeholderAvatar()` 的**内联 SVG**（浅蓝底 + 深蓝首字）。
     ⚠️ SSR 里没有 `Image`（`CAN_LOAD=false`），`avatarReady` 一律恒 true
       → 渲染出来的是**真素材**（上面那条 `src="…/avatars/char_*.png"` 断言守着），
         占位层只作为**背景层**存在（加载中露出来、加载完被真图盖住、失败时真图撤掉）。
         所以这里断言的是「两层结构 + 占位层是 data URI SVG」，**不是**「渲染成了占位图」。 */
  check('图片模式：头像由 <AvatarImg> 渲染（外层 .avt-img 叠真图 + 占位两层）',
    /<span class="avt-img">/.test(imgStats.html)
    && /class="avt-rect avt-real"/.test(imgStats.html), true);
  check('图片模式：每张头像都垫了一层首字占位（`.avt-fallback`，与真图同数）',
    count(imgStats.html, /class="avt-fallback"/g), 210);
  check('图片模式：占位层是内联 SVG 首字占位图（data:image/svg+xml，不发网络请求）',
    /class="avt-fallback"[^>]*background-image:url\(&quot;data:image\/svg\+xml,/.test(imgStats.html), true);
  /* 卡池列表（.av 方头像）同样要有占位层 —— 三处 DOM 共用同一个组件 */
  check('图片模式：卡池列表的头像也有首字占位层',
    count(imgBanners.html, /class="avt-fallback"/g) > 400, true);
  /* ⚠️ 占位层是 `absolute + inset:0`，**外层必须有尺寸**才画得出来。
     卡池列表那处外层 `.avt-img` 原本没有尺寸（靠里面的 `<img class="av">` 撑），
     头像 404 时 AvatarImg 把 img 撤掉 → 容器宽度塌成 0 → 首字图看不见（2026-10-29 用户报）。
     SSR 测不出布局，只能把这条 CSS 钉住。`.avt-rect` 那两处本来就有 68×34。 */
  check('图片模式：卡池列表的头像外层有显式尺寸（否则 404 撤图后占位层塌成 0 宽）',
    /\.avt \.avt-img\{width:26px;height:26px\}/.test(cssAll), true);

  const avLibSrc = fs.readFileSync(path.join(ROOT, 'src/lib/avatars.js'), 'utf8');
  /* 逐文件 sha（2026-10-29）：资源仓库产出 `data/avatar_shas.json`，loadData 读进来交给
     resource.js，拼 URL 时优先用「这张图自己的 sha」→ 换 sha 不会把 232 个 URL 全洗一遍。 */
  {
    const resSrc = fs.readFileSync(path.join(ROOT, 'src/lib/resource.js'), 'utf8');
    const ldSrc = fs.readFileSync(path.join(ROOT, 'src/lib/loadData.js'), 'utf8');
    check('头像 URL：逐文件 sha（loadData 读 avatar_shas.json → resource 拼 URL 时优先用它）',
      /getJSONOptional\('avatar_shas\.json'\)/.test(ldSrc)
      && /setAvatarShas\(/.test(ldSrc)
      && /avatarShas\[charId\]/.test(resSrc), true);
  }
  check('头像模块：预加载 + 就绪判断 + 加载完成订阅都在（canvas 两处要用）',
    /export function preloadAvatar/.test(avLibSrc)
    && /export function avatarReady/.test(avLibSrc)
    && /export function onAvatarLoad/.test(avLibSrc), true);
  /* ⚠️ SSR / 无 Image 环境必须「当真图已就绪」，否则整图退化成首字、`<image>` 断言全红 */
  check('头像模块：无 Image 环境（SSR）一律当真图已就绪（否则 SSR 会画成首字）',
    /const CAN_LOAD = typeof Image !== 'undefined'/.test(avLibSrc)
    && /if \(!CAN_LOAD\) return true/.test(avLibSrc), true);
  /* canvas 两处（UP 历史 / 首次UP折线）在头像没就绪时画首字，就绪后靠 avatarTick 重绘 */
  const upLibSrc2 = fs.readFileSync(path.join(ROOT, 'src/lib/upTimeline.js'), 'utf8');
  const fupSrc2 = fs.readFileSync(path.join(ROOT, 'src/views/FirstUpView.vue'), 'utf8');
  const upViewSrc2 = fs.readFileSync(path.join(ROOT, 'src/views/UpHistoryView.vue'), 'utf8');
  check('UP 历史：头像未就绪时画首字占位（isImage && avatarReady 分支）',
    /isImage && avatarReady\(op\)/.test(upLibSrc2) && /else if \(isImage\)/.test(upLibSrc2), true);
  check('首次UP折线：头像未就绪时画圆底首字占位（!readyOf 分支）',
    /if \(!readyOf\(row\.name\)\)/.test(fupSrc2), true);
  check('canvas 两处：头像加载完成会触发重绘（订阅 onAvatarLoad → avatarTick）',
    /onAvatarLoad\(\(\) => \{ avatarTick\.value \+= 1; \}\)/.test(upViewSrc2)
    && /onAvatarLoad\(\(\) => \{ avatarTick\.value \+= 1; \}\)/.test(fupSrc2), true);

  const imgFup = await renderRoute('/first-up', (s) => s.setAvatarMode('image'));
  /* 页内说明块已移除；图片模式的关键行为（点用头像）在数据层与 upTimeline 断言里守 */
  check('图片模式：折线页仍正常渲染两个分节', count(imgFup.html, /class="grp-sep"/g), 2);
  check('图片模式：折线页仍渲染两侧刻度条', count(imgFup.html, /class="ybar ybar-l"/g), 2);

  /* ---------------- UP 历史一览 ---------------- */
  const up = await renderRoute('/up-history');
  const uh = up.html;
  /* 少数「行为」没法从 SSR 产物看出来（如滚动贴右），只能读源码断言 */
  const upSrc = fs.readFileSync(path.join(ROOT, 'src/views/UpHistoryView.vue'), 'utf8');

  check('UP 历史页：页面内不再重复标题，只有单个分节',
    !/<h2>/.test(uh) && count(uh, /class="grp-sep"/g) === 1, true);
  /* 注意：模板里是 `{{ upRarity }}星干员 · UP 历史`，SSR 会在插值处插注释锚点，
     所以不能直接匹配拼接后的整句 —— 用分节 id 判断更稳 */
  /* SSR 会在插值处插注释锚点（`六<!---->星干员`），文本断言前先剥掉 */
  const plain = (h) => h.replace(/<!--[\s\S]*?-->/g, '');
  const uhPlain = plain(uh);

  check('UP 历史页：默认显示六星（分节 id = uh6）',
    uh.includes('id="uh6"') && !uh.includes('id="uh5"'), true);
  /* 曾经这里匹配的是右栏的「命中 六星 118 位」—— 于是卡片头把「六星」写成数字 6
     也照样通过。改成针对卡片头，并额外禁止数字写法。
     ⚠️ 位数会随数据更新变（新增六星就变）→ 从 store 的 upHistory 派生，别写死。 */
  check('UP 历史页：卡片头统计（六星 N 位 · …）',
    new RegExp(`六星 ${up.store.upHistory.six.length} 位 ·`).test(uhPlain), true);
  check('UP 历史页：星级一律写汉字（不出现 6星 / 5星）', /[五六]?[0-9]星/.test(uhPlain), false);
  check('UP 历史页：分节标题「六星干员」', /六星干员/.test(uhPlain), true);
  /* 顶部固定刻度条 + 左侧固定名字列 + 主体画布 = 两个图表容器 */
  check('UP 历史页：两个图表容器（顶部刻度条 + 主体）', count(uh, /class="echart"/g), 2);
  check('UP 历史页：SSR 下不初始化 echarts（无 canvas）', count(uh, /<canvas/g), 0);
  check('UP 历史页：口径说明含大类三色', /标准寻访/.test(uh) && /中坚寻访/.test(uh) && /限定寻访/.test(uh), true);

  /* --- 布局三项：顶部固定轴 / 左侧固定名字列 / 最小宽度 --- */
  check('UP 历史页：顶部刻度条 sticky',
    /class="tl-head"/.test(uh) && /\.tl-head\{[\s\S]*?position:sticky[\s\S]*?top:0/.test(cssAll), true);
  check('UP 历史页：干员名列 sticky left（横向滚动时不跑）',
    /class="tl-names"/.test(uh) && /\.tl-names\{[\s\S]*?position:sticky[\s\S]*?left:0/.test(cssAll), true);
  check('UP 历史页：滚动容器有最大高度（否则 sticky 无从生效）',
    /\.tl-scroll\{[\s\S]*?max-height/.test(cssAll), true);
  check('UP 历史页：时间轴有最小宽度（内层 min-width 内联样式）',
    /class="tl-inner" style="min-width:\s*\d{3,}px/.test(uh), true);

  /* --- 时间重合标记（2026-10-04 起）：皮肤上架窗口 ∩ 卡池窗口；密录 / 模组推出日 ∈ 卡池窗口
         → 头像**左下角**赭三角（**实心 = 有皮肤**、**空心 = 只有密录·模组**）。
     图表内容是 canvas 自绘，SSR 产物里看不到 → 只能读源码钉住契约（参考手册 ⑫ 的老办法）。 */
  const uhLibSrc = fs.readFileSync(path.join(ROOT, 'src/lib/upHistory.js'), 'utf8');
  const loadSrc = fs.readFileSync(path.join(ROOT, 'src/lib/loadData.js'), 'utf8');
  const siteSrc = fs.readFileSync(path.join(ROOT, 'src/stores/site.js'), 'utf8');

  check('时间重合：loadData **按服**加载 skins / memoirs / modules（都是可选，缺则降级）',
    /getJSONOptional\(`skins_\$\{s\.id\}\.json`\)/.test(loadSrc)
    && /getJSONOptional\(`memoirs_\$\{s\.id\}\.json`\)/.test(loadSrc)
    && /getJSONOptional\(`modules_\$\{s\.id\}\.json`\)/.test(loadSrc), true);
  check('时间重合：loadData 按干员名索引（skins 存整套、密录模组只留日期）',
    /function indexExtras\(/.test(loadSrc)
    && /skins\[s\.scCharName\]/.test(loadSrc)
    && /memoirs\[m\.scCharName\]/.test(loadSrc)
    && /modules\[m\.scCharName\]/.test(loadSrc), true);
  check('时间重合：store 把三个数据源（当前服的那份）都传进 computeUpHistory',
    /const ex = this\.extras;/.test(siteSrc)
    && /skinsByOperator: ex\.skins,/.test(siteSrc)
    && /memoirsByOperator: ex\.memoirs,/.test(siteSrc)
    && /modulesByOperator: ex\.modules,/.test(siteSrc), true);

  /* --- 数据缓存的版本号（2026-10-10）---
     jsDelivr 对数据文件回 `max-age=604800`（7 天），而 CI 的 purge 够不到浏览器里的那份，
     于是可能「数据更新日是今天、卡池内容还是几天前」——自设卡池因此没被正式卡池顶掉。
     治法：除 metadata 外所有数据 URL 挂 `?v=<六个更新日>`，metadata 用 `no-store` 单独抢取。
     resource.js 那一半的断言在下面「资源模块」那组里（同一个文件只读一次）。 */
  check('数据缓存：metadata 用 `cache: \'no-store\'` **绕开缓存**抢取（版本号的来源不能是缓存）',
    /getJSON\('metadata\.json', \{ fresh: true \}\)/.test(loadSrc)
    && /cache: 'no-store'/.test(loadSrc), true);
  check('数据缓存：取 metadata → 写版本号 → 再取其余（顺序不能反）',
    /setDataVersion\(versionOf\(meta\)\)/.test(loadSrc)
    && loadSrc.indexOf('setDataVersion(versionOf(meta))') < loadSrc.indexOf("getJSON('operators.json')"),
    true);
  check('数据缓存：版本号含**三服 + 中坚三份共六个**日期（只取国服会漏掉国际服/繁中服/中坚的更新）',
    /meta\?\.generatedAt, meta\?\.enGeneratedAt, meta\?\.tcGeneratedAt/.test(loadSrc)
    && /cla\.sc\?\.generatedAt, cla\.en\?\.generatedAt, cla\.tc\?\.generatedAt/.test(loadSrc), true);
  /* 判定口径：皮肤是**区间 ∩ 区间**（闭区间求交）；密录 / 模组是**点 ∈ 区间** */
  check('时间重合：皮肤用闭区间求交',
    /aStart <= bEnd && bStart <= aEnd/.test(uhLibSrc), true);
  check('时间重合：密录 / 模组用「推出日落在卡池窗口内」',
    /const dateInSpan = \(d, start, end\) => !!d && !!start && !!end && start <= d && d <= end;/.test(uhLibSrc)
    && /anyDateInBanner\(/.test(uhLibSrc), true);
  /* ⚠️ 2026-10-06 起三服都有 extras（国服皮肤来自 PRTS，其余来自官方解包）——
     `extrasOk` 那层按服门控**已删**，现在是「调用方按服取好再传进来」。
     ⚠️ 2026-10-08 起「实装那次」不标三角 —— 三个布尔都带 `!isRelease &&` 前缀。 */
  check('时间重合：mark 上带三个布尔（直接用传进来的那三份数据判）',
    /skinRelated: !isRelease && skinOverlapsBanner\(/.test(uhLibSrc)
    && /memoirRelated: !isRelease && anyDateInBanner\(/.test(uhLibSrc)
    && /moduleRelated: !isRelease && anyDateInBanner\(/.test(uhLibSrc)
    && !/extrasOk/.test(uhLibSrc), true);
  /* 「实装那次」的判据：卡池开始日 == 该干员实装日（**严格相等**，不是「首条标记」）。
     见 upHistory.js —— 用日期相等是为了不误伤开服那批（首条 UP ≠ 实装日）。 */
  check('实装那次：判据是「标记日 == 实装日」（严格相等，非 marks[0]）',
    /relDateOf\(operatorByName\[op\.scCharName\]\) === b\.startDate/.test(uhLibSrc), true);
  /* 绘制：polygon 手拼三点（zrender 无 triangle 类型）；底边半宽 = R·cos30° 是等边三角的特征 */
  check('时间重合：画成等边三角形（底边半宽 = R·cos30°）',
    /mark\.skinRelated \|\| mark\.memoirRelated \|\| mark\.moduleRelated/.test(tlSrc)
    && /R \* 0\.866/.test(tlSrc), true);
  check('时间重合：三角落在标记圆**左下角**（cy + d / 2）',
    /const ty = cy \+ d \/ 2 - TL\.dotInset;/.test(tlSrc), true);
  /* ⚠️ **三态**（用户 2026-10-05 定稿）：
     · 只有皮肤 → 实心赭（填充赭 + **白**描边）
     · 有密录 / 模组 → **描边也变赭**
     · 只有密录 / 模组（无皮肤）→ **空心赭**（白填充 + 赭描边） */
  check('时间重合：填充 = 有皮肤 ? 赭 : 白',
    /fill: mark\.skinRelated \? TL\.triColor : TL\.triEmpty/.test(tlSrc), true);
  check('时间重合：描边 = 有密录 / 模组 ? 赭 : 白',
    /stroke: mark\.memoirRelated \|\| mark\.moduleRelated \? TL\.triColor : TL\.triEmpty/.test(tlSrc), true);
  check('时间重合：三角描边很细（lineWidth 0.5）', /lineWidth: 0\.5/.test(tlSrc), true);
  check('时间重合：三角色 #8D2E00（且 ≠ 标准池圆环色 #FFD524）',
    /triColor: '#8D2E00'/.test(tlSrc) && !/triColor: '#FFD524'/.test(tlSrc), true);
  /* ⚠️ 2026-10-06 起**不再按服门控** —— 三服都有 extras，store 按当前服取那三份文件（见上一条）。 */
  check('时间重合：lib 里已删掉按服门控（不再有 extrasOk）',
    !/extrasOk/.test(uhLibSrc), true);
  check('时间重合：tooltip 分别提示「同期有皮肤上架」与「同期有密录 / 模组上线」',
    /同期有皮肤上架/.test(tlSrc) && /同期有\$\{extraUp\.join/.test(tlSrc), true);

  /* ---------------- 鼠标拖拽平移（两个图表页共用 useDragPan） ----------------
     需求（2026-10-02）：图表可以按住鼠标拖拽移动视图；⚠️ **手机端的滑动不能被影响**。
     实现见 src/composables/useDragPan.js —— 要害是「只认鼠标」，触摸 / 触控笔一律不接管。
     所以这里特意守一条：**全站 CSS 不许出现 `touch-action`**（写了就会把原生滑动掐掉）。 */
  const dragSrc = fs.readFileSync(path.join(ROOT, 'src/composables/useDragPan.js'), 'utf8');
  const dragShopSrc = fs.readFileSync(path.join(ROOT, 'src/views/FirstUpView.vue'), 'utf8');
  check('拖拽：两个图表页的滚动容器都绑了 pointer 事件（UP 历史 4 个 / 进店间隔 8 个）',
    (upSrc.match(/@pointer(down|move|up|cancel)/g) || []).length === 4
    && (dragShopSrc.match(/@pointer(down|move|up|cancel)/g) || []).length === 8, true);
  check('拖拽：拖拽中切 grabbing 光标（两个容器都带 .dragging）',
    /:class="\{ dragging \}"/.test(upSrc)
    && (dragShopSrc.match(/:class="\{ dragging \}"/g) || []).length === 2
    && /\.tl-scroll\.dragging\{cursor:grabbing/.test(cssAll)
    && /\.chart-scroll\.dragging\{cursor:grabbing/.test(cssAll), true);
  check('拖拽：两个容器默认是 grab 光标',
    /\.tl-scroll\{[\s\S]*?cursor:grab/.test(cssAll)
    && /\.chart-scroll\{[\s\S]*?cursor:grab/.test(cssAll), true);
  /* ⚠️ 只在**行首**找属性声明 —— 上面两条 CSS 的注释里也提到过 `touch-action:none`
     （那是「别加」的提醒），用宽松正则会把它当成真写了属性。 */
  check('拖拽：全站 CSS 没有真的写 touch-action（否则手机端滑动会被掐掉）',
    !/^[ \t]*touch-action\s*:/m.test(cssAll), true);
  check('拖拽：源码里显式判 pointerType（只认鼠标）',
    /pointerType !== 'mouse'/.test(dragSrc), true);

  /* shouldStartDrag 是纯函数，直接喂假事件断言 —— 「触摸不接管」是硬约束 */
  const { shouldStartDrag } = await vite.ssrLoadModule('/src/composables/useDragPan.js');
  /* 假容器：左上角落在视口 (100, 50)，可视区 1000×400 */
  const dragNode = {
    clientWidth: 1000,
    clientHeight: 400,
    getBoundingClientRect: () => ({ left: 100, top: 50 }),
  };
  const dragEv = (o) => ({ pointerType: 'mouse', button: 0, clientX: 110, clientY: 60, ...o });
  check('拖拽判定：鼠标左键在内容区 → 接管', shouldStartDrag(dragEv(), dragNode), true);
  check('拖拽判定：触摸 → 不接管（交给原生滑动）',
    shouldStartDrag(dragEv({ pointerType: 'touch' }), dragNode), false);
  check('拖拽判定：触控笔 → 不接管',
    shouldStartDrag(dragEv({ pointerType: 'pen' }), dragNode), false);
  check('拖拽判定：中键 / 右键 → 不接管',
    shouldStartDrag(dragEv({ button: 1 }), dragNode), false);
  check('拖拽判定：按在横向滚动条上 → 不接管',
    shouldStartDrag(dragEv({ clientY: 455 }), dragNode), false);
  check('拖拽判定：按在纵向滚动条上 → 不接管',
    shouldStartDrag(dragEv({ clientX: 1105 }), dragNode), false);
  /* ⚠️ 给「滚动条判断错用 offsetX/offsetY」那个 bug 上的锁：真实场景里事件目标常是内层
     canvas（offsetY 能到两千多，远超容器高度），当时就是因此**永远拖不动**。 */
  check('拖拽判定：点在图表主体上（事件目标很大、offset 远超容器）也要接管',
    shouldStartDrag(dragEv({ offsetX: 480, offsetY: 2600 }), dragNode), true);
  /* 横向滚动条要一直停在最右：① 切服务器 / 切星级后重新贴右；
     ② 时间轴宽度变化时（动筛选会让它变窄 / 变宽）若本来就贴着右端就继续保持。
     ⚠️ 2026-10-09 起那个 watcher 体里多了 `preloadVisible()`（图片模式要预加载头像），
     所以不再写成 `, scrollToRight)` 的简写 —— 断言改成「watch 了这两个键 + 调了 scrollToRight」。 */
  check('UP 历史页：横向滚动条会重新贴到最右（切服 / 切星级 + 宽度变化）',
    /watch\(\(\) => \[site\.server, site\.upRarity\][\s\S]{0,80}?scrollToRight\(\)/.test(upSrc)
    && /new ResizeObserver/.test(upSrc) && /pinned/.test(upSrc), true);
  check('UP 历史页：名字列每人一行（95 行）', count(uh, /class="tl-name"/g), 95);
  /* 页内说明块已移除（2026-09-30 精简），版权与来源声明统一放在左栏底部 */
  check('左栏底部：数据来源 + 版权声明',
    /卡池信息来源/.test(uh) && /版权属于鹰角网络/.test(uh), true);
  /* 页脚两个外链图标（2026-10-11 加）：GitHub → 站点仓库、小电视 → b 站空间。
     断言 href / target / rel 与「是内联 SVG（不引图标库）」。 */
  check('左栏底部：两个外链图标（GitHub 站点仓库 + b 站小电视）',
    count(uh, /class="dlk"/g), 2);
  check('左栏底部：GitHub 图标指向站点仓库、新窗口打开、带 noreferrer',
    /<a class="dlk" href="https:\/\/github\.com\/Yjun233\/akGachaData" target="_blank" rel="noreferrer"/.test(uh), true);
  check('左栏底部：小电视图标指向 b 站空间',
    /<a class="dlk" href="https:\/\/space\.bilibili\.com\/5555217" target="_blank" rel="noreferrer"/.test(uh), true);
  check('左栏底部：两个图标都是**内联 SVG**（不引图标库 / 图标字体）',
    count(uh, /class="dlk"[^>]*>\s*<svg viewBox="0 0 24 24"/g), 2);
  /* 页脚友情链接（2026-12-22 加）：左栏最底部图标下方单独一行文字链 */
  check('左栏底部：友情链接一行（罗德岛蜜饼工坊 · 饼学数据中心 → arkcake.vip）',
    /<div class="drawer-friend">\s*友情链接：<a href="https:\/\/arkcake\.vip" target="_blank" rel="noreferrer">罗德岛蜜饼工坊 · 饼学数据中心<\/a>\s*<\/div>/.test(uh), true);

  check('UP 历史页：左栏导航七个顶级项 + 首次UP间隔的二级菜单都在',
    NAV_TOP.every((t) => uh.includes(t)) && NAV_SUB.every((t) => uh.includes(t)), true);
  check('UP 历史页：右栏标题', /时间范围与筛选/.test(uh), true);
  check('UP 历史页：星级切换压成一行（与「纵轴排序」同构，且**不带人数**）',
    /<span class="sortlabel">切换星级<\/span>/.test(uh)
    && />六星<\/button>/.test(uh) && />五星<\/button>/.test(uh)
    && !/六星（\d+）/.test(uh), true);
  check('UP 历史页：时间范围三件套（近 N 年 + 两个日期 + 三个确认）',
    uh.includes('id="up-years"') && uh.includes('id="up-from"') && uh.includes('id="up-to"')
    && count(uh, />确认<\/button>/g) === 3, true);
  check('UP 历史页：两个日期框初始填上默认范围（结束日期 = 今天）',
    dateVal(uh, 'up-from') === up.store.fullUpRange.from
    && dateVal(uh, 'up-to') === up.store.fullUpRange.to
    && !!dateVal(uh, 'up-from'), true);
  check('UP 历史页：结束日期默认值 = 真实今天（时间轴不伸到未来）',
    up.store.fullUpRange.to === TODAY && up.store.upRange.to === TODAY, true);
  const upReset = await renderRoute('/up-history', (s) => {
    s.setUpRange('2024-01-01', '2025-01-01');
    s.resetUpRange();
  });
  check('UP 历史：「全部重置」后回到默认范围（结束日期 = 今天，日期框不回空）',
    upReset.store.upRange.from === upReset.store.fullUpRange.from
    && upReset.store.upRange.to === upReset.store.fullUpRange.to
    && upReset.store.upRange.to === TODAY, true);
  /* 开始日期不能早于本服第一个卡池的开始日。输入框上的 `min` 只是提示（只管得住原生选择器），
     真正夹取在 store 的 `setUpRange()` 里（下面单独断言）；这里核对属性确实带了下限。
     ⚠️ 只取 `#up-from` 那一个标签来判，别用全页 includes —— 其它输入框也有 min。 */
  const upFromTag = (/<input[^>]*id="up-from"[^>]*>/.exec(uh) || [''])[0];
  check('UP 历史页：开始日期输入带下限（= 本服第一个卡池的开始日）',
    upFromTag.includes(`min="${up.store.bannerBounds.min}"`), true);
  /* 下限真正生效的地方在 store 的 setUpRange()：手输与「近 N 年」两条路径都要被夹住
     （输入框的 min 属性只管得住原生选择器）。 */
  {
    const s = up.store;
    const min = s.bannerBounds.min;
    s.setUpRange('1990-01-01', null);
    check('UP 历史：手输过早的开始日期被夹到本服第一个卡池', s.upRange.from, min);
    s.applyUpYears(100);
    check('UP 历史：「近 N 年」算出的过早开始日期同样被夹住', s.upRange.from, min);
    s.applyUpYears(1);
    check('UP 历史：「近 N 年」在范围内时不改动（= 今天 − N 年）',
      s.upRange.from > min && s.upRange.to === s.today, true);
    s.setUpRange('', null);
    check('UP 历史：清空开始日期不会被夹（空串表示「清空」而不是过早日期）', s.upRange.from, '');
  }
  /* ⚠️ 2026-10-04：「近 N 年」改为从**右栏当前的结束日期**倒推（以前固定以今天为上界）——
     先把结束日期调到某个时点，「近 2 年」就该以那个时点收尾。 */
  {
    const s = up.store;
    s.setUpRange('2020-01-01', '2026-02-01');
    s.applyUpYears(2);
    check('UP 历史：「近 N 年」从当前结束日期倒推',
      `${s.upRange.from}~${s.upRange.to}`, '2024-02-01~2026-02-01');
  }
  /* 右栏两枚快捷预设（最早~今天 / 最早~最晚，2026-10-04 加）：store 侧口径 + 置灰状态 */
  const upPresetFull = await renderRoute('/up-history', (s) => s.setUpRangePreset('full'));
  check('UP 历史：「最早 ~ 最晚」= 本服卡池最晚结束日',
    `${upPresetFull.store.upRange.from}~${upPresetFull.store.upRange.to}`,
    `${up.store.bannerBounds.min}~${up.store.bannerBounds.max}`);
  check('UP 历史页：两枚快捷预设，默认口径那枚置灰',
    count(upPresetFull.html, />最早 ~ (今天|最晚)<\/button>/g) === 2
    && /<button[^>]*disabled[^>]*>最早 ~ 最晚<\/button>/.test(upPresetFull.html)
    && !/<button[^>]*disabled[^>]*>最早 ~ 今天<\/button>/.test(upPresetFull.html), true);
  /* 右栏两个新勾选框：隐藏已属中坚的干员 / 显示两次 UP 的间隔天数。
     ⚠️ 后者的**默认是「不勾」**（间隔文案默认不显示）——这个默认值在 state 初值、
     setServer 的切服重置、右栏的「全部重置」三处都有，改的时候要一起改（见 site.js 注释）。 */
  check('UP 历史页：右栏两个新勾选框',
    /隐藏在结束日期已属中坚的干员/.test(uhPlain)
    && /显示两次 UP 的间隔天数/.test(uhPlain), true);
  check('UP 历史：两个新开关的默认都是「不勾」（间隔文案默认不显示）',
    up.store.upHideMid === false && up.store.upShowGaps === false, true);
  /* 纵轴排序：两行「左标签 + 升/降序分段按钮」，共 2 个标签 + 4 个按钮。
     ⚠️ 标签文案从 `UP_SORT_ROWS` 派生，别写死（「UP 日期」曾被改成「最近 UP」，断言就红了）。
     ⚠️ 2026-10-30 起「切换星级」也压成了同构的 `.sortrow`（左侧标签 + `.seg.mini`），
        所以这里是 **3 个 sortrow / 3 个 seg.mini**（星级 1 + 排序 2）。 */
  const sortLabels = UP_SORT_ROWS.map((r) => r.label);
  check('UP 历史页：纵轴排序是两个维度 × 升/降序（共 4 个按钮）+ 星级那一行同构',
    sortLabels.every((t) => uh.includes(t))
    && count(uh, /class="sortrow"/g) === 3
    && count(uh, /class="seg mini"/g) === 3
    && count(uh, />升序<\/button>/g) === 2
    && count(uh, />降序<\/button>/g) === 2, true);
  check('UP 历史页：排序标签不再塞进 .seg（会被 flex 拉成一半宽）',
    !/class="seg"><span/.test(uh), true);
  /* 卡池类型已改为**常驻按钮组**（不再是下拉）：3 个大类按钮 + 11 个类型按钮。
     按整段标签匹配，不要假设 class 与 disabled 的先后顺序。 */
  const ttypeTags = (html) => html.match(/<button[^>]*class="ttype[^"]*"[^>]*>/g) || [];
  /* 取某类按钮的**开标签**（判置灰用）。
     ⚠️ class 按**词**匹配：选中的按钮渲染成 `class="on ttype"`（Vue SSR 动态类在前），
     写成 `class="ttype` 会漏掉所有已选中的按钮。
     ⚠️ 只能看开标签：大类按钮里嵌着 `<i>` / `<span>`，用 `<button…>文案</button>` 那种写法
     一个都匹配不上。 */
  const btnAttrs = (html, cls) => [...html.matchAll(/<button([^>]*)>/g)]
    .map((m) => m[1])
    .filter((a) => new RegExp(`class="[^"]*\\b${cls}\\b`).test(a));
  const isOff = (a) => /\bdisabled\b/.test(a);
  /* 类型按钮的文案是纯文本 → 可以连文案一起取出来（判「哪几类还能点」用得上） */
  const typeBtns = (html) => [...html.matchAll(/<button([^>]*)>([^<]*)<\/button>/g)]
    .filter((m) => /class="[^"]*\bttype\b/.test(m[1]))
    .map((m) => ({ off: isOff(m[1]), label: m[2] }));
  check('UP 历史页：卡池类型是常驻按钮组（不再有下拉）',
    count(uh, /class="typebtns"/g) === 1
    && !/class="dd-btn"/.test(uh) && !/class="dd-panel"/.test(uh), true);
  check('UP 历史页：三个大类分组', count(uh, /class="tgroup"/g), 3);
  check('UP 历史页：三个大类各带一个全选按钮', count(uh, /class="tcat"/g), 3);
  /* 11 种类型：标准 6（double/joint/stdfes/mainfes/single/five）+ 中坚 2 + 限定 3 */
  check('UP 历史页：11 个类型按钮（限定已拆成庆典/春节/夏季）',
    count(uh, /class="ttype"/g), 11);
  check('UP 历史页：限定的三个子类都出现在按钮上',
    ['限定寻访·庆典', '限定寻访·春节', '限定寻访·夏季'].every((t) => uh.includes(t)), true);
  check('UP 历史页：默认显示「全部类型」', /全部类型/.test(uh), true);
  check('UP 历史页：只看进店开关', uh.includes('只看进店'), true);
  check('UP 历史页：未勾选时 11 个类型按钮都可用',
    ttypeTags(uh).length === 11 && ttypeTags(uh).every((s) => !/disabled/.test(s)), true);

  /* 「只看进店」与卡池类型**正交、可叠加**（2026-10-03 改；以前是「勾了就禁用 + 清空」）：
     进店记录只落在常驻标准 / 常驻中坚这两类池里 → 这两类保持可选，不可能有进店记录的类型置灰；
     已选的类型被保留（只剪掉那些置灰的，留着它们等于画空图）。 */
  const upShop = await renderRoute('/up-history', (s) => {
    s.setUpTypes(['double', 'classic']);
    s.setUpShopOnly(true);
  });
  check('只看进店：已选类型被保留（这两类本来就有进店记录）',
    upShop.store.upTypes.join(','), 'double,classic');
  const shopTypeBtns = typeBtns(upShop.html);
  const shopTypeOn = shopTypeBtns.filter((b) => !b.off).map((b) => b.label);
  check('只看进店：只有「有进店记录」的两类还能点，其余置灰',
    shopTypeBtns.length === 11 && shopTypeOn.length === 2
    && shopTypeOn.includes('常驻标准寻访') && shopTypeOn.includes('常驻中坚寻访'), true);
  check('只看进店：整个大类都没进店记录时大类按钮也禁用（只有限定寻访那一个）',
    btnAttrs(upShop.html, 'tcat').filter(isOff).length, 1);
  check('只看进店：标签同时报出两个条件',
    /只看进店 · 已选 2 种/.test(upShop.html), true);
  check('只看进店：命中数变为 六星 N 位（N = upHistory 六星行数）',
    new RegExp(`六星 ${upShop.store.upHistory.six.length} 位`).test(upShop.html), true);

  /* 叠加起来真的生效：只勾进店 + 只留「常驻标准寻访」→ 每个标记必须同时满足两个条件 */
  const upShopStd = await renderRoute('/up-history', (s) => {
    s.setUpShopOnly(true);
    s.setUpTypes(['double']);
  });
  check('只看进店 + 只选常驻标准：每个标记都同时满足 isShop 与 type === double',
    upShopStd.store.upHistory.all.length > 0
    && upShopStd.store.upHistory.all.every((r) => r.marks.every((m) => m.isShop && m.type === 'double')),
    true);
  check('只看进店 + 只选常驻标准：行数不多于只勾进店',
    upShopStd.store.upHistory.all.length <= upShop.store.upHistory.all.length, true);

  const upTypes = await renderRoute('/up-history', (s) => {
    s.setUpShopOnly(true);
    s.setUpShopOnly(false);
    s.setUpTypes(['double', 'classic']);
  });
  check('取消只看进店后类型按钮全部恢复可用',
    btnAttrs(upTypes.html, 'ttype').every((a) => !isOff(a)), true);

  /* 时间范围：**范围内一次 UP 都没有的干员默认不占行**（2026-09-30 口径调整，
     以前时间范围只改横轴、纵轴始终保留全部干员）；可用「显示范围内未 UP 干员」开关关掉这层过滤 */
  const upNoRange = await renderRoute('/up-history', () => {});
  /* ⚠️ 别写死 `2026-01-01`（2026-11-13 实测失效）：**中坚寻访把老干员轮了个遍**，
     从年初起算能覆盖全部 94 位 6★，行数一位都不少、断言变成假通过。
     改成「只留最近一期」—— 一期最多 3 个 6★，永远有区分度，也不会随日期漂移。 */
  const latestStart = Object.values(upNoRange.store.banners)
    .map((b) => b.startDate).filter(Boolean).sort().pop();
  const upRange = await renderRoute('/up-history', (s) => s.setUpRange(latestStart, ''));
  check('时间范围：只留最近一期时，未在该期 UP 的干员被隐藏（行数明显变少）',
    upRange.store.upHistory.six.length < upNoRange.store.upHistory.six.length, true);
  const upFullRange = await renderRoute('/up-history', (s) => s.setUpRange('2000-01-01', '2099-12-31'));
  check('时间范围：覆盖全时段时行数与不限范围一致',
    upFullRange.store.upHistory.six.length === upNoRange.store.upHistory.six.length, true);
  const upAllOps = await renderRoute('/up-history', (s) => {
    s.setUpRange('2026-01-01', '');
    s.setUpAllOps(true);
  });
  check('纵轴始终显示所有干员：勾上后行数恢复（等于不限范围）',
    upAllOps.store.upHistory.six.length === upNoRange.store.upHistory.six.length, true);
  check('纵轴始终显示所有干员：开关出现在右栏（旧文案「显示范围内未 UP 干员」已删）',
    /纵轴始终显示所有干员/.test(upAllOps.html) && !/显示范围内未 UP 干员/.test(upAllOps.html), true);
  /* 「始终显示日期范围内完整横条」（2026-10-30）：只改横条左端（首次 UP 而非实装日），
     默认关 —— 关着的时候与改造前一模一样。下面是源码级收口（SSR 只看得到 html）。 */
  {
    const fdSrc2 = fs.readFileSync(path.join(ROOT, 'src/components/FilterDrawer.vue'), 'utf8');
    const tlSrc2 = fs.readFileSync(path.join(ROOT, 'src/lib/upTimeline.js'), 'utf8');
    const upViewSrc3 = fs.readFileSync(path.join(ROOT, 'src/views/UpHistoryView.vue'), 'utf8');
    check('完整横条：右栏有该开关、接到 store、并传给 buildUpTimeline',
      /始终显示日期范围内完整横条/.test(upAllOps.html)
      && /setUpFullBar\(\$event\.target\.checked\)/.test(fdSrc2)
      && /fullBar: site\.upFullBar/.test(upViewSrc3), true);
    check('完整横条：右端改用 lastDateAll（左端仍 startOf = 实装日，不受影响）',
      /const barEndDate = \(r\) => \(fullBar && r\.lastDateAll \? r\.lastDateAll : r\.lastDate\)/.test(tlSrc2)
      && /const p2 = api\.coord\(\[monthIndexOf\(barEndDate\(r\)\), i\]\)/.test(tlSrc2)
      && /const p1 = api\.coord\(\[startOf\(r\), i\]\)/.test(tlSrc2), true);
  }
  check('星级切换压成一行（.sortrow + .seg.mini，不再带人数）',
    /<span class="sortlabel">切换星级<\/span>[\s\S]{0,400}class="seg mini"/.test(upAllOps.html)
    && !/六星（\d+）/.test(upAllOps.html), true);
  check('复选框的小字说明都已删掉（只看进店 / 隐藏已属中坚 / 间隔天数）',
    !/上面的卡池类型不可能有进店记录的类型会置灰/.test(upAllOps.html)
    && !/判断该干员是否已移入中坚寻访/.test(upAllOps.html)
    && !/相隔 ≥ 41 天/.test(upAllOps.html), true);
  check('类型筛选生效：store 两种类型', upTypes.store.upTypes.join(), 'double,classic');

  /* 切到五星 */
  const upFive = await renderRoute('/up-history', (s) => s.setUpRarity(5));
  check('切到五星：分节切到 uh5', upFive.html.includes('id="uh5"') && !upFive.html.includes('id="uh6"'), true);
  check('切到五星：卡片头统计（五星 115 位 · …）', /五星 115 位 ·/.test(plain(upFive.html)), true);
  check('切到五星：五星行数 115', upFive.store.upHistory.five.length, 115);
  check('切到五星：仍有两个图表容器', count(upFive.html, /class="echart"/g), 2);

  /* ---------------- 时间轴「真的能画出来」吗 ----------------
     SSR 渲染页面时 echarts 不会初始化，DOM 断言看不出「图是空的」这类问题
     （曾因为 custom 系列的 data 没带 x 值，整个图画不出来）。
     所以这里直接拿 option 跑一次 echarts 的 **SVG SSR**，检查产出的图形。 */
  const { buildUpTimeline, minInnerWidth, monthLabel, TL } = await vite.ssrLoadModule('/src/lib/upTimeline.js');
  /* ⚠️ 必须用**应用自己的** echarts 入口（src/lib/charts.js）来渲染。
     曾经这里自己 `use([CustomChart])`、而 charts.js 没注册 CustomChart ——
     测试全绿，但页面上的 custom 系列被静默跳过，只剩坐标轴（用户看到的"图是空的"）。
     复用同一个入口后，注册漏项就会直接暴露成「图形数量不足」。 */
  const { default: echartsSsr } = await vite.ssrLoadModule('/src/lib/charts.js');
  const { SVGRenderer } = await import('echarts/renderers');
  echartsSsr.use([SVGRenderer]); // 应用本身用 CanvasRenderer，SSR 只能渲染 SVG

  const chartsSrc = fs.readFileSync(path.join(ROOT, 'src/lib/charts.js'), 'utf8');
  check('图表入口注册了 CustomChart（UP 历史时间轴全靠它手绘）',
    /CustomChart/.test(chartsSrc) && /echarts\.use\(\[[\s\S]*CustomChart/.test(chartsSrc), true);

  const renderChart = (opt, w, h) => {
    const chart = echartsSsr.init(null, null, { renderer: 'svg', ssr: true, width: w, height: h });
    chart.setOption(opt);
    const svg = chart.renderToSVGString();
    chart.dispose();
    return svg;
  };
  const build = (mutate, xRange = {}) => {
    const store = up.store;
    return buildUpTimeline({
      rows: mutate === 'five' ? store.upHistory.five : store.upHistory.six,
      xRange,
      isImage: mutate === 'image',
      operatorByName: store.operators,
    });
  };

  /* 渲染期间拦截 console.warn —— echarts 对「系列类型没注册」「option 字段非法」这类问题
     只打印一行 warning 然后把系列静默跳过（页面表现是"图是空的"），不会抛异常。
     把它变成一条断言，这类问题就不可能再悄悄溜过去。 */
  const ecWarnings = [];
  const origWarn = console.warn;
  console.warn = (...args) => { ecWarnings.push(args.map(String).join(' ')); };

  const built6 = build('six');
  const builtFive = build('five');
  const builtImg = build('image');
  const builtRanged = build('six', { from: '2024-01-01', to: '2026-09-30' });
  const W = minInnerWidth(built6.xMin, built6.xMax); // 用真实宽度渲染，月标签才放得下
  let svgAxis; let svgBody; let svgFive; let svgImg; let svgRangedAxis; let svgRangedBody;
  try {
    svgAxis = renderChart(built6.axisOption, W, 46);
    svgBody = renderChart(built6.bodyOption, W, 900);
    svgFive = renderChart(builtFive.bodyOption, W, 900);
    svgImg = renderChart(builtImg.bodyOption, W, 900);
    svgRangedAxis = renderChart(builtRanged.axisOption, minInnerWidth(builtRanged.xMin, builtRanged.xMax), 46);
    svgRangedBody = renderChart(builtRanged.bodyOption, minInnerWidth(builtRanged.xMin, builtRanged.xMax), 900);
  } finally {
    console.warn = origWarn;
  }
  check('时间轴渲染时 echarts 无任何告警（漏注册的系列会被静默跳过）',
    ecWarnings.filter((w) => /echarts/i.test(w)), []);

  /* 圆角矩形/圆形在 zrender 里用 <path> / <circle> 画，所以不能只数 <rect> */
  const shapes = (svg) => count(svg, /<(?:path|rect|circle|image)[\s>]/g);
  const texts = (svg) => [...svg.matchAll(/<text[^>]*>([^<]*)</g)].map((m) => m[1]);
  const pathXs = (svg) => [...svg.matchAll(/<path d="M([\d.]+)[ ,]/g)].map((m) => Number(m[1]));

  /* ⚠️ 别写死 px 区间（2026-11-13 就因为跨度从 2740 天长到 2917 天而误报）——
     改成验证「横轴覆盖了全部卡池的时段」，这条不随数据漂移。 */
  {
    const starts = Object.values(up.store.banners).map((b) => b.startDate).filter(Boolean).sort();
    const ends = Object.values(up.store.banners).map((b) => b.endDate).filter(Boolean).sort();
    check('时间轴：横轴覆盖全部卡池（首月 ≤ 最早开池、末月 ≥ 最晚关池）',
      monthLabel(built6.xMin) <= starts[0].slice(0, 7)
      && monthLabel(built6.xMax) >= ends[ends.length - 1].slice(0, 7), true);
  }
  check('时间轴 SVG SSR：产出了 SVG（刻度条 + 主体）',
    svgAxis.startsWith('<svg') && svgBody.startsWith('<svg'), true);
  check('时间轴 SVG SSR：主体画出了横条 + 标记', shapes(svgBody) >= 92 * 2, true);
  check('时间轴 SVG SSR：标记是圆角矩形（胶囊；未放大时宽=高，看起来就是一枚圆）',
    count(svgBody, /<path[^>]*d="[^"]*A/g) >= 92 * 2, true);
  check('时间轴 SVG SSR：简洁模式标的是干员名首字（不是全名）',
    texts(svgBody).includes('艾') && !svgBody.includes('艾雅法拉'), true);
  check('时间轴 SVG SSR：左侧不再画纵轴名字（名字在 DOM 列里）',
    !svgBody.includes('推进之王'), true);
  check('时间轴 SVG SSR：三类大类颜色都出现',
    ['#FFD524', '#0098DC', '#8b5cf6'].every((c) => svgBody.includes(c)), true);

  /* 横条三段色（2026-10-29 两段；2026-12-20 加中间空档段）：
     离开标准寻访前 `TL.barStd` → 空档 `TL.barGap`（比标准段更浅）→ 进入中坚后 `TL.barMid`，两处都**硬切**。
     ⚠️ 条数不写死：zrender 按 offset 去重合并 `<linearGradient>`，数据一变条数就变。 */
  check('时间轴 SVG SSR：横条三段色都出现（标准 / 空档更浅 / 中坚）',
    [TL.barStd, TL.barGap, TL.barMid].every((c) => svgBody.includes(c)), true);
  /* 空档色必须是**比标准段更浅**的同调蓝灰（2026-12-20 用户定；按相对亮度比，别写死色值顺序） */
  const lum = (hex) => {
    const n = parseInt(hex.replace('#', ''), 16);
    const ch = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => {
      const s = v / 255;
      return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * ch[0] + 0.7152 * ch[1] + 0.0722 * ch[2];
  };
  check('时间轴 SVG SSR：空档色比标准段更浅（不是透明、也不是中坚色）',
    lum(TL.barGap) > lum(TL.barStd) && TL.barGap !== TL.barMid, true);
  const hardCut = (from, to) => new RegExp(
    `offset="([\\d.]+)%" stop-color="${from}">\\s*</stop>\\s*<stop offset="\\1%" stop-color="${to}">`,
  ).test(svgBody);
  check('时间轴 SVG SSR：标准→空档是**同 offset 硬切**（不是渐变过渡）',
    hardCut(TL.barStd, TL.barGap), true);
  check('时间轴 SVG SSR：空档→中坚是**同 offset 硬切**（不是渐变过渡）',
    hardCut(TL.barGap, TL.barMid), true);
  /* 渐变必须相对**元素 bbox**（默认 global:false）—— 若有人补上 global:true，
     坐标会按整张画布算，所有横条的分界点会挤到同一条竖线上。 */
  check('时间轴 SVG SSR：三段色渐变相对元素 bbox（objectBoundingBox）',
    /gradientUnits="objectBoundingBox"/.test(svgBody), true);
  check('时间轴 SVG SSR：五星视图同样有中坚浅蓝（三段色不是只有六星才有）',
    svgFive.includes(TL.barMid), true);

  /* 需求 4：刻度落在每个月的 1 号，格式 YYYY-MM，且每个标签位置都有竖线 */
  const axisLabels = texts(svgAxis).filter((t) => /^\d{4}-\d{2}$/.test(t));
  check('时间轴 SVG SSR：顶部刻度条每个标签都是 YYYY-MM',
    axisLabels.length > 0 && axisLabels.every((t) => /^\d{4}-\d{2}$/.test(t)), true);
  check('时间轴 SVG SSR：顶部刻度覆盖每个月（首 = 数据起点月）',
    axisLabels[0], monthLabel(built6.xMin));
  check('时间轴 SVG SSR：月刻度数量 = 跨度月数 + 1',
    axisLabels.length, built6.monthCount + 1);
  check('时间轴 SVG SSR：顶部刻度条每月一条竖线（自绘 line）',
    count(svgAxis, /<(?:path|line)[\s>]/g) >= built6.monthCount, true);

  /* 需求 2：设了时间范围后，横条在横轴起点被截断（不能画到左边去） */
  check('时间轴 SVG SSR：限定范围后图表明显变窄（月数减少）',
    builtRanged.monthCount < built6.monthCount / 2, true);
  check('时间轴 SVG SSR：限定范围后月标签跟着变（从 2024-01 开始）',
    texts(svgRangedAxis).filter((t) => /^\d{4}-\d{2}$/.test(t))[0], '2024-01');
  const limitedMinX = Math.min(...pathXs(svgRangedBody));
  check('时间轴 SVG SSR：横条在横轴起点被截断（没有图形越过绘图区左边界）',
    limitedMinX >= 11, true);

  /* 最小宽度口径：**1 天 = 1.5px**（2026-12-20 由 1px 调来，使 14 天卡池的横条不短于头像直径）。
     具体覆盖范围由上面「横轴覆盖全部卡池」那条守 —— 这里不再写死 px 区间。 */
  check('时间轴最小宽度随跨度变化（范围越窄越窄）',
    minInnerWidth(builtRanged.xMin, builtRanged.xMax) < minInnerWidth(built6.xMin, built6.xMax), true);

  /* 标记配色：两种模式同一套（浅底圆 + 大类色圆环），进店点是**右上角**的绿色 */
  check('时间轴 SVG SSR：简洁模式标记是「浅底圆 + 大类色圆环」',
    svgBody.includes('#fff8d9') && svgBody.includes('#FFD524'), true);
  check('时间轴 SVG SSR：首字用大类的深色墨（不是白字）',
    ['#7a5c00', '#00628f', '#5b21b6'].some((c) => svgBody.includes(c)), true);
  check('时间轴 SVG SSR：进店点是绿色（全站统一的商店兑换色）',
    svgBody.includes('#15803d'), true);
  /* ⚠️ 进店绿点与中坚甄选菱形都画在标记的**左上角**（同位）—— 依据是两者互斥
     （进店标记只出现在 double / classic 上，clafes 从来没有；verify-data 有断言）。
     原来两者都在右侧，图片模式下头像占满圆环、两个点紧贴右边缘，容易看混。 */
  check('时间轴 SVG SSR：进店点画在标记左上角（图片模式同样有）',
    svgImg.includes('#15803d'), true);
  /* 菱形是 polygon 手拼的（zrender 没有 diamond 类型）—— 这里确认它真的画出来了：
     polygon 会以描边色 = 中坚实色、填充白色出现 */
  const diamondSvg = svgBody.match(/<(polygon|path)[^>]*stroke="#0098DC"[^>]*>/gi) || [];
  check('时间轴 SVG SSR：中坚甄选是菱形（polygon 描边 = 中坚实色）',
    diamondSvg.length > 0, true);
  /* ---------------- 选中标记的「黑色外发光」+ 首字层级 ----------------
     需求（用户 2026-10-03）：UP 历史一览里被选中（悬停 / 点了弹浮窗）的那个标记，
     背后要有**黑色外发光**；并且**简洁模式下首字不能消失**。

     ⚠️ 这两件事都栽在 zrender 的 **hover layer 分流**上，所以断言要守住两个不变量：
       · 元素太多时（本图 4500 个 displayable > echarts 默认 `hoverLayerThreshold: 3000`）
         zrender 会另开一张画布画 emphasis 元素 → 元素自身 `style` 不变、发光被搬到别的画布，
         还会**盖住首字**。所以必须把阈值设成 Infinity（单画布 = 按 children 顺序画）。
       · 发光只能是**环**（`fill:'none'`），不能是实心圆 —— 实心黑圆在图片模式会把半透明
         头像压黑（没有浅色圆底挡着）。 */
  check('时间轴：关掉 zrender 的 hover layer（否则发光被搬到另一张画布、还会盖住首字）',
    built6.bodyOption.hoverLayerThreshold, Infinity);

  /* 直接调 renderItem，检查手绘出来的 children 结构（SSR 渲染不到未选中的发光：
     它平时 `opacity:0`，zrender 的 shouldBePainted 会直接跳过不画） */
  const markSeries = built6.bodyOption.series[1];
  check('时间轴：标记系列是 custom（手绘 children）', markSeries.type, 'custom');
  const fakeApi = (cx, cy) => ({ value: (i) => [0, i], coord: () => [cx, cy] });
  const fakeParams = { coordSys: { x: 0, width: 4000 } };
  const item0 = markSeries.renderItem({ ...fakeParams, dataIndex: 0 }, fakeApi(100, 50));
  check('时间轴：标记是一个 group（外面再套状态就无效了）', item0.type, 'group');
  const first = item0.children[0];
  check('时间轴：标记**第一个**子元素就是外发光（在最底下 → 只在背后晕开）',
    first.type, 'rect');
  check('时间轴：外发光画成环而不是实心胶囊（实心黑块会把图片模式的半透明头像压黑）',
    first.style.fill, 'none');
  check('时间轴：外发光用纯黑描边', first.style.stroke, '#000');
  check('时间轴：外发光有模糊半径（否则只是硬边黑箍，不是「发光」）',
    first.style.shadowBlur > 0, true);
  check('时间轴：外发光平时完全透明（未选中看不见）', first.style.opacity, 0);
  check('时间轴：外发光只在 emphasis 状态亮起来（这就是「被选中」的唯一反馈）',
    first.emphasis.style.opacity > 0, true);
  check('时间轴：外发光在 emphasis 里把 stroke / fill 写死（否则会被 echarts 提亮改色）',
    first.emphasis.style.stroke === '#000' && first.emphasis.style.fill === 'none', true);
  /* 环的内缘落在标记圆周上 → 环不会压到里面的头像 / 首字，只往外晕 */
  check('时间轴：外发光环的内缘正好贴在胶囊边上（不往里吃掉头像 / 首字）',
    first.shape.r - first.style.lineWidth / 2, TL.mark / 2);

  /* 胶囊（2026-12-20 用户定，方案 B「标记浅色底」）：
     高度 = TL.mark（左端就是一个头像圆），宽度 = MAX(TL.mark, 卡池结束日坐标 − 左边缘)。
     `fakeApi` 的 coord 是常数 → 时长为 0 → 宽度**至少**是 mark，等价于没放大时的圆。 */
  const bgRect = (it) => it.children.find((c) => c.type === 'rect' && c.style.fill !== 'none');
  const bg0 = bgRect(item0);
  check('时间轴：标记底是圆角矩形，r = 高度一半（左端圆头 = 头像圆）',
    bg0.shape.r === TL.mark / 2 && bg0.shape.height === TL.mark, true);
  check('时间轴：没放大时胶囊宽度 = 头像直径（退化成一枚圆）', bg0.shape.width, TL.mark);
  const ring0 = item0.children.find((c) => c.type === 'rect' && c.style.lineWidth === 2);
  check('时间轴：大类色描边也沿胶囊走（宽度与底色一致）',
    ring0.shape.r === TL.mark / 2 && ring0.shape.width === bg0.shape.width, true);

  /* 放大后：coord 给出「结束日 = 起点 + 5000px」，胶囊右端必须落在结束日上 */
  const mi0 = markSeries.data[0][0];
  const zoomApi = {
    value: (i) => [0, i],
    coord: ([mi]) => [mi === mi0 ? 100 : 5100, 50],
  };
  const itemZoom = markSeries.renderItem(
    { coordSys: { x: 0, width: 4e7 }, dataIndex: 0 }, zoomApi);
  check('时间轴：放大后胶囊宽度 = 卡池结束日坐标 − 左边缘（21 → 5000）',
    bgRect(itemZoom).shape.width, 5000);

  /* 右端必须夹在绘图区内，否则最新一期会被裁掉 */
  const itemClamp = markSeries.renderItem(
    { coordSys: { x: 0, width: 1000 }, dataIndex: 0 }, zoomApi);
  const clampRect = bgRect(itemClamp);
  check('时间轴：胶囊右端夹在绘图区内（不留出 markRight）',
    clampRect.shape.x + clampRect.shape.width, 1000 - TL.markRight);
  /* 首字必须是**最后一个**画的：外发光、大类色圆环、进店点 / 中坚甄选菱形都在它前面，
     所以谁都盖不住它（用户报的「简洁模式字消失」就是这么修掉的）。 */
  const last = item0.children[item0.children.length - 1];
  check('时间轴：简洁模式的首字是**最后**一个子元素（保证不被任何标记盖住）',
    last.type === 'text' && typeof last.style.text === 'string' && last.style.text.length === 1, true);
  check('时间轴：首字之外没有别的 text（name 只在 DOM 列里）',
    item0.children.filter((c) => c.type === 'text').length, 1);
  const itemImg = builtImg.bodyOption.series[1]
    .renderItem({ ...fakeParams, dataIndex: 0 }, fakeApi(100, 50));
  check('时间轴：图片模式也有外发光（同样在最底下）',
    itemImg.children[0].style.fill === 'none' && itemImg.children[0].style.shadowBlur > 0, true);
  check('时间轴：图片模式没有首字 text（里面是头像图片）',
    itemImg.children.filter((c) => c.type === 'text').length, 0);

  /* 间隔文案：**只写数字**（不带「天」，用户 2026-10-02 定的）。
     ⚠️ 刻度标签是 `2026-01` 这种带横杠的，所以「纯数字的 text」只会来自间隔文案。 */
  const gapTexts = texts(svgBody).filter((t) => /^\d+$/.test(t));
  check('时间轴 SVG SSR：两次 UP 之间写出了间隔天数（纯数字，数百条）',
    gapTexts.length > 100, true);
  check('时间轴 SVG SSR：间隔文案数量不超过候选条数',
    gapTexts.length <= built6.bodyOption.series[2].data.length, true);

  /* 间隔文案的水平落点：必须落在「左胶囊右端 ↔ 右胶囊左端」这段空档的中点。
     ⚠️ 标记 2026-12-20 起是随卡池时长向右伸长的胶囊，若仍按两个圆心的中点落笔，
     日期范围一缩小、胶囊一伸长，数字就会整体偏左（少了左胶囊伸出的那一截）。 */
  const gapSeries = built6.bodyOption.series[2];
  /* data = [mid, idx, left, leftEnd]（后两项只给这条断言复算端点用） */
  const gapCase = gapSeries.data
    .map((d, i) => ({ d, i }))
    .find(({ d }) => d[3] > d[2] + 0.25);
  check('时间轴：存在「卡池跨月」的间隔候选（供落点断言用）', !!gapCase, true);
  let gapX = NaN;
  let gapExpect = NaN;
  let gapOld = NaN;
  if (gapCase) {
    const [midMI, , leftMI, leftEndMI] = gapCase.d;
    const rightMI = 2 * midMI - leftMI;
    const leftStart = leftMI * 100;
    const rightStart = rightMI * 100;
    const leftEdge = leftStart + Math.max(TL.mark, leftEndMI * 100 - leftStart);
    gapExpect = (leftEdge + rightStart) / 2;
    gapOld = (leftStart + rightStart) / 2 + TL.mark / 2;
    const gapApi = {
      coord: ([mi]) => [mi * 100, 50],
      coordSys: { x: 0, y: 0, width: 4e7, height: 100 },
    };
    const it = gapSeries.renderItem({ dataIndex: gapCase.i, coordSys: gapApi.coordSys }, gapApi);
    gapX = it && it.style ? it.style.x : NaN;
  }
  check('时间轴：间隔文案的落点 = 两胶囊之间空档的中点',
    Number.isFinite(gapX) && Math.abs(gapX - gapExpect) < 0.01, true);
  check('时间轴：胶囊伸长后，落点比「圆心中点」更靠右（不再偏左）',
    Number.isFinite(gapX) && gapX - gapOld > 1, true);

  /* 切五星 / 图片模式 */
  check('时间轴 SVG SSR：切五星后仍有图形', shapes(svgFive) >= 112 * 2, true);
  check('时间轴 SVG SSR：图片模式出现 <image>（圆形头像）', count(svgImg, /<image/g) > 0, true);
  /* 素材是**方形**半身像，圆形是靠 group 的 clipPath 裁出来的 ——
     少了它标记就会变成方块（SSR 里能直接看到 <clipPath>）。 */
  check('时间轴 SVG SSR：图片模式有 <clipPath>（方形素材被裁成圆）',
    /<clipPath/.test(svgImg), true);

  /* ---------------- 资源仓库（数据与头像不在主仓库）---------------- */
  const RES = path.resolve(ROOT, '..', 'akGachaResource');
  const avDir = path.join(RES, 'avatars');
  const avCount = fs.existsSync(avDir)
    ? fs.readdirSync(avDir).filter((f) => f.endsWith('.png')).length : -1;
  check(`资源仓库 ../akGachaResource 存在，且头像齐全（${OP_N} 张）`, avCount, OP_N);
  /* banner-categories.json 已删除，内容并入 constants.js 的 BANNER_CATEGORIES */
  check('资源仓库里有数据 JSON（3 个）',
    ['operators.json', 'banners_sc.json', 'metadata.json']
      .every((f) => fs.existsSync(path.join(RES, 'data', f))), true);
  check('资源仓库里已无 banner-categories.json（已并入 constants.js）',
    fs.existsSync(path.join(RES, 'data', 'banner-categories.json')), false);
  /* public/{data,avatars} 只是开发用的目录联接，并且是 .gitignore 的 ——
     它可能不存在（默认走 CDN 时用不到），所以这里只断言「站点里没有数据副本」，
     不再要求联接一定在。 */
  const pubData = path.join(ROOT, 'public', 'data');
  check('站点主仓库里没有数据副本（public/data 要么不存在、要么是目录联接）',
    !fs.existsSync(pubData) || fs.lstatSync(pubData).isSymbolicLink(), true);
  check('构建产物里不含数据 / 头像（dist 应只有 index.html 与 assets）',
    !fs.existsSync(path.join(ROOT, 'dist')) || !fs.existsSync(path.join(ROOT, 'dist', 'data')), true);

  const resSrc = fs.readFileSync(path.join(ROOT, 'src/lib/resource.js'), 'utf8');
  check('资源模块：指向 Yjun233/akGachaResource', /Yjun233\/akGachaResource/.test(resSrc), true);
  check('资源模块：头像版本可用 commit sha 固定（AVATARS_SHA）',
    /AVATARS_SHA/.test(resSrc), true);
  /* 数据 URL 的缓存版本号（原因见上面那组「数据缓存」断言） */
  check('资源模块：有版本号的存取口（模块级 dataVersion + setDataVersion）',
    /let dataVersion = ''/.test(resSrc) && /export function setDataVersion\(/.test(resSrc), true);
  check('资源模块：dataUrl 在版本号非空时追加 `?v=`（版本一变 URL 就变 → 绕开浏览器 7 天缓存）',
    /\?v=\$\{dataVersion\}/.test(resSrc), true);
  /* ⚠️ 标签必须跟着 resource.js 的真实行为走：**dev 默认读本地**
     （public/{data,avatars} 是指向 ../akGachaResource 的目录联接），
     `VITE_RESOURCE=cdn` 才让 dev 走 CDN（看线上数据）；**build 一律走 CDN**。 */
  check('资源模块：dev 默认读本地、可用 VITE_RESOURCE=cdn 切 CDN、build 走 CDN',
    /env\.VITE_RESOURCE === 'local'/.test(resSrc)
    && /env\.DEV && env\.VITE_RESOURCE !== 'cdn'/.test(resSrc)
    && /jsdelivr\.net/.test(resSrc), true);
  /* ⚠️ 实测：fastly 端点对本仓库的 PNG 恒 301 跳回 raw（国内裂图），JSON 却正常。
     所以必须用 cdn.jsdelivr.net —— 这条断言防止有人"顺手"改回 fastly。 */
  check('资源模块：CDN 主机是 cdn.jsdelivr.net（不是会 301 的 fastly）',
    /CDN_HOST = 'https:\/\/cdn\.jsdelivr\.net'/.test(resSrc), true);
  check('资源模块：头像固定到 commit sha（40 位十六进制）',
    /AVATARS_SHA = '[0-9a-f]{40}'/.test(resSrc), true);

  const avSrc = fs.readFileSync(path.join(ROOT, 'src/lib/avatars.js'), 'utf8');
  check('头像：已启用真实素材（USE_REAL_AVATARS = true）',
    /USE_REAL_AVATARS = true/.test(avSrc), true);
  const opTagSrc = fs.readFileSync(path.join(ROOT, 'src/components/OpTag.vue'), 'utf8');
  /* ⚠️ 2026-10-12 起卡池的 `upOperators` **自带 charId**（以前没有）；
     但 OpTag 仍用干员名回查 store 的完整对象（补 rarity 等），名字走 `lib/opFields.js`
     的 `opName()` —— 两种形状（scName / scCharName）都能取到。 */
  check('卡池列表 OpTag：用干员名回查 store 的完整干员对象（名字经 opName 归一）',
    /import \{[^}]*\bopName\b[^}]*\} from '\.\.\/lib\/opFields\.js'/.test(opTagSrc)
    && /site\.operators\[name\.value\]/.test(opTagSrc), true);
  const fupViewSrc = fs.readFileSync(path.join(ROOT, 'src/views/FirstUpView.vue'), 'utf8');
  /* echarts 的 symbol:'image://…' 只是贴图、**不能裁剪**，所以图片模式改用手绘 + clipPath */
  check('进店间隔：图片模式用 custom 手绘 + clipPath 裁圆（不是 symbol:image://）',
    /type: 'custom'/.test(fupViewSrc) && /clipPath/.test(fupViewSrc)
    && !/symbol: `image:\/\//.test(fupViewSrc), true);

  const viteCfg = fs.readFileSync(path.join(ROOT, 'vite.config.js'), 'utf8');
  check('vite：构建时不复制 public（dist 里不该有本地数据副本）',
    /publicDir: command === 'serve'/.test(viteCfg), true);
  check('vite：dev server 显式绑定 127.0.0.1（默认只监听 IPv6 的 [::1]）',
    /host: '127\.0\.0\.1'/.test(viteCfg), true);

  /* ---------------- 站点图标 ----------------
     放在 src/assets（由 Vite 打包并自动加 base），不能放 public/ ——
     构建时 publicDir 是关掉的（见上面那条断言）。 */
  const indexHtml = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  check('index.html 引用了 favicon 三件套（png / ico / apple-touch-icon）',
    /rel="icon"[^>]*favicon\.png/.test(indexHtml)
    && /rel="icon"[^>]*favicon\.ico/.test(indexHtml)
    && /rel="apple-touch-icon"[^>]*apple-touch-icon\.png/.test(indexHtml), true);
  check('图标文件确实存在（src/assets）',
    ['favicon.ico', 'favicon.png', 'apple-touch-icon.png']
      .every((f) => fs.existsSync(path.join(ROOT, 'src', 'assets', f))), true);

  /* ---------------- 统计表冻结前两列 ----------------
     冻结列的宽度有**三处**必须一致，少改一处就会错位：
     ① StatTable.vue 的 `<colgroup>`（定宽的真源）、② main.css 里 th/td:nth-child(n) 的
     width/min/max、③ 第 2 列的 `left`（必须恒等于第 1 列宽度）。所以这里从
     colgroup 抽出数值，再拿去和 CSS 对账，而不是各自硬编码。 */
  const statSrc = fs.readFileSync(path.join(ROOT, 'src/components/StatTable.vue'), 'utf8');
  const colWidths = Array.from(statSrc.matchAll(/<col style="width: (\d+)px"/g)).map((m) => Number(m[1]));
  const [colDate, colName] = colWidths;
  const cssNum = (re) => { const m = cssAll.match(re); return m ? Number(m[1]) : null; };
  const cssDateW = cssNum(/stat-tbl tbody td:nth-child\(1\)\{[\s\S]{0,60}?width:(\d+)px/);
  const cssNameW = cssNum(/stat-tbl tbody td:nth-child\(2\)\{[\s\S]{0,60}?width:(\d+)px/);
  const cssLeft = cssNum(/stat-tbl tbody td:nth-child\(2\)[\s\S]{0,140}?left:(\d+)px/);
  check('统计表：前两列定宽（sticky 的 left 偏移必须等于第 1 列宽度）',
    /<colgroup>/.test(statSrc) && colWidths.length === 2, true);
  check('统计表：冻结列宽度三处一致（colgroup / CSS 定宽 / 第 2 列 left 偏移）',
    [colDate, colName, cssDateW, cssNameW, cssLeft].every((v) => typeof v === 'number' && v > 0)
    && colDate === cssDateW && colName === cssNameW && cssLeft === colDate, true);
  /* 列宽的设计常量（不随数据变）：
     · 干员列 = **84px**（内边距 12px + 内容区 72px ≈ 5.5 个汉字）。
       ⚠️ **2026-10-16 由 103px 收到 84px** —— 103px 是按「7 个汉字」定的（为最长名
       `凯尔希·思衡托` 留位），但实测 2 字的名字占了 123/232 位；现在超字数的名字改用
       **自适应字号**（`lib/opNameFit.js`：13 → 11 → 10px），不再靠列宽兜；
     · 实装时间列 = 10 位日期 66px + 12px + **6px 余量** = **84px**。
       ⚠️ **2026-10-16 由 78px 加到 84px**：78px 是「零余量」（内容区恰好 66px），
       Windows 上够、手机字体下（PingFang / Roboto 的数字与连字符更宽）日期会溢出 1~3px，
       被右边 sticky 的「干员」列（`background:inherit`，不透明）盖住 ——
       这正是用户报的「实装时间显示不全」。加 6px（≈9%）余量后跨平台稳妥。 */
  check('统计表：干员列 84px、实装时间列 84px（真源 = OP_NAME_COL_W），都含余量',
    colName === OP_NAME_COL_W && colDate === 84, true);
  check('统计表：冻结「实装时间」「干员」两列（CSS sticky + 第 2 列 left 跟着第 1 列走）',
    /stat-tbl thead tr:first-child th:nth-child\(-n\+2\),[\s\S]{0,80}tbody td:nth-child\(-n\+2\)\{position:sticky\}/.test(cssAll)
    && cssLeft === colDate, true);
  /* ⚠️ 坑（2026-10-03）：统计表是**两行表头**，第二行的第 1、2 个 th 是「出率提升」组的
     「结束时间 / 距今天数」。定宽 / sticky 选择器若只写 `th:nth-child(1)` 而不限定
     `tr:first-child`，这两列会被误钉成前两列的宽度 → 同一张表里「出率提升」与
     「商店兑换」的同名子列宽度就不一样（曾出现 100/116 vs 78/74）。
     排查手法：量 `getBoundingClientRect().width`，**与前两列的钉死宽度撞号**就是它。 */
  check('统计表：前两列定宽只作用于表头第一行（不误伤第二行的子表头）',
    !/stat-tbl (?:th|td):nth-child\(/.test(cssAll)
    && /stat-tbl thead tr:first-child th:nth-child\(1\),[\s\S]{0,80}tbody td:nth-child\(1\)\{/.test(cssAll), true);
  check('统计表：冻结列用 background:inherit 保证不透明（依赖 tbody tr 有背景色）',
    /stat-tbl tbody tr\{background:#fff\}/.test(cssAll), true);

  /* ---------------- 首次UP间隔 · 表格版：冻结前两列（2026-10-16 用户要求） ----------------
     与统计表同一套手法、同样的「三处一致」约束：FirstUpTableView.vue 的 `<colgroup>` 是真源，
     main.css 的 width/min/max 与第 2 列 `left` 跟着它走。 */
  const fupCols = Array.from(fupTableSrc.matchAll(/<col style="width: (\d+)px"/g))
    .map((m) => Number(m[1]));
  const fupDateW = cssNum(/fup-tbl tbody td:nth-child\(1\)\{[\s\S]{0,70}?width:(\d+)px/);
  const fupLeft = cssNum(/fup-tbl tbody td:nth-child\(2\)\{[\s\S]{0,40}?left:(\d+)px/);
  check('表格版：前两列冻结（colgroup 定宽 + sticky + 第 2 列 left 跟着第 1 列走）',
    fupCols.length === 2 && fupCols[0] === 84 && fupCols[1] === OP_NAME_COL_W
    && fupDateW === fupCols[0] && fupLeft === fupCols[0]
    && /fup-tbl tbody td:nth-child\(-n\+2\)\{position:sticky;z-index:2;background:inherit\}/
      .test(cssAll), true);
  /* ⚠️ 表头那两格的 z-index 必须**显式**抬到 8，且选择器写到 `.floating` + `tr:first-child`：
     全局 `table.grid.floating thead tr:first-child th{z-index:6}` 的特异性是 (0,3,4)，
     只写 `thead th:nth-child(-n+2)`（(0,3,3)）会被它压过 → 横滚时「干员」表头被后面的
     表头列盖住、当场消失。统计表栽过同一个坑。 */
  check('表格版：表头冻结列 z-index 显式抬到 8（压过表头其余列）',
    /fup-tbl\.floating thead tr:first-child th:nth-child\(-n\+2\)\{z-index:8\}/.test(cssAll), true);
  /* 日期列与统计表同一个值 —— 两表并排看时列宽对齐，也让「零余量溢出」的坑不会在这边复发 */
  check('表格版：日期列定宽与统计表一致（84px，含余量）', fupCols[0] === colDate, true);

  /* ---------------- 干员名的自适应字号（2026-10-16 用户要求） ----------------
     干员列收窄（103 → 84px）后，**超字数的名字降字号塞进去**，而不是截断 / 撑换行 /
     溢出到邻列。口径与算法收口在 `lib/opNameFit.js`（纯函数）→ 这里直接真跑它。 */
  /* 2026-11-15 用户调参：半角按 0.25 格、内边距 12→4（`Mon3tr` 从 3 变 1.5；
     「凯尔希·思衡托」里的 `·` 码点 < 0x2e80，也算 0.25 → 6.25） */
  check('干员名宽度：半角字符按四分之一格算（`Mon3tr` 不该被当成 6 个汉字那么宽）',
    [opNameWidth('Mon3tr'), opNameWidth('凯尔希·思衡托'), opNameWidth('陈'), opNameWidth('')],
    [1.5, 6.25, 1, 0]);
  /* 超长名逐档降：常见名保常规字号；最长名要**降档**但**不低于下限**
     （2026-11-15 调参后它降到 12px 就够，不再一路降到 10） */
  check('干员名字号：常见长度保持常规字号，超长才逐档降，且不低于下限',
    [opNameFontSize('陈'), opNameFontSize('德·托莱多'), opNameFontSize('凯尔希·思衡托')],
    [OP_NAME_MAX_FS, OP_NAME_MAX_FS, 12]);
  /* ⚠️⚠️ 核心保证：拿**全部真实干员名**验算「一个都不会溢出内容区」——
     溢出的小尾巴会被右边相邻列的不透明背景盖住，等于用户看到的「名字显示不全」
     （2026-10-16 的「实装时间」列就是这么出事的，所以这条必须守死）。 */
  const allOpNames = Object.values(stats.store.operators).map((o) => o.scName).filter(Boolean);
  const nameUsable = OP_NAME_COL_W - OP_NAME_PAD;
  const nameOverflow = allOpNames
    .filter((n) => opNameWidth(n) * opNameFontSize(n) > nameUsable);
  check(`干员名字号：全部 ${allOpNames.length} 位真实干员名都装得下（不会溢出到邻列）`,
    nameOverflow.length, 0);
  check('干员名自适应字号：两个表格页都走 opNameStyle（不是写死字号）',
    /:style="opNameStyle\(r\.name\)"/.test(statSrc)
    && /:style="opNameStyle\(r\.name\)"/.test(fupTableSrc), true);
  /* ⚠️⚠️ 冻结列走 `background:inherit`，**前提是 `<tr>` 自己有背景色** ——
     全局只给了 `tbody tr:nth-child(even)`，奇数行没有 → inherit 拿到 transparent →
     横滚时后面的内容透出来叠在冻结列上（**奇数行重叠、偶数行完好**，辨识度很高）。
     统计表早有这两条，2026-10-16 给表格版加冻结列时漏抄，用户当场报了「文本重叠」。 */
  check('表格版：tbody tr 有显式背景色（冻结列 inherit 不透明的前提，否则奇数行重叠）',
    /fup-tbl tbody tr\{background:#fff\}/.test(cssAll)
    && /fup-tbl tbody tr:nth-child\(even\)\{background:#fcfdff\}/.test(cssAll), true);
  /* ---------------- 图片模式：长方形蒙版头像（用户 2026-10-03 指定） ----------------
     ⚠️ 这条规则**统计页与首次UP间隔 · 表格版共用**（选择器两段）。2026-10-09 起几何从
     `img.avt-rect` 挪到了外层 `.avt-img`（头像改由 `<AvatarImg>` 渲染：外层定位 + 里面
     真图 `.avt-real` / 首字占位层 `.avt-fallback` 两层重合），所以正则改成取 `.avt-img{`。
     五条硬约束都在 CSS 里守着，改坏了会立刻红：
     ① 宽 = 高 × 2（具体像素是用户手调的，别写死 → 只守比例契约）；
     ② **四边渐隐**：两层 `mask-image`（左右一层 + 上下二层）靠 `mask-composite: intersect`
        取交集，让头像**自身的 alpha** 在四条边渐入 → 硬边消失，且与行底色无关
        （行有白 / #fcfdff / #f7fbff 三种底，所以不能叠同色遮罩）；
     ③ `object-fit:cover` → 96×96 方形素材**不拉伸**（按 2:1 裁上下；现在写在内层 img 上）；
     ④ **绝对定位** → 头像不参与行高计算（统计页行高由干员格的占位行框决定；表格版由数字列决定）；
     ⑤ 统计页配套的 `img-mode` 那句给干员格补回 1lh 的行框高度（否则行高会掉 8px）。 */
  const rectCss = (cssAll.match(/\.avt-img,\s*table[\s\S]*?\}/) || [''])[0].replace(/\s+/g, '');
  /* ⚠️ 尺寸是用户手调的（2026-10-03 由 52×26 改到 68×34），所以**不写死像素**，
     只断言「宽 = 高 × 2」这条比例契约 —— 以后他再调尺寸也不会被误判成回归。 */
  const rectW = Number((rectCss.match(/[;{]width:(\d+(?:\.\d+)?)px/) || [])[1]);
  const rectH = Number((rectCss.match(/[;{]height:(\d+(?:\.\d+)?)px/) || [])[1]);
  /* ⚠️ 2026-11-22 用户把几何从 68×34（正好 2:1）调到 **81×30**（更宽更扁，横向多覆盖一点名字），
     「宽 = 高 × 2」这条契约**不再成立** → 改成只守「是横向长方形」（宽 > 高），
     它才是与卡池列表那个**方形** `.av` 区分开的真正意图；像素仍不写死。 */
  check(`统计页图片模式：长方形蒙版 = 横向长方形（当前 ${rectW} × ${rectH}，宽 > 高）`,
    Number.isFinite(rectW) && rectH > 0 && rectW > rectH, true);
  /* 蒙版：四边渐隐 = 左右 + 上下两层 linear-gradient 取交集。
     ⚠️ 同样**不写死像素**（用户连续微调过 5px → 左右 10px / 上下 2px）——只守结构契约：
     两层、方向分别是 `to right` / `to bottom`、四个停点是 `transparent 0 → #000 A → #000 calc(100% - A) → transparent 100%`
     （**两端偏移必须对称**）、且 `-webkit-` 值必须与标准值逐字符一致。
     mask 默认按 alpha 通道取用，`#000` 只是「不透明」的写法。 */
  const maskStd = (rectCss.match(/[^-]mask-image:([^;]+)/) || [])[1] || '';
  const maskWebkit = (rectCss.match(/-webkit-mask-image:([^;]+)/) || [])[1] || '';
  const grads = maskStd.match(/linear-gradient\([^()]*(?:\([^()]*\)[^()]*)*\)/g) || [];
  const parseGrad = (g) => { const [dir, ...stops] = g.slice('linear-gradient('.length, -1).split(','); return { dir, stops }; };
  /* 渐变里只允许出现「四停点、两端 transparent、不透明段左右对称」这一种形状，返回单侧偏移 */
  const fadeOffset = (g) => {
    if (!g || g.stops.length !== 4) return null;
    const [a, b, c, d] = g.stops;
    const m1 = b.match(/^#000(\d+(?:\.\d+)?)px$/);
    const m2 = c.match(/^#000calc\(100%-(\d+(?:\.\d+)?)px\)$/);
    return (a === 'transparent0' && d === 'transparent100%' && m1 && m2 && m1[1] === m2[1])
      ? Number(m1[1]) : null;
  };
  const gx = grads[0] ? parseGrad(grads[0]) : null;
  const gy = grads[1] ? parseGrad(grads[1]) : null;
  check('统计页图片模式：头像四边渐隐（左右 + 上下两层渐变，两端透明且偏移左右对称）',
    grads.length === 2 && gx && gy && gx.dir === 'toright' && gy.dir === 'tobottom'
    && fadeOffset(gx) > 0 && fadeOffset(gy) > 0, true);
  check('统计页图片模式：两层渐变用 mask-composite 取交集（兼容写法 source-in）+ 两前缀蒙版同值',
    maskStd !== '' && maskStd === maskWebkit
    && /mask-composite:intersect/.test(rectCss)
    && /-webkit-mask-composite:source-in/.test(rectCss), true);
  const rectImgCss = (cssAll.match(/\.avt-img img\{[\s\S]*?\}/) || [''])[0].replace(/\s+/g, '');
  check('统计页图片模式：头像不被拉伸（object-fit:cover）+ 绝对定位（不影响行高）',
    /object-fit:cover/.test(rectImgCss) && /position:absolute/.test(rectCss), true);
  /* ⚠️ 行高同样**不写死像素**（2026-10-16 是 35px，2026-11-22 用户调到 30px 配合更扁的头像）——
     守的是「统计表 + 首次UP表格版**共用同一条规则**」这个契约：两表分开写会走散。 */
  const rowH = (cssAll.match(
    /stat-tbl tbody td,\s*table\.grid\.fup-tbl tbody td\{\s*padding-top:0;padding-bottom:0;height:(\d+(?:\.\d+)?)px;\s*\}/,
  ) || [])[1];
  check(`统计页图片模式：行高由「两表统一」的一条规则钉死（当前 ${rowH}px，两表同值）`,
    Number(rowH) > 0, true);
  /* ⚠️ 冻结列表头的 z-index 必须**高于**分组表头，否则 DOM 靠后的「出率提升」会盖住「干员」。
     而全局 `table.grid.floating thead tr:first-child th`（特异性 0,3,4）会压过
     只写到 `.stat-tbl` 的规则 —— 所以选择器必须带上 .floating 与 tr。 */
  check('统计表：冻结列表头 z-index 高于分组表头（选择器要压过 .floating 那条）',
    /table\.grid\.stat-tbl\.floating thead tr:first-child th:nth-child\(-n\+2\)\{z-index:8\}/.test(cssAll), true);
  /* 排序按钮要填满容器：否则 .seg 的框比按钮总宽大出一截，hover/选中只覆盖按钮 */
  check('纵轴排序：按钮填满分段容器（不留不参变色的空白）',
    /\.seg\.mini\{flex:0 0 auto\}/.test(cssAll)
    && /\.seg\.mini button\{[^}]*width:60px/.test(cssAll), true);

  /* ---------------- 国际服：切服务器后各页面要能正常渲染 ----------------
     期望值一律从 metadata 派生（卡池数会随数据更新变）。 */
  const EN = banners.store.meta.servers.find((x) => x.id === 'en');
  check('国际服：metadata 里已启用（available）', EN?.available, true);
  if (EN?.available) {
    const enHome = await renderRoute('/', (s) => s.setServer('en'));
    check('国际服：当前服务器切到 en', enHome.store.server, 'en');
    check('国际服：卡池行数 = metadata.en.bannerCount + 中坚条数 + 其他寻访条数 + 网站自定义条数',
      count(enHome.html.slice(enHome.html.indexOf('<tbody>'), enHome.html.indexOf('</tbody>')), /<tr[\s>]/g),
      EN.bannerCount + claCount('en') + othCount('en') + customCount('en'));
    /* ⚠️ 国际服卡池的 `name` 现在也是**国服中文名**（英文名挪到 `enName`、本站暂不展示），
       所以这里不能再断言「渲染出英文卡池名」。 */
    check('国际服：卡池名已是国服中文名（只有 scName，`name` 已删）',
      enHome.store.banners.every((b) => !!b.scName && !('name' in b)), true);
    check('国际服：卡池列表渲染出卡池名',
      enHome.store.banners.slice(0, 8).every((b) => enHome.html.includes(b.scName)), true);
    check('国际服：英文名仍在数据里（enName 非空的都是纯 ASCII）',
      enHome.store.banners.filter((b) => b.enName).every((b) => /^[\x20-\x7e]+$/.test(b.enName)), true);

    const enStats = await renderRoute('/operators', (s) => s.setServer('en'));
    check('国际服：统计页四张表', count(enStats.html, /class="grid floating stat-tbl"/g), 4);
    check('国际服：统计页可见卡池数 = 开始日不晚于当天的卡池数',
      new RegExp(`可见卡池 ${visibleOf(enStats.store)} 个`).test(enStats.html), true);

    const enUp = await renderRoute('/up-history', (s) => s.setServer('en'));
    check('国际服：UP 历史页有画布容器', count(enUp.html, /class="tl-scroll"/g), 1);

    const enFup = await renderRoute('/first-up', (s) => s.setServer('en'));
    check('国际服：首次UP间隔页两个刻度条 + 两个滚动区',
      count(enFup.html, /ybar-l/g) + count(enFup.html, /chart-scroll/g), 4);
  }

  /* ---------------- 左栏：**只显示当前服务器**的「数据更新日」（纯展示） ----------------
     用户 2026-10-06 定：不再三服全列 —— 只列**当前服**那一行，中坚**单起一行**
     （它来源不同、口径不同：卡池来自 PRTS / wiki.gg / 金山，中坚来自官方解包）。
     国服 = generatedAt、国际服 = enGeneratedAt、繁中服 = tcGeneratedAt。
     ⚠️ 参考日期**不取**这几个日期，它一律是打开页面的当天。 */
  const UPD = {
    sc: META.generatedAt || '—',
    en: META.enGeneratedAt || '—',
    tc: META.tcGeneratedAt || '—',
  };
  const CLAD = {
    sc: banners.store.meta.cla?.sc?.generatedAt || '—',
    en: banners.store.meta.cla?.en?.generatedAt || '—',
    tc: banners.store.meta.cla?.tc?.generatedAt || '—',
  };
  /* 这一页是**默认服（国服）**的渲染结果 */
  check('左栏：只显示当前服的「数据更新日」= metadata.generatedAt',
    bh.includes(`国服数据更新 <b>${UPD.sc}</b>`), true);
  check('左栏：中坚**单起一行**（不再缩在括号里）',
    bh.includes(`中坚数据更新 <b>${CLAD.sc}</b>`) && !/（中坚 <b>/.test(bh), true);
  check('左栏：不再列出**其它服**的更新日',
    !bh.includes('国际服数据更新') && !bh.includes('繁中服数据更新'), true);
  /* 切服后这两行要跟着换（否则「只显示当前服」就退化成了「只显示国服」） */
  const enLeft = await renderRoute('/', (s) => s.setServer('en'));
  check('左栏：切到国际服后，那两行跟着变成国际服的',
    enLeft.html.includes(`国际服数据更新 <b>${UPD.en}</b>`)
    && enLeft.html.includes(`中坚数据更新 <b>${CLAD.en}</b>`)
    && !enLeft.html.includes('国服数据更新'), true);

  /* ---------------- 繁中服：切服务器后各页面要能正常渲染 ----------------
     数据来自本地人工表格（fetch-data-tc.mjs），期望值同样全部从 metadata 派生。 */
  const TC = banners.store.meta.servers.find((x) => x.id === 'tc');
  check('繁中服：metadata 里已启用（available）', TC?.available, true);
  if (TC?.available) {
    const tcHome = await renderRoute('/', (s) => s.setServer('tc'));
    const tcNames = tcHome.store.banners.map((b) => b.scName);
    check('繁中服：当前服务器切到 tc', tcHome.store.server, 'tc');
    /* ⚠️ 繁中服有 2 个「已公布但还没开始」的池子（最新到 10-22）—— 卡池列表的结束日期默认取
       数据上界，所以它们照常显示、行数 = bannerCount；只有**统计页**按参考日期过滤。 */
    check('繁中服：卡池行数 = metadata.tc.bannerCount + 中坚条数 + 其他寻访条数',
      count(tcHome.html.slice(tcHome.html.indexOf('<tbody>'), tcHome.html.indexOf('</tbody>')), /<tr[\s>]/g),
      TC.bannerCount + claCount('tc') + othCount('tc'));
    check('繁中服：序号类卡池名（常驻标准寻访 / 常驻中坚寻访 / 中坚甄选 / 联合行动…）',
      tcNames.some((n) => /^常驻标准寻访\d+$/.test(n))
      && tcNames.some((n) => /^常驻中坚寻访\d+$/.test(n))
      && tcNames.some((n) => /^中坚甄选\d+$/.test(n))
      && tcNames.some((n) => /^联合行动\d+$/.test(n)), true);
    check('繁中服：限定 / 单六 的池名取自国服（「复刻」也带过来）',
      tcNames.some((n) => /复刻|返场/.test(n)), true);
    check('繁中服：左栏署名是「自建卡池记录表」且不带外链',
      tcHome.html.includes('自建卡池记录表') && !/自建卡池记录表<\/a>/.test(tcHome.html), true);

    const tcStats = await renderRoute('/operators', (s) => s.setServer('tc'));
    check('繁中服：统计页四张表', count(tcStats.html, /class="grid floating stat-tbl"/g), 4);
    /* 繁中服表格里有 2 个「已公布但还没开始」的池子（最新到 10-22），
       所以可见卡池数会比 bannerCount 小 —— 按当天过滤后比。 */
    check('繁中服：统计页可见卡池数 = 开始日不晚于当天的卡池数',
      new RegExp(`可见卡池 ${visibleOf(tcStats.store)} 个`).test(tcStats.html), true);

    const tcUp = await renderRoute('/up-history', (s) => s.setServer('tc'));
    check('繁中服：UP 历史页有画布容器', count(tcUp.html, /class="tl-scroll"/g), 1);

    const tcFup = await renderRoute('/first-up', (s) => s.setServer('tc'));
    check('繁中服：首次UP间隔页两个刻度条 + 两个滚动区',
      count(tcFup.html, /ybar-l/g) + count(tcFup.html, /chart-scroll/g), 4);
  }

  /* ---------------- 跨服卡池对比（/cross-server，2026-11-04） ----------------
     这一页**不受服务器选择控制**（三服一起列），所以断言分三块：
     ① 结构（九列 / 行数 / 按钮换色数 / 缺服占位）—— 期望值全部从 store 派生，不写死；
     ② 右栏（类型白名单 / 国服日期范围 / UP 干员）；
     ③ 「切服务器后本页不变」—— 直接对两次 renderRoute 的结果对撞。

     ⚠️ 断言的 store 侧口径全在 `lib/crossServer.js`：`crossRows` 已筛已排，`crossEntries` 是全量。
        别在这里自己再算一遍（那就是两套口径，迟早走散）。 */
  {
    const cross = await renderRoute('/cross-server');
    const ch = cross.html;
    const CS = cross.store;
    const rows = CS.crossRows;
    const body = ch.slice(ch.indexOf('<tbody>'), ch.indexOf('</tbody>'));
    const head = ch.slice(ch.indexOf('<thead>'), ch.indexOf('</thead>'));
    /* ⚠️ `</aside>` 有两处（左栏导航也是 `<aside>`）—— 必须从 pane-cross **之后**找，
       否则切出来是空串（第一版就这么翻车的：左栏的 `</aside>` 在前面）。 */
    const paneStart = ch.indexOf('pane-cross');
    const pane = ch.slice(paneStart, ch.indexOf('</aside>', paneStart));
    const topbar = ch.slice(ch.indexOf('class="topbar"'), ch.indexOf('</header>'));
    const maxStart = rows.reduce((m, r) => (!m || r.scStart > m ? r.scStart : m), '');

    check('跨服页：三服按名称配对，行数 > 100（不是空页）', rows.length > 100, true);
    check('跨服页：表头九列', count(head, /<th[\s>]/g), 9);
    check('跨服页：九列列名逐个对得上',
      ['卡池名称', '类型', '国服开始日期', '国际服开始日期', '繁中服开始日期',
        'SC-EN时间差', 'SC-TC时间差', 'EN-TC时间差', '出率提升'].every((t) => head.includes(t)), true);
    check('跨服页：行数 = store.crossRows.length（派生）',
      count(body, /<tr[\s>]/g), rows.length);
    check('跨服页：默认按国服开始日期倒序（首行 = 最晚那期）', rows[0]?.scStart, maxStart);

    /* 排除口径（用户 2026-11-04 指定）：常驻标准 / 常驻中坚 / 单六寻访返场 */
    check('跨服页：排除了常驻标准 / 常驻中坚',
      rows.every((r) => r.type !== 'double' && r.type !== 'classic'), true);
    check('跨服页：排除了单六寻访的「返场」（复刻保留）',
      !rows.some((r) => Object.values(r.banners).some((b) => b?.rerunKind === '返场')), true);
    /* 自定义卡池（2026-11-27 用户加）：只在「计入统计」开关打开时才传进配对，
       关着必须传 null —— 否则默认口径会多出「自定义_」那些行。 */
    check('跨服页：`crossEntries` 只在 `customInStats` 打开时把自设传进配对',
      /buildCrossEntries\(s\.bannersByServer,\s*s\.customInStats\s*\?\s*s\.customByServer\s*:\s*null\)/
        .test(fs.readFileSync(path.join(ROOT, 'src/stores/site.js'), 'utf8')), true);

    /* 「出率提升」列：常态只有按钮；三服 6★ 名单不一致时**按钮换色**（`.diff`）。
       ⚠️ 2026-11-04 由「旁边挂 `≠`」改成换色 —— 断言从数 `.xup-ne` 改成数 `.xup.diff`，
          同时钉住「`≠` 已经彻底不出现」（否则哪天残留半截又会冒出来）。
       注意 SSR 会把 `:class` 排在静态 class 前面 → 实际是 `class="diff xup"`，只能按 token 判。 */
    /* ⚠️ 按 **class token** 精确匹配，别用正则 `\bxup\b` —— 单元格是 `class="xup-cell"`，
       `xup` 与 `-` 之间正好是词边界，一条正则会把每行的 td 也算进去（实测 154 行数成 308）。 */
    {
      const xupBtns = [...ch.matchAll(/class="([^"]*)"/g)]
        .map((m) => m[1].split(/\s+/).filter(Boolean))
        .filter((toks) => toks.includes('xup'));
      check('跨服页：每行一个「查看」按钮（常态不显示干员）', xupBtns.length, rows.length);
      check('跨服页：`≠` 已彻底删掉（改成按钮换色）',
        ch.includes('xup-ne') || ch.includes('>≠<'), false);
      check('跨服页：换色的按钮数 = 6★ 名单不一致的行数',
        xupBtns.filter((t) => t.includes('diff')).length,
        rows.filter((r) => r.up6Same === false).length);
      check('跨服页：换色没漏（那几类确实不一致）',
        xupBtns.some((t) => t.includes('diff')), true);
    }
    check('跨服页：缺服的行有 `—` 占位',
      count(body, /class="dash"/g) >= rows.filter((r) => r.servers.length < 3).length, true);

    /* ⭐ 图表版是**另一条并列路由** `/cross-server/chart`（2026-11-15 用户加）——
       与「首次UP间隔」同构（两条并列路由、右栏共用），只差左栏二级菜单里**表格在上**。
       option 构造在 `lib/crossChart.js`（纯函数），这里直接吃它。 */
    {
      check('跨服表格页：不内嵌图表（图表版是独立路由，别再塞回表格页）',
        !ch.includes('时差走势'), true);
      const chartPage = await renderRoute('/cross-server/chart');
      check('跨服图表页：渲染出「时差走势」+ 口径说明',
        chartPage.html.includes('时差走势') && chartPage.html.includes('横轴 = 国服开始日期'), true);
      check('跨服图表页：右栏仍是「筛选与日期范围」（与表格页共用 crossFilters）',
        /筛选与日期范围/.test(chartPage.html), true);

      /* 「额外显示仅国服存在的卡池」（2026-11-16 用户加）—— **表格版专用**，默认关。
         语义是**追加**：默认日期上界会把「只有国服有、且晚于上界」的那批切掉，勾上后补回来，
         其余行一条不少（不是「只显示它们」）。图表侧走 store 的 crossRowsForChart 忽略这一项。 */
      check('跨服表格页：右栏有「额外显示仅国服存在的卡池」，且默认不勾',
        /id="cs-show-sc"/.test(ch)
        && !/<input[^>]*id="cs-show-sc"[^>]*\schecked/.test(ch), true);
      check('跨服图表页：右栏没有这一项', !/cs-show-sc/.test(chartPage.html), true);

      const withExtra = await renderRoute('/cross-server', (s) => s.setCrossShowScOnly(true));
      check('跨服表格页：勾上后行数变多（把仅国服那批补进来，不是筛掉别的）',
        withExtra.store.crossRows.length > cross.store.crossRows.length, true);
      check('跨服表格页：补进来的行都是「只有国服」的',
        withExtra.store.crossRows.filter((r) => r.servers.length === 1)
          .every((r) => r.servers[0] === 'sc'), true);

      const forcedSc = await renderRoute('/cross-server/chart', (s) => s.setCrossShowScOnly(true));
      check('跨服图表页：表格页勾了「额外显示」也不影响图表取数（crossRowsForChart 忽略它）',
        forcedSc.store.crossRowsForChart.length === chartPage.store.crossRowsForChart.length, true);

      /* 纯函数口径：追加的只有 `servers === ['sc']` 的行，且它们豁免 `to` 上界 */
      {
        const lib = await vite.ssrLoadModule('/src/lib/crossServer.js');
        const cfx = [
          { name: '甲', type: 'single', servers: ['sc'], scStart: '2024-01-01' },
          { name: '乙', type: 'single', servers: ['sc', 'en'], scStart: '2024-02-01' },
          /* 丙：只有繁中、也晚于上界 —— **不该**被豁免（不是「仅国服」） */
          { name: '丙', type: 'single', servers: ['tc'], scStart: '2026-10-01' },
          { name: '丁', type: 'single', servers: ['en', 'tc'], scStart: '2024-04-01' },
          /* 戊：「国服上了、外服还没上」的典型，排在默认上界之后 */
          { name: '戊', type: 'single', servers: ['sc'], scStart: '2026-11-15' },
        ];
        const names = (f) => lib.crossRows(cfx, f, {}).map((r) => r.name).join(',');
        check('跨服筛选：showScOnly 默认关', lib.emptyCrossFilters().showScOnly, false);
        check('跨服筛选：不勾时上界照常切（晚于上界的全没了）',
          names({ to: '2024-05-01' }), '丁,乙,甲');
        check('跨服筛选：勾上后**追加**仅国服的行，原有行一条不少',
          names({ to: '2024-05-01', showScOnly: true }), '戊,丁,乙,甲');
        check('跨服筛选：只豁免「仅国服」—— 只有繁中且晚于上界的丙仍被切',
          names({ to: '2024-05-01', showScOnly: true }).includes('丙'), false);
        check('跨服筛选：丙本身没被删掉（放宽下界后仍在）',
          names({ from: '2026-01-01', showScOnly: true }), '戊,丙');
      }
      /* 左栏二级菜单的顺序（用户 2026-11-15 指定：**表格版在上、图表版在下**，与首次UP相反） */
      const navSrc = fs.readFileSync(path.join(ROOT, 'src/components/NavDrawer.vue'), 'utf8');
      const iCross = navSrc.indexOf('跨服卡池对比');
      check('左栏：跨服二级菜单「表格版」排在「图表版」之前',
        iCross > 0 && navSrc.indexOf('表格版', iCross) < navSrc.indexOf('图表版', iCross), true);

      const { crossChartOption, crossChartPoints } = await vite.ssrLoadModule('/src/lib/crossChart.js');
      const fx = [
        { name: '甲池', scStart: '2024-01-01', gapEnSc: 200, gapTcSc: 180 },
        { name: '乙池', scStart: '2023-06-01', gapEnSc: null, gapTcSc: 150 },
        { name: '丙池', scStart: null, gapEnSc: 100, gapTcSc: 90 },
      ];
      const pts = crossChartPoints(fx);
      check('跨服图：只收有国服开始日的行、按时间升序（缺国服的池不画）',
        `${pts.length}|${pts[0].scStart}|${pts[1].scStart}`, '2|2023-06-01|2024-01-01');
      const opt = crossChartOption(fx);
      check('跨服图：只有两条线，都是「相对国服」的差值（EN-TC 不进图）',
        opt.series.map((s) => s.name).join('|'), '国际服 − 国服|繁中服 − 国服');
      check('跨服图：横轴是时间轴；缺值的点给 null（给 0 会画出假的「同期」）',
        opt.xAxis.type === 'time' && opt.series[0].data[0][1] === null, true);
      check('跨服图：0 轴画虚线参照（负值 = 该服比国服早）',
        !!opt.series[0].markLine && opt.series[0].markLine.data[0].yAxis === 0, true);
    }

    /* 右栏 */
    check('跨服页：右栏标题 = 筛选与日期范围', pane.length > 0 && /筛选与日期范围/.test(ch), true);
    check('跨服页：右栏两个日期框填的是上下界（不是空框）',
      `${dateVal(ch, 'cs-from')}~${dateVal(ch, 'cs-to')}`,
      `${CS.crossBounds.min}~${CS.crossBounds.max}`);
    check('跨服页：结束日期封顶 = 最后一个「至少两服有数据」的卡池',
      new RegExp(`<input[^>]*id="cs-to"[^>]*max="${CS.crossBounds.max}"`).test(ch), true);
    /* 类型白名单：被排除的两类**连按钮都不该出现**（不是置灰） */
    check('跨服页：右栏类型按钮里没有被排除的两类',
      !pane.includes('常驻标准寻访') && !pane.includes('常驻中坚寻访'), true);
    check('跨服页：右栏类型按钮仍有其余类型（单六 / 联合行动 / 中坚甄选）',
      ['单六寻访', '联合行动', '中坚甄选'].every((t) => pane.includes(t)), true);
    check('跨服页：右栏有 UP 干员多选', /class="oppick"/.test(pane), true);

    /* 导航 / 顶栏 */
    check('跨服页：左栏导航项高亮', clsHas(btnClass(ch, '跨服卡池对比'), 'navitem', 'active'), true);
    check('跨服页：顶栏标题「跨服卡池对比」', topbar.includes('跨服卡池对比'), true);

    /* 别的页不该串到这套面板 */
    check('跨服页的右栏不会串到别的页（首次UP间隔 / 统计页都没有 cs-from）',
      !ph.includes('id="cs-from"') && !sh.includes('id="cs-from"'), true);

    /* ⭐ 核心：切服务器后本页**一行都不该变**（连表格 HTML 都一样）。
       ⚠️ 别比整页 HTML —— 左栏「数据更新日」两行本来就跟着服变（2055 那组断言钉着这个行为）。 */
    const crossEn = await renderRoute('/cross-server', (x) => x.setServer('en'));
    const tableOf = (h) => h.slice(h.indexOf('<table'), h.indexOf('</table>'));
    check('跨服页：切到国际服后表格逐字不变（与服务器选择无关）',
      tableOf(crossEn.html), tableOf(ch));
    check('跨服页：切服不重置它的筛选范围',
      `${crossEn.store.crossFilters.from}~${crossEn.store.crossFilters.to}`,
      `${CS.crossFilters.from}~${CS.crossFilters.to}`);

    /* 弹窗：页面里由 `v-if="openRow"` 控制（SSR 不渲染），所以**裸 SSR** 一份，接线另外读源码钉 */
    {
      const { default: UpDlg } = await vite.ssrLoadModule('/src/components/CrossServerUpDialog.vue');
      const fakeRow = {
        name: '测试池', type: 'joint', servers: ['sc', 'en'],
        banners: {
          sc: {
            startDate: '2026-01-01',
            upOperators: [
              { scCharName: '甲', rarity: 6, isLimited: true, isShop: false },
              { scCharName: '乙', rarity: 5, isLimited: false, isShop: true },
            ],
          },
          en: {
            startDate: '2026-02-11',
            upOperators: [{ scCharName: '甲', rarity: 6, isLimited: true, isShop: false }],
          },
          tc: null,
        },
        scStart: '2026-01-01', enStart: '2026-02-11', tcStart: null,
        gapEnSc: 41, gapTcSc: null, gapTcEn: null, up6Same: true, up5Same: null,
      };
      const dlg = createSSRApp(UpDlg, { row: fakeRow });
      const dh = await renderToString(dlg);
      check('跨服弹窗：标题栏那个按钮也叫「截图」（与表格统一文案）',
        /class="xup-shot"[^>]*>截图</.test(dh) && !/复制为图片/.test(dh), true);
      check('跨服弹窗：三栏并列（国服 / 国际服 / 繁中服）',
        count(dh, /class="xup-col"/g) === 3
        && ['sc', 'en', 'tc'].every((x) => dh.includes(`data-srv="${x}"`)), true);
      /* 夹具里 tc 没有这一期 → 那一栏只有空态文案，所以两段标题只出现 2×2 = 4 次 */
      check('跨服弹窗：有数据的栏各有 6★ / 5★ 两段（缺服的栏只给空态）',
        count(dh, /class="xup-sub"/g), 4);
      check('跨服弹窗：缺服的栏写「该服没有这一期卡池」',
        count(dh, /该服没有这一期卡池/g), 1, true);
      check('跨服弹窗：「限」「店」标记都画出来了（与卡池列表同款）',
        count(dh, /mk mk-lim/g) >= 1 && count(dh, /mk mk-shop/g) >= 1, true);

      /* ``差异对比`` 标记（2026-11-04 用户加）：默认不选，所以一格都不该有下划线 */
      check('跨服弹窗：默认就有「差异对比」那组按钮（国际服 / 繁中服，互斥）',
        dh.includes('差异对比') && count(dh, /class="seg"/g) === 1
        && /aria-label="差异对比"/.test(dh)
        && ['国际服', '繁中服'].every((t) => dh.includes(`>${t}</button>`)), true);
      check('跨服弹窗：默认不选任何一服 → 没有任何下划线标记',
        count(dh, /is-diff/g), 0);

      /* 选中态：**只能靠 `initialDiff` prop** 渲出来（弹窗内部是 ref，SSR 点不了按钮）。
         夹具里 sc = 甲(6★限) + 乙(5★店)、en = 甲 → 差集只有「乙」1 位。 */
      const dlgEn = await renderToString(createSSRApp(UpDlg, { row: fakeRow, initialDiff: 'en' }));
      /* 取带 `is-diff` 的那个标签、剥掉里面的 `<i>` 标记，看剩下的文字是不是「乙」——
         比写一条长正则稳（也不用管 SSR 把 `:class` 排在静态 class 前面这件事）。 */
      const diffTag = /class="[^"]*is-diff[^"]*"[^>]*>([\s\S]*?)<\/span>/.exec(dlgEn);
      /* 剥标签后会剩下「限 / 店」这些标记文字，一起剥掉，只留干员名 */
      const diffText = diffTag
        ? diffTag[1].replace(/<[^>]+>/g, '').replace(/^[限店]+/, '').trim()
        : '(没找到)';
      check('跨服弹窗：选「国际服」→ 下划线只落在差异干员「乙」上',
        `${count(dlgEn, /is-diff/g)}|${diffText}`, '1|乙');
      check('跨服弹窗：选中的那枚按钮是 on 态（另一枚不是）',
        count(dlgEn, /class="on"/g), 1);
      /* 2026-11-16 用户：六星 / 五星**分开列**，且给的是**席位数**（名字数 ÷ 2）而不是名字数。
         夹具里只有 5★ 差一位（sc 的「乙」）→ 6★ 0 席、5★ 1 席。 */
      check('跨服弹窗：选中时给出下划线说明，6★ / 5★ 席位分开列',
        dlgEn.includes('深蓝下划线')
        && dlgEn.includes('共 6★ 0 席 · 5★ 1 席'), true);
      /* 纯函数：按星级分开 + 席位数 = 名字数 ÷ 2（2026-11-16 用户口径） */
      {
        const lib = await vite.ssrLoadModule('/src/lib/crossServer.js');
        const row2 = {
          banners: {
            sc: {
              upOperators: [
                { scCharName: '甲', rarity: 6 }, { scCharName: '丙', rarity: 6 },
                { scCharName: '乙', rarity: 5 },
              ],
            },
            en: {
              upOperators: [{ scCharName: '甲', rarity: 6 }, { scCharName: '丁', rarity: 6 }],
            },
          },
        };
        const d = lib.upDiffByRarity(row2, 'en');
        check('跨服弹窗差异：按星级分开算（6★ 对称差 2 个名字 / 5★ 1 个）',
          `${d[6].size}|${d[5].size}`, '2|1');
        check('跨服弹窗差异：席位数 = 名字数 ÷ 2（2→1 席、1→1 席）',
          `${lib.diffSlots(d[6])}|${lib.diffSlots(d[5])}`, '1|1');
        check('跨服弹窗差异：两边都有的不算（甲 不在任何一档里）',
          d[6].has('甲') || d[5].has('甲'), false);
        check('跨服弹窗差异：upDiffNames 仍是不分星级的并集（3 个名字 → 画 3 条下划线）',
          lib.upDiffNames(row2, 'en').size, 3);
        check('跨服弹窗差异：没选服 / 选国服 → 两档都是空集',
          `${lib.upDiffByRarity(row2, null)[6].size}|${lib.upDiffByRarity(row2, 'sc')[5].size}`, '0|0');
      }

      /* 繁中服这一期没有 → 国服全体（甲、乙）都算差异，且只标国服那一栏 */
      const dlgTc = await renderToString(createSSRApp(UpDlg, { row: fakeRow, initialDiff: 'tc' }));
      check('跨服弹窗：对比的那一服没有这期 → 国服全体算差异（2 位）',
        count(dlgTc, /is-diff/g), 2);
      /* 接线：再次点击关闭 + 两枚互斥，都由「单值 + 三元」保证 */
      const dlgSrc = fs.readFileSync(path.join(ROOT, 'src/components/CrossServerUpDialog.vue'), 'utf8');
      check('跨服弹窗：再点同一枚 = 关掉、点另一枚 = 切过去（单值 + 三元）',
        /diffServer\.value === s \? null : s/.test(dlgSrc)
        && /CROSS_DIFF_SERVERS\.includes\(props\.initialDiff\)/.test(dlgSrc), true);
      const viewSrc = fs.readFileSync(path.join(ROOT, 'src/views/CrossServerView.vue'), 'utf8');
      check('跨服页：弹窗接线（v-if="openRow" + 关闭时清空）',
        /CrossServerUpDialog/.test(viewSrc) && /v-if="openRow"/.test(viewSrc)
        && /@open="openRow = \$event"/.test(viewSrc) && /@close="openRow = null"/.test(viewSrc), true);
    }
  }

  /* ---------------- 自定义卡池弹窗（单独 SSR 一遍） ----------------
     弹窗在页面里由 `v-if` 控制、**默认不渲染**（而且自设数据在浏览器本地、测试环境恒为空），
     所以上面五个页面的核对覆盖不到它。这里把它单独渲染出来：既验证模板本身能跑，
     也验证「已生效 / 已忽略」两段的划分（「已生效」= 三服去重后活下来的那些，2026-11-15 起跨服全列）。
     「已忽略 / 已自动删除」两段仍只看当前服。 */
  {
    const { default: Dialog } = await vite.ssrLoadModule('/src/components/CustomBannerDialog.vue');
    const app = createSSRApp(Dialog);
    const pinia = createPinia();
    app.use(pinia);
    const store = useSiteStore(pinia);
    await store.load();
    /* ⚠️ 夹具用 **v3 结构**（2026-10-19 起与 DB 同构）：
       卡池名是带前缀的 `scName`、干员列表是 `upOperators`、另有 `endDate`。 */
    const alive = {
      uid: 1, server: 'sc', scName: '自定义_常驻标准寻访0107', type: 'double',
      startDate: '2099-01-07', endDate: '2099-01-21',
      upOperators: [
        { scCharName: '甲', charId: null, rarity: 6, isLimited: false, isShop: false },
        { scCharName: '乙', charId: null, rarity: 6, isLimited: false, isShop: false },
        { scCharName: '丙', charId: null, rarity: 5, isLimited: false, isShop: false },
      ],
    };
    const eaten = {
      uid: 2, server: 'sc', scName: '自定义_被吃掉的', type: 'single',
      startDate: '2099-02-01', endDate: '2099-02-15', rerunKind: '首发', canRerun: true,
      upOperators: [
        { scCharName: '丁', charId: null, rarity: 6, isLimited: false, isShop: false },
      ],
    };
    /* 一条**单六**的已生效条目 —— 用来验列表行会把开启类型都标出来 */
    const singleAlive = {
      uid: 4, server: 'sc', scName: '自定义_戊池', type: 'single',
      startDate: '2099-03-01', endDate: '2099-03-15', rerunKind: '首发', canRerun: true,
      upOperators: [
        { scCharName: '戊', charId: null, rarity: 6, isLimited: false, isShop: false },
      ],
    };
    /* 一条**国际服**的已生效条目 —— 「已生效」从 2026-11-15 起是**三服合并**列表，
       要验跨服那行会带服务器标签、且「编辑」按钮置灰（只能删，避免把条目串到别的服）。 */
    const enAlive = {
      uid: 5, server: 'en', scName: '自定义_国际服池', type: 'single',
      startDate: '2099-04-01', endDate: '2099-04-15', rerunKind: '首发', canRerun: true,
      upOperators: [
        { scCharName: '己', charId: null, rarity: 6, isLimited: false, isShop: false },
      ],
    };
    /* 直接按形状塞进去（不必真去写本地存储）—— 这三个字段正是 loadData / _syncCustom 的产物 */
    store.customEntries = [alive, singleAlive, eaten, enAlive];
    store.customByServer = {
      sc: [{
        id: '2099-01-07_double_custom_0001', scName: '自定义_常驻标准寻访0107', type: 'double',
        startDate: '2099-01-07', endDate: '2099-01-21', upOperators: [], custom: true,
      }],
    };
    store.customActiveUids = { sc: [1, 4], en: [5] };
    store.customDropped = [
      { entry: eaten, banner: {}, hit: { id: 'w', scName: '某个已公布的池' }, gap: 2, server: 'sc' },
    ];
    /* 加载时**已被自动删除**的那段也要能渲出来（说一声「为什么不见了」） */
    store.customAutoRemoved = [
      { entry: { ...eaten, uid: 3 }, banner: {}, hit: { id: 'w2', scName: '已被公布的那个池' }, gap: 5, server: 'sc' },
    ];

    /* 「标准最晚 / 中坚最晚」两个快捷参考日（2026-10-29 用户加）的**口径**：
       它们读 store 的 `banners` = 当前统计口径 → **自定义池计不计入统计会改变这个日期**
       （用户特意强调）。这里正好有一个 endDate = 2099-01-21 的自设（type=double），
       开 / 关 `customInStats` 各读一次就能钉住。 */
    {
      const { latestEndDate } = await vite.ssrLoadModule('/src/lib/stats.js');
      const cats = ['标准寻访', '限定寻访'];
      const was = store.customInStats;
      store.customInStats = false;
      const offStd = store.stdLatestDate;
      const offMid = store.midLatestDate;
      const expStd = latestEndDate(store.publishedBanners, store.categories, cats);
      store.customInStats = true;
      const onStd = store.stdLatestDate;
      const onMid = store.midLatestDate;
      store.customInStats = was;
      check('「标准最晚」：不含自定义时 = 已公布卡池里标准/限定的最晚结束日',
        offStd, expStd);
      check('「标准最晚」：把自定义池计入统计后 → 变成自设的 2099-01-21',
        onStd, '2099-01-21');
      check('「中坚最晚」：只算中坚大类 → 不受「标准池」自设影响',
        onMid === offMid && !!offMid, true);
    }

    const html = await renderToString(app);

    check('自定义卡池弹窗：六个表单字段都在（**没有结束日期**，它是派生值）',
      ['寻访名字', '寻访类型', '开始时间', '六星', '五星', '进店'].every((k) => html.includes(k)),
      true);

    /* 序号与自动开始日（2026-11-03 用户定）：
       带序号的五类 → 名字 `自定义_<类型><序号>`、**只读**，序号 = 库里最新一期 + 1；
       常驻标准 / 常驻中坚 / 中坚甄选 → 开始日默认接上一期结束日（中坚两类共用一条链），**可改**。
       SSR 里点不了按钮，所以两头都验：① 渲染出来的默认表单就是算好的那两值；② 接线钉在源码上。 */
    {
      const lib = await vite.ssrLoadModule('/src/lib/customBanners.js');
      /* 用**同一份 store 数据**算期望值（含 SSR 夹具里那条 2099 的自设 double）——
         不写死「197 / 2026-11-05」那种会随数据变的数字。 */
      const pool = [
        ...store.publishedBanners,
        /* 网站自定义卡池也参与序号 / 开始日接续（2026-12-17 起） */
        ...(store.siteCustomByServer[store.server] || []),
        ...store.myActiveEntries,
      ];
      const expName = lib.NAME_PREFIX + lib.serialName('double', lib.nextSerial('double', pool));
      const expDate = lib.autoStartDate('double', pool);
      check('自定义卡池弹窗：名字按「库里该类型最新一期 + 1」生成（形如 自定义_常驻标准寻访197）',
        html.includes(expName), true);
      check('自定义卡池弹窗：开始日默认填上一期的结束日',
        html.includes(`value="${expDate}"`), true);
      const dlgSrc = fs.readFileSync(path.join(ROOT, 'src/components/CustomBannerDialog.vue'), 'utf8');
      check('自定义卡池弹窗：带序号的五类**不给名字输入框**（只读展示，走 .cbd-fixed）',
        /v-if="!autoNamed"/.test(dlgSrc)
        && /class="cbd-fixed"[^>]*>\{\{ fullName \}\}/.test(dlgSrc)
        && /const fullName = computed\(\(\) => NAME_PREFIX \+ stripPrefix\(form\.scName\)\)/.test(dlgSrc)
        && !/form\.scName\) \}\}<\/span>\s*<input/.test(dlgSrc), true);
      check('自定义卡池弹窗：自动算名字 / 日期的数据源 = 已公布 + 网站自定义 + **已生效**自设（连续加要接着走）',
        /const chain = computed\(\(\) => \[/.test(dlgSrc)
        && /\.\.\.site\.publishedBanners,/.test(dlgSrc)
        && /\.\.\.\(site\.siteCustomByServer\[site\.server\] \|\| \[\]\),/.test(dlgSrc)
        && /\.\.\.site\.myActiveEntries,/.test(dlgSrc)
        && /scName: hasSerial\(type\) \? serialName\(type, nextSerial\(type, chain\.value\)\) : ''/.test(dlgSrc)
        && /startDate: \(hasAutoStart\(type\) \? autoStartDate\(type, chain\.value\) : null\) \|\| today/.test(dlgSrc),
        true);
      check('自定义卡池弹窗：切类型时重算名字与开始日，但**编辑回填**时不重算（filling 守卫）',
        /watch\(\(\) => form\.type, \(t, prev\) => \{[\s\S]{0,120}if \(filling\) return;[\s\S]{0,400}nextSerial/
          .test(dlgSrc)
        && /if \(hasAutoStart\(t\)\) form\.startDate = autoStartDate\(t, chain\.value\) \|\| today;/.test(dlgSrc)
        && /else if \(hasAutoStart\(prev\)\) form\.startDate = today;/.test(dlgSrc)
        && /filling = true;[\s\S]{0,220}nextTick\(\(\) => \{ filling = false; \}\)/.test(dlgSrc), true);
      check('自定义卡池弹窗：开始日虽然自动填，但**没有禁用**（用户明确「允许手动再调整」）',
        !/:disabled="[^"]*(startDate|hasAutoStart)/.test(dlgSrc), true);
      check('自定义卡池弹窗：只读那一格有样式（与输入框同高，不占额外一行）',
        /\.cbd-form \.cbd-fixed\{[\s\S]{0,220}height:34px/.test(cssAll), true);
    }
    /* 「卡池开启类型」= DB 的 `rerunKind`（2026-10-19 加）—— **只在单六寻访下渲染**，
       默认表单是 `double`，所以这里应该**看不到**它；渲染条件读源码钉住。 */
    check('自定义卡池弹窗：「卡池开启类型」默认不显示（只有单六寻访才有这个概念）',
      !html.includes('卡池开启类型'), true);
    {
      const dlgSrc = fs.readFileSync(path.join(ROOT, 'src/components/CustomBannerDialog.vue'), 'utf8');
      check('自定义卡池弹窗：开启类型下拉接在 `form.rerunKind` 上，且限定 `form.type === \'single\'`',
        /v-if="form\.type === 'single'"/.test(dlgSrc)
        && /v-model="form\.rerunKind"/.test(dlgSrc)
        && /v-for="k in RERUN_KINDS"/.test(dlgSrc), true);
      check('自定义卡池弹窗：canRerun **既不显示、也不给输入框**（纯自动推导写进条目）',
        !/v-model="form\.canRerun"/.test(dlgSrc)
        && !/canRerun/.test(html), true);
    }
    check('自定义卡池弹窗：列表行用的是条目自带的 `endDate`（不再每次重算开始日+14）',
      html.includes('2099-01-07 ~ 2099-01-21'), true);
    check('自定义卡池弹窗：列表行标出开启类型（单六那条显示「·首发」）',
      html.includes('·首发'), true);
    check('自定义卡池弹窗：三个干员多选（六星 / 五星 / 进店）都在',
      count(html, /class="oppick"/g), 3);
    /* 「进店」在**没有进店的类型**下**灰掉不可编辑**（2026-10-24 由「隐藏」改来，用户要求）。
       SSR 无法交互切换类型 → 把「何时灰、怎么灰」钉在源码上。
       ⚠️ 判据必须是 lib 的 `hasShop()`，模板里**不许**手写 `type === 'double' || …`。 */
    {
      const dlgSrc = fs.readFileSync(path.join(ROOT, 'src/components/CustomBannerDialog.vue'), 'utf8');
      check('自定义卡池弹窗：「进店」在非两种常驻寻访时**灰掉不可编辑**（不是隐藏；判据走 hasShop）',
        /:disabled="!hasShop\(form\.type\)"/.test(dlgSrc)
        && !/v-if="hasShop\(form\.type\)"/.test(dlgSrc)
        && /hasShop,/.test(dlgSrc)
        && !/form\.type === 'double'\s*\|\|/.test(dlgSrc), true);
      check('自定义卡池弹窗：切到「没有进店」的类型时清空 form.shop（灰掉的 chip 不能留在那儿）',
        /watch\(\(\) => form\.type[\s\S]{0,160}form\.shop = \[\]/.test(dlgSrc), true);
      const pickerSrc = fs.readFileSync(path.join(ROOT, 'src/components/OpPicker.vue'), 'utf8');
      check('干员多选：搜索别名带繁中名（tcName，2026-12-23 用户要求）',
        /return op \? \[op\.enName, op\.jpName, op\.tcName\] : \[\]/.test(pickerSrc), true);
      check('干员多选：支持 `disabled`（输入框 disabled / 不加不删 / 不加载拼音 / 灰显样式）',
        /disabled: \{ type: Boolean, default: false \}/.test(pickerSrc)
        && /:disabled="disabled"/.test(pickerSrc)
        && /if \(props\.disabled\) return;/.test(pickerSrc)
        && /\.oppick\.is-disabled input/.test(cssAll), true);
      /* 「批量粘贴」（2026-10-24）：粘一串名字 → 按星级分到六星 / 五星两栏，**追加**进现有选择。
         归类与去重的口径全在 lib 的 `distributeOps()` / `mergeOps()`（verify-data 里逐条断言），
         这里只钉接线。 */
      check('自定义卡池弹窗：有「批量粘贴」输入框 + 填入按钮，并对空输入置灰',
        /批量粘贴/.test(html) && /placeholder="例如 老鲤/.test(html)
        && /:disabled="!pasteText\.trim\(\)"/.test(dlgSrc), true);
      check('自定义卡池弹窗：粘贴走 lib 的 distributeOps + mergeOps（**追加**去重，不动进店）',
        /distributeOps\(txt, \(n\) => site\.operators\[n\]\?\.rarity \?\? null,\s*\(n\) => resolveOpName\(n, site\.operators\)\)/.test(dlgSrc)
        && /mergeOps, nextSerial, resolveOpName, serialName,[\s\S]{0,40}stripPrefix/.test(dlgSrc)
        && /form\.star6 = mergeOps\(form\.star6, six\);[\s\S]{0,90}form\.star5 = mergeOps\(form\.star5, five\);/.test(dlgSrc)
        && (dlgSrc.match(/form\.shop = \[\]/g) || []).length === 1
        && /未识别/.test(dlgSrc), true);
      check('自定义卡池弹窗：六星 / 五星的「清空」按钮**常驻**、用 `.btn`（与「填入」同款），空时置灰',
        /class="btn" type="button" :disabled="!form\.star6\.length"[\s\S]{0,150}clearOps\('star6'\)/.test(dlgSrc)
        && /class="btn" type="button" :disabled="!form\.star5\.length"[\s\S]{0,150}clearOps\('star5'\)/.test(dlgSrc)
        && !/cbd-clear/.test(dlgSrc) && !/\.cbd-clear\{/.test(cssAll)
        && /\.cbd-oprow\{/.test(cssAll), true);
      /* 名字那一行要能容下 4 个字段（名字 / 类型 / 开启类型 / 开始时间）：
         弹窗内容宽 706px，4 列时每列 (706 − 3×10) / 4 = 169px。
         ⚠️ 原来是 `auto-fit minmax(200px,1fr)`（只排 3 列），选单六时第 4 个字段被挤到
            第二行（用户 2026-10-24 报的）；也不能只把 min 调小 —— `.cbd-wide` 跨 `1 / -1`
            会让空轨道不折叠、3 个字段时右边留白。所以按字段数显式给列数（`.top4`）。 */
      check('自定义卡池弹窗：名字那一行 3 列 / 单六 4 列（.cbd-form/.top4），窄屏回到 2 列',
        /\.cbd-form\{display:grid;grid-template-columns:repeat\(3,minmax\(0,1fr\)\)/.test(cssAll)
        && /\.cbd-form\.top4\{grid-template-columns:repeat\(4,minmax\(0,1fr\)\)\}/.test(cssAll)
        && /\.cbd-form,\.cbd-form\.top4\{grid-template-columns:repeat\(2,minmax\(0,1fr\)\)\}/.test(cssAll)
        && /:class="\{ top4: form\.type === 'single' \}"/.test(dlgSrc), true);
    }
    check('自定义卡池弹窗：结束日期**没有输入框**，只把「结束 <日期>」写在开始时间那一行',
      count(html, /readonly/g) === 0
      && /title="结束时间 = 开始时间 \+ 14 天"/.test(html)
      && /\.cbd-lhd \.cbd-endnote\{[^}]*white-space:nowrap/.test(cssAll),
      true);
    /* 2026-10-30：名字框的 placeholder 直接写「自动生成的名字」本身，
       不再在表单下面单起一行「将自动命名为「…」」。 */
    check('自定义卡池弹窗：名字框 placeholder = 自动生成的名字本身（不再单起一行说明）',
      /:placeholder="namePlaceholder"/.test(
        fs.readFileSync(path.join(ROOT, 'src/components/CustomBannerDialog.vue'), 'utf8'),
      )
      && !/将自动命名为/.test(html), true);
    /* ⚠️ 2026-11-03 用户精简了说明，措辞从「归属服务器跟随当前浏览的服」改成
       「当前自定义面板所在服务器：<服名>」—— 断言跟着走，但仍要钉住**没有服务器下拉**。 */
    check('自定义卡池弹窗：不带服务器选择（只写出当前服，不能改）',
      html.includes('当前自定义面板所在服务器') && html.includes(store.serverMeta.label)
      && !/name="server"/.test(html), true);
    /* 「已生效」自 2026-11-15 起是**三服合并**列表（用户要求跨服全列出 + 每行打服务器标签）：
       夹具里 sc 两条生效、en 一条生效 → 标题应写「全部服务器 3 个」，且跨服那行带标签、编辑置灰。 */
    check('自定义卡池弹窗：「已生效」跨三服全列出（国服 2 + 国际服 1）',
      html.includes('已生效（全部服务器 3 个）'), true);
    check('自定义卡池弹窗：跨服条目带服务器标签 + 编辑按钮置灰（只能删）',
      html.includes('自定义_国际服池') && html.includes('class="svr"')
      && html.includes('切到该服务器后可编辑'), true);
    check('自定义卡池弹窗：「已忽略」写明撞上了谁 + 差几天',
      html.includes('已忽略') && html.includes('某个已公布的池') && html.includes('相差 2 天'), true);
    check('自定义卡池弹窗：「已自动删除」单列一段（告知「为什么不见了」）+ 提示下次会自动清理',
      html.includes('已自动删除（1 条') && html.includes('已被公布的那个池')
      && html.includes('下次打开页面会自动删除'), true);
    check('自定义卡池弹窗：底部是「编辑 JSON…」**按钮**（编辑框另开窗，不在主窗里）',
      count(html, /class="cbd-json/g) === 0
      && count(html, /type="file"/g) === 0
      && html.includes('编辑 JSON…'), true);
    /* 「复制为表格」2026-12-17 加：在「编辑 JSON…」**右边**，把三服已生效的自设复制成 TSV。
       数据口径在 lib 的 `customTableRows()`（verify-data 里逐列断言），这里只钉按钮位置与接线。 */
    check('自定义卡池弹窗：「编辑 JSON…」右边有「复制为表格」（TSV，粘进金山文档）',
      /编辑 JSON…<\/button>[\s\S]{0,260}复制为表格/.test(html), true);
    const dlgSrc = fs.readFileSync(path.join(ROOT, 'src/components/CustomBannerDialog.vue'), 'utf8');
    check('自定义卡池弹窗：复制为表格走 lib 的 customTableRows + toTSV + copyText',
      /copyText\(toTSV\(customTableRows\(myList\.value/.test(dlgSrc), true);
    /* 「复制为表格（含网站）」2026-12-23 加：紧挨在「复制为表格」右边，
       把本地已生效自设 + 网站自定义卡池（三服）一起导出成同一张 TSV。 */
    check('自定义卡池弹窗：「复制为表格」右边有「复制为表格（含网站）」',
      /复制为表格<\/button>[\s\S]{0,320}复制为表格（含网站）<\/button>/.test(html), true);
    check('自定义卡池弹窗：含网站按钮走 lib 的 siteCustomEntries + customTableRows + toTSV + copyText',
      /copyText\(toTSV\(customTableRows\(\[\.\.\.mine, \.\.\.web\]/.test(dlgSrc)
      && /siteCustomEntries\(site\.siteCustomByServer/.test(dlgSrc), true);
    check('自定义卡池弹窗：含网站按钮没数据时置灰（本地 + 网站都为空才 disabled）',
      /:disabled="!myList\.length && !siteList\.length"[\s\S]{0,260}@click="copyTableWithSite"/.test(dlgSrc), true);
    /* 日英名（2026-12-24 用户要求）：
       · 全站干员名的悬停 title 显示日文名 / 英文名（各页面的断言在下面「干员名悬停提示」一节）；
       · 下拉选项里**直接把日英名写出来**仅限自定义卡池弹窗的干员筛选（`show-alias`）。 */
    {
      const pickerSrc = fs.readFileSync(path.join(ROOT, 'src/components/OpPicker.vue'), 'utf8');
      const fdSrc = fs.readFileSync(path.join(ROOT, 'src/components/FilterDrawer.vue'), 'utf8');
      check('自定义卡池弹窗：三个干员多选都开了 `show-alias`（下拉选项写日文名 / 英文名）',
        count(dlgSrc, /<OpPicker/g) === 3 && count(dlgSrc, /show-alias/g) === 3, true);
      check('干员多选：日英名只在 `showAlias` 时写进下拉选项（右栏干员筛选不传 → 仅限自定义卡池窗口）',
        /showAlias: \{ type: Boolean, default: false \}/.test(pickerSrc)
        && /v-if="showAlias && it\.alias" class="opsug-alias"/.test(pickerSrc)
        && /alias: opAlias\(site\.operators\[n\]\)/.test(pickerSrc)
        && !/show-alias|showAlias/.test(fdSrc), true);
      check('干员多选：下拉选项的日英名有配套样式（`.opsug-alias` 灰色小字）',
        /\.opsug-item > \.opsug-alias\{[^}]*font-size:11px/.test(cssAll), true);
    }
    check('自定义卡池弹窗：没开子窗时不渲染它（`showJson` 默认 false）',
      !/cbd-mask-top/.test(html), true);

    /* JSON 编辑框背后的 `replaceCustom` —— 顺手验语义：**整体覆盖**（不是追加），
       非法的逐条跳过而不是整批失败。⚠️ 放在最后：它会改 store，而 `html` 已经是快照。 */
    check('JSON 编辑框：坏 JSON → 不应用、报错（不抛）',
      store.replaceCustom('{oops').ok, false);
    const jsonRes = store.replaceCustom(JSON.stringify({
      version: 1,
      banners: [
        /* 合法：`double` 的**进店硬校验**是「恰好 1 六星 + 1 五星」→ 两边都得对上 */
        {
          server: 'sc', name: '', type: 'double', startDate: '2099-03-01',
          star6: ['玛恩纳'], star5: ['德克萨斯'], shop: ['玛恩纳', '德克萨斯'],
        },
        /* 非法：限定池不在白名单 6 个里 → 跳过这条，但不影响上一条 */
        {
          server: 'sc', name: '', type: 'limcel', startDate: '2099-03-01',
          star6: ['陈'], star5: [], shop: [],
        },
      ],
    }));
    check('JSON 编辑框：合法的应用、非法的跳过（覆盖而非追加）',
      jsonRes.ok && jsonRes.count === 1 && jsonRes.skipped.length === 1, true);
    check('JSON 编辑框：应用后 uid 重编为 1 起（免得框里带的 uid 撞车）',
      store.customEntries.length === 1 && store.customEntries[0].uid === 1, true);
    /* ⚠️ 2026-11-03 用户把说明里那行「标 / 中」图例删掉了（精简文案），所以这里**不能再数
       `optag` 的个数**（那个图例是弹窗里唯一能 SSR 出来的标记 —— 候选要输入才出现）。
       ⚠️ 2026-11-17 起标记**收进 `OpPicker` 自己算**（`midTag` + 星级），调用方不再传 `tagOf`。 */
    const opSrc3 = fs.readFileSync(path.join(ROOT, 'src/components/OpPicker.vue'), 'utf8');
    check('自定义卡池弹窗：不再自己传「标 / 中」（标记已收进 OpPicker，全站统一）',
      !/tag-of=/.test(
        fs.readFileSync(path.join(ROOT, 'src/components/CustomBannerDialog.vue'), 'utf8'),
      )
      && !/function tagOf/.test(
        fs.readFileSync(path.join(ROOT, 'src/components/CustomBannerDialog.vue'), 'utf8'),
      )
      && /midTag\(site\.excludeDateOf\(op\), site\.today\)/.test(opSrc3)
      && count(html, /class="optag/g) === 0, true);
  }

  /* ---------------- JSON 编辑**子窗**（也是单独 SSR 一遍） ----------------
     它在主弹窗里由 `showJson` 控制、默认不渲染，上面的核对覆盖不到。
     用户 2026-10-06 定：编辑框**别挤在主弹窗里**，点了按钮再弹一个窗。 */
  {
    const { default: JsonDlg } = await vite.ssrLoadModule('/src/components/CustomJsonDialog.vue');
    const app = createSSRApp(JsonDlg);
    const pinia = createPinia();
    app.use(pinia);
    const st = useSiteStore(pinia);
    await st.load();
    const html = await renderToString(app);

    check('JSON 子窗：大编辑框在、三个按钮（应用 / 放弃修改 / 关闭）都在',
      count(html, /class="cbd-json cbd-json-big"/g) === 1
      && html.includes('应用') && html.includes('放弃修改') && html.includes('关闭'), true);
    check('JSON 子窗：编辑框里预填了当前自设（`serialize` 的 `{ version, exportedAt, banners }`）',
      html.includes('version') && html.includes('exportedAt') && html.includes('banners'), true);
    check('JSON 子窗：叠在主弹窗**之上**（`.cbd-mask-top`，z-index 90 > 主弹窗 80）',
      /class="cbd-mask cbd-mask-top"/.test(html), true);
    /* 2026-10-30 用户要求：JSON 编辑这里要写「各服有哪些类型的自设、各几个」。
       这个 store 里没有自设 → 三个服都显示「无」（类型计数与 `exportCustom()` 同源）。 */
    check('JSON 子窗：写清**各服**有哪些类型的自设、各几个',
      /框里现在有：[\s\S]{0,60}国服 无/.test(plain(html))
      && /国服 无[\s\S]{0,20}国际服 无[\s\S]{0,20}繁中服 无/.test(plain(html)), true);
    /* ⚠️ 弹窗的遮罩必须压在**顶栏（70）与左右抽屉（75）之上** —— 否则宽屏下弹窗居中、
       左边会钻进左栏底下被切掉、顶部压着顶栏（2026-10-24 实测 1184px 宽时标题第一个字被盖住）。 */
    const zOf = (sel) => Number(
      (cssAll.match(new RegExp(`${sel.replace(/\./g, '\\.')}\\{[^}]*z-index:(\\d+)`)) || [])[1],
    );
    check('自定义卡池弹窗：遮罩层级高过顶栏（70）/ 抽屉（75），JSON 子窗再高一层',
      zOf('.cbd-mask') > 75 && zOf('.cbd-mask-top') > zOf('.cbd-mask'), true);
    check('JSON 子窗：讲清了「应用」是**整体覆盖**（不是追加）',
      /整体覆盖/.test(html), true);
  }

  /* ---------------- 干员多选的「标 / 中」+ 星级标记 ----------------
     用户 2026-10-06 定：名字**前面**标一个字，表示该干员**此刻**属标准还是中坚寻访；
     2026-11-17 又要求**全站所有选择框**都加上星级（★6 / ★5），且顺序是「标/中 → ★星级 → 名字」。
     ⚠️ 标记现在由 `OpPicker` 自己算（读 store），所以这里必须挂 pinia 并 `load()` 才有数据。 */
  {
    const { default: OpPicker } = await vite.ssrLoadModule('/src/components/OpPicker.vue');
    const { midTag } = await vite.ssrLoadModule('/src/lib/customBanners.js');
    const app = createSSRApp(OpPicker, {
      modelValue: ['陈', '玛恩纳'],
      pool: ['陈', '玛恩纳'],
    });
    const pinia = createPinia();
    app.use(pinia);
    const stOp = useSiteStore(pinia);
    await stOp.load();
    const html = await renderToString(app);
    /* 期望的标记串用 store 现算（不写死谁标谁中、谁几星 —— 那会随数据变） */
    /* ⚠️ Vue 的 SSR 会把**动态** class 排在静态 class 前面（`class="mid optag"`），
       所以别按固定顺序拼字符串 —— 用前瞻确认类名里含哪个词即可。 */
    const marksRe = (n) => {
      const op = stOp.operators[n];
      const mid = midTag(stOp.classicDateOf(op), stOp.today);
      const cls = mid === '中' ? 'mid' : 'std';
      return new RegExp(`<em class="(?=[^"]*\\b${cls}\\b)[^"]*"[^>]*>${mid}</em>`
        + `<em class="(?=[^"]*\\brar-${op.rarity}\\b)[^"]*"[^>]*>★${op.rarity}</em>${n}`);
    };
    check('干员多选：标记画在名字**前面**，且顺序是「标/中 → ★星级 → 名字」',
      marksRe('陈').test(html) && marksRe('玛恩纳').test(html), true);
    check('干员多选：星级标签就是「★ + 星级数字」（六星不写成 6★）',
      /class="(?=[^"]*\brar-6\b)[^"]*">★6</.test(html), true);
    check('干员多选：输入框外面包了 `.opbox`（浮层的定位基准）',
      count(html, /class="opbox"/g), 1);

    /* 候选列表必须是**浮层**（不占流）—— 否则打字时它会撑高容器、选完又缩回去，
       整个弹窗 / 抽屉跟着跳（2026-10-06 用户要求改掉）。
       ⚠️ SSR 渲不出（`q` 为空时 `v-if` 为假）→ 只能读 CSS 源码钉住这条契约。 */
    check('干员多选：候选列表是**绝对定位浮层**，且下方放不下时能向上弹',
      /\.opbox > \.opsug\{[^}]*position:absolute/.test(cssAll)
      && /\.opbox > \.opsug\.up\{[^}]*bottom:calc\(100% \+ 4px\)/.test(cssAll), true);
    /* 2026-11-17：右栏那处手写浮层**收编进 OpPicker** 了（原来两处各写一遍，~50 行重复），
       所以现在只该有**一份**实现 —— 这里顺带守住「别再往 FilterDrawer 里塞第二份」。 */
    check('干员多选：弹窗与右栏筛选两处共用同一个 OpPicker（右栏不再有手写浮层）',
      /class="opbox"/.test(fs.readFileSync(path.join(ROOT, 'src/components/OpPicker.vue'), 'utf8'))
      && /<OpPicker/.test(fs.readFileSync(path.join(ROOT, 'src/components/FilterDrawer.vue'), 'utf8'))
      && !/ref="opBoxEl"/.test(fs.readFileSync(path.join(ROOT, 'src/components/FilterDrawer.vue'), 'utf8')),
      true);
  }

  /* ---------------- 表格「复制」按钮：剪贴板格式（2026-10-11） ----------------
     用户要求：出率提升记录 + 首次UP间隔·表格版的**每个表格**加一个「复制」按钮，
     复制后可在 Excel 里粘贴为表格 → 走 TSV（单元格 Tab 分隔、行 CRLF）。
     按钮**个数**在上面按页面数过了；这里把**格式**真跑一遍钉死。
     ⚠️ 复制的数据是从视图数据算的（不读 DOM）—— 那种「读源码钉契约」的部分在下面几行。 */
  {
    const { toTSV } = await vite.ssrLoadModule('/src/lib/clipboard.js');
    const j = (s) => JSON.stringify(s);   // 直接打印原文会被 tab / CRLF 搅乱，转义后好看
    check('复制：行用 CRLF、单元格之间一个 Tab（Excel「粘贴为表格」就是这个格式）',
      j(toTSV([['a', 'b'], [1, 2]])), j('a\tb\r\n1\t2'));
    check('复制：单元格里的 Tab / 换行会被压成空格（否则粘出来整张表错位）',
      j(toTSV([['a\tb', 'c\nd']])), j('a b\tc d'));
    check('复制：null / undefined → 空串（不会变成字面的 "null"）',
      j(toTSV([[null, undefined, '—']])), j('\t\t—'));
    check('复制：空表 / 空行不抛异常', j(toTSV([])) + j(toTSV([[]])), j('') + j(''));

    const statSrc = fs.readFileSync(path.join(ROOT, 'src/views/StatsView.vue'), 'utf8');
    const fupTblSrc = fs.readFileSync(path.join(ROOT, 'src/views/FirstUpTableView.vue'), 'utf8');
    check('复制：按钮与数据同在视图层（标题行由视图渲染，数据也在视图算好）',
      /import \{ statCopyRows \} from '\.\.\/lib\/tableCopy\.js'/.test(statSrc)
      && /import \{ firstUpCopyRows \} from '\.\.\/lib\/tableCopy\.js'/.test(fupTblSrc), true);

    /* 拼表口径（`lib/tableCopy.js`）：**真跑一遍**，把表头与「显示口径」钉死 */
    const { statCopyRows, firstUpCopyRows } = await vite.ssrLoadModule('/src/lib/tableCopy.js');
    const REF = '2026-10-11';
    const ban = (startDate, endDate) => ({ startDate, endDate });
    const mid = {
      name: '甲', releaseDate: '2020-01-01',
      upAll: [ban('2026-09-01', '2026-09-15')],   // 已结束 → 天数 = 27
      upMid: [ban('2026-09-01', '2026-09-15')], upStd: [],
      shopAll: [ban('2026-10-01', '2026-10-20')], // 进行中 → 「进行中」
      shopMid: [ban('2026-10-01', '2026-10-20')], shopStd: [],
    };
    const midRows = statCopyRows([mid], { split: true, refDate: REF });
    check('复制：统计表（中坚）表头 = 两层表头并成一行（组名 + 列名）',
      j(midRows[0]), j(['实装时间', '干员',
        '出率提升 结束时间', '出率提升 距今天数', '出率提升 总次数', '出率提升 中坚次数', '出率提升 标准次数',
        '商店兑换 结束时间', '商店兑换 距今天数', '商店兑换 总次数', '商店兑换 中坚次数', '商店兑换 标准次数']));
    check('复制：统计表数据行照**显示口径**（已结束 → 天数；进行中 → 「进行中」）',
      j(midRows[1]), j(['2020-01-01', '甲', '2026-09-15', 27, 1, 1, 0, '2026-10-20', '进行中', 1, 1, 0]));
    check('复制：标准表只有 8 列（次数不拆成总/中坚/标准）',
      statCopyRows([mid], { refDate: REF })[0].length, 8);
    const blank = { name: '乙', releaseDate: null, upAll: [], upMid: [], upStd: [], shopAll: [], shopMid: [], shopStd: [] };
    check('复制：没有任何记录 → 实装时间 / 结束时间 / 天数都给 —、次数给 0',
      j(statCopyRows([blank], { refDate: REF })[1]), j(['—', '乙', '—', '—', 0, '—', '—', 0]));

    const fRows = firstUpCopyRows([{
      name: '丙', releaseDate: '2019-04-30', firstDate: '2019-04-30',
      firstBanner: '常驻标准寻访1', gap: null, sinceRelease: 0, count: 9,
    }], { word: '进店' });
    check('复制：表格版表头跟着统计模式换词，组内第一位 → 距上行 = —',
      j(fRows[0]) + '|' + j(fRows[1]), j(['实装日', '干员', '首次进店日', '所在卡池', '距上行', '距实装', '累计数'])
      + '|' + j(['2019-04-30', '丙', '2019-04-30', '常驻标准寻访1', '—', 0, 9]));
    check('复制：切换统计模式后表头跟着变（首次轮换日）',
      firstUpCopyRows([], { word: '轮换' })[0][2], '首次轮换日');
  }

  /* ---------------- 「中坚寻访只看中坚」（2026-10-14） ----------------
     用户要求：加一个选项，勾选后**中坚干员**只显示「中坚寻访里的上次 up 和进店」；
     若从未在中坚 UP 过，则从**迁入中坚寻访**那天起算距今天数。
     拍板的三条：结束时间显示 `—`、中坚 = 大类（含甄选、仍受另一个开关控制）、**次数列不变**。
     ⚠️ 这里**真跑** `viewEndInfo()` 钉行为；组件 / store 的接线只能读源码。
     天数用实测真值（老鲤：全口径 2026-01-29 → 259 天；迁入 2026-03-26 → 203 天）。 */
  {
    const j = (v) => JSON.stringify(v);
    const { viewEndInfo, statMetric } = await vite.ssrLoadModule('/src/lib/stats.js');
    const ban = (startDate, endDate) => ({ startDate, endDate });
    const REF = '2026-10-14';
    /* 典型：迁入中坚后**一次都没轮过** —— upAll 里只剩他还在标准寻访时的老记录 */
    const never = {
      everMid: true, classicDate: '2026-03-26',
      upAll: [ban('2026-01-15', '2026-01-29')], upMid: [], upStd: [ban('2026-01-15', '2026-01-29')],
      shopAll: [ban('2026-01-15', '2026-01-29')], shopMid: [], shopStd: [ban('2026-01-15', '2026-01-29')],
    };
    check('只看中坚：开关**关**时与以前一字不差（走 upAll）',
      j([viewEndInfo(never, 'up', REF, false).end, viewEndInfo(never, 'up', REF, false).days,
        viewEndInfo(never, 'up', REF, false).fromClassic]),
      j(['2026-01-29', 259, false]));
    check('只看中坚：开关**开** + 从未在中坚 UP → 结束时间 `—`、天数自**迁入中坚寻访**起算',
      j([viewEndInfo(never, 'up', REF, true).end, viewEndInfo(never, 'up', REF, true).days,
        viewEndInfo(never, 'up', REF, true).fromClassic]),
      j([null, 203, true]));
    check('只看中坚：商店兑换同一套口径（也自迁入日起算）',
      j([viewEndInfo(never, 'shop', REF, true).end, viewEndInfo(never, 'shop', REF, true).days]),
      j([null, 203]));
    /* 有中坚记录时：改看 upMid / shopMid（与「中坚次数」列同一个口径） */
    const hasMid = { ...never, upMid: [ban('2026-09-01', '2026-09-15')], shopMid: [] };
    check('只看中坚：有中坚记录 → 改按**中坚记录**算（不再是 upAll 的老日期）',
      j([viewEndInfo(hasMid, 'up', REF, true).end, viewEndInfo(hasMid, 'up', REF, true).days,
        viewEndInfo(hasMid, 'up', REF, true).fromClassic]),
      j(['2026-09-15', 30, false]));
    check('只看中坚：进店列各自独立（有中坚 UP、但没在中坚进过店 → 仍自迁入日起算）',
      j([viewEndInfo(hasMid, 'shop', REF, true).end, viewEndInfo(hasMid, 'shop', REF, true).days]),
      j([null, 203]));
    check('只看中坚：进行中的中坚池照常显示「进行中」（不是天数）',
      viewEndInfo({ ...never, upMid: [ban('2026-10-01', '2026-10-20')] }, 'up', REF, true).live, true);
    /* 非中坚干员 / 缺迁入日 / 迁入日在参考日之后 —— 三种边界 */
    check('只看中坚：**非中坚干员**不受影响（仍走 upAll）',
      j([viewEndInfo({ ...never, everMid: false }, 'up', REF, true).days,
        viewEndInfo({ ...never, everMid: false }, 'up', REF, true).fromClassic]),
      j([259, false]));
    check('只看中坚：缺「迁入中坚寻访」日 → 给无数据（显示 —），不做无基准的猜测',
      viewEndInfo({ ...never, classicDate: null }, 'up', REF, true).days, null);
    /* ⚠️ 2026-10-31 改口径：参考日期在迁入**之前**时，他当时还在标准寻访 ——
       「只看中坚」不该把标准记录也套成中坚口径（否则这一行显示「—」，
       与他那时确实在标准池里有记录相矛盾）。所以退回标准口径，与开关关着时一致。 */
    check('只看中坚：迁入日**晚于参考日期**（回看到迁入之前）→ 退回标准口径，不是「—」',
      j([viewEndInfo({ ...never, classicDate: '2027-01-01' }, 'up', REF, true).days,
        viewEndInfo({ ...never, classicDate: '2027-01-01' }, 'up', REF, true).fromClassic,
        viewEndInfo({ ...never, classicDate: '2027-01-01' }, 'up', REF, false).days]),
      j([259, false, 259]));
    /* 排序必须与显示同口径，否则「按距今天数排」会和屏幕上的数字对不上 */
    check('只看中坚：排序跟着切口径（upDays 259 → 203、upEnd 有值 → 空值排最后）',
      j([statMetric(never, 'upDays', REF, true), statMetric(never, 'upEnd', REF, true),
        statMetric(never, 'upDays', REF, false)]),
      j([203, '0000', 259]));

    /* ---- 接线（读源码）---- */
    const statsLib = fs.readFileSync(path.join(ROOT, 'src/lib/stats.js'), 'utf8');
    const statTblSrc = fs.readFileSync(path.join(ROOT, 'src/components/StatTable.vue'), 'utf8');
    const storeSrc = fs.readFileSync(path.join(ROOT, 'src/stores/site.js'), 'utf8');
    const drawerSrc = fs.readFileSync(path.join(ROOT, 'src/components/FilterDrawer.vue'), 'utf8');
    const copySrc = fs.readFileSync(path.join(ROOT, 'src/lib/tableCopy.js'), 'utf8');
    const statsViewSrc = fs.readFileSync(path.join(ROOT, 'src/views/StatsView.vue'), 'utf8');
    check('只看中坚：computeStats 收 `classicDateOf` / `excludeDateOf`，两个日期都挂到行上',
      /classicDateOf = \(\) => null/.test(statsLib)
      && /excludeDateOf = \(\) => null/.test(statsLib)
      && /classicDate: classicDateOf\(op\)/.test(statsLib)
      && /excludeDate: excludeDateOf\(op\)/.test(statsLib), true);
    check('只看中坚：分组切点用「离开标准寻访日」`excludeDate`（不是入池日 `classicDate`）',
      /const ex = row\.excludeDate \|\| null/.test(statsLib), true);
    check('只看中坚：表格用 `viewEndInfo`（不是裸 `endInfo`）算那两组列',
      /import \{ viewEndInfo \} from '\.\.\/lib\/stats\.js'/.test(statTblSrc)
      && !/import \{ endInfo \}/.test(statTblSrc)
      && /viewEndInfo\(r, 'up', refDate\.value, midOnly\.value\)/.test(statTblSrc), true);
    check('只看中坚：从未轮过的那些行挂了 tooltip（说清楚天数是自入池日算的）',
      /fromClassic \? fromClassicTitle\(r\) : null/.test(statTblSrc)
      && /自进入中坚寻访（\$\{r\.classicDate\}）起算/.test(statTblSrc), true);
    check('只看中坚：store 有 `statMidOnly` 开关 + `setStatMidOnly`，并把两个日期传给 computeStats',
      /statMidOnly: false/.test(storeSrc) && /setStatMidOnly\(on\)/.test(storeSrc)
      && /classicDateOf: this\.classicDateOf/.test(storeSrc)
      && /excludeDateOf: this\.excludeDateOf/.test(storeSrc), true);
    check('只看中坚：**排序**也吃到 `statMidOnly`（否则排序与显示会对不上）',
      /s\.statSort\[`\$\{rarity\}-\$\{isMid \? 'mid' : 'std'\}`\],\n\s+refDate,\n\s+s\.statMidOnly,/.test(storeSrc), true);
    check('只看中坚：右栏有那个复选框（挨着「中坚甄选计入出率提升」）',
      /中坚寻访只看中坚/.test(drawerSrc) && /site\.setStatMidOnly\(\$event\.target\.checked\)/.test(drawerSrc), true);
    check('只看中坚：**复制**出来的也用同一口径（tableCopy 走 viewEndInfo + 收 midOnly）',
      /viewEndInfo\(r, 'up', refDate, midOnly\)/.test(copySrc) && /midOnly = false/.test(copySrc)
      && /statCopyRows\(g\['6-mid'\], \{ split: true, refDate, midOnly, merge \}\)/.test(statsViewSrc), true);
    check('只看中坚：**次数列不跟着变**（模板里仍读 upAll / upMid / upStd 三个长度）',
      /\{\{ r\.upAll\.length \}\}/.test(statTblSrc) && /\{\{ r\.upMid\.length \}\}/.test(statTblSrc), true);

    /* ---- 结束时间的悬停气泡（2026-11-22 用户加）----
       鼠标移到结束时间上 → 气泡显示「卡池名 + 时间范围」。数据靠 `viewEndInfo().banner`
       （= `endInfo` 里那个「最晚结束」的卡池对象），所以气泡与格子日期必然同源。 */
    check('结束时间气泡：两个结束时间格都挂 hover，取的是 viewEndInfo 的 banner',
      /@mouseenter="showTip\(\$event, r\.up\.banner, r\.name\)"/.test(statTblSrc)
      && /@mouseenter="showTip\(\$event, r\.shop\.banner, r\.name\)"/.test(statTblSrc)
      && /@mouseleave="hideTip"/.test(statTblSrc), true);
    /* ---- 干员 UP 情况（2026-11-22 用户追加）----
       气泡第三块按星级列出该卡池 UP 了谁（限 / 店 标记与表格同口径），
       并把**当前这一行的干员**标成 .cur（5 个名字里得看出哪个是自己）。 */
    check('结束时间气泡：UP 名单按星级分组渲染（endtip-ops / row / rar / op）',
      /class="endtip-ops"/.test(statTblSrc)
      && /v-for="g in tip\.groups"/.test(statTblSrc)
      && /class="endtip-rar">\{\{ g\.rarity \}\}★/.test(statTblSrc)
      && /v-for="o in g\.ops"/.test(statTblSrc), true);
    check('结束时间气泡：当前行干员高亮（o.name === tip.op → .cur）',
      /:class="\{ cur: o\.name === tip\.op \}"/.test(statTblSrc), true);
    check('结束时间气泡：「限 / 店」标记复用全站 .mk（与卡池列表同款）',
      /class="mk mk-lim">限</.test(statTblSrc) && /class="mk mk-shop">店</.test(statTblSrc), true);
    check('结束时间气泡：UP 名单为空时不渲染那一块（v-if 卡 groups.length）',
      /v-if="tip\.groups\.length"/.test(statTblSrc), true);
    check('结束时间气泡：变宽后 left 要 clamp 进视口（否则窄屏左右被切）',
      /const half = Math\.min\(160, Math\.max\(0, window\.innerWidth \/ 2 - 8\)\)/.test(statTblSrc)
      && /Math\.min\(Math\.max\(r\.left \+ r\.width \/ 2, half\), window\.innerWidth - half\)/.test(statTblSrc),
      true);
    check('结束时间气泡：样式给了宽度上限与 UP 行换行（不再整块 nowrap）',
      /\.endtip\{[^}]*max-width:320px/.test(cssAll)
      && /\.endtip-row\{[^}]*flex-wrap:wrap/.test(cssAll)
      && /\.endtip-op\.cur\{/.test(cssAll)
      && !/\.endtip\{[^}]*white-space:nowrap/.test(cssAll), true);
    check('结束时间气泡：内容是「卡池名 + 起止日期」两行',
      /class="endtip-name">\{\{ tip\.name \}\}/.test(statTblSrc)
      && /class="endtip-range">\{\{ tip\.from \}\} ~ \{\{ tip\.to \}\}/.test(statTblSrc), true);
    check('结束时间气泡：没有卡池（`banner` 为 null）时不弹，退回原来的 title',
      /if \(!b \|\| !b\.scName\) return;/.test(statTblSrc)
      && /fromClassic \? fromClassicTitle\(r\) : null/.test(statTblSrc), true);
    /* 气泡默认不渲染（只在 mouseenter 后出现）—— SSR 出来的 HTML 里不该有 .endtip */
    check('结束时间气泡：SSR 默认不渲染（悬停才出现）',
      count(sh, /class="endtip/g), 0);
    check('结束时间气泡：position:fixed + pointer-events:none（否则被 .tbl-scroll 的 overflow 裁掉 / 鼠标闪）',
      /\.endtip\{[^}]*position:fixed/.test(cssAll) && /\.endtip\{[^}]*pointer-events:none/.test(cssAll), true);
  }

  /* 排序方向：用户 2026-11-16 ——「距今天数」第一次点就要从大到小（等得最久的排最前） */
  {
    const { nextStatSort } = await vite.ssrLoadModule('/src/lib/banners.js');
    check('统计页排序：距今天数第一次点就是从大到小',
      `${nextStatSort(undefined, 'upDays').dir}|${nextStatSort(undefined, 'shopDays').dir}`, 'desc|desc');
    check('统计页排序：其它列仍默认升序，再点一次才反过来',
      [nextStatSort(undefined, 'name').dir,
        nextStatSort({ key: 'name', dir: 'asc' }, 'name').dir,
        nextStatSort({ key: 'upDays', dir: 'desc' }, 'upDays').dir].join('|'), 'asc|desc|asc');
  }

  /* ---------------- 干员 UP 预测（/predictions，2026-12-18） ----------------
     预测文件**不在首屏加载**（见 `lib/predictions.js` 的 `loadPredictionFile`）——
     渲染前在 mutate 里 await 一次，模拟「进入页面后单独取数」。
     ⚠️ 数据条数随每日重算变化，期望值一律从 `store.predictions` 现算，不写死。 */
  {
    const pred = await renderRoute('/predictions', async (s) => { await s.loadPredictions('sc'); });
    const ph = pred.html;
    const payload = pred.store.predictions;
    const items = payload?.items || {};

    check('预测页：拿到当前服的预测产物（meta + items）',
      !!payload && pred.store.predictionTotal > 0, true);
    check('预测页：左栏导航条目「干员UP预测」高亮',
      clsHas(btnClass(ph, '干员UP预测'), 'navitem', 'active'), true);
    check('预测页：中间列出全部干员（每人一张卡片）',
      count(ph, /class="pred-op"/g), pred.store.predictionTotal);
    /* 限定干员**照常显示**（2026-12-19 用户恢复）：产物里有、列表里也有、卡片带「限定干员」徽章，
       只是三条时点为空（弹窗显示 `—`，见后面的弹窗断言）。 */
    /* items 的键 = charId（2026-12-23 起），行名靠干员表反查回 scName */
    const opByChar = Object.fromEntries(
      Object.values(pred.store.operators).map((o) => [o.charId, o]));
    const limitedNames = Object.entries(items)
      .filter(([k, v]) => opByChar[k]?.isLimited || v.op_type === '限定干员')
      .map(([k]) => opByChar[k]?.scName || k);
    check('预测产物：限定干员已重新入库（数量与干员表一致）',
      limitedNames.length,
      Object.values(pred.store.operators).filter((o) => o.isLimited && items[o.charId]).length);
    check('预测页：限定干员出现在列表里（卡片 + 限定徽章）',
      limitedNames.length > 0
        && limitedNames.every((n) => ph.includes(`>${n}</span>`))
        && count(ph, /class="c-lim badge cat pred-op-type"/g) >= limitedNames.length, true);
    check('预测页：限定干员的总数 / 候选池里也有（不按 isLimited 筛）',
      limitedNames.every((n) => pred.store.predictionOpPool.includes(n)), true);
    /* 卡片上的类型胶囊只显示短文案：标准 / 中坚 / 限定（去掉「干员」）—— 仅显示层，
       数据里的 op_type 原值不动；弹窗仍显示完整 op_type。 */
    check('预测页：卡片类型胶囊显示短文案（标准 / 中坚 / 限定），不带「干员」',
      !/>标准干员<\/span>/.test(ph) && !/>中坚干员<\/span>/.test(ph)
        && !/>限定干员<\/span>/.test(ph)
        && ph.includes('>标准</span>') && limitedNames.length > 0 && ph.includes('>限定</span>'), true);
    check('预测数据：op_type 原值保持完整（仍以「干员」结尾）',
      Object.values(items).every((x) => !x.op_type || x.op_type.endsWith('干员')), true);
    /* 卡片副标题：类型胶囊**固定显示完整名称**，不折叠成圆点、也不用省略号（2026-12-19 用户返工）；
       窄屏放不下时靠 flex-wrap 让胶囊整体换行、卡片自然变高。 */
    check('预测页：副标题固定显示完整类型胶囊（不折叠成圆点，每张卡片仍有一个徽章）',
      !ph.includes('pred-op-type-dot')
        && count(ph, /class="[^"]*pred-op-type"/g), pred.store.predictionTotal);
    check('预测页：副标题不再用省略号，改用 flex-wrap 换行（不用容器查询）',
      /\.pred-op-meta\{[^}]*flex-wrap:wrap/.test(cssAll)
        && !/\.pred-op-meta\{[^}]*text-overflow:ellipsis/.test(cssAll)
        && !/\.pred-op-meta\{[^}]*container-type/.test(cssAll)
        && !cssAll.includes('pred-op-type-dot')
        && !cssAll.includes('@container predmeta')
        && !cssAll.includes('--pred-type-h'), true);
    /* 简洁模式（默认）不显示头像，头像位换成名字首字（2026-12-19 用户要求） */
    check('预测页：简洁模式不显示头像，头像位是名字首字',
      count(ph, /class="pred-init"/g) === pred.store.predictionTotal && !/pred-av/.test(ph), true);
    const pic = await renderRoute('/predictions', async (s) => {
      await s.loadPredictions('sc');
      s.setAvatarMode('image');
    });
    check('预测页：图片模式仍显示头像（不出现首字占位）',
      count(pic.html, /class="pred-av avt-real"/g) === pred.store.predictionTotal
        && !pic.html.includes('pred-init'), true);
    /* 卡片右上角实装年月（2026-12-26 用户加）：本服实装日 YYYY-MM-DD → 显示 YYYY-MM；
       没有实装日就空着（仍是同一个空 span，不写 — / 占位字）。 */
    const { releaseYearMonth } = await vite.ssrLoadModule('/src/lib/predictions.js');
    check('实装年月：取 YYYY-MM，无日期给空串',
      releaseYearMonth('2020-05-01') === '2020-05'
        && releaseYearMonth('') === '' && releaseYearMonth(null) === '', true);
    check('预测页：每张卡片右上角有实装年月（有日期显示 YYYY-MM）',
      count(ph, /class="pred-rel"/g) === pred.store.predictionTotal
        && pred.store.predictionRows.every((r) => {
          const m = releaseYearMonth(r.release);
          const title = r.release ? ` title="实装 ${r.release}"` : '';
          return ph.includes(`<span class="pred-rel"${title}>${m}</span>`);
        }), true);
    check('预测页：实装年月在名字那一行靠右（不挤占副标题，类型胶囊不换行）',
      /\.pred-op-top\{[^}]*display:flex/.test(cssAll)
        && /\.pred-rel\{[^}]*flex:0 0 auto[^}]*white-space:nowrap/.test(cssAll)
        && /class="pred-op-top"[\s\S]*class="pred-op-name"[\s\S]*class="pred-rel"/.test(ph), true);
    check('预测页：标题旁写明预测基准日（meta.asOf）',
      ph.includes('预测基准日') && ph.includes(payload.meta.asOf), true);
    check('预测页：弹窗默认不渲染（点开才出现）', count(ph, /class="cbd-mask"/g), 0);

    /* 排序（用户 2026-12-19 定）：**已实装在前**（实装日升序）→ **未实装整批在末尾**
       → 星级（6 先 5）→ 职业固定序 → 拼音。
       期望值不从 rows 自己推（那等于自证），而是拿**原始字段**重算一遍比较。 */
    const { pinyinSortKey } = await vite.ssrLoadModule('/src/lib/opSearch.js');
    const profRank = ['先锋', '重装', '狙击', '术师', '医疗', '辅助', '特种', '近卫'];
    const relOf = (r) => pred.store.operators[r.name]?.[`${pred.store.server}ReleaseDate`] || '';
    const scRelOf = (r) => pred.store.operators[r.name]?.scReleaseDate || '';
    const relGroup = (r) => (relOf(r) && relOf(r) <= pred.store.today ? 0 : 1);
    const pr = (p) => {
      const i = profRank.indexOf(p);
      return i < 0 ? profRank.length : i;
    };
    const cmpStr = (a, b) => (a === b ? 0 : !a ? 1 : !b ? -1 : a < b ? -1 : 1);
    /* 组内日期键：已实装用**本服**实装日，未实装用**国服**实装日（两组先分组，绝不混比）
       同一实装日里限定在前、再星级 → 职业 → 拼音。 */
    const dateKey = (r) => (relGroup(r) === 0 ? relOf(r) : scRelOf(r));
    const limRank = (r) => (pred.store.operators[r.name]?.isLimited ? 0 : 1);
    const cmp = (a, b) => ((relGroup(a) - relGroup(b))
      || cmpStr(dateKey(a), dateKey(b))
      || (limRank(a) - limRank(b))
      || (b.rarity - a.rarity)
      || (pr(a.profession) - pr(b.profession))
      || cmpStr(pinyinSortKey(a.name), pinyinSortKey(b.name)));
    const sorted = pred.store.predictionRows;
    check('预测页：拼音键已就位（不是退化成名字本身）',
      pinyinSortKey('银灰') !== '银灰', true);
    check('预测页：排序 = 已实装（本服实装日升序）→ 未实装垫底（国服实装日升序）→ 限定在前 → 星级 → 职业序 → 拼音',
      sorted.every((r, i) => !i || cmp(sorted[i - 1], r) <= 0), true);
    /* 「同一实装日里限定排在标准前面」：真实数据里的同日限定 + 常驻（国服 2026-08-01 那批） */
    const sameDayGap = sorted.some((r, i) => i
      && dateKey(sorted[i - 1]) === dateKey(r)
      && limRank(sorted[i - 1]) < limRank(r));
    check('预测页：同日限定排在标准前面（国服 2026-08-01 那批有限定 + 常驻）',
      sameDayGap, true);

    /* 未实装的干员**照常显示**（2026-12-19 用户放开）：整批排在末尾，
       弹窗里模型给的 `next_up` 就是「尚未实装（预计 … 实装）」的推算文案。 */
    check('预测页（国服）：条数 = 产物条数（限定、未实装都在内）',
      pred.store.predictionRows.length, Object.keys(items).length);

    const enPage = await renderRoute('/predictions', async (s) => {
      s.setServer('en');
      await s.loadPredictions('en');
    });
    const enStore = enPage.store;
    const enItems = enStore.predictions?.items || {};
    const enRows = enStore.predictionRows;
    const enRel = (r) => enStore.operators[r.name]?.enReleaseDate || '';
    check('预测页（国际服）：未实装干员也显示（条数 = 产物条数）',
      enRows.length > 0 && enRows.length === Object.keys(enItems).length, true);
    check('预测页（国际服）：卡片数与总数同口径',
      count(enPage.html, /class="pred-op"/g), enStore.predictionTotal);
    check('预测页（国际服）：未实装干员整批排在末尾（实装日为空 / 晚于今天）',
      (() => {
        const first = enRows.findIndex((r) => {
          const d = enRel(r);
          return !d || d > enStore.today;
        });
        return first < 0 || enRows.slice(first).every((r) => {
          const d = enRel(r);
          return !d || d > enStore.today;
        });
      })(), true);
    const enUnrel = enRows.filter((r) => {
      const d = enRel(r);
      return !d || d > enStore.today;
    });
    /* 组内只用**国服键**：国服实装日必须非降（外服日期不参与，混比会让次序跳来跳去） */
    const scRelOfEn = (r) => enStore.operators[r.name]?.scReleaseDate || '';
    check('预测页（国际服）：未实装组内按国服实装日升序（不与外服日期混比）',
      enUnrel.length > 0
        && enUnrel.every((r, i) => !i || scRelOfEn(enUnrel[i - 1]) <= scRelOfEn(r)), true);
    const enLimRank = (r) => (enStore.operators[r.name]?.isLimited ? 0 : 1);
    check('预测页（国际服）：未实装组同日限定排在标准前（且确有同日样本）',
      enUnrel.every((r, i) => !i || scRelOfEn(enUnrel[i - 1]) !== scRelOfEn(r)
        || enLimRank(enUnrel[i - 1]) <= enLimRank(r))
      && enUnrel.some((r, i) => i && scRelOfEn(enUnrel[i - 1]) === scRelOfEn(r)
        && enLimRank(enUnrel[i - 1]) < enLimRank(r)), true);
    check('预测产物（国际服）：未实装样本的 next_up 是「尚未实装…」推算文案',
      enUnrel.length > 0 && enUnrel.every((r) => !r.pred.next_up
        || r.pred.next_up.includes('尚未实装')), true);
    /* 没有本服实装日 → 卡片右上角那一格留空（空 span，不显示 —）。 */
    const enNoRel = enRows.filter((r) => !r.release).length;
    check('预测页（国际服）：没有本服实装日的干员实装年月留空',
      enNoRel > 0
        && count(enPage.html, /<span class="pred-rel"><\/span>/g) === enNoRel, true);

    const six = await renderRoute('/predictions', async (s) => {
      await s.loadPredictions('sc');
      s.setPredRarity(6);
    });
    check('预测页：星级筛选 = 六星',
      count(six.html, /class="pred-op"/g),
      pred.store.predictionOpPool.filter((n) => pred.store.operators[n]
        && items[pred.store.operators[n].charId]?.rarity === 6).length);
    check('预测页：星级筛选项齐全（全部 / 六星 / 五星）',
      /全部<\/button>.*六星<\/button>.*五星<\/button>/s.test(six.html), true);

    const nurse = await renderRoute('/predictions', async (s) => {
      await s.loadPredictions('sc');
      s.setPredProfessions(['医疗']);
    });
    check('预测页：职业筛选（医疗）',
      count(nurse.html, /class="pred-op"/g),
      pred.store.predictionOpPool.filter((n) => pred.store.operators[n]?.profession === '医疗').length);

    /* 右栏「隐藏限定干员」（2026-12-26 用户加）：勾上后限定干员整张卡不显示；
       只是列表过滤：分母仍用全量，职业选项 / 干员候选池口径不变。 */
    const noLim = await renderRoute('/predictions', async (s) => {
      await s.loadPredictions('sc');
      s.setPredHideLimited(true);
    });
    check('预测页（隐藏限定）：限定卡整张不显示，其余干员仍在',
      count(noLim.html, /class="pred-op"/g), Object.keys(items).length - limitedNames.length);
    check('预测页（隐藏限定）：网格里没有限定徽章 / 没有任何限定干员名出现',
      count(noLim.html, /class="c-lim badge cat pred-op-type"/g) === 0
        && limitedNames.every((n) => !noLim.html.includes(`>${n}</span>`)), true);
    check('预测页（隐藏限定）：分母 / 职业选项 / 干员候选池口径都不变',
      noLim.store.predictionTotal === pred.store.predictionTotal
        && noLim.store.predictionOpPool.length === pred.store.predictionOpPool.length
        && limitedNames.every((n) => noLim.store.predictionOpPool.includes(n))
        && noLim.html.includes(`命中 ${Object.keys(items).length - limitedNames.length} / ${pred.store.predictionTotal} 位`), true);
    const fdPredSrc = fs.readFileSync(path.join(ROOT, 'src/components/FilterDrawer.vue'), 'utf8');
    check('预测页：右栏「隐藏限定干员」勾选框在（默认关，重置筛选能一起复位）',
      ph.includes('隐藏限定干员')
        && /site\.predFilters\.hideLimited/.test(fdPredSrc)
        && /setPredHideLimited\(\$event\.target\.checked\)/.test(fdPredSrc)
        && !/type="checkbox"[^>]*checked/.test(ph), true);
    const limReset = await renderRoute('/predictions', async (s) => {
      await s.loadPredictions('sc');
      s.setPredHideLimited(true);
      s.resetPredFilters();
    });
    check('预测页（隐藏限定）：重置筛选后限定干员回来、勾选状态清除',
      count(limReset.html, /class="pred-op"/g) === Object.keys(items).length
        && limReset.store.predFilters.hideLimited === false, true);

    /* 干员那组 2026-12-20 改口径：**只高亮、不过滤** —— 选 1 位后网格仍是全部，
       那一张卡带 `is-picked` + 跟类型走的 `pk-*`（标准黄 / 中坚蓝 / 限定紫）。 */
    const firstName = pred.store.predictionRows[0].name;
    const firstRow = pred.store.predictionRows[0];
    const PICK = { '标准干员': 'pk-std', '中坚干员': 'pk-mid', '限定干员': 'pk-lim' };
    const one = await renderRoute('/predictions', async (s) => {
      await s.loadPredictions('sc');
      s.setPredOps([firstName]);
    });
    check('预测页：选中干员后列表**不再收窄**（全部干员仍然在）',
      count(one.html, /title="查看 [^"]+ 的 UP 预测"/g), Object.keys(items).length);
    /* ⚠️ 动态 class 在静态 class **之前**（见上面 btnClass 的注释）：出来是
       `class="is-picked pk-std pred-op"`，别照属性顺序写成 `pred-op is-picked`。 */
    check('预测页：选中的那一张卡带 is-picked + 类型配色类',
      count(one.html, /class="is-picked [^"]*pred-op"/g), 1);
    check('预测页：高亮的配色类跟着 op_type 走',
      one.html.includes(`class="is-picked ${PICK[firstRow.pred.op_type] || 'pk-oth'} pred-op"`), true);
    check('预测页：选中的干员出现在列表里', one.html.includes(firstName), true);
    check('预测页：没选任何干员时一张卡都不高亮',
      count(pred.html, /is-picked/g), 0);
    /* 干员名悬停显示日文名 / 英文名（2026-12-24）：卡片上的名字 span 带 title */
    {
      const firstAlias = opAlias(firstRow.op || pred.store.operators[firstRow.name]);
      check('预测页：卡片上的干员名悬停显示日文名 / 英文名',
        firstAlias !== ''
        && new RegExp(`class="pred-op-name"[^>]*title="${reEsc(escAttr(firstAlias))}"`).test(ph), true);
      const predViewSrc2 = fs.readFileSync(path.join(ROOT, 'src/views/PredictionsView.vue'), 'utf8');
      const predDlgSrc2 = fs.readFileSync(path.join(ROOT, 'src/components/PredictionDialog.vue'), 'utf8');
      check('预测弹窗：干员表从预测页传下去（弹窗标题与卡池信息弹窗的悬停提示共用）',
        /:operators="site\.operators"/.test(predViewSrc2)
        && /:operators="operators"/.test(predDlgSrc2), true);
    }

    /* 弹窗：裸 SSR（与 CrossServerUpDialog 同一做法），钉「基准日」与「空串显示 —」。
       ⚠️ 这里仍用**人造全空字段**当夹具（六行全空，断言最全）；真实数据里的空值样本见下一段
          「限定干员」那条 —— 限定干员 2026-12-19 起**重新入库**，三条时点天然是空串。 */
    const { default: PredictionDialog } = await vite.ssrLoadModule('/src/components/PredictionDialog.vue');
    const lrow = {
      name: '夹具',
      op: null,
      rarity: 6,
      profession: '术师',
      pred: {
        op_type: '标准干员',
        last_up: '', last_shop: '', next_up: '', next_shop: '', next_cla: '', migrate: '',
      },
    };
    const dialogHtml = await renderToString(createSSRApp(PredictionDialog, {
      row: lrow, asOf: payload.meta.asOf, meta: payload.meta, serverLabel: '国服',
    }));
    check('预测弹窗：显示预测基准日（文案的参照点）',
      dialogHtml.includes('预测基准日') && dialogHtml.includes(payload.meta.asOf), true);
    check('预测弹窗：原来的说明段落已删除（不再出现「下面的文案 / 空白项表示」）',
      !dialogHtml.includes('下面的文案') && !dialogHtml.includes('空白项表示')
        && !dialogHtml.includes('pred-note'), true);
    check('预测弹窗：注明服务器，且与预测基准日并排',
      /国服 · 预测基准日/.test(dialogHtml), true);
    check('预测弹窗：类型徽章仍显示完整 op_type（短文案只在卡片上）',
      dialogHtml.includes('标准干员'), true);
    check('预测弹窗：六行字段齐全（上次/下次 UP、进店、甄选、迁入）',
      ['上次 UP', '上次进店', '下次 UP', '下次进店', '下次中坚甄选', '迁入中坚']
        .every((s) => dialogHtml.includes(s)), true);
    check('预测弹窗：空字段显示 `—`（不是空行）',
      count(dialogHtml, /class="is-blank pred-row"/g), 4);
    /* 空值行的状态类**不能**叫 `empty`：那是全站空状态块（padding 26px + text-align:center），
       撞上会让这一行文字居中、行首不靠左（2026-12-19 用户报的 bug）。 */
    check('预测弹窗：空值行不借用全站 `.empty` 的样式（否则文字居中、行首不靠左）',
      /class="[^"]*empty/.test(dialogHtml), false);
    /* 真实干员（带完整 `op` + 传入 operators）→ 标题干员名的 title 写日文名 / 英文名 */
    {
      const realRow = pred.store.predictionRows[0];
      const realAlias = opAlias(realRow.op || pred.store.operators[realRow.name]);
      const realDlgHtml = await renderToString(createSSRApp(PredictionDialog, {
        row: realRow, asOf: payload.meta.asOf, meta: payload.meta, serverLabel: '国服',
        operators: pred.store.operators,
      }));
      check('预测弹窗：标题干员名悬停显示日文名 / 英文名',
        realAlias !== ''
        && new RegExp(`class="pred-hd-name"[^>]*title="${reEsc(escAttr(realAlias))}"`).test(realDlgHtml), true);
    }
    /* 「上次 UP / 上次进店」（2026-12-20 用户要求）：**不用预测产物里的文案**，
       改按本站卡池数据（`allBanners`，总是含自定义）现算；查不到 → 「无记录」；
       有记录 → 「开始日期 + 卡池名」+【查看】，点开单期卡池信息弹窗（样式同跨服「查看」）。 */
    check('预测弹窗：上次 UP / 上次进店没有卡池记录时写「无记录」',
      count(dialogHtml, /无记录/g), 2);

    const fBanner = {
      id: '20261201_double_9999',
      scName: '夹具测试寻访',
      type: 'double',
      startDate: '2026-12-01',
      endDate: '2026-12-15',
      upOperators: [
        { scCharName: '夹具', rarity: 6, isLimited: false, isShop: true },
        { scCharName: '陪跑', rarity: 5, isLimited: true, isShop: false },
      ],
    };
    const { lastUpShopBanners, bannerRecordText, splitPredKeywords } = await vite.ssrLoadModule('/src/lib/predictions.js');
    const found = lastUpShopBanners([fBanner], '夹具', '2026-12-10');
    check('上次 UP / 上次进店：按卡池数据定位到那一期（UP 与进店可以是同一期）',
      found.up === fBanner && found.shop === fBanner, true);
    check('上次 UP / 上次进店：没开始的未来卡池不算「上次」',
      lastUpShopBanners([fBanner], '夹具', '2026-11-30').up === null, true);
    check('上次 UP / 上次进店：文案 = 开始日期 + 卡池名；查不到 = 「无记录」',
      bannerRecordText(fBanner) === '2026-12-01 夹具测试寻访'
        && bannerRecordText(null) === '无记录', true);

    const recRow = {
      ...lrow,
      pred: { ...lrow.pred, last_up: '模型上次UP文案', last_shop: '模型上次进店文案' },
    };
    const recHtml = await renderToString(createSSRApp(PredictionDialog, {
      row: recRow, asOf: payload.meta.asOf, meta: payload.meta, serverLabel: '国服',
      lastUpBanner: fBanner, lastShopBanner: fBanner,
    }));
    check('预测弹窗：上次 UP / 上次进店改用卡池数据文案，不再显示模型文案',
      count(recHtml, /2026-12-01 夹具测试寻访/g) === 2
        && !recHtml.includes('模型上次UP文案') && !recHtml.includes('模型上次进店文案'), true);
    check('预测弹窗：卡池文案后面跟【查看】按钮（两行各一枚）',
      count(recHtml, /class="xup pred-look"/g), 2);

    /* 单期卡池信息面板（2026-12-26 起改为预测弹窗右侧并排面板，不再是叠层弹窗）：
       标题 / 类型徽章 / 起止日期 / 名册 / 限·店 / 高亮 */
    const { default: BannerInfoDialog } = await vite.ssrLoadModule('/src/components/BannerInfoDialog.vue');
    const infoHtml = await renderToString(createSSRApp(BannerInfoDialog, {
      banner: fBanner, highlight: '夹具',
    }));
    check('卡池信息面板：标题 + 类型徽章 + 起止日期',
      infoHtml.includes('夹具测试寻访') && infoHtml.includes('常驻标准寻访')
        && infoHtml.includes('2026-12-01 ~ 2026-12-15'), true);
    check('卡池信息面板：6★/5★ 分组 + 限定/进店标记 + 当前干员高亮',
      infoHtml.includes('6★') && infoHtml.includes('5★')
        && infoHtml.includes('mk-lim') && infoHtml.includes('mk-shop')
        && infoHtml.includes('binfo-cur'), true);
    check('卡池信息面板：不再是叠层弹窗（无 .cbd-mask），作为独立面板渲染',
      /class="cbd-box binfo-box"/.test(infoHtml) && !/cbd-mask/.test(infoHtml), true);
    const predDlgSrc = fs.readFileSync(path.join(ROOT, 'src/components/PredictionDialog.vue'), 'utf8');
    check('预测弹窗：右侧并排容器 .pred-duo 同时包住预测弹窗与卡池信息面板',
      /<div class="pred-duo"[^>]*@click\.self="emit\('close'\)"[^>]*>[\s\S]*class="cbd-box pred-box"[\s\S]*<BannerInfoDialog/.test(predDlgSrc), true);
    check('预测弹窗：点弹窗以外（含 .pred-duo 两侧透明区）都能关窗',
      /<div class="cbd-mask" @click\.self="emit\('close'\)">/.test(predDlgSrc)
        && /<div class="pred-duo" @click\.self="emit\('close'\)">/.test(predDlgSrc), true);
    /* 正文关键词染色（2026-12-20 用户要求）：标准池 = 标准黄、中坚池 = 中坚蓝
       （两者与出率提升记录「总/中坚/标准」同色）、进店 = 全站绿；
       只染模型文案四行，**分段渲染**（预测文本是外部产物，不用 `v-html`）。
       ⚠️ 2026-12-20 用户改口径：黄词从「轮换池」改成「标准池」，「轮换池」不再染色。 */
    const kwText = '预计要么是标准池：2027 年 2~4 月，或者 4 月进店；要么是中坚池：2027 年 8 月起';
    const kwSegs = splitPredKeywords(kwText);
    check('预测正文染色：标准池 / 进店 / 中坚池 三段被切出来（轮换池不再染色）',
      kwSegs.filter((s) => s.cls).map((s) => s.text).join('|') === '标准池|进店|中坚池'
        && splitPredKeywords('预计轮换池：2027 年上半年').every((s) => !s.cls), true);
    check('预测正文染色：完整还原原文（不丢字 / 不重复）',
      kwSegs.map((s) => s.text).join('') === kwText, true);
    const kwHtml = await renderToString(createSSRApp(PredictionDialog, {
      row: { ...lrow, pred: { ...lrow.pred, next_up: kwText } },
      asOf: payload.meta.asOf, meta: payload.meta, serverLabel: '国服',
    }));
    check('预测正文染色：模板按分段渲染出三类关键词 span',
      /<span class="kw-std">标准池<\/span>/.test(kwHtml)
        && /<span class="kw-mid">中坚池<\/span>/.test(kwHtml)
        && /<span class="kw-shop">进店<\/span>/.test(kwHtml), true);
    const cssSrc = fs.readFileSync(path.join(ROOT, 'src/styles/main.css'), 'utf8');
    check('卡池信息面板：类型胶囊靠左（清掉 .badge 的 margin-left:auto，不让两个 auto 把它挤中间）',
      /\.xup-col h4 \.badge\{margin-left:0\}/.test(cssSrc), true);
    check('预测弹窗：宽屏预测弹窗保持居中，卡池面板绝对定位贴右（不被挤得靠左）',
      /\.pred-duo\{[^}]*position:relative[^}]*display:flex[^}]*justify-content:center/.test(cssSrc)
        && /\.binfo-box\{\s*position:absolute;top:0;left:calc\(50% \+ 310px \+ 12px\)/.test(cssSrc), true);
    check('预测弹窗：卡池面板最宽 320px（宽/窄屏都收窄）',
      /\.binfo-box\{[^}]*width:min\(320px,calc\(50vw - 346px\)\)/.test(cssSrc)
        && /@media \(max-width:1319px\)\{\s*\.binfo-box\{[^}]*width:min\(320px,calc\(100vw - 32px\)\)/.test(cssSrc), true);
    check('预测弹窗：窄屏 <1320px 卡池面板盖在预测弹窗上（fixed），顶边避开当前按钮（--bf-top）',
      /@media \(max-width:1319px\)\{\s*\.binfo-box\{[^}]*position:fixed[^}]*top:var\(--bf-top,120px\)/.test(cssSrc), true);
    check('预测弹窗：【查看】/【收起】可切换（正在查看的那一行变「收起」，再点收回）',
      /function onLook\(key\)/.test(predDlgSrc)
        && /\{\{ infoKey === f\.key \? '收起' : '查看' \}\}/.test(predDlgSrc)
        && /--bf-top/.test(predDlgSrc), true);
    check('预测正文染色：配色与出率提升记录一致（标准黄 #a97400 / 中坚蓝 #0098DC / 绿 --ok）',
      /\.pred-row \.v \.kw-std\{color:#a97400/.test(cssSrc)
        && /\.pred-row \.v \.kw-mid\{color:#0098DC/.test(cssSrc)
        && /\.pred-row \.v \.kw-shop\{color:var\(--ok\)/.test(cssSrc), true);
    /* 底部免责：跟脚注「模型版本 …」同一行；「· 预测生成 …」是用户自己删的（2026-12-19），不再显示 */
    check('预测弹窗：底部同一行只显示「模型版本」+ 免责（不再显示预测生成）',
      /<span class="pred-disclaimer">预测仅供参考，请以官方为准<\/span>/.test(dialogHtml)
        && dialogHtml.includes('模型版本')
        && !dialogHtml.includes('预测生成')
        && dialogHtml.indexOf('模型版本') < dialogHtml.indexOf('预测仅供参考'), true);
    /* 限定干员（2026-12-19 恢复入库）的**真实样本**：卡片能点开、空字段 → 弹窗显示 `—`。
       ⚠️ 空字段个数**按数据现算**：2026-12-20 的快照里「年」连 `next_up` 也是空的，
          写死条数会随每日预测产物漂移；「上次 UP / 上次进店」两行已改为卡池数据（无记录 = 「无记录」，
          不算空行），所以只数其余四行里真正为空的。 */
    const limRow = pred.store.predictionRows.find((r) => r.op?.isLimited);
    const limEmpty = limRow
      ? ['next_up', 'next_shop', 'next_cla', 'migrate'].filter((k) => !String(limRow.pred[k] || '').trim())
      : [];
    const limHtml = limRow
      ? await renderToString(createSSRApp(PredictionDialog, {
        row: limRow, asOf: payload.meta.asOf, meta: payload.meta, serverLabel: '国服',
      }))
      : '';
    check('预测弹窗（限定干员）：空的预测字段照常显示 `—`（不算加载失败 / 空行）',
      !!limRow && ['next_shop', 'next_cla', 'migrate'].every((k) => !limRow.pred[k])
        && count(limHtml, /class="is-blank pred-row"/g) === limEmpty.length
        && limEmpty.length >= 3, true);
    /* 实装日：本服已实装 → 直接给本服日期；外服没实装 → 国服日期 + 注明「国服」 */
    check('预测弹窗：显示实装日期（与基准日同一行的字段样式）',
      !!limRow && limRow.released
        && limHtml.includes(`class="pred-meta-tag pred-release">实装 ${limRow.release}`)
        && !limHtml.includes('国服实装'), true);
    /* 未实装干员（2026-12-19 放开显示）：弹窗照常打开，`next_up` 就是模型给的推算文案。
       2026-12-26：模型也会写「尚未实装（2027-01-11 实装）」/「尚未实装；按…推算」，
       所以按「预计 … 实装」挑样本（保证测的是带预计日期的推算文案）。 */
    const unrelRow = enUnrel.find((r) => /尚未实装（预计[^）]*实装）/.test(r.pred.next_up || ''));
    const unrelHtml = unrelRow
      ? await renderToString(createSSRApp(PredictionDialog, {
        row: unrelRow, asOf: enStore.predictions?.meta?.asOf || '',
        meta: enStore.predictions?.meta || {}, serverLabel: '国际服',
      }))
      : '';
    check('预测弹窗（未实装干员）：照常显示「尚未实装（预计 … 实装）」推算文案',
      !!unrelRow && unrelHtml.includes('尚未实装') && unrelHtml.includes('下次 UP')
        && /尚未实装（预计[^）]*实装）/.test(unrelHtml), true);
    /* 外服未实装 → 实装日期那格必须换成国服日期并注明，否则看着像国际服已经上线 */
    check('预测弹窗（外服未实装）：实装日期显示国服日期并注明「国服」',
      !!unrelRow && unrelRow.released === false
        && unrelHtml.includes(`class="pred-meta-tag pred-release">国服实装 ${scRelOfEn(unrelRow)}`)
        && scRelOfEn(unrelRow) !== ''
        && !unrelHtml.includes(`>实装 ${scRelOfEn(unrelRow)}<`), true);

    /* 缓存与阻塞：预测文件单独挂版本号，且不混进首屏加载 */
    const loadSrc = fs.readFileSync(path.join(ROOT, 'src/lib/loadData.js'), 'utf8');
    check('预测：全站版本号不含 predictions 的 asOf / modelVersion（不连累其它文件缓存）',
      !/pred\.asOf/.test(loadSrc) && !/pred\.modelVersion/.test(loadSrc), true);
    check('预测：首屏 loadData 不拉 predictions_*.json（不阻塞卡池等页面）',
      !/getJSONOptional\(`predictions_/.test(loadSrc), true);
    /* 两行「上次…」的取数口径：必须是 `allBanners`（正式 + 自定义），不能退回 `banners`（会漏自设） */
    const predViewSrc = fs.readFileSync(path.join(ROOT, 'src/views/PredictionsView.vue'), 'utf8');
    check('预测页：上次 UP / 上次进店用 allBanners（含自定义）现算',
      /lastUpShopBanners\(site\.allBanners/.test(predViewSrc), true);

    const { predictionVersion, loadPredictionFile } = await vite.ssrLoadModule('/src/lib/predictions.js');
    check('预测：缓存版本号只由 asOf + modelVersion 组成',
      predictionVersion(pred.store.meta), `${payload.meta.asOf}.${payload.meta.modelVersion}`);
    check('预测：404 视为「该服暂无预测」（返回 null，不报错）',
      await loadPredictionFile('__none__', pred.store.meta), null);

    const { loadSiteData } = await vite.ssrLoadModule('/src/lib/loadData.js');
    const seen = [];
    const realFetch = globalThis.fetch;
    globalThis.fetch = async (url, opts) => { seen.push(String(url)); return realFetch(url, opts); };
    await loadSiteData();
    globalThis.fetch = realFetch;
    check('预测：真正跑一次首屏加载，全程没有 predictions_*.json 请求',
      seen.filter((u) => /predictions_/.test(u)).length, 0);
  }

  /* ---------------- AI卡池预测（/ai-predictions，2026-12-26） ----------------
     数据 = `predictions_banners_<srv>.json`（模型推算），同样按需加载；
     有名单的卡池：官方按**卡池 id** 匹配、自定义卡池（网站自定义 + 本地自设）按去掉「自定义_」前缀的名字匹配
     `site.allBanners`（官方含中坚 + 自定义），
     上栏预测、下栏官方名单，预测中命中官方名单的干员加下划线。
     ⚠️ 数据条数随同步变化，期望值一律从 `store.aiPredictions` / `store.aiPredictionRows` 现算。 */
  {
    const ai = await renderRoute('/ai-predictions', async (s) => { await s.loadAiPredictions('sc'); });
    const ah = ai.html;
    const aiStore = ai.store;
    const aiPayload = aiStore.aiPredictions;
    const aiRows = aiStore.aiPredictionRows;

    check('AI卡池预测页：拿到当前服的预测文件（卡池 id → 预测）',
      !!aiPayload && Object.keys(aiPayload).length > 0
      && aiRows.length === Object.keys(aiPayload).length, true);
    check('AI卡池预测页：左栏导航条目「AI卡池预测」高亮',
      clsHas(btnClass(ah, 'AI卡池预测'), 'navitem', 'active'), true);
    check('AI卡池预测页：顶栏标题已切换',
      />AI卡池预测<\/span>/.test(ah.slice(0, ah.indexOf('<main'))), true);
    /* ⚠️ 动态 class 在静态 class 之前（`class="is-live ai-pool"`），按词匹配 */
    const aiPoolCount = count(ah, /<article[^>]*class="[^"]*\bai-pool\b[^"]*"/g);
    check('AI卡池预测页：每个预测卡池渲染一张卡片', aiPoolCount, aiRows.length);

    /* 中间内容区左右双栏：左常驻标准寻访（double）、右常驻中坚寻访（classic）；
       窄屏默认只显示常驻标准寻访，切换按钮在**顶栏**（AppTopbar）里（纯 CSS 控制显隐） */
    const aiCols = [...ah.matchAll(/<section[^>]*class="([^"]*\bai-col\b[^"]*)"[^>]*>([\s\S]*?)<\/section>/g)];
    check('AI卡池预测页：中间分左右双栏（左常驻标准寻访 / 右常驻中坚寻访）',
      aiCols.length === 2
      && aiCols[0][2].includes('常驻标准寻访') && aiCols[1][2].includes('常驻中坚寻访')
      && count(aiCols[0][2], /<article/g) === aiRows.filter((r) => r.type === 'double').length
      && count(aiCols[1][2], /<article/g) === aiRows.filter((r) => r.type === 'classic').length, true);
    const topbarHtml = ah.slice(0, ah.indexOf('</header>') + 9);
    const mainHtml = ah.slice(ah.indexOf('<main'));
    const activeStd = aiCols.find((m) => /\bis-active\b/.test(m[1]));
    check('AI卡池预测页：窄屏默认只显示常驻标准寻访，顶栏带「标准寻访 / 中坚寻访」切换按钮',
      !!activeStd && activeStd[2].includes('常驻标准寻访') && !activeStd[2].includes('常驻中坚寻访')
      && /class="seg ai-type-toggle"/.test(topbarHtml)
      && !/ai-type-toggle/.test(mainHtml)
      && />标准寻访<\/button>/.test(topbarHtml) && />中坚寻访<\/button>/.test(topbarHtml), true);
    check('AI卡池预测页：宽屏双栏 / 窄屏单栏 + 顶栏切换按钮（CSS 契约）',
      /\.ai-cols\{[^}]*grid-template-columns:minmax\(0,1fr\) minmax\(0,1fr\)/.test(cssAll)
      && /\.ai-type-toggle\{display:none\}/.test(cssAll)
      && /@media \(max-width:1200px\), \(orientation:portrait\)\{\s*\.ai-type-toggle\{display:flex\}\s*\.ai-cols\{grid-template-columns:minmax\(0,1fr\)\}\s*\.ai-col:not\(\.is-active\)\{display:none\}[\s\S]*?\}/.test(cssAll), true);
    /* 顶栏切到「中坚寻访」→ 窄屏显示右栏（常驻中坚寻访） */
    const aiMid = await renderRoute('/ai-predictions', async (s) => {
      await s.loadAiPredictions('sc');
      s.setAiColumn('classic');
    });
    const midCols = [...aiMid.html.matchAll(/<section[^>]*class="([^"]*\bai-col\b[^"]*)"[^>]*>([\s\S]*?)<\/section>/g)];
    const activeMid = midCols.find((m) => /\bis-active\b/.test(m[1]));
    const midTopbar = aiMid.html.slice(0, aiMid.html.indexOf('</header>') + 9);
    check('AI卡池预测页：顶栏切到「中坚寻访」后窄屏只显示常驻中坚寻访栏',
      !!activeMid && activeMid[2].includes('常驻中坚寻访') && !activeMid[2].includes('常驻标准寻访')
      && /class="on"/.test(midTopbar), true);

    /* 断档空缺：相邻两期常驻中坚寻访之间若被中坚甄选 / 跨年欢庆等占位，插入空缺占位卡
       （不把两期预测卡片直接挨着）；占位只收该栏相关的官方寻访 */
    const aiColsData = aiStore.aiPredictionColumns;
    const allGaps = aiColsData.flatMap((c) => c.items.filter((it) => it.gap));
    check('AI卡池预测页：断档处渲染空缺占位卡（不把两期预测直接挨着）',
      allGaps.length > 0
      && count(ah, /class="ai-gap"/g) === allGaps.length
      && allGaps.every((g) => ah.includes(g.startDate) && ah.includes(g.endDate)), true);
    const midGaps = aiColsData.find((c) => c.type === 'classic').items.filter((it) => it.gap);
    check('AI卡池预测页：常驻中坚寻访的空缺标出占位寻访（中坚甄选 / 跨年欢庆·中坚等）',
      midGaps.length > 0
      && midGaps.every((g) => g.fillers.every((f) => ah.includes(f.name)))
      && midGaps.some((g) => g.fillers.some((f) => f.type === 'clafes'))
      && midGaps.some((g) => g.fillers.some((f) => f.type === 'clanew')), true);
    /* 纯函数夹具：不衔接 → 插空缺；首尾相接 → 不插；只收该栏相关的官方卡池 */
    const { aiPredictionColumns, aiPredictionRows } = await vite.ssrLoadModule('/src/lib/aiPredictions.js');
    const fxGap = aiPredictionColumns({
      '20260101_classic_0001': { scName: '中坚1', type: 'classic', startDate: '2026-01-01', endDate: '2026-01-15', upOperators: [] },
      '20260129_classic_0002': { scName: '中坚2', type: 'classic', startDate: '2026-01-29', endDate: '2026-02-12', upOperators: [] },
    }, [
      { id: '20260115_clafes_0001', scName: '中坚甄选1', type: 'clafes', startDate: '2026-01-15', endDate: '2026-01-29' },
      { id: '20260110_double_0001', scName: '常驻标准1', type: 'double', startDate: '2026-01-10', endDate: '2026-01-24' },
    ], '2026-01-20');
    const fxMid = fxGap.find((c) => c.type === 'classic');
    check('AI卡池预测：两期不衔接时插入空缺占位（区间 = 上期结束 ~ 下期开始，只收该栏相关占位）',
      fxMid.items.length === 3
      && fxMid.items[1].gap === true
      && fxMid.items[1].startDate === '2026-01-15' && fxMid.items[1].endDate === '2026-01-29'
      && fxMid.items[1].fillers.length === 1 && fxMid.items[1].fillers[0].name === '中坚甄选1', true);
    const fxAdj = aiPredictionColumns({
      a: { scName: '中坚A', type: 'classic', startDate: '2026-01-01', endDate: '2026-01-15', upOperators: [] },
      b: { scName: '中坚B', type: 'classic', startDate: '2026-01-15', endDate: '2026-01-29', upOperators: [] },
    }, [], '2026-01-20');
    check('AI卡池预测：两期首尾相接时不插空缺占位',
      fxAdj.find((c) => c.type === 'classic').items.length === 2
      && fxAdj.find((c) => c.type === 'classic').items.every((it) => !it.gap), true);

    /* 名单匹配：官方按卡池 id；自定义卡池（网站自定义 + 本地自设）id 是合成的，
       按去掉「自定义_」前缀的名字匹配预测名（如 自定义_常驻标准寻访201 ↔ 常驻标准寻访201） */
    const officialIds = new Set(aiStore.publishedBanners.map((b) => b.id));
    const customNames = new Set(aiStore.allBanners
      .filter((b) => b.custom && b.scName)
      .map((b) => b.scName.replace(/^(?:自定义_)+/, '').trim()));
    const matchedRows = aiRows.filter((r) => r.official);
    const unmatchedRows = aiRows.filter((r) => !r.official);
    check('AI卡池预测页：有名单的卡池 = 预测 id 命中官方卡池 id，或自定义卡池名命中预测名',
      matchedRows.length > 0
      && matchedRows.every((r) => officialIds.has(r.id) || customNames.has(r.name))
      && unmatchedRows.every((r) => !officialIds.has(r.id) && !customNames.has(r.name)), true);
    /* 自定义卡池计入已知名单：网站自定义（banners_custom_*.json）+ 本地自设 */
    const customMatched = matchedRows.filter((r) => r.officialBanner?.custom);
    check('AI卡池预测页：自定义卡池的官方名单也计入（如国服常驻标准寻访201）',
      customMatched.length > 0
      && customMatched.every((r) => r.official && r.official.length > 0)
      && customMatched.some((r) => r.id === '20261231_double_0201' && r.hit > 0), true);
    check('AI卡池预测页：自定义来源不写「（自定义）」，改为卡池标题虚线下划线 + 悬停气泡「自定义卡池」',
      !/（自定义）/.test(ah)
      && count(ah, /class="(?=[^"]*\bai-pool-name\b)(?=[^"]*\bis-custom\b)[^"]*"/g) === customMatched.length
      && count(ah, /data-tip="自定义卡池"/g) === customMatched.length
      && /\.ai-pool-name\.is-custom\{[^}]*text-decoration:underline dashed/.test(cssAll)
      && /\.ai-pool-name\.is-custom:hover::after\{[^}]*content:attr\(data-tip\)/.test(cssAll), true);
    /* 夹具：预测 id 与自定义卡池合成 id 不同，按名字匹配也能对上名单并判命中 */
    const fxCustom = aiPredictionRows({
      '20261231_double_0201': {
        scName: '常驻标准寻访201', type: 'double', startDate: '2026-12-31', endDate: '2027-01-14',
        upOperators: [{ scCharName: '白铁', charId: 'char_4072_ironmn', rarity: 6 }],
      },
    }, [
      {
        id: '20261231_double_custom_w0201', scName: '自定义_常驻标准寻访201', type: 'double',
        startDate: '2026-12-31', endDate: '2027-01-14', custom: true,
        upOperators: [{ scCharName: '白铁', charId: 'char_4072_ironmn', rarity: 6 }],
      },
    ], '2027-01-05');
    check('AI卡池预测：自定义卡池按去掉「自定义_」前缀的名字匹配（id 不同也能对上名单）',
      fxCustom[0].official?.length === 1 && fxCustom[0].officialBanner?.custom === true
      && fxCustom[0].hit === 1 && fxCustom[0].predicted[0].hit === true, true);
    check('AI卡池预测页：有官方名单的卡池同时渲染「AI 预测」与「官方名单」上下两栏',
      count(ah, /class="ai-lane ai-lane-pred"/g) === aiRows.length
      && count(ah, /class="ai-lane ai-lane-official"/g) === matchedRows.length, true);
    /* 星级分栏：每条名单（AI 预测 / 官方名单）再拆成 6★ / 5★ 两组；
       宽屏左 6★、右 5★（6★ 栏宽以该栏最长名单为准），窄屏改为上下两栏 */
    const sixOf = (ops) => (ops || []).filter((o) => o.rarity === 6);
    const fiveOf = (ops) => (ops || []).filter((o) => o.rarity !== 6);
    const laneCount = aiRows.length + matchedRows.length;
    const sixGroups = [...ah.matchAll(/<div class="ai-rar ai-six">([\s\S]*?)<\/div>/g)].map((m) => m[1]);
    const fiveGroups = [...ah.matchAll(/<div class="ai-rar ai-five">([\s\S]*?)<\/div>/g)].map((m) => m[1]);
    const totalSix = aiRows.reduce((a, r) => a + sixOf(r.predicted).length
      + (r.official ? sixOf(r.official).length : 0), 0);
    const totalFive = aiRows.reduce((a, r) => a + fiveOf(r.predicted).length
      + (r.official ? fiveOf(r.official).length : 0), 0);
    check('AI卡池预测页：每条名单按星级拆成 6★ / 5★ 两组（六星在前、五星在后）',
      sixGroups.length === laneCount && fiveGroups.length === laneCount
      && sixGroups.every((g) => !/class="[^"]*\btag\b[^"]*\br5\b/.test(g))
      && fiveGroups.every((g) => !/class="[^"]*\btag\b[^"]*\br6\b/.test(g))
      && sixGroups.reduce((a, g) => a + count(g, /class="[^"]*\btag\b[^"]*\br6\b/g), 0) === totalSix
      && fiveGroups.reduce((a, g) => a + count(g, /class="[^"]*\btag\b[^"]*\br5\b/g), 0) === totalFive, true);
    const narrowMediaAi = (/@media \(max-width:1200px\), \(orientation:portrait\)\{([\s\S]*?)\n\}/.exec(cssAll) || [])[1] || '';
    check('AI卡池预测页：宽屏 6★/5★ 左右两栏（最大宽度取最长名单，窄时等比例收缩）（CSS 契约）',
      /\.ai-ops\{display:flex;align-items:flex-start;gap:4px 10px;min-width:0\}/.test(cssAll)
      && /\.ai-six\{flex:0 1 var\(--ai-six-w,max-content\)\}/.test(cssAll)
      && /\.ai-five\{flex:1 1 var\(--ai-five-w,max-content\)\}/.test(cssAll)
      && /\.ai-col\.ai-measuring \.ai-ops\{display:block\}/.test(cssAll), true);
    /* 星级上下栏：任意一条名单里任一星级会被挤成 ≥3 行 → **全局统一**改上下栏，
       **不绑定**窄屏单栏断点 */
    const viewSrcAi = fs.readFileSync(path.join(ROOT, 'src/views/AiPredictionsView.vue'), 'utf8');
    check('AI卡池预测页：任一星级会被挤成 ≥3 行时所有卡池统一改上下栏（CSS + 逻辑，独立于窄屏断点）',
      /\.ai-ops\.is-stacked\{flex-direction:column;gap:2px\}/.test(cssAll)
      && /\.ai-ops\.is-stacked \.ai-six,\.ai-ops\.is-stacked \.ai-five\{flex:none;width:auto\}/.test(cssAll)
      && !/\.ai-ops/.test(narrowMediaAi)
      && /sixLines\s*>=\s*3\s*\|\|\s*fiveLines\s*>=\s*3/.test(viewSrcAi)
      && /let\s+stackAll\s*=\s*false/.test(viewSrcAi)
      && /ops\.classList\.toggle\('is-stacked',\s*stackAll\)/.test(viewSrcAi), true);
    /* 抽屉停靠断点 900px → 1200px：两个抽屉各 250px，<1200px 横屏时中间内容不到 660px，
       会出现「页面中部比左右栏还窄」；现在 900~1199px 走浮层抽屉、中间占满 */
    const useLayoutSrc = fs.readFileSync(path.join(ROOT, 'src/composables/useLayout.js'), 'utf8');
    check('停靠断点：横屏 ≥1200px 才停靠双抽屉（CSS 与 useLayout 同步）',
      /@media \(orientation:landscape\) and \(min-width:1200px\)\{/.test(cssAll)
      && !/@media \(orientation:landscape\) and \(min-width:900px\)/.test(cssAll)
      && /matchMedia\('\(orientation: landscape\) and \(min-width: 1200px\)'\)/.test(useLayoutSrc), true);
    check('AI卡池预测页：尚无官方名单的卡池只显示预测并标注「尚未公布 · 纯预测」',
      count(ah, /class="ai-unpub"/g) === unmatchedRows.length
      && /<span class="ai-unpub">尚未公布 · 纯预测<\/span>/.test(ah), true);
    check('AI卡池预测页：下划线只画在预测里命中官方名单的干员上（按 charId 判命中）',
      count(ah, /class="is-hit ai-op"/g) === matchedRows.reduce((a, r) => a + r.hit, 0)
      && aiRows.every((r) => r.predicted.every((o) => !o.hit
        || (r.official || []).some((x) => x.charId && x.charId === o.charId))), true);
    check('AI卡池预测页：命中统计分母 = 官方名单人数（6★/5★ 按官方人数），分子 = 命中数',
      matchedRows.every((r) => r.hit === r.hit6 + r.hit5
        && r.total === r.official.length
        && r.total6 === sixOf(r.official).length
        && r.total5 === fiveOf(r.official).length
        && r.total === r.total6 + r.total5
        && r.predicted.filter((o) => o.hit).length === r.hit), true);
    check('AI卡池预测页：命中统计在 6★/5★ 之后追加「合计 x/总数」',
      matchedRows.length > 0
      && count(ah, /合计 \d+\/\d+/g) === matchedRows.length
      && matchedRows.every((r) => ah.includes(`合计 ${r.hit}/${r.total}`)), true);
    const sumHit = matchedRows.reduce((a, r) => a + r.hit, 0);
    const sumTotal = matchedRows.reduce((a, r) => a + r.total, 0);
    check('AI卡池预测页：页头命中汇总分母 = 有官方名单卡池的官方名单总人数',
      new RegExp(`命中 ${sumHit} / ${sumTotal} 位`).test(ah), true);
    /* 排序：按开始日期倒序（新的在前）；进行中不置顶（只保留高亮） */
    check('AI卡池预测页：按开始日期倒序（新的在前），进行中不置顶',
      aiRows.every((r, i) => !i || (() => {
        const a = aiRows[i - 1];
        return a.startDate > r.startDate || (a.startDate === r.startDate && a.id >= r.id);
      })())
      && (() => {
        const live = aiRows.find((r) => r.status === 'live');
        const hasLater = !!live && aiRows.some((r) => r.startDate > live.startDate);
        return !hasLater || aiRows[0].id !== live.id;
      })(), true);
    check('AI卡池预测页：状态胶囊与状态一致（进行中 / 未开始 / 已结束）',
      count(ah, /class="pill-live"/g) === aiRows.filter((r) => r.status === 'live').length
      && count(ah, /class="pill-pending"/g) === aiRows.filter((r) => r.status === 'pending').length
      && count(ah, /class="pill-ended"/g) === aiRows.filter((r) => r.status === 'ended').length, true);
    check('AI卡池预测页：卡池名 / 类型徽章 / 起止日期都在卡片头',
      aiRows.every((r) => ah.includes(r.name) && ah.includes(r.startDate) && ah.includes(r.endDate)), true);
    check('AI卡池预测页：右栏是「说明」而非其它页的筛选表单',
      /<span class="h">说明<\/span>/.test(ah) && /关于 AI卡池预测/.test(ah), true);
    /* 图片模式：没有文字名可画线 → 命中改用绿色描边圈出头像（CSS 契约） */
    const aiPic = await renderRoute('/ai-predictions', async (s) => {
      await s.loadAiPredictions('sc');
      s.setAvatarMode('image');
    });
    check('AI卡池预测页：图片模式仍保留命中标记（is-hit 落在头像外层）',
      count(aiPic.html, /class="is-hit ai-op"/g) === matchedRows.reduce((a, r) => a + r.hit, 0)
      && /\.ai-op\.is-hit \.avt\{/.test(cssAll), true);
    check('AI卡池预测页：命中下划线样式（.ai-op.is-hit .tag 带 text-decoration:underline）',
      /\.ai-op\.is-hit \.tag\{[^}]*text-decoration:underline/.test(cssAll), true);

    /* 切服：国际服加载并渲染自己的那份 */
    const aiEn = await renderRoute('/ai-predictions', async (s) => {
      s.setServer('en');
      await s.loadAiPredictions('en');
    });
    check('AI卡池预测页（国际服）：切服后加载并渲染国际服的预测',
      aiEn.store.aiPredictionRows.length > 0
      && count(aiEn.html, /<article[^>]*class="[^"]*\bai-pool\b[^"]*"/g) === aiEn.store.aiPredictionRows.length, true);

    /* 按需加载 + 404 语义：首屏不拉 predictions_banners_*.json */
    const loadSrcAi = fs.readFileSync(path.join(ROOT, 'src/lib/loadData.js'), 'utf8');
    const aiSrc = fs.readFileSync(path.join(ROOT, 'src/lib/aiPredictions.js'), 'utf8');
    check('AI卡池预测：首屏 loadData 不拉 predictions_banners_*.json（不阻塞卡池等页面）',
      !/predictions_banners/.test(loadSrcAi) && /predictions_banners_/.test(aiSrc), true);
    const { loadAiPredictionFile } = await vite.ssrLoadModule('/src/lib/aiPredictions.js');
    check('AI卡池预测：404 视为「该服暂无 AI 卡池预测」（返回 null，不报错）',
      await loadAiPredictionFile('__none__'), null);
    const { loadSiteData: loadSiteDataAi } = await vite.ssrLoadModule('/src/lib/loadData.js');
    const seenAi = [];
    const realFetchAi = globalThis.fetch;
    globalThis.fetch = async (url, opts) => { seenAi.push(String(url)); return realFetchAi(url, opts); };
    await loadSiteDataAi();
    globalThis.fetch = realFetchAi;
    check('AI卡池预测：真正跑一次首屏加载，全程没有 predictions_banners_*.json 请求',
      seenAi.filter((u) => /predictions_banners_/.test(u)).length, 0);
  }

  /* ---------------- 干员名悬停提示：日文名 / 英文名（2026-12-24 用户要求） ----------------
     全站所有显示干员名字的地方都挂 `title`（口径 = `lib/opFields.js` 的 `opAlias()`）：
     · 卡池列表 / 卡池卡片：文字标签（OpTag）与头像（AvatarImg，图片模式的 title）；
     · 出率提升记录（StatTable）：名字 `<b>`、气泡 UP 名单、长方形头像；
     · 首次UP间隔·表格版：名字 `<b>`、头像；UP 历史：左侧干员名列；
     · 干员UP预测：卡片名字、弹窗标题；跨服对比弹窗 / 单期卡池信息弹窗：干员标签；
     · 干员多选（OpPicker）：候选与已选 chip 的 title（下拉里直接写日英名仅自定义卡池弹窗，
       那条在自定义弹窗一节里钉）。 */
  {
    const ops = stats.store.operators;
    /* ① 卡池列表：文字标签 */
    const bhName = banners.store.banners
      .flatMap((b) => b.upOperators.map((o) => o.scCharName))
      .find((n) => opAlias(ops[n]));
    const bhAlias = escAttr(opAlias(ops[bhName]));
    check('悬停提示：卡池列表文字标签（OpTag）带日文名 / 英文名 title',
      !!bhName && new RegExp(
        `<span[^>]*(?:class="tag[^"]*"[^>]*title="${reEsc(bhAlias)}"|title="${reEsc(bhAlias)}"[^>]*class="tag[^"]*")`,
      ).test(bh), true);
    /* ② 统计表：名字 <b> + 气泡里的 UP 名单（源码钉）+ 图片模式头像 */
    const statRow = stats.store.statRows.find((r) => opAlias(ops[r.name]));
    const statAlias = escAttr(opAlias(ops[statRow.name]));
    check('悬停提示：出率提升记录的名字格（<b>）带日文名 / 英文名 title',
      new RegExp(`<b[^>]*title="${reEsc(statAlias)}"[^>]*>${reEsc(statRow.name)}</b>`).test(sh), true);
    const statSrc2 = fs.readFileSync(path.join(ROOT, 'src/components/StatTable.vue'), 'utf8');
    check('悬停提示：统计表气泡里的 UP 名单也带 title（与名字格同源 opAlias）',
      /:title="opAlias\(opOf\(r\.name\)\) \|\| undefined"/.test(statSrc2)
      && /:title="opAlias\(opOf\(o\.name\)\) \|\| undefined"/.test(statSrc2), true);
    /* ③ 图片模式头像：title 也是日英名（不是只写中文名） */
    check('悬停提示：图片模式头像（AvatarImg）的 title 写日文名 / 英文名（统计表 / 卡池列表）',
      new RegExp(`<img[^>]*title="${reEsc(statAlias)}"`).test(imgStats.html)
      && (() => {
        const imgName = banners.store.banners
          .flatMap((b) => b.upOperators.map((o) => o.scCharName))
          .find((n) => opAlias(ops[n]));
        return new RegExp(`<img[^>]*title="${reEsc(escAttr(opAlias(ops[imgName])))}"`).test(imgBanners.html);
      })(), true);
    /* ④ 首次UP间隔·表格版：名字 <b> 与图片模式头像 */
    const ftName = ft.store.firstUp.six[0].name;
    const ftAlias = escAttr(opAlias(ops[ftName]));
    check('悬停提示：首次UP间隔表格版的名字格（<b>）带日文名 / 英文名 title',
      new RegExp(`<b[^>]*title="${reEsc(ftAlias)}"[^>]*>${reEsc(ftName)}</b>`).test(ftHtml), true);
    /* ⑤ UP 历史一览：左侧每人一行名字都带 title，且与干员表逐一对上 */
    const tlHeads = [...uh.matchAll(/<div[^>]*class="tl-name"[^>]*title="([^"]*)"[^>]*>([^<]+)<\/div>/g)];
    check('悬停提示：UP 历史页左侧干员名（每人一行）全部带日文名 / 英文名 title',
      tlHeads.length === 95
      && tlHeads.every((m) => m[1] === escAttr(opAlias(ops[m[2]]))), true);
    /* ⑥ 单期卡池信息弹窗：干员标签带 title（operators 由 PredictionDialog 透传） */
    const { default: BannerInfoDialog2 } = await vite.ssrLoadModule('/src/components/BannerInfoDialog.vue');
    const infoBanner = banners.store.publishedBanners
      .find((b) => b.upOperators?.some((o) => opAlias(ops[o.scCharName])));
    const infoOp = infoBanner?.upOperators.find((o) => opAlias(ops[o.scCharName]));
    const infoHtml2 = infoOp
      ? await renderToString(createSSRApp(BannerInfoDialog2, {
        banner: infoBanner, highlight: '', operators: ops,
      }))
      : '';
    check('悬停提示：单期卡池信息弹窗的干员标签带日文名 / 英文名 title',
      !!infoOp && infoHtml2.includes(`title="${escAttr(opAlias(ops[infoOp.scCharName]))}"`), true);
    /* ⑦ 跨服对比弹窗：干员标签带 title（operators 由 CrossServerView 传入） */
    const { default: UpDlg2 } = await vite.ssrLoadModule('/src/components/CrossServerUpDialog.vue');
    const upSix = stats.store.statRows.find((r) => r.rarity === 6 && opAlias(ops[r.name]))?.name;
    const upFive = stats.store.statRows.find((r) => r.rarity === 5 && opAlias(ops[r.name]))?.name;
    const upRow2 = {
      name: '夹具池', type: 'joint', servers: ['sc'],
      banners: {
        sc: {
          startDate: '2026-01-01',
          upOperators: [
            { scCharName: upSix, rarity: 6, isLimited: false, isShop: false },
            { scCharName: upFive, rarity: 5, isLimited: false, isShop: false },
          ],
        },
        en: null, tc: null,
      },
      scStart: '2026-01-01', enStart: null, tcStart: null,
      gapEnSc: null, gapTcSc: null, gapTcEn: null, up6Same: null, up5Same: null,
    };
    const upDlgHtml2 = await renderToString(createSSRApp(UpDlg2, { row: upRow2, operators: ops }));
    check('悬停提示：跨服对比弹窗的干员标签带日文名 / 英文名 title（六星 / 五星都覆盖）',
      !!upSix && !!upFive
      && upDlgHtml2.includes(`title="${escAttr(opAlias(ops[upSix]))}"`)
      && upDlgHtml2.includes(`title="${escAttr(opAlias(ops[upFive]))}"`), true);
    /* ⑧ 接线：跨服页把干员表传给弹窗（否则上面的 title 没数据） */
    const crossSrc = fs.readFileSync(path.join(ROOT, 'src/views/CrossServerView.vue'), 'utf8');
    check('悬停提示：跨服页把干员表传给 CrossServerUpDialog', /:operators="site\.operators"/.test(crossSrc), true);
  }

  /* ---------------- 自定义卡池：**加载时自动删除**被覆盖的自设 ----------------
     用户 2026-10-06 定：撞上已公布卡池的自设要**自动删掉**（别一直堆在「已忽略」里）。
     做法：给一个假的 `localStorage`，塞两条 —— 一条**必然撞车**（照抄某个真实已公布池的类型、
     开始日挪 3 天，落在「同类型 + ≤7 天」窗口内）、一条不撞 —— 然后跑一次 `loadSiteData()`，
     看存储里是不是只剩不撞的那条、删掉的那条有没有出现在 `customAutoRemoved` 里。
     ⚠️ 这段会临时替换 `globalThis.localStorage`，所以**必须放在最后**（用完立刻还原）。 */
  {
    const { loadSiteData } = await vite.ssrLoadModule('/src/lib/loadData.js');
    const real = banners.store.publishedBanners.find(
      (b) => b.type === 'double' && b.upOperators?.some((o) => o.rarity === 6)
    );
    /* 去重口径（2026-12-18）：**同类型 + 开始日相差 ≤ 7 天**，不看名字；除 `single` 外不比干员
       （`single` 额外要求六星集合一致 —— 本夹具是 `double`，所以六星抄不抄都不影响判定）。
       这里仍照抄真实池的三组干员 —— 因为 `double` 的「进店 1 六星 + 1 五星」是硬校验，
       存进本地存储的条目必须合法（去重本身不看它们）。 */
    const names = (r) => real.upOperators.filter((o) => o.rarity === r).map((o) => o.scCharName);
    const covered = {
      uid: 901, server: 'sc', name: '', type: 'double',
      startDate: shiftDays(real.startDate, 3),
      star6: names(6), star5: names(5),
      shop: real.upOperators.filter((o) => o.isShop).map((o) => o.scCharName),
    };
    const alive = {
      uid: 902, server: 'sc', name: '', type: 'double', startDate: '2099-05-01',
      star6: ['玛恩纳'], star5: ['德克萨斯'], shop: ['玛恩纳', '德克萨斯'],
    };
    const fake = {
      map: new Map(),
      getItem(k) { return this.map.has(k) ? this.map.get(k) : null; },
      setItem(k, v) { this.map.set(k, String(v)); },
      removeItem(k) { this.map.delete(k); },
    };
    const KEY = 'akgacha:custom-banners';
    const prevLS = globalThis.localStorage;
    globalThis.localStorage = fake;
    fake.setItem(KEY, JSON.stringify({ version: 1, banners: [covered, alive] }));
    const data = await loadSiteData();
    globalThis.localStorage = prevLS;

    check('自设卡池：加载时**自动删除**被正式公布覆盖的那条',
      data.customAutoRemoved.length === 1 && data.customAutoRemoved[0].entry.uid === 901, true);
    check('自设卡池：没被覆盖的那条留着（不是一刀切清空）',
      data.customEntries.length === 1 && data.customEntries[0].uid === 902, true);
    check('自设卡池：删除**写回了本地存储**（不是只在内存里剔除）',
      JSON.parse(fake.getItem(KEY)).banners.length === 1, true);
    check('自设卡池：返回时不再带 `customDropped`（加载时该删的都删了，那段只留给「刚添加就撞」）',
      data.customDropped === undefined, true);

    /* ---- 网站自定义卡池（2026-12-17）：优先级 正式数据 > 网站自定义 > 本地自设 ----
       这里用 `siteCustom` 盖住上面那条「没被覆盖」的 `alive`（同类型、同开始日 → 命中
       「同类型 + ≤7 天」），于是本地那条也该被自动删掉，并且网站卡池要出现在 `customByServer` 里。 */
    const siteCustom = {
      scName: '自定义_测试网站卡池', enName: null, type: 'double',
      startDate: '2099-05-01', endDate: '2099-05-15',
      upOperators: [
        { scCharName: '玛恩纳', charId: 'char_m', rarity: 6, isLimited: false, isShop: true },
        { scCharName: '德克萨斯', charId: 'char_d', rarity: 5, isLimited: false, isShop: true },
      ],
      custom: true,
    };
    const realFetch = globalThis.fetch;
    globalThis.fetch = async (url, opts) => {
      if (/banners_custom_sc\.json/.test(String(url))) {
        return {
          ok: true, status: 200,
          json: async () => ({ generatedAt: '2026-12-17', banners: { '20990501_double_custom_0001': siteCustom } }),
        };
      }
      return realFetch(url, opts);
    };
    fake.setItem(KEY, JSON.stringify({ version: 1, banners: [covered, alive] }));
    globalThis.localStorage = fake;
    const withSite = await loadSiteData();
    globalThis.fetch = realFetch;
    globalThis.localStorage = prevLS;

    check('网站自定义卡池：正式数据没覆盖的会进入 customByServer（并带 custom: true）',
      withSite.customByServer.sc.length === 1 && withSite.customByServer.sc[0].custom === true
        && withSite.customByServer.sc[0].scName === '自定义_测试网站卡池', true);
    check('网站自定义卡池：与本地自设撞车时**丢本地**（优先级更高），并从存储删掉',
      withSite.customAutoRemoved.some((d) => d.entry.uid === 902)
        && withSite.customEntries.length === 0 && JSON.parse(fake.getItem(KEY)).banners.length === 0, true);
  }
} finally {
  await vite.close();
}

/* ---------- 输出 ---------- */
let bad = 0;
for (const r of results) {
  if (r.expected === null || r.expected === undefined) { console.log(`· ${r.label}: ${r.actual}`); continue; }
  if (!r.ok) bad += 1;
  console.log(`${r.ok ? '✓' : '✗'} ${r.label}: ${r.actual}${r.ok ? '' : ` （期望 ${r.expected}）`}`);
}
console.log(bad ? `\n✗ 渲染核对有 ${bad} 项未通过` : `\n✓ 渲染核对全部通过（${results.length} 项）`);
process.exit(bad ? 1 : 0);
