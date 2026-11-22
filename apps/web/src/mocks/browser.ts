/**
 * MSW 浏览器端 worker。
 *
 * `public/mockServiceWorker.js` 由 `pnpm dlx msw init public` 生成，
 * 只在 `VITE_USE_MOCK=true` 时启用，生产构建不会带上它。
 */

import { setupWorker } from 'msw/browser';
import { handlers } from './handlers';

export const worker = setupWorker(...handlers);
