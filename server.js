/**
 * 路来智能 · 企业 AI 诊断智能体 —— 本地零依赖后端
 * ---------------------------------------------------------------------------
 * 只用 Node 内置模块（http / child_process / fs / path / url），不引入任何第三方包。
 * 一个进程同时承担两件事：
 *   1) 静态文件服务（同源）：GET / 返回 index.html；GET /xxx.html、/assets/**、/vendor/** 等返回对应文件。
 *   2) /api/* 接口：健康检查、发起诊断、SSE 进度流、取消、结果兜底、skill 增删查、config 读写。
 * 诊断真正的“大脑”是本机的 OpenAI Codex CLI：后端用 `spawn codex exec --json` 调起，
 * 把系统提示词 + 用户填写信息经 stdin 传给 codex，再把 codex 的 JSONL 事件流宽松映射成 SSE 进度推给前端。
 *
 * 仅监听 127.0.0.1，密钥只在后端进程环境出现，不回传前端、不写日志。
 * Windows 与 Linux 均兼容（Windows 下 spawn 加 { shell: true } 以兼容 codex.cmd）。
 */

"use strict";

const http = require("http");
const fs = require("fs");
const path = require("path");
const { spawn } = require("child_process");

// ===========================================================================
// 路径常量（一切读写都基于项目根目录的绝对路径）
// ===========================================================================
const ROOT = __dirname;
const SCHEMA_PATH = path.join(ROOT, "schema", "diagnosis.schema.json");
const PROMPT_PATH = path.join(ROOT, "prompts", "diagnose.system.md");
const FIELD_MAP_PATH = path.join(ROOT, "prompts", "field-map.js");
const RUNS_DIR = path.join(ROOT, ".runs");
const CODEX_DIR = path.join(ROOT, ".codex");
const SKILLS_DIR = path.join(CODEX_DIR, "skills");
const CONFIG_PATH = path.join(CODEX_DIR, "config.toml");

// ===========================================================================
// 启动准备：加载 .env、读取环境变量、建好运行期目录
// ===========================================================================

/** 极简 .env 加载器（零依赖）：把 ROOT/.env 里的键值注入 process.env，不覆盖已存在的值。 */
function loadDotenv() {
  try {
    const p = path.join(ROOT, ".env");
    if (!fs.existsSync(p)) return;
    const text = fs.readFileSync(p, "utf-8");
    for (const raw of text.split(/\r?\n/)) {
      const s = raw.trim();
      if (!s || s.startsWith("#")) continue;
      const i = s.indexOf("=");
      if (i < 0) continue;
      const k = s.slice(0, i).trim();
      let v = s.slice(i + 1).trim();
      if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
        v = v.slice(1, -1);
      }
      if (k && !(k in process.env)) process.env[k] = v;
    }
  } catch (_) {
    /* .env 解析失败不致命，忽略 */
  }
}
loadDotenv();

// 默认 8799：8787 在部分 Windows 机器上落在保留端口段(netsh excludedportrange)会 EACCES，故避开
const PORT = Number(process.env.PORT) || 8799;
const HOST = "127.0.0.1"; // 安全：只监听本机回环
const CODEX_BIN = process.env.CODEX_BIN || "codex";
const IS_WIN = process.platform === "win32";
// 单任务超时（默认 10 分钟，可用 DIAGNOSE_TIMEOUT_MS 覆盖）。
// 真机 DeepSeek(high 推理)+ 偶尔读 schema 文件可达 ~300s，故余量给足，避免误杀。
const TIMEOUT_MS = Number(process.env.DIAGNOSE_TIMEOUT_MS) || 10 * 60 * 1000;

// 建好运行期与配置目录（缺失则创建；不主动创建 config.toml，缺省走默认配置）
try { fs.mkdirSync(RUNS_DIR, { recursive: true }); } catch (_) {}
try { fs.mkdirSync(SKILLS_DIR, { recursive: true }); } catch (_) {}

// 字段 name -> 中文标签映射（用于给 codex 的 prompt 补充语义；缺失则降级为空表）
let FIELD_MAP = {};
try { FIELD_MAP = require(FIELD_MAP_PATH) || {}; } catch (_) { FIELD_MAP = {}; }

// ===========================================================================
// 通用小工具
// ===========================================================================
const now = () => Date.now();
const lc = (s) => String(s == null ? "" : s).toLowerCase();
function clip(s, n) {
  s = String(s == null ? "" : s).replace(/\s+/g, " ").trim();
  return s.length > n ? s.slice(0, n) + "…" : s;
}
/** 取当前注入子进程的 API Key（CODEX_API_KEY 优先，OPENAI_API_KEY 兜底）。 */
function apiKey() {
  return process.env.CODEX_API_KEY || process.env.OPENAI_API_KEY || "";
}
/** 子进程统一 env：在 process.env 基础上回填 CODEX_API_KEY。 */
function childEnv() {
  return Object.assign({}, process.env, { CODEX_API_KEY: apiKey() });
}
/** 校验 taskId / 目录名安全，防路径穿越。 */
function safeId(id) {
  return /^[\w.\-]+$/.test(String(id || "")) && !String(id).includes("..") ? String(id) : "";
}

