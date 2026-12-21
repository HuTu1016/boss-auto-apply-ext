import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "..");

function loadSharedRuntime() {
  const sandbox = { self: {} };
  sandbox.window = sandbox.self;
  const ctx = vm.createContext(sandbox);
  for (const rel of ["shared/defaults.js", "shared/rules.js"]) {
    const code = fs.readFileSync(path.join(rootDir, rel), "utf8");
    vm.runInContext(code, ctx, { filename: rel });
  }
  return sandbox.self.AutoApply;
}

const { DEFAULT_CONFIG, Rules } = loadSharedRuntime();
const toPlain = (v) => JSON.parse(JSON.stringify(v));

test("parseSalaryToK: 支持 K/万/混合单位/元月/面议/日薪识别", () => {
  assert.deepEqual(toPlain(Rules.parseSalaryToK("8-15K")), {
    minK: 8,
    maxK: 15,
    months: 12,
    negotiable: false,
    raw: "8-15K"
  });
  assert.deepEqual(toPlain(Rules.parseSalaryToK("10-15K·13薪")), {
    minK: 10,
    maxK: 15,
    months: 13,
    negotiable: false,
    raw: "10-15K·13薪"
  });
  assert.deepEqual(toPlain(Rules.parseSalaryToK("0.8-1.5万·14薪")), {
    minK: 8,
    maxK: 15,
    months: 14,
    negotiable: false,
    raw: "0.8-1.5万·14薪"
  });
  assert.deepEqual(toPlain(Rules.parseSalaryToK("8千-1.5万")), {
    minK: 8,
    maxK: 15,
    months: 12,
    negotiable: false,
    raw: "8千-1.5万"
  });
  assert.deepEqual(toPlain(Rules.parseSalaryToK("8000-15000元/月")), {
    minK: 8,
    maxK: 15,
    months: 12,
    negotiable: false,
    raw: "8000-15000元/月"
  });
  assert.equal(Rules.parseSalaryToK("薪资面议").negotiable, true);
  assert.equal(Rules.parseSalaryToK("200-300元/天").unsupportedUnit, true);
  assert.equal(Rules.parseSalaryToK("45元/时").unsupportedUnit, true);
});

test("matchSalary: 校验 overlap 与 strict 模式、面议跳过与发薪月数", () => {
  const cfg = Rules.mergeConfig({});
  assert.equal(Rules.matchSalary("10-18K", cfg).ok, true); // 与 8-15K 有交集
  assert.equal(Rules.matchSalary("4-7K", cfg).ok, false);
  assert.equal(Rules.matchSalary("16-25K", cfg).ok, false);
  assert.equal(Rules.matchSalary("面议", cfg).ok, false);
  assert.equal(Rules.matchSalary("200-300元/天", cfg).ok, false);

  const strictCfg = Rules.mergeConfig({ salaryMode: "strict", salaryMonthsMin: 13 });
  assert.equal(Rules.matchSalary("10-18K·13薪", strictCfg).ok, false);
  assert.equal(Rules.matchSalary("9-15K·12薪", strictCfg).ok, false);
  assert.equal(Rules.matchSalary("9-15K·13薪", strictCfg).ok, true);
});

