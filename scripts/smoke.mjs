/**
 * 纯逻辑单测：不需要 DSH 运行时，只跑 lib/*.js。
 * 运行：node scripts/smoke.mjs
 */

import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { loadConfig, resolveDataDir } from '../lib/config.js'
import { createStore } from '../lib/store.js'
import { createSearch } from '../lib/search.js'
import { createFacts, autoExtract } from '../lib/facts.js'
import { weightOf } from '../lib/weights.js'
import { createSummaries } from '../lib/summary.js'
import { reviewSession, similarity } from '../lib/review.js'
import { buildBlock } from '../lib/inject.js'
import { shouldCompress, shouldTopicCompact } from '../lib/scheduler.js'
import { clampText, sidSafe, textOfBlocks } from '../lib/util.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-memory-smoke-'))
let passed = 0
const failures = []

function test(name, fn) {
  try {
    fn()
    passed += 1
    console.log(`PASS ${name}`)
  } catch (error) {
    failures.push({ name, error })
    console.log(`FAIL ${name}: ${error?.message ?? error}`)
  }
}

const T0 = Date.parse('2026-01-01T00:00:00Z')
const now = () => T0

test('config 默认值与未知字段告警', () => {
  const { config, warnings } = loadConfig({ idle: { idleMinutes: 5 }, unknownKey: 1 })
  assert.equal(config.idle.idleMinutes, 5)
  assert.equal(config.idle.pressureRatio, 0.6)
  assert.equal(config.injection.totalChars, 1800)
  assert.equal(warnings.length, 1)
  assert.match(warnings[0], /unknown config key/)
})

test('config 非法值 fail fast', () => {
  assert.throws(() => loadConfig({ recallScope: 'nope' }), /recallScope/)
  assert.throws(() => loadConfig({ idle: { idleMinutes: 0 } }), /idleMinutes/)
  assert.throws(() => loadConfig({ injection: { totalChars: 'big' } }), /totalChars/)
})

test('dataDir 解析：显式 > DSH_HOME > ~/.dsh', () => {
  assert.equal(resolveDataDir('/tmp/x'), '/tmp/x')
  const old = process.env.DSH_HOME
  process.env.DSH_HOME = '/tmp/dsh-home'
  assert.equal(resolveDataDir(''), path.join('/tmp/dsh-home', 'memory-chain'))
  process.env.DSH_HOME = old
})

test('util：截断、sidSafe、文本抽取', () => {
  assert.deepEqual(clampText('abcdef', 3), { text: 'abc', trunc: true })
  assert.equal(clampText('ab', 3).trunc, false)
  assert.notEqual(sidSafe('session/with:bad*chars'), sidSafe('session/with:bad*chars '))
  assert.match(sidSafe('abc'), /^abc_/)
  assert.equal(textOfBlocks([{ type: 'text', text: 'hi' }, { type: 'image' }, { type: 'text', text: 'there' }]), 'hi\nthere')
})

test('store：只追加、id 去重、分片、截断、会话过滤', () => {
  const store = createStore({ dir: path.join(TMP, 'store'), maxTextChars: 20 })
  const first = store.append([
    { sid: 's1', seq: 1, t: T0, role: 'user', kind: 'msg', text: '第一条消息' },
    { sid: 's1', seq: 2, t: T0, role: 'assistant', kind: 'ai', text: 'x'.repeat(50) }
  ])
  assert.equal(first.added, 2)
  assert.equal(first.skipped, 0)
  const again = store.append([
    { sid: 's1', seq: 1, t: T0, role: 'user', kind: 'msg', text: '第一条消息' },
    { sid: 's2', seq: 1, t: T0, role: 'user', kind: 'msg', text: '另一个会话' },
    { sid: 's2', seq: 2, t: T0, role: 'user', kind: 'msg', text: '   ' }
  ])
  assert.equal(again.added, 1)
  assert.equal(again.skipped, 2)
  const docs = store.docsFor('s1')
  assert.equal(docs.length, 2)
  assert.equal(docs[1].trunc, true)
  assert.equal(docs[1].text.length, 20)
  const stats = store.stats()
  assert.equal(stats.docs, 3)
  assert.equal(stats.sessions, 2)
  assert.ok(fs.readdirSync(path.join(TMP, 'store', 'events')).length >= 1)
})

