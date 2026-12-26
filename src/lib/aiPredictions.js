/**
 * AI 卡池预测（`/ai-predictions`）的纯函数 + 按需加载。
 *
 * 数据来源：资源仓库的 `predictions_banners_<server>.json`（由本机 `sync-predict.cmd`
 * 从「轮换饼学/data」复制过来），结构是「卡池 id → 预测」：
 *   `{ <id>: { scName, enName, type, startDate, endDate,
 *              upOperators: [{ scCharName, charId, rarity, isLimited, isShop }] } }`
 * ⚠️ 卡池 id 与官方 `banners_<srv>.json` / `banners_cla_<srv>.json` **同一套命名**
 *    （如 `20261217_double_0200`）→ 判断「这个预测有没有对应的官方名单」= 按 id 精确匹配。
 * ⚠️ 这份文件是**模型推算，不是官方数据**，不并进 `banners` / 统计口径。
 * ⚠️ **不在首屏加载**（同 `predictions_<srv>.json`）：进入 `/ai-predictions` 时才单独取，
 *    失败只影响该页（空态 + 重试），不拖住卡池等页面。
 */
import { dataUrl } from './resource.js';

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
 *   - `hit / total`、`hit6 / total6`、`hit5 / total5` = 命中统计（只在有官方名单时有意义）
 *
 * 排序（用户定：全部展示，进行中置顶）：
 *   **进行中**（开始日倒序）→ **未开始**（开始日升序，最近的将来在前）→ **已结束**（开始日倒序）。
 *
 * @param {object|null} predictions  `predictions_banners_<srv>.json` 的内容（null = 该服暂无）
 * @param {Array}       officialBanners 官方已公布卡池（`site.publishedBanners`，含中坚）
 * @param {string}      today         今天（`YYYY-MM-DD`）
 */
export function aiPredictionRows(predictions, officialBanners, today = '') {
  const officialById = new Map();
  for (const b of officialBanners || []) if (b?.id) officialById.set(b.id, b);

  const rows = [];
  for (const [id, p] of Object.entries(predictions || {})) {
    if (!p || typeof p !== 'object') continue;
    const official = officialById.get(id) || null;
    const officialOps = official ? (official.upOperators || []) : null;
    const predicted = (p.upOperators || []).map((o) => ({
      ...o,
      hit: !!officialOps && opHit(o, officialOps),
    }));
    const startDate = p.startDate || official?.startDate || '';
    const endDate = p.endDate || official?.endDate || '';
    const stat = (rarity) => {
      const list = predicted.filter((o) => o.rarity === rarity);
      return { hit: list.filter((o) => o.hit).length, total: list.length };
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
      total: predicted.length,
      hit6: s6.hit,
      total6: s6.total,
      hit5: s5.hit,
      total5: s5.total,
    });
  }

  const rank = { live: 0, pending: 1, ended: 2 };
  rows.sort((a, b) => {
    const r = rank[a.status] - rank[b.status];
    if (r) return r;
    /* 未开始：最近的将来在前；进行中 / 已结束：新的在前 */
    const d = a.status === 'pending'
      ? cmpStr(a.startDate, b.startDate)
      : cmpStr(b.startDate, a.startDate);
    if (d) return d;
    return cmpStr(b.id, a.id);
  });
  return rows;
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