test("matchStaticJob: 关键词、默认黑名单、地点拼写兼容、猎头/认证与持久化去重", () => {
  const cfg = Rules.mergeConfig({
    locInclude: ["西湖区"],
    excludeHeadhunters: true,
    requireCertBoss: true
  });

  const goodJob = {
    platform: "boss",
    encryptJobId: "job001",
    encryptBossId: "boss001",
    jobName: "Java AI Agent 后端开发工程师",
    brandName: "某互联网科技公司",
    salaryDesc: "10-15K·13薪",
    cityName: "杭州",
    areaDistrict: "西湖区",
    businessDistrict: "文三路",
    bossCert: 1,
    goldHunter: 0
  };
  assert.equal(Rules.matchStaticJob(goodJob, cfg, new Set()).pass, true);

  // 历史拼写 businessDistrice 也兼容
  const legacyLocJob = {
    ...goodJob,
    areaDistrict: "",
    businessDistrict: undefined,
    businessDistrice: "西湖区黄龙"
  };
  assert.equal(Rules.matchStaticJob(legacyLocJob, cfg, new Set()).pass, true);

  // 公司黑名单默认拦截“贝奥利智能科技有限公司”
  const blacklisted = { ...goodJob, brandName: "杭州贝奥利智能科技有限公司" };
  const blackRes = Rules.matchStaticJob(blacklisted, cfg, new Set());
  assert.equal(blackRes.pass, false);
  assert.match(blackRes.reason, /黑名单/);

  // 猎头过滤
  const hunterJob = { ...goodJob, goldHunter: 1 };
  assert.equal(Rules.matchStaticJob(hunterJob, cfg, new Set()).pass, false);

  // 持久化去重（按 jobId 或按 HR）
  const keys = Rules.buildJobKeys(goodJob);
  assert.equal(Rules.matchStaticJob(goodJob, cfg, new Set([keys.jobKey])).pass, false);
  assert.equal(Rules.matchStaticJob({ ...goodJob, encryptJobId: "job002" }, cfg, new Set([keys.hrKey])).pass, false);
});

test("HR 活跃度判定: 在线免详情优化、严格模式与不活跃标签拦截", () => {
  const cfg = Rules.mergeConfig({});
  assert.equal(Rules.needsDetailForHrActivity({ bossOnline: true }, cfg), false);
  assert.equal(Rules.needsDetailForHrActivity({ bossOnline: false }, cfg), true);

  // 默认仅选「在线」：在线命中，非在线拦截（0 详情接口调用）
  assert.equal(Rules.matchHrActivity("", true, cfg).ok, true);
  assert.equal(Rules.matchHrActivity("今日活跃", false, cfg).ok, false);

  // 多选近期活跃时，支持匹配今日活跃并拦截半年前活跃
  const multiCfg = Rules.mergeConfig({ recruiterActivityStatus: ["在线", "刚刚活跃", "今日活跃"] });
  assert.equal(Rules.matchHrActivity("今日活跃", false, multiCfg).ok, true);
  assert.equal(Rules.matchHrActivity("半年前活跃", false, multiCfg).ok, false);
  assert.equal(Rules.matchHrActivity("", false, multiCfg).ok, false);

  const looseCfg = Rules.mergeConfig({ recruiterActivityStatus: ["在线", "今日活跃"], hrStrictMode: false });
  assert.equal(Rules.matchHrActivity("", false, looseCfg).ok, true);
});