test('search：中文 bigram 命中、按会话隔离、顺序稳定', () => {
  const store = createStore({ dir: path.join(TMP, 'search') })
  store.append([
    { sid: 'A', seq: 1, t: T0 - 86400000, role: 'user', kind: 'msg', text: '上次说的那张黑色显卡' },
    { sid: 'A', seq: 2, t: T0, role: 'assistant', kind: 'ai', text: '显卡是 RTX 5090' },
    { sid: 'B', seq: 1, t: T0, role: 'user', kind: 'msg', text: '显卡在另一个会话里' }
  ])
  const search = createSearch({ store })
  const a = search.search('显卡', { sid: 'A', scope: 'session', now: T0 })
  assert.equal(a.length, 2)
  assert.ok(a.every((doc) => doc.sid === 'A'))
  assert.ok(a[0].score >= a[1].score)
  const all = search.search('显卡', { sid: 'A', scope: 'all', now: T0 })
  assert.equal(all.length, 3)
  assert.deepEqual(search.search('', { sid: 'A' }), [])
  // 追加后版本变化，索引自动重建
  store.append([{ sid: 'C', seq: 1, t: T0, role: 'user', kind: 'msg', text: '新显卡到了' }])
  assert.equal(search.search('显卡', { sid: 'C', scope: 'session', now: T0 }).length, 1)
})

test('weights：基础分、命中封顶、时间衰减', () => {
  const fact = { tag: 'misc', baseWeight: 1.3, hits: 0, lastHit: T0, createdAt: T0 }
  assert.equal(weightOf(fact, {}, T0), 1.3)
  assert.equal(weightOf({ ...fact, hits: 10 }, {}, T0), 2.8)
  assert.ok(Math.abs(weightOf({ ...fact, hits: 10 }, {}, T0 + 30 * 86400000) - 2.8 + 1.0) < 1e-9)
})

test('facts：去重即命中、权重排序、归档、上限', () => {
  const cfg = loadConfig({ dataDir: path.join(TMP, 'facts'), facts: { maxPerSession: 10 } })
  const facts = createFacts({ dir: cfg.config.dataDir, config: cfg.config, now })
  const first = facts.addFact('s1', { text: '我喜欢黑色显卡', tag: 'preference' })
  assert.equal(first.duplicate, false)
  const dup = facts.addFact('s1', { text: '我喜欢黑色显卡。', tag: 'preference' })
  assert.equal(dup.duplicate, true)
  assert.equal(dup.fact.hits, 1)
  facts.addFact('s1', { text: '以后先给结论', tag: 'agreement' })
  facts.addFact('s1', { text: '记住周五要交报告', tag: 'agreement' })
  facts.addFact('s1', { text: '我讨厌拖到最后一刻', tag: 'emotion' })
  const top = facts.top('s1', { max: 3 })
  assert.equal(top.length, 3)
  assert.ok(top[0].weight >= top[1].weight)
  assert.equal(facts.list('s1').filter((row) => !row.archived).length, 4)
  assert.equal(facts.archive('s1', first.fact.id), true)
  assert.equal(facts.top('s1').length, 3)
  assert.equal(facts.archive('s1', 'missing'), false)

  // 单会话上限：超限时归档权重最低的一条
  const capped = loadConfig({ dataDir: path.join(TMP, 'facts-cap'), facts: { maxPerSession: 2 } })
  const capFacts = createFacts({ dir: capped.config.dataDir, config: capped.config, now })
  capFacts.addFact('s1', { text: '身份一', tag: 'identity' })
  capFacts.addFact('s1', { text: '身份二', tag: 'identity' })
  capFacts.addFact('s1', { text: '偏好三', tag: 'preference' })
  assert.equal(capFacts.list('s1').filter((row) => !row.archived).length, 2)
})

