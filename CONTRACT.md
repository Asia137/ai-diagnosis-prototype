# 路来智能 · 企业 AI 诊断智能体 —— 开发契约（单一真相源）

> 本文件是后续所有并行实现 agent 必须**逐字遵守**的契约。任何与本文件冲突的实现都以本文件为准。
> 项目根目录（绝对路径，可用正斜杠）：`C:/root/code/ai-learn-project/ai-project/ai-diagnosis-prototype`
> 目标：纯静态原型 → 用户填表 → 点击 → 本机后端 `spawn codex exec` 做真实 AI 诊断 → 真实结果渲染到报告页；并新增管理 skill/tool 的 Codex 配置页。
> Windows 与 Linux 都必须兼容。代码注释一律用中文。

---

## 0. 工程硬性原则（不可违反）

1. **零外部依赖**
   - 后端：只用 Node 内置模块（`http` / `child_process` / `fs` / `path` / `url` 等），**禁止** express、koa 等任何第三方包。
   - 前端：只用原生 JS，**不引入任何 CDN / npm 包**。
   - Markdown 渲染：前端**自己写一个极简函数**，支持 `#`/`##` 标题、`-` 列表、`**粗体**`、段落与换行即可。**禁止** marked / CDN。
2. **前后端同源**
   - `server.js` 既做静态文件服务（`GET /` 返回 `index.html`；`GET /xxx.html`、`/assets/**`、`/vendor/**` 等返回对应文件），又提供 `/api/*` 接口。
   - 前端一律用**相对路径** `fetch("/api/...")`，**不写死端口、不跨域**。
3. **后端用环境变量**
   - `PORT`（默认 `8787`）、`CODEX_BIN`（默认 `"codex"`，便于测试替换为 mock）、`CODEX_API_KEY` 或 `OPENAI_API_KEY`（注入子进程 env）。
   - 后端**只监听 `127.0.0.1`**。
4. **改造已有大 HTML 用精确编辑（Edit）**
   - 完整保留现有 `<style>` CSS 与 DOM 结构 / 类名 / 元素 id，只替换需要变动的部分。
   - **禁止整文件重写**导致样式或结构丢失。

---

## 1. 目录与文件清单

```
ai-diagnosis-prototype/
├─ index.html                      # ◑ 微调：可加「Codex 控制台」入口（可选）
├─ diagnosis-form.html             # ● 改造：补 name、按钮改 JS、加「分析中」遮罩
├─ diagnosis-report.html           # ● 改造：模板化，按 JSON + markdown 渲染（保留 CSS/类名）
├─ codex-console.html              # ＋ 新增：skill / tool 配置页
├─ server.js                       # ＋ 新增：本地后端（静态服务 + /api/* + spawn codex + SSE）
├─ package.json                    # ◑ 加 scripts（dev/server）；不加运行期依赖
├─ .env.example                    # ＋ 新增：CODEX_API_KEY=... PORT=8787（真实 .env 不进 git）
├─ .gitignore                      # ◑ 追加 .env、.runs/、node_modules/
├─ schema/
│   └─ diagnosis.schema.json       # ★ 本契约附 1（已创建）—— codex --output-schema 用它
├─ prompts/
│   ├─ diagnose.system.md          # ★ 系统提示（已创建）
│   └─ field-map.js                # ★ name→中文标签映射（已创建，module.exports）
├─ assets/js/
│   ├─ form.js                     # ＋ 采集表单 → POST → 订阅 SSE → 跳报告
│   ├─ report.js                   # ＋ 读结果 → 渲染九维模板 + markdown 解读
│   └─ console.js                  # ＋ skill/tool 配置页交互
├─ .codex/
│   ├─ skills/<name>/SKILL.md      # ＋ 配置页写入的 skill（codex 启动自动加载）
│   └─ config.toml                 # ＋ 配置页写入：web_search/model/sandbox/[mcp_servers.*]
└─ .runs/<taskId>/                 # 运行期：input.json / final.json（gitignore）
```

> 注意：静态服务需要能返回 `assets/js/*.js`（建议 `Content-Type: text/javascript; charset=utf-8`）。

---

## 2. 表单字段 name 全清单（diagnosis-form.html 必须逐字落地）

> 后端收到的 `form` 对象 key 即下表的 `name`。多选 checkbox 的 `name` **末尾不带 `[]`**，后端按多值解析为字符串数组。
> 这 52 个 name 同时是 `prompts/field-map.js` 的 key（已一一对应）。

