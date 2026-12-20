# Changelog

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
