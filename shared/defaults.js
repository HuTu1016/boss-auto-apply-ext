(function (global) {
  "use strict";

  const STORAGE_KEYS = {
    CONFIG: "auto_apply_config",
    IMAGE_RESUMES: "auto_apply_image_resumes",
    DAILY_STATS: "auto_apply_daily_stats",
    APPLIED_KEYS: "auto_apply_applied_keys",
    APPLY_LOGS: "auto_apply_logs",
    RUN_STATE: "auto_apply_run_state"
  };

  const LIMITS = {
    MAX_IMAGE_RESUMES: 5,
    MAX_IMAGE_SIZE_BYTES: 1024 * 1024,
    MAX_APPLIED_KEYS: 5000,
    MAX_APPLY_LOGS: 2000
  };

  const HR_ACTIVITY_OPTIONS = [
    "不限",
    "在线",
    "刚刚活跃",
    "今日活跃",
    "2日内活跃",
    "3日内活跃",
    "本周活跃",
    "本月活跃"
  ];

  const HR_BLOCKED_TAGS = [
    "半年前活跃",
    "本月未活跃",
    "近半年活跃",
    "3月前活跃",
    "1月前活跃",
    "半年内活跃",
    "已离线"
  ];

  // 内置动态占位符 {boss}/{company}/{job} 与同义变体 {A|B|C}，显著降低群发重复度
  const DEFAULT_GREETINGS = [
    {
      id: "g1",
      content:
        "{您好|你好}{boss}，看到{company}在招{job}，我有 Java (Spring Boot) 后端及 AI Agent 应用开发经验，和岗位需求比较契合。"
    },
    {
      id: "g2",
      content:
        "{方便的话|如果您有空}，我可以发一份简历给您进一步了解，{期待您的回复|盼复}！"
    }
  ];

  // 一键安全预设（默认采用超稳防封档；老号稳定运行几天后可自行升档至 100 或 150）
  const SAFETY_PRESETS = {
    ultrasafe: {
      label: "超稳防封档 (80/日 · 推荐)",
      allowDirectDetailApi: false,
      recruiterActivityStatus: ["在线"],
      schedule: { morningCap: 40, afternoonCap: 40, dailyCap: 80 },
      pacing: {
        delayMinMs: 18000,
        delayMaxMs: 38000,
        microPauseEveryMin: 4,
        microPauseEveryMax: 6,
        microPauseMinMs: 50000,
        microPauseMaxMs: 120000,
        detailDelayMinMs: 2500,
        detailDelayMaxMs: 4500
      },
      safety: {
        hourlyCap: 20,
        scheduleJitterMaxMin: 15,
        activeHoursStart: "09:00",
        activeHoursEnd: "20:30",
        skipWeekends: true,
        blockContactInText: true,
        preChatDelayMinMs: 2200,
        preChatDelayMaxMs: 4500,
        maxScrollRounds: 6
      }
    },
    balanced: {
      label: "稳健老号档 (100/日)",
      allowDirectDetailApi: false,
      recruiterActivityStatus: ["在线"],
      schedule: { morningCap: 50, afternoonCap: 50, dailyCap: 100 },
      pacing: {
        delayMinMs: 15000,
        delayMaxMs: 30000,
        microPauseEveryMin: 5,
        microPauseEveryMax: 7,
        microPauseMinMs: 45000,
        microPauseMaxMs: 100000,
        detailDelayMinMs: 2200,
        detailDelayMaxMs: 4000
      },
      safety: {
        hourlyCap: 28,
        scheduleJitterMaxMin: 12,
        activeHoursStart: "09:00",
        activeHoursEnd: "21:00",
        skipWeekends: false,
        blockContactInText: true,
        preChatDelayMinMs: 2000,
        preChatDelayMaxMs: 4200,
        maxScrollRounds: 8
      }
    },
    standard150: {
      label: "高配双批档 (150/日)",
      allowDirectDetailApi: false,
      recruiterActivityStatus: ["在线"],
      schedule: { morningCap: 75, afternoonCap: 75, dailyCap: 150 },
      pacing: {
        delayMinMs: 12000,
        delayMaxMs: 26000,
        microPauseEveryMin: 5,
        microPauseEveryMax: 8,
        microPauseMinMs: 40000,
        microPauseMaxMs: 95000,
        detailDelayMinMs: 2000,
        detailDelayMaxMs: 3800
      },
      safety: {
        hourlyCap: 35,
        scheduleJitterMaxMin: 10,
        activeHoursStart: "08:30",
        activeHoursEnd: "21:30",
        skipWeekends: false,
        blockContactInText: true,
        preChatDelayMinMs: 1800,
        preChatDelayMaxMs: 3800,
        maxScrollRounds: 10
      }
    }
  };

  // 默认采用超稳防封配置：零假点击、零卡片DOM篡改、零裸调 detail.json（仅用列表自带「在线」筛选）
  const DEFAULT_CONFIG = {
    // 是否允许主动调用 /wapi/zpgeek/job/detail.json（容易触发 code:37，默认强制关闭）
    allowDirectDetailApi: false,

    // 岗位与地点筛选（已收窄排除外包/不相关岗位，减少 HR 举报率）
    jobInclude: ["java", "ai", "agent", "大模型", "后端"],
    jobExclude: ["前端", "测试", "实习", "外包", "驻场", "销售", "运营", "运维", "兼职"],
    locInclude: [],
    locExclude: [],
    companyBlacklist: ["贝奥利智能科技有限公司"],

    // 薪资筛选（K/月）
    salaryMinK: 8,
    salaryMaxK: 15,
    salaryMonthsMin: 0,
    salaryMode: "overlap",
    skipNegotiable: true,

    // HR 活跃度默认仅勾选「在线」（列表自带 bossOnline，0 次调用高危 detail.json；也可改为「不限」）
    recruiterActivityStatus: ["在线"],
    hrStrictMode: true,
    requireCertBoss: false,
    excludeHeadhunters: true,
    dedupeByHr: true,

    // 投递后独立窗口自动沟通配置
    useAutoSendGreeting: true,
    useAutoSendResume: false,
    useAutoSendImageResume: false,
    greetingsList: DEFAULT_GREETINGS,

    // 定时分批与配额（默认超稳 40+40=80/日，老号稳住后可一键切 100/日 或 150/日）
    schedule: {
      enabled: true,
      morningTime: "10:30",
      morningCap: 40,
      afternoonTime: "14:30",
      afternoonCap: 40,
      dailyCap: 80
    },

    // 拟人化防风控随机节奏（三角分布随机）
    pacing: {
      delayMinMs: 18000,
      delayMaxMs: 38000,
      microPauseEveryMin: 4,
      microPauseEveryMax: 6,
      microPauseMinMs: 50000,
      microPauseMaxMs: 120000,
      detailDelayMinMs: 2500,
      detailDelayMaxMs: 4500
    },

    // 账号安全护栏
    safety: {
      hourlyCap: 20, // 近 1 小时上限 20，压低频控风险
      scheduleJitterMaxMin: 15, // 定时启动随机滞后 0~15 分钟，消除准点特征
      activeHoursStart: "09:00",
      activeHoursEnd: "20:30",
      skipWeekends: true, // 周末 HR 少，默认跳过定时投递
      blockContactInText: true, // 发送前硬拦截手机号/微信/QQ/邮箱/外链
      preChatDelayMinMs: 2200,
      preChatDelayMaxMs: 4500,
      maxScrollRounds: 6 // 单次启动缓滚最多 6 轮，杜绝开场狂拉列表
    },

    // 试运行模式（默认开启，0 接口调用、0 DOM 改动纯日志演练）
    dryRun: true
  };

  const ns = global.AutoApply || (global.AutoApply = {});
  ns.STORAGE_KEYS = STORAGE_KEYS;
  ns.LIMITS = LIMITS;
  ns.HR_ACTIVITY_OPTIONS = HR_ACTIVITY_OPTIONS;
  ns.HR_BLOCKED_TAGS = HR_BLOCKED_TAGS;
  ns.DEFAULT_GREETINGS = DEFAULT_GREETINGS;
  ns.SAFETY_PRESETS = SAFETY_PRESETS;
  ns.DEFAULT_CONFIG = DEFAULT_CONFIG;
})(typeof self !== "undefined" ? self : window);
