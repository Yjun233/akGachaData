/**
 * 干员名搜索（右栏「UP 干员」多选框的候选匹配，纯函数）。
 *
 * 一个干员要能被**六种写法**搜到：
 *  - 汉字名：`银灰`（也支持只打一部分，如 `银`）
 *  - **全拼**：`yinhui`（连续小写、不带分隔；粘来的 `yin hui` 也算，见 normalizeKeyword）
 *  - **拼音首字母**：`yh`
 *  - **英文名**：`SilverAsh`（由调用方通过 `aliasesOf` 提供 `enName`）
 *  - **日文名**：`シルバーアッシュ`（同上，`jpName`）
 *  - **繁中名**：`銀灰`（同上，`tcName`；2026-12-23 用户要求）
 * 拉丁名（`W` / `Mon3tr`）没有汉字，就没有拼音可言 —— 键退化成名字本身，
 * 于是照名字搜（大小写不敏感）依然好使。
 *
 * ⚠️ 拼音字典（pinyin-pro）是**懒加载**的，不跟着入口包走：
 *   它 unminified 就有 320KB，静态 import 会让每个页面的首屏都背上这份字典，
 *   而用到拼音的只有右栏那个搜索框 —— 所以等用户真的要搜了（输入框获得焦点）再
 *   `ensurePinyin()` 把字典拉进来。字典没到位之前只有「名字」这一种匹配可用
 *   （不影响正确性：候选少几个而已，字典一到就自动补齐）。
 * ⚠️ 结果按名字缓存；但**字典没到位时不写缓存**，否则会永久记住「这个字没有拼音」。
 * ⚠️ 计算用 pinyin-pro 按**字**取：`toneType:'none'` 去声调、`type:'array'` 拿数组、
 *   `pattern:'first'` 取首字母。`·` 之类的非汉字字符在拼音里被丢掉
 *   —— `维娜·维多利亚` → `weinaweiduoliya`。
 */
let pinyinFn = null;      // 字典到位后的 pinyin 函数
let dictPromise = null;   // 懒加载只发起一次

/**
 * 懒加载拼音字典（输入框 focus 时调一次即可）。重复调用返回同一个 promise；
 * 加载失败也不抛给调用方 —— 退化成「只能按名字搜」。
 */
export function ensurePinyin() {
  if (!dictPromise) {
    dictPromise = import('pinyin-pro')
      .then((m) => { pinyinFn = m.pinyin; })
      .catch(() => { pinyinFn = null; });
  }
  return dictPromise;
}

/** 字典是否已就位（只为调试/测试方便） */
export const pinyinReady = () => !!pinyinFn;

/** name → 拼音排序键的缓存（排序每次筛选都要重算，别每次都过一遍字典） */
const sortKeyCache = new Map();

/**
 * 名字的**拼音排序键**（去声调、小写；非汉字名退化成自己的小写）。
 *
 * 给「干员UP预测」的末级排序用（实装日 → 星级 → 职业都相同的少数人按拼音排）。
 * ⚠️ 字典没到位时只能退化成名字本身 —— 所以调用方要**先 `ensurePinyin()`**
 *    （预测页的 `loadPredictionFile()` 已经等它一起就位，见 `lib/predictions.js`）；
 *    没等到就排序的话，同一批人会按码点序临时排着，看着像「顺序没生效」。
 * ⚠️ 结果带「字典到位」状态：字典没到位的那次不写缓存，否则会永久记住码点键。
 */
export function pinyinSortKey(name) {
  const key = String(name ?? '');
  const hit = sortKeyCache.get(key);
  if (hit) return hit;
  const han = key.replace(/[^\u4e00-\u9fa5]/g, '');
  const canPinyin = !!han && !!pinyinFn;
  const v = canPinyin
    ? pinyinFn(han, { toneType: 'none', type: 'array' }).join('').toLowerCase()
    : key.toLowerCase();
  if (!han || canPinyin) sortKeyCache.set(key, v);
  return v;
}

/**
 * 关键词归一化：转小写、去掉拉丁变音符号与常见标点 / 空白
 * （`yin hui` = `yinhui`、`Kal'tsit` = `kaltsit`、`Mr. Nothing` = `mrnothing`）。
 * 空串表示「没有关键词」——调用方据此跳过匹配。
 */