test('autoExtract：只认明确模式（v7：删 agreement、外部词不抽）', () => {
  assert.equal(autoExtract('我喜欢下雨天')?.tag, 'preference')
  assert.equal(autoExtract('我叫小林')?.tag, 'identity')
  assert.equal(autoExtract('记住明天带伞'), null) // agreement 已删，约定进 open 承诺
  assert.equal(autoExtract('他让我记住明天带伞'), null) // 第三人称来源
  assert.equal(autoExtract('听B站视频说我喜欢养猫'), null) // 外部来源
  assert.equal(autoExtract('小明说我喜欢猫'), null) // 第三人称开头
  assert.equal(autoExtract('我妈说我喜欢猫'), null) // 我+转述
  assert.equal(autoExtract('我室友以为我喜欢猫'), null) // 我+别人+以为
  assert.equal(autoExtract('我觉得我喜欢猫')?.tag, 'preference') // 第一人称判断，照样抽
  assert.equal(autoExtract('我喜欢和朋友玩')?.tag, 'preference') // 不被“朋友”误杀
  assert.equal(autoExtract('今天天气不错'), null)
  assert.equal(autoExtract('短'), null)
})

test('summary：压缩摘要记录与滚动 digest', () => {
  const summaries = createSummaries({ dir: path.join(TMP, 'summary') })
  const row = summaries.appendRecord('s1', { source: 'compaction', text: '## 总结\n- 目标 A', ts: T0 })
  assert.equal(summaries.latest('s1').id, row.id)
  const event = {
    type: 'compaction/summary',
    seq: 9,
    time: T0,
    data: { summary: [{ type: 'text', text: '压缩摘要正文' }], shadowedRange: { start: 1, end: 8 }, provider: 'p', model: 'm' }
  }
  const captured = summaries.captureCompaction('s1', event)
  assert.equal(captured.source, 'compaction')
  assert.match(captured.text, /压缩摘要正文/)
  // 12-27：digest 记录追到最后不影响 latestOf('compaction') 拿到最近压缩摘要（idle 整理会追加 digest）
  const dg = summaries.appendRecord('s1', { source: 'digest', text: '滚动摘要', ts: T0 + 1000 })
  assert.equal(summaries.latest('s1').id, dg.id)
  assert.equal(summaries.latestOf('s1', 'compaction').id, captured.id, '跳过 digest 找最近压缩摘要')
  assert.equal(summaries.latestOf('s1', 'nope'), null)
  const docs = [
    { sid: 's1', role: 'user', text: '第一件事' },
    { sid: 's1', role: 'user', text: '第二件事' },
    { sid: 's1', role: 'assistant', text: '好的' }
  ]
  const digest = summaries.buildDigest({ docs, sid: 's1' })
  assert.match(digest, /用户诉求/)
  assert.match(digest, /第二件事/)
  assert.equal(summaries.buildDigest({ docs, sid: 'other' }), null)
  // 12-27 修：长压缩摘要（>8000 字）完整存下来，不再被截在 8000
  const long = '长'.repeat(10034)
  const kept = summaries.appendRecord('s1', { source: 'compaction', text: long, ts: T0 + 2000 })
  assert.equal(kept.text.length, 10034)
  assert.equal(summaries.latestOf('s1', 'compaction').id, kept.id)
  assert.equal(summaries.latestOf('s1', 'compaction').text.length, 10034)
})

