/**
 * lib/customBanners.js
 * ----------
 * **自定义卡池**（浏览器本地自设）—— 数据层。
 *
 * 口径的权威说明在 `akGachaDocs/site/自定义卡池功能预研.md`（用户 2026-10-05 拍板）。
 * 本文件只负责实现四件事：
 *   1. **本地存储的读写与容错** —— 全站唯一一处持久化（此前 0 处）；
 *   2. **写入前校验**：类型白名单 / 日期 / **进店数量硬校验** + 六星五星数量**只提醒**；
 *   3. **名字生成**（空名才生成）与 `自定义_` 前缀、id 合成；
 *   4. **与已有卡池去重**（同一场就不重复显示）。
 *      ⭐ 2026-12-17 起「已有卡池」包含**网站自定义卡池**（`banners_custom_<srv>.json`）：
 *      优先级 **正式数据 > 网站自定义卡池 > 本地自定义卡池**（判据见 `coveredBy()`）。
 *
 * ⭐⭐ **2026-10-19 存储结构升到 v3：每条自设 = 一个「与数据库同构」的卡池对象**
 *    （用户要求「把自定义卡池里每个卡池的 json 的字段改成和数据库里每个卡池的 json 差不多一致」）：
 *
 *      {
 *        "scName": "自定义_凯尔希池",          // 最终显示名（含前缀）
 *        "type": "single",
 *        "startDate": "2026-10-20",
 *        "endDate": "2026-11-03",
 *        "upOperators": [                       // 取代 v2 的 star6 / star5 / shop 三个平行数组
 *          { "scCharName": "凯尔希", "charId": "char_003_kalts",
 *            "rarity": 6, "isLimited": false, "isShop": false }
 *        ],
 *        "rerunKind": "首发",                   // 只有单六寻访才有这个键（与 DB 一致）
 *        "canRerun": true,                      // 同上；**自动推导**，不可手填
 *        "server": "sc",                        // 自设专有
 *        "uid": 3                               // 自设专有（去重 / 合成 id 用）
 *      }
 *
 *    与 `akGachaResource/data/banners_<server>.json` 的条目相比**只多 `server` / `uid`**、
 *    少一个 `enName`（自设没有英文名）。
 *    · `scName` 存的是**最终显示名**（带 `自定义_`）—— v2 及以前存的是用户输入的**原始名**；
 *    · `endDate` 表单不给输入框，恒为「开始日 + 14 天」；**但手工改 JSON 时以你写的为准**
 *      （只要求格式合法且晚于开始日）；
 *    · `rerunKind` ∈ 首发 / 返场 / 复刻；`canRerun` = `type === 'single' && rerunKind === '首发'`。
 *      ⚠️ 这是**简化口径**：DB 里 `canRerun` 还要求「之后确实没被复刻过」（60 个首发里
 *      只有 27 个 true）—— 自设卡池没有后续记录可言，所以按用户 2026-10-19 的规则直接推。
 *
 * ⚠️ v1 / v2 的老数据**自动迁移并写回**（`loadEntries`），导入老文件同样自动转换
 *    （`parseImport`）；入口统一是 `toEntry()`（幂等，三种形态都吃）。
 * - 三服的自设混在**一个数组**里，每条自带 `server`；切服只是切视图，不换 key。
 * - 解析失败 / 版本不符 **一律当空数组，绝不抛异常**（本地存储里可能是任何脏数据）；
 *   `localStorage` 不存在（SSR / 隐私模式）时同样静默返回空 —— `verify-render` 走 SSR，必须容错。
 */
import { TYPE_LABEL } from './constants.js';
import { diffDays, shiftDays } from './date.js';

/** 本地存储 key（**独占一个**，别与将来其它持久化混用） */
export const STORAGE_KEY = 'akgacha:custom-banners';

/**
 * 存储结构版本。
 *   v1 = 2026-10-12 之前（`name` + 名字数组 / 顿号文本）
 *   v2 = 2026-10-12 的字段规范化（`scName` + `[{ scCharName, charId }]`）
 *   v3 = **2026-10-19 与 DB 同构**（`upOperators` + `endDate` + `rerunKind` / `canRerun`）
 * 老版本都会自动迁移并写回（`loadEntries`），老导出文件也能直接导入（`parseImport`）。
 */
export const STORE_VERSION = 3;

/**
 * 允许的类型（用户 2026-10-05 收窄到 6 个）。
 * 即「标准寻访大类掐掉 `mainfes`（前路回响）与 `five`（双五寻访），中坚两大类全收，限定全不收」。
 */
export const CUSTOM_TYPES = ['double', 'joint', 'stdfes', 'single', 'classic', 'clafes'];

/** 名字前缀 —— 站点上一眼能看出「这是自设数据」 */
export const NAME_PREFIX = '自定义_';

/**
 * 去重的「时间相近」阈值：**开始日**相差 ≤ 7 天（只比开始日，不比区间重叠）。
 * ⚠️ 2026-12-18 由 15 天收紧到 7 天（用户定），并与"只看类型、不看名字 / 干员"一起生效。
 */
export const NEAR_DAYS = 7;

/**
 * 自设卡池的时长（天）—— 用户 2026-10-06 定：**表单不给结束日期**，一律「开始日 + 14 天」。
 * ⚠️ 2026-10-19 起 `endDate` 会**写进存储**（与 DB 同构），手工改 JSON 时可覆盖这个派生值。
 */
export const DURATION_DAYS = 14;

/**
 * 「卡池开启类型」的取值（= DB 的 `rerunKind`）—— 用户 2026-10-19 加。
 * ⚠️ **只有单六寻访（`single`）才有这个概念**（DB 里 85 个带它的池全是单六），
 *    其余类型不写这两个键。
 */
export const RERUN_KINDS = ['首发', '返场', '复刻'];

/** 由开始日算结束日 —— 表单路径的**唯一**结束口径（手工 JSON 里写了就听你的） */
export const endDateOf = (startDate) =>
  (/^\d{4}-\d{2}-\d{2}$/.test(startDate || '') ? shiftDays(startDate, DURATION_DAYS) : '');

/**
 * `canRerun` 的推导规则（用户 2026-10-19 定）：**单六寻访 + 首发** 才是 true。
 * ⚠️ 见文件头：这是比 DB 更宽的简化口径（DB 还要求「之后没被复刻过」）。
 */
