<script setup>
/**
 * 首次UP间隔 · **表格版**（左栏「首次UP间隔」下的二级菜单，用户 2026-10-03 加）。
 *
 * 和图表版（FirstUpView.vue）用**同一份数据** —— `site.firstUp`，六星 / 五星各自一条序列、
 * 已按当前口径排好序；只是换成表格：图表上读不出精确值的几列（实装日 / 首次日期 / 所在卡池）
 * 在这里一目了然，也方便整列对着看。
 *
 * 与图表版的对应关系：
 * - **分节**（六星 / 五星）与**行序** = 图表的点序，都听 `site.firstUpAxis`
 *   （按首次日期 / 按实装日期）—— 所以右栏的「横轴」口径在本页改的是**行顺序**
 * - 「距上行」= 图表纵轴的 `gap`；「距实装」= 图表纵轴的 `sinceRelease`。
 *   表格放得下，所以两列都列出来，**当前纵轴口径那一列**加底色 —— 右栏「纵轴」的切换
 *   在本页就体现为高亮列（图表版那边是直接改曲线）。⚠️ 别把这两列删成「只留当前口径」，
 *   那样一来切口径会**整列换位置**，看着像表格在跳。
 * - 组内**第一位**没有前序 → 「距上行」显示 `—`（与图表上不画这一点一致）
 * - `gap` 可能为**负**（按实装日期排序时，后实装却更早进店的干员）→ 标黄 + 悬停说明
 *
 * ⚠️ **刻意不做「点表头排序」**：行序就是「距上行」这一列的计算顺序，
 * 一旦重排，这一列（以及它与上下行的关系）就失去意义。想换顺序请用右栏的「横轴」口径。
 *
 * ⚠️ 列头文案：**只有「首次X日」**跟着统计模式换词（`modeWord`），别写死「进店」；
 * 「距上行」「累计数」是固定短文案（用户 2026-10-03 特意改短），**不**跟模式走 ——
 * 所以 verify-render 里对表头的期望值要按它们写，别照抄右栏那一套长文案。
 *
 * 图片模式的干员列用**长方形蒙版头像** —— 与「出率提升记录」（统计页 StatTable）同款，
 * 共用 main.css 里那一条 `.avt-rect`（宽是高 2 倍 + 四边渐隐）。定位包含块与列宽自己补，
 * 见 main.css「首次UP间隔 · 表格版」那段。
 * ⚠️ **2026-10-16 起前两列也冻结**（用户要求，与统计表同一套手法）—— `<colgroup>` 的定宽、
 *   main.css 的 width/min/max 与第 2 列 `left` **三处必须一致**，改动时要一起改。
 *
 * ⚠️ 「干员」列**定宽 = 7 个汉字**（`th` / `td` 都挂 `opcell`，宽度写在 main.css）——
 * 别再让它随内容自适应：图片模式下头像是绝对定位、不撑列宽，列会当场塌掉。
 *
 * ⚠️ **表头一律居中**（用户 2026-10-03）：列头不跟着数据格的对齐走（数字格仍右对齐、
 * 「所在卡池」的数据格仍左对齐）。`th` 上留着 `num` 只是标明列的性质，对齐由 main.css 里
 * `table.grid.fup-tbl thead th{text-align:center}` 统一覆盖 —— 别再给 `th` 挂 `tl`。
 *
 * ⚠️ 六星 / 五星两节放进 `.pair`（与出率提升记录同款）：宽度放得下就**左右并排**，
 * 放不下由 flex-wrap 自动竖排 —— 这是本页与图表版在版式上唯一的差别（那边永远上下两节）。
 */
import { computed } from 'vue';
import { useSiteStore } from '../stores/site.js';
import AvatarImg from '../components/AvatarImg.vue';
import CopyButton from '../components/CopyButton.vue';
import { firstUpCopyRows } from '../lib/tableCopy.js';
/* 干员名的**自适应字号** —— 列宽收窄后，超字数的名字降字号塞进去（口径见 lib/opNameFit.js）。
   ⚠️ 别把这段说明写成 HTML 注释塞进 `<td>` 里：Vue SSR 会**原样输出**注释，于是
     「`<td class="opcell">` 紧跟 `<b>`」这类相邻匹配就断了（2026-10-16 真踩过）。 */