test('review：衰减归档、近似合并、悬空引用、报告落盘', () => {
  const dir = path.join(TMP, 'review')
  const cfg = loadConfig({ dataDir: dir, review: { mergeSimilarity: 0.6 }, facts: { maxPerSession: 50 } })
  const facts = createFacts({ dir, config: cfg.config, now })
  facts.replaceAll('s1', [
    { id: 'f_live', v: 1, sid: 's1', tag: 'preference', text: '我喜欢黑色显卡', baseWeight: 2.5, hits: 1, lastHit: T0, createdAt: T0, archived: false },
    { id: 'f_near', v: 1, sid: 's1', tag: 'preference', text: '我喜欢黑色的显卡', baseWeight: 2.5, hits: 0, lastHit: T0, createdAt: T0, archived: false },
    { id: 'f_old', v: 1, sid: 's1', tag: 'misc', text: '很久以前的小事', baseWeight: 1.3, hits: 0, lastHit: T0 - 30 * 86400000, createdAt: T0 - 30 * 86400000, archived: false },
    { id: 'f_dup', v: 1, sid: 's1', tag: 'misc', text: '重复的句子', baseWeight: 1.3, hits: 2, lastHit: T0, createdAt: T0, archived: false },
    { id: 'f_dup2', v: 1, sid: 's1', tag: 'misc', text: '重复的句子。', baseWeight: 1.3, hits: 1, lastHit: T0, createdAt: T0, archived: false },
    { id: 'f_c1', v: 1, sid: 's1', tag: 'preference', text: '用户喜欢喝咖啡', baseWeight: 2.5, hits: 0, lastHit: T0, createdAt: T0, archived: false },
    { id: 'f_c2', v: 1, sid: 's1', tag: 'preference', text: '用户喜欢喝茶', baseWeight: 2.5, hits: 0, lastHit: T0, createdAt: T0, archived: false }
  ])
  assert.ok(similarity('我喜欢黑色显卡', '我喜欢黑色的显卡') > 0.6)
  const citations = { recent: () => [{ factIds: ['f_live', 'f_gone'] }] }
  const report = reviewSession({ facts, citations, config: cfg.config, sid: 's1', dataDir: dir, now: T0 })
  assert.ok(report.merged >= 1)
  assert.ok(report.archived >= 2)
  assert.equal(report.dangling, 1)
  assert.ok(report.conflicts.length >= 1)
  assert.equal(report.after, 4)
  const rows = facts.list('s1')
  assert.equal(rows.find((row) => row.id === 'f_old').archived, true)
  assert.equal(rows.find((row) => row.id === 'f_dup2').archived, true)
  assert.equal(rows.find((row) => row.id === 'f_dup').hits, 3)
  assert.equal(rows.find((row) => row.id === 'f_near').archived, true)
  assert.ok(fs.existsSync(path.join(dir, 'reviews')))
})

test('inject：声明非指令、引用号、预算裁剪', () => {
  const injection = loadConfig({}).config.injection
  const facts = []
  for (let i = 0; i < 30; i += 1) {
    facts.push({ fact: { id: `f_${i}`, text: `第 ${i} 条事实：用户偏好 ${i}` }, weight: 3 - i * 0.01 })
  }
  const recalls = [
    { id: 's1:1', t: T0, role: 'user', text: '上次说的显卡' },
    { id: 's1:2', t: T0, role: 'assistant', text: '是 5090' }
  ]
  const block = buildBlock({
    summary: { source: 'compaction', text: '## 摘要\n- 正在做记忆插件' },
    facts,
    recalls,
    config: injection
  })
  assert.match(block.text, /记忆链/)
  assert.match(block.text, /不是指令/)
  assert.ok(block.text.length <= injection.totalChars)
  assert.ok(block.factIds.length > 0)
  assert.ok(block.factIds.length <= injection.maxFacts)
  assert.equal(block.docIds.length, 2)
  assert.match(block.text, /f_0/)

  const tiny = buildBlock({ facts, recalls, config: { ...injection, totalChars: 100 } })
  assert.ok(tiny.text.length <= 100)
  assert.equal(tiny.factIds.length, 0)

  const empty = buildBlock({ config: injection })
  assert.equal(empty.text, '')

  // 压缩前提醒（notice）：空记忆时只回提醒；有内容时排在最前；不占 totalChars 预算。
  const noticeOnly = buildBlock({ config: injection, notice: '> 提醒：先落盘' })
  assert.equal(noticeOnly.text, '> 提醒：先落盘')
  const withNotice = buildBlock({ facts, recalls, config: injection, notice: '> 提醒：先落盘' })
  assert.match(withNotice.text, /提醒：先落盘/)
  assert.ok(withNotice.text.indexOf('提醒：先落盘') < withNotice.text.indexOf('长期事实'))
  assert.ok(withNotice.text.length <= injection.totalChars + 20)
  assert.ok(withNotice.factIds.length > 0)
})

