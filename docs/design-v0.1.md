# 求职数据与缺口分析工具 · 设计提案 v0.1

> 目标：从 BOSS 直聘采集真实岗位 → 用 LLM 对照简历打分 → 聚合缺失技能 → 输出「补什么最值」的优先级报告。
> 本文件是开工前的确认稿，确认后按 P0 → P1 → P2 推进。

---

## 0. 事实基线（已在本机核实）

| 事实 | 值 | 影响 |
|---|---|---|
| 现有数据源 | `E:\software_projects\jobpilot\data\jobpilot.db` | 283 条岗位 / 31 页流水 / 1 份简历 / 3 次历史匹配 |
| 岗位城市 | 全部「深圳」 | 验收「≥100 条真实 JD」无需额外采集即可满足 |
| JD 覆盖 | 283/283 有正文，平均 612 字 | 缺口分析可直接用 JD，不必补采详情 |
| 薪资写法 | `10-15K`、`10-15K·13薪` 为主 | 需要 salary 解析器 + 保留原文 |
| 技能字段 | `skills` 为 JSON 数组，如 `["HTML5","Vue",...]` | 可直接映射 `skills_json` |
| 简历 | 示例候选人 / 3 年前端 / 深圳 / 期望 11-14K | 可直接迁移为初始简历 |
| 历史匹配 | 223 岗（done）、223 岗（cancelled）、75 岗（done） | 可作对照基线：jobpilot 只做了 `count` 聚合（Java 21、MySQL 13、Redis 13…），我们的报告要在此基础上加「出现率 + 薪资关联 + 学习成本 + 优先级」 |
| Node / pnpm | v24.17.0 / 11.21.0 | better-sqlite3 已有 Node 24 预编译包，实测安装成功 |
| Chrome | `C:\Program Files\Google\Chrome\Application\chrome.exe` | Playwright 用 `channel: 'chrome'`，免下载 Chromium |

---

## 1. 目录结构

pnpm workspace 单仓，前后端共享类型（TS strict 的关键）：

```
gap-radar/
├─ pnpm-workspace.yaml
├─ package.json                  # 根脚本：dev / build / type-check / test
├─ .env.example                  # LLM key 等；.env 不进 git
├─ .gitignore
├─ data/                         # 运行时数据（不进 git）
│   ├─ app.db                    # 主库（better-sqlite3）
│   ├─ imports/                  # jobpilot 导出的 JSON
│   └─ pw-profile/               # Playwright 持久化登录态
├─ packages/
│   └─ shared/                   # ★ 前后端共享
│       ├─ src/types.ts          # Job / Resume / Analysis / Match / GapReport
│       ├─ src/schemas.ts        # zod：API 入参、LLM 输出、导入文件
│       └─ src/constants.ts      # 评分权重、prompt 版本号
├─ apps/
│   ├─ server/
│   │   ├─ src/
│   │   │   ├─ index.ts          # express 启动 + 静态托管 web/dist
│   │   │   ├─ env.ts            # zod 校验 .env，缺失即启动失败
│   │   │   ├─ db/
│   │   │   │   ├─ client.ts     # better-sqlite3 单例 + WAL + pragma
│   │   │   │   ├─ schema.sql    # DDL（见 §2）
│   │   │   │   └─ migrate.ts    # 启动时幂等建表
│   │   │   ├─ routes/           # jobs / resumes / analyses / gap / crawl / stats
│   │   │   ├─ services/
│   │   │   │   ├─ jobs/import.ts       # jobpilot 行 → jobs 表
│   │   │   │   ├─ jobs/salary.ts       # 薪资解析（纯函数，可单测）
│   │   │   │   ├─ llm/client.ts        # OpenAI 兼容调用 + 重试 + 超时
│   │   │   │   ├─ llm/prompt.ts        # system/user 拼接（§5.2）
│   │   │   │   ├─ llm/parse.ts         # JSON 解析 + zod 校验 + 一次修复
│   │   │   │   ├─ llm/cache.ts         # sha256 缓存
│   │   │   │   ├─ analysis/runner.ts   # 队列 + 并发 3 + 进度落库
│   │   │   │   ├─ gap/aggregate.ts     # 缺口聚合（纯函数，可单测）
│   │   │   │   ├─ gap/priority.ts      # 优先级公式（§5.3）
│   │   │   │   ├─ gap/markdown.ts      # 报告导出
│   │   │   │   └─ crawl/               # Playwright：browser / boss / task / saver
│   │   │   └─ lib/              # retry.ts / logger.ts / errors.ts / ids.ts
│   │   └─ tests/                # vitest：salary、aggregate、priority、prompt
│   └─ web/
│       ├─ src/
│       │   ├─ main.ts / App.vue
│       │   ├─ router/index.ts   # 6 个路由，懒加载
│       │   ├─ stores/           # Pinia：jobs / resume / analysis / crawl
│       │   ├─ api/              # 薄封装 + 类型来自 shared
│       │   ├─ components/       # 表格、筛选、抽屉、图表壳
│       │   ├─ views/            # jobs / resume / analysis / gap / crawl / settings
│       │   ├─ charts/           # ECharts 封装（按需引入）
│       │   └─ mocks/            # MSW handlers + fixtures
│       ├─ vite.config.ts        # /api 代理 5174 → 8788
│       └─ tsconfig.json         # strict + noUncheckedIndexedAccess
└─ scripts/
    └─ export-jobpilot.mjs       # 读 jobpilot.db → data/imports/jobpilot.json
```

