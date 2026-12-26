/**
 * 干员 UP 预测（`/predictions`）的纯函数：筛选、排序、职业分组。
 *
 * 数据来源：资源仓库的 `predictions_<server>.json`，结构
 *   `{ meta: { asOf, server, serverName, modelVersion, … }, items: { <charId>: {...} } }`
 * 每条形如
 *   `{ charName, rarity, op_type, next_up, next_shop, next_cla, migrate }`
 * ⚠️ 2026-12-21 起产物**不再有 `last_up` / `last_shop`**（那两行改按本站卡池数据现算，
 *    见下方 `PRED_FIELD_ROWS` 的 `fromBanner`），别指望从 `pred` 里读到这两个键。
 * ⚠️ 2026-12-23 起产物**也不再有每条一个的 `at`**（基准日只看 `meta.asOf`），
 *    也没有 `server` / `operator`；`items` 的键从 scName 换成 **charId**
 *    （`operators.json` 的键），简中名在 `charName`，站点优先按干员表反查回 scName，
 *    查不到再退回 `charName` / 原键 —— 见 `predOpOf`。
 * ⚠️ 部分字段是**空串**（表示「没有这一项预测」），界面必须显示成 `—`，不能当成普通文案拼。
 * ⚠️ **职业**不在预测文件里 —— 要从 `operators.json` 的 `profession` 补；
 *    预测的 `rarity` 则直接用文件里的值（它是模型侧的判据，别拿干员表覆盖）。
 *
 * 全站口径：
 *  - 预测文案里的「近几期内」「大概率」都是**相对 `meta.asOf`**（预测基准日）说的，
 *    页面必须把那个日期显示出来；
 *  - 列表默认按 **实装日（升序）→ 限定在前 → 星级（6 星先、5 星后）→ 职业固定序 → 拼音**，
 *    切筛选不会让同一批人乱跳（用户 2026-12-19 定，见 `PRED_SORT_PROFESSION_ORDER`）；
 *  - **限定干员照常显示**（2026-12-19 用户恢复）：产物里本来就有他们，卡片照常出；
 *    他们只是三条时点（`next_shop` / `next_cla` / `migrate`）为空，弹窗显示 `—`；
 *    同一实装日里限定排在标准之前（限定池当天上线的限定六星先出）；
 *  - **该服还没实装的干员也照常显示**（2026-12-19 用户放开）：整批排在列表末尾
 *    （组内改用**国服**实装日升序 → 限定在前 → 星级 → 职业 → 拼音，次序确定）；
 *    弹窗里模型给的 `next_up` 已经是「尚未实装（预计 … 实装）」的推算文案。
 *    ⚠️ 实装日只取**该服自己的**，不回退国服日期（`opReleaseDate()`）。
 */
import { predictionUrl } from './resource.js';
import { ensurePinyin, pinyinSortKey } from './opSearch.js';

/** 职业的固定展示顺序（与游戏内一致）；未知职业排在最后 */
export const PROFESSION_ORDER = ['先锋', '近卫', '重装', '狙击', '术师', '医疗', '辅助', '特种'];

/**
 * 列表**排序**用的职业顺序（用户 2026-12-19 指定）。
 * ⚠️ 与上面的 `PROFESSION_ORDER`（右栏筛选项的展示顺序）**不是一回事**，别合并：
 *    筛选项照旧按游戏内的「先锋 近卫 重装…」排，列表的末级次序按这一条。
 */
export const PRED_SORT_PROFESSION_ORDER = ['先锋', '重装', '狙击', '术师', '医疗', '辅助', '特种', '近卫'];

/** 各服「实装日」对应的字段（`operators.json`） */
const RELEASE_FIELD = { sc: 'scReleaseDate', en: 'enReleaseDate', tc: 'tcReleaseDate' };

/**
 * 干员在**当前服**的实装日（`YYYY-MM-DD`，没有 = 空串）。
 *
 * ⚠️ 只取**该服自己的**日期，**不回退**国服日期（2026-12-19 用户要求）：外服还没上线的那批
 *    在 `operators.json` 里就是 `null` —— 回退成国服日期会让他们按国服时间排到中间，
 *    而用户要的是「没本服实装日的放末尾」（见 `predictionRows()` 的排序）。
 */
export function opReleaseDate(op, server = 'sc') {
  return op?.[RELEASE_FIELD[server] || RELEASE_FIELD.sc] || '';
}