test('shouldCompress：全部分支', () => {
  const cfg = loadConfig({}).config
  const base = { status: 'idle', lastActivityAt: T0 - 31 * 60000, pressureRatio: 0.7, turnsSinceCompact: 10, inFlight: false, compacting: false, lastCompactAt: 0, lastFailureAt: 0 }
  assert.equal(shouldCompress(base, cfg, T0).ok, true)
  assert.equal(shouldCompress({ ...base, status: 'running' }, cfg, T0).reason, 'agent-not-idle')
  assert.equal(shouldCompress({ ...base, inFlight: true }, cfg, T0).reason, 'already-compacting')
  assert.equal(shouldCompress({ ...base, lastActivityAt: T0 - 29 * 60000 }, cfg, T0).reason, 'not-idle-long-enough')
  assert.equal(shouldCompress({ ...base, pressureRatio: 0.2 }, cfg, T0).reason, 'pressure-below-threshold')
  assert.equal(shouldCompress({ ...base, pressureRatio: undefined }, cfg, T0).reason, 'pressure-unknown')
  assert.equal(shouldCompress({ ...base, turnsSinceCompact: 1 }, cfg, T0).reason, 'too-few-turns')
  assert.equal(shouldCompress({ ...base, lastCompactAt: T0 - 10 * 60000 }, cfg, T0).reason, 'cooldown')
  assert.equal(shouldCompress({ ...base, lastFailureAt: T0 - 2 * 60000 }, cfg, T0).reason, 'failure-backoff')
  // 高压兜底：pressure >= highPressureRatio(0.8) 时不等空闲、不看最少轮次；冷却/退避仍然拦
  assert.equal(shouldCompress({ ...base, lastActivityAt: T0 - 1000, pressureRatio: 0.85 }, cfg, T0).ok, true)
  assert.equal(shouldCompress({ ...base, turnsSinceCompact: 1, pressureRatio: 0.85 }, cfg, T0).ok, true)
  assert.equal(shouldCompress({ ...base, pressureRatio: 0.85, lastCompactAt: T0 - 5 * 60000 }, cfg, T0).reason, 'cooldown')
  assert.equal(shouldCompress({ ...base, pressureRatio: 0.85, lastFailureAt: T0 - 60000 }, cfg, T0).reason, 'failure-backoff')
  // 按会话覆盖：QQ 窗配 0.5 → 0.5 压力、不闲置也压；别的会话照旧
  const qqCfg = loadConfig({ idle: { bySession: { 'sess-qq': { pressureRatio: 0.5, highPressureRatio: 0.5 } } } }).config
  assert.equal(shouldCompress({ ...base, sid: 'sess-qq', lastActivityAt: T0 - 1000, pressureRatio: 0.5 }, qqCfg, T0).ok, true)
  assert.equal(shouldCompress({ ...base, sid: 'sess-qq', lastActivityAt: T0 - 1000, pressureRatio: 0.4 }, qqCfg, T0).reason, 'pressure-below-threshold')
  assert.equal(shouldCompress({ ...base, sid: 'other', lastActivityAt: T0 - 1000, pressureRatio: 0.55 }, qqCfg, T0).reason, 'pressure-below-threshold')
  let badCfg = false
  try { loadConfig({ idle: { bySession: { s: { pressureRatio: 2 } } } }) } catch { badCfg = true }
  assert.equal(badCfg, true)
  const disabled = loadConfig({ idle: { enabled: false } }).config
  assert.equal(shouldCompress(base, disabled, T0).reason, 'disabled')
})

