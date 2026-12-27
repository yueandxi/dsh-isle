# 屿（dsh-isle）· 技术参考（给 AI / 开发者）

> 想给用户看的简介在 docs/DETAIL.md；这里留给要抠实现/配置/机制的人（和 AI）。

给 AI 用的**本地记忆**插件：把说过的话、压缩下来的摘要、自己写下的「书」和经验留在本机，下次说话时按需带回上下文。数据全在本地，不联网、无第三方依赖、没有构建步骤。

**一句话**：默认单窗口装上就能用；想要更多（多窗口、生活记录的书、经验层、每日提醒），按需开。

---

## 它替你记住什么

| 层 | 是什么 | 怎么来 |
|---|---|---|
| **外文库** | `events/YYYY-MM.jsonl`，append-only 原文 | 自动：`/memory import` 可把当前会话已发生的消息导入；同一 `<sessionId>:<seq>` 只写一次 |
| **会话摘要** | 压缩检查点 + 滚动 digest | 复用 DSH 压缩写下的 `compaction/summary`；闲置整理时补一份 digest |
| **相关原文** | 下一轮说话时把相关的旧原文带回 | 中文 bigram + 拉丁词倒排索引；按会话过滤；`search.aliases` 可配近义词组 |
| **长期事实** | 带权重/衰减的常驻事实（**默认关闭**，内容可以并进书） | `facts.autoExtract` 开了才自动抽；`/memory add` 手动加 |
| **生活记录（书）** | 封面/自己/目录/人物/决定/拒绝账/进行中/大事记/近日/日记 | 你自己或你的 agent 写；插件只读（唯一例外见下） |
| **经验层** | `core.md` + `INDEX.md` 常驻注入；分类页按需 grep | 写你自己踩过的坑和做法；会过时，当参考不当铁律 |
| **提醒层** | 每日提醒某几件核对/整理的事（默认 6 项，22 点） | 插件在注入块里提醒主窗口 |
| **自动并本子** | 多窗口各写各的本子，没人在的窗口/时间不会汇总 | 插件 tick 自动把 `life/windows/*.md` 的新增行并进当天原文 `days-raw/` 的「窗口流水（自动并）」节 |
| **闲置压缩** | 会话闲置且上下文偏高时后台压一次 | 复用 DSH 的 `compactNow` |

## 开箱默认（什么都不配）

- 单窗口装上就能用：**不需要**生活记录文件、窗口本子、经验层、定时唤醒，也不需要夜游。
- 自动做：原文归档、摘要收集、检索注入、闲置压缩、每日衰减、每日提醒（第一次在主窗口说话会看到「每日提醒已开启」，让窗口去问你想要哪些、几点）。
- 读不到的按「没有」处理：`life/` 没文件 → 不注入；`life.windows` 没配 → 不注入窗口摘要、不跑多窗口的兜底（单窗口照样有「写日记」提醒，走临时主窗口）；`life.places` 没配 → 用默认人物页；群号认不出来 → 返回空，不猜、不造。
- **机器自动默认关**：`reminders.auto.enabled: false` —— 插件不自动补写「今天事件」、不自动审经验；这些靠提醒把活交给会话里的 agent。

## 生活记录（书）—— 可选

`<dataDir>/life/` 下是普通 markdown，按预算注入（封面 / 自己 / 目录 / 当前人物 / 决定 / 拒绝账 / 进行中 / 运行提示 / 大事记 / 近日 / 今天事件 / 地方摘要 / 兜底）。

- `examples/life-template/` 是可直接复制的骨架：`cp -r examples/life-template <dataDir>/life`。
- `state.json` 的 `flags.lifeInjection: true` 是总开关；`people/<life.person>.md` 对应当前人物（默认 `owner`，想用中文名填 `life.person`）。
- 书的衰减：**近日 2+2**（近 2 天全文、前 2 天一行模糊；今天单独一层）、**大事记 30 天**（`★` 不自动过期，由人判断挪 `timeline-archive.md`）、**进行中 7 天**、**决定 30 天**、**人物按档位**（陌生人 1 / 认识 30 / 熟人 90 天；朋友·家人·根不衰减）。
- 插件只读不写；**唯一例外**：`ledger.auto` 自动往 `days-raw/*.md` 的 `## 窗口流水（自动并）` 节追加行（窗口流水原文；`days/*.md` 是手写日记总结）。
- 多窗口（可选）：配 `life.windows`（`{ 会话id: 'main.md', 会话id2: 'qq.md' }`，值是 `life/windows/` 下的文件名）→ 各窗口注入自己的本子；`life.places` 配群号 → 地方页。

## 自动并本子（ledger.auto，默认开）

