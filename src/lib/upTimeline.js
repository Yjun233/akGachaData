/**
 * UP 历史时间轴的 ECharts option（纯函数，与 Vue 无关）。
 *
 * 布局总览（三段式，见 UpHistoryView.vue 的模板）：
 *
 *   ┌──────────────┬────────────────────────────────────┐
 *   │ .tl-corner   │ .tl-headchart  顶部刻度条（sticky top）│  ← 横轴固定在顶部
 *   ├──────────────┼────────────────────────────────────┤
 *   │ .tl-names    │ .tl-body       主体（条 + 标记）       │
 *   │ （sticky left）│                                     │
 *   └──────────────┴────────────────────────────────────┘
 *
 * 为什么拆成两张图/两段 DOM：
 * 1. **横轴要固定在顶部** —— echarts 的轴会跟着画布滚走，只能把轴单独做成一条
 *    高度固定的图，外层 `.tl-head` 用 `position:sticky` 钉住。
 * 2. **干员名要固定在左侧** —— 图表可以有 4000+ px 宽（见下），横向滚动时
 *    纵轴标签会滚出视野，所以名字抽成 DOM 列（`.tl-names`，`position:sticky;left:0`）。
 *
 * 坐标口径：**不用 `time` 轴，改用「月序号」value 轴**。
 * - `monthIndexOf('2026-09-10')` = 1986-09 + 9/30 → 浮点月序号（1970-01 = 0）
 * - 轴 `type:'value' + interval:1` → 刻度**正好落在每个月的 1 号**，
 *   标签格式化成 `2026-01`（用户指定的格式），竖线也在这些位置
 * - 用 `time` 轴做不到这一点：它的刻度间隔由内部算法挑，不保证对齐到月初
 *
 * ⚠️ **顶部刻度条是「自己画」的，不用 echarts 的坐标轴**（`axisOption` 里的 custom 系列）：
 * echarts 在 `axisLabel` 带 `rotate` 时会把**绘图区往里缩**（实测 grid 左边界 12 → 25.5），
 * 于是刻度条的竖线比表体的竖线整体右移 13px —— 而表体那边标签是隐藏的、没有被缩，
 * 两者就对不齐了（用户报过这个 bug）。自己画就没有这个问题：线的 x 由 `api.coord` 在
 * **同一份 grid + 同一套 scale** 上算出来，与表体天然一致。
 * 附带好处：不用再受 `hideOverlap` 摆布（它在窄图上会偷偷少标几个月，而且浏览器与 SSR
 * 的判断还不一致），现在是「每个月都标」。
 *
 * 三个曾经踩过的坑：
 * - **custom 系列的 data 必须带 x 值**（这里是月序号）。只放索引的话 echarts 推不出轴范围，
 *   整个图会是空白（图形由 renderItem 用 api.coord 定位，光靠 data 里的值不够）。
 * - **`src/lib/charts.js` 必须注册 `CustomChart`**，否则整个系列被静默跳过（只剩坐标轴）。
 * - **手绘 text 的样式要用 zrender 的属性**（`fontSize` / `align` / `verticalAlign`），
 *   写 CSS 的 `font` 简写或 `textAlign` 都不生效；旋转用元素的 `rotation` + `originX/Y`。
 */
import { TYPE_LABEL,BANNER_CATEGORIES , CAT_COLOR, CAT_TINT, CAT_DEEP, SHOP } from './constants.js';
import { avatarUrl, avatarReady } from './avatars.js';
import { diffDays } from './date.js';

