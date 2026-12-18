/**
 * 干员 UP 预测（`/predictions`）的纯函数：筛选、排序、职业分组。
 *
 * 数据来源：资源仓库的 `predictions_<server>.json`，结构
 *   `{ meta: { asOf, server, modelVersion, … }, items: { <scName>: {...} } }`
 * 每条形如
 *   `{ operator, rarity, op_type, last_up, last_shop, next_up, next_shop, next_cla, migrate }`
 * ⚠️ 部分字段是**空串**（限定干员的 `next_shop` / `next_cla` / `migrate` 恒为空，
 *    表示「没有这一项预测」），界面必须显示成 `—`，不能当成普通文案拼。
 * ⚠️ **职业**不在预测文件里 —— 要从 `operators.json` 的 `profession` 补；
 *    预测的 `rarity` 则直接用文件里的值（它是模型侧的判据，别拿干员表覆盖）。
 *
 * 全站口径：
 *  - 预测文案里的「近几期内」「大概率」都是**相对 `meta.asOf`**（预测基准日）说的，
 *    页面必须把那个日期显示出来；
 *  - 列表默认按 **星级降序 → 职业固定顺序 → 名字码点序**，切筛选不会让同一批人乱跳。
 */
import { predictionUrl } from './resource.js';

/** 职业的固定展示顺序（与游戏内一致）；未知职业排在最后 */
export const PROFESSION_ORDER = ['先锋', '近卫', '重装', '狙击', '术师', '医疗', '辅助', '特种'];

/** 筛选状态的初始值（`rarity: 0` = 全部星级） */
export const emptyPredFilters = () => ({ rarity: 0, professions: [], ops: [] });

/**
 * 弹窗里的六行预测文案：字段 → 标签。
 * 标签用预测模型 CLI 的原话（「下次中坚甄选」「迁入中坚」），别新造词。
 */
export const PRED_FIELD_ROWS = [
  { key: 'last_up', label: '上次 UP' },
  { key: 'last_shop', label: '上次进店' },
  { key: 'next_up', label: '下次 UP' },
  { key: 'next_shop', label: '下次进店' },
  { key: 'next_cla', label: '下次中坚甄选' },
  { key: 'migrate', label: '迁入中坚' },
];

/** `op_type` → 全站大类徽章的配色类（标准黄 / 中坚蓝 / 限定紫）；未知给灰 */
export function predTypeClass(opType) {
  if (opType === '标准干员') return 'c-std';
  if (opType === '中坚干员') return 'c-mid';
  if (opType === '限定干员') return 'c-lim';
  return 'c-oth';
}

/** 预测基准日：优先用预测文件自己的 meta，缺了退回站点 metadata 里的那一条 */
export function predictionAsOf(payload, meta) {
  return payload?.meta?.asOf || meta?.predictions?.asOf || '';
}

/**
 * 当前服的预测条目 → 列表行（已按固定口径排序）。
 *
 * @param {object|null} payload           `{ meta, items }`（该服没有预测时为 null）
 * @param {object}      operatorByName    干员表（`operators.json`，按 scName 索引）
 * @param {object}      filters           `{ rarity, professions, ops }`
 * @returns {Array<{name:string, pred:object, op:object|null, rarity:number, profession:string}>}
 */
export function predictionRows(payload, operatorByName, filters = {}) {
  const items = payload?.items || {};
  const rarity = Number(filters.rarity) || 0;
  const professions = new Set(filters.professions || []);
  const ops = new Set(filters.ops || []);
  const rows = [];
  for (const [name, pred] of Object.entries(items)) {
    if (ops.size && !ops.has(name)) continue;
    const op = operatorByName?.[name] || null;
    const r = pred?.rarity ?? op?.rarity ?? 0;
    if (rarity && r !== rarity) continue;
    const profession = op?.profession || '';
    if (professions.size && !professions.has(profession)) continue;
    rows.push({ name, pred, op, rarity: r, profession });
  }
  const profIndex = (p) => {
    const i = PROFESSION_ORDER.indexOf(p);
    return i < 0 ? PROFESSION_ORDER.length : i;
  };
  rows.sort((a, b) => (b.rarity - a.rarity)
    || (profIndex(a.profession) - profIndex(b.profession))
    || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  return rows;
}

/**
 * 右栏「职业」筛选项：**按全量预测算**（不跟着其它筛选收窄）——
 * 否则选完职业后别的职业会从选项里消失，看着像「选项被吃掉了」。
 *
 * @returns {Array<{name:string, count:number}>} 按 `PROFESSION_ORDER` 排，未知职业垫后
 */
export function predictionProfessions(payload, operatorByName) {
  const counts = new Map();
  for (const name of Object.keys(payload?.items || {})) {
    const profession = operatorByName?.[name]?.profession || '未分类';
    counts.set(profession, (counts.get(profession) || 0) + 1);
  }
  const known = PROFESSION_ORDER.filter((p) => counts.has(p));
  const rest = [...counts.keys()].filter((p) => !PROFESSION_ORDER.includes(p)).sort();
  return [...known, ...rest].map((name) => ({ name, count: counts.get(name) }));
}

/**
 * 预测文件的**独立缓存版本号**：`<asOf>.<modelVersion>`（去掉日期里的 `-`）。
 *
 * ⚠️ 只给 `predictions_<srv>.json` 用，**不要**塞回 `loadData.js` 的全站版本串 ——
 *    预测每天重算，混进去会让卡池等 2.7 MB 数据跟着每天重下。
 */
export function predictionVersion(meta) {
  const p = meta?.predictions || {};
  return [p.asOf, p.modelVersion]
    .map((s) => String(s || '').trim())
    .filter(Boolean)
    .join('.');
}

/**
 * 按需加载某一服的预测文件（**只在 `/predictions` 进入时调用**）。
 *
 * - 该服没有预测文件（404）→ 返回 null，页面显示「暂无预测数据」；
 * - 其它 HTTP / 网络错误 → 抛错，由 store 记成 `predictionError`，页面显示失败提示 + 重试；
 * - **绝不参与首屏加载**，所以预测慢 / 挂掉都不会拖住卡池等已有页面。
 *
 * @param {string} server 服务器 id（`sc` / `en` / `tc`）
 * @param {object} meta   站点 metadata（取 `metadata.predictions` 拼版本号）
 */
export async function loadPredictionFile(server, meta) {
  const res = await fetch(predictionUrl(`predictions_${server}.json`, predictionVersion(meta)));
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`预测数据加载失败（HTTP ${res.status}）`);
  const json = await res.json();
  return { meta: json.meta || {}, items: json.items || {} };
}
