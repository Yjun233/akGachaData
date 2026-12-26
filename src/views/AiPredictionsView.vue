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
 * 窄屏（≤1200px 或竖屏）只显示一栏，**顶栏**（AppTopbar）出现切换按钮
 * （默认常驻标准寻访，状态在 store 的 `aiColumn`），纯 CSS 控制显隐（两栏始终渲染，SSR 与宽屏一致）。
 * 干员标签复用 `OpTag`（跟随左栏「简洁 / 图片」模式，保留「限」「店」标记）。
 */
import { computed, onMounted, watch } from 'vue';
import { useSiteStore } from '../stores/site.js';
import OpTag from '../components/OpTag.vue';
import { CAT_CLASS, TYPE_LABEL } from '../lib/constants.js';

const site = useSiteStore();

const payload = computed(() => site.aiPredictions);
const rows = computed(() => site.aiPredictionRows);
/** 已有官方名单的卡池数 / 命中与预测总数（只在有官方名单的卡池里统计） */
const matched = computed(() => rows.value.filter((r) => r.official).length);
const totalHit = computed(() => rows.value.reduce((a, r) => a + (r.official ? r.hit : 0), 0));
const totalPred = computed(() => rows.value.reduce((a, r) => a + (r.official ? r.total : 0), 0));

/** 左右双栏：左 = 常驻标准寻访（double），右 = 常驻中坚寻访（classic） */
const columns = computed(() => [
  { type: 'double', rows: rows.value.filter((r) => r.type === 'double') },
  { type: 'classic', rows: rows.value.filter((r) => r.type === 'classic') },
]);

const typeLabel = (t) => TYPE_LABEL[t] || t || '—';
const catClass = (t) => CAT_CLASS[site.categories[t]] || 'c-oth';

/** 进入页面才加载（不参与首屏） */
onMounted(() => site.loadAiPredictions());

/** 切服务器时加载新服的 AI 卡池预测 */
watch(() => site.server, (id) => site.loadAiPredictions(id));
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
        v-for="col in columns" :key="col.type" class="ai-col"
        :class="{ 'is-active': site.aiColumn === col.type }"
      >
        <div class="ai-col-hd">
          <span class="badge cat" :class="catClass(col.type)">{{ typeLabel(col.type) }}</span>
          <span class="ai-col-count">共 {{ col.rows.length }} 期</span>
        </div>
        <div v-if="!col.rows.length" class="empty">暂无{{ typeLabel(col.type) }}预测</div>
        <article v-for="r in col.rows" :key="r.id" class="ai-pool" :class="'is-' + r.status">
          <header class="ai-pool-hd">
            <span class="ai-pool-name">{{ r.name }}</span>
            <span class="badge cat" :class="catClass(r.type)">{{ typeLabel(r.type) }}</span>
            <span v-if="r.status === 'live'" class="pill-live">进行中</span>
            <span v-else-if="r.status === 'pending'" class="pill-pending">未开始</span>
            <span v-else class="pill-ended">已结束</span>
            <span class="ai-pool-date">{{ r.startDate }} ~ {{ r.endDate }}</span>
            <span v-if="r.official" class="ai-hit-stat">
              命中 6★ {{ r.hit6 }}/{{ r.total6 }}<template v-if="r.total5"> · 5★ {{ r.hit5 }}/{{ r.total5 }}</template>
            </span>
            <span v-else class="ai-unpub">尚未公布 · 纯预测</span>
          </header>

          <div class="ai-lane ai-lane-pred">
            <div class="ai-lane-label">AI 预测</div>
            <div class="ai-ops">
              <span
                v-for="o in r.predicted" :key="o.charId || o.scCharName" class="ai-op"
                :class="{ 'is-hit': o.hit }"
              ><OpTag :op="o" /></span>
            </div>
          </div>

          <div v-if="r.official" class="ai-lane ai-lane-official">
            <div class="ai-lane-label">官方名单</div>
            <div class="ai-ops">
              <OpTag v-for="o in r.official" :key="o.charId || o.scCharName" :op="o" />
            </div>
          </div>
        </article>
      </section>
    </div>
  </div>
</template>
