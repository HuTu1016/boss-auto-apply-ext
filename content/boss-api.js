(function (global) {
  "use strict";

  const ns = global.AutoApply || (global.AutoApply = {});

  const JOBS_STORAGE_KEY = "__autoApplyBossJobs";
  const ARCHIVE_STORAGE_KEY = "__autoApplyBossArchive";
  const TRACE_STORAGE_KEY = "__autoApplyBossTrace";
  const ARCHIVE_MAX = 120;
  const OMIT_KEYS = ["securityId", "jobId", "lid"];

  const RISK_SELECTORS = [
    ".geetest_popup_box",
    ".captcha-box",
    ".verify-slider",
    ".login-dialog-wrapper",
    ".dialog-account-login"
  ];

  function serializeForm(obj) {
    const parts = [];
    for (const key in obj) {
      if (!Object.prototype.hasOwnProperty.call(obj, key)) continue;
      const val = obj[key];
      if (Array.isArray(val)) {
        for (let i = val.length - 1; i >= 0; i--) {
          parts.push(`${key}[]=${encodeURIComponent(val[i])}`);
        }
      } else {
        parts.push(`${key}=${encodeURIComponent(val === undefined || val === null ? "" : val)}`);
      }
    }
    return parts.join("&");
  }

  function omitKeys(obj) {
    const out = {};
    for (const key in obj) {
      if (!Object.prototype.hasOwnProperty.call(obj, key)) continue;
      if (OMIT_KEYS.indexOf(key) >= 0) continue;
      out[key] = obj[key];
    }
    return out;
  }

  // 与 E:\1.4.0_0 保持严格一致的同域请求头（不注入多余的自定义 Header）
  function buildHeaders() {
    const headers = {
      "X-Requested-With": "XMLHttpRequest",
      "Content-Type": "application/x-www-form-urlencoded"
    };
    try {
      headers.traceId = `zp${Date.now()}${Math.floor(Math.random() * 1e6)}`;
      const cookieMatch = document.cookie.match(/(?:^|;\s*)bst=([^;]*)/);
      if (cookieMatch) headers.zp_token = decodeURIComponent(cookieMatch[1]);
    } catch (_) {}
    return headers;
  }

  function truncate(str, max) {
    const s = String(str == null ? "" : str);
    return s.length > max ? `${s.slice(0, max)}…(已截断，原长 ${s.length})` : s;
  }

  function appendArchive(url, body, responseText) {
    try {
      const arr = JSON.parse(sessionStorage.getItem(ARCHIVE_STORAGE_KEY) || "[]");
      arr.push({
        t: Date.now(),
        url,
        body: String(body || "").slice(0, 1200),
        response: truncate(responseText, 2500)
      });
      while (arr.length > ARCHIVE_MAX) arr.shift();
      while (arr.length > 0) {
        try {
          sessionStorage.setItem(ARCHIVE_STORAGE_KEY, JSON.stringify(arr));
          break;
        } catch (_) {
          arr.splice(0, Math.ceil(arr.length / 2));
        }
      }
    } catch (_) {}
  }

  async function postForm(url, body) {
    const resp = await fetch(url, {
      method: "POST",
      credentials: "include",
      headers: buildHeaders(),
      body
    });
    const text = await resp.text();
    appendArchive(url, body, text);
    try {
      return JSON.parse(text);
    } catch (_) {
      throw new Error(`接口返回非 JSON (HTTP ${resp.status})`);
    }
  }

  async function getJson(url) {
    const resp = await fetch(url, {
      method: "GET",
      credentials: "include",
      headers: buildHeaders()
    });
    const text = await resp.text();
    appendArchive(url, "", text);
    try {
      return JSON.parse(text);
    } catch (_) {
      throw new Error(`接口返回非 JSON (HTTP ${resp.status})`);
    }
  }

  function readCapturedJobsMap() {
    try {
      const raw = sessionStorage.getItem(JOBS_STORAGE_KEY);
      if (!raw) return {};
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === "object" ? parsed : {};
    } catch (_) {
      return {};
    }
  }

  function buildJoblistBody(page, pageSize) {
    const parts = [];
    try {
      const sp = new URLSearchParams(location.search);
      sp.forEach((v, k) => {
        if (k !== "page" && k !== "pageSize") {
          parts.push(`${encodeURIComponent(k)}=${encodeURIComponent(v)}`);
        }
      });
    } catch (_) {}
    parts.push(`page=${page || 1}`);
    parts.push(`pageSize=${pageSize || 15}`);
    return parts.join("&");
  }

  async function fetchJobList(page, pageSize) {
    const data = await postForm("/wapi/zpgeek/search/joblist.json", buildJoblistBody(page, pageSize));
    const zpData = (data && data.zpData) || {};
    return {
      code: data ? data.code : -1,
      message: (data && data.message) || "",
      hasMore: Boolean(zpData.hasMore),
      jobs: Array.isArray(zpData.jobList) ? zpData.jobList : []
    };
  }

  async function fetchJobDetail(rawJob) {
    const query =
      `securityId=${encodeURIComponent(rawJob.securityId || "")}` +
      `&lid=${encodeURIComponent(rawJob.lid || "")}`;
    const data = await getJson(`/wapi/zpgeek/job/detail.json?${query}`);
    return {
      code: data ? data.code : -1,
      message: (data && data.message) || "",
      data: (data && data.zpData) || null
    };
  }

  // 严格只发送 BOSS 原始 job 对象的字段，绝不混入扩展自定义字段
  async function applyJob(rawJob) {
    const query =
      `securityId=${encodeURIComponent(rawJob.securityId || "")}` +
      `&jobId=${encodeURIComponent(rawJob.encryptJobId || "")}` +
      `&lid=${encodeURIComponent(rawJob.lid || "")}`;
    return postForm(`/wapi/zpgeek/friend/add.json?${query}`, serializeForm(omitKeys(rawJob)));
  }

  function isNonBlockingRemind(result) {
    const d = result && result.zpData && result.zpData.bizData && result.zpData.bizData.chatRemindDialog;
    return Boolean(d) && !Number(d.blockLevel);
  }

  function isRiskUrl(urlStr) {
    const u = String(urlStr || "");
    return /\/web\/(user|passport)\/|verify\.html|verify-slider/i.test(u);
  }

  function detectPageRisk() {
    if (isRiskUrl(location.href)) {
      return "页面已跳转至 BOSS 登录或安全验证页 (verify.html)";
    }
    for (const sel of RISK_SELECTORS) {
      const el = document.querySelector(sel);
      if (el && el.offsetParent !== null) {
        return `检测到安全验证或登录弹窗 (${sel})`;
      }
    }
    const text = document.body ? document.body.innerText.slice(0, 1500) : "";
    if (/安全验证|滑动验证|操作过于频繁|异常访问|环境存在异常/.test(text)) {
      return "页面出现安全验证或异常访问提示";
    }
    return null;
  }

  function exportDebugLog(panelLogs) {
    const lines = [];
    const version = chrome.runtime && chrome.runtime.getManifest ? chrome.runtime.getManifest().version : "?";
    lines.push("===== BOSS 自动投递助手 · 调试诊断日志 =====");
    lines.push(`扩展版本: v${version}`);
    lines.push(`导出时间: ${new Date().toLocaleString()}`);
    lines.push(`当前页面: ${location.href}`);
    lines.push("");

    let archive = [];
    try {
      archive = JSON.parse(sessionStorage.getItem(ARCHIVE_STORAGE_KEY) || "[]") || [];
    } catch (_) {}
    lines.push(`===== 扩展主动调用存档 (${archive.length} 条) =====`);
    archive.forEach((entry, idx) => {
      lines.push(`--- [${idx + 1}] ${new Date(entry.t).toLocaleString()} ${entry.url}`);
      if (entry.body) lines.push(`请求体: ${truncate(entry.body, 500)}`);
      lines.push(`响应: ${truncate(entry.response, 1000)}`);
      lines.push("");
    });

    let trace = [];
    try {
      trace = JSON.parse(sessionStorage.getItem(TRACE_STORAGE_KEY) || "[]") || [];
    } catch (_) {}
    const noiseRe = /apm-fe\.zhipin\.com|zpApm|127\.0\.0\.1|localhost|chrome-extension/;
    trace = trace.filter((t) => !(t.url && noiseRe.test(t.url)));
    lines.push(`===== 页面 /wapi/ 抓包追踪 (${trace.length} 条) =====`);
    trace.forEach((item, idx) => {
      lines.push(
        `--- [${idx + 1}] ${new Date(item.t).toLocaleString()} ${item.kind} ${item.method || ""} ${item.url} -> ${item.status}`
      );
      if (item.resp) lines.push(`响应片段: ${truncate(item.resp, 400)}`);
      lines.push("");
    });

    const logs = Array.isArray(panelLogs) ? panelLogs : [];
    lines.push(`===== 面板运行日志 (${logs.length} 条) =====`);
    logs.forEach((l) => {
      lines.push(`[${l.t}] [${l.level || "info"}] ${l.msg}`);
    });

    const blob = new Blob(["\uFEFF" + lines.join("\r\n")], { type: "text/plain;charset=utf-8" });
    const objUrl = URL.createObjectURL(blob);
    const a = document.createElement("a");
    const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-");
    a.href = objUrl;
    a.download = `boss-auto-apply-debug-${stamp}.txt`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(objUrl), 1000);
  }

  ns.BossApi = {
    readCapturedJobsMap,
    fetchJobList,
    fetchJobDetail,
    applyJob,
    isNonBlockingRemind,
    isRiskUrl,
    detectPageRisk,
    exportDebugLog
  };
})(window);
