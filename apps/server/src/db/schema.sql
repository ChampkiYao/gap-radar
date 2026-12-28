-- JobPilot → 缺口分析：主库结构（SQLite）
--
-- 设计约定：
-- 1. 原始文案（salary_text）与解析值（salary_min/max/months）并存，解析失败可回退。
-- 2. 所有 *_json 列在服务层用 zod 校验后再读写，禁止裸 JSON.parse 直接断言类型。
-- 3. 时间统一 ISO8601 字符串（TEXT），方便直接排序与前端展示。
-- 4. 表结构变更靠 PRAGMA user_version + migrate.ts 里的增量迁移，不删库重建。

PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS jobs (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  source         TEXT    NOT NULL DEFAULT 'boss',
  encrypt_job_id TEXT    NOT NULL,
  title          TEXT    NOT NULL,
  company        TEXT    NOT NULL,
  city           TEXT    NOT NULL DEFAULT '',
  area           TEXT    NOT NULL DEFAULT '',
  salary_text    TEXT    NOT NULL DEFAULT '',
  salary_min     INTEGER,
  salary_max     INTEGER,
  salary_months  INTEGER NOT NULL DEFAULT 12,
  experience     TEXT    NOT NULL DEFAULT '',
  degree         TEXT    NOT NULL DEFAULT '',
  skills_json    TEXT    NOT NULL DEFAULT '[]',
  jd_text        TEXT    NOT NULL DEFAULT '',
  url            TEXT    NOT NULL DEFAULT '',
  fetched_at     TEXT    NOT NULL,
  -- 岗位级外包人工标记：1=外包，0=非外包，NULL=按关键词自动判断
  outsourcing_override INTEGER,
  -- 业务标签派生列：',游戏,AI,' 形式，筛选用 like '%,游戏,%' 精确匹配
  -- 判定在 JS 里做（词边界 + 否定排除），SQL 只负责匹配结果，不再拼 like '%AI%'
  business_tags     TEXT    NOT NULL DEFAULT '',
  -- 每个标签的判定依据：[{tag,keyword,field,snippet}]，详情页用来解释「为什么」
  tag_evidence_json TEXT    NOT NULL DEFAULT '[]',
  -- 判定规则版本：词表/规则改动后加一，启动时据此重算存量
  tag_rules_version INTEGER NOT NULL DEFAULT 0,
  -- 模型行业判定（批量补齐用）：{"industry","confidence","reason","source","model","at"}
  -- 与 business_tags 分开存：这是「猜」，business_tags 是「判」，详情页能分清来源
  industry_json     TEXT    NOT NULL DEFAULT '',
  -- 软删除：过期清理 / 低性价比整理都只打时间戳，数据可恢复
  archived_at    TEXT    NOT NULL DEFAULT '',
  UNIQUE (source, encrypt_job_id)
);
CREATE INDEX IF NOT EXISTS idx_jobs_salary ON jobs (salary_min, salary_max);
CREATE INDEX IF NOT EXISTS idx_jobs_city   ON jobs (city);

