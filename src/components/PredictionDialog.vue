<script setup>
/**
 * 干员 UP 预测 · 预测弹窗。
 *
 * 由 `PredictionsView` 在点击某位干员时挂载，只读、无副作用：
 *   · `row`  = `lib/predictions.js` 的 `predictionRows()` 一行（含 `pred` / `op`）
 *   · `asOf` = 预测基准日（`meta.asOf`）—— **必须显示**，因为文案里的「近几期内」
 *              都是相对这一天说的
 *   · `image`= 是否图片模式（头像）；**简洁模式显示名字首字**，与列表卡片一致
 *   · `serverLabel` = 当前服的显示名（国服 / 国际服 / 繁中服）—— 与**预测基准日**并排显示，
 *              因为不同服的发布日期、进度都不一样，只说「基准日」会让人分不清是哪一服
 *   · 头部第二行（徽章 / 星级 / 职业那一行）还带**实装日期**：本服已实装 → 本服日期；
 *     外服未实装 → 国服日期并注明（见 `releaseText`），免得看着像本服已上线
 *   · 脚注行末尾带一句免责「预测仅供参考，请以官方为准」
 *   · 基准日只出现在头部标签里（2026-12-19 用户要求删掉原来的说明段落）
 *
 * ⭐ **上次 UP / 上次进店**（2026-12-20 用户要求）**不再用预测产物里的文案**：
 *    改用本站卡池数据（含自定义）现算，由 `PredictionsView` 通过 `lastUpBanner` / `lastShopBanner`
 *    传进来（找不到 = null → 显示「无记录」）；文案后面跟一个【查看】按钮，
 *    点开 `BannerInfoDialog` 看那一期卡池（样式与跨服卡池对比的「查看」弹窗一致）。
 *
 * ⚠️ 字段值可能是**空串**（模型没有该预测），统一显示成 `—`，不要拼进句子里。
 * ⚠️ 空值行的状态类叫 `is-blank`，**不能**用 `empty` —— `empty` 是全站「空状态」块的样式
 *    （`main.css` 的 `.empty{padding:26px;text-align:center;…}`），挂到行上会把文字居中、
 *    行首缩进去（2026-12-19 用户报的就是这个）。
 * ⚠️ 刻意**不 import store**：弹窗只吃 props，`verify-render` 可以裸 SSR 它
 *    （与 `CrossServerUpDialog` 同一做法）—— 所以 `image` / `serverLabel` 都由外面传进来。
 */
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import AvatarImg from './AvatarImg.vue';
import BannerInfoDialog from './BannerInfoDialog.vue';
import { nameInitial } from '../lib/avatars.js';
import { opAlias } from '../lib/opFields.js';
import { PRED_FIELD_ROWS, bannerRecordText, predTypeClass, splitPredKeywords } from '../lib/predictions.js';

const props = defineProps({
  /** `predictionRows()` 的一行：`{ name, pred, op, rarity, profession }` */
  row: { type: Object, required: true },
  /** 预测基准日（meta.asOf） */
  asOf: { type: String, default: '' },
  /** 预测文件的 meta（模型版本 / 生成日等，只用于页脚小字） */
  meta: { type: Object, default: () => ({}) },
  /** 图片模式（`false` = 简洁模式：头像位换名字首字） */
  image: { type: Boolean, default: false },
  /** 当前服的显示名（国服 / 国际服 / 繁中服，取自站点 `metadata.servers`；空 = 不显示） */
  serverLabel: { type: String, default: '' },
  /** 上次 UP 的卡池（本站卡池数据现算；null = 无记录） */
  lastUpBanner: { type: Object, default: null },
  /** 上次进店的卡池（本站卡池数据现算；null = 无记录） */
  lastShopBanner: { type: Object, default: null },
  /** 干员表（名字 → 完整干员）—— 给干员名 / 卡池信息弹窗的日英名悬停提示用；不传就不写 title */
  operators: { type: Object, default: () => ({}) },
});
const emit = defineEmits(['close']);

/** 空串 → `—`（`.trim()` 也挡住只有空白的脏数据） */
const textOf = (key) => String(props.row?.pred?.[key] ?? '').trim() || '—';

/** 两行「上次…」对应的卡池对象（`last_up` / `last_shop`），其余字段没有 */
const bannerOf = (key) => (key === 'last_up'
  ? props.lastUpBanner
  : key === 'last_shop' ? props.lastShopBanner : null);

/** 这一行显示的文字：上次 UP / 上次进店按卡池数据写（无记录 = 「无记录」），其余用模型文案 */
const valueOf = (f) => (f.fromBanner ? bannerRecordText(bannerOf(f.key)) : textOf(f.key));