export const normalizeKeyword = (q) => String(q ?? '')
  .normalize('NFD')
  .replace(/[\u0300-\u036f]/g, '')
  .toLowerCase()
  .replace(/[\s'’.·・\-_]/g, '');

/** name → { name, lower, full, initials, alts }（全部小写），字典到位后只算一次 */
const keysCache = new Map();

/** 干员名 → 搜索用的键；`aliases` 是同一干员的英文名 / 日文名 / 繁中名 */
export function opSearchKeys(name, aliases = []) {
  const key = String(name ?? '');
  /* 别名影响结果 → 缓存键要把它们带上（同一位干员在不同服可能给不同别名） */
  const alts = aliases.map(normalizeKeyword).filter(Boolean);
  const cacheKey = alts.length ? `${key}\u0000${alts.join('\u0000')}` : key;
  const hit = keysCache.get(cacheKey);
  if (hit) return hit;

  const lower = normalizeKeyword(key);
  const han = key.replace(/[^\u4e00-\u9fa5]/g, '');
  /* 拉丁名（W / Mon3tr…）没有汉字：键退化成同一个名字，无需等字典 */
  const canPinyin = !!han && !!pinyinFn;
  const full = canPinyin
    ? pinyinFn(han, { toneType: 'none', type: 'array' }).join('').toLowerCase()
    : (han ? '' : lower);
  const initials = canPinyin
    ? pinyinFn(han, { pattern: 'first', toneType: 'none', type: 'array' }).join('').toLowerCase()
    : (han ? '' : lower);

  const keys = { name: key, lower, full, initials, alts };
  /* ⚠️ 「有汉字但字典还没到」的结果**不能缓存**（它只是暂时的空拼音） */
  if (!han || canPinyin) keysCache.set(cacheKey, keys);
  return keys;
}

/** 这个名字是否命中关键词：汉字 / 全拼 / 首字母 / 英文 / 日文 / 繁中，子串命中任一即可 */
export function matchOperator(name, keyword, aliases = []) {
  const q = normalizeKeyword(keyword);
  if (!q) return true;
  const k = opSearchKeys(name, aliases);
  return k.lower.includes(q) || k.full.includes(q) || k.initials.includes(q)
    || k.alts.some((a) => a.includes(q));
}

/** 命中质量：0 完全相等 < 1 前缀 < 2 中间（越小越靠前，用于候选排序） */
export function matchRank(name, keyword, aliases = []) {
  const q = normalizeKeyword(keyword);
  if (!q) return 0;
  const k = opSearchKeys(name, aliases);
  if (k.lower === q || k.full === q || k.initials === q || k.alts.some((a) => a === q)) return 0;
  if (k.lower.startsWith(q) || k.full.startsWith(q) || k.initials.startsWith(q)
    || k.alts.some((a) => a.startsWith(q))) return 1;
  return 2;
}

/**
 * 候选干员名：从 `names` 里挑出命中关键词的，去掉已选中的，按命中质量排序（同分保持原顺序）。
 * @param {string[]} names    候选池（一般是 Object.keys(site.operators)）
 * @param {string}   keyword  搜索框里的字
 * @param {object}   opts     { exclude: 已选中的名字, limit: 最多返回几个,
 *                              aliasesOf: (name) => [英文名, 日文名, 繁中名] }
 */
export function searchOperators(names, keyword, { exclude = [], limit = 30, aliasesOf = null } = {}) {
  const q = normalizeKeyword(keyword);
  if (!q) return [];
  const skip = exclude.length ? new Set(exclude) : null;
  const hits = [];
  for (const name of names) {
    if (skip && skip.has(name)) continue;
    const aliases = aliasesOf ? aliasesOf(name) || [] : [];
    if (!matchOperator(name, q, aliases)) continue;
    hits.push({ name, rank: matchRank(name, q, aliases) });
  }
  /* Array.prototype.sort 是稳定的（ES2019+）→ 同分保持 names 的原始顺序 */
  hits.sort((a, b) => a.rank - b.rank);
  return hits.slice(0, limit).map((x) => x.name);
}
