<script setup>
/**
 * 单期卡池信息弹窗（2026-12-20 用户加）。
 *
 * 用途：干员 UP 预测弹窗里「上次 UP / 上次进店」后面的【查看】按钮 —— 点开看**那一期卡池**
 * 的完整信息（名字 / 类型 / 起止日期 / 6★、5★ 出率提升名单）。
 *
 * 样式照搬 `CrossServerUpDialog`（跨服卡池对比的「查看」弹窗）：同一套 `.cbd-mask` 壳 +
 * `.xup-col` 卡片 + `.tag.r6/.r5` + `.mk.mk-lim/.mk.mk-shop` 标记；只是把三栏收成一栏。
 * 当前查看的那位干员画**深蓝下划线**（`.binfo-cur`，与跨服「差异对比」同一套标记语言）。
 *
 * ⚠️ 刻意**不 import store**（与 `CrossServerUpDialog` / `PredictionDialog` 同一做法）：
 *    属性全由外面传进来，`verify-render` 才能裸 SSR。
 * ⚠️ 它总是叠在预测弹窗上面 → 用 `.cbd-mask-top`（z-index 90）。
 */
import { computed, onBeforeUnmount, onMounted } from 'vue';
import { CAT_CLASS, TYPE_LABEL } from '../lib/constants.js';
import { opAlias } from '../lib/opFields.js';

const props = defineProps({
  /** 卡池对象（`site.allBanners` 里的一期） */
  banner: { type: Object, required: true },
  /** 要高亮的干员名（空串 = 不高亮） */
  highlight: { type: String, default: '' },
  /** 干员表（名字 → 完整干员）—— 给干员名的日英名悬停提示用；不传就不写 title */
  operators: { type: Object, default: () => ({}) },
});
const emit = defineEmits(['close']);

/**
 * UP 名单按星级分组（6★ 在前），**只列有人的组** —— 单期卡池不需要像三栏对比那样
 * 给空星级留位置。
 */
const groups = computed(() => {
  const byRarity = new Map();
  for (const o of props.banner?.upOperators || []) {
    const r = o?.rarity || 0;
    if (!byRarity.has(r)) byRarity.set(r, []);
    byRarity.get(r).push(o);
  }
  return [...byRarity.entries()]
    .sort((a, b) => b[0] - a[0])
    .map(([rarity, ops]) => ({ rarity, ops }));
});

/** Esc 关窗 —— 只关这一层（上层预测弹窗自己判断，见 `PredictionDialog` 的 `onKey`） */
function onKey(e) {
  if (e.key === 'Escape') emit('close');
}
onMounted(() => window.addEventListener('keydown', onKey));
onBeforeUnmount(() => window.removeEventListener('keydown', onKey));
</script>

<template>
  <div class="cbd-mask cbd-mask-top" @click.self="emit('close')">
    <div class="cbd-box binfo-box" role="dialog" aria-modal="true" :aria-label="`${banner.scName} 的卡池信息`">
      <div class="cbd-hd">
        <span class="h">{{ banner.scName }}</span>
        <button class="drawer-close" type="button" title="关闭" @click="emit('close')">✕</button>
      </div>

      <section class="xup-col">
        <h4>
          <span class="badge cat" :class="CAT_CLASS[banner.type]">{{ TYPE_LABEL[banner.type] || banner.type }}</span>
          <span class="xup-date">{{ banner.startDate }} ~ {{ banner.endDate }}</span>
        </h4>
        <template v-for="g in groups" :key="g.rarity">
          <div class="xup-sub">{{ g.rarity }}★</div>
          <div class="xup-ops">
            <span
              v-for="o in g.ops" :key="o.scCharName" class="tag"
              :class="['r' + o.rarity, { 'binfo-cur': o.scCharName === highlight }]"
              :title="opAlias(operators[o.scCharName]) || undefined"
            >
              <i v-if="o.isLimited" class="mk mk-lim" title="限定干员">限</i>
              <i v-if="o.isShop" class="mk mk-shop" title="商店兑换">店</i>{{ o.scCharName }}
            </span>
          </div>
        </template>
        <p v-if="!groups.length" class="xup-none">该卡池没有录入 UP 干员</p>
      </section>
    </div>
  </div>
</template>