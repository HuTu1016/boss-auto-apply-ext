(function (global) {
  "use strict";

  const ns = global.AutoApply || (global.AutoApply = {});
  const { LIMITS, HR_ACTIVITY_OPTIONS, SAFETY_PRESETS, DEFAULT_CONFIG, Rules, BossApi, Runner } = ns;

  let currentConfig = null;
  let currentStats = { morning: 0, afternoon: 0, total: 0 };
  let currentHourlyUsed = 0;
  let currentRunState = { running: false, statusText: "待机中", alert: "", dryRun: true, riskLocked: false };
  let currentImageResumes = [];
  let metaCounts = { appliedCount: 0, logCount: 0, resumeSentCount: 0 };
  let panelEl = null;
  let miniBtnEl = null;
  let modalEl = null;
  let dragState = null;

  function isJobsPage() {
    return location.pathname.startsWith("/web/geek/jobs");
  }

  let contextInvalidNotified = false;
  async function safeSendMessage(payload) {
    try {
      if (!chrome.runtime || !chrome.runtime.id) {
        throw new Error("Extension context invalidated");
      }
      return await chrome.runtime.sendMessage(payload);
    } catch (err) {
      const msg = String((err && err.message) || err || "");
      if (msg.includes("Extension context invalidated") || msg.includes("Receiving end does not exist")) {
        if (!contextInvalidNotified) {
          contextInvalidNotified = true;
          showToast("扩展已更新，请按 F5 刷新当前 BOSS 页面后再操作", "warn");
        }
        return null;
      }
      return { ok: false, reason: msg };
    }
  }

  function showToast(message, type = "info") {
    const colors = {
      success: "#15803d",
      info: "#1d4ed8",
      warn: "#b45309",
      error: "#b91c1c"
    };
    const toast = document.createElement("div");
    toast.className = "aa-toast";
    toast.style.background = colors[type] || colors.info;
    toast.textContent = message;
    document.body.appendChild(toast);
    requestAnimationFrame(() => {
      toast.style.opacity = "1";
      toast.style.transform = "translate(-50%, 0)";
    });
    setTimeout(() => {
      toast.style.opacity = "0";
      setTimeout(() => toast.remove(), 250);
    }, 2600);
  }

  function downloadBlob(filename, content, mime) {
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function injectStyles() {
    if (document.getElementById("aa-ext-styles")) return;
    const style = document.createElement("style");
    style.id = "aa-ext-styles";
    style.textContent = `
      #aa-panel, #aa-panel *, #aa-modal, #aa-modal * {
        box-sizing: border-box;
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "Microsoft YaHei", sans-serif;
      }
      #aa-panel {
        position: fixed;
        top: 28px;
        right: 22px;
        width: 380px;
        max-width: calc(100vw - 24px);
        background: #ffffff;
        border: 1px solid #dbe4f0;
        border-radius: 14px;
        box-shadow: 0 12px 32px rgba(15, 23, 42, 0.16);
        z-index: 2147483640;
        color: #1e293b;
        display: flex;
        flex-direction: column;
        overflow: hidden;
      }
      #aa-panel .aa-header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        padding: 12px 14px;
        background: linear-gradient(135deg, #1d4ed8, #0284c7);
        color: #fff;
        cursor: move;
        user-select: none;
      }
      #aa-panel .aa-title-wrap {
        display: flex;
        flex-direction: column;
        gap: 2px;
        min-width: 0;
        flex: 1;
        margin-right: 8px;
      }
      #aa-panel .aa-title {
        font-size: 14px;
        font-weight: 700;
        letter-spacing: 0.2px;
      }
      #aa-panel .aa-sub {
        font-size: 11px;
        opacity: 0.92;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }
      #aa-panel .aa-header-actions {
        display: flex;
        align-items: center;
        gap: 6px;
        flex-shrink: 0;
      }
      #aa-panel .aa-icon-btn {
        border: none;
        background: rgba(255,255,255,0.18);
        color: #fff;
        height: 28px;
        padding: 0 10px;
        border-radius: 8px;
        font-size: 12px;
        cursor: pointer;
        white-space: nowrap;
        flex-shrink: 0;
        transition: background 0.15s ease;
      }
      #aa-panel .aa-icon-btn:hover {
        background: rgba(255,255,255,0.3);
      }
      #aa-panel .aa-body {
        padding: 12px 14px;
        display: flex;
        flex-direction: column;
        gap: 10px;
      }
      #aa-panel .aa-alert {
        background: #fef2f2;
        border: 1px solid #fecaca;
        color: #991b1b;
        border-radius: 8px;
        padding: 8px 10px;
        font-size: 12px;
        line-height: 1.45;
      }
      #aa-panel .aa-hidden { display: none !important; }
      #aa-panel .aa-stats {
        display: grid;
        grid-template-columns: repeat(3, 1fr);
        gap: 8px;
      }
      #aa-panel .aa-stat {
        background: #f8fafc;
        border: 1px solid #e2e8f0;
        border-radius: 9px;
        padding: 8px 6px;
        text-align: center;
      }
      #aa-panel .aa-stat-label {
        font-size: 11px;
        color: #64748b;
        display: block;
        margin-bottom: 3px;
      }
      #aa-panel .aa-stat-val {
        font-size: 14px;
        font-weight: 700;
        color: #0f172a;
      }
      #aa-panel .aa-summary {
        background: #f1f5f9;
        border-radius: 8px;
        padding: 8px 10px;
        font-size: 11.5px;
        color: #475569;
        line-height: 1.5;
      }
      #aa-panel .aa-quick-row {
        display: flex;
        align-items: center;
        justify-content: space-between;
        font-size: 12px;
        color: #334155;
      }
      #aa-panel .aa-quick-row label {
        display: flex;
        align-items: center;
        gap: 6px;
        cursor: pointer;
      }
      #aa-panel .aa-btn-row {
        display: grid;
        grid-template-columns: 1.5fr 1fr;
        gap: 8px;
      }
      #aa-panel .aa-btn {
        border: 1px solid #cbd5e1;
        background: #fff;
        color: #1e293b;
        border-radius: 9px;
        padding: 9px 10px;
        font-size: 13px;
        font-weight: 600;
        cursor: pointer;
        transition: all 0.15s ease;
      }
      #aa-panel .aa-btn:hover { background: #f8fafc; }
      #aa-panel .aa-btn-primary {
        background: #2563eb;
        border-color: #2563eb;
        color: #fff;
      }
      #aa-panel .aa-btn-primary:hover { background: #1d4ed8; }
      #aa-panel .aa-btn-danger {
        background: #dc2626;
        border-color: #dc2626;
        color: #fff;
      }
      #aa-panel .aa-btn-danger:hover { background: #b91c1c; }
      #aa-panel .aa-log-box {
        height: 210px;
        overflow-y: auto;
        background: #f8fafc;
        border: 1px solid #e2e8f0;
        border-radius: 9px;
        padding: 8px 10px;
        font-size: 11.5px;
        line-height: 1.55;
        user-select: text;
      }
      #aa-panel .aa-log-item { margin-bottom: 3px; word-break: break-all; }
      #aa-panel .aa-log-info { color: #334155; }
      #aa-panel .aa-log-success { color: #15803d; }
      #aa-panel .aa-log-warn { color: #b45309; }
      #aa-panel .aa-log-error { color: #dc2626; font-weight: 600; }
      #aa-panel .aa-footer {
        display: flex;
        align-items: center;
        justify-content: space-between;
        padding: 8px 14px;
        background: #f8fafc;
        border-top: 1px solid #e2e8f0;
        font-size: 11px;
        color: #64748b;
      }
      #aa-panel .aa-link-group {
        display: flex;
        gap: 10px;
      }
      #aa-panel .aa-link-btn {
        border: none;
        background: none;
        padding: 0;
        font-size: 11px;
        color: #2563eb;
        cursor: pointer;
      }
      #aa-panel .aa-link-btn:hover { text-decoration: underline; }
      #aa-mini-btn {
        position: fixed;
        bottom: 36px;
        right: 24px;
        width: 50px;
        height: 50px;
        border-radius: 50%;
        border: none;
        background: linear-gradient(135deg, #1d4ed8, #0284c7);
        color: #fff;
        font-weight: 700;
        font-size: 13px;
        box-shadow: 0 8px 20px rgba(29, 78, 216, 0.35);
        cursor: pointer;
        z-index: 2147483640;
        display: none;
        align-items: center;
        justify-content: center;
      }
      .aa-toast {
        position: fixed;
        top: 20px;
        left: 50%;
        transform: translate(-50%, -8px);
        opacity: 0;
        color: #fff;
        padding: 9px 16px;
        border-radius: 8px;
        font-size: 13px;
        font-weight: 500;
        box-shadow: 0 8px 24px rgba(15, 23, 42, 0.25);
        z-index: 2147483647;
        transition: all 0.2s ease;
        pointer-events: none;
      }
      #aa-modal {
        position: fixed;
        inset: 0;
        background: rgba(15, 23, 42, 0.55);
        backdrop-filter: blur(2px);
        z-index: 2147483645;
        display: none;
        align-items: center;
        justify-content: center;
        padding: 16px;
      }
      #aa-modal .aa-dialog {
        width: 680px;
        max-width: 100%;
        max-height: 88vh;
        background: #fff;
        border-radius: 14px;
        box-shadow: 0 20px 50px rgba(15, 23, 42, 0.28);
        display: flex;
        flex-direction: column;
        overflow: hidden;
        color: #1e293b;
      }
      #aa-modal .aa-dialog-header {
        padding: 14px 18px;
        background: #0f172a;
        color: #fff;
        display: flex;
        align-items: center;
        justify-content: space-between;
      }
      #aa-modal .aa-dialog-header h2 {
        margin: 0;
        font-size: 15px;
        font-weight: 700;
      }
      #aa-modal .aa-close {
        border: none;
        background: rgba(255,255,255,0.14);
        color: #fff;
        width: 28px;
        height: 28px;
        border-radius: 7px;
        cursor: pointer;
        font-size: 16px;
      }
      #aa-modal .aa-tabs {
        display: flex;
        gap: 6px;
        padding: 10px 18px;
        background: #f8fafc;
        border-bottom: 1px solid #e2e8f0;
      }
      #aa-modal .aa-tab {
        border: 1px solid transparent;
        background: transparent;
        color: #475569;
        padding: 7px 14px;
        border-radius: 8px;
        font-size: 13px;
        font-weight: 600;
        cursor: pointer;
      }
      #aa-modal .aa-tab.active {
        background: #2563eb;
        color: #fff;
      }
      #aa-modal .aa-dialog-body {
        padding: 16px 18px;
        overflow-y: auto;
        flex: 1;
      }
      #aa-modal .aa-pane { display: none; }
      #aa-modal .aa-pane.active { display: block; }
      #aa-modal .aa-group {
        background: #f8fafc;
        border: 1px solid #e2e8f0;
        border-radius: 10px;
        padding: 12px 14px;
        margin-bottom: 12px;
      }
      #aa-modal .aa-group-title {
        font-size: 13px;
        font-weight: 700;
        color: #0f172a;
        margin-bottom: 8px;
        display: flex;
        align-items: center;
        justify-content: space-between;
      }
      #aa-modal .aa-hint {
        font-size: 11.5px;
        color: #64748b;
        margin-bottom: 8px;
        line-height: 1.5;
      }
      #aa-modal .aa-warn-box {
        background: #fffbeb;
        border: 1px solid #fde68a;
        color: #92400e;
        border-radius: 8px;
        padding: 8px 10px;
        font-size: 11.5px;
        margin-bottom: 10px;
        line-height: 1.5;
      }
      #aa-modal .aa-field {
        margin-bottom: 10px;
      }
      #aa-modal .aa-field label {
        display: block;
        font-size: 12px;
        font-weight: 600;
        color: #334155;
        margin-bottom: 4px;
      }
      #aa-modal input[type="text"],
      #aa-modal input[type="number"],
      #aa-modal input[type="time"],
      #aa-modal select,
      #aa-modal textarea {
        width: 100%;
        padding: 7px 10px;
        border: 1px solid #cbd5e1;
        border-radius: 7px;
        font-size: 12.5px;
        color: #0f172a;
        background: #fff;
      }
      #aa-modal .aa-grid-2 {
        display: grid;
        grid-template-columns: 1fr 1fr;
        gap: 10px;
      }
      #aa-modal .aa-grid-3 {
        display: grid;
        grid-template-columns: repeat(3, 1fr);
        gap: 10px;
      }
      #aa-modal .aa-check {
        display: flex;
        align-items: center;
        gap: 7px;
        font-size: 12.5px;
        color: #1e293b;
        margin-bottom: 8px;
        cursor: pointer;
      }
      #aa-modal .aa-chip-list {
        display: flex;
        flex-wrap: wrap;
        gap: 7px;
      }
      #aa-modal .aa-chip {
        padding: 5px 11px;
        border-radius: 999px;
        border: 1px solid #cbd5e1;
        background: #fff;
        color: #334155;
        font-size: 12px;
        cursor: pointer;
        user-select: none;
      }
      #aa-modal .aa-chip.selected {
        background: #2563eb;
        border-color: #2563eb;
        color: #fff;
      }
      #aa-modal .aa-greeting-row {
        display: flex;
        gap: 8px;
        align-items: flex-start;
        margin-bottom: 8px;
      }
      #aa-modal .aa-greeting-row textarea {
        flex: 1;
        min-height: 54px;
        resize: vertical;
      }
      #aa-modal .aa-mini-btn {
        border: 1px solid #cbd5e1;
        background: #fff;
        color: #334155;
        border-radius: 6px;
        padding: 5px 9px;
        font-size: 12px;
        cursor: pointer;
        white-space: nowrap;
      }
      #aa-modal .aa-mini-btn.danger {
        border-color: #fecaca;
        color: #dc2626;
        background: #fef2f2;
      }
      #aa-modal .aa-resume-item {
        display: flex;
        align-items: center;
        gap: 10px;
        background: #fff;
        border: 1px solid #e2e8f0;
        border-radius: 8px;
        padding: 6px 10px;
        margin-top: 8px;
      }
      #aa-modal .aa-resume-thumb {
        width: 36px;
        height: 36px;
        object-fit: cover;
        border-radius: 5px;
        border: 1px solid #e2e8f0;
      }
      #aa-modal .aa-resume-meta {
        flex: 1;
        min-width: 0;
      }
      #aa-modal .aa-resume-name {
        font-size: 12.5px;
        font-weight: 600;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }
      #aa-modal .aa-resume-size {
        font-size: 11px;
        color: #64748b;
      }
      #aa-modal .aa-dialog-footer {
        padding: 12px 18px;
        border-top: 1px solid #e2e8f0;
        background: #f8fafc;
        display: flex;
        justify-content: flex-end;
        gap: 10px;
      }
      #aa-modal .aa-btn {
        border: 1px solid #cbd5e1;
        background: #fff;
        color: #1e293b;
        border-radius: 8px;
        padding: 8px 16px;
        font-size: 13px;
        font-weight: 600;
        cursor: pointer;
      }
      #aa-modal .aa-btn-primary {
        background: #2563eb;
        border-color: #2563eb;
        color: #fff;
      }
    `;
    document.head.appendChild(style);
  }

  function renderPanelState() {
    if (!panelEl || !currentConfig) return;

    const statusSub = panelEl.querySelector("#aa-status-sub");
    const alertBox = panelEl.querySelector("#aa-alert-box");
    const alertTextEl = panelEl.querySelector("#aa-alert-text");
    const unlockBtn = panelEl.querySelector("#aa-unlock-risk-btn");
    const mVal = panelEl.querySelector("#aa-stat-morning");
    const aVal = panelEl.querySelector("#aa-stat-afternoon");
    const tVal = panelEl.querySelector("#aa-stat-total");
    const hVal = panelEl.querySelector("#aa-stat-hourly");
    const summaryEl = panelEl.querySelector("#aa-rule-summary");
    const dryChk = panelEl.querySelector("#aa-quick-dryrun");
    const runBtn = panelEl.querySelector("#aa-run-btn");

    const running = Boolean(Runner.isRunning || currentRunState.running);
    statusSub.textContent = currentRunState.statusText || (running ? "运行中" : "待机中");

    if (currentRunState.riskLocked || currentRunState.alert) {
      alertTextEl.textContent =
        currentRunState.alert || "已触发风控熔断锁定：请人工确认页面无验证后再解除锁定";
      unlockBtn.classList.toggle("aa-hidden", !currentRunState.riskLocked);
      alertBox.classList.remove("aa-hidden");
    } else {
      alertBox.classList.add("aa-hidden");
    }

    mVal.textContent = `${currentStats.morning} / ${currentConfig.schedule.morningCap}`;
    aVal.textContent = `${currentStats.afternoon} / ${currentConfig.schedule.afternoonCap}`;
    tVal.textContent = `${currentStats.total} / ${currentConfig.schedule.dailyCap}`;
    if (hVal) {
      hVal.textContent = `${currentHourlyUsed} / ${currentConfig.safety.hourlyCap}`;
    }

    const kwText = currentConfig.jobInclude.length ? currentConfig.jobInclude.join(" / ") : "不限";
    const salText =
      currentConfig.salaryMinK || currentConfig.salaryMaxK
        ? `${currentConfig.salaryMinK || 0}-${currentConfig.salaryMaxK || "∞"}K`
        : "不限";
    const sendParts = [];
    if (currentConfig.useAutoSendGreeting) sendParts.push(`自我介绍(${currentConfig.greetingsList.length}段)`);
    if (currentConfig.useAutoSendImageResume) sendParts.push(`首投图(${currentImageResumes.length}张)`);
    if (currentConfig.useAutoSendResume) sendParts.push("首投附件");

    const replyEnabled = Boolean(currentConfig.autoReplyResume && currentConfig.autoReplyResume.enabled);
    const replyLabel = replyEnabled ? `回复发简历:开(${metaCounts.resumeSentCount}人)` : "回复发简历:关";

    const hrModeLabel = currentConfig.allowDirectDetailApi
      ? "含详情查询"
      : (currentConfig.recruiterActivityStatus || []).includes("不限")
      ? "HR不限(0详情)"
      : "仅在线(0详情)";
    summaryEl.textContent =
      `${hrModeLabel} ｜ 周期: ${(currentConfig.pacing.delayMinMs / 1000).toFixed(0)}-${(currentConfig.pacing.delayMaxMs / 1000).toFixed(0)}s(扣聊天) ｜ ` +
      `${replyLabel} ｜ 关键词: ${kwText} ｜ 薪资: ${salText} ｜ 发送: ${sendParts.length ? sendParts.join("+") : "关闭"}`;

    dryChk.checked = Boolean(currentConfig.dryRun);

    if (running) {
      runBtn.textContent = currentConfig.dryRun ? "停止试运行" : "停止投递";
      runBtn.className = "aa-btn aa-btn-danger";
    } else {
      runBtn.textContent = currentConfig.dryRun ? "开始试运行" : "开始正式投递";
      runBtn.className = "aa-btn aa-btn-primary";
    }
  }

  function appendLogDom(entry) {
    if (!panelEl) return;
    const box = panelEl.querySelector("#aa-log-box");
    if (!box) return;
    const div = document.createElement("div");
    div.className = `aa-log-item aa-log-${entry.level || "info"}`;
    div.textContent = `[${entry.t}] ${entry.msg}`;
    box.appendChild(div);
    while (box.children.length > 260) {
      box.removeChild(box.firstChild);
    }
    box.scrollTop = box.scrollHeight;
  }

  async function refreshStatus() {
    const [statusResp, imgResp] = await Promise.all([
      safeSendMessage({ type: "GET_STATUS" }),
      safeSendMessage({ type: "GET_IMAGE_RESUMES" })
    ]);
    if (!statusResp) return;
    if (statusResp && statusResp.ok) {
      currentConfig = statusResp.config;
      currentStats = statusResp.stats;
      currentHourlyUsed = Number(statusResp.hourlyUsed) || 0;
      currentRunState = statusResp.runState;
      metaCounts = {
        appliedCount: statusResp.appliedCount || 0,
        logCount: statusResp.logCount || 0,
        resumeSentCount: statusResp.resumeSentCount || 0
      };
    }
    if (imgResp && imgResp.ok) {
      currentImageResumes = imgResp.imageResumes || [];
    }
    renderPanelState();
  }

  async function exportLogs(format) {
    const resp = await safeSendMessage({ type: "EXPORT_LOGS" });
    if (!resp) return;
    const logs = (resp && resp.logs) || [];
    const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-");
    if (format === "csv") {
      downloadBlob(`boss-apply-logs-${stamp}.csv`, Rules.buildCsv(logs), "text/csv;charset=utf-8");
      showToast(`已导出 ${logs.length} 条 CSV 记录`, "success");
    } else {
      downloadBlob(
        `boss-apply-logs-${stamp}.json`,
        JSON.stringify(logs, null, 2),
        "application/json;charset=utf-8"
      );
      showToast(`已导出 ${logs.length} 条 JSON 记录`, "success");
    }
  }

  function buildPanel() {
    if (document.getElementById("aa-panel")) return;

    panelEl = document.createElement("div");
    panelEl.id = "aa-panel";
    panelEl.innerHTML = `
      <div class="aa-header" id="aa-drag-handle">
        <div class="aa-title-wrap">
          <div class="aa-title">BOSS 自动投递助手</div>
          <div class="aa-sub" id="aa-status-sub">初始化中…</div>
        </div>
        <div class="aa-header-actions">
          <button type="button" class="aa-icon-btn" id="aa-open-settings">设置</button>
          <button type="button" class="aa-icon-btn" id="aa-minimize-btn" title="最小化">—</button>
        </div>
      </div>
      <div class="aa-body">
        <div class="aa-alert aa-hidden" id="aa-alert-box">
          <div id="aa-alert-text"></div>
          <button type="button" class="aa-btn aa-hidden" id="aa-unlock-risk-btn" style="margin-top:6px;padding:5px 10px;font-size:12px;">我已人工确认无异常，解除风控锁定</button>
        </div>
        <div class="aa-stats" style="grid-template-columns:repeat(4,1fr);">
          <div class="aa-stat">
            <span class="aa-stat-label">上午</span>
            <span class="aa-stat-val" id="aa-stat-morning">0 / 75</span>
          </div>
          <div class="aa-stat">
            <span class="aa-stat-label">下午</span>
            <span class="aa-stat-val" id="aa-stat-afternoon">0 / 75</span>
          </div>
          <div class="aa-stat">
            <span class="aa-stat-label">近1小时</span>
            <span class="aa-stat-val" id="aa-stat-hourly">0 / 35</span>
          </div>
          <div class="aa-stat">
            <span class="aa-stat-label">今日总计</span>
            <span class="aa-stat-val" id="aa-stat-total">0 / 150</span>
          </div>
        </div>
        <div class="aa-summary" id="aa-rule-summary">正在读取配置…</div>
        <div class="aa-quick-row">
          <label>
            <input type="checkbox" id="aa-quick-dryrun" />
            <span>试运行模式（仅高亮筛选结果，不发沟通）</span>
          </label>
        </div>
        <div class="aa-btn-row" style="grid-template-columns:1.3fr 1fr 0.9fr;">
          <button type="button" class="aa-btn aa-btn-primary" id="aa-run-btn">开始试运行</button>
          <button type="button" class="aa-btn" id="aa-scan-reply-btn" title="立即检查聊天列表中的 HR 新回复并自动发简历">巡检回复</button>
          <button type="button" class="aa-btn" id="aa-settings-btn">设置</button>
        </div>
        <div class="aa-log-box" id="aa-log-box"></div>
      </div>
      <div class="aa-footer">
        <button type="button" class="aa-link-btn" id="aa-apply-safe-preset" style="font-weight:600;color:#15803d;">一键套用高效稳健配置(~36个/10m)</button>
        <div class="aa-link-group">
          <button type="button" class="aa-link-btn" id="aa-export-csv">导出CSV</button>
          <button type="button" class="aa-link-btn" id="aa-export-debug">排错日志</button>
          <button type="button" class="aa-link-btn" id="aa-clear-log">清屏</button>
        </div>
      </div>
    `;
    document.body.appendChild(panelEl);

    miniBtnEl = document.createElement("button");
    miniBtnEl.id = "aa-mini-btn";
    miniBtnEl.type = "button";
    miniBtnEl.textContent = "海投";
    miniBtnEl.title = "展开 BOSS 自动投递助手";
    document.body.appendChild(miniBtnEl);

    // 拖拽移动
    const handle = panelEl.querySelector("#aa-drag-handle");
    handle.addEventListener("mousedown", (e) => {
      if (e.target.closest("button")) return;
      const rect = panelEl.getBoundingClientRect();
      dragState = { dx: e.clientX - rect.left, dy: e.clientY - rect.top };
    });
    document.addEventListener("mousemove", (e) => {
      if (!dragState || !panelEl) return;
      const left = Math.max(8, Math.min(window.innerWidth - 100, e.clientX - dragState.dx));
      const top = Math.max(8, Math.min(window.innerHeight - 60, e.clientY - dragState.dy));
      panelEl.style.left = `${left}px`;
      panelEl.style.top = `${top}px`;
      panelEl.style.right = "auto";
    });
    document.addEventListener("mouseup", () => {
      dragState = null;
    });

    panelEl.querySelector("#aa-minimize-btn").addEventListener("click", () => {
      panelEl.style.display = "none";
      miniBtnEl.style.display = "flex";
    });
    miniBtnEl.addEventListener("click", () => {
      panelEl.style.display = "flex";
      miniBtnEl.style.display = "none";
    });

    panelEl.querySelector("#aa-open-settings").addEventListener("click", openSettingsModal);
    panelEl.querySelector("#aa-settings-btn").addEventListener("click", openSettingsModal);
    panelEl.querySelector("#aa-unlock-risk-btn").addEventListener("click", async () => {
      const res = await safeSendMessage({ type: "CLEAR_RISK_LOCK" });
      if (!res) return;
      await refreshStatus();
      showToast("已解除风控熔断锁定", "success");
    });

    panelEl.querySelector("#aa-quick-dryrun").addEventListener("change", async (e) => {
      if (!currentConfig) return;
      const next = { ...currentConfig, dryRun: e.target.checked };
      const resp = await safeSendMessage({ type: "SAVE_CONFIG", config: next });
      if (resp && resp.ok) {
        currentConfig = resp.config;
        renderPanelState();
        showToast(currentConfig.dryRun ? "已开启试运行模式" : "已切换为正式投递模式", "info");
      }
    });

    panelEl.querySelector("#aa-run-btn").addEventListener("click", async () => {
      const running = Boolean(Runner.isRunning || currentRunState.running);
      if (running) {
        await safeSendMessage({ type: "MANUAL_STOP", reason: "用户手动停止" });
      } else {
        const res = await safeSendMessage({ type: "MANUAL_START" });
        if (res && !res.ok) {
          showToast(res.reason || "启动失败", "warn");
        }
      }
      await refreshStatus();
    });

    const scanReplyBtn = panelEl.querySelector("#aa-scan-reply-btn");
    scanReplyBtn.addEventListener("click", async () => {
      scanReplyBtn.disabled = true;
      scanReplyBtn.textContent = "巡检中…";
      try {
        const res = await Runner.scanRepliesManual();
        await refreshStatus();
        if (res && res.ok) {
          const prefix = res.dryRun ? "[试运行预览] " : "";
          showToast(
            `${prefix}扫描候选 ${res.unreadFound || 0} 人，命中/发送 ${res.sentCount || 0} 份简历`,
            res.sentCount > 0 ? "success" : "info"
          );
        } else if (res && res.reason) {
          showToast(res.reason, "warn");
        }
      } finally {
        scanReplyBtn.disabled = false;
        scanReplyBtn.textContent = "巡检回复";
      }
    });

    panelEl.querySelector("#aa-export-csv").addEventListener("click", () => exportLogs("csv"));
    panelEl.querySelector("#aa-apply-safe-preset").addEventListener("click", async () => {
      if (!currentConfig) return;
      const ok = confirm(
        "将把你的配置切换为方案 B「高效稳健档 (~36个/10分钟)」：\n" +
          "• 聊天窗保活复用：同批次只开 1 次窗口与 WebSocket，省掉每次 4.5s 冷启动\n" +
          "• 端到端节拍对齐：单岗总周期 11~18s（自动扣除聊天耗时），每10~14个轻休 18~32s\n" +
          "• 配额水位：上午60 + 下午60 = 120/日，近1小时上限 60（半天整批约 17 分钟投完）\n" +
          "• 回复自动发简历：开启顺路巡检 + 每 15 分钟低频巡检（自动过滤婉拒语、终身防重）\n" +
          "• 零假点击、零卡片 DOM 篡改、零裸调 detail.json\n\n" +
          "（会完整保留你现有的自我介绍、公司黑名单和图片简历，确认应用吗？）"
      );
      if (!ok) return;
      const preset = SAFETY_PRESETS.fastsafe;
      const mergedBlacklist = Array.from(
        new Set([...(currentConfig.companyBlacklist || []), ...DEFAULT_CONFIG.companyBlacklist])
      );
      const next = {
        ...currentConfig,
        allowDirectDetailApi: false,
        recruiterActivityStatus: [...preset.recruiterActivityStatus],
        jobInclude: [...DEFAULT_CONFIG.jobInclude],
        jobExclude: [...DEFAULT_CONFIG.jobExclude],
        companyBlacklist: mergedBlacklist,
        excludeHeadhunters: true,
        dedupeByHr: true,
        useAutoSendResume: false,
        useAutoSendImageResume: false,
        autoReplyResume: {
          ...DEFAULT_CONFIG.autoReplyResume,
          ...(currentConfig.autoReplyResume || {}),
          enabled: true
        },
        schedule: { ...currentConfig.schedule, ...preset.schedule },
        pacing: { ...currentConfig.pacing, ...preset.pacing },
        safety: { ...currentConfig.safety, ...preset.safety }
      };
      const resp = await safeSendMessage({ type: "SAVE_CONFIG", config: next });
      if (resp && resp.ok) {
        currentConfig = resp.config;
        renderPanelState();
        showToast("已套用方案 B 高效稳健配置 (~36个/10分钟)", "success");
      }
    });
    panelEl.querySelector("#aa-export-debug").addEventListener("click", () => {
      BossApi.exportDebugLog(Runner.panelLogs);
      showToast("已导出诊断排错日志", "info");
    });
    panelEl.querySelector("#aa-clear-log").addEventListener("click", () => {
      Runner.clearLogs();
    });

    Runner.panelLogs.forEach(appendLogDom);
  }

  // ================================ 4-Tab 设置弹窗 ================================

  function buildModal() {
    if (document.getElementById("aa-modal")) return;

    modalEl = document.createElement("div");
    modalEl.id = "aa-modal";
    modalEl.innerHTML = `
      <div class="aa-dialog">
        <div class="aa-dialog-header">
          <h2>自动投递规则与沟通设置</h2>
          <button type="button" class="aa-close" id="aa-modal-close">×</button>
        </div>
        <div class="aa-tabs">
          <button type="button" class="aa-tab active" data-tab="chat">沟通与简历</button>
          <button type="button" class="aa-tab" data-tab="filter">岗位筛选</button>
          <button type="button" class="aa-tab" data-tab="hr">HR 与风控</button>
          <button type="button" class="aa-tab" data-tab="schedule">定时与数据</button>
        </div>
        <div class="aa-dialog-body">
          <!-- Tab 1: 沟通与简历 -->
          <div class="aa-pane active" data-pane="chat">
            <div class="aa-group">
              <div class="aa-group-title">
                <span>独立窗口 · 多段自我介绍</span>
                <button type="button" class="aa-mini-btn" id="aa-add-greeting">+ 新增一段</button>
              </div>
              <label class="aa-check">
                <input type="checkbox" id="cfg-useAutoSendGreeting" />
                <span>投递成功后，自动开独立聚焦聊天窗口逐条发送下方多段自我介绍</span>
              </label>
              <div class="aa-hint">
                支持动态变量 <b>{boss}</b>（HR称呼）、<b>{company}</b>（公司名）、<b>{job}</b>（岗位名）与随机变体 <b>{您好|你好}</b>，自动降低重复文案风控。严禁在文案里写手机号/微信/QQ/邮箱/外链。
              </div>
              <div id="aa-greetings-container"></div>
            </div>

            <div class="aa-group">
              <div class="aa-group-title">
                <span>独立窗口 · 智能匹配图片简历</span>
                <button type="button" class="aa-mini-btn" id="aa-upload-resume-btn">+ 上传图片简历</button>
              </div>
              <label class="aa-check">
                <input type="checkbox" id="cfg-useAutoSendImageResume" />
                <span>投递成功后自动发送图片简历（按文件名智能匹配岗位名称，未命中发第 1 张）</span>
              </label>
              <div class="aa-warn-box">
                风控提示：上传前请务必打码或删除图片中的手机号、微信号、邮箱及二维码，避免触发平台 OCR 引流风控。支持 JPG/PNG，单张 ≤ 1MB，最多 5 张；若对方未回复且平台限制发图会自动记录跳过。
              </div>
              <label class="aa-check">
                <input type="checkbox" id="aa-confirm-no-contact" />
                <span>我已确认图片中不含手机号、微信号、邮箱和二维码</span>
              </label>
              <input type="file" id="aa-resume-file-input" accept=".jpg,.jpeg,.png,image/jpeg,image/png" style="display:none" />
              <div id="aa-resumes-container"></div>
            </div>

            <div class="aa-group">
              <div class="aa-group-title">
                <span>HR 有回复时自动发简历（推荐）</span>
              </div>
              <label class="aa-check">
                <input type="checkbox" id="cfg-replyResumeEnabled" />
                <span>检测到 HR 回复消息或求简历卡片后，自动补发简历（每个 HR 终身仅发 1 次）</span>
              </label>
              <div class="aa-hint">
                BOSS 在对方未回复前默认锁定发简历/发图片按钮（置灰 .unable）。开启本功能后，海投时顺路巡检未读回复，待机时低频定时巡检，权限一解锁即精准投递简历。
              </div>
              <div class="aa-grid-2">
                <div class="aa-field">
                  <label for="cfg-replyResumeMode">回复后发送简历类型</label>
                  <select id="cfg-replyResumeMode">
                    <option value="attachment_first">优先平台附件简历，失败回退图片简历（推荐）</option>
                    <option value="attachment_only">仅发送平台附件 PDF 简历</option>
                    <option value="image_only">仅发送本地上传的图片简历</option>
                    <option value="both">平台附件简历 + 本地图片简历都发</option>
                  </select>
                </div>
                <div class="aa-field">
                  <label for="cfg-replyPeriodicMin">待机定时巡检间隔（分钟，5~120）</label>
                  <input type="number" id="cfg-replyPeriodicMin" min="5" max="120" />
                </div>
                <div class="aa-field">
                  <label for="cfg-replyPiggybackN">海投中每投 N 个顺路巡检一次</label>
                  <input type="number" id="cfg-replyPiggybackN" min="1" max="20" />
                </div>
                <div class="aa-field">
                  <label for="cfg-replyMaxPerScan">单次巡检最多处理会话数</label>
                  <input type="number" id="cfg-replyMaxPerScan" min="1" max="20" />
                </div>
              </div>
              <label class="aa-check">
                <input type="checkbox" id="cfg-replyAutoAgreeCard" />
                <span>遇到 HR 主动发来「求简历」卡片时，自动点击「同意」</span>
              </label>
              <label class="aa-check">
                <input type="checkbox" id="cfg-replySkipNegative" />
                <span>智能跳过“不合适/已招满/学历不符”等婉拒回复（防止尬发简历被举报）</span>
              </label>
              <label class="aa-check">
                <input type="checkbox" id="cfg-replyPeriodicEnabled" />
                <span>待机期间（安全活跃时段内）自动后台定时巡检未读回复</span>
              </label>
            </div>

            <div class="aa-group">
              <div class="aa-group-title"><span>首投阶段立即发附件简历（可选，通常需对方先回复才可用）</span></div>
              <label class="aa-check">
                <input type="checkbox" id="cfg-useAutoSendResume" />
                <span>刚点立即沟通时就尝试点「发简历」（建议关闭，改用上方「有回复时自动发简历」更快）</span>
              </label>
            </div>
          </div>

          <!-- Tab 2: 岗位筛选 -->
          <div class="aa-pane" data-pane="filter">
            <div class="aa-group">
              <div class="aa-group-title"><span>关键词与地点筛选</span></div>
              <div class="aa-grid-2">
                <div class="aa-field">
                  <label for="cfg-jobInclude">岗位名包含（逗号分隔，命中任一即通过）</label>
                  <input type="text" id="cfg-jobInclude" placeholder="java, ai, agent, 开发" />
                </div>
                <div class="aa-field">
                  <label for="cfg-jobExclude">岗位名排除（逗号分隔，命中即跳过）</label>
                  <input type="text" id="cfg-jobExclude" placeholder="如：外包, 实习, 驻场" />
                </div>
                <div class="aa-field">
                  <label for="cfg-locInclude">工作地点包含（留空不限）</label>
                  <input type="text" id="cfg-locInclude" placeholder="如：杭州, 滨江" />
                </div>
                <div class="aa-field">
                  <label for="cfg-locExclude">工作地点排除（留空不限）</label>
                  <input type="text" id="cfg-locExclude" placeholder="如：郊区" />
                </div>
              </div>
            </div>

            <div class="aa-group">
              <div class="aa-group-title"><span>公司黑名单</span></div>
              <div class="aa-field">
                <label for="cfg-companyBlacklist">每行一家公司（不区分大小写子串匹配，命中即跳过）</label>
                <textarea id="cfg-companyBlacklist" rows="3"></textarea>
              </div>
            </div>

            <div class="aa-group">
              <div class="aa-group-title"><span>薪资区间与发薪月数</span></div>
              <div class="aa-grid-3">
                <div class="aa-field">
                  <label for="cfg-salaryMinK">最低月薪 (K)</label>
                  <input type="number" id="cfg-salaryMinK" min="0" max="500" />
                </div>
                <div class="aa-field">
                  <label for="cfg-salaryMaxK">最高月薪 (K)</label>
                  <input type="number" id="cfg-salaryMaxK" min="0" max="500" />
                </div>
                <div class="aa-field">
                  <label for="cfg-salaryMonthsMin">最低发薪月数（0/12不限）</label>
                  <input type="number" id="cfg-salaryMonthsMin" min="0" max="36" />
                </div>
              </div>
              <div class="aa-grid-2">
                <div class="aa-field">
                  <label for="cfg-salaryMode">区间匹配策略</label>
                  <select id="cfg-salaryMode">
                    <option value="overlap">区间有交集即通过（推荐，如 10-18K 匹配 8-15K）</option>
                    <option value="strict">严格落在区间内（下限≥最低 且 上限≤最高）</option>
                  </select>
                </div>
                <div class="aa-field" style="display:flex;align-items:flex-end;padding-bottom:6px;">
                  <label class="aa-check" style="margin:0;">
                    <input type="checkbox" id="cfg-skipNegotiable" />
                    <span>跳过“面议”及非月薪岗位</span>
                  </label>
                </div>
              </div>
            </div>
          </div>

          <!-- Tab 3: HR 与风控 -->
          <div class="aa-pane" data-pane="hr">
            <div class="aa-group">
              <div class="aa-group-title"><span>HR 活跃度筛选（多选）</span></div>
              <div class="aa-hint"><b>防封强烈推荐</b>：仅选「在线」或「不限」，完全使用列表自带数据、<b>0 次调用高危 detail.json</b>（杜绝 code:37）。仅当下方显式开启详情查询时，才会去查「刚刚活跃/今日活跃」等非在线标签。</div>
              <div class="aa-chip-list" id="aa-hr-chips"></div>
              <div style="margin-top:10px;">
                <label class="aa-check">
                  <input type="checkbox" id="cfg-allowDirectDetailApi" />
                  <span>允许调用详情接口查非在线 HR 活跃度（高风控风险，易触发 code:37，默认关闭）</span>
                </label>
                <label class="aa-check">
                  <input type="checkbox" id="cfg-hrStrictMode" />
                  <span>严格模式（缺少活跃标识时跳过）</span>
                </label>
                <label class="aa-check">
                  <input type="checkbox" id="cfg-requireCertBoss" />
                  <span>只投已通过职业认证的招聘者</span>
                </label>
                <label class="aa-check">
                  <input type="checkbox" id="cfg-excludeHeadhunters" />
                  <span>排除猎头岗位</span>
                </label>
                <label class="aa-check">
                  <input type="checkbox" id="cfg-dedupeByHr" />
                  <span>跨会话按招聘者持久化去重（避免重复打扰同一 HR）</span>
                </label>
              </div>
            </div>

            <div class="aa-group">
              <div class="aa-group-title">
                <span>防风控节奏与安全护栏（方案 B 节拍扣除引擎）</span>
                <div style="display:flex;gap:6px;flex-wrap:wrap;">
                  <button type="button" class="aa-mini-btn" data-preset="conservative">保守(80/日·~18个/10m)</button>
                  <button type="button" class="aa-mini-btn" data-preset="fastsafe">高效稳健(120/日·~36个/10m)</button>
                  <button type="button" class="aa-mini-btn" data-preset="turbo150">极速老号(150/日·~55个/10m)</button>
                </div>
              </div>
              <div class="aa-hint">采用单批次聊天窗保活复用 + 端到端节拍对齐（下方目标周期<b>已自动扣除聊天发送耗时</b>，不重复叠加死睡），兼顾 3.5 倍提速与平稳请求指纹。</div>
              <div class="aa-grid-2">
                <div class="aa-field">
                  <label for="cfg-hourlyCap">近 1 小时安全上限（建议 50~60）</label>
                  <input type="number" id="cfg-hourlyCap" min="5" max="150" />
                </div>
                <div class="aa-field">
                  <label for="cfg-maxScrollRounds">启动预滚动最大轮数（够配额即停）</label>
                  <input type="number" id="cfg-maxScrollRounds" min="1" max="20" />
                </div>
                <div class="aa-field">
                  <label for="cfg-delayMinSec">单岗目标总周期下限（秒，含聊天耗时）</label>
                  <input type="number" id="cfg-delayMinSec" min="4" max="120" step="1" />
                </div>
                <div class="aa-field">
                  <label for="cfg-delayMaxSec">单岗目标总周期上限（秒，含聊天耗时）</label>
                  <input type="number" id="cfg-delayMaxSec" min="4" max="180" step="1" />
                </div>
                <div class="aa-field">
                  <label for="cfg-microEveryMin">长歇触发频次下限（次）</label>
                  <input type="number" id="cfg-microEveryMin" min="2" max="100" />
                </div>
                <div class="aa-field">
                  <label for="cfg-microEveryMax">长歇触发频次上限（次）</label>
                  <input type="number" id="cfg-microEveryMax" min="2" max="200" />
                </div>
                <div class="aa-field">
                  <label for="cfg-microMinSec">随机长歇最小时长（秒）</label>
                  <input type="number" id="cfg-microMinSec" min="10" max="300" />
                </div>
                <div class="aa-field">
                  <label for="cfg-microMaxSec">随机长歇最大时长（秒）</label>
                  <input type="number" id="cfg-microMaxSec" min="10" max="600" />
                </div>
                <div class="aa-field">
                  <label for="cfg-activeHoursStart">安全活跃时段起（定时生效）</label>
                  <input type="time" id="cfg-activeHoursStart" />
                </div>
                <div class="aa-field">
                  <label for="cfg-activeHoursEnd">安全活跃时段止（禁深夜跑）</label>
                  <input type="time" id="cfg-activeHoursEnd" />
                </div>
              </div>
              <div class="aa-field">
                <label for="cfg-scheduleJitterMaxMin">定时启动随机抖动上限（分钟，0~45）</label>
                <input type="number" id="cfg-scheduleJitterMaxMin" min="0" max="45" />
              </div>
              <label class="aa-check">
                <input type="checkbox" id="cfg-blockContactInText" />
                <span>发送前硬拦截含手机号/微信号/QQ/邮箱/外链的文案（强烈建议保持开启）</span>
              </label>
              <label class="aa-check">
                <input type="checkbox" id="cfg-skipWeekends" />
                <span>周末自动跳过定时投递（模拟工作日求职节奏）</span>
              </label>
              <label class="aa-check">
                <input type="checkbox" id="cfg-dryRun" />
                <span>试运行模式（0网络请求、0页面改动，仅在日志输出命中与跳过结果）</span>
              </label>
            </div>
          </div>

          <!-- Tab 4: 定时与数据 -->
          <div class="aa-pane" data-pane="schedule">
            <div class="aa-group">
              <div class="aa-group-title"><span>定时分批与 150 每日硬上限</span></div>
              <label class="aa-check">
                <input type="checkbox" id="cfg-scheduleEnabled" />
                <span>启用定时分批自动触发（到点前请保持浏览器打开且已登录 BOSS 职位列表页）</span>
              </label>
              <div class="aa-grid-2">
                <div class="aa-field">
                  <label for="cfg-morningTime">上午批次启动时间</label>
                  <input type="time" id="cfg-morningTime" />
                </div>
                <div class="aa-field">
                  <label for="cfg-morningCap">上午批次上限</label>
                  <input type="number" id="cfg-morningCap" min="1" max="300" />
                </div>
                <div class="aa-field">
                  <label for="cfg-afternoonTime">下午批次启动时间</label>
                  <input type="time" id="cfg-afternoonTime" />
                </div>
                <div class="aa-field">
                  <label for="cfg-afternoonCap">下午批次上限</label>
                  <input type="number" id="cfg-afternoonCap" min="1" max="300" />
                </div>
              </div>
              <div class="aa-field">
                <label for="cfg-dailyCap">每日总硬上限（默认 150，后续智联适配也将共享此上限）</label>
                <input type="number" id="cfg-dailyCap" min="1" max="500" />
              </div>
            </div>

            <div class="aa-group">
              <div class="aa-group-title"><span>本地数据与日志管理</span></div>
              <div class="aa-hint" id="aa-data-summary">读取统计中…</div>
              <div style="display:flex;flex-wrap:wrap;gap:8px;">
                <button type="button" class="aa-mini-btn" id="aa-modal-export-csv">导出 CSV 投递日志</button>
                <button type="button" class="aa-mini-btn" id="aa-modal-export-json">导出 JSON 投递日志</button>
                <button type="button" class="aa-mini-btn danger" id="aa-clear-dedupe">清空投递去重库</button>
                <button type="button" class="aa-mini-btn danger" id="aa-clear-resume-sent">清空已发简历去重库</button>
                <button type="button" class="aa-mini-btn danger" id="aa-reset-today">重置今日计数</button>
              </div>
            </div>
          </div>
        </div>
        <div class="aa-dialog-footer">
          <button type="button" class="aa-btn" id="aa-modal-cancel">取消</button>
          <button type="button" class="aa-btn aa-btn-primary" id="aa-modal-save">保存配置</button>
        </div>
      </div>
    `;
    document.body.appendChild(modalEl);

    // Tab 切换
    modalEl.querySelectorAll(".aa-tab").forEach((tab) => {
      tab.addEventListener("click", () => {
        const target = tab.dataset.tab;
        modalEl.querySelectorAll(".aa-tab").forEach((t) => t.classList.toggle("active", t === tab));
        modalEl
          .querySelectorAll(".aa-pane")
          .forEach((p) => p.classList.toggle("active", p.dataset.pane === target));
      });
    });

    modalEl.querySelector("#aa-modal-close").addEventListener("click", closeSettingsModal);
    modalEl.querySelector("#aa-modal-cancel").addEventListener("click", closeSettingsModal);
    modalEl.addEventListener("click", (e) => {
      if (e.target === modalEl) closeSettingsModal();
    });

    modalEl.querySelector("#aa-add-greeting").addEventListener("click", () => {
      draftGreetings.push({ id: `g_${Date.now()}`, content: "" });
      renderGreetingsEditor();
    });

    const fileInput = modalEl.querySelector("#aa-resume-file-input");
    modalEl.querySelector("#aa-upload-resume-btn").addEventListener("click", () => {
      if (draftImageResumes.length >= LIMITS.MAX_IMAGE_RESUMES) {
        showToast(`最多上传 ${LIMITS.MAX_IMAGE_RESUMES} 张图片简历`, "warn");
        return;
      }
      const confirmed = modalEl.querySelector("#aa-confirm-no-contact");
      if (confirmed && !confirmed.checked) {
        showToast("请先勾选「我已确认图片中不含手机号、微信号、邮箱和二维码」再上传", "warn");
        return;
      }
      // 同步直接触发 fileInput.click()，避免 confirm() 消费掉浏览器 User Activation 导致无法弹出文件选择器
      fileInput.value = "";
      fileInput.click();
    });

    // 安全档位一键填充
    modalEl.querySelectorAll("[data-preset]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const preset = SAFETY_PRESETS && SAFETY_PRESETS[btn.dataset.preset];
        if (!preset) return;
        draftHrTags = [...preset.recruiterActivityStatus];
        renderHrChips();
        modalEl.querySelector("#cfg-allowDirectDetailApi").checked = Boolean(preset.allowDirectDetailApi);
        modalEl.querySelector("#cfg-morningCap").value = preset.schedule.morningCap;
        modalEl.querySelector("#cfg-afternoonCap").value = preset.schedule.afternoonCap;
        modalEl.querySelector("#cfg-dailyCap").value = preset.schedule.dailyCap;
        modalEl.querySelector("#cfg-delayMinSec").value = Math.round(preset.pacing.delayMinMs / 1000);
        modalEl.querySelector("#cfg-delayMaxSec").value = Math.round(preset.pacing.delayMaxMs / 1000);
        modalEl.querySelector("#cfg-microEveryMin").value = preset.pacing.microPauseEveryMin;
        modalEl.querySelector("#cfg-microEveryMax").value = preset.pacing.microPauseEveryMax;
        modalEl.querySelector("#cfg-microMinSec").value = Math.round(preset.pacing.microPauseMinMs / 1000);
        modalEl.querySelector("#cfg-microMaxSec").value = Math.round(preset.pacing.microPauseMaxMs / 1000);
        modalEl.querySelector("#cfg-hourlyCap").value = preset.safety.hourlyCap;
        modalEl.querySelector("#cfg-scheduleJitterMaxMin").value = preset.safety.scheduleJitterMaxMin;
        modalEl.querySelector("#cfg-maxScrollRounds").value = preset.safety.maxScrollRounds;
        modalEl.querySelector("#cfg-activeHoursStart").value = preset.safety.activeHoursStart;
        modalEl.querySelector("#cfg-activeHoursEnd").value = preset.safety.activeHoursEnd;
        modalEl.querySelector("#cfg-skipWeekends").checked = Boolean(preset.safety.skipWeekends);
        modalEl.querySelector("#cfg-blockContactInText").checked = Boolean(preset.safety.blockContactInText);
        showToast(`已填充「${preset.label}」，请点击右下角保存配置生效`, "info");
      });
    });

    fileInput.addEventListener("change", () => {
      const file = fileInput.files && fileInput.files[0];
      if (!file) return;
      const lower = file.name.toLowerCase();
      if (!/\.(jpg|jpeg|png)$/.test(lower)) {
        showToast("仅支持 JPG / JPEG / PNG 格式图片", "error");
        return;
      }
      if (file.size > LIMITS.MAX_IMAGE_SIZE_BYTES) {
        showToast(`图片超过 1MB（当前 ${(file.size / 1024 / 1024).toFixed(2)}MB），请先压缩`, "error");
        return;
      }
      if (draftImageResumes.some((r) => r.name === file.name)) {
        showToast("已存在同名图片简历", "warn");
        return;
      }
      const reader = new FileReader();
      reader.onload = (ev) => {
        draftImageResumes.push({
          id: `img_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
          name: file.name,
          mime: file.type || "image/jpeg",
          size: file.size,
          data: ev.target.result
        });
        const chk = modalEl.querySelector("#cfg-useAutoSendImageResume");
        const replyChk = modalEl.querySelector("#cfg-replyResumeEnabled");
        if (chk && (!replyChk || !replyChk.checked)) chk.checked = true;
        renderResumesEditor();
        showToast(`已添加图片简历：${file.name}`, "success");
      };
      reader.readAsDataURL(file);
    });

    modalEl.querySelector("#aa-modal-export-csv").addEventListener("click", () => exportLogs("csv"));
    modalEl.querySelector("#aa-modal-export-json").addEventListener("click", () => exportLogs("json"));
    modalEl.querySelector("#aa-clear-dedupe").addEventListener("click", async () => {
      if (!confirm("确认清空全部历史已投去重记录吗？清空后可能再次投递之前沟通过的岗位。")) return;
      const res = await safeSendMessage({ type: "CLEAR_APPLIED_KEYS" });
      if (!res) return;
      await refreshStatus();
      updateDataSummaryText();
      showToast("已清空历史去重库", "success");
    });
    modalEl.querySelector("#aa-clear-resume-sent").addEventListener("click", async () => {
      if (!confirm("确认清空「HR 已自动发过简历」防重记录吗？")) return;
      const res = await safeSendMessage({ type: "CLEAR_RESUME_SENT_KEYS" });
      if (!res) return;
      await refreshStatus();
      updateDataSummaryText();
      showToast("已清空已发简历去重记录", "success");
    });
    modalEl.querySelector("#aa-reset-today").addEventListener("click", async () => {
      if (!confirm("确认将今日上午/下午/总计配额计数清零吗？")) return;
      const res = await safeSendMessage({ type: "RESET_TODAY_STATS" });
      if (!res) return;
      await refreshStatus();
      updateDataSummaryText();
      showToast("今日配额计数已重置", "success");
    });

    modalEl.querySelector("#aa-modal-save").addEventListener("click", saveModalSettings);
  }

  let draftGreetings = [];
  let draftImageResumes = [];
  let draftHrTags = [];

  function renderGreetingsEditor() {
    const container = modalEl.querySelector("#aa-greetings-container");
    container.innerHTML = "";
    draftGreetings.forEach((item) => {
      const row = document.createElement("div");
      row.className = "aa-greeting-row";

      const textarea = document.createElement("textarea");
      textarea.placeholder = "输入一段打招呼 / 自我介绍文案…";
      textarea.value = item.content || "";
      textarea.addEventListener("input", () => {
        item.content = textarea.value;
      });

      const delBtn = document.createElement("button");
      delBtn.type = "button";
      delBtn.className = "aa-mini-btn danger";
      delBtn.textContent = "删除";
      delBtn.addEventListener("click", () => {
        if (draftGreetings.length <= 1) {
          showToast("至少保留一段自我介绍", "warn");
          return;
        }
        draftGreetings = draftGreetings.filter((g) => g.id !== item.id);
        renderGreetingsEditor();
      });

      row.append(textarea, delBtn);
      container.appendChild(row);
    });
  }

  function renderResumesEditor() {
    const container = modalEl.querySelector("#aa-resumes-container");
    container.innerHTML = "";
    if (!draftImageResumes.length) {
      const empty = document.createElement("div");
      empty.className = "aa-hint";
      empty.style.marginTop = "6px";
      empty.textContent = "暂未上传图片简历（最多 5 张，文件名包含岗位关键词如「Java开发简历.jpg」时将自动匹配）。";
      container.appendChild(empty);
      return;
    }

    draftImageResumes.forEach((resume) => {
      const row = document.createElement("div");
      row.className = "aa-resume-item";

      const img = document.createElement("img");
      img.className = "aa-resume-thumb";
      img.src = resume.data;
      img.alt = resume.name;

      const meta = document.createElement("div");
      meta.className = "aa-resume-meta";
      const nameEl = document.createElement("div");
      nameEl.className = "aa-resume-name";
      nameEl.textContent = resume.name;
      const sizeEl = document.createElement("div");
      sizeEl.className = "aa-resume-size";
      sizeEl.textContent = `${((resume.size || 0) / 1024).toFixed(1)} KB`;
      meta.append(nameEl, sizeEl);

      const delBtn = document.createElement("button");
      delBtn.type = "button";
      delBtn.className = "aa-mini-btn danger";
      delBtn.textContent = "删除";
      delBtn.addEventListener("click", () => {
        // 按唯一 ID 删除，彻底杜绝数组下标错位 Bug
        draftImageResumes = draftImageResumes.filter((r) => r.id !== resume.id);
        if (draftImageResumes.length === 0) {
          const chk = modalEl.querySelector("#cfg-useAutoSendImageResume");
          if (chk) chk.checked = false;
        }
        renderResumesEditor();
      });

      row.append(img, meta, delBtn);
      container.appendChild(row);
    });
  }

  function renderHrChips() {
    const container = modalEl.querySelector("#aa-hr-chips");
    container.innerHTML = "";
    HR_ACTIVITY_OPTIONS.forEach((tag) => {
      const chip = document.createElement("span");
      chip.className = `aa-chip ${draftHrTags.includes(tag) ? "selected" : ""}`;
      chip.textContent = tag;
      chip.addEventListener("click", () => {
        if (tag === "不限") {
          draftHrTags = ["不限"];
        } else {
          draftHrTags = draftHrTags.filter((t) => t !== "不限");
          if (draftHrTags.includes(tag)) {
            draftHrTags = draftHrTags.filter((t) => t !== tag);
          } else {
            draftHrTags.push(tag);
          }
          if (draftHrTags.length === 0) draftHrTags = ["不限"];
        }
        renderHrChips();
      });
      container.appendChild(chip);
    });
  }

  function updateDataSummaryText() {
    if (!modalEl) return;
    const el = modalEl.querySelector("#aa-data-summary");
    if (el) {
      el.textContent =
        `当前已缓存投递去重 ${metaCounts.appliedCount} 条，回复已处理简历去重 ${metaCounts.resumeSentCount} 人，` +
        `投递日志 ${metaCounts.logCount} 条，图片简历 ${draftImageResumes.length} 张。`;
    }
  }

  async function openSettingsModal() {
    await refreshStatus();
    buildModal();
    const c = currentConfig;

    draftGreetings = (c.greetingsList || []).map((g) => ({ ...g }));
    draftImageResumes = currentImageResumes.map((r) => ({ ...r }));
    draftHrTags = [...(c.recruiterActivityStatus || ["不限"])];

    modalEl.querySelector("#cfg-useAutoSendGreeting").checked = Boolean(c.useAutoSendGreeting);
    modalEl.querySelector("#cfg-useAutoSendImageResume").checked =
      Boolean(c.useAutoSendImageResume) && draftImageResumes.length > 0;
    modalEl.querySelector("#cfg-useAutoSendResume").checked = Boolean(c.useAutoSendResume);

    const rr = c.autoReplyResume || DEFAULT_CONFIG.autoReplyResume;
    modalEl.querySelector("#cfg-replyResumeEnabled").checked = Boolean(rr.enabled);
    modalEl.querySelector("#cfg-replyResumeMode").value = rr.mode || "attachment_first";
    modalEl.querySelector("#cfg-replyPeriodicMin").value = rr.periodicIntervalMin || 15;
    modalEl.querySelector("#cfg-replyPiggybackN").value = rr.piggybackEveryN || 3;
    modalEl.querySelector("#cfg-replyMaxPerScan").value = rr.maxProcessPerScan || 5;
    modalEl.querySelector("#cfg-replyAutoAgreeCard").checked = Boolean(rr.autoAgreeRequestCard);
    modalEl.querySelector("#cfg-replySkipNegative").checked = Boolean(rr.skipNegativeReply);
    modalEl.querySelector("#cfg-replyPeriodicEnabled").checked = Boolean(rr.periodicScanEnabled);

    modalEl.querySelector("#cfg-jobInclude").value = (c.jobInclude || []).join(", ");
    modalEl.querySelector("#cfg-jobExclude").value = (c.jobExclude || []).join(", ");
    modalEl.querySelector("#cfg-locInclude").value = (c.locInclude || []).join(", ");
    modalEl.querySelector("#cfg-locExclude").value = (c.locExclude || []).join(", ");
    modalEl.querySelector("#cfg-companyBlacklist").value = (c.companyBlacklist || []).join("\n");

    modalEl.querySelector("#cfg-salaryMinK").value = c.salaryMinK === "" ? "" : c.salaryMinK;
    modalEl.querySelector("#cfg-salaryMaxK").value = c.salaryMaxK === "" ? "" : c.salaryMaxK;
    modalEl.querySelector("#cfg-salaryMonthsMin").value = c.salaryMonthsMin || 0;
    modalEl.querySelector("#cfg-salaryMode").value = c.salaryMode || "overlap";
    modalEl.querySelector("#cfg-skipNegotiable").checked = Boolean(c.skipNegotiable);

    modalEl.querySelector("#cfg-allowDirectDetailApi").checked = Boolean(c.allowDirectDetailApi);
    modalEl.querySelector("#cfg-hrStrictMode").checked = Boolean(c.hrStrictMode);
    modalEl.querySelector("#cfg-requireCertBoss").checked = Boolean(c.requireCertBoss);
    modalEl.querySelector("#cfg-excludeHeadhunters").checked = Boolean(c.excludeHeadhunters);
    modalEl.querySelector("#cfg-dedupeByHr").checked = Boolean(c.dedupeByHr);

    modalEl.querySelector("#cfg-delayMinSec").value = Math.round(c.pacing.delayMinMs / 1000);
    modalEl.querySelector("#cfg-delayMaxSec").value = Math.round(c.pacing.delayMaxMs / 1000);
    modalEl.querySelector("#cfg-microEveryMin").value = c.pacing.microPauseEveryMin;
    modalEl.querySelector("#cfg-microEveryMax").value = c.pacing.microPauseEveryMax;
    modalEl.querySelector("#cfg-microMinSec").value = Math.round(c.pacing.microPauseMinMs / 1000);
    modalEl.querySelector("#cfg-microMaxSec").value = Math.round(c.pacing.microPauseMaxMs / 1000);
    modalEl.querySelector("#cfg-hourlyCap").value = c.safety.hourlyCap;
    modalEl.querySelector("#cfg-maxScrollRounds").value = c.safety.maxScrollRounds;
    modalEl.querySelector("#cfg-activeHoursStart").value = c.safety.activeHoursStart;
    modalEl.querySelector("#cfg-activeHoursEnd").value = c.safety.activeHoursEnd;
    modalEl.querySelector("#cfg-scheduleJitterMaxMin").value = c.safety.scheduleJitterMaxMin;
    modalEl.querySelector("#cfg-blockContactInText").checked = Boolean(c.safety.blockContactInText);
    modalEl.querySelector("#cfg-skipWeekends").checked = Boolean(c.safety.skipWeekends);
    modalEl.querySelector("#cfg-dryRun").checked = Boolean(c.dryRun);

    modalEl.querySelector("#cfg-scheduleEnabled").checked = Boolean(c.schedule.enabled);
    modalEl.querySelector("#cfg-morningTime").value = c.schedule.morningTime;
    modalEl.querySelector("#cfg-morningCap").value = c.schedule.morningCap;
    modalEl.querySelector("#cfg-afternoonTime").value = c.schedule.afternoonTime;
    modalEl.querySelector("#cfg-afternoonCap").value = c.schedule.afternoonCap;
    modalEl.querySelector("#cfg-dailyCap").value = c.schedule.dailyCap;

    renderGreetingsEditor();
    renderResumesEditor();
    renderHrChips();
    updateDataSummaryText();

    modalEl.style.display = "flex";
  }

  function closeSettingsModal() {
    if (modalEl) modalEl.style.display = "none";
  }

  function splitComma(val) {
    return String(val || "")
      .split(/[,，]/)
      .map((s) => s.trim())
      .filter(Boolean);
  }

  function splitLines(val) {
    return String(val || "")
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean);
  }

  async function saveModalSettings() {
    const validGreetings = draftGreetings
      .map((g) => ({ id: g.id, content: String(g.content || "").trim() }))
      .filter((g) => g.content.length > 0);
    const useGreeting = modalEl.querySelector("#cfg-useAutoSendGreeting").checked;
    const blockContact = modalEl.querySelector("#cfg-blockContactInText").checked;
    if (useGreeting && validGreetings.length === 0) {
      showToast("开启自动发送自我介绍时，请至少填写一条有效文案", "warn");
      return;
    }
    if (useGreeting && blockContact) {
      for (let i = 0; i < validGreetings.length; i++) {
        const scan = Rules.scanSensitiveContact(validGreetings[i].content);
        if (scan.blocked) {
          showToast(`第 ${i + 1} 段自我介绍包含高危敏感词（${scan.hits.join("、")}），请移除后再保存`, "error");
          return;
        }
      }
    }

    const useImage = modalEl.querySelector("#cfg-useAutoSendImageResume").checked;
    if (useImage && draftImageResumes.length === 0) {
      showToast("请先上传至少一张图片简历，或关闭首投自动发送图片简历开关", "warn");
      return;
    }

    const replyEnabled = modalEl.querySelector("#cfg-replyResumeEnabled").checked;
    const replyMode = modalEl.querySelector("#cfg-replyResumeMode").value;
    if (replyEnabled && replyMode === "image_only" && draftImageResumes.length === 0) {
      showToast("回复发简历选了「仅发图片简历」，请先上传至少一张图片简历", "warn");
      return;
    }

    const rawMinK = modalEl.querySelector("#cfg-salaryMinK").value.trim();
    const rawMaxK = modalEl.querySelector("#cfg-salaryMaxK").value.trim();

    const nextConfig = {
      ...currentConfig,
      allowDirectDetailApi: modalEl.querySelector("#cfg-allowDirectDetailApi").checked,
      useAutoSendGreeting: useGreeting,
      useAutoSendImageResume: useImage,
      useAutoSendResume: modalEl.querySelector("#cfg-useAutoSendResume").checked,
      greetingsList: validGreetings,

      autoReplyResume: {
        enabled: replyEnabled,
        mode: replyMode,
        autoAgreeRequestCard: modalEl.querySelector("#cfg-replyAutoAgreeCard").checked,
        skipNegativeReply: modalEl.querySelector("#cfg-replySkipNegative").checked,
        piggybackEveryN: Number(modalEl.querySelector("#cfg-replyPiggybackN").value) || 3,
        periodicScanEnabled: modalEl.querySelector("#cfg-replyPeriodicEnabled").checked,
        periodicIntervalMin: Number(modalEl.querySelector("#cfg-replyPeriodicMin").value) || 15,
        maxProcessPerScan: Number(modalEl.querySelector("#cfg-replyMaxPerScan").value) || 5
      },

      jobInclude: splitComma(modalEl.querySelector("#cfg-jobInclude").value),
      jobExclude: splitComma(modalEl.querySelector("#cfg-jobExclude").value),
      locInclude: splitComma(modalEl.querySelector("#cfg-locInclude").value),
      locExclude: splitComma(modalEl.querySelector("#cfg-locExclude").value),
      companyBlacklist: splitLines(modalEl.querySelector("#cfg-companyBlacklist").value),

      salaryMinK: rawMinK === "" ? "" : Number(rawMinK),
      salaryMaxK: rawMaxK === "" ? "" : Number(rawMaxK),
      salaryMonthsMin: Number(modalEl.querySelector("#cfg-salaryMonthsMin").value) || 0,
      salaryMode: modalEl.querySelector("#cfg-salaryMode").value,
      skipNegotiable: modalEl.querySelector("#cfg-skipNegotiable").checked,

      recruiterActivityStatus: [...draftHrTags],
      hrStrictMode: modalEl.querySelector("#cfg-hrStrictMode").checked,
      requireCertBoss: modalEl.querySelector("#cfg-requireCertBoss").checked,
      excludeHeadhunters: modalEl.querySelector("#cfg-excludeHeadhunters").checked,
      dedupeByHr: modalEl.querySelector("#cfg-dedupeByHr").checked,

      pacing: {
        ...currentConfig.pacing,
        delayMinMs: Math.round((Number(modalEl.querySelector("#cfg-delayMinSec").value) || 11) * 1000),
        delayMaxMs: Math.round((Number(modalEl.querySelector("#cfg-delayMaxSec").value) || 18) * 1000),
        microPauseEveryMin: Number(modalEl.querySelector("#cfg-microEveryMin").value) || 10,
        microPauseEveryMax: Number(modalEl.querySelector("#cfg-microEveryMax").value) || 14,
        microPauseMinMs: Math.round((Number(modalEl.querySelector("#cfg-microMinSec").value) || 18) * 1000),
        microPauseMaxMs: Math.round((Number(modalEl.querySelector("#cfg-microMaxSec").value) || 32) * 1000)
      },

      safety: {
        ...currentConfig.safety,
        hourlyCap: Number(modalEl.querySelector("#cfg-hourlyCap").value) || 60,
        maxScrollRounds: Number(modalEl.querySelector("#cfg-maxScrollRounds").value) || 4,
        activeHoursStart: modalEl.querySelector("#cfg-activeHoursStart").value || "08:30",
        activeHoursEnd: modalEl.querySelector("#cfg-activeHoursEnd").value || "21:30",
        scheduleJitterMaxMin: Math.max(0, Number(modalEl.querySelector("#cfg-scheduleJitterMaxMin").value) || 0),
        blockContactInText: blockContact,
        skipWeekends: modalEl.querySelector("#cfg-skipWeekends").checked
      },

      dryRun: modalEl.querySelector("#cfg-dryRun").checked,

      schedule: {
        enabled: modalEl.querySelector("#cfg-scheduleEnabled").checked,
        morningTime: modalEl.querySelector("#cfg-morningTime").value || "10:30",
        morningCap: Number(modalEl.querySelector("#cfg-morningCap").value) || 75,
        afternoonTime: modalEl.querySelector("#cfg-afternoonTime").value || "14:30",
        afternoonCap: Number(modalEl.querySelector("#cfg-afternoonCap").value) || 75,
        dailyCap: Number(modalEl.querySelector("#cfg-dailyCap").value) || 150
      }
    };

    const [cfgRes, imgRes] = await Promise.all([
      safeSendMessage({ type: "SAVE_CONFIG", config: nextConfig }),
      safeSendMessage({ type: "SAVE_IMAGE_RESUMES", imageResumes: draftImageResumes })
    ]);
    if (!cfgRes) return;

    if (cfgRes && cfgRes.ok) currentConfig = cfgRes.config;
    if (imgRes && imgRes.ok) currentImageResumes = imgRes.imageResumes;

    renderPanelState();
    closeSettingsModal();
    showToast("配置与简历已保存，定时闹钟已同步更新", "success");
  }

  function mountIfNeeded() {
    if (!isJobsPage()) {
      if (panelEl) panelEl.style.display = "none";
      if (miniBtnEl) miniBtnEl.style.display = "none";
      return;
    }
    injectStyles();
    buildPanel();
    if (panelEl && miniBtnEl && miniBtnEl.style.display !== "flex") {
      panelEl.style.display = "flex";
    }
    refreshStatus();
  }

  Runner.subscribe((event, payload) => {
    if (event === "log") {
      appendLogDom(payload);
    } else if (event === "logs_cleared") {
      const box = panelEl && panelEl.querySelector("#aa-log-box");
      if (box) box.innerHTML = "";
    } else if (event === "config_updated" && payload) {
      currentConfig = payload;
      renderPanelState();
    } else if (event === "stats_updated" && payload) {
      if (payload.stats) currentStats = payload.stats;
      else currentStats = payload;
      if (payload.hourlyUsed !== undefined) currentHourlyUsed = Number(payload.hourlyUsed) || 0;
      renderPanelState();
    } else if (event === "run_state_updated" && payload) {
      currentRunState = payload;
      renderPanelState();
    } else if (event === "reply_resume_updated" && payload) {
      if (payload.resumeSentCount !== undefined) {
        metaCounts.resumeSentCount = Number(payload.resumeSentCount) || 0;
      }
      renderPanelState();
    } else if (event === "state") {
      refreshStatus();
    }
  });

  function boot() {
    mountIfNeeded();
    let lastHref = location.href;
    const timer = setInterval(() => {
      try {
        if (!chrome.runtime || !chrome.runtime.id) {
          clearInterval(timer);
          return;
        }
        if (location.href !== lastHref) {
          lastHref = location.href;
          mountIfNeeded();
        }
      } catch (_) {
        clearInterval(timer);
      }
    }, 1000);
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", boot);
  } else {
    boot();
  }
})(window);