export const computeCanRerun = (type, rerunKind) =>
  type === 'single' && rerunKind === RERUN_KINDS[0];

/**
 * 弹窗里干员名前面那个「**标 / 中**」一字标记 —— 该干员在此刻属**标准**还是**中坚**寻访。
 *
 * @param {string|null} excludeDate 该服「离开标准寻访」的日期（`operators.json` 的
 *        `scExcludeDate` / `enExcludeDate` / `tcExcludeDate`；`null` = 还在标准寻访）
 * @param {string} today           **当前现实时间**（`localToday()`）
 * @returns {'标'|'中'}
 *
 * 口径与右栏「隐藏已离开标准寻访的干员」**一致**（那边用可改的参考日期当判据时点，
 * 这里按用户 2026-10-06 的要求用**现实时间**）；相等当天即算「中」（闭区间）。
 * ⚠️ 判据用「离开标准寻访」日而不是「进入中坚寻访」日（2026-12-20 拆分字段后两者不同，
 *    前者早 7~20 天；离开标准池那天起就不再算标准干员）。
 * ⚠️ **只作提醒，不校验跟所选卡池类型是否相符**（用户明确不要强制）。
 */
export const midTag = (excludeDate, today) =>
  (excludeDate && excludeDate <= today ? '中' : '标');

/**
 * **进店数量的硬校验**（用户 2026-10-05 定）。
 * 依据：三服全部 1190 个卡池无一例外 —— `double` / `classic` 恒为 1×6★ + 1×5★，其余 4 类恒为 0。
 */
const SHOP_COUNT = { double: 2, classic: 2, joint: 0, stdfes: 0, single: 0, clafes: 0 };

/**
 * 该类型的卡池**有没有「进店」（商店兑换）** —— 口径与上面的硬校验同源（`SHOP_COUNT > 0`）。
 * 只有**两种常驻寻访**（常驻标准 `double` / 常驻中坚 `classic`）才有进店；
 * 其余四类恒为 0 → 弹窗里那个框**灰掉、不可编辑**（2026-10-24 用户定：先做成隐藏，当天改灰显）。
 * ⚠️ 别在 UI 里另写一份 `type === 'double' || type === 'classic'` —— 以后加类型会漏。
 * @param {string} type
 */
export const hasShop = (type) => (SHOP_COUNT[type] ?? 0) > 0;

/** 常见构成 `[六星数, 五星数]` —— **只用于「提醒」，不做硬校验**（见 validate 的说明） */
const COMPOSE_HINT = {
  double: [2, 3], joint: [4, 6], stdfes: [6, 6], single: [1, 2], classic: [2, 3], clafes: [12, 24],
};

/* ---------------------------------------------------------------- 基础工具 */

const isDate = (d) => /^\d{4}-\d{2}-\d{2}$/.test(d || '');

/**
 * 名字数组**追加并去重**（保持原顺序，新的接在后面）。
 *
 * 用途：弹窗「批量粘贴」按星级分流后**追加**进六星 / 五星两栏（用户 2026-10-24 定：
 * 五星和六星要分开粘，所以不能替换 —— 第一次粘六星、第二次粘五星，两次都得留住）。
 * 抽成纯函数是为了能直接测顺序与去重（组件那层 SSR 测不到交互）。
 * @param {string[]} existing 现有选择
 * @param {string[]} incoming 新来的（`distributeOps` 已去过重）
 * @returns {string[]}
 */
export function mergeOps(existing, incoming) {
  const out = [...existing];
  const seen = new Set(existing);
  for (const n of incoming) {
    if (seen.has(n)) continue;
    seen.add(n);
    out.push(n);
  }
  return out;
}

/**
 * 干员名列表 → 数组。
 * ⚠️ **两种都吃**：新数据是**数组**（弹窗里用多选框），老数据是**顿号分隔的文本**
 *    （2026-10-06 之前的存法）—— 老数据不能因为改了 UI 就废掉。
 * ⚠️ 分隔符包含 **`/` `／` `|` `｜`**（2026-10-24 加，给弹窗的「批量粘贴」用：
 *    用户给的格式是 `老鲤/艾丽妮/凯尔希`，也常写成 `林 / 赤刃明霄陈` 这种带空格的）。
 *    安全前提：**干员表里没有任何 `scName` 含空白或 `/ |`**（实测 232 位，见当日日志）→
 *    按空白切不会切断名字；`·`（凯尔希·思衡托 / 德·托莱多 / 维娜·维多利亚）不在分隔符里。
 */
export const splitList = (v) => {
  const arr = Array.isArray(v)
    ? v
    : String(v ?? '').split(/[、,，;；/／|｜\s]+/);
  return arr.map((s) => String(s).trim()).filter(Boolean);
};

/**
 * 批量粘贴里的干员名归一：把**繁中名**（`operators.json` 的 `tcName`）换成站内通用的
 * **国服名**（`scName`）—— 2026-12-23 用户要求「批量粘贴增加识别繁中名」。
 *
 * 三种情况都覆盖：
 *  - 本来就是 `scName`（`银灰`）→ 原样返回（即使将来某个 `tcName` 与别的 `scName` 撞名，
 *    也以国服名优先）；
 *  - 是某个 `tcName`（`銀灰` / `凱爾希`）→ 返回对应的 `scName`（`银灰` / `凯尔希`）；
 *  - 两个都不是（`兜帽人`）→ 原样返回，交给 `distributeOps` 归到 `unknown` 列出来。
 * 干员表实测 237 位 `tcName` 齐全、互不重复、也不与任何 `scName` 撞名（verify-data 有断言）。
 *
 * @param {string} name 粘贴里的名字
 * @param {Record<string, {scName:string, tcName?:string}>} operators 干员表（按 `scName` 索引，即 `site.operators`）
 * @returns {string} 站内通用名（查不到就是原来的写法）
 */
export function resolveOpName(name, operators) {
  if (operators[name]) return name;
  for (const op of Object.values(operators)) {
    if (op.tcName === name) return op.scName;
  }
  return name;
}

