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
 *    ⚠️ 2026-12-26 用户要求：点【查看】**不再弹子窗**，而是把卡池信息面板显示在
 *       本弹窗**右边**；同一天二次调整（用户定）：
 *         · 宽屏：预测弹窗**保持居中**（不被面板挤得靠左），面板贴在右边、宽度随剩余空间收缩；
 *         · 窄屏（<1320px）：面板允许盖在预测弹窗上面，但顶边避开当前那枚按钮
 *           （`--bf-top`，见 `placeInfo`），且**正在查看的那一行按钮变成【收起】、再点收回**。
 *
 * ⚠️ 字段值可能是**空串**（模型没有该预测），统一显示成 `—`，不要拼进句子里。
 * ⚠️ 空值行的状态类叫 `is-blank`，**不能**用 `empty` —— `empty` 是全站「空状态」块的样式
 *    （`main.css` 的 `.empty{padding:26px;text-align:center;…}`），挂到行上会把文字居中、
 *    行首缩进去（2026-12-19 用户报的就是这个）。
 * ⚠️ 刻意**不 import store**：弹窗只吃 props，`verify-render` 可以裸 SSR 它
 *    （与 `CrossServerUpDialog` 同一做法）—— 所以 `image` / `serverLabel` 都由外面传进来。
 */
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from 'vue';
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

/** 正在查看哪一行的卡池（'last_up' / 'last_shop'；空串 = 没开） */
const infoKey = ref('');
/** 正在查看的那一期卡池（null = 没开） */
const infoBanner = computed(() => (infoKey.value ? bannerOf(infoKey.value) : null));

/** 窄屏（盖在预测弹窗上的模式）下面板顶边：= 当前【收起】按钮底边 + 8px（CSS 的 --bf-top） */
const infoTop = ref(0);
const infoStyle = computed(() => (infoTop.value ? { '--bf-top': `${infoTop.value}px` } : {}));

/** 两枚【查看】按钮的 DOM（窄屏定位用：面板要避开当前这枚按钮） */
const lookBtns = {};
const setLookBtn = (key, el) => { if (el) lookBtns[key] = el; };

/** 按当前按钮的位置重算面板顶边（宽屏用不到——CSS 媒体查询下它是绝对定位在右侧的） */
function placeInfo() {
  const el = infoKey.value ? lookBtns[infoKey.value] : null;
  infoTop.value = el ? Math.round(el.getBoundingClientRect().bottom + 8) : 0;
}

/** 点【查看】/【收起】：正在看的这一行再点就收回；否则切到这一行对应的卡池 */
function onLook(key) {
  if (infoKey.value === key) {
    infoKey.value = '';
    return;
  }
  infoKey.value = key;
  nextTick(placeInfo);
}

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
 *  卡池信息面板开着时只关面板（按钮同时变回【查看】），再按一次才关预测弹窗。 */
function onKey(e) {
  if (e.key !== 'Escape') return;
  if (infoKey.value) {
    infoKey.value = '';
    return;
  }
  emit('close');
}
/** 窗口尺寸变了要重算窄屏下面板的顶边（避免它盖回按钮） */
const onResize = () => { if (infoKey.value) placeInfo(); };
onMounted(() => {
  window.addEventListener('keydown', onKey);
  window.addEventListener('resize', onResize);
});
onBeforeUnmount(() => {
  window.removeEventListener('keydown', onKey);
  window.removeEventListener('resize', onResize);
});
</script>

<template>
  <div class="cbd-mask" @click.self="emit('close')">
    <!-- 预测弹窗 + 右侧卡池信息面板（点【查看】时才出现）；见 `.pred-duo`。
         ⚠️ `.pred-duo` 是撑满遮罩内容区的透明 flex 容器（宽 100%），点它空白处也要能关窗 ——
            所以这里同样挂 `@click.self`，否则弹窗左右两侧那一带点到的是它而不是 `.cbd-mask`。 -->
    <div class="pred-duo" @click.self="emit('close')">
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
                  v-if="bannerOf(f.key)" :ref="(el) => setLookBtn(f.key, el)"
                  class="xup pred-look" :class="{ 'is-on': infoKey === f.key }" type="button"
                  :title="`${infoKey === f.key ? '收起' : '查看'} ${bannerOf(f.key).scName} 的卡池信息`"
                  @click="onLook(f.key)"
                >{{ infoKey === f.key ? '收起' : '查看' }}</button>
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

      <!-- 上次 UP / 上次进店后面的【查看】：在预测弹窗右边（宽屏）/ 盖在预测弹窗上（窄屏，避开当前按钮） -->
      <BannerInfoDialog
        v-if="infoBanner" :banner="infoBanner" :highlight="row.name" :operators="operators"
        :style="infoStyle" @close="infoKey = ''"
      />
    </div>
  </div>
</template>