test("配额与定时逻辑: 默认高效稳健 60+60=120/日 及 150/日 高配档均严格封顶", () => {
  const safeCfg = Rules.mergeConfig({});
  assert.equal(safeCfg.schedule.morningCap, 60);
  assert.equal(safeCfg.schedule.afternoonCap, 60);
  assert.equal(safeCfg.schedule.dailyCap, 120);
  assert.equal(safeCfg.safety.hourlyCap, 60);
  assert.equal(
    Rules.computeQuotaStatus({ morning: 60, afternoon: 0, total: 60 }, safeCfg, "morning", 10).allowed,
    false
  );

  // 切到 75+75=150 高配档时同样严格封顶
  const cfg = Rules.mergeConfig({
    schedule: { morningCap: 75, afternoonCap: 75, dailyCap: 150 },
    safety: { hourlyCap: 35 }
  });
  assert.equal(cfg.schedule.morningCap, 75);
  assert.equal(cfg.schedule.afternoonCap, 75);
  assert.equal(cfg.schedule.dailyCap, 150);

  assert.equal(
    Rules.computeQuotaStatus({ morning: 74, afternoon: 0, total: 74 }, cfg, "morning", 10).allowed,
    true
  );
  assert.equal(
    Rules.computeQuotaStatus({ morning: 75, afternoon: 0, total: 75 }, cfg, "morning", 10).allowed,
    false
  );
  assert.equal(
    Rules.computeQuotaStatus({ morning: 75, afternoon: 74, total: 149 }, cfg, "afternoon", 10).allowed,
    true
  );
  assert.equal(
    Rules.computeQuotaStatus({ morning: 75, afternoon: 75, total: 150 }, cfg, "afternoon", 10).allowed,
    false
  );
  // 即使单独把上午调高，日上限 150 仍兜底拦住
  assert.equal(
    Rules.computeQuotaStatus({ morning: 100, afternoon: 50, total: 150 }, cfg, "afternoon", 10).allowed,
    false
  );

  // 批次自动判定
  const morningNow = new Date(2026, 11, 18, 10, 35, 0);
  const afternoonNow = new Date(2026, 11, 18, 14, 30, 0);
  assert.equal(Rules.resolveBatchName(cfg, { morning: 10, afternoon: 0, total: 10 }, null, morningNow), "morning");
  assert.equal(Rules.resolveBatchName(cfg, { morning: 75, afternoon: 0, total: 75 }, null, morningNow), "afternoon");
  assert.equal(Rules.resolveBatchName(cfg, { morning: 10, afternoon: 0, total: 10 }, null, afternoonNow), "afternoon");

  // 闹钟下一次触发时间必在未来
  const nextMorning = Rules.nextTriggerTimestamp("10:30", morningNow);
  assert.ok(nextMorning > morningNow.getTime());
  assert.equal(new Date(nextMorning).getDate(), 19);
});

test("matchResumeByPosition 与 buildCsv: 智能匹配图片简历和 CSV 转义", () => {
  const resumes = [
    { id: "1", name: "通用后端简历.jpg" },
    { id: "2", name: "Java_AI_Agent开发.png" }
  ];
  assert.equal(Rules.matchResumeByPosition(resumes, "Java_AI_Agent开发工程师", (r) => r.name).id, "2");
  assert.equal(Rules.matchResumeByPosition(resumes, "前端工程师", (r) => r.name).id, "1");

  const csv = Rules.buildCsv([
    {
      time: "2026-12-18T06:30:00Z",
      platform: "boss",
      batch: "morning",
      company: '测试"引号",公司',
      title: "Java开发",
      salary: "10-15K",
      hrName: "王女士",
      hrActivity: "今日活跃",
      chatResult: "多段自我介绍:成功",
      url: "https://www.zhipin.com/job_detail/xxx.html"
    }
  ]);
  assert.ok(csv.startsWith("\uFEFFtime,platform,batch,company"));
  assert.ok(csv.includes('"测试""引号"",公司"'));
});

