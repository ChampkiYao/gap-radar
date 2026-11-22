/// <reference types="vite/client" />

/**
 * 自定义环境变量：Vite 只会注入 `VITE_` 前缀，
 * 在这里声明后 `import.meta.env.VITE_USE_MOCK` 才是有类型的 string | undefined。
 */
interface ImportMetaEnv {
  /** 设为 'true' 时用 MSW 拦截 /api，前端可脱离后端独立开发。 */
  readonly VITE_USE_MOCK?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