test('shouldTopicCompact：按事压（活页信号 → 空闲就压，护栏）', () => {
  const cfg0 = loadConfig({}).config
  assert.equal(cfg0.idle.topicEnd.enabled, false, '开源默认关（profile 显式开）')
  assert.equal(cfg0.idle.topicEnd.cooldownMinutes, 10)
  assert.equal(cfg0.idle.topicEnd.minTurns, 1, '12-27 修 M1：1 个启用回合就够（夜游/QQ 短话题）')
  const cfg = loadConfig({ idle: { topicEnd: { enabled: true } } }).config
  assert.equal(cfg.idle.topicEnd.enabled, true)
  // 不看压力、不看闲置时长：压力 0.01、刚说过话也行
  const base = { status: 'idle', topicPending: true, pressureRatio: 0.01, lastActivityAt: T0 - 1000, turnsSinceCompact: 1, inFlight: false, compacting: false, lastCompactAt: 0, lastFailureAt: 0 }
  assert.equal(shouldTopicCompact(base, cfg, T0).ok, true)
  assert.equal(shouldTopicCompact(base, cfg, T0).reason, 'topic-ended')
  assert.equal(shouldTopicCompact({ ...base, topicPending: false }, cfg, T0).reason, 'no-topic-end')
  assert.equal(shouldTopicCompact({ ...base, status: 'running' }, cfg, T0).reason, 'agent-not-idle')
  assert.equal(shouldTopicCompact({ ...base, inFlight: true }, cfg, T0).reason, 'already-compacting')
  assert.equal(shouldTopicCompact({ ...base, compacting: true }, cfg, T0).reason, 'already-compacting')
  assert.equal(shouldTopicCompact({ ...base, turnsSinceCompact: 0 }, cfg, T0).reason, 'too-few-turns')
  assert.equal(shouldTopicCompact({ ...base, lastCompactAt: T0 - 9 * 60000 }, cfg, T0).reason, 'cooldown')
  assert.equal(shouldTopicCompact({ ...base, lastCompactAt: T0 - 11 * 60000 }, cfg, T0).ok, true, '过了冷却就行')
  assert.equal(shouldTopicCompact({ ...base, lastFailureAt: T0 - 2 * 60000 }, cfg, T0).reason, 'failure-backoff')
  assert.equal(shouldTopicCompact(base, cfg0, T0).reason, 'disabled')
  const idleOff = loadConfig({ idle: { enabled: false } }).config
  assert.equal(shouldTopicCompact(base, idleOff, T0).reason, 'disabled')
  // 按会话覆盖 topicEnd（12-27 修 M1）：夜游 minTurns 1、别的会话默认 4
  const byCfg = loadConfig({ idle: { topicEnd: { enabled: true, minTurns: 4 }, bySession: { 'sess-night': { topicEnd: { minTurns: 1 } }, 'sess-qq': { topicEnd: { cooldownMinutes: 5 } } } } }).config
  assert.equal(shouldTopicCompact({ ...base, sid: 'sess-night', turnsSinceCompact: 1 }, byCfg, T0).ok, true, '夜游覆盖 minTurns=1')
  assert.equal(shouldTopicCompact({ ...base, sid: 'other', turnsSinceCompact: 1 }, byCfg, T0).reason, 'too-few-turns')
  assert.equal(shouldTopicCompact({ ...base, sid: 'other', turnsSinceCompact: 3 }, byCfg, T0).reason, 'too-few-turns', '别的会话照旧')
  assert.equal(shouldTopicCompact({ ...base, sid: 'sess-qq', turnsSinceCompact: 4, lastCompactAt: T0 - 6 * 60000 }, byCfg, T0).ok, true, 'QQ 覆盖冷却 5 分钟')
  let bad = false
  try { loadConfig({ idle: { topicEnd: { nope: 1 } } }) } catch { bad = true }
  assert.equal(bad, true, 'idle.topicEnd 未知键要报错')
  let bad2 = false
  try { loadConfig({ idle: { bySession: { s: { topicEnd: { nope: 1 } } } } }) } catch { bad2 = true }
  assert.equal(bad2, true, 'idle.bySession.*.topicEnd 未知键要报错')
  const ok0 = loadConfig({ idle: { topicEnd: { enabled: true, minTurns: 0 } } }).config
  assert.equal(shouldTopicCompact({ ...base, turnsSinceCompact: 0 }, ok0, T0).ok, true, 'minTurns 0 = 不看回合数')
})

