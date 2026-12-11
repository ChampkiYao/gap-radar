# Gap Radar · 求职数据与缺口分析

> 从 BOSS 直聘采集真实岗位 → 用 LLM 对照简历打分 → 聚合缺失技能 → 输出「补什么最值」的优先级报告。
>
> 和 [JobPilot](https://github.com/handsomekai924/jobpilot) 的分工：JobPilot 解决「投哪些」，本项目解决「补什么」。
> 缺口不只看出现次数，还乘薪资溢价、除以学习成本、再按样本量打折。

![CI](https://github.com/ChampkiYao/gap-radar/actions/workflows/ci.yml/badge.svg)
![License](https://img.shields.io/badge/license-MIT-blue)
![Status](https://img.shields.io/badge/status-v0.1%20WIP-yellow)

> **状态**：v0.1，个人求职场景打磨而来，功能闭环可用；「AI 私人教练」在 Roadmap 里，尚未实现。

## 这是什么

Gap Radar 是一个**给自己用的求职数据工具**：把招聘网站上的真实岗位采下来，用 LLM 对照你的简历打分，再聚合出「这批岗位普遍缺什么技能、先补哪个最划算」。

它不解决「投哪些岗位」（那是 [JobPilot](https://github.com/handsomekai924/jobpilot) 的事），而是回答三个问题：

- 我投的这批岗位，反复卡在哪些技能上？
- 缺口里补哪个性价比最高（覆盖广 × 薪资溢价 ÷ 学习成本）？
- 换一份简历版本后，缺口变了没有？

**适合**：正在找前端 / 中后台 / 投放类岗位，愿意自己配 LLM key、接受本地单用户工具的人。
**不适合**：想要开箱即用、多人协作、或自动投递的人——这些本项目没有，也不打算做。

## 演示

![操作演示](docs/screenshots/demo.gif)

> 演示数据是虚构岗位，录制自 `pnpm demo` 的隔离环境，不包含真实求职记录。

## 截图

| 缺口报告 | 岗位库 |
|---|---|
| ![缺口报告](docs/screenshots/gap.png) | ![岗位库](docs/screenshots/jobs.png) |

![概览](docs/screenshots/overview.png)

> 截图来自内置的演示数据（虚构公司/人名），不是真实求职记录。

## 功能

| 页面 | 能力 |
|---|---|
| 概览 | 岗位/匹配/花费/采集状态一屏；Top5 缺口直达报告 |
| 岗位库 | 筛选（关键词/薪资/经验/来源）、JD 抽屉、粘贴 JD（非 BOSS，自动识别字段）、批量兼容 jobpilot JSON、从 BOSS 链接直接抓取 |
| 简历 | PDF/DOCX/MD/TXT 上传 + AI 结构化、原始文件存档与下载、多版本、AI 优化建议、按岗位一键定制（打印另存 PDF） |
| 匹配工作台 | 单岗/批量匹配（并发 ≤3）、实时进度、缓存、花费统计、结果详情（四项子分 + 招呼语一键复制） |
| 缺口报告 | 出现率 × 薪资溢价 ÷ 学习成本 × 置信度 → P0/P1/P2 排名；业务方向过滤；导出 Markdown |
| 技能性价比榜 | 通用市场榜 + 「对我而言」个性化（考虑熟练/了解/缺口/方向），并单列「市场看好、你还没纳入的」盲区 |
| 整理 | 过期岗位清理；按匹配结果分「推荐/可转岗/低性价比/不匹配」，可转岗永不批量归档 |
| 投递 | 漏斗统计、状态/层级/跟进日期行内改；投递包抽屉（招呼语、材料、宝典、ATS、内推）；出发前确认清单 |
| 采集 | 裸 CDP 驱动本机 Edge/Chrome，登录态持久化，5 项采集条件；限速、暂停/续爬、验证码即停 |
| 设置 | LLM 配置与连通性测试、招呼语偏好、黑名单规则、求职方向、夜间任务 |

其他：单岗面试宝典/押题、软删除归档、数据导出 JSON。

## 快速开始

要求：Node ≥ 22、pnpm、本机装有 Edge 或 Chrome。

### 演示模式（不碰真实数据）

```bash
pnpm install
pnpm demo:seed     # 生成 data/demo/app.db（虚构数据）
pnpm build
pnpm demo          # http://127.0.0.1:8790
```

Windows 也可以双击 `start-demo.bat`。

### 真实使用

```bash
pnpm install
cp .env.example .env     # Windows: copy .env.example .env
pnpm dev                 # 后端 8788 + 前端 5174
```

生产模式：`pnpm build` 后 `pnpm dev:server`，浏览器开 <http://127.0.0.1:8788>（前后端同端口）。
Windows 双击 `start.bat` 即可。

LLM key 可以在 `.env` 填，也可以启动后去「设置」页填。

## 使用说明

从第一次登录采集，到看缺口报告、管投递，见 **[docs/USAGE.md](docs/USAGE.md)**。

## 架构

```mermaid
flowchart LR
  A[Vue 3 前端] -->|HTTP /api| B[Express API]
  B --> C[(SQLite / better-sqlite3)]
  B --> D[采集服务<br/>裸 CDP + 独立 profile]
  B --> E[匹配服务<br/>LLM + 缓存 + 并发]
  B --> F[报告服务<br/>技能归一化 → 加权聚合]
```

- **采集**：不用 Playwright 注入（会被 BOSS 检测后把页面重置成 `about:blank`），改成裸 CDP + 独立浏览器 profile；带 URL 直接建标签页，只 attach 读 DOM、不开 `Page.enable`/`Runtime.enable`。
- **匹配**：模型只给四项子分，总分由后端按权重合成，改权重不用重跑模型；sha256 缓存 + JSON 修复重试 + 成本统计。
- **报告**：技能归一化（React Hooks → React）→ 业务标签过滤 → 加权聚合 → P0/P1/P2。

## 技术栈

- 前端：Vue 3.5 · Vite · TypeScript(strict) · Pinia · Vue Router · Element Plus · ECharts
- 后端：Node · Express 5 · better-sqlite3 · zod
- 采集：裸 CDP（自动拉起本机 Edge/Chrome，独立 profile）
- LLM：OpenAI 兼容接口（默认 DeepSeek）

## 质量

```bash
pnpm type-check   # tsc + vue-tsc（strict + noUncheckedIndexedAccess）
pnpm lint         # eslint（禁显式 any）
pnpm check:any    # 验收项：源码无 any
pnpm test         # 81 条纯函数单测（薪资/聚合/归一化/整理/URL/手动 JD/技能口径）
pnpm build        # 前端构建
pnpm verify       # 以上串联
```

CI 在每次 push / PR 时跑 `type-check + test + build`。

## 目录

```
apps/server    Express + SQLite：岗位、简历、匹配、报告、采集、设置
apps/web       Vue 3 控制台
packages/shared 前后端共享类型、zod schema、权重与技能成本表
data/          运行时数据（库、导入 JSON、浏览器 profile），不进 git
docs/          设计稿、使用说明、学习材料、截图
```

## 数据与隐私

- `data/` 与 `.env` 都不进 git；仓库里的演示数据是虚构的。
- 采集只读公开职位信息，不自动发消息、不自动投递、不绕过风控。
- 本项目仅供个人求职使用，请遵守 BOSS 直聘用户协议与相关法律法规。

## Roadmap

- [x] 采集 / 匹配 / 缺口报告 / 投递跟踪 / 面试准备
- [x] 缺口口径：按当前简历版本、区分「熟练/仅了解」、剔除长尾噪声
- [x] 技能性价比榜（市场榜 + 对我而言 + 盲区提醒）
- [ ] AI 私人教练：流式对话 + 读取本地项目/笔记（**会拆成独立项目**，避免把文件权限和求职数据混在一起）
- [ ] 更多招聘平台适配
- [ ] 一键部署 / Docker

## License

[MIT](LICENSE)
