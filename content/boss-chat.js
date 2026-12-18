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
    await Rules.sleep(Rules.randomInt(25, 55));
    fire("mousemove");
    await Rules.sleep(Rules.randomInt(25, 55));
    fire("mousedown", { button: 0 });
    await Rules.sleep(Rules.randomInt(30, 70));
    fire("mouseup", { button: 0 });
    await Rules.sleep(Rules.randomInt(25, 55));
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

  function getCurrentPositionName(fallbackJobName) {
    const el =
      document.querySelector(".position-name") ||
      document.querySelector(".job-name") ||
      document.querySelector('[class*="position-content"] .left-content .position-name');
    const txt = el ? el.textContent.trim() : "";
    return txt || String(fallbackJobName || "").trim();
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

  async function openChatSession(bossName, brandName) {
    const li = await waitForElement(() => {
      const warps = Array.from(document.querySelectorAll(".friend-content-warp"));
      const hit = matchChatWarp(warps, bossName, brandName);
      return hit ? hit.closest("li") || hit : null;
    }, 12000);

    if (!li) return null;

    const convOpened = () => Boolean(document.querySelector("#chat-input"));
    const candidates = [
      li.querySelector(".friend-content-warp"),
      li.querySelector(".friend-content"),
      li
    ].filter(Boolean);

    for (const el of candidates) {
      await simulateClick(el);
      await Rules.sleep(Rules.randomInt(500, 850));
      if (convOpened()) return li;
      el.click();
      await Rules.sleep(Rules.randomInt(450, 750));
      if (convOpened()) return li;
    }
    return convOpened() ? li : null;
  }

  async function sendOneTextMessage(text, blockContact) {
    if (blockContact) {
      const scan = Rules.scanSensitiveContact(text);
      if (scan.blocked) {
        return { ok: false, error: `命中高危联系方式词(${scan.hits.join("/")})已拦截` };
      }
    }

    const inputBox = await waitForElement("#chat-input", 15000);
    if (!inputBox) return { ok: false, error: "未找到聊天输入框(#chat-input)" };

    // 按文案字数模拟真人思考/打字节奏，避免毫秒级连发
    await Rules.sleep(Rules.estimateTypingDelayMs(text));

    inputBox.textContent = "";
    inputBox.focus();

    let inserted = false;
    try {
      inserted = document.execCommand("insertText", false, text);
    } catch (_) {
      inserted = false;
    }
    await Rules.sleep(Rules.randomInt(180, 360));

    if (!inserted || !(inputBox.textContent || "").trim()) {
      inputBox.textContent = text;
      inputBox.dispatchEvent(
        new InputEvent("input", { bubbles: true, data: text, inputType: "insertText" })
      );
      await Rules.sleep(Rules.randomInt(180, 360));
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
        await Rules.sleep(Rules.humanRandomDelay(900, 2200));
      }
    }
    return { ok: true };
  }

  async function sendAttachmentResume(fallbackJobName) {
    await Rules.sleep(Rules.randomInt(900, 1800));
    const resumeBtn = await waitForElement(() => {
      return Array.from(document.querySelectorAll(".toolbar-btn")).find(
        (el) => (el.textContent || "").trim() === "发简历"
      );
    }, 12000);

    if (!resumeBtn) return { ok: false, error: "未找到「发简历」按钮" };
    if (resumeBtn.classList.contains("unable")) {
      return { ok: false, error: "对方未回复，暂不可发附件简历" };
    }

    const positionName = getCurrentPositionName(fallbackJobName);
    await simulateClick(resumeBtn);
    await Rules.sleep(Rules.randomInt(850, 1400));

    const confirmDialog = document.querySelector(".panel-resume.sentence-popover");
    if (confirmDialog) {
      const confirmBtn = confirmDialog.querySelector(".btn-sure-v2");
      if (!confirmBtn) return { ok: false, error: "未找到简历发送确认按钮" };
      await simulateClick(confirmBtn);
      return { ok: true };
    }

    const resumeList = await waitForElement("ul.resume-list", 10000);
    if (!resumeList) return { ok: false, error: "未弹出附件简历列表" };
    const resumeItems = Array.from(resumeList.querySelectorAll("li.list-item"));
    if (resumeItems.length === 0) return { ok: false, error: "附件简历列表为空" };

    const selected = Rules.matchResumeByPosition(resumeItems, positionName, (item) => {
      const nameEl = item.querySelector(".resume-name");
      return nameEl ? nameEl.textContent.trim() : "";
    });

    await simulateClick(selected);
    await Rules.sleep(Rules.randomInt(450, 850));

    const sendBtn = await waitForElement("button.btn-v2.btn-sure-v2.btn-confirm", 10000);
    if (!sendBtn || sendBtn.disabled) {
      return { ok: false, error: "附件简历发送按钮不可用" };
    }
    await simulateClick(sendBtn);
    return { ok: true };
  }

  function countChatImages() {
    return document.querySelectorAll(".message-list img, .chat-conversation img").length;
  }

  async function sendImageResume(imageResumes, fallbackJobName) {
    if (!Array.isArray(imageResumes) || imageResumes.length === 0) {
      return { ok: false, error: "未上传图片简历" };
    }

    await Rules.sleep(Rules.humanRandomDelay(1300, 2500));

    const positionName = getCurrentPositionName(fallbackJobName);
    const selected = Rules.matchResumeByPosition(imageResumes, positionName, (item) => item.name);
    if (!selected || !selected.data) {
      return { ok: false, error: "图片简历数据无效" };
    }

    const fileInput = await waitForElement('.toolbar-btn-content.icon.btn-sendimg input[type="file"]', 12000);
    if (!fileInput) return { ok: false, error: "未找到图片发送控件" };

    const toolbarBtn = fileInput.closest(".toolbar-btn");
    if (toolbarBtn && toolbarBtn.classList.contains("unable")) {
      return { ok: false, error: "对方未回复，暂不可发送图片" };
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
      await Rules.sleep(1800);
      return { ok: true };
    }

    const deadline = Date.now() + 15000;
    while (Date.now() < deadline) {
      if (countChatImages() > beforeCount) {
        return { ok: true };
      }
      await Rules.sleep(300);
    }
    return { ok: false, error: "15s 内未检测到新图片消息上屏" };
  }

  async function executeChatTask(task) {
    if (!isChatPage()) {
      return { ok: false, error: "当前页面非 BOSS 聊天页" };
    }

    const risk = ns.BossApi && ns.BossApi.detectPageRisk();
    if (risk) {
      return { ok: false, error: risk, riskDetected: true };
    }

    const li = await openChatSession(task.bossName, task.brandName);
    if (!li) {
      return { ok: false, error: `未找到会话(${task.bossName || task.brandName || "未知"})` };
    }

    const stored = await chrome.storage.local.get([STORAGE_KEYS.CONFIG, STORAGE_KEYS.IMAGE_RESUMES]);
    const config = Rules.mergeConfig(stored[STORAGE_KEYS.CONFIG]);
    const imageResumes = Array.isArray(stored[STORAGE_KEYS.IMAGE_RESUMES])
      ? stored[STORAGE_KEYS.IMAGE_RESUMES]
      : [];

    if (task.kind === "greeting") {
      const texts =
        Array.isArray(task.renderedGreetings) && task.renderedGreetings.length > 0
          ? task.renderedGreetings
          : (config.greetingsList || []).map((g) =>
              Rules.renderGreetingTemplate(g.content, {
                bossName: task.bossName,
                brandName: task.brandName,
                jobName: task.jobName
              })
            );
      return sendMultiGreetings(texts, config.safety.blockContactInText);
    }
    if (task.kind === "resume") {
      return sendAttachmentResume(task.jobName);
    }
    if (task.kind === "image") {
      return sendImageResume(imageResumes, task.jobName);
    }
    return { ok: false, error: `未知聊天任务类型: ${task.kind}` };
  }

  if (chrome.runtime && chrome.runtime.onMessage) {
    chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
      if (!msg) return false;
      if (msg.type === "CHAT_PING") {
        if (!isChatPage()) return false;
        sendResponse({ ok: true });
        return false;
      }
      if (msg.type === "DO_CHAT_TASK") {
        if (!isChatPage()) {
          sendResponse({ ok: false, error: "当前标签页不在聊天页" });
          return false;
        }
        executeChatTask(msg)
          .then(sendResponse)
          .catch((err) => sendResponse({ ok: false, error: err && err.message ? err.message : "发送异常" }));
        return true;
      }
      return false;
    });
  }
})(window);