/** 时间轴布局常量 */
export const TL = {
  rowH: 26,        // 每位干员占的高度
  barH: 10,        // 横条厚度
  /* 横条的三段色（2026-10-29 用户定两段；2026-12-20 改三段）：以该干员「**离开标准寻访**」
     （`*ExcludeDate`）与「**进入中坚寻访**」（`*ClassicDate`）为界 ——
     **左段 = barStd、中间空档 = barGap、右段 = barMid**，两处都硬切。
     ⚠️ 这三色是**本图局部色**，故意不放 `constants.js` 的全站调色板（只在这里的 renderItem 用，
        性质同 `lineColor` / `triColor`）；改文档时别被「配色统一」那条原则搬走。 */
  barStd: '#e3edfa', // 离开标准寻访前（浅蓝灰，也是改造前横条唯一的颜色）
  barMid: '#bfe3f7', // 进入中坚寻访后（中坚浅蓝）
  /* 中间那段「已离开标准寻访、还没进中坚寻访」的空档 = **比标准段更浅**的蓝灰
     （2026-12-20 用户定；原方案是全透明，但浅色更能看出「这段确实存在、只是不属于任何池子」）：
     两个池子都抽不到他，所以既不画标准色也不画中坚色。 */
  barGap: '#f4f9ff',
  mark: 21,        // 标记（胶囊）的**高度**与最小宽度 = 左端头像圆的直径
                   // 2026-12-20 由 20 调来：与 14 天卡池的横条长度（`dayPx × 14`）等宽
                   // 实际宽度 = MAX(mark, 像素/天 × 卡池持续时间)，见 renderItem
  markRight: 2,    // 标记离绘图区右边的留白
  nameW: 78,       // 左侧干员名列宽（DOM，sticky）
  /* 横轴最小宽度：**1 天 = 1.5px**（2026-12-20 由 1px 调来，用户指定）。
     目的是让**最短的常规卡池（14 天）= 21px = 头像直径 21px**，横条不会比自己的标记圆还短；
     ⚠️ 只是**下限**：画布用 `minWidth` 撑开，宽屏下会被拉伸得更宽。 */
  dayPx: 1.5,
  padLeft: 12,     // 绘图区左右内缩：给首尾的斜标签留一点空间
  padRight: 26,
  gridTop: 4,
  gridBottom: 8,
  /* 顶部刻度条：标签斜 60° 摆放（与「首次UP间隔」一致），所以需要更高的条 */
  stripH: 64,
  stripLineY: 46,     // 竖线的上端（在条内的 y）
  stripGridH: 16,     // 竖线长度
  labelGap: 6,        // 标签锚点距离竖线上端的间距
  labelRotate: 60,    // 标签倾斜角度（度）
  lineColor: '#e8f0fa', // 竖线颜色（刻度条与表体共用，保证视觉连续）
  /* 相邻两次 UP 的间隔文案，两道筛：
     · `gapMinDays` = **天数下限**，当前 **0**（不设下限 → 每一对相邻 UP 都是候选）；
     · `gapMinPx`   = **屏幕距离下限**，41px。横轴最小比例是「1 天 = 1.5px」，
       所以它约等于「两标记至少隔着 27 天」，挤在一起（文字会压到标记上）就不写。
     口径是「两个标记**圆心**的距离」，与落笔位置（胶囊空档中点）无关。
     想「只标明显的大空档」就把 `gapMinDays` 调大（例：调到 60 = 只标 ≥60 天的空档）。 */
  gapMinDays: 0,
  gapMinPx: 41,       // 两个标记圆心至少隔这么多像素（≈ 让开两枚标记 + 文字宽度）
  dotR: 3.5,          // 进店小圆点
  diamondR: 4,          // 中坚甄选小菱形的半径（外接圆半径）
  dotInset: 2,        // 小圆点距标记圆**左边缘**的内缩（挪到左边，见 renderItem）
  /* 「这一期有该干员的皮肤上架」→ **左下角**深赭色正三角（2026-10-04 新增）。
     左上角已经被进店绿点 / 中坚甄选蓝菱形占着，左下角空着，互不打扰。 */
  triR: 5,          // 正三角的**外接圆半径**（比进店点略大：三角形的视觉重量比同半径的圆小）
  /* 三角的**状态**：
     · **有皮肤**重合 → **填充赭**（填充 = `triColor`）
     · **有**密录 / 模组重合 → **描边赭**（描边 = `triColor`）
     一眼分得清「是皮肤在售」还是「只是密录 / 模组上线」。 */
  triColor: '#8D2E00',
  triEmpty: '#fff',
  /* 选中（悬停 / 点了弹浮窗）那个标记的**黑色外发光**（见 renderItem 的 children[0]）。
     平时完全透明，只有 `emphasis` 状态才亮起来 —— 于是「哪个标记被选中了」一眼可见
     （此前实测选中前后**一个像素都不差**，页面上完全没有选中反馈）。 */
  glowSpread: 1.5,       // 光环厚度（px）；环的内缘正好落在胶囊边上（见 renderItem）
  glowBlur: 7,         // 模糊半径 —— 有它才是「发光」，否则就是一圈硬边黑箍
  glowAlpha: 0.9,     // 选中时的不透明度
  glowColor: '#000',   // 纯黑
};

/* ---------------- 月序号 ↔ 日期 ---------------- */

/** 'YYYY-MM-DD' → 浮点月序号（1970-01 = 0；月内按天数线性分摊） */
export function monthIndexOf(date) {
  if (!date) return NaN;
  const [y, m, d] = String(date).split('-').map(Number);
  if (!Number.isFinite(y) || !Number.isFinite(m)) return NaN;
  const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate(); // 当月天数
  return (y - 1970) * 12 + (m - 1) + ((d || 1) - 1) / lastDay;
}

/* ---------------- 横条的三段色（2026-10-29 两段；2026-12-20 加中间空档段） ---------------- */

/**
 * 该行「**离开**标准 / 限定寻访」的月序号（`*ExcludeDate`）—— 横条在这天从 `barStd` 变 `barGap`；
 * 没有 `excludeDate`（或日期非法）→ `NaN`（整条都是 `barStd`）。
 */
export const cutMonthOf = (row) => monthIndexOf(row && row.excludeDate);

/**
 * 该行「**进入**中坚寻访」的月序号（`*ClassicDate`）—— 横条在这天从 `barGap` 变 `barMid`；
 * 没有（例如国际服鸿雪、晓歌至今未转入中坚）→ `NaN`（空档色一直延续到条尾）。
 */
export const enterMonthOf = (row) => monthIndexOf(row && row.classicDate);

/**
 * 横条的三段色填充：**离开标准寻访前 `TL.barStd` → 空档 `TL.barGap`（更浅的蓝灰）→ 进入中坚后 `TL.barMid`**，
 * 两处都硬切（无过渡带）。
 *
 * ⚠️ `x` / `w` 必须是**最终矩形**（已做视口裁剪、已夹到最小 2px）的值 ——
 *    渐变的默认坐标是「相对元素 bbox」（zrender `global:false`），offset 只能按最终矩形算。
 *    视口裁剪会把 `x` 往右推、把 `w` 截短，用实装日那侧的原始值算会整体偏移。
 * ⚠️ 第一道守卫必须是 `!Number.isFinite(cutPx)`：没有移出日时 `t` 是 NaN，
 *    而 `NaN > 0` 为 false → 若写成 `if (!(t > 0)) return barMid`，**未移出的行会整条变蓝**。
 * ⚠️ 渐变对象**不要写 `global: true`**：那会按整张画布算坐标，所有横条的分界点会挤到同一条竖线上。
 * ⚠️ `enterPx` 缺失（未转入中坚）时空档色**一直延续到条尾**，不是回退成中坚色。
 * ⚠️ `enterPx` 早于 `cutPx` 的脏数据（国际服「1.5 批」：10-27 移出、10-24 入池）按
 *    「没有空档」处理 —— 夹到同一个分界点，`barStd` 后直接 `barMid`。
 *
 * @param {number} x 最终矩形左边界（px）
 * @param {number} w 最终矩形宽度（px）
 * @param {number} cutPx   移出标准寻访的分界点（px；`api.coord([cutMonthOf(row), i])[0]`），NaN = 无分界
 * @param {number} enterPx 进入中坚寻访的分界点（px；`api.coord([enterMonthOf(row), i])[0]`），NaN = 未转入
 * @returns {string|object} 单色字符串，或 zrender 线性渐变对象
 */
