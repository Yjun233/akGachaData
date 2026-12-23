/**
 * 数据层一致性核对：用 Vue 版数据层（src/lib）重算统计，与原型预渲染出来的
 * prototype/index.html 里的表格**逐个单元格**对比。
 *
 * 用途：迁移期间确认「口径没有在搬运过程中走样」，也作为后续改数据层的回归测试。
 * 用法：node scripts/verify-data.mjs          （先跑 pnpm build:prototype 生成原型）
 */
import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

import {
  bulkCountRange, bulkRecentDays, bulkShopWaitingTop, bulkStdBefore,
  computeStats, endInfo, isMidAt, latestEndDate, sortStatRows, daysSortValue, viewEndInfo,
} from '../src/lib/stats.js';
import { tipOps } from '../src/lib/bannerTip.js';
import {
  computeFirstUp, inFirstUpPool, metricLabel, modeFirstLabel, modeWord, firstUpRangeLabel,
  axisLabel, metricShort,
} from '../src/lib/firstUp.js';
import { computeUpHistory, typesWithoutShop } from '../src/lib/upHistory.js';
import {
  buildUpTimeline, monthIndexOf, monthLabel, monthStartDate, minInnerWidth, chartHeight, TL,
  barFillOf, cutMonthOf, enterMonthOf,
} from '../src/lib/upTimeline.js';
import { bannerRows, emptyFilters } from '../src/lib/banners.js';
import { ensurePinyin, matchOperator, searchOperators } from '../src/lib/opSearch.js';
import { opAlias } from '../src/lib/opFields.js';
import { diffDays, shiftYears, shiftDays, enforceRangeOrder, localToday } from '../src/lib/date.js';
import { extractDate, findDates, installDatePaste } from '../src/lib/datePaste.js';
import { BANNER_CATEGORIES, TYPE_LABEL } from '../src/lib/constants.js';
import {
  CUSTOM_TABLE_HEAD, CUSTOM_TYPES, DURATION_DAYS, NEAR_DAYS, NAME_PREFIX, RERUN_KINDS,
  SERIAL_TYPES, STORE_VERSION,
  autoStartDate, buildName, computeCanRerun, coveredBy, customTableRows, dedupe, distributeOps, endDateOf,
  entryToBanner,
  formToEntry, hasAutoStart, hasSerial, hasShop, mergeOps, nextSerial, resolveOpName, serialName, serialOf,
  loadEntries, migrateV1Entry, migrateV2Entry, midTag, opNames, parseImport, serialize,
  siteCustomEntries,
  splitList, stripPrefix, summarizeCustom, toEntry, toOpList, validate,
} from '../src/lib/customBanners.js';
import {
  CROSS_ALLOWED_TYPES, CROSS_DIFF_SERVERS, CROSS_SERVER_LABELS, CROSS_SERVERS,
  buildCrossEntries, crossBounds, crossRows, emptyCrossFilters, isCrossEligible, nextCrossSort,
  upDiffNames,
} from '../src/lib/crossServer.js';
import { resortSeriesBanners, sortUpOperators } from '../src/lib/bannerOps.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
/* 数据与头像的真身在**独立资源仓库** ../akGachaResource；
   站点里的 public/data 只是指向它的目录联接（junction）。这里直接读真身，
   免得 junction 缺失时脚本报出莫名其妙的「文件不存在」。 */
const RES_DIR = path.resolve(ROOT, '..', 'akGachaResource', 'data');
if (!fs.existsSync(RES_DIR)) {
  console.error(`找不到资源仓库 ${RES_DIR}\n请先确认 ../akGachaResource 存在（数据与头像都在那里）。`);
  process.exit(1);
}
const read = (p) => JSON.parse(fs.readFileSync(path.join(RES_DIR, p), 'utf8'));
/** 「中坚」条数（`banners_cla_<server>.json`）—— 站点与原型都会把它合并进来，本脚本同理 */
const claCountOf = (srv) => {
  try {
    return Object.keys(read(`banners_cla_${srv}.json`).banners || {}).length;
  } catch {
    return 0;
  }
};
/** 「其他寻访」条数（`banners_oth_<server>.json`，联动 / 跨年欢庆）—— 同样单独文件、加载后合并 */
const othCountOf = (srv) => {
  try {
    return Object.keys(read(`banners_oth_${srv}.json`).banners || {}).length;
  } catch {
    return 0;
  }
};
/**
 * 「网站自定义卡池」条数（`banners_custom_<server>.json`）。
 * ⚠️ 2026-12-18 起资源仓库**总是**产出这三份（空数据也是 `{generatedAt, source, banners:{}}` 空壳）；
 *    这里仍容忍缺失，只是「缺了就当 0 条」，由下面的外壳校验负责把「文件不存在」报出来。
 */
const customCountOf = (srv) => {
  try {
    return Object.keys(read(`banners_custom_${srv}.json`).banners || {}).length;
  } catch {
    return 0;
  }
};

const meta = read('metadata.json');
const rawOperators = read('operators.json');
/* type → 大类已移入 src/lib/constants.js（BANNER_CATEGORIES），不再读 JSON 数据文件 */
const categories = BANNER_CATEGORIES;
const bannerMap = read('banners_sc.json');
/* ⚠️ 中坚（常驻中坚寻访 + 中坚甄选）现在放在**单独一个文件**里（`banners_cla_sc.json`，
   来自官方解包数据），站点 `loadData.js` 与 `build-prototype` 都会合并 ——
   本脚本要统计中坚相关的格子，所以**也得合并**，否则「原型 vs 计算」会整片对不上。 */
try {
  Object.assign(bannerMap, read('banners_cla_sc.json').banners);
} catch {
  /* 没有中坚文件（旧快照）就不合并 */
}
/* 「其他寻访」（联动 / 跨年欢庆）同理，**不填干员**。 */
try {
  Object.assign(bannerMap, read('banners_oth_sc.json').banners);
} catch {
  /* 没有其他寻访文件就不合并 */
}

/* 与 src/lib/loadData.js 保持一致：operators.json 以 charId 为键，前端按**干员中文名**
   （字段是 `scName`；2026-10-12 由 `name` 改名）索引 */
const operators = {};
for (const op of Object.values(rawOperators)) operators[op.scName] = op;

/* ⚠️ 2026-10-12 起「迁入中坚寻访日」字段从 `classicDate` 改名为 **`scClassicDate`**
   （与 `constants.js` 的 `SERVER_CLASSIC_FIELD` 同步）。
   ⚠️ 2026-12-20 拆成两个日期：`*ExcludeDate` = 离开标准/限定寻访日（**分组切点**）、
      `*ClassicDate` = 进入中坚寻访日（横条第二分界 + 「只看中坚」天数基准）。
   ⚠️ 定义在**文件开头**是因为下面的「卡池统计」也要用它 —— 分组（`isMidAt`）和
      「只看中坚」口径都依赖这一列，不传的话 `excludeDate` 全是 null、分组会退化成 `everMid`。 */
const CLASSIC_FIELD = { sc: 'scClassicDate', en: 'enClassicDate', tc: 'tcClassicDate' };
const classicDateOf = (op) => (op ? op[CLASSIC_FIELD.sc] || null : null);
const EXCLUDE_FIELD = { sc: 'scExcludeDate', en: 'enExcludeDate', tc: 'tcExcludeDate' };
const excludeDateOf = (op) => (op ? op[EXCLUDE_FIELD.sc] || null : null);

const banners = Object.keys(bannerMap).map((id) => ({ id, ...bannerMap[id] }));
/* 本服卡池的**完整跨度** [最早开始日, 最晚结束日] —— 就是**卡池列表**右栏日期框的默认值
   （store 的 fullBannerRange）。下面几处「完整跨度与不限等价」的断言都用它。
   ⚠️ UP 历史 / 首次UP间隔的结束日期默认 = 真实今天（2026-10-04），那是 `bannerTodayRange`。 */
const bannerFullRange = {
  from: banners.reduce((m, b) => (!m || b.startDate < m ? b.startDate : m), ''),
  to: banners.reduce((m, b) => (!m || b.endDate > m ? b.endDate : m), ''),
};
/** UP 历史右栏时间范围的默认值 = [最早开始日, 今天]（store 的 fullUpRange） */
const bannerTodayRange = { ...bannerFullRange, to: localToday() };
const operatorIndex = {};
for (const name of Object.keys(operators)) {
  operatorIndex[name] = { rarity: operators[name].rarity, isLimited: operators[name].isLimited };
}
const relDateOf = (op) => (op ? op.scReleaseDate || null : null);

const refDate = meta.generatedAt;
const { visible, map } = computeStats({
  banners, categories, operatorByName: operators, operatorIndex, refDate, relDateOf,
  /* ⚠️ 两个都必须传 —— 少了它们 `classicDate` / `excludeDate` 全是 null，
     下面「按参考日期分中坚 / 标准」那组断言会退化成「永远算中坚」，等于没测（2026-10-31 踩过）。
     切点用 `excludeDate`（离开标准寻访），`classicDate` 只作「只看中坚」的天数基准。 */
  classicDateOf, excludeDateOf,
});
const rows = Object.values(map);

const results = [];
const check = (label, actual, expected) => {
  results.push({ ok: String(actual) === String(expected), label, actual, expected });
};

// ---- 站点级 ----
check('干员总数', Object.keys(operators).length, meta.operatorCount);
check('卡池总数', banners.length,
  meta.servers.find((s) => s.id === 'sc').bannerCount + claCountOf('sc') + othCountOf('sc'));
/* ⚠️ 黄金值：**新干员首次进 UP 就会变**（2026-11-02 由 206 → 208，感谢庆典新增 冻河 / 奥尔佳；
   塔露拉是限定，不计入；2026-12-04 数据更新 → 210）。不派生是故意的 ——
   它正是「参与统计的干员有没有变多」的哨兵。 */
check('参与统计干员数', rows.length, 210);

