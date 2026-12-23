<script setup>
/**
 * 自定义卡池：**添加 / 编辑弹窗**（左栏底部那块「＋ 添加自定义卡池…」打开它）。
 *
 * 说明：
 * - **不含服务器字段** —— 跟随当前浏览的服务器（用户 2026-10-04 定），这里只把当前服显示出来。
 * - 列表只列**当前真正生效的**自设；被去重吃掉的**单列一段**提醒
 *   （否则用户会以为没保存成功）。三段的口径见 `akGachaDocs/site/自定义卡池功能预研.md` §3.3。
 * - 校验与保存在 store 里（`validateCustom` / `addCustom` / `updateCustom`），
 *   本组件只负责把结果显示出来 —— 保证弹窗与导入走的是**同一套**规则。
 * - 导出是**唯一**的备份手段（数据只在这台浏览器的本地存储里）。
 */
import { computed, nextTick, reactive, ref, watch } from 'vue';
import { useSiteStore } from '../stores/site.js';
import { BANNER_CATEGORIES, TYPE_LABEL } from '../lib/constants.js';
import {
  CUSTOM_TYPES, NAME_PREFIX, RERUN_KINDS, autoStartDate, buildName, customTableRows,
  distributeOps, endDateOf, entryToForm, formToEntry, hasAutoStart, hasSerial, hasShop,
  mergeOps, nextSerial, resolveOpName, serialName, siteCustomEntries, stripPrefix,
} from '../lib/customBanners.js';
import { copyText, toTSV } from '../lib/clipboard.js';
import { localToday } from '../lib/date.js';
import OpPicker from './OpPicker.vue';
import CustomJsonDialog from './CustomJsonDialog.vue';

const emit = defineEmits(['close']);
const site = useSiteStore();

/* **打开弹窗那一刻的现实今天** —— 「开始时间」的默认值。
   ⚠️ 名字前面那个「标 / 中」标记 2026-11-17 起收进 `OpPicker` 自己算了（判据用 `site.today`），
      这个 `today` 只留给下面的日期默认值，别再拿它当标记的判据时点。 */
const today = localToday();

/* ---------------- 自动序号 / 自动开始日（2026-11-03 用户定） ----------------
   五类「带序号」的卡池（常驻标准 / 联合行动 / 定向甄选 / 常驻中坚 / 中坚甄选）：
   名字一律 `自定义_<类型><序号>`，**不给输入框**；序号 = 库里该类型最新一期 + 1。
   其中常驻标准、常驻中坚、中坚甄选 的**开始日**默认接上一期结束日（中坚两类合成一条链）。

   数据源 = **已公布卡池 + 已生效自设**：
   · 必须含自设 —— 用户要求「连续加两个相同类型时，在已自定义的基础上再往后加」；
   · 只用 `myActiveEntries`（去重后活下来的）—— 被吃掉的不生效，算进去会让序号白跳一期。 */
const chain = computed(() => [
  ...site.publishedBanners,
  /* 网站自定义卡池也要参与「序号 / 开始日接上一期」—— 它的优先级比本地自设高，
     不带上它的话，新建本地自设会拿到一个已被网站卡池占用的序号（2026-12-17）。 */
  ...(site.siteCustomByServer[site.server] || []),
  ...site.myActiveEntries,
]);

const blank = (type = 'double') => ({
  /* 带序号的五类：名字由系统生成；其余（只剩单六寻访）留空 → 用户自己起名 */
  scName: hasSerial(type) ? serialName(type, nextSerial(type, chain.value)) : '',
  type,
  /* 开始日：常驻标准 / 中坚两类自动接上一期结束日；
     联合行动 / 定向甄选 的档期不连续 → 仍默认今天、由用户自己填（用户 2026-11-03 定）。
     ⚠️ 自动的只是**默认值**，日期框还在，随时能改。 */
  startDate: (hasAutoStart(type) ? autoStartDate(type, chain.value) : null) || today,
  /* 「卡池开启类型」（= DB 的 `rerunKind`，用户 2026-10-19 加）——**只有单六寻访才用得到**，
     默认「首发」；`canRerun` 由它自动推导（单六 + 首发），不单独给输入框。 */
  rerunKind: RERUN_KINDS[0],
  star6: [],
  star5: [],
  shop: [],
});