**端口约定**：后端 8788（避开 jobpilot 的 8787），前端 dev 5174。

---

## 2. 数据模型（SQLite DDL）

设计原则：**原始值保留 + 解析值另列**（薪资、技能），任何解析失败都能回退原文；所有 `*_json` 列在服务层用 zod 校验读写，避免 `any`。

```sql
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;

-- 岗位：与 jobpilot db 对齐，新增解析后的薪资区间
CREATE TABLE jobs (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  source          TEXT    NOT NULL DEFAULT 'boss',
  encrypt_job_id  TEXT    NOT NULL,
  title           TEXT    NOT NULL,
  company         TEXT    NOT NULL,
  city            TEXT    NOT NULL DEFAULT '',
  area            TEXT    NOT NULL DEFAULT '',
  salary_text     TEXT    NOT NULL DEFAULT '',   -- 原文：10-15K·13薪
  salary_min      INTEGER,                        -- K/月，解析失败为 NULL
  salary_max      INTEGER,
  salary_months   INTEGER NOT NULL DEFAULT 12,     -- 13薪
  experience      TEXT    NOT NULL DEFAULT '',     -- 1-3年
  degree          TEXT    NOT NULL DEFAULT '',     -- 本科
  skills_json     TEXT    NOT NULL DEFAULT '[]',   -- ["Vue3","Vite"]
  jd_text         TEXT    NOT NULL DEFAULT '',
  url             TEXT    NOT NULL DEFAULT '',
  fetched_at      TEXT    NOT NULL,                -- ISO8601
  UNIQUE (source, encrypt_job_id)
);
CREATE INDEX idx_jobs_salary ON jobs (salary_min, salary_max);
CREATE INDEX idx_jobs_city   ON jobs (city);

-- 简历：可多份，is_active 标记当前使用
CREATE TABLE resume (
  id            TEXT PRIMARY KEY,
  name          TEXT NOT NULL,
  summary_md    TEXT NOT NULL DEFAULT '',
  skills_json   TEXT NOT NULL DEFAULT '[]',
  projects_json TEXT NOT NULL DEFAULT '[]',   -- [{name,role,period,highlights[]}]
  years         INTEGER,
  is_active     INTEGER NOT NULL DEFAULT 0,
  updated_at    TEXT NOT NULL
);

-- 一次匹配任务（批次）
CREATE TABLE analysis (
  id             TEXT PRIMARY KEY,
  resume_id      TEXT NOT NULL REFERENCES resume(id),
  created_at     TEXT NOT NULL,
  model          TEXT NOT NULL,
  prompt_version TEXT NOT NULL DEFAULT 'v1',
  status         TEXT NOT NULL CHECK (status IN
                   ('pending','running','paused','done','failed','cancelled')),
  job_count      INTEGER NOT NULL DEFAULT 0,
  done_count     INTEGER NOT NULL DEFAULT 0,
  failed_count   INTEGER NOT NULL DEFAULT 0,
  top_score      REAL,
  cost_tokens    INTEGER NOT NULL DEFAULT 0,
  cost_usd       REAL    NOT NULL DEFAULT 0,
  error          TEXT
);

-- 单岗匹配结果（批次内唯一）
CREATE TABLE matches (
  analysis_id          TEXT NOT NULL REFERENCES analysis(id) ON DELETE CASCADE,
  job_id               INTEGER NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
  score                REAL NOT NULL,            -- 0-100，后端加权得出
  sub_scores_json      TEXT NOT NULL DEFAULT '{}',  -- {skill,experience,business,hard}
  matched_skills_json  TEXT NOT NULL DEFAULT '[]',
  missing_skills_json  TEXT NOT NULL DEFAULT '[]',
  verdict              TEXT NOT NULL DEFAULT '', -- 一段话结论
  pros_json            TEXT NOT NULL DEFAULT '[]',
  cons_json            TEXT NOT NULL DEFAULT '[]',
  advice               TEXT NOT NULL DEFAULT '',
  tokens               INTEGER NOT NULL DEFAULT 0,
  cached               INTEGER NOT NULL DEFAULT 0,
  created_at           TEXT NOT NULL,
  PRIMARY KEY (analysis_id, job_id)
);
CREATE INDEX idx_matches_score ON matches (analysis_id, score DESC);

-- 缺口报告快照（同一次分析可生成多版）
CREATE TABLE gap_reports (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  analysis_id  TEXT NOT NULL REFERENCES analysis(id) ON DELETE CASCADE,
  created_at   TEXT NOT NULL,
  payload_json TEXT NOT NULL,                    -- §5.4 的结构
  algo_version TEXT NOT NULL DEFAULT 'v1'
);

-- LLM 结果缓存：key = sha256(model+promptVersion+resume+jd)
CREATE TABLE llm_cache (
  cache_key     TEXT PRIMARY KEY,
  model         TEXT NOT NULL,
  response_json TEXT NOT NULL,
  tokens        INTEGER NOT NULL DEFAULT 0,
  created_at    TEXT NOT NULL
);

-- P1：采集任务与日志（断点续爬靠 cursor_json）
CREATE TABLE crawl_tasks (
  id          TEXT PRIMARY KEY,
  keyword     TEXT NOT NULL,
  city        TEXT NOT NULL DEFAULT '深圳',
  max_pages   INTEGER NOT NULL DEFAULT 5,
  pages_done  INTEGER NOT NULL DEFAULT 0,
  status      TEXT NOT NULL CHECK (status IN
                ('idle','running','paused','done','failed','blocked')),
  fetched     INTEGER NOT NULL DEFAULT 0,
  inserted    INTEGER NOT NULL DEFAULT 0,
  failed      INTEGER NOT NULL DEFAULT 0,
  cursor_json TEXT NOT NULL DEFAULT '{}',
  last_error  TEXT NOT NULL DEFAULT '',
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL
);
CREATE TABLE crawl_logs (
  id      INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id TEXT NOT NULL REFERENCES crawl_tasks(id) ON DELETE CASCADE,
  level   TEXT NOT NULL,                        -- info|warn|error
  message TEXT NOT NULL,
  at      TEXT NOT NULL
);
```