/** 点【查看】打开的那一期卡池（null = 关着）—— 叠在预测弹窗上面 */
const infoBanner = ref(null);

/** 「国服 · 」前缀（没有服务器名时为空）—— 拼在预测基准日前面，两件事一起看 */
const serverPrefix = computed(() => (props.serverLabel ? `${props.serverLabel} · ` : ''));

/**
 * 实装日文案：该服**已实装** → 直接给本服日期；**未实装**（该服日期为空或晚于今天）
 * → 改用国服日期并注明「国服」，否则外服会看着像已经上线了（2026-12-19 用户要求）。
 * `row.released` / `row.release` / `row.scRelease` 都由 `predictionRows()` 算好。
 */
const releaseText = computed(() => {
  const r = props.row || {};
  if (r.released) return `实装 ${r.release || '—'}`;
  return `国服实装 ${r.scRelease || '—'}`;
});

/** Esc 关窗 —— 挂在 window 上，不依赖哪个元素有焦点。
 *  子窗（卡池信息）开着时只关子窗，再按一次才关预测弹窗。 */
function onKey(e) {
  if (e.key !== 'Escape') return;
  if (infoBanner.value) {
    infoBanner.value = null;
    return;
  }
  emit('close');
}
onMounted(() => window.addEventListener('keydown', onKey));
onBeforeUnmount(() => window.removeEventListener('keydown', onKey));
</script>

<template>
  <div class="cbd-mask" @click.self="emit('close')">
    <div class="cbd-box pred-box" role="dialog" aria-modal="true" :aria-label="`${row.name} 的 UP 预测`">
      <div class="cbd-hd">
        <span class="h pred-hd">
          <AvatarImg v-if="image" :op="row.op || operators[row.name] || { scName: row.name }" shape="square" img-class="pred-av-lg" />
          <span v-else class="pred-init" aria-hidden="true">{{ nameInitial(row.name) }}</span>
          <span class="pred-hd-name" :title="opAlias(row.op || operators[row.name]) || undefined">{{ row.name }}</span>
        </span>
        <button class="drawer-close" type="button" title="关闭" @click="emit('close')">✕</button>
      </div>

      <div class="pred-meta">
        <span class="badge cat" :class="predTypeClass(row.pred.op_type)">{{ row.pred.op_type || '—' }}</span>
        <span class="pred-meta-tag">★{{ row.rarity }}</span>
        <span class="pred-meta-tag">{{ row.profession || '—' }}</span>
        <span class="pred-meta-tag pred-release">{{ releaseText }}</span>
        <span class="pred-asof">{{ serverPrefix }}预测基准日 <b>{{ asOf || '—' }}</b></span>
      </div>

      <div class="pred-rows">
        <div
          v-for="f in PRED_FIELD_ROWS" :key="f.key" class="pred-row"
          :class="{ 'is-blank': !f.fromBanner && textOf(f.key) === '—' }"
        >
          <span class="k">{{ f.label }}</span>
          <span class="v">
            <!-- 上次 UP / 上次进店：卡池数据文案 + 【查看】按钮 -->
            <template v-if="f.fromBanner">
              {{ valueOf(f) }}<button
                v-if="bannerOf(f.key)" class="xup pred-look" type="button"
                :title="`查看 ${bannerOf(f.key).scName} 的卡池信息`" @click="infoBanner = bannerOf(f.key)"
              >查看</button>
            </template>
            <!-- 模型文案：关键词逐段染色（轮换池 / 中坚池 / 进店，见 `splitPredKeywords`） -->
            <template v-else>
              <span v-for="(seg, i) in splitPredKeywords(valueOf(f))" :key="i" :class="seg.cls">{{ seg.text }}</span>
            </template>
          </span>
        </div>
      </div>

      <div class="pred-foot">
        模型版本 <b>{{ meta.modelVersion || '—' }}</b>
        <!-- 免责放在脚注同一行末尾（跟模型版本同档次要文字）。
             ⚠️ 后面的生成日期那一截是用户自己删掉的（2026-12-19），不要再补回去。 -->
        <span class="pred-disclaimer">预测仅供参考，请以官方为准</span>
      </div>
    </div>

    <!-- 上次 UP / 上次进店后面的【查看】：叠在本弹窗上面看那一期卡池 -->
    <BannerInfoDialog
      v-if="infoBanner" :banner="infoBanner" :highlight="row.name" :operators="operators"
      @close="infoBanner = null"
    />
  </div>
</template>