const form = reactive(blank());
const editingUid = ref(null);
/** 编辑回填期间为 true —— 见下面 `watch(form.type)` 与 `edit()` 的说明 */
let filling = false;

/** 这类卡池的名字是否由系统生成（= 弹窗里那一格只读） */
const autoNamed = computed(() => hasSerial(form.type));
/** 只读那一格要显示的全名（带 `自定义_` 前缀；`form.scName` 里存的是**不带**前缀的那段） */
const fullName = computed(() => NAME_PREFIX + stripPrefix(form.scName));

const serverLabel = computed(() => site.serverMeta.label || site.server);
/* ⚠️ 「已生效」= **三服**去重后活下来的那些（2026-11-15 用户要求跨服全列出、每行打服务器标签）；
   不是 `myCustomEntries`（全部原始输入），否则被去重吃掉的条目会同时出现在「已生效」和「已忽略」两段里。
   ⚠️ 跨服那几行**只能删、不能编辑** —— 表单绑定的是当前服，跨服编辑会把条目串到别的服去。
   （`removeCustom(uid)` 按 uid 全局删，三服通用。） */
const myList = computed(() => site.allActiveEntries);
/** 网站自定义卡池（三服摊平、补了 `server`）—— 「复制为表格（含网站）」把这一层一起导出 */
const siteList = computed(() =>
  siteCustomEntries(site.siteCustomByServer, site.servers.map((x) => x.id)));
/** 网站自定义卡池（三服合计；**只读**，只用来在「已生效」上方提示一句，免得用户以为它们丢了） */
const siteCustomCount = computed(() =>
  Object.values(site.siteCustomByServer || {}).reduce((n, list) => n + (list?.length || 0), 0));
/** 服务器 id → 标签（国服 / 国际服 / 繁中服），取不到就退回 id */
const serverNameOf = (id) => site.servers.find((x) => x.id === id)?.label || id;
const dropped = computed(() => site.myDroppedCustom);
/** 加载时**已被自动删除**的自设（撞上正式数据 / 网站自定义 → 从存储删掉了，这里只作告知） */
const autoRemoved = computed(() => site.myAutoRemovedCustom);

/** 实时校验（与「保存」用的是同一套规则）。
 *  ⚠️ 校验的入参是**要存进存储的 v3 条目**（不是表单）—— 先过 `formToEntry()`，
 *     这样「进店星级」「结束时间」这些只有在条目里才齐全的东西才能真校验。 */
const preview = computed(() => site.validateCustom(toEntry(form)));

/** 表单 → v3 条目（`scName` 补前缀、`endDate` 派生、`rerunKind` / `canRerun` 自动填） */
function toEntry(f) {
  return formToEntry({ ...f, server: site.server }, site.charIdOf, site.releaseDateOf);
}

/* 三个候选池：六星 / 五星取该星级的**全部**干员；**进店只给「已选的六星 + 五星」**
   —— 用户 2026-10-06 定：进店只能是前两者里选过的人。

   ⚠️ 「进店」只有两种常驻寻访用得上（`double` / `classic`）—— 其余四类实测三服进店恒为 0。
      **2026-10-24 先做成隐藏，当天改成「灰掉、不可编辑」**（用户：`进店还是不再隐藏，而是改成灰掉不可编辑`）：
      框始终占位、位置不跳，用户也看得出「这里本来有个框、只是这类卡池用不上」。
      判据用 lib 的 `hasShop()`（与硬校验同源），**别在模板里手写类型列表**。
      切到「没有进店」的类型时清空 `form.shop`（下面有 watch），`formToEntry()` 再兜一层，双重保险。 */
const sixPool = computed(() => Object.keys(site.operators).filter((n) => site.operators[n].rarity === 6));
const fivePool = computed(() => Object.keys(site.operators).filter((n) => site.operators[n].rarity === 5));
const shopPool = computed(() => [...form.star6, ...form.star5]);