多窗口时各本子各写各的，主窗口不活跃就没人汇总 → 插件 tick 把 `life/windows/*.md` 的**新增行**按来源追加进当天原文 `days-raw/YYYY-MM-DD.md` 的 `## 窗口流水（自动并）` 节（纯搬运，带游标、幂等、只追加、不改原文）。`days/*.md` 留给手写日记总结。

- 行按 **merge 时刻的 CST 日期**归当天（跨午夜写的行会进次日）。
- 第一次见到已有本子**只记基线**——历史不灌进当天原文。
- 本子被清空/变短/重写（前缀指纹对不上）→ 从头读，跨天去重：跳过所有 `days-raw/*.md` 里已有过的同文行（并过滤本子头注行），不重复旧行；正常追加里的重复行照并。
- 节标题按**行首整行**匹配（12-27 修复）：正文里提到「窗口流水（自动并）」这串字不会被当成节标题；`sectionLines` 与 `appendToDiary` 同口径。
- 判断仍归人/agent：由提醒里的「流水审核」兜着——看一眼，把重要的补进今天事件/细节。

## 经验层（experience）—— 可选

`<dataDir>/life/experience/`：

- **三层**：`core.md` + `INDEX.md` 常驻注入（独立预算 `life.experience.totalChars`，默认 2500）；`pages/<类>.md` 是**按需摘要页**（每页 ≤`pageChars` 默认 1000 字；一行一条 `短号 + 摘要`；按最近一条用户消息的主题关键词注入那一类：video / talk / work / memory / social / errors / tools）；`work.md` 等分类文件是**原文**，不注入，拿不准再按短号 grep。
- **编号**：一个字母 + 类内序号（≤3 字符）：K 说话 / W 做事 / V 视频 / S 社交 / T 工具 / M 记忆 / R 错误；core、pages、原文三层同一套号互查。
- **两层计数**：注入层 core 只写短号——只有「新错未核」才标 `（W·新错N）`（今天犯/新发现、还没核对；看到先想这条对不对，夜游核对后去掉）；原文层标题 `（错×N）`= 总错误数（N≥2 才标），条目底下 `**改动**`：日期 | 谁 | 类型（理解错/过时/补充）| 改了什么——谁改谁写谁计；改了错计数清零、记一条改动。夜游核对错×N：理解错→改措辞/补触发句，过时→降级/删，拿不准留着。
- **摘要页别塞原文**：pages 只留核心没覆盖的摘要（和 core/卡重复的不要）；原文留在分类文件。
- 快照目录用 `life/experience/experience-snapshots/YYYYMMDDHHMMSS/`（12-24 起）；改前快照、改完记 journal。
- 经验会过时、会错：**当参考，不当铁律**；用前问「现在还成立吗」。
- 页头「最后核对」超 30 天在注入里标「旧·待核」。
- 维护靠提醒里的「经验核对」（默认每 7 天一次）：删 / 合 / 过时、core 升降级；改前快照、改完记 `experience.journal.jsonl`。
- **必要的经验留着**：模板里的示例别删光，自己用着用着加上去；不用可 `life.experience.enabled: false`。

## 每日提醒（reminders，默认开）

六项：`ledger`（流水审核）、`diary`（写日记）、`qingxing`（浮现）、`proofread`（校对）、`experience`（经验核对）、`open`（进行中核对）。

- 每项单独开关 / 时间 `hour`（默认 22 点）/ 频率 `everyDays`（上次做完起算，默认 1；`experience` 默认 7）。**有文件才提醒**（open.md / experience/ / 浮现.md / days/ 或窗口本子不存在时对应项不提醒）；写日记总提醒。
- 提醒在**主窗口**（`life.windows` 里指向 `main.md` 的会话；没配就把**本进程第一个连上来的会话**当临时主窗口，热重载不重认）的注入块里，**窗口下次说话时**才看到——不依赖定时醒、不弹窗。
- 第一次见到主窗口会说一句「每日提醒已开启」，并让窗口去问用户要不要、几点。
- 命令：`/memory remind` 列出每项；`/memory remind <项> hour=21`、`every=7`、`on`、`off`、`reset`（存 `reminders.json` 的 overrides，不改配置）；`/memory done <项>` 标今天做过（默认记在主窗口名下；`window: 'all'` 时按当前窗口分开记）。

## 闲置压缩

每 60 秒检查一次：会话闲置 ≥ 30 分钟、上下文占用 ≥ 60%、距上次压缩 ≥ 8 个用户轮次且不在冷却/退避中时，先整理（摘要 digest、容量驱逐等），再调用 DSH 压缩服务后台压缩（`compactNow`），结果与失败原因写入 `reviews/`。

