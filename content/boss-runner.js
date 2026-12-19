(function (global) {
  "use strict";

  const ns = global.AutoApply || (global.AutoApply = {});
  const { Rules, BossApi } = ns;

  const KIND_LABEL = {
    greeting: "多段自我介绍",
    resume: "附件简历",
    image: "图片简历"
  };

  class BossRunner {
    constructor() {
      this.isRunning = false;
      this.activeBatch = "morning";
      this.panelLogs = [];
      this.listeners = new Set();
      this.queuedChatKeys = new Set();
      this.detailCache = new Map();
      this.progress = { processed: 0, matched: 0, applied: 0, total: 0 };
      this._bindMessages();
    }

    subscribe(fn) {
      this.listeners.add(fn);
      return () => this.listeners.delete(fn);
    }

    emit(event, payload) {
      for (const fn of this.listeners) {
        try {
          fn(event, payload);
        } catch (_) {}
      }
    }

    log(msg, level = "info") {
      const entry = {
        t: new Date().toLocaleTimeString(),
        msg: String(msg || ""),
        level
      };
      this.panelLogs.push(entry);
      if (this.panelLogs.length > 600) {
        this.panelLogs.shift();
      }
      this.emit("log", entry);
    }

    clearLogs() {
      this.panelLogs = [];
      this.emit("logs_cleared");
    }

    async interruptibleSleep(ms) {
      const end = Date.now() + Math.max(0, ms);
      while (this.isRunning && Date.now() < end) {
        await Rules.sleep(Math.min(300, end - Date.now()));
      }
    }

    getScrollTarget() {
      const sels = [".job-list-box", ".job-list-wrap", ".scroll-warp", ".search-job-result"];
      let best = null;
      for (const sel of sels) {
        document.querySelectorAll(sel).forEach((el) => {
          if (!best || el.scrollHeight > best.scrollHeight) best = el;
        });
      }
      return best;
    }

    async scrollToLoadAllJobs(maxRounds) {
      const target = this.getScrollTarget();
      const cap = Math.max(2, Number(maxRounds) || 8);
      let stagnant = 0;

      for (let round = 0; round < cap && stagnant < 3 && this.isRunning; round++) {
        const before = Object.keys(BossApi.readCapturedJobsMap()).length;
        if (target) {
          target.scrollTop = target.scrollHeight;
        } else {
          window.scrollTo(0, document.body.scrollHeight);
        }
        await this.interruptibleSleep(Rules.humanRandomDelay(1800, 3000));
        const after = Object.keys(BossApi.readCapturedJobsMap()).length;
        if (after === before) stagnant += 1;
        else stagnant = 0;
      }
      return Object.values(BossApi.readCapturedJobsMap());
    }

    // 返回原汁原味的 BOSS rawJob 对象数组，绝不混入任何扩展自定义字段
    async loadRawJobs(config) {
      const maxRounds = (config.safety && config.safety.maxScrollRounds) || 8;
      this.log(`正在滚动加载当前页岗位（最多 ${maxRounds} 轮，0 DOM 侵入）…`, "info");
      let rawJobs = await this.scrollToLoadAllJobs(maxRounds);
      if (!this.isRunning) return [];

      if (rawJobs.length === 0) {
        this.log("主世界未捕获岗位池，降级拉取列表接口（最多 3 页）…", "warn");
        for (let page = 1; page <= 3 && this.isRunning; page++) {
          try {
            const res = await BossApi.fetchJobList(page, 15);
            if (res.code !== 0 || !res.jobs.length) {
              this.log(`列表接口停止（第 ${page} 页）：${res.message || "无更多岗位"}`, "warn");
              break;
            }
            rawJobs.push(...res.jobs);
            if (!res.hasMore) break;
            await this.interruptibleSleep(Rules.humanRandomDelay(1800, 3000));
          } catch (err) {
            this.log(`列表接口请求异常：${err.message}`, "error");
            break;
          }
        }
      }

      return rawJobs;
    }

    buildJobMeta(rawJob, hrActivity) {
      return {
        platform: "boss",
        encryptJobId: rawJob.encryptJobId || "",
        encryptBossId: rawJob.encryptBossId || "",
        brandName: rawJob.brandName || "",
        jobName: rawJob.jobName || "",
        salaryDesc: rawJob.salaryDesc || "",
        bossName: rawJob.bossName || "",
        hrActivity: hrActivity || (rawJob.bossOnline ? "在线" : ""),
        url: rawJob.encryptJobId
          ? `https://www.zhipin.com/job_detail/${rawJob.encryptJobId}.html`
          : location.href
      };
    }

    validateGreetingsSafety(config) {
      if (!config.useAutoSendGreeting || !config.safety.blockContactInText) {
        return { ok: true };
      }
      const list = config.greetingsList || [];
      for (let i = 0; i < list.length; i++) {
        const scan = Rules.scanSensitiveContact(list[i].content);
        if (scan.blocked) {
          return {
            ok: false,
            reason: `第 ${i + 1} 段自我介绍命中封号高危词（${scan.hits.join("、")}），已禁止正式发送，请先修改文案`
          };
        }
      }
      return { ok: true };
    }

    isTransientRuntimeError(err) {
      const msg = String((err && err.message) || err || "").toLowerCase();
      return (
        msg.includes("message channel closed") ||
        msg.includes("message port closed") ||
        msg.includes("receiving end does not exist")
      );
    }

    isContextInvalidatedError(err) {
      const msg = String((err && err.message) || err || "").toLowerCase();
      return msg.includes("extension context invalidated");
    }

    async sendRuntimeMessage(payload, { retries = 3, retryDelayMs = 600 } = {}) {
      let lastErr = null;
      for (let attempt = 0; attempt <= retries; attempt++) {
        if (!chrome.runtime || !chrome.runtime.id) {
          throw new Error("Extension context invalidated");
        }
        try {
          return await chrome.runtime.sendMessage(payload);
        } catch (err) {
          lastErr = err;
          if (!this.isTransientRuntimeError(err) || attempt === retries) {
            throw err;
          }
          await Rules.sleep(retryDelayMs * (attempt + 1));
        }
      }
      throw lastErr;
    }

    async sendChatFollowup(rawJob, config, imageResumeCount) {
      const hrKey = `${rawJob.encryptBossId || `${rawJob.bossName || ""}-${rawJob.brandName || ""}`}`.toLowerCase();
      const tasks = [];
      const addTask = (kind) => {
        const key = `${hrKey}:${kind}`;
        if (this.queuedChatKeys.has(key)) return;
        this.queuedChatKeys.add(key);
        tasks.push(kind);
      };

      if (config.useAutoSendGreeting) addTask("greeting");
      if (config.useAutoSendResume) addTask("resume");
      if (config.useAutoSendImageResume && imageResumeCount > 0) addTask("image");

      if (tasks.length === 0) return null;

      const preDelay = Rules.humanRandomDelay(
        config.safety.preChatDelayMinMs,
        config.safety.preChatDelayMaxMs
      );
      await this.interruptibleSleep(preDelay);
      if (!this.isRunning) return null;

      const renderedGreetings = (config.greetingsList || [])
        .map((g) => Rules.renderGreetingTemplate(g.content, rawJob))
        .filter(Boolean);

      this.log(
        `独立窗口发送：${tasks.map((k) => KIND_LABEL[k] || k).join(" + ")} → ${rawJob.brandName || ""} ${rawJob.bossName || ""}`,
        "info"
      );

      // 使用短消息启动 + 轮询结果，彻底规避 MV3 Service Worker 长连接通道超时断开
      const startResp = await this.sendRuntimeMessage({
        type: "START_CHAT_TASK",
        bossName: rawJob.bossName || "",
        brandName: rawJob.brandName || "",
        jobName: rawJob.jobName || "",
        tasks,
        renderedGreetings
      });

      if (!startResp || !startResp.ok || !startResp.taskId) {
        return {
          ok: false,
          text: (startResp && (startResp.reason || startResp.error)) || "启动聊天发送任务失败",
          riskDetected: false
        };
      }

      const taskId = startResp.taskId;
      const pollDeadline = Date.now() + 180000;
      let res = null;

      while (Date.now() < pollDeadline) {
        await Rules.sleep(1200);
        if (!this.isRunning) {
          return { ok: false, text: "已中止", riskDetected: false };
        }
        let pollResp;
        try {
          pollResp = await this.sendRuntimeMessage({
            type: "GET_CHAT_TASK_STATUS",
            taskId
          });
        } catch (err) {
          if (this.isContextInvalidatedError(err)) throw err;
          return {
            ok: false,
            text: `后台通信中断(${(err && err.message) || "未知错误"})`,
            riskDetected: false
          };
        }
        if (pollResp && pollResp.done) {
          res = pollResp.result || { success: false, error: "聊天任务无返回结果" };
          break;
        }
      }

      if (!res) {
        return { ok: false, text: "聊天窗口任务等待超时(180s)", riskDetected: false };
      }

      if (res && Array.isArray(res.results)) {
        const summary = res.results
          .map((item) => {
            const idx = String(item).indexOf(":");
            const kind = idx >= 0 ? item.slice(0, idx) : item;
            const verdict = idx >= 0 ? item.slice(idx + 1) : "?";
            return `${KIND_LABEL[kind] || kind}:${verdict}`;
          })
          .join("，");
        return {
          ok: Boolean(res.success),
          text: summary,
          riskDetected: Boolean(res.riskDetected)
        };
      }
      return {
        ok: false,
        text: (res && res.error) || "聊天窗口发送失败",
        riskDetected: Boolean(res && res.riskDetected)
      };
    }

    async triggerRiskStop(reason) {
      this.log(`风控熔断停止：${reason}`, "error");
      this.isRunning = false;
      this.emit("state", { running: false });
      await this.sendRuntimeMessage({ type: "PAUSE_FOR_RISK", reason }).catch(() => {});
    }

    async start(batch, triggerSource) {
      if (!location.pathname.startsWith("/web/geek/jobs")) {
        return { ok: false, reason: "仅支持在 BOSS 岗位列表页运行" };
      }
      if (this.isRunning) {
        return { ok: true };
      }

      this.isRunning = true;
      this.activeBatch = batch || "morning";
      this.queuedChatKeys = new Set();
      this.emit("state", { running: true, batch: this.activeBatch });

      this._runLoop(triggerSource).catch(async (err) => {
        const msg = (err && err.message) || String(err || "未知异常");
        // 插件自身通信中断或扩展重载不视为 BOSS 风控，避免误触发风控熔断锁定
        if (this.isContextInvalidatedError(err) || this.isTransientRuntimeError(err)) {
          const stopReason = this.isContextInvalidatedError(err)
            ? "扩展已更新或重载，任务已安全暂停，请刷新页面后继续"
            : `后台通信暂时中断(${msg})，任务已安全暂停（非风控，可直接重新开始）`;
          this.log(stopReason, "warn");
          this.isRunning = false;
          this.emit("state", { running: false });
          await this.sendRuntimeMessage({ type: "RUN_FINISHED", reason: stopReason }).catch(() => {});
          return;
        }
        await this.triggerRiskStop(`运行未捕获异常：${msg}`);
      });

      return { ok: true };
    }

    stop(reason) {
      if (!this.isRunning) return;
      this.isRunning = false;
      if (reason) this.log(`任务已停止：${reason}`, "warn");
      this.emit("state", { running: false });
    }

    async _runLoop(triggerSource) {
      const status = await this.sendRuntimeMessage({ type: "GET_STATUS" });
      if (!status || !status.ok) {
        this.log("读取扩展配置失败，已中止", "error");
        this.stop();
        return;
      }

      const config = status.config;
      const imageResumeCount = status.imageResumeCount || 0;

      if (!config.dryRun) {
        const textCheck = this.validateGreetingsSafety(config);
        if (!textCheck.ok) {
          this.log(textCheck.reason, "error");
          this.isRunning = false;
          this.emit("state", { running: false });
          await this.sendRuntimeMessage({ type: "RUN_FINISHED", reason: textCheck.reason });
          return;
        }
      }

      const appliedResp = await this.sendRuntimeMessage({ type: "GET_APPLIED_KEYS" });
      const appliedSet = new Set((appliedResp && appliedResp.appliedKeys) || []);

      const batchText = this.activeBatch === "morning" ? "上午批次" : "下午批次";
      const modeText = config.dryRun ? "试运行(0接口请求)" : "正式投递(纯净原生链路)";
      this.log(
        `启动成功 [${triggerSource === "alarm" ? "定时" : "手动"} · ${batchText} · ${modeText} · 近1h ${status.hourlyUsed || 0}/${config.safety.hourlyCap}]`,
        "info"
      );

      const initialRisk = BossApi.detectPageRisk();
      if (initialRisk) {
        await this.triggerRiskStop(initialRisk);
        return;
      }

      const rawJobs = await this.loadRawJobs(config);
      if (!this.isRunning) return;

      if (rawJobs.length === 0) {
        const reason = "当前页面未捕获到岗位，请刷新 BOSS 岗位列表页后再试";
        this.log(reason, "warn");
        this.isRunning = false;
        this.emit("state", { running: false });
        await this.sendRuntimeMessage({ type: "RUN_FINISHED", reason });
        return;
      }

      // 阶段 1：纯本地静态筛选 + 本轮同 HR 去重（0 网络请求、0 DOM 改动）
      const candidates = [];
      const seenHrInRun = new Set();
      let staticSkipped = 0;

      for (const rawJob of rawJobs) {
        const evalObj = { ...rawJob, platform: "boss" };
        const res = Rules.matchStaticJob(evalObj, config, appliedSet);
        if (!res.pass) {
          staticSkipped += 1;
          continue;
        }
        if (config.dedupeByHr) {
          const hrKey = String(
            rawJob.encryptBossId || `${rawJob.bossName || ""}-${rawJob.brandName || ""}`
          ).toLowerCase();
          if (hrKey && seenHrInRun.has(hrKey)) {
            staticSkipped += 1;
            continue;
          }
          if (hrKey) seenHrInRun.add(hrKey);
        }
        candidates.push(rawJob);
      }

      this.progress = { processed: 0, matched: candidates.length, applied: 0, total: rawJobs.length };
      this.emit("progress", this.progress);
      this.log(
        `共扫描 ${rawJobs.length} 个岗位：静态筛选通过 ${candidates.length} 个，跳过 ${staticSkipped} 个`,
        "info"
      );

      if (candidates.length === 0) {
        const reason = "当前列表没有符合静态筛选条件的岗位";
        this.log(reason, "warn");
        this.isRunning = false;
        this.emit("state", { running: false });
        await this.sendRuntimeMessage({ type: "RUN_FINISHED", reason });
        return;
      }

      // 阶段 2：试运行模式 —— 100% 纯本地日志演练，0 网络请求，0 卡片 DOM 篡改
      if (config.dryRun) {
        let hitCount = 0;
        let skipOfflineCount = 0;
        for (const rawJob of candidates) {
          if (!this.isRunning) return;
          const titleLabel = `${rawJob.brandName || "未知公司"} · ${rawJob.jobName || "未知岗位"} (${rawJob.salaryDesc || "-"})`;
          const needsDetail = Rules.needsDetailForHrActivity(rawJob, config);
          if (!needsDetail) {
            hitCount += 1;
            const hrTag = rawJob.bossOnline ? "在线" : "不限";
            const preview = Rules.renderGreetingTemplate(
              (config.greetingsList[0] && config.greetingsList[0].content) || "",
              rawJob
            );
            this.log(
              `[试运行命中 #${hitCount}] ${titleLabel} · HR:${rawJob.bossName || "-"}(${hrTag}) · 招呼: ${preview.slice(0, 30)}…`,
              "success"
            );
          } else {
            skipOfflineCount += 1;
            this.log(
              `[试运行跳过] ${titleLabel} — 列表未标在线（已禁裸调 detail.json 防 code:37）`,
              "warn"
            );
          }
          this.progress.processed += 1;
          this.progress.applied = hitCount;
          this.emit("progress", this.progress);
        }
        const finishMsg = `试运行完成(0网络请求)：命中 ${hitCount} 个，跳过未在线 ${skipOfflineCount} 个`;
        this.log(finishMsg, "success");
        this.isRunning = false;
        this.emit("state", { running: false });
        await this.sendRuntimeMessage({ type: "RUN_FINISHED", reason: finishMsg });
        return;
      }

      // 阶段 3：正式投递循环（完全对齐 E:\1.4.0_0 零假点击原生接口 + 防风控节拍与熔断）
      let appliedSincePause = 0;
      let nextPauseAt = Rules.randomInt(
        config.pacing.microPauseEveryMin,
        config.pacing.microPauseEveryMax
      );

      for (let i = 0; i < candidates.length; i++) {
        if (!this.isRunning) return;

        const risk = BossApi.detectPageRisk();
        if (risk) {
          await this.triggerRiskStop(risk);
          return;
        }

        const quota = await this.sendRuntimeMessage({ type: "CHECK_QUOTA" });
        if (!quota || !quota.allowed) {
          const reason = (quota && quota.reason) || "已达到配额上限或已停止";
          this.log(reason, "warn");
          this.isRunning = false;
          this.emit("state", { running: false });
          return;
        }

        const rawJob = candidates[i];
        const titleLabel = `${rawJob.brandName || "未知公司"} · ${rawJob.jobName || "未知岗位"} (${rawJob.salaryDesc || "-"})`;

        // 3.1 HR 活跃度判定：默认只用列表自带 bossOnline（0 次调 detail.json，避免 code:37）
        let activeTimeDesc = rawJob.bossOnline ? "在线" : "";
        if (Rules.needsDetailForHrActivity(rawJob, config)) {
          if (!config.allowDirectDetailApi) {
            this.progress.processed += 1;
            this.emit("progress", this.progress);
            this.log(`跳过：${titleLabel} — 列表未标在线（未开启高危详情接口查询）`, "warn");
            continue;
          }
          const cacheKey = rawJob.encryptJobId || rawJob.securityId;
          if (cacheKey && this.detailCache.has(cacheKey)) {
            activeTimeDesc = this.detailCache.get(cacheKey);
          } else {
            await this.interruptibleSleep(
              Rules.humanRandomDelay(config.pacing.detailDelayMinMs, config.pacing.detailDelayMaxMs)
            );
            if (!this.isRunning) return;
            try {
              const detail = await BossApi.fetchJobDetail(rawJob);
              if (detail.code === 0 && detail.data && detail.data.bossInfo) {
                activeTimeDesc = detail.data.bossInfo.activeTimeDesc || activeTimeDesc;
                if (cacheKey) this.detailCache.set(cacheKey, activeTimeDesc);
              } else {
                await this.triggerRiskStop(
                  `详情接口异常(code=${detail.code}: ${detail.message || "环境异常"})，立即熔断`
                );
                return;
              }
            } catch (err) {
              await this.triggerRiskStop(`详情接口网络异常(${err.message})，立即熔断`);
              return;
            }
          }
        }

        const hrCheck = Rules.matchHrActivity(activeTimeDesc, Boolean(rawJob.bossOnline), config);
        if (!hrCheck.ok) {
          this.progress.processed += 1;
          this.emit("progress", this.progress);
          this.log(`跳过：${titleLabel} — ${hrCheck.reason}`, "warn");
          continue;
        }

        // 3.2 发起纯净原生沟通请求（100% 原始 rawJob，0 假点击事件、0 自定义污染字段）
        let applyRes;
        try {
          applyRes = await BossApi.applyJob(rawJob);
        } catch (err) {
          await this.triggerRiskStop(`投递网络异常(${titleLabel}): ${err.message}`);
          return;
        }

        if (!applyRes || applyRes.code !== 0) {
          if (BossApi.isNonBlockingRemind(applyRes)) {
            const dlg = applyRes.zpData.bizData.chatRemindDialog;
            const remindMsg = `平台沟通提醒「${dlg.title || dlg.content || applyRes.message || "沟通次数提醒"}」：请手动点一次「立即沟通」确认并解除锁定后再继续`;
            await this.triggerRiskStop(remindMsg);
            return;
          }

          const failMsg = `投递接口异常(code=${applyRes ? applyRes.code : "?"}): ${
            (applyRes && applyRes.message) || "可能触发风控、验证或登录失效"
          }`;
          await this.triggerRiskStop(`${failMsg} — ${titleLabel}`);
          return;
        }

        // 3.3 投递成功：独立聚焦窗口串行发个性化多段自我介绍 / 附件简历 / 图片简历
        let chatSummary = "";
        let chatOk = true;
        let chatRisk = false;
        try {
          const chatRes = await this.sendChatFollowup(rawJob, config, imageResumeCount);
          if (chatRes) {
            chatSummary = chatRes.text;
            chatOk = chatRes.ok;
            chatRisk = Boolean(chatRes.riskDetected);
          }
        } catch (err) {
          chatOk = false;
          chatSummary = `发送异常(${err.message})`;
        }

        const jobMeta = this.buildJobMeta(rawJob, hrCheck.label);
        const rec = await this.sendRuntimeMessage({
          type: "RECORD_APPLY",
          batch: this.activeBatch,
          dryRun: false,
          job: jobMeta,
          chatResult: chatSummary
        });

        const { jobKey, hrKey, ctKey } = Rules.buildJobKeys(jobMeta);
        if (jobKey) appliedSet.add(jobKey);
        if (hrKey) appliedSet.add(hrKey);
        if (ctKey) appliedSet.add(ctKey);

        this.progress.processed += 1;
        this.progress.applied += 1;
        this.emit("progress", this.progress);

        this.log(
          `投递成功：${titleLabel}${chatSummary ? `（${chatSummary}）` : ""}`,
          chatOk ? "success" : "warn"
        );

        if (chatRisk) {
          await this.triggerRiskStop(`聊天窗口检测到安全验证或登录失效(${chatSummary})，已熔断锁定`);
          return;
        }

        if (rec && rec.shouldStop) {
          this.log(`已自动停止：${rec.reason || "达到小时/批次/每日配额上限"}`, "warn");
          this.isRunning = false;
          this.emit("state", { running: false });
          return;
        }

        if (!this.isRunning) return;

        // 3.4 拟人化三角分布随机间隔 + 周期长歇
        appliedSincePause += 1;
        if (appliedSincePause >= nextPauseAt) {
          const pauseMs = Rules.humanRandomDelay(
            config.pacing.microPauseMinMs,
            config.pacing.microPauseMaxMs
          );
          this.log(
            `已连续沟通 ${appliedSincePause} 个，拟人化长歇 ${(pauseMs / 1000).toFixed(1)} 秒…`,
            "info"
          );
          appliedSincePause = 0;
          nextPauseAt = Rules.randomInt(
            config.pacing.microPauseEveryMin,
            config.pacing.microPauseEveryMax
          );
          await this.interruptibleSleep(pauseMs);
        } else {
          const waitMs = Rules.humanRandomDelay(config.pacing.delayMinMs, config.pacing.delayMaxMs);
          this.log(`防风控停顿 ${(waitMs / 1000).toFixed(1)} 秒后处理下一岗位…`, "info");
          await this.interruptibleSleep(waitMs);
        }
      }

      const finishMsg = `本轮列表处理完成：共成功沟通 ${this.progress.applied} 个岗位`;
      this.log(finishMsg, "success");
      this.isRunning = false;
      this.emit("state", { running: false });
      await this.sendRuntimeMessage({ type: "RUN_FINISHED", reason: finishMsg });
    }

    _bindMessages() {
      if (!chrome.runtime || !chrome.runtime.onMessage) return;
      chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
        if (!msg) return false;
        if (msg.type === "START_RUN") {
          this.start(msg.batch, msg.triggerSource)
            .then(sendResponse)
            .catch((e) => sendResponse({ ok: false, reason: e.message }));
          return true;
        }
        if (msg.type === "STOP_RUN") {
          this.stop(msg.reason || "");
          sendResponse({ ok: true });
          return false;
        }
        if (msg.type === "CONFIG_UPDATED") {
          this.emit("config_updated", msg.config);
          return false;
        }
        if (msg.type === "STATS_UPDATED") {
          this.emit("stats_updated", { stats: msg.stats, hourlyUsed: msg.hourlyUsed });
          return false;
        }
        if (msg.type === "RUN_STATE_UPDATED") {
          this.emit("run_state_updated", msg.runState);
          return false;
        }
        return false;
      });
    }
  }

  ns.Runner = new BossRunner();
})(window);
