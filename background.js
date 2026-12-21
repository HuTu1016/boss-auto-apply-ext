importScripts("shared/defaults.js", "shared/rules.js");

const { STORAGE_KEYS, LIMITS, DEFAULT_CONFIG, Rules } = self.AutoApply;

const ALARM_MORNING = "auto_apply_batch_morning";
const ALARM_AFTERNOON = "auto_apply_batch_afternoon";
const ALARM_REPLY_CHECK = "auto_apply_reply_check";
const BOSS_JOBS_URL_PATTERN = "https://www.zhipin.com/web/geek/jobs*";
const BOSS_CHAT_PAGE_URL = "https://www.zhipin.com/web/geek/chat";

// 批次级保活复用聊天窗口状态（消除每个岗位开关窗 4~5s 的冷启动与 WebSocket 反复重连）
let reusableChat = { windowId: null, tabId: null };
let activeChatTabId = null;
const chatTaskStore = new Map();
let chatTaskSeq = 0;

function cleanupOldChatTasks() {
  const now = Date.now();
  for (const [id, entry] of chatTaskStore.entries()) {
    if (entry.done && now - (entry.updatedAt || 0) > 5 * 60 * 1000) {
      chatTaskStore.delete(id);
    }
  }
}

// MV3 Service Worker 保活：在执行长耗时异步任务期间定期调用轻量 Chrome API，避免 30s 空闲被浏览器终止
function startKeepAlive() {
  const timer = setInterval(() => {
    try {
      chrome.runtime.getPlatformInfo(() => {
        void chrome.runtime.lastError;
      });
    } catch (_) {}
  }, 20000);
  return () => clearInterval(timer);
}

function isRiskRedirectUrl(url) {
  return /\/web\/(user|passport)\/|verify\.html|verify-slider/i.test(String(url || ""));
}

// 状态与配额串行锁
let opQueue = Promise.resolve();
function withLock(fn) {
  const next = opQueue.then(fn, fn);
  opQueue = next.catch(() => {});
  return next;
}

// 聊天窗口操作互斥锁（防止顺路发消息与手动/定时巡检同时操作同一聊天窗口）
let chatQueue = Promise.resolve();
function withChatLock(fn) {
  const next = chatQueue.then(fn, fn);
  chatQueue = next.catch(() => {});
  return next;
}

async function getConfig() {
  const res = await chrome.storage.local.get(STORAGE_KEYS.CONFIG);
  return Rules.mergeConfig(res[STORAGE_KEYS.CONFIG]);
}

async function saveConfig(rawConfig) {
  const merged = Rules.mergeConfig(rawConfig);
  await chrome.storage.local.set({ [STORAGE_KEYS.CONFIG]: merged });
  await syncAlarms(merged);
  await broadcastToBossJobsTabs({ type: "CONFIG_UPDATED", config: merged });
  return merged;
}

async function getImageResumes() {
  const res = await chrome.storage.local.get(STORAGE_KEYS.IMAGE_RESUMES);
  return Array.isArray(res[STORAGE_KEYS.IMAGE_RESUMES]) ? res[STORAGE_KEYS.IMAGE_RESUMES] : [];
}

async function saveImageResumes(list) {
  const safeList = Array.isArray(list) ? list.slice(0, LIMITS.MAX_IMAGE_RESUMES) : [];
  await chrome.storage.local.set({ [STORAGE_KEYS.IMAGE_RESUMES]: safeList });
  return safeList;
}

async function getApplyLogs() {
  const res = await chrome.storage.local.get(STORAGE_KEYS.APPLY_LOGS);
  return Array.isArray(res[STORAGE_KEYS.APPLY_LOGS]) ? res[STORAGE_KEYS.APPLY_LOGS] : [];
}

async function getHourlyUsed() {
  const logs = await getApplyLogs();
  return Rules.computeHourlyUsed(logs);
}

async function getTodayStats() {
  const today = Rules.getTodayStr();
  const res = await chrome.storage.local.get(STORAGE_KEYS.DAILY_STATS);
  const existing = res[STORAGE_KEYS.DAILY_STATS];
  if (existing && existing.date === today) {
    return {
      date: today,
      morning: Number(existing.morning) || 0,
      afternoon: Number(existing.afternoon) || 0,
      total: Number(existing.total) || 0
    };
  }
  const fresh = { date: today, morning: 0, afternoon: 0, total: 0 };
  await chrome.storage.local.set({ [STORAGE_KEYS.DAILY_STATS]: fresh });
  return fresh;
}

async function getRunState() {
  const res = await chrome.storage.local.get(STORAGE_KEYS.RUN_STATE);
  return (
    res[STORAGE_KEYS.RUN_STATE] || {
      running: false,
      activeBatch: "morning",
      activeTabId: null,
      dryRun: true,
      riskLocked: false,
      statusText: "待机中",
      alert: "",
      updatedAt: Date.now()
    }
  );
}