| # | name | 所属模块 | 中文标签 | 控件类型 | 必填 |
|---|------|----------|----------|----------|:----:|
| 1 | `m1_company` | 企业基础信息 | 企业名称 | text | ✅ |
| 2 | `m1_industry` | 企业基础信息 | 所属行业 | select | ✅ |
| 3 | `m1_scale` | 企业基础信息 | 企业规模 | select | ✅ |
| 4 | `m1_location` | 企业基础信息 | 所在地 | text | — |
| 5 | `m2_main_product` | 业务模式与客户类型 | 主营产品 | textarea | ✅ |
| 6 | `m2_core_business` | 业务模式与客户类型 | 核心业务线 | textarea | — |
| 7 | `m2_customer_type` | 业务模式与客户类型 | 客户类型(多选:B2B/B2C/B2G/混合模式) | checkbox | — |
| 8 | `m2_acquisition` | 业务模式与客户类型 | 获客方式 | textarea | — |
| 9 | `m2_sales_channel` | 业务模式与客户类型 | 销售渠道 | textarea | — |
| 10 | `m2_delivery` | 业务模式与客户类型 | 交付方式 | textarea | — |
| 11 | `m2_online_offline` | 业务模式与客户类型 | 线上线下比例 | select | — |
| 12 | `m3_top3` | 当前核心问题/痛点 | 当前最核心的Top3问题 | textarea | ✅ |
| 13 | `m3_scope` | 当前核心问题/痛点 | 问题影响范围(多选) | checkbox | — |
| 14 | `m3_urgency` | 当前核心问题/痛点 | 问题紧急程度(单选:高/中/低) | radio | — |
| 15 | `m3_notes` | 当前核心问题/痛点 | 补充说明 | textarea | — |
| 16 | `m4_departments` | 组织与流程情况 | 关键部门 | textarea | — |
| 17 | `m4_headcount` | 组织与流程情况 | 人员规模 | text | — |
| 18 | `m4_core_process` | 组织与流程情况 | 核心业务流程 | textarea | — |
| 19 | `m4_collaboration` | 组织与流程情况 | 部门协作方式 | textarea | — |
| 20 | `m4_flow_clarity` | 组织与流程情况 | 当前流程是否清晰(单选) | radio | — |
| 21 | `m5_systems` | 已有系统与工具 | 企业现有系统(多选) | checkbox | ✅ |
| 22 | `m5_systems_usage` | 已有系统与工具 | 系统使用情况说明 | textarea | — |
| 23 | `m5_integration` | 已有系统与工具 | 系统之间是否打通(单选) | radio | — |
| 24 | `m6_data_content` | 数据情况 | 数据内容 | textarea | ✅ |
| 25 | `m6_data_location` | 数据情况 | 数据位置 | textarea | — |
| 26 | `m6_data_form` | 数据情况 | 数据形态(单选) | radio | — |
| 27 | `m6_data_quality` | 数据情况 | 数据质量 | select | — |
| 28 | `m6_data_freq` | 数据情况 | 数据更新频率 | select | — |
| 29 | `m6_data_access` | 数据情况 | 数据接入情况(单选) | radio | — |
| 30 | `m6_data_security` | 数据情况 | 数据安全要求 | textarea | — |
| 31 | `m7_goals_top5` | AI优先解决目标 | AI优先解决目标Top5 | textarea | ✅ |
| 32 | `m7_goal_types` | AI优先解决目标 | 目标类型(多选) | checkbox | — |
| 33 | `m7_expected` | AI优先解决目标 | 期望效果 | textarea | — |
| 34 | `m8_industry` | 行业与竞争环境 | 企业所处行业 | text | — |
| 35 | `m8_segment` | 行业与竞争环境 | 细分赛道 | text | — |
| 36 | `m8_competitors` | 行业与竞争环境 | 主要竞争对手 | textarea | — |
| 37 | `m8_trends` | 行业与竞争环境 | 行业趋势 | textarea | — |
| 38 | `m8_pressure` | 行业与竞争环境 | 外部压力 | textarea | — |
| 39 | `m9_funding` | 近期重大变化 | 资金情况 | textarea | — |
| 40 | `m9_strategy` | 近期重大变化 | 战略调整 | textarea | — |
| 41 | `m9_scale_change` | 近期重大变化 | 业务收缩或扩张 | textarea | — |
| 42 | `m9_org_change` | 近期重大变化 | 组织调整 | textarea | — |
| 43 | `m9_new_product` | 近期重大变化 | 新产品发布 | textarea | — |
| 44 | `m9_policy` | 近期重大变化 | 政策变化 | textarea | — |
| 45 | `m9_other_change` | 近期重大变化 | 是否存在其他重大变化 | textarea | — |
| 46 | `m10_budget` | 诊断约束条件 | 预算范围 | select | — |
| 47 | `m10_timeline` | 诊断约束条件 | 时间要求 | select | — |
| 48 | `m10_manpower` | 诊断约束条件 | 可投入人力 | text | — |
| 49 | `m10_sys_auth` | 诊断约束条件 | 系统权限(单选) | radio | — |
| 50 | `m10_data_auth` | 诊断约束条件 | 数据权限(单选) | radio | — |
| 51 | `m10_compliance` | 诊断约束条件 | 合规要求 | textarea | — |
| 52 | `m10_other_limit` | 诊断约束条件 | 其他限制 | textarea | — |