// ---- HTTP 响应辅助 --------------------------------------------------------
function sendJson(res, code, obj) {
  const body = Buffer.from(JSON.stringify(obj), "utf-8");
  res.writeHead(code, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": body.length,
    "Cache-Control": "no-store",
  });
  res.end(body);
}
function sendText(res, code, text, type) {
  const body = Buffer.from(String(text), "utf-8");
  res.writeHead(code, {
    "Content-Type": (type || "text/plain") + "; charset=utf-8",
    "Content-Length": body.length,
  });
  res.end(body);
}
function notFound(res) { sendText(res, 404, "404 Not Found"); }

/** 读取并解析请求 JSON body（带 5MB 上限）。 */
function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let data = "";
    let size = 0;
    req.on("data", (c) => {
      size += c.length;
      if (size > 5 * 1024 * 1024) { reject(new Error("请求体过大")); req.destroy(); return; }
      data += c;
    });
    req.on("end", () => {
      if (!data.trim()) return resolve({});
      try { resolve(JSON.parse(data)); } catch (e) { reject(e); }
    });
    req.on("error", reject);
  });
}

// ===========================================================================
// 静态文件服务（同源）
// ===========================================================================
const MIME = {
  ".html": "text/html",
  ".htm": "text/html",
  ".js": "text/javascript",
  ".mjs": "text/javascript",
  ".css": "text/css",
  ".json": "application/json",
  ".map": "application/json",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".otf": "font/otf",
  ".txt": "text/plain",
  ".md": "text/markdown",
};

function serveStatic(req, res, rawPathname) {
  if (req.method !== "GET" && req.method !== "HEAD") {
    return sendJson(res, 405, { error: "方法不允许" });
  }
  let rel = rawPathname || "/";
  try { rel = decodeURIComponent(rel); } catch (_) {}
  if (rel === "/" || rel === "") rel = "/index.html";

  const target = path.normalize(path.join(ROOT, rel));
  const relCheck = path.relative(ROOT, target);
  // 越界保护：不能跳出 ROOT
  if (relCheck.startsWith("..") || path.isAbsolute(relCheck)) return notFound(res);
  // 隐藏文件/目录保护：禁止访问 .env / .git / .codex / .runs 等点开头路径
  if (relCheck.split(/[\\/]/).some((seg) => seg.startsWith("."))) return notFound(res);

  fs.stat(target, (err, st) => {
    if (!err && st.isDirectory()) return serveFile(res, path.join(target, "index.html"), req.method);
    if (err || !st.isFile()) return notFound(res);
    serveFile(res, target, req.method);
  });
}
function serveFile(res, file, method) {
  fs.readFile(file, (err, data) => {
    if (err) return notFound(res);
    const ext = path.extname(file).toLowerCase();
    const type = MIME[ext] || "application/octet-stream";
    res.writeHead(200, {
      "Content-Type": type + (type.startsWith("text/") || type === "application/json" || type === "image/svg+xml" ? "; charset=utf-8" : ""),
      "Content-Length": data.length,
      "Cache-Control": "no-cache",
    });
    if (method === "HEAD") return res.end();
    res.end(data);
  });
}

