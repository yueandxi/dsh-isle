# 命令输出示意（脱敏）

> 下面是示例数据下的**示意输出**，格式与真实 `/memory` 命令一致（照 `lib/commands.js` 的格式化）。真实数字会是你自己的。
> 注：示例生成于停用长期事实层之前；作者的实例里 `facts` 相关输出（记忆卡/归档）现在是空的，插件代码仍保留这些命令。

## /memory status

```
记忆链状态（会话 session-demo）
数据目录：C:\Users\you\.dsh\memory-chain
外文库：128 条 / 2 个会话 / 1 个分片 / 46211 字节
事实：活跃 6 条，归档 1 条
清晰度：vivid 2 / clear 3 / fuzzy 1 / trace 0 / forgotten 0
容量：活跃 6/400（ok）
注入布局：flat
摘要：compaction @ 2026-01-04T10:00
上下文压力：18.0%
注入块：1423 字符
上次衰减：{"changed":true,"days":1,"forgotten":0}
闲置判定：暂不压缩：not-idle-long-enough
上次压缩：compacted:3
上次整理：无
活动时间：2026-01-04T10:00
前 5 条事实：
  [m:f_demo_2] w=3.10 我叫小鲸
  [m:f_demo_1] w=2.40 主人喜欢喝茶，尤其铁观音
```

## /memory cards

```
记忆卡（3 张）
[m:f_demo_2] c=vivid w=3.10 i=80 tag=identity ★initial 我叫小鲸
[m:f_demo_1] c=clear w=2.40 i=60 tag=preference 主人喜欢喝茶，尤其铁观音
[m:f_demo_3] c=fuzzy w=1.20 i=40 tag=event 周末早上别吵主人
```

## /memory search 茶

```
[m:s_demo:12] 2026-01-04T09:58 user score=0.82
  以后周末早上别吵我，我想睡懒觉；平时泡点茶就行。
[m:s_demo:7] 2026-01-03T21:10 assistant score=0.41
  好，我记下了：主人爱喝茶，尤其铁观音。
```

## /memory add 主人喜欢喝茶

```
已记下：[m:f_demo_1] 主人喜欢喝茶（tag=preference）
```
