(function () {
  "use strict";

  // 仅在 BOSS 岗位列表页与聊天页生效（运行在 world: "MAIN"，document_start）
  if (!/\/web\/geek\/(jobs|chat)/.test(location.pathname)) return;

  const JOBS_STORAGE_KEY = "__autoApplyBossJobs";
  const QUERY_STORAGE_KEY = "__autoApplyBossJobsQuery";
  const TRACE_STORAGE_KEY = "__autoApplyBossTrace";
  const TRACE_MAX = 200;
  const TRACE_TEXT_MAX = 2500;

  const JOBLIST_TARGETS = [
    "/wapi/zpgeek/search/joblist.json",
    "/wapi/zpgeek/pc/recommend/job/list.json"
  ];

  let lastSearch = location.search;

  function resetJobsIfQueryChanged() {
    if (location.search !== lastSearch) {
      lastSearch = location.search;
      try {
        sessionStorage.removeItem(JOBS_STORAGE_KEY);
        sessionStorage.setItem(QUERY_STORAGE_KEY, lastSearch);
      } catch (_) {}
      window.__autoApplyCapturedJobs = {};
    }
  }

  function safeSetStorage(key, value) {
    try {
      sessionStorage.setItem(key, value);
    } catch (_) {}
  }

  function mergeJobs(list) {
    if (!Array.isArray(list) || list.length === 0) return;
    resetJobsIfQueryChanged();

    const byId = window.__autoApplyCapturedJobs || (window.__autoApplyCapturedJobs = {});
    for (let i = 0; i < list.length; i++) {
      const job = list[i];
      if (job && job.encryptJobId) {
        byId[job.encryptJobId] = job;
      }
    }
    safeSetStorage(JOBS_STORAGE_KEY, JSON.stringify(byId));
    safeSetStorage(QUERY_STORAGE_KEY, location.search);
  }

  function recordJoblistResponse(text) {
    try {
      const data = JSON.parse(text);
      const list = data && data.zpData && data.zpData.jobList;
      if (Array.isArray(list)) mergeJobs(list);
    } catch (_) {}
  }

  function isJoblistUrl(url) {
    if (typeof url !== "string") return false;
    return JOBLIST_TARGETS.some((target) => url.indexOf(target) >= 0);
  }

  function isBossApiUrl(url) {
    return typeof url === "string" && url.indexOf("/wapi/") >= 0;
  }

  function appendTrace(item) {
    try {
      const arr = JSON.parse(sessionStorage.getItem(TRACE_STORAGE_KEY) || "[]");
      item.t = Date.now();
      arr.push(item);
      while (arr.length > TRACE_MAX) arr.shift();
      while (arr.length > 0) {
        try {
          sessionStorage.setItem(TRACE_STORAGE_KEY, JSON.stringify(arr));
          break;
        } catch (_) {
          arr.splice(0, Math.ceil(arr.length / 2));
        }
      }
    } catch (_) {}
  }

  // 1. 拦截 XMLHttpRequest
  const origOpen = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function (method, url) {
    this.__aaUrl = url;
    this.__aaMethod = method;
    return origOpen.apply(this, arguments);
  };

  const origSend = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.send = function (body) {
    const xhr = this;
    const url = xhr.__aaUrl;
    if (isJoblistUrl(url)) {
      xhr.addEventListener("load", function () {
        recordJoblistResponse(xhr.responseText);
      });
    }
    if (isBossApiUrl(url)) {
      xhr.addEventListener("load", function () {
        appendTrace({
          kind: "xhr",
          method: xhr.__aaMethod || "GET",
          url: String(url),
          body: body == null ? "" : String(body).slice(0, 1000),
          status: xhr.status,
          resp: String(xhr.responseText || "").slice(0, TRACE_TEXT_MAX)
        });
      });
    }
    return origSend.apply(this, arguments);
  };

  // 2. 拦截 window.fetch
  const origFetch = window.fetch;
  if (typeof origFetch === "function") {
    window.fetch = function (input, init) {
      const url = typeof input === "string" ? input : input && input.url;
      const promise = origFetch.apply(this, arguments);

      if (isJoblistUrl(url)) {
        promise
          .then(function (resp) {
            try {
              resp.clone().text().then(recordJoblistResponse).catch(function () {});
            } catch (_) {}
          })
          .catch(function () {});
      }

      if (isBossApiUrl(url)) {
        let reqBody = "";
        try {
          reqBody = init && init.body != null ? String(init.body) : "";
        } catch (_) {}
        promise
          .then(function (resp) {
            try {
              resp
                .clone()
                .text()
                .then(function (text) {
                  appendTrace({
                    kind: "fetch",
                    method: (init && init.method) || "GET",
                    url: String(url),
                    body: reqBody.slice(0, 1000),
                    status: resp.status,
                    resp: String(text || "").slice(0, TRACE_TEXT_MAX)
                  });
                })
                .catch(function () {});
            } catch (_) {}
          })
          .catch(function () {});
      }

      return promise;
    };
  }

  // 3. 定时扫描 Vue2 / Vue3 实例树，补充页面已渲染的原始岗位数据
  function findJobArray(obj, depth, seen) {
    if (depth > 4 || !obj || typeof obj !== "object") return null;
    if (seen.indexOf(obj) >= 0) return null;
    seen.push(obj);

    if (Array.isArray(obj)) {
      if (obj.length > 0 && obj[0] && obj[0].encryptJobId) return obj;
      for (let i = 0; i < obj.length; i++) {
        const found = findJobArray(obj[i], depth + 1, seen);
        if (found) return found;
      }
      return null;
    }

    for (const key in obj) {
      let found = null;
      try {
        found = findJobArray(obj[key], depth + 1, seen);
      } catch (_) {
        continue;
      }
      if (found) return found;
    }
    return null;
  }

  function scanVueJobPool() {
    resetJobsIfQueryChanged();

    const card = document.querySelector("li.job-card-box");
    if (!card) return;

    let node = card;
    while (node && node !== document.body) {
      const vm = node.__vue__;
      if (vm) {
        let cur = vm;
        for (let d = 0; d < 10 && cur; d++) {
          const arr = findJobArray(cur.$data, 0, []);
          if (arr) {
            mergeJobs(arr);
            break;
          }
          cur = cur.$parent;
        }
        break;
      }
      node = node.parentElement;
    }

    node = card;
    while (node && node !== document.body) {
      const vc = node.__vueParentComponent;
      if (vc) {
        const proxy = vc.proxy || vc.ctx;
        if (proxy) {
          const arr = findJobArray(proxy.$data || proxy, 0, []);
          if (arr) mergeJobs(arr);
        }
        break;
      }
      node = node.parentElement;
    }
  }

  setInterval(scanVueJobPool, 2500);
})();