/**
 * 「批量粘贴」的干员名 → 按星级分流（2026-10-24 用户要求）。
 *
 * 输入是一整串名字（`老鲤/艾丽妮/凯尔希` 或 `林 / 赤刃明霄陈 / 可露希尔`），
 * 分隔符与空白处理全交给 `splitList`，这里只做**按星级归类 + 去重 + 报未识别**。
 *
 * 口径（用户 2026-10-24 拍板）：
 * - **按干员表里的星级自动分流**（六星 → `six`、五星 → `five`），不额外猜；
 * - **查不到的名字跳过**，进 `unknown` 让界面列出来（不错字就一个字都填不了太苛刻）；
 * - 同一串里**重复的名字只算一次**，返回顺序 = 粘贴顺序。
 * - ⚠️ 2026-12-23 起支持**繁中名**：`canonicalOf` 先把写法归一（传 `resolveOpName`），
 *   之后的去重 / 查星级 / 返回名单都用归一后的国服名（`銀灰` → `银灰`，`銀灰/银灰` 只算一次）；
 *   只有 `unknown` 里保留用户原来的写法，方便他对照。
 *
 * @param {string|string[]} text
 * @param {(name:string)=>number|null} rarityOf 名字 → 星级（查不到给 null）
 * @param {(name:string)=>string} [canonicalOf] 写法归一（默认原样返回；传 `resolveOpName` 可认繁中名）
 * @returns {{six:string[], five:string[], unknown:string[]}}
 */
export function distributeOps(text, rarityOf = () => null, canonicalOf = (n) => n) {
  const six = [];
  const five = [];
  const unknown = [];
  const seen = new Set();
  for (const raw of splitList(text)) {
    const n = canonicalOf(raw) || raw;
    if (seen.has(n)) continue;
    seen.add(n);
    const r = rarityOf(n);
    if (r === 6) six.push(n);
    else if (r === 5) five.push(n);
    /* 查不到 → unknown（保留用户原来写的字，方便对照）；⚠️ 万一将来出现 4★ 等其它星级也按
       「放不进去」处理，别默默塞进五星（那会让数据错得很难查）。 */
    else unknown.push(raw);
  }
  return { six, five, unknown };
}

/**
 * 干员列表归一化 → `[{ scCharName, charId }]`（**表单层**用，v3 的 `upOperators` 由它加工而来）。
 * **三种形态都吃**：
 *   · v2 对象数组 `[{ scCharName, charId }]`
 *   · v1 名字数组 `['克莱门莎']`
 *   · v0 顿号分隔文本 `'克莱门莎、德·托莱多'`
 * 名字为空的条目丢掉；`charId` 缺失时用 `charIdOf(name)` 补，仍查不到就是 `null`
 * （用户 2026-10-12 定：允许强存「不在干员表里」的新干员，charId 写 null、不阻止保存）。
 */
export function toOpList(v, charIdOf = () => null) {
  const arr = Array.isArray(v) ? v : String(v ?? '').split(/[、,，;；\s]+/);
  const out = [];
  for (const raw of arr) {
    const o = raw && typeof raw === 'object'
      ? { scCharName: String(raw.scCharName ?? raw.name ?? '').trim(), charId: raw.charId ?? null }
      : { scCharName: String(raw ?? '').trim(), charId: null };
    if (!o.scCharName) continue;
    out.push({ scCharName: o.scCharName, charId: o.charId ?? charIdOf(o.scCharName) ?? null });
  }
  return out;
}

/** 归一化后的干员列表 → **名字数组**（比较 / 去重 / 校验都用它） */
export const opNames = (list) => toOpList(list).map((o) => o.scCharName);

/**
 * `upOperators` 归一化：补齐 `charId` / `rarity` / `isLimited` / `isShop` 四个键，
 * 键序与 DB 一致。`rarity` 只认 6，其余一律按 5（自设只允许五六星）。
 */
const normalizeUpOperators = (list, charIdOf = () => null) => {
  const out = [];
  for (const raw of (list || [])) {
    const o = raw && typeof raw === 'object' ? raw : { scCharName: raw };
    const name = String(o.scCharName ?? o.name ?? '').trim();
    if (!name) continue;
    out.push({
      scCharName: name,
      charId: o.charId ?? charIdOf(name) ?? null,
      rarity: Number(o.rarity) === 6 ? 6 : 5,
      isLimited: !!o.isLimited,
      isShop: !!o.isShop,
    });
  }
  return out;
};

/** v2 及以前的 `star6 / star5 / shop` 三个平行数组 → `upOperators` */
const opsFromLegacy = (old, charIdOf = () => null) => {
  const shop = new Set(opNames(old.shop));
  const mk = (rarity, list) => toOpList(list, charIdOf).map((o) => ({
    scCharName: o.scCharName,
    charId: o.charId,
    rarity,
    isLimited: false,
    isShop: shop.has(o.scCharName),
  }));
  return [...mk(6, old.star6), ...mk(5, old.star5)];
};

/* ---------- 从 v3 条目里按维度取子集（校验 / 去重 / 弹窗都走它们） ---------- */

const opsOf = (entry, rarity) => (entry?.upOperators || []).filter((o) => (o?.rarity || 0) === rarity);
/** 六星干员（`upOperators` 里 rarity === 6 的那些） */
export const sixOf = (entry) => opsOf(entry, 6);
/** 五星干员 */
export const fiveOf = (entry) => opsOf(entry, 5);
/** 进店干员 */
export const shopOf = (entry) => (entry?.upOperators || []).filter((o) => o?.isShop);
/** `upOperators` 里的名字数组 */
export const namesOf = (list) => (list || []).map((o) => o?.scCharName).filter(Boolean);

/**
 * 剥掉已有的 `自定义_` 前缀（**循环剥**，脏数据里叠了两层也清得掉）。
 * 用途：编辑一条老条目时，名字里已经带了前缀，不剥就会叠成 `自定义_自定义_x`。
 */
export const stripPrefix = (name) => String(name ?? '').replace(/^(?:自定义_)+/, '').trim();

const pad4 = (n) => String(n).padStart(4, '0');

/* ⚠️ 自设卡池的 `upOperators` 也走**全站统一排序**（2026-11-04 用户要求）：
   星级 → 限定/首发/进店 → 实装日 → charId，口径与爬虫侧
   `akGachaResource/scripts/lib/banner-ops.mjs` 完全一致（站点侧实现在 `lib/bannerOps.js`）。 */
import { sortUpOperators } from './bannerOps.js';