export function barFillOf(x, w, cutPx, enterPx) {
  if (!Number.isFinite(cutPx) || !(w > 0)) return TL.barStd;
  const tCutRaw = (cutPx - x) / w;
  if (!Number.isFinite(tCutRaw)) return TL.barStd;
  if (tCutRaw >= 1) return TL.barStd;   // 移出点在右边界或其右 → 整条都在标准寻访
  const t1 = Math.max(0, tCutRaw);      // 移出点在左边界或其左 → 空档从条头开始
  const t2 = Number.isFinite(enterPx)
    ? Math.min(1, Math.max(t1, (enterPx - x) / w))
    : 1;                                // 没转入中坚 → 空档色延续到条尾
  const stops = [];
  if (t1 > 0) stops.push({ offset: 0, color: TL.barStd }, { offset: t1, color: TL.barStd });
  if (t2 > t1) stops.push({ offset: t1, color: TL.barGap }, { offset: t2, color: TL.barGap });
  if (t2 < 1) stops.push({ offset: t2, color: TL.barMid }, { offset: 1, color: TL.barMid });
  if (!stops.length) return TL.barGap;                                  // 整条都在空档里
  if (stops.every((s) => s.color === TL.barStd)) return TL.barStd;      // 没走到空档就结束了
  if (stops.every((s) => s.color === TL.barMid)) return TL.barMid;      // 空档在条头之前
  if (stops.every((s) => s.color === TL.barGap)) return TL.barGap;
  return {
    type: 'linear',
    x: 0,
    y: 0,
    x2: 1,
    y2: 0,
    colorStops: stops,
  };
}

/** 月序号 → 'YYYY-MM' */
export function monthLabel(mi) {
  const i = Math.round(mi);
  const y = 1970 + Math.floor(i / 12);
  const m = (i % 12 + 12) % 12;
  return `${y}-${String(m + 1).padStart(2, '0')}`;
}

/** 月序号 → 'YYYY-MM-01'（用来数天数） */
export function monthStartDate(mi) {
  const i = Math.round(mi);
  const y = 1970 + Math.floor(i / 12);
  const m = (i % 12 + 12) % 12 + 1;
  return `${y}-${String(m).padStart(2, '0')}-01`;
}

/**
 * 干员名首字（简洁模式写在圆里；图片模式之外一律显示它）
 */
export const firstChar = (name) => Array.from(String(name || '?'))[0] || '?';

/* ---------------- 尺寸 ---------------- */

/** 主体高度 = 行数 × 行高 + 上下留白 */
export const chartHeight = (rows) => rows.length * TL.rowH + TL.gridTop + TL.gridBottom;

/**
 * 时间轴需要的最小宽度（外层横向滚动的阈值）。
 * **口径：1 天 = `TL.dayPx`（1.5px）**，2026-12-20 由 1px 调来，使 14 天卡池的横条（21px）
 * 不短于头像直径（21px）。不管标签会不会重叠。
 * 横轴两端都对齐到月初 / 月末，所以直接数月历天即可。
 */
export const minInnerWidth = (xMin, xMax) => {
  const days = Math.max(1, diffDays(monthStartDate(xMax), monthStartDate(xMin)));
  return TL.nameW + TL.padLeft + TL.padRight + days * TL.dayPx;
};

/* ---------------- option 构造 ---------------- */

/**
 * @param {object} ctx
 * @param {Array}  ctx.rows             当前星级、当前筛选下的干员行
 * @param {{from?:string,to?:string}} [ctx.xRange] 右栏时间范围（'YYYY-MM-DD'）
 * @param {boolean} [ctx.isImage]       图片模式
 * @param {boolean} [ctx.showGaps]      在两次 UP 之间写日期差（右栏可关）
 * @param {object} [ctx.operatorByName] 干员名 → 干员（取 charId 找头像）
 * @param {number} [ctx.avatarTick]     头像加载计数（**只为打断 computed 缓存**：
 *   值变了 → 调用方重算 option → 未就绪的首字占位能换成真头像）。
 *   本身**不参与绘制**，别拿它做判断。
 */
