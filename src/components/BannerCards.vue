<script setup>
/**
 * 卡池列表（窄屏卡片视图）。
 * 固定列宽的宽表格在手机上会溢出屏外，所以 (max-width:640px) 改用卡片。
 *
 * ⭐ 卡池名称同样可点击复制（2026-10-19 加，与宽屏表格共用
 * `composables/useBannerCopy.js`）—— 手机端其实更常用到这个功能。
 */
import { TYPE_LABEL, CAT_CLASS } from '../lib/constants.js';
import { useSiteStore } from '../stores/site.js';
import { useBannerCopy } from '../composables/useBannerCopy.js';
import OpTag from './OpTag.vue';

defineProps({
  rows: { type: Array, required: true },
});

const site = useSiteStore();
const { copyBanner, stateOf } = useBannerCopy();

/** 进行中 = 参考日期落在 [开始日, 结束日) —— **结束日当天算已关闭**（2026-10-01 口径） */
const isLive = (b) => b.startDate <= site.today && site.today < b.endDate;
/** 未开始 = 开始日**晚于今天**（按日期判、不按来源，见 main.css 的 .pill-pending 注释） */
const isPending = (b) => b.startDate > site.today;
const opsOf = (b, rarity) => b.upOperators.filter((o) => o.rarity === rarity);
</script>

<template>
  <div class="bcard-list">
    <div v-if="!rows.length" class="empty">没有符合条件的卡池</div>
    <div v-for="b in rows" :key="b.id" class="bcard">
      <div class="bcard-hd">
        <button
          class="bcard-name bn-name" type="button" title="点击复制这个卡池的信息"
          @click="copyBanner(b)"
        >{{ b.scName }}</button>
        <i
          v-if="stateOf(b.id)" class="copy-tip" :class="stateOf(b.id)"
        >{{ stateOf(b.id) === 'ok' ? '已复制' : '复制失败' }}</i>
        <span v-if="isLive(b)" class="pill-live">进行中</span>
        <span v-else-if="isPending(b)" class="pill-pending">未开始</span>
      </div>
      <div class="bcard-meta">
        <span class="bcard-date">{{ b.startDate }} ~ {{ b.endDate }}</span>
        <span class="badge cat" :class="CAT_CLASS[site.categories[b.type]]">{{ TYPE_LABEL[b.type] }}</span>
      </div>
      <div class="bcard-row">
        <span class="k">出率提升 6★</span>
        <span class="v">
          <span v-if="!opsOf(b, 6).length" class="dash">—</span>
          <OpTag v-for="o in opsOf(b, 6)" :key="o.scCharName" :op="o" />
        </span>
      </div>
      <div class="bcard-row">
        <span class="k">出率提升 5★</span>
        <span class="v">
          <span v-if="!opsOf(b, 5).length" class="dash">—</span>
          <OpTag v-for="o in opsOf(b, 5)" :key="o.scCharName" :op="o" />
        </span>
      </div>
    </div>
  </div>
</template>
