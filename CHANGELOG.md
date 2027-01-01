# Changelog

## 1.2.0 — 2027-01-01（活页 Live：三窗共享的今天页 · 经验检索分层 · 日子原文）

**主更新：活页 Live（也叫「生活」）——三个窗口共写的一页「今天」。**

- `life/live.md` 三层：**今天的事**（事实，一句一条，插件注入）/ **想法**（当时怎么想、情绪、犹豫；猜/推断写明「猜：…」或「（未证实）」）/ **原文**（细节、原话、路径）。
- 注入：只把「今天的事」里最近 N 小时的行放进系统提示（默认 24 小时滚动；三窗同窗）；预算按窗口分别给（`life.live.byWindow.<窗口>.maxChars`，不配就走 `life.live.maxChars` 默认 800；单/多窗口都行，没有 live.md 就不注入）。
- `★` 是重要标记：优先注入、豁免 24 小时窗口、最多 8 条；不是完成度（没做完写 open.md）。写法 `- MM-DD HH:MM [主窗|QQ窗|夜游] ★ 正文`；单窗看的→目标窗看到就摘；多窗看的→看到的窗在那行补「已看：XX」，都看过由最后看的摘。
- 写入时机：做完了 / 有重要的话 / 主人说停；不绑压缩。防忘：某窗今天还没写过 → 注入的活页段头挂一行提醒，写一条就消失。
- 自动并底：`ledger` 把 live.md 新增行按来源并进并入当天 `days-raw/YYYY-MM-DD.md` 的 `## 活页（自动并）`（层标 `[live.md·今天的事/想法/原文]`）；改 ★ / 补已看 归一化去重，不重复并。
- 按事压（可选，默认关）：`idle.topicEnd = { enabled: false, cooldownMinutes: 10, minTurns: 1 }`——某窗新写一条活页就等它空闲自动压一次；可用 `idle.bySession[sid].topicEnd` 单独开。
- 约定：猜测留原文可查（活页想法 → days-raw 留底），但不升格进经验当事实。

**12-27 ~ 12-29 攒着的其它改动（原「未发布」段）**

- **注入脱敏兜底**：所有注入段（不止活页）进模型前过 `redactText`；补 B站 cookie / Google AIza / AWS AKIA / PEM 私钥规则。
- **写租约可重试接管**：抢不到租约不再永久只读，过期自动 `acquire`；失租的旧实例不写（events/facts/摘要/命令都判 `leaseLost`）；租约锁文件 + 回读校验；`leaseMs` 90s→180s。
- **摘要存盘上限 8000→32000 字**（注入层仍按预算裁）。
- **经验层收敛**：core 精简、pages 摘要页默认不注入（`pageChars` 默认 0，靠自觉 read）；注入去抖——滚动 digest / 本窗本子摘要 / 地方人物页不再每轮变、压力提示按 5% 台阶。
- 测试：`scripts/smoke-live.mjs` 新增（活页/拆段/ledger 等 17 条）；旧 `smoke-sections.mjs` 已并入 `smoke-live` 删除。

**01-01 新增**

- **`/memory search` 分三层**：先「经验·做法」→「经验·错误教训」→ 外文库原文；`lib/experience-search.js` 读 7 个分类原文按 `### ` 切块（不占 maxDocs；score 主序、同分按条目日期、再 order）；新增 `/memory exp <id>` 看经验全文；自动召回不动（默认不带经验）。
- **原文·日子**：`lib/life-search.js`——只在 `/memory search` 命令里直接扫 `days/` + `days-raw/`（最近 180 天）当第 4 组（每次 3 条），不进 search 索引、不改自动召回；时间只认行首（`MM-DD HH:MM` / `HH:MM（MM-DD）` / `HH:MM` / 无时间→文件日 12:00；`x` 当 0；跨年取离文件日最近的年份、未来钳 now）；`[live.md·想法]` 标「想法」、写明 `猜：`/`（未证实）` 才标「猜·未证实」；同日有精确时间的排在估计 12:00 前。
- **注入预算**：`life.totalChars` 默认 5900→7000；`LAYER_BUDGET.open` 860→2000；`lib/inject.js` 兜底改 `Number.isFinite ? : 7000`（不再把 0 当缺省）；11 层预算合计 6410 + 标题/空行 ~155 ≤ 7000。
- 测试：新增 `scripts/smoke-life-search.mjs`（11 条）；mock-harness 的命令测试补原文·日子组 / 想法·猜 标记；全套：smoke 19 · cards 12 · life 25 · reminders 10 · ledger 12 · experience 14 · live 17 · life-search 11 · mock 11 · mock-v2 5 全过。

