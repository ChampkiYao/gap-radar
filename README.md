# Gap Radar · 求职数据与缺口分析

从 BOSS 直聘采集真实岗位（也支持手动粘贴其他渠道 JD）→ 用 LLM 对照简历打分 → 聚合缺失技能 → 输出「**补什么最值**」的优先级报告。

> 与 [JobPilot](https://github.com/handsomekai924/jobpilot) 的分工：JobPilot 解决「投哪些」，本项目解决「**补什么**」。
> 缺口不只数出现次数，还乘薪资溢价、除以学习成本、再按样本量打折。

## 功能

| 页面 | 能力 |
|---|---|
| 概览 | 岗位/匹配/花费/采集状态一屏；Top5 缺口直达报告 |
| 岗位库 | 筛选（关键词/薪资/经验/来源）、JD 抽屉、**粘贴 JD**（非 BOSS 岗位，自动识别字段）、批量兼容 jobpilot JSON |
| 简历 | PDF/DOCX/MD/TXT 上传 + AI 结构化、**原始文件存档与下载**、Markdown 编辑、技能/项目、多版本、**AI 优化建议**、**按岗位一键定制简历（打印另存 PDF）** |
| 匹配工作台 | 单岗/批量匹配（并发≤3）、实时进度、缓存、花费统计、结果详情（四项子分 + 招呼语一键复制） |
| 缺口报告 | 出现率 × 薪资溢价 ÷ 学习成本 × 置信度 → P0/P1/P2 排名，Top3 行动建议，导出 Markdown |
| 整理 | 过期岗位清理；按匹配结果分「推荐/可转岗/低性价比/不匹配」，**可转岗永不批量归档** |
| 投递 | 漏斗统计、状态/层级/跟进日期行内改；「投递包」抽屉收敛话术、材料、宝典、ATS、内推；**出发前确认清单**（薪资/地点/流程第一次聊就问，招聘原因/团队/面试形式约面后再问） |
| 采集 | Playwright + 本机 Chrome，登录态持久化；6 项采集条件；限速、暂停/续爬、验证码即停 |
| 设置 | LLM 配置与连通性测试、**招呼语偏好**、**黑名单规则** |

其他：**单岗面试宝典/押题**（岗位详情抽屉内）、**岗位整理**、**软删除归档**。

## 架构

```
Vue 3 前端 ──HTTP──> Express API ──> SQLite (better-sqlite3, WAL)
                         ├─ 采集服务：Playwright 持久化 profile + 队列 + 限速 + 断点
                         ├─ 匹配服务：LLM 并发池(≤3) + sha256 缓存 + JSON 修复重试 + 成本统计
                         └─ 报告服务：技能归一化 → 加权聚合 → 优先级 → Markdown
```

## 技术栈

- 前端：Vue 3.5 · Vite · TypeScript(strict) · Pinia · Vue Router · Element Plus · ECharts(预留)
- 后端：Node · Express 5 · better-sqlite3 · zod
- 采集：Playwright（`channel: 'chrome'`，复用本机 Chrome）
- LLM：OpenAI 兼容（默认 DeepSeek）

## 快速开始

```bash
pnpm install
cp .env.example .env         # 填 LLM_API_KEY（也可启动后在「设置」页填）
pnpm dev                     # 后端 8788 + 前端 5174
```

生产模式：`pnpm build` 后 `pnpm dev:server`，浏览器开 <http://127.0.0.1:8788>（前后端同端口）。

### 数据从哪来

1. **BOSS 采集**：采集页新建任务 → 弹窗扫码登录一次 → 自动抓列表 + JD；
2. **jobpilot 导入**：`pnpm data:export -- --db "<jobpilot.db>"` 再 `pnpm data:import`；
3. **手动粘贴**：岗位库 →「粘贴 JD」，适合猎聘/拉勾/官网岗位。

## 常用命令

```bash
pnpm dev            # 前后端一起跑
pnpm type-check     # tsc + vue-tsc（strict + noUncheckedIndexedAccess）
pnpm lint           # eslint（禁显式 any）
pnpm check:any      # 验收项：源码无 any
pnpm test           # 42 条纯函数单测（薪资/聚合/归一化/整理/URL/手动 JD）
pnpm build          # 前端构建
pnpm verify         # 以上串联
```

## 目录

```
apps/server    Express + SQLite：岗位、简历、匹配、报告、采集、设置
apps/web       Vue 3 控制台：8 个页面
packages/shared 前后端共享类型、zod schema、权重与技能成本表、BOSS 筛选项
data/          运行时数据（库、导入 JSON、Playwright profile，不进 git）
docs/          设计稿与学习材料
```

## 数据模型（要点）

- `jobs`：原始文案 + 解析后的薪资区间；`source` 区分 boss/manual；`archived_at` 软删除
- `resume`：多版本 + 学历/城市（hard 分需要）
- `analysis` / `matches`：批次与单岗结果，子分 + 招呼语 + 缓存标记 + token
- `gap_reports`：报告快照（可重复生成、可对比）
- `llm_cache`：sha256(模型+prompt版本+简历+JD+招呼语偏好) → 结果
- `blacklist_rules`：公司名/关键词包含匹配
- `crawl_tasks` / `crawl_logs`：状态机 + 断点 + 日志

## 关键设计

1. **LLM 给四项子分，后端加权**：`score = 0.4·技能 + 0.2·经验 + 0.2·业务 + 0.2·硬性`，改权重不用重跑模型。
2. **缺口优先级** = `100 × (0.5·出现率归一 + 0.3·薪资溢价归一 + 0.2·省力得分) × 置信度`，置信度 = 覆盖数/5（防冷门高薪岗位冲榜）。
3. **技能归一化**：React Hooks / React Router → React，整句描述直接丢弃。
4. **可转岗保护**：相邻职能或「缺口里 ≥2 个一周能补」的岗位单独一档，永不批量归档。
5. **采集合规**：只读、每页 2-4 秒、每条 0.8-1.5 秒、单任务 ≤10 页、验证码即停、不投递。

## 合规与免责

本项目仅用于**个人求职**：只读公开岗位信息，不自动发送消息、不投递、不绕过风控。
请遵守 BOSS 直聘用户协议与相关法律法规；因使用本项目导致的账号限制或法律后果由使用者自负。

## 更多

- [docs/learning.md](docs/learning.md)：用前端视角讲清后端概念与四个算法（推荐先看）
- [docs/design-v0.1.md](docs/design-v0.1.md)：最初的设计稿（数据模型/API 契约/页面草图）