**约定**
- checkbox 多选共 4 处：`m2_customer_type`、`m3_scope`、`m5_systems`、`m7_goal_types`，同名多个 `<input type="checkbox" name="...">`，后端解析为数组。
- radio 单选共 7 处：`m3_urgency`、`m4_flow_clarity`、`m5_integration`、`m6_data_form`、`m6_data_access`、`m10_sys_auth`、`m10_data_auth`，同名一组。
- 必填 8 项：`m1_company`、`m1_industry`、`m1_scale`、`m2_main_product`、`m3_top3`、`m5_systems`、`m6_data_content`、`m7_goals_top5`。

---

## 3. 诊断输出 JSON Schema（schema/diagnosis.schema.json）

> 文件已创建，含顶层 `$schema`（draft-07）与 `title`（"企业AI诊断报告"）。
> 三方契约：codex 用 `--output-schema` 产出 → 后端读取 `final.json` → `report.js` 严格按此结构渲染。

顶层必填：`meta`、`overview`、`dimensions`、`opportunities`、`poc`、`risks`、`interview_questions`、`consultant_narrative_md`（`matrix` 可选但强烈建议）。

| 字段 | 类型 / 约束 | 含义 |
|------|-------------|------|
| `meta` | object，必填 `enterprise_name/industry/scale/generated_at`，可选 `location` | 报告 hero 区 |
| `overview` | object，必填 `readiness_stage/overall_score/one_line_conclusion`，可选 `score_reason/entry_strategy/poc_suggestion` | 核心结论；`overall_score` 为 0-100 |
| `dimensions` | array，**正好 9 项**；每项必填 `key/name/score_10/level/summary`，可选 `conclusion/key_findings[]/ai_opportunity/improvement/table` | 九维；`score_10` 为 0-10；`level ∈ {good,normal,warn}` |
| `dimensions[].table` | object `{columns:[str], rows:[[str]]}` | 表格型维度可填 |
| `opportunities` | array，**至少 1 项**；每项必填 `name/desc/priority`，可选 `business_area/related_dimensions/value_difficulty` | Top 机会 |
| `matrix` | array；每项必填 `name/value/feasibility` | 散点；`value`/`feasibility` 为 **0-1** |
| `poc` | object，必填 `recommended/goal/checklist[]` | 第一阶段 POC |
| `risks` | array[string] | 风险提示 |
| `interview_questions` | array[string] | 下一步访谈问题 |
| `consultant_narrative_md` | string（markdown） | AI 顾问深度解读 |

### 3.1 九维固定顺序（与 report.html 的 #d1..#d9 一致，不可变）

```
["行业定位","业务模式","产品/服务结构","技术现状","团队能力","客户画像","竞争格局","资源禀赋","风险与意愿"]
```

`dimensions` 数组必须正好 9 项且按此顺序；`key` 建议 `d1`..`d9`。

### 3.2 level 与报告页 pill 类名映射

报告页九维卡 `.pill` 的样式：默认（无修饰类）= 蓝色「一般」；`.pill.good` = 绿色「较好」；`.pill.warn` = 橙色「待提升」。

| schema `level` | report.js 渲染 pill class | 文案建议 |
|----------------|---------------------------|----------|
| `good` | `pill good` | 较好 |
| `normal` | `pill`（不加修饰类） | 一般 |
| `warn` | `pill warn` | 待提升 |

---

## 4. 后端 API 契约（全部前缀 `/api`）

