(function (global) {
  "use strict";

  const ns = global.AutoApply || (global.AutoApply = {});
  const { DEFAULT_CONFIG, DEFAULT_GREETINGS, HR_BLOCKED_TAGS } = ns;

  const VALID_REPLY_RESUME_MODES = ["attachment_first", "attachment_only", "image_only", "both"];

  // HR 婉拒/负面回复正则：命中时严禁自动发简历，避免尴尬与被举报机器人
  const NEGATIVE_REPLY_REGEX =
    /不合适|不太合适|不太匹配|不匹配|暂不考虑|不太符合|条件不符|学历不符|年限不符|经验不符|已经招到|已招到|已招满|招满了|停止招聘|暂停招聘|岗位已关|抱歉.*(?:未能|无法|不)|不好意思.*(?:不合适|不符|招满)|祝(?:您|你)早日找到/;

  // HR 明确索要简历或积极沟通特征（用于日志标注优先级）
  const REQUEST_RESUME_REGEX =
    /发(?:一份|下|一下|个)?简历|简历发(?:我|一下|来看看)|看(?:一下|下|看)(?:您的|你的)?简历|想要一份您的附件简历|想查看您的附件简历|附件简历|作品集/;

  function isValidDate(d) {
    return d != null && typeof d.getTime === "function" && !Number.isNaN(d.getTime());
  }

  function getTodayStr(now) {
    const d = isValidDate(now) ? now : new Date();
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, "0");
    const day = String(d.getDate()).padStart(2, "0");
    return `${y}-${m}-${day}`;
  }

  function normalizeText(str) {
    return String(str == null ? "" : str)
      .replace(/\s+/g, " ")
      .trim()
      .toLowerCase();
  }

  function cleanStringArray(arr) {
    if (!Array.isArray(arr)) return [];
    const seen = new Set();
    const out = [];
    for (const item of arr) {
      const s = String(item == null ? "" : item).trim();
      if (!s) continue;
      const key = s.toLowerCase();
      if (!seen.has(key)) {
        seen.add(key);
        out.push(s);
      }
    }
    return out;
  }

  function clampNumber(val, fallback, min, max) {
    const n = Number(val);
    if (!Number.isFinite(n)) return fallback;
    if (min != null && n < min) return min;
    if (max != null && n > max) return max;
    return n;
  }

  function normalizeTimeStr(str, fallback) {
    const m = String(str || "").trim().match(/^(\d{1,2}):(\d{2})$/);
    if (!m) return fallback;
    const hh = parseInt(m[1], 10);
    const mm = parseInt(m[2], 10);
    if (hh < 0 || hh > 23 || mm < 0 || mm > 59) return fallback;
    return `${String(hh).padStart(2, "0")}:${String(mm).padStart(2, "0")}`;
  }

  function normalizeGreetings(list) {
    if (!Array.isArray(list) || list.length === 0) {
      return DEFAULT_GREETINGS.map((g) => ({ ...g }));
    }
    const cleaned = list
      .map((item, idx) => ({
        id: String((item && item.id) || `g_${idx + 1}`),
        content: String((item && item.content) || "").trim()
      }))
      .filter((item) => item.content.length > 0);
    return cleaned.length > 0 ? cleaned : DEFAULT_GREETINGS.map((g) => ({ ...g }));
  }

  function mergeConfig(saved) {
    const raw = saved && typeof saved === "object" ? saved : {};
    const rawSched = raw.schedule && typeof raw.schedule === "object" ? raw.schedule : {};
    const rawPacing = raw.pacing && typeof raw.pacing === "object" ? raw.pacing : {};
    const rawSafety = raw.safety && typeof raw.safety === "object" ? raw.safety : {};
    const rawReply =
      raw.autoReplyResume && typeof raw.autoReplyResume === "object" ? raw.autoReplyResume : {};
    const defReply = DEFAULT_CONFIG.autoReplyResume;

    let salaryMinK =
      raw.salaryMinK === "" || raw.salaryMinK === null
        ? ""
        : clampNumber(raw.salaryMinK, DEFAULT_CONFIG.salaryMinK, 0, 500);
    let salaryMaxK =
      raw.salaryMaxK === "" || raw.salaryMaxK === null
        ? ""
        : clampNumber(raw.salaryMaxK, DEFAULT_CONFIG.salaryMaxK, 0, 500);
    if (
      salaryMinK !== "" &&
      salaryMaxK !== "" &&
      salaryMinK > 0 &&
      salaryMaxK > 0 &&
      salaryMinK > salaryMaxK
    ) {
      const tmp = salaryMinK;
      salaryMinK = salaryMaxK;
      salaryMaxK = tmp;
    }

    const delayMinMs = clampNumber(rawPacing.delayMinMs, DEFAULT_CONFIG.pacing.delayMinMs, 4000, 120000);
    const delayMaxMs = Math.max(
      delayMinMs,
      clampNumber(rawPacing.delayMaxMs, DEFAULT_CONFIG.pacing.delayMaxMs, 4000, 180000)
    );
    const microPauseEveryMin = clampNumber(
      rawPacing.microPauseEveryMin,
      DEFAULT_CONFIG.pacing.microPauseEveryMin,
      2,
      100
    );
    const microPauseEveryMax = Math.max(
      microPauseEveryMin,
      clampNumber(rawPacing.microPauseEveryMax, DEFAULT_CONFIG.pacing.microPauseEveryMax, 2, 200)
    );
    const microPauseMinMs = clampNumber(
      rawPacing.microPauseMinMs,
      DEFAULT_CONFIG.pacing.microPauseMinMs,
      8000,
      300000
    );
    const microPauseMaxMs = Math.max(
      microPauseMinMs,
      clampNumber(rawPacing.microPauseMaxMs, DEFAULT_CONFIG.pacing.microPauseMaxMs, 8000, 600000)
    );
    const detailDelayMinMs = clampNumber(
      rawPacing.detailDelayMinMs,
      DEFAULT_CONFIG.pacing.detailDelayMinMs,
      600,
      15000
    );
    const detailDelayMaxMs = Math.max(
      detailDelayMinMs,
      clampNumber(rawPacing.detailDelayMaxMs, DEFAULT_CONFIG.pacing.detailDelayMaxMs, 600, 20000)
    );

    const preChatDelayMinMs = clampNumber(
      rawSafety.preChatDelayMinMs,
      DEFAULT_CONFIG.safety.preChatDelayMinMs,
      300,
      15000
    );
    const preChatDelayMaxMs = Math.max(
      preChatDelayMinMs,
      clampNumber(rawSafety.preChatDelayMaxMs, DEFAULT_CONFIG.safety.preChatDelayMaxMs, 300, 20000)
    );

    const hrList =
      Array.isArray(raw.recruiterActivityStatus) && raw.recruiterActivityStatus.length > 0
        ? cleanStringArray(raw.recruiterActivityStatus)
        : [...DEFAULT_CONFIG.recruiterActivityStatus];

    const replyMode = VALID_REPLY_RESUME_MODES.includes(rawReply.mode)
      ? rawReply.mode
      : defReply.mode;

    return {
      allowDirectDetailApi: Boolean(raw.allowDirectDetailApi),
      jobInclude: Array.isArray(raw.jobInclude) ? cleanStringArray(raw.jobInclude) : [...DEFAULT_CONFIG.jobInclude],
      jobExclude: Array.isArray(raw.jobExclude) ? cleanStringArray(raw.jobExclude) : [...DEFAULT_CONFIG.jobExclude],
      locInclude: Array.isArray(raw.locInclude) ? cleanStringArray(raw.locInclude) : [...DEFAULT_CONFIG.locInclude],
      locExclude: Array.isArray(raw.locExclude) ? cleanStringArray(raw.locExclude) : [...DEFAULT_CONFIG.locExclude],
      companyBlacklist: Array.isArray(raw.companyBlacklist)
        ? cleanStringArray(raw.companyBlacklist)
        : [...DEFAULT_CONFIG.companyBlacklist],

      salaryMinK,
      salaryMaxK,
      salaryMonthsMin: clampNumber(raw.salaryMonthsMin, DEFAULT_CONFIG.salaryMonthsMin, 0, 36),
      salaryMode: raw.salaryMode === "strict" ? "strict" : "overlap",
      skipNegotiable:
        raw.skipNegotiable !== undefined ? Boolean(raw.skipNegotiable) : DEFAULT_CONFIG.skipNegotiable,

      recruiterActivityStatus: hrList.length > 0 ? hrList : ["不限"],
      hrStrictMode: raw.hrStrictMode !== undefined ? Boolean(raw.hrStrictMode) : DEFAULT_CONFIG.hrStrictMode,
      requireCertBoss: Boolean(raw.requireCertBoss),
      excludeHeadhunters:
        raw.excludeHeadhunters !== undefined
          ? Boolean(raw.excludeHeadhunters)
          : DEFAULT_CONFIG.excludeHeadhunters,
      dedupeByHr: raw.dedupeByHr !== undefined ? Boolean(raw.dedupeByHr) : DEFAULT_CONFIG.dedupeByHr,

      useAutoSendGreeting:
        raw.useAutoSendGreeting !== undefined
          ? Boolean(raw.useAutoSendGreeting)
          : DEFAULT_CONFIG.useAutoSendGreeting,
      useAutoSendResume: Boolean(raw.useAutoSendResume),
      useAutoSendImageResume: Boolean(raw.useAutoSendImageResume),
      greetingsList: normalizeGreetings(raw.greetingsList),

      autoReplyResume: {
        enabled: rawReply.enabled !== undefined ? Boolean(rawReply.enabled) : defReply.enabled,
        mode: replyMode,
        autoAgreeRequestCard:
          rawReply.autoAgreeRequestCard !== undefined
            ? Boolean(rawReply.autoAgreeRequestCard)
            : defReply.autoAgreeRequestCard,
        skipNegativeReply:
          rawReply.skipNegativeReply !== undefined
            ? Boolean(rawReply.skipNegativeReply)
            : defReply.skipNegativeReply,
        piggybackEveryN: clampNumber(rawReply.piggybackEveryN, defReply.piggybackEveryN, 1, 20),
        periodicScanEnabled:
          rawReply.periodicScanEnabled !== undefined
            ? Boolean(rawReply.periodicScanEnabled)
            : defReply.periodicScanEnabled,
        periodicIntervalMin: clampNumber(
          rawReply.periodicIntervalMin,
          defReply.periodicIntervalMin,
          5,
          120
        ),
        maxProcessPerScan: clampNumber(rawReply.maxProcessPerScan, defReply.maxProcessPerScan, 1, 20)
      },

      schedule: {
        enabled: rawSched.enabled !== undefined ? Boolean(rawSched.enabled) : DEFAULT_CONFIG.schedule.enabled,
        morningTime: normalizeTimeStr(rawSched.morningTime, DEFAULT_CONFIG.schedule.morningTime),
        morningCap: clampNumber(rawSched.morningCap, DEFAULT_CONFIG.schedule.morningCap, 1, 300),
        afternoonTime: normalizeTimeStr(rawSched.afternoonTime, DEFAULT_CONFIG.schedule.afternoonTime),
        afternoonCap: clampNumber(rawSched.afternoonCap, DEFAULT_CONFIG.schedule.afternoonCap, 1, 300),
        dailyCap: clampNumber(rawSched.dailyCap, DEFAULT_CONFIG.schedule.dailyCap, 1, 500)
      },

      pacing: {
        delayMinMs,
        delayMaxMs,
        microPauseEveryMin,
        microPauseEveryMax,
        microPauseMinMs,
        microPauseMaxMs,
        detailDelayMinMs,
        detailDelayMaxMs
      },

      safety: {
        hourlyCap: clampNumber(rawSafety.hourlyCap, DEFAULT_CONFIG.safety.hourlyCap, 5, 150),
        scheduleJitterMaxMin: clampNumber(
          rawSafety.scheduleJitterMaxMin,
          DEFAULT_CONFIG.safety.scheduleJitterMaxMin,
          0,
          45
        ),
        activeHoursStart: normalizeTimeStr(
          rawSafety.activeHoursStart,
          DEFAULT_CONFIG.safety.activeHoursStart
        ),
        activeHoursEnd: normalizeTimeStr(
          rawSafety.activeHoursEnd,
          DEFAULT_CONFIG.safety.activeHoursEnd
        ),
        skipWeekends:
          rawSafety.skipWeekends !== undefined
            ? Boolean(rawSafety.skipWeekends)
            : DEFAULT_CONFIG.safety.skipWeekends,
        blockContactInText:
          rawSafety.blockContactInText !== undefined
            ? Boolean(rawSafety.blockContactInText)
            : DEFAULT_CONFIG.safety.blockContactInText,
        preChatDelayMinMs,
        preChatDelayMaxMs,
        maxScrollRounds: clampNumber(
          rawSafety.maxScrollRounds,
          DEFAULT_CONFIG.safety.maxScrollRounds,
          1,
          20
        )
      },

      dryRun: raw.dryRun !== undefined ? Boolean(raw.dryRun) : DEFAULT_CONFIG.dryRun
    };
  }

  function unitMultiplierToK(unit) {
    const u = String(unit || "").toLowerCase();
    if (u === "万" || u === "w") return 10;
    if (u === "k" || u === "千") return 1;
    if (u === "元") return 0.001;
    return null;
  }

  function parseSalaryToK(rawText) {
    const text = String(rawText || "").replace(/\s+/g, "");
    if (!text) return null;
    if (text.includes("面议")) return { negotiable: true, raw: text };
    if (/\/(天|日|时|小时|周)|元(每天|每日|每小时|\/天|\/日|\/时)/.test(text)) {
      return { unsupportedUnit: true, raw: text };
    }

    const monthsMatch = text.match(/[·\*×](\d{2})\s*薪/);
    const months = monthsMatch ? parseInt(monthsMatch[1], 10) : 12;

    const rangeWithUnit = text.match(
      /(\d+(?:\.\d+)?)([kK千wW万元]?)\s*[-~至—–]\s*(\d+(?:\.\d+)?)([kK千wW万元])/
    );
    if (rangeWithUnit) {
      const leftVal = parseFloat(rangeWithUnit[1]);
      const leftUnit = rangeWithUnit[2];
      const rightVal = parseFloat(rangeWithUnit[3]);
      const rightUnit = rangeWithUnit[4];
      const rightMul = unitMultiplierToK(rightUnit);
      const leftMul = leftUnit ? unitMultiplierToK(leftUnit) : rightMul;
      if (leftMul != null && rightMul != null) {
        const minK = Number((leftVal * leftMul).toFixed(2));
        const maxK = Number((rightVal * rightMul).toFixed(2));
        return {
          minK: Math.min(minK, maxK),
          maxK: Math.max(minK, maxK),
          months,
          negotiable: false,
          raw: text
        };
      }
    }

    const yuanRange = text.match(/(\d{4,6})\s*[-~至—–]\s*(\d{4,6})/);
    if (yuanRange) {
      const a = parseFloat(yuanRange[1]) / 1000;
      const b = parseFloat(yuanRange[2]) / 1000;
      return {
        minK: Number(Math.min(a, b).toFixed(2)),
        maxK: Number(Math.max(a, b).toFixed(2)),
        months,
        negotiable: false,
        raw: text
      };
    }

    return null;
  }

  function matchSalary(salaryDesc, config) {
    const minK = Number(config.salaryMinK) || 0;
    const maxK = Number(config.salaryMaxK) || 0;
    const minMonths = Number(config.salaryMonthsMin) || 0;

    if (minK <= 0 && maxK <= 0 && minMonths <= 12) {
      return { ok: true, reason: "" };
    }

    const parsed = parseSalaryToK(salaryDesc);
    if (!parsed) {
      return { ok: false, reason: `薪资格式无法解析(${salaryDesc || "空"})` };
    }
    if (parsed.negotiable) {
      return config.skipNegotiable
        ? { ok: false, reason: "薪资面议(已跳过)" }
        : { ok: true, reason: "" };
    }
    if (parsed.unsupportedUnit) {
      return { ok: false, reason: `非月薪单位(${salaryDesc})` };
    }
    if (minMonths > 12 && parsed.months < minMonths) {
      return { ok: false, reason: `发薪月数不足(${parsed.months}薪<${minMonths}薪)` };
    }

    if (config.salaryMode === "strict") {
      if (minK > 0 && parsed.minK < minK) {
        return { ok: false, reason: `薪资下限偏低(${salaryDesc}<${minK}K)` };
      }
      if (maxK > 0 && parsed.maxK > maxK) {
        return { ok: false, reason: `薪资上限偏高(${salaryDesc}>${maxK}K)` };
      }
      return { ok: true, reason: "" };
    }

    if (minK > 0 && parsed.maxK < minK) {
      return { ok: false, reason: `薪资低于期望(${salaryDesc}<${minK}K)` };
    }
    if (maxK > 0 && parsed.minK > maxK) {
      return { ok: false, reason: `薪资高于期望(${salaryDesc}>${maxK}K)` };
    }
    return { ok: true, reason: "" };
  }

  function buildJobKeys(job) {
    const platform = normalizeText((job && job.platform) || "boss") || "boss";
    const jobId = String((job && (job.encryptJobId || job.jobId)) || "").trim();
    const bossId = String((job && job.encryptBossId) || "").trim();
    const bossName = normalizeText(job && job.bossName);
    const company = normalizeText(job && (job.brandName || job.company));
    const title = normalizeText(job && (job.jobName || job.title));

    const jobKey = jobId ? `${platform}:job:${jobId}` : "";
    const hrKey = bossId
      ? `${platform}:hr:${bossId}`
      : bossName || company
      ? `${platform}:hr:${bossName}-${company}`
      : "";
    const ctKey = company || title ? `${platform}:ct:${company}::${title}` : "";

    return { jobKey, hrKey, ctKey };
  }

  /**
   * 构建跨会话「HR 已回传简历」幂等去重 Key（确保每个招聘者最多只自动发 1 次简历）
   */
  function buildHrResumeKey(bossName, brandName, platform = "boss") {
    const p = normalizeText(platform) || "boss";
    const b = normalizeText(bossName);
    const c = normalizeText(brandName);
    if (!b && !c) return "";
    return `${p}:resume_sent:${b}::${c}`;
  }

  /**
   * 识别 HR 回复文本意图：
   * - "empty": 无有效对方文本
   * - "negative": 明确婉拒/不合适/停招（绝不自动发简历）
   * - "request_resume": 明确索要简历
   * - "positive": 正常回复或欢迎语，可安全自动发简历
   */
  function classifyHrReplyIntent(replyText) {
    const clean = String(replyText || "").replace(/\s+/g, " ").trim();
    if (!clean) {
      return { intent: "empty", shouldSend: false, reason: "未检测到对方消息文本" };
    }
    if (NEGATIVE_REPLY_REGEX.test(clean)) {
      return { intent: "negative", shouldSend: false, reason: "识别到婉拒/停招回复" };
    }
    if (REQUEST_RESUME_REGEX.test(clean)) {
      return { intent: "request_resume", shouldSend: true, reason: "对方请求查看简历" };
    }
    return { intent: "positive", shouldSend: true, reason: "对方已回复" };
  }

  function isDuplicateJob(job, appliedSet, dedupeByHr) {
    if (!appliedSet || appliedSet.size === 0) {
      return { duplicated: false, reason: "" };
    }
    const { jobKey, hrKey, ctKey } = buildJobKeys(job);
    if (jobKey && appliedSet.has(jobKey)) {
      return { duplicated: true, reason: "历史已投该岗位(去重)" };
    }
    if (dedupeByHr && hrKey && appliedSet.has(hrKey)) {
      return { duplicated: true, reason: "历史已沟通该招聘者(去重)" };
    }
    if (ctKey && appliedSet.has(ctKey)) {
      return { duplicated: true, reason: "历史已投同社同岗(去重)" };
    }
    return { duplicated: false, reason: "" };
  }

  function matchStaticJob(job, config, appliedSet) {
    const dup = isDuplicateJob(job, appliedSet, config.dedupeByHr !== false);
    if (dup.duplicated) {
      return { pass: false, reason: dup.reason };
    }

    const company = normalizeText(job.brandName || job.company);
    const blacklist = (config.companyBlacklist || []).map(normalizeText).filter(Boolean);
    const hitBlack = blacklist.find((b) => company.includes(b));
    if (hitBlack) {
      return { pass: false, reason: `命中公司黑名单(${hitBlack})` };
    }

    const title = normalizeText(job.jobName || job.title);
    const jobInc = (config.jobInclude || []).map(normalizeText).filter(Boolean);
    if (jobInc.length > 0 && !jobInc.some((kw) => title.includes(kw))) {
      return { pass: false, reason: "岗位名未命中关键词" };
    }

    const jobExc = (config.jobExclude || []).map(normalizeText).filter(Boolean);
    const hitJobExc = jobExc.find((kw) => title.includes(kw));
    if (hitJobExc) {
      return { pass: false, reason: `命中岗位排除词(${hitJobExc})` };
    }

    const locationText = normalizeText(
      [job.cityName, job.areaDistrict, job.businessDistrict || job.businessDistrice, job.location]
        .filter(Boolean)
        .join(" ")
    );
    const locInc = (config.locInclude || []).map(normalizeText).filter(Boolean);
    if (locInc.length > 0 && !locInc.some((kw) => locationText.includes(kw))) {
      return { pass: false, reason: `地点未命中(${locationText || "空"})` };
    }

    const locExc = (config.locExclude || []).map(normalizeText).filter(Boolean);
    const hitLocExc = locExc.find((kw) => locationText.includes(kw));
    if (hitLocExc) {
      return { pass: false, reason: `命中地点排除词(${hitLocExc})` };
    }

    const salaryRes = matchSalary(job.salaryDesc || job.salary || "", config);
    if (!salaryRes.ok) {
      return { pass: false, reason: salaryRes.reason };
    }

    if (config.requireCertBoss && !(Number(job.bossCert) > 0)) {
      return { pass: false, reason: "非已认证招聘者" };
    }

    if (config.excludeHeadhunters) {
      const labelsText = JSON.stringify(job.jobLabels || []) + JSON.stringify(job.welfareList || []);
      const isHeadhunter = Number(job.goldHunter) > 0 || labelsText.includes("猎头");
      if (isHeadhunter) {
        return { pass: false, reason: "排除猎头岗位" };
      }
    }

    return { pass: true, reason: "静态筛选通过" };
  }

  function needsDetailForHrActivity(job, config) {
    const allowed = Array.isArray(config.recruiterActivityStatus) ? config.recruiterActivityStatus : ["不限"];
    if (allowed.length === 0 || allowed.includes("不限")) {
      return false;
    }
    if (job && job.bossOnline && allowed.includes("在线")) {
      return false;
    }
    return true;
  }

  function matchHrActivity(activeTimeDesc, bossOnline, config) {
    const allowed = Array.isArray(config.recruiterActivityStatus) ? config.recruiterActivityStatus : ["不限"];
    if (allowed.length === 0 || allowed.includes("不限")) {
      return { ok: true, reason: "", label: activeTimeDesc || (bossOnline ? "在线" : "不限") };
    }
    if (bossOnline && allowed.includes("在线")) {
      return { ok: true, reason: "", label: activeTimeDesc || "在线" };
    }

    const clean = String(activeTimeDesc || "").trim();
    if (!clean) {
      return config.hrStrictMode
        ? { ok: false, reason: "缺少HR活跃标识(严格模式)", label: "未知" }
        : { ok: true, reason: "", label: "未知(宽松放行)" };
    }

    const blocked = HR_BLOCKED_TAGS.find((tag) => clean.includes(tag));
    if (blocked) {
      return { ok: false, reason: `HR不活跃(${clean})`, label: clean };
    }

    const matched = allowed.some((tag) => tag !== "不限" && (clean === tag || clean.includes(tag)));
    if (matched) {
      return { ok: true, reason: "", label: clean };
    }

    return { ok: false, reason: `HR活跃度不符(${clean})`, label: clean };
  }

  // ================================ 防封号安全校验与个性化话术 ================================

  function scanSensitiveContact(text) {
    const raw = String(text || "");
    const hits = [];

    if (/(?:^|[^\d])1[3-9]\d[\s-]?\d{4}[\s-]?\d{4}(?:[^\d]|$)/.test(raw)) {
      hits.push("疑似手机号");
    }
    if (/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/.test(raw)) {
      hits.push("邮箱地址");
    }
    const keywordRules = [
      { re: /微\s*信|v\s*信|威\s*信|维\s*信|(?<![a-zA-Z])vx(?![a-zA-Z])|(?<![a-zA-Z])wx(?![a-zA-Z])|wechat/i, label: "微信/VX导流词" },
      { re: /(?<![a-zA-Z])qq(?![a-zA-Z])|扣\s*扣|企鹅号/i, label: "QQ导流词" },
      { re: /手机号|电话联系|电联|加我|加个联系|私联|二维码|扫码/i, label: "站外联系方式引导词" },
      { re: /https?:\/\/|www\./i, label: "外部链接URL" }
    ];
    for (const rule of keywordRules) {
      if (rule.re.test(raw)) hits.push(rule.label);
    }

    return {
      blocked: hits.length > 0,
      hits: Array.from(new Set(hits))
    };
  }

  function renderGreetingTemplate(template, job, rng) {
    const rand = typeof rng === "function" ? rng : Math.random;
    const boss = String((job && job.bossName) || "").trim();
    const company = String((job && (job.brandName || job.company)) || "").trim() || "贵司";
    const jobTitle = String((job && (job.jobName || job.title)) || "").trim() || "相关开发岗位";

    let out = String(template || "");
    out = out.replace(/\{([^{}]*\|[^{}]*)\}/g, (_m, inner) => {
      const parts = inner.split("|").map((s) => s.trim()).filter(Boolean);
      if (parts.length === 0) return "";
      const idx = Math.min(parts.length - 1, Math.floor(rand() * parts.length));
      return parts[idx];
    });

    out = out
      .replace(/\{boss\}/gi, boss ? ` ${boss}` : "")
      .replace(/\{company\}/gi, company)
      .replace(/\{job\}/gi, jobTitle)
      .replace(/\s{2,}/g, " ")
      .replace(/\s+([，。！？,.!?])/g, "$1")
      .trim();

    return out;
  }

  function computeHourlyUsed(applyLogs, nowDate) {
    if (!Array.isArray(applyLogs) || applyLogs.length === 0) return 0;
    const nowMs = (isValidDate(nowDate) ? nowDate : new Date()).getTime();
    const oneHourAgo = nowMs - 60 * 60 * 1000;
    let count = 0;
    for (const item of applyLogs) {
      if (!item || !item.time) continue;
      const t = new Date(item.time).getTime();
      if (!Number.isNaN(t) && t >= oneHourAgo && t <= nowMs + 60000) {
        count += 1;
      }
    }
    return count;
  }

  function timeStrToMinutes(timeStr, fallbackMin) {
    const m = String(timeStr || "").match(/^(\d{1,2}):(\d{2})$/);
    if (!m) return fallbackMin;
    return parseInt(m[1], 10) * 60 + parseInt(m[2], 10);
  }

  function isWithinActiveWindow(config, nowDate) {
    const now = isValidDate(nowDate) ? nowDate : new Date();
    const safety = (config && config.safety) || DEFAULT_CONFIG.safety;

    if (safety.skipWeekends) {
      const day = now.getDay();
      if (day === 0 || day === 6) {
        return { allowed: false, reason: "已开启周末静默，周末跳过定时任务" };
      }
    }

    const startMin = timeStrToMinutes(safety.activeHoursStart, 8 * 60 + 30);
    const endMin = timeStrToMinutes(safety.activeHoursEnd, 21 * 60 + 30);
    const curMin = now.getHours() * 60 + now.getMinutes();

    if (startMin <= endMin) {
      if (curMin < startMin || curMin > endMin) {
        return {
          allowed: false,
          reason: `当前不在安全活跃时段(${safety.activeHoursStart}-${safety.activeHoursEnd})内`
        };
      }
    }
    return { allowed: true, reason: "" };
  }

  function resolveBatchName(config, stats, preferredBatch, nowDate) {
    if (preferredBatch === "morning" || preferredBatch === "afternoon") {
      return preferredBatch;
    }
    const now = isValidDate(nowDate) ? nowDate : new Date();
    const [ah, am] = String(config.schedule.afternoonTime || "14:30").split(":").map(Number);
    const isAfternoon = now.getHours() > ah || (now.getHours() === ah && now.getMinutes() >= am);
    if (isAfternoon) return "afternoon";
    if (stats && stats.morning >= config.schedule.morningCap) return "afternoon";
    return "morning";
  }

  function computeQuotaStatus(stats, config, batch, hourlyUsed) {
    const safeStats = stats || { date: getTodayStr(), morning: 0, afternoon: 0, total: 0 };
    const sched = (config && config.schedule) || DEFAULT_CONFIG.schedule;
    const safety = (config && config.safety) || DEFAULT_CONFIG.safety;

    if (safeStats.total >= sched.dailyCap) {
      return {
        allowed: false,
        reason: `已达到今日总上限 ${sched.dailyCap}`,
        remainingBatch: 0,
        remainingDaily: 0,
        remainingHourly: 0
      };
    }

    const isMorning = batch === "morning";
    const batchCap = isMorning ? sched.morningCap : sched.afternoonCap;
    const batchUsed = isMorning ? safeStats.morning : safeStats.afternoon;
    if (batchUsed >= batchCap) {
      return {
        allowed: false,
        reason: `${isMorning ? "上午" : "下午"}批次已达上限 ${batchCap}`,
        remainingBatch: 0,
        remainingDaily: Math.max(0, sched.dailyCap - safeStats.total),
        remainingHourly: Math.max(0, (safety.hourlyCap || 60) - (Number(hourlyUsed) || 0))
      };
    }

    const usedInHour = Number(hourlyUsed) || 0;
    const hourlyCap = Number(safety.hourlyCap) || 0;
    if (hourlyCap > 0 && usedInHour >= hourlyCap) {
      return {
        allowed: false,
        reason: `已达到近 1 小时安全上限 (${usedInHour}/${hourlyCap})，自动停机防频控`,
        remainingBatch: Math.max(0, batchCap - batchUsed),
        remainingDaily: Math.max(0, sched.dailyCap - safeStats.total),
        remainingHourly: 0
      };
    }

    return {
      allowed: true,
      reason: "",
      remainingBatch: Math.max(0, batchCap - batchUsed),
      remainingDaily: Math.max(0, sched.dailyCap - safeStats.total),
      remainingHourly: hourlyCap > 0 ? Math.max(0, hourlyCap - usedInHour) : 999
    };
  }

  function nextTriggerTimestamp(timeStr, nowDate, jitterMaxMin) {
    const [hh, mm] = normalizeTimeStr(timeStr, "10:30").split(":").map(Number);
    const now = isValidDate(nowDate) ? nowDate : new Date();
    const target = new Date(now.getTime());
    target.setHours(hh, mm, 0, 0);
    if (target.getTime() <= now.getTime() + 5000) {
      target.setDate(target.getDate() + 1);
    }
    const maxJitter = Math.max(0, Number(jitterMaxMin) || 0);
    if (maxJitter > 0) {
      const extraMs = Math.floor(Math.random() * maxJitter * 60 * 1000);
      return target.getTime() + extraMs;
    }
    return target.getTime();
  }

  /**
   * 端到端节拍对齐：用目标总周期扣除聊天跟进已经流逝的时间，消除双倍等待浪费，
   * 同时保留 minTailGapMs 的最低尾部安全缓冲。
   */
  function computeRemainingCycleWait(cycleStartMs, nowMs, targetCycleMs, minTailGapMs = 1500) {
    const start = Number(cycleStartMs) || 0;
    const now = Number(nowMs) || start;
    const target = Math.max(0, Number(targetCycleMs) || 0);
    const floor = Math.max(0, Number(minTailGapMs) || 0);
    const elapsed = Math.max(0, now - start);
    return Math.max(floor, target - elapsed);
  }

  function matchResumeByPosition(items, positionName, getName) {
    if (!Array.isArray(items) || items.length === 0) return null;
    if (items.length === 1) return items[0];
    const pos = normalizeText(positionName);
    if (pos) {
      for (const item of items) {
        const rawName = typeof getName === "function" ? getName(item) : item && item.name;
        const cleanName = normalizeText(String(rawName || "").replace(/\.[^.]+$/, ""));
        if (cleanName && (cleanName.includes(pos) || pos.includes(cleanName))) {
          return item;
        }
      }
    }
    return items[0];
  }

  function buildCsv(logs) {
    const headers = [
      "time",
      "platform",
      "batch",
      "company",
      "title",
      "salary",
      "hrName",
      "hrActivity",
      "chatResult",
      "url"
    ];
    const escapeCell = (v) => `"${String(v == null ? "" : v).replace(/"/g, '""')}"`;
    const rows = [
      headers.join(","),
      ...(Array.isArray(logs) ? logs : []).map((row) =>
        headers.map((h) => escapeCell(row && row[h])).join(",")
      )
    ];
    return "\uFEFF" + rows.join("\r\n");
  }

  function randomInt(min, max) {
    const lo = Math.min(Number(min) || 0, Number(max) || 0);
    const hi = Math.max(Number(min) || 0, Number(max) || 0);
    return Math.floor(Math.random() * (hi - lo + 1)) + lo;
  }

  function humanRandomDelay(minMs, maxMs) {
    const lo = Math.min(Number(minMs) || 0, Number(maxMs) || 0);
    const hi = Math.max(Number(minMs) || 0, Number(maxMs) || 0);
    if (hi <= lo) return lo;
    const u = (Math.random() + Math.random()) / 2;
    return Math.round(lo + u * (hi - lo));
  }

  /**
   * 紧凑拟人输入准备时长（450ms ~ 1150ms，贴近真人粘贴/快捷短句发送节奏）
   */
  function estimateTypingDelayMs(text) {
    const len = String(text || "").trim().length;
    const base = 420 + Math.min(len, 80) * 7;
    const jitter = randomInt(-80, 160);
    return Math.max(400, Math.min(1150, base + jitter));
  }

  function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  ns.Rules = {
    getTodayStr,
    normalizeText,
    cleanStringArray,
    mergeConfig,
    parseSalaryToK,
    matchSalary,
    buildJobKeys,
    buildHrResumeKey,
    classifyHrReplyIntent,
    isDuplicateJob,
    matchStaticJob,
    needsDetailForHrActivity,
    matchHrActivity,
    scanSensitiveContact,
    renderGreetingTemplate,
    computeHourlyUsed,
    isWithinActiveWindow,
    resolveBatchName,
    computeQuotaStatus,
    nextTriggerTimestamp,
    computeRemainingCycleWait,
    matchResumeByPosition,
    buildCsv,
    randomInt,
    humanRandomDelay,
    estimateTypingDelayMs,
    sleep
  };
})(typeof self !== "undefined" ? self : window);