// ===========================================================================
// codex 进程封装
// ===========================================================================
/** Windows 下 shell:true 时，参数经 cmd.exe 解析，含空格/特殊字符的参数需加引号。 */
function quoteWinArg(a) {
  const s = String(a);
  if (s === "") return '""';
  if (/[\s"&|<>^()%!]/.test(s)) return '"' + s.replace(/"/g, '""') + '"';
  return s;
}
/** 统一的 codex spawn：Windows 用 shell:true 兼容 codex.cmd，并对参数做引号处理。 */
function spawnCodex(args, extraOpts) {
  const finalArgs = IS_WIN ? args.map(quoteWinArg) : args;
  const opts = Object.assign(
    { cwd: ROOT, env: childEnv(), windowsHide: true, shell: IS_WIN },
    extraOpts || {}
  );
  return spawn(CODEX_BIN, finalArgs, opts);
}

/** 探测 codex 是否可用、回填版本号（带 6s 超时）。 */
function probeCodex() {
  return new Promise((resolve) => {
    let done = false;
    const finish = (r) => { if (!done) { done = true; resolve(r); } };
    let out = "";
    let child;
    try { child = spawnCodex(["--version"]); } catch (_) { return finish({ available: false, version: null }); }
    const timer = setTimeout(() => { try { child.kill(); } catch (_) {} finish({ available: false, version: null }); }, 6000);
    if (child.stdout) child.stdout.on("data", (d) => (out += d));
    if (child.stderr) child.stderr.on("data", (d) => (out += d));
    child.on("error", () => { clearTimeout(timer); finish({ available: false, version: null }); });
    child.on("close", (code) => {
      clearTimeout(timer);
      const m = out.match(/[0-9]+\.[0-9]+\.[0-9]+/);
      finish({ available: code === 0 || !!m, version: m ? m[0] : (out.trim() || null) });
    });
  });
}

/** 杀掉某任务的子进程（Windows 下连同子孙进程一并 taskkill）。 */
function killChild(task) {
  const c = task.child;
  if (!c || c.killed) return;
  try {
    if (IS_WIN && c.pid) {
      spawn("taskkill", ["/pid", String(c.pid), "/T", "/F"], { shell: true, windowsHide: true });
    } else {
      c.kill("SIGTERM");
    }
  } catch (_) {}
}

// ===========================================================================
// 诊断任务：内存登记表 + SSE 事件缓冲（先发后订阅也能补播）
// ===========================================================================
/** taskId -> task 对象。task 形如：
 *  { id, dir, form, child, timer, finished, canceled, timedOut, result,
 *    events:[payloadString], clients:Set<res>, jsonlObjs:[], rawLines:[], stderr:"",
 *    _lastPhase, _lastProgressTs } */
const tasks = new Map();
let taskCounter = 0;
function genTaskId() {
  taskCounter += 1;
  return Date.now() + "-" + taskCounter;
}

/** 向任务发一个 SSE 事件：写入缓冲（供后订阅补播）+ 推给所有在线客户端。done/error 视为终态。 */
function emit(task, event, data) {
  const payload = "event: " + event + "\n" + "data: " + JSON.stringify(data) + "\n\n";
  task.events.push(payload);
  for (const res of task.clients) { try { res.write(payload); } catch (_) {} }
  if (event === "done" || event === "error") {
    task.finished = true;
    for (const res of task.clients) { try { res.end(); } catch (_) {} }
    task.clients.clear();
  }
}

const PHASE_TEXT = {
  starting: "正在启动诊断…",
  searching: "正在联网检索同业对标…",
  reasoning: "正在推理分析…",
  tool: "正在调用工具…",
  writing: "正在生成诊断结论…",
  done: "诊断完成",
};

/** 发进度（带节流：同一 phase 350ms 内合并，避免 token 级流式事件刷屏；phase 变化必发）。 */
function pushProgress(task, phase, text) {
  const t = now();
  if (phase === task._lastPhase && t - task._lastProgressTs < 350) return;
  task._lastPhase = phase;
  task._lastProgressTs = t;
  emit(task, "progress", { phase, text: clip(text || PHASE_TEXT[phase] || "", 300), ts: t });
}
/** 不节流地发一条进度（用于关键节点，如 done）。 */
function pushProgressNow(task, phase, text) {
  const t = now();
  task._lastPhase = phase;
  task._lastProgressTs = t;
  emit(task, "progress", { phase, text: clip(text || PHASE_TEXT[phase] || "", 300), ts: t });
}

// ---- codex JSONL 事件 -> SSE 进度 的宽松映射 ------------------------------
/** 从任意结构里尽量抽出一段可读文本。 */
function extractText(o) {
  if (o == null) return "";
  if (typeof o === "string") return o;
  const direct = o.text || o.message || o.delta || o.content || o.last_agent_message ||
    o.reasoning || o.summary || o.query || o.arguments || o.command;
  if (typeof direct === "string") return direct;
  if (o.msg) { const t = extractText(o.msg); if (t) return t; }
  if (o.item) { const t = extractText(o.item); if (t) return t; }
  if (Array.isArray(o.content)) {
    return o.content.map((c) => (typeof c === "string" ? c : c && (c.text || c.content || ""))).filter(Boolean).join("");
  }
  if (Array.isArray(direct)) {
    return direct.map((c) => (typeof c === "string" ? c : c && (c.text || ""))).filter(Boolean).join("");
  }
  return "";
}
/** 把一条 codex 事件归类到 SSE 的 phase。
 *  兼容两种事件外壳：旧版 { msg:{type} } 与新版 { type:"item", item:{type} }，
 *  把所有能拿到的 type 字段拼成一个字符串后整体匹配（避免被外层 "item" 短路）。 */
function classifyPhase(o) {
  const t = [o.type, o.msg && o.msg.type, o.item && o.item.type, o.item && o.item.item_type]
    .filter(Boolean).map(lc).join(" ") || (o.query || o.search ? "web_search" : "");
  if (/search|web_search|browsing|fetch|url/.test(t)) return "searching";
  if (/reason|think/.test(t)) return "reasoning";
  if (/tool|mcp|exec|command|function|patch|apply|shell/.test(t)) return "tool";
  if (/message|assistant|text|output|delta|content|complete/.test(t)) return "writing";
  if (/start|session|configured|begin|thread|turn|item/.test(t)) return "starting";
  return "writing";
}
/** 从已收集的 JSONL 对象里，倒序找最后一条像“最终 JSON 结果”的文本。 */
function findLastAgentText(objs) {
  for (let i = objs.length - 1; i >= 0; i--) {
    const o = objs[i] || {};
    const type = lc(o.type || (o.msg && o.msg.type) || (o.item && o.item.type) || "");
    const cand = o.last_agent_message || (o.msg && o.msg.last_agent_message) ||
      (/agent_message|assistant|message|complete/.test(type) ? extractText(o) : "");
    if (cand && cand.indexOf("{") !== -1 && cand.indexOf("}") !== -1) return cand;
  }
  // 退一步：倒序找任意含 { 的文本
  for (let i = objs.length - 1; i >= 0; i--) {
    const txt = extractText(objs[i]);
    if (txt && txt.indexOf("{") !== -1) return txt;
  }
  return "";
}
/** 把可能带 ```json``` 包裹、或前后有杂质的文本，尽量解析成诊断结果对象。 */
function tryParseResultText(text) {
  if (!text) return null;
  let t = String(text).trim();
  const fence = t.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fence) t = fence[1].trim();
  const first = t.indexOf("{");
  const last = t.lastIndexOf("}");
  if (first !== -1 && last !== -1 && last > first) t = t.slice(first, last + 1);
  try { return JSON.parse(t); } catch (_) {}
  // 容错：移除数组/对象里的尾逗号后重试（LLM 偶发的小语法错误）
  try { return JSON.parse(t.replace(/,(\s*[}\]])/g, "$1")); } catch (_) {}
  return null;
}