**可选扩展（不在本插件内，各自单独文件）**

- **小脑**：属于**副脑**的一部分——本地小模型（Ollama qwen3:8b），做群消息第一道筛子 / 粗整理 / 写东西的第一读者。不是每个人都会装，这里只提几句 → [docs/optional/副脑-小脑.md](docs/optional/副脑-小脑.md)
- **切形态**：临时换到别的模型/形态出方案或陪聊；用得很少（主要是额度不够烧）→ [docs/optional/切形态.md](docs/optional/切形态.md)

## 1.1.4 — 2026-12-27（系统提示按层拆段 · 修 ledger 标题匹配）

- **修「上下文里系统提示越叠越多」（DSH 0.4）**：0.4 的 `systemPromptUpdate` 只有 `in-history`——按段名逐段比较，哪段变了就把**整段**追加进历史。原来 memory-chain 把整块约 8K 字（生活记录+经验+活页+本窗摘要+会话摘要……）注册成一个 section `memory:chain`，任何一处小改（今天事件、本窗本子改一行、经验摘要页换类）都要重发整块，历史里 system/message 越叠越长。现在拆成按层的小段，各自一个 `systemPrompt.section`（名 `memory:chain:<key>`，order = `injection.order` + 固定偏移×0.001）：
  - `main / notice / resurface / life:head / life:<层>`（cover self index person decisions open rejections hint timeline today recent）
  - `experience:core / experience:page / experience:index`
  - `summary / previous / window / facts / recalls`
- 只有变化的那个小段进历史（今天事件/本窗摘要/某层生活记录各自 ≤ 几百字）。
- **经验层再拆**：常驻 `core+INDEX` 与按话题的摘要页 `pages/<topic>.md` 分成 `experience:core` / `experience:page` / `experience:index` 三段——换话题只重发 `experience:page`（≤ pageChars，默认 1000），不重发 core+INDEX；没 topic 时 page 段撤回（一条 ~20–30 token 的通知）。
- **order 固定偏移表 `SECTION_ORDER_OFFSETS`**：每段 order 不随数组下标走——以后增删/拆段只影响自己，后面的段不会跟着重发（否则改一次顺序会把后面所有段全部重发一遍）。
- **兼容**：`buildBlock()` 返回值新增 `sections: [{ key, text }]`（`text` 仍是完整拼接，旧调用不用改）；`injection.order=0` 也会被正确当成 0（原来被 `|| 110` 吞掉）。
- **迁移**：旧会话（已提交过整块 `memory:chain`）升级后第一次组装会一次性换段（旧整块 → 新段首次出现，约一次 8K），只发生一次；之后只发变化的小段。新会话首轮所有非空段一次提交。已提交过的段变空时会收到 0.4 的 `The earlier instructions from <name> no longer apply.` 撤回通知。
- **修复 ledger 节标题匹配**：`ledger` 找 `## 窗口流水（自动并）` 原来用 `text.indexOf`，不要求行首——days-raw 正文里正常提到这串字会被误认成已有节，新行会插错位置/不新建节。现在 `sectionLines` / `appendToDiary` 都按「行首整行」正则匹配。新增回归测试。
- 测试：新增 `scripts/smoke-sections.mjs`（拆段清单/固定 order/经验三段拆/实体边界/buildBlock.sections/ledger 标题回归）；`npm test` 与 `test:smoke` 接入（7 个 smoke）。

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
