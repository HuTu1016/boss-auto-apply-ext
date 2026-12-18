# TODO：智联招聘（zhaopin.com）后续接入规划

当前版本专注打磨 BOSS 直聘链路；架构已按平台无关的规则引擎与共享配额池设计，后续接入智联招聘时可按以下清单增量扩展：

## 1. 共享配额约束（与 BOSS 共用 150 上限）
- `background.js` 的 `dailyStats`（`morning: 75` / `afternoon: 75` / `total: 150`）已天然与平台解耦。
- 智联适配器投递前同样调用 `CHECK_QUOTA`，投递成功后调用 `RECORD_APPLY`（传入 `job.platform = "zhaopin"`），自动计入同一套 `75 / 75 / 150` 每日硬上限与 CSV/JSON 日志表。
- `Rules.buildJobKeys(job)` 已内置 `platform` 命名空间前缀（`zhaopin:job:...` / `zhaopin:ct:...`），不会与 BOSS 去重键冲突。

## 2. 后续需新增/改动的文件
1. **`manifest.json`**：
   - `host_permissions` 增加 `*://*.zhaopin.com/*`。
   - `content_scripts` 新增智联分组，按顺序加载 `shared/defaults.js`、`shared/rules.js`、`content/zhaopin-runner.js`。
2. **`content/zhaopin-runner.js`**：
   - 将 DOM 选择器集中在文件顶部 `SELECTORS` 映射对象，便于应对智联页面改版。
   - 复用 `window.AutoApply.Rules.matchStaticJob`、`matchHrActivity`、`randomInt`、`sleep`。
   - 检测到 `passport.zhaopin.com` 或滑块验证（`.nc-container` / `.baxia-dialog`）立即发送 `PAUSE_FOR_RISK`。
3. **`background.js`**：
   - 将 `findTargetBossTab` 扩展为按配置优先级查找已打开的 BOSS / 智联职位列表标签页。
4. **实机验证**：
   - 在已登录的智联搜索结果页开启 Dry-Run 模式，逐项核实岗位卡片、薪资文本、HR 活跃标签、投递按钮与翻页按钮选择器。