/** 构造发给 codex 的 prompt：系统提示词 + 企业信息 JSON（契约要求）+ 字段中文标签对照（辅助语义）。 */
function buildPrompt(form) {
  let sys = "";
  try { sys = fs.readFileSync(PROMPT_PATH, "utf-8"); } catch (_) { sys = "你是企业 AI 诊断顾问，请严格按 --output-schema 输出单个 JSON 对象。"; }
  const jsonBlock = JSON.stringify(form, null, 2);
  const labeled = Object.keys(form)
    .map((k) => {
      const label = FIELD_MAP[k] || k;
      let v = form[k];
      if (Array.isArray(v)) v = v.join("、");
      if (v === "" || v == null) v = "（未填写）";
      return "- " + label + "（" + k + "）：" + v;
    })
    .join("\n");
  return (
    sys +
    "\n\n【企业填写信息(JSON)】\n" + jsonBlock +
    "\n\n【字段中文标签对照（帮助理解上面的英文字段名，勿改变 JSON 本身）】\n" + labeled + "\n" +
    "\n【最终输出要求】现在直接给出诊断结果：一个且仅一个 JSON 对象，第一个字符是 {、最后一个字符是 }，不要任何前言、说明、思考过程或 ```json 代码围栏。\n"
  );
}

/** 创建任务对象并落盘 input.json。 */
function createTask(id, form) {
  const dir = path.join(RUNS_DIR, id);
  try { fs.mkdirSync(dir, { recursive: true }); } catch (_) {}
  try { fs.writeFileSync(path.join(dir, "input.json"), JSON.stringify({ form, ts: now() }, null, 2), "utf-8"); } catch (_) {}
  const task = {
    id, dir, form,
    child: null, timer: null,
    finished: false, canceled: false, timedOut: false,
    result: null,
    events: [], clients: new Set(),
    jsonlObjs: [], rawLines: [], stderr: "",
    _lastPhase: "", _lastProgressTs: 0,
  };
  // 先发一条 starting，供后订阅的前端补播
  emit(task, "progress", { phase: "starting", text: "已创建诊断任务，正在调用 codex…", ts: now() });
  return task;
}

/** 真正 spawn codex 并接管其 stdout/stderr/生命周期。 */
function runCodex(task) {
  const finalPath = path.join(task.dir, "final.json");
  const cfg = readConfig();
  const webSearch = cfg.web_search || "live";
  const model = cfg.model || "";

  // 契约规定的参数形态
  const args = [
    "exec", "--json",
    "--output-schema", SCHEMA_PATH,
    "--output-last-message", finalPath,
    "--skip-git-repo-check",
    "--sandbox", "read-only",
    "-c", "web_search=" + webSearch,
  ];
  if (model) args.push("-c", "model=" + model);
  args.push("-"); // prompt 走 stdin

  let child;
  try {
    child = spawnCodex(args, { cwd: ROOT });
  } catch (err) {
    onSpawnError(task, err);
    return;
  }
  task.child = child;

  // 超时看门狗
  task.timer = setTimeout(() => {
    if (task.finished) return;
    task.timedOut = true;
    killChild(task);
    emit(task, "error", {
      code: "TIMEOUT",
      message: "诊断超时（超过 " + Math.round(TIMEOUT_MS / 1000) + " 秒）已中止",
      hint: "请稍后重试，或检查网络与 codex 模型配置",
    });
  }, TIMEOUT_MS);

  // 子进程启动失败（典型：ENOENT 找不到 codex —— 非 shell 路径）
  child.on("error", (err) => onSpawnError(task, err));

  // 把 prompt 经 stdin（UTF-8）写入后 end
  try {
    const prompt = buildPrompt(task.form);
    child.stdin.setDefaultEncoding("utf-8");
    child.stdin.on("error", () => {}); // 防止 EPIPE 抛出
    child.stdin.write(prompt, "utf-8");
    child.stdin.end();
  } catch (_) {}

  // 逐行解析 stdout 的 JSONL
  let buf = "";
  if (child.stdout) {
    child.stdout.setEncoding("utf-8");
    child.stdout.on("data", (chunk) => {
      buf += chunk;
      let idx;
      while ((idx = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, idx);
        buf = buf.slice(idx + 1);
        handleLine(task, line);
      }
    });
    child.stdout.on("end", () => { if (buf.trim()) handleLine(task, buf); buf = ""; });
  }

  // 收集 stderr（用于失败时给出可读提示；裁剪上限防膨胀）
  if (child.stderr) {
    child.stderr.setEncoding("utf-8");
    child.stderr.on("data", (d) => {
      task.stderr += d;
      if (task.stderr.length > 20000) task.stderr = task.stderr.slice(-20000);
    });
  }

  child.on("close", (code) => onClose(task, code));
}

/** 处理 codex 输出的一行：JSON 则映射为进度并入栈，非 JSON 则当作精简文本进度。 */
function handleLine(task, line) {
  const s = line.trim();
  if (!s) return;
  task.rawLines.push(s);
  if (task.rawLines.length > 5000) task.rawLines.shift();
  let obj = null;
  try { obj = JSON.parse(s); } catch (_) {}
  if (obj && typeof obj === "object") {
    task.jsonlObjs.push(obj);
    if (task.jsonlObjs.length > 5000) task.jsonlObjs.shift();
    pushProgress(task, classifyPhase(obj), extractText(obj));
  } else {
    pushProgress(task, "writing", s);
  }
}

