# Gap Radar · 求职数据与缺口分析

从 BOSS 直聘采集真实岗位 → 用 LLM 对照简历打分 → 聚合缺失技能 → 输出「补什么最值」的优先级报告。

> 与 [JobPilot](https://github.com/handsomekai924/jobpilot) 的差别：JobPilot 解决「投哪些」，本项目解决「**补什么**」。
> 缺口不只数出现次数，还乘上薪资溢价、除以学习成本，给出可执行的优先级。

## 技术栈

| 层 | 选型 |
|---|---|
| 前端 | Vue 3.5 · Vite · TypeScript(strict) · Pinia · Vue Router · Element Plus · ECharts |
| 后端 | Node · Express 5 · better-sqlite3（本地单机） |
| 采集 | Playwright（持久化登录态，只读、限速、可暂停） |
| LLM | OpenAI 兼容接口（默认 DeepSeek），严格 JSON 输出 |

## 目录

```
apps/server    Express + SQLite：岗位导入、简历、匹配队列、缺口聚合
apps/web       Vue 3 控制台：岗位库 / 简历 / 匹配工作台 / 缺口报告 / 采集 / 设置
packages/shared 前后端共享的类型、zod schema、权重常量
data/          运行时数据（库文件、导入 JSON、Playwright profile，不进 git）
```

## 快速开始

```bash
pnpm install
cp .env.example .env        # 填 LLM_API_KEY
pnpm dev                    # 后端 8788 + 前端 5174
```

只跑后端：`pnpm dev:server`（`tsx watch`，改代码自动重启）。
只跑前端（带 mock，不需要后端）：`VITE_USE_MOCK=true pnpm dev:web`。

生产模式：`pnpm build` 后 `pnpm dev:server`，浏览器开 <http://127.0.0.1:8788>，前后端同一个端口。

## 当前进度

- [x] P0-1 仓库骨架、共享类型、数据层、健康检查
- [x] P0-2 岗位导入（jobpilot JSON）+ 薪资解析 + 列表/筛选/详情
- [x] P0-3 简历编辑（含学历/城市，用于硬性条件评分）
- [x] P0-4 单岗 / 批量匹配（并发 3、缓存、成本统计）+ 设置页（页面内配 key）
- [ ] P0-5 缺口聚合 + 优先级 + Markdown 导出
- [x] P1 采集器（Playwright，限速/暂停/续爬/日志）——待首次登录后验证抓取
- [ ] P2 ECharts 图表、历史对比、演示材料

## 校验

```bash
pnpm type-check   # tsc / vue-tsc，strict + noUncheckedIndexedAccess
pnpm lint         # eslint（no-explicit-any 为 error）
pnpm check:any    # 验收项：源码中不允许显式 any
pnpm build        # 前端构建
pnpm test         # 纯函数单测（薪资解析、聚合、优先级）
pnpm verify       # 以上串起来
```

## 合规与免责

本项目仅用于**个人求职**：只读采集公开岗位信息，不投递、不群发、不绕过风控；遇到验证码立即停止并等待人工处理。
请遵守 BOSS 直聘用户协议与相关法律法规，控制请求频率；因使用本项目导致的账号限制或法律后果由使用者自负。