/**
 * 该服**当日是否已实装**：有实装日、且不晚于今天（`YYYY-MM-DD` 直接比字符串）。
 *
 * 缺日期 = 该服还没有排期（外服的 `null` 就属于这种），一并算「未实装」。
 * ⚠️ 2026-12-19 用户放开：未实装的**照常显示**（弹窗里模型给的 `next_up` 已经是
 *    「尚未实装（预计 … 实装）」的推算文案），这个判据**只用于排序**把它们放到末尾。
 */
export function isReleased(release, today) {
  return !!release && !!today && release <= today;
}

/** charId → 干员（operators.json 按 scName 索引，这里按 charId 反建一份） */
function charIndex(operatorByName) {
  const byChar = new Map();
  for (const op of Object.values(operatorByName || {})) {
    if (op?.charId) byChar.set(op.charId, op);
  }
  return byChar;
}

/** 产物键 → 干员：新产物按 charId，旧夹具可能直接是 scName —— 两种都认 */
const predOpOf = (key, operatorByName, byChar) => operatorByName?.[key] || byChar.get(key) || null;

/**
 * 产物里**参与展示**的干员名（scName；限定、未实装都算）。`items` 的键是 charId，
 * 这里用干员表反查回 scName（查不到就退回原键）。
 * 页面上的总数 / 筛选候选池 / 列表都走它，保证「分母」与「列表」同一口径。
 *
 * @param {object|null} payload `{ meta, items }`
 * @param {object}      operatorByName 干员表（按 scName 索引）
 */
export function predictionNames(payload, operatorByName) {
  const byChar = charIndex(operatorByName);
  return Object.entries(payload?.items || {})
    .map(([key, pred]) => predOpOf(key, operatorByName, byChar)?.scName || pred?.charName || key);
}

/** 筛选状态的初始值（`rarity: 0` = 全部星级；`hideLimited: false` = 限定干员照常显示） */
export const emptyPredFilters = () => ({ rarity: 0, professions: [], ops: [], hideLimited: false });

/**
 * 弹窗里的六行预测文案：字段 → 标签。
 * 标签用预测模型 CLI 的原话（「下次中坚甄选」「迁入中坚」），别新造词。
 *
 * ⚠️ `fromBanner` 的两行（上次 UP / 上次进店）**不用预测产物里的文案**（2026-12-20 用户要求）：
 *    改按本站卡池数据（含自定义）现算，见 `lastUpShopBanners()` / `bannerRecordText()`；
 *    其余四行仍是模型原文。
 */
export const PRED_FIELD_ROWS = [
  { key: 'last_up', label: '上次 UP', fromBanner: true },
  { key: 'last_shop', label: '上次进店', fromBanner: true },
  { key: 'next_up', label: '下次 UP' },
  { key: 'next_shop', label: '下次进店' },
  { key: 'next_cla', label: '下次中坚甄选' },
  { key: 'migrate', label: '迁入中坚' },
];

/** 卡池数据里查不到记录时的文案（与预测模型原来的用词一致） */
export const NO_RECORD_TEXT = '无记录';

/**
 * 从本站卡池数据里找某位干员**最近一期**出率提升 / 进店的卡池。
 *
 * ⚠️ 只认**已开始**的卡池（`startDate <= today`）：预排的未来卡池不算「上次」。
 * ⚠️ 传入的通常是 `site.allBanners`（**总是**含自定义，2026-12-20 用户要求）。
 * ⚠️ 同一天多期时保留先遇到的那期（`allBanners` 里正式数据在自定义前面 → 正式优先）。
 *
 * @param {Array}  banners `{ scName, type, startDate, endDate, upOperators }[]`
 * @param {string} name    干员名（与 `upOperators[].scCharName` 同口径）
 * @param {string} today   今天（`YYYY-MM-DD`；空串 = 不按日期过滤）
 * @returns {{up: object|null, shop: object|null}} 上次 UP 的卡池 / 上次进店的卡池
 */
export function lastUpShopBanners(banners, name, today = '') {
  let up = null;
  let shop = null;
  for (const b of banners || []) {
    if (!b || (today && b.startDate > today)) continue;
    const hit = (b.upOperators || []).find((o) => o.scCharName === name);
    if (!hit) continue;
    if (!up || b.startDate > up.startDate) up = b;
    if (hit.isShop && (!shop || b.startDate > shop.startDate)) shop = b;
  }
  return { up, shop };
}

