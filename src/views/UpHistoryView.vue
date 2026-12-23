<script setup>
/**
 * UP 历史一览（横向时间轴图）。
 *
 * 每位干员一条横条：**实装日 → 当前筛选下最后一次 UP 的卡池开始日**，
 * 条上按卡池开始日打标记，标记颜色区分卡池大类。
 *
 * 布局是三段式（原因见 `src/lib/upTimeline.js` 的文件头）：
 * - **顶部**：一条高度固定的刻度条，用 `position:sticky` 钉在滚动区顶部 ——
 *   横轴固定在顶部显示，纵向滚动时不跑掉；刻度落在每个月 1 号，格式 `2026-01`
 * - **左侧**：干员名列（DOM，`sticky left`），横向滚动时名字不会滚走
 * - **主体**：echarts 画布，只有横条、标记与间隔天数
 *
 * 宽度：`minInnerWidth(xMin, xMax)` 给出最小宽度（**口径「1 天 = 1.5px」**，2026-12-20 由 1px
 * 调来，使 14 天卡池的横条不短于头像直径；只是下限，宽屏会被 `minWidth` 拉伸；
 * 不管标签会不会重叠），窗口不够宽时外层横向滚动。
 * **鼠标可按住拖拽平移**（这个容器横竖都能滚，所以还能斜向拖）——
 * 见 `composables/useDragPan.js`；触摸一概不接管，手机上仍是原生滑动。
 *
 * 手机竖屏下浮窗的贴边范围由 `tipBand` 交给图表（`lib/chartTooltip.js`）：
 * 上不压 sticky 的横轴刻度条、下不出滚动区。
 *
 * 已排除限定干员；一次只显示一个星级（右栏切换，默认六星）。
 */
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useSiteStore } from '../stores/site.js';
import { buildUpTimeline, chartHeight, minInnerWidth, TL } from '../lib/upTimeline.js';
import { preloadAvatar, onAvatarLoad } from '../lib/avatars.js';
import { opAlias } from '../lib/opFields.js';
import EChart from '../components/EChart.vue';
import { useDragPan } from '../composables/useDragPan.js';
import { TIP_GAP } from '../lib/chartTooltip.js';

const site = useSiteStore();
const data = computed(() => site.upHistory);
const isImage = computed(() => site.avatarMode === 'image');

/** 当前显示的星级（右栏切换，默认六星） */
const rows = computed(() => (site.upRarity === 5 ? data.value.five : data.value.six));

/* 头像加载完成 → 触发重绘（图片模式下 canvas 才能从「首字占位」换成真头像）。
   ⚠️ 用递增的 tick 而不是布尔量：同一批头像会**陆续**加载完，需要每次都重算 option。 */
const avatarTick = ref(0);
let offAvatar = null;

/** 预加载本页要画的干员头像（图片模式才需要）。
 *  ⚠️ canvas 是**同步**渲染的，不能在 renderItem 里发请求 —— 所以先整体预加载；
 *  加载完由 `onAvatarLoad` → `avatarTick++` → `built` 重算 → EChart 重绘。 */
function preloadVisible() {
  if (!isImage.value) return;
  for (const r of rows.value) preloadAvatar(site.operators[r.name] || { scName: r.name });
}

/** 图表 option（顶部刻度条 + 主体） */
const built = computed(() => buildUpTimeline({
  rows: rows.value,
  xRange: site.upRange,
  isImage: isImage.value,
  showGaps: site.upShowGaps,
  /* 「始终显示日期范围内完整横条」：横条左端从**首次 UP** 画起（默认从实装日画起） */
  fullBar: site.upFullBar,
  operatorByName: site.operators,
  /* ⚠️ 把头像加载计数带进来：某张头像加载完 → tick 变 → 这里重算 → EChart 重绘。
     不带它的话，canvas 上的「首字占位」永远不会换成真头像（renderItem 不会自己重跑）。 */
  avatarTick: avatarTick.value,
}));

const bodyH = computed(() => chartHeight(rows.value));
const innerW = computed(() => minInnerWidth(built.value.xMin, built.value.xMax));

/** 星级的汉字写法 —— 界面上要写「六星 / 五星」，不能直接输出 6 / 5 */
const rarityChar = computed(() => (site.upRarity === 5 ? '五' : '六'));

/* ---- 横向滚动条默认停在最右侧 ----
   最新的 UP 都在右端，打开页面先看到最新的一段才合理。
   ⚠️ 要等两拍：① ECharts 是 onMounted 里才 init 的，nextTick 时画布可能还没撑开；
   ② 画布撑开后 scrollWidth 才准。所以 rAF 里再补一次。 */
const scrollEl = ref(null);
const innerEl = ref(null);

/* 鼠标按住拖拽平移（只认鼠标 —— 触摸交给浏览器的原生滑动，见 composables/useDragPan.js） */
const { dragging, onPointerDown, onPointerMove, onPointerUp } = useDragPan();

/* 浮窗可用带（手机竖屏贴边用，见 lib/chartTooltip.js）：
   上沿 = **sticky 横轴刻度条的下沿**（`.tl-head`，它是钉在滚动区顶部的），
   下沿 = 滚动区下沿。于是浮窗贴着滚动区放，**上方不压横轴、下方不出滚动区**
   —— 用户 2026-10-03 报「太靠边缘，尤其上方挡了横轴」。
   ⚠️ 每次调用都要重新量：滚动 / 改筛选 / 转屏后 rect 都会变。 */