/**
 * 干员选择框的**默认候选**（2026-11-17 用户要求）：平时标准在前，
 * 但**卡池类型选到中坚类**（常驻中坚寻访 / 中坚甄选）时**反过来，中坚在前** ——
 * 这会儿你在配一个中坚池，中坚干员才是先要看的。
 *
 * ⚠️ **六星 / 五星两个框各用各的「按星级取」版本**（`opSuggestSix*` / `opSuggestFive*`）：
 *    这里的候选池是**按星级切开**的（`sixPool` / `fivePool`），若喂不分星级的 6+6，
 *    中坚那 6 位里只有 2~3 位是六星 → `pool` 一滤就只剩三个（2026-11-17 用户报的正是这个）。
 *    数据都来自 store（按「出率提升距今天数」降序），见 `site.opSuggestGroups` 的注释。
 * ⚠️ **「进店」框不按天数给建议**，直接给**上面已选的全部干员**（`shopPool`，先六星后五星，
 *    用户 2026-11-17 定）—— 进店只能从这两组里挑，与其猜「谁最久没进店」，不如把可选的全摆出来。
 */
const isMidType = computed(() => BANNER_CATEGORIES[form.type] === '中坚寻访');
const opSuggestSix = computed(() => (isMidType.value ? site.opSuggestSixMidFirst : site.opSuggestSix));
const opSuggestFive = computed(() => (isMidType.value ? site.opSuggestFiveMidFirst : site.opSuggestFive));

/* 从六星 / 五星里移除某人时，进店里那个也要跟着掉 —— 否则会留下「进店的人不在上面两组里」 */
watch(shopPool, (pool) => {
  const ok = new Set(pool);
  if (form.shop.some((n) => !ok.has(n))) form.shop = form.shop.filter((n) => ok.has(n));
});

/* ⚠️ 切到「没有进店」的类型（其余四类）时**清空已选的进店**：那个框会灰掉、不可编辑，
   残留的 chip 就成了「看得见、删不掉」，而 `formToEntry()` 又会把它丢掉 —— 留着只会让人困惑。 */
watch(() => form.type, (t) => {
  if (!hasShop(t) && form.shop.length) form.shop = [];
});

/* 切类型时**重算名字与开始日**（用户 2026-11-03 定）：
   · 名字：带序号的五类由系统生成，换类型就等于换一个系列 → 序号要按新系列重取；
   · 开始日：切到「自动接上期」的三类就填上一期结束日；切到联合行动 / 定向甄选 则退回今天
     （别让上一种类型的自动日期跟着跑过来，那是另一条链的日子）。
   ⚠️ `filling` 挡住「编辑回填」那条路径 —— 编辑时要保留条目自己存的名字与（可能手改过的）日期，
      见 `edit()`。 */
watch(() => form.type, (t, prev) => {
  if (filling) return;
  form.scName = hasSerial(t) ? serialName(t, nextSerial(t, chain.value)) : '';
  if (hasAutoStart(t)) form.startDate = autoStartDate(t, chain.value) || today;
  else if (hasAutoStart(prev)) form.startDate = today;
});

/* ---------------- 批量粘贴（2026-10-24） ----------------
   粘一整串名字（`老鲤/艾丽妮/凯尔希` 或 `林 / 赤刃明霄陈`）→ 按星级自动分到六星 / 五星两栏。
   口径（用户 2026-10-24 当场拍板，当晚又改了一条）：
     · **追加**而不是替换 —— 他的原话：「因为五星和六星需要分开粘贴」：先粘六星、再粘五星，
       两次都得留住（追加时按名字去重，重复的只提示不重复加）；
     · 名字与分隔符的处理全在 `lib` 的 `distributeOps()` / `splitList()`（`/ ／ | ｜ 、 , ; 空白` 都算分隔符）；
     · **繁中名也认**（2026-12-23 用户要求）：`resolveOpName()` 先把 `tcName` 归一成国服名
       （`銀灰` → `银灰`），去重 / 查星级 / 填进表单都用归一后的名字；
     · 认不出的**跳过**并列出来（不整条否决）；
     · 追加不动进店 —— 原有的人都还在，进店指向的名字仍然有效（`watch(shopPool)` 照旧兜底）。 */
const pasteText = ref('');
/** 填入结果提示：`kind` = ok（全加上了）/ warn（有重复或未识别）/ err（一个都没认出） */
const pasteMsg = ref(null);

