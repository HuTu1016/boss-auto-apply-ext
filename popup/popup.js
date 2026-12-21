(function () {
  "use strict";

  const { Rules } = window.AutoApply;
  const BOSS_JOBS_URL = "https://www.zhipin.com/web/geek/jobs";

  const els = {
    statusText: document.getElementById("statusText"),
    statusBadge: document.getElementById("statusBadge"),
    alertBox: document.getElementById("alertBox"),
    alertText: document.getElementById("alertText"),
    unlockRiskBtn: document.getElementById("unlockRiskBtn"),
    morningLabel: document.getElementById("morningLabel"),
    afternoonLabel: document.getElementById("afternoonLabel"),
    morningCount: document.getElementById("morningCount"),
    afternoonCount: document.getElementById("afternoonCount"),
    totalCount: document.getElementById("totalCount"),
    hourlySummary: document.getElementById("hourlySummary"),
    scheduleSummary: document.getElementById("scheduleSummary"),
    chatSummary: document.getElementById("chatSummary"),
    replyResumeSummary: document.getElementById("replyResumeSummary"),
    metaSummary: document.getElementById("metaSummary"),
    dryRunToggle: document.getElementById("dryRunToggle"),
    toggleRunBtn: document.getElementById("toggleRunBtn"),
    scanRepliesBtn: document.getElementById("scanRepliesBtn"),
    openJobsBtn: document.getElementById("openJobsBtn"),
    exportCsvBtn: document.getElementById("exportCsvBtn"),
    exportJsonBtn: document.getElementById("exportJsonBtn")
  };

  let state = null;

  function downloadFile(filename, content, mime) {
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function render() {
    if (!state) return;
    const {
      config,
      stats,
      hourlyUsed,
      runState,
      appliedCount,
      logCount,
      imageResumeCount,
      resumeSentCount
    } = state;

    els.statusText.textContent = runState.statusText || "待机中";
    if (runState.riskLocked || runState.alert) {
      els.statusBadge.textContent = runState.riskLocked ? "风控锁定" : "告警";
      els.statusBadge.className = "badge error";
      els.alertText.textContent = runState.alert || "已触发风控熔断锁定，请先人工确认页面正常再解锁";
      els.unlockRiskBtn.classList.toggle("hidden", !runState.riskLocked);
      els.alertBox.classList.remove("hidden");
    } else if (runState.running) {
      els.statusBadge.textContent = config.dryRun ? "试运行" : "投递中";
      els.statusBadge.className = `badge ${config.dryRun ? "dryrun" : "running"}`;
      els.alertBox.classList.add("hidden");
    } else {
      els.statusBadge.textContent = "待机";
      els.statusBadge.className = "badge idle";
      els.alertBox.classList.add("hidden");
    }

    els.morningLabel.textContent = `上午 (${config.schedule.morningTime})`;
    els.afternoonLabel.textContent = `下午 (${config.schedule.afternoonTime})`;
    els.morningCount.textContent = `${stats.morning} / ${config.schedule.morningCap}`;
    els.afternoonCount.textContent = `${stats.afternoon} / ${config.schedule.afternoonCap}`;
    els.totalCount.textContent = `${stats.total} / ${config.schedule.dailyCap}`;
    els.hourlySummary.textContent = `${hourlyUsed || 0} / ${config.safety.hourlyCap}`;

    const jitterTxt = config.safety.scheduleJitterMaxMin > 0 ? `(+0~${config.safety.scheduleJitterMaxMin}m)` : "";
    els.scheduleSummary.textContent = config.schedule.enabled
      ? `${config.schedule.morningTime} & ${config.schedule.afternoonTime}${jitterTxt}`
      : "已关闭";

    const chatItems = [];
    if (config.useAutoSendGreeting) chatItems.push(`自我介绍(${config.greetingsList.length}段)`);
    if (config.useAutoSendImageResume) chatItems.push(`图片(${imageResumeCount}张)`);
    if (config.useAutoSendResume) chatItems.push("附件简历");
    els.chatSummary.textContent = chatItems.length ? chatItems.join(" + ") : "关闭";

    const rr = config.autoReplyResume || {};
    els.replyResumeSummary.textContent = rr.enabled
      ? `开启 (已处理 ${resumeSentCount || 0} 人)`
      : "已关闭";

    els.metaSummary.textContent = `${appliedCount || 0} 条 / ${logCount || 0} 条`;
    els.dryRunToggle.checked = Boolean(config.dryRun);

    if (runState.running) {
      els.toggleRunBtn.textContent = "停止运行";
      els.toggleRunBtn.className = "btn danger";
    } else {
      els.toggleRunBtn.textContent = config.dryRun ? "开始试运行" : "开始正式投递";
      els.toggleRunBtn.className = "btn primary";
    }
  }

  async function refresh() {
    const resp = await chrome.runtime.sendMessage({ type: "GET_STATUS" });
    if (resp && resp.ok) {
      state = resp;
      render();
    }
  }

  els.dryRunToggle.addEventListener("change", async () => {
    if (!state) return;
    const nextConfig = { ...state.config, dryRun: els.dryRunToggle.checked };
    await chrome.runtime.sendMessage({ type: "SAVE_CONFIG", config: nextConfig });
    await refresh();
  });

  els.unlockRiskBtn.addEventListener("click", async () => {
    await chrome.runtime.sendMessage({ type: "CLEAR_RISK_LOCK" });
    await refresh();
  });

  els.toggleRunBtn.addEventListener("click", async () => {
    if (!state) return;
    if (state.runState.running) {
      await chrome.runtime.sendMessage({ type: "MANUAL_STOP", reason: "已从弹窗手动暂停" });
    } else {
      const res = await chrome.runtime.sendMessage({ type: "MANUAL_START" });
      if (res && !res.ok && res.reason) {
        els.alertText.textContent = res.reason;
        els.unlockRiskBtn.classList.toggle("hidden", !res.riskLocked);
        els.alertBox.classList.remove("hidden");
      }
    }
    await refresh();
  });

  els.scanRepliesBtn.addEventListener("click", async () => {
    els.scanRepliesBtn.disabled = true;
    els.scanRepliesBtn.textContent = "巡检中…";
    try {
      const res = await chrome.runtime.sendMessage({
        type: "SCAN_REPLIES_NOW",
        triggerSource: "manual"
      });
      await refresh();
      if (res && res.ok) {
        const prefix = res.dryRun ? "[试运行] " : "";
        els.statusText.textContent = `${prefix}扫描候选 ${res.unreadFound || 0} 人，发送 ${res.sentCount || 0} 份简历`;
      } else if (res && res.reason) {
        els.alertText.textContent = res.reason;
        els.alertBox.classList.remove("hidden");
      }
    } finally {
      els.scanRepliesBtn.disabled = false;
      els.scanRepliesBtn.textContent = "巡检回复发简历";
    }
  });

  els.openJobsBtn.addEventListener("click", async () => {
    const tabs = await chrome.tabs.query({ url: `${BOSS_JOBS_URL}*` });
    if (tabs.length > 0 && tabs[0].id) {
      await chrome.tabs.update(tabs[0].id, { active: true });
      if (tabs[0].windowId) {
        await chrome.windows.update(tabs[0].windowId, { focused: true });
      }
    } else {
      await chrome.tabs.create({ url: BOSS_JOBS_URL });
    }
    window.close();
  });

  els.exportCsvBtn.addEventListener("click", async () => {
    const resp = await chrome.runtime.sendMessage({ type: "EXPORT_LOGS" });
    const logs = (resp && resp.logs) || [];
    const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-");
    downloadFile(`boss-apply-logs-${stamp}.csv`, Rules.buildCsv(logs), "text/csv;charset=utf-8");
  });

  els.exportJsonBtn.addEventListener("click", async () => {
    const resp = await chrome.runtime.sendMessage({ type: "EXPORT_LOGS" });
    const logs = (resp && resp.logs) || [];
    const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-");
    downloadFile(
      `boss-apply-logs-${stamp}.json`,
      JSON.stringify(logs, null, 2),
      "application/json;charset=utf-8"
    );
  });

  refresh();
})();