test("DEFAULT_CONFIG 满足方案 B 高效稳健默认值与配置规范化边界", () => {
  assert.equal(DEFAULT_CONFIG.allowDirectDetailApi, false);
  assert.deepEqual(toPlain(DEFAULT_CONFIG.recruiterActivityStatus), ["在线"]);
  assert.deepEqual(toPlain(DEFAULT_CONFIG.jobInclude), ["java", "ai", "agent", "大模型", "后端"]);
  assert.deepEqual(toPlain(DEFAULT_CONFIG.companyBlacklist), ["贝奥利智能科技有限公司"]);
  assert.equal(DEFAULT_CONFIG.salaryMinK, 8);
  assert.equal(DEFAULT_CONFIG.salaryMaxK, 15);
  assert.equal(DEFAULT_CONFIG.dryRun, true);
  assert.equal(DEFAULT_CONFIG.excludeHeadhunters, true);
  assert.equal(DEFAULT_CONFIG.greetingsList.length, 2);
  assert.equal(DEFAULT_CONFIG.pacing.delayMinMs, 11000);
  assert.equal(DEFAULT_CONFIG.pacing.delayMaxMs, 18000);
  assert.equal(DEFAULT_CONFIG.autoReplyResume.enabled, true);
  assert.equal(DEFAULT_CONFIG.autoReplyResume.mode, "attachment_first");

  // 异常配置纠正：薪资上下限倒挂、非法时间、空自我介绍、非法回复发简历模式
  const fixed = Rules.mergeConfig({
    salaryMinK: 20,
    salaryMaxK: 10,
    schedule: { morningTime: "99:99" },
    greetingsList: [{ id: "x", content: "   " }],
    autoReplyResume: { mode: "unknown_mode", periodicIntervalMin: 1, maxProcessPerScan: 99 }
  });
  assert.equal(fixed.salaryMinK, 10);
  assert.equal(fixed.salaryMaxK, 20);
  assert.equal(fixed.schedule.morningTime, "10:30");
  assert.equal(fixed.greetingsList.length, 2);
  assert.equal(fixed.autoReplyResume.mode, "attachment_first");
  assert.equal(fixed.autoReplyResume.periodicIntervalMin, 5);
  assert.equal(fixed.autoReplyResume.maxProcessPerScan, 20);
});

test("scanSensitiveContact: 准确拦截手机号/微信/QQ/邮箱/外链，不误杀正常技术文案", () => {
  assert.equal(
    Rules.scanSensitiveContact("您好，我有 Java (Spring Boot) 和 AI Agent 项目经验，欢迎进一步沟通！").blocked,
    false
  );
  assert.equal(Rules.scanSensitiveContact("方便加我微信聊聊吗").blocked, true);
  assert.equal(Rules.scanSensitiveContact("我的v信是abc123").blocked, true);
  assert.equal(Rules.scanSensitiveContact("电联 138-1234-5678").blocked, true);
  assert.equal(Rules.scanSensitiveContact("简历发我邮箱 dev@example.com").blocked, true);
  assert.equal(Rules.scanSensitiveContact("作品集看 https://example.com").blocked, true);
  assert.equal(Rules.scanSensitiveContact("有 VX 可以发一下吗").blocked, true);
  // 正常英文单词含 vx/wx 子串如 nginx / SpringMVC 不应误杀
  assert.equal(Rules.scanSensitiveContact("熟悉 SpringMVC、Nginx、MySQL、Redis 与 AI Agent 编排").blocked, false);
});

test("renderGreetingTemplate: 支持动态变量与随机变体替换，避免重复文案", () => {
  const tpl = "{您好|你好}{boss}，看到{company}在招{job}，{期待交流|盼复}！";
  const job = { bossName: "王女士", brandName: "星辰科技", jobName: "Java AI开发" };
  const r0 = Rules.renderGreetingTemplate(tpl, job, () => 0);
  const r1 = Rules.renderGreetingTemplate(tpl, job, () => 0.99);
  assert.equal(r0, "您好 王女士，看到星辰科技在招Java AI开发，期待交流！");
  assert.equal(r1, "你好 王女士，看到星辰科技在招Java AI开发，盼复！");

  // 缺 bossName 时自然省略不留多余空格
  const noBoss = Rules.renderGreetingTemplate(tpl, { brandName: "星辰科技", jobName: "后端" }, () => 0);
  assert.equal(noBoss, "您好，看到星辰科技在招后端，期待交流！");
});