function applyPaste() {
  const txt = pasteText.value.trim();
  if (!txt) return;
  const { six, five, unknown } = distributeOps(txt, (n) => site.operators[n]?.rarity ?? null,
    (n) => resolveOpName(n, site.operators));
  if (!six.length && !five.length) {
    pasteMsg.value = {
      kind: 'err',
      text: `没认出任何干员${unknown.length ? `：${unknown.join('、')}` : ''}`,
    };
    return;
  }
  const prevSix = form.star6.length;
  const prevFive = form.star5.length;
  form.star6 = mergeOps(form.star6, six);
  form.star5 = mergeOps(form.star5, five);
  const addSix = form.star6.length - prevSix;
  const addFive = form.star5.length - prevFive;
  const added = addSix + addFive;
  const dup = six.length + five.length - added;
  /* ⚠️ `dup` 只在**有新增**时才写进尾巴；一个都没新增时正文已经说了「本来就在列表里」，
     再缀一句「N 位已选过」会变成「这 1 位本来就在列表里；1 位已选过」（真踩过）。 */
  const dupTail = (added && dup) ? `；${dup} 位已选过` : '';
  const unknownTail = unknown.length ? `；未识别：${unknown.join('、')}` : '';
  pasteMsg.value = {
    kind: (dup || unknown.length) ? 'warn' : 'ok',
    text: added
      ? `已追加 ${added} 位（六星 +${addSix} / 五星 +${addFive}）${dupTail}${unknownTail}`
      : `这 ${dup} 位本来就在列表里，没有新增${unknownTail}`,
  };
  pasteText.value = '';
}

/** 清空某一栏（`star6` / `star5`）—— 由那两行**搜索框右侧**的「清空」按钮调
    （与「填入」同款 `.btn`、常驻、空时置灰，见 `.cbd-oprow`）。
    进店不用单独处理：`watch(shopPool)` 会把指向已移除干员的进店自动剪掉。 */
function clearOps(field) {
  form[field] = [];
  pasteMsg.value = null;   // 上一条「已追加 N 位」已经跟现在的列表对不上了，别继续挂着
}

/** 结束日期 —— 由开始日推导，**只作为一行小字展示**（表单里没有它的输入框）；
    用户 2026-10-06 定：不设结束日期，恒为开始日 + 14 天（`endDateOf`） */
const endPreview = computed(() => endDateOf(form.startDate) || '—');

/* ---------------- 模板里那个「卡池开启类型」下拉（2026-10-19） ----------------
   它就是 DB 的 `rerunKind`，**只有单六寻访才有这个概念** —— DB 里 85 个带它的池全是单六，
   所以模板上挂了 `v-if="form.type === 'single'"`，别的类型连键都不写进条目。
   `canRerun` **既不给输入框、也不在界面上显示**（2026-10-30 用户：「不需要卡池开启类型后面的
   canRerun true 那个文本」）—— 它由 `computeCanRerun()` 自动推导、写进条目即可，用户不用管。

   ⚠️ 这段说明**只能放这儿** —— 写进 `<template>` 当 HTML 注释的话，Vue SSR 会**原样输出**，
      `verify-render` 里「默认（double）时不该出现『卡池开启类型』」那条断言会当场红
      （2026-10-19 又踩了一次，同 `OpTag` / `StatTable` 那两回）。 */

/** 名字输入框的 **placeholder** = 留空时会自动生成的那个名字（2026-10-30 用户要求：
 *  原来是输入框下面单独一行「将自动命名为「…」」，既占一行、又有一半是废话 ——
 *  现在只把**生成的名字本身**塞进 placeholder，边打字就边看到「不填会叫什么」。 */
const namePlaceholder = computed(() => buildName({ ...form, six: form.star6 }));

function reset() {
  Object.assign(form, blank());
  editingUid.value = null;
  pasteText.value = '';
  pasteMsg.value = null;
}

/**
 * 表单 → v3 条目，然后交给 store 校验/写盘。
 * ⚠️ 条目形状与 `banners_<server>.json` 的卡池对象同构（多 `server` / `uid`），见 lib 文件头。
 */
function save() {
  if (!preview.value.ok) return;
  const entry = toEntry(form);
  if (editingUid.value == null) site.addCustom(entry);
  else site.updateCustom(editingUid.value, entry);
  reset();
}

/** 条目 → 表单（`scName` 会剥掉 `自定义_` 前缀、`upOperators` 拆回三个名字数组）
 *  ⚠️ 回填期间把 `filling` 立起来：`Object.assign` 会改 `form.type`，那个 watcher 会顺手
 *     重算名字与开始日 —— **编辑时必须保留条目自己存的**（名字是当初生成的那期、
 *     日期可能被手动调过）。置回 false 放在 `nextTick`：watcher 是 pre 队列，先于它跑。 */