async function setRunState(patch) {
  const prev = await getRunState();
  const next = { ...prev, ...patch, updatedAt: Date.now() };
  await chrome.storage.local.set({ [STORAGE_KEYS.RUN_STATE]: next });

  if (next.riskLocked || next.alert) {
    await chrome.action.setBadgeText({ text: "!" });
    await chrome.action.setBadgeBackgroundColor({ color: "#dc2626" });
  } else if (next.running) {
    await chrome.action.setBadgeText({ text: next.dryRun ? "DRY" : "ON" });
    await chrome.action.setBadgeBackgroundColor({ color: next.dryRun ? "#2563eb" : "#16a34a" });
  } else {
    await chrome.action.setBadgeText({ text: "" });
  }

  await broadcastToBossJobsTabs({ type: "RUN_STATE_UPDATED", runState: next });
  return next;
}

async function scheduleReplyCheckAlarm(configArg) {
  const config = configArg || (await getConfig());
  await chrome.alarms.clear(ALARM_REPLY_CHECK);
  if (!config.autoReplyResume || !config.autoReplyResume.enabled || !config.autoReplyResume.periodicScanEnabled) {
    return;
  }
  const baseMin = Math.max(5, Number(config.autoReplyResume.periodicIntervalMin) || 15);
  // 叠加 0 ~ 3 分钟随机抖动，避免机械等间隔轮询特征
  const jitterMs = Math.floor(Math.random() * 3 * 60 * 1000);
  chrome.alarms.create(ALARM_REPLY_CHECK, {
    when: Date.now() + baseMin * 60 * 1000 + jitterMs
  });
}

async function syncAlarms(configArg) {
  const config = configArg || (await getConfig());
  await chrome.alarms.clear(ALARM_MORNING);
  await chrome.alarms.clear(ALARM_AFTERNOON);

  if (config.schedule.enabled) {
    const jitterMin = (config.safety && config.safety.scheduleJitterMaxMin) || 0;
    chrome.alarms.create(ALARM_MORNING, {
      when: Rules.nextTriggerTimestamp(config.schedule.morningTime, new Date(), jitterMin)
    });
    chrome.alarms.create(ALARM_AFTERNOON, {
      when: Rules.nextTriggerTimestamp(config.schedule.afternoonTime, new Date(), jitterMin)
    });
  }

  await scheduleReplyCheckAlarm(config);
}

async function getAlarmSummary() {
  const [m, a, r] = await Promise.all([
    chrome.alarms.get(ALARM_MORNING),
    chrome.alarms.get(ALARM_AFTERNOON),
    chrome.alarms.get(ALARM_REPLY_CHECK)
  ]);
  return {
    morningScheduledTime: m ? m.scheduledTime : null,
    afternoonScheduledTime: a ? a.scheduledTime : null,
    replyCheckScheduledTime: r ? r.scheduledTime : null
  };
}

async function broadcastToBossJobsTabs(message) {
  try {
    const tabs = await chrome.tabs.query({ url: BOSS_JOBS_URL_PATTERN });
    await Promise.all(
      tabs.map((tab) =>
        tab.id ? chrome.tabs.sendMessage(tab.id, message).catch(() => {}) : Promise.resolve()
      )
    );
  } catch (_) {}
}

async function findTargetBossTab(preferredTabId) {
  if (preferredTabId) {
    try {
      const tab = await chrome.tabs.get(preferredTabId);
      if (tab && tab.url && tab.url.startsWith("https://www.zhipin.com/web/geek/jobs")) {
        return tab;
      }
    } catch (_) {}
  }
  const tabs = await chrome.tabs.query({ url: BOSS_JOBS_URL_PATTERN });
  if (!tabs.length) return null;
  const activeTab = tabs.find((t) => t.active);
  return activeTab || tabs[0];
}

// ================================ 批次保活复用聊天窗口池 ================================

async function closeReusableChatWindow() {
  const winId = reusableChat.windowId;
  reusableChat = { windowId: null, tabId: null };
  activeChatTabId = null;
  if (winId != null) {
    await chrome.windows.remove(winId).catch(() => {});
  }
}

async function waitForChatPage(tabId, timeoutMs = 18000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const tab = await chrome.tabs.get(tabId);
      if (tab && isRiskRedirectUrl(tab.url)) {
        return { ready: false, riskDetected: true, reason: "聊天窗口跳转至安全验证/登录页 (verify.html)" };
      }
      const pong = await chrome.tabs.sendMessage(tabId, { type: "CHAT_PING" });
      if (pong && pong.ok) return { ready: true, riskDetected: false };
    } catch (_) {}
    await Rules.sleep(250);
  }
  return { ready: false, riskDetected: true, reason: "聊天页超时未就绪（可能未登录或触发安全验证）" };
}

