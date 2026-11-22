import { fileURLToPath, URL } from 'node:url';
import vue from '@vitejs/plugin-vue';
import { defineConfig } from 'vite';

/** 后端端口，和 apps/server 的 .env PORT 保持一致。 */
const API_TARGET = 'http://127.0.0.1:8788';

export default defineConfig({
  plugins: [vue()],
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
      // 直接指向 shared 源码：改类型不用重新 build 包。
      '@gap/shared': fileURLToPath(new URL('../../packages/shared/src/index.ts', import.meta.url)),
    },
  },
  server: {
    port: 5174,
    strictPort: true,
    proxy: {
      '/api': { target: API_TARGET, changeOrigin: true },
    },
  },
  build: {
    outDir: 'dist',
    sourcemap: true,
    // 500KB 警告阈值：Element Plus + ECharts 本身体积就不小，先接受并记录。
    chunkSizeWarningLimit: 1500,
  },
});
