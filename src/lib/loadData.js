/**
 * 运行时加载静态 JSON（卡池 / 干员数据）。
 *
 * 数据的**真身在独立资源仓库** `../akGachaResource/data`（远程 github.com/Yjun233/akGachaResource），
 * 本仓库里没有副本。**dev 默认读本地**（`public/data`，指向资源仓库的目录联接）；
 * `VITE_RESOURCE=cdn` 才让 dev 走 CDN；**build 一律走 CDN**。切换逻辑见 `resource.js`。
 * ⚠️ 除 `metadata.json` 外，每个数据文件的 URL 都挂一个 `?v=<版本号>`（= metadata 里六个数据
 *    更新日，见下面的 `versionOf`）—— 用来把浏览器的 **7 天缓存**按版本隔开，先取 metadata
 *    再取其余，原因见 `resource.js` 里 `setDataVersion` 的长注释。
 *   metadata.json          站点元信息 + 服务器列表
 *   operators.json         干员表（各服共用，靠 *ReleaseDate 区分实装日）
 *   skins_<server>.json    干员时装（**可选**）—— 国服来自 PRTS（含**复刻窗口**），
 *                          en / tw 来自官方解包（只有首发日，窗口 = 首发日 + 14 天）
 *   memoirs_<server>.json  干员密录（**可选**，三服都来自官方解包）
 *   modules_<server>.json  干员模组（**可选**，三服都来自官方解包）
 *   卡池类型 → 大类：见 `constants.js` 的 `BANNER_CATEGORIES`（不再用 JSON 数据文件）
 *   banners_<server>.json  各服卡池表（**不含中坚**）
 *   banners_cla_<server>.json  中坚系列（常驻中坚寻访 + 中坚甄选，**可选**）
 *                              —— 来自官方解包数据，单独一个文件，加载后合并进上面那份
 *   banners_oth_<server>.json  其他寻访（联动 / 跨年欢庆，**可选**）
 *                              —— 同样来自官方解包数据，**不填干员**，加载后合并
 *   banners_custom_<server>.json  **网站自定义卡池**（资源仓库每天 22:53 从金山表格同步）
 *                              —— 单独的「中间优先级」一层，见下面的说明；
 *                              2026-12-18 起**总是**产出（空数据也是一个空壳文件）
 *   metadata.cla              中坚系列的元信息（按服 `{ generatedAt, count }`），左栏展示用
 *   metadata.oth              其他寻访的元信息（同样按服），用于缓存版本号
 *   metadata.custom           网站自定义卡池的元信息（同样按服），用于缓存版本号
 *   metadata.predictions      干员 UP 预测的版本信息（`{ asOf, modelVersion }`），
 *                             同样进缓存版本号 —— 预测每天重算，「数据没动、只换了模型」
 *                             时也要让浏览器换文件（2026-12-18 加）
 *   predictions_<server>.json 干员 UP 预测的**产物**（每干员一条），当前站点暂未消费
 *
 * 另外还读**浏览器本地自设**的自定义卡池（`lib/customBanners.js`，不是 JSON 文件）——
 * 与 **正式数据 + 网站自定义卡池**去重后按服拆好交给 store；「进不进统计/图表」由 store 的
 * 全局开关决定。⭐ 优先级：**正式数据 > 网站自定义卡池 > 本地自定义卡池**（用户 2026-12-17 定）。
 * 口径见 `akGachaDocs/site/自定义卡池功能预研.md`。
 *
 * 卡池文件按服务器拆开：metadata.servers 里 available:true 的服务器才会被加载，
 * 缺文件时自动降级（标记不可用）而不是整站失败 —— **新增服务器时**产出
 * banners_<id>.json 并把 available 改成 true 即可，前端无需改动。
 */
import { dataUrl, setAvatarShas, setDataVersion } from './resource.js';
import { BANNER_CATEGORIES } from './constants.js';
import { coveredBy, dedupe, loadEntries, saveEntries } from './customBanners.js';

/**
 * 取一个数据文件。
 *
 * `fresh = true` 会加上 `cache: 'no-store'`，**绕开浏览器缓存**——全站只有 `metadata.json` 用它：
 * 它里面那六个日期是其余所有数据文件的缓存版本号（`?v=`，见 `resource.js`），
 * 它要是被浏览器缓存住，整套「数据更新了 URL 就变」的机制就白做了。
 *
 * ⚠️ `fetch(url, undefined)` 是合法的（等于不传第二个参数），所以非 fresh 的那支不用分支写。
 */
