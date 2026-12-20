/**
 * 全局常量：卡池类型、分类、服务器字段、阈值、列宽。
 * 这些值同时被数据层与视图层使用，改动时注意 `akGachaDocs/site/工作指令.md` 里的口径说明。
 */

/** 卡池 type → 展示名 */
export const TYPE_LABEL = {
  double: '常驻标准寻访',
  classic: '常驻中坚寻访',
  clafes: '中坚甄选',
  limcel: '限定寻访·庆典',
  limspr: '限定寻访·春节',
  limsum: '限定寻访·夏季',
  joint: '联合行动',
  stdfes: '定向甄选',
  mainfes: '前路回响',
  single: '单六寻访',
  five: '双五寻访',
  collab: '联动寻访',
  stdnew: '跨年欢庆·标准',
  clanew: '跨年欢庆·中坚',
};

/**
 * type → 大类。
 * ⚠️ 这份映射**以前放在 `data/banner-categories.json` 里，现已移入本文件**并删掉了那个 JSON ——
 * 它与服务器无关（各服共用），没必要当数据文件去 fetch，放在常量里还能让核对脚本直接引用。
 */
export const BANNER_CATEGORIES = {
  double: '标准寻访',
  joint: '标准寻访',
  stdfes: '标准寻访',
  mainfes: '标准寻访',
  single: '标准寻访',
  five: '标准寻访',
  classic: '中坚寻访',
  clafes: '中坚寻访',
  limcel: '限定寻访',
  limspr: '限定寻访',
  limsum: '限定寻访',
  collab: '其他寻访',
  stdnew: '其他寻访',
  clanew: '其他寻访',
};

/** 筛选用：类型的列举顺序（右栏的类型按钮组按这个顺序排列，核对脚本也会用） */
export const TYPE_ORDER = Object.keys(TYPE_LABEL);

/** 「其他寻访」大类下的 type（解包收录，JSON 里不填干员） */
export const OTHER_TYPES = ['collab', 'stdnew', 'clanew'];

/**
 * UP 历史页的类型筛选**不显示「其他寻访」**（用户 2026-12-10 指定）：
 * 该大类只在卡池列表、跨服卡池对比的寻访筛选里出现。
 */
export const UP_HISTORY_TYPES = TYPE_ORDER.filter((t) => BANNER_CATEGORIES[t] !== '其他寻访');

/** 大类展示顺序 */
export const CAT_ORDER = ['标准寻访', '中坚寻访', '限定寻访', '其他寻访'];

/** 大类 → 其下的 type（右栏的类型按钮组按这个分组渲染） */
export const TYPES_BY_CATEGORY = CAT_ORDER.map((cat) => ({
  cat,
  types: Object.keys(BANNER_CATEGORIES).filter((t) => BANNER_CATEGORIES[t] === cat),
}));

/**
 * 卡池大类 → 颜色。
 * 全站统一：UP 历史时间轴的标记、卡池列表/统计页的「大类」徽章都用这套。
 */
export const CAT_COLOR = {
  标准寻访: '#FFD524',
  中坚寻访: '#0098DC',
  限定寻访: '#8b5cf6',
  其他寻访: '#64748b',
};

/** 大类 → 徽章用的 CSS 类名 */
export const CAT_CLASS = {
  标准寻访: 'c-std',
  中坚寻访: 'c-mid',
  限定寻访: 'c-lim',
  其他寻访: 'c-oth',
};

/** 大类颜色对应的前景色（**画在饱和色底上**：黄底用深字，蓝紫底用白字） */
export const CAT_INK = {
  标准寻访: '#5c4500',
  中坚寻访: '#ffffff',
  限定寻访: '#ffffff',
  其他寻访: '#ffffff',
};

/** 大类颜色的**浅色底**（用作表头 / 卡片标题栏，避免大面积饱和色刺眼） */
export const CAT_TINT = {
  标准寻访: '#fff8d9',
  中坚寻访: '#e6f5fd',
  限定寻访: '#f2ecfe',
  其他寻访: '#f1f5f9',
};

/** 大类颜色的**深色墨**（画在浅底上写字用，保证对比度） */
export const CAT_DEEP = {
  标准寻访: '#7a5c00',
  中坚寻访: '#00628f',
  限定寻访: '#5b21b6',
  其他寻访: '#334155',
};