**与 jobpilot 字段映射**（import.ts）：

| jobpilot.db | jobs |
|---|---|
| `encrypt_job_id` | `encrypt_job_id` |
| `job_name` | `title` |
| `brand_name` | `company` |
| `city_name` | `city` |
| `area_district` | `area` |
| `salary_desc` | `salary_text` + 解析出 `salary_min/max/months` |
| `job_experience` / `job_degree` | 同名 |
| `skills` | `skills_json`（校验 JSON 数组） |
| `job_desc` | `jd_text` |
| `fetched_at` | 转 ISO8601 |
| `lid` / `security_id` | 拼接 `url`（`https://www.zhipin.com/job_detail/{encrypt_job_id}.html`） |

**薪资解析规则**（salary.ts，纯函数）：
1. `(\d+)-(\d+)K` → min/max；`·(\d+)薪` → months，默认 12。
2. `(\d+)K以上` → min=x, max=NULL。
3. `面议` / 空 → NULL，报告里跳过薪资相关指标并在 UI 标注「未标薪资」。
4. 单测覆盖以上 4 类 + 边界（0 薪、超大值）。

---

## 3. API 契约

统一响应壳：成功 `{ ok: true, data: ... }`；失败 `{ ok: false, error: { code, message, details? } }`，HTTP 状态码语义化（400 参数、404 不存在、409 冲突、429 限流、502 上游 LLM）。

