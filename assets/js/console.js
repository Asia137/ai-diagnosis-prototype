/*
 * Codex 控制台交互脚本（零依赖、原生 JS、相对路径 fetch）
 * 对接后端契约（全部前缀 /api，前后端同源）：
 *   GET    /api/health           -> { ok, codex:{available,version,authMode}, web_search, model }
 *   GET    /api/skills           -> [{ name, description, body }]
 *   POST   /api/skills           {name,description,body} -> 写 .codex/skills/<name>/SKILL.md
 *   DELETE /api/skills/:name     -> 删除该 skill 目录
 *   GET    /api/config           -> { web_search, model, sandbox, mcp_servers:[{name,command,args,env}] }
 *   PUT    /api/config           同上结构 -> 写 .codex/config.toml
 *
 * 设计原则：任一接口异常都给出友好提示，不抛白屏；所有用户输入渲染前做 HTML 转义。
 */
(function () {
  "use strict";

  /* ============ 通用工具 ============ */

  // 简写 DOM 选择器
  function $(sel, root) { return (root || document).querySelector(sel); }
  function $all(sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); }

  // HTML 转义，防止用户输入破坏页面结构
  function esc(v) {
    return String(v == null ? "" : v)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  // 截断长文本用于预览
  function truncate(s, n) {
    s = String(s == null ? "" : s);
    return s.length > n ? s.slice(0, n) + " …" : s;
  }

  // 轻量 Toast 提示
  var toastWrap = $("#toastWrap");
  function toast(msg, type) {
    var el = document.createElement("div");
    el.className = "toast" + (type ? " " + type : "");
    el.innerHTML = '<span class="toast-dot"></span><span></span>';
    el.lastChild.textContent = msg;
    toastWrap.appendChild(el);
    setTimeout(function () {
      el.style.transition = "opacity .3s, transform .3s";
      el.style.opacity = "0";
      el.style.transform = "translateY(8px)";
      setTimeout(function () { if (el.parentNode) el.parentNode.removeChild(el); }, 320);
    }, type === "err" ? 4200 : 2600);
  }

  // 统一的 fetch JSON 封装：自动处理非 2xx 与 JSON 解析失败
  function api(method, url, body) {
    var opts = { method: method, headers: {} };
    if (body !== undefined) {
      opts.headers["Content-Type"] = "application/json";
      opts.body = JSON.stringify(body);
    }
    return fetch(url, opts).then(function (res) {
      var ct = res.headers.get("content-type") || "";
      var parse = ct.indexOf("application/json") >= 0
        ? res.json().catch(function () { return null; })
        : res.text().catch(function () { return ""; });
      return parse.then(function (data) {
        if (!res.ok) {
          var msg = (data && data.message) || (typeof data === "string" && data) || ("HTTP " + res.status);
          var err = new Error(msg);
          err.status = res.status;
          err.data = data;
          throw err;
        }
        return data;
      });
    });
  }

  /* ============ 一、连通性状态（GET /api/health） ============ */

  var healthBar = $("#healthBar");

  function chip(dotClass, label, value) {
    return '<span class="health-chip"><span class="dot ' + dotClass + '"></span>' +
      esc(label) + (value != null ? ' <b>' + esc(value) + '</b>' : '') + '</span>';
  }

  function loadHealth() {
    healthBar.innerHTML = '<span class="loading">正在检测后端与 Codex 连通性…</span>';
    api("GET", "/api/health").then(function (h) {
      h = h || {};
      var codex = h.codex || {};
      var available = !!codex.available;
      var auth = codex.authMode === "apikey";
      var html = "";

      // 后端连通（能拿到响应即视为后端在线）
      html += chip("on", "后端服务", "已连接");
      // codex 是否可用
      html += chip(available ? "on" : "off", "Codex CLI", available ? "可用" : "未检测到");
      // 版本
      html += chip(available ? "on" : "off", "版本", codex.version || "未知");
      // 认证模式
      html += chip(auth ? "on" : "warn", "认证", auth ? "API Key 已配置" : "未配置密钥");
      // 当前联网模式
      html += chip(
        h.web_search === "disabled" ? "warn" : "on",
        "联网模式",
        webSearchLabel(h.web_search)
      );
      // 当前模型
      html += chip("on", "模型", h.model || "codex 默认");

      html += '<span class="health-spacer"></span>';
      html += '<button class="ghost-btn" id="btnReloadHealth" type="button">' +
        '<svg class="ic" viewBox="0 0 24 24"><path d="M21 12a9 9 0 1 1-3-6.7"/><path d="M21 4v5h-5"/></svg>重新检测</button>';

      healthBar.innerHTML = html;
      $("#btnReloadHealth").addEventListener("click", loadHealth);

      if (!available) {
        toast("未检测到 Codex CLI，请先安装并在 .env 配置 CODEX_API_KEY", "err");
      }
    }).catch(function (e) {
      healthBar.innerHTML =
        chip("off", "后端服务", "未连接") +
        '<span class="health-chip">请先启动本机后端：<b>node server.js</b></span>' +
        '<span class="health-spacer"></span>' +
        '<button class="ghost-btn" id="btnReloadHealth" type="button">重新检测</button>';
      $("#btnReloadHealth").addEventListener("click", loadHealth);
      toast("无法连接后端：" + e.message, "err");
    });
  }

  function webSearchLabel(v) {
    if (v === "live") return "实时联网";
    if (v === "cached") return "缓存优先";
    if (v === "disabled") return "已关闭";
    return v || "未知";
  }

  /* ============ 二、Skills 管理 ============ */

  var skillList = $("#skillList");
  var skillsCache = []; // 最近一次拉取的 skills

  function loadSkills() {
    skillList.innerHTML = '<div class="loading">加载中…</div>';
    api("GET", "/api/skills").then(function (list) {
      skillsCache = Array.isArray(list) ? list : [];
      renderSkills();
    }).catch(function (e) {
      skillsCache = [];
      skillList.innerHTML = '<div class="empty">读取 Skills 失败：' + esc(e.message) +
        '<br/>请确认后端已启动且 <code>.codex/skills/</code> 可访问。</div>';
    });
  }

  function renderSkills() {
    if (!skillsCache.length) {
      skillList.innerHTML = '<div class="empty">还没有任何 Skill。点击右上角「新增 Skill」创建第一个技能，' +
        '通过 description 告诉 Codex 何时自动启用它。</div>';
      return;
    }
    skillList.innerHTML = skillsCache.map(function (s, i) {
      var name = s.name || "(未命名)";
      var desc = s.description || "（无描述）";
      var body = s.body || "";
      return '' +
        '<div class="skill-item" data-i="' + i + '">' +
          '<div>' +
            '<h3>' + esc(name) + '<span class="skill-tag">SKILL.md</span></h3>' +
            '<p>' + esc(desc) + '</p>' +
            (body.trim()
              ? '<pre class="skill-body-preview">' + esc(truncate(body, 480)) + '</pre>'
              : '<p class="hint">（正文为空）</p>') +
          '</div>' +
          '<div class="skill-actions">' +
            '<button class="btn secondary small" data-act="edit" data-i="' + i + '" type="button">编辑</button>' +
            '<button class="btn danger small" data-act="del" data-i="' + i + '" type="button">删除</button>' +
          '</div>' +
        '</div>';
    }).join("");

    // 绑定每行的编辑/删除
    $all('[data-act]', skillList).forEach(function (btn) {
      btn.addEventListener("click", function () {
        var i = +btn.getAttribute("data-i");
        var s = skillsCache[i];
        if (!s) return;
        if (btn.getAttribute("data-act") === "edit") openSkillModal(s);
        else deleteSkill(s);
      });
    });
  }

  function deleteSkill(s) {
    if (!window.confirm('确认删除 Skill「' + (s.name || "") + '」？\n该操作会删除 .codex/skills/' + (s.name || "") + ' 目录，不可恢复。')) {
      return;
    }
    api("DELETE", "/api/skills/" + encodeURIComponent(s.name)).then(function () {
      toast("已删除 Skill：" + s.name, "ok");
      loadSkills();
    }).catch(function (e) {
      toast("删除失败：" + e.message, "err");
    });
  }

  /* ---- Skill 模态框 ---- */
  var modal = $("#skillModal");
  var elName = $("#skillName");
  var elDesc = $("#skillDesc");
  var elBody = $("#skillBody");
  var elTitle = $("#skillModalTitle");
  var elNameHint = $("#skillNameHint");
  var editingName = null; // 非 null 表示编辑模式（锁定 name）

  function openSkillModal(skill) {
    if (skill) {
      editingName = skill.name;
      elTitle.textContent = "编辑 Skill：" + skill.name;
      elName.value = skill.name || "";
      elName.setAttribute("readonly", "readonly");
      elNameHint.innerHTML = '编辑模式下名称不可修改（对应目录 <code>.codex/skills/' + esc(skill.name) + '/</code>）。';
      elDesc.value = skill.description || "";
      elBody.value = skill.body || "";
    } else {
      editingName = null;
      elTitle.textContent = "新增 Skill";
      elName.value = "";
      elName.removeAttribute("readonly");
      elNameHint.innerHTML = '将写入 <code>.codex/skills/&lt;name&gt;/SKILL.md</code>。建议用英文/数字/连字符。';
      elDesc.value = "";
      elBody.value = "";
    }
    modal.hidden = false;
    setTimeout(function () { (editingName ? elDesc : elName).focus(); }, 30);
  }

  function closeSkillModal() { modal.hidden = true; }

  function saveSkill() {
    var name = elName.value.trim();
    var description = elDesc.value.trim();
    var body = elBody.value;

    if (!editingName && !name) { toast("请填写 Skill 名称 name", "err"); elName.focus(); return; }
    if (!editingName && !/^[A-Za-z0-9_-]+$/.test(name)) {
      toast("名称只能包含字母、数字、下划线、连字符", "err"); elName.focus(); return;
    }
    if (!description) { toast("请填写 description（决定何时自动触发）", "err"); elDesc.focus(); return; }

    var payload = { name: editingName || name, description: description, body: body };
    var saveBtn = $("#skillSave");
    saveBtn.disabled = true;
    saveBtn.textContent = "保存中…";
    api("POST", "/api/skills", payload).then(function () {
      toast(editingName ? ("已更新 Skill：" + payload.name) : ("已创建 Skill：" + payload.name), "ok");
      closeSkillModal();
      loadSkills();
    }).catch(function (e) {
      toast("保存失败：" + e.message, "err");
    }).then(function () {
      saveBtn.disabled = false;
      saveBtn.textContent = "保存 Skill";
    });
  }

  /* ============ 三、Tools / 运行配置 ============ */

  var mcpList = $("#mcpList");
  var mcpEmpty = $("#mcpEmpty");

  function loadConfig() {
    api("GET", "/api/config").then(function (cfg) {
      cfg = cfg || {};
      // web_search 单选回填（默认 live）
      var ws = cfg.web_search || "live";
      var radio = $('input[name="web_search"][value="' + ws + '"]');
      if (radio) radio.checked = true;
      else { var f = $('input[name="web_search"][value="live"]'); if (f) f.checked = true; }
      syncSegmented();

      // model / sandbox
      $("#cfgModel").value = cfg.model || "";
      $("#cfgSandbox").value = cfg.sandbox || "read-only";

      // MCP 列表
      mcpList.innerHTML = "";
      var servers = Array.isArray(cfg.mcp_servers) ? cfg.mcp_servers : [];
      servers.forEach(function (s) { addMcpRow(s); });
      refreshMcpEmpty();
    }).catch(function (e) {
      toast("读取配置失败：" + e.message, "err");
      // 失败时给一个安全默认，避免页面空白
      var f = $('input[name="web_search"][value="live"]'); if (f) f.checked = true;
      syncSegmented();
      $("#cfgSandbox").value = "read-only";
      refreshMcpEmpty();
    });
  }

  // web_search 分段按钮的选中态高亮
  function syncSegmented() {
    $all("#webSearchGroup .seg").forEach(function (seg) {
      var input = seg.querySelector("input");
      seg.classList.toggle("checked", input.checked);
    });
  }

  // 新增一行 MCP 服务（s 为已有数据时回填）
  function addMcpRow(s) {
    s = s || {};
    var argsText = Array.isArray(s.args) ? s.args.join("\n") : (s.args || "");
    var envText = envToText(s.env);
    var row = document.createElement("div");
    row.className = "mcp-row";
    row.innerHTML = '' +
      '<div class="row-head"><strong>[mcp_servers.&lt;name&gt;]</strong>' +
        '<button class="icon-btn" data-act="rm-mcp" type="button" title="删除该服务">×</button></div>' +
      '<div class="grid cols-2">' +
        '<div class="field"><label>名称 name</label>' +
          '<input type="text" class="mcp-name" placeholder="例如：filesystem" /></div>' +
        '<div class="field"><label>启动命令 command</label>' +
          '<input type="text" class="mcp-cmd" placeholder="例如：npx" /></div>' +
        '<div class="field full"><label>参数 args（每行一个）</label>' +
          '<textarea class="mcp-args" placeholder="-y&#10;@modelcontextprotocol/server-filesystem&#10;."></textarea></div>' +
        '<div class="field full"><label>环境变量 env（每行 KEY=VALUE）</label>' +
          '<textarea class="mcp-env" placeholder="API_KEY=xxxxx&#10;REGION=cn"></textarea></div>' +
      '</div>';
    mcpList.appendChild(row);
    row.querySelector(".mcp-name").value = s.name || "";
    row.querySelector(".mcp-cmd").value = s.command || "";
    row.querySelector(".mcp-args").value = argsText;
    row.querySelector(".mcp-env").value = envText;
    row.querySelector('[data-act="rm-mcp"]').addEventListener("click", function () {
      row.parentNode.removeChild(row);
      refreshMcpEmpty();
    });
    refreshMcpEmpty();
  }

  function refreshMcpEmpty() {
    mcpEmpty.hidden = mcpList.children.length > 0;
  }

  // env 对象 -> "KEY=VALUE" 多行文本
  function envToText(env) {
    if (!env || typeof env !== "object") return "";
    return Object.keys(env).map(function (k) { return k + "=" + env[k]; }).join("\n");
  }

  // "KEY=VALUE" 多行文本 -> env 对象
  function textToEnv(text) {
    var env = {};
    String(text || "").split(/\r?\n/).forEach(function (line) {
      line = line.trim();
      if (!line) return;
      var idx = line.indexOf("=");
      if (idx <= 0) return; // 跳过无效行
      var k = line.slice(0, idx).trim();
      var v = line.slice(idx + 1).trim();
      if (k) env[k] = v;
    });
    return env;
  }

  // 收集表单 -> 组装 config 对象 -> PUT
  function saveConfig() {
    var wsEl = $('input[name="web_search"]:checked');
    var cfg = {
      web_search: wsEl ? wsEl.value : "live",
      model: $("#cfgModel").value.trim(),
      sandbox: $("#cfgSandbox").value,
      mcp_servers: []
    };

    var ok = true;
    $all(".mcp-row", mcpList).forEach(function (row) {
      var name = row.querySelector(".mcp-name").value.trim();
      var command = row.querySelector(".mcp-cmd").value.trim();
      var args = row.querySelector(".mcp-args").value.split(/\r?\n/)
        .map(function (x) { return x.trim(); }).filter(Boolean);
      var env = textToEnv(row.querySelector(".mcp-env").value);
      if (!name && !command && !args.length && !Object.keys(env).length) return; // 整行空白跳过
      if (!name || !command) {
        ok = false;
        toast("每个 MCP 服务都需要填写 name 和 command", "err");
        return;
      }
      cfg.mcp_servers.push({ name: name, command: command, args: args, env: env });
    });
    if (!ok) return;

    var btn = $("#btnSaveConfig");
    btn.disabled = true;
    var old = btn.innerHTML;
    btn.textContent = "保存中…";
    api("PUT", "/api/config", cfg).then(function () {
      toast("配置已生效，将对下次诊断生效", "ok");
      // 同步刷新顶部联网/模型状态
      loadHealth();
    }).catch(function (e) {
      toast("保存配置失败：" + e.message, "err");
    }).then(function () {
      btn.disabled = false;
      btn.innerHTML = old;
    });
  }

  /* ============ 事件绑定 ============ */

  function bindEvents() {
    // Skills
    $("#btnAddSkill").addEventListener("click", function () { openSkillModal(null); });
    $("#btnReloadSkills").addEventListener("click", loadSkills);

    // Skill 模态框
    $("#skillModalClose").addEventListener("click", closeSkillModal);
    $("#skillCancel").addEventListener("click", closeSkillModal);
    $("#skillSave").addEventListener("click", saveSkill);
    modal.addEventListener("click", function (e) { if (e.target === modal) closeSkillModal(); });
    document.addEventListener("keydown", function (e) {
      if (e.key === "Escape" && !modal.hidden) closeSkillModal();
    });

    // 配置：web_search 分段高亮
    $("#webSearchGroup").addEventListener("change", syncSegmented);

    // MCP 增删 + 保存
    $("#btnAddMcp").addEventListener("click", function () { addMcpRow(); });
    $("#btnSaveConfig").addEventListener("click", saveConfig);
    $("#btnReloadConfig").addEventListener("click", loadConfig);
  }

  /* ============ 启动 ============ */
  function init() {
    bindEvents();
    loadHealth();
    loadSkills();
    loadConfig();
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();