| 方法 & 路径 | 请求体 | 响应 |
|-------------|--------|------|
| `GET /api/health` | — | `{ok:true, codex:{available:bool, version:string\|null, authMode:"apikey"\|"none"}, web_search:string, model:string\|null}` |
| `POST /api/diagnose` | `{form:{<name>:值, ...}}` | `{taskId:string}` |
| `GET /api/diagnose/:id/events` | — | **SSE 流**（事件见 §5） |
| `POST /api/diagnose/:id/cancel` | — | `{ok:true}`（`child.kill` 并清理） |
| `GET /api/diagnose/:id/result` | — | 诊断 JSON（SSE 断线兜底；读 `final.json`） |
| `GET /api/skills` | — | `[{name,description,body}]`（读 `.codex/skills/*/SKILL.md`） |
| `POST /api/skills` | `{name,description,body}` | 写 `.codex/skills/<name>/SKILL.md`（带 name/description frontmatter） |
| `DELETE /api/skills/:name` | — | 删目录 |
| `GET /api/config` | — | `{web_search:"live\|cached\|disabled", model:string, sandbox:string, mcp_servers:[{name,command,args,env}]}`（读 `.codex/config.toml`） |
| `PUT /api/config` | 同上结构 | 写 `.codex/config.toml` |

**细节**
- `GET /api/health`：通过 spawn `codex --version` 探测是否可用、回填 `version`；`authMode` 按是否存在 `CODEX_API_KEY`/`OPENAI_API_KEY` 判定 `apikey`/`none`。
- `POST /api/diagnose`：创建任务、写 `.runs/<taskId>/input.json`、spawn codex（见 §6）。`taskId` 用时间戳 + 计数器拼接；若脚本环境禁用 `Date.now`，退化为 `process.hrtime` / 递增计数 + 随机；都不可用时用纯递增 ID。
- `.codex/skills/<name>/SKILL.md` 写入格式：
  ```markdown
  ---
  name: <name>
  description: <description>
  ---
  <body>
  ```

---

## 5. SSE 事件契约（`GET /api/diagnose/:id/events`）

```
event: progress
data: {"phase":"starting|searching|reasoning|tool|writing|done","text":"...","ts":<number>}

event: result
data: <完整诊断 JSON 对象，符合 §3 Schema>

event: error
data: {"code":"...","message":"...","hint":"..."}

event: done
data: {}
```

- `progress.phase` 取值：`starting` / `searching`（检索）/ `reasoning`（推理）/ `tool`（工具/MCP 调用）/ `writing`（输出消息）/ `done`。
- 成功流程：若干 `progress` → 一个 `result` → 一个 `done`。
- 失败流程：`error`（可附带先发的若干 `progress`）。
- 前端「分析中」遮罩据 `progress` 实时滚动；收到 `result` 即存 sessionStorage 跳报告（见 §8）。

---

## 6. 后端 spawn codex 细节

```
bin  = process.env.CODEX_BIN || "codex"
// Windows 下用 { shell: true } 以兼容 codex.cmd
args = [
  "exec", "--json",
  "--output-schema",       <schema 绝对路径: .../schema/diagnosis.schema.json>,
  "--output-last-message", <.runs/<id>/final.json>,
  "--skip-git-repo-check",
  "--sandbox", "read-only",
  "-c", "web_search=" + <当前配置, 默认 live>,
  ...(model ? ["-c", "model=" + model] : []),
  "-"                       // prompt 走 stdin
]
env  = { ...process.env, CODEX_API_KEY: process.env.CODEX_API_KEY || process.env.OPENAI_API_KEY || "" }
```

**prompt（经 stdin，UTF-8）**
- 读 `prompts/diagnose.system.md` 全文，
- 追加一行 `【企业填写信息(JSON)】`，
- 再追加 `JSON.stringify(form, null, 2)`，
- 写入 `child.stdin` 后 `end()`。

**stdout JSONL 解析**
- 按行切分，逐行 `try { JSON.parse } catch {}`。
- 按事件类型 / 字段**宽松映射**为 `progress` 事件：检索 → `searching`，推理 → `reasoning`，工具/mcp → `tool`，输出消息 → `writing`。
- 解析不出的行：用该行的精简文本作为 `progress.text`。

**任务结束（close）取结果顺序**
1. 优先读 `.runs/<id>/final.json` 解析为结果对象；
2. 若不存在或解析失败 → 从收集到的 JSONL 里找**最后一条 assistant/agent 文本消息**并 `JSON.parse`；
3. 都失败 → 发 `error` 事件。
4. 成功 → 先发 `result` 再发 `done`。