export function buildUpTimeline({
  rows, xRange = {}, isImage = false, showGaps = true, operatorByName = {},
  avatarTick = 0, fullBar = false,
}) {
  /* ⚠️ `avatarTick` 纯粹是缓存失效用的，读一下把它纳入依赖即可（echarts 只看 option 内容） */
  void avatarTick;
  const startOf = (r) => (Number.isFinite(monthIndexOf(r.releaseDate))
    ? monthIndexOf(r.releaseDate)
    : monthIndexOf(r.firstDate));
  /* 横条**右端**的日期：默认 = **当前筛选下**最后一次 UP（`r.lastDate`）；
     勾了「始终显示日期范围内完整横条」→ 用 `r.lastDateAll`（**不筛选时**的最后一次 UP），
     即「不管这次 UP 的卡池类型有没有被筛掉」都伸到那儿。左端始终是**实装日**。 */
  const barEndDate = (r) => (fullBar && r.lastDateAll ? r.lastDateAll : r.lastDate);

  /* 1) 横轴范围：优先用右栏设置，否则用数据自身范围。
        两端都取整到「月初 / 月末」，这样刻度（每月 1 号）才不会跑偏。 */
  let dataLo = Infinity;
  let dataHi = -Infinity;
  for (const r of rows) {
    const s = startOf(r);
    const e = monthIndexOf(r.lastDate);
    if (Number.isFinite(s)) dataLo = Math.min(dataLo, s);
    if (Number.isFinite(e)) dataHi = Math.max(dataHi, e);
  }
  const fromMI = monthIndexOf(xRange.from);
  const toMI = monthIndexOf(xRange.to);
  const lo = Number.isFinite(fromMI) ? fromMI : dataLo;
  const hi = Number.isFinite(toMI) ? toMI : dataHi;

  const xMin = Number.isFinite(lo) ? Math.floor(lo) : 0;
  const xMaxRaw = Number.isFinite(hi) ? Math.ceil(hi) : xMin + 1;
  const xMax = xMaxRaw > xMin ? xMaxRaw : xMin + 1;
  const monthCount = xMax - xMin;

  /* 2) 标记摊平：series 的每个 data item = 一次 UP，悬停才有卡池信息。
        **范围外的标记直接丢掉** —— 否则会被 api.coord 定位到绘图区外面去
        （右边缘那个「往左让」的兜底会把它们错误地拉回视野内）。 */
  const markRefs = [];
  rows.forEach((r, i) => {
    for (const m of r.marks) {
      const mi = monthIndexOf(m.date);
      if (!(mi >= xMin && mi <= xMax)) continue;
      markRefs.push({ row: r, mark: m, idx: i, mi });
    }
  });

  /* 3) 相邻两次 UP 的**间隔天数文案**（右栏可关）：
        先按 `gapMinDays` 过一遍天数，落笔时再由 `gapMinPx` 按屏幕距离二次筛选（口径仍是两个圆心）；
        横向位置取**视觉空档的中点**（左胶囊右端 ↔ 右胶囊左端），见 renderItem 里的说明。 */
  const gapRefs = [];
  if (showGaps) {
    rows.forEach((r, i) => {
      for (let k = 0; k + 1 < r.marks.length; k++) {
        const a = r.marks[k];
        const b = r.marks[k + 1];
        const days = diffDays(b.date, a.date);
        if (!(days >= TL.gapMinDays)) continue;
        const left = monthIndexOf(a.date);
        const leftEnd = monthIndexOf(a.endDate);
        gapRefs.push({
          idx: i,
          days,
          mid: (left + monthIndexOf(b.date)) / 2,
          left,
          leftEnd: Number.isFinite(leftEnd) ? leftEnd : left,
          right: monthIndexOf(b.date),
        });
      }
    });
  }

  /* 顶部刻度条：**不用 echarts 的坐标轴**，改成自己画。
     原因（实测出来的）：给 `xAxis.axisLabel` 设了 `rotate` 之后，echarts 会把**绘图区往里缩**
     （grid 左边界 12 → 25.5），于是刻度条的竖线和表体的竖线差了 13px —— 而表体那边因为
     标签是隐藏的、没有被缩，两者对不齐。自己画就没有这个问题：线的位置由 `api.coord`
     在**同一套 scale + 同一份 grid** 上算出来，和表体天然一致。
     顺带解决了另一件事：`hideOverlap` 在窄图上会偷偷少标几个月（浏览器与 SSR 判断还不一致），
     自己画就是「每个月都标」。 */
  const ticks = [];
  for (let m = xMin; m <= xMax; m++) ticks.push(m);

  const axisOption = {
    animation: false,
    grid: { left: TL.padLeft, right: TL.padRight, top: 0, height: TL.stripH },
    /* ⚠️ 用 `show:false` 会连 splitLine 一起关掉，所以这里逐项隐藏；
       竖线**全部由下面的 custom 系列自绘** —— echarts 的 splitLine 一律关掉，
       否则会出现"两套线"（实测刻度条里混了 echarts 默认的 splitLine，与自绘的差约 10px）。 */
    xAxis: {
      type: 'value',
      min: xMin,
      max: xMax,
      interval: 1,
      axisLine: { show: false },
      axisTick: { show: false },
      axisLabel: { show: false },
      splitLine: { show: false },
    },
    yAxis: { type: 'category', data: [''], show: false },
    series: [{
      type: 'custom',
      silent: true,
      data: ticks,
      renderItem(params, api) {
        const mi = api.value(0);
        const x = api.coord([mi, 0])[0];
        /* echarts 画网格线时会 +0.5 让它落在像素中心（表体的 splitLine 在 12.5 而不是 12），
           这里跟着 +0.5，两条线才会像素级重合、接起来看不出断口 */
        const px = x + 0.5;
        const lineTop = TL.stripLineY;
        const anchorY = lineTop - TL.labelGap;
        return {
          type: 'group',
          children: [
            /* 竖线：与表体的 splitLine 同色同宽，视觉上接得上 */
            {
              type: 'line',
              shape: { x1: px, y1: lineTop, x2: px, y2: lineTop + TL.stripGridH },
              style: { stroke: TL.lineColor, lineWidth: 1 },
            },
            /* 标签：斜 60°。⚠️ 角度符号别搞反 —— 取负值会让文字**往右下**排，
               压到竖线上、还伸出条外，看起来就像"刻度线错位"（实测踩过）。
               正值才是往右上抬头，与「首次UP间隔」页的观感一致。 */
            {
              type: 'text',
              rotation: TL.labelRotate * Math.PI / 180,
              originX: px,
              originY: anchorY,
              style: {
                text: monthLabel(mi),
                x: px,
                y: anchorY,
                fill: '#7b8794',
                fontSize: 10,
                fontFamily: 'system-ui, "Microsoft YaHei", sans-serif',
                align: 'left',
                verticalAlign: 'middle',
              },
            },
          ],
        };
      },
    }],
  };

  /* ---- 主体 ---- */
  const bodyOption = {
    animation: false,
    /* ⚠️ **必须关掉 zrender 的 hover layer**（把它设为 `Infinity`，即永不启用）。
       背景：本图元素很多（实测 4500 个 displayable），超过 echarts 默认阈值
       `hoverLayerThreshold: 3000`，于是 zrender 会另开**一张画布**（独立的 hover layer）
       来画 `emphasis` 状态的元素。后果有两个，都很难查：
         · 选中（悬停 / 点一下）时，「外发光」被搬到那张画布上画，元素自身的 `style` 不变
           —— 只盯主画布或只看 `el.style` 会以为「没生效」；
         · 更糟的是**简洁模式的首字会消失**：那张画布上的发光圆（r = 标记半径 + glowSpread）
           会盖住主画布上的首字，而且压在这个顺序上没法调。
       设为 `Infinity` 后一切都画在同一张画布上，顺序就是 `children` 的顺序
       （发光在最底、首字在最上），两个问题一起消失。 */
    hoverLayerThreshold: Infinity,
    grid: {
      left: TL.padLeft,
      right: TL.padRight,
      top: TL.gridTop,
      height: rows.length * TL.rowH,
    },
    tooltip: {
      trigger: 'item',
      /* 挂载点（全屏固定图层）与手机竖屏的贴边定位由 EChart.vue 统一打补丁，
         见 lib/chartTooltip.js —— 所以这里不写 confine / appendTo / position */
      formatter: (p) => {
        const ref = markRefs[p.dataIndex];
        if (!ref) return '';
        const { row, mark } = ref;
        const lines = [
          `<b>${row.name}</b>（${row.rarity}★）`,
          `${mark.bannerName}`,
          `卡池时间：${mark.date} ~ ${mark.endDate}`,
          `类型：${TYPE_LABEL[mark.type]}（${mark.cat}）`,
        ];
        if (mark.isShop) lines.push(`<b style="color:${SHOP.color}">商店兑换</b>`);
        /* 文字色与标记同色（深赭）—— 浮窗是白底，这个深度读得清 */
        if (mark.skinRelated) lines.push('<b style="color:#8D2E00">同期有皮肤上架</b>');
        const extraUp = [];
        if (mark.memoirRelated) extraUp.push('密录');
        if (mark.moduleRelated) extraUp.push('模组');
        if (extraUp.length) lines.push(`<b style="color:#8D2E00">同期有${extraUp.join(' / ')}上线</b>`);
        if (row.releaseDate) {
          lines.push(`实装 ${row.releaseDate} · 第 ${row.marks.indexOf(mark) + 1}/${row.count} 次 UP`);
        }
        return lines.join('<br/>');
      },
    },
    /* 表体只保留「每月一条竖线」（splitLine），轴本身的三件套都隐藏 ——
       ⚠️ 不能用 `show:false`：那会把 splitLine 一起关掉（表体就一条竖线都没有了）。
       也不能给 axisLabel 加 `rotate`：那会让 echarts 把绘图区往里缩，导致与刻度条错位。 */
    xAxis: {
      type: 'value',
      min: xMin,
      max: xMax,
      interval: 1, // 每个整数 = 每个月的 1 号
      axisLine: { show: false },
      axisTick: { show: false },
      axisLabel: { show: false },
      splitLine: { show: true, interval: 1, lineStyle: { color: TL.lineColor } },
    },
    yAxis: {
      type: 'category',
      data: rows.map((r) => r.name),
      inverse: true,
      axisLine: { show: false },
      axisTick: { show: false },
      splitLine: { show: false },
      axisLabel: { show: false }, // 名字由左侧 DOM 列（sticky）显示
    },
    series: [
      /* 1) 横条：**实装日 → 当前筛选下最后一次 UP**（两端都在绘图区边界截断）。
             勾了「始终显示日期范围内完整横条」时**右端**延伸到「不筛选时的最后一次 UP」
             （见 `barEndDate`）—— 左端始终是实装日。
             三段色：离开标准寻访前 `TL.barStd` / 空档更浅的 `TL.barGap` / 进入中坚后 `TL.barMid`（见 `barFillOf`）。 */
      {
        type: 'custom',
        silent: true,
        data: rows.map((r, i) => [startOf(r), i]),
        renderItem(params, api) {
          const i = api.value(1);
          const r = rows[i];
          if (!r) return null;
          const cs = params.coordSys;
          const p1 = api.coord([startOf(r), i]);
          const p2 = api.coord([monthIndexOf(barEndDate(r)), i]);
          if (!p1 || !p2) return null;

          const left = cs.x;
          const right = cs.x + cs.width;
          /* 整条都在视野外 → 不画（右端在左边界左边 / 左端在右边界右边） */
          if (p2[0] <= left || p1[0] >= right) return null;

          const x = Math.max(p1[0], left);
          /* ⚠️ 先夹到 ≥2，再用**同一个 w** 算三段色的 offset —— 否则「最小宽度补出来的 2px」会让分界点算偏 */
          const w = Math.max(2, Math.min(p2[0], right) - x);
          /* 两个分界点（px）：① 移出标准寻访 ② 进入中坚寻访。
             缺日期 → NaN：① 整条 barStd；② 空档色延续到条尾（见 `barFillOf`）。 */
          const cutMI = cutMonthOf(r);
          const enterMI = enterMonthOf(r);
          const cutPx = Number.isFinite(cutMI) ? api.coord([cutMI, i])[0] : NaN;
          const enterPx = Number.isFinite(enterMI) ? api.coord([enterMI, i])[0] : NaN;
          return {
            type: 'rect',
            shape: {
              x,
              y: p2[1] - TL.barH / 2,
              width: w,
              height: TL.barH,
              r: TL.barH / 2,
            },
            style: { fill: barFillOf(x, w, cutPx, enterPx) },
          };
        },
      },
      /* 2) 标记：每次 UP 一个（**胶囊左边缘**对齐卡池开始日；高度固定 = 头像直径，
            宽度 = MAX(21px, 像素/天 × 卡池持续时间)，缩窄日期范围放大后右端伸到卡池结束日，
            放大前就是一枚圆。2026-12-20 用户定）
            两种模式用**同一套配色**：浅色胶囊底 + 大类色外圈，区别只是左端圆里放
            头像（图片模式）还是干员名首字（简洁模式）。
            进店 = **左上角**绿点（圆）、中坚甄选 = **左上角**蓝菱形（同位，两者互斥，见 renderItem 里的注释）、
            **该期有皮肤在售 / 密录·模组上线 = 左下角赭三角**（皮肤 2026-10-04 加、密录模组 2026-10-05 加；
            **实心 = 有皮肤**、**空心 = 只有密录·模组**；判定见 lib/upHistory.js）。
            ⚠️ **「实装那次」不画三角**（用户 2026-10-08 定）—— 主要是**伴生模组 / 密录**
            几乎人人都有（国服实测 65 个里 64 个来自密录·模组），那条三角分辨不出差别；
            压制在 `lib/upHistory.js` 里就把三个布尔置 false，这里照常不画。 */
      {
        type: 'custom',
        data: markRefs.map((ref) => [ref.mi, ref.idx]),
        renderItem(params, api) {
          const ref = markRefs[params.dataIndex];
          if (!ref) return null;
          const { row, mark } = ref;
          const ring = CAT_COLOR[mark.cat] || '#7b8794';
          const cs = params.coordSys;
          const cx0 = api.coord([ref.mi, ref.idx])[0];
          const cy = api.coord([ref.mi, ref.idx])[1];
          const d = TL.mark;

          /* 顶到绘图区右边界时往左让，否则最新几次 UP 会被裁掉 */
          const rightLimit = cs.x + cs.width - TL.markRight;
          const cx = Math.min(cx0, rightLimit - d);

          /* **胶囊宽度 = MAX(头像直径, 像素/天 × 卡池持续时间)**（2026-12-20 用户定）：
             缩窄日期范围后图表被拉伸（像素/天 > 1.5），头像就向右长成圆角矩形，
             右端 = 卡池结束日；没放大时（14 天 × 1.5px = 21px）仍是一枚圆。
             ⚠️ 用 `api.coord(结束日) - cx0` 而不是「天数 × 固定 px」，因为横轴是**月序号**，
                每月天数不同，像素/天本来就不是常数。 */
          const endMI = monthIndexOf(mark.endDate);
          const endPx = Number.isFinite(endMI) ? api.coord([endMI, ref.idx])[0] : NaN;
          const capW = Math.max(d, Math.min(Number.isFinite(endPx) ? endPx : cx0, rightLimit) - cx);
          /* 左端圆头 + 右端圆头 = 半径为一半高度的圆角矩形 */
          const capShape = { x: cx, y: cy - d / 2, width: capW, height: d, r: d / 2 };
          const center = cx + d / 2;

          /* 该行干员的**完整对象**（取 charId 找头像；取不到就退化成一个只有名字的壳）。
             ⚠️ `avatarReady` / `avatarUrl` 都吃这个对象；壳里的名字字段是 `scName`
             （`lib/opFields.js` 只认 `scName` / `scCharName`）。 */
          const op = operatorByName[row.name] || { scName: row.name };

          const children = [];

          /* 0) **选中外发光**（必须放在**第一个** —— zrender 按 children 顺序绘制，
                第一个在最底下，所以它只会在头像「**背后**」晕开，不会盖住头像 / 首字）。
             平常 `opacity:0` 完全不可见；只有该标记被选中（`emphasis` 状态）时才亮起来。
             ⚠️ `emphasis` 要写在**这个子元素**上，不能写在 group 上 ——
                echarts 的 CustomView 对 group 直接跳过状态（`el.isGroup ? null : el`），
                写在外层 group 上会静默无效。
             ⚠️ 画成**描边的环**（`fill:'none'` + `stroke` + `lineWidth`），**不能画成实心胶囊**：
                实心黑块虽然会被后面的浅色胶囊底盖住内部，但**图片模式**的头像素材本身是半透明的
                （左右还有渐变蒙版），黑块从边缘透出来会把头像压暗 —— 实测选中后头像几乎全黑。
                改成环之后，环的内缘正好落在胶囊边上（外扩 `glowSpread/2`），
                头像一个像素都不会被它压到，只留外面一圈光晕。
             ⚠️ `emphasis.style` 里的 `fill` / `stroke` 要**跟着写死**：echarts 会给 emphasis 状态
                做一次「颜色提亮」（`createEmphasisDefaultState` → `liftColor`），不写死就会被改色。
             ⚠️ 元素**太多**时会走 zrender 的 **hover layer** 分流，见下面 bodyOption 里的
                `hoverLayerThreshold` —— 那会让「哪张画布画了什么」变得反直觉。 */
          children.push({
            type: 'rect',
            shape: {
              x: cx - TL.glowSpread / 2,
              y: cy - d / 2 - TL.glowSpread / 2,
              width: capW + TL.glowSpread,
              height: d + TL.glowSpread,
              r: d / 2 + TL.glowSpread / 2,
            },
            style: {
              fill: 'none',
              stroke: TL.glowColor,
              lineWidth: TL.glowSpread,
              opacity: 0,
              shadowBlur: TL.glowBlur,
              shadowColor: TL.glowColor,
            },
            emphasis: { style: { opacity: TL.glowAlpha, fill: 'none', stroke: TL.glowColor } },
            silent: true,
          });

          /* 干员名首字（简洁模式）挂在 children 末尾 —— 见下面 `textChar` 的说明：
             要**最后**画，才不会被外发光 / 大类色胶囊描边 / 左上角标记盖掉。 */
          let textChar = null;

          if (isImage && avatarReady(op)) {
            /* 素材是**方形**半身像 → 用 clipPath 裁成圆。
               ⚠️ 只裁图片本身：大类色胶囊描边和右上角的进店点要留在裁剪之外，
               所以把图片单独包一层 group（zrender 的 group 支持 clipPath）。
               胶囊右半段（头像圆右边到卡池结束日）铺一层浅色底 —— 否则图片模式
               只剩一个空心胶囊，横条会从胶囊中间穿过去（那是方案 C 的样子）。
               ⚠️ 这层底会盖住该期横条（方案 B 的既定代价，2026-12-20 用户选定）。 */
            children.push({
              type: 'rect',
              shape: { ...capShape },
              style: { fill: CAT_TINT[mark.cat] || '#f3f4f6' },
            });
            children.push({
              type: 'group',
              clipPath: { type: 'circle', shape: { cx: center, cy, r: d / 2 } },
              children: [
                {
                  type: 'image',
                  style: {
                    image: avatarUrl(op, 'circle'),
                    x: cx,
                    y: cy - d / 2,
                    width: d,
                    height: d,
                  },
                },
              ],
            });
          } else if (isImage) {
            /* 图片模式但头像**还没加载完 / 加载失败**（`avatarReady` 为假）：
               退化成一枚浅色胶囊底 + 干员名首字 —— 与简洁模式观感一致，只是底色用卡池大类色，
               等加载完由外层 `onAvatarLoad` 触发重绘（见 UpHistory 页的订阅）。
               ⚠️ 必须**同步**判断：renderItem 是渲染期回调，不能在这里 await / 发请求；
               预加载另有一处（页面挂载时 `preloadAvatar` 全体干员）。 */
            children.push({
              type: 'rect',
              shape: { ...capShape },
              style: { fill: CAT_TINT[mark.cat] || '#f3f4f6' },
            });
            textChar = {
              type: 'text',
              style: {
                text: firstChar(row.name),
                x: center,
                y: cy,
                fill: CAT_DEEP[mark.cat] || '#1f2937',
                fontSize: 10,
                fontWeight: 600,
                fontFamily: 'system-ui, "Microsoft YaHei", sans-serif',
                align: 'center',
                verticalAlign: 'middle',
              },
            };
          } else {
            /* 简洁模式：**不随头像素材变图片** —— 浅色胶囊底 + 干员名首字 */
            children.push({
              type: 'rect',
              shape: { ...capShape },
              style: { fill: CAT_TINT[mark.cat] || '#f3f4f6' },
            });
            /* ⚠️ 首字**不在**这里画，攒到 children 末尾统一 push（见下面 `textChar`）——
               必须画在**最后**：外发光、大类色胶囊描边、左上角的进店点 / 中坚甄选菱形
               都在它前面画，所以谁都盖不住它。
               （用户 2026-10-03 提：「简洁模式不再让字消失」—— 那三个标记都压在圆（胶囊左端）的左上角，
                 与居中首字有重叠，先画就可能把字的左上角吃掉一截。） */
            textChar = {
              type: 'text',
              style: {
                text: firstChar(row.name),
                x: center,
                y: cy,
                fill: CAT_DEEP[mark.cat] || '#1f2937',
                /* 手绘 text 要用 zrender 的独立属性，写 CSS 的 `font` 简写无效 */
                fontSize: 11,
                fontWeight: 600,
                fontFamily: 'system-ui, "Microsoft YaHei", sans-serif',
                align: 'center',
                verticalAlign: 'middle',
              },
            };
          }

          /* 外圈颜色 = 卡池大类（两种模式一致） */
          children.push({
            type: 'rect',
            shape: { ...capShape },
            style: { fill: 'none', stroke: ring, lineWidth: 2 },
          });

          /* 进店 = **左上角**的绿色小圆点（两种模式一致）。
             ⚠️ 与下面的「中坚甄选」蓝菱形**同一个位置**：两者互斥、不会重叠，形状不同照样分得清。
             （互斥这件事**已在数据上核实**：全服只有 `double` / `classic` 带进店标记
             —— 535 / 191 个池子 —— `clafes` 一个都没有。若将来中坚甄选出进店位，
             这两个标记就会叠在一起，得重新安排位置。）
             原来两者都在右侧，图片模式下头像占满左端圆、两个点紧贴右边缘，容易看混。 */
          if (mark.isShop) {
            children.push({
              type: 'circle',
              shape: { cx: cx + TL.dotInset, cy: cy - d / 2 + TL.dotInset, r: TL.dotR },
              style: { fill: SHOP.color, stroke: '#fff', lineWidth: 1 },
            });
          }

          /* 中坚甄选 = **左上角**的蓝色小菱形（与进店绿圆点同位：两者互斥不会重叠，
             形状又不同，一看就能区分）。⚠️ zrender **没有 `type:'diamond'`** 这种图形 ——
             写了它整个标记 group 会渲染失败（头像、外圈、圆点全消失，实测踩过）。
             菱形要用 polygon 手拼四个顶点。 */
          if (mark.type === 'clafes') {
            const dx = cx + TL.dotInset;
            const dy = cy - d / 2 + TL.dotInset;
            children.push({
              type: 'polygon',
              shape: {
                points: [
                  [dx, dy - TL.diamondR],
                  [dx + TL.diamondR, dy],
                  [dx, dy + TL.diamondR],
                  [dx - TL.diamondR, dy],
                ],
              },
              style: { fill: '#fff', stroke: CAT_COLOR[BANNER_CATEGORIES[mark.type]], lineWidth: 2 },
              // style: { fill: CAT_COLOR[BANNER_CATEGORIES[mark.type]], stroke: '#fff', lineWidth: 1 },
            });
          }

          /* 这一期有该干员的**皮肤在售 / 密录上架 / 模组上线**（时间重合）→ **左下角**正三角：
             · **有皮肤** → **实心赭**
             · **只有**密录 / 模组 → **空心赭**（白填充 + 赭描边）
             ⚠️ 与上面的蓝菱形同理：zrender **没有 `type:'triangle'`**，要用 polygon 手拼三个顶点。
             位置挑左下角是因为左上角已被进店绿点 / 中坚甄选蓝菱形占着 —— 四种标记互不遮挡。
             判定在 `lib/upHistory.js`（皮肤 = 窗口 ∩ 窗口；密录 / 模组 = 推出日 ∈ 窗口；
             **「实装那次」三个布尔一律置 false → 不画**）。 */
          if (mark.skinRelated || mark.memoirRelated || mark.moduleRelated) {
            const tx = cx + TL.dotInset;
            const ty = cy + d / 2 - TL.dotInset;
            const R = TL.triR;
            children.push({
              type: 'polygon',
              shape: {
                points: [
                  [tx, ty - R], // 上顶点
                  [tx + R * 0.866, ty + R * 0.5], // 右下（等边：底边半宽 = R·cos30°）
                  [tx - R * 0.866, ty + R * 0.5], // 左下
                ],
              },
              style: {
                /* 有皮肤 → 实心赭；否则（只有密录 / 模组）→ 白填充，靠赭描边勾出**
                 空心三角** */
                fill: mark.skinRelated ? TL.triColor : TL.triEmpty,
                stroke: mark.memoirRelated || mark.moduleRelated ? TL.triColor : TL.triEmpty,
                lineWidth: 0.5,
              },
            });
          }

          /* 首字**最后**画（简洁模式）—— 上面那些元素谁都盖不住它，见 `textChar` 处的说明 */
          if (textChar) children.push(textChar);

          return { type: 'group', children };
        },
      },
      /* 3) 两次 UP 的间隔天数：落在两个胶囊之间**空档的正中间**，压在横条上 */
      ...(gapRefs.length ? [{
        type: 'custom',
        silent: true,
        z: 6,
        /* 前两项定位纵横坐标 / 判视野；后两项只给 verify-render 复算胶囊端点用 */
        data: gapRefs.map((g) => [g.mid, g.idx, g.left, g.leftEnd]),
        renderItem(params, api) {
          const g = gapRefs[params.dataIndex];
          if (!g) return null;
          const cs = params.coordSys;
          const mid = api.coord([g.mid, g.idx]);
          if (!mid) return null;
          /* ⚠️ 标记是「左边缘对齐开始日、向右伸到卡池结束」的**胶囊**，
             所以文字要落在两个胶囊之间的**空档中点**：
             左端 = 左胶囊的右端（= 开始日 + MAX(mark, 卡池时长像素)），右端 = 右胶囊的左边缘。
             取两个日期的中点会**整体偏左**（少了半个圆 + 左胶囊伸出的那一截）；
             顶到绘图区右边界时，两枚胶囊都还会整枚往左让（与标记系列同一套算法）。 */
          const rightLimit = cs.x + cs.width - TL.markRight;
          const startOf = (mi) => {
            const px = api.coord([mi, g.idx])[0];
            if (!Number.isFinite(px)) return NaN;
            return Math.min(px, rightLimit - TL.mark);
          };
          const leftStart = startOf(g.left);
          const rightStart = startOf(g.right);
          if (!Number.isFinite(leftStart) || !Number.isFinite(rightStart)) return null;
          /* 筛选口径**不变**：仍按两个标记圆心的距离（= 两个左边缘的距离）。
             改按空档宽度筛的话，胶囊一伸长，原本该显示的文案会成片消失。 */
          if (rightStart - leftStart < TL.gapMinPx) return null;
          const endPx = api.coord([g.leftEnd, g.idx])[0];
          const leftEdge = leftStart + Math.max(TL.mark,
            Number.isFinite(endPx) ? Math.min(endPx, rightLimit) - leftStart : 0);
          /* 两期挨得极近、胶囊把空档吃光时，退回两枚胶囊圆心的中点 */
          const x = leftEdge < rightStart
            ? (leftEdge + rightStart) / 2
            : (leftStart + rightStart) / 2 + TL.mark / 2;
          /* 中点不在视野里就不画 */
          if (x < cs.x || x > cs.x + cs.width) return null;
          return {
            type: 'text',
            style: {
              text: `${g.days}`,
              x,
              y: mid[1],
              fill: '#7b8794',
              fontSize: 10,
              fontFamily: 'system-ui, "Microsoft YaHei", sans-serif',
              align: 'center',
              verticalAlign: 'middle',
            },
          };
        },
      }] : []),
    ],
  };

  return {
    axisOption,
    bodyOption,
    monthCount,
    xMin,
    xMax,
    markCount: markRefs.length,
  };
}