function edit(entry) {
  filling = true;
  editingUid.value = entry.uid;
  Object.assign(form, blank(), entryToForm(entry));
  pasteText.value = '';      // 编辑另一条时，上一轮的粘贴提示不该继续挂着
  pasteMsg.value = null;
  nextTick(() => { filling = false; });
}

function remove(uid) {
  /* SSR / 无 confirm 的环境直接删（这个弹窗只在客户端渲染，正常走不到那支） */
  if (typeof confirm === 'function' && !confirm('删除这条自定义卡池？')) return;
  site.removeCustom(uid);
  if (editingUid.value === uid) reset();
}

/* ---------------- JSON 编辑（**另开一个窗**，2026-10-06） ----------------
   这里只留一个按钮 —— 编辑框本身在 `CustomJsonDialog.vue` 里。
   用户要的是「别把大编辑框挤在主弹窗里」，所以拆成子窗（`showJson` 控制显隐）。 */
const showJson = ref(false);

/* ---------------- 复制为表格（2026-12-17） ----------------
   把**三服已生效**的自设复制成 TSV，粘进金山文档就是一张表，由资源仓库每天 22:53 的
   `fetch-daily.yml` 读表生成 `data/banners_custom_<srv>.json`（网站自定义卡池）。
   ⚠️ 只取 `myList`（去重后活下来的那些）—— 被吃掉的条目与已公布卡池重复，入库只会撞车。
   ⚠️ 日期与补零序号由 `customTableRows()` 加 `'` 强制文本，免得表格软件按日期 / 数值解析。 */
const copyMsg = ref('');
const serverLabels = computed(() => Object.fromEntries(
  site.servers.map((s) => [s.id, s.label]),
));

async function copyTable() {
  const n = myList.value.length;
  if (!n) {
    copyMsg.value = '没有已生效的自设可复制';
    return;
  }
  const ok = await copyText(toTSV(customTableRows(myList.value, serverLabels.value)));
  copyMsg.value = ok ? `已复制 ${n} 条（可直接粘进表格）` : '复制失败：浏览器不允许写剪贴板';
}

/** 「复制为表格（含网站）」：本地已生效自设 + 三服网站自定义卡池拼成同一张 TSV。
 *  行序与「复制为表格」一致（本地在前、网站按服务器顺序追加）；
 *  网站卡池来自资源仓库的 `banners_custom_<srv>.json`，只读，导出时原样带出。 */
async function copyTableWithSite() {
  const mine = myList.value;
  const web = siteList.value;
  const n = mine.length + web.length;
  if (!n) {
    copyMsg.value = '没有已生效的自设或网站自定义卡池可复制';
    return;
  }
  const ok = await copyText(toTSV(customTableRows([...mine, ...web], serverLabels.value)));
  copyMsg.value = ok
    ? `已复制 ${n} 条（本地 ${mine.length} + 网站 ${web.length}，可直接粘进表格）`
    : '复制失败：浏览器不允许写剪贴板';
}
</script>

