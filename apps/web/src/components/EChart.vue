<script setup lang="ts">
/**
 * ECharts 壳：负责初始化/销毁/尺寸自适应，图表配置由父组件算好传入。
 *
 * 为什么单独抽组件：echarts 是命令式 API，塞进业务页会让「数据 → 视图」混在一起。
 */
import { onBeforeUnmount, onMounted, ref, watch } from 'vue';
import * as echarts from 'echarts';

const props = withDefaults(
  defineProps<{ option: echarts.EChartsOption; height?: string }>(),
  { height: '300px' },
);

const host = ref<HTMLDivElement | null>(null);
let chart: echarts.ECharts | null = null;
let observer: ResizeObserver | null = null;

function render(): void {
  if (!host.value) return;
  chart ??= echarts.init(host.value);
  chart.setOption(props.option, true);
}

onMounted(() => {
  render();
  observer = new ResizeObserver(() => chart?.resize());
  if (host.value) observer.observe(host.value);
});

watch(() => props.option, render, { deep: true });

onBeforeUnmount(() => {
  observer?.disconnect();
  chart?.dispose();
  chart = null;
});
</script>

<template>
  <div ref="host" :style="{ height, width: '100%' }" />
</template>