/** 「上次 UP / 上次进店」的显示文案：`开始日期 卡池名`；没有记录时写「无记录」 */
export function bannerRecordText(banner) {
  return banner ? `${banner.startDate} ${banner.scName}` : NO_RECORD_TEXT;
}

/**
 * 预测正文的**关键词染色**（2026-12-20 用户要求）：
 *   【标准池】→ 标准黄 `#a97400`、【中坚池】→ 中坚蓝 `#0098DC`
 *     （这两个就是出率提升记录「总/中坚/标准」那一列用的颜色）
 *   【进店】→ 全站绿 `--ok`
 *
 * ⚠️ 只染**模型文案**那四行（上次 UP / 上次进店是卡池数据，本来也没有这些词）。
 * ⚠️ 只认这三个完整词：「下次中坚甄选」「迁入中坚」里的「中坚」**不**染色；
 *    「轮换池」也不再染色（2026-12-20 用户改口径，只认「标准池」）。
 * ⚠️ 返回**分段数组**给模板逐段渲染，**不要**用 `v-html`：预测文本是外部产物。
 */
export const PRED_KEYWORDS = [
  { word: '标准池', cls: 'kw-std' },
  { word: '中坚池', cls: 'kw-mid' },
  { word: '进店', cls: 'kw-shop' },
];

/**
 * 把一段预测文案按 `PRED_KEYWORDS` 切成 `[{ text, cls }]`；
 * 普通片段 `cls` 为空串（模板上就不挂 class）。
 *
 * @param {string} text 模型原文（空串 → 空数组）
 */
export function splitPredKeywords(text) {
  const src = String(text ?? '');
  if (!src) return [];
  const re = new RegExp(`(${PRED_KEYWORDS.map((k) => k.word).join('|')})`);
  return src.split(re).filter(Boolean).map((seg) => ({
    text: seg,
    cls: PRED_KEYWORDS.find((k) => k.word === seg)?.cls || '',
  }));
}

/** `op_type` → 全站大类徽章的配色类（标准黄 / 中坚蓝 / 限定紫）；未知给灰 */
export function predTypeClass(opType) {
  if (opType === '标准干员') return 'c-std';
  if (opType === '中坚干员') return 'c-mid';
  if (opType === '限定干员') return 'c-lim';
  return 'c-oth';
}

/**
 * 预测**卡片**上类型胶囊的短文案：去掉末尾的「干员」（标准干员 → 标准、中坚干员 → 中坚、
 * 限定干员 → 限定，其它同理）—— 2026-12-19 用户要求，**只是显示层**，不改数据里的 op_type。
 */
export function predTypeLabel(opType) {
  const s = String(opType ?? '').trim();
  return s ? s.replace(/干员$/, '') : '—';
}

/** 预测基准日：优先用预测文件自己的 meta，缺了退回站点 metadata 里的那一条 */
export function predictionAsOf(payload, meta) {
  return payload?.meta?.asOf || meta?.predictions?.asOf || '';
}

/** 实装年月（卡片右上角，2026-12-26 用户加）：`YYYY-MM-DD` → `YYYY-MM`；没有实装日给空串（留空） */
export function releaseYearMonth(date) {
  return String(date || '').slice(0, 7);
}

/** 字符串比较；空串（缺日期 / 缺键）**永远垫底**，不受升降序影响 */
const cmpStr = (a, b) => (a === b ? 0 : !a ? 1 : !b ? -1 : a < b ? -1 : 1);

/** 职业排序权重（不在固定序里的职业排最后） */
const profRank = (p) => {
  const i = PRED_SORT_PROFESSION_ORDER.indexOf(p);
  return i < 0 ? PRED_SORT_PROFESSION_ORDER.length : i;
};