### 3.1 岗位

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/jobs` | 列表+筛选+分页 |
| GET | `/api/jobs/:id` | 详情（含 JD 全文） |
| GET | `/api/jobs/filters` | 可选城市/经验/薪资范围/技能 Top20 |
| POST | `/api/jobs/import` | 导入 jobpilot JSON |

```http
GET /api/jobs?q=vue&city=深圳&salaryMin=10&salaryMax=20&exp=1-3年&status=all&page=1&pageSize=20&sort=salary_desc
```
```json
{
  "ok": true,
  "data": {
    "items": [{
      "id": 12, "title": "前端开发工程师(J10298)", "company": "乐播科技",
      "city": "深圳", "area": "南山区",
      "salaryText": "10-15K", "salaryMin": 10, "salaryMax": 15, "salaryMonths": 12,
      "experience": "1-3年", "degree": "本科",
      "skills": ["HTML5","Vue","CSS","React","Node.js"],
      "matched": true, "bestScore": 78.5, "fetchedAt": "2026-11-20T21:56:00+08:00"
    }],
    "total": 283, "page": 1, "pageSize": 20
  }
}
```

```http
POST /api/jobs/import
{ "source": "jobpilot", "items": [ { "encrypt_job_id": "...", "job_name": "...", "salary_desc": "10-15K·13薪", "skills": "[\"Vue\"]", "job_desc": "...", "fetched_at": "2026-11-20 21:56:00" } ] }
```
```json
{ "ok": true, "data": { "received": 283, "inserted": 283, "updated": 0, "skipped": 0,
  "invalid": [{ "index": 17, "reason": "missing encrypt_job_id" }] } }
```
> 幂等：按 `(source, encrypt_job_id)` UPSERT，重复导入只更新 `jd/skills/fetched_at`。

### 3.2 简历

| 方法 | 路径 |
|---|---|
| GET | `/api/resumes` |
| POST | `/api/resumes` |
| PUT | `/api/resumes/:id` |
| POST | `/api/resumes/:id/activate` |

```json
{ "ok": true, "data": {
  "id": "rs_1", "name": "示例候选人-3年-前端", "years": 3,
  "summaryMd": "# 示例候选人\n...", 
  "skills": ["Vue3","Vite","Pinia","ECharts"],
  "projects": [{ "name": "多渠道广告投放管理系统", "role": "前端工程师",
                 "period": "2023-07 ~ 2026-04", "highlights": ["...","..."] }],
  "isActive": true, "updatedAt": "2026-11-22T12:00:00+08:00" } }
```

### 3.3 匹配

| 方法 | 路径 | 说明 |
|---|---|---|
| POST | `/api/analyses` | 创建批次（后台跑） |
| GET | `/api/analyses` | 历史批次 |
| GET | `/api/analyses/:id` | 进度/统计（前端 1s 轮询） |
| POST | `/api/analyses/:id/cancel` | 取消（当前在跑的请求允许完成） |
| GET | `/api/analyses/:id/matches` | 结果列表（按分数排序） |
| POST | `/api/matches/:jobId` | 单岗重跑（带 analysisId 以复用简历） |

```http
POST /api/analyses
{ "resumeId": "rs_1", "jobIds": null, "filter": { "city": "深圳", "salaryMin": 10 },
  "onlyUnmatched": true, "concurrency": 3 }
```
```json
{ "ok": true, "data": { "analysisId": "an_01J...", "jobCount": 283, "estimated": { "calls": 283, "tokens": 310000, "usd": 0.09 } } }
```

```http
GET /api/analyses/an_01J...
```
```json
{ "ok": true, "data": {
  "id": "an_01J...", "status": "running", "jobCount": 283, "done": 137, "failed": 2,
  "topScore": 88, "costTokens": 152340, "costUsd": 0.041, "cached": 12,
  "startedAt": "2026-11-22T12:10:00+08:00", "etaSeconds": 420,
  "lastError": "429 rate limited, retried" } }
```

```json
{ "ok": true, "data": { "items": [{
  "jobId": 12, "title": "前端开发工程师", "company": "乐播科技",
  "salaryText": "10-15K", "score": 78.5,
  "subScores": { "skill": 82, "experience": 90, "business": 60, "hard": 100 },
  "matchedSkills": ["Vue3","Vite","ECharts"],
  "missingSkills": ["Electron","Node.js"],
  "verdict": "技能基本对齐，业务场景有差距",
  "pros": ["Vue3 生态熟练"], "cons": ["缺少 Electron 桌面端经验"],
  "advice": "面试时强调投放系统的复杂表单与权限设计" }] } }
