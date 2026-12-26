<script setup>
/**
 * 干员 UP 预测（`/predictions`）。
 *
 * 中间是**当前服全部干员**的卡片列表（数据 = `predictions_<srv>.json` 的 `items`，
 * **限定干员、该服还没实装的都照常显示**，后者整批排在末尾），点某一位 → 弹出预测弹窗（服务器 + 预测基准日 + 六行文案）。
 * 右栏筛选（`FilterDrawer` 的 `pane-predictions`）：星级 / 职业 / 干员 / 隐藏限定干员（2026-12-26 加）。
 *
 * 干员展示跟左栏「简洁 / 图片」模式（`site.avatarMode`）走：
 *  - 简洁（默认）：**不显示头像**，头像位换成**名字首字**的占位块；
 *  - 图片：正方形头像（`AvatarImg`，加载中 / 失败退化成同一张首字占位图）。
 * ⚠️ 列表顺序由 `lib/predictions.js` 的 `predictionRows()` 定：已实装（本服实装日升序）→ 未实装垫底（国服实装日升序）→ 同日限定在前 → 星级 → 职业序 → 拼音。
 * ⚠️ 右栏「干员」选中的那批**只高亮、不过滤**（2026-12-20 用户要求），配色随干员类型
 *    （标准黄 / 中坚蓝 / 限定紫）；星级 / 职业仍然是真过滤。
 * ⚠️ 预测是**派生数据**（每天重算），不要并进 `banners` / 统计口径，
 *    否则自定义卡池、参考日期这些开关会莫名其妙影响预测。
 * ⚠️ 例外：弹窗里「上次 UP / 上次进店」**不用预测产物文案**，改按本站卡池数据现算
 *    （`allBanners`，含自定义；见 `lastBanners`，2026-12-20 用户要求）。
 */
import { computed, onMounted, ref, watch } from 'vue';
import { useSiteStore } from '../stores/site.js';
import AvatarImg from '../components/AvatarImg.vue';
import PredictionDialog from '../components/PredictionDialog.vue';
import { nameInitial } from '../lib/avatars.js';
import { opAlias } from '../lib/opFields.js';
import { lastUpShopBanners, predTypeClass, predTypeLabel, releaseYearMonth } from '../lib/predictions.js';

const site = useSiteStore();

const payload = computed(() => site.predictions);
const rows = computed(() => site.predictionRows);
const total = computed(() => site.predictionTotal);
const asOf = computed(() => site.predictionAsOf);

/**
 * 当前服的**显示名**（国服 / 国际服 / 繁中服）—— 弹窗里与预测基准日并排显示。
 * 用**产物自己的 `meta.server`**（预测文件按服分份），查不到就退回当前选中的服；
 * 标签取自站点 `metadata.servers`，与左栏下拉、自设卡池弹窗同一份文案。
 */
const serverLabel = computed(() => {
  const id = payload.value?.meta?.server || site.server;
  return site.servers.find((x) => x.id === id)?.label || id;
});

/** 图片模式（false = 简洁模式：头像位换首字占位） */
const isImage = computed(() => site.avatarMode === 'image');

/** 当前打开的那一行（`null` = 弹窗关着） */
const opened = ref(null);

/**
 * 右栏「干员」选中的那批人 —— **只用来高亮卡片，不再过滤列表**（2026-12-20 用户改口径）。
 * 配色跟着干员类型走（方案 C「高亮笔」）：标准黄 / 中坚蓝 / 限定紫，见 `.pred-op.is-picked`。
 * ⚠️ 排序口径没变，高亮的人不会自动浮到前面。
 */
const picked = computed(() => new Set(site.predFilters.ops));
const PICK_CLS = { 'c-std': 'pk-std', 'c-mid': 'pk-mid', 'c-lim': 'pk-lim' };
/** 卡片的高亮配色类：跟着 `op_type` 走，未知类型给灰（`pk-oth`） */
const pickClass = (row) => PICK_CLS[predTypeClass(row.pred?.op_type)] || 'pk-oth';

/**
 * 打开的这一位的「上次 UP / 上次进店」卡池 —— **按本站卡池数据现算**（2026-12-20 用户要求）：
 * 取 `allBanners`（正式 + 自定义，总是含自定义）里**已开始**的最近一期；查不到 → null（弹窗写「无记录」）。
 * 不用预测产物里的 `last_up` / `last_shop` 文案（模型口径与本站数据可能对不上）。
 */
const lastBanners = computed(() => (opened.value
  ? lastUpShopBanners(site.allBanners, opened.value.name, site.today)
  : { up: null, shop: null }));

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
        :class="picked.has(r.name) ? ['is-picked', pickClass(r)] : []"
        :title="`查看 ${r.name} 的 UP 预测`" @click="opened = r"
      >
        <AvatarImg v-if="isImage" :op="r.op || { scName: r.name }" shape="square" img-class="pred-av" />
        <span v-else class="pred-init" aria-hidden="true">{{ nameInitial(r.name) }}</span>
        <span class="pred-op-main">
          <span class="pred-op-top">
            <span class="pred-op-name" :title="opAlias(r.op || site.operators[r.name]) || undefined">{{ r.name }}</span>
            <!-- 卡片右上角的实装年月（本服实装日，2026-12-26 用户加）；没有实装日就空着。
                 放在名字那一行的 flex 里（不是整张卡的第三个 flex 子项），避免挤占副标题行宽导致类型胶囊换行 -->
            <span class="pred-rel" :title="r.release ? `实装 ${r.release}` : undefined">{{ releaseYearMonth(r.release) }}</span>
          </span>
          <span class="pred-op-meta">
            <span class="pred-op-stars">★{{ r.rarity }} · {{ r.profession || '—' }}</span>
            <span class="badge cat pred-op-type" :class="predTypeClass(r.pred.op_type)">{{ predTypeLabel(r.pred.op_type) }}</span>
          </span>
        </span>
      </button>
    </div>

    <PredictionDialog
      v-if="opened" :row="opened" :as-of="asOf" :meta="payload?.meta || {}" :image="isImage"
      :server-label="serverLabel" :operators="site.operators"
      :last-up-banner="lastBanners.up" :last-shop-banner="lastBanners.shop"
      @close="opened = null"
    />
  </div>
</template>