function sendChatMessageWithTimeout(tabId, payload, timeoutMs = 90000) {
  return Promise.race([
    chrome.tabs.sendMessage(tabId, payload).catch((e) => ({ ok: false, error: e.message || "消息发送失败" })),
    Rules.sleep(timeoutMs).then(() => ({ ok: false, error: "聊天任务超时(90s)" }))
  ]);
}

async function ensureReusableChatWindow() {
  if (reusableChat.tabId != null && reusableChat.windowId != null) {
    try {
      const tab = await chrome.tabs.get(reusableChat.tabId);
      if (tab && isRiskRedirectUrl(tab.url)) {
        return { ok: false, riskDetected: true, error: "聊天窗口处于安全验证/登录页" };
      }
      if (tab && tab.url && tab.url.startsWith(BOSS_CHAT_PAGE_URL)) {
        await chrome.windows.update(reusableChat.windowId, { focused: true }).catch(() => {});
        const ping = await sendChatMessageWithTimeout(reusableChat.tabId, { type: "CHAT_PING" }, 2000);
        if (ping && ping.ok) {
          activeChatTabId = reusableChat.tabId;
          return {
            ok: true,
            windowId: reusableChat.windowId,
            tabId: reusableChat.tabId,
            reused: true
          };
        }
      }
    } catch (_) {
      // 旧窗口已被关闭或失效，准备重建
    }
    await closeReusableChatWindow();
  }

  let win;
  try {
    win = await chrome.windows.create({
      url: BOSS_CHAT_PAGE_URL,
      focused: true,
      width: 1180,
      height: 780,
      top: 20,
      left: 20
    });
  } catch (e) {
    return { ok: false, error: `创建聊天窗口失败(${e.message || ""})` };
  }

  const tab = win && win.tabs && win.tabs[0];
  if (!tab || !tab.id) {
    if (win && win.id) await chrome.windows.remove(win.id).catch(() => {});
    return { ok: false, error: "聊天窗口标签页创建失败" };
  }

  reusableChat = { windowId: win.id, tabId: tab.id };
  activeChatTabId = tab.id;

  const waitRes = await waitForChatPage(tab.id, 18000);
  if (!waitRes.ready) {
    await closeReusableChatWindow();
    return {
      ok: false,
      error: waitRes.reason || "聊天页未就绪",
      riskDetected: Boolean(waitRes.riskDetected)
    };
  }

  return { ok: true, windowId: win.id, tabId: tab.id, reused: false };
}

async function runChatBatch(item) {
  return withChatLock(async () => {
    const winRes = await ensureReusableChatWindow();
    if (!winRes.ok) {
      return {
        success: false,
        error: winRes.error || "聊天窗口不可用",
        riskDetected: Boolean(winRes.riskDetected)
      };
    }

    const batchPayload = {
      type: "DO_CHAT_BATCH",
      tasks: Array.isArray(item.tasks) ? item.tasks : [],
      bossName: item.bossName || "",
      brandName: item.brandName || "",
      jobName: item.jobName || "",
      renderedGreetings: Array.isArray(item.renderedGreetings) ? item.renderedGreetings : null,
      fastLookupMs: winRes.reused ? 1800 : 10000
    };

    let res = await sendChatMessageWithTimeout(winRes.tabId, batchPayload, 90000);

    // 若复用已有窗口时 BOSS 前端未通过 WS 实时推送出刚添加的新联系人，执行一次同窗口缓存刷新兜底（免销毁重建窗口）
    if (winRes.reused && res && res.sessionNotFound && !res.riskDetected) {
      try {
        await chrome.tabs.reload(winRes.tabId);
        const waitAfterReload = await waitForChatPage(winRes.tabId, 15000);
        if (!waitAfterReload.ready) {
          return {
            success: false,
            error: waitAfterReload.reason || "刷新聊天页未就绪",
            riskDetected: Boolean(waitAfterReload.riskDetected)
          };
        }
        await chrome.windows.update(winRes.windowId, { focused: true }).catch(() => {});
        res = await sendChatMessageWithTimeout(
          winRes.tabId,
          { ...batchPayload, fastLookupMs: 9000 },
          90000
        );
      } catch (e) {
        return { success: false, error: `刷新聊天页异常(${e.message || ""})` };
      }
    }

    if (!res || typeof res !== "object") {
      return { success: false, error: "聊天窗口未返回结果" };
    }

    return {
      success: Boolean(res.success),
      results: Array.isArray(res.results) ? res.results : [],
      error: res.error || "",
      riskDetected: Boolean(res.riskDetected)
    };
  });
}

// ================================ HR 回复巡检与自动补发简历 ================================