async function getJSON(name, { fresh = false } = {}) {
  const res = await fetch(dataUrl(name), fresh ? { cache: 'no-store' } : undefined);
  if (!res.ok) throw new Error(`${name} 加载失败（HTTP ${res.status}）`);
  return res.json();
}

/** 尝试加载某服务器的卡池文件，失败返回 null */
async function getJSONOptional(name) {
  try {
    return await getJSON(name);
  } catch (err) {
    console.warn('[data]', err.message);
    return null;
  }
}

/**
 * 数据文件有**两种形态**，这里统一解一层，两种都能吃：
 *   - **裸数据**：`operators.json` / `banners_<server>.json` —— 顶层直接就是数据
 *   - **带元信息的包装**：`{ generatedAt, source, <key> }` —— extras 三个与中坚文件是这种
 * 之所以允许两种并存、而不是统一成一种：这几个裸数据的文件是**站点启动必读**，而站点
 * build 走 CDN、与数据仓库**分开部署** —— 改结构就得强制「站点先上线兼容版、再推数据」
 * 的发布顺序，风险不划算。详见 `akGachaDocs/resource/资源仓库说明.md`。
 */
function unwrap(json, key) {
  return json && typeof json === 'object' && json[key] !== undefined ? json[key] : json;
}

/**
 * 数据版本号 —— 把 metadata 里**所有**会随数据变化的日期拼起来（去掉 `-` 好认一点）。
 *
 * ⚠️ **十二个都得带上**，不能只取 `generatedAt`（国服）：那样「只有国际服更新」时版本号不变，
 *    国际服用户的 `banners_en.json` 就仍然是浏览器里的旧那份 —— 正是要治的病。
 *    中坚 / 其他寻访 / 网站自定义卡池各三个日期同理（都是单独文件、单独一条管线）。
 * 十二个全空（新仓库 / 脏数据）时返回空串 → `dataUrl` 不加 `?v=`，退化成以前的行为。
 *
 * ⚠️ 2026-12-18 追加 `metadata.predictions`（asOf + modelVersion）：预测是**每天重算**的
 *    派生数据，只靠上面那些数据日期做版本的话，「数据没动、只换了模型」时版本串不变，
 *    浏览器就会一直吃缓存里的旧预测。代价是 asOf 每天都变 ⇒ 版本串每天变一次，
 *    全站数据文件每天重新下载一遍（总量约 2.7 MB，可接受）。若将来嫌费流量，可以给预测
 *    单独挂一个子版本号（只让 predictions_*.json 每天换 URL，其余文件仍按数据日期缓存）。
 */
function versionOf(meta) {
  const strip = (s) => String(s || '').replace(/-/g, '');
  const cla = meta?.cla || {};
  const oth = meta?.oth || {};
  const cust = meta?.custom || {};
  const pred = meta?.predictions || {};
  return [
    meta?.generatedAt, meta?.enGeneratedAt, meta?.tcGeneratedAt,
    cla.sc?.generatedAt, cla.en?.generatedAt, cla.tc?.generatedAt,
    oth.sc?.generatedAt, oth.en?.generatedAt, oth.tc?.generatedAt,
    cust.sc?.generatedAt, cust.en?.generatedAt, cust.tc?.generatedAt,
    pred.asOf, pred.modelVersion,
  ].map(strip).filter(Boolean).join('.');
}