/**
 * **商店兑换 = 绿色**（全站统一：卡池列表的「店」标记、统计表的「商店兑换」组、
 * UP 历史里进店的小圆点、各处 tooltip）。
 * 取的是偏深的绿（白字可读），配浅绿底做表头 —— 与蓝白主色和谐、不刺眼。
 */
export const SHOP = {
  color: '#15803d', // 主色（白字/白描边可读）
  tint: '#e8f7ee', // 浅底（表头 / 标记填充）
  border: '#9fd9b8', // 浅底上的描边
  ink: '#0f5132', // 浅底上的深色字
};

/**
 * UP 历史时间轴的纵轴排序（右栏按钮组）。
 * 两个维度 × 两个方向 —— 界面固定渲染成两行「左标签 + 右侧升/降序分段按钮」，
 * 所以这里按维度成对给出，避免在模板里硬编码 4 组 id。
 */
export const UP_SORT_ROWS = [
  { label: '实装日期', asc: 'release-asc', desc: 'release-desc' },
  { label: '最近 UP', asc: 'lastUp-asc', desc: 'lastUp-desc' },
];

/** 干员实装日字段：各服一份，靠字段名区分 */
export const SERVER_FIELD = {
  sc: 'scReleaseDate',
  en: 'enReleaseDate',
  tc: 'tcReleaseDate',
};

/**
 * 干员**进入常驻中坚寻访**的日期字段：各服一份。
 * ⚠️ 国服那个叫 `scClassicDate`（**2026-10-12 由 `classicDate` 改名**，一并补上了 `sc` 前缀，
 * 三服命名终于对齐）；改名前的注释专门提醒过「别想当然写成 scClassicDate」，现在正好反过来。
 * 语义（**2026-12-20 起**）= 该干员**开始能在中坚寻访里抽到**的日期；
 * ⚠️ 以前这个字段存的是「移出标准寻访」的日期，现已拆到 `SERVER_EXCLUDE_FIELD`。
 */
export const SERVER_CLASSIC_FIELD = {
  sc: 'scClassicDate',
  en: 'enClassicDate',
  tc: 'tcClassicDate',
};

/**
 * 干员**离开标准寻访**（进而不在标准池里轮换）的日期字段：各服一份（2026-12-20 新增）。
 * 语义 = 从【标准寻访】/【限定寻访】移出的日期，比 `SERVER_CLASSIC_FIELD`（进入中坚）早 7~20 天。
 * **站点的一切「标准 / 中坚」切点都用这个字段**：
 *   · 统计页分表（`lib/stats.js` 的 `isMidAt`）
 *   · UP 历史右栏「隐藏已进中坚」（`lib/upHistory.js` 的 `hideMid`）
 *   · UP 历史横条从标准色切成空档色（`lib/upTimeline.js` 的 `cutMonthOf`）
 */
export const SERVER_EXCLUDE_FIELD = {
  sc: 'scExcludeDate',
  en: 'enExcludeDate',
  tc: 'tcExcludeDate',
};

/**
 * **「首次轮换」的口径**（首次UP间隔页的两种统计模式之一，用户 2026-10-02 指定）：
 * 进入「常驻标准寻访 / 联合行动 / 定向甄选 / 前路回响」这四类卡池，**不看进店标记**。
 *
 * ⚠️ **不含中坚寻访**（常驻中坚 / 中坚甄选）—— 实测三服把它们加进来结果**完全一致**
 * （中坚干员的首次标准 UP 必然更早，日期集合一个都不变），所以按这四类即可。
 *    ⚠️ 2026-10-31 加了「卡池类型」切换之后，这句话只对**标准**模式成立：
 *       中坚模式要单独看常驻中坚，见下面的 `MID_FIRSTUP_TYPES`。
 * ⚠️ 也不含单六寻访 / 双五寻访（那两类算「标准寻访」大类，但不是轮换池）。
 */
export const ROTATION_TYPES = ['double', 'joint', 'stdfes', 'mainfes'];

