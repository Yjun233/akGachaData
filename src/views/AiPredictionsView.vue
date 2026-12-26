<script setup>
/**
 * AI 卡池预测（`/ai-predictions`）。
 *
 * 数据 = `predictions_banners_<srv>.json`（模型推算的卡池名单，**不是官方数据**），
 * 按需加载（见 `lib/aiPredictions.js` / store 的 `loadAiPredictions`），不参与首屏。
 *
 * 每个卡池一张卡片：
 *   · 已有官方名单（按卡池 id 在 `site.publishedBanners` 里匹配到）→ **上栏预测、下栏官方名单**；
 *     预测栏里命中官方名单的干员加下划线（`.ai-op.is-hit`）；
 *   · 尚未公布名单 → 只显示上栏预测，并标注「尚未公布 · 纯预测」。
 * 卡片顺序由 `lib/aiPredictions.js` 的 `aiPredictionRows()` 定：按开始日期倒序（新的在前），
 * 进行中不置顶（只保留绿色描边 + 「进行中」胶囊高亮）。
 * 中间内容区**左右双栏**：左栏「常驻标准寻访」（double）、右栏「常驻中坚寻访」（classic）；
 * 相邻两期之间若有断档（如中坚甄选 / 跨年欢庆占位），插入**空缺占位卡**（`.ai-gap`）。
 * 窄屏（≤1200px 或竖屏）只显示一栏，**顶栏**（AppTopbar）出现切换按钮
 * （默认常驻标准寻访，状态在 store 的 `aiColumn`），纯 CSS 控制显隐（两栏始终渲染，SSR 与宽屏一致）。
 * 干员标签复用 `OpTag`（跟随左栏「简洁 / 图片」模式，保留「限」「店」标记）。
 * 每条名单（AI 预测 / 官方名单）里再按星级分两栏：宽屏左 6★、右 5★。
 * 两栏的**最大宽度** = 该栏里最长的 6★ / 5★ 名单（`measureWidths()` 量完写到 `.ai-col` 的
 * `--ai-six-w` / `--ai-five-w`）；页面变窄时两栏按最大宽度**等比例收缩**、一起换行。
 * 再**全局统一**判断：只要任意一条名单并排时任一星级会被挤成 **≥3 行** → 所有卡池统一加
 * `.is-stacked` 改为上下两栏（6★ 在上、5★ 在下），否则全部左右两栏。
 * 这个判断与「窄屏只显示一类寻访」的断点**无关**，宽屏双栏时也可能出现。
 */
import { computed, nextTick, onBeforeUnmount, onMounted, watch } from 'vue';
import { useSiteStore } from '../stores/site.js';
import OpTag from '../components/OpTag.vue';
import { CAT_CLASS, TYPE_LABEL } from '../lib/constants.js';

const site = useSiteStore();

/** 把一条名单按星级拆成 6★ / 5★ 两组（宽屏左右两栏、窄屏上下两栏） */
const sixOf = (ops) => (ops || []).filter((o) => o.rarity === 6);
const fiveOf = (ops) => (ops || []).filter((o) => o.rarity !== 6);

const payload = computed(() => site.aiPredictions);
const rows = computed(() => site.aiPredictionRows);
/** 已有官方名单的卡池数 / 命中与预测总数（只在有官方名单的卡池里统计） */
const matched = computed(() => rows.value.filter((r) => r.official).length);
const totalHit = computed(() => rows.value.reduce((a, r) => a + (r.official ? r.hit : 0), 0));
const totalPred = computed(() => rows.value.reduce((a, r) => a + (r.official ? r.total : 0), 0));

/** 左右双栏：左 = 常驻标准寻访（double），右 = 常驻中坚寻访（classic）；
    每栏 items 里已插入断档空缺占位（见 lib/aiPredictions.js 的 aiPredictionColumns） */
const columns = computed(() => site.aiPredictionColumns);
/** 该栏的空缺占位数（断档处，如中坚甄选 / 跨年欢庆占位） */
const gapCount = (col) => col.items.filter((it) => it.gap).length;

const typeLabel = (t) => TYPE_LABEL[t] || t || '—';
const catClass = (t) => CAT_CLASS[site.categories[t]] || 'c-oth';

/** 各栏的 DOM 引用（量 6★ 栏宽度用） */
const colEls = new Map();
const setColRef = (type, el) => {
  if (el) colEls.set(type, el);
  else colEls.delete(type);
};

/** 宽屏 6★ / 5★ 并排时的列间距（与 CSS `.ai-ops` 的 column-gap 一致） */
const AI_RAR_GAP = 10;

/** 单个标签的外宽（含左右 margin，`.tag` 自带 `margin-right:3px`） */
const itemOuterWidth = (node) => {
  const r = node.getBoundingClientRect();
  const cs = getComputedStyle(node);
  return r.width + (parseFloat(cs.marginLeft) || 0) + (parseFloat(cs.marginRight) || 0);
};