export async function loadSiteData() {
  /* ⚠️ 大类映射 `BANNER_CATEGORIES` 已从 `banner-categories.json` 移入 `constants.js`
     （各服共用、不随数据更新），这里不再额外发一个请求。 */
  /* ⚠️ metadata **单独、且绕开缓存**先取 —— 它的日期是其余所有数据文件的缓存版本号。
     顺序不能反：抢到版本号，后面的请求才带得上 `?v=`（见 `resource.js` 的长注释）。
     只多一次串行，且是个 1 KB 的小文件。 */
  const meta = await getJSON('metadata.json', { fresh: true });
  setDataVersion(versionOf(meta));

  /* 头像 sha 清单（2026-10-29）：`{ charId: <该文件最后改动的那次提交 sha> }`，
     用来给**每个头像各自**拼 URL（不再共用一个全局 sha → 换 sha 时只有真的变了的
     那几张会重新下载）。⚠️ **可选文件**：老部署 / 资源仓库还没产出时不能整站失败，
     缺了就全走 `resource.js` 的 `AVATARS_SHA` 兜底（行为与改造前一致）。 */
  const avatarShas = await getJSONOptional('avatar_shas.json');
  setAvatarShas(avatarShas?.avatars);

  const rawOperators = await getJSON('operators.json');

  /* operators.json 以 charId 为键（如 char_4179_monstr），
     前端一律按**干员中文名**索引 —— 字段名是 `scName`（2026-10-12 由 `name` 改名）。
     ⚠️ 卡池的 `upOperators` 项自带 `scCharName` + `charId`，所以拿到名字后也能直接取 charId；
     这张表仍是「名字 → 完整干员」的唯一入口（`OpTag` 用它回查星级 / 是否限定）。 */
  const operators = {};
  for (const op of Object.values(unwrap(rawOperators, 'operators') || {})) operators[op.scName] = op;

  /* 皮肤 / 密录 / 模组（下称 extras）**按服分文件**（`skins_<srv>.json` 等），每份都**可选** ——
     线上 CDN 还没产出时不能整站失败，缺了只是 UP 历史页不显示对应标记。
     这里把一份文件索引成「按干员名查」的三张表：
       · `skins`            → 该干员的时装数组（判定要用它 `onShelf[]` 里那些窗口）
       · `memoirs`/`modules` → 该干员的**推出日期数组**（判定只要日期）
     密录一位可能有多批（`batches[].date`），模组一位可能有好几个（每条一个 `date`）。
     ⚠️ 干员名字段是 `scCharName`（2026-10-12 由 `char` 改名），另有 `charId`（本站暂不用）。 */
  function indexExtras(rawSkins, rawMemoirs, rawModules) {
    const skins = {};
    for (const s of unwrap(rawSkins, 'skins') || []) {
      if (s?.scCharName) (skins[s.scCharName] ||= []).push(s);
    }
    const memoirs = {};
    for (const m of unwrap(rawMemoirs, 'memoirs') || []) {
      if (!m?.scCharName) continue;
      const dates = (m.batches || []).map((b) => b.date).filter(Boolean);
      if (dates.length) (memoirs[m.scCharName] ||= []).push(...dates);
    }
    const modules = {};
    for (const m of unwrap(rawModules, 'modules') || []) {
      if (m?.scCharName && m.date) (modules[m.scCharName] ||= []).push(m.date);
    }
    return { skins, memoirs, modules };
  }

  const declared = meta.servers || [];
  const bannersByServer = {};
  const servers = [];
  /** 每服的 extras 索引（皮肤 / 密录 / 模组）—— UP 历史页的三角标记用 */
  const extrasByServer = {};
  /** 中坚 / 其他寻访文件自带的元信息（仅作 `metadata.cla` / `metadata.oth` 的兜底，见下） */
  const claFromFile = {};
  const othFromFile = {};
  /** 网站自定义卡池：`{ sc|en|tc: banner[] }`（原始，稍后对正式数据去重） */
  const siteCustomByServer = {};
  /** 网站自定义卡池文件自带的元信息（`metadata.custom` 的兜底，同上） */
  const siteCustomFromFile = {};

  for (const s of declared) {
    if (!s.available) {
      servers.push({ ...s });
      continue;
    }
    let banners = await getJSONOptional(`banners_${s.id}.json`);
    if (!banners) {
      // 声明可用但文件缺失：降级为不可用，避免前端拿到空数据
      servers.push({ ...s, available: false, missing: true });
      continue;
    }
    banners = unwrap(banners, 'banners');
    /* 「常驻中坚寻访 + 中坚甄选」在**单独一个文件**里 —— 它们来自**官方解包数据**
       （`akGachaDocs/resource/官方解包数据（ArknightsGamedata）预研.md`），不再由
       PRTS / wiki.gg / 金山 那几个脚本产出（那三个源在这两块上会漏写 / 记错进店位）。
       ⚠️ 卡池 id 用的是同一套规则，所以**直接合并**即可；万一同 id 撞上，**以中坚文件为准**。
       ⚠️ 同样**缺失不报错**（线上 CDN 上还没有这个文件时不能整站失败）。 */
    const mid = await getJSONOptional(`banners_cla_${s.id}.json`);
    const midBanners = unwrap(mid, 'banners');
    if (midBanners) Object.assign(banners, midBanners);
    claFromFile[s.id] = {
      generatedAt: mid?.generatedAt ?? null,
      count: midBanners ? Object.keys(midBanners).length : null,
    };
    /* 「联动寻访 + 跨年欢庆」也在单独文件里 —— 同一套解包管线产出、**不填干员**
       （列表里显示为「—」），合并规则同中坚：后合并的优先，缺失不报错。 */
    const oth = await getJSONOptional(`banners_oth_${s.id}.json`);
    const othBanners = unwrap(oth, 'banners');
    if (othBanners) Object.assign(banners, othBanners);
    othFromFile[s.id] = {
      generatedAt: oth?.generatedAt ?? null,
      count: othBanners ? Object.keys(othBanners).length : null,
    };
    bannersByServer[s.id] = banners;
    /* ⭐ **网站自定义卡池**（2026-12-17 加）：`banners_custom_<srv>.json`，由资源仓库每天
       22:53 的工作流从金山表格读入。它是**中间优先级**：
       **正式数据 > 网站自定义卡池 > 本地自定义卡池**（用户 2026-12-17 定）。
       ⚠️ 2026-12-18 起资源仓库**总是**产出这三份文件：没有卡池的服也是一个
          `{ generatedAt, source, banners: {} }` 空壳（口径同 `banners_cla_*` / `banners_oth_*`）。
          所以「读不到文件」只可能是线上 CDN 还是旧快照 —— 仍然不能整站失败；
          但**不要**给它兜一个 `{ generatedAt: null, count: 0 }`：那会把「文件不存在」
          伪装成「这一层有 0 条」，排查时正好反过来误导人。
       ⚠️ 文件里的条目自带 `custom: true`，但这里再兜一次（手工写的 JSON 可能漏了）。 */
    const rawSiteCustom = await getJSONOptional(`banners_custom_${s.id}.json`);
    if (rawSiteCustom) {
      const siteCustomMap = unwrap(rawSiteCustom, 'banners') || {};
      siteCustomByServer[s.id] = toBannerList(siteCustomMap).map((b) => ({ ...b, custom: true }));
      siteCustomFromFile[s.id] = {
        generatedAt: rawSiteCustom.generatedAt ?? null,
        count: Object.keys(siteCustomMap).length,
      };
    }
    /* extras 也**按服**读（`skins_en.json` / `memoirs_tc.json` …），三份都可选。 */
    const [rawSkins, rawMemoirs, rawModules] = await Promise.all([
      getJSONOptional(`skins_${s.id}.json`),
      getJSONOptional(`memoirs_${s.id}.json`),
      getJSONOptional(`modules_${s.id}.json`),
    ]);
    extrasByServer[s.id] = indexExtras(rawSkins, rawMemoirs, rawModules);
    servers.push({ ...s, available: true });
  }

  const available = servers.filter((s) => s.available);
  const defaultServer = available.some((s) => s.id === meta.defaultServer)
    ? meta.defaultServer
    : (available[0]?.id ?? meta.defaultServer);

  /* 中坚系列的元信息（左栏「中坚数据更新」展示用）：
     `metadata.cla` 是**权威镜像**（数据仓库产出时写进去的，见 `fetch-gamedata.mjs`）；
     万一线上 metadata 还是旧的、没有这个键，就退回用中坚文件自带的日期 ——
     少一个数字总比整块 `—` 好。 */
  const cla = { ...(meta.cla || {}) };
  for (const [id, v] of Object.entries(claFromFile)) {
    if (!cla[id]?.generatedAt) cla[id] = v;
  }
  /* 其他寻访的元信息同理（目前只用于缓存版本号，不在左栏展示）。 */
  const oth = { ...(meta.oth || {}) };
  for (const [id, v] of Object.entries(othFromFile)) {
    if (!oth[id]?.generatedAt) oth[id] = v;
  }
  /* 网站自定义卡池的元信息同理（缓存版本号；`metadata.custom` 由资源仓库脚本维护）。 */
  const custom = { ...(meta.custom || {}) };
  for (const [id, v] of Object.entries(siteCustomFromFile)) {
    if (!custom[id]?.generatedAt) custom[id] = v;
  }

  /* ---- 自定义卡池（**两级来源**，都可选）----
     ⭐ 优先级（用户 2026-12-17 定）：**正式数据 > 网站自定义卡池 > 本地自定义卡池**
        · 正式数据 = `banners_<srv>` + `banners_cla_<srv>` + `banners_oth_<srv>`（已在上面的循环里合并）；
        · 网站自定义 = `banners_custom_<srv>.json`（资源仓库每天 22:53 从金山表格同步）；
        · 本地自定义 = 浏览器 localStorage（`customBanners.js`）。
     ⚠️ 去重必须在**中坚合并之后**：中坚 2026-10-06 起在单独文件里，而本功能的白名单里
        恰好有 `classic` / `clafes` 两类 —— 只比主表的话，自设的中坚池**永远撞不上**
        已公布的中坚池，去重会静默失效（见预研 §3.2）。
     ⚠️ **网站自定义也要先对正式数据去重**：正式数据已经公布的池子，即使网站 JSON 里还留着
        （prune 尚未跑 / 手工改过），也不显示 —— 优先级不能让正式数据看起来「没覆盖」。
     ⚠️⚠️ **加载时会把撞车的本地自设从存储里真正删掉**（用户 2026-10-06 定：希望自动删除）——
        因为「撞上」意味着这个池子已经被**正式数据或网站自定义**覆盖，自设已经没有存在意义，
        留着只会堆在「已忽略」里当垃圾。删掉的记进 `customAutoRemoved`，弹窗里会提示一声。
        ⚠️ **只在加载时删**（= 新数据刚到），**不在用户刚添加时删** —— 用户点保存后
        得先看见「已忽略，撞了哪个池」，立刻静默删掉会让人以为没保存成功（见 store 的
        `_syncCustom`，那里只算不删）。
     ⚠️ 自设 / 网站自定义**都不并进 `bannersByServer`** —— 「进不进统计 / 图表」由 store 的
        全局开关决定，这里只按服整理好交给 store 去拼。 */
  /* ⚠️ 传 `charIdOf`：本地存储里的 v1 / v2 老数据要按名字补 `charId` 才能迁到 v3
     （`loadEntries` 会**自动迁移并写回**，见 `customBanners.js`）。 */
  const charIdOf = (name) => operators[name]?.charId ?? null;
  /* `releaseOf` 只给 `upOperators` 的排序用（2026-11-04 起自设也走全站统一排序）：
     存储里的老条目顺序是旧口径，加载时按新口径排一遍，免得「刚存的」和「以前存的」先后不一致。 */
  const releaseOf = (name) => operators[name]?.scReleaseDate ?? null;
  const stored = loadEntries({ charIdOf, releaseOf });
  const customByServer = {};
  /** 每服**真正生效**的那些自设的 `uid`（去重后被吃掉的**不在**里面）—— 弹窗的「已生效」列表用 */
  const customActiveUids = {};
  /** 本次加载**自动删除**掉的自设（原始输入 + 撞上了谁 + 差几天），弹窗里提示用 */
  const customAutoRemoved = [];
  const covered = new Set();
  for (const s of available) {
    const official = toBannerList(bannersByServer[s.id]);
    /* 网站自定义对正式数据去重（撞上的不展示；正常也会被 update-data 的 prune 删掉） */
    const siteCustom = (siteCustomByServer[s.id] || []).filter((b) => !coveredBy(b, official));
    siteCustomByServer[s.id] = siteCustom;

    const mine = stored.filter((e) => e.server === s.id);
    /* 本地自设的比对对象 = **正式数据 + 网站自定义**（优先级都比本地高） */
    const { kept, dropped } = dedupe(mine, [...official, ...siteCustom], charIdOf);
    customByServer[s.id] = [...siteCustom, ...kept.map((x) => x.banner)];
    customActiveUids[s.id] = kept.map((x) => x.entry.uid);
    for (const d of dropped) {
      covered.add(d.entry.uid);
      customAutoRemoved.push({ ...d, server: s.id });
    }
  }
  const customEntries = stored.filter((e) => !covered.has(e.uid));
  if (customEntries.length !== stored.length) {
    saveEntries(customEntries);
    console.info(
      `[data] 已自动删除 ${stored.length - customEntries.length} 条自设卡池`
      + '（对应卡池已被正式数据 / 网站自定义卡池覆盖）'
    );
  }

  return {
    meta: { ...meta, servers, defaultServer, cla, oth, custom },
    operators,
    categories: BANNER_CATEGORIES,
    bannersByServer,
    extrasByServer,
    customEntries,
    customByServer,
    customActiveUids,
    /* 网站自定义卡池（已对正式数据去重）—— store 的 `_syncCustom` 拿它当「优先级高于本地」的比对对象 */
    siteCustomByServer,
    customAutoRemoved,
  };
}

/** { id: 卡池 } → 带 id 的数组 */
export const toBannerList = (map) =>
  Object.keys(map || {}).map((id) => ({ id, ...map[id] }));
