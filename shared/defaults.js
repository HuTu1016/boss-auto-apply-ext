(function (global) {
  "use strict";

  const STORAGE_KEYS = {
    CONFIG: "auto_apply_config",
    IMAGE_RESUMES: "auto_apply_image_resumes",
    DAILY_STATS: "auto_apply_daily_stats",
    APPLIED_KEYS: "auto_apply_applied_keys",
    APPLY_LOGS: "auto_apply_logs",
    RUN_STATE: "auto_apply_run_state",
    RESUME_SENT_KEYS: "auto_apply_resume_sent_keys",
    RESUME_REPLY_LOGS: "auto_apply_resume_reply_logs"
  };

  const LIMITS = {
    MAX_IMAGE_RESUMES: 5,
    MAX_IMAGE_SIZE_BYTES: 1024 * 1024,
    MAX_APPLIED_KEYS: 5000,
    MAX_APPLY_LOGS: 2000,
    MAX_RESUME_SENT_KEYS: 5000,
    MAX_RESUME_REPLY_LOGS: 500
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
        "{方便的话|如果您有空}，欢迎随时沟通，您回复后我第一时间把简历发您过目，{期待您的回复|盼复}！"
    }
  ];

  // 三档速度-安全预设（均基于单窗口保活复用 + 端到端节拍扣除算法）
  const SAFETY_PRESETS = {
    conservative: {
      label: "保守预热档 (80/日 · ~18个/10min)",
      allowDirectDetailApi: false,
      recruiterActivityStatus: ["在线"],
      schedule: { morningCap: 40, afternoonCap: 40, dailyCap: 80 },
      pacing: {
        delayMinMs: 22000,
        delayMaxMs: 36000,
        microPauseEveryMin: 6,
        microPauseEveryMax: 9,
        microPauseMinMs: 35000,
        microPauseMaxMs: 65000,
        detailDelayMinMs: 2500,
        detailDelayMaxMs: 4500
      },
      safety: {
        hourlyCap: 25,
        scheduleJitterMaxMin: 15,
        activeHoursStart: "09:00",
        activeHoursEnd: "20:30",
        skipWeekends: true,
        blockContactInText: true,
        preChatDelayMinMs: 900,
        preChatDelayMaxMs: 1600,
        maxScrollRounds: 4
      }
    },
    fastsafe: {
      label: "高效稳健档 (120/日 · ~36个/10min · 推荐)",
      allowDirectDetailApi: false,
      recruiterActivityStatus: ["在线"],
      schedule: { morningCap: 60, afternoonCap: 60, dailyCap: 120 },
      pacing: {
        delayMinMs: 11000,
        delayMaxMs: 18000,
        microPauseEveryMin: 10,
        microPauseEveryMax: 14,
        microPauseMinMs: 18000,
        microPauseMaxMs: 32000,
        detailDelayMinMs: 2000,
        detailDelayMaxMs: 3500
      },
      safety: {
        hourlyCap: 60,
        scheduleJitterMaxMin: 10,
        activeHoursStart: "08:30",
        activeHoursEnd: "21:30",
        skipWeekends: false,
        blockContactInText: true,
        preChatDelayMinMs: 600,
        preChatDelayMaxMs: 1100,
        maxScrollRounds: 4
      }
    },
    turbo150: {
      label: "极速老号档 (150/日 · ~55个/10min)",
      allowDirectDetailApi: false,
      recruiterActivityStatus: ["在线"],
      schedule: { morningCap: 75, afternoonCap: 75, dailyCap: 150 },
      pacing: {
        delayMinMs: 7000,
        delayMaxMs: 12000,
        microPauseEveryMin: 12,
        microPauseEveryMax: 16,
        microPauseMinMs: 15000,
        microPauseMaxMs: 25000,
        detailDelayMinMs: 1800,
        detailDelayMaxMs: 3200
      },
      safety: {
        hourlyCap: 80,
        scheduleJitterMaxMin: 8,
        activeHoursStart: "08:30",
        activeHoursEnd: "21:30",
        skipWeekends: false,
        blockContactInText: true,
        preChatDelayMinMs: 450,
        preChatDelayMaxMs: 850,
        maxScrollRounds: 5
      }
    }
  };

  // 默认采用方案 B「高效稳健档」：聊天窗批次保活复用 + 端到端节拍对齐（约 35~39 个/10分钟，提速 3.5 倍）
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

    // 首次投递后独立窗口自动沟通配置（开启 autoReplyResume 时，简历留到 HR 回复解锁后再精准发送）
    useAutoSendGreeting: true,
    useAutoSendResume: false,
    useAutoSendImageResume: false,
    greetingsList: DEFAULT_GREETINGS,

    // HR 有回复时自动发简历配置
    autoReplyResume: {
      enabled: true,
      // "attachment_first"(优先发平台附件简历，失败或不可用时尝试图片简历) | "attachment_only" | "image_only" | "both"
      mode: "attachment_first",
      autoAgreeRequestCard: true, // 自动点击 HR「求简历」卡片的「同意」按钮
      skipNegativeReply: true, // 自动过滤“不合适/已招满”等婉拒回复，绝不尬发简历
      piggybackEveryN: 3, // 海投进行中每投 N 个岗位顺路扫描一次未读回复（0 额外开窗开销）
      periodicScanEnabled: true, // 待机期间启用低频定时巡检未读回复
      periodicIntervalMin: 15, // 定时巡检基础间隔（分钟，后台自动叠加随机抖动）
      maxProcessPerScan: 5 // 单次巡检最多处理的未读回复会话数
    },

    // 定时分批与配额（默认 60+60=120/日，也可在面板一键切 150/日）
    schedule: {
      enabled: true,
      morningTime: "10:30",
      morningCap: 60,
      afternoonTime: "14:30",
      afternoonCap: 60,
      dailyCap: 120
    },

    // 端到端目标总周期（已包含聊天发送耗时，主循环自动扣除已耗时间）
    pacing: {
      delayMinMs: 11000,
      delayMaxMs: 18000,
      microPauseEveryMin: 10,
      microPauseEveryMax: 14,
      microPauseMinMs: 18000,
      microPauseMaxMs: 32000,
      detailDelayMinMs: 2000,
      detailDelayMaxMs: 3500
    },

    // 账号安全护栏
    safety: {
      hourlyCap: 60, // 近 1 小时上限 60，保证半天整批 60 个可 16~18 分钟一气呵成跑完
      scheduleJitterMaxMin: 10, // 定时启动随机滞后 0~10 分钟
      activeHoursStart: "08:30",
      activeHoursEnd: "21:30",
      skipWeekends: false,
      blockContactInText: true,
      preChatDelayMinMs: 600,
      preChatDelayMaxMs: 1100,
      maxScrollRounds: 4 // 配额感知短滚最多 4 轮，够候选数立即提前开投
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