-- 公司外包标记：人工判断优先于「外包/驻场」关键词启发式
-- is_outsourcing: 1=外包，0=非外包（覆盖关键词误判）；没有记录时走自动判断
CREATE TABLE IF NOT EXISTS outsourcing_flags (
  company        TEXT PRIMARY KEY,
  is_outsourcing INTEGER NOT NULL CHECK (is_outsourcing IN (0, 1)),
  updated_at     TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS resume (
  id            TEXT PRIMARY KEY,
  name          TEXT NOT NULL,
  summary_md    TEXT NOT NULL DEFAULT '',
  skills_json   TEXT NOT NULL DEFAULT '[]',
  projects_json TEXT NOT NULL DEFAULT '[]',
  years         INTEGER,
  -- 硬性条件：学历与城市，直接影响 hard 子分（20%）
  degree        TEXT NOT NULL DEFAULT '',
  city          TEXT NOT NULL DEFAULT '',
  is_active     INTEGER NOT NULL DEFAULT 0,
  updated_at    TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS analysis (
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
CREATE INDEX IF NOT EXISTS idx_analysis_created ON analysis (created_at DESC);

CREATE TABLE IF NOT EXISTS matches (
  analysis_id         TEXT NOT NULL REFERENCES analysis(id) ON DELETE CASCADE,
  job_id              INTEGER NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
  score               REAL NOT NULL,
  sub_scores_json     TEXT NOT NULL DEFAULT '{}',
  matched_skills_json TEXT NOT NULL DEFAULT '[]',
  missing_skills_json TEXT NOT NULL DEFAULT '[]',
  verdict             TEXT NOT NULL DEFAULT '',
  pros_json           TEXT NOT NULL DEFAULT '[]',
  cons_json           TEXT NOT NULL DEFAULT '[]',
  advice              TEXT NOT NULL DEFAULT '',
  greeting            TEXT NOT NULL DEFAULT '',
  tokens              INTEGER NOT NULL DEFAULT 0,
  cached              INTEGER NOT NULL DEFAULT 0,
  created_at          TEXT NOT NULL,
  PRIMARY KEY (analysis_id, job_id)
);
CREATE INDEX IF NOT EXISTS idx_matches_score ON matches (analysis_id, score DESC);

-- 批次包含哪些岗位：落库而不是每次重算筛选，保证「跑一半改了筛选」不影响本次结果
CREATE TABLE IF NOT EXISTS analysis_jobs (
  analysis_id TEXT NOT NULL REFERENCES analysis(id) ON DELETE CASCADE,
  job_id      INTEGER NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
  PRIMARY KEY (analysis_id, job_id)
);

CREATE TABLE IF NOT EXISTS gap_reports (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  analysis_id  TEXT NOT NULL REFERENCES analysis(id) ON DELETE CASCADE,
  created_at   TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  algo_version TEXT NOT NULL DEFAULT 'v1'
);
CREATE INDEX IF NOT EXISTS idx_gap_reports_analysis ON gap_reports (analysis_id, created_at DESC);

CREATE TABLE IF NOT EXISTS llm_cache (
  cache_key     TEXT PRIMARY KEY,
  model         TEXT NOT NULL,
  response_json TEXT NOT NULL,
  tokens        INTEGER NOT NULL DEFAULT 0,
  created_at    TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS crawl_tasks (
  id          TEXT PRIMARY KEY,
  keyword     TEXT NOT NULL,
  -- 采集方式：search=关键词搜索，recommend=BOSS 推荐页（按求职期望推荐，不用关键词）
  mode        TEXT NOT NULL DEFAULT 'search',
  -- 推荐模式可选：按某条求职期望推荐（BOSS 的 encryptExpectId）和它的展示名
  expect_id   TEXT NOT NULL DEFAULT '',
  expect_name TEXT NOT NULL DEFAULT '',
  city        TEXT NOT NULL DEFAULT '深圳',
  max_pages   INTEGER NOT NULL DEFAULT 5,
  pages_done  INTEGER NOT NULL DEFAULT 0,
  -- 当前页内的进度：前端进度条要能看到「这一页跑到第几条」
  current_page  INTEGER NOT NULL DEFAULT 0,
  current_index INTEGER NOT NULL DEFAULT 0,
  current_total INTEGER NOT NULL DEFAULT 0,
  status      TEXT NOT NULL CHECK (status IN
                ('idle','waiting_login','running','paused','done','failed','blocked')),
  fetched     INTEGER NOT NULL DEFAULT 0,
  inserted    INTEGER NOT NULL DEFAULT 0,
  -- 抓到但库里已存在、只覆盖更新的条数（和 inserted 一起解释「抓取 X 新增 0」）
  updated     INTEGER NOT NULL DEFAULT 0,
  failed      INTEGER NOT NULL DEFAULT 0,
  cursor_json TEXT NOT NULL DEFAULT '{}',
  last_error  TEXT NOT NULL DEFAULT '',
  -- 采集条件（薪资/经验/学历/行业/规模/求职类型，值都是 BOSS 编码）
  filters_json TEXT NOT NULL DEFAULT '{}',
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS crawl_logs (
  id      INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id TEXT NOT NULL REFERENCES crawl_tasks(id) ON DELETE CASCADE,
  level   TEXT NOT NULL CHECK (level IN ('info','warn','error')),
  message TEXT NOT NULL,
  at      TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_crawl_logs_task ON crawl_logs (task_id, id);

-- 少量运行配置（LLM 配置等）。用 key-value 存 JSON，避免每加一个配置就改表。
CREATE TABLE IF NOT EXISTS app_settings (
  key        TEXT PRIMARY KEY,
  value      TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

-- 简历优化建议（每次生成留一份，可回看）
CREATE TABLE IF NOT EXISTS resume_advices (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  resume_id    TEXT NOT NULL REFERENCES resume(id) ON DELETE CASCADE,
  analysis_id  TEXT,
  created_at   TEXT NOT NULL,
  payload_json TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_resume_advices_resume ON resume_advices (resume_id, created_at DESC);

-- 单岗面试宝典
CREATE TABLE IF NOT EXISTS interview_guides (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  job_id       INTEGER NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
  resume_id    TEXT NOT NULL REFERENCES resume(id) ON DELETE CASCADE,
  created_at   TEXT NOT NULL,
  payload_json TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_interview_guides_job ON interview_guides (job_id, resume_id, created_at DESC);

-- 黑名单规则：按公司名或关键词排除岗位
CREATE TABLE IF NOT EXISTS blacklist_rules (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  type       TEXT NOT NULL CHECK (type IN ('company', 'keyword')),
  value      TEXT NOT NULL,
  enabled    INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  UNIQUE (type, value)
);

-- 投递跟踪：一个岗位一行，状态流转 + 跟进提醒 + 备注
CREATE TABLE IF NOT EXISTS applications (
  job_id       INTEGER PRIMARY KEY REFERENCES jobs(id) ON DELETE CASCADE,
  status       TEXT NOT NULL DEFAULT 'applied'
               CHECK (status IN ('todo','applied','read','interview','offer','rejected','withdrawn')),
  applied_at   TEXT NOT NULL DEFAULT '',
  follow_up_at TEXT NOT NULL DEFAULT '',
  note         TEXT NOT NULL DEFAULT '',
  updated_at   TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_applications_status ON applications (status, updated_at DESC);

-- 面试复盘：每场面试一条，问题与复盘都留着
CREATE TABLE IF NOT EXISTS interview_notes (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  job_id         INTEGER REFERENCES jobs(id) ON DELETE SET NULL,
  company        TEXT NOT NULL DEFAULT '',
  role           TEXT NOT NULL DEFAULT '',
  round          TEXT NOT NULL DEFAULT '',
  interviewed_at TEXT NOT NULL DEFAULT '',
  questions_json TEXT NOT NULL DEFAULT '[]',
  notes          TEXT NOT NULL DEFAULT '',
  result         TEXT NOT NULL DEFAULT 'pending' CHECK (result IN ('pending','pass','fail')),
  created_at     TEXT NOT NULL,
  updated_at     TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_interview_notes_time ON interview_notes (interviewed_at DESC, id DESC);

-- 目标公司：一次性资源，准备好之前不投
CREATE TABLE IF NOT EXISTS target_companies (
  name       TEXT PRIMARY KEY,
  note       TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);

-- HR 聊天记录：按岗位保存，建议与聊天分开
CREATE TABLE IF NOT EXISTS chat_messages (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  job_id     INTEGER NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
  role       TEXT NOT NULL,
  content    TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_chat_messages_job ON chat_messages (job_id, created_at);

-- 按岗位定制的简历材料（摘要 + 要点 + 求职信）
CREATE TABLE IF NOT EXISTS resume_variants (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  job_id       INTEGER NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
  resume_id    TEXT NOT NULL REFERENCES resume(id) ON DELETE CASCADE,
  summary_md   TEXT NOT NULL DEFAULT '',
  bullets_json TEXT NOT NULL DEFAULT '[]',
  cover_letter TEXT NOT NULL DEFAULT '',
  created_at   TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_resume_variants_job ON resume_variants (job_id, resume_id, created_at DESC);

-- STAR 案例库
CREATE TABLE IF NOT EXISTS star_stories (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  title      TEXT NOT NULL,
  situation  TEXT NOT NULL DEFAULT '',
  task       TEXT NOT NULL DEFAULT '',
  action     TEXT NOT NULL DEFAULT '',
  result     TEXT NOT NULL DEFAULT '',
  tags_json  TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL
);

-- 简历审稿记录（独立 AI 挑毛病 + 改写稿）
CREATE TABLE IF NOT EXISTS resume_reviews (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  job_id     INTEGER NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
  resume_id  TEXT NOT NULL REFERENCES resume(id) ON DELETE CASCADE,
  payload_json TEXT NOT NULL,
  created_at TEXT NOT NULL
);

-- 档案材料库（文件存 data/uploads）
CREATE TABLE IF NOT EXISTS materials (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  kind       TEXT NOT NULL,
  title      TEXT NOT NULL DEFAULT '',
  file_name  TEXT NOT NULL DEFAULT '',
  mime       TEXT NOT NULL DEFAULT '',
  size       INTEGER NOT NULL DEFAULT 0,
  note       TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);

-- AI 结构化档案（只保留最新一份）
CREATE TABLE IF NOT EXISTS profile_snapshots (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  payload_json TEXT NOT NULL,
  created_at   TEXT NOT NULL
);