async function persistReplyResumeResults(processedItems) {
  if (!Array.isArray(processedItems) || processedItems.length === 0) return { sentAdded: 0 };

  const stored = await chrome.storage.local.get([
    STORAGE_KEYS.RESUME_SENT_KEYS,
    STORAGE_KEYS.RESUME_REPLY_LOGS
  ]);
  const keySet = new Set(
    Array.isArray(stored[STORAGE_KEYS.RESUME_SENT_KEYS]) ? stored[STORAGE_KEYS.RESUME_SENT_KEYS] : []
  );
  const logs = Array.isArray(stored[STORAGE_KEYS.RESUME_REPLY_LOGS])
    ? stored[STORAGE_KEYS.RESUME_REPLY_LOGS]
    : [];

  let sentAdded = 0;
  for (const item of processedItems) {
    if (!item) continue;
    const hrKey = item.hrResumeKey || Rules.buildHrResumeKey(item.bossName, item.brandName);
    // 发送成功、历史已发过、或确认是婉拒回复的均记入幂等账本，防止后续反复点开同一会话
    if (hrKey && (item.markHandled || item.sent)) {
      keySet.add(hrKey);
    }
    if (item.sent) {
      sentAdded += 1;
    }
    if (item.sent || item.action === "skipped_negative") {
      logs.unshift({
        time: new Date().toISOString(),
        bossName: item.bossName || "",
        brandName: item.brandName || "",
        jobName: item.jobName || "",
        replyPreview: String(item.replyPreview || "").slice(0, 60),
        action: item.action || (item.sent ? "sent" : "skipped"),
        detail: item.detail || ""
      });
    }
  }

  const keysArr = Array.from(keySet);
  const trimmedKeys =
    keysArr.length > LIMITS.MAX_RESUME_SENT_KEYS
      ? keysArr.slice(keysArr.length - LIMITS.MAX_RESUME_SENT_KEYS)
      : keysArr;

  await chrome.storage.local.set({
    [STORAGE_KEYS.RESUME_SENT_KEYS]: trimmedKeys,
    [STORAGE_KEYS.RESUME_REPLY_LOGS]: logs.slice(0, LIMITS.MAX_RESUME_REPLY_LOGS)
  });

  if (sentAdded > 0) {
    await broadcastToBossJobsTabs({
      type: "REPLY_RESUME_UPDATED",
      resumeSentCount: trimmedKeys.length,
      recentReplyLogs: logs.slice(0, 5)
    });
  }

  return { sentAdded, totalTracked: trimmedKeys.length };
}

async function runReplyResumeScan({ triggerSource = "manual", keepWindowOpen = false, maxCount = null } = {}) {
  return withChatLock(async () => {
    const [config, runState, stored] = await Promise.all([
      getConfig(),
      getRunState(),
      chrome.storage.local.get(STORAGE_KEYS.RESUME_SENT_KEYS)
    ]);

    if (runState.riskLocked && !config.dryRun) {
      return { ok: false, reason: "账号处于风控熔断锁定中，已跳过回复巡检" };
    }

    const winRes = await ensureReusableChatWindow();
    if (!winRes.ok) {
      if (winRes.riskDetected) {
        await withLock(() =>
          stopRun("风控熔断锁定：巡检聊天页触发验证", winRes.error || "聊天页触发安全验证", true)
        );
      }
      return { ok: false, reason: winRes.error || "无法打开聊天页巡检" };
    }

    try {
      // 若是待机期复用了很久前的旧窗口，先滚顶检查；由 content 端直接扫实时未读红点
      const sentKeys = Array.isArray(stored[STORAGE_KEYS.RESUME_SENT_KEYS])
        ? stored[STORAGE_KEYS.RESUME_SENT_KEYS]
        : [];
      const limit = maxCount || (config.autoReplyResume && config.autoReplyResume.maxProcessPerScan) || 5;

      const scanRes = await sendChatMessageWithTimeout(
        winRes.tabId,
        {
          type: "SCAN_UNREAD_AND_SEND_RESUME",
          dryRun: Boolean(config.dryRun),
          maxProcess: limit,
          triggerSource,
          sentKeys
        },
        90000
      );

      if (!scanRes || !scanRes.ok) {
        if (scanRes && scanRes.riskDetected) {
          await withLock(() =>
            stopRun("风控熔断锁定：巡检回复时检测到验证", scanRes.error || "聊天页触发安全验证", true)
          );
        }
        return {
          ok: false,
          reason: (scanRes && scanRes.error) || "未读回复巡检失败",
          riskDetected: Boolean(scanRes && scanRes.riskDetected)
        };
      }

      if (!config.dryRun && Array.isArray(scanRes.items) && scanRes.items.length > 0) {
        await persistReplyResumeResults(scanRes.items);
      }

      return {
        ok: true,
        dryRun: Boolean(config.dryRun),
        unreadFound: scanRes.unreadFound || 0,
        sentCount: scanRes.sentCount || 0,
        skippedCount: scanRes.skippedCount || 0,
        items: scanRes.items || []
      };
    } finally {
      const latestRun = await getRunState();
      if (!keepWindowOpen && !latestRun.running) {
        await closeReusableChatWindow();
      }
    }
  });
}

// ================================ 投递批次控制 ================================

