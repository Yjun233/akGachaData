<script setup>
/**
 * 干员 UP 预测 · 预测弹窗。
 *
 * 由 `PredictionsView` 在点击某位干员时挂载，只读、无副作用：
 *   · `row`  = `lib/predictions.js` 的 `predictionRows()` 一行（含 `pred` / `op`）
 *   · `asOf` = 预测基准日（`meta.asOf`）—— **必须显示**，因为文案里的「近几期内」
 *              都是相对这一天说的
 *   · `image`= 是否图片模式（头像）；**简洁模式显示名字首字**，与列表卡片一致
 *
 * ⚠️ 字段值可能是**空串**（限定的那几项、或模型没有该预测），统一显示成 `—`，
 *    不要拼进句子里。
 * ⚠️ 刻意**不 import store**：弹窗只吃 props，`verify-render` 可以裸 SSR 它
 *    （与 `CrossServerUpDialog` 同一做法）—— 所以 `image` 由外面传进来，不在这里读。
 */
import { onBeforeUnmount, onMounted } from 'vue';
import AvatarImg from './AvatarImg.vue';
import { nameInitial } from '../lib/avatars.js';
import { PRED_FIELD_ROWS, predTypeClass } from '../lib/predictions.js';

const props = defineProps({
  /** `predictionRows()` 的一行：`{ name, pred, op, rarity, profession }` */
  row: { type: Object, required: true },
  /** 预测基准日（meta.asOf） */
  asOf: { type: String, default: '' },
  /** 预测文件的 meta（模型版本 / 生成日等，只用于页脚小字） */
  meta: { type: Object, default: () => ({}) },
  /** 图片模式（`false` = 简洁模式：头像位换名字首字） */
  image: { type: Boolean, default: false },
});
const emit = defineEmits(['close']);

/** 空串 → `—`（`.trim()` 也挡住只有空白的脏数据） */
const textOf = (key) => String(props.row?.pred?.[key] ?? '').trim() || '—';

/** Esc 关窗 —— 挂在 window 上，不依赖哪个元素有焦点 */
function onKey(e) {
  if (e.key === 'Escape') emit('close');
}
onMounted(() => window.addEventListener('keydown', onKey));
onBeforeUnmount(() => window.removeEventListener('keydown', onKey));
</script>

<template>
  <div class="cbd-mask" @click.self="emit('close')">
    <div class="cbd-box pred-box" role="dialog" aria-modal="true" :aria-label="`${row.name} 的 UP 预测`">
      <div class="cbd-hd">
        <span class="h pred-hd">
          <AvatarImg v-if="image" :op="row.op || { scName: row.name }" shape="square" img-class="pred-av-lg" />
          <span v-else class="pred-init" aria-hidden="true">{{ nameInitial(row.name) }}</span>
          <span class="pred-hd-name">{{ row.name }}</span>
        </span>
        <button class="drawer-close" type="button" title="关闭" @click="emit('close')">✕</button>
      </div>

      <div class="pred-meta">
        <span class="badge cat" :class="predTypeClass(row.pred.op_type)">{{ row.pred.op_type || '—' }}</span>
        <span class="pred-meta-tag">★{{ row.rarity }}</span>
        <span class="pred-meta-tag">{{ row.profession || '—' }}</span>
        <span class="pred-asof">预测基准日 <b>{{ asOf || '—' }}</b></span>
      </div>

      <p class="pred-note">
        下面的文案（含「近几期内」「大概率」等）都以 <b>{{ asOf || '—' }}</b> 为基准日；
        空白项表示该干员没有这一项预测。
      </p>

      <div class="pred-rows">
        <div
          v-for="f in PRED_FIELD_ROWS" :key="f.key" class="pred-row"
          :class="{ empty: textOf(f.key) === '—' }"
        >
          <span class="k">{{ f.label }}</span>
          <span class="v">{{ textOf(f.key) }}</span>
        </div>
      </div>

      <div class="pred-foot">
        模型版本 <b>{{ meta.modelVersion || '—' }}</b>
        · 预测生成 {{ meta.dataGeneratedAt || '—' }}
      </div>
    </div>
  </div>
</template>