/**
 * 本文件里对外暴露的 `releaseOf` 一律是 **「干员名 → 实装日」**（与 `charIdOf` 同款，
 * 因为自设卡池从头到尾都是按名字走的：表单、存储、导入 JSON 都只存名字）。
 * ⚠️ 但 `sortUpOperators` 的回调收的是**整个 op 对象** —— 这里包一层，
 *    别像 2026-11-04 第一版那样直接把「按名字」的回调塞进去：
 *    那样 `operators[对象]` 恒为 undefined、实装日全成 null，顺序只会「看起来有点怪」，
 *    不会报任何错（同一类错在爬虫侧的 `extractMid` 也踩过一次）。
 */
const relOfOp = (releaseOf) => (releaseOf ? (op) => releaseOf(op.scCharName) : null);

/* ---------------------------------------------------------------- 序号与自动开始日（2026-11-03） */

/**
 * **带序号**的五类卡池 —— 用户 2026-11-03 定：名字一律由系统生成
 * （`自定义_<类型><序号>`），弹窗里**不给输入框**；序号 = 库里该类型最新一期的序号 + 1。
 *
 * ⚠️ 其余类型（只剩 `single`）仍可自己起名 —— 单六寻访没有「第 N 期」的概念。
 * @type {string[]}
 */
export const SERIAL_TYPES = ['double', 'joint', 'stdfes', 'classic', 'clafes'];

/** 该类卡池的名字是否由系统按序号生成（= 弹窗里名字只读） */
export const hasSerial = (type) => SERIAL_TYPES.includes(type);

/**
 * **开始日自动接上一期结束日**的三类（用户 2026-11-03 定）：
 * - `double` 常驻标准寻访 —— 自己一条链
 * - `classic` / `clafes` —— **合成一条链**：两者无缝衔接，上一期可能是任一类
 *
 * ⚠️ 联合行动 / 定向甄选**不自动**（档期不连续，隔几周几个月才来一次）→ 仍由用户填。
 * ⚠️ 自动只是**默认值**：日期输入框还在，随时能改（用户明确「允许手动再调整」）。
 */
export const AUTO_START_TYPES = ['double', 'classic', 'clafes'];

/** 该类卡池的开始日是否自动接上一期 */
export const hasAutoStart = (type) => AUTO_START_TYPES.includes(type);

/** 「中坚」那两类共用一条时间链 —— 无缝衔接，上一期的结束日就是下一期的开始日 */
const MID_CHAIN_TYPES = ['classic', 'clafes'];

/** `type` 属于哪条时间链（中坚两类合并成一条，其余各成一条） */
export const chainOf = (type) => (MID_CHAIN_TYPES.includes(type) ? MID_CHAIN_TYPES : [type]);

/**
 * 从卡池里取**序号**（`常驻标准寻访196` → 196）。
 * ① 已公布卡池的 `id` 带 4 位补零序号（`20261022_double_0196`）—— 最权威，优先用；
 * ② 自设条目没有 id，只能从名字尾部取 → **只认 1~3 位**：4 位是旧版自动名里的 `MMdd`
 *    （`自定义_常驻标准寻访0107`），把它当序号会把下一期算成 108。
 *
 * @param {{id?:string, scName?:string, name?:string}} banner
 * @returns {number|null} 取不到给 null（名字里压根没有数字，或数字是 4 位的 MMdd）
 */
export function serialOf(banner) {
  const idm = /_(\d{4})$/.exec(String(banner?.id || ''));
  if (idm) return Number(idm[1]);
  const name = stripPrefix(banner?.scName ?? banner?.name ?? '');
  const m = /(\d+)$/.exec(name);
  return m && m[1].length <= 3 ? Number(m[1]) : null;
}

/**
 * 该类型**下一期**的序号 = 库里该类型最大序号 + 1。
 *
 * ⚠️ 入参要**同时**含已公布卡池与「已生效」的自设 —— 用户 2026-11-03 要求
 *    「连续自定义两个相同类型时，序号在已自定义的基础上再往后加」。
 * ⚠️ 别把**被去重吃掉**的自设算进来（它们不生效，序号会白白跳过一期）。
 *
 * @param {string} type
 * @param {Array} banners 已公布卡池 + 自设条目（都带 `type`，最好带 `scName` / `id`）
 * @returns {number}
 */
export function nextSerial(type, banners = []) {
  let max = 0;
  for (const b of banners) {
    if (b?.type !== type) continue;
    const n = serialOf(b);
    if (n !== null && n > max) max = n;
  }
  return max + 1;
}

/** 序号 → 展示名（**不含** `自定义_` 前缀）：`常驻标准寻访197` */
export const serialName = (type, serial) => `${TYPE_LABEL[type] || type}${serial}`;

/**
 * 该类型的**默认开始日** = 同一条时间链上最晚的结束日（即「上一期结束那天」）。
 *
 * 为什么用**结束日**而不是「结束日 + 1」：本站「进行中」是 `[开始日, 结束日)` ——
 * 结束日当天算已关闭（旧池当天 04:00 关、新池 16:00 开），所以下一期就是那一天开始。
 *
 * @param {string} type
 * @param {Array} banners 已公布卡池 + 自设条目（中坚两类会自动并成一条链）
 * @returns {string|null} `YYYY-MM-DD`；库里一条都没有时给 null（调用方退回今天）
 */
export function autoStartDate(type, banners = []) {
  const types = chainOf(type);
  let last = null;
  for (const b of banners) {
    if (!types.includes(b?.type)) continue;
    const end = b?.endDate;
    if (isDate(end) && (!last || end > last)) last = end;
  }
  return last;
}

/** 本地存储可用吗（SSR / 隐私模式下不可用） */
function storageAvailable() {
  try {
    return typeof localStorage !== 'undefined' && localStorage !== null;
  } catch {
    return false;
  }
}

/* ---------------------------------------------------------------- 名字与 id */

/**
 * 自动名（**不含前缀**）：**单六寻访** `<第一个六星名>池`；**其他类型** `<类型展示名><MMdd>`。
 * @param {string} type      卡池类型
 * @param {string} startDate 开始日（MMdd 取它）
 * @param {string[]} sixNames 六星名（单六寻访取第一个）
 */
export function autoName(type, startDate, sixNames = []) {
  if (type === 'single' && sixNames.length) return `${sixNames[0]}池`;
  return `${TYPE_LABEL[type] || type}${String(startDate || '').slice(5, 10).replace('-', '')}`;
}

/**
 * 生成展示名（**总是**带 `自定义_` 前缀）。
 * - 用户填了名字 → 用填的（先剥前缀，避免叠加）
 * - 空的 → `autoName()` 自动生成
 *
 * @param {{scName?:string, type?:string, startDate?:string, six?:string[], star6?:any}} entry
 *        表单层传 `six: form.star6`（名字数组）；老调用方传 `star6` 也吃。
 */