/** spawn 阶段就报错（找不到可执行文件等）。 */
function onSpawnError(task, err) {
  if (task.finished) return;
  if (task.timer) clearTimeout(task.timer);
  if (err && err.code === "ENOENT") {
    emit(task, "error", {
      code: "CODEX_NOT_FOUND",
      message: "未找到 codex 可执行文件",
      hint: "请先安装 OpenAI Codex CLI 并配置 .env 里的 CODEX_API_KEY",
    });
  } else {
    emit(task, "error", {
      code: (err && err.code) || "SPAWN_ERROR",
      message: "启动 codex 失败：" + ((err && err.message) || String(err)),
      hint: "请检查 CODEX_BIN 配置是否正确",
    });
  }
}

/** 子进程结束：按 final.json -> JSONL 兜底 的顺序取结果。 */
function onClose(task, code) {
  if (task.finished) return; // 已因超时/取消/spawn 错误终态
  if (task.timer) clearTimeout(task.timer);

  const finalPath = path.join(task.dir, "final.json");
  let result = null;
  let fileText = null;
  try { fileText = fs.readFileSync(finalPath, "utf-8"); } catch (_) {}
  if (fileText) result = tryParseResultText(fileText);
  if (!result) {
    const t = findLastAgentText(task.jsonlObjs);
    if (t) result = tryParseResultText(t);
  }

  if (result) {
    task.result = result;
    // 规范化写回 final.json，保证 /result 兜底端点稳定可读
    try { fs.writeFileSync(finalPath, JSON.stringify(result, null, 2), "utf-8"); } catch (_) {}
    pushProgressNow(task, "done", "诊断完成");
    emit(task, "result", result);
    emit(task, "done", {});
  } else {
    const stderr = task.stderr || "";
    const notFound = /not recognized|is not recognized|command not found|ENOENT|no such file|cannot find/i.test(stderr);
    if (notFound) {
      emit(task, "error", {
        code: "CODEX_NOT_FOUND",
        message: "未找到 codex 可执行文件",
        hint: "请先安装 OpenAI Codex CLI 并配置 .env 里的 CODEX_API_KEY",
      });
    } else {
      const snippet = clip(stderr.trim(), 500);
      emit(task, "error", {
        code: "NO_RESULT",
        message: "诊断未产出有效结果" + (code != null ? "（codex 退出码 " + code + "）" : "") + (snippet ? "：" + snippet : ""),
        hint: "请检查 CODEX_API_KEY 是否有效、网络是否可用，然后重试",
      });
    }
  }
}

/** SSE 订阅：先补播缓冲事件，若已终态则直接结束，否则挂入在线客户端 + 心跳。 */
function subscribeSse(task, req, res) {
  res.writeHead(200, {
    "Content-Type": "text/event-stream; charset=utf-8",
    "Cache-Control": "no-cache, no-transform",
    "Connection": "keep-alive",
    "X-Accel-Buffering": "no",
  });
  res.write(": connected\n\n");
  for (const payload of task.events) { try { res.write(payload); } catch (_) {} }
  if (task.finished) { try { res.end(); } catch (_) {} return; }
  task.clients.add(res);
  const hb = setInterval(() => { try { res.write(": ping\n\n"); } catch (_) {} }, 15000);
  req.on("close", () => { clearInterval(hb); task.clients.delete(res); });
}

// ===========================================================================
// skills 读写（.codex/skills/<name>/SKILL.md，带 name/description frontmatter）
// ===========================================================================
function unquote(s) {
  s = String(s == null ? "" : s).trim();
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) return s.slice(1, -1);
  return s;
}
/** 校验/清洗 skill 名（防路径穿越；允许中英文、数字、-、_、空格）。 */
function sanitizeSkillName(name) {
  const n = String(name || "").trim();
  if (!n || n.includes("..") || n.includes("/") || n.includes("\\")) return "";
  if (!/^[\w一-龥\- ]+$/.test(n)) return "";
  return n;
}
/** 解析 SKILL.md 的 frontmatter，返回 { name, description, body }。 */
function parseFrontmatter(text) {
  const m = String(text).match(/^﻿?---\s*\r?\n([\s\S]*?)\r?\n---\s*\r?\n?([\s\S]*)$/);
  if (!m) return { name: "", description: "", body: String(text) };
  const fmObj = {};
  for (const line of m[1].split(/\r?\n/)) {
    const kv = line.match(/^([A-Za-z0-9_\-]+)\s*:\s*(.*)$/);
    if (kv) fmObj[kv[1].toLowerCase()] = unquote(kv[2]);
  }
  return { name: fmObj.name || "", description: fmObj.description || "", body: m[2] || "" };
}
function listSkills() {
  const out = [];
  let dirs = [];
  try { dirs = fs.readdirSync(SKILLS_DIR, { withFileTypes: true }); } catch (_) { return out; }
  for (const d of dirs) {
    if (!d.isDirectory()) continue;
    const file = path.join(SKILLS_DIR, d.name, "SKILL.md");
    let content = "";
    try { content = fs.readFileSync(file, "utf-8"); } catch (_) { continue; }
    const p = parseFrontmatter(content);
    out.push({ name: p.name || d.name, description: p.description || "", body: (p.body || "").replace(/^\s+/, "") });
  }
  return out;
}
function writeSkill(name, description, body) {
  const safe = sanitizeSkillName(name);
  if (!safe) return { ok: false, code: 400, error: "非法的 skill 名称（仅允许中英文/数字/-/_/空格）" };
  const dir = path.join(SKILLS_DIR, safe);
  try {
    fs.mkdirSync(dir, { recursive: true });
    const desc = String(description || "").replace(/\r?\n/g, " ").trim();
    const content = "---\nname: " + safe + "\ndescription: " + desc + "\n---\n\n" + String(body || "").trim() + "\n";
    fs.writeFileSync(path.join(dir, "SKILL.md"), content, "utf-8");
    return { ok: true, name: safe, description: desc, body: String(body || "").trim() };
  } catch (e) {
    return { ok: false, code: 500, error: "写入 skill 失败：" + e.message };
  }
}
function deleteSkill(name) {
  const safe = sanitizeSkillName(name);
  if (!safe) return { ok: false, code: 400, error: "非法的 skill 名称" };
  const dir = path.join(SKILLS_DIR, safe);
  // 越界保护
  if (!path.normalize(dir).startsWith(path.normalize(SKILLS_DIR))) return { ok: false, code: 400, error: "非法路径" };
  try { fs.rmSync(dir, { recursive: true, force: true }); return { ok: true }; }
  catch (e) { return { ok: false, code: 500, error: "删除失败：" + e.message }; }
}