import { opNameStyle } from '../lib/opNameFit.js';
import { opAlias } from '../lib/opFields.js';
import {
  lastStdWord as lastStdWordOf, axisLabel, metricShort, modeFirstLabel, modeWord, firstUpRangeLabel,
} from '../lib/firstUp.js';

const site = useSiteStore();
const data = computed(() => site.firstUp);
const isImage = computed(() => site.avatarMode === 'image');

/** 「首次进店」/「首次轮换」—— 分节标题与空态文案 */
const firstLabel = computed(() => modeFirstLabel(data.value.mode, data.value.poolType));
/** 「进店」/「轮换」—— 只用在「首次X日」这个列头（「距上行」「累计数」是固定短文案） */
const word = computed(() => modeWord(data.value.mode, data.value.poolType));
/** 中坚模式：第一列与「距…」列的基准都换成「最后标准露面日」 */
const isMid = computed(() => data.value.poolType === 'mid');
/** 中坚模式「最后标准……日期」里的词：`进店` / `UP` */
const lastStdWord = computed(() => lastStdWordOf(data.value.mode));

const axisText = computed(() => axisLabel(data.value.mode, site.firstUpAxis, data.value.poolType));
const metricText = computed(() => metricShort(data.value.mode, site.firstUpMetric, data.value.poolType));

/** 两个分节：与图表版一一对应（顺序也一样：先六星） */
const sections = computed(() => [
  { key: 'six', label: '六星干员', rows: data.value.six },
  { key: 'five', label: '五星干员', rows: data.value.five },
]);

/* 「筛选范围」文案：日期框默认填的就是完整跨度，所以那种情况仍显示「全部」 */
const rangeText = computed(() => firstUpRangeLabel(site.firstUpRange, site.fullFirstUpRange));

/** 图片模式头像：表格版用**长方形蒙版**（与「出率提升记录」同一套，见 main.css 的 .avt-rect）。
 *  ⚠️ shape 只在素材缺失、回退占位图时才有意义 —— 真素材都是同一张方形 96×96 PNG，
 *  形状（这里的 2:1 长方蒙版）完全交给 CSS。 */
const opOf = (name) => site.operators[name] || { scName: name };

/** 当前纵轴口径 → 给哪一列加底色（右栏切换时的唯一反馈） */
const isMetric = (which) => site.firstUpMetric === which;

/**
 * 两个分节各自的「复制」数据（含表头行）—— 口径在 `lib/tableCopy.js`。
 * ⚠️ 按钮就挂在**分节标题那一行**（`.grp-sep`）右端，所以这份数据在视图层算。
 */
const copyRows = computed(() => {
  const w = word.value;
  const out = {};
  for (const sec of sections.value) out[sec.key] = firstUpCopyRows(sec.rows, { word: w, mid: isMid.value, lastStdWord: lastStdWord.value });
  return out;
});
</script>

