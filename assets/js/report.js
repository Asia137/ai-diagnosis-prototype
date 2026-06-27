/*
 * report.js —— 诊断报告页渲染（路来智能·企业AI诊断智能体）
 * 职责：读取诊断结果 JSON，严格按契约 §7 渲染映射注入到 diagnosis-report.html 各区块。
 * 原则：原生 JS、零外部依赖；任何字段缺失都优雅降级、不报错。
 * 数据来源优先级：sessionStorage["diagnosisResult"] > URL ?taskId= 调 /api/diagnose/:id/result。
 */
(function () {
  "use strict";

  /* ============ 通用小工具 ============ */

  // 取元素
  function byId(id) { return document.getElementById(id); }

  // HTML 转义，防止注入并保证文本安全渲染
  function esc(s) {
    return String(s == null ? "" : s)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  // 创建元素
  function el(tag, cls, html) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (html != null) n.innerHTML = html;
    return n;
  }

  // 判断值是否“有内容”
  function has(v) {
    if (v == null) return false;
    if (typeof v === "string") return v.trim() !== "";
    if (Array.isArray(v)) return v.length > 0;
    return true;
  }

  // 给指定 id 的节点写纯文本；空值时写占位符（默认 —）
  function fillText(id, val, placeholder) {
    var node = byId(id);
    if (!node) return;
    node.textContent = has(val) ? String(val) : (placeholder != null ? placeholder : "—");
  }

  // level → 九维总览卡 pill（class + 文案）
  function levelInfo(level) {
    if (level === "good") return { cls: "pill good", label: "较好" };
    if (level === "warn") return { cls: "pill warn", label: "待提升" };
    return { cls: "pill", label: "一般" };
  }

  // 评分格式化（保留原值，去掉多余）
  function fmtScore(n) {
    if (typeof n === "number" && isFinite(n)) {
      // 保留最多 1 位小数但不强制补零
      return String(Math.round(n * 10) / 10);
    }
    if (has(n)) return String(n);
    return "—";
  }

  // 数值夹取到 [0,1]
  function clamp01(v) {
    var p = (typeof v === "number" && isFinite(v)) ? v : 0.5;
    if (p < 0) p = 0;
    if (p > 1) p = 1;
    return p;
  }

  /* ============ 内置极简 markdown 渲染（仅 #/##/###、- 列表、**粗体**、段落换行）============ */

  function inlineMd(s) {
    // 先整体转义，再把 **粗体** 还原为 <strong>
    return esc(s).replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
  }

  function renderMarkdown(md) {
    if (!has(md)) return '<p class="md-empty">（暂无 AI 顾问解读内容）</p>';
    var lines = String(md).replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n");
    var html = "";
    var listOpen = false;
    var para = [];

    function flushPara() {
      if (para.length) { html += "<p>" + para.join("<br>") + "</p>"; para = []; }
    }
    function closeList() {
      if (listOpen) { html += "</ul>"; listOpen = false; }
    }

    for (var i = 0; i < lines.length; i++) {
      var line = lines[i].replace(/\s+$/, ""); // 去行尾空白
      var m;
      if (/^\s*$/.test(line)) { flushPara(); closeList(); continue; }
      if ((m = line.match(/^###\s+(.*)$/))) { flushPara(); closeList(); html += "<h3>" + inlineMd(m[1]) + "</h3>"; continue; }
      if ((m = line.match(/^##\s+(.*)$/)))  { flushPara(); closeList(); html += "<h2>" + inlineMd(m[1]) + "</h2>"; continue; }
      if ((m = line.match(/^#\s+(.*)$/)))   { flushPara(); closeList(); html += "<h1>" + inlineMd(m[1]) + "</h1>"; continue; }
      if ((m = line.match(/^\s*[-*]\s+(.*)$/))) {
        flushPara();
        if (!listOpen) { html += "<ul>"; listOpen = true; }
        html += "<li>" + inlineMd(m[1]) + "</li>";
        continue;
      }
      para.push(inlineMd(line.trim()));
    }
    flushPara();
    closeList();
    return html || '<p class="md-empty">（暂无 AI 顾问解读内容）</p>';
  }

  /* ============ 各区块渲染 ============ */

  // 安全执行单个渲染步骤，单点失败不影响整体
  function safe(fn) {
    try { fn(); } catch (e) { if (window.console) console.error("[report.js] 渲染异常：", e); }
  }

  // 1) meta → hero 区
  function renderMeta(meta) {
    meta = meta || {};
    fillText("metaCompany", meta.enterprise_name ? "企业名称：" + meta.enterprise_name : "企业名称：—", "企业名称：—");
    fillText("metaIndustry", meta.industry ? "行业：" + meta.industry : "行业：—", "行业：—");
    fillText("metaScale", meta.scale ? "规模：" + meta.scale : "规模：—", "规模：—");
    fillText("metaLocation", meta.location ? "所在地：" + meta.location : "所在地：—", "所在地：—");
    fillText("metaTime", meta.generated_at ? "生成时间：" + meta.generated_at : "生成时间：—", "生成时间：—");
    // 顺手刷新页面标题
    if (has(meta.enterprise_name)) {
      document.title = meta.enterprise_name + " · 企业AI诊断报告 - 路来智能";
    }
  }

  // 2) overview → 核心结论
  function renderOverview(ov) {
    ov = ov || {};
    fillText("ovStage", ov.readiness_stage);
    // 就绪度阶段的副说明无独立字段，留空收起
    var stageReason = byId("ovStageReason");
    if (stageReason) stageReason.textContent = "";
    fillText("ovScore", has(ov.overall_score) ? ov.overall_score + "/100" : "");
    fillText("ovScoreReason", ov.score_reason, "");
    fillText("ovEntry", ov.entry_strategy);
    fillText("ovPoc", ov.poc_suggestion);
    var concl = byId("ovConclusion");
    if (concl) concl.textContent = "一句话结论：" + (has(ov.one_line_conclusion) ? ov.one_line_conclusion : "—");
  }

  // 3a) dimensions → 九维总览卡
  function renderDimGrid(dims) {
    var grid = byId("dimGrid");
    if (!grid) return;
    grid.innerHTML = "";
    if (!Array.isArray(dims) || !dims.length) {
      grid.appendChild(el("div", "dim-card", '<p>暂无维度数据。</p>'));
      return;
    }
    dims.forEach(function (d) {
      d = d || {};
      var info = levelInfo(d.level);
      var w = Math.max(0, Math.min(100, (Number(d.score_10) || 0) * 10));
      var card = el("div", "dim-card",
        '<div class="dim-top"><h3>' + esc(d.name || "—") + '</h3>' +
        '<span class="score">' + fmtScore(d.score_10) + '/10</span></div>' +
        '<span class="' + info.cls + '">' + info.label + '</span>' +
        '<p>' + esc(d.summary || "") + '</p>' +
        '<div class="bar"><span style="width:' + w + '%"></span></div>'
      );
      grid.appendChild(card);
    });
  }

  // 3b) dimensions → #d1..#d9 详情
  function renderDimDetails(dims) {
    var cards = document.querySelectorAll(".analysis-card");
    if (!cards.length) return;
    dims = Array.isArray(dims) ? dims : [];

    for (var i = 0; i < cards.length; i++) {
      var card = cards[i];
      var d = dims[i] || null;
      var nameEl = card.querySelector("[data-dim-name]");
      var pillEl = card.querySelector("[data-dim-pill]");
      var body = card.querySelector("[data-dim-body]");

      if (!d) {
        // 没有对应数据：标题保留原维度名，pill 与 body 占位
        if (pillEl) { pillEl.className = "pill"; pillEl.textContent = "—"; }
        if (body) { body.className = "quad"; body.innerHTML = '<div class="mini"><p>暂无该维度数据。</p></div>'; }
        continue;
      }

      if (nameEl && has(d.name)) nameEl.textContent = d.name;
      if (pillEl) {
        var info = levelInfo(d.level);
        pillEl.className = info.cls;
        pillEl.textContent = fmtScore(d.score_10) + "/10";
      }
      if (body) renderDimBody(body, d);
    }
  }

  // 单个维度详情主体：有 table 渲染表格，否则渲染四宫格 mini
  function renderDimBody(body, d) {
    var t = d.table;
    if (t && (has(t.columns) || has(t.rows))) {
      body.className = "section-body";
      body.innerHTML = buildTable(t);
      return;
    }

    body.className = "quad";
    var html = "";
    // 诊断结论（无 conclusion 时回退用 summary）
    var conclusion = has(d.conclusion) ? d.conclusion : d.summary;
    if (has(conclusion)) {
      html += '<div class="mini"><h4>诊断结论</h4><p>' + esc(conclusion) + '</p></div>';
    }
    // 关键发现（数组 → 列表）
    if (has(d.key_findings)) {
      var lis = d.key_findings.map(function (x) { return '<li>' + esc(x) + '</li>'; }).join("");
      html += '<div class="mini"><h4>关键发现</h4><ul>' + lis + '</ul></div>';
    }
    // AI 机会
    if (has(d.ai_opportunity)) {
      html += '<div class="mini"><h4>AI机会</h4><p>' + esc(d.ai_opportunity) + '</p></div>';
    }
    // 改进建议
    if (has(d.improvement)) {
      html += '<div class="mini"><h4>改进建议</h4><p>' + esc(d.improvement) + '</p></div>';
    }
    if (!html) html = '<div class="mini"><p>暂无更细化的维度分析。</p></div>';
    body.innerHTML = html;
  }

  // 构建表格 HTML（columns → th，rows → td）
  function buildTable(t) {
    var cols = Array.isArray(t.columns) ? t.columns : [];
    var rows = Array.isArray(t.rows) ? t.rows : [];
    var html = '<table class="table">';
    if (cols.length) {
      html += "<tr>";
      cols.forEach(function (c) { html += "<th>" + esc(c) + "</th>"; });
      html += "</tr>";
    }
    rows.forEach(function (r) {
      var cells = Array.isArray(r) ? r : [r];
      html += "<tr>";
      cells.forEach(function (c) { html += "<td>" + esc(c) + "</td>"; });
      html += "</tr>";
    });
    html += "</table>";
    return html;
  }

  // 4) opportunities → Top 机会点
  function renderOpportunities(list) {
    var grid = byId("oppGrid");
    if (!grid) return;
    grid.innerHTML = "";
    if (!Array.isArray(list) || !list.length) {
      grid.appendChild(el("div", "opportunity", '<div><p>暂无机会点数据。</p></div>'));
      return;
    }
    list.forEach(function (o) {
      o = o || {};
      var priority = has(o.priority) ? o.priority : "—";
      var pCls = /第一|最高|高优|首选|P0|^1[^0-9]?/.test(String(priority)) ? "pill good" : "pill";
      var row = el("div", "opportunity",
        '<div><h3>' + esc(o.name || "—") + '</h3><p>' + esc(o.desc || "") + '</p></div>' +
        '<div><div class="cell-label">业务环节</div><div class="cell-value">' + esc(has(o.business_area) ? o.business_area : "—") + '</div></div>' +
        '<div><div class="cell-label">关联维度</div><div class="cell-value">' + esc(has(o.related_dimensions) ? o.related_dimensions : "—") + '</div></div>' +
        '<div><div class="cell-label">价值/难度</div><div class="cell-value">' + esc(has(o.value_difficulty) ? o.value_difficulty : "—") + '</div></div>' +
        '<div><div class="cell-label">优先级</div><span class="' + pCls + '">' + esc(priority) + '</span></div>'
      );
      grid.appendChild(row);
    });
  }

  // 5) matrix → 价值/可行性散点
  function renderMatrix(list) {
    var box = byId("matrixBox");
    if (!box) return;
    // 仅清理散点，保留象限与坐标轴
    var old = box.querySelectorAll(".point");
    for (var k = 0; k < old.length; k++) old[k].parentNode.removeChild(old[k]);

    if (!Array.isArray(list) || !list.length) return;

    // 配色循环（与原型一致的多色观感）
    var palette = [
      "linear-gradient(135deg, var(--blue), var(--violet))",
      "var(--blue)",
      "var(--amber)",
      "var(--cyan)",
      "#7b86aa"
    ];

    list.forEach(function (p, i) {
      p = p || {};
      var v = clamp01(p.value);          // 横轴 业务价值 0-1
      var f = clamp01(p.feasibility);    // 纵轴 实施可行性 0-1
      // 防溢出：把 0-1 映射到 8%~92% 安全区，并用 transform 居中
      var left = (8 + v * 84);
      var bottom = (8 + f * 84);
      var pt = el("div", "point", esc(p.name || "—"));
      pt.style.left = left + "%";
      pt.style.bottom = bottom + "%";
      pt.style.top = "auto";
      pt.style.right = "auto";
      pt.style.transform = "translate(-50%, 50%)";
      pt.style.background = palette[i % palette.length];
      box.appendChild(pt);
    });
  }

  // 6) poc → 第一阶段 POC
  function renderPoc(poc) {
    poc = poc || {};
    var rec = byId("pocRecommended");
    if (rec) rec.textContent = "建议优先验证：" + (has(poc.recommended) ? poc.recommended : "—");
    fillText("pocGoal", poc.goal);
    var cl = byId("pocChecklist");
    if (cl) {
      cl.innerHTML = "";
      var items = Array.isArray(poc.checklist) ? poc.checklist : [];
      if (!items.length) {
        cl.appendChild(el("div", "check", "暂无 POC 清单项。"));
      } else {
        items.forEach(function (c) { cl.appendChild(el("div", "check", esc(c))); });
      }
    }
  }

  // 7) 列表（风险 / 访谈问题）通用渲染
  function renderList(id, arr, emptyText) {
    var ul = byId(id);
    if (!ul) return;
    ul.innerHTML = "";
    if (!Array.isArray(arr) || !arr.length) {
      ul.appendChild(el("li", null, esc(emptyText || "暂无内容。")));
      return;
    }
    arr.forEach(function (x) { ul.appendChild(el("li", null, esc(x))); });
  }

  // 8) consultant_narrative_md → AI 顾问深度解读
  function renderNarrative(md) {
    var node = byId("narrativeBody");
    if (!node) return;
    node.innerHTML = renderMarkdown(md);
  }

  // 主渲染入口
  function renderAll(data) {
    data = data || {};
    safe(function () { renderMeta(data.meta); });
    safe(function () { renderOverview(data.overview); });
    safe(function () { renderDimGrid(data.dimensions); });
    safe(function () { renderDimDetails(data.dimensions); });
    safe(function () { renderOpportunities(data.opportunities); });
    safe(function () { renderMatrix(data.matrix); });
    safe(function () { renderPoc(data.poc); });
    safe(function () { renderList("riskList", data.risks, "暂无风险提示。"); });
    safe(function () { renderList("interviewList", data.interview_questions, "暂无访谈问题。"); });
    safe(function () { renderNarrative(data.consultant_narrative_md); });
  }

  /* ============ 顶部 / 底部操作按钮 ============ */

  // 复制报告：抓取页面可见文本（hero + 正文）为纯文本
  function buildPlainText() {
    var parts = [];
    var h1 = document.querySelector(".hero h1");
    if (h1) parts.push(h1.innerText.trim());
    var metas = document.querySelectorAll(".hero .meta span");
    for (var i = 0; i < metas.length; i++) parts.push(metas[i].innerText.trim());
    parts.push("");
    var content = document.querySelector(".content");
    if (content) parts.push(content.innerText);
    return parts.join("\n");
  }

  // 复制到剪贴板（优先 Clipboard API，失败回退 execCommand）
  function copyText(text, btn) {
    function feedback(ok) {
      if (!btn) return;
      var old = btn.textContent;
      btn.textContent = ok ? "已复制" : "复制失败";
      setTimeout(function () { btn.textContent = old; }, 1500);
    }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(function () { feedback(true); }, function () { fallbackCopy(text, feedback); });
    } else {
      fallbackCopy(text, feedback);
    }
  }

  function fallbackCopy(text, feedback) {
    try {
      var ta = document.createElement("textarea");
      ta.value = text;
      ta.style.position = "fixed";
      ta.style.left = "-9999px";
      document.body.appendChild(ta);
      ta.select();
      var ok = document.execCommand("copy");
      document.body.removeChild(ta);
      feedback(ok);
    } catch (e) {
      feedback(false);
    }
  }

  function wireButtons() {
    var copyBtns = [byId("btnCopy"), byId("btnCopy2")];
    copyBtns.forEach(function (b) {
      if (b) b.addEventListener("click", function () { copyText(buildPlainText(), b); });
    });
    var printBtns = [byId("btnPrint"), byId("btnPrint2")];
    printBtns.forEach(function (b) {
      if (b) b.addEventListener("click", function () { window.print(); });
    });
    // “重新诊断 / 重新填写信息” 本身是 <a href="diagnosis-form.html">，无需额外处理
  }

  /* ============ 空数据提示 ============ */

  function showEmptyState() {
    if (byId("emptyState")) return;
    var mask = el("div", "empty-state");
    mask.id = "emptyState";
    mask.innerHTML =
      '<div class="empty-card">' +
      '<h3>尚无诊断数据</h3>' +
      '<p>当前没有可展示的诊断结果，请先填写企业信息并发起诊断。</p>' +
      '<a class="btn primary" href="diagnosis-form.html">返回填写表单</a>' +
      '</div>';
    document.body.appendChild(mask);
  }

  /* ============ 数据加载 ============ */

  function loadData() {
    // 1) 优先 sessionStorage
    var raw = null;
    try { raw = sessionStorage.getItem("diagnosisResult"); } catch (e) {}
    if (raw) {
      try { return Promise.resolve(JSON.parse(raw)); } catch (e) {}
    }
    // 2) URL ?taskId= 兜底
    var taskId = null;
    try { taskId = new URLSearchParams(location.search).get("taskId"); } catch (e) {}
    if (taskId) {
      return fetch("/api/diagnose/" + encodeURIComponent(taskId) + "/result")
        .then(function (res) { return res.ok ? res.json() : null; })
        .catch(function () { return null; });
    }
    return Promise.resolve(null);
  }

  /* ============ 启动 ============ */

  function init() {
    wireButtons();
    loadData().then(function (data) {
      if (!data) { showEmptyState(); return; }
      renderAll(data);
    });
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();