export function buildName(entry = {}) {
  const typed = stripPrefix(entry.scName);
  if (typed) return NAME_PREFIX + typed;
  const six = entry.six ? [...entry.six] : opNames(entry.star6);
  return NAME_PREFIX + autoName(entry.type, entry.startDate, six);
}

/** 合成 id：`YYYYMMDD_<type>_custom_<uid>` —— 与 wiki 的 id（数字后缀）不会撞 */
export const makeCustomId = (entry) =>
  `${String(entry.startDate).replace(/-/g, '')}_${entry.type}_custom_${pad4(entry.uid || 0)}`;

/* ---------------------------------------------------------------- 归一化 / 迁移 */

/**
 * 任意形态的条目 → **v3 条目**（幂等：v3 进 v3 出，一字不差）。
 * 迁移（v1 / v2）、导入、手写 JSON、以及 `entryToBanner` 都走这里。
 *
 * @param {object} raw 任何版本的记录
 * @param {(name:string)=>(string|null)} [charIdOf] 干员名 → charId（补老数据用）
 * @param {{ defaultRerunKind?: string|null }} [opts]
 *        `defaultRerunKind`：单六寻访缺 `rerunKind` 时填什么（**迁移**时填「首发」；
 *        导入手写 JSON 时留 null → 交给 `validate` 报错，别替用户猜）
 */
export function toEntry(raw, charIdOf = () => null, { defaultRerunKind = null, releaseOf = null } = {}) {
  const old = raw || {};
  const type = old.type;
  const startDate = old.startDate;
  const upOperators = Array.isArray(old.upOperators)
    ? normalizeUpOperators(old.upOperators, charIdOf)
    : opsFromLegacy(old, charIdOf);
  const wantRerun = type === 'single';
  const rerunKind = wantRerun
    ? (RERUN_KINDS.includes(old.rerunKind) ? old.rerunKind : defaultRerunKind)
    : null;
  const out = {
    scName: buildName({ scName: old.scName, type, startDate, six: namesOf(opsOf({ upOperators }, 6)) }),
    type,
    startDate,
    endDate: isDate(old.endDate) ? old.endDate : endDateOf(startDate),
    upOperators,
  };
  /* ⚠️ 只有单六寻访才写 `rerunKind` / `canRerun` —— 与 DB 的 schema 一致
     （DB 里 345 个池只有 85 个单六带这两个键）。 */
  if (wantRerun) {
    out.rerunKind = rerunKind;
    out.canRerun = computeCanRerun(type, rerunKind);
  }
  out.server = old.server;
  out.uid = old.uid;
  /* 统一排序（幂等）—— 老的 v3 条目、导入的 JSON、迁移上来的都会在这里被排一次，
     所以存储里的顺序始终与刚保存时一致。口径见 `lib/bannerOps.js`。 */
  out.upOperators = sortUpOperators(out.upOperators, { type, releaseOf: relOfOp(releaseOf) });
  return out;
}

/** v1 条目（`name` + 名字数组 / 顿号文本）→ v3 */
export function migrateV1Entry(entry, charIdOf = () => null, releaseOf = null) {
  const old = entry || {};
  return toEntry(
    { ...old, scName: old.scName ?? old.name },
    charIdOf,
    { defaultRerunKind: RERUN_KINDS[0], releaseOf },
  );
}

/** v2 条目（`scName` 原始名 + `star6/star5/shop`）→ v3 */
export function migrateV2Entry(entry, charIdOf = () => null, releaseOf = null) {
  return toEntry(entry, charIdOf, { defaultRerunKind: RERUN_KINDS[0], releaseOf });
}

/* ---------------------------------------------------------------- 读写 */

/**
 * 读全部自设（三服混在一起）。任何异常都返回空数组。
 *
 * ⭐ **老版本自动迁移并写回**（v1 / v2 → v3，幂等）：
 *    不写回的话每次打开都要迁一遍，导出的 JSON 也会夹着旧格式。
 *
 * @param {{charIdOf?: (name:string)=>(string|null)}} [opts] 干员名 → charId（迁移老数据用）
 */
export function loadEntries({ charIdOf = () => null, releaseOf = null } = {}) {
  if (!storageAvailable()) return [];
  try {
    const raw = JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null');
    if (!raw || !Array.isArray(raw.banners)) return [];
    const base = raw.banners.filter((e) => e && typeof e === 'object' && e.type && e.startDate);
    /* ⚠️ v3 条目**不做归一化**（原样返回），但顺序要按统一口径排一遍：
       2026-11-04 之前存下的老条目是旧顺序，不排的话「刚存的」与「以前存的」在列表里先后不一致。
       只排内存、**不写回存储**（顺序不是数据变更，下次编辑保存时自然落新顺序）。 */
    if (raw.version === STORE_VERSION) {
      return base.map((e) => ({
        ...e,
        upOperators: sortUpOperators(e.upOperators, { type: e.type, releaseOf: relOfOp(releaseOf) }),
      }));
    }
    const migrate = raw.version === 1 ? migrateV1Entry : (raw.version === 2 ? migrateV2Entry : null);
    if (!migrate) return [];
    const migrated = base.map((e) => migrate(e, charIdOf, releaseOf));
    saveEntries(migrated);
    console.info(`[自定义卡池] 本地存储 v${raw.version} → v${STORE_VERSION} 已自动迁移 ${migrated.length} 条`);
    return migrated;
  } catch {
    return [];
  }
}

/** 写回全部自设；返回是否成功（配额满 / 无本地存储 → false） */
export function saveEntries(list) {
  if (!storageAvailable()) return false;
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ version: STORE_VERSION, banners: list }));
    return true;
  } catch {
    return false;
  }
}

/** 下一个可用的 uid（= 现有最大值 + 1；用于合成 id，删除后不复用） */
export const nextUid = (list) =>
  list.reduce((m, e) => Math.max(m, Number(e.uid) || 0), 0) + 1;

/* ---------------------------------------------------------------- 表单 ↔ 条目 */

