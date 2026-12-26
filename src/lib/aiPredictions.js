/**
 * AI 卡池预测（`/ai-predictions`）的纯函数 + 按需加载。
 *
 * 数据来源：资源仓库的 `predictions_banners_<server>.json`（由本机 `sync-predict.cmd`
 * 从「轮换饼学/data」复制过来），结构是「卡池 id → 预测」：
 *   `{ <id>: { scName, enName, type, startDate, endDate,
 *              upOperators: [{ scCharName, charId, rarity, isLimited, isShop }] } }`
 * ⚠️ 卡池 id 与官方 `banners_<srv>.json` / `banners_cla_<srv>.json` **同一套命名**
 *    （如 `20261217_double_0200`）→ 判断「这个预测有没有对应的官方名单」= 按 id 精确匹配。
 * ⭐ 已知卡池除了官方已公布，还**计入自定义卡池**（网站自定义 `banners_custom_<srv>.json` +
 *    本地自设，即 `site.allBanners`）：自定义卡池的 id 是合成的（`..._custom_w0201` / `..._custom_0001`），
 *    与预测 id 不同，所以对 `custom: true` 的卡池再按**去掉 `自定义_` 前缀后的名字**匹配
 *    （如 `自定义_常驻标准寻访201` ↔ 预测「常驻标准寻访201」）。
 * ⚠️ 这份文件是**模型推算，不是官方数据**，不并进 `banners` / 统计口径。
 * ⚠️ **不在首屏加载**（同 `predictions_<srv>.json`）：进入 `/ai-predictions` 时才单独取，
 *    失败只影响该页（空态 + 重试），不拖住卡池等页面。
 */
import { dataUrl } from './resource.js';
import { stripPrefix } from './customBanners.js';

/** 卡池状态：进行中 / 未开始 / 已结束（判据与卡池列表一致：结束日当天算已结束） */
export const AI_STATUS_LABEL = { live: '进行中', pending: '未开始', ended: '已结束' };

/**
 * 单个预测卡池的状态：
 *   live    = startDate <= today < endDate
 *   pending = today < startDate
 *   ended   = today >= endDate
 * today 为空时一律算 pending（只用于排序兜底，正常都会传 `site.today`）。
 */
export function aiPredictionStatus(startDate, endDate, today = '') {
  if (!today || !startDate) return 'pending';
  if (startDate > today) return 'pending';
  if (endDate && today >= endDate) return 'ended';
  return 'live';
}

/** 预测干员是否命中官方名单：优先按 charId，缺 charId 时退回中文名 */
function opHit(predOp, officialOps) {
  return (officialOps || []).some((o) => (predOp?.charId && o?.charId
    ? predOp.charId === o.charId
    : predOp?.scCharName && o?.scCharName === predOp.scCharName));
}

const cmpStr = (a, b) => (a === b ? 0 : !a ? 1 : !b ? -1 : a < b ? -1 : 1);

/**
 * 把预测文件 + 官方卡池表整理成页面行（**已排序**）。
 *
 * 每行：
 *   - `official` = 官方名单（`upOperators`）数组；没有对应官方卡池时为 `null`
 *   - `predicted` = 预测干员数组，每位多带 `hit`（是否命中官方名单；无官方名单时恒 false）
 *   - `hit / total`、`hit6 / total6`、`hit5 / total5` = 命中统计：
 *     分子 = 预测里命中的干员数，**分母 = 官方名单人数**（按星级分别取官方 6★ / 5★ 人数；
 *     无官方名单时退回预测人数，不展示统计）
 *
 * 排序（用户定：全部展示，按开始日期倒序 —— 新的在前；**进行中不置顶**，只保留高亮样式）：
 *   所有卡池统一按 `startDate` 降序，同一天按 id 降序兜底。
 *
 * @param {object|null} predictions  `predictions_banners_<srv>.json` 的内容（null = 该服暂无）
 * @param {Array}       knownBanners 已知卡池：官方已公布 + 网站自定义 + 本地自定义（`site.allBanners`）
 * @param {string}      today        今天（`YYYY-MM-DD`）
 */
export function aiPredictionRows(predictions, knownBanners, today = '') {
  const knownById = new Map();
  /** 自定义卡池按「去掉 自定义_ 前缀的名字」索引（同一名字可能有多条，优先开始日一致的那条） */
  const customByName = new Map();
  for (const b of knownBanners || []) {
    if (!b) continue;
    if (b.id) knownById.set(b.id, b);
    if (b.custom && b.scName) {
      const key = stripPrefix(b.scName);
      if (!key) continue;
      if (!customByName.has(key)) customByName.set(key, []);
      customByName.get(key).push(b);
    }
  }

  const rows = [];
  for (const [id, p] of Object.entries(predictions || {})) {
    if (!p || typeof p !== 'object') continue;
    /* 官方按 id 精确匹配；自定义卡池 id 是合成的，退回按名字匹配 */
    const byName = p.scName ? (customByName.get(stripPrefix(p.scName)) || []) : [];
    const official = knownById.get(id)
      || byName.find((b) => b.startDate === p.startDate)
      || byName[0]
      || null;
    const officialOps = official ? (official.upOperators || []) : null;
    const predicted = (p.upOperators || []).map((o) => ({
      ...o,
      hit: !!officialOps && opHit(o, officialOps),
    }));
    const startDate = p.startDate || official?.startDate || '';
    const endDate = p.endDate || official?.endDate || '';
    const stat = (rarity) => {
      const list = predicted.filter((o) => o.rarity === rarity);
      const hit = list.filter((o) => o.hit).length;
      /* 分母（用户定 2026-12-26）：有官方名单时取官方该星级人数；否则退回预测人数 */
      const total = officialOps
        ? officialOps.filter((o) => o.rarity === rarity).length
        : list.length;
      return { hit, total };
    };
    const s6 = stat(6);
    const s5 = stat(5);
    rows.push({
      id,
      name: p.scName || official?.scName || id,
      type: p.type || official?.type || '',
      startDate,
      endDate,
      status: aiPredictionStatus(startDate, endDate, today),
      predicted,
      official: officialOps,
      officialBanner: official,
      hit: predicted.filter((o) => o.hit).length,
      total: officialOps ? officialOps.length : predicted.length,
      hit6: s6.hit,
      total6: s6.total,
      hit5: s5.hit,
      total5: s5.total,
    });
  }

  rows.sort((a, b) => cmpStr(b.startDate, a.startDate) || cmpStr(b.id, a.id));
  return rows;
}