async function stopRun(reasonText, alertText = "", lockForRisk = false) {
  const prev = await getRunState();
  const next = await setRunState({
    running: false,
    activeTabId: null,
    riskLocked: lockForRisk ? true : prev.riskLocked,
    statusText: reasonText || "已暂停",
    alert: alertText !== undefined ? alertText : prev.alert
  });
  if (prev.activeTabId) {
    await chrome.tabs
      .sendMessage(prev.activeTabId, { type: "STOP_RUN", reason: reasonText })
      .catch(() => {});
  }
  await broadcastToBossJobsTabs({ type: "STOP_RUN", reason: reasonText });
  await closeReusableChatWindow();
  return next;
}

async function startBatchRun({ preferredBatch = null, preferredTabId = null, triggerSource = "manual" } = {}) {
  const [config, stats, runState, hourlyUsed] = await Promise.all([
    getConfig(),
    getTodayStats(),
    getRunState(),
    getHourlyUsed()
  ]);

  if (runState.riskLocked && !config.dryRun) {
    const reason = "账号处于风控熔断锁定中：请先人工确认页面正常无验证，并在面板点击「解除风控锁定」后再启动";
    if (triggerSource === "alarm") {
      await setRunState({ statusText: "定时任务已自动跳过（风控锁定中）" });
    }
    return { ok: false, reason, riskLocked: true };
  }

  if (triggerSource === "alarm" && !config.dryRun) {
    const activeCheck = Rules.isWithinActiveWindow(config);
    if (!activeCheck.allowed) {
      await setRunState({
        running: false,
        activeTabId: null,
        statusText: `定时触发已跳过：${activeCheck.reason}`
      });
      return { ok: false, reason: activeCheck.reason };
    }
  }

  const batch = Rules.resolveBatchName(config, stats, preferredBatch);

  if (!config.dryRun) {
    const quota = Rules.computeQuotaStatus(stats, config, batch, hourlyUsed);
    if (!quota.allowed) {
      await setRunState({
        running: false,
        activeBatch: batch,
        activeTabId: null,
        dryRun: false,
        statusText: quota.reason,
        alert: ""
      });
      return { ok: false, reason: quota.reason, stats, hourlyUsed };
    }
  }

  const targetTab = await findTargetBossTab(preferredTabId);
  if (!targetTab || !targetTab.id) {
    const reason = "未找到已打开的 BOSS 岗位列表页，请先手动登录并打开职位列表页";
    await setRunState({
      running: false,
      activeBatch: batch,
      activeTabId: null,
      dryRun: config.dryRun,
      statusText: reason,
      alert: triggerSource === "alarm" ? `[定时触发未执行] ${reason}` : ""
    });
    return { ok: false, reason };
  }

  if (runState.running && runState.activeTabId && runState.activeTabId !== targetTab.id) {
    await chrome.tabs
      .sendMessage(runState.activeTabId, { type: "STOP_RUN", reason: "已切换至其他标签页运行" })
      .catch(() => {});
  }

  const batchLabel = batch === "morning" ? "上午" : "下午";
  const prefix = config.dryRun ? "[试运行] " : triggerSource === "alarm" ? "[定时] " : "";
  await setRunState({
    running: true,
    activeBatch: batch,
    activeTabId: targetTab.id,
    dryRun: config.dryRun,
    statusText: `${prefix}正在执行${batchLabel}批次`,
    alert: ""
  });

  try {
    const resp = await chrome.tabs.sendMessage(targetTab.id, {
      type: "START_RUN",
      batch,
      triggerSource
    });
    if (resp && resp.ok === false) {
      await setRunState({
        running: false,
        activeTabId: null,
        statusText: resp.reason || "启动失败"
      });
      return { ok: false, reason: resp.reason || "启动失败" };
    }
    return { ok: true, batch, tabId: targetTab.id, dryRun: config.dryRun };
  } catch (err) {
    const reason = "无法连接 BOSS 岗位页面脚本，请刷新该页面后重试";
    await setRunState({
      running: false,
      activeTabId: null,
      statusText: reason,
      alert: ""
    });
    return { ok: false, reason: `${reason} (${err.message || ""})` };
  }
}

function startAsyncChatTask(item) {
  cleanupOldChatTasks();
  // 按 requestId 幂等去重：防止 sendRuntimeMessage 瞬态重试导致同一岗位启动 2 次聊天发送
  const reqId = item && item.requestId ? String(item.requestId) : "";
  if (reqId) {
    for (const entry of chatTaskStore.values()) {
      if (entry.requestId === reqId) {
        return entry.taskId;
      }
    }
  }
  chatTaskSeq += 1;
  const taskId = `chat_${Date.now()}_${chatTaskSeq}`;
  const entry = {
    taskId,
    requestId: reqId,
    done: false,
    result: null,
    createdAt: Date.now(),
    updatedAt: Date.now()
  };
  chatTaskStore.set(taskId, entry);

  runChatBatch(item)
    .then((res) => {
      entry.done = true;
      entry.result = res;
      entry.updatedAt = Date.now();
    })
    .catch((err) => {
      entry.done = true;
      entry.result = {
        success: false,
        error: (err && err.message) || "聊天任务执行异常",
        riskDetected: false
      };
      entry.updatedAt = Date.now();
    });

  return taskId;
}
// ================================ 生命周期事件 ================================