/**
 * 弹窗表单 → v3 条目。
 *
 * 表单里三个干员列表是**名字数组**（`OpPicker` 的 v-model 就是名字），
 * 这里按星级加成 `upOperators`、按进店集合打 `isShop`；`scName` 走 `buildName()` 补前缀；
 * `endDate` 由开始日派生；`rerunKind` 只对单六寻访保留。
 *
 * ⚠️ `uid` 不在这里给 —— 由 store 的 `addCustom` / `updateCustom` 统一分配 / 保留。
 * @param {object} form `{ scName, type, startDate, rerunKind, star6, star5, shop, server }`
 */
export function formToEntry(form, charIdOf = () => null, releaseOf = null) {
  const type = form.type;
  /* ⚠️ **没有进店的类型直接忽略 `form.shop`**（2026-10-24）：弹窗里这个框在其余四类是
     **灰掉不可编辑**的，但用户可能「先选了进店、再把类型切成单六」→ 残留的名字会被打成 `isShop`，
     撞上「该类恒为 0」的硬校验，而框已经灰掉、界面上无从取消。这里静默丢掉即可。 */
  const shopSet = new Set(hasShop(type) ? opNames(form.shop) : []);
  const mk = (rarity, list) => toOpList(list, charIdOf).map((o) => ({
    scCharName: o.scCharName,
    charId: o.charId,
    rarity,
    isLimited: false,
    isShop: shopSet.has(o.scCharName),
  }));
  const entry = {
    scName: buildName({ ...form, six: form.star6 }),
    type,
    startDate: form.startDate,
    endDate: endDateOf(form.startDate),
    /* 统一排序（2026-11-04 用户要求「自定义卡池在保存时也按这个顺序重排」）——
       表单里是「六星一组、五星一组」分别填的，直接拼起来就是「先选的在前」，
       所以必须排：同星级内按 限定/首发/进店 → 实装日 → charId。 */
    upOperators: sortUpOperators(
      [...mk(6, form.star6), ...mk(5, form.star5)],
      { type, releaseOf: relOfOp(releaseOf) },
    ),
  };
  if (type === 'single') {
    const kind = RERUN_KINDS.includes(form.rerunKind) ? form.rerunKind : RERUN_KINDS[0];
    entry.rerunKind = kind;
    entry.canRerun = computeCanRerun(type, kind);
  }
  entry.server = form.server;
  return entry;
}

/**
 * v3 条目 → 弹窗表单（编辑时回填）。
 * `scName` 剥掉 `自定义_` 前缀，好让输入框里是用户当初打的名字。
 */
export function entryToForm(entry) {
  return {
    scName: stripPrefix(entry?.scName),
    type: entry?.type,
    startDate: entry?.startDate,
    rerunKind: entry?.rerunKind || RERUN_KINDS[0],
    star6: namesOf(sixOf(entry)),
    star5: namesOf(fiveOf(entry)),
    shop: namesOf(shopOf(entry)),
  };
}

/**
 * v3 条目 → 站点消费的 banner（与 `banners_<server>.json` 的条目同构，另加 `custom: true`）。
 * 只是补上 `id`（合成的）与 `enName`，其余字段原样带过去 —— 所以自设的
 * `rerunKind` / `canRerun` 也能像正式卡池那样被读到。
 */
export function entryToBanner(entry, charIdOf = () => null, releaseOf = null) {
  const e = toEntry(entry, charIdOf, { releaseOf });
  const out = {
    id: makeCustomId(e),
    scName: e.scName,
    enName: null,
    type: e.type,
    startDate: e.startDate,
    endDate: e.endDate,
    upOperators: e.upOperators,
  };
  if (e.type === 'single') {
    out.rerunKind = e.rerunKind;
    out.canRerun = e.canRerun;
  }
  out.custom = true;
  return out;
}

/* ---------------------------------------------------------------- 校验 */

/**
 * 写入前校验（**入参是 v3 条目**，不是表单；表单先过 `formToEntry`）。
 *
 * **硬校验（error，拒存）**：类型白名单 / 日期 / 结束晚于开始 / 进店数量 /
 *   单六寻访必须有 `rerunKind`。
 * **只提醒（warning，照存）**：
 * - 六星 / 五星数量与常见构成不一致 —— 因为**复刻单六寻访的五星可能与首发不一致、也可能先留空**，
 *   硬校验会误杀真实数据（用户 2026-10-05 原话）。
 * - 干员名不在 `operators.json` 里 —— 用户可能提前知道解包信息，允许强存。
 *
 * ⭐ 进店的星级现在**直接读 `upOperators[].rarity`**（v2 时代要拿名字去六星/五星列表里反查，
 *    名字没填全就只能给 warning）—— 所以「进店必须是 1 六星 + 1 五星」现在是**硬校验**。
 *
 * @param {object} entry v3 条目
 * @param {(name:string)=>({rarity:number}|undefined)} [lookup] 干员名 → 干员（用于「查不到」提醒）
 * @returns {{ok:boolean, errors:string[], warnings:string[]}}
 */
export function validate(entry, lookup = () => undefined) {
  const errors = [];
  const warnings = [];

  if (!CUSTOM_TYPES.includes(entry?.type)) {
    errors.push('寻访类型不在允许范围内（只能选白名单里的 6 类）');
  }

  if (!isDate(entry?.startDate)) errors.push('开始时间格式不对（应为 YYYY-MM-DD）');
  if (!isDate(entry?.endDate)) errors.push('结束时间格式不对（应为 YYYY-MM-DD）');
  else if (isDate(entry?.startDate) && entry.endDate <= entry.startDate) {
    errors.push('结束时间必须晚于开始时间');
  }

  if (entry?.type === 'single' && !RERUN_KINDS.includes(entry?.rerunKind)) {
    errors.push('单六寻访要选一个「卡池开启类型」（首发 / 返场 / 复刻）');
  }

  const six = namesOf(sixOf(entry));
  const five = namesOf(fiveOf(entry));
  const shop = shopOf(entry);

  /* ---- 进店数量：硬校验 ---- */
  const wantShop = SHOP_COUNT[entry?.type];
  if (wantShop !== undefined && shop.length !== wantShop) {
    errors.push(wantShop === 0
      ? `${TYPE_LABEL[entry.type] || entry.type}不该填进店干员（实测三服该类卡池的进店数恒为 0）`
      : `${TYPE_LABEL[entry.type] || entry.type}的进店必须是 1 个六星 + 1 个五星，当前填了 ${shop.length} 个`);
  }
  if (wantShop === 2 && shop.length === 2) {
    const asSix = shop.filter((o) => o.rarity === 6).length;
    const asFive = shop.filter((o) => o.rarity === 5).length;
    if (asSix !== 1 || asFive !== 1) errors.push('进店必须是 1 个六星 + 1 个五星');
  }

  /* ---- 六星 / 五星数量：只提醒 ---- */
  const hint = COMPOSE_HINT[entry?.type];
  if (hint) {
    if (six.length !== hint[0]) {
      warnings.push(`常见构成是 ${hint[0]} 个六星，当前 ${six.length} 个`);
    }
    /* ⚠️ 单六寻访的五星**允许留空**（复刻池可能与首发不一致）→ 只在自己填了才比 */
    if (entry.type !== 'single' && five.length !== hint[1]) {
      warnings.push(`常见构成是 ${hint[1]} 个五星，当前 ${five.length} 个`);
    }
  }

  /* ---- 干员名：查不到只提醒 ---- */
  const unknown = [...six, ...five].filter((n) => !lookup(n));
  if (unknown.length) {
    warnings.push(`这些干员名不在干员表里（可能是新干员或写错了）：${unknown.join('、')}`);
  }

  return { ok: errors.length === 0, errors, warnings };
}

