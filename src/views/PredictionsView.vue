<script setup>
/**
 * 干员 UP 预测（`/predictions`）。
 *
 * 中间是**当前服全部干员**的卡片列表（数据 = `predictions_<srv>.json` 的 `items`，
 * **限定干员已剔除**），点某一位 → 弹出预测弹窗（六行文案 + 预测基准日）。
 * 右栏筛选（`FilterDrawer` 的 `pane-predictions`）：星级 / 职业 / 干员。
 *
 * 干员展示跟左栏「简洁 / 图片」模式（`site.avatarMode`）走：
 *  - 简洁（默认）：**不显示头像**，头像位换成**名字首字**的占位块；
 *  - 图片：正方形头像（`AvatarImg`，加载中 / 失败退化成同一张首字占位图）。
 * ⚠️ 列表顺序由 `lib/predictions.js` 的 `predictionRows()` 定：实装日 → 星级 → 职业序 → 拼音。
 * ⚠️ 预测是**派生数据**（每天重算），不要并进 `banners` / 统计口径，
 *    否则自定义卡池、参考日期这些开关会莫名其妙影响预测。
 */
import { computed, onMounted, ref, watch } from 'vue';
import { useSiteStore } from '../stores/site.js';
import AvatarImg from '../components/AvatarImg.vue';
import PredictionDialog from '../components/PredictionDialog.vue';
import { nameInitial } from '../lib/avatars.js';
import { predTypeClass } from '../lib/predictions.js';

const site = useSiteStore();

const payload = computed(() => site.predictions);
const rows = computed(() => site.predictionRows);
const total = computed(() => site.predictionTotal);
const asOf = computed(() => site.predictionAsOf);

/** 图片模式（false = 简洁模式：头像位换首字占位） */
const isImage = computed(() => site.avatarMode === 'image');

/** 当前打开的那一行（`null` = 弹窗关着） */
const opened = ref(null);

/** 进入页面才加载预测（不参与首屏；见 store 的 `loadPredictions`） */
onMounted(() => site.loadPredictions());

/** 切服务器时关掉弹窗 —— 旧行属于旧服，留着会显示错人；顺手加载新服的预测 */
watch(() => site.server, (id) => {
  opened.value = null;
  site.loadPredictions(id);
});
</script>

<template>
  <div class="card pred-card">
    <div class="hd">
      <h2>干员 UP 预测</h2>
      <span class="count">
        预测基准日 <b>{{ asOf || '—' }}</b>
        · 共 {{ total }} 位<template v-if="rows.length !== total">（当前命中 {{ rows.length }} 位）</template>
      </span>
    </div>

    <div v-if="site.predictionError" class="empty">
      预测数据加载失败 — {{ site.predictionError }}
      <button class="btn sm" type="button" @click="site.loadPredictions(site.server, { force: true })">重试</button>
    </div>
    <div v-else-if="site.predictionLoading || !site.predictionLoaded" class="empty">正在加载预测数据…</div>
    <div v-else-if="!payload" class="empty">该服务器暂无预测数据</div>
    <div v-else-if="!rows.length" class="empty">没有符合条件的干员</div>

    <div v-else class="pred-grid">
      <button
        v-for="r in rows" :key="r.name" class="pred-op" type="button"
        :title="`查看 ${r.name} 的 UP 预测`" @click="opened = r"
      >
        <AvatarImg v-if="isImage" :op="r.op || { scName: r.name }" shape="square" img-class="pred-av" />
        <span v-else class="pred-init" aria-hidden="true">{{ nameInitial(r.name) }}</span>
        <span class="pred-op-main">
          <span class="pred-op-name">{{ r.name }}</span>
          <span class="pred-op-meta">
            ★{{ r.rarity }} · {{ r.profession || '—' }}
            <span class="badge cat pred-op-type" :class="predTypeClass(r.pred.op_type)">{{ r.pred.op_type || '—' }}</span>
          </span>
        </span>
      </button>
    </div>

    <PredictionDialog
      v-if="opened" :row="opened" :as-of="asOf" :meta="payload?.meta || {}" :image="isImage"
      @close="opened = null"
    />
  </div>
</template>