// ===========================================================================
// config.toml 读写（极简 TOML 子集：top-level 标量 + [mcp_servers.<name>] 段）
// ===========================================================================
function tomlString(s) {
  return '"' + String(s == null ? "" : s).replace(/\\/g, "\\\\").replace(/"/g, '\\"') + '"';
}
/** 在不破坏引号/括号的前提下，按分隔符切分顶层片段。 */
function splitTop(str, sep) {
  const out = [];
  let depth = 0, inStr = false, q = "", cur = "";
  for (let i = 0; i < str.length; i++) {
    const ch = str[i];
    if (inStr) { cur += ch; if (ch === q && str[i - 1] !== "\\") inStr = false; continue; }
    if (ch === '"' || ch === "'") { inStr = true; q = ch; cur += ch; continue; }
    if (ch === "[" || ch === "{") { depth++; cur += ch; continue; }
    if (ch === "]" || ch === "}") { depth--; cur += ch; continue; }
    if (ch === sep && depth === 0) { out.push(cur); cur = ""; continue; }
    cur += ch;
  }
  if (cur.trim() !== "") out.push(cur);
  return out;
}
function parseTomlValue(s) {
  s = String(s).trim();
  if (s.startsWith('"') || s.startsWith("'")) return unquote(s);
  if (s.startsWith("[")) {
    const inner = s.slice(1, s.lastIndexOf("]"));
    return splitTop(inner, ",").map((x) => parseTomlValue(x.trim()));
  }
  if (s.startsWith("{")) {
    const inner = s.slice(1, s.lastIndexOf("}"));
    const obj = {};
    for (const pair of splitTop(inner, ",")) {
      const eq = pair.indexOf("=");
      if (eq < 0) continue;
      const k = pair.slice(0, eq).trim();
      obj[k] = parseTomlValue(pair.slice(eq + 1).trim());
    }
    return obj;
  }
  if (s === "true") return true;
  if (s === "false") return false;
  const n = Number(s);
  if (s !== "" && !isNaN(n)) return n;
  return s;
}
/** 去掉行尾注释（不破坏引号内的 #）。 */
function stripComment(line) {
  let inStr = false, q = "";
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inStr) { if (ch === q && line[i - 1] !== "\\") inStr = false; continue; }
    if (ch === '"' || ch === "'") { inStr = true; q = ch; continue; }
    if (ch === "#") return line.slice(0, i);
  }
  return line;
}
function defaultConfig() {
  return { web_search: "live", model: "", sandbox: "read-only", mcp_servers: [] };
}
function parseConfigToml(text) {
  const cfg = defaultConfig();
  let curServer = null;
  let curEnvMode = false;
  for (const raw of String(text).split(/\r?\n/)) {
    const line = stripComment(raw).trim();
    if (!line) continue;

    const mEnv = line.match(/^\[mcp_servers\.([A-Za-z0-9_\-]+)\.env\]$/);
    if (mEnv) {
      let s = cfg.mcp_servers.find((x) => x.name === mEnv[1]);
      if (!s) { s = { name: mEnv[1], command: "", args: [], env: {} }; cfg.mcp_servers.push(s); }
      curServer = s; curEnvMode = true; continue;
    }
    const mSrv = line.match(/^\[mcp_servers\.([A-Za-z0-9_\-]+)\]$/);
    if (mSrv) {
      let s = cfg.mcp_servers.find((x) => x.name === mSrv[1]);
      if (!s) { s = { name: mSrv[1], command: "", args: [], env: {} }; cfg.mcp_servers.push(s); }
      curServer = s; curEnvMode = false; continue;
    }
    if (/^\[.*\]$/.test(line)) { curServer = null; curEnvMode = false; continue; }

    const kv = line.match(/^([A-Za-z0-9_\-]+)\s*=\s*(.+)$/);
    if (!kv) continue;
    const key = kv[1];
    const val = parseTomlValue(kv[2].trim());
    if (curServer && curEnvMode) {
      curServer.env[key] = String(val);
    } else if (curServer) {
      if (key === "command") curServer.command = String(val);
      else if (key === "args") curServer.args = Array.isArray(val) ? val.map(String) : [];
      else if (key === "env") curServer.env = val && typeof val === "object" && !Array.isArray(val)
        ? Object.fromEntries(Object.entries(val).map(([k, v]) => [k, String(v)])) : {};
    } else {
      if (key === "web_search") cfg.web_search = String(val);
      else if (key === "model") cfg.model = String(val);
      else if (key === "sandbox") cfg.sandbox = String(val);
    }
  }
  return cfg;
}
function readConfig() {
  let text = "";
  try { text = fs.readFileSync(CONFIG_PATH, "utf-8"); } catch (_) { return defaultConfig(); }
  try { return parseConfigToml(text); } catch (_) { return defaultConfig(); }
}
/** 把不可信的入参规整成干净的 config 对象。 */
function normalizeConfig(input) {
  input = input || {};
  const cfg = {};
  cfg.web_search = ["live", "cached", "disabled"].includes(input.web_search) ? input.web_search : "live";
  cfg.model = typeof input.model === "string" ? input.model.trim() : "";
  cfg.sandbox = typeof input.sandbox === "string" && input.sandbox.trim() ? input.sandbox.trim() : "read-only";
  const list = Array.isArray(input.mcp_servers) ? input.mcp_servers : [];
  cfg.mcp_servers = list
    .map((s) => {
      s = s || {};
      const name = String(s.name || "").trim().replace(/[^A-Za-z0-9_\-]/g, "_");
      const command = typeof s.command === "string" ? s.command : "";
      const args = Array.isArray(s.args) ? s.args.map(String) : [];
      const env = s.env && typeof s.env === "object" && !Array.isArray(s.env)
        ? Object.fromEntries(Object.entries(s.env).map(([k, v]) => [k, String(v)])) : {};
      return { name, command, args, env };
    })
    .filter((s) => s.name);
  return cfg;
}
function generateConfigToml(cfg) {
  const L = [];
  L.push("# 路来智能 · 企业 AI 诊断智能体 —— Codex 运行配置");
  L.push("# 本文件由「Codex 控制台」配置页（codex-console.html）读写，也可手动编辑。");
  L.push("");
  L.push("# 联网检索模式：live=实时联网 / cached=仅缓存 / disabled=关闭联网");
  L.push("web_search = " + tomlString(cfg.web_search || "live"));
  L.push("");
  L.push("# 使用的模型（留空表示用 codex 默认模型），例如 model = \"gpt-5-codex\"");
  L.push("model = " + tomlString(cfg.model || ""));
  L.push("");
  L.push("# 沙箱模式：read-only（推荐）/ workspace-write / danger-full-access");
  L.push("sandbox = " + tomlString(cfg.sandbox || "read-only"));
  for (const s of cfg.mcp_servers || []) {
    if (!s || !s.name) continue;
    L.push("");
    L.push("[mcp_servers." + s.name + "]");
    if (s.command) L.push("command = " + tomlString(s.command));
    if (Array.isArray(s.args) && s.args.length) {
      L.push("args = [" + s.args.map(tomlString).join(", ") + "]");
    }
    if (s.env && Object.keys(s.env).length) {
      const pairs = Object.entries(s.env).map(([k, v]) => k + " = " + tomlString(v));
      L.push("env = { " + pairs.join(", ") + " }");
    }
  }
  return L.join("\n") + "\n";
}
function writeConfig(input) {
  const cfg = normalizeConfig(input);
  try { fs.mkdirSync(CODEX_DIR, { recursive: true }); } catch (_) {}
  fs.writeFileSync(CONFIG_PATH, generateConfigToml(cfg), "utf-8");
  return cfg;
}