/* ---------------------------------------------------------------- 去重 */

/** 六星名字集合的稳定键（排序后拼串）—— **只给 `single` 的判等用**（见 `coveredBy`） */
const sixKeyOf = (b) => [...new Set(namesOf(sixOf(b)))].sort().join('|');

/**
 * 一个卡池有没有被 `existing` 里的某一期**覆盖**（= 判为「同一场」）。
 *
 * 判据（用户 2026-12-18 定，两级来源共用）：
 *   1. **寻访类型相同**（`type`）
 *   2. **开始日相差 ≤ `NEAR_DAYS`（7）天**
 *   3. `single` **额外要求六星干员集合一致** —— 同一周可能并存首发 / 复刻两条单六，
 *      只靠日期区分不开；其余五种类型**不比干员**。
 *
 * ⚠️ **不看卡池名** —— 名字是人手打的，写错不该让重复判定失效；
 * ⚠️ 除 `single` 外**不比较干员集合** —— 自设常常只填了部分干员（例：`自定义_永不落幕·复刻`
 *    少填一个五星），按集合比会把真实重复漏掉。
 * ⚠️ `single` 的六星集合为空（或对方为空）时**不判覆盖**（空集合会「等于任何空集合」）。
 * ⭐ 2026-12-17 起**网站自定义卡池**也用这条规则（`loadData` 里两级去重），
 *    所以抽成导出函数，保证「脚本侧 prune / 站点侧去重 / 本地自设」三处口径一致。
 *
 * @param {object} banner  要判定的卡池（`type` + `startDate`；`single` 还要 `upOperators`）
 * @param {Array<object>} existing 用来比的卡池数组
 * @returns {object|null} 命中的那一条；没撞上给 null
 */
export function coveredBy(banner, existing) {
  const type = banner?.type;
  if (!type) return null;
  const wantSix = type === 'single' ? sixKeyOf(banner) : '';
  if (type === 'single' && !wantSix) return null;
  return (existing || []).find((b) => b?.type === type
    && (type !== 'single' || sixKeyOf(b) === wantSix)
    && Math.abs(diffDays(banner.startDate, b.startDate)) <= NEAR_DAYS) || null;
}

/**
 * 与**已有卡池**去重（判据见 `coveredBy()`：同类型 + 开始日相差 ≤ 7 天，`single` 另需六星一致）。
 *
 * ⚠️ `existing` 必须是**全量**（主表 + 中坚合并后的），否则自设的中坚池永远撞不上
 *   已公布的中坚池 —— 中坚 2026-10-06 起在单独文件里，见预研 §3.2。
 * ⭐ 2026-12-17 起 `existing` 还应包含**网站自定义卡池**（`banners_custom_<srv>.json`）：
 *   优先级 **正式数据 > 网站自定义 > 本地自定义**，撞上谁就丢本地。
 *
 * @returns {{kept:Array<{entry:object,banner:object}>, dropped:Array<{entry:object,banner:object,hit:object,gap:number}>}}
 */
export function dedupe(entries, existing, charIdOf = () => null) {
  const kept = [];
  const dropped = [];
  for (const entry of entries) {
    const banner = entryToBanner(entry, charIdOf);
    const hit = coveredBy(banner, existing);
    if (hit) {
      dropped.push({ entry, banner, hit, gap: Math.abs(diffDays(banner.startDate, hit.startDate)) });
    } else {
      kept.push({ entry, banner });
    }
  }
  return { kept, dropped };
}

/* ---------------------------------------------------------------- 导出 / 导入 */

/**
 * **各服有哪些类型的自设、各几个**（2026-10-30 用户要求，显示在 JSON 编辑子窗顶部）。
 *
 * 口径 = 传进来的那份 `customEntries`（与 `exportCustom()` 同源）——
 * 所以「框里写了几条」与这里显示的条数永远一致：**被去重吃掉但还没清理的也算**
 * （它们确实还在 JSON 里）。
 *
 * @param {Array<object>} entries 自设条目（含 `server` / `type`）
 * @param {Record<string,string>} [serverLabels] 服务器显示名（默认三服）
 * @returns {Array<{srv:string,label:string,count:number,total:number,byType:Array<{type:string,label:string,count:number}>}>}
 *          `total` = 该服条数；`byType` 按**首次出现顺序**，同一类型合并计数
 */
export function summarizeCustom(entries, serverLabels = { sc: '国服', en: '国际服', tc: '繁中服' }) {
  const list = Array.isArray(entries) ? entries : [];
  return Object.entries(serverLabels).map(([srv, label]) => {
    const rows = list.filter((e) => e && e.server === srv);
    const order = [];
    const count = new Map();
    for (const e of rows) {
      if (!count.has(e.type)) { count.set(e.type, 0); order.push(e.type); }
      count.set(e.type, count.get(e.type) + 1);
    }
    return {
      srv,
      label,
      count: rows.length,
      total: rows.length,
      byType: order.map((t) => ({ type: t, label: TYPE_LABEL[t] || t, count: count.get(t) })),
    };
  });
}

/**
 * 「复制为表格」的表头 —— **列序就是粘进表格后的列序**，后续 GitHub Action 按位置读。
 *
 * 覆盖入库需要的字段：服务器 / 类型 / 名称 / 序号 / 起止时间 / 开启类型 / 三条干员名单。
 * `upOperators` 里剩下的 `charId` / `rarity` / `isLimited` 由 Action 用干员名查干员表补，
 * `isShop` 看「进店干员」这一列 —— 所以表里不用重复存这几列。
 */