<template>
  <div class="cbd-mask" @click.self="emit('close')">
    <div class="cbd-box" role="dialog" aria-label="自定义卡池">
      <div class="cbd-hd">
        <span class="h">自定义卡池</span>
        <button class="drawer-close" type="button" title="关闭" @click="emit('close')">✕</button>
      </div>

      <p class="cbd-tip">
        当前自定义面板所在服务器：<b>{{ serverLabel }}</b>
        <br />
        （数据只存在<b>你这台浏览器</b>里，清缓存会丢，记得用下面的「编辑 JSON…」整段复制走备份）
      </p>

      <div class="cbd-form" :class="{ top4: form.type === 'single' }">
        <label v-if="!autoNamed">寻访名字<input v-model="form.scName" type="text" :placeholder="namePlaceholder" /></label>
        <label v-else>
          寻访名字<span class="cbd-fixed" title="这类卡池的名字按序号自动生成，不能改">{{ fullName }}</span>
        </label>
        <label>
          寻访类型
          <select v-model="form.type">
            <option v-for="t in CUSTOM_TYPES" :key="t" :value="t">{{ TYPE_LABEL[t] }}</option>
          </select>
        </label>
        <label v-if="form.type === 'single'">
          卡池开启类型
          <select v-model="form.rerunKind">
            <option v-for="k in RERUN_KINDS" :key="k" :value="k">{{ k }}</option>
          </select>
        </label>
        <label>
          <span class="cbd-lhd">
            开始时间<span class="cbd-endnote" title="结束时间 = 开始时间 + 14 天">结束 <b>{{ endPreview }}</b></span>
          </span>
          <input
            v-model="form.startDate" type="date"
            :title="hasAutoStart(form.type) ? '默认已填上一期的结束日，可以直接改' : '联合行动 / 定向甄选 的档期不连续，日期自己填'"
          />
        </label>
        <label class="cbd-wide">
          批量粘贴<span class="cbd-sub">用 <b>/</b> 、逗号或空格分隔；按星级<b>追加</b>到下面两栏</span>
          <div class="cbd-paste">
            <input
              v-model="pasteText" type="text" autocomplete="off"
              placeholder="例如 老鲤/艾丽妮/凯尔希/水月，或 林 / 赤刃明霄陈 / 可露希尔"
              @keyup.enter="applyPaste"
            />
            <button class="btn" type="button" :disabled="!pasteText.trim()" @click="applyPaste">填入</button>
          </div>
          <span v-if="pasteMsg" class="cbd-paste-msg" :class="pasteMsg.kind">{{ pasteMsg.text }}</span>
        </label>
        <!-- ⚠️ 这三行**不能用 `<label>`**（2026-11-30 用户要求）：label 会把点击转发给
             内部第一个表单控件，点标题 / 空白一圈也会聚焦搜索框、弹出下拉；
             改成 `div` 后只有点输入框内部才会出候选。布局样式挂在 `.cbd-wide` 上，不受影响。 -->
        <div class="cbd-wide">
          <span class="cbd-lhd">六星<span class="cbd-sub">共 {{ sixPool.length }} 位候选</span></span>
          <div class="cbd-oprow">
            <OpPicker
              v-model="form.star6" :pool="sixPool" :suggest="opSuggestSix"
              placeholder="搜索六星：名字 / 全拼 / 首字母" show-alias
            />
            <button
              class="btn" type="button" :disabled="!form.star6.length"
              :title="`清空已选的 ${form.star6.length} 位六星`" @click="clearOps('star6')"
            >清空</button>
          </div>
        </div>
        <div class="cbd-wide">
          <span class="cbd-lhd">五星<span class="cbd-sub">共 {{ fivePool.length }} 位候选</span></span>
          <div class="cbd-oprow">
            <OpPicker
              v-model="form.star5" :pool="fivePool" :suggest="opSuggestFive"
              placeholder="搜索五星（复刻单六可留空）" show-alias
            />
            <button
              class="btn" type="button" :disabled="!form.star5.length"
              :title="`清空已选的 ${form.star5.length} 位五星`" @click="clearOps('star5')"
            >清空</button>
          </div>
        </div>
        <div class="cbd-wide">
          进店<span class="cbd-sub">{{ hasShop(form.type) ? '只能从上面已选的干员里挑' : '这类卡池没有进店，此处不可编辑' }}</span>
          <OpPicker
            v-model="form.shop" :pool="shopPool" :suggest="shopPool" :disabled="!hasShop(form.type)"
            :placeholder="hasShop(form.type) ? '搜索已选的六星 / 五星' : '这类卡池没有进店'"
            empty-hint="请先在上面两组里选人" show-alias
          />
        </div>
      </div>

      <div v-if="preview.errors.length || preview.warnings.length" class="cbd-msgs">
        <ul v-if="preview.warnings.length" class="cbd-msg warn">
          <li v-for="w in preview.warnings" :key="w">{{ w }}</li>
        </ul>
        <ul v-if="preview.errors.length" class="cbd-msg err">
          <li v-for="e in preview.errors" :key="e">{{ e }}</li>
        </ul>
      </div>

      <div class="btn-row">
        <button class="btn primary" type="button" :disabled="!preview.ok" @click="save">
          {{ editingUid == null ? '保存' : '保存修改' }}
        </button>
        <button v-if="editingUid != null" class="btn" type="button" @click="reset">取消编辑</button>
      </div>

      <div class="cbd-subhd">已生效（全部服务器 {{ myList.length }} 个）</div>
      <!-- 网站自定义卡池是**只读**的一层（来自资源仓库 banners_custom_<srv>.json）：
           它不在这里管理，但用户得知道「站点上那些自定义池为什么不在这个列表里」 -->
      <p v-if="siteCustomCount" class="cbd-hint">
        另有 {{ siteCustomCount }} 个<b>网站自定义卡池</b>（来自金山表格，只读 —— 不在这里编辑/删除）
      </p>
      <p v-if="!myList.length" class="cbd-hint">还没有添加过本地自设。</p>
      <ul v-else class="cbd-list">
        <li v-for="e in myList" :key="`${e.server}:${e.uid}`"
          :class="{ editing: e.uid === editingUid, other: e.server !== site.server }">
          <span class="svr">{{ serverNameOf(e.server) }}</span>
          <span class="d">{{ e.startDate }} ~ {{ e.endDate }}</span>
          <span class="n">{{ e.scName || '(自动命名)' }}</span>
          <span class="t">{{ TYPE_LABEL[e.type] }}<template v-if="e.rerunKind">·{{ e.rerunKind }}</template></span>
          <button class="cbd-mini" type="button" :disabled="e.server !== site.server"
            :title="e.server !== site.server ? '切到该服务器后可编辑' : ''" @click="edit(e)">编辑</button>
          <button class="cbd-mini" type="button" @click="remove(e.uid)">删除</button>
        </li>
      </ul>

      <div v-if="dropped.length" class="cbd-dropped">
        <div class="cbd-subhd">已忽略（与正式数据 / 网站自定义卡池重复，不会生效 —— 下次打开页面会自动删除）</div>
        <div v-for="d in dropped" :key="d.entry.uid" class="row">
          <span>{{ d.entry.startDate }} {{ d.entry.scName || '(自动命名)' }}
            —— 与「{{ d.hit.scName }}」重复（开始日相差 {{ d.gap }} 天）</span>
          <button class="cbd-mini" type="button" @click="remove(d.entry.uid)">删除</button>
        </div>
      </div>

      <!-- 加载时**已经**被自动删掉的那些：说一声「为什么不见了」，否则用户会以为自设丢了 -->
      <div v-if="autoRemoved.length" class="cbd-dropped cbd-auto-removed">
        <div class="cbd-subhd">已自动删除（{{ autoRemoved.length }} 条 · 对应卡池已被正式数据 / 网站自定义卡池覆盖）</div>
        <div v-for="d in autoRemoved" :key="d.entry.uid" class="row">
          <span>{{ d.entry.startDate }} {{ d.entry.scName || '(自动命名)' }}
            —— 与「{{ d.hit.scName }}」重复（开始日相差 {{ d.gap }} 天）</span>
        </div>
      </div>

      <div class="cbd-subhd">JSON 编辑（全部服务器）</div>
      <div class="cbd-iorow">
        <button class="btn" type="button" @click="showJson = true">编辑 JSON…</button>
        <button
          class="btn" type="button" :disabled="!myList.length"
          :title="myList.length
            ? '把三服已生效的自设复制成 TSV（可直接粘进金山文档 / Excel）'
            : '还没有已生效的自设'"
          @click="copyTable"
        >复制为表格</button>
        <button
          class="btn" type="button" :disabled="!myList.length && !siteList.length"
          :title="(myList.length + siteList.length)
            ? '把三服已生效的自设 + 网站自定义卡池一起复制成 TSV（可直接粘进金山文档 / Excel）'
            : '还没有已生效的自设或网站自定义卡池'"
          @click="copyTableWithSite"
        >复制为表格（含网站）</button>
        <span class="cbd-hint">
          「编辑 JSON…」看 / 改全部自设、整段复制走备份（<b>会另开一个窗</b>）；
          「复制为表格」导出<b>三服已生效</b>的自设；
          「复制为表格（含网站）」再带上<b>网站自定义卡池</b>，可直接粘进金山文档
        </span>
      </div>
      <p v-if="copyMsg" class="cbd-hint">{{ copyMsg }}</p>
    </div>

    <!-- JSON 编辑**子窗**（盖在主弹窗上面，见组件里的说明） -->
    <CustomJsonDialog v-if="showJson" @close="showJson = false" />
  </div>
</template>