/** 一组标签在给定宽度里会折成几行（贪心模拟 flex-wrap，与浏览器一致） */
const countLines = (nodes, width) => {
  if (!nodes.length) return 0;
  let lines = 1;
  let x = 0;
  for (const node of nodes) {
    const w = itemOuterWidth(node);
    if (x > 0 && x + w > width + 0.5) {
      lines += 1;
      x = w;
    } else {
      x += w;
    }
  }
  return lines;
};

/**
 * 1) 量出每栏里最长的 6★ / 5★ 名单的自然宽度，写到该栏的 `--ai-six-w` / `--ai-five-w`
 *    作为两栏的**最大宽度**（同栏所有卡片等宽、5★ 栏起点对齐）；页面变窄时由 CSS flex
 *    按这两个最大宽度等比例收缩。
 * 2) **全局统一**判断：按并排时的实际列宽模拟换行，只要任意一条名单里任一星级会被挤成
 *    ≥3 行 → 所有卡池统一加 `.is-stacked` 改为上下两栏（要么全部左右、要么全部上下）。
 *    与「窄屏只显示一类寻访」的断点无关。
 */
const measureWidths = () => {
  if (typeof window === 'undefined' || typeof getComputedStyle !== 'function') return;
  const cols = [...colEls.values()];
  const colWidths = new Map();
  /* 1) 量每栏最长 6★ / 5★ 名单的自然宽度并写入变量 */
  for (const el of cols) {
    el.classList.add('ai-measuring');
    let six = 0;
    let five = 0;
    el.querySelectorAll('.ai-six').forEach((node) => {
      six = Math.max(six, node.getBoundingClientRect().width);
    });
    el.querySelectorAll('.ai-five').forEach((node) => {
      five = Math.max(five, node.getBoundingClientRect().width);
    });
    el.classList.remove('ai-measuring');
    if (six > 0) el.style.setProperty('--ai-six-w', `${Math.ceil(six)}px`);
    else el.style.removeProperty('--ai-six-w');
    if (five > 0) el.style.setProperty('--ai-five-w', `${Math.ceil(five)}px`);
    else el.style.removeProperty('--ai-five-w');
    colWidths.set(el, { six, five });
  }
  /* 2) 只要任意一条可见名单并排会挤成 ≥3 行 → 全局统一改上下栏 */
  let stackAll = false;
  for (const el of cols) {
    const { six, five } = colWidths.get(el);
    for (const ops of el.querySelectorAll('.ai-ops')) {
      const avail = ops.clientWidth;
      if (!avail) continue; /* 该栏当前不可见（窄屏隐藏的那一栏），显示后会再量 */
      let sixW = six;
      let fiveW = five;
      if (avail >= six + five + AI_RAR_GAP) {
        fiveW = avail - AI_RAR_GAP - six;
      } else if (six + five > 0) {
        const k = Math.max(0, avail - AI_RAR_GAP) / (six + five);
        sixW = six * k;
        fiveW = five * k;
      }
      const sixLines = countLines([...ops.querySelectorAll('.ai-six > *')], sixW);
      const fiveLines = countLines([...ops.querySelectorAll('.ai-five > *')], fiveW);
      if (sixLines >= 3 || fiveLines >= 3) {
        stackAll = true;
        break;
      }
    }
    if (stackAll) break;
  }
  for (const el of cols) {
    el.querySelectorAll('.ai-ops').forEach((ops) => ops.classList.toggle('is-stacked', stackAll));
  }
};

/** 进入页面才加载（不参与首屏） */
onMounted(() => {
  site.loadAiPredictions();
  nextTick(measureWidths);
  window.addEventListener('resize', measureWidths);
});
onBeforeUnmount(() => window.removeEventListener('resize', measureWidths));

/** 切服务器时加载新服的 AI 卡池预测 */
watch(() => site.server, (id) => site.loadAiPredictions(id));

/** 预测数据 / 展示模式（简洁↔图片）/ 窄屏切换栏位后，重新量宽度与是否改上下栏 */
watch([columns, () => site.avatarMode, () => site.aiColumn], () => nextTick(measureWidths));
</script>

