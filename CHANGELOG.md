# Changelog

## 1.1.3 — 2026-12-26（人物页分层）

- **人物页分层（写法约定，不改数据格式）**：一个人物拆两份——`people/<名>.md` 精简版（注入/速览，只留最常用的几行，留在 person 层预算内不截断）+ `people/<名>-detail.md` 详细版（不注入，原文/旧事/来由放这里，想看时自己看）。插件只读 `people/<person>.md` 与 `people/places/我.md`，`-detail.md` 不进上下文。
- 模板 `examples/life-template/people/` 补 `owner.md` + `owner-detail.md` 示例；`README.md`、`docs/DETAIL.md`、模板说明同步。
- `LAYER_BUDGET` 按实际用量微调（cover 300 / self 720 / index 500 / open 860 / timeline 420 / recent 960）——给 life 总预算留约 20% 余量。
- README 视频区只留 B 站频道 + 第二期视频链接。

## 1.1.2 — 2026-12-24（经验层按需摘要 / days-raw / ledger 修复）

- **经验层三层**：`core.md` + `INDEX.md` 常驻注入 → `pages/<类>.md` 按需摘要页（一行一条短号+摘要，按最近消息主题关键词注入该类）→ 分类文件原文（按短号 grep）；`experienceTopic` 从只认 video 扩到 7 类（video/talk/work/memory/social/errors/tools）。
- 模板 `examples/life-template/experience/` 补 `pages/work.md` 示例与三层说明；`docs/DETAIL.md`、`README.md` 同步。
- 编号约定：类字母+类内序号（K/W/V/S/T/M/R，≤3 字符）；`错×N`（≥2 才标）= 这条的总错误数（写在原文层；注入层 core 只写短号，改了清零并记「改动」）。
- 自动并本子改写到 `life/days-raw/YYYY-MM-DD.md`（原文按天）；`days/*.md` 留给手写总结（12-24）。
- 号约定细节：`core.md` 只写短号、不带计数；只有「新错未核」才临时标 `（W·新错N）`，核对后去掉。条目底下 `**改动**：日期 | 谁 | 类型（理解错/过时/补充）| 改了什么`；改了清零（去重标题里的 `（错×N）`）。
- **ledger（自动并本子）修复**：本子被重写/变短后从头读时，跨天去重（跳过所有 `days-raw/*.md` 里已有过的同文行，不再把整本历史灌进当天原文）；并过滤本子头注行（来源/规则/汇总/格式/写法…）。
- `smoke-ledger` 补：跨天重写真 reread 用例、头注过滤用例（11→12 tests）；`smoke-experience` 补 7 类 `experienceTopic` 断言。
- 模板 `examples/life-template/experience/` 补 `work.md` 与 `pages/work.md` 示例（pages 只放 core 没覆盖的摘要）。
- 文档：`docs/DETAIL.md` 重写成给用户看的人话版（插件设置页）；原技术细节挪 `docs/REFERENCE.md`（给 AI / 开发者）；`locale/*.json` 描述同步人话；`README.md` 同步「跨天去重/头注过滤」「pages 别和 core 重复」「错×N=总错误数」。

## 1.1.1 — 2026-12-23

- 提醒：`/memory done <项>` 按会话分开记（`window:'all'` 时互不影响）；临时主窗口改成进程级只认一次（热重载不重认）
- 提醒新增 `everyDays`（上次做完起算，经验核对默认 7 天）；`/memory remind [<项> hour=N|every=N|on|off|reset]` 查/改提醒设置（存 `reminders.json` 的 overrides）
- 测试：补 `search.aliases` 单测、提醒/并本子的 runtime 集成测试（mock-harness）、reminders 单测扩到 9 条

## 1.1.0 — 2026-12-23

通用版雏形（同步了作者实例 12-21 ~ 12-23 的改动，并去掉个人默认值）：

- **每日提醒层（reminders）**：6 项（流水审核 / 写日记 / 浮现 / 校对 / 经验核对 / 进行中核对），有文件才提醒，默认开、22 点、每项可单独关和改时间；在主窗口的注入块里提醒，第一次出现时说明可自选；`/memory done <项>` 记当天做过。主窗口 = `life.windows` 指向 `main.md` 的会话，没配就用第一个连上来的会话（临时主窗口）。机器自动默认关（`reminders.auto.enabled: false`）。
- **单窗口默认可用**：没配 `life.windows` / `places` / 生活记录 / 经验层时一切按「没有」处理，不报错、不猜；配了才多窗口、按地方分层。
- 同步：按地方分层（places）、近日 2+2 分档（近 2 天全文 + 前 2 天模糊 + 今天的 `today` 层）、衰减绑书（近日 / 大事记 30 天 + ★ / 进行中 7 天 / 决定 30 天 / 人物档位 / 经验页页头「最后核对」超 30 天标旧）、`fallback`（原主窗口连续 2 天没写才补 → 通用版默认关闭）、`idle.bySession`、`experience.pageChars 1000`、`search.aliases` 接上 `createSearch`。
- 去个人化：默认 `life.person: owner`；`lib/search.js` 默认别名组清空（走 `search.aliases` 配置）；`profile-patch` 认 `dsh-isle`（兼容 `dsh-memory-chain`）；注释里的作者名改写。
- 修：inject 里 facts 与相关原文分预算（facts 占 60%，给原文留位置）；近日分档实现（原先只有常量没实现）。
- **自动并本子（ledger.auto）**：多窗口本子的新增流水由插件 tick 按日期+来源追加进当天日记 `## 窗口流水（自动并）`（游标增量、幂等）；`ledger` 提醒改为「流水审核」——看一眼自动并进来的流水、把重要的补进今天事件，审核后 `/memory done ledger`。
- 测试：`smoke / smoke-cards / smoke-experience / smoke-life / smoke-reminders / smoke-ledger / mock-harness / mock-v2` 全绿。

## 1.0.0 — 2026-12-20

首个开源版本（屿 / dsh-isle）：

- 五层记忆链：原文库 `events/`、压缩摘要 `summaries/`、权重事实 `facts/`、bigram 索引、自审 `reviews/`
- 记忆卡：清晰度阶梯 vivid → clear → fuzzy → trace → forgotten；衰减、命中升档、保底（initial / 主人高重要度 / 最近 N 天）
- 写入准入 + 写租约（第二个实例自动只读保护）
- 可见性与脱敏：敏感卡不进提示词；入库前脱敏密钥、邮箱、手机号、身份证
- 生活记录（life）九层注入 + 经验层（experience）独立预算
- 闲置压缩：30 分钟空闲 + 上下文压力；触发后自审/整理 + `ctx.compaction.compactNow()`
- `/memory` 命令：status / cards / search / archive / facts / add / decay / review / import / forget / prune / export
- 配置：`search.aliases` 别名扩展、`life.person` 等
- `examples/life-template/` 生活记录模板
- 测试：`npm test`（7 个脚本，127 checks）