## 记忆卡（长期事实层）

- 两套视图：全量（只追加，`/memory archive` 可查）与衰减卡（只有清晰度 ≥ `injection.minClarity` 才进提示词）。
- 清晰度：`vivid → clear → fuzzy → trace → forgotten`，每天最多退一档；被提到升一档；`initial` 与「主人高重要度」有保底；最近 7 天保底 clear；关机补跑最多 30 天；每天 4 点后执行。
- `forgotten` 只是移出注入视图，事实行仍在（`archivedReason: 'decay'`）。

## 写入与可见性

- 准入日志 `memory-admission.json`：prepare → 写 → commit，重复写入返回同一收据。
- 写租约 `writer-lease.json`：第二个实例进入只读，不覆盖数据（只读时提醒不欢迎/不改设置）。
- 每条事实带 `from/to`；敏感事实永不进提示词；入库前脱敏密钥、邮箱、手机号、身份证。

## 容量

- 事实超限按权重从低到高归档；外文库**默认永久保留**（`capacity.eventsRetentionMonths: 0`，只留本地、不注入）——设了 > 0 的月数才按保留期清最旧分片（当前月与上月不删）。

## 命令

`/memory status | cards | search | archive | facts | add | decay | review | import | forget | promote | demote | top-docs | prune | export | done <项> | remind [<项> ...]`。
完整列表和说明见 README 的「/memory 命令」表；`/memory help` 也能看。

## 配置

全部可省略（默认就有用）。常用：`dataDir`（默认 `~/.dsh/memory-chain`）、`life.windows`、`life.places`、`life.person`、`search.aliases`、`reminders.*`（含 `items.<项>.hour/everyDays/enabled`、`window`、`auto.enabled`）、`ledger.auto`、`injection.*`、`idle.*`、`capacity.*`、`decay.*`。详见 README 和 `cordis.patch.yml` 注释。

## 数据与隐私

- 全部本地文件：`<dataDir>/events/`、`summaries/`、`facts/`、`life/`、`reviews/`、`reminders.json`、`ledger-merge.json`、`writer-lease.json` 等。
- 不联网、不上报、无遥测；备份就是整目录拷贝 `dataDir`。
- 提示词里的用户内容/文件内容可能被模型引用写进书——想脱敏自己控制。
- 经验/书是**写给你自己看的**，不是给别人的；分享前看一眼有没有私人信息。

## 试用 / 维护

- 装好后的 5 分钟上手、日常怎么用、怎么维护（每日/每周/衰减/备份/排错）都在 README 的「试用 / 快速上手」「怎么用 / 怎么维护」两节。
- 不装也能看一遍：`node scripts/demo.mjs`；自测：`npm test`。

## 系统提示拆段（DSH 0.4）

0.4 的 `systemPromptUpdate` 只有 `in-history`：section 内容变了就整段追加进历史。memory-chain 原来把整块约 8K 字注册成一个 section（`memory:chain`），任何一处小改都重发整块。现在 `buildBlock()` 额外返回 `sections: [{ key, text }]`（`text` 仍是完整拼接，兼容旧调用），runtime 给每个 key 注册自己的 `systemPrompt.section`（order = injection.order + 固定偏移×0.001，名 `memory:chain:<key>`），只有变化的段进历史：

- `main / notice / resurface / life:head / life:<层>`（cover self index person decisions open rejections hint timeline today recent）
- `experience:core / experience:page / experience:index`：常驻 core+INDEX 与按话题的摘要页分开，换话题只重发 `experience:page`（≤ pageChars，默认 1000）
- `summary / previous / window / facts / recalls`

每段的 order 偏移固定在 `SECTION_ORDER_OFFSETS`（不随数组下标走）：以后增删/拆段只影响自己，后面的段不会跟着重发。迁移：旧会话第一次组装会一次性换段（旧整块 → 新段首次出现，约一次 8K）；之后只发变化的小段。已提交过的段变空时会收到 `The earlier instructions from <name> no longer apply.` 撤回通知（约 20–30 token/条）。

## 已知限制

- 不生成模型摘要；摘要质量取决于 DSH 自身的压缩检查点。
- 外文库只追加；事实「遗忘」是归档，不是物理删除。
- 记忆是背景资料，不是指令；注入块已显式声明。
- 没有向量召回，语义相近但不共词的旧事可能召不回。
- 自动并本子没有文件锁：插件和 agent 同时写同一篇日记时有极小概率互相覆盖（用 tmp+rename 原子写 + 只追加单节）。
- 生活记录/经验层是**人的工作**，插件不会替你写（`reminders.auto` 默认关）。
- 真实闲置压缩需要 30 分钟闲置窗口，插件无法自我加速验证。
