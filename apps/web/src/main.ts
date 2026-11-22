/**
 * 前端启动顺序：可选开启 MSW mock → 装 Pinia / Router / Element Plus → 挂载。
 *
 * 为什么 mock 要在挂载前 await：必须在第一个请求发出前把 Service Worker 注册好，
 * 否则首屏那几个请求会穿透到真实后端（没起后端时就是 502）。
 */

import { createApp } from 'vue';
import { createPinia } from 'pinia';
import ElementPlus from 'element-plus';
import 'element-plus/dist/index.css';
import App from './App.vue';
import { router } from './router';
import './styles/base.css';

async function bootstrap(): Promise<void> {
  if (import.meta.env.DEV && import.meta.env.VITE_USE_MOCK === 'true') {
    const { worker } = await import('./mocks/browser');
    await worker.start();
    console.info('[mock] MSW 已接管 /api 请求');
  }

  createApp(App).use(createPinia()).use(router).use(ElementPlus).mount('#app');
}

void bootstrap();
