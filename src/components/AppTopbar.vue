<script setup>
/**
 * 固定顶栏：折叠按钮 ☰ + 当前页标题 +（AI卡池预测页）栏位切换 +（统计页）1.1 / 1.2 / 2.1 / 2.2 定位 + 筛选按钮。
 * 顶栏宽度由 .layout 上的 nav-show / filter-show 类控制（停靠形态下会收进中间区域）。
 * 「标准寻访 / 中坚寻访」切换按钮只在 AI卡池预测页且窄屏时出现（宽屏两栏都显示），显隐由 CSS 控制。
 */
import { computed } from 'vue';
import { useRoute } from 'vue-router';
import { STAT_SECTIONS } from '../lib/constants.js';
import { useLayout } from '../composables/useLayout.js';
import { useSiteStore } from '../stores/site.js';

const route = useRoute();
const site = useSiteStore();
const { toggleNav, toggleFilter } = useLayout();

/** 当前页标题（统计页额外显示 1.1 / 1.2 / 2.1 / 2.2 定位按钮）
 *  「首次UP间隔」有两个版本（左栏二级菜单），标题带上版本名，免得看着一样 */
const TITLES = {
  banners: '卡池列表',
  stats: '出率提升记录',
  firstUp: '首次UP间隔 · 图表版',
  firstUpTable: '首次UP间隔 · 表格版',
  upHistory: 'UP 历史一览',
  predictions: '干员UP预测',
  aiPredictions: 'AI卡池预测',
  crossServer: '跨服卡池对比',
};

const title = computed(() => TITLES[route.name] ?? '');
const isStats = computed(() => route.name === 'stats');
const isAiPredictions = computed(() => route.name === 'aiPredictions');

/** 跳到统计页某个分节（用 scrollIntoView，避免污染路由 hash） */
function goTo(id) {
  document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
}
</script>

<template>
  <header class="topbar">
    <button class="tb-btn" type="button" title="页面导航" @click="toggleNav">
      <span class="glyph">☰</span>
    </button>
    <div class="tb-title">
      <span class="t">{{ title }}</span>
    </div>
    <div v-if="isAiPredictions" class="seg ai-type-toggle">
      <button
        type="button" :class="{ on: site.aiColumn === 'double' }"
        title="显示常驻标准寻访" @click="site.setAiColumn('double')"
      >标准寻访</button>
      <button
        type="button" :class="{ on: site.aiColumn === 'classic' }"
        title="显示常驻中坚寻访" @click="site.setAiColumn('classic')"
      >中坚寻访</button>
    </div>
    <div v-if="isStats" class="tb-toc">
      <a v-for="s in STAT_SECTIONS" :key="s.id" href="#" @click.prevent="goTo(s.id)">
        {{ s.label }}
      </a>
    </div>
    <div class="tb-spacer"></div>
    <button class="tb-btn" type="button" title="数据筛选" @click="toggleFilter">
      <span class="glyph">≡</span>筛选
    </button>
  </header>
</template>