/* ---- 头像可达性（2026-10-29 加的哨兵；当天下午改成「逐文件 sha」后同步升级）----
   线上头像的 URL = `cdn.jsdelivr.net/gh/<资源仓库>@<sha>/avatars/<charId>.png`，
   sha 是**写死的**（换来一年 immutable 缓存）。所以只要那个 sha 里**没有这个文件**，
   头像在 CDN 上就是 404 → 页面退化成「首字占位」，看着像加载失败。
   2026-10-29 实际踩到：全局 sha 停在 2026-09-30 的初始提交（230 张），而 2026-10-09 新增了
   克莱门莎 / 德·托莱多 → 这两位的头像 404，其余 230 张正常。
   现在改成**每个头像各用「它最后被改动那次提交」的 sha**（`data/avatar_shas.json`），
   全局 `AVATARS_SHA` 只做兜底 —— 于是「新增头像忘了换 sha」这类事故从根上没了，
   但**清单本身可能写错**，所以这条仍然要查：每个干员最终用的那个 sha 里，必须真的有他的图。
   ⚠️ 不联网：直接拿资源仓库的 git 对象 `ls-tree` 问（按 sha 去重，通常只有 1~3 次调用）。 */
{
  const RES_REPO = path.resolve(ROOT, '..', 'akGachaResource');
  const src = fs.readFileSync(path.join(ROOT, 'src/lib/resource.js'), 'utf8');
  const globalSha = (src.match(/export const AVATARS_SHA = '([0-9a-f]{40})'/) || [])[1] || '';
  const manifestPath = path.join(RES_DIR, 'avatar_shas.json');
  const manifest = fs.existsSync(manifestPath)
    ? JSON.parse(fs.readFileSync(manifestPath, 'utf8')).avatars || {}
    : null;

  check('头像：资源仓库已产出 avatar_shas.json（逐文件 sha 清单）', !!manifest, true);
  if (manifest && fs.existsSync(path.join(RES_REPO, '.git'))) {
    const chars = Object.values(operators).map((o) => o.charId).filter(Boolean);
    const extra = Object.keys(manifest).filter((c) => !chars.includes(c));
    check('头像：清单里没有已不存在的 charId（旧干员删了要跑一次 gen-avatar-shas）',
      extra.join(','), '');

    /* 按「实际会用到的 sha」分组 → 每个 sha 只 ls-tree 一次 */
    const bySha = new Map();
    for (const c of chars) {
      const sha = manifest[c] || globalSha;
      if (!sha) continue;
      if (!bySha.has(sha)) bySha.set(sha, []);
      bySha.get(sha).push(c);
    }
    const missing = [];
    for (const [sha, list] of bySha) {
      let listed = new Set();
      try {
        listed = new Set(execSync(`git -C "${RES_REPO}" ls-tree -r --name-only ${sha} avatars`, { encoding: 'utf8' })
          .split('\n').map((l) => l.trim()).filter(Boolean)
          .map((l) => l.replace(/^avatars\//, '').replace(/\.png$/, '')));
      } catch {
        listed = new Set(); // 本地没有这个 sha（没 fetch 过）→ 当作查不到，下面会红
      }
      for (const c of list) if (!listed.has(c)) missing.push(`${c}@${sha.slice(0, 7)}`);
    }
    check('头像：每个干员最终用的 sha 里都有他的头像（缺＝线上 CDN 404）',
      missing.join(','), '');

    const fallback = chars.filter((c) => !manifest[c]);
    check('头像：清单覆盖了每位干员（没覆盖的会用全局 sha 兜底）', fallback.join(','), '');
  }

  /* URL 拼装（纯函数级）：清单命中 → 用该文件自己的 sha；没命中 / 清单非法 → 退回全局 */
  {
    /* 注意：`verify-data` 跑在**纯 Node** 里，`import.meta.env` 是 undefined →
       `resource.js` 的 `useLocal` 判为 false，于是走 CDN 分支（正是我们要验的那条）。 */
    const { avatarFileUrl, setAvatarShas, AVATARS_SHA: GLOBAL } = await import('../src/lib/resource.js');
    const OWN_SHA = 'a3e970b07e3cdb3d3b32b1fafea7ed42ad3cfaf2';
    setAvatarShas(null);
    const fbOwn = avatarFileUrl('char_017_huang');
    const fbOther = avatarFileUrl('char_4231_clemnt');
    setAvatarShas({ char_017_huang: OWN_SHA });
    const ownUrl = avatarFileUrl('char_017_huang');
    const otherUrl = avatarFileUrl('char_4231_clemnt');
    setAvatarShas({ char_017_huang: 'not-a-sha' });
    const badUrl = avatarFileUrl('char_017_huang');
    setAvatarShas(null);
    check('头像 URL：清单里有的用**它自己的 sha**（URL 只在该文件变时才变）',
      ownUrl.includes(`@${OWN_SHA}/avatars/char_017_huang.png`), true);
    check('头像 URL：清单里没有的退回全局 AVATARS_SHA',
      otherUrl === fbOther && fbOther.includes(`@${GLOBAL}/avatars/char_4231_clemnt.png`), true);
    check('头像 URL：清单里写了非法 sha 时忽略、退回全局（防手改漏字符）',
      badUrl === fbOwn, true);
  }
}


/* `operators.json` 的 `alter`（**同一个异格组里其它成员**的 charId 数组）—— 来自官方解包
   `char_meta_table.json` 的 `spCharGroups`，由 `fetch-data.mjs` 写。
   这里只守**不变量**（不写死「47 位 / 50 个」这种会随新异格干员增长的数字）。 */
const rawOps = Object.values(rawOperators);
check('异格：每位干员都有 alter 数组',
  rawOps.every((o) => Array.isArray(o.alter)), true);
check('异格：alter 里的 charId 都在册、且不是自己',
  rawOps.every((o) => o.alter.every((a) => a !== o.charId && rawOperators[a])), true);
/* ⭐ 核心不变量：**双向** —— A 的 alter 里有 B，则 B 的 alter 里必有 A
   （本体填异格、异格也填本体；三人组各填另外两个 → 这条一红就说明只填了单向）。 */
check('异格：alter 是双向的（A 填了 B → B 也必填 A）',
  rawOps.every((o) => o.alter.every((a) => (rawOperators[a].alter || []).includes(o.charId))), true);
check('异格：alter 内无重复',
  rawOps.every((o) => new Set(o.alter).size === o.alter.length), true);
/* 上游 `char_meta_table` 若改结构（如 `spCharGroups` 改名 / 变空），会静默变成全 `[]`
   → 用范围守住（实测 47 位，留足增长余量）。 */
const altOwners = rawOps.filter((o) => o.alter.length).length;
check('异格：非空 alter 的干员数落在 15~120（防上游表改结构 → 全空）',
  altOwners >= 15 && altOwners <= 120, true);

/* ---------------- 干员的「实装活动剧情线」：actLine（2026-10-08 改） ----------------
   **纯官方解包**推导（`lib/op-activity.mjs` 的 `resolveOperatorActivities()`），
   由 `fetch-data.mjs` 的 `--with-activities` 那支写。
   ⚠️ 原 `actType` / `actName` 两个字段（走 PRTS 活动页）已**删除** —— 用户改了分析方法，
      只需要剧情线。口径见 akGachaDocs/resource/干员实装活动剧情线预研.md。
   这里守**不变量 + 几条稳定的黄金样例**（不写死「为了明日 28 位」这种会随新干员增长的数字）。 */
check('剧情线：每位干员都有 actLine 键',
  rawOps.every((o) => 'actLine' in o), true);
check('剧情线：actLine 是字符串或 null（不出现 undefined / 空串）',
  rawOps.every((o) => o.actLine === null || (typeof o.actLine === 'string' && o.actLine.length > 0)), true);
/* ⚠️ 已删除的字段不该复活（`actType` / `actName` 若被上游脚本重新写出，这条立刻红）。 */
check('剧情线：actType / actName 两个旧字段已彻底移除',
  rawOps.every((o) => !('actType' in o) && !('actName' in o)), true);
/* 上游表若改结构（`stage_table` 的 `storylines` 改名 / `story_review` 变空）会静默变成全 null
   → 用**下限**守住（实测 184 位有剧情线，留足余量）。 */
const lineOwned = rawOps.filter((o) => o.actLine).length;
check('剧情线：有剧情的干员数 ≥ 150（防上游表改结构 → 全 null）',
  lineOwned >= 150, true);
/** 按名字取干员（黄金样例用；取不到给空对象，断言会红得比较清楚） */
const actOf = (n) => rawOps.find((o) => o.scName === n) || {};
/* 黄金样例 —— 钉住几条最容易回归的判定（2026-10-08 定稿，含用户核出的 6 例口径变更）：
   · 煌：「局部坏死」当日实装 → 为了明日（主线章）；
   · 傀影：「生于黑夜」**首发组**的干员（傀影 / 巫恋）→ 方舟（不被主线近邻吃掉）；
   · W / 极境 / 温蒂：「遗愿焰火」限定池（2020-05-01）当日**只对上签到活动** → 落主线第 7 章
     「苦难摇篮」→ 为了明日（⚠️ 2026-10-08 用户拍板：**采用解包新值**，
     不再沿用 PRTS「生于黑夜 5月5日追加组」的旧口径）；
   · 泥岩 / 絮雨 / 迷迭香：「勿忘我」限定池（2020-11-01）→ 主线第 8 章「怒号光明」→ 为了明日
     （⚠️ 旧值是被排除的「感谢庆典 2020 / 其他」→ null，同样按新口径改为为了明日）；
   · 棘刺：「火蓝之心 2020」复刻期新增 → 夏日律动（复刻活动靠名字继承首发剧情线）；
   · 开服常驻干员（临光 / 塞雷娅 / 能天使，走轮换池）→ 必须为 null。 */
check('剧情线：煌 = 为了明日（主线「局部坏死」当日实装）',
  actOf('煌').actLine, '为了明日');
check('剧情线：傀影 = 方舟（「生于黑夜」首发组，不被同日主线近邻吃掉）',
  actOf('傀影').actLine, '方舟');
check('剧情线：巫恋 = 方舟（同上，生于黑夜首发组第二位）',
  actOf('巫恋').actLine, '方舟');
check('剧情线：W = 为了明日（「遗愿焰火」限定池 → 主线第 7 章「苦难摇篮」；2026-10-08 新口径）',
  actOf('W').actLine, '为了明日');
check('剧情线：泥岩 = 为了明日（「勿忘我」限定池 → 主线第 8 章「怒号光明」；2026-10-08 新口径）',
  actOf('泥岩').actLine, '为了明日');
check('剧情线：棘刺 = 夏日律动（「火蓝之心 2020」复刻期新增，靠名字继承首发剧情线）',
  actOf('棘刺').actLine, '夏日律动');
check('剧情线：诗怀雅 / 陈 = null（首发池与主线第五章同日，靠例外表压掉）',
  ['诗怀雅', '陈'].every((n) => actOf(n).actLine === null), true);
check('剧情线：开服常驻干员（临光 / 塞雷娅 / 能天使）都是 null',
  ['临光', '塞雷娅', '能天使'].every((n) => actOf(n).actLine === null), true);

/* ---------------- 干员的「阵营」：power 数组（2026-11-18 重构，取代 group / subGroup） ----------------
   来自官方解包 `character_table.json`：`[mainPower, ...subPower]`，**mainPower 在最前**；
   每项统一成 `{ nationId, groupId }`，解包的 `teamId` 有值时**并入 `groupId`**
   （⚠️ 两者**互斥**，全表 0 例同时有值；命名空间也不重叠）。
   **都是原始内部 id**（`lungmen` / `penguin`），不是本地化名；**三服取值一致**。
   由 `fetch-data.mjs` 写（`lib/gamedata.mjs` 的 `buildPower`）。 */
check('阵营：每位干员都有 power 数组，且每项恰好 nationId / groupId 两个键',
  rawOps.every((o) => Array.isArray(o.power)
    && o.power.every((p) => Object.keys(p).join() === 'nationId,groupId')), true);
check('阵营：旧字段 group / subGroup 已删除（别复活）',
  rawOps.every((o) => !('group' in o) && !('subGroup' in o)), true);
check('阵营：每项的两个值都是字符串或 null',
  rawOps.every((o) => o.power.every((p) => (p.nationId === null || typeof p.nationId === 'string')
    && (p.groupId === null || typeof p.groupId === 'string'))), true);
check('阵营：不允许「两个都空」的空壳项（buildPower 会丢掉它们）',
  rawOps.every((o) => o.power.every((p) => p.nationId || p.groupId)), true);
/* ⭐ 守住「存的是**内部 id**，不是本地化名」—— id 一律小写字母/数字/下划线，
   一旦有人改成「龙门」「企鹅物流」这种中文名，这条立刻红。 */
check('阵营：值是原始内部 id（只含小写字母·数字·下划线），不是中文名',
  rawOps.every((o) => o.power.every((p) => [p.nationId, p.groupId].every(
    (v) => v === null || /^[a-z0-9_]+$/.test(v)))), true);

/* 上游表若改结构（`mainPower` 改名 / character_table 变空）会静默全空 → 用**下限**守住。
   实测 235 位在册干员**全都有**非空 power，其中 56 位不止一项（`subPower` 非空）。 */
const powerOwned = rawOps.filter((o) => o.power.length).length;
const powerMulti = rawOps.filter((o) => o.power.length > 1).length;
check('阵营：有 power 的干员数落在 150~总数（防上游表改结构 → 全空）',
  powerOwned >= 150 && powerOwned <= rawOps.length, true);
check('阵营：不止一项的干员数落在 30~90（`subPower` 若整体丢失，这条会红）',
  powerMulti >= 30 && powerMulti <= 90, true);

/* 黄金样例 —— 钉住四点：
   · 陈：龙门 + 龙门近卫局（`nationId` 与 `groupId` 都有值的常规情况，**只有一项**）；
   · 能天使：龙门 + 企鹅物流，外加 `subPower` 来的「拉特兰」一项 → 证明**是数组、main 在前**；
   · W：**`nationId` 为 null 但 `groupId` = `babel`** —— 两字段**互相独立**，
          上游确实存在「有组织、没国家」；
   · 煌：三项（罗德岛 + 精英干员，再看 `subPower` 里两个国家）；
   · 临光：`followers` 在解包里是 **`teamId`** —— 落盘后被**并入 `groupId`**（没有 teamId 键）。 */
const pow = (name) => actOf(name).power
  .map((p) => `${p.nationId ?? '-'}|${p.groupId ?? '-'}`).join(';');
check('阵营：陈 = lungmen+lgd（仅一项）', pow('陈'), 'lungmen|lgd');
check('阵营：能天使 = [lungmen+lgd 类] main 在前、subPower 在后', pow('能天使'),
  'lungmen|penguin;laterano|-');
check('阵营：W = 主项 babel（无国家）+ subPower 的 rhodes', pow('W'), '-|babel;rhodes|-');
check('阵营：煌 = 三项（rhodes+elite / yan / victoria）', pow('煌'),
  'rhodes|elite;yan|-;victoria|-');
check('阵营：临光 = followers **原为 teamId**，已并入 groupId（没有 teamId 键）', pow('临光'),
  '-|followers;kazimierz|-;rhodes|-');

/* ---------------- 干员的「职业」：profession（2026-11-01 加） ----------------
   来自官方解包 `character_table.json` 的 `profession`（大写英文代号），
   由 `fetch-data.mjs` 经 `lib/gamedata.mjs` 的 `professionLabel()` **转成中文**再落盘
   （存中文而不是代号：与 `obtainMethod` 那类「给人看的枚举」一致，站点不用再维护映射表）。
   ⚠️ 与 `power` 里的 `nationId` / `groupId` **反过来**：那两个存内部 id，这个存中文 —— 别按
      「一律存原始值」的印象去改，否则 8 种职业的映射就散到站点侧去了。 */
const PROFESSIONS = ['先锋', '近卫', '重装', '狙击', '术师', '医疗', '辅助', '特种'];
{
  const owned = rawOps.filter((o) => o.profession);
  /* ⚠️ 过渡期（数据还没用新脚本重跑）允许「一个都没有」——不能直接要求全都有，
      否则这一版提交后会一直红。但只要**开始有了**，就必须是全覆盖。 */
  check('职业：要么 0 位有（数据尚未重跑）、要么**全部**干员都有，不留半拉子',
    owned.length === 0 || owned.length === rawOps.length, true);
  if (owned.length) {
    check('职业：取值都在 8 种中文之内（新增职业要同时更新映射表与这条）',
      owned.filter((o) => !PROFESSIONS.includes(o.profession))
        .map((o) => `${o.scName}=${o.profession}`).slice(0, 8).join(','), '');
    check('职业：8 种都出现过（防上游把某一种的代号改掉 → 静默退化成 null）',
      new Set(owned.map((o) => o.profession)).size, 8);
    check('职业：覆盖面 = 干员总数', owned.length, rawOps.length);
  }
}
/* ---------------- 统计页「一键置灰」的五条规则（2026-11-21 用户加） ----------------
   规则是 `lib/stats.js` 的四个 `bulk*` 纯函数；store 只负责并进 `statHideOps`。
   这里用**假数据**钉口径（真实数据会随卡池变化，不适合当断言基准）。 */
{
  const R2 = '2026-11-21';
  /** 「上次出现」在 v 天前的卡池项（v = 1 → 结束日当天，距今天数 1） */
  const ago = (v) => ({ startDate: shiftDays(R2, -(v + 13)), endDate: shiftDays(R2, -(v - 1)) });
  const LIVE = { startDate: shiftDays(R2, -3), endDate: shiftDays(R2, 10) };  // 进行中
  const mkRow = (name, { up = [], shop = [], release = null, classic = null, rarity = 6 }) => ({
    name, rarity, releaseDate: release, classicDate: classic, everMid: !!classic,
    upAll: up, shopAll: shop, upMid: [], upStd: [], shopMid: [], shopStd: [],
  });

  /* ① 距今**≤**N 天：进行中（0）算命中；无数据（-1）不算；边界「正好 N 天」**算**
     （2026-11-22 用户把「＜」改成「≤」） */
  const upRows = [
    mkRow('进行中', { up: [LIVE] }),
    mkRow('一天前', { up: [ago(1)] }),
    mkRow('五天前', { up: [ago(5)] }),
    mkRow('正好七十一天', { up: [ago(71)] }),
    mkRow('一百二十天', { up: [ago(120)] }),
    mkRow('无记录', { up: [] }),
  ];
  check('一键置灰①：距今天数 ≤ 71（默认值）→ 进行中 + 1 / 5 / **正好 71** 天（无数据不算）',
    bulkRecentDays(upRows, R2, false, 'up', 71).join(','), '进行中,一天前,五天前,正好七十一天');
  check('一键置灰①：门限改成 1 → 进行中 + 正好 1 天那档（**含等号**）',
    bulkRecentDays(upRows, R2, false, 'up', 1).join(','), '进行中,一天前');
  check('一键置灰①：门限非法（0 / 空 / 负）→ 一个都不选',
    ['0', '', '-5', 'abc'].map((v) => bulkRecentDays(upRows, R2, false, 'up', v).length).join('|'), '0|0|0|0');

  /* ② 进店等待最久的 K 名：只认真实天数，进行中 / 无数据不算「在等」 */
  const shopRows = [
    mkRow('等三天', { shop: [ago(3)] }),
    mkRow('等九天', { shop: [ago(9)] }),
    mkRow('等二十天', { shop: [ago(20)] }),
    mkRow('进店中', { shop: [LIVE] }),
    mkRow('没进过店', { shop: [] }),
  ];
  check('一键置灰②：取商店兑换距今天数最大的 2 名（进行中 / 无数据不算）',
    bulkShopWaitingTop(shopRows, R2, false, 2).join(','), '等二十天,等九天');
  check('一键置灰②：K 超过实际人数就给全部（不报错、不补空）',
    bulkShopWaitingTop(shopRows, R2, false, 99).join(','), '等二十天,等九天,等三天');
  /* ⭐ 2026-11-21 用户追加：名次**四张表分别算** —— 5★ 等得再久也不会挤掉 6★ 的名额 */
  const shopTablesRows = [
    mkRow('六星久等', { shop: [ago(9)] }),
    mkRow('六星次久', { shop: [ago(5)] }),
    mkRow('六星很短', { shop: [ago(1)] }),
    mkRow('五星很久', { rarity: 5, shop: [ago(200)] }),
    mkRow('五星次久', { rarity: 5, shop: [ago(100)] }),
    mkRow('五星很短', { rarity: 5, shop: [ago(2)] }),
  ];
  check('一键置灰②：每张表各取 K 名（6★ 取 9/5、5★ 取 200/100，互不挤占）',
    bulkShopWaitingTop(shopTablesRows, R2, false, 2).join(','),
    '六星久等,六星次久,五星很久,五星次久');

  /* ③ 标准干员里实装 **≤** 某日（2026-11-22 由「＜」改成「≤」，当天实装的也算）；
     中坚 / 缺实装日都不参与 */
  const stdRows = [
    mkRow('甲', { release: '2019-04-30' }),
    mkRow('乙', { release: '2019-04-29' }),
    mkRow('丙', { release: null }),
    mkRow('丁', { release: '2019-01-01', classic: '2024-01-01' }),   // 参考日已属中坚
  ];
  check('一键置灰③：含等号 → 04-30 当天与之前实装的都算（中坚不算、缺日期不算）',
    bulkStdBefore(stdRows, R2, '2019-04-30').join(','), '甲,乙');
  check('一键置灰③：门限往回压一天到 04-29 → 当天（04-30）那位被排除在外',
    bulkStdBefore(stdRows, R2, '2019-04-29').join(','), '乙');
  check('一键置灰③：日期格式不对 → 空结果',
    ['', '2019/04/30', 'abc'].map((d) => bulkStdBefore(stdRows, R2, d).length).join('|'), '0|0|0');

  /* ④ 出率提升次数**恰好 1 次**的，按实装时间升序取**第 A ~ B 名**（闭区间）——
     **每张表各排各的**（2026-11-22 用户由「第 N 名起」改成「第 A - B 名」；
     默认 ④ 2-6、⑤ 2-4，这里用参数显式传，别把某条的默认当成两条的） */
  const oneRows = [
    mkRow('晚实装', { release: '2019-06-01', up: [ago(30)] }),
    mkRow('早实装', { release: '2019-04-01', up: [ago(60)] }),
    mkRow('中实装', { release: '2019-05-01', up: [ago(90)] }),
    mkRow('轮过两次', { release: '2019-01-01', up: [ago(200), ago(300)] }),
    mkRow('没记录', { release: '2019-02-01', up: [] }),
    mkRow('缺实装日', { release: null, up: [ago(10)] }),
    mkRow('五星唯一', { rarity: 5, release: '2019-03-01', up: [ago(20)] }),
  ];
  /* 6★ 表里 count=1 的队列（按实装升序）= 早实装 → 中实装 → 晚实装 → 缺实装日；5★ 表 = 五星唯一 */
  check('一键置灰④：默认 2-6 → 6★ 表第 2~4 名（放过最早的 1 名），5★ 表只有 1 位故整个轮空',
    bulkCountRange(oneRows, 'up', R2, 1, 2, 6).join(','), '中实装,晚实装,缺实装日');
  check('一键置灰④：1-6 → 两张表的全部（缺实装日排最后、5★ 表在后面）',
    bulkCountRange(oneRows, 'up', R2, 1, 1, 6).join(','), '早实装,中实装,晚实装,缺实装日,五星唯一');
  check('一键置灰④：2-3 只取「中实装、晚实装」（区间**含右端**，不是「第 2 名起」）',
    bulkCountRange(oneRows, 'up', R2, 1, 2, 3).join(','), '中实装,晚实装');
  check('一键置灰④：1-2 → 每张表各自的前两位（5★ 表只有 1 位，也一起进来）',
    bulkCountRange(oneRows, 'up', R2, 1, 1, 2).join(','), '早实装,中实装,五星唯一');
  check('一键置灰④：3-6 → 从第 3 名到队尾（超出部分自动截断）',
    bulkCountRange(oneRows, 'up', R2, 1, 3, 6).join(','), '晚实装,缺实装日');
  check('一键置灰④：区间完全超出队尾（5-6）→ 空结果',
    bulkCountRange(oneRows, 'up', R2, 1, 5, 6).length, 0);
  check('一键置灰④：次数 ≥2 的那位永远不参与（任何区间都不含他）',
    [[1, 2], [2, 6], [1, 99]].map(([a, b]) => bulkCountRange(oneRows, 'up', R2, 1, a, b).includes('轮过两次')).join('|'),
    'false|false|false');
  check('一键置灰④：名次四张表分别算（5★ 表只有 1 位 → 第 2 名起就轮空）',
    bulkCountRange(oneRows, 'up', R2, 1, 2, 2).includes('五星唯一'), false);

  /* ⑤ 商店兑换次数**恰好 0 次**（一次都没进过店）—— 2026-11-21 用户更正（原先误写成「仅 1 次」） */
  const noneRows = [
    mkRow('没进过A', { release: '2019-04-01', shop: [] }),
    mkRow('没进过B', { release: '2019-05-01', shop: [] }),
    mkRow('没进过C', { release: null, shop: [] }),
    mkRow('进过1次', { release: '2019-02-01', shop: [ago(30)] }),
    mkRow('进过2次', { release: '2019-03-01', shop: [ago(30), ago(60)] }),
    mkRow('五星没进过', { rarity: 5, release: '2019-06-01', shop: [] }),
  ];
  /* ⚠️ 这一条用的是**区间 2-6**（UI 默认是 2-4，见 `FilterDrawer` 的 `bulk`），
     只是拿它验证「放到队尾就截断」的语义 —— 别把它当默认值。 */
  check('一键置灰⑤：区间 2-6 → 6★ 表第 2~3 名（缺实装日排最后；进过店都不参与）',
    bulkCountRange(noneRows, 'shop', R2, 0, 2, 6).join(','), '没进过B,没进过C');
  check('一键置灰⑤：1-6 → 每张表的全部「没进过店」干员（5★ 表在后面）',
    bulkCountRange(noneRows, 'shop', R2, 0, 1, 6).join(','), '没进过A,没进过B,没进过C,五星没进过');
  check('一键置灰⑤：1-2 取每张表各自的前两位（5★ 表只有 1 位，也一起进来）',
    bulkCountRange(noneRows, 'shop', R2, 0, 1, 2).join(','), '没进过A,没进过B,五星没进过');
  check('一键置灰⑤：进过 1 次 / 2 次的任何区间都不参与（这与「仅 1 次」的④是相反的选择）',
    [[1, 6], [2, 2], [1, 99]].map(([a, b]) => bulkCountRange(noneRows, 'shop', R2, 0, a, b)
      .filter((x) => x === '进过1次' || x === '进过2次').length).join('|'), '0|0|0');
  /* 区间参数非法：起点 < 1、终点 < 起点、空串 —— 一律空结果（不自动交换，免得「填反了」静默生效） */
  check('一键置灰④⑤：起点非法（0 / 负数）→ 空结果（不会把「第 0 名」当成全部）',
    [[0, 6], [-1, 6]].map(([a, b]) => bulkCountRange(oneRows, 'up', R2, 1, a, b).length).join('|'), '0|0');
  check('一键置灰④⑤：终点 < 起点（3-2）→ 空结果（不自动交换）',
    bulkCountRange(oneRows, 'up', R2, 1, 3, 2).length, 0);
  check('一键置灰④⑤：起点或终点空串 → 空结果（Number(空串) 是 0，别当成第 0 名）',
    [['', '6'], ['2', '']].map(([a, b]) => bulkCountRange(oneRows, 'up', R2, 1, a, b).length).join('|'), '0|0');
  check('一键置灰④⑤：次数参数非法（负数 / 空）→ 空结果',
    ['-1', ''].map((c) => bulkCountRange(oneRows, 'up', R2, c, 1, 6).length).join('|'), '0|0');
}

/* ---------------- 自定义卡池（浏览器本地自设） ----------------
   自设数据只存在**浏览器本地** → 测试环境恒为空，**渲染层覆盖不到**
   （`verify-render` 那几条卡池数断言也因此不受影响）。所以这一段全部落在
   `src/lib/customBanners.js` 的**纯函数**上。口径见 akGachaDocs/site/自定义卡池功能预研.md。 */
check('自定义卡池：类型白名单 6 个，且都能在 TYPE_LABEL 里找到',
  CUSTOM_TYPES.length === 6 && CUSTOM_TYPES.every((t) => TYPE_LABEL[t]), true);
check('自定义卡池：白名单排除了三种限定 + 前路回响 + 双五寻访',
  ['limcel', 'limspr', 'limsum', 'mainfes', 'five'].every((t) => !CUSTOM_TYPES.includes(t)), true);
check('自定义卡池：去重的「时间相近」阈值 = 7 天', NEAR_DAYS, 7);
check('自定义卡池：名字前缀 = 自定义_', NAME_PREFIX, '自定义_');

check('自定义卡池：单六空名 → 自定义_<第一个六星>池',
  buildName({ type: 'single', star6: '怒潮凛冬、别人', startDate: '2026-10-08' }), '自定义_怒潮凛冬池');
check('自定义卡池：其他类型空名 → 自定义_<类型展示名><MMdd>（MMdd 取**开始日**）',
  buildName({ type: 'double', startDate: '2026-10-08' }), '自定义_常驻标准寻访1008');
check('自定义卡池：填了名字就用填的（仍加前缀）',
  buildName({ scName: '我猜的池', type: 'double', startDate: '2026-10-08' }), '自定义_我猜的池');
check('自定义卡池：前缀**先剥再加**（叠两层也只留一个）',
  buildName({ scName: '自定义_自定义_x', type: 'double', startDate: '2026-10-08' }), '自定义_x');
check('自定义卡池：stripPrefix 循环剥', stripPrefix('自定义_自定义_x'), 'x');
check('自定义卡池：splitList 容忍顿号 / 逗号 / 分号 / 空白（四种都算分隔符）',
  splitList('A、B, C；D E').length, 5);
/* ⚠️ 弹窗改多选后**新数据存数组**，但 2026-10-06 之前的自设是顿号文本 —— 两种都得吃 */
check('自定义卡池：splitList 数组 / 顿号文本两种形态都吃',
  splitList(['甲', '乙']).length === 2 && splitList('甲、乙').length === 2, true);
/* ⚠️ 2026-10-12 起干员列表存对象数组；`toOpList` 必须**三种形态都吃**
   （对象 / 名字数组 / 顿号文本），否则老数据全废。charId 查不到时按名字补，仍查不到就是 null。 */
const fakeId = (n) => ({ 甲: 'char_a', 乙: 'char_b', 玛恩纳: 'char_m', 涤火杰西卡: 'char_j', 海霓: 'char_n' }[n] ?? null);
check('自定义卡池：toOpList 吃对象数组（charId 原样保留）',
  JSON.stringify(toOpList([{ scCharName: '甲', charId: 'char_a' }], fakeId)),
  JSON.stringify([{ scCharName: '甲', charId: 'char_a' }]));
check('自定义卡池：toOpList 吃名字数组 / 顿号文本，并按名字补 charId',
  JSON.stringify(toOpList(['甲', '乙'], fakeId)) + toOpList('甲、乙', fakeId).length,
  JSON.stringify([{ scCharName: '甲', charId: 'char_a' }, { scCharName: '乙', charId: 'char_b' }]) + 2);
check('自定义卡池：toOpList 给查不到的人写 charId = null（不丢条目）',
  JSON.stringify(toOpList(['查无此人'])), JSON.stringify([{ scCharName: '查无此人', charId: null }]));
check('自定义卡池：时长固定 14 天，结束日 = 开始日 + 14（表单路径）',
  DURATION_DAYS === 14 && endDateOf('2026-10-08') === '2026-10-22', true);

/* ---------------- v3：条目形状与卡池数据同构（2026-10-19） ----------------
   用户要求「字段和数据库里每个卡池的 json 差不多一致」：
   顶层 = scName / type / startDate / endDate / upOperators /（单六另有 rerunKind、canRerun），
   只多 server / uid；干员项 = scCharName / charId / rarity / isLimited / isShop。 */
check('自定义卡池：存储版本 = 3', STORE_VERSION, 3);
check('自定义卡池：开启类型白名单 = 首发 / 返场 / 复刻', JSON.stringify(RERUN_KINDS),
  JSON.stringify(['首发', '返场', '复刻']));
check('canRerun：单六 + 首发 → true；单六 + 复刻 / 返场 → false；非单六 → false',
  JSON.stringify([
    computeCanRerun('single', '首发'), computeCanRerun('single', '复刻'),
    computeCanRerun('single', '返场'), computeCanRerun('double', '首发'),
  ]), JSON.stringify([true, false, false, false]));

const cbForm = {
  scName: '', type: 'double', startDate: '2026-10-08', rerunKind: '首发', server: 'sc',
  star6: ['玛恩纳', '涤火杰西卡'], star5: ['海霓'], shop: ['玛恩纳', '海霓'],
};
const cbEntry = formToEntry(cbForm, fakeId);
check('自定义卡池：条目键序与 DB 一致（scName/type/startDate/endDate/upOperators，尾部 server）',
  JSON.stringify(Object.keys(cbEntry)),
  JSON.stringify(['scName', 'type', 'startDate', 'endDate', 'upOperators', 'server']));
check('自定义卡池：非单六**不写** rerunKind / canRerun（与 DB 的 schema 一致）',
  !('rerunKind' in cbEntry) && !('canRerun' in cbEntry), true);
check('自定义卡池：upOperators 与卡池逐键同构',
  JSON.stringify(Object.keys(cbEntry.upOperators[0])),
  JSON.stringify(['scCharName', 'charId', 'rarity', 'isLimited', 'isShop']));
check('自定义卡池：进店打对「跨星级」的 isShop（1 六星 + 1 五星）',
  cbEntry.upOperators.filter((o) => o.isShop).map((o) => `${o.scCharName}/${o.rarity}`).join(','),
  '玛恩纳/6,海霓/5');

const cbSingleForm = {
  scName: '', type: 'single', startDate: '2026-10-08', rerunKind: '首发', server: 'sc',
  star6: ['怒潮凛冬'], star5: [], shop: [],
};
const cbSingleEntry = formToEntry(cbSingleForm, fakeId);
check('自定义卡池：单六条目带 rerunKind，且 canRerun 自动为 true',
  JSON.stringify([cbSingleEntry.rerunKind, cbSingleEntry.canRerun]), JSON.stringify(['首发', true]));
check('自定义卡池：单六改选「复刻」→ canRerun 自动变 false',
  formToEntry({ ...cbSingleForm, rerunKind: '复刻' }, fakeId).canRerun, false);

const cbBanner = entryToBanner({ ...cbEntry, uid: 7 });
check('自定义卡池：id = YYYYMMDD_<type>_custom_<uid>', cbBanner.id, '20261008_double_custom_0007');
check('自定义卡池：打 custom:true 来源标记', cbBanner.custom, true);
check('自定义卡池：产出的 banner 只有 scName（`name` 已随卡池 schema 一起删掉）、且是带前缀的最终名',
  cbBanner.scName.startsWith(NAME_PREFIX) && !('name' in cbBanner), true);
check('自定义卡池：banner 的 endDate 用的是条目里那个（不是每次重算）',
  cbBanner.endDate, '2026-10-22');
check('自定义卡池：单六条目的 rerunKind / canRerun 也透传到 banner',
  (() => { const b = entryToBanner({ ...cbSingleEntry, uid: 1 }); return `${b.rerunKind}/${b.canRerun}`; })(),
  '首发/true');

/* ---------------- 序号与自动开始日（2026-11-03 用户定） ----------------
   五类带序号的卡池：名字 = `自定义_<类型><序号>`（不可改），序号 = 库里最新一期 + 1；
   其中常驻标准 / 常驻中坚 / 中坚甄选 的开始日默认接上一期结束日（中坚两类共用一条链），
   联合行动 / 定向甄选 仍手填。口径见 lib/customBanners.js 的 SERIAL_TYPES / AUTO_START_TYPES。 */
{
  check('序号：带序号的正好是这五类（单六寻访仍自己起名）',
    SERIAL_TYPES.join(','), 'double,joint,stdfes,classic,clafes');
  check('序号：hasSerial 与列表一致', ['double', 'joint', 'stdfes', 'classic', 'clafes', 'single']
    .map((t) => hasSerial(t)).join(','), 'true,true,true,true,true,false');
  check('自动开始日：只有常驻标准 + 中坚两类自动（联合行动 / 定向甄选 不自动）',
    ['double', 'classic', 'clafes', 'joint', 'stdfes', 'single'].map((t) => hasAutoStart(t)).join(','),
    'true,true,true,false,false,false');

  /* serialOf：id 里的 4 位补零序号最权威；自设没 id，只能看名字尾部 */
  check('序号：已公布卡池取 id 尾部的 4 位序号（20261022_double_0196 → 196）',
    serialOf({ id: '20261022_double_0196', scName: '常驻标准寻访196' }), 196);
  check('序号：自设从名字尾部取（自定义_常驻标准寻访197 → 197）',
    serialOf({ scName: '自定义_常驻标准寻访197' }), 197);
  check('序号：联合行动23 → 23', serialOf({ id: '20260818_joint_0023', scName: '联合行动23' }), 23);
  /* ⚠️ 旧版自动名是「类型 + MMdd」（4 位数字）—— 当成序号会把下一期算成 108，必须判掉 */
  check('序号：旧版自动名里的 MMdd（4 位数字）不算序号',
    serialOf({ scName: '自定义_常驻标准寻访0107' }), null);
  check('序号：名字里没数字 / 空 → null',
    `${serialOf({ scName: '自定义_我猜的池' })}|${serialOf({})}|${serialOf(null)}`, 'null|null|null');

  /* nextSerial：最新一期 + 1；把自设也算进来（连续加两个同类型要接着走） */
  const threeDouble = [
    { id: '20261008_double_0195', type: 'double', endDate: '2026-10-22' },
    { id: '20261022_double_0196', type: 'double', endDate: '2026-11-05' },
  ];
  check('序号：常驻标准寻访 196 → 下一期 197', nextSerial('double', threeDouble), 197);
  check('序号：已自定义过 197 → 下一期 198（接着往后加）',
    nextSerial('double', [...threeDouble, { scName: '自定义_常驻标准寻访197', type: 'double', endDate: '2026-11-19' }]),
    198);
  check('序号：别的类型不干扰（只有一条联合行动的库里，double 仍从 1 起）',
    nextSerial('double', [{ id: '20260818_joint_0023', type: 'joint', endDate: '2026-09-01' }]), 1);
  check('序号：展示名 = 类型展示名 + 序号（不带前缀，前缀由 buildName 补）',
    `${serialName('double', 197)}|${serialName('clafes', 15)}`, '常驻标准寻访197|中坚甄选15');

  /* autoStartDate：同一条链上最晚的结束日 */
  const chainFix = [
    { type: 'double', endDate: '2026-11-05' },
    { type: 'classic', endDate: '2026-11-12' },
    { type: 'clafes', endDate: '2026-09-03' },
    { type: 'joint', endDate: '2026-09-01' },
    { type: 'stdfes', endDate: '2026-10-13' },
  ];
  check('自动开始日：常驻标准 = 自己那条链的上一期结束日',
    autoStartDate('double', chainFix), '2026-11-05');
  check('自动开始日：常驻中坚 / 中坚甄选 共用一条链（都取中坚两类里最晚的结束日）',
    `${autoStartDate('classic', chainFix)}|${autoStartDate('clafes', chainFix)}`, '2026-11-12|2026-11-12');
  check('自动开始日：连续自定义 → 接自设的结束日',
    autoStartDate('double', [...chainFix, { type: 'double', startDate: '2026-11-05', endDate: '2026-11-19' }]),
    '2026-11-19');
  check('自动开始日：库里一条都没有 → null（调用方退回今天）',
    autoStartDate('double', []), null);

  /* 真实数据：与 id 里的序号、与最晚结束日对撞一遍（不写死会随数据变的数字） */
  const maxIdSerial = (type) => Math.max(0, ...banners.filter((b) => b.type === type)
    .map((b) => Number((/_(\d{4})$/.exec(b.id) || [])[1]))
    .filter((n) => Number.isFinite(n)));
  const maxEndOf = (types) => banners.filter((b) => types.includes(b.type))
    .reduce((m, b) => (!m || b.endDate > m ? b.endDate : m), null);
  check('序号（真实数据）：每种类型的下一期都等于 id 里最大序号 + 1',
    SERIAL_TYPES.map((t) => nextSerial(t, banners) === maxIdSerial(t) + 1).join(','),
    'true,true,true,true,true');
  check('自动开始日（真实数据）：常驻标准 = 该类型最晚结束日',
    autoStartDate('double', banners), maxEndOf(['double']));
  check('自动开始日（真实数据）：中坚两类都 = 中坚大类最晚结束日',
    `${autoStartDate('classic', banners)}|${autoStartDate('clafes', banners)}`,
    `${maxEndOf(['classic', 'clafes'])}|${maxEndOf(['classic', 'clafes'])}`);
  check('自动开始日（真实数据）：联合行动 / 定向甄选 不参与自动（配了也不会用，见 hasAutoStart）',
    `${hasAutoStart('joint')}/${hasAutoStart('stdfes')}`, 'false/false');
}

/* ---- 归一化 `toEntry()`：幂等 + 吃老形态 + 手工 endDate ---- */
check('自定义卡池：toEntry 幂等（v3 进 v3 出，一字不差）',
  JSON.stringify(toEntry(cbEntry)), JSON.stringify(cbEntry));
check('自定义卡池：toEntry 吃 v2 形态（star6/star5/shop → upOperators）',
  (() => {
    const e = toEntry({ scName: '旧池', type: 'double', startDate: '2026-10-08', star6: ['玛恩纳'], star5: ['海霓'], shop: ['玛恩纳', '海霓'], server: 'sc' }, fakeId);
    return `${e.scName}|${e.upOperators.length}|${e.upOperators.filter((o) => o.isShop).length}|${e.endDate}`;
  })(), '自定义_旧池|2|2|2026-10-22');
check('自定义卡池：手工改 JSON 时 endDate **以你写的为准**（不强制 14 天）',
  toEntry({ ...cbEntry, endDate: '2026-11-30' }).endDate, '2026-11-30');
check('自定义卡池：endDate 缺失 / 格式不对 → 回落到 开始日 + 14',
  toEntry({ ...cbEntry, endDate: 'oops' }).endDate, '2026-10-22');

/* ---- v1 / v2 → v3 迁移 ---- */
const v1 = { uid: 3, server: 'sc', name: '旧池', type: 'double', startDate: '2026-10-08', star6: ['甲', '乙'], star5: [], shop: ['甲'] };
check('自定义卡池：migrateV1Entry → v3（name→scName 并补前缀、三个列表 → upOperators）',
  (() => {
    const e = migrateV1Entry(v1, fakeId);
    return JSON.stringify([e.scName, e.type, e.startDate, e.endDate, e.upOperators.length,
      e.upOperators.filter((o) => o.isShop).length, e.server, e.uid]);
  })(),
  JSON.stringify(['自定义_旧池', 'double', '2026-10-08', '2026-10-22', 2, 1, 'sc', 3]));
check('自定义卡池：migrateV2Entry 的**单六**默认填「首发」并据此算 canRerun',
  (() => {
    const e = migrateV2Entry({ uid: 4, server: 'sc', scName: '旧单六', type: 'single', startDate: '2026-10-08', star6: [{ scCharName: '甲', charId: 'char_a' }], star5: [], shop: [] }, fakeId);
    return `${e.scName}|${e.rerunKind}|${e.canRerun}`;
  })(), '自定义_旧单六|首发|true');

/* ---- 日期框的粘贴增强（2026-10-30 用户要求）----
   原生 `<input type="date">` 按本地化分段理解剪贴板，粘「2026-10-29」经常整段被忽略。
   `extractDate()` 负责从任意文本里抠日期，认这几种写法 + 前后有别的字。 */
{
  const one = (t) => extractDate(t);
  check('粘贴日期：ISO 写法原样认（2026-10-29）', one('2026-10-29'), '2026-10-29');
  check('粘贴日期：斜杠 / 点 / 中文年月日都认',
    [one('2026/10/29'), one('2026.10.29'), one('2026年10月29日')].join(','),
    '2026-10-29,2026-10-29,2026-10-29');
  check('粘贴日期：八位纯数字也认（20261029）', one('20261029'), '2026-10-29');
  check('粘贴日期：前后有别的字也行（"卡池开始日：2026-10-29 16:00"）',
    one('卡池开始日：2026-10-29 16:00'), '2026-10-29');
  check('粘贴日期：单个数字补零（2026-1-5 → 2026-01-05）', one('2026-1-5'), '2026-01-05');
  /* 一段文本多个日期：默认取第一个；「结束日期」那种框取最后一个 */
  const copied = '卡池名称：某池\n类型：常驻标准寻访\n开始日期：2026-10-29\n结束日期：2026-11-12';
  check('粘贴日期：整段卡池信息 → 默认取第一个（开始日期）', one(copied), '2026-10-29');
  check('粘贴日期：pick=last 取最后一个（结束日期框用）',
    extractDate(copied, 'last'), '2026-11-12');
  check('粘贴日期：findDates 按出现顺序返回全部', findDates(copied).join(','), '2026-10-29,2026-11-12');
  /* 不合法的必须吐 null，否则会往 input 里写空值／错值 */
  check('粘贴日期：不存在的日期判掉（2026-02-30 / 2026-13-01）',
    `${one('2026-02-30')}|${one('2026-13-01')}`, 'null|null');
  check('粘贴日期：没日期的文本 → null（交回浏览器默认行为）',
    `${one('没有日期')}|${one('')}|${one(null)}`, 'null|null|null');
  check('粘贴日期：装监听在没有 document 的环境下安全返回',
    typeof installDatePaste({ }) === 'function', true);
}

/* ---- JSON 子窗那行「各服有哪些类型的自设、各几个」（2026-10-30）----
   口径 = 传进去的那份 `customEntries`（与 `exportCustom()` 同源），按服分组、按类型计数。 */
{
  const entries = [
    { server: 'sc', type: 'double' }, { server: 'sc', type: 'single' }, { server: 'sc', type: 'double' },
    { server: 'tc', type: 'clafes' },
  ];
  const sum = summarizeCustom(entries);
  check('自设摘要：三个服都列出（没自设的写「无」）', sum.map((s) => `${s.srv}:${s.count}`).join(','), 'sc:3,en:0,tc:1');
  check('自设摘要：按类型计数并保留首次出现顺序',
    sum[0].byType.map((t) => `${t.type}x${t.count}`).join(','), 'doublex2,singlex1');
  check('自设摘要：类型名走 TYPE_LABEL（不是裸 type）',
    sum[0].byType[1].label, TYPE_LABEL.single);
  check('自设摘要：空列表 / 非数组都不炸', summarizeCustom(null).every((s) => s.count === 0), true);
}

/* ---- 校验：硬校验（拒存）---- */
check('自定义卡池：正常的 double 通过', validate(formToEntry(cbForm, fakeId)).ok, true);
check('自定义卡池：限定类型被拒（不在白名单）',
  validate(formToEntry({ ...cbForm, type: 'limcel' }, fakeId)).ok, false);
check('自定义卡池：结束时间早于 / 等于开始时间被拒（手工改 JSON 才可能发生）',
  JSON.stringify([
    validate({ ...cbEntry, endDate: '2026-10-01' }).ok,
    validate({ ...cbEntry, endDate: '2026-10-08' }).ok,
  ]), JSON.stringify([false, false]));
check('自定义卡池：结束时间格式不对被拒',
  validate({ ...cbEntry, endDate: '2026/10/22' }).ok, false);
check('自定义卡池：double 进店只有 1 个被拒（硬校验：必须 1+1）',
  validate(formToEntry({ ...cbForm, shop: ['玛恩纳'] }, fakeId)).ok, false);
check('自定义卡池：double 进店填了 2 个六星被拒（同上）',
  validate(formToEntry({ ...cbForm, shop: ['玛恩纳', '涤火杰西卡'] }, fakeId)).ok, false);
/* ⚠️ 2026-10-24 起**走表单造不出这种条目**了：弹窗对没有进店的类型不渲染那个框，
   `formToEntry()` 还会把残留的 `form.shop` 静默丢掉 → 这里改成**直接手搓条目**，
   模拟「导入 / 手改 JSON」写进来的脏数据，硬校验必须照样拦住。 */
check('自定义卡池：joint 却带进店的条目被拒（模拟手改 JSON，该类进店恒为 0）',
  validate({
    scName: '自定义_x', type: 'joint', startDate: '2026-10-08', endDate: '2026-10-22',
    upOperators: [
      { scCharName: '玛恩纳', charId: 'char_a', rarity: 6, isLimited: false, isShop: true },
    ],
  }).ok, false);
check('自定义卡池：single 五星留空 → 通过（复刻单六允许）', validate(cbSingleEntry).ok, true);
check('自定义卡池：single **缺 rerunKind** 被拒（开启类型必填）',
  validate({ ...cbSingleEntry, rerunKind: null }).ok, false);
check('自定义卡池：six 数量不符只**提醒**、不拦（ok 且 warnings 非空）',
  (() => {
    const r = validate(formToEntry({ ...cbForm, star6: ['玛恩纳'] }, fakeId));
    return r.ok && r.warnings.length > 0;
  })(), true);

/* ---- 进店只属于「两种常驻寻访」（2026-10-24）----
   弹窗里这一整块只在 hasShop() 为真时才渲染；判据与硬校验同源（SHOP_COUNT > 0），
   UI 别另写一份类型列表，否则以后加类型会漏。 */
check('自定义卡池：hasShop 只对两种常驻寻访为真（double / classic）',
  ['double', 'classic'].every((t) => hasShop(t))
  && ['joint', 'stdfes', 'single', 'clafes'].every((t) => !hasShop(t)), true);
/* ⚠️ 先选了进店、再把类型切成「没有进店」的那类 → 表单里残留的名字**不能**进条目，
   否则会撞上「该类恒为 0」的硬校验，而框已经藏起来、界面上无从取消（保存按钮会一直灰）。 */
check('自定义卡池：formToEntry 对没有进店的类型**静默丢掉** form.shop 残留',
  formToEntry({
    type: 'single', startDate: '2026-10-08', rerunKind: '首发',
    scName: 'x', star6: ['甲'], star5: [], shop: ['甲'],
  }).upOperators.every((o) => o.isShop === false), true);
check('自定义卡池：有进店的类型照旧打 isShop',
  formToEntry({
    type: 'double', startDate: '2026-10-08',
    scName: 'x', star6: ['甲'], star5: ['丙'], shop: ['甲'],
  }).upOperators.filter((o) => o.isShop).map((o) => o.scCharName).join(','), '甲');


/* ---- 批量粘贴：名字串 → 按星级分流（2026-10-24）----
   弹窗里那一行「批量粘贴」用它。分隔符与空白处理在 splitList，这里验归类 + 去重 + 未识别。
   ⚠️ 真实干员表里**没有** `scName` 含空白或 `/ |`（232 位实测）→ 按空白切不会切断名字，
      但 `·`（凯尔希·思衡托 / 德·托莱多）绝不能进分隔符集合。 */
const RARITY = {
  老鲤: 6, 艾丽妮: 6, 凯尔希: 6, 水月: 6, 林: 6, 赤刃明霄陈: 6, 可露希尔: 6, 焰影苇草: 6,
  '德·托莱多': 5, 海霓: 5,
};
const rarityOf = (n) => RARITY[n] ?? null;
const dist = (t) => distributeOps(t, rarityOf);

check('批量粘贴：斜杠分隔的一串六星 → 全进 six', (() => {
  const r = dist('老鲤/艾丽妮/凯尔希/水月');
  return `${r.six.join(',')}|${r.five.length}|${r.unknown.length}`;
})(), '老鲤,艾丽妮,凯尔希,水月|0|0');
/* ⚠️ 用户的真实写法带空格：`林 / 赤刃明霄陈 / 可露希尔 / 焰影苇草` —— 按空白 / 斜杠切开后要 trim */
check('批量粘贴：斜杠两侧带空格也认（`林 / 赤刃明霄陈 / 可露希尔 / 焰影苇草`）',
  dist('林 / 赤刃明霄陈 / 可露希尔 / 焰影苇草').six.join(','), '林,赤刃明霄陈,可露希尔,焰影苇草');
check('批量粘贴：六星五星混着粘 → 按干员表星级各归各的',
  (() => { const r = dist('凯尔希/德·托莱多/海霓'); return `${r.six.join(',')}|${r.five.join(',')}`; })(),
  '凯尔希|德·托莱多,海霓');
check('批量粘贴：顿号 / 逗号 / 分号 / 空白 都算分隔符',
  dist('凯尔希，海霓；林 水月').six.length + dist('凯尔希，海霓；林 水月').five.length, 4);
check('批量粘贴：认不出的名字跳过并列进 unknown（不整条否决）',
  (() => { const r = dist('凯尔希/兜帽人/德·托莱多'); return `${r.six.join(',')}|${r.five.join(',')}|${r.unknown.join(',')}`; })(),
  '凯尔希|德·托莱多|兜帽人');
check('批量粘贴：同一串里重复的名字只算一次（保持粘贴顺序）',
  dist('海霓、凯尔希/凯尔希 海霓').six.join(',') + '|' + dist('海霓、凯尔希/凯尔希 海霓').five.join(','),
  '凯尔希|海霓');
check('批量粘贴：非五六星（表里没有的星级）也按「放不进去」进 unknown',
  distributeOps('某人', () => 4).unknown.length, 1);
check('批量粘贴：空串 / null 全空、不抛',
  (() => { const a = dist(''); const b = dist(null); const c = dist('   '); return [a, b, c].every((r) => !r.six.length && !r.five.length && !r.unknown.length); })(), true);
check('批量粘贴：splitList 已把 `/` 纳成分隔符（老数据兼容不受影响）',
  splitList('A/B').length === 2 && splitList('林 / 陈').length === 2 && splitList('甲、乙').length === 2, true);
/* ⚠️ 追加而不是替换（用户 2026-10-24：「五星和六星需要分开粘贴」）—— 先粘六星、再粘五星，
   两次都得留住；同名只算一次。顺序 = 原有的在前、新来的接在后面。 */
check('批量粘贴：mergeOps 追加到已有选择之后（原有顺序不动、新名字接在后面）',
  mergeOps(['甲', '乙'], ['丙', '丁']).join(','), '甲,乙,丙,丁');
check('批量粘贴：mergeOps 按名字去重（重复的不再加一遍）',
  mergeOps(['甲', '乙'], ['乙', '丙', '甲']).join(','), '甲,乙,丙');
check('批量粘贴：mergeOps 不修改入参（纯函数 —— 组件里是整份替换 form.star6）', (() => {
  const a = ['甲'];
  const b = ['乙'];
  mergeOps(a, b);
  return a.length === 1 && b.length === 1;
})(), true);
check('批量粘贴：两栏各自追加 → 先六星后五星，互不影响', (() => {
  let six = [];
  let five = [];
  const r1 = dist('凯尔希/老鲤');
  six = mergeOps(six, r1.six); five = mergeOps(five, r1.five);
  const r2 = dist('德·托莱多/海霓');
  six = mergeOps(six, r2.six); five = mergeOps(five, r2.five);
  return `${six.join(',')}|${five.join(',')}`;
})(), '凯尔希,老鲤|德·托莱多,海霓');

/* ---- 去重（判据 = 同类型 + 开始日相差 ≤ 7 天；不看名字、不比干员）---- */
const cbSingle = [{ ...cbSingleEntry, uid: 1 }];
/* ⚠️ 「已公布卡池」这一侧的 `upOperators` 也是**新 schema**（scCharName + charId） */
const existAt = (start, six = '怒潮凛冬') => [{
  id: 'w', scName: '已公布的池', type: 'single', startDate: start, endDate: '2026-12-01',
  upOperators: [{ scCharName: six, charId: 'char_x', rarity: 6, isLimited: false, isShop: false }],
}];
check('自定义卡池：同类型 + 开始日差 7 天 → 判为同一场（丢自定义）',
  dedupe(cbSingle, existAt('2026-10-15')).dropped.length, 1);
check('自定义卡池：差 8 天 → 不算同一场', dedupe(cbSingle, existAt('2026-10-16')).kept.length, 1);
check('自定义卡池：single 六星不同 → 不算同一场（single 额外要求六星集合一致）',
  dedupe(cbSingle, existAt('2026-10-09', '别的干员')).kept.length, 1);
check('自定义卡池：类型不同 → 不算同一场',
  dedupe(cbSingle, [{ ...existAt('2026-10-08')[0], type: 'double' }]).kept.length, 1);
check('自定义卡池：非 single 类型六星不同也照样判同一场（只有 single 看干员）',
  Boolean(coveredBy({ type: 'double', startDate: '2026-10-08', upOperators: [] },
    [{ ...existAt('2026-10-09', '别的干员')[0], type: 'double' }])), true);
/* 2026-12-17：网站自定义卡池（banners_custom_<srv>.json）与本地自设共用 `coveredBy` ——
   脚本侧的 prune、站点侧的两级去重必须同一口径，否则会出现「脚本删了、站点还显示」的漂移。 */
check('网站自定义卡池：coveredBy 与 dedupe 同一口径（同类型 + 7 天 + single 六星一致）',
  Boolean(coveredBy({
    type: 'single', startDate: '2026-10-08',
    upOperators: [{ scCharName: '怒潮凛冬', rarity: 6 }],
  }, existAt('2026-10-15'))), true);
check('网站自定义卡池：single 六星集合为空 → 不判覆盖（空集合不能「等于任何空集合」）',
  coveredBy({ type: 'single', startDate: '2026-10-15', upOperators: [] }, existAt('2026-10-15')), null);
check('网站自定义卡池：类型不同 → 不判覆盖',
  coveredBy({ type: 'double', startDate: '2026-10-08' }, existAt('2026-10-08')), null);

/* ---- 导出 / 导入 / 容错 ---- */
check('自定义卡池：导出的是 v3（version = 3）', JSON.parse(serialize(cbSingle)).version, 3);
check('自定义卡池：导出 → 导入 往返一致',
  JSON.stringify(parseImport(serialize(cbSingle)).entries), JSON.stringify(cbSingle));
check('自定义卡池：导入 v1 老文件 → 自动迁移（migrated = true）',
  (() => {
    const r = parseImport(JSON.stringify({ version: 1, banners: [v1] }), { charIdOf: fakeId });
    return r.ok && r.migrated && r.entries[0].scName === '自定义_旧池'
      && r.entries[0].upOperators[0].charId === 'char_a';
  })(), true);
check('自定义卡池：导入 v2 老文件 → 自动迁移（migrated = true）',
  (() => {
    const r = parseImport(JSON.stringify({ version: 2, banners: [{ ...v1, scName: '旧池2' }] }), { charIdOf: fakeId });
    return r.ok && r.migrated && r.entries[0].upOperators.length === 2;
  })(), true);
check('自定义卡池：导入 v3 文件 → 不算迁移（migrated = false）',
  parseImport(serialize(cbSingle)).migrated, false);
check('自定义卡池：导入坏 JSON → 报错（不抛异常）', parseImport('{oops').ok, false);
check('自定义卡池：导入版本不符 → 报错', parseImport('{"version":9,"banners":[]}').ok, false);
/* ⚠️ SSR（verify-render 走的那条路）里没有 localStorage，必须静默返回空而不是炸 */
check('自定义卡池：无本地存储时 loadEntries() 返回空数组、不抛',
  Array.isArray(loadEntries()) && loadEntries().length === 0, true);

/* ---- 复制为表格（2026-12-17）----
   粘进金山文档 → 由资源仓库每天 22:53 的 fetch-daily.yml 读表生成
   `data/banners_custom_<srv>.json`（网站自定义卡池）。列要覆盖入库字段；
   日期与补零序号必须带 `'`，否则表格软件会把它们解析成日期 / 数值。 */
{
  const tableEnt = {
    server: 'sc', scName: '自定义_常驻标准寻访197', type: 'double',
    startDate: '2026-12-17', endDate: '2026-12-31',
    upOperators: [
      { scCharName: '甲', charId: 'char_a', rarity: 6, isLimited: false, isShop: false },
      { scCharName: '乙', charId: 'char_b', rarity: 6, isLimited: false, isShop: true },
      { scCharName: '丙', charId: 'char_c', rarity: 5, isLimited: false, isShop: true },
    ],
  };
  const tableSingle = {
    server: 'en', scName: '自定义_戊池', type: 'single',
    startDate: '2027-01-01', endDate: '2027-01-15', rerunKind: '返场',
    upOperators: [
      { scCharName: '丁', charId: 'char_d', rarity: 6, isLimited: false, isShop: false },
    ],
  };
  const rows = customTableRows([tableEnt, tableSingle]);
  check('复制为表格：表头覆盖入库字段（服务器 / 类型 / 名称 / 序号 / 时间 / 开启类型 / 三条干员）',
    rows[0].join('|'), CUSTOM_TABLE_HEAD.join('|'));
  check('复制为表格：一行一个卡池，三服标签与类型名都走现有口径',
    rows[1].slice(0, 5).join('|'), '国服|sc|double|常驻标准寻访|自定义_常驻标准寻访197');
  check('复制为表格：序号补零 + 日期都加 `\'`（表格软件不当数值 / 日期）',
    rows[1].slice(5, 9).join('|'), `'0197|'2026-12-17|'2026-12-31|`);
  check('复制为表格：三条干员名单用「、」连，进店只列打了 isShop 的人',
    rows[1].slice(9).join('|'), '甲、乙|丙|乙、丙');
  check('复制为表格：单六没有序号（留空）、开启类型原样带出',
    [rows[2][0], rows[2][2], rows[2][5], rows[2][8]].join('|'), '国际服|single||返场');
  check('复制为表格：非数组也不炸（只回表头）',
    customTableRows(null).length, 1);
}

/* ---- 复制为表格（含网站）----
   网站自定义卡池按服存在 `siteCustomByServer`、banner 本身不带 `server`；
   `siteCustomEntries()` 摊平并补 `server`，再交给同一个 `customTableRows()` 出表。 */
{
  const siteWeb = {
    sc: [{
      id: '20270101_double_custom_w0198', scName: '自定义_常驻标准寻访198', type: 'double',
      startDate: '2027-01-01', endDate: '2027-01-15', custom: true,
      upOperators: [
        { scCharName: '己', charId: 'char_f', rarity: 6, isLimited: false, isShop: false },
        { scCharName: '庚', charId: 'char_g', rarity: 5, isLimited: false, isShop: true },
      ],
    }],
    tc: [{
      id: '20270101_single_custom_wr0001', scName: '自定义_辛池', type: 'single',
      startDate: '2027-01-01', endDate: '2027-01-15', rerunKind: '首发', custom: true,
      upOperators: [
        { scCharName: '辛', charId: 'char_x', rarity: 6, isLimited: false, isShop: false },
      ],
    }],
  };
  const webEntries = siteCustomEntries(siteWeb);
  check('复制为表格（含网站）：三服摊平并补上 server（按 sc → tc 顺序）',
    webEntries.map((e) => `${e.server}:${e.scName}`).join('|'),
    'sc:自定义_常驻标准寻访198|tc:自定义_辛池');
  check('复制为表格（含网站）：空服 / 非数组 / 坏输入都不炸',
    [siteCustomEntries({ sc: [null, 'oops'], en: 'oops' }).length, siteCustomEntries(null).length].join('|'),
    '0|0');
  const localEnt = {
    server: 'sc', scName: '自定义_常驻标准寻访197', type: 'double',
    startDate: '2026-12-17', endDate: '2026-12-31',
    upOperators: [
      { scCharName: '甲', charId: 'char_a', rarity: 6, isLimited: false, isShop: false },
      { scCharName: '乙', charId: 'char_b', rarity: 6, isLimited: false, isShop: true },
      { scCharName: '丙', charId: 'char_c', rarity: 5, isLimited: false, isShop: true },
    ],
  };
  const withSite = customTableRows([localEnt, ...webEntries]);
  check('复制为表格（含网站）：本地在前、网站追加在后，共 1 表头 + 3 行',
    withSite.length, 4);
  check('复制为表格（含网站）：网站 double 行同表头、同列口径（序号 / 日期 / 进店照旧）',
    withSite[2].join('|'),
    "国服|sc|double|常驻标准寻访|自定义_常驻标准寻访198|'0198|'2027-01-01|'2027-01-15||己|庚|庚");
  check('复制为表格（含网站）：网站 single 行（繁中服标签 / 空序号 / 开启类型带出）',
    withSite[3].join('|'),
    "繁中服|tc|single|单六寻访|自定义_辛池||'2027-01-01|'2027-01-15|首发|辛||");
}

/* ---------------- 弹窗里干员名的「标 / 中」标记 ----------------
   用户 2026-10-06 定：名字前面标一个字，表示该干员**此刻**属标准还是中坚寻访。
   ⚠️ 判据时点是**现实今天**（不跟右栏可改的参考日期走），且**只作提醒、不做限制**。 */
check('标/中：没有进场日期（classicDate = null）→ 标', midTag(null, '2026-10-06'), '标');
check('标/中：进场日在过去 → 中', midTag('2023-03-30', '2026-10-06'), '中');
check('标/中：进场日在未来（该服还没轮到）→ 标', midTag('2027-01-01', '2026-10-06'), '标');
check('标/中：进场日就是当天 → 中（闭区间，与右栏「已属中坚」同口径）',
  midTag('2026-10-06', '2026-10-06'), '中');

/* `metadata.cla` = 中坚文件元信息的**镜像**（站点左栏「中坚数据更新」读它，由
   `fetch-gamedata.mjs` 写）—— 顺手对账，防止镜像与实际文件漂移。
   ⚠️ 缺这个键就跳过（旧快照 / 镜像还没产出时不报错）。 */
for (const srv of ['sc', 'en', 'tc']) {
  const cla = meta.cla?.[srv];
  if (cla) check(`metadata.cla.${srv}.count = banners_cla_${srv}.json 条数`, cla.count, claCountOf(srv));
  const oth = meta.oth?.[srv];
  if (oth) check(`metadata.oth.${srv}.count = banners_oth_${srv}.json 条数`, oth.count, othCountOf(srv));
  const cust = meta.custom?.[srv];
  if (cust) {
    check(`metadata.custom.${srv}.count = banners_custom_${srv}.json 条数`, cust.count, customCountOf(srv));
  }
}

/* 网站自定义卡池的**文件外壳**（2026-12-18 起资源仓库总是产出这三份，没有卡池的服也写空壳）——
   钉住结构，防止退回「表里没数据就不写文件」那套（当时 `banners_custom_*.json` 整个不存在，
   站点与外部脚本只能靠「文件在不在」猜这一层有没有跑）。 */
for (const srv of ['sc', 'en', 'tc']) {
  let f = null;
  try {
    f = read(`banners_custom_${srv}.json`);
  } catch {
    /* 缺失 → 下面的 check 会失败 */
  }
  check(`banners_custom_${srv}.json 存在，外层是 {generatedAt, source, banners}（空壳也合格）`,
    Boolean(f)
      && /^\d{4}-\d{2}-\d{2}$/.test(String(f.generatedAt || ''))
      && typeof f.source === 'string' && f.source.length > 0
      && Boolean(f.banners) && typeof f.banners === 'object' && !Array.isArray(f.banners),
    true);
}

/* ---------------- 卡池的三个名字字段（name / scName / enName） ----------------
   三服卡池的 `name` 都是**国服中文名**（`scName` 是同值的显式一列，便于跨服对齐）；
   国际服专有的英文名放在 `enName`，只有「限定寻访 / 单六寻访 / 双五寻访」三类有
   —— 它们三服的叫法不同（国服「遗愿焰火」/ 国际服 "Cremation Last Wish"）。
   带序号的池子（常驻标准寻访N / 联合行动N…）三服同名，`enName` 为 null。
   ⚠️ 这里的匹配键是**照着资源仓库 scripts/lib/banner-names.mjs 独立算了一遍**，
      当作交叉验证（lim / single 只看六星、five 看全集合）。 */
const nameGroupOf = (t) => (t === 'five' ? 'five' : t === 'single' ? 'single'
  : /^lim(cel|spr|sum)$/.test(t) ? 'lim' : null);
const nameKeyOf = (b, g) => {
  const ups = b.upOperators || [];
  const xs = g === 'five' ? ups : ups.filter((o) => o.rarity === 6);
  return [...new Set(xs.map((o) => o.scCharName))].sort().join('|');
};
/* ⚠️ 2026-10-12 起卡池**只有 `scName`**（与它重复的 `name` 已删）→
   这里反过来钉住「不该再有 name」。 */
const nameFieldsOk = (b) => Boolean(b.scName) && !('name' in b) && 'enName' in b;
/** 「限定 / 单六 / 双五」里能反查到英文名的比例 —— 对不上的是「国际服还没出这个池子」
    和国服特有的「返场」池，所以用比例而不是死数字。 */
const enNameRate = (list) => {
  const g = list.filter((b) => nameGroupOf(b.type));
  return g.length ? g.filter((b) => b.enName).length / g.length : 1;
};

check('国服：卡池都有 name / scName / enName（且 name === scName）', banners.every(nameFieldsOk), true);
check('国服：带序号的池子没有英文名（enName 为 null）',
  banners.filter((b) => !nameGroupOf(b.type)).every((b) => b.enName === null), true);
check('国服：限定·单六·双五的英文名命中率 > 90%', enNameRate(banners) > 0.9, true);

/* ---------------- 国际服（banners_en.json，由资源仓库的 fetch-data-en.mjs 产出）---------------- */

const enMeta = meta.servers.find((s) => s.id === 'en') || {};
check('metadata：国际服已启用（available）', enMeta.available, true);
check('banners_en.json 已产出', fs.existsSync(path.join(RES_DIR, 'banners_en.json')), true);

if (fs.existsSync(path.join(RES_DIR, 'banners_en.json'))) {
  const enMap = read('banners_en.json');
  const enBanners = Object.entries(enMap).map(([id, b]) => ({ id, ...b }));

  check('国际服卡池数 = metadata.en.bannerCount', enBanners.length, enMeta.bannerCount);
  check('国际服卡池的开头 = metadata.en.earliestBanner',
    Object.keys(enMap).length ? enBanners.map((b) => b.startDate).sort()[0] : null, enMeta.earliestBanner);
  check('国际服 type 都在本站类型表内', enBanners.every((b) => b.type in TYPE_LABEL), true);
  check('国际服 ID 的类型段与 type 一致', enBanners.every((b) => b.id.includes(`_${b.type}_`)), true);
  check('国际服 UP 干员都能按中文名对上干员表',
    enBanners.every((b) => b.upOperators.every((o) => operators[o.scCharName])), true);
  /* 「国际服还没上线的干员自动排除」这条约定的落地检查：
     凡出现在国际服卡池里的干员，都必须有 enReleaseDate（否则站点侧会算出空日期）。 */
  check('国际服卡池里的干员都有国际服实装日',
    enBanners.every((b) => b.upOperators.every((o) => operators[o.scCharName]?.enReleaseDate)), true);

  /* ---- 开服干员的实装日 = 各服开服日（2026-10-04 修） ----
     三服**同构**：国服开服当天就在 roster 里的那批干员，在任何服务器的实装日都是**该服开服日**。
     ⚠️ 实测踩过：国际服那 35 位曾被 wiki 的事件表带偏到 `2020-02-05`（= 国际服第一场活动的
     开始日，即开服后的**普通轮换**）。繁中服当时锚定了、国际服漏了 → 现在两边都锚。
     开服 roster 是**历史常量**（不会因新干员入库而变），所以「35」可以写死在断言里。 */
  const launchOps = Object.values(operators)
    .filter((o) => o.scReleaseDate && o.scReleaseDate <= '2019-04-30');
  check('开服干员恰好 35 位', launchOps.length, 35);
  check('开服干员的国服实装日都是 2019-04-30',
    launchOps.every((o) => o.scReleaseDate === '2019-04-30'), true);
  check('开服干员的国际服实装日锚定为 2020-01-16（不是开服后的轮换 2020-02-05）',
    launchOps.every((o) => o.enReleaseDate === '2020-01-16'), true);
  check('开服干员的繁中服实装日锚定为 2020-06-29',
    launchOps.every((o) => o.tcReleaseDate === '2020-06-29'), true);
  /* 反向：开服后才实装的干员**不该**被锚定（斯卡蒂 / 夜魔是 2019-05-30 实装，国际服 = 2020-02-05） */
  check('开服后实装的干员没有被误锚定（斯卡蒂的国际服实装日仍是 2020-02-05）',
    operators['斯卡蒂']?.enReleaseDate === '2020-02-05', true);
  check('国际服 metadata 的最早卡池 = 开服日 2020-01-16',
    enMeta.earliestBanner === '2020-01-16', true);

  check('国际服「双五寻访」恰好 3 个', enBanners.filter((b) => b.type === 'five').length, 3);
  check('国际服卡池按 (开始日, id) 升序', (() => {
    const ks = Object.keys(enMap);
    for (let i = 1; i < ks.length; i++) {
      const a = enMap[ks[i - 1]];
      const b = enMap[ks[i]];
      const d = a.startDate.localeCompare(b.startDate);
      if (d > 0 || (d === 0 && ks[i - 1].localeCompare(ks[i]) > 0)) return false;
    }
    return true;
  })(), true);

  /* 名字字段：国际服的 `name` 也是国服中文名，英文名挪到 `enName` */
  check('国际服：卡池都有 name / scName / enName（且 name === scName）', enBanners.every(nameFieldsOk), true);
  check('国际服：限定·单六·双五都有英文名（纯 ASCII）',
    enBanners.filter((b) => nameGroupOf(b.type)).every((b) => /^[\x20-\x7e]+$/.test(b.enName || '')), true);
  check('国际服：带序号的池子没有英文名（enName 为 null）',
    enBanners.filter((b) => !nameGroupOf(b.type)).every((b) => b.enName === null), true);
  /* ⚠️ **5 倍权值的往期限定已剔除**（wiki.gg 的 `|limited = 2`，不算 UP）：
     剔除后限定寻访只剩「2 六星 + 1 五星」这个标准构成；没剔的话会多出 2~3 个六星。 */
  const cntRarity = (b, r) => b.upOperators.filter((o) => o.rarity === r).length;
  check('国际服：限定寻访每池 2 六星 + 1 五星（5 倍权值的往期限定已剔除）',
    enBanners.filter((b) => /^lim/.test(b.type))
      .every((b) => cntRarity(b, 6) === 2 && cntRarity(b, 5) === 1), true);

  /* 各统计页面在国际服下都要能算出东西（不只是「不报错」）。
     实装日按服务器取：国际服用 enReleaseDate。 */
  const enList = Object.entries(enMap).map(([id, b]) => ({ id, ...b }));
  const enRel = (op) => (op ? op.enReleaseDate || null : null);
  const enShop = computeFirstUp({
    banners: enList, operatorByName: operators, relDateOf: enRel, from: '', to: '', axis: 'first', metric: 'gap',
  });
  check('国际服：首次进店序列（六星 / 五星）都非空', enShop.six.length > 0 && enShop.five.length > 0, true);
  const enRot = computeFirstUp({
    banners: enList, operatorByName: operators, relDateOf: enRel, mode: 'rotation',
  });
  check('国际服：首次轮换序列（六星 / 五星）都非空', enRot.six.length > 0 && enRot.five.length > 0, true);
  check('国际服：轮换口径覆盖的干员不少于进店口径',
    enRot.rows.length >= enShop.rows.length, true);

  const enUp = computeUpHistory({
    banners: enList, categories, operatorByName: operators, relDateOf: enRel, types: null, shopOnly: false, sort: 'release-asc',
  });
  check('国际服：UP 历史六星行数 > 0', enUp.six.length > 0, true);
  check('国际服：UP 历史每行都有实装日（说明没混进未上线的干员）',
    [...enUp.six, ...enUp.five].every((r) => !!r.releaseDate), true);

  const enStats = computeStats({
    banners: enList, categories, operatorByName: operators, operatorIndex,
    refDate: meta.generatedAt, relDateOf: enRel,
  });
  check('国际服：统计页有卡片池（出率提升）', Object.keys(enStats.map).length > 0, true);
}

check('干员表带 enName 字段', Object.values(rawOperators).every((o) => 'enName' in o), true);
check('干员表带 enClassicDate 字段', Object.values(rawOperators).every((o) => 'enClassicDate' in o), true);
check('干员表带 enExcludeDate 字段', Object.values(rawOperators).every((o) => 'enExcludeDate' in o), true);
/* ⚠️ 2026-12-20 起「离开标准寻访日」单独成列（`*ExcludeDate`），`*ClassicDate` 只表示「进入中坚寻访日」。 */
check('干员表带 scExcludeDate / scClassicDate 字段',
  Object.values(rawOperators).every((o) => 'scExcludeDate' in o && 'scClassicDate' in o), true);

/* ---------------- 繁中服（banners_tc.json，由资源仓库的 fetch-data-tc.mjs 从金山在线表格读出）---------------- */

const tcMeta = meta.servers.find((s) => s.id === 'tc') || {};
check('metadata：繁中服已启用（available）', tcMeta.available, true);
check('banners_tc.json 已产出', fs.existsSync(path.join(RES_DIR, 'banners_tc.json')), true);

if (fs.existsSync(path.join(RES_DIR, 'banners_tc.json'))) {
  const tcMap = read('banners_tc.json');
  /* ⚠️ 中坚（classic / clafes）在**单独一个文件**里、站点会合并 —— 这里也要合并，
     否则下面「序号类编号从 1 连续」「进店标记只出现在 double / classic」等断言会误判。 */
  try {
    Object.assign(tcMap, read('banners_cla_tc.json').banners);
  } catch {
    /* 没有中坚文件就不合并 */
  }
  try {
    Object.assign(tcMap, read('banners_oth_tc.json').banners);
  } catch {
    /* 没有其他寻访文件就不合并 */
  }
  const tcBanners = Object.entries(tcMap).map(([id, b]) => ({ id, ...b }));
  const ofType = (t) => tcBanners.filter((b) => b.type === t);

  check('繁中服卡池数 = metadata.tc.bannerCount + 中坚条数 + 其他寻访条数',
    tcBanners.length, tcMeta.bannerCount + claCountOf('tc') + othCountOf('tc'));
  check('繁中服卡池的开头 = metadata.tc.earliestBanner',
    tcBanners.map((b) => b.startDate).sort()[0], tcMeta.earliestBanner);
  check('繁中服 type 都在本站类型表内', tcBanners.every((b) => b.type in TYPE_LABEL), true);
  check('繁中服 ID 的类型段与 type 一致', tcBanners.every((b) => b.id.includes(`_${b.type}_`)), true);
  check('繁中服 UP 干员都能按中文名对上干员表',
    tcBanners.every((b) => b.upOperators.every((o) => operators[o.scCharName])), true);
  /* 「繁中服还没上线的干员自动排除」的落地检查：卡池里出现的干员都必须有繁中服实装日 */
  check('繁中服卡池里的干员都有繁中服实装日',
    tcBanners.every((b) => b.upOperators.every((o) => operators[o.scCharName]?.tcReleaseDate)), true);
  check('繁中服「双五寻访」恰好 3 个（凝电之钻 / 雾漫荒林 / 流沙涡旋）', ofType('five').length, 3);
  /* 6 个联动卡池整行被跳过（J 列写「联动」），所以这些干员一个都不该出现。
     ⚠️ 别用「名字是不是纯英文」来判断 —— 国服本来就有 W 这种英文名干员。 */
  const COLLAB_OPS = ['Ash', 'Frost', 'Blitz', 'Ela', 'Iana', 'Doc', '麒麟R夜刀', '火龙S黑角',
    '玛露西尔', '莱欧斯', '齐尔查克', '丰川祥子', '三角初华', '若叶睦'];
  check('繁中服没有联动干员（6 个联动卡池整行被跳过）',
    tcBanners.every((b) => b.upOperators.every((o) => !COLLAB_OPS.includes(o.scCharName))), true);
  check('繁中服卡池按 (开始日, id) 升序', (() => {
    /* ⚠️ 判的是**文件本身的键序**（`fetch-data-tc.mjs` 按 (开始日, id) 写入）——
       所以用**未合并中坚**的原始表，别用上面合并过的 `tcMap`（中坚是拼在末尾的）。 */
    const raw = read('banners_tc.json');
    const ks = Object.keys(raw);
    for (let i = 1; i < ks.length; i++) {
      const a = raw[ks[i - 1]];
      const b = raw[ks[i]];
      const d = a.startDate.localeCompare(b.startDate);
      if (d > 0 || (d === 0 && ks[i - 1].localeCompare(ks[i]) > 0)) return false;
    }
    return true;
  })(), true);

  /* 名字字段：繁中服与国服同名，英文名从国际服反查 */
  check('繁中服：卡池都有 name / scName / enName（且 name === scName）', tcBanners.every(nameFieldsOk), true);
  check('繁中服：带序号的池子没有英文名（enName 为 null）',
    tcBanners.filter((b) => !nameGroupOf(b.type)).every((b) => b.enName === null), true);
  check('繁中服：限定·单六·双五的英文名命中率 > 90%', enNameRate(tcBanners) > 0.9, true);

  /* 序号类：编号从 1 起、连续、且与时间顺序一致（表格没写序号，脚本按时间发号） */
  for (const t of ['double', 'classic', 'clafes', 'joint', 'stdfes', 'mainfes']) {
    const list = ofType(t).slice().sort((a, b) => a.startDate.localeCompare(b.startDate));
    check(`繁中服 ${t} 的编号按时间从 1 连续编排`,
      list.length > 0 && list.every((b, i) => b.scName === `${TYPE_LABEL[t]}${i + 1}`), true);
  }

  /* 各类池子的干员构成（表格的列结构本身就是这么定的） */
  const cnt = (b, r) => b.upOperators.filter((o) => o.rarity === r).length;
  check('繁中服常驻标准 / 中坚寻访每池 2 六星 + 3 五星',
    [...ofType('double'), ...ofType('classic')].every((b) => cnt(b, 6) === 2 && cnt(b, 5) === 3), true);
  check('繁中服中坚甄选每期 12 六星 + 24 五星',
    ofType('clafes').every((b) => cnt(b, 6) === 12 && cnt(b, 5) === 24), true);
  check('繁中服限定寻访每池 2 六星 + 1 五星',
    tcBanners.filter((b) => /^lim/.test(b.type)).every((b) => cnt(b, 6) === 2 && cnt(b, 5) === 1), true);
  check('繁中服联合行动每池 4 六星 + 6 五星',
    ofType('joint').every((b) => cnt(b, 6) === 4 && cnt(b, 5) === 6), true);
  check('繁中服前路回响每池 3 六星 + 3 五星',
    ofType('mainfes').every((b) => cnt(b, 6) === 3 && cnt(b, 5) === 3), true);
  check('繁中服定向甄选每池 6 六星 + 6 五星',
    ofType('stdfes').every((b) => cnt(b, 6) === 6 && cnt(b, 5) === 6), true);
  /* 只有常驻标准 / 中坚寻访有「进店」概念（与国服 / 国际服一致） */
  check('繁中服只有常驻标准/中坚寻访带进店标记',
    tcBanners.every((b) => ['double', 'classic'].includes(b.type) || !b.upOperators.some((o) => o.isShop)), true);

  /* 各统计页面在繁中服下都要能算出东西（实装日按服务器取 tcReleaseDate） */
  const tcRel = (op) => (op ? op.tcReleaseDate || null : null);
  const tcShop = computeFirstUp({
    banners: tcBanners, operatorByName: operators, relDateOf: tcRel, from: '', to: '', axis: 'first', metric: 'gap',
  });
  check('繁中服：首次进店序列（六星 / 五星）都非空', tcShop.six.length > 0 && tcShop.five.length > 0, true);
  const tcRot = computeFirstUp({
    banners: tcBanners, operatorByName: operators, relDateOf: tcRel, mode: 'rotation',
  });
  check('繁中服：首次轮换序列（六星 / 五星）都非空', tcRot.six.length > 0 && tcRot.five.length > 0, true);
  check('繁中服：轮换口径覆盖的干员不少于进店口径',
    tcRot.rows.length >= tcShop.rows.length, true);

  const tcUp = computeUpHistory({
    banners: tcBanners, categories, operatorByName: operators, relDateOf: tcRel, types: null, shopOnly: false, sort: 'release-asc',
  });
  check('繁中服：UP 历史六星行数 > 0', tcUp.six.length > 0, true);
  check('繁中服：UP 历史每行都有实装日（说明没混进未上线的干员）',
    [...tcUp.six, ...tcUp.five].every((r) => !!r.releaseDate), true);

  const tcStats = computeStats({
    banners: tcBanners, categories, operatorByName: operators, operatorIndex, refDate: meta.generatedAt, relDateOf: tcRel,
  });
  check('繁中服：统计页有卡片池（出率提升）', Object.keys(tcStats.map).length > 0, true);
}

check('干员表带 tcReleaseDate 字段', Object.values(rawOperators).every((o) => 'tcReleaseDate' in o), true);
check('干员表带 tcClassicDate 字段', Object.values(rawOperators).every((o) => 'tcClassicDate' in o), true);
check('干员表带 tcExcludeDate 字段', Object.values(rawOperators).every((o) => 'tcExcludeDate' in o), true);

/* ---------------- 中坚转入日期：国际服 / 繁中服按批次表硬编码 ----------------
   wiki.gg 与繁中资料页都没有「该干员何时转入中坚寻访」这个字段，所以 en / tc 的
   classicDate 由资源仓库 `scripts/lib/mid-batches.mjs` 的批次表 + 该服实装日判定
   （2026-10-04 改；以前是「第一次出现在中坚寻访卡池」，那是轮换 UP 的日期）。
   下面把该口径的硬约束钉住 —— 批次表改错时这里会红。 */
{
  /* 批次表的真身在资源仓库（站点构建不依赖它）—— 与上面读 data/ 同一套路径约定。
     ⚠️ Windows 上动态 import 必须给 file:// URL，直接塞绝对路径会 ERR_UNSUPPORTED_ESM_URL_SCHEME。 */
  const MID_BATCHES = (await import(
    pathToFileURL(path.join(RES_DIR, '..', 'scripts', 'lib', 'mid-batches.mjs')).href
  )).MID_BATCHES;
  const FIELD = { en: 'enClassicDate', tc: 'tcClassicDate' };
  const EXCLUDE = { en: 'enExcludeDate', tc: 'tcExcludeDate' };
  for (const [server, cfg] of Object.entries(MID_BATCHES)) {
    const relKey = cfg.releaseKey;
    const rows = Object.values(operators);
    /* ① 两个日期都不能早于该服实装日（「移出标准池」/「转入中坚」比「实装」还早，逻辑上不可能）
       ⚠️ 不查 exclude 与 enter 的先后：国际服「1.5 批」是特例（10-27 移出、按用户记录 10-24 与第 1 批
       同期入池），两者本来就不满足 exclude ≤ enter。 */
    check(`${server}：中坚移出 / 转入日期都 ≥ 该服实装日`,
      rows.every((o) => (!o[FIELD[server]] || !o[relKey] || o[FIELD[server]] >= o[relKey])
        && (!o[EXCLUDE[server]] || !o[relKey] || o[EXCLUDE[server]] >= o[relKey])), true);
    /* ② 限定干员一律 null（中坚寻访池不含限定干员） */
    check(`${server}：限定干员没有中坚移出 / 转入日期`,
      rows.filter((o) => o.isLimited).every((o) => !o[FIELD[server]] && !o[EXCLUDE[server]]), true);
    /* ③ 已实装、非限定、且实装日 ≤ 最后一段上界的干员必须两个日期都有（批次表漏一段就会红）。
       ⚠️ 「被 overrides 显式置 null 的特例段」除外 —— 国际服 2023-01-13 实装的鸿雪 / 晓歌落在
       第 4 批区间内，但至今未转入中坚（`enter: null`），那是**声明过的**例外，不是漏判。 */
    const lastTo = cfg.batches[cfg.batches.length - 1].to;
    const nulledByOverride = (rel) => cfg.overrides.some(
      (o) => !o.enter && rel >= o.from && rel <= o.to,
    );
    check(`${server}：落在批次区间内的非限定干员都有中坚移出 / 转入日期（显式置 null 的特例除外）`,
      rows.filter((o) => !o.isLimited && o[relKey] && o[relKey] <= lastTo && !nulledByOverride(o[relKey]))
        .every((o) => o[FIELD[server]] && o[EXCLUDE[server]]), true);
    /* ④ 批次区间首尾相接且有序：第 1 段无下界，之后每段 from = 上一段 to
       （相邻两段**共界当天**，因此同一天实装的干员归前一批） */
    check(`${server}：批次区间首尾相接且有序`,
      cfg.batches.every((s, i) => (i === 0 ? s.from === null : cfg.batches[i - 1].to === s.from)
        && (!s.from || !s.to || s.from <= s.to)), true);
    /* ⑤ 特例区间（若有）必须被某一批次区间覆盖 —— 特例是「从某批里挖出来」的 */
    check(`${server}：特例区间都落在某个批次区间内`,
      cfg.overrides.every((o) => cfg.batches.some((b) => (!b.from || o.from >= b.from) && o.to <= b.to)), true);
    /* ⑥ 批次日期递增（批次表按时间追加，乱序说明写错了）。
       ⚠️ **只查 batches**，且按入池日 `enter` 比：特例段（国际服「1.5 批」2023-10-27 移出）
       本来就比它所属的第 1 批晚，混在一起比必然红 —— 特例的语义是「那批之后补上」，不是新批次。 */
    check(`${server}：批次日期递增`,
      cfg.batches.every((s, i) => !i || cfg.batches[i - 1].enter <= s.enter), true);
  }
}
/* 三个服务器各有自己的「数据更新日」（左栏展示用） */
check('metadata：三个服务器都有数据更新日',
  !!meta.generatedAt && !!meta.enGeneratedAt && !!meta.tcGeneratedAt, true);

// ---- 卡池类型：限定寻访已拆成 庆典 / 春节 / 夏季 ----
const typeCount = {};
for (const b of banners) typeCount[b.type] = (typeCount[b.type] || 0) + 1;
check('限定寻访·庆典（limcel）卡池数', typeCount.limcel, 14);
check('限定寻访·春节（limspr）卡池数', typeCount.limspr, 8);
check('限定寻访·夏季（limsum）卡池数', typeCount.limsum, 6);
check('不再有笼统的 limited 类型', typeCount.limited || 0, 0);
check('每个 type 都在 BANNER_CATEGORIES 里有大类',
  banners.every((b) => Boolean(categories[b.type])), true);
check('三个限定子类的大类都是「限定寻访」',
  ['limcel', 'limspr', 'limsum'].every((t) => categories[t] === '限定寻访'), true);
check('TYPE_LABEL 覆盖所有出现的 type',
  banners.every((b) => Boolean(TYPE_LABEL[b.type])), true);

// ---- 口径 ----
check('商店兑换 ⊆ 出率提升（每一行都成立）',
  rows.every((r) => r.shopAll.every((b) => r.upAll.includes(b))), true);
check('总次数 = 中坚次数 + 标准次数',
  rows.every((r) => r.upAll.length === r.upMid.length + r.upStd.length), true);
check('限定干员已排除', rows.every((r) => !r.upAll.some((b) => b.upOperators.find((o) => o.scCharName === r.name && o.isLimited))), true);

const wz = map['推进之王'];
/* ⚠️ 2026-10-08 起默认**排除中坚甄选**，两条都是排除后的值（计入甄选的黄金值在下一段）。 */
check('推进之王 · 出率提升次数', wz?.upAll.length, 16);
check('推进之王 · 商店兑换次数', wz?.shopAll.length, 10);

/* ---------------- 「标准最晚 / 中坚最晚」两个快捷参考日（2026-10-29 用户加） ----------------
   算法在 `lib/stats.js` 的 `latestEndDate(banners, categories, wanted)`：按**大类**取最晚 endDate。
   ⚠️ 传进来的是**当前统计口径**的卡池（store 的 `banners`：`customInStats` 关=只有已公布、
      开=加上自定义）→ 用户特意强调「自定义卡池计不计入统计会影响这个日期」
      （store 层的那条对照断言在 verify-render 里，那里能真切开关）。 */
{
  const CATS = BANNER_CATEGORIES;
  const fx = [
    { type: 'double', startDate: '2026-10-01', endDate: '2026-10-15' },
    { type: 'limsum', startDate: '2026-10-05', endDate: '2026-10-19' },  // 限定寻访
    { type: 'classic', startDate: '2026-10-02', endDate: '2026-10-16' },
    { type: 'clafes', startDate: '2026-10-08', endDate: '2026-10-12' },
  ];
  check('标准最晚：标准 + 限定里取最晚 endDate（中坚的不算）',
    latestEndDate(fx, CATS, ['标准寻访', '限定寻访']), '2026-10-19');
  check('中坚最晚：只在中坚大类里取（classic / clafes 都算）',
    latestEndDate(fx, CATS, ['中坚寻访']), '2026-10-16');
  check('最晚日期：缺 endDate 的卡池跳过；一个都没有 → null（按钮据此置灰）',
    latestEndDate([{ type: 'double' }, { type: 'double', endDate: '2026-01-01' }], CATS, ['标准寻访']) === '2026-01-01'
    && latestEndDate([], CATS, ['中坚寻访']) === null, true);
  check('最晚日期：大类查不到的卡池不算进去（别默认当「标准」）',
    latestEndDate([{ type: 'unknown_type', endDate: '2099-01-01' }], CATS, ['标准寻访', '限定寻访']), null);
  /* 真实数据（国服，主表 + 中坚）：两个值都得是「那一堆池子里真实存在的某个 endDate」 */
  const real = banners.filter((b) => b.startDate && b.endDate);
  const stdReal = latestEndDate(real, CATS, ['标准寻访', '限定寻访']);
  const midReal = latestEndDate(real, CATS, ['中坚寻访']);
  check('标准最晚（国服真实数据）：落在某个标准 / 限定池的结束日上',
    !!stdReal && real.some((b) => b.endDate === stdReal && ['标准寻访', '限定寻访'].includes(CATS[b.type])), true);
  check('中坚最晚（国服真实数据）：落在某个中坚池的结束日上',
    !!midReal && real.some((b) => b.endDate === midReal && CATS[b.type] === '中坚寻访'), true);
}

/* ---------------- 中坚甄选（clafes）计入出率提升的开关（2026-10-08） ----------------
   默认**不计入**；右栏一个复选框可打开。
   口径见 src/lib/stats.js 文件头、akGachaDocs/site/工作指令.md 5.4。
   ⚠️ 上面的 `rows` / `wz` 是**默认口径**（排除甄选）。
   ⚠️ **只做出率提升这一个开关** —— 甄选池三服实测 **0 个 isShop**，商店兑换没有可切换的东西。 */

const clafesBanners = banners.filter((b) => b.type === 'clafes');
/** 甄选池里出现过的干员名（去重） */
const clafesOps = new Set();
for (const b of clafesBanners) {
  for (const op of b.upOperators) {
    if (!op.isLimited && (op.rarity || 0) >= 5) clafesOps.add(op.scCharName);
  }
}
check('中坚甄选（clafes）池存在且都在「中坚寻访」大类下',
  clafesBanners.length > 0 && clafesBanners.every((b) => categories[b.type] === '中坚寻访'), true);
/* 甄选池没有进店位 —— 这是「不做商店兑换开关」的依据，也是 UP 历史那两个标记同位的依据
   （见下面 UP 历史那段的 clafesShop 断言）。 */
check('中坚甄选池带进店标记的池数 = 0（「不做商店兑换开关」的依据）',
  clafesBanners.filter((b) => b.upOperators.some((o) => o.isShop && !o.isLimited && (o.rarity || 0) >= 5)).length, 0);

const statsWithClafesUp = computeStats({
  banners, categories, operatorByName: operators, operatorIndex, refDate, relDateOf,
  includeClafesUp: true,
});

/* ① 开「出率提升」后，每位干员的**增量**必须全部来自甄选池（且增量 > 0 的干员都在甄选名单里） */
const upUp = statsWithClafesUp.map;
const gainOk = Object.keys(map).every((n) => {
  const before = map[n].upAll.length;
  const after = upUp[n] ? upUp[n].upAll.length : 0;
  const gain = after - before;
  if (gain < 0) return false;
  return !gain || clafesOps.has(n);
});
check('开「出率提升」：增量只来自甄选池、且甄选干员次数只增不减', gainOk, true);
check('开「出率提升」：至少有一位干员次数增加（开关真的生效）',
  Object.keys(map).some((n) => (upUp[n] ? upUp[n].upAll.length : 0) > map[n].upAll.length), true);
check('开「出率提升」：参与统计干员数不变（甄选干员本来就靠常驻中坚在表里）',
  Object.keys(upUp).length, Object.keys(map).length);

/* ② 不变量在开 / 关两种口径下都成立 */
const invOk = (m) => Object.values(m).every((r) => r.upAll.length === r.upMid.length + r.upStd.length
  && r.shopAll.length === r.shopMid.length + r.shopStd.length
  && r.shopAll.every((b) => r.upAll.includes(b)));
check('总次数 / 商店⊆出率 不变量在开 / 关两种口径下都成立',
  invOk(map) && invOk(upUp), true);

/* ③ 黄金值：推进之王 —— 计入甄选后各 +5（出率提升 16 → 21、中坚 5 → 10） */
check('推进之王 · 出率提升次数（计入甄选）', upUp['推进之王']?.upAll.length, 21);
check('推进之王 · 中坚次数（默认排除甄选）', wz?.upMid.length, 5);
check('推进之王 · 中坚次数（计入甄选）', upUp['推进之王']?.upMid.length, 10);

// ---- 卡池列表 ----
const all = bannerRows(banners, emptyFilters(), categories, { key: 'startDate', dir: 'desc' });
check('卡池列表默认按开始日期倒序',
  all.every((b, i) => i === 0 || all[i - 1].startDate >= b.startDate), true);
check('默认筛选命中全部卡池', all.length, banners.length);

/* ---------------- 首次UP间隔（两种统计模式：首次进店 / 首次轮换） ----------------
   口径见 src/lib/firstUp.js 文件头与 akGachaDocs/site/工作指令.md 5.7。 */

/** 独立算一遍「首次轮换日」：只看那 4 类轮换卡池，不看进店标记 */
function expectedFirstRotation(banners_, types) {
  const m = new Map();
  for (const b of banners_) {
    if (!types.includes(b.type)) continue;
    for (const op of b.upOperators) {
      if (op.isLimited || (op.rarity || 0) < 5) continue;
      const cur = m.get(op.scCharName);
      if (cur === undefined || b.startDate < cur) m.set(op.scCharName, b.startDate);
    }
  }
  return m;
}
const ROT_TYPES = ['double', 'joint', 'stdfes', 'mainfes'];
const rotExpected = expectedFirstRotation(banners, ROT_TYPES);

const fupShop = computeFirstUp({ banners, operatorByName: operators, relDateOf });
const fupRot = computeFirstUp({ banners, operatorByName: operators, relDateOf, mode: 'rotation' });

check('默认统计模式 = 首次进店', fupShop.mode, 'shop');
/* ⚠️ 这两个数**随新卡池增长**（每来一期带进店的常驻标准寻访就会 +2 位）。
   2026-10-23 快照：常驻标准寻访196（10-22，进店 妮芙 / 波卜）→ 160/69/91 → 162/70/92；
   2026-11-19 快照（新一期常驻标准寻访的进店位）→ 164/71/93。 */
check('有首次进店记录的干员数', fupShop.rows.length, 164);
check('其中六星 / 五星', `${fupShop.six.length}/${fupShop.five.length}`, '71/93');

/* ---------------- 「卡池类型」切换（标准 / 中坚，2026-10-31 用户加） ----------------
   中坚模式只看**常驻中坚寻访**（`classic`），刻意不含中坚甄选 —— 甄选一次放 30+ 位，
   放进来会把一大批人的「首次」挤到同一天。累计次数也跟着类型分开数。 */
{
  const fupMidShop = computeFirstUp({
    banners, operatorByName: operators, relDateOf, poolType: 'mid', mode: 'shop',
  });
  const fupMidRot = computeFirstUp({
    banners, operatorByName: operators, relDateOf, poolType: 'mid', mode: 'rotation',
  });

  /* ① 类型过滤本身（纯函数，四类卡池 × 两种类型） */
  check('卡池类型：标准模式收 double / 限定，排除中坚两类',
    [['double', true], ['limcel', true], ['classic', false], ['clafes', false]]
      .every(([t, want]) => inFirstUpPool({ type: t }, 'std') === want), true);
  check('卡池类型：中坚模式只收 classic（**甄选不算**）',
    [['classic', true], ['clafes', false], ['double', false], ['limcel', false]]
      .every(([t, want]) => inFirstUpPool({ type: t }, 'mid') === want), true);

  /* ② 中坚模式确实有数据，且每位干员的「首次」都落在常驻中坚池上 */
  check('中坚模式：进店 / 轮换两条序列都非空（第一次实现时轮换出 0 人 —— 类型过滤写错了）',
    fupMidShop.rows.length > 0 && fupMidRot.rows.length > 0, true);
  check('中坚模式：每条记录的首次所在卡池都是常驻中坚（名字里没有「甄选」）',
    fupMidRot.rows.every((r) => !/甄选/.test(r.firstBanner || '')), true);
  /* ③ 进店 ⊆ 轮换（与标准模式同一条不变量） */
  const midRotDates = new Map(fupMidRot.rows.map((r) => [r.name, r.firstDate]));
  check('中坚模式：首次中坚进店日 ≥ 首次中坚轮换日（进店位是轮换池里的一个位子）',
    fupMidShop.rows.every((r) => midRotDates.has(r.name) && r.firstDate >= midRotDates.get(r.name)), true);
  /* ④ 中坚 ⊆ 标准（能在中坚里出现的干员，必然先在标准池出现过） */
  const stdNames = new Set(fupShop.rows.map((r) => r.name));
  check('中坚模式的人必然是标准模式的人（标准池在先，中坚池在后）',
    fupMidShop.rows.every((r) => stdNames.has(r.name)), true);
  /* ⑤ 中坚的首次日期**不早于**标准的首次日期（同一干员） */
  const stdDates = new Map(fupShop.rows.map((r) => [r.name, r.firstDate]));
  check('同一干员：首次中坚进店日不早于首次标准进店日',
    fupMidShop.rows.every((r) => r.firstDate >= stdDates.get(r.name)), true);
  /* ⑥ bounds 跟着类型变（中坚最早 2023-04；不写死具体日期，只比相对关系） */
  check('卡池类型：中坚模式的最早首次日期晚于标准模式（中坚池 2023 才有）',
    fupMidRot.bounds.min > fupRot.bounds.min, true);

  /* ⑦ 累计次数**跟着类型分开数**（用户明确）：
        对同一位干员，「标准口径的次数 + 中坚口径的次数」应等于他在**全部池**里的进店次数
        —— 也就是两边都没有把对方的次数算进来。 */
  const sample = fupShop.rows.find((r) => fupMidShop.rows.some((m) => m.name === r.name && m.count > 0));
  const totalShop = banners.reduce((n, b) => n + b.upOperators.filter((o) => o.isShop
    && o.scCharName === sample.name && !o.isLimited && (o.rarity || 0) >= 5).length, 0);
  const midCount = fupMidShop.rows.find((r) => r.name === sample.name).count;
  check('累计次数：标准 + 中坚 = 全部池的次数（各自只数自己那一类，不重不漏）',
    sample.count + midCount, totalShop);
  check('累计次数：两侧都小于全部池（说明确实分开了，不是各数一份全量）',
    sample.count < totalShop && midCount < totalShop, true);

  /* ⑧ 文案：中坚模式下口径词带「中坚」，标准模式保持原样 */
  check('文案：标准模式仍是「首次进店 / 首次轮换」',
    `${modeFirstLabel('shop', 'std')}/${modeFirstLabel('rotation', 'std')}`, '首次进店/首次轮换');
  check('文案：中坚模式变成「首次中坚进店 / 首次中坚轮换」',
    `${modeFirstLabel('shop', 'mid')}/${modeFirstLabel('rotation', 'mid')}`, '首次中坚进店/首次中坚轮换');
  check('文案：不带「首次」的词也带类型', `${modeWord('shop', 'mid')}/${modeWord('rotation', 'mid')}`,
    '中坚进店/中坚轮换');

  /* ---------------- 中坚模式的「最后标准露面日」（2026-11-01 用户加） ----------------
     中坚模式下右栏那两个「实装日」口径换成「迁入前最后一次在标准池进店(或 UP)的日期」：
       · 横轴 `按实装日期` → `按最后标准进店日期`（rotation 模式是 `按最后标准UP日期`）
       · 纵轴 `距实装日期` → `距最后标准进店日期`
     用户原话：「这个日期为迁入中坚寻访前最后一次在标准寻访里进店或UP的日期」。 */
  for (const [mode, w] of [['shop', '进店'], ['rotation', 'UP']]) {
    const r = computeFirstUp({ banners, operatorByName: operators, relDateOf, poolType: 'mid', mode });

    check(`最后标准日（${w}）：中坚的每位干员都能算出这个日期`,
      r.rows.every((x) => !!x.lastStdDate), true);
    /* ① 它必须**早于**迁入中坚那天 —— 迁出后就不会再进标准池了，这是 lastStd 不用按
          classicDate 过滤的前提。数据形态一变（比如标准池里冒出迁入后的记录）这里会红。 */
    const notBefore = r.rows.filter((x) => {
      const cd = operators[x.name]?.scClassicDate;
      return !cd || !(x.lastStdDate < cd);
    });
    check(`最后标准日（${w}）：都早于该干员的迁入中坚日`, notBefore.map((x) => x.name).join(','), '');
    /* ② 与「独立重算」对撞：把所有标准类池扫一遍取最大日期 */
    const STD_TYPES_SET = new Set(['double', 'joint', 'stdfes', 'mainfes', 'single', 'five',
      'limcel', 'limspr', 'limsum']);
    const exp = new Map();
    for (const b of banners) {
      if (!STD_TYPES_SET.has(b.type)) continue;
      for (const op of b.upOperators) {
        if (mode === 'shop' && !op.isShop) continue;
        if (op.isLimited || (op.rarity || 0) < 5) continue;
        if (!exp.has(op.scCharName) || b.startDate > exp.get(op.scCharName)) {
          exp.set(op.scCharName, b.startDate);
        }
      }
    }
    const wrong = r.rows.filter((x) => exp.get(x.name) !== x.lastStdDate);
    check(`最后标准日（${w}）：与独立重算逐个一致（取标准类池里的最大开始日）`,
      wrong.slice(0, 5).map((x) => x.name).join(','), '');
    /* ③ 纵轴口径 = 首次中坚日 − 最后标准日 */
    check(`最后标准日（${w}）：「距最后标准…」= 首次中坚日 − 最后标准日`,
      r.rows.every((x) => x.sinceRelease === diffDays(x.firstDate, x.lastStdDate)), true);
    check(`最后标准日（${w}）：不存在负数（首次中坚必然晚于最后一次标准露面）`,
      r.rows.every((x) => x.sinceRelease > 0), true);
    /* ④ 横轴改成按这个日期排序 / 轴标签也用它 */
    const byBase = computeFirstUp({
      banners, operatorByName: operators, relDateOf, poolType: 'mid', mode, axis: 'release',
    });
    check(`最后标准日（${w}）：横轴「按最后标准…」时 xLabel = 该日期`,
      byBase.six.concat(byBase.five).every((x) => x.xLabel === x.baseDate), true);
    check(`最后标准日（${w}）：横轴排序确实按该日期升序`,
      byBase.six.every((x, i, arr) => i === 0 || arr[i - 1].baseDate <= x.baseDate), true);
  }
  /* ⑤ 标准模式完全不受影响 */
  check('最后标准日：标准模式下 lastStdDate 恒为 null、基准仍是实装日',
    fupShop.rows.every((r) => r.lastStdDate === null && r.baseDate === r.releaseDate), true);

  /* ⑥ 文案（用户给的原话） */
  check('文案：中坚模式横轴 / 纵轴换成「最后标准进店」',
    `${axisLabel('shop', 'release', 'mid')}|${metricShort('shop', 'sinceRelease', 'mid')}`,
    '按最后标准进店日期|距最后标准进店日期');
  check('文案：中坚 + 轮换模式下那个词是「UP」（用户写的是 进店/UP，不是「轮换」）',
    `${axisLabel('rotation', 'release', 'mid')}|${metricShort('rotation', 'sinceRelease', 'mid')}`,
    '按最后标准UP日期|距最后标准UP日期');
  check('文案：标准模式不变（按实装日期 / 距实装日）',
    `${axisLabel('shop', 'release', 'std')}|${metricShort('shop', 'sinceRelease', 'std')}`,
    '按实装日期|距实装日');
  check('文案：纵轴长名（图表说明）也跟着换',
    metricLabel('shop', 'sinceRelease', 'mid'), '距最后标准进店日期（天）');
}

/* 同上：首次UP间隔的日期框默认拿 bounds 当值，必须与「不限」等价（两种统计模式各验一遍） */
for (const [label, base] of [['进店', fupShop], ['轮换', fupRot]]) {
  const full = computeFirstUp({
    banners, operatorByName: operators, relDateOf, mode: base.mode,
    from: base.bounds.min, to: base.bounds.max,
  });
  check(`首次UP间隔（${label}）：完整跨度与不限等价（行数 / 六星 / 五星）`,
    full.rows.length === base.rows.length
    && full.six.length === base.six.length && full.five.length === base.five.length, true);
}

/* 卡片头「筛选范围」文案：空区间与「等于完整跨度」（日期框的默认值）都显示「全部」 */
const fullFupRange = { from: fupShop.bounds.min, to: fupShop.bounds.max };
check('筛选范围文案：空 / 等于完整跨度 都显示「全部」，其它照实写',
  firstUpRangeLabel({ from: '', to: '' }, fullFupRange) === '全部'
  && firstUpRangeLabel(fullFupRange, fullFupRange) === '全部'
  && firstUpRangeLabel({ from: '2024-01-01', to: '2025-01-01' }, fullFupRange)
    === '2024-01-01 ~ 2025-01-01'
  && firstUpRangeLabel({ from: '2024-01-01', to: '' }, fullFupRange) === '2024-01-01 ~ …', true);

check('轮换模式：mode 回传正确', fupRot.mode, 'rotation');
check('轮换模式：干员数与独立重算一致', fupRot.rows.length, rotExpected.size);
check('轮换模式：每位干员的首次轮换日与独立重算一致',
  fupRot.rows.every((r) => rotExpected.get(r.name) === r.firstDate), true);
/* ⚠️ 进店的干员必定也上过轮换（进店标记只出现在常驻标准 / 常驻中坚上，
   而常驻中坚的日期晚于该干员首次上标准）→ 两条不变量，破了就说明上游数据形态变了 */
check('不变量：有进店记录的干员都有轮换记录',
  fupShop.rows.every((r) => rotExpected.has(r.name)), true);
check('不变量：首次轮换日 ≤ 首次进店日',
  fupShop.rows.every((r) => rotExpected.get(r.name) <= r.firstDate), true);
/* ⚠️ 轮换口径**不含中坚寻访**（用户指定）。实测把 classic / clafes 加进来结果**完全一致**
   —— 中坚干员的首次标准 UP 必然更早。这条断言把「不加也对」这件事钉住 */
const rotWithMid = expectedFirstRotation(banners, [...ROT_TYPES, 'classic', 'clafes']);
check('轮换口径不含中坚寻访：加上 classic / clafes 结果完全一致',
  rotWithMid.size === rotExpected.size
  && [...rotWithMid].every(([n, d]) => rotExpected.get(n) === d), true);

/* 间隔必须在**同星级内部**比较（早期版本混排，算出了跨星级的假间隔） */
for (const [modeName, set] of [['进店', fupShop], ['轮换', fupRot]]) {
  for (const [label, list, rarity] of [['六星', set.six, 6], ['五星', set.five, 5]]) {
    check(`${modeName}·${label}：组内只含 ${rarity} 星`, list.every((r) => r.rarity === rarity), true);
    check(`${modeName}·${label}：组内按首次日期升序`,
      list.every((r, i) => i === 0 || list[i - 1].firstDate <= r.firstDate), true);
    /* 同一天首次上位时按实装日升序（用户 2026-12-18）—— 之前退化到按名字排，
       实装更早的干员会被排到后面（国际服「隐德来希」2025-08-07 排在「死芒」2025-08-28 之后） */
    check(`${modeName}·${label}：同一天首次上位的干员按实装日升序`,
      list.every((r, i) => i === 0 || list[i - 1].firstDate !== r.firstDate
        || (list[i - 1].baseDate || '9999-12-31') <= (r.baseDate || '9999-12-31')), true);
    check(`${modeName}·${label}：组内首位没有前序间隔`, list[0]?.gap === null, true);
    check(`${modeName}·${label}：其余位置 gap 均 ≥ 0`, list.slice(1).every((r) => r.gap >= 0), true);
    check(`${modeName}·${label}：每点的前一位就是同星级的前一个干员`,
      list.slice(1).every((r, i) => r.prevName === list[i].name), true);
    check(`${modeName}·${label}：间隔总和 = 末位与首位首次日期之差`,
      list.slice(1).reduce((a, r) => a + r.gap, 0),
      diffDays(list[list.length - 1].firstDate, list[0].firstDate));
  }
  check(`${modeName}：只含 5 / 6 星非限定干员`,
    set.rows.every((r) => (r.rarity === 5 || r.rarity === 6) && !operators[r.name]?.isLimited), true);
}

check('六星序列首位是最早的六星首次进店日', fupShop.six[0]?.firstDate, '2019-04-30');
check('bounds.min 取全部干员的最早进店日', fupShop.bounds.min, '2019-04-30');
check('轮换模式的 bounds 也是它自己的（另算一份，互不干扰）',
  fupRot.bounds.min >= fupShop.bounds.min, true);

/* 回归：用户报过的例子 —— 六星「夜莺」的前一位不该是五星「德克萨斯」 */
const nightingale = fupShop.six.find((r) => r.name === '夜莺');
check('夜莺的前一位是六星（不是五星德克萨斯）',
  nightingale ? fupShop.six.some((r) => r.name === nightingale.prevName) : true, true);

/* 时间范围：按首次日期筛，区间内重新算间隔 */
const ranged = computeFirstUp({
  banners, operatorByName: operators, relDateOf, from: '2024-01-01', to: '2026-12-31',
});
check('筛选后六星首条 ≥ from', ranged.six[0]?.firstDate >= '2024-01-01', true);
check('筛选后六星末条 ≤ to', ranged.six[ranged.six.length - 1]?.firstDate <= '2026-12-31', true);
check('筛选后条数少于全量', ranged.rows.length < fupShop.rows.length, true);
check('筛选后组内首位仍为 null', ranged.six[0]?.gap === null, true);
check('筛选后每点前一位仍是同星级序列中的前一个',
  ranged.six.slice(1).every((r, i) => r.prevName === ranged.six[i].name), true);
check('筛选不影响 bounds（日期输入上下限用）',
  JSON.stringify(ranged.bounds), JSON.stringify(fupShop.bounds));

/* 口径切换：横轴按实装日期 / 纵轴距实装日 */
check('默认口径：value 就是 gap', fupShop.six.every((r) => r.value === r.gap), true);
check('默认口径：轴标签 = 首次日期', fupShop.six.every((r) => r.xLabel === r.firstDate), true);
check('默认口径：axis / metric 回传正确', `${fupShop.axis}/${fupShop.metric}`, 'first/gap');
check('轮换模式默认也是 gap（与进店模式同一套横纵轴口径）',
  fupRot.six.every((r) => r.value === r.gap), true);

const byRelease = computeFirstUp({ banners, operatorByName: operators, relDateOf, axis: 'release' });
check('横轴=实装日期：组内按实装日升序',
  byRelease.six.every((r, i) => i === 0
    || (byRelease.six[i - 1].releaseDate || '9999') <= (byRelease.six[i].releaseDate || '9999')), true);
check('横轴=实装日期：轴标签改用实装日期',
  byRelease.six.every((r) => r.xLabel === (r.releaseDate || '—')), true);
check('横轴=实装日期：会出现负间隔（更晚实装却更早进店）',
  [...byRelease.six, ...byRelease.five].some((r) => typeof r.gap === 'number' && r.gap < 0), true);

const bySince = computeFirstUp({ banners, operatorByName: operators, relDateOf, metric: 'sinceRelease' });
check('纵轴=距实装：value = 首次日 − 实装日',
  bySince.six.every((r) => r.value === diffDays(r.firstDate, r.releaseDate)), true);
check('纵轴=距实装：序列首位也有值（不再是 null）', typeof bySince.six[0]?.value, 'number');
check('纵轴=距实装：最大跨度超过 800 天',
  Math.max(...bySince.six.concat(bySince.five).map((r) => r.value)) > 800, true);

/* 纵轴标签随模式换词（卡片头 / 文档都引它） */
check('纵轴标签·进店模式', metricLabel('shop', 'gap'), '距同星级上一个首次进店（天）');
check('纵轴标签·轮换模式', metricLabel('rotation', 'gap'), '距同星级上一个首次轮换（天）');

/* ---------------- 浮窗的「所在卡池」（2026-10-03 加） ----------------
   「首次日期」与「所在卡池」必须**同源** —— 都来自那次首次所在的同一场卡池。
   若只更新其中之一（例如新遇到更早的池子只改了 firstDate），
   浮窗就会出现「日期是 A 池的、池名却是 B 池的」这种自相矛盾的组合。
   所以这里**反查数据**：确实存在一个卡池，名字与日期都对得上，
   且该干员出现在它的 UP 名单里、并满足该模式的条件。 */
function bannerMatchesFirst(r, b, mode) {
  if (b.scName !== r.firstBanner || b.startDate !== r.firstDate) return false;
  if (mode === 'rotation' && !ROT_TYPES.includes(b.type)) return false;
  const op = b.upOperators.find((o) => o.scCharName === r.name);
  if (!op || op.isLimited || (op.rarity || 0) < 5) return false;
  return mode === 'rotation' || op.isShop === true;
}
for (const [modeName, set, mode] of [['进店', fupShop, 'shop'], ['轮换', fupRot, 'rotation']]) {
  check(`${modeName}：每位干员的「所在卡池」与首次日期同源（能在同一场卡池里对上）`,
    set.rows.every((r) => banners.some((b) => bannerMatchesFirst(r, b, mode))), true);
}
check('轮换：所在卡池名全部非空', fupRot.rows.every((r) => !!r.firstBanner), true);
check('轮换：所在卡池名就是卡池的中文名（与 scName 一致，不是其它语言的别名）',
  fupRot.rows.every((r) => banners.some((b) => b.scName === r.firstBanner)), true);
check('纵轴标签·距实装日与模式无关',
  metricLabel('shop', 'sinceRelease') === metricLabel('rotation', 'sinceRelease'), true);

/* 日期工具：近 N 年用（shiftYears） */
check('shiftYears：2026-09-29 往前 3 年', shiftYears('2026-09-29', -3), '2023-09-29');
check('shiftYears：闰日 2024-02-29 往前 1 年退到 2-28', shiftYears('2024-02-29', -1), '2023-02-28');
check('shiftYears：1 月 31 日不受月长影响', shiftYears('2026-01-31', 1), '2027-01-31');
check('shiftYears：往前 1 年再往后 1 年回到原值', shiftYears(shiftYears('2026-09-29', -5), 5), '2026-09-29');

/* 日期区间约束：冲突时强制修正另一端（用户要求，不再报错） */
check('shiftDays：跨月', shiftDays('2024-02-28', 2), '2024-03-01');
check('区间不冲突时原样返回',
  JSON.stringify(enforceRangeOrder('2024-01-01', '2026-01-01', 'from')),
  JSON.stringify({ from: '2024-01-01', to: '2026-01-01', pushed: null }));
check('确认起始端时，结束端被推到 +1 天',
  JSON.stringify(enforceRangeOrder('2026-01-01', '2025-01-01', 'from')),
  JSON.stringify({ from: '2026-01-01', to: '2026-01-02', pushed: 'to' }));
check('确认结束端时，起始端被推到 −1 天',
  JSON.stringify(enforceRangeOrder('2026-01-01', '2025-01-01', 'to')),
  JSON.stringify({ from: '2024-12-31', to: '2025-01-01', pushed: 'from' }));
check('两端同一天也视为冲突',
  enforceRangeOrder('2025-06-01', '2025-06-01', 'from').pushed, 'to');
check('缺一端时不修正',
  enforceRangeOrder('2026-01-01', '', 'from').pushed, null);
check('修正后必然满足 开始 < 结束',
  (() => {
    const r = enforceRangeOrder('2026-01-01', '2025-01-01', 'from');
    return r.from < r.to;
  })(), true);

/* ---------------- UP 历史一览 ---------------- */
/* ⚠️ `CLASSIC_FIELD` / `classicDateOf` **定义已上移到文件开头**（算了卡池统计那里要用）——
   下面「横条三段色」与「隐藏已属中坚」两组断言共用同一份。 */

const upAll = computeUpHistory({ banners, categories, operatorByName: operators, relDateOf });
/* 带「中坚日期」的那一版（行数与顺序应与 upAll 一致，只是多了 excludeDate / classicDate） */
const upWithMid = computeUpHistory({
  banners, categories, operatorByName: operators, relDateOf, classicDateOf, excludeDateOf,
});
check('UP 历史：六星 / 五星干员数', `${upAll.six.length}/${upAll.five.length}`, '95/115');
check('UP 历史：已排除限定干员（合计 = 全部 5/6 星 − 27 位限定）', upAll.all.length, 210);
check('UP 历史：不含任何限定干员',
  upAll.all.every((r) => !operators[r.name]?.isLimited), true);
/* 标记总数改成**独立算一遍**：把每个卡池里 5/6★ 且非限定的 UP 干员数加起来。
   （原来写死 2495，一更新数据就红；独立算法还能顺带核对 computeUpHistory 没漏没重。） */
const expectedMarks = banners.reduce((n, b) => n
  + b.upOperators.filter((o) => !o.isLimited && (o.rarity || 0) >= 5).length, 0);
check('UP 历史：标记总数 = 各卡池 UP 干员数之和',
  upAll.all.reduce((a, r) => a + r.count, 0), expectedMarks);
check('UP 历史：每位干员的标记按日期升序',
  upAll.all.every((r) => r.marks.every((m, i) => i === 0 || r.marks[i - 1].date <= m.date)), true);
check('UP 历史：lastDate = 最后一个标记的日期',
  upAll.all.every((r) => r.lastDate === r.marks[r.marks.length - 1].date), true);
check('UP 历史：count = 标记数', upAll.all.every((r) => r.count === r.marks.length), true);
check('UP 历史：默认按实装日升序',
  upAll.all.every((r, i) => i === 0
    || (upAll.all[i - 1].releaseDate || '9999') <= (r.releaseDate || '9999')), true);
check('UP 历史：条形起点（实装日）都有值', upAll.all.every((r) => !!r.releaseDate), true);

/* ---- 行里的两个「中坚日期」（2026-10-29 横条两段色 → 2026-12-20 三段色的依据）---- */
check('UP 历史：不传日期取值器时 excludeDate / classicDate 一律为 null（旧调用行为不变）',
  upAll.all.every((r) => r.classicDate === null && r.excludeDate === null), true);
check('UP 历史：classicDate = 当前服「进入中坚寻访」字段（没有则 null）',
  upWithMid.all.every((r) => r.classicDate === (classicDateOf(operators[r.name]) || null)), true);
check('UP 历史：excludeDate = 当前服「离开标准寻访」字段（没有则 null）',
  upWithMid.all.every((r) => r.excludeDate === (excludeDateOf(operators[r.name]) || null)), true);
check('UP 历史：传不传日期取值器都不影响行数 / 顺序',
  `${upWithMid.all.length}|${upWithMid.all.map((r) => r.name).join(',')}`,
  `${upAll.all.length}|${upAll.all.map((r) => r.name).join(',')}`);
/* 写死一个已知批次（历史事实，稳定）：艾雅法拉那一批 2023-03-30 移出标准池、2023-04-06 进入中坚寻访
   ⚠️ 2026-12-20 切口径：`classicDate` 现在是**入池日**（以前存的是移出日） */
check('UP 历史：艾雅法拉的移出 / 入池日期（2023-03-30 → 2023-04-06）',
  `${upWithMid.all.find((r) => r.name === '艾雅法拉')?.excludeDate}`
  + `|${upWithMid.all.find((r) => r.name === '艾雅法拉')?.classicDate}`,
  '2023-03-30|2023-04-06');
/* ⚠️ 这条是下面「SSR 里能看到三段色」的**前提**：没有这种行，三色断言就该直接红并指向数据。
   区间取 [实装日, lastDate] —— 移出日晚于最后一次 UP 的（国服现有 3 位）整条仍是单色。 */
check('UP 历史：至少一位六星的「移出→入池」落在横条区间内（三段色可见的前提）',
  upWithMid.six.some((r) => r.excludeDate && r.classicDate && r.releaseDate
    && r.classicDate > r.releaseDate && r.classicDate <= r.lastDate), true);

/* UP 历史的日期框默认 = [最早卡池开始日, 今天]（bannerTodayRange），它同时决定横轴范围与
   「范围内有没有标记」这层干员过滤 → 默认值不能悄悄筛掉「已经发生过」的记录（按行数比）。
   ⚠️ 未来预告池的标记（起始日 > 今天）默认不参与 —— 那是「还没发生」，与右栏口径一致。 */
const upDefault = computeUpHistory({
  banners, categories, operatorByName: operators, relDateOf, range: bannerTodayRange,
});
check('UP 历史：默认范围（结束 = 今天）与不限的行数一致（当前数据没有未来的标记）',
  upDefault.all.length, upAll.all.length);
const upFull = computeUpHistory({
  banners, categories, operatorByName: operators, relDateOf, range: bannerFullRange,
});
check('UP 历史：数据跨度与不限等价（行数一致）', upFull.all.length, upAll.all.length);

const upShop = computeUpHistory({
  banners, categories, operatorByName: operators, relDateOf, shopOnly: true,
});
check('UP 历史：只看进店时全部标记都是进店',
  upShop.all.every((r) => r.marks.every((m) => m.isShop)), true);
/* ⚠️ 下面两条原来写死 160 / 536 —— 数据一更新（新增卡池）就红。
   改成**独立算一遍**：直接扫原始卡池数据，数出「非限定、5★ 及以上、isShop」的干员与记录数，
   既与数据无关，也顺带核对 computeUpHistory 的进店筛选没漏没重。 */
const shopOps = new Set();
let shopMarks = 0;
for (const b of banners) {
  for (const o of b.upOperators) {
    if (!o.isShop || o.isLimited || (o.rarity || 0) < 5) continue;
    shopOps.add(o.scCharName);
    shopMarks += 1;
  }
}
check('UP 历史：只看进店的干员数 = 有进店记录的干员数', upShop.all.length, shopOps.size);
check('UP 历史：只看进店的标记数 = 各卡池进店干员数之和',
  upShop.all.reduce((a, r) => a + r.count, 0), shopMarks);

/* 「只看进店」× 卡池类型：两者**正交、可叠加**（2026-10-03 改；以前右栏把两者做成互斥、
   勾了进店就禁用类型筛选）。右栏的置灰判据（typesWithoutShop）必须与实际画出来的标记对得上：
   被置灰的那批 == 全集中「只看进店时一个标记都没出现过」的类型。 */
const ALL_BANNER_TYPES = Object.keys(categories);
const noShopTypes = typesWithoutShop(banners, ALL_BANNER_TYPES);
const seenShopTypes = new Set(upShop.all.flatMap(
  (r) => r.marks.filter((m) => m.isShop).map((m) => m.type),
));
check('UP 历史：没有进店记录的类型 == 只看进店时没出现过的类型',
  noShopTypes.slice().sort().join(','),
  ALL_BANNER_TYPES.filter((t) => !seenShopTypes.has(t)).sort().join(','));
check('UP 历史：常驻标准 / 常驻中坚 有进店记录（不会被置灰）',
  !noShopTypes.includes('double') && !noShopTypes.includes('classic'), true);

const upShopStd = computeUpHistory({
  banners, categories, operatorByName: operators, relDateOf, shopOnly: true, types: ['double'],
});
check('UP 历史：只看进店 + 卡池类型是**叠加**的（标记同时满足 isShop 与 type）',
  upShopStd.all.length > 0
  && upShopStd.all.every((r) => r.marks.every((m) => m.isShop && m.type === 'double')), true);
check('UP 历史：叠加后行数 ≤ 只勾进店（两个条件不打架）',
  upShopStd.all.length <= upShop.all.length, true);

const upStd = computeUpHistory({
  banners, categories, operatorByName: operators, relDateOf, types: ['double'],
});
check('UP 历史：按类型筛选后只含该类型',
  upStd.all.every((r) => r.marks.every((m) => m.type === 'double')), true);
/* 同上：随新卡池增长（2026-10-23 新增 常驻标准寻访196 → 187/975 → 188/980；
   2026-11-13 新增一期 → 188/985；2026-11-19 快照 → 189/990；
   2026-12-04 数据更新 → 189/995） */
check('UP 历史：只选 double 的干员 / 标记数',
  `${upStd.all.length}/${upStd.all.reduce((a, r) => a + r.count, 0)}`, '189/995');

const upSort = computeUpHistory({
  banners, categories, operatorByName: operators, relDateOf, sort: 'lastUp-desc',
});
check('UP 历史：最近 UP 降序',
  upSort.all.every((r, i) => i === 0 || upSort.all[i - 1].lastDate >= r.lastDate), true);
check('UP 历史：没有标记的干员不占行（只看进店时排除了未进店的）',
  upShop.all.every((r) => r.marks.length > 0), true);

/* ---------------- UP 历史：右栏「隐藏在结束日期已属中坚的干员」 ----------------
   判据 = 当前服务器「**离开标准寻访**」的日期（`*ExcludeDate`）≤ 判据时点（右栏结束日期，未设则按今天）。
   ⚠️ 2026-12-20 切口径：以前用「进入中坚」日，比移出日晚 7~20 天；既然已经离开标准池，
      这段空档里他两边都抽不到，就该算「已属中坚」。
   ⚠️ 关键在**判据时点用什么**：设得越晚，被判成「已属中坚」的干员越多。
   这里用两个时点对比，既验功能也验「时点取自 range.to」这件事。 */
/* ⚠️ `CLASSIC_FIELD` / `classicDateOf` / `EXCLUDE_FIELD` 已在上面「UP 历史一览」开头定义，这里不再重复。 */
const upAllNoCut = computeUpHistory({
  banners, categories, operatorByName: operators, relDateOf, classicDateOf, excludeDateOf, hideMid: true,
});
const upCutEarly = computeUpHistory({
  banners, categories, operatorByName: operators, relDateOf, classicDateOf, excludeDateOf, hideMid: true, today: '2024-01-01',
});
const upCutLate = computeUpHistory({
  banners, categories, operatorByName: operators, relDateOf, classicDateOf, excludeDateOf, hideMid: true, today: '2026-10-01',
});
check('UP 历史：不勾选时不受「已属中坚」影响',
  upAllNoCut.all.length, upAll.all.length);
check('UP 历史：勾选后行数变少', upCutEarly.all.length < upAll.all.length, true);
check('UP 历史：判据时点越晚，被隐藏的越多',
  upCutLate.all.length < upCutEarly.all.length, true);
check('UP 历史：勾选后留下的干员，判据时点都还没离开标准寻访',
  upCutLate.all.every((r) => {
    const ex = excludeDateOf(operators[r.name]);
    return !ex || ex > '2026-10-01';
  }), true);
/* range.to 优先于 today —— 这是用户确认的口径（判据时点取右栏的结束日期）。
   ⚠️ 不能拿总数比：`range` 本身还会过滤「范围内没有标记的干员」。
   直接看**留下来的行**：判据时点若真取了 range.to，就不可能留下 excludeDate ≤ range.to 的干员。 */
const upCutByRange = computeUpHistory({
  banners, categories, operatorByName: operators, relDateOf, classicDateOf, excludeDateOf, hideMid: true,
  today: '2026-10-01', range: { from: '', to: '2024-01-01' },
});
check('UP 历史：判据时点取右栏结束日期（优先于今天）',
  upCutByRange.all.length > 0 && upCutByRange.all.every((r) => {
    const ex = excludeDateOf(operators[r.name]);
    return !ex || ex > '2024-01-01';
  }), true);

/* ---------------- 卡池列表：寻访筛选改成多选（空 = 全部） ---------------- */
const fEmpty = emptyFilters();
check('卡池筛选：空条件 = 全部卡池', bannerRows(banners, fEmpty, categories, { key: 'startDate', dir: 'desc' }).length, banners.length);
check('卡池筛选：多选两个类型 = 两类卡池之和',
  bannerRows(banners, { ...fEmpty, types: ['double', 'classic'] }, categories, { key: 'startDate', dir: 'desc' }).length,
  banners.filter((b) => b.type === 'double' || b.type === 'classic').length);
check('卡池筛选：只选一个类型时行数 = 该类型卡池数',
  bannerRows(banners, { ...fEmpty, types: ['limcel'] }, categories, { key: 'startDate', dir: 'desc' }).length,
  banners.filter((b) => b.type === 'limcel').length);

/* ---------------- 卡池列表：UP 干员多选（精确名 OR）+ 拼音搜索 ----------------
   分两处守：这里管**匹配语义**（纯函数，Node 里就能跑）；右栏那个
   「搜索框 + chips」控件的结构在 verify-render 里守。 */
const fSort = { key: 'startDate', dir: 'desc' };
/* 取一对**同池出现过**的干员：这样「并集」严格小于两者之和 ——
   哪天把 OR 写成 AND（交集），下面那条会立刻红（交集里这对只可能更少）。 */
const coBanner = banners.find((b) => new Set(b.upOperators.map((o) => o.scCharName)).size >= 2);
const [opA, opB] = [...new Set(coBanner.upOperators.map((o) => o.scCharName))];
const bannersWith = (names) =>
  banners.filter((b) => b.upOperators.some((o) => names.includes(o.scCharName))).length;

check('卡池筛选：选中一位干员 = 该干员 UP 过的卡池数',
  bannerRows(banners, { ...fEmpty, ops: [opA] }, categories, fSort).length, bannersWith([opA]));
const twoOr = bannerRows(banners, { ...fEmpty, ops: [opA, opB] }, categories, fSort).length;
check('卡池筛选：多选两位 = 并集（OR）而不是交集',
  twoOr === bannersWith([opA, opB]) && twoOr < bannersWith([opA]) + bannersWith([opB]), true);
check('卡池筛选：选中没 UP 过的干员 = 0 个卡池',
  bannerRows(banners, { ...fEmpty, ops: ['这个干员不存在'] }, categories, fSort).length, 0);

/* 卡池列表的日期框默认 = 本服卡池**完整跨度**（bannerFullRange），与「不限」等价 ——
   结束日期取数据上界（不是今天），所以已预告但还没开始的池子照常显示。
   ⚠️ 「结束日期默认 = 今天」只用于 UP 历史（bannerTodayRange）与首次UP间隔。 */
check('卡池筛选：完整跨度与空范围等价（日期框可以拿它当默认值）',
  bannerRows(banners, { ...fEmpty, ...bannerFullRange }, categories, fSort).length, banners.length);

/* 拼音匹配：汉字 / 全拼 / 首字母 三种写法等价（银灰 = yinhui = yh）。
   ⚠️ 拼音字典是懒加载的（入口包不背它）—— 这里先把字典拉进来，否则全拼 / 首字母这两路
   还没生效，下面几条会红。 */
await ensurePinyin();
check('干员搜索：汉字 / 全拼 / 首字母 都能命中（含粘来的 "yin hui"）',
  ['银', '银灰', 'yin', 'yinhui', 'yin hui', 'YH'].every((q) => matchOperator('银灰', q)), true);
check('干员搜索：不相关的关键词不命中',
  ['yhh', '银灰x', 'zzz'].every((q) => !matchOperator('银灰', q)), true);
check('干员搜索：拉丁名按名字本身匹配、大小写不敏感',
  matchOperator('Mon3tr', 'mon') && matchOperator('W', 'w') && !matchOperator('W', 'mon'), true);

const OP_POOL = ['银灰', '艾雅法拉', '能天使', 'W', 'Mon3tr'];
check('干员搜索：全拼 / 首字母 都能把干员排到候选第一位',
  searchOperators(OP_POOL, 'yinhui')[0] === '银灰'
  && searchOperators(OP_POOL, 'yh')[0] === '银灰', true);
check('干员搜索：已选中的从候选里排除',
  searchOperators(OP_POOL, 'yh', { exclude: ['银灰'] }).length, 0);
check('干员搜索：空关键词不出候选',
  searchOperators(OP_POOL, '   ').length, 0);
check('干员搜索：候选数量有上限',
  searchOperators(Array.from({ length: 50 }, () => '银灰'), 'yh', { limit: 5 }).length, 5);

/* 英文名 / 日文名 / 繁中名：别名来自 operators.json 的 enName / jpName / tcName（由调用方经 aliasesOf 提供）。
   匹配时与中文名一样做归一化 —— 大小写、空格、撇号 / 变音符号都不影响。
   ⚠️ 繁中名（tcName）是 2026-12-23 用户要求加的：`OpPicker` 的 aliasesOf 要带它，下面那条断言钉着。 */
const opsByScName = Object.fromEntries(Object.values(read('operators.json')).map((o) => [o.scName, o]));
const aliasesOf = (n) => {
  const op = opsByScName[n];
  return op ? [op.enName, op.jpName, op.tcName] : [];
};
check('干员搜索：英文名 / 日文名 都能命中',
  matchOperator('银灰', 'silverash', aliasesOf('银灰'))
  && matchOperator('银灰', 'silver ash', aliasesOf('银灰'))
  && matchOperator('银灰', 'シルバーアッシュ', aliasesOf('银灰'))
  && !matchOperator('银灰', 'exusiai', aliasesOf('银灰')), true);
check('干员搜索：英文名里的标点 / 变音符号不影响匹配',
  matchOperator("Ch'en", 'chen', aliasesOf("Ch'en"))
  && matchOperator('Pozëmka', 'pozemka', aliasesOf('Pozëmka')), true);
const ALIAS_POOL = ['银灰', '艾雅法拉', '能天使'];
check('干员搜索：按英文名 / 日文名也能把干员排到候选第一位',
  searchOperators(ALIAS_POOL, 'exusiai', { aliasesOf })[0] === '能天使'
  && searchOperators(ALIAS_POOL, 'エイヤ', { aliasesOf })[0] === '艾雅法拉', true);
check('干员搜索：繁中名（tcName）也能命中并排到候选第一位',
  matchOperator('银灰', '銀灰', aliasesOf('银灰'))
  && matchOperator('银灰', '銀', aliasesOf('银灰'))
  && searchOperators(ALIAS_POOL, '銀灰', { aliasesOf })[0] === '银灰'
  && searchOperators(['银灰', '凯尔希', '艾雅法拉'], '凱爾', { aliasesOf })[0] === '凯尔希'
  && !matchOperator('银灰', '臨光', aliasesOf('银灰')), true);
check('干员表：tcName 每位齐全、互不重复、不与别的干员 scName 撞名（繁中名识别的前提）', (() => {
  const all = Object.values(opsByScName);
  const tc = all.map((o) => o.tcName);
  return all.every((o) => !!o.tcName)
    && new Set(tc).size === all.length
    && all.every((o) => !opsByScName[o.tcName] || o.tcName === o.scName);
})(), true);

/* ---- 干员名的悬停文本 / 下拉别名（日文名与英文名，2026-12-24 用户要求） ----
   口径收在 `lib/opFields.js` 的 `opAlias()`：`日文名 / 英文名`；两者完全相同只写一次；
   缺哪个只写另一个；两个都没有给空串（调用方据此不写 `title`）。 */
check('干员别名：日文名 / 英文名 按「日 / 英」拼出',
  opAlias(opsByScName['银灰']), `${opsByScName['银灰'].jpName} / ${opsByScName['银灰'].enName}`);
check('干员别名：日文名与英文名完全相同只写一次（Mon3tr / W / 未实装照抄 enName 的那些）',
  opAlias(opsByScName['Mon3tr']), 'Mon3tr');
check('干员别名：缺一个只写另一个，两个都没有给空串（不炸）',
  `${opAlias({ jpName: 'アーミヤ', enName: '' })}|${opAlias({ enName: 'Amiya' })}|${opAlias(null)}|${opAlias({})}`,
  'アーミヤ|Amiya||');
check('干员表：每位干员都能拼出日英名（悬停提示不会空着）',
  Object.values(opsByScName).every((o) => !!opAlias(o)), true);

/* ---- 批量粘贴的繁中名（2026-12-23 用户要求）----
   粘贴里写 `銀灰` / `凱爾希` 与写 `银灰` / `凯尔希` 等价：`resolveOpName` 先归一成国服名，
   `distributeOps` 的去重 / 分流 / 返回名单都用归一后的名字；查不到的仍原样进 unknown。 */
const pasteRarity = (n) => opsByScName[n]?.rarity ?? null;
const pasteCanonical = (n) => resolveOpName(n, opsByScName);
check('批量粘贴：繁中名也认，并归一成国服名再按星级分流',
  (() => {
    const r = distributeOps('銀灰/凱爾希/臨光', pasteRarity, pasteCanonical);
    return `${r.six.join(',')}|${r.five.join(',')}|${r.unknown.length}`;
  })(), '银灰,凯尔希|临光|0');
check('批量粘贴：繁中名与国服名混着粘只算一次（`銀灰/银灰` → 一个 银灰）',
  distributeOps('銀灰/银灰/凱爾希', pasteRarity, pasteCanonical).six.join(','), '银灰,凯尔希');
check('批量粘贴：认不出的名字照旧原样进 unknown（`兜帽人`）',
  distributeOps('銀灰/兜帽人', pasteRarity, pasteCanonical).unknown.join(','), '兜帽人');
check('干员名归一：tcName → scName、scName 原样、认不出也原样',
  resolveOpName('銀灰', opsByScName) === '银灰'
  && resolveOpName('凯尔希', opsByScName) === '凯尔希'
  && resolveOpName('兜帽人', opsByScName) === '兜帽人', true);

/* ---------------- 数据不变量：进店标记只出现在「常驻标准 / 常驻中坚」上 ----------------
   UP 历史里「进店绿点」与「中坚甄选菱形」画在**同一个位置**（左上角），依据就是两者互斥
   —— `clafes` 池永远不带进店标记。哪天上游给中坚甄选也加上进店位，两个标记就会叠在一起；
   这条断言会立刻红，提醒重新安排位置（而不是等用户看图才发现）。 */
for (const [file, label, srv] of [
  ['banners_sc.json', '国服', 'sc'], ['banners_en.json', '国际服', 'en'], ['banners_tc.json', '繁中服', 'tc'],
]) {
  if (!fs.existsSync(path.join(RES_DIR, file))) continue;
  const map = read(file);
  /* ⚠️ 中坚（classic）在**单独一个文件**里、站点会合并 —— 这条不变量要在**合并后**的集合上判。 */
  try {
    Object.assign(map, read(`banners_cla_${srv}.json`).banners);
  } catch {
    /* 没有中坚文件就只判主文件 */
  }
  try {
    Object.assign(map, read(`banners_oth_${srv}.json`).banners);
  } catch {
    /* 没有其他寻访文件就只判主文件 */
  }
  const shopTypes = new Set();
  let clafesShop = 0;
  for (const b of Object.values(map)) {
    const hasShop = b.upOperators.some((o) => o.isShop);
    if (hasShop) shopTypes.add(b.type);
    if (hasShop && b.type === 'clafes') clafesShop += 1;
  }
  check(`${label}：带进店标记的卡池类型只有 double / classic`,
    [...shopTypes].sort().join(','), 'classic,double');
  check(`${label}：中坚甄选池不带进店标记（两个标记同位的依据）`, clafesShop, 0);
}

/* ---------------- 卡池结束日期当日 = 已关闭 + 距今天数整体 +1 ----------------
   挑一个真实卡池，拿它的 endDate 当参考日期：结束日当天必须**不算进行中**，
   且**看到的是「1 天」**（2026-10-02 口径：把结束日当作第 1 天数）。 */
const sampleBanner = banners.find((b) => b.startDate < b.endDate);
check('结束日口径：卡池开始日当天算进行中',
  endInfo([sampleBanner], sampleBanner.startDate).live, true);
check('结束日口径：结束日**前一天**仍算进行中',
  endInfo([sampleBanner], shiftDays(sampleBanner.endDate, -1)).live, true);
check('结束日口径：结束日当天算已关闭',
  endInfo([sampleBanner], sampleBanner.endDate).live, false);
check('距今天数：结束日当天 = 1（整体 +1，用户指定的例子）',
  endInfo([sampleBanner], sampleBanner.endDate).days, 1);
check('距今天数：结束日次日 = 2',
  endInfo([sampleBanner], shiftDays(sampleBanner.endDate, 1)).days, 2);
check('距今天数：结束日 10 天后 = 11',
  endInfo([sampleBanner], shiftDays(sampleBanner.endDate, 10)).days, 11);
check('距今天数：进行中时为 null（界面显示「进行中」，不是 1）',
  endInfo([sampleBanner], sampleBanner.startDate).days, null);

/* 结束时间的气泡（2026-11-22 用户加）：`endInfo` 要把**那个卡池对象本身**带出来，
   界面才拿得到名字与起止日期。多个池时必须是「结束日最晚」的那一个 —— 与格子里显示的
   结束日期同源，否则会出现「气泡写 A 池、格子写 B 池的日期」。 */
const endA = { ...sampleBanner, id: 'zz-a', scName: 'A 池', startDate: '2026-01-01', endDate: '2026-01-10' };
const endB = { ...sampleBanner, id: 'zz-b', scName: 'B 池', startDate: '2026-02-01', endDate: '2026-03-10' };
check('结束时间气泡：endInfo 带出的是「结束日最晚」那个卡池对象',
  endInfo([endA, endB], '2026-04-01').banner.scName, 'B 池');
check('结束时间气泡：气泡里的结束日期与格子里的结束日期同源',
  endInfo([endA, endB], '2026-04-01').banner.endDate, endInfo([endA, endB], '2026-04-01').end);
check('结束时间气泡：没有记录时 banner 为 null（界面不弹气泡、退回 title）',
  endInfo([], '2026-04-01').banner, null);

/* 气泡里的「干员 UP 情况」（2026-11-22 用户追加）：`lib/bannerTip.js` 的 `tipOps()` 分组。
   ⚠️ 组内顺序**保持 upOperators 原样**（资源仓排好的首发 / 陪跑次序），只按星级降序分组。 */
{
  const tb = {
    scName: '测试池',
    upOperators: [
      { scCharName: '甲', rarity: 6, isLimited: true },
      { scCharName: '乙', rarity: 5, isShop: true },
      { scCharName: '丙', rarity: 6 },
      { scCharName: '丁', rarity: 5 },
    ],
  };
  check('气泡 UP 名单：按星级降序分组（6★ 在前），组内保持原顺序',
    tipOps(tb).map((g) => `${g.rarity}:${g.ops.map((o) => o.name).join('')}`).join('|'), '6:甲丙|5:乙丁');
  check('气泡 UP 名单：限 / 店 两个标记照搬卡池字段（缺省为 false）',
    tipOps(tb).map((g) => g.ops.map((o) => `${o.limited ? '限' : ''}${o.shop ? '店' : ''}`).join(',')).join('|'),
    '限,|店,');
  check('气泡 UP 名单：空卡池 / 无 UP 项 → 空数组（界面不渲染那一块）',
    `${tipOps(null).length}|${tipOps({}).length}|${tipOps({ upOperators: [] }).length}`, '0|0|0');
  check('气泡 UP 名单：缺 rarity 的项归到最后一组，但不丢人（改 pool 结构时的兜底）',
    tipOps({ upOperators: [{ scCharName: '戊' }, { scCharName: '己', rarity: 6 }] })
      .map((g) => `${g.rarity}:${g.ops.length}`).join('|'), '6:1|0:1');
}

/* 排序值：「进行中」与「结束日当天（1 天）」必须能分开（否则两类行并列混在一起）。
   进行中 = 0、无数据 = -1、真实天数从 1 起（结束日当天就是 1）。 */
check('排序值：进行中 = 0', daysSortValue({ live: true, days: null }), 0);
check('排序值：无数据 = -1', daysSortValue({ live: false, days: null }), -1);
check('排序值：结束日当天 = 1', daysSortValue({ live: false, days: 1 }), 1);
check('排序值：无数据 < 进行中 < 结束日当天（升序时特殊值排在最前）',
  daysSortValue({ live: false, days: null }) < daysSortValue({ live: true, days: null })
  && daysSortValue({ live: true, days: null }) < daysSortValue({ live: false, days: 1 }), true);

/* ---------------- UP 历史时间轴的坐标口径（月序号 value 轴） ---------------- */
check('月序号：1970-01-01 = 0', monthIndexOf('1970-01-01'), 0);
check('月序号：2026-01-01', monthIndexOf('2026-01-01'), 672);
check('月序号：相邻两个月相差 1', monthIndexOf('2026-02-01') - monthIndexOf('2026-01-01'), 1);
check('月序号：月内按天线性分摊（1-10 在 1-01 与 2-01 之间）',
  monthIndexOf('2026-01-10') > 672 && monthIndexOf('2026-01-10') < 673, true);
check('月标签格式：2026-01', monthLabel(672), '2026-01');
check('月标签格式：跨年 2026-12 → 2027-01', `${monthLabel(683)}/${monthLabel(684)}`, '2026-12/2027-01');
check('月标签格式：个位月份补零', monthLabel(591), '2019-04');

const tlFull = buildUpTimeline({ rows: upAll.six, operatorByName: operators });
check('时间轴：起点对齐到月初（整数月序号）', Number.isInteger(tlFull.xMin), true);
check('时间轴：起点就是最早的实装月（2019-04）', monthLabel(tlFull.xMin), '2019-04');
check('时间轴：跨度覆盖全部数据（≥ 89 个月）', tlFull.monthCount >= 89, true);
check('时间轴：范围外的标记被剔除（不超过全部标记数）',
  tlFull.markCount <= upAll.six.reduce((a, r) => a + r.count, 0), true);
/* 这里没传 showGaps → 走 buildUpTimeline 自己的默认值（开）。**页面上的默认是「不勾」**
   由右栏的勾选框决定（store 的 upShowGaps，初值 false），两者不是一回事，别混。 */
check('时间轴：有横条、标记、间隔文案三个 custom 系列（不传 showGaps 时默认为开）',
  tlFull.bodyOption.series.length === 3
  && tlFull.bodyOption.series.every((s) => s.type === 'custom'), true);
/* 右栏的「显示两次 UP 的间隔天数」勾选框：关掉就只剩横条 + 标记两个系列 */
const tlNoGap = buildUpTimeline({ rows: upAll.six, showGaps: false, operatorByName: operators });
check('时间轴：关掉间隔文案后只剩两个系列', tlNoGap.bodyOption.series.length, 2);
check('时间轴：横轴刻度间隔 = 1 个月（每月 1 号）',
  tlFull.axisOption.xAxis.interval === 1 && tlFull.bodyOption.xAxis.interval === 1, true);
/* 刻度条不再用 echarts 的坐标轴，改成 custom 自绘（见 upTimeline 的注释：
   给 axisLabel 设 rotate 会让 echarts 把绘图区往里缩 13px，导致与表体对不齐）。
   所以这里断言「自绘的刻度数据 = 每月一个」而不是 axisLabel.formatter。 */
check('时间轴：刻度条自绘每个月一个刻度（91 个月）',
  tlFull.axisOption.series[0].data.length, tlFull.monthCount + 1);
/* ⚠️ 不能用 `xAxis.show:false` —— 那会把 splitLine 一起关掉（表体就一条竖线都没有了）。
   必须逐项隐藏 axisLine/axisTick/axisLabel，并显式控制 splitLine。 */
check('时间轴：刻度条不画 echarts 自己的轴与线（全部逐项关闭）',
  tlFull.axisOption.xAxis.axisLine.show === false
  && tlFull.axisOption.xAxis.axisTick.show === false
  && tlFull.axisOption.xAxis.axisLabel.show === false
  && tlFull.axisOption.xAxis.splitLine.show === false, true);
check('时间轴：表体保留每月一条竖线（splitLine 开着、轴向三件套关着）',
  tlFull.bodyOption.xAxis.splitLine.show === true
  && tlFull.bodyOption.xAxis.axisLine.show === false
  && tlFull.bodyOption.xAxis.axisTick.show === false
  && tlFull.bodyOption.xAxis.axisLabel.show === false, true);
check('时间轴：刻度条与表体的竖线颜色一致（接起来看不出断口）',
  tlFull.axisOption.xAxis.splitLine.show === false
  && tlFull.bodyOption.xAxis.splitLine.lineStyle.color === TL.lineColor, true);
check('时间轴：标签旋转角度为正值（负值会让文字往右下压住竖线）',
  TL.labelRotate > 0, true);
check('时间轴：刻度数据就是月序号（首 = xMin）',
  tlFull.axisOption.series[0].data[0], tlFull.xMin);
check('时间轴：纵轴不再画名字（由左侧固定列显示）',
  tlFull.bodyOption.yAxis.axisLabel.show, false);
check('时间轴：主体高度 = 行数 × 行高 + 留白',
  chartHeight(upAll.six), upAll.six.length * TL.rowH + TL.gridTop + TL.gridBottom);

const tlRange = buildUpTimeline({
  rows: upAll.six, xRange: { from: '2024-01-01', to: '2026-09-30' }, operatorByName: operators,
});
check('时间轴：设时间范围后从 2024-01 起', monthLabel(tlRange.xMin), '2024-01');
check('时间轴：设时间范围后月数明显变少', tlRange.monthCount < tlFull.monthCount / 2, true);
check('时间轴：设时间范围后标记也被裁掉（只留范围内的）',
  tlRange.markCount < tlFull.markCount, true);
check('最小宽度：随跨度缩放（范围越窄越窄）',
  minInnerWidth(tlRange.xMin, tlRange.xMax) < minInnerWidth(tlFull.xMin, tlFull.xMax), true);
/* 口径是「1 天 = 1.5px」（2026-12-20 由 1px 调来，让 14 天卡池的横条不短于头像直径） */
check('最小宽度 = 名字列 + 天数×dayPx + 左右内缩',
  minInnerWidth(tlFull.xMin, tlFull.xMax),
  TL.nameW + TL.padLeft + TL.padRight
    + diffDays(monthStartDate(tlFull.xMax), monthStartDate(tlFull.xMin)) * TL.dayPx);
check('最小宽度口径：1 天 1.5px', TL.dayPx, 1.5);
/* 🔴 这条是 2026-12-20 调 dayPx / 头像直径的**目的**本身：最短的常规卡池（14 天）横条
   恰好和头像圆等宽（21px）。别改成「约等于」—— 21 与 20 差 1px 用户都会立刻看出来。 */
check('横条最短常规长度（14 天）= 头像直径', 14 * TL.dayPx, TL.mark);
/* ⚠️ 别写死天数（每加一期就往外长，2026-11-13 就因为从 2740 天变成 2917 而误报）——
   改成验证「范围确实覆盖了数据里的最早开池 ~ 最晚关池」，这条才不随数据漂移。 */
{
  const starts = Object.values(banners).map((b) => b.startDate).filter(Boolean).sort();
  const ends = Object.values(banners).map((b) => b.endDate).filter(Boolean).sort();
  check('时间轴全范围覆盖所有卡池（首月 ≤ 最早开池、末月 ≥ 最晚关池）',
    monthLabel(tlFull.xMin) <= starts[0].slice(0, 7)
    && monthLabel(tlFull.xMax) >= ends[ends.length - 1].slice(0, 7), true);
}
check('横轴标签斜排（与首次UP间隔一致的 60°，自绘时用 TL.labelRotate）',
  TL.labelRotate, 60);
/* 刻度条与表体必须共用同一份 grid 与同一套 scale —— 这是「竖线对齐」的根据 */
check('刻度条与表体的 grid 左右内缩一致',
  `${tlFull.axisOption.grid.left}/${tlFull.axisOption.grid.right}`
  === `${tlFull.bodyOption.grid.left}/${tlFull.bodyOption.grid.right}`, true);
check('刻度条与表体的 x 轴范围一致',
  `${tlFull.axisOption.xAxis.min}-${tlFull.axisOption.xAxis.max}`
  === `${tlFull.bodyOption.xAxis.min}-${tlFull.bodyOption.xAxis.max}`, true);

/* ---------------- 横条三段色：标准 / 空档（更浅色）/ 中坚（2026-12-20 用户加中间段） ----------------
   口径：以行的 `excludeDate`（离开标准寻访）与 `classicDate`（进入中坚寻访）为界硬切 ——
   左 `TL.barStd`、中间 `TL.barGap`（**比标准段更浅，不是透明**；用户先要透明、随后改浅色）、右 `TL.barMid`。
   ⚠️ 渐变默认按**元素 bbox** 定位（zrender `global:false`），所以 offset 必须相对
      **裁剪后的最终矩形**算 —— 下面「offset 相对最终矩形」那条就是守这个的。 */
check('横条三段色常量（标准 / 空档更浅 / 中坚）',
  `${TL.barStd}/${TL.barGap}/${TL.barMid}`, '#e3edfa/#f4f9ff/#bfe3f7');
check('barFillOf：无移出日（cutPx = NaN）→ 整条标准色', barFillOf(100, 400, NaN), TL.barStd);
check('barFillOf：分界在左边界左侧（t<0）→ 整条空档色（已移出、未入池）', barFillOf(100, 400, 60), TL.barGap);
check('barFillOf：分界正好在左边界（t=0）→ 整条空档色', barFillOf(100, 400, 100), TL.barGap);
check('barFillOf：分界正好在右边界（t=1）→ 整条标准色', barFillOf(100, 400, 500), TL.barStd);
check('barFillOf：宽度非正 → 退化成单色（防御）', barFillOf(100, 0, 150), TL.barStd);
check('barFillOf：两分界都在条内 → 硬切渐变（6 段 stop，标准→空档→中坚）', (() => {
  const f = barFillOf(100, 400, 200, 300);
  return JSON.stringify(f);
})(), JSON.stringify({
  type: 'linear', x: 0, y: 0, x2: 1, y2: 0,
  colorStops: [
    { offset: 0, color: '#e3edfa' },
    { offset: 0.25, color: '#e3edfa' },
    { offset: 0.25, color: '#f4f9ff' },
    { offset: 0.5, color: '#f4f9ff' },
    { offset: 0.5, color: '#bfe3f7' },
    { offset: 1, color: '#bfe3f7' },
  ],
}));
check('barFillOf：offset 相对**最终矩形**（同一个 cutPx，x 一变结果就变）',
  `${barFillOf(100, 400, 200, 300).colorStops[1].offset}|${barFillOf(200, 200, 250, 350).colorStops[1].offset}`,
  '0.25|0.25');
/* ⚠️ 最短的条（被裁到 2px）也要给出合法 offset，不能 NaN / 越界 */
check('barFillOf：最小 2px 条宽下 offset 仍合法', barFillOf(100, 2, 101, 101.5).colorStops[1].offset, 0.5);
/* 国际服鸿雪、晓歌这类「已移出、至今没转入中坚」：空档色必须**延续到条尾**，不能回退成中坚色 */
check('barFillOf：无入池日（enterPx 缺失）→ 空档色延续到条尾', (() => {
  const f = barFillOf(100, 400, 200);
  return `${f.colorStops.length}|${f.colorStops[f.colorStops.length - 1].color}`;
})(), `4|${TL.barGap}`);
/* 国际服「1.5 批」脏数据（2023-10-27 移出、2023-10-24 入池）：入池早于移出 → 视作没有空档 */
check('barFillOf：入池早于移出（1.5 批）→ 标准后直接中坚', (() => {
  const f = barFillOf(100, 400, 200, 150);
  return `${f.colorStops.length}|${f.colorStops[2].color}`;
})(), `4|${TL.barMid}`);
check('cutMonthOf：等于 monthIndexOf(excludeDate)，空值为 NaN',
  cutMonthOf({ excludeDate: '2023-03-30' }) === monthIndexOf('2023-03-30')
  && Number.isNaN(cutMonthOf({ excludeDate: null }))
  && Number.isNaN(cutMonthOf({ classicDate: '2023-04-06' }))
  && Number.isNaN(cutMonthOf({})), true);
check('enterMonthOf：等于 monthIndexOf(classicDate)，空值为 NaN',
  enterMonthOf({ classicDate: '2023-04-06' }) === monthIndexOf('2023-04-06')
  && Number.isNaN(enterMonthOf({ classicDate: null }))
  && Number.isNaN(enterMonthOf({ excludeDate: '2023-03-30' })), true);

/* 真跑一遍 renderItem（伪 api）：两分界都有的行出 6 段渐变、没移出日的行出单色字符串。
   伪坐标：x 从 12 起、1 个月 30px、行高 26（只要线性一致即可，不必等于真实宽度）。 */
{
  const tlMidView = buildUpTimeline({ rows: upWithMid.six, operatorByName: operators });
  const xOf = (mi) => 12 + (mi - tlMidView.xMin) * 30;
  const coordSys = { x: 12, width: (tlMidView.xMax - tlMidView.xMin) * 30 };
  /* ⚠️ `api.value(1)` 在真实 echarts 里读的是「该 dataIndex 那条数据的第 1 维」（= 行号），
     所以伪 api 要按行造，不能返回固定数组。 */
  const renderBar = (i) => tlMidView.bodyOption.series[0].renderItem(
    { coordSys, dataIndex: i },
    { value: (k) => (k === 1 ? i : 0), coord: ([mi, row]) => [xOf(mi), 13 + row * 26] },
  );
  const idxCut = upWithMid.six.findIndex((r) => r.excludeDate && r.classicDate && r.releaseDate
    && r.excludeDate > r.releaseDate && r.excludeDate <= r.lastDate
    && r.classicDate > r.excludeDate && r.classicDate <= r.lastDate);
  const idxPlain = upWithMid.six.findIndex((r) => !r.excludeDate);
  check('时间轴：移出、入池都在区间内的行 → 横条是 6 段 stop 的渐变',
    renderBar(idxCut).style.fill.colorStops.length, 6);
  check('时间轴：没有移出日的行 → 横条是单色字符串（与改造前一致）',
    renderBar(idxPlain).style.fill, TL.barStd);
}

/* 「始终显示日期范围内完整横条」（2026-10-30 用户加，口径当天修正过一次）：
   **左端仍是实装日**（第一次做成「首次 UP 日」是误解 —— 会把开服干员的条切掉一截）；
   勾上后**右端**延伸到「**不筛选时**的最后一次 UP」（`lastDateAll`），
   即不管这次 UP 的卡池类型有没有被筛掉。仍只在日期范围边界处裁剪。 */
{
  const tlFullBar = buildUpTimeline({ rows: upAll.six, operatorByName: operators, fullBar: true });
  check('完整横条：左端仍是实装日（与默认完全一致）',
    tlFullBar.bodyOption.series[0].data[0][0], tlFull.bodyOption.series[0].data[0][0]);
  check('完整横条：不筛选时 lastDateAll = lastDate（两者本来就相同）',
    upAll.six.every((r) => r.lastDateAll === r.lastDate), true);
  /* 筛选后必须**真的会变**：只看「常驻标准寻访」时，很多干员的 lastDate 会停在最后一次常驻标准 UP，
     而 lastDateAll 仍是全程最后一次（中坚 / 限定 / 单六…）。
     ⚠️ 别用「只看中坚」当夹具：中坚干员迁走后就**不再进标准寻访**，两种口径恰好相同（实测 0 例），
        那样断言会永远绿、没有区分力。 */
  const upDoubleOnly = computeUpHistory({
    banners, categories, operatorByName: operators, relDateOf, types: ['double'],
  });
  const differ = upDoubleOnly.six.filter((r) => r.lastDateAll > r.lastDate).length;
  check('完整横条：筛选生效时 lastDateAll 会晚于 lastDate（否则这个选项没有意义）',
    differ > 0 && differ < upDoubleOnly.six.length, true);
  check('完整横条：不影响横轴范围', `${tlFullBar.xMin}/${tlFullBar.xMax}`, `${tlFull.xMin}/${tlFull.xMax}`);
  check('完整横条：系列数不变（仍是 3 个）', tlFullBar.bodyOption.series.length, 3);
  /* renderItem 真的把右端画到 lastDateAll：伪 api 记录两次 coord 的月序号 */
  {
    const seen = [];
    const api = {
      value: (k) => (k === 1 ? 0 : 0),
      coord: ([mi]) => { seen.push(mi); return [12 + (mi - tlFullBar.xMin) * 30, 13]; },
    };
    tlFullBar.bodyOption.series[0].renderItem({
      coordSys: { x: 12, width: (tlFullBar.xMax - tlFullBar.xMin) * 30 }, dataIndex: 0,
    }, api);
    check('完整横条：横条右端取自 lastDateAll（渲染时真的换了值）',
      `${seen[0]}|${seen[1]}`,
      `${monthIndexOf(upAll.six[0].releaseDate)}|${monthIndexOf(upAll.six[0].lastDateAll)}`);
  }
}

/* ---------------- 与原型逐格对比 ---------------- */
const protoPath = path.join(ROOT, 'prototype/index.html');
const hasProto = fs.existsSync(protoPath);
const protoHtml = hasProto ? fs.readFileSync(protoPath, 'utf8') : '';

const stripTags = (s) => s.replace(/<[^>]+>/g, '').trim();

/** 取某个分节标题之后第一张表的 tbody，返回每行的单元格文本数组 */
function parseStatTable(html, anchorId) {
  const start = html.indexOf(`id="${anchorId}"`);
  if (start < 0) return null;
  const t = html.indexOf('<tbody>', start);
  const e = html.indexOf('</tbody>', t);
  if (t < 0 || e < 0) return null;
  return html
    .slice(t + '<tbody>'.length, e)
    .split('<tr>')
    .slice(1)
    .map((tr) => [...tr.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map((m) => stripTags(m[1])));
}

/** 我这边同一格里应该显示的文本 */
const myEnd = (info) => info.end || '—';
const myDays = (info) => (info.live ? '进行中' : info.days === null ? '—' : String(info.days));

const TABLES = [
  { anchor: 's-6-std', rarity: 6, mid: false, split: false },
  { anchor: 's-6-mid', rarity: 6, mid: true, split: true },
  { anchor: 's-5-std', rarity: 5, mid: false, split: false },
  { anchor: 's-5-mid', rarity: 5, mid: true, split: true },
];

let cellDiff = 0;
let cellTotal = 0;
const diffs = [];

if (hasProto) {
  for (const t of TABLES) {
    const parsed = parseStatTable(protoHtml, t.anchor);
    const list = sortStatRows(
      rows.filter((r) => r.rarity === t.rarity && isMidAt(r, refDate) === t.mid), null, refDate,
    );
    check(`表 ${t.anchor} 行数与原型一致`, list.length, parsed ? parsed.length : -1);

    const byName = Object.fromEntries(list.map((r) => [r.name, r]));
    for (const cells of parsed || []) {
      const name = cells[1];
      const r = byName[name];
      if (!r) { diffs.push(`${t.anchor} 原型多出干员「${name}」`); cellDiff += 1; continue; }
      const up = endInfo(r.upAll, refDate);
      const shop = endInfo(r.shopAll, refDate);
      const expected = [
        r.releaseDate || '—',
        name,
        myEnd(up), myDays(up), String(r.upAll.length),
        ...(t.split ? [String(r.upMid.length), String(r.upStd.length)] : []),
        myEnd(shop), myDays(shop), String(r.shopAll.length),
        ...(t.split ? [String(r.shopMid.length), String(r.shopStd.length)] : []),
      ];
      cells.forEach((v, i) => {
        cellTotal += 1;
        if (v !== expected[i]) {
          cellDiff += 1;
          if (diffs.length < 12) diffs.push(`${t.anchor} ${name} 第${i}格: 原型「${v}」≠ 计算「${expected[i]}」`);
        }
      });
    }
  }
  check('与原型逐格对比（差异数）', cellDiff, 0);
} else {
  console.log('（未找到 prototype/index.html，跳过逐格对比；先运行 pnpm build:prototype）');
}

/* ---------------- 「按参考日期看历史」：中坚 / 标准的分组要跟着动 ----------------
   2026-10-31 用户报的 bug：参考日期调到去年时，2026-03 才迁入中坚的那批**依然显示在中坚表**里。
   原因是分组用了 `row.everMid`（= **现在**是否属于中坚体系），完全不看参考日期。
   判据改成 `isMidAt(row, refDate)` —— 2026-12-20 起用「**离开标准寻访**日」（`excludeDate <= refDate`），
   离开标准池那天起就不再算标准干员（入池日比它晚 7~20 天，只作「只看中坚」的天数基准）。 */
{
  const midOps = rows.filter((r) => r.everMid);
  check('分组：中坚体系里既有「早就移出」也有「后来才移出」的（否则这组断言没有区分力）',
    new Set(midOps.map((r) => r.excludeDate)).size >= 2, true);

  /* 拿 2025-06-01 当「去年」的参考日期：那时 2026-03 那批还没移出标准池 */
  const CUT = '2025-06-01';
  const late = midOps.filter((r) => r.excludeDate && r.excludeDate > CUT);
  const early = midOps.filter((r) => r.excludeDate && r.excludeDate <= CUT);
  check('分组：确实有一批干员在 2025-06-01 时还没移出标准池', late.length > 0, true);
  check('分组：这批人 2025-06-01 时**不在**中坚侧',
    late.every((r) => isMidAt(r, CUT) === false), true);
  check('分组：同一批人按最新的参考日期算时**在**中坚侧',
    late.every((r) => isMidAt(r, '2099-12-31') === true), true);
  check('分组：更早移出的那批 2025-06-01 时已是中坚侧',
    early.every((r) => isMidAt(r, CUT) === true), true);
  /* 「移出 → 入池」的空档期：两边都抽不到，应按中坚侧算 */
  check('分组：已过移出日、还没到入池日 → 中坚侧',
    isMidAt({ everMid: true, excludeDate: '2023-03-30', classicDate: '2023-04-06' }, '2023-04-01'), true);

  /* 边界：移出日**当天**就算已移出（`<=`，不是 `<`），前一天不算 */
  const one = late[0];
  check('分组：移出日当天就算已移出（<= 不是 <）', isMidAt(one, one.excludeDate), true);
  check('分组：移出日前一天还不算中坚',
    isMidAt(one, shiftDays(one.excludeDate, -1)), false);

  /* 非中坚干员恒 false；`everMid` 为真但移出日缺失时保持 true（数据缺陷时别甩回标准表） */
  check('分组：不属于中坚体系的干员恒为标准侧', isMidAt({ everMid: false, excludeDate: null }, CUT), false);
  check('分组：属于中坚体系但移出日缺失 → 仍算中坚侧（宁可不动，也不要凭空多出标准记录）',
    isMidAt({ everMid: true, excludeDate: null }, CUT), true);

  /* 口径联动：「只看中坚」开关在**移出之前**不该套到这些干员头上 ——
     否则标准表里那一行会显示成「—」，与他当时确实在标准池里有记录相矛盾。
     ⚠️ 必须**按 CUT 重新算一份统计**：上面那份 `rows` 是按 `generatedAt` 算的，
        `upAll` 里混着 CUT 之后的卡池，硬套 CUT 会算出负数天数（第一次就踩到了）。 */
  const { map: mapAtCut } = computeStats({
    banners, categories, operatorByName: operators, operatorIndex, refDate: CUT, relDateOf,
    classicDateOf, excludeDateOf,
  });
  const rowAtCut = mapAtCut[one.name];
  const beforeMid = viewEndInfo(rowAtCut, 'up', CUT, true);
  const beforeStd = viewEndInfo(rowAtCut, 'up', CUT, false);
  check('口径：迁入之前，「只看中坚」不改变结果（退回标准口径）',
    JSON.stringify(beforeMid), JSON.stringify(beforeStd));
  check('口径：迁入之前那一行的天数不是负数（说明 upAll 没混进 CUT 之后的卡池）',
    beforeStd.days === null || beforeStd.days >= 0, true);
  /* 迁入之后（用与 rows 匹配的 refDate）才由中坚口径接管 */
  check('口径：迁入之后，「只看中坚」才接管（天数从迁入日起算或按中坚记录）',
    viewEndInfo(one, 'up', refDate, true).fromClassic
    || (viewEndInfo(one, 'up', refDate, true).days !== viewEndInfo(one, 'up', refDate, false).days), true);
}

/* ---------------- 时间重合 × 卡池：头像左下角的赭三角（UP 历史页） ----------------
   三段判定都在 src/lib/upHistory.js（皮肤 = 区间 ∩ 区间；密录 / 模组 = 推出日 ∈ 区间），
   这里**照站点的接线**把三个数据源喂进去跑一遍（接线 + 判定一起验），
   再钉住比例区间 —— 防「判定失效 → 全 true / 全 false」这种最坏情况。
   ⚠️ 2026-10-08 起「实装那次」（标记日 == 该干员实装日）**不标三角** →
   所以这里必须传**真实**的 `relDateOf`（传 null 那层压制根本走不到，会漏测），
   并在下面单独断言「实装标记的三个布尔全为 false」「不传实装日时三角数更多」。 */
/* ⚠️ extras 现在**按服分文件**：`skins_<srv>.json` / `memoirs_<srv>.json` / `modules_<srv>.json`。
   国服皮肤来自 PRTS（含复刻窗口），其余来自官方解包；先断言九个文件齐备。 */
const EXTRA_FILES = [
  'skins_sc', 'skins_en', 'skins_tc',
  'memoirs_sc', 'memoirs_en', 'memoirs_tc',
  'modules_sc', 'modules_en', 'modules_tc',
].map((f) => `${f}.json`);
check('九个 extras 文件都已产出（三服 × 皮肤/密录/模组）',
  EXTRA_FILES.every((f) => fs.existsSync(path.join(RES_DIR, f))), true);

const skinsFile = fs.existsSync(path.join(RES_DIR, 'skins_sc.json')) ? read('skins_sc.json') : null;
check('skins_sc.json 已产出', !!skinsFile, true);
if (skinsFile) {
  const skinList = skinsFile.skins || [];
  check('skins_sc.json：每套都有 scCharName / charId / name / onShelf / isCrossover',
    skinList.every((s) => s.scCharName && s.charId && s.name && Array.isArray(s.onShelf)
      && typeof s.isCrossover === 'boolean'), true);
  check('skins_sc.json：合作款数量 > 0', skinList.filter((s) => s.isCrossover).length > 0, true);

  const skinsByOperator = {};
  for (const s of skinList) (skinsByOperator[s.scCharName] ||= []).push(s);

  /* 密录 / 模组：同样只留**推出日期**（与 src/lib/loadData.js 同一口径） */
  const memFile = fs.existsSync(path.join(RES_DIR, 'memoirs_sc.json')) ? read('memoirs_sc.json') : null;
  const modFile = fs.existsSync(path.join(RES_DIR, 'modules_sc.json')) ? read('modules_sc.json') : null;
  check('memoirs_sc.json / modules_sc.json 已产出', !!memFile && !!modFile, true);
  const memoirsByOperator = {};
  for (const m of memFile?.memoirs || []) {
    const ds = (m.batches || []).map((b) => b.date).filter(Boolean);
    if (ds.length) (memoirsByOperator[m.scCharName] ||= []).push(...ds);
  }
  const modulesByOperator = {};
  for (const m of modFile?.modules || []) {
    if (m?.scCharName && m.date) (modulesByOperator[m.scCharName] ||= []).push(m.date);
  }

  const uhRows = computeUpHistory({
    banners,
    categories: BANNER_CATEGORIES,
    operatorByName: operators,
    server: 'sc',
    skinsByOperator,
    memoirsByOperator,
    modulesByOperator,
    /* ⚠️ 传**真实**的实装日取法（不是 `() => null`）—— 「实装那次不标三角」的压制
       就靠它，传 null 的话这块判定完全不会被走到。 */
    relDateOf,
    today: localToday(),
  });
  const allMarks = [...uhRows.six, ...uhRows.five].flatMap((r) => r.marks);
  const skinHit = allMarks.filter((m) => m.skinRelated).length;
  const onlySkin = allMarks.filter((m) => m.skinRelated && !m.memoirRelated && !m.moduleRelated).length;
  const onlyExtra = allMarks.filter((m) => !m.skinRelated && (m.memoirRelated || m.moduleRelated)).length;
  const both = skinHit - onlySkin;
  const triTotal = skinHit + onlyExtra;
  check('时间重合：三个布尔都在（skinRelated / memoirRelated / moduleRelated）',
    allMarks.every((m) => typeof m.skinRelated === 'boolean' && typeof m.memoirRelated === 'boolean'
      && typeof m.moduleRelated === 'boolean'), true);
  check('时间重合：三角总数（有皮肤或密录·模组）比例落在 5%~30%',
    triTotal / allMarks.length > 0.05 && triTotal / allMarks.length < 0.3, true);
  check('时间重合：有皮肤的 > 0（实心三角）', skinHit > 0, true);
  /* ⚠️「只有密录 / 模组」这一类**必须存在** —— 它是「空心三角」那半边的依据
     （实测 32 个；2026-10-08 起「实装那次」被压掉，之前是 96 个） */
  check('时间重合：只有密录 / 模组（无皮肤）的 > 0（空心三角）', onlyExtra > 0, true);
  check('时间重合：实心 + 空心 + 两种都有 = 三角总数',
    onlySkin + onlyExtra + both === triTotal, true);
  /* 「实装那次」不标三角（用户 2026-10-08 定）：判据是「标记的卡池开始日 == 该干员实装日」。
     这里**照同一条判据**独立复算一遍，验压制真的生效、且只压了实装那一次。 */
  const relDateOfOp = (name) => relDateOf(operators[name]);
  const releaseMarks = allMarks.filter((m) => relDateOfOp(m.operator) === m.date);
  check('实装那次：数据里确实存在「标记日 == 实装日」的标记（判据能命中）',
    releaseMarks.length > 0, true);
  check('实装那次：这些标记的三角布尔全部被压成 false',
    releaseMarks.every((m) => !m.skinRelated && !m.memoirRelated && !m.moduleRelated), true);
  /* 反向：不传实装日取法（`relDateOf` 为 null）时**不压制** —— 也就是「实装那次」在
     同一份数据下确实**本来**会算出三角（说明压制不是靠数据凑巧为 false 蒙对的）。 */
  const uhRelNull = computeUpHistory({
    banners,
    categories: BANNER_CATEGORIES,
    operatorByName: operators,
    skinsByOperator,
    memoirsByOperator,
    modulesByOperator,
    relDateOf: null,
    today: localToday(),
  });
  const triNull = [...uhRelNull.six, ...uhRelNull.five].flatMap((r) => r.marks)
    .filter((m) => m.skinRelated || m.memoirRelated || m.moduleRelated).length;
  check('实装那次：不传实装日时不压制 → 三角数比（传了实装日的）多',
    triNull > triTotal, true);
  /* 钉住「为什么压」的依据（这是文档里写明的口径，别让它随数据悄悄失真）：
     实装那次的三角**主要来自伴生密录 / 模组**，不是皮肤 —— 拿不压制的那一份复算。
     实测国服：会标 65 个里，「只有密录 / 模组」64 个、纯皮肤仅 1 个。 */
  const relNullMarks = [...uhRelNull.six, ...uhRelNull.five].flatMap((r) => r.marks)
    .filter((m) => relDateOfOp(m.operator) === m.date && (m.skinRelated || m.memoirRelated || m.moduleRelated));
  const relOnlyExtra = relNullMarks.filter((m) => !m.skinRelated
    && (m.memoirRelated || m.moduleRelated)).length;
  check('实装那次：被压的三角主要来自密录 / 模组（只皮肤的是少数）',
    relNullMarks.length > 0 && relOnlyExtra / relNullMarks.length > 0.8, true);
  /* 开服那批干员（实装日 = 2019-04-30）的**首条 UP 不是实装那次** → 三角照旧保留。
     取德克萨斯做锚（实测其首条 UP 2019-05-16 与皮肤窗口重合）。 */
  const texasRow = [...uhRows.six, ...uhRows.five].find((r) => r.name === '德克萨斯');
  check('实装那次：开服干员（首条 UP ≠ 实装日）的三角不被误伤（德克萨斯）',
    !!texasRow && texasRow.marks.some((m) => m.skinRelated || m.memoirRelated || m.moduleRelated), true);
  /* 降级：三个数据源都不传时必须**一个都不标**（线上 CDN 还没有这些文件时的情形） */
  const uhNoExtra = computeUpHistory({
    banners,
    categories: BANNER_CATEGORIES,
    operatorByName: operators,
    relDateOf: () => null,
    today: localToday(),
  });
  check('时间重合：不传三个数据源时一个都不标（降级正常）',
    [...uhNoExtra.six, ...uhNoExtra.five].flatMap((r) => r.marks)
      .every((m) => !m.skinRelated && !m.memoirRelated && !m.moduleRelated), true);
  /* ⚠️ 2026-10-06 起**三服都有 extras**（国服皮肤来自 PRTS，其余来自官方解包）→ 不再按服门控。
     所以这里反过来验：拿各服**自己的**那三个文件喂进去，**必须能算出非零三角标记** ——
     否则就是「文件产出了但接线没跟上」（门控没删干净、或文件名对不上）。 */
  for (const srv of ['en', 'tc']) {
    const srvMap = read(`banners_${srv}.json`);
    try {
      Object.assign(srvMap, read(`banners_cla_${srv}.json`).banners);
    } catch { /* 没有中坚文件 */ }
    try {
      Object.assign(srvMap, read(`banners_oth_${srv}.json`).banners);
    } catch { /* 没有其他寻访文件 */ }
    const srvSkins = {};
    for (const s of read(`skins_${srv}.json`).skins || []) (srvSkins[s.scCharName] ||= []).push(s);
    const srvMem = {};
    for (const m of read(`memoirs_${srv}.json`).memoirs || []) {
      const ds = (m.batches || []).map((x) => x.date).filter(Boolean);
      if (ds.length) (srvMem[m.scCharName] ||= []).push(...ds);
    }
    const srvMod = {};
    for (const m of read(`modules_${srv}.json`).modules || []) {
      if (m?.scCharName && m.date) (srvMod[m.scCharName] ||= []).push(m.date);
    }
    const uhOther = computeUpHistory({
      banners: Object.entries(srvMap).map(([id, b]) => ({ id, ...b })),
      categories: BANNER_CATEGORIES,
      operatorByName: operators,
      skinsByOperator: srvSkins,
      memoirsByOperator: srvMem,
      modulesByOperator: srvMod,
      /* 该服自己的实装日（压制「实装那次」要用，见上面国服那段） */
      relDateOf: (op) => (op ? op[`${srv}ReleaseDate`] || null : null),
      today: localToday(),
    });
    const srvMarks = [...uhOther.six, ...uhOther.five].flatMap((r) => r.marks);
    const triOther = srvMarks
      .filter((m) => m.skinRelated || m.memoirRelated || m.moduleRelated).length;
    check(`时间重合：${srv} 用**自己的** extras 能算出非零三角标记`, triOther > 0, true);
    /* 该服也要压掉「实装那次」—— 用该服自己的实装日判 */
    const srvRel = (name) => (operators[name] ? operators[name][`${srv}ReleaseDate`] || null : null);
    const srvReleaseMarks = srvMarks.filter((m) => srvRel(m.operator) === m.date);
    check(`实装那次：${srv} 的实装标记三角全被压掉`, srvReleaseMarks.length > 0
      && srvReleaseMarks.every((m) => !m.skinRelated && !m.memoirRelated && !m.moduleRelated), true);
  }
  console.log(`· 时间重合：标记 ${allMarks.length} 个 → 三角 ${triTotal} 个（实心·有皮肤 ${skinHit}`
    + ` 含「只皮肤」${onlySkin} / 空心·只密录模组 ${onlyExtra} / 两者都有 ${both}）`);
}

/* ---------------- 单六寻访：rerunKind / canRerun（2026-10-08 改为纯解包） ----------------
   资源仓库的 `fetch-data.mjs` 在**周五**（带 `--with-activities`）读官方解包，把
   **单六寻访的** `rerunKind`（首发 / 复刻 / 返场）与 `canRerun`（会不会复刻）写进
   `banners_sc.json`。判据见 `akGachaResource/scripts/lib/op-activity.mjs`：
     · `rerunKind`：解包 `gacha_table` 里**同名池的出现序号 + 距首发天数**
       （序号 0 → 首发；≥1 且 ≤180 天 → 返场；≥1 且 >180 天 → 复刻）；
     · `canRerun`：首发 && 最近活动（±14 天）是「支线故事(SS)」&& 不在例外表里。
   口径 / 实测见 akGachaDocs/resource/干员实装活动剧情线预研.md。

   ⚠️ 2026-10-08 起卡池的 `actType` / `actName` **两个字段已删除** ——
      所以「canRerun=true ⇒ actType==='支线故事'」这条交叉核对**做不了了**
      （真值来源只在解包里，站点仓库没有那份数据）→ 改为在**资源仓库**侧保证
      （`op-activity.mjs` 的 84/84 实测），这里只守下面这些**结构不变量**。
   ⚠️ `rerunKind` / `canRerun` 的**真值来源只有国服** → 下面全对 `sc` 断。
   en / tc 的这两个键是**从国服沿用**过去的，那边只验「沿用没丢字段」。 */
const scBanners = banners;
const scSingles = scBanners.filter((b) => b.type === 'single');
check('卡池所属活动：卡池已不再输出 actType / actName 两个旧字段',
  scBanners.filter((b) => 'actType' in b || 'actName' in b).length, 0);
check('单六寻访：都有 canRerun / rerunKind',
  scSingles.filter((b) => 'canRerun' in b && 'rerunKind' in b).length, scSingles.length);
check('单六寻访：非单六 / 联动寻访不带 canRerun（常驻轮换池谈复刻没意义）',
  scBanners.filter((b) => b.type !== 'single' && b.type !== 'collab' && 'canRerun' in b).length, 0);
/* 联动寻访（其他寻访大类）**必须带** canRerun=false，rerunKind 只有首发 / 复刻。 */
const scCollabs = scBanners.filter((b) => b.type === 'collab');
check('联动寻访：canRerun 全部为 false', scCollabs.every((b) => b.canRerun === false), true);
check('联动寻访：rerunKind 只有首发 / 复刻',
  scCollabs.every((b) => ['首发', '复刻'].includes(b.rerunKind)), true);
/* ⚠️ **允许 `null`**：非周五那几轮 CI **不读解包表**，新池的 rerunKind 只能等下周五补上
   （`fetch-data.mjs` 会打印「N 个新池暂缺 rerunKind（下周五补上）」）。
   2026-10-10（周六）新上的「海渊巡游」正是这种 —— 不能因为它是 null 就判红。 */
check('单六寻访：rerunKind 取值合法（新池暂缺 = null，下周五补上）',
  scSingles.every((b) => b.rerunKind === null || ['首发', '复刻', '返场'].includes(b.rerunKind)), true);
/* 反向收紧：null **只允许落在「快照日前后一周内开的新池」上** ——
   补上它的下一次带解包的运行最多晚 7 天（周五），所以老池要是变 null，就是回填逻辑坏了。 */
{
  const pending = scSingles.filter((b) => b.rerunKind === null);
  const snap = meta.generatedAt;
  check('单六寻访：rerunKind 为空的只可能是刚开的新池（老池变空 = 回填丢了）',
    pending.every((b) => Math.abs(diffDays(b.startDate, snap)) <= 7), true);
  if (pending.length) {
    console.log(`· 单六寻访：${pending.length} 个新池暂缺 rerunKind（${pending.map((b) => b.scName).join('、')}）`
      + `—— 等下一次带官方解包的运行补上`);
  }
}
/* ⭐ 核心不变量：**canRerun=true 的池必须都是「首发」**（复刻 / 返场都算已再上架、不再有下一次）。 */
check('单六寻访：canRerun=true 的池都是「首发」池',
  scSingles.filter((b) => b.canRerun).every((b) => b.rerunKind === '首发'), true);
/* ⭐ 反向：**非首发的池 must 恒 false**（防止哪天误判成可复刻）。 */
check('单六寻访：rerunKind ≠ 首发 的池 canRerun 恒 false',
  scSingles.filter((b) => b.rerunKind !== '首发').every((b) => b.canRerun === false), true);
/* ⭐ 「首发」池里 canRerun 两个取值都要有 —— 否则说明判定塌成一边（全 true / 全 false）。
   实测：首发 59 个里 canRerun=true 的 26 个、false 的 33 个。 */
{
  const firsts = scSingles.filter((b) => b.rerunKind === '首发');
  const firstTrue = firsts.filter((b) => b.canRerun).length;
  check('单六寻访：首发池里 canRerun 有 true 也有 false（防判定塌成一边）',
    firstTrue > 0 && firstTrue < firsts.length, true);
  check('单六寻访：canRerun=true 的数量落在 10~45（防判定失效 → 全 true / 全 false）',
    firstTrue >= 10 && firstTrue <= 45, true);
  /* ⚠️ 已知反例（`CAN_RERUN_EXCEPTIONS`）：
     深夏的守夜人 / 久铸尘铁 / 银灰色的荣耀 —— 最近活动是 SS 但**实际从未复刻过**。
     它们都是**首发**池，且 canRerun 必须是 false。 */
  const exceptions = ['深夏的守夜人', '久铸尘铁', '银灰色的荣耀'];
  const excInData = scSingles.filter((b) => exceptions.includes(b.scName));
  check('单六寻访：三个已知反例（深夏的守夜人 / 久铸尘铁 / 银灰色的荣耀）都在且 canRerun=false',
    excInData.length === 3 && excInData.every((b) => b.canRerun === false && b.rerunKind === '首发'), true);
}
/* ⭐ 结构黄金值：首发 59 / 返场 2 / 复刻 23（新干员入库会变，但这三个数变化很慢）。
   只锁「首发」与「非首发」的总数，避免把每一期都写死。
   ⚠️ 分布只统计**取到值**的那些；`null`（新池暂缺，见上面那条）不进这个比对。
{
  const kindCount = {};
  for (const b of scSingles) kindCount[b.rerunKind] = (kindCount[b.rerunKind] || 0) + 1;
  check('单六寻访：rerunKind 分布 = 首发 59 / 返场 2 / 复刻 23',
    `${kindCount['首发'] ?? 0}/${kindCount['返场'] ?? 0}/${kindCount['复刻'] ?? 0}`, '59/2/23');
}
const crTrue = scSingles.filter((b) => b.canRerun).length;
console.log(`· 单六寻访：${scSingles.length} 个（首发 ${scSingles.filter((b) => b.rerunKind === '首发').length}`
  + ` / 返场 ${scSingles.filter((b) => b.rerunKind === '返场').length}`
  + ` / 复刻 ${scSingles.filter((b) => b.rerunKind === '复刻').length}），canRerun=true 的 ${crTrue} 个`);

/* en / tc 的两个键是**从国服沿用**过去的（见本段开头的注释）→ 只验「沿用没丢字段」。
   取值正确性由国服那段保证（它才是真值来源）；且解包只有一套池序列，按各服重算没有意义。 */
for (const [srv, label] of [['en', '国际服'], ['tc', '繁中服']]) {
  const file = `banners_${srv}.json`;
  if (!fs.existsSync(path.join(RES_DIR, file))) continue;
  const list = Object.values(read(file));
  const singles = list.filter((b) => b.type === 'single');
  check(`卡池所属活动：${label}已不再输出 actType / actName`,
    list.filter((b) => 'actType' in b || 'actName' in b).length, 0);
  check(`单六寻访：${label}单六寻访都带 canRerun / rerunKind`,
    singles.filter((b) => 'canRerun' in b && 'rerunKind' in b).length, singles.length);
  check(`单六寻访：${label}非单六寻访不带 canRerun`,
    list.filter((b) => b.type !== 'single' && 'canRerun' in b).length, 0);
  check(`单六寻访：${label}rerunKind 取值合法`,
    singles.every((b) => ['首发', '复刻', '返场'].includes(b.rerunKind)), true);
  check(`单六寻访：${label}canRerun=true 的池都是「首发」`,
    singles.filter((b) => b.canRerun).every((b) => b.rerunKind === '首发'), true);
}

/* ---------------- 跨服卡池对比（/cross-server，2026-11-04） ----------------
   口径见 src/lib/crossServer.js 的文件头。分两层：
   ① **fixture**（手造三服数据）钉死「符号 / 配对 / 名单比对 / 上下界」这些真实数据测不出来的东西；
   ② **真实数据**只验不变量与抽样（行数会随数据更新变，一律用 `>=` 或与独立算法对撞）。 */
{
  /** 造一个卡池对象（`six` / `five` 传名字，charId 由名字派生，方便按集合比） */
  const mk = (name, type, startDate, six = [], five = [], extra = {}) => ({
    scName: name,
    type,
    startDate,
    endDate: startDate,
    upOperators: [
      ...six.map((n) => ({ scCharName: n, charId: `c_${n}`, rarity: 6, isLimited: false, isShop: false })),
      ...five.map((n) => ({ scCharName: n, charId: `c_${n}`, rarity: 5, isLimited: false, isShop: false })),
    ],
    ...extra,
  });

  /* 三服的 id 故意**完全不同**（真实数据里也是零交集）→ 证明配对只看名字 */
  const FIX = {
    sc: {
      x1: mk('P1', 'joint', '2026-01-10', ['甲', '乙'], ['丙']),
      x2: mk('P2', 'joint', '2026-03-01', ['丁'], []),
      x3: mk('复刻池 复刻', 'single', '2026-02-10', ['庚'], ['辛'], { rerunKind: '复刻' }),
      x4: mk('P3', 'joint', '2027-01-01', ['癸'], []),           // 只有国服、且晚于所有两服行
      x5: mk('常驻标准寻访99', 'double', '2026-01-01', ['戊'], []),
      x6: mk('返场池 返场', 'single', '2026-02-01', ['己'], [], { rerunKind: '返场' }),
    },
    en: {
      y1: mk('P1', 'joint', '2026-01-13', ['乙', '甲'], ['丙']),  // 6★ **顺序不同、集合相同**
      y2: mk('P2', 'joint', '2026-02-26', ['丁', '戊'], []),      // 早 3 天 + 6★ 名单不同
      y3: mk('复刻池 复刻', 'single', '2026-03-10', ['庚'], ['壬']), // 6★ 同、5★ 不同
    },
    tc: {
      z1: mk('P1', 'joint', '2026-01-20', ['甲', '乙'], ['丙']),
    },
  };
  const FIX_ROWS = buildCrossEntries(FIX);
  const fixOf = (n) => FIX_ROWS.find((r) => r.name === n);

  check('跨服：排除常驻标准 / 常驻中坚（都是「编号各服独立」的周更池）',
    `${isCrossEligible({ type: 'double' })}|${isCrossEligible({ type: 'classic' })}`, 'false|false');
  check('跨服：单六寻访只排「返场」，**复刻照收**',
    `${isCrossEligible({ type: 'single', rerunKind: '返场' })}|${isCrossEligible({ type: 'single', rerunKind: '复刻' })}`,
    'false|true');
  check('跨服：按名字配对（三服 id 完全不同也能配上）', FIX_ROWS.map((r) => r.name).sort().join(','),
    'P1,P2,P3,复刻池 复刻');
  check('跨服：被排除的两类不进表（返场 / 常驻标准）',
    FIX_ROWS.some((r) => r.name.includes('返场') || r.name.includes('常驻标准')), false);

  check('跨服：时间差 = 后者减前者（EN 晚 3 天 → +3）', fixOf('P1').gapEnSc, 3);
  check('跨服：TC 减 SC（晚 10 天 → +10）', fixOf('P1').gapTcSc, 10);
  check('跨服：TC 减 EN（晚 7 天 → +7）', fixOf('P1').gapTcEn, 7);
  /* ⚠️ 真实数据里外服**恒晚于**国服，所以「负数」只有这条 fixture 测得到 —— 它就是
     `diffDays(en, sc)` 写没写反的唯一防线（写反了整列符号全错、页面照样好看）。 */
  check('跨服：EN 更早 3 天 → **保留负号** -3', fixOf('P2').gapEnSc, -3);
  check('跨服：缺那一服 → 日期与相关差值都是 null',
    `${fixOf('P3').enStart}|${fixOf('P3').gapEnSc}|${fixOf('P3').gapTcEn}`, 'null|null|null');

  check('跨服：6★ 集合相同（只是顺序不同）→ 判为一致（按钮不换色）', fixOf('P1').up6Same, true);
  check('跨服：6★ 集合不同 → 判为不一致（按钮换色）', fixOf('P2').up6Same, false);
  check('跨服：只差 5★ → 6★ 仍算一致（换色只看 6★），但 up5Same 记下来',
    `${fixOf('复刻池 复刻').up6Same}|${fixOf('复刻池 复刻').up5Same}`, 'true|false');
  check('跨服：只有 1 服 → up6Same 无从比较（null，按钮不换色）', fixOf('P3').up6Same, null);

  const fixBounds = crossBounds(FIX_ROWS);
  check('跨服：日期下界 = 有国服日期的最早那期', fixBounds.min, '2026-01-10');
  check('跨服：日期上界只认「至少两服有数据」的行（单服行 P3 在 2027 也不抬高上界）',
    fixBounds.max, '2026-03-01');

  const fixRows = (f = {}, sort = {}) => crossRows(FIX_ROWS, { ...emptyCrossFilters(), ...f }, sort);
  /* P1 / P2 / P3 都是 joint（P3 只有国服，但它也是 joint） */
  check('跨服筛选：按类型（白名单外的类型筛出来是空）',
    `${fixRows({ types: ['joint'] }).length}|${fixRows({ types: ['double'] }).length}`, '3|0');
  check('跨服筛选：按国服开始日期（闭区间）',
    fixRows({ from: '2026-03-01', to: '2026-03-01' }).map((r) => r.name).join(','), 'P2');
  check('跨服筛选：按 UP 干员（任意一服命中即保留）',
    fixRows({ ops: ['丙'] }).map((r) => r.name).join(','), 'P1');
  /* -3（P2，EN 更早）排在 3（P1）与 28（复刻池）前面；P3 没有 EN → null 恒末尾 */
  check('跨服排序：差值按**数值**比（-3 在 +3 前面），空值恒末尾',
    fixRows({}, { key: 'gapEnSc', dir: 'asc' }).map((r) => r.gapEnSc).join(','), '-3,3,28,');
  check('跨服排序：默认按国服开始日期倒序',
    fixRows({}, { key: 'scStart', dir: 'desc' }).map((r) => r.scStart).join(','),
    '2027-01-01,2026-03-01,2026-02-10,2026-01-10');
  check('跨服排序：点日期 / 差值列首点降序，文本列首点升序',
    `${nextCrossSort({ key: 'scStart', dir: 'desc' }, 'gapEnSc').dir}|${nextCrossSort(null, 'name').dir}`,
    'desc|asc');
  check('跨服：筛选/排序返回新数组，**不动入参**（否则会改写 Pinia 缓存的 crossEntries）',
    (() => { const before = FIX_ROWS.map((r) => r.name).join(','); fixRows({}, { key: 'name' }); return before === FIX_ROWS.map((r) => r.name).join(','); })(),
    true);

  /* ---- 自定义卡池（2026-11-27 用户加）：开关「计入统计」开着时由 store 传进来 ----
     配对键 = 去掉 `自定义_` 前缀的名字；同服同名时**正式数据优先**（自设只补缺）。 */
  const FIX_CUSTOM = {
    sc: [
      mk('自定义_P1', 'joint', '2026-01-11', ['甲', '乙'], ['丙'], { custom: true }),   // 同服同名 → 不许覆盖正式 P1
      mk('自定义_新池', 'joint', '2026-05-01', ['子'], [], { custom: true }),           // 只有自设的一期 → 照样成行
      mk('自定义_常驻标准寻访99', 'double', '2026-01-02', ['戊'], [], { custom: true }), // 常驻两类仍排除
      mk('自定义_返场池 返场', 'single', '2026-02-02', ['己'], [], { custom: true, rerunKind: '返场' }),
    ],
    en: [],
    tc: [
      mk('自定义_P2', 'joint', '2026-02-27', ['丁', '戊'], [], { custom: true }),          // 补上 tc 缺的 P2
      mk('自定义_复刻池 复刻', 'single', '2026-03-12', ['庚'], [], { custom: true }),      // 带后缀的名字也能对上
    ],
  };
  const CUSTOM_ROWS = buildCrossEntries(FIX, FIX_CUSTOM);
  const customOf = (n) => CUSTOM_ROWS.find((r) => r.name === n);
  check('跨服（自定义）：开关关着（不传第二参）→ 行与以前一字不差',
    buildCrossEntries(FIX).map((r) => r.name).sort().join(','), 'P1,P2,P3,复刻池 复刻');
  check('跨服（自定义）：按去掉 `自定义_` 前缀的名字配对（不另起一行）',
    CUSTOM_ROWS.map((r) => r.name).sort().join(','), 'P1,P2,P3,复刻池 复刻,新池');
  check('跨服（自定义）：自设补上那一服缺的数据（tc 的 P2）',
    `${customOf('P2').servers.join(',')}|${customOf('P2').gapTcSc}|${customOf('P2').gapTcEn}`,
    'sc,en,tc|-2|1');
  check('跨服（自定义）：同服同名 → 正式数据优先（自设不覆盖已公布的 P1）',
    `${customOf('P1').scStart}|${customOf('P1').banners.sc.scName}`, '2026-01-10|P1');
  check('跨服（自定义）：只有自设的那一期照样成行（单服、名字不带前缀）',
    `${customOf('新池').servers.join(',')}|${customOf('新池').scStart}`, 'sc|2026-05-01');
  check('跨服（自定义）：常驻两类 / 单六返场对自设同样排除',
    CUSTOM_ROWS.some((r) => r.name.includes('常驻标准') || r.name.includes('返场')), false);
  check('跨服（自定义）：行名不残留 `自定义_` 前缀',
    CUSTOM_ROWS.every((r) => !r.name.startsWith('自定义_')), true);
  check('跨服（自定义）：单服自设行不抬高日期上界',
    crossBounds(CUSTOM_ROWS).max, '2026-03-01');
  /* 2026-11-27 用户定：自设的**国服**行配不上外服同名池时，仍算「仅国服存在」——
     归 `showScOnly` 管；配上外服的才是普通多服行。 */
  const customFiltered = crossRows(CUSTOM_ROWS,
    { ...emptyCrossFilters(), from: '2026-01-10', to: '2026-03-01' });
  check('跨服（自定义）：国服独有（没配上外服）→ 仍算「仅国服存在」，默认被上界切掉',
    customFiltered.some((r) => r.name === '新池'), false);
  check('跨服（自定义）：勾上 showScOnly 后，国服独有的自设行才补进来',
    crossRows(CUSTOM_ROWS, { ...emptyCrossFilters(), from: '2026-01-10', to: '2026-03-01', showScOnly: true })
      .some((r) => r.name === '新池'), true);
  check('跨服（自定义）：与外服配上之后就是普通多服行（不受 SC-only 规则影响）',
    `${customFiltered.some((r) => r.name === 'P2')}|`
      + `${customFiltered.find((r) => r.name === 'P2')?.servers.length}`, 'true|3');
  check('跨服（自定义）：自设行仍受下界 / 类型 / UP 干员筛选约束',
    `${crossRows(CUSTOM_ROWS, { ...emptyCrossFilters(), from: '2026-06-01' }).some((r) => r.name === '新池')}|`
      + `${crossRows(CUSTOM_ROWS, { ...emptyCrossFilters(), types: ['single'] }).some((r) => r.name === '新池')}|`
      + `${crossRows(CUSTOM_ROWS, { ...emptyCrossFilters(), ops: ['子'] }).map((r) => r.name).join(',')}`,
    'false|false|新池');
  /* 2026-11-27 用户实测的 bug：国服独有那期（如联合行动22）原本靠 showScOnly 显示，
     给繁中服补上自设后变成两服行 → 又被 `to` 上界切掉，表现是「补完就消失」。 */
  const PAIR_ROWS = buildCrossEntries(FIX, {
    ...FIX_CUSTOM,
    tc: [...FIX_CUSTOM.tc, mk('自定义_P3', 'joint', '2026-12-20', ['癸'], [], { custom: true })],
  });
  const pairFiltered = crossRows(PAIR_ROWS, { ...emptyCrossFilters(), from: '2026-01-10', to: '2026-03-01' });
  check('跨服（自定义）：国服独有那期补上外服自设后**不再被上界切掉**（联合行动22 那类）',
    `${pairFiltered.some((r) => r.name === 'P3')}|${pairFiltered.find((r) => r.name === 'P3')?.servers.join(',')}`,
    'true|sc,tc');
  check('跨服（自定义）：对照组 —— 没补外服时它确实被上界切掉',
    crossRows(CUSTOM_ROWS, { ...emptyCrossFilters(), from: '2026-01-10', to: '2026-03-01' })
      .some((r) => r.name === 'P3'), false);

  /* ---- 真实数据：不变量 + 抽样（不写死会随数据变的数字） ---- */
  const crossByServer = {};
  for (const srv of CROSS_SERVERS) {
    const main = read(`banners_${srv}.json`);
    const claFile = `banners_cla_${srv}.json`;
    const cla = fs.existsSync(path.join(RES_DIR, claFile)) ? (read(claFile).banners || {}) : {};
    const othFile = `banners_oth_${srv}.json`;
    const oth = fs.existsSync(path.join(RES_DIR, othFile)) ? (read(othFile).banners || {}) : {};
    crossByServer[srv] = { ...main, ...cla, ...oth };
  }
  const realEntries = buildCrossEntries(crossByServer);
  const realBounds = crossBounds(realEntries);
  const realIds = (srv) => new Set(Object.keys(crossByServer[srv]));

  const pairShare = (a, b) => [...realIds(a)].filter((x) => realIds(b).has(x)).length;
  check('跨服（真实数据）：三服卡池 id **零交集**（所以绝不能用 id 配对）',
    `${pairShare('sc', 'en') + pairShare('sc', 'tc') + pairShare('en', 'tc')}`, '0');
  check('跨服（真实数据）：配对行数 > 150', realEntries.length > 150, true);
  check('跨服（真实数据）：名字唯一（单服内零重名 → 名字可当配对键）',
    new Set(realEntries.map((r) => r.name)).size, realEntries.length);
  check('跨服（真实数据）：每行 1~3 个服',
    realEntries.every((r) => r.servers.length >= 1 && r.servers.length <= 3), true);
  check('跨服（真实数据）：类型都在白名单内',
    realEntries.every((r) => CROSS_ALLOWED_TYPES.includes(r.type)), true);
  check('跨服（真实数据）：没有常驻两类 / 单六返场',
    realEntries.every((r) => r.type !== 'double' && r.type !== 'classic'
      && !Object.values(r.banners).some((b) => b?.rerunKind === '返场')), true);
  check('跨服（真实数据）：列头服名与 metadata 的 label 一致',
    CROSS_SERVERS.map((s) => `${CROSS_SERVER_LABELS[s]}=${(meta.servers || []).find((x) => x.id === s)?.label}`).join(','),
    CROSS_SERVERS.map((s) => `${CROSS_SERVER_LABELS[s]}=${CROSS_SERVER_LABELS[s]}`).join(','));
  check('跨服（真实数据）：上界那一期确实「至少有两服」',
    realEntries.some((r) => r.servers.length >= 2 && r.scStart === realBounds.max), true);
  check('跨服（真实数据）：没有两服行比上界更晚（单服行不受此限）',
    realEntries.every((r) => r.servers.length < 2 || !r.scStart || r.scStart <= realBounds.max), true);

  /* ---- 「差异对比」标记（2026-11-04 用户加）：国服 vs 指定服的**对称差集** ---- */
  check('跨服差异：能选的就两服（国际服 / 繁中服，不含国服）',
    CROSS_DIFF_SERVERS.join(','), 'en,tc');
  check('跨服差异：名单完全一致 → 空集合（不标任何干员）',
    [...upDiffNames(fixOf('P1'), 'en')].length, 0);
  check('跨服差异：一边多一个 → 只标那一个（国服有、对方没有的不算重复）',
    [...upDiffNames(fixOf('P2'), 'en')].join(','), '戊');
  check('跨服差异：两边各换一个 → 两个都标（对称差集）',
    [...upDiffNames(fixOf('复刻池 复刻'), 'en')].sort().join(','), '壬,辛');
  check('跨服差异：对方没有这一期 → 国服全体都算差异',
    [...upDiffNames(fixOf('P3'), 'en')].join(','), '癸');
  check('跨服差异：传国服 / 空 → 空集合（对比永远是「国服 vs 某一服」）',
    `${upDiffNames(fixOf('P2'), 'sc').size}|${upDiffNames(fixOf('P2'), null).size}`, '0|0');
  check('跨服差异：不改动入参（只读 row）',
    (() => { const before = JSON.stringify(fixOf('P2')); upDiffNames(fixOf('P2'), 'en'); return before === JSON.stringify(fixOf('P2')); })(),
    true);
  /* 真实数据：那几类「编号各服自己排」的池子必然有差异 */
  /* ⚠️ 这里用 `realEntries.find` 而不是下面才定义的 `realOf` —— 本块插在它前面 */
  check('跨服差异（真实数据抽样）：定向甄选1 国服 vs 国际服有差异',
    upDiffNames(realEntries.find((r) => r.name === '定向甄选1'), 'en').size > 0, true);

  const realOf = (n) => realEntries.find((r) => r.name === n);
  const first = realOf('银灰色的荣耀');
  check('跨服（真实数据抽样）：银灰色的荣耀 三服日期与 EN-SC 差值',
    first && `${first.scStart}|${first.enStart}|${first.gapEnSc}`,
    first && `${first.scStart}|${first.enStart}|${diffDays(first.enStart, first.scStart)}`);
  check('跨服（真实数据抽样）：定向甄选1 三服 6★ 名单不一致（编号池各服自己排）',
    realOf('定向甄选1')?.up6Same, false);
  /* ⚠️ 别绑死具体某一期 —— 2026-11-13 繁中服也上「定向甄选7」了，写死池名的断言当场失效。
     改成扫全量找一个「缺繁中服」的行来验：缺的那一服必须是 null，脚本不许去猜日期。 */
  {
    const short = realEntries.find((r) => r.servers.length === 2)
      || realEntries.find((r) => !r.servers.includes('tc') && r.servers.length < 3);
    check('跨服（真实数据抽样）：缺繁中服的行 tcStart / gapTcSc 都是 null（不猜日期）',
      !!short && short.tcStart === null && short.gapTcSc === null, true);
  }

  const realDefault = crossRows(
    realEntries,
    { ...emptyCrossFilters(), from: realBounds.min, to: realBounds.max },
    { key: 'scStart', dir: 'desc' },
  );
  check('跨服：默认日期范围内仍有 150 期以上', realDefault.length >= 150, true);
  /* 会随数据变的数字只打印、不判红（expected = null 时脚本只打一行「· 标签: 值」） */
  check('跨服（仅打印）：配对 / 默认范围 / 三服齐全 / 6★ 不一致',
    `${realEntries.length} / ${realDefault.length} / ${realDefault.filter((r) => r.servers.length === 3).length}`
    + ` / ${realDefault.filter((r) => r.up6Same === false).length} · 上界 ${realBounds.max}`
    + ` · 负差 ${realEntries.filter((r) => [r.gapEnSc, r.gapTcSc, r.gapTcEn].some((g) => g !== null && g < 0)).length} 行`,
    null);
}

/* ---------------- upOperators 的**统一排序**（2026-11-04 用户定） ----------------
   口径实现在 `src/lib/bannerOps.js`（站点侧唯一一份，自定义卡池保存时也用它在 `customBanners.js` 里）。

   ⚠️ 与资源仓库 `akGachaResource/scripts/lib/banner-ops.mjs` 是**两份独立实现**，
      互为对撞：这里拿站点那份去重排爬虫产出的数据，两者不一致就红 ——
      哪天只改了一边、或哪侧的接线漏了，立刻暴露。
   ⚠️ 别在这里再写第三份内联实现（2026-11-04 第一版是内联的，接自设时合并成一份）。 */
{
  const releaseOf = (op) => (op?.charId ? rawOperators[op.charId]?.scReleaseDate ?? null : null);

  /* ⚠️ 2026-11-13：复刻池的首发组要沿用**同系列首发池**（爬虫侧已改），所以对撞前先用站点那份
     `resortSeriesBanners()` 把克隆体归位一次 —— 对撞的是「整份口径」而不是单个 `sortUpOperators`。
     **必须克隆**：原地改 `banners` 会污染后面那几条黄金样本断言（它们看的是真实产出顺序）。 */
  const cloned = banners.map((b) => ({ ...b, upOperators: [...(b.upOperators || [])] }));
  resortSeriesBanners(cloned, { releaseOf });

  const orderKey = (b) => (b.upOperators || []).map((o) => o.scCharName).join('|');
  const badOrder = banners
    .map((b, i) => [b, orderKey(b) === orderKey(cloned[i]) ? -1 : 0])
    .filter(([, i]) => i >= 0);
  check('干员排序：全部卡池（含中坚）的顺序 = 站点侧口径排出来的（星级 → 顺位 → 实装日 → charId；复刻池按系列首发组）',
    badOrder.length
      ? `${badOrder.length} 个不一致，首个：${badOrder[0][0].scName}`
      : 0,
    0);

  const namesOf = (n) => (banners.find((b) => b.scName === n)?.upOperators || [])
    .map((o) => o.scCharName).join(' → ');

  /* 黄金样本：正好覆盖四条规则 */
  check('干员排序：限定寻访「海蚀」= 限定 6★ → 标准 6★ → 5★',
    namesOf('海蚀'), '归溟幽灵鲨 → 艾丽妮 → 掠风');
  check('干员排序：单六「永不落幕·复刻」两个五星**按首发时的情况**（蒂比在前，阿兰娜在后）',
    namesOf('永不落幕·复刻'), '酒神 → 蒂比 → 阿兰娜');
  check('干员排序：「常驻标准寻访196」进店在前，组内按实装日',
    namesOf('常驻标准寻访196'), '妮芙 → 怒潮凛冬 → 波卜 → 玫拉 → 雪猎');
  check('干员排序：「常驻中坚寻访77」进店在前（6★ / 5★ 各一位）',
    namesOf('常驻中坚寻访77'), '阿 → 莫斯提马 → 普罗旺斯 → 红 → 月禾');

  /* 三服必须排出同一个顺序（脚本各写各的，共用一份口径） */
  for (const srv of ['en', 'tc']) {
    const rows = Object.values(read(`banners_${srv}.json`));
    const one = rows.find((b) => b.scName === '海蚀');
    check(`干员排序：${srv} 服务器同一期排出来与国服一致`,
      (one?.upOperators || []).map((o) => o.scCharName).join(' → '),
      '归溟幽灵鲨 → 艾丽妮 → 掠风');
  }

  /* ---- 自定义卡池：保存时也按同一口径重排（用户 2026-11-04 追加） ----
     ⚠️ 输入是**故意打乱**的（表单里填的顺序就是干员被选中的顺序），
        所以这里能抓到「保存时没排」或「排错了」。 */
  const cidOf = (n) => operators[n]?.charId ?? null;
  const relOf = (n) => operators[n]?.scReleaseDate ?? null;

  const cDouble = formToEntry({
    scName: '', type: 'double', startDate: '2026-12-03', server: 'sc',
    star6: ['怒潮凛冬', '妮芙'], star5: ['雪猎', '波卜', '玫拉'],
    shop: ['波卜', '妮芙'],
  }, cidOf, relOf);
  check('自定义卡池：保存时重排（进店在前、组内按实装日）',
    cDouble.upOperators.map((o) => o.scCharName).join(' → '),
    '妮芙 → 怒潮凛冬 → 波卜 → 玫拉 → 雪猎');

  const cSingle = formToEntry({
    scName: '', type: 'single', startDate: '2026-12-03', server: 'sc', rerunKind: '复刻',
    star6: ['酒神'], star5: ['阿兰娜', '蒂比'], shop: [],
  }, cidOf, relOf);
  check('自定义卡池：单六按「首发时的情况」排（蒂比在阿兰娜前）',
    cSingle.upOperators.map((o) => o.scCharName).join(' → '),
    '酒神 → 蒂比 → 阿兰娜');

  /* 老条目 / 导入的 JSON 是旧顺序 → `toEntry()` 归一化时要顺手排好 */
  const legacy = toEntry({
    scName: '自定义_旧顺序', type: 'classic', startDate: '2026-12-03', server: 'sc',
    upOperators: [
      { scCharName: '月禾', charId: 'char_343_tknogi', rarity: 5, isLimited: false, isShop: false },
      { scCharName: '莫斯提马', charId: 'char_213_mostma', rarity: 6, isLimited: false, isShop: false },
      { scCharName: '红', charId: 'char_144_red', rarity: 5, isLimited: false, isShop: false },
      { scCharName: '阿', charId: 'char_225_haak', rarity: 6, isLimited: false, isShop: true },
    ],
  }, cidOf, { releaseOf: relOf });
  check('自定义卡池：老条目 / 导入的乱序也会被 toEntry 排好',
    legacy.upOperators.map((o) => o.scCharName).join(' → '),
    '阿 → 莫斯提马 → 红 → 月禾');

  /* 幂等：排过的再排一次不变（`loadEntries` 每次加载都排一遍，必须稳定） */
  const twice = sortUpOperators(
    sortUpOperators(cDouble.upOperators, { type: 'double', releaseOf }), { type: 'double', releaseOf },
  );
  check('自定义卡池：排序幂等（加载时反复排不会抖动）',
    twice.map((o) => o.scCharName).join(','),
    cDouble.upOperators.map((o) => o.scCharName).join(','));
}

// ---- 输出 ----
let bad = 0;
for (const r of results) {
  if (r.expected === null) { console.log(`· ${r.label}: ${r.actual}`); continue; }
  if (!r.ok) bad += 1;
  console.log(`${r.ok ? '✓' : '✗'} ${r.label}: ${r.actual}${r.ok ? '' : ` （期望 ${r.expected}）`}`);
}
if (diffs.length) {
  console.log('\n差异明细：');
  for (const d of diffs) console.log('  - ' + d);
}
console.log(
  hasProto
    ? `\n逐格核对：${cellTotal - cellDiff}/${cellTotal} 格一致`
    : '',
);
console.log(bad ? `\n✗ 有 ${bad} 项不一致` : '\n✓ 数据层核对通过');
process.exit(bad ? 1 : 0);