/**
 * 首次UP间隔页的**卡池类型**切换（右栏最上方，用户 2026-10-31 加）：
 * - `std` 标准寻访：**排除**中坚两类；
 * - `mid` 中坚寻访：**只取常驻中坚寻访**（见 `MID_FIRSTUP_TYPES`）。
 */
export const FIRST_UP_POOLS = [
  { id: 'std', label: '标准寻访' },
  { id: 'mid', label: '中坚寻访' },
];

/** 中坚寻访的两个 type（大类层面）。标准模式要把这**两个都排除**。 */
export const MID_BANNER_TYPES = ['classic', 'clafes'];

/**
 * 「中坚」模式只认这一个 —— **常驻中坚寻访**。
 *
 * ⚠️ **刻意不含中坚甄选（`clafes`）**（用户 2026-10-31 明确）：甄选是「自选 30+ 位中坚干员」的
 *    一次性池，每期一次放一大批 —— 放进来会让一大批干员的「首次」挤到甄选那一天，
 *    把整条间隔曲线打乱（实测：含甄选 110 人 / 只看常驻 102 人，且 62 人的首次日期会提前）。
 * ⚠️ 所以这里的口径与 `BANNER_CATEGORIES` 的**「中坚寻访」大类不一样**（大类含 clafes），
 *    别为了「统一」改成按大类判断。
 */
export const MID_FIRSTUP_TYPES = ['classic'];

/**
 * 首次UP间隔页的两种统计模式（右栏切换）。
 * ⚠️ 右栏按钮组的顺序、卡片头的口径文案、分节标题、tooltip 都从这份映射取词，
 * 别再各处硬编码「首次进店 / 首次轮换」。
 */
export const FIRST_UP_MODES = [
  { id: 'shop', label: '首次进店' },
  { id: 'rotation', label: '首次轮换' },
];
export const FIRST_UP_MODE_LABEL = Object.fromEntries(FIRST_UP_MODES.map((m) => [m.id, m.label]));

/** 距今天数着色阈值（出率提升 / 商店兑换共用） */
export const WARN_DAYS = 180; // ≥ 180 天标黄
export const DANGER_DAYS = 365; // ≥ 365 天标红

/**
 * 卡池列表的列宽（px）—— 既决定各列的**比例**（`width: w/total%`），
 * 也作为各列的 **min-width 下限**；合计 1120px 是表格的 `min-width`，
 * 低于它才横向滚动，宽屏时按比例铺满。
 *
 * ⚠️ 2026-11-03 由 7 列改成 6 列：**「大类」列删掉了**，那套配色改套在「类型」上
 *    （见 `CAT_CLASS`；`BannerTable.vue` 的类型徽章直接用 `.badge.cat`）。
 *    同时去掉的是 105px 那一档（原「大类」列）。
 */
export const BANNER_COLS = [190, 130, 100, 100, 280, 320];

/**
 * **跨服卡池对比**页的列宽（px），合计 **1158** —— 与 `BANNER_COLS` 同一套用法
 * （`width: w/total%` + `minWidth: w`，表格 `min-width` = 合计）。
 *
 * 列序：卡池名称 / 类型 / 国服开始日期 / 国际服开始日期 / 繁中服开始日期 /
 *       SC-EN时间差 / SC-TC时间差 / EN-TC时间差 / 出率提升
 *
 * ⚠️ **日期列不能低于 124、差值列不能低于 110**：`table.grid th` 是 `white-space:nowrap;
 *    overflow:hidden`，表头还带一个 `▲` 排序三角。真机量过（1600px 视口）：
 *    「国际服开始日期▲」需要 119px、「SC-EN时间差▲」需要 106px —— 给少了会**静默裁字**，
 *    静态断言抓不到（第一版给 116 / 100，实测两个日期列 + 三个差值列都被裁了 3~6px）。
 */
export const CROSS_COLS = [240, 130, 124, 124, 124, 110, 110, 110, 140];

/** 统计页四个分节的锚点（顶栏定位按钮用）——要与 StatsView 里的分区标题文案一致 */
export const STAT_SECTIONS = [
  { id: 's-6-std', label: '六星干员·标准寻访' },
  { id: 's-6-mid', label: '六星干员·中坚寻访' },
  { id: 's-5-std', label: '五星干员·标准寻访' },
  { id: 's-5-mid', label: '五星干员·中坚寻访' },
];