// ===========================================================================
// API 路由
// ===========================================================================
async function handleApi(req, res, parsed) {
  const method = req.method;
  const parts = (parsed.pathname || "").split("/").filter(Boolean).map((p) => {
    try { return decodeURIComponent(p); } catch (_) { return p; }
  }); // 例如 ["api","diagnose","123","events"]

  // ---- /api/health ----
  if (parts[1] === "health" && method === "GET") {
    const probe = await probeCodex();
    const cfg = readConfig();
    return sendJson(res, 200, {
      ok: true,
      codex: { available: probe.available, version: probe.version, authMode: apiKey() ? "apikey" : "none" },
      web_search: cfg.web_search || "live",
      model: cfg.model || null,
    });
  }

  // ---- /api/diagnose ... ----
  if (parts[1] === "diagnose") {
    // POST /api/diagnose
    if (parts.length === 2 && method === "POST") {
      let body;
      try { body = await readJsonBody(req); } catch (_) { return sendJson(res, 400, { error: "请求体不是合法 JSON" }); }
      const form = body && body.form;
      if (!form || typeof form !== "object" || Array.isArray(form)) {
        return sendJson(res, 400, { error: "缺少 form 对象" });
      }
      const id = genTaskId();
      const task = createTask(id, form);
      tasks.set(id, task);
      sendJson(res, 200, { taskId: id });
      runCodex(task); // 异步启动，不阻塞响应
      return;
    }
    const id = safeId(parts[2]);
    if (!id) return sendJson(res, 404, { error: "任务不存在" });

    // GET /api/diagnose/:id/events （SSE）
    if (parts[3] === "events" && method === "GET") {
      const task = tasks.get(id);
      if (!task) {
        // 任务不在内存（可能服务重启）：尝试用落盘结果直接补一份 result+done
        const finalPath = path.join(RUNS_DIR, id, "final.json");
        let text = null;
        try { text = fs.readFileSync(finalPath, "utf-8"); } catch (_) {}
        const result = text ? tryParseResultText(text) : null;
        if (result) {
          res.writeHead(200, { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-cache", "Connection": "keep-alive" });
          res.write("event: result\ndata: " + JSON.stringify(result) + "\n\n");
          res.write("event: done\ndata: {}\n\n");
          return res.end();
        }
        return sendJson(res, 404, { error: "任务不存在或已过期" });
      }
      return subscribeSse(task, req, res);
    }

    // POST /api/diagnose/:id/cancel
    if (parts[3] === "cancel" && method === "POST") {
      const task = tasks.get(id);
      if (!task) return sendJson(res, 404, { error: "任务不存在" });
      task.canceled = true;
      if (task.timer) clearTimeout(task.timer);
      killChild(task);
      if (!task.finished) {
        emit(task, "error", { code: "CANCELED", message: "诊断已被取消", hint: "" });
      }
      return sendJson(res, 200, { ok: true });
    }

    // GET /api/diagnose/:id/result
    if (parts[3] === "result" && method === "GET") {
      const task = tasks.get(id);
      if (task && task.result) return sendJson(res, 200, task.result);
      const finalPath = path.join(RUNS_DIR, id, "final.json");
      let text = null;
      try { text = fs.readFileSync(finalPath, "utf-8"); } catch (_) {}
      if (!text) return sendJson(res, 404, { error: "暂无结果" });
      const result = tryParseResultText(text);
      if (!result) return sendJson(res, 404, { error: "结果尚未生成或解析失败" });
      return sendJson(res, 200, result);
    }

    return sendJson(res, 404, { error: "未知的 diagnose 子路由" });
  }

  // ---- /api/skills ... ----
  if (parts[1] === "skills") {
    if (parts.length === 2 && method === "GET") {
      return sendJson(res, 200, listSkills());
    }
    if (parts.length === 2 && method === "POST") {
      let body;
      try { body = await readJsonBody(req); } catch (_) { return sendJson(res, 400, { error: "请求体不是合法 JSON" }); }
      const r = writeSkill(body && body.name, body && body.description, body && body.body);
      if (!r.ok) return sendJson(res, r.code || 400, { error: r.error });
      return sendJson(res, 200, { ok: true, name: r.name, description: r.description, body: r.body });
    }
    if (parts.length === 3 && method === "DELETE") {
      const r = deleteSkill(parts[2]);
      if (!r.ok) return sendJson(res, r.code || 400, { error: r.error });
      return sendJson(res, 200, { ok: true });
    }
    return sendJson(res, 405, { error: "方法不允许" });
  }

  // ---- /api/config ----
  if (parts[1] === "config") {
    if (method === "GET") return sendJson(res, 200, readConfig());
    if (method === "PUT") {
      let body;
      try { body = await readJsonBody(req); } catch (_) { return sendJson(res, 400, { error: "请求体不是合法 JSON" }); }
      try {
        const cfg = writeConfig(body);
        return sendJson(res, 200, cfg);
      } catch (e) {
        return sendJson(res, 500, { error: "写入 config 失败：" + e.message });
      }
    }
    return sendJson(res, 405, { error: "方法不允许" });
  }

  return sendJson(res, 404, { error: "未知的 API 路由" });
}

// ===========================================================================
// HTTP 服务器
// ===========================================================================
const server = http.createServer((req, res) => {
  // 用 WHATWG URL 解析（规避 url.parse 的弃用告警）；只取 pathname，业务参数走路径段。
  let pathname;
  try { pathname = new URL(req.url, "http://" + HOST).pathname || "/"; }
  catch (_) { return sendText(res, 400, "Bad Request"); }

  if (req.method === "OPTIONS") { res.writeHead(204); return res.end(); }

  if (pathname.startsWith("/api/")) {
    Promise.resolve(handleApi(req, res, { pathname })).catch((err) => {
      try { sendJson(res, 500, { error: String((err && err.message) || err) }); } catch (_) {}
    });
    return;
  }
  serveStatic(req, res, pathname);
});

// 兜底：单个请求里的异常不应拖垮整个进程
process.on("uncaughtException", (err) => { try { console.error("[uncaughtException]", err && err.message); } catch (_) {} });
process.on("unhandledRejection", (err) => { try { console.error("[unhandledRejection]", err && (err.message || err)); } catch (_) {} });

server.listen(PORT, HOST, () => {
  const key = apiKey();
  console.log("路来智能 · 企业 AI 诊断后端已启动");
  console.log("  地址      : http://" + HOST + ":" + PORT + "/");
  console.log("  codex bin : " + CODEX_BIN + (IS_WIN ? "（Windows: shell 模式）" : ""));
  console.log("  鉴权      : " + (key ? "apikey（已注入子进程）" : "none（未检测到 CODEX_API_KEY/OPENAI_API_KEY）"));
  console.log("  运行目录  : " + RUNS_DIR);
});