chrome.runtime.onInstalled.addListener(async () => {
  const existing = await chrome.storage.local.get(STORAGE_KEYS.CONFIG);
  if (!existing[STORAGE_KEYS.CONFIG]) {
    await chrome.storage.local.set({ [STORAGE_KEYS.CONFIG]: DEFAULT_CONFIG });
  }
  await getTodayStats();
  await syncAlarms();
});

chrome.runtime.onStartup.addListener(async () => {
  reusableChat = { windowId: null, tabId: null };
  activeChatTabId = null;
  await getTodayStats();
  await setRunState({ running: false, activeTabId: null, statusText: "待机中" });
  await syncAlarms();
});

chrome.windows.onRemoved.addListener((windowId) => {
  if (reusableChat.windowId === windowId) {
    reusableChat = { windowId: null, tabId: null };
    activeChatTabId = null;
  }
});

chrome.tabs.onRemoved.addListener(async (tabId) => {
  if (reusableChat.tabId === tabId) {
    reusableChat = { windowId: null, tabId: null };
    activeChatTabId = null;
  }
  const runState = await getRunState();
  if (runState.running && runState.activeTabId === tabId) {
    await setRunState({
      running: false,
      activeTabId: null,
      statusText: "运行标签页已关闭，任务停止"
    });
    await closeReusableChatWindow();
  }
});

chrome.tabs.onUpdated.addListener(async (tabId, changeInfo, tab) => {
  const url = changeInfo.url || (tab && tab.url) || "";
  if (!url || !isRiskRedirectUrl(url)) return;
  const runState = await getRunState();
  if (tabId === runState.activeTabId || tabId === activeChatTabId || tabId === reusableChat.tabId) {
    await withLock(() =>
      stopRun(
        "风控熔断锁定：检测到跳转安全验证页",
        "页面已跳转至 BOSS 安全验证页（verify.html），已自动停机并锁定定时任务；请手动完成验证并静置冷却后再解锁。",
        true
      )
    );
  }
});

chrome.alarms.onAlarm.addListener(async (alarm) => {
  if (alarm.name === ALARM_MORNING || alarm.name === ALARM_AFTERNOON) {
    await syncAlarms();
    const batch = alarm.name === ALARM_MORNING ? "morning" : "afternoon";
    await withLock(() =>
      startBatchRun({
        preferredBatch: batch,
        triggerSource: "alarm"
      })
    );
    return;
  }

  if (alarm.name === ALARM_REPLY_CHECK) {
    const config = await getConfig();
    await scheduleReplyCheckAlarm(config);
    if (config.dryRun || !config.autoReplyResume || !config.autoReplyResume.enabled) return;
    const runState = await getRunState();
    // 海投正在运行时由复用窗口顺路巡检，定时巡检自动让路不抢窗口
    if (runState.running || runState.riskLocked) return;
    const activeCheck = Rules.isWithinActiveWindow(config);
    if (!activeCheck.allowed) return;
    await runReplyResumeScan({
      triggerSource: "alarm",
      keepWindowOpen: false,
      maxCount: config.autoReplyResume.maxProcessPerScan
    });
  }
});

