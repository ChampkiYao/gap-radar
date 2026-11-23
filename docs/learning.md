# 学习材料：用前端视角看懂这个项目

> 目标不是「会背概念」，而是你下次写前端时能想起：**这里其实和那边是一回事**。

## 一、概念对照表

| 后端/工程概念 | 你熟悉的前端对应物 | 在本项目哪里 |
|---|---|---|
| Express 路由 | Vue Router 的路由表 | `apps/server/src/routes/*.ts` |
| 中间件 | Vue 的全局守卫 / axios 拦截器 | `apps/server/src/index.ts`（json 解析、错误壳） |
| zod 校验 | 表单校验规则（el-form rules） | `packages/shared/src/schemas.ts` |
| SQLite 表 | Pinia 里的 state 结构，但持久化 | `apps/server/src/db/schema.sql` |
| SQL 查询 | 对数组做 filter/map/sort | `services/jobs/query.ts`（拼 WHERE） |
| 事务 | 一次性 `$patch` 多个 store，要么全成要么全不成 | `services/jobs/import.ts` |
| 外键 / 级联删除 | 删父级时清掉子级缓存 | `matches`、`analysis_jobs` |
| 软删除 | 不给数组 `splice`，而是打 `deletedAt` 标记 | `jobs.archived_at` |
| 并发池 | `Promise.all` 但限制同时 ≤3 个 | `services/analysis/runner.ts`（p-limit） |
| 缓存 | `computed` 的缓存，但跨进程 | `llm_cache` + sha256 key |
| 任务队列 | 前端大文件分片上传的进度状态机 | `crawl_tasks.status` |
| SSE / 轮询 | 进度条靠定时拉接口 | `AnalysisView.vue` 每 1.5s 轮询 |
| 共享类型 | 组件 props 的 interface | `packages/shared/src/types.ts` |

## 二、四个算法（按重要性）

### 1. 评分：为什么不让 LLM 直接给总分

LLM 只输出四项子分（技能/经验/业务/硬性），后端算：

```
score = 0.4×技能 + 0.2×经验 + 0.2×业务 + 0.2×硬性
```

好处：
- 改权重不用重跑模型（子分存在库里，重算 0 成本）；
- 详情页能画「哪一项拖后腿」；
- 公式是纯函数，可单测（`tests/gap.test.ts`）。

### 2. 缺口优先级：为什么 TinyMCE 排不到第一

第一版报告里，某个只出现 1 次的冷门库因为岗位薪资高，冲到了第一。修法两刀：

1. **归一化**（`skill-canonical.ts`）：`React Hooks`、`React Router` 都归到 `React`，整句描述（含括号/顿号/「经验」「优先」）直接丢；
2. **置信度**：`priority = 基础分 × min(覆盖数/5, 1)`，样本太少的技能自动降权。

公式：

```
基础分 = 100 × (0.5×min(出现率/50%, 1)
              + 0.3×clamp((薪资溢价-1)/0.5, 0, 1)
              + 0.2×(1-(学习成本-1)/2))
```

### 3. 岗位整理：为什么「可转岗」不会被删

判定顺序（`services/jobs/triage.ts`）：

```
分数 ≥ 阈值 且 薪资达标      → 推荐
分数 ≥ 阈值 但 薪资低        → 低性价比（可归档）
分数低，但标题是相邻职能
      或缺口里 ≥2 个一周能补 → 可转岗（永不归档）
其余                        → 不匹配（可归档）
```

「顺序」就是保护机制：先判可转岗，再判不匹配。

### 4. 缓存：为什么改提示词会让缓存失效

```ts
key = sha256(模型 + prompt版本 + 简历指纹 + 招呼语偏好 + JD 全文)
```

任何一项变了 key 就变，旧结果自动不命中。这也是为什么改 prompt 要 `PROMPT_VERSION + 1`。

## 三、代码地图

| 想看什么 | 打开 |
|---|---|
| 岗位怎么查、怎么筛 | `apps/server/src/services/jobs/query.ts` |
| 导入怎么做到幂等 | `services/jobs/import.ts`（`on conflict do update`） |
| 手动 JD 怎么识别 | `services/jobs/manual.ts` |
| 匹配怎么跑、怎么记进度 | `services/analysis/runner.ts` |
| 单岗匹配 + 修复重试 | `services/analysis/match.ts` |
| 缺口怎么聚合 | `services/gap/aggregate.ts` |
| 技能怎么归一 | `services/gap/skill-canonical.ts` |
| 采集怎么限速/暂停 | `services/crawl/runner.ts` |
| 前端状态怎么管 | `apps/web/src/stores/*.ts` |
| 接口怎么封装 | `apps/web/src/api/*.ts` |

## 四、推荐阅读顺序

1. `packages/shared/src/types.ts` —— 先看数据长什么样；
2. `apps/server/src/services/jobs/query.ts` —— 一个完整的「查库 + 拼条件」例子；
3. `apps/server/src/services/analysis/match.ts` —— 一次 LLM 调用的完整链路（缓存→调用→解析→重试）；
4. `apps/server/src/services/gap/aggregate.ts` —— 纯函数 + 单测，最适合照着写；
5. `apps/web/src/views/AnalysisView.vue` —— 轮询进度 + 结果表的完整页面。

## 五、几个「为什么」

- **为什么不用 ORM**：单机工具、表就 10 张，手写 SQL 更直观，也更容易看清索引与事务。
- **为什么同步驱动**（better-sqlite3）：没有 await 地狱，事务里想读就读；代价是长查询阻塞，所以长任务都放队列。
- **为什么软删除**：匹配结果、缺口报告都引用岗位 id，物理删会让历史报告指向空；归档只打时间戳。
- **为什么把 LLM 调用放后台**：一个批次几分钟，HTTP 请求扛不住；创建接口立刻返回 id，前端轮询。
- **为什么采集要「先登录再抓」**：未登录时搜索接口会被安全页拦截，先抓会被误判成风控。