<template>
  <div class="card">
    <div class="hd">
      <span class="count">
        六星 {{ data.six.length }} 位 · 五星 {{ data.five.length }} 位 ·
        行序{{ axisText }} · 高亮列{{ metricText }} · 筛选范围 {{ rangeText }}
      </span>
    </div>

    <!-- 六星 / 五星放进 .pair：宽度放得下就左右并排，放不下 flex-wrap 自动竖排
         （与出率提升记录同一套，见 main.css 的「同星级两表自适应并排」那段） -->
    <div class="pair">
      <template v-for="sec in sections" :key="sec.key">
        <div class="pair-col">
          <div class="grp-sep">
            <span>{{ sec.label }} · {{ firstLabel }}间隔</span>
            <CopyButton
              v-if="sec.rows.length" :rows="copyRows[sec.key]"
              :table-id="`tbl-fup-${sec.key}`" range="below"
            />
          </div>

          <div v-if="!sec.rows.length" class="empty">
            当前筛选范围内没有{{ sec.label }}的{{ word }}记录
          </div>

          <div v-else class="tbl-scroll plain" :id="`tbl-fup-${sec.key}`">
            <table class="grid floating fup-tbl" :class="{ 'img-mode': isImage }">
              <!-- 前两列要 sticky 冻结（2026-10-16 用户要求），第 2 列的 `left` 必须恒等于
                   第 1 列的实际宽度 → 只能钉死。
                   84px = 日期（`2026-10-01` 66px）+ 内边距 12px + **6px 余量**（与统计表第一列
                     同一个值；为什么不是 78px 见 main.css 那段「零余量」的说明）。
                   84px = 干员列。⚠️ 2026-10-16 由 103px（按「7 个汉字」）收到 84px ——
                     超字数的名字改由**自适应字号**处理（13 → 11 → 10px），
                     口径与算法收口在 `lib/opNameFit.js`，模板上走 `opNameStyle()`。
                   ⚠️ 改这两处要**同时**改 main.css 里「冻结前两列」那段的 width/min/max 与 left，
                      以及 `lib/opNameFit.js` 的 `OP_NAME_COL_W`。 -->
              <colgroup>
                <col style="width: 84px" />
                <col style="width: 84px" />
              </colgroup>
              <thead>
                <tr>
                  <!-- ⚠️ 中坚模式下这一列装的是「迁入前最后一次在标准池露面的日期」
                       （= 下面「距最后标准进店/UP」的基准），不是实装日 —— 列头必须跟着变，
                       否则表格自相矛盾。表头用短名「最后标准日」，完整说法在 title 里。 -->
                  <th
                    class="num"
                    :title="isMid
                      ? `迁入中坚寻访前，最后一次在标准寻访里${lastStdWord}的日期`
                      : '该干员的实装日期'"
                  >{{ isMid ? '最后标准日' : '实装日' }}</th>
                  <th class="opcell">干员</th>
                  <th class="num">首次{{ word }}日</th>
                  <th>所在卡池</th>
                  <th
                    class="num" :class="{ 'metric-on': isMetric('gap') }"
                    title="距同星级上一个点（同一列上一行）的首次日期之差；组内第一位没有前序"
                  >距上行</th>
                  <th
                    class="num" :class="{ 'metric-on': isMetric('sinceRelease') }"
                    :title="isMid
                      ? `该干员首次${word}日 − 最后一次标准${lastStdWord}日；没有标准记录时为 —`
                      : `该干员首次${word}日 − 自有实装日；缺少实装日时为 —`"
                  >{{ isMid ? `距最后标准${lastStdWord}` : '距实装' }}</th>
                  <th class="num">累计数</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="(r, i) in sec.rows" :key="r.name">
                  <td class="num">
                    <span v-if="!r.baseDate" class="dash">—</span>
                    <template v-else>{{ r.baseDate }}</template>
                  </td>
                  <td class="opcell">
                    <AvatarImg v-if="isImage" :op="opOf(r.name)" shape="square" img-class="avt-rect" />
                    <b v-else :style="opNameStyle(r.name)" :title="opAlias(opOf(r.name)) || undefined">{{ r.name }}</b>
                  </td>
                  <td class="num">{{ r.firstDate }}</td>
                  <td class="tl">{{ r.firstBanner || '—' }}</td>
                  <td class="num" :class="{ 'metric-on': isMetric('gap') }">
                    <span
                      v-if="r.gap === null" class="dash"
                      title="组内第一位，没有前序间隔"
                    >—</span>
                    <span
                      v-else-if="r.gap < 0" class="neg"
                      :title="`更晚实装却更早${word}：上一个点是「${r.prevName}」`"
                    >{{ r.gap }}</span>
                    <template v-else>{{ r.gap }}</template>
                  </td>
                  <td class="num" :class="{ 'metric-on': isMetric('sinceRelease') }">
                    <span v-if="r.sinceRelease === null" class="dash">—</span>
                    <template v-else>{{ r.sinceRelease }}</template>
                  </td>
                  <td class="num">{{ r.count }}</td>
                </tr>
              </tbody>
            </table>
          </div>
        </div>
      </template>
    </div>
  </div>
</template>