```

### 3.4 缺口报告

| 方法 | 路径 | 说明 |
|---|---|---|
| POST | `/api/analyses/:id/gap` | 生成并落库 |
| GET | `/api/analyses/:id/gap` | 取最新一份 |
| GET | `/api/gap-reports/:id.md` | 导出 Markdown（`text/markdown` 附件） |

```json
{ "ok": true, "data": {
  "id": 7, "analysisId": "an_01J...", "createdAt": "2026-11-22T12:20:00+08:00",
  "summary": {
    "jobCount": 283, "matchedCount": 281, "avgScore": 61.2, "costUsd": 0.041,
    "headline": "最值得补的是 Node.js：38% 岗位在要，平均薪资比你的目标高 4.2K"
  },
  "gaps": [{
    "skill": "Node.js", "count": 107, "rate": 0.381,
    "avgSalaryMax": 19.4, "salaryLift": 1.23,
    "learnCost": 2, "priority": 86.1, "tier": "P0",
    "evidenceJobIds": [12, 45, 88],
    "reason": "出现率 38.1%，覆盖岗位平均上限 19.4K，学习成本中等"
  }],
  "suggestions": [{
    "skill": "Node.js", "why": "覆盖面最大且与既有 Vue 栈协同",
    "how": "用 Express 把当前项目后端重写一遍", "expectedGain": "+6.4 平均匹配分"
  }] } }
```

### 3.5 采集（P1）

| 方法 | 路径 | 说明 |
|---|---|---|
| POST | `/api/crawl/tasks` | 新建（keyword/city/maxPages） |
| GET | `/api/crawl/tasks` / `/:id` | 列表 / 详情 |
| POST | `/:id/pause` / `/:id/resume` | 暂停 / 续爬 |
| GET | `/:id/logs` | SSE 实时日志 |

### 3.6 统计（P2）

`GET /api/stats/salary-distribution?analysisId=`、`GET /api/stats/gap-frequency?analysisId=`、`GET /api/analyses/:a/compare/:b`（两次分析缺口增减）。

---

## 4. 页面草图（文字）

**① 岗位库 `/jobs`**
```
┌ 筛选(280px) ┬ 结果区 ───────────────────────────────────┐
│ 关键词 [____]│ 共 283 条 · 已匹配 137        [导入 JSON] │
│ 薪资 [10]—[20]│ ┌ el-table ───────────────────────────┐ │
│ 经验 [1-3年▾]│ │ 岗位/公司 | 薪资 | 经验 | 技能 | 分数 │ │
│ 城市 [深圳▾] │ │ 前端工程师 | 10-15K | 1-3年 | Vue… | 78 │ │
│ 仅未匹配 □   │ └─────────────────────────────────────┘ │
│ 清空/应用    │ 分页 1 2 3 …                             │
└──────────────┴─────────────────────────────────────────┘
点行 → 右侧抽屉：标题/公司/薪资/技能标签/JD 原文(可滚动)/[单岗匹配]
```

**② 简历 `/resume`**
```
┌ 左：Markdown 编辑 ┬ 右：结构化 ────────────────┐
│ textarea + 实时预览│ 姓名 [__] 年限 [3]        │
│                  │ 技能 [Vue3 ×][+ 新增]      │
│                  │ 项目卡：名称/角色/时间/要点 │
│                  │ [保存] [设为当前]           │
└──────────────────┴────────────────────────────┘
```

**③ 匹配工作台 `/analysis`**
```
选简历 [示例候选人▾] 范围 (全部/筛选结果/仅未匹配) 并发 [3]
[开始匹配]  → 进度条 137/283 · 失败 2 · 缓存 12 · 已花 $0.041
结果表：分数圆环 | 公司/岗位 | 薪资 | 缺口技能 chips | [详情]
```

**④ 缺口报告 `/gap`**（核心页）
```
┌ 结论卡：最值得补 Node.js（覆盖 38%、均薪上限 19.4K）  [导出 MD] ┐
├ 左：缺口频率条形图（Top10） 右：分数-薪资散点 ────────────────┤
├ 表格：技能 | 出现率 | 平均薪资 | 学习成本 | 优先级 | 建议        ┤
├ 「补什么最值」解释区：公式拆解 + 每项权重贡献                  ┤
└ 历史对比（P2）：与上次分析相比 新增/消失的缺口 ────────────────┘
```

**⑤ 采集 `/crawl`**：关键词/城市/页数 → [开始] → 任务卡（进度、已抓、失败、状态）+ 日志滚动 + [暂停][续爬] + 风控红色横幅。

**⑥ 设置 `/settings`**：LLM base_url/model/key（从 .env 读，界面只读展示 + 连通性测试）、价格参数、数据目录、清缓存。

---

## 5. 关键算法与讲解

### 5.1 评分：LLM 给子分，后端加权（推荐）

prompt 里写死权重会让 LLM 自己算总分，结果不可复现、无法单测。改成：

- LLM 只输出四项 0-100 子分 + 证据：
  `{ scores: { skill, experience, business, hard }, matchedSkills[], missingSkills[], verdict, pros[], cons[], advice }`
- 后端固定公式：`score = 0.4*skill + 0.2*experience + 0.2*business + 0.2*hard`（权重在 `packages/shared/constants.ts`）。
- 好处：① 权重改动不用重跑 LLM；② 可解释（详情页能画权重贡献条）；③ 聚合与排序逻辑可单测。
- system prompt 里仍然把 40/20/20/20 的判定标准写清楚，保证子分口径一致。

> 待你确认：是否接受「LLM 出子分 + 后端算总分」。若坚持 LLM 直接给总分，我会加一致性校验（四项加权与总分偏差 >15 则标记异常）。

### 5.2 Prompt 拼接

```
system: 你是资深技术招聘官。按四项各 0-100 打分：
        skill 40%：JD 要求技能与简历技能的交集质量（不含"了解"级）
        experience 20%：年限与岗位要求区间的贴合度
        business 20%：行业/业务形态相似度
        hard 20%：学历、城市、硬性门槛（不满足直接 ≤30）
        只输出 JSON，字段：scores/matchedSkills/missingSkills/verdict/pros/cons/advice
        技能名统一用 JD 里的原始写法（如 "Vue3" 不要写 "Vue.js"）
