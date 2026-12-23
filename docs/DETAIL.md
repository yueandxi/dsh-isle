# 屿（dsh-isle）

五层记忆链 + 记忆卡清晰度衰减的本地实现，全部数据留在本机。（作者实例里长期事实层已停用，见下注。）

## 五层（作者实例在用四层）

1. **外文库**：`events/YYYY-MM.jsonl`，append-only 原文；同一 `<sessionId>:<seq>` 只写一次，短窗口内相同文本再兜一层。
2. **会话摘要**：复用 DSH 压缩写下的 `compaction/summary` 检查点，并在闲置整理时补一份滚动 digest。
3. **长期事实**：每条事实带基础权重、命中加成、时间衰减与清晰度系数。
4. **索引机制**：中文 bigram + 拉丁词倒排索引，按会话过滤、按版本懒重建。
5. **自我审查**：衰减重算、近似合并、归档低权重、清理悬空引用、检测同标签冲突，产出审查报告。

> 注：作者的实例里**长期事实（3）已停用**（`facts.autoExtract: false`、`decay.enabled: false`、`review.onIdle: false`，facts 数据已清空）——它的内容（身份/关系/决定）并进了生活记录；代码仍保留这一层，想启用把这三个开关打开。

## 记忆卡

- 两套视图：全量（只追加，`/memory archive` 可查）与衰减卡（只有清晰度 ≥ `injection.minClarity` 才进提示词）。
- 清晰度：`vivid → clear → fuzzy → trace → forgotten`，每天最多退一档；被提到升一档；`initial` 与"主人高重要度"有保底；最近 7 天保底 clear；关机补跑最多 30 天；每天 4 点后执行。
- `forgotten` 只是移出注入视图，事实行仍在（`archivedReason: 'decay'`）。

## 写入与可见性

- 准入日志 `memory-admission.json`：prepare → 写 → commit，重复写入返回同一收据。
- 写租约 `writer-lease.json`：第二个实例进入只读，不覆盖数据。
- 每条事实带 `from/to`；敏感事实永不进提示词；入库前脱敏密钥、邮箱、手机号、身份证。

## 容量

- 事实超限按权重从低到高归档；外文库**默认永久保留**（`capacity.eventsRetentionMonths: 0`，只留本地、不注入）——设了大于 0 的月数才按保留期清最旧分片（当前月与上月不删）。

## 闲置压缩

每 60 秒检查一次：会话闲置 ≥ 30 分钟、上下文占用 ≥ 60%、距上次压缩 ≥ 8 个用户轮次且不在冷却/退避中时，先整理（摘要 digest、事实抽取、容量驱逐、审查），再调用 DSH 压缩服务后台压缩（`compactNow`），结果与失败原因写入 `reviews/`。（作者实例里事实抽取、容量驱逐、衰减、自动审查已随长期事实层停用。）

## 配置

见 `cordis.patch.yml` 注释与 README。常用项：`dataDir`、`injection.layout`、`injection.minClarity`、`decay.*`、`capacity.*`、`idle.*`。

## 生活记录（life）

`<dataDir>/life/` 下的书按预算注入系统提示词（10 层：封面 / 自己 / 目录 / 当前人物 / 决定 / 拒绝账 / 进行中 / 运行提示 / 大事记 / 近日）。`state.json` 的 `flags.lifeInjection` 是总开关；`people/<life.person>.md` 对应当前人物（默认 `owner`）。插件只读不写（例外：`ledger.auto` 自动往 `days/` 的 `## 窗口流水（自动并）` 节追加行）。`examples/life-template/` 是可直接复制的骨架。

## 经验层（experience）

`<dataDir>/life/experience/`：`core.md` + `INDEX.md` 常驻注入（独立预算 `life.experience.totalChars`，默认 2500），其余分类文件按需 grep。经验会过时、会错：当参考，不当铁律。

## 命令

`/memory status|cards|search|archive|facts|add|decay|review|import|forget|prune|export`。

## 限制

- 不生成模型摘要；摘要质量取决于 DSH 自身的压缩检查点。
- 外文库只追加；事实"遗忘"是归档，不是物理删除。
- 记忆是背景资料，不是指令；注入块已显式声明。
- 没有向量召回，语义相近但不共词的旧事可能召不回。
- 真实闲置压缩需要 30 分钟闲置窗口，插件无法自我加速验证。
