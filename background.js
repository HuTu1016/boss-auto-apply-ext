importScripts("shared/defaults.js", "shared/rules.js");

const { STORAGE_KEYS, LIMITS, DEFAULT_CONFIG, Rules } = self.AutoApply;

const ALARM_MORNING = "auto_apply_batch_morning";
const ALARM_AFTERNOON = "auto_apply_batch_afternoon";
const BOSS_JOBS_URL_PATTERN = "https://www.zhipin.com/web/geek/jobs*";
const BOSS_CHAT_PAGE_URL = "https://www.zhipin.com/web/geek/chat";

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

// 串行队列锁，防止并发消息同时读写配额/状态导致竞态超投
let opQueue = Promise.resolve();
function withLock(fn) {
  const next = opQueue.then(fn, fn);
  opQueue = next.catch(() => {});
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

async function syncAlarms(configArg) {
  const config = configArg || (await getConfig());
  await chrome.alarms.clear(ALARM_MORNING);
  await chrome.alarms.clear(ALARM_AFTERNOON);

  if (!config.schedule.enabled) return;

  // 加入 0 ~ scheduleJitterMaxMin 分钟随机启动抖动，消除每天精准准秒开跑的脚本特征
  const jitterMin = (config.safety && config.safety.scheduleJitterMaxMin) || 0;
  chrome.alarms.create(ALARM_MORNING, {
    when: Rules.nextTriggerTimestamp(config.schedule.morningTime, new Date(), jitterMin)
  });
  chrome.alarms.create(ALARM_AFTERNOON, {
    when: Rules.nextTriggerTimestamp(config.schedule.afternoonTime, new Date(), jitterMin)
  });
}

async function getAlarmSummary() {
  const [m, a] = await Promise.all([
    chrome.alarms.get(ALARM_MORNING),
    chrome.alarms.get(ALARM_AFTERNOON)
  ]);
  return {
    morningScheduledTime: m ? m.scheduledTime : null,
    afternoonScheduledTime: a ? a.scheduledTime : null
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
  return next;
}

async function startBatchRun({ preferredBatch = null, preferredTabId = null, triggerSource = "manual" } = {}) {
  const [config, stats, runState, hourlyUsed] = await Promise.all([
    getConfig(),
    getTodayStats(),
    getRunState(),
    getHourlyUsed()
  ]);

  // 1. 风控熔断锁守卫：上一次因验证码/风控/异常停机后，必须人工解除锁定才允许再次启动（尤其防止下午定时闹钟盲目硬跑）
  if (runState.riskLocked && !config.dryRun) {
    const reason = "账号处于风控熔断锁定中：请先人工确认页面正常无验证，并在面板点击「解除风控锁定」后再启动";
    if (triggerSource === "alarm") {
      await setRunState({ statusText: "定时任务已自动跳过（风控锁定中）" });
    }
    return { ok: false, reason, riskLocked: true };
  }

  // 2. 定时触发活跃时段与周末静默校验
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

  // 3. 配额守卫（批次上限 + 150 日上限 + 近 1 小时安全上限）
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

// ================================ 独立聚焦窗口串行发送 ================================

async function waitForChatPage(tabId, timeoutMs = 20000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    let tab;
    try {
      tab = await chrome.tabs.get(tabId);
    } catch (_) {
      return { ready: false, riskDetected: false, reason: "聊天窗口已提前关闭" };
    }
    if (tab && isRiskRedirectUrl(tab.url)) {
      return { ready: false, riskDetected: true, reason: "聊天窗口跳转至安全验证/登录页 (verify.html)" };
    }
    try {
      const pong = await chrome.tabs.sendMessage(tabId, { type: "CHAT_PING" });
      if (pong && pong.ok) return { ready: true, riskDetected: false };
    } catch (_) {}
    await Rules.sleep(650);
  }
  return { ready: false, riskDetected: true, reason: "聊天页超时未就绪（可能未登录或触发安全验证）" };
}

function sendChatTaskWithTimeout(tabId, payload, timeoutMs = 60000) {
  return Promise.race([
    chrome.tabs.sendMessage(tabId, payload).catch((e) => ({ ok: false, error: (e && e.message) || "消息发送失败" })),
    Rules.sleep(timeoutMs).then(() => ({ ok: false, error: `聊天任务超时(${Math.round(timeoutMs / 1000)}s)` }))
  ]);
}

async function runChatBatch(item) {
  const stopKeepAlive = startKeepAlive();
  let win;
  try {
    try {
      win = await chrome.windows.create({
        url: BOSS_CHAT_PAGE_URL,
        focused: true,
        width: 1200,
        height: 800,
        top: 0,
        left: 0
      });
    } catch (e) {
      return { success: false, error: `创建聊天窗口失败(${(e && e.message) || ""})` };
    }

    const tab = win && win.tabs && win.tabs[0];
    if (!tab || !tab.id) {
      if (win && win.id) chrome.windows.remove(win.id).catch(() => {});
      return { success: false, error: "聊天窗口标签页创建失败" };
    }

    activeChatTabId = tab.id;
    try {
      const waitRes = await waitForChatPage(tab.id, 20000);
      if (!waitRes.ready) {
        return {
          success: false,
          error: waitRes.reason || "聊天页未就绪",
          riskDetected: Boolean(waitRes.riskDetected)
        };
      }

      const results = [];
      let allOk = true;
      let riskDetected = false;
      for (const kind of item.tasks || []) {
        const runState = await getRunState();
        if (!runState.running) {
          results.push(`${kind}:已中止`);
          allOk = false;
          break;
        }

        // 检查聊天窗口是否已被意外关闭
        try {
          await chrome.tabs.get(tab.id);
        } catch (_) {
          results.push(`${kind}:失败(聊天窗口已关闭)`);
          allOk = false;
          break;
        }

        const payload = {
          type: "DO_CHAT_TASK",
          kind,
          bossName: item.bossName || "",
          brandName: item.brandName || "",
          jobName: item.jobName || "",
          renderedGreetings: Array.isArray(item.renderedGreetings) ? item.renderedGreetings : null
        };
        const res = await sendChatTaskWithTimeout(tab.id, payload, 60000);
        const ok = Boolean(res && res.ok);
        if (!ok) allOk = false;
        if (res && res.riskDetected) {
          riskDetected = true;
          results.push(`${kind}:风控拦截(${res.error || "安全验证"})`);
          break;
        }
        results.push(`${kind}:${ok ? "成功" : `失败(${(res && res.error) || "未知原因"})`}`);
        await Rules.sleep(Rules.randomInt(900, 1600));
      }
      return { success: allOk, results, riskDetected };
    } finally {
      activeChatTabId = null;
      // 发送完毕短暂停留，避免窗口毫秒级闪现关闭
      await Rules.sleep(Rules.randomInt(700, 1400));
      if (win && win.id) chrome.windows.remove(win.id).catch(() => {});
    }
  } finally {
    stopKeepAlive();
  }
}

function startAsyncChatTask(item) {
  cleanupOldChatTasks();
  chatTaskSeq += 1;
  const taskId = `chat_${Date.now()}_${chatTaskSeq}`;
  const entry = {
    taskId,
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
  await getTodayStats();
  await setRunState({ running: false, activeTabId: null, statusText: "待机中" });
  await syncAlarms();
});

chrome.tabs.onRemoved.addListener(async (tabId) => {
  const runState = await getRunState();
  if (runState.running && runState.activeTabId === tabId) {
    await setRunState({
      running: false,
      activeTabId: null,
      statusText: "运行标签页已关闭，任务停止"
    });
  }
});

// 实时监听页面跳转到 BOSS 安全验证/登录页（如 /web/passport/zp/verify.html），立即停机并加风控锁
chrome.tabs.onUpdated.addListener(async (tabId, changeInfo, tab) => {
  const url = changeInfo.url || (tab && tab.url) || "";
  if (!url || !isRiskRedirectUrl(url)) return;
  const runState = await getRunState();
  if (!runState.running) return;
  if (tabId === runState.activeTabId || tabId === activeChatTabId) {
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
  if (alarm.name !== ALARM_MORNING && alarm.name !== ALARM_AFTERNOON) return;
  await syncAlarms();
  const batch = alarm.name === ALARM_MORNING ? "morning" : "afternoon";
  await withLock(() =>
    startBatchRun({
      preferredBatch: batch,
      triggerSource: "alarm"
    })
  );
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
            STORAGE_KEYS.IMAGE_RESUMES
          ])
        ]);
        const logs = Array.isArray(extra[STORAGE_KEYS.APPLY_LOGS]) ? extra[STORAGE_KEYS.APPLY_LOGS] : [];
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
            : 0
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

      case "PAUSE_FOR_RISK": {
        const alertMsg = msg.reason || "检测到登录弹窗、安全验证或异常响应，已自动熔断锁定";
        await withLock(() => stopRun("风控熔断锁定：请人工确认后再解锁", alertMsg, true));
        sendResponse({ ok: true });
        break;
      }

      case "RUN_FINISHED": {
        const reason = msg.reason || "本轮列表处理完成";
        await withLock(() =>
          setRunState({
            running: false,
            activeTabId: null,
            statusText: reason
          })
        );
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