test("每小时安全上限、活跃时段窗、定时抖动与拟人化延时校验", () => {
  const cfg = Rules.mergeConfig({});
  const now = new Date(2026, 11, 18, 10, 40, 0); // 2026-12-18 周五 10:40

  // 默认高效稳健档：过去 1 小时投递 60 条应触发小时上限拦截
  const recentLogs = Array.from({ length: 60 }, (_, i) => ({
    time: new Date(now.getTime() - i * 30 * 1000).toISOString()
  }));
  const oldLog = { time: new Date(now.getTime() - 90 * 60 * 1000).toISOString() };
  assert.equal(Rules.computeHourlyUsed([...recentLogs, oldLog], now), 60);

  const hourlyBlocked = Rules.computeQuotaStatus({ morning: 60, afternoon: 0, total: 60 }, cfg, "morning", 60);
  assert.equal(hourlyBlocked.allowed, false);
  assert.match(hourlyBlocked.reason, /1 小时|上午/);

  const hourlyOnlyBlocked = Rules.computeQuotaStatus({ morning: 20, afternoon: 0, total: 20 }, cfg, "morning", 60);
  assert.equal(hourlyOnlyBlocked.allowed, false);
  assert.match(hourlyOnlyBlocked.reason, /1 小时/);

  // 活跃时段校验：凌晨 02:00 拦住，白天 10:40 放行；开启周末静默后拦截周六
  assert.equal(Rules.isWithinActiveWindow(cfg, new Date(2026, 11, 18, 2, 0, 0)).allowed, false);
  assert.equal(Rules.isWithinActiveWindow(cfg, now).allowed, true);
  assert.equal(Rules.isWithinActiveWindow(cfg, new Date(2026, 11, 19, 10, 40, 0)).allowed, true);
  const weekendSkipCfg = Rules.mergeConfig({ safety: { skipWeekends: true } });
  assert.equal(Rules.isWithinActiveWindow(weekendSkipCfg, new Date(2026, 11, 19, 10, 40, 0)).allowed, false);

  // 定时抖动：10:30 叠加 0~15 分钟应在 [次日10:30, 次日10:45] 范围内
  const baseTs = new Date(2026, 11, 19, 10, 30, 0).getTime();
  const jitterTs = Rules.nextTriggerTimestamp("10:30", now, 15);
  assert.ok(jitterTs >= baseTs && jitterTs <= baseTs + 15 * 60 * 1000);

  // 拟人化延时与方案 B 紧凑打字延迟在合理区间内
  const d = Rules.humanRandomDelay(11000, 18000);
  assert.ok(d >= 11000 && d <= 18000);
  const t = Rules.estimateTypingDelayMs("您好，看到贵司在招 Java 与 AI Agent 开发岗位，方便进一步交流吗？");
  assert.ok(t >= 400 && t <= 1150);
});

test("computeRemainingCycleWait: 端到端节拍扣除耗时与保底尾间隔", () => {
  const start = 100000;
  // 目标 14s，聊天已耗时 5.5s -> 仅需补等 8.5s
  assert.equal(Rules.computeRemainingCycleWait(start, start + 5500, 14000, 1500), 8500);
  // 目标 12s，聊天耗时 13s -> 仍有 1.5s 保底间距防连发
  assert.equal(Rules.computeRemainingCycleWait(start, start + 13000, 12000, 1500), 1500);
  // 时钟回拨容错
  assert.equal(Rules.computeRemainingCycleWait(start, start - 100, 12000, 1500), 12000);
});

test("buildHrResumeKey 与 classifyHrReplyIntent: HR 去重键及回复意图识别", () => {
  assert.equal(
    Rules.buildHrResumeKey("王女士", "星辰科技"),
    "boss:resume_sent:王女士::星辰科技"
  );
  assert.equal(
    Rules.buildHrResumeKey("  ", "  "),
    ""
  );

  assert.equal(Rules.classifyHrReplyIntent("").intent, "empty");
  assert.equal(Rules.classifyHrReplyIntent("抱歉，这个岗位和您的背景不太合适").intent, "negative");
  assert.equal(Rules.classifyHrReplyIntent("不好意思，该岗位已招满暂停招聘了").intent, "negative");
  assert.equal(Rules.classifyHrReplyIntent("方便发一份简历看看吗？").intent, "request_resume");
  assert.equal(Rules.classifyHrReplyIntent("你好，看下你的项目经验，方便聊聊吗").intent, "positive");
});