// ================================ 消息路由 ================================

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  (async () => {
    switch (msg && msg.type) {
      case "GET_STATUS": {
        const [config, stats, runState, alarms, extra] = await Promise.all([
          getConfig(),
          getTodayStats(),
          getRunState(),
          getAlarmSummary(),
          chrome.storage.local.get([
            STORAGE_KEYS.APPLIED_KEYS,
            STORAGE_KEYS.APPLY_LOGS,
            STORAGE_KEYS.IMAGE_RESUMES,
            STORAGE_KEYS.RESUME_SENT_KEYS,
            STORAGE_KEYS.RESUME_REPLY_LOGS
          ])
        ]);
        const logs = Array.isArray(extra[STORAGE_KEYS.APPLY_LOGS]) ? extra[STORAGE_KEYS.APPLY_LOGS] : [];
        const replyLogs = Array.isArray(extra[STORAGE_KEYS.RESUME_REPLY_LOGS])
          ? extra[STORAGE_KEYS.RESUME_REPLY_LOGS]
          : [];
        const hourlyUsed = Rules.computeHourlyUsed(logs);
        sendResponse({
          ok: true,
          config,
          stats,
          hourlyUsed,
          runState,
          alarms,
          appliedCount: Array.isArray(extra[STORAGE_KEYS.APPLIED_KEYS])
            ? extra[STORAGE_KEYS.APPLIED_KEYS].length
            : 0,
          logCount: logs.length,
          imageResumeCount: Array.isArray(extra[STORAGE_KEYS.IMAGE_RESUMES])
            ? extra[STORAGE_KEYS.IMAGE_RESUMES].length
            : 0,
          resumeSentCount: Array.isArray(extra[STORAGE_KEYS.RESUME_SENT_KEYS])
            ? extra[STORAGE_KEYS.RESUME_SENT_KEYS].length
            : 0,
          recentReplyLogs: replyLogs.slice(0, 5)
        });
        break;
      }

      case "SAVE_CONFIG": {
        const saved = await withLock(() => saveConfig(msg.config));
        sendResponse({ ok: true, config: saved });
        break;
      }

      case "GET_IMAGE_RESUMES": {
        const list = await getImageResumes();
        sendResponse({ ok: true, imageResumes: list });
        break;
      }

      case "SAVE_IMAGE_RESUMES": {
        const list = await withLock(() => saveImageResumes(msg.imageResumes));
        sendResponse({ ok: true, imageResumes: list });
        break;
      }

      case "GET_APPLIED_KEYS": {
        const res = await chrome.storage.local.get(STORAGE_KEYS.APPLIED_KEYS);
        sendResponse({
          ok: true,
          appliedKeys: Array.isArray(res[STORAGE_KEYS.APPLIED_KEYS]) ? res[STORAGE_KEYS.APPLIED_KEYS] : []
        });
        break;
      }

      case "MANUAL_START": {
        const tabId = msg.tabId || (sender && sender.tab && sender.tab.id) || null;
        const res = await withLock(() =>
          startBatchRun({
            preferredBatch: msg.batch || null,
            preferredTabId: tabId,
            triggerSource: "manual"
          })
        );
        sendResponse(res);
        break;
      }

      case "MANUAL_STOP": {
        const next = await withLock(() => stopRun(msg.reason || "已手动暂停", "", false));
        sendResponse({ ok: true, runState: next });
        break;
      }

      case "CLEAR_RISK_LOCK": {
        const next = await withLock(() =>
          setRunState({
            riskLocked: false,
            alert: "",
            statusText: "已人工解除风控锁定，待机中"
          })
        );
        sendResponse({ ok: true, runState: next });
        break;
      }

      case "CHECK_QUOTA": {
        const res = await withLock(async () => {
          const [config, stats, runState, hourlyUsed] = await Promise.all([
            getConfig(),
            getTodayStats(),
            getRunState(),
            getHourlyUsed()
          ]);
          if (!runState.running) {
            return { allowed: false, reason: "任务已停止", stats, hourlyUsed, batch: runState.activeBatch };
          }
          if (config.dryRun) {
            return { allowed: true, reason: "", stats, hourlyUsed, batch: runState.activeBatch, dryRun: true };
          }
          if (runState.riskLocked) {
            await stopRun("风控熔断锁定中", runState.alert, true);
            return { allowed: false, reason: "账号处于风控锁定状态", stats, hourlyUsed, batch: runState.activeBatch };
          }
          const quota = Rules.computeQuotaStatus(stats, config, runState.activeBatch, hourlyUsed);
          if (!quota.allowed) {
            await stopRun(quota.reason, "", false);
          }
          return { ...quota, stats, hourlyUsed, batch: runState.activeBatch, dryRun: false };
        });
        sendResponse(res);
        break;
      }

      case "RECORD_APPLY": {
        const res = await withLock(async () => {
          const [config, stats, runState] = await Promise.all([
            getConfig(),
            getTodayStats(),
            getRunState()
          ]);
          const batch = msg.batch || runState.activeBatch || "morning";

          if (msg.dryRun) {
            return { ok: true, stats, shouldStop: false, reason: "" };
          }

          const extra = await chrome.storage.local.get([
            STORAGE_KEYS.APPLIED_KEYS,
            STORAGE_KEYS.APPLY_LOGS
          ]);
          const keysArr = Array.isArray(extra[STORAGE_KEYS.APPLIED_KEYS])
            ? extra[STORAGE_KEYS.APPLIED_KEYS]
            : [];
          const logsArr = Array.isArray(extra[STORAGE_KEYS.APPLY_LOGS])
            ? extra[STORAGE_KEYS.APPLY_LOGS]
            : [];

          const preHourly = Rules.computeHourlyUsed(logsArr);
          const preQuota = Rules.computeQuotaStatus(stats, config, batch, preHourly);
          if (!preQuota.allowed) {
            await stopRun(preQuota.reason, "", false);
            return { ok: false, shouldStop: true, reason: preQuota.reason, stats, hourlyUsed: preHourly };
          }

          stats[batch] += 1;
          stats.total += 1;

          const job = msg.job || {};
          const { jobKey, hrKey, ctKey } = Rules.buildJobKeys(job);
          const keySet = new Set(keysArr);
          if (jobKey) keySet.add(jobKey);
          if (hrKey) keySet.add(hrKey);
          if (ctKey) keySet.add(ctKey);

          const trimmedKeys = Array.from(keySet);
          const finalKeys =
            trimmedKeys.length > LIMITS.MAX_APPLIED_KEYS
              ? trimmedKeys.slice(trimmedKeys.length - LIMITS.MAX_APPLIED_KEYS)
              : trimmedKeys;

          logsArr.unshift({
            time: new Date().toISOString(),
            platform: job.platform || "boss",
            batch,
            company: job.brandName || job.company || "",
            title: job.jobName || job.title || "",
            salary: job.salaryDesc || job.salary || "",
            hrName: job.bossName || "",
            hrActivity: job.hrActivity || "",
            chatResult: msg.chatResult || "",
            url: job.url || ""
          });

          const trimmedLogs = logsArr.slice(0, LIMITS.MAX_APPLY_LOGS);
          await chrome.storage.local.set({
            [STORAGE_KEYS.DAILY_STATS]: stats,
            [STORAGE_KEYS.APPLIED_KEYS]: finalKeys,
            [STORAGE_KEYS.APPLY_LOGS]: trimmedLogs
          });

          const postHourly = Rules.computeHourlyUsed(trimmedLogs);
          const postQuota = Rules.computeQuotaStatus(stats, config, batch, postHourly);
          if (!postQuota.allowed) {
            await stopRun(postQuota.reason, "", false);
          } else {
            await broadcastToBossJobsTabs({ type: "STATS_UPDATED", stats, hourlyUsed: postHourly });
          }

          return {
            ok: true,
            stats,
            hourlyUsed: postHourly,
            shouldStop: !postQuota.allowed,
            reason: postQuota.reason
          };
        });
        sendResponse(res);
        break;
      }

      case "START_CHAT_TASK": {
        const taskId = startAsyncChatTask(msg);
        sendResponse({ ok: true, taskId });
        break;
      }

      case "GET_CHAT_TASK_STATUS": {
        const entry = msg.taskId ? chatTaskStore.get(msg.taskId) : null;
        if (!entry) {
          sendResponse({ ok: true, missing: true, done: true, result: { success: false, error: "聊天任务状态丢失（后台进程可能已重启）" } });
        } else {
          sendResponse({ ok: true, done: Boolean(entry.done), result: entry.result });
        }
        break;
      }

      case "QUEUE_CHAT_SEND": {
        const res = await runChatBatch(msg);
        sendResponse(res);
        break;
      }

      case "SCAN_REPLIES_NOW": {
        const runState = await getRunState();
        const res = await runReplyResumeScan({
          triggerSource: msg.triggerSource || "manual",
          keepWindowOpen: Boolean(msg.keepWindowOpen || runState.running),
          maxCount: msg.maxCount || null
        });
        sendResponse(res);
        break;
      }

      case "PAUSE_FOR_RISK": {
        const alertMsg = msg.reason || "检测到登录弹窗、安全验证或异常响应，已自动熔断锁定";
        await withLock(() => stopRun("风控熔断锁定：请人工确认后再解锁", alertMsg, true));
        sendResponse({ ok: true });
        break;
      }

      case "RUN_FINISHED": {
        const reason = msg.reason || "本轮列表处理完成";
        await withLock(async () => {
          await setRunState({
            running: false,
            activeTabId: null,
            statusText: reason
          });
          await closeReusableChatWindow();
        });
        sendResponse({ ok: true });
        break;
      }

      case "EXPORT_LOGS": {
        const logs = await getApplyLogs();
        sendResponse({ ok: true, logs });
        break;
      }

      case "CLEAR_APPLIED_KEYS": {
        await withLock(async () => {
          await chrome.storage.local.set({ [STORAGE_KEYS.APPLIED_KEYS]: [] });
        });
        sendResponse({ ok: true });
        break;
      }

      case "CLEAR_RESUME_SENT_KEYS": {
        await withLock(async () => {
          await chrome.storage.local.set({
            [STORAGE_KEYS.RESUME_SENT_KEYS]: [],
            [STORAGE_KEYS.RESUME_REPLY_LOGS]: []
          });
        });
        sendResponse({ ok: true });
        break;
      }

      case "RESET_TODAY_STATS": {
        const fresh = await withLock(async () => {
          const reset = { date: Rules.getTodayStr(), morning: 0, afternoon: 0, total: 0 };
          await chrome.storage.local.set({ [STORAGE_KEYS.DAILY_STATS]: reset });
          await broadcastToBossJobsTabs({ type: "STATS_UPDATED", stats: reset });
          return reset;
        });
        sendResponse({ ok: true, stats: fresh });
        break;
      }

      default:
        sendResponse({ ok: false, reason: "Unknown message type" });
    }
  })().catch((err) => {
    try {
      sendResponse({ ok: false, reason: err && err.message ? err.message : "后台处理异常" });
    } catch (_) {}
  });
  return true;
});