user:   【简历摘要】(≤1500 字) summary_md 截断 + skills + projects 要点
        【岗位】title/company/薪资/经验/学历 + JD(≤3000 字，超长截断并标注)
```
- `response_format: { type: 'json_object' }`，`temperature: 0.2`。
- zod 校验失败 → 把错误信息回灌给模型重试 1 次；仍失败则该岗记 `failed`，不污染批次。
- prompt 版本号 `v1` 写进 analysis 与缓存 key，改 prompt 自动失效旧缓存。

### 5.3 缺口聚合与优先级（学习重点）

对一次 analysis 的所有 `missing_skills` 计数：

1. **出现率** `rate = count(skill) / matchedCount`（分母用成功匹配数，不是岗位总数，避免失败拉低）。
2. **薪资关联**：`salaryLift = mean(salary_max of jobs missing skill) / mean(salary_max of all matched jobs)`；没标薪资的岗跳过该环节。
3. **学习成本** `learnCost ∈ {1,2,3}`：1=一周内可上手（工具/库），2=一个月（框架/语言基础），3=体系化（分布式/算法）。来源：内置技能成本表（80 条常见项）+ LLM 兜底标注，结果缓存进 `llm_cache`。
4. **优先级**（0-100）：
   ```
   priority = 100 * (0.50 * rate_norm
                   + 0.30 * lift_norm
                   + 0.20 * (1 - (learnCost-1)/2))
   ```
   `rate_norm = min(rate / 0.5, 1)`（出现率 50% 封顶），`lift_norm = clamp((lift-1)/0.5, 0, 1)`。
5. **分档**：≥75 P0（立刻补）、50-75 P1（下月补）、<50 P2（了解即可）。
6. **解释字段**：每项输出 `reason`（把三个因子的数值拼成人话），报告页展示，避免「黑箱排名」。

> 为什么这样加权：求职收益 ≈ 覆盖面（多少岗位因此解锁）× 薪资回报 ÷ 学习成本。50/30/20 是我们的先验，全部集中在 `constants.ts`，P2 可以做成界面可调并重算报告。

### 5.4 报告 payload 结构

```ts
type GapReport = {
  summary: { jobCount: number; matchedCount: number; avgScore: number;
             costUsd: number; headline: string };
  gaps: Array<{ skill: string; count: number; rate: number;
                avgSalaryMax: number | null; salaryLift: number | null;
                learnCost: 1|2|3; priority: number; tier: 'P0'|'P1'|'P2';
                evidenceJobIds: number[]; reason: string }>;
  suggestions: Array<{ skill: string; why: string; how: string; expectedGain: string }>;
};
```

### 5.5 并发、重试、缓存、成本

- 队列：`p-limit(3)`；每个任务完成后立即 `UPDATE analysis SET done_count=...`，断点可续（重启后把 `running` 批次恢复为 `paused`）。
- 重试：仅对 429/5xx/超时重试 2 次，退避 1s → 3s；4xx（除 429）不重试，直接记失败原因。
- 缓存 key：`sha256(model + promptVersion + resume.summaryMd + job.jd_text)`，命中则 `cached=1`、`tokens=0`。
- 成本：`tokens = usage.prompt_tokens + usage.completion_tokens`；`usd = prompt/1e6*INPUT_PRICE + completion/1e6*OUTPUT_PRICE`，价格写在 `.env`（默认值按 DeepSeek 官网，可改）。批次结束落 `analysis.cost_*`，前端显示「调用次数 / token / 预估花费」。

### 5.6 采集安全设计（P1）

- `chromium.launchPersistentContext(userDataDir, { channel: 'chrome', headless: false })`：复用本机 Chrome，首次手动登录，之后免登。
- 优先 `page.on('response')` 抓 `/wapi/zpgeek/search/joblist.json`，直接拿 JSON；DOM 解析只在接口结构变化时兜底（写好适配点注释）。
- 限速：每页 2-4s 随机、页内每条详情 800-1500ms 随机；单任务 ≤10 页；串行，不并发。
- 断点：每页落库 `cursor_json = { page, lastEncryptJobId }`，续爬从下一页继续；先落 `jobs` 再解析，保证「抓到的先存」。
- 熔断：遇到 403 / 验证码 / 安全校验页 → 任务置 `blocked`，日志红字提示「请手动完成验证后点续爬」，绝不绕过。
- 只读：只发 GET，不点「立即沟通」，不投递。

---

## 6. 里程碑（每步都跑 type-check + build + commit）

**P0（闭环，约 5 个提交）**
1. `chore: 初始化 pnpm workspace 与前后端骨架`（含 shared 包、tsconfig strict、eslint no-explicit-any）
2. `feat(server): 建库与 jobpilot 导入`（schema + import + salary 解析 + 单测 + export 脚本）
3. `feat(web): 岗位库列表/筛选/详情抽屉`（MSW 先行）
4. `feat: 简历编辑与技能结构化`
5. `feat: LLM 单岗匹配 + 批量队列 + 成本统计`
6. `feat: 缺口聚合与 Markdown 导出`

**P1（采集，约 3 个提交）**：浏览器与登录态 → 搜索/详情采集与落库 → 任务面板与暂停续爬。
**P2（展示，约 2 个提交）**：ECharts 三图 → 历史对比 + README（架构图/录屏/讲稿）。

**验收对照**：≥100 条真实 JD（已有 283）→ P0-2；批量 ≥50 条且花费可见 → P0-5；Top5 缺口+出现率+优先级+学习成本+导出 → P0-6；采集 5 页+暂停续爬 → P1；`pnpm build` 通过、`grep -r ": any" src` 为空 → 全阶段 CI 脚本卡住。

---

## 7. 待你确认（确认后我建仓开工）

1. **项目目录与名字**：`E:\software_projects\gap-radar` 可以吗？（工作区外，首次写入需要一次授权）
2. **评分方式**：接受「LLM 出四项子分 + 后端加权」吗？（见 §5.1）
3. **学习成本来源**：内置成本表（80 条）+ LLM 兜底，还是全部交给 LLM？
4. **简历**：直接把 jobpilot 里那份真实简历迁移成初始数据，还是从空白模板开始？
5. **登录态**：复用 jobpilot 的 `data\chrome_profile`（若已有登录），还是新开 `pw-profile` 重新登一次？
6. **历史匹配基线**：是否把 jobpilot 那 3 次匹配结果也导进来，用于「我们 vs jobpilot」的缺口报告对比（P2 对比图会更好看）？