/**
 * 左右双栏定义：左 = 常驻标准寻访（double）、右 = 常驻中坚寻访（classic）。
 * `fillerTypes` = 能解释该栏断档的官方卡池类型：
 *   · 标准栏：常驻标准 + 其他标准系（跨年欢庆·标准、联合行动、定向甄选、前路回响、单六、双五）；
 *   · 中坚栏：常驻中坚 + 中坚甄选 + 跨年欢庆·中坚。
 */
const AI_COLUMNS = [
  { type: 'double', fillerTypes: ['double', 'stdnew', 'joint', 'stdfes', 'mainfes', 'single', 'five'] },
  { type: 'classic', fillerTypes: ['classic', 'clafes', 'clanew'] },
];

/**
 * 某一栏的条目（行 + **断档空缺占位**），顺序与行一致（开始日期倒序）。
 *
 * 相邻两期之间若 `older.endDate < newer.startDate`，就在两者之间插一条
 * `{ gap: true, id, startDate, endDate, fillers }`：
 *   · `startDate` = 较早一期的结束日，`endDate` = 较晚一期的开始日；
 *   · `fillers` = 与该区间有重叠、且不在本栏预测里的官方卡池（按 `fillerTypes` 过滤）——
 *     例如中坚甄选 / 跨年欢庆·中坚，或官方已公布但 AI 没预测的常驻中坚寻访。
 * 例：中坚 79 期 12-24 结束、下一期 80 期 01-07 开始 → 中间 12-24 ~ 01-07 是「跨年欢庆·中坚」，
 *     页面上就显示一张空缺占位卡，而不是让两期卡片直接挨着。
 */
function columnItems(rows, knownBanners, fillerTypes) {
  const predIds = new Set(rows.map((r) => r.id));
  /* 已被预测行匹配到的卡池（含自定义卡池的合成 id）不再当成断档占位 */
  const usedIds = new Set(rows.map((r) => r.officialBanner?.id).filter(Boolean));
  const items = [];
  for (let i = 0; i < rows.length; i += 1) {
    const cur = rows[i];
    items.push(cur);
    const next = rows[i + 1];
    if (!next) continue;
    const gapStart = next.endDate || '';
    const gapEnd = cur.startDate || '';
    if (!gapStart || !gapEnd || gapStart >= gapEnd) continue;
    const fillers = (knownBanners || [])
      .filter((b) => b && fillerTypes.includes(b.type) && !predIds.has(b.id) && !usedIds.has(b.id)
        && b.startDate && b.endDate && b.startDate < gapEnd && b.endDate > gapStart)
      .map((b) => ({ id: b.id, name: b.scName || b.id, type: b.type, startDate: b.startDate, endDate: b.endDate }))
      .sort((a, b) => cmpStr(a.startDate, b.startDate) || cmpStr(a.id, b.id));
    items.push({ gap: true, id: `gap:${gapStart}:${gapEnd}`, startDate: gapStart, endDate: gapEnd, fillers });
  }
  return items;
}

/**
 * 左右双栏的完整数据：`[{ type, rows, items }]`。
 *   - `rows`  = 该栏的预测行（开始日期倒序）；
 *   - `items` = 渲染用的条目序列（预测行 + 断档空缺占位，见 `columnItems`）。
 *
 * @param {object|null} predictions  `predictions_banners_<srv>.json`
 * @param {Array}       knownBanners 已知卡池：官方已公布 + 网站自定义 + 本地自定义（`site.allBanners`）
 * @param {string}      today        今天（`YYYY-MM-DD`）
 */
export function aiPredictionColumns(predictions, knownBanners, today = '') {
  const rows = aiPredictionRows(predictions, knownBanners, today);
  return AI_COLUMNS.map(({ type, fillerTypes }) => {
    const colRows = rows.filter((r) => r.type === type);
    return { type, rows: colRows, items: columnItems(colRows, knownBanners, fillerTypes) };
  });
}

/**
 * 按需加载某服的 AI 卡池预测文件（只在进入 `/ai-predictions` 时调用）。
 *
 * - 该服没有文件（404）→ 返回 null，页面显示「暂无 AI 卡池预测」；
 * - 其它 HTTP / 网络错误 → 抛错，由 store 记成 `aiPredictError`，页面显示失败提示 + 重试；
 * - URL 走 `dataUrl()`：这份文件没有单独的版本信息，沿用全站 `?v=<数据更新日>` 隔开缓存。
 *
 * @param {string} server 服务器 id（`sc` / `en` / `tc`）
 */
export async function loadAiPredictionFile(server) {
  const res = await fetch(dataUrl(`predictions_banners_${server}.json`));
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`AI 卡池预测加载失败（HTTP ${res.status}）`);
  const json = await res.json();
  return json && typeof json === 'object' ? json : {};
}
