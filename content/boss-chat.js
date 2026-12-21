(function (global) {
  "use strict";

  const ns = global.AutoApply || (global.AutoApply = {});
  const { STORAGE_KEYS, Rules } = ns;

  function isChatPage() {
    return location.pathname.startsWith("/web/geek/chat");
  }

  async function simulateClick(element) {
    if (!element) return;
    const rect = element.getBoundingClientRect();
    const x = rect.left + rect.width / 2;
    const y = rect.top + rect.height / 2;
    const fire = (type, extra = {}) => {
      element.dispatchEvent(
        new MouseEvent(type, {
          bubbles: true,
          cancelable: true,
          view: window,
          clientX: x,
          clientY: y,
          ...extra
        })
      );
    };
    fire("mouseover");
    await Rules.sleep(Rules.randomInt(15, 35));
    fire("mousemove");
    await Rules.sleep(Rules.randomInt(15, 35));
    fire("mousedown", { button: 0 });
    await Rules.sleep(Rules.randomInt(20, 45));
    fire("mouseup", { button: 0 });
    await Rules.sleep(Rules.randomInt(15, 35));
    fire("click", { button: 0 });
  }

  function waitForElement(selectorOrFn, timeoutMs = 10000) {
    return new Promise((resolve) => {
      const find = () =>
        typeof selectorOrFn === "function" ? selectorOrFn() : document.querySelector(selectorOrFn);
      const immediate = find();
      if (immediate) return resolve(immediate);

      let timer = null;
      const observer = new MutationObserver(() => {
        const el = find();
        if (el) {
          clearTimeout(timer);
          observer.disconnect();
          resolve(el);
        }
      });

      timer = setTimeout(() => {
        observer.disconnect();
        resolve(null);
      }, timeoutMs);

      if (document.body) {
        observer.observe(document.body, { childList: true, subtree: true });
      }
    });
  }

  function scrollSessionListToTop() {
    const containers = document.querySelectorAll(
      ".chat-user-list, .user-list, .geek-chat-list, .friend-list, .list-warp"
    );
    containers.forEach((el) => {
      if (el && el.scrollTop > 0) {
        el.scrollTop = 0;
      }
    });
  }

  function getCurrentPositionName(fallbackJobName) {
    const el =
      document.querySelector(".position-name") ||
      document.querySelector(".job-name") ||
      document.querySelector('[class*="position-content"] .left-content .position-name');
    const txt = el ? el.textContent.trim() : "";
    return txt || String(fallbackJobName || "").trim();
  }

  function extractWarpInfo(warp) {
    if (!warp) return { bossName: "", brandName: "", summary: "" };
    const bossName = (warp.querySelector(".name-text")?.textContent || "").trim();
    const extraSpans = Array.from(warp.querySelectorAll(".name-box > span:not(.name-text)"));
    const brandName = extraSpans
      .map((s) => (s.textContent || "").trim())
      .filter(Boolean)
      .join(" ");
    const msgEl = warp.querySelector(".gray, .last-msg, p");
    const summary = (msgEl ? msgEl.textContent : warp.textContent || "").replace(/\s+/g, " ").trim();
    return { bossName, brandName, summary };
  }

  function matchChatWarp(warps, bossName, brandName) {
    const cleanBoss = String(bossName || "").trim();
    const cleanBrand = String(brandName || "").trim();

    const getName = (w) => (w.querySelector(".name-text")?.textContent || "").trim();
    const hasBrand = (w) => {
      if (!cleanBrand) return false;
      const extraSpans = Array.from(w.querySelectorAll(".name-box > span:not(.name-text)"));
      if (extraSpans.some((s) => (s.textContent || "").includes(cleanBrand))) return true;
      return (w.textContent || "").includes(cleanBrand);
    };

    if (cleanBoss && cleanBrand) {
      const both = warps.find((w) => getName(w) === cleanBoss && hasBrand(w));
      if (both) return both;
    }
    if (cleanBoss) {
      const byName = warps.find((w) => getName(w) === cleanBoss);
      if (byName) return byName;
    }
    if (cleanBrand) {
      const byBrand = warps.find((w) => hasBrand(w));
      if (byBrand) return byBrand;
    }
    return null;
  }

  // 本页会话级幂等防重表（防止同一 HR 短时间内被重复发送相同类型任务）
  const recentSentTasks = new Map(); // key: "boss::brand::kind" -> timestamp
  const SENT_DEDUPE_TTL_MS = 10 * 60 * 1000;

  function makeSentTaskKey(bossName, brandName, kind) {
    return `${String(bossName || "").trim().toLowerCase()}::${String(brandName || "").trim().toLowerCase()}::${kind}`;
  }

  function wasRecentlySent(bossName, brandName, kind) {
    const key = makeSentTaskKey(bossName, brandName, kind);
    const ts = recentSentTasks.get(key);
    if (!ts) return false;
    if (Date.now() - ts > SENT_DEDUPE_TTL_MS) {
      recentSentTasks.delete(key);
      return false;
    }
    return true;
  }

  function markRecentlySent(bossName, brandName, kind) {
    const key = makeSentTaskKey(bossName, brandName, kind);
    recentSentTasks.set(key, Date.now());
  }

  function isSessionLiSelected(li) {
    if (!li) return false;
    if (li.classList.contains("selected") || li.classList.contains("active")) return true;
    const inner = li.querySelector(".friend-content, .friend-content-warp");
    if (inner && (inner.classList.contains("selected") || inner.classList.contains("active"))) {
      return true;
    }
    return Boolean(li.querySelector(".selected, .active"));
  }

  function doesHeaderMatchTarget(bossName, brandName) {
    const cleanBoss = String(bossName || "").trim();
    const cleanBrand = String(brandName || "").trim();
    if (!cleanBoss && !cleanBrand) return false;
    const header = document.querySelector(
      ".chat-conversation .top-info, .chat-conversation .user-info, .chat-conversation .base-info, .chat-user-info"
    );
    if (!header) return false;
    const headerTxt = (header.textContent || "").replace(/\s+/g, " ");
    if (cleanBoss && !headerTxt.includes(cleanBoss)) return false;
    if (cleanBrand && headerTxt.length > cleanBoss.length + 2 && !headerTxt.includes(cleanBrand)) {
      // 某些简版顶栏只显示 bossName 不显示公司名，仅在 header 包含明显其他公司时才不强求
      return Boolean(cleanBoss);
    }
    return true;
  }

  function isTargetAlreadyActive(li, bossName, brandName) {
    if (!document.querySelector("#chat-input")) return false;
    if (li && isSessionLiSelected(li)) {
      // 若顶栏存在且能读到对方姓名，额外确认顶栏与目标一致（防止列表高亮与右侧面板异步不同步）
      const header = document.querySelector(
        ".chat-conversation .top-info, .chat-conversation .user-info, .chat-conversation .base-info, .chat-user-info"
      );
      if (header && bossName) {
        const headerTxt = (header.textContent || "").replace(/\s+/g, " ");
        if (headerTxt.trim() && !headerTxt.includes(String(bossName).trim())) {
          return false;
        }
      }
      return true;
    }
    return doesHeaderMatchTarget(bossName, brandName);
  }

  async function waitForTargetSessionActive(li, bossName, brandName, timeoutMs = 1800) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (isTargetAlreadyActive(li, bossName, brandName)) {
        return true;
      }
      await Rules.sleep(80);
    }
    return isTargetAlreadyActive(li, bossName, brandName);
  }

  async function clickSessionLi(li, bossName, brandName) {
    if (!li) return false;
    if (isTargetAlreadyActive(li, bossName, brandName)) return true;

    const candidates = [
      li.querySelector(".friend-content-warp"),
      li.querySelector(".friend-content"),
      li
    ].filter(Boolean);

    for (const el of candidates) {
      await simulateClick(el);
      if (await waitForTargetSessionActive(li, bossName, brandName, 1400)) {
        await Rules.sleep(160);
        return true;
      }
      el.click();
      if (await waitForTargetSessionActive(li, bossName, brandName, 1200)) {
        await Rules.sleep(160);
        return true;
      }
    }
    // 严格校验：绝不在未确认切换到目标 HR 时盲目发送（防止发到上一个 HR 窗口造成重复发送）
    return isTargetAlreadyActive(li, bossName, brandName);
  }

  async function openChatSession(bossName, brandName, lookupTimeoutMs = 10000) {
    scrollSessionListToTop();
    const li = await waitForElement(() => {
      const warps = Array.from(document.querySelectorAll(".friend-content-warp"));
      const hit = matchChatWarp(warps, bossName, brandName);
      return hit ? hit.closest("li") || hit : null;
    }, lookupTimeoutMs);

    if (!li) return null;
    const opened = await clickSessionLi(li, bossName, brandName);
    return opened ? li : null;
  }

  async function sendOneTextMessage(text, blockContact) {
    if (blockContact) {
      const scan = Rules.scanSensitiveContact(text);
      if (scan.blocked) {
        return { ok: false, error: `命中高危联系方式词(${scan.hits.join("/")})已拦截` };
      }
    }

    const inputBox = await waitForElement("#chat-input", 10000);
    if (!inputBox) return { ok: false, error: "未找到聊天输入框(#chat-input)" };

    // 紧凑拟人输入准备时长（400ms ~ 1150ms）
    await Rules.sleep(Rules.estimateTypingDelayMs(text));

    inputBox.textContent = "";
    inputBox.focus();

    let inserted = false;
    try {
      inserted = document.execCommand("insertText", false, text);
    } catch (_) {
      inserted = false;
    }
    await Rules.sleep(Rules.randomInt(90, 180));

    if (!inserted || !(inputBox.textContent || "").trim()) {
      inputBox.textContent = text;
      inputBox.dispatchEvent(
        new InputEvent("input", { bubbles: true, data: text, inputType: "insertText" })
      );
      await Rules.sleep(Rules.randomInt(90, 180));
    }

    if (!(inputBox.textContent || "").trim()) {
      return { ok: false, error: "文字未能写入聊天输入框" };
    }

    const sendBtn = document.querySelector(".btn-send");
    if (sendBtn && !sendBtn.classList.contains("disabled")) {
      await simulateClick(sendBtn);
    } else {
      inputBox.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Enter",
          code: "Enter",
          keyCode: 13,
          which: 13,
          bubbles: true
        })
      );
    }
    return { ok: true };
  }

  async function sendMultiGreetings(renderedTexts, blockContact) {
    const items = (Array.isArray(renderedTexts) ? renderedTexts : [])
      .map((s) => String(s || "").trim())
      .filter(Boolean);

    if (items.length === 0) {
      return { ok: false, error: "自我介绍列表为空" };
    }

    let sentCount = 0;
    for (let i = 0; i < items.length; i++) {
      const risk = ns.BossApi && ns.BossApi.detectPageRisk();
      if (risk) {
        return { ok: false, error: risk, riskDetected: true };
      }

      const res = await sendOneTextMessage(items[i], blockContact);
      if (!res.ok) {
        return {
          ok: sentCount > 0,
          error: `第${i + 1}段失败: ${res.error}`
        };
      }
      sentCount += 1;
      if (i < items.length - 1) {
        await Rules.sleep(Rules.humanRandomDelay(450, 900));
      }
    }
    return { ok: true };
  }

  function findSendResumeTrigger() {
    const dcBtn = document.querySelector('.chat-controls [d-c="62009"]');
    const toolbarBtn = Array.from(document.querySelectorAll(".toolbar-btn")).find(
      (el) => (el.textContent || "").trim() === "发简历"
    );
    const wrapper = (dcBtn && dcBtn.closest(".toolbar-btn")) || toolbarBtn || dcBtn;
    const clickTarget =
      dcBtn ||
      (toolbarBtn && toolbarBtn.querySelector("[d-c], .toolbar-btn-content")) ||
      toolbarBtn;
    return { wrapper, clickTarget };
  }

  async function sendAttachmentResume(fallbackJobName) {
    await Rules.sleep(Rules.randomInt(350, 700));
    const found = await waitForElement(() => {
      const { wrapper, clickTarget } = findSendResumeTrigger();
      return clickTarget ? { wrapper, clickTarget } : null;
    }, 8000);

    if (!found || !found.clickTarget) return { ok: false, error: "未找到「发简历」按钮" };
    const isUnable =
      (found.wrapper && found.wrapper.classList.contains("unable")) ||
      found.clickTarget.classList.contains("unable");
    if (isUnable) {
      return { ok: false, error: "对方未回复，暂不可发附件简历", lockedByPlatform: true };
    }

    const positionName = getCurrentPositionName(fallbackJobName);
    await simulateClick(found.clickTarget);
    await Rules.sleep(Rules.randomInt(450, 750));

    // 若模拟点击未弹出面板，补一次原生 click 兜底（兼容内层自定义属性事件绑定）
    if (
      !document.querySelector(".panel-resume.sentence-popover") &&
      !document.querySelector("ul.resume-list")
    ) {
      found.clickTarget.click();
      await Rules.sleep(Rules.randomInt(450, 750));
    }

    const confirmDialog = document.querySelector(".panel-resume.sentence-popover");
    if (confirmDialog && confirmDialog.offsetParent !== null) {
      const confirmBtn = confirmDialog.querySelector(".btn-sure-v2");
      if (!confirmBtn) return { ok: false, error: "未找到简历发送确认按钮" };
      await simulateClick(confirmBtn);
      return { ok: true, method: "附件简历(单份直发)" };
    }

    const resumeList = await waitForElement("ul.resume-list", 7000);
    if (!resumeList) return { ok: false, error: "未弹出附件简历列表" };
    const resumeItems = Array.from(resumeList.querySelectorAll("li.list-item"));
    if (resumeItems.length === 0) return { ok: false, error: "附件简历列表为空" };

    const selected = Rules.matchResumeByPosition(resumeItems, positionName, (item) => {
      const nameEl = item.querySelector(".resume-name");
      return nameEl ? nameEl.textContent.trim() : "";
    });

    const matchedName = selected.querySelector(".resume-name")?.textContent?.trim() || "默认简历";
    await simulateClick(selected);
    await Rules.sleep(Rules.randomInt(300, 550));

    const sendBtn = await waitForElement("button.btn-v2.btn-sure-v2.btn-confirm", 7000);
    if (!sendBtn || sendBtn.disabled) {
      return { ok: false, error: "附件简历发送按钮不可用" };
    }
    await simulateClick(sendBtn);
    return { ok: true, method: `附件简历(${matchedName})` };
  }

  function countChatImages() {
    return document.querySelectorAll(".message-list img, .chat-conversation img").length;
  }

  async function sendImageResume(imageResumes, fallbackJobName) {
    if (!Array.isArray(imageResumes) || imageResumes.length === 0) {
      return { ok: false, error: "未上传图片简历" };
    }

    await Rules.sleep(Rules.humanRandomDelay(450, 850));

    const positionName = getCurrentPositionName(fallbackJobName);
    const selected = Rules.matchResumeByPosition(imageResumes, positionName, (item) => item.name);
    if (!selected || !selected.data) {
      return { ok: false, error: "图片简历数据无效" };
    }

    const fileInput = await waitForElement('.toolbar-btn-content.icon.btn-sendimg input[type="file"]', 8000);
    if (!fileInput) return { ok: false, error: "未找到图片发送控件" };

    const toolbarBtn = fileInput.closest(".toolbar-btn");
    if (toolbarBtn && toolbarBtn.classList.contains("unable")) {
      return { ok: false, error: "对方未回复，暂不可发送图片", lockedByPlatform: true };
    }

    let blob;
    try {
      blob = await (await fetch(selected.data)).blob();
    } catch (err) {
      return { ok: false, error: `解析图片简历失败: ${err.message}` };
    }

    const mime = selected.mime || blob.type || "image/jpeg";
    const file = new File([blob], selected.name || "resume.jpg", {
      type: mime,
      lastModified: Date.now()
    });
    const dt = new DataTransfer();
    dt.items.add(file);

    const hasMessageBox = Boolean(document.querySelector(".message-list, .chat-conversation"));
    const beforeCount = hasMessageBox ? countChatImages() : 0;

    fileInput.files = dt.files;
    fileInput.dispatchEvent(new Event("change", { bubbles: true }));

    if (!hasMessageBox) {
      await Rules.sleep(1200);
      return { ok: true, method: `图片简历(${selected.name})` };
    }

    const deadline = Date.now() + 15000;
    while (Date.now() < deadline) {
      if (countChatImages() > beforeCount) {
        return { ok: true, method: `图片简历(${selected.name})` };
      }
      await Rules.sleep(150);
    }
    return { ok: false, error: "15s 内未检测到新图片消息上屏" };
  }

  // ================================ 批次合并发送（单次打开会话连续执行） ================================

  async function executeChatBatch(batchMsg) {
    if (!isChatPage()) {
      return { success: false, error: "当前页面非 BOSS 聊天页" };
    }

    const risk = ns.BossApi && ns.BossApi.detectPageRisk();
    if (risk) {
      return { success: false, error: risk, riskDetected: true };
    }

    const lookupMs = Number(batchMsg.fastLookupMs) || 9000;
    const li = await openChatSession(batchMsg.bossName, batchMsg.brandName, lookupMs);
    if (!li) {
      return {
        success: false,
        sessionNotFound: true,
        error: `未找到会话(${batchMsg.bossName || batchMsg.brandName || "未知"})`
      };
    }

    const stored = await chrome.storage.local.get([STORAGE_KEYS.CONFIG, STORAGE_KEYS.IMAGE_RESUMES]);
    const config = Rules.mergeConfig(stored[STORAGE_KEYS.CONFIG]);
    const imageResumes = Array.isArray(stored[STORAGE_KEYS.IMAGE_RESUMES])
      ? stored[STORAGE_KEYS.IMAGE_RESUMES]
      : [];

    const tasks = Array.isArray(batchMsg.tasks) ? batchMsg.tasks : [];
    const results = [];
    let allOk = true;

    for (let i = 0; i < tasks.length; i++) {
      const kind = tasks[i];
      const stepRisk = ns.BossApi && ns.BossApi.detectPageRisk();
      if (stepRisk) {
        results.push(`${kind}:风控拦截(${stepRisk})`);
        return { success: false, results, riskDetected: true, error: stepRisk };
      }

      if (wasRecentlySent(batchMsg.bossName, batchMsg.brandName, kind)) {
        results.push(`${kind}:已防重跳过`);
        continue;
      }

      let res;
      if (kind === "greeting") {
        const texts =
          Array.isArray(batchMsg.renderedGreetings) && batchMsg.renderedGreetings.length > 0
            ? batchMsg.renderedGreetings
            : (config.greetingsList || []).map((g) =>
                Rules.renderGreetingTemplate(g.content, {
                  bossName: batchMsg.bossName,
                  brandName: batchMsg.brandName,
                  jobName: batchMsg.jobName
                })
              );
        res = await sendMultiGreetings(texts, config.safety.blockContactInText);
      } else if (kind === "resume") {
        res = await sendAttachmentResume(batchMsg.jobName);
      } else if (kind === "image") {
        res = await sendImageResume(imageResumes, batchMsg.jobName);
      } else {
        res = { ok: false, error: `未知任务(${kind})` };
      }

      if (res && res.riskDetected) {
        results.push(`${kind}:风控拦截(${res.error || "验证"})`);
        return { success: false, results, riskDetected: true, error: res.error };
      }

      const ok = Boolean(res && res.ok);
      if (ok) {
        markRecentlySent(batchMsg.bossName, batchMsg.brandName, kind);
      } else {
        allOk = false;
      }
      results.push(`${kind}:${ok ? "成功" : `失败(${(res && res.error) || "未知"})`}`);

      if (i < tasks.length - 1) {
        await Rules.sleep(Rules.randomInt(260, 480));
      }
    }

    return { success: allOk, results };
  }

  // ================================ HR 回复巡检与自动发简历引擎 ================================

  function hasVisibleUnreadBadge(li) {
    if (!li) return false;
    const badges = li.querySelectorAll(
      ".notice-badge, .badge-count, .unread-num, .red-dot, [class*='notice-badge'], [class*='unread']"
    );
    for (const b of badges) {
      if (!b || b.offsetParent === null) continue;
      const style = window.getComputedStyle(b);
      if (style.display === "none" || style.visibility === "hidden" || Number(style.opacity) === 0) {
        continue;
      }
      const txt = (b.textContent || "").trim();
      if (txt === "0") continue;
      const rect = b.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) return true;
    }
    return false;
  }

  function hasAlreadySentResumeInDom(mode) {
    const box = document.querySelector(".chat-conversation, .message-list");
    if (!box) return false;
    const fullText = (box.innerText || "").replace(/\s+/g, " ");
    if (/附件简历已发送|已向对方发送附件简历|对方已接收您的附件简历|您已同意发送附件简历/.test(fullText)) {
      return true;
    }
    const myItems = Array.from(box.querySelectorAll(".item-myself, [class*='item-myself']"));
    for (const item of myItems) {
      if (item.querySelector(".item-resume, [class*='resume-card'], [href*='resume']")) {
        return true;
      }
      const txt = (item.innerText || "").trim();
      if (/\.pdf\b|附件简历/i.test(txt)) {
        return true;
      }
      if (mode !== "attachment_only") {
        const imgs = Array.from(item.querySelectorAll("img")).filter(
          (img) => !img.closest(".figure, .avatar, [class*='avatar']")
        );
        if (imgs.length > 0) return true;
      }
    }
    return false;
  }

  function findResumeRequestAgreeButton() {
    const box = document.querySelector(".chat-conversation, .message-list");
    if (!box) return null;
    const cards = Array.from(
      box.querySelectorAll(".item-friend, .message-card-wrap, .message-card, [class*='card']")
    );
    for (const card of cards) {
      const txt = (card.innerText || "").replace(/\s+/g, " ");
      if (!/想要一份您的附件简历|想查看您的附件简历|请求查看您的附件简历/.test(txt)) continue;
      const btns = Array.from(card.querySelectorAll("button, a, span"));
      const agreeBtn = btns.find((b) => {
        const label = (b.textContent || "").trim();
        if (label !== "同意") return false;
        if (b.disabled || b.classList.contains("disabled") || b.classList.contains("unable")) {
          return false;
        }
        return b.offsetParent !== null;
      });
      if (agreeBtn) return agreeBtn;
    }
    return null;
  }

  function readLatestFriendReplyText() {
    const box = document.querySelector(".chat-conversation, .message-list");
    if (!box) return "";
    const friendItems = Array.from(box.querySelectorAll(".item-friend, [class*='item-friend']"));
    if (friendItems.length === 0) return "";
    const recent = friendItems.slice(-2).map((el) => {
      const textNode = el.querySelector(".text, .message-content, p") || el;
      return (textNode.innerText || "").replace(/\s+/g, " ").trim();
    });
    return recent.filter(Boolean).join(" / ");
  }

  function isResumeToolbarUnlocked(mode, hasImages) {
    const { wrapper, clickTarget } = findSendResumeTrigger();
    const attachReady =
      Boolean(clickTarget) &&
      !(wrapper && wrapper.classList.contains("unable")) &&
      !clickTarget.classList.contains("unable");

    const fileInput = document.querySelector('.toolbar-btn-content.icon.btn-sendimg input[type="file"]');
    const imgWrapper = fileInput && fileInput.closest(".toolbar-btn");
    const imgReady =
      hasImages && Boolean(fileInput) && !(imgWrapper && imgWrapper.classList.contains("unable"));

    if (mode === "attachment_only") return attachReady;
    if (mode === "image_only") return imgReady;
    return attachReady || imgReady;
  }

  async function scanUnreadAndSendResume(options = {}) {
    if (!isChatPage()) {
      return { ok: false, error: "当前页面非 BOSS 聊天页" };
    }

    const risk = ns.BossApi && ns.BossApi.detectPageRisk();
    if (risk) {
      return { ok: false, error: risk, riskDetected: true };
    }

    scrollSessionListToTop();
    // 等待会话列表挂载
    await waitForElement(".friend-content-warp", 6000);
    await Rules.sleep(250);

    const stored = await chrome.storage.local.get([STORAGE_KEYS.CONFIG, STORAGE_KEYS.IMAGE_RESUMES]);
    const config = Rules.mergeConfig(stored[STORAGE_KEYS.CONFIG]);
    const replyCfg = config.autoReplyResume;
    const imageResumes = Array.isArray(stored[STORAGE_KEYS.IMAGE_RESUMES])
      ? stored[STORAGE_KEYS.IMAGE_RESUMES]
      : [];

    const sentSet = new Set(Array.isArray(options.sentKeys) ? options.sentKeys : []);
    const dryRun = options.dryRun !== undefined ? Boolean(options.dryRun) : Boolean(config.dryRun);
    const maxProcess = Math.max(1, Number(options.maxProcess) || replyCfg.maxProcessPerScan || 5);
    const isManual = options.triggerSource === "manual";

    const warps = Array.from(document.querySelectorAll(".friend-content-warp"));
    const candidates = [];

    // 1. 优先收集带可见未读红点且未在已发简历账本中的会话
    for (const warp of warps) {
      const li = warp.closest("li") || warp;
      if (!hasVisibleUnreadBadge(li)) continue;
      const info = extractWarpInfo(warp);
      const hrResumeKey = Rules.buildHrResumeKey(info.bossName, info.brandName);
      if (hrResumeKey && sentSet.has(hrResumeKey)) continue;
      candidates.push({ li, ...info, hrResumeKey, fromUnread: true });
      if (candidates.length >= maxProcess) break;
    }

    // 2. 若是用户手动点「巡检回复发简历」，补充扫描顶部前 6 个近期有互动（摘要非我方[送达]/[未读]）且未发过简历的会话
    if (isManual && candidates.length < maxProcess) {
      const topSlice = warps.slice(0, 6);
      for (const warp of topSlice) {
        if (candidates.length >= maxProcess) break;
        const li = warp.closest("li") || warp;
        if (candidates.some((c) => c.li === li)) continue;
        const info = extractWarpInfo(warp);
        if (/\[送达\]|\[未读\]/.test(info.summary)) continue;
        const hrResumeKey = Rules.buildHrResumeKey(info.bossName, info.brandName);
        if (hrResumeKey && sentSet.has(hrResumeKey)) continue;
        candidates.push({ li, ...info, hrResumeKey, fromUnread: false });
      }
    }

    if (candidates.length === 0) {
      return {
        ok: true,
        unreadFound: 0,
        sentCount: 0,
        skippedCount: 0,
        items: []
      };
    }

    const items = [];
    let sentCount = 0;
    let skippedCount = 0;

    for (let i = 0; i < candidates.length; i++) {
      const stepRisk = ns.BossApi && ns.BossApi.detectPageRisk();
      if (stepRisk) {
        return { ok: false, error: stepRisk, riskDetected: true, items };
      }

      const cand = candidates[i];
      const opened = await clickSessionLi(cand.li, cand.bossName, cand.brandName);
      if (!opened) {
        skippedCount += 1;
        continue;
      }

      // 留短暂时间让右侧消息流渲染完成
      await Rules.sleep(Rules.randomInt(380, 620));
      const jobName = getCurrentPositionName("");

      // 校验 A：DOM 内是否已经发过简历（双重幂等）
      if (hasAlreadySentResumeInDom(replyCfg.mode)) {
        skippedCount += 1;
        items.push({
          bossName: cand.bossName,
          brandName: cand.brandName,
          jobName,
          hrResumeKey: cand.hrResumeKey,
          sent: false,
          markHandled: true,
          action: "already_sent",
          detail: "会话内已有历史已发简历，自动防重跳过"
        });
        continue;
      }

      // 校验 B：必须存在对方发来的消息（.item-friend）
      const replyText = readLatestFriendReplyText();
      const agreeBtn = replyCfg.autoAgreeRequestCard ? findResumeRequestAgreeButton() : null;

      if (!replyText && !agreeBtn) {
        skippedCount += 1;
        continue;
      }

      // 校验 C：婉拒/负面意图拦截（绝不给已拒绝的 HR 尬发简历）
      if (!agreeBtn && replyCfg.skipNegativeReply) {
        const intent = Rules.classifyHrReplyIntent(replyText);
        if (!intent.shouldSend) {
          skippedCount += 1;
          items.push({
            bossName: cand.bossName,
            brandName: cand.brandName,
            jobName,
            hrResumeKey: cand.hrResumeKey,
            replyPreview: replyText,
            sent: false,
            markHandled: intent.intent === "negative",
            action: intent.intent === "negative" ? "skipped_negative" : "skipped",
            detail: intent.reason
          });
          continue;
        }
      }

      // 试运行预览模式：仅检查权限并输出预览，不真点发送
      if (dryRun) {
        const unlocked = Boolean(agreeBtn) || isResumeToolbarUnlocked(replyCfg.mode, imageResumes.length > 0);
        if (unlocked) {
          sentCount += 1;
          items.push({
            bossName: cand.bossName,
            brandName: cand.brandName,
            jobName,
            hrResumeKey: cand.hrResumeKey,
            replyPreview: replyText,
            sent: false,
            markHandled: false,
            action: "dryrun_hit",
            detail: agreeBtn ? "[试运行] 可点击同意求简历卡片" : `[试运行] 已解锁可自动发送简历(${replyCfg.mode})`
          });
        } else {
          skippedCount += 1;
        }
        continue;
      }

      // 正式发送执行
      const sendDetails = [];
      let anySent = false;

      // 1. 优先响应 HR 主动发起的「求简历」同意卡片
      if (agreeBtn) {
        await simulateClick(agreeBtn);
        await Rules.sleep(Rules.randomInt(500, 850));
        anySent = true;
        sendDetails.push("同意求简历卡片");
      }

      // 2. 按配置的简历模式发送平台附件简历 / 图片简历
      const needAttach =
        !anySent &&
        (replyCfg.mode === "attachment_first" ||
          replyCfg.mode === "attachment_only" ||
          replyCfg.mode === "both");

      let attachOk = false;
      if (needAttach) {
        const attRes = await sendAttachmentResume(jobName);
        if (attRes.ok) {
          attachOk = true;
          anySent = true;
          sendDetails.push(attRes.method || "附件简历");
        }
      }

      const needImage =
        imageResumes.length > 0 &&
        (replyCfg.mode === "image_only" ||
          replyCfg.mode === "both" ||
          (replyCfg.mode === "attachment_first" && !anySent && !attachOk));

      if (needImage) {
        if (anySent) await Rules.sleep(Rules.randomInt(500, 900));
        const imgRes = await sendImageResume(imageResumes, jobName);
        if (imgRes.ok) {
          anySent = true;
          sendDetails.push(imgRes.method || "图片简历");
        }
      }

      if (anySent) {
        sentCount += 1;
        if (cand.hrResumeKey) sentSet.add(cand.hrResumeKey);
        items.push({
          bossName: cand.bossName,
          brandName: cand.brandName,
          jobName,
          hrResumeKey: cand.hrResumeKey,
          replyPreview: replyText,
          sent: true,
          markHandled: true,
          action: "sent",
          detail: sendDetails.join(" + ")
        });
      } else {
        skippedCount += 1;
        items.push({
          bossName: cand.bossName,
          brandName: cand.brandName,
          jobName,
          hrResumeKey: cand.hrResumeKey,
          replyPreview: replyText,
          sent: false,
          markHandled: false,
          action: "send_failed",
          detail: "发简历控件暂未解锁或未配置可用简历"
        });
      }

      if (i < candidates.length - 1) {
        await Rules.sleep(Rules.humanRandomDelay(750, 1400));
      }
    }

    return {
      ok: true,
      unreadFound: candidates.length,
      sentCount,
      skippedCount,
      items
    };
  }

  // 兼容旧单条任务路由
  async function executeLegacySingleTask(task) {
    const batchRes = await executeChatBatch({
      tasks: [task.kind],
      bossName: task.bossName,
      brandName: task.brandName,
      jobName: task.jobName,
      renderedGreetings: task.renderedGreetings,
      fastLookupMs: 10000
    });
    return {
      ok: Boolean(batchRes.success),
      error: batchRes.error || "",
      riskDetected: Boolean(batchRes.riskDetected)
    };
  }

  if (chrome.runtime && chrome.runtime.onMessage) {
    chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
      if (!msg) return false;
      if (msg.type === "CHAT_PING") {
        if (!isChatPage()) return false;
        sendResponse({ ok: true });
        return false;
      }
      if (msg.type === "DO_CHAT_BATCH") {
        if (!isChatPage()) {
          sendResponse({ success: false, error: "当前标签页不在聊天页" });
          return false;
        }
        executeChatBatch(msg)
          .then(sendResponse)
          .catch((err) =>
            sendResponse({ success: false, error: err && err.message ? err.message : "批量发送异常" })
          );
        return true;
      }
      if (msg.type === "SCAN_UNREAD_AND_SEND_RESUME") {
        if (!isChatPage()) {
          sendResponse({ ok: false, error: "当前标签页不在聊天页" });
          return false;
        }
        scanUnreadAndSendResume(msg)
          .then(sendResponse)
          .catch((err) =>
            sendResponse({ ok: false, error: err && err.message ? err.message : "巡检回复异常" })
          );
        return true;
      }
      if (msg.type === "DO_CHAT_TASK") {
        if (!isChatPage()) {
          sendResponse({ ok: false, error: "当前标签页不在聊天页" });
          return false;
        }
        executeLegacySingleTask(msg)
          .then(sendResponse)
          .catch((err) => sendResponse({ ok: false, error: err && err.message ? err.message : "发送异常" }));
        return true;
      }
      return false;
    });
  }
})(window);
