/*
 * 表单采集与诊断流程（路来智能 · 企业AI诊断智能体）
 * 职责：
 *   1. 点击「生成AI诊断报告」按钮 → 按 name 采集整张表单为 form 对象
 *      （多选 checkbox 收集为数组、单选 radio / 其余控件收集为字符串）；
 *   2. 必填项校验：缺失则弹窗提示并定位（自动展开所在折叠卡片 + 滚动聚焦）；
 *   3. POST /api/diagnose 拿 taskId → 显示「分析中」遮罩；
 *   4. 用 EventSource 订阅 /api/diagnose/:id/events，把 progress 事件实时
 *      追加到事件列表、推进进度条；收到 result 事件即存 sessionStorage 并跳转报告页；
 *   5. error 事件友好提示；取消按钮调用 /cancel 并关闭遮罩。
 * 约束：原生 JS、相对路径、零外部依赖。
 */
(function () {
  "use strict";

  // ===== DOM 引用 =====
  var form = document.querySelector(".form-area");
  var btnDiagnose = document.getElementById("btnDiagnose");
  var btnCancel = document.getElementById("btnCancel");
  var overlay = document.getElementById("diagnoseOverlay");
  var bar = document.getElementById("ovBar");
  var phaseEl = document.getElementById("ovPhase");
  var percentEl = document.getElementById("ovPercent");
  var eventsEl = document.getElementById("ovEvents");

  // 关键节点缺失则直接退出，避免抛异常
  if (!form || !btnDiagnose || !overlay) {
    return;
  }

  // ===== 常量配置 =====

  // 多选 checkbox 的 name（后端按数组解析），这些字段无论是否勾选都输出数组
  var CHECKBOX_NAMES = ["m2_customer_type", "m3_scope", "m5_systems", "m7_goal_types"];

  // 必填项：[name, 中文标签]，校验缺失时提示并定位到第一个
  var REQUIRED = [
    ["m1_company", "企业名称"],
    ["m1_industry", "所属行业"],
    ["m1_scale", "企业规模"],
    ["m2_main_product", "主营产品"],
    ["m3_top3", "当前最核心的 Top3 问题"],
    ["m5_systems", "企业现有系统（至少选一项）"],
    ["m6_data_content", "数据内容"],
    ["m7_goals_top5", "AI 优先解决目标 Top5"]
  ];

  // 进度阶段元信息：label=阶段中文名，pct=进度条基线百分比，css=事件标签配色类，tag=事件标签短文案
  var PHASE_META = {
    starting:  { label: "启动中",   pct: 10,  css: "",          tag: "启动" },
    searching: { label: "联网检索", pct: 30,  css: "searching", tag: "检索" },
    reasoning: { label: "分析推理", pct: 56,  css: "reasoning", tag: "推理" },
    tool:      { label: "调用工具", pct: 70,  css: "tool",      tag: "工具" },
    writing:   { label: "撰写报告", pct: 88,  css: "writing",   tag: "写作" },
    done:      { label: "已完成",   pct: 100, css: "",          tag: "完成" }
  };

  // ===== 运行状态 =====
  var busy = false;
  var state = {
    es: null,          // EventSource 句柄
    taskId: null,      // 当前任务 ID
    finished: false,   // 任务是否已收尾（成功/失败/取消，仅生效一次）
    shownPct: 6,       // 当前进度条百分比（单调不回退）
    guardTimer: null,  // 前端超时兜底定时器
    fallbackTried: false // 断线兜底是否已尝试过
  };

  // ====================== 表单采集 ======================

  /**
   * 按 name 采集整张表单为对象。
   * - checkbox：勾选项收集为字符串数组（CHECKBOX_NAMES 预置为空数组）；
   * - radio：选中项收集为字符串；
   * - text/textarea/select：收集为去除首尾空白的字符串。
   */
  function collectForm(root) {
    var data = {};
    // 多选字段先初始化为空数组，保证后端拿到的一定是数组类型
    for (var i = 0; i < CHECKBOX_NAMES.length; i++) {
      data[CHECKBOX_NAMES[i]] = [];
    }
    var els = root.querySelectorAll("input[name], select[name], textarea[name]");
    for (var j = 0; j < els.length; j++) {
      var el = els[j];
      var name = el.name;
      if (!name) continue;
      var type = (el.type || "").toLowerCase();
      if (type === "checkbox") {
        if (el.checked) {
          if (!Array.isArray(data[name])) data[name] = [];
          data[name].push(el.value);
        }
      } else if (type === "radio") {
        if (el.checked) data[name] = el.value;
      } else {
        data[name] = (el.value || "").trim();
      }
    }
    return data;
  }

  /** 校验必填项，返回缺失项数组 [{name,label}]。 */
  function validate(data) {
    var miss = [];
    for (var i = 0; i < REQUIRED.length; i++) {
      var name = REQUIRED[i][0];
      var label = REQUIRED[i][1];
      var v = data[name];
      var empty = Array.isArray(v) ? v.length === 0 : (!v || !String(v).trim());
      if (empty) miss.push({ name: name, label: label });
    }
    return miss;
  }

  /** 定位到某个字段：展开所在折叠卡片 → 平滑滚动 → 聚焦。 */
  function focusField(name) {
    var el = form.querySelector('[name="' + name + '"]');
    if (!el) return;
    var details = el.closest ? el.closest("details") : null;
    if (details && !details.open) details.open = true;
    try {
      el.scrollIntoView({ behavior: "smooth", block: "center" });
    } catch (e) {
      el.scrollIntoView();
    }
    // 稍候再聚焦，避免与滚动动画冲突
    setTimeout(function () {
      try { el.focus({ preventScroll: true }); } catch (e2) { try { el.focus(); } catch (e3) {} }
    }, 320);
  }

  // ====================== 遮罩与进度 UI ======================

  function showOverlay() {
    overlay.classList.add("show");
    overlay.setAttribute("aria-hidden", "false");
  }

  function hideOverlay() {
    overlay.classList.remove("show");
    overlay.setAttribute("aria-hidden", "true");
  }

  /** 重置遮罩到初始态（清空事件列表、进度条归位）。 */
  function resetOverlay() {
    if (eventsEl) eventsEl.innerHTML = "";
    state.shownPct = 6;
    if (bar) bar.style.width = "6%";
    if (percentEl) percentEl.textContent = "6%";
    if (phaseEl) phaseEl.textContent = "正在启动…";
  }

  /** 向事件列表追加一行（用 textContent 防止 XSS）。 */
  function addEvent(phase, text) {
    if (!eventsEl) return;
    var css, tagText;
    if (phase === "error") {
      css = "error";
      tagText = "错误";
    } else if (PHASE_META[phase]) {
      css = PHASE_META[phase].css;
      tagText = PHASE_META[phase].tag;
    } else {
      css = "";
      tagText = "进度";
    }
    var row = document.createElement("div");
    row.className = "ov-event";
    var tag = document.createElement("span");
    tag.className = "ov-tag" + (css ? " " + css : "");
    tag.textContent = tagText;
    var txt = document.createElement("span");
    txt.className = "ov-text";
    txt.textContent = text || tagText;
    row.appendChild(tag);
    row.appendChild(txt);
    eventsEl.appendChild(row);
    // 自动滚动到底部
    eventsEl.scrollTop = eventsEl.scrollHeight;
  }

  /** 根据阶段推进进度条（单调不回退；同阶段内每条事件小幅前进）。 */
  function updateProgress(phase) {
    var meta = PHASE_META[phase];
    var next;
    if (phase === "done") {
      next = 100;
    } else {
      var base = meta ? meta.pct : state.shownPct;
      next = Math.max(state.shownPct, base);
      // 在阶段基线之上每条事件 +2%，但不越过下一阶段（基线 +6），且封顶 97%
      next = Math.min(next + 2, base + 6, 97);
    }
    state.shownPct = Math.max(state.shownPct, Math.min(next, 100));
    if (bar) bar.style.width = state.shownPct + "%";
    if (percentEl) percentEl.textContent = Math.round(state.shownPct) + "%";
    if (meta && meta.label && phaseEl) {
      phaseEl.textContent = meta.label + (phase === "done" ? "" : "…");
    }
  }

  // ====================== 流程控制 ======================

  /** 设置按钮忙碌态，防止重复提交。 */
  function setBusy(b) {
    busy = b;
    btnDiagnose.disabled = b;
    btnDiagnose.style.opacity = b ? "0.6" : "";
    btnDiagnose.style.pointerEvents = b ? "none" : "";
  }

  /** 关闭 SSE 连接并清理超时定时器。 */
  function closeStream() {
    if (state.guardTimer) {
      clearTimeout(state.guardTimer);
      state.guardTimer = null;
    }
    if (state.es) {
      try { state.es.close(); } catch (e) {}
      state.es = null;
    }
  }

  /** 统一的失败处理：记录、提示、收尾，并允许用户重试。 */
  function handleServerError(info) {
    if (state.finished) return; // 只生效一次
    state.finished = true;
    closeStream();
    var msg = (info && info.message) || "诊断失败";
    var hint = (info && info.hint) || "";
    addEvent("error", msg + (hint ? "（" + hint + "）" : ""));
    if (phaseEl) phaseEl.textContent = "诊断失败";
    setBusy(false);
    // 阻塞式弹窗，确认后关闭遮罩，用户可修改信息后再次诊断
    window.alert("诊断失败：" + msg + (hint ? "\n\n提示：" + hint : ""));
    hideOverlay();
  }

  /** 成功收尾：写 sessionStorage 并跳转报告页。 */
  function finishWithResult(data) {
    if (state.finished) return;
    state.finished = true;
    closeStream();
    try {
      sessionStorage.setItem("diagnosisResult", JSON.stringify(data));
    } catch (e) {}
    updateProgress("done");
    addEvent("done", "诊断完成，正在跳转报告…");
    // 稍候跳转，让用户看到完成态
    setTimeout(function () {
      location.href = "diagnosis-report.html";
    }, 600);
  }

  /** SSE 断线兜底：调用 /result 取最终结果。 */
  function fallbackResult() {
    if (state.finished || state.fallbackTried || !state.taskId) return;
    state.fallbackTried = true;
    fetch("/api/diagnose/" + encodeURIComponent(state.taskId) + "/result")
      .then(function (res) {
        if (!res.ok) throw new Error("HTTP " + res.status);
        return res.json();
      })
      .then(function (data) {
        finishWithResult(data);
      })
      .catch(function () {
        handleServerError({ message: "诊断连接中断且无法获取结果", hint: "请稍后重试" });
      });
  }

  // ===== SSE 事件回调 =====

  function onProgress(ev) {
    var d;
    try { d = JSON.parse(ev.data); } catch (e) { d = { phase: "", text: ev.data }; }
    var phase = d.phase || "";
    updateProgress(phase);
    var fallbackText = PHASE_META[phase] ? PHASE_META[phase].label : "进行中";
    addEvent(phase, d.text || fallbackText);
  }

  function onResult(ev) {
    var data;
    try {
      data = JSON.parse(ev.data);
    } catch (e) {
      handleServerError({ message: "诊断结果解析失败", hint: "返回数据不是有效 JSON" });
      return;
    }
    finishWithResult(data);
  }

  function onDone() {
    // result 已处理跳转；done 仅作收尾（避免自动重连）
    if (!state.finished) {
      closeStream();
    }
  }

  /**
   * 'error' 类型同时承载两类事件：
   *   1. 服务端业务错误（MessageEvent，带 data）→ 友好提示；
   *   2. 连接级错误（普通 Event，无 data）→ 区分自动重连 / 彻底关闭。
   */
  function onSseError(ev) {
    if (ev && typeof ev.data === "string" && ev.data.length) {
      var info;
      try { info = JSON.parse(ev.data); } catch (e) { info = { message: ev.data }; }
      handleServerError(info);
      return;
    }
    // 连接级错误
    if (state.finished) return; // 已正常结束，忽略关闭引发的 error
    if (state.es && state.es.readyState === EventSource.CLOSED) {
      // 连接彻底关闭：尝试用兜底接口取结果，取不到再报错
      fallbackResult();
    }
    // readyState === CONNECTING 表示浏览器正在自动重连，暂不打扰用户
  }

  /** 订阅指定任务的 SSE 事件流。 */
  function subscribe(taskId) {
    var es;
    try {
      es = new EventSource("/api/diagnose/" + encodeURIComponent(taskId) + "/events");
    } catch (e) {
      handleServerError({ message: "无法建立诊断事件连接", hint: "" });
      return;
    }
    state.es = es;
    es.addEventListener("progress", onProgress);
    es.addEventListener("result", onResult);
    es.addEventListener("done", onDone);
    es.addEventListener("error", onSseError); // 注意：连接级错误也会进入此回调
    // 前端超时兜底（比后端默认 5 分钟略长），防止永久转圈
    state.guardTimer = setTimeout(function () {
      if (!state.finished) {
        handleServerError({ message: "诊断超时", hint: "请稍后重试，或检查本地 codex 是否正常" });
      }
    }, 11 * 60 * 1000); // 略大于后端 10 分钟超时，避免前端先误报
  }

  /** 主流程：采集 → 校验 → 提交 → 订阅。 */
  function startDiagnose() {
    if (busy) return;

    var data = collectForm(form);
    var miss = validate(data);
    if (miss.length) {
      var lines = miss.map(function (m) { return "· " + m.label; }).join("\n");
      window.alert("请先完善以下必填项：\n" + lines);
      focusField(miss[0].name);
      return;
    }

    setBusy(true);
    state.finished = false;
    state.taskId = null;
    state.fallbackTried = false;
    resetOverlay();
    showOverlay();
    addEvent("starting", "正在提交企业信息…");

    fetch("/api/diagnose", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ form: data })
    })
      .then(function (res) {
        if (!res.ok) throw new Error("HTTP " + res.status);
        return res.json();
      })
      .then(function (j) {
        var taskId = j && j.taskId;
        if (!taskId) throw new Error("未获取到任务 ID");
        state.taskId = taskId;
        addEvent("starting", "任务已创建，开始分析…");
        subscribe(taskId);
      })
      .catch(function () {
        handleServerError({
          message: "无法连接本地诊断服务",
          hint: "请确认已运行 node server.js（默认端口 8787）"
        });
      });
  }

  /** 取消诊断：通知后端、关闭连接、收起遮罩。 */
  function cancelDiagnose() {
    if (state.taskId && !state.finished) {
      // 通知后端 kill 子进程（失败也无所谓，前端已停止）
      try {
        fetch("/api/diagnose/" + encodeURIComponent(state.taskId) + "/cancel", {
          method: "POST"
        }).catch(function () {});
      } catch (e) {}
    }
    state.finished = true;
    closeStream();
    hideOverlay();
    setBusy(false);
  }

  // ====================== 事件绑定 ======================

  btnDiagnose.addEventListener("click", startDiagnose);
  if (btnCancel) btnCancel.addEventListener("click", cancelDiagnose);

  // 表单无提交按钮，阻止回车键触发默认提交导致页面刷新
  form.addEventListener("submit", function (e) {
    e.preventDefault();
  });
})();