export const CUSTOM_TABLE_HEAD = Object.freeze([
  '服务器', '服务器ID', '类型ID', '类型名', '卡池名称', '卡池序号',
  '开始时间', '结束时间', '卡池开启类型', '六星干员', '五星干员', '进店干员',
]);

/**
 * 表格软件会自作主张的单元格 → 前面加一个 `'` 强制按**文本**粘。
 * ① `YYYY-MM-DD` 会被认成日期（金山 / Excel 都这样）；
 * ② 纯数字（如补零的序号 `0196`）会被认成数值，前导零 / 长整数就此丢位。
 * ⚠️ 后续读表的脚本要**先剥掉每格开头的 `'`**（表格里它通常不显示，但剪贴板原文里有）。
 */
const textGuard = (v) => {
  const s = String(v ?? '').trim();
  return /^\d{4}-\d{2}-\d{2}$|^\d+$/.test(s) ? `'${s}` : s;
};

/**
 * 自设条目 → 「复制为表格」的二维数组（第一行是表头）。
 *
 * 只传**已生效**的条目（`site.allActiveEntries`）—— 被去重吃掉的与已公布卡池重复，
 * 入到库里只会撞车。行序跟传进来的顺序（三服按 `metadata.servers` 排）。
 *
 * @param {Array<object>} entries v3 条目（含 `server`）
 * @param {Record<string,string>} [serverLabels] 服务器 id → 显示名（默认三服）
 * @returns {Array<Array<string>>}
 */
export function customTableRows(entries, serverLabels = { sc: '国服', en: '国际服', tc: '繁中服' }) {
  const rows = (Array.isArray(entries) ? entries : []).map((e) => {
    const serial = hasSerial(e?.type) ? serialOf(e) : null;
    return [
      serverLabels[e?.server] || e?.server || '',
      e?.server || '',
      e?.type || '',
      TYPE_LABEL[e?.type] || e?.type || '',
      e?.scName || '',
      serial == null ? '' : String(serial).padStart(4, '0'),
      e?.startDate || '',
      e?.endDate || '',
      e?.rerunKind || '',
      namesOf(sixOf(e)).join('、'),
      namesOf(fiveOf(e)).join('、'),
      namesOf(shopOf(e)).join('、'),
    ].map(textGuard);
  });
  return [CUSTOM_TABLE_HEAD, ...rows];
}

/**
 * 把**网站自定义卡池**（store 的 `siteCustomByServer`，按服 id 存 banner 列表）
 * 摊平成带 `server` 的条目数组 —— 给「复制为表格（含网站）」与本地自设拼成同一张表用。
 *
 * 网站卡池本身不带 `server`（按服分文件存放），其余字段（`scName` / `type` / `startDate` /
 * `endDate` / `rerunKind` / `upOperators`）与自设条目同构，补上 `server` 即可直接喂给
 * `customTableRows()`。`id` 里的 `w` 前缀不影响序号：`serialOf()` 会退回名字末尾的数字。
 *
 * @param {Record<string, Array<object>>} byServer `{ sc: [], en: [], tc: [] }`
 * @param {string[]} [serverOrder] 输出顺序（默认三服；表里多出来的服按出现顺序垫在后面）
 * @returns {Array<object>}
 */
export function siteCustomEntries(byServer, serverOrder = ['sc', 'en', 'tc']) {
  if (!byServer || typeof byServer !== 'object') return [];
  const keys = [...new Set([...(Array.isArray(serverOrder) ? serverOrder : []), ...Object.keys(byServer)])];
  const out = [];
  for (const srv of keys) {
    const list = byServer[srv];
    if (!Array.isArray(list)) continue;
    for (const b of list) {
      if (b && typeof b === 'object') out.push({ ...b, server: srv });
    }
  }
  return out;
}

/** 导出的 JSON 文本（**含 `version` 与 `exportedAt`**，导入时校验） */
export function serialize(list) {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  const today = `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
  return `${JSON.stringify({ version: STORE_VERSION, exportedAt: today, banners: list }, null, 2)}\n`;
}

/**
 * 解析导入的文本。
 * ⚠️ **只做结构校验**（版本 / 是不是数组）；逐条的字段校验交给调用方走同一套 `validate` +
 *    `dedupe`（用户：「导入的条目要走同一套校验与去重」）。
 * ⭐ **v1 / v2 的老导出文件照样能导入** —— 会自动迁移成 v3（`migrated: true`，界面可据此提示一声）。
 * ⭐ **单六寻访缺 `rerunKind` 时留空**（不替用户猜），由 `validate` 报错提示补上。
 * @param {object} text  JSON 文本
 * @param {{charIdOf?: (name:string)=>(string|null)}} [opts]
 * @returns {{ok:boolean, entries:object[], error:string|null, migrated:boolean}}
 */
export function parseImport(text, { charIdOf = () => null, releaseOf = null } = {}) {
  let raw;
  try {
    raw = JSON.parse(text);
  } catch {
    return { ok: false, entries: [], error: '不是合法的 JSON', migrated: false };
  }
  const list = Array.isArray(raw) ? raw : raw?.banners;
  if (!Array.isArray(list)) return { ok: false, entries: [], error: '结构不对：找不到 banners 数组', migrated: false };
  /* 裸数组（老的手写 JSON）没有版本号 → 当成当前版本 */
  const version = Array.isArray(raw) ? STORE_VERSION : raw.version;
  if (![1, 2, STORE_VERSION].includes(version)) {
    return {
      ok: false, entries: [], migrated: false,
      error: `版本不符（文件是 v${version}，当前支持 v1 / v2 / v${STORE_VERSION}）`,
    };
  }
  const entries = list.filter((e) => e && typeof e === 'object');
  const migrated = version !== STORE_VERSION;
  return {
    ok: true,
    entries: migrated
      ? entries.map((e) => (version === 1
        ? migrateV1Entry(e, charIdOf, releaseOf)
        : migrateV2Entry(e, charIdOf, releaseOf)))
      : entries.map((e) => toEntry(e, charIdOf, { releaseOf })),   // 当前版本也过一遍归一化（补 charId / 缺键）
    error: null,
    migrated,
  };
}