function tipBand() {
  const sc = scrollEl.value;
  if (!sc) return null;
  const r = sc.getBoundingClientRect();
  const head = sc.querySelector('.tl-head');
  const headBottom = head ? head.getBoundingClientRect().bottom : r.top;
  return { top: headBottom + TIP_GAP, bottom: r.bottom - TIP_GAP };
}

/** 是不是正贴着右端看（容差 2px，浏览器取整会让它差个零点几） */
const atRight = () => {
  const el = scrollEl.value;
  if (!el) return false;
  return el.scrollWidth - el.clientWidth - el.scrollLeft <= 2;
};

/* 「本来就贴在右端」的状态，随用户滚动持续更新。
   ⚠️ **不能等宽度变了再判断**（那时 atRight 早就是 false 了），所以要一直记着。
   ⚠️ 时间轴的宽度是由「留下哪些干员」算出来的：动一下右栏的筛选就可能变窄 / 变宽，
   浏览器在变窄时会把 scrollLeft 直接夹到新的最右，等宽度变回去时人却留在中间了 ——
   看起来和「切服务器后不在最右」是同一个毛病，所以这里统一兜住。 */
let pinned = true;
const onScroll = () => { pinned = atRight(); };

async function scrollToRight() {
  pinned = true;
  await nextTick();
  const el = scrollEl.value;
  if (!el) return;
  el.scrollLeft = el.scrollWidth - el.clientWidth;
  requestAnimationFrame(() => { el.scrollLeft = el.scrollWidth - el.clientWidth; });
}

let ro = null;
onMounted(async () => {
  offAvatar = onAvatarLoad(() => { avatarTick.value += 1; });
  preloadVisible();
  await scrollToRight();
  if (!innerEl.value) return;
  ro = new ResizeObserver(() => {
    const el = scrollEl.value;
    if (pinned && el) el.scrollLeft = el.scrollWidth - el.clientWidth;
  });
  ro.observe(innerEl.value);
});
onBeforeUnmount(() => {
  ro?.disconnect(); ro = null;
  offAvatar?.(); offAvatar = null;
});

/* 切星级 / 切服务器都会整体换一批干员（横向总宽度随之改变），重新贴回最右。
   ⚠️ 只 watch `upRarity` 会漏掉切服务器 —— 那时滚动条的相对位置不变、但内容宽度变了，
   于是停在半中间，看起来「没贴到最右」。 */
watch(() => [site.server, site.upRarity], () => { preloadVisible(); scrollToRight(); });

/* ⚠️ **筛选变化也会换一批干员**（如「只看中坚」→「只看标准」「只看进店」、改时间范围）——
   原来只在「切图片模式 / 切星级 / 切服务器」时预加载，于是**图片模式下改筛选后，
   新出现的干员头像是永远不加载的**（一直停在首字占位；2026-10-29 用户报）。
   这里盯**行名集合**而不是 `rows` 数组本身：computed 每次都重建数组，直接 watch 会次次触发。 */
watch(() => rows.value.map((r) => r.name).join('|'), () => { preloadVisible(); });

/* 切到图片模式时也要预加载（初始是简洁模式的话，头像是这时才需要的） */
watch(isImage, (on) => { if (on) preloadVisible(); });

/* 卡片头的一行摘要：「只看进店」与卡池类型是**叠加**的两个条件（2026-10-03 改），所以都报出来 */
const filterText = computed(() => {
  const types = site.upTypes.length ? `已选 ${site.upTypes.length} 种类型` : '全部卡池类型';
  return site.upShopOnly ? `只看进店 · ${types}` : types;
});
</script>

<template>
  <div class="card">
    <div class="hd">
      <span class="count">
        {{ rarityChar }}星 {{ rows.length }} 位 · {{ filterText }}
      </span>
    </div>

    <div class="grp-sep" :id="site.upRarity === 5 ? 'uh5' : 'uh6'">{{ rarityChar }}星干员</div>
    <div v-if="!rows.length" class="empty">当前筛选下没有{{ rarityChar }}星干员的 UP 记录</div>
    <div
      v-else ref="scrollEl" class="tl-scroll" :class="{ dragging }"
      @scroll="onScroll"
      @pointerdown="onPointerDown" @pointermove="onPointerMove"
      @pointerup="onPointerUp" @pointercancel="onPointerUp"
    >
      <div ref="innerEl" class="tl-inner" :style="{ minWidth: innerW + 'px' }">
        <!-- 顶部：固定的横轴刻度条 -->
        <div class="tl-head">
          <div class="tl-corner" :style="{ width: TL.nameW + 'px' }" />
          <div class="tl-headchart">
            <EChart :option="built.axisOption" :height="TL.stripH" />
          </div>
        </div>

        <!-- 主体：左侧固定名字列 + 图表 -->
        <div class="tl-rows">
          <div class="tl-names" :style="{ width: TL.nameW + 'px', paddingTop: TL.gridTop + 'px' }">
            <div
              v-for="r in rows" :key="r.name" class="tl-name"
              :style="{ height: TL.rowH + 'px', lineHeight: TL.rowH + 'px' }"
              :title="opAlias(site.operators[r.name]) || undefined"
            >{{ r.name }}</div>
          </div>
          <div class="tl-body">
            <EChart :option="built.bodyOption" :height="bodyH" :tip-band="tipBand" />
          </div>
        </div>
      </div>
    </div>
  </div>
</template>