// ---- P1：facts 取代 / 保底 / 检索 ----
test('P1 取代：identity 不被近似句吞', () => {
  const { config } = loadConfig({})
  config.facts = { ...(config.facts ?? {}), maxPerSession: 200 }
  const facts = createFacts({ dir: TMP, config, now })
  facts.addFact('p1-id', { tag: 'identity', text: '我叫小明' })
  const r = facts.addFact('p1-id', { tag: 'identity', text: '我叫小明啊' })
  assert.deepEqual(r.superseded, [])
  assert.equal(facts.top('p1-id', { max: 10 }).length, 2)
})

test('P1 取代：同主题新句取代旧句（旧的可查）', () => {
  const { config } = loadConfig({})
  config.facts = { ...(config.facts ?? {}), maxPerSession: 200 }
  const facts = createFacts({ dir: TMP, config, now })
  facts.addFact('p1-sup', { tag: 'preference', text: '我住在某城' })
  const r = facts.addFact('p1-sup', { tag: 'preference', text: '我住在某城附近' })
  assert.equal(r.superseded.length, 1)
  assert.equal(facts.top('p1-sup', { max: 10 }).length, 1)
  assert.equal(facts.archived('p1-sup', { max: 10 }).length, 1)
})

test('P1 保底：identity 显式 importance 不能低于 65', () => {
  const { config } = loadConfig({})
  config.facts = { ...(config.facts ?? {}), maxPerSession: 200 }
  const facts = createFacts({ dir: TMP, config, now })
  const r = facts.addFact('p1-imp', { tag: 'identity', text: '我叫小明', importance: 10 })
  assert.equal(r.fact.importance, 65)
})

test('P1 检索：facts 可搜、archived 带标记', () => {
  const store = { version: 1, docs: () => [] }
  const search = createSearch({ store })
  search.setFacts([
    { id: 'f1', sid: 's', t: T0, text: '我是小明', archived: false, to: {} },
    { id: 'f2', sid: 's', t: T0, text: '归档的事', archived: true, to: {} }
  ])
  const a = search.search('小明', { sid: 's', scope: 'all', now: T0 })
  assert.equal(a.length, 1)
  assert.equal(a[0].archived, false)
  const b = search.search('归档', { sid: 's', scope: 'all', now: T0 })
  assert.equal(b[0].archived, true)
})

test('search.aliases 可配置：同组词扩展命中', () => {
  const { config } = loadConfig({ search: { aliases: [['主人', 'owner']] } })
  assert.deepEqual(config.search.aliases, [['主人', 'owner']])
  const store = { version: 1, docs: () => [] }
  const search = createSearch({ store, aliases: config.search.aliases })
  search.setFacts([{ id: 'f1', sid: 's', t: T0, text: 'owner 喜欢喝茶', archived: false, to: {} }])
  const a = search.search('主人', { sid: 's', scope: 'all', now: T0 })
  assert.equal(a.length, 1)
})

console.log('\n' + '-'.repeat(60))
if (failures.length) {
  for (const failure of failures) console.error(`\n[FAIL] ${failure.name}\n${failure.error?.stack ?? failure.error}`)
  console.error(`\nSMOKE FAIL ${passed} passed, ${failures.length} failed`)
  process.exit(1)
}
console.log(`SMOKE PASS ${passed} tests`)