/**
 * 当前服的预测条目 → 列表行（已按固定口径过滤 + 排序）。
 *
 * 过滤：**星级 / 职业**两项 +（2026-12-26 用户加）`hideLimited` 勾上时**隐藏限定干员**；
 * 不勾时限定、该服未实装的**都显示**（2026-12-19 用户定）。
 * 限定判定：干员表 `isLimited` 或预测文案 `op_type === '限定干员'`（两者当前一致，任一命中即算）。
 * ⚠️ `filters.ops`（右栏「干员」）**不参与过滤**：2026-12-20 用户改口径，
 *    选中的干员改成在网格里**高亮**（样式见 PredictionsView / `.pred-op.is-picked`），
 *    列表始终是全部干员 —— 所以这里**不要**再按 `ops` 收窄。
 * 排序（2026-12-19 用户定）：**已实装在前**（按该服实装日升序）→ **未实装的整批挪到末尾**
 * （组内改用**国服口径**：国服实装日升序）→ **限定干员在前**（同日限定排在标准之前）→
 * **星级降序**（6 先 5）→ **职业固定序**（先锋 重装 狙击 术师 医疗 辅助 特种 近卫）→
 * **拼音**升序。
 * 同一实装日里多个人的先后因此总是确定的。
 *
 * ⚠️ 未实装组为什么按国服日期排：外服这批人根本没本服日期（或只有很远的预计日期），
 *    按国服实装顺序排才是「他们将来上线的先后」，也跟国服页面的观感一致。
 *
 * @param {object|null} payload           `{ meta, items }`（该服没有预测时为 null）
 * @param {object}      operatorByName    干员表（`operators.json`，按 scName 索引）
 * @param {object}      filters           `{ rarity, professions, hideLimited }`（`ops` 只用于高亮，不在这里过滤）
 * @param {string}      server            当前服（`sc` / `en` / `tc`，决定取哪个实装日）
 * @param {string}      today             今天（`YYYY-MM-DD`，通常就是 `site.today`）
 * @returns {Array<{name:string, pred:object, op:object|null, rarity:number,
 *                  profession:string, release:string, scRelease:string,
 *                  released:boolean}>}
 */
export function predictionRows(payload, operatorByName, filters = {}, server = 'sc', today = '') {
  const items = payload?.items || {};
  const rarity = Number(filters.rarity) || 0;
  const professions = new Set(filters.professions || []);
  const rows = [];
  const byChar = charIndex(operatorByName);
  for (const [key, pred] of Object.entries(items)) {
    const op = predOpOf(key, operatorByName, byChar);
    const name = op?.scName || pred?.charName || key;
    const release = opReleaseDate(op, server);
    const r = pred?.rarity ?? op?.rarity ?? 0;
    if (rarity && r !== rarity) continue;
    if (filters.hideLimited && (op?.isLimited || pred?.op_type === '限定干员')) continue;
    const profession = op?.profession || '';
    if (professions.size && !professions.has(profession)) continue;
    rows.push({
      name, pred, op, rarity: r, profession, release,
      scRelease: opReleaseDate(op, 'sc'),
      released: isReleased(release, today),
    });
  }
  /* 已实装的整批在前、未实装的整批在后；两组内部都是
     「实装日 → 限定在前 → 星级 → 职业 → 拼音」，区别只在第一级取哪个日期：
     已实装 = **本服**实装日，未实装 = **国服**实装日
     （外服这批人往往没有本服日期，靠国服日期才能排出确定的先后）。 */
  const grp = (x) => (x.released ? 0 : 1);
  const sortDate = (x) => (x.released ? x.release : x.scRelease);
  /* 同一实装日里限定排在标准前面（用户 2026-12-19 定）：限定池当天上线的限定六星
     要排在常驻六星之前，否则卡池里「谁先出」的观感是反的。 */
  const limRank = (x) => (x.op?.isLimited ? 0 : 1);
  rows.sort((a, b) => ((grp(a) - grp(b))
    || cmpStr(sortDate(a), sortDate(b))
    || (limRank(a) - limRank(b))
    || (b.rarity - a.rarity)
    || (profRank(a.profession) - profRank(b.profession))
    || cmpStr(pinyinSortKey(a.name), pinyinSortKey(b.name))
    || cmpStr(a.name, b.name)));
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
  for (const name of predictionNames(payload, operatorByName)) {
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
 * - 同时把**拼音字典**（懒加载的 pinyin-pro）拉起来 —— 列表末级排序要按拼音，
 *   字典没到位的那一帧会先按码点排（见 `pinyinSortKey`）。两者并行，不额外拖时间；
 *   字典加载失败也不影响取数（排序退化成码点序）。
 *
 * @param {string} server 服务器 id（`sc` / `en` / `tc`）
 * @param {object} meta   站点 metadata（取 `metadata.predictions` 拼版本号）
 */
export async function loadPredictionFile(server, meta) {
  const [res] = await Promise.all([
    fetch(predictionUrl(`predictions_${server}.json`, predictionVersion(meta))),
    ensurePinyin(),
  ]);
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`预测数据加载失败（HTTP ${res.status}）`);
  const json = await res.json();
  return { meta: json.meta || {}, items: json.items || {} };
}
