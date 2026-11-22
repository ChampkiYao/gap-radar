import { defineStore } from 'pinia';
import { ref } from 'vue';

/**
 * 全局 UI 状态。
 *
 * 只放「跨页面」的东西：版本号、是否 mock、以及后面要加的全局提示。
 * 业务数据（岗位列表、匹配结果）放各自的 store，避免一个 store 变成上帝对象。
 */
export const useAppStore = defineStore('app', () => {
  const version = ref('0.1.0');
  const mockEnabled = ref(import.meta.env.VITE_USE_MOCK === 'true');

  return { version, mockEnabled };
});