**健壮性**
- 单任务**超时默认 5 分钟**：超时 `kill` + `error`。
- codex 不存在（`ENOENT`）：`hint` = `"请先安装 OpenAI Codex CLI 并配置 .env 里的 CODEX_API_KEY"`。
- 以 `taskId` 隔离运行目录与子进程句柄。

---

## 7. 报告渲染映射（report.js，严格对齐 diagnosis-report.html 现有结构）

| schema 字段 | 报告页落点（现有 DOM） | 渲染要点 |
|-------------|------------------------|----------|
| `meta` | hero 区 `.hero .meta`（企业名/行业/规模/所在地/生成时间） | 5 个 `<span>` 文案 |
| `overview` | `#overview .overview-grid` + `.conclusion` | 就绪度阶段 / 综合评分(`overall_score`/100) / 切入策略(`entry_strategy`) / POC 建议(`poc_suggestion`) / 一句话结论(`one_line_conclusion`) |
| `dimensions[9]` | `#dimensions .dimension-grid`（九张总览卡 `.dim-card`） | 每卡：`name`、`score_10`/10、`.pill`（按 §3.2 level 映射）、`summary`、`.bar > span` 宽度 = `score_10*10%` |
| `dimensions[i]` 详情 | `#d1`..`#d9` 各 `.analysis-card` | `.analysis-title` 的 `.pill` 同步 level/分数；`.mini` 区渲染 `conclusion` / `key_findings`(列表) / `ai_opportunity` / `improvement`；若有 `table` 则渲染 `.table`（`columns`→`<th>`，`rows`→`<td>`） |
| `opportunities` | `#opportunities .opportunity-grid` | 每行 `.opportunity`：`name`/`desc`/`business_area`/`related_dimensions`/`value_difficulty`/`priority`（priority 用 `.pill`/`.pill good`） |
| `matrix` | `.matrix` 散点（`.point`） | `value` 作横轴(0-1)、`feasibility` 作纵轴(0-1)，按**百分比定位** `.point`（横轴 left=value\*100%，纵轴 bottom=feasibility\*100%，注意边距/防溢出） |
| `poc` | `#poc .poc-grid` | `.highlight`（`recommended` + `goal`）+ `.checklist`（`checklist[]` → 多个 `.check`） |
| `risks` | 风险提示 `.list-card ul` | 列表项 |
| `interview_questions` | 下一步访谈问题 `.list-card ul` | 列表项 |
| `consultant_narrative_md` | **新增「AI 顾问深度解读」区** | 用内置极简 markdown 渲染（仅 `#`/`##`/`-`/`**粗体**`/段落换行） |

**通用原则**：无数据的字段要**优雅留空 / 占位**，不报错。

---

## 8. 前端 sessionStorage 约定

- key：`"diagnosisResult"`，值为最近一次诊断结果 JSON 字符串。
- 流程：
  - `form.js` 提交后订阅 SSE；收到 `result` 事件即
    `sessionStorage.setItem("diagnosisResult", JSON.stringify(data))`，然后 `location.href="diagnosis-report.html"`。
  - `report.js` **优先读 sessionStorage**；当 URL 带 `?taskId=` 时改调 `GET /api/diagnose/:id/result` 兜底。

---

## 9. 环境变量与安全

| 变量 | 默认 | 说明 |
|------|------|------|
| `PORT` | `8787` | 后端端口；仅监听 `127.0.0.1` |
| `CODEX_BIN` | `"codex"` | codex 可执行名；测试可替换为 mock |
| `CODEX_API_KEY` / `OPENAI_API_KEY` | — | 注入子进程 env（前者优先，后者兜底） |

- 密钥只在后端进程环境出现，**不回传前端、不写日志、不进 git**。
- `--sandbox read-only`：codex 只读分析，不写盘、不执行系统命令。
- `.env`、`.runs/`、`node_modules/` 必须在 `.gitignore`。

---

## 附录 A：相关文件绝对路径

- Schema：`C:/root/code/ai-learn-project/ai-project/ai-diagnosis-prototype/schema/diagnosis.schema.json`
- 系统提示：`C:/root/code/ai-learn-project/ai-project/ai-diagnosis-prototype/prompts/diagnose.system.md`
- 字段映射：`C:/root/code/ai-learn-project/ai-project/ai-diagnosis-prototype/prompts/field-map.js`
- 本契约：`C:/root/code/ai-learn-project/ai-project/ai-diagnosis-prototype/CONTRACT.md`