<template>
  <div class="card ai-card">
    <div class="hd">
      <h2>AI卡池预测</h2>
      <span class="count">
        共 {{ rows.length }} 个卡池 · 已有官方名单 {{ matched }} 个<template
          v-if="matched"
        > · 命中 {{ totalHit }} / {{ totalPred }} 位</template>
      </span>
    </div>
    <div class="ai-note">
      AI 预测仅供参考，请以官方为准；有官方名单的卡池上栏为预测、下栏为官方名单，
      预测中命中官方名单的干员会加下划线。
    </div>

    <div v-if="site.aiPredictionError" class="empty">
      AI 卡池预测加载失败 — {{ site.aiPredictionError }}
      <button class="btn sm" type="button" @click="site.loadAiPredictions(site.server, { force: true })">重试</button>
    </div>
    <div v-else-if="site.aiPredictionLoading || !site.aiPredictionLoaded" class="empty">正在加载 AI 卡池预测…</div>
    <div v-else-if="!payload || !rows.length" class="empty">该服务器暂无 AI 卡池预测</div>

    <div v-else class="ai-cols">
      <section
        v-for="col in columns" :key="col.type" :ref="(el) => setColRef(col.type, el)"
        class="ai-col" :class="{ 'is-active': site.aiColumn === col.type }"
      >
        <div class="ai-col-hd">
          <span class="badge cat" :class="catClass(col.type)">{{ typeLabel(col.type) }}</span>
          <span class="ai-col-count">
            共 {{ col.rows.length }} 期<template v-if="gapCount(col)"> · 空缺 {{ gapCount(col) }} 处</template>
          </span>
        </div>
        <div v-if="!col.rows.length" class="empty">暂无{{ typeLabel(col.type) }}预测</div>
        <template v-for="it in col.items" :key="it.id">
          <!-- 断档空缺占位（如中坚甄选 / 跨年欢庆占位，或官方已公布但 AI 未预测） -->
          <div v-if="it.gap" class="ai-gap">
            <div class="ai-gap-hd">
              <span class="ai-gap-title">{{ typeLabel(col.type) }}空缺</span>
              <span class="pill-gap">空缺</span>
              <span class="ai-pool-date">{{ it.startDate }} ~ {{ it.endDate }}</span>
            </div>
            <div class="ai-gap-bd">
              <template v-if="!it.fillers.length">此期间无{{ typeLabel(col.type) }}预测</template>
              <template v-else>
                <span class="ai-gap-lead">{{
                  it.fillers.some((f) => f.type !== col.type)
                    ? '此期间由其他寻访占位：' : '官方已公布但 AI 未预测：'
                }}</span>
                <span v-for="f in it.fillers" :key="f.id" class="ai-gap-filler">
                  <span class="badge cat" :class="catClass(f.type)">{{ typeLabel(f.type) }}</span>{{ f.name }}
                </span>
              </template>
            </div>
          </div>
          <article v-else class="ai-pool" :class="'is-' + it.status">
            <header class="ai-pool-hd">
              <span
                class="ai-pool-name" :class="{ 'is-custom': it.officialBanner?.custom }"
                :data-tip="it.officialBanner?.custom ? '自定义卡池' : null"
              >{{ it.name }}</span>
              <span class="badge cat" :class="catClass(it.type)">{{ typeLabel(it.type) }}</span>
              <span v-if="it.status === 'live'" class="pill-live">进行中</span>
              <span v-else-if="it.status === 'pending'" class="pill-pending">未开始</span>
              <span v-else class="pill-ended">已结束</span>
              <span class="ai-pool-date">{{ it.startDate }} ~ {{ it.endDate }}</span>
              <span v-if="it.official" class="ai-hit-stat">
                命中 6★ {{ it.hit6 }}/{{ it.total6 }}<template v-if="it.total5"> · 5★ {{ it.hit5 }}/{{ it.total5 }}</template> · 合计 {{ it.hit }}/{{ it.total }}
              </span>
              <span v-else class="ai-unpub">尚未公布 · 纯预测</span>
            </header>

            <div class="ai-lane ai-lane-pred">
              <div class="ai-lane-label">AI 预测</div>
              <div class="ai-ops">
                <div class="ai-rar ai-six">
                  <span
                    v-for="o in sixOf(it.predicted)" :key="o.charId || o.scCharName" class="ai-op"
                    :class="{ 'is-hit': o.hit }"
                  ><OpTag :op="o" /></span>
                </div>
                <div class="ai-rar ai-five">
                  <span
                    v-for="o in fiveOf(it.predicted)" :key="o.charId || o.scCharName" class="ai-op"
                    :class="{ 'is-hit': o.hit }"
                  ><OpTag :op="o" /></span>
                </div>
              </div>
            </div>

            <div v-if="it.official" class="ai-lane ai-lane-official">
              <div class="ai-lane-label">官方名单</div>
              <div class="ai-ops">
                <div class="ai-rar ai-six">
                  <OpTag v-for="o in sixOf(it.official)" :key="o.charId || o.scCharName" :op="o" />
                </div>
                <div class="ai-rar ai-five">
                  <OpTag v-for="o in fiveOf(it.official)" :key="o.charId || o.scCharName" :op="o" />
                </div>
              </div>
            </div>
          </article>
        </template>
      </section>
    </div>
  </div>
</template>
