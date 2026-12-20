/**
 * 记忆卡 v2 纯逻辑单测：清晰度阶梯、准入与租约、可见性、脱敏、容量、迁移、注入布局。
 * 运行：node scripts/smoke-cards.mjs
 */

import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { loadConfig } from '../lib/config.js'
import { createFacts, migrateFactRow, autoExtract } from '../lib/facts.js'
import { CLARITY_ORDER, applyDailyDecay, decayDaysBetween, needsDailyDecay, runDecay, targetClarity, touchRecord, clarityHistogram } from '../lib/cards.js'
import { allowed, allowedForPrompt, makeFrom, makeRecord, makeTo, viewerOf } from '../lib/identity.js'
import { redactText } from '../lib/redact.js'
import { capacityLevel, planEviction, planPruneShards } from '../lib/capacity.js'
import { createAdmissionJournal, createWriterLease } from '../lib/admission.js'
import { buildBlock } from '../lib/inject.js'
import { createStore } from '../lib/store.js'
import { sidSafe } from '../lib/util.js'

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-memory-cards-'))
const T0 = new Date(2026, 1, 1, 10, 0, 0).getTime()
const DAY = 86400000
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

const decayCfg = { ...loadConfig({}).config.decay, dailyHour: 0 }

test('cards：单日最多退一档、同日幂等', () => {
  const rec = { id: 'f1', clarity: 'clear', importance: 40, createdAt: T0, lastSeenAt: T0, from: { at: T0 }, to: { owner: false } }
  const first = applyDailyDecay([rec], decayCfg, T0 + 20 * DAY)
  assert.equal(first.changed, true)
  assert.equal(first.rows[0].clarity, 'fuzzy')
  const second = applyDailyDecay(first.rows, decayCfg, T0 + 20 * DAY)
  assert.equal(second.changed, false)
  assert.equal(second.rows[0].clarity, 'fuzzy')
})

test('cards：复习升档、initial 与 owner 保底、忘记移出卡', () => {
  const seen = { id: 'f2', clarity: 'fuzzy', importance: 40, createdAt: T0, lastSeenAt: T0 + 20 * DAY, recallCount: 6, from: { at: T0 }, to: { owner: false } }
  assert.ok(CLARITY_ORDER.indexOf(targetClarity(seen, decayCfg, T0 + 20 * DAY)) < CLARITY_ORDER.indexOf('fuzzy'))
  const up = applyDailyDecay([{ ...seen }], decayCfg, T0 + 20 * DAY)
  assert.equal(up.rows[0].clarity, 'clear')

  const initial = { id: 'f3', clarity: 'trace', initial: true, importance: 5, createdAt: T0, lastSeenAt: T0, from: { at: T0 }, to: { owner: false } }
  const res = applyDailyDecay([initial], decayCfg, T0 + 400 * DAY)
  assert.notEqual(res.rows[0].clarity, 'forgotten')

  const owner = { id: 'f4', clarity: 'clear', importance: 90, createdAt: T0 - 400 * DAY, lastSeenAt: T0 - 400 * DAY, from: { at: T0 - 400 * DAY }, to: { owner: true } }
  assert.notEqual(targetClarity(owner, decayCfg, T0), 'forgotten')

  const old = { id: 'f5', clarity: 'trace', importance: 10, createdAt: T0 - 400 * DAY, lastSeenAt: T0 - 400 * DAY, from: { at: T0 - 400 * DAY }, to: { owner: false } }
  const gone = applyDailyDecay([old], decayCfg, T0)
  assert.equal(gone.forgotten.length, 1)
  assert.equal(gone.forgotten[0].clarity, 'forgotten')
})

test('cards：每日闸门、补跑上限、直方图', () => {
  assert.equal(needsDailyDecay(new Date(2026, 1, 1).getTime() === 0 ? null : '2026-01-31', { ...decayCfg, dailyHour: 4 }, new Date(2026, 1, 1, 2, 0, 0).getTime()), false)
  assert.equal(needsDailyDecay('2026-01-31', { ...decayCfg, dailyHour: 4 }, new Date(2026, 1, 1, 10, 0, 0).getTime()), true)
  assert.equal(needsDailyDecay('2026-02-01', { ...decayCfg, dailyHour: 4 }, new Date(2026, 1, 1, 10, 0, 0).getTime()), false)
  assert.equal(decayDaysBetween('2026-01-01', new Date(2026, 1, 1).getTime(), 30), 30)
  assert.equal(decayDaysBetween('2020-01-01', new Date(2026, 1, 1).getTime(), 30), 30)
  const rows = [{ clarity: 'vivid' }, { clarity: 'clear' }, { clarity: 'forgotten' }, {}]
  assert.deepEqual(clarityHistogram(rows), { vivid: 1, clear: 2, fuzzy: 0, trace: 0, forgotten: 1 })
  const touched = touchRecord({ recallCount: 1 }, T0)
  assert.equal(touched.recallCount, 2)
  assert.equal(runDecay([], null, decayCfg, T0).days, 1)
})

test('identity：同会话可见、跨会话需 all、敏感永不进提示词', () => {
  const record = makeRecord({ text: 'x', from: { sessionId: 'A' }, to: { owner: true } })
  assert.equal(allowed(record, viewerOf({ sessionId: 'A' })), true)
  assert.equal(allowed(record, viewerOf({ sessionId: 'B' })), false)
  assert.equal(allowed(record, viewerOf({ sessionId: 'B', scope: 'all' })), true)
  const secret = makeRecord({ text: 'y', from: { sessionId: 'A' }, to: { owner: true, sensitive: true } })
  assert.equal(allowedForPrompt(secret, viewerOf({ sessionId: 'A' })), false)
  assert.equal(allowedForPrompt(secret, viewerOf({ sessionId: 'A', isAdmin: true })), false)
  assert.equal(allowed(secret, { sessionId: 'A', isAdmin: true }), true)
})

test('redact：密钥、邮箱、手机号、身份证', () => {
  const r1 = redactText('key sk-abcdefghijklmnop1234567890 ok')
  assert.equal(r1.text.includes('sk-abcdefghijklmnop'), false)
  assert.ok(r1.redactions >= 1)
  const r2 = redactText('mail a.user@example.com phone 13812345678 id 110101199001011234')
  assert.equal(r2.text.includes('a.user@example.com'), false)
  assert.equal(r2.text.includes('13812345678'), false)
  assert.equal(r2.text.includes('110101199001011234'), false)
  assert.equal(redactText('普通文本，没有秘密').redactions, 0)
})

test('capacity：驱逐优先级、容量等级、分片保留期', () => {
  const rows = []
  for (let i = 0; i < 10; i += 1) rows.push({ id: `f${i}`, archived: false, clarity: 'clear', createdAt: i, weight: i })
  const victims = planEviction(rows, { maxActive: 6, maxTotal: 100 }, (row) => row.weight)
  assert.equal(victims.length, 4)
  assert.deepEqual(victims, ['f0', 'f1', 'f2', 'f3'])
  assert.equal(capacityLevel(9, 10, 0.8), 'warn')
  assert.equal(capacityLevel(10, 10, 0.8), 'full')
  assert.equal(capacityLevel(1, 10, 0.8), 'ok')
  const pruned = planPruneShards(['2024-01.jsonl', '2025-01.jsonl', '2026-11.jsonl', '2026-12.jsonl'], { keepMonths: 12, now: new Date(2026, 11, 15).getTime() })
  assert.ok(pruned.includes('2024-01.jsonl'))
  assert.equal(pruned.includes('2026-12.jsonl'), false)
})

test('admission：幂等收据、pending 恢复', () => {
  const dir = path.join(TMP, 'admission')
  const journal = createAdmissionJournal({ dir, now: () => T0 })
  assert.equal(journal.prepare('a:1', {}).already, false)
  journal.commit('a:1')
  assert.equal(journal.prepare('a:1', {}).already, true)
  assert.equal(journal.prepare('b:2', {}).already, false)
  const recovered = journal.prepare('c:3', {})
  assert.equal(recovered.recovered, 'b:2')
  journal.abort('c:3')
})

test('lease：第二个写入者 busy、过期后可抢占', () => {
  const dir = path.join(TMP, 'lease')
  let clock = T0
  const first = createWriterLease({ dir, pid: 1001, leaseMs: 1000, now: () => clock })
  const second = createWriterLease({ dir, pid: 1002, leaseMs: 1000, now: () => clock })
  assert.equal(first.acquire().ok, true)
  const busy = second.acquire()
  assert.equal(busy.ok, false)
  assert.equal(busy.reason, 'busy')
  clock += 2000
  assert.equal(second.acquire().ok, true)
  clock += 1
  assert.equal(first.heartbeat('stale'), false)
})

test('facts v2：v1 迁移补字段并留备份', () => {
  const dir = path.join(TMP, 'migrate')
  const factsDir = path.join(dir, 'facts')
  fs.mkdirSync(factsDir, { recursive: true })
  const sid = 's1'
  const file = path.join(factsDir, `${sidSafe(sid)}.jsonl`)
  fs.writeFileSync(file, JSON.stringify({ id: 'f_old', v: 1, sid, tag: 'misc', text: '旧格式事实', baseWeight: 1.3, hits: 0, lastHit: T0, createdAt: T0, archived: false }) + '\n', 'utf8')
  const cfg = loadConfig({ dataDir: dir, decay: { dailyHour: 0 } })
  const facts = createFacts({ dir, config: cfg.config, now: () => T0 })
  const rows = facts.list(sid)
  assert.equal(rows[0].v, 2)
  assert.equal(rows[0].clarity, 'clear')
  assert.equal(rows[0].importance, 26)
  assert.equal(rows[0].from.sessionId, sid)
  assert.equal(rows[0].to.owner, true)
  assert.ok(fs.existsSync(file + '.bak-v1'))
  const migrated = migrateFactRow({ id: 'x', v: 1, text: 't' })
  assert.equal(migrated.v, 2)
  assert.equal(migrateFactRow(migrated), migrated)
})

test('facts v2：衰减把遗忘写进 archived 且可回看', () => {
  const dir = path.join(TMP, 'decay')
  const cfg = loadConfig({ dataDir: dir, decay: { dailyHour: 0, forgetAfterDays: 30 } })
  const facts = createFacts({ dir, config: cfg.config, now: () => T0 })
  const created = facts.addFact('s1', { text: '很久以前的一件小事', tag: 'misc' })
  const rows = facts.list('s1').map((row) => row.id === created.fact.id
    ? { ...row, createdAt: T0 - 200 * DAY, from: { ...row.from, at: T0 - 200 * DAY }, importance: 5, clarity: 'trace' }
    : row)
  facts.replaceAll('s1', rows)
  const result = facts.decay('s1', { at: T0, force: true })
  assert.ok(result.forgotten.length >= 1)
  const after = facts.list('s1')
  assert.equal(after[0].archived, true)
  assert.equal(after[0].archivedReason, 'decay')
  assert.equal(facts.archived('s1').length, 1)
  assert.equal(facts.stats('s1').archived, 1)
})

test('store v2：窗口去重与分片清理', () => {
  const dir = path.join(TMP, 'store2')
  const store = createStore({ dir, dedupeWindowMs: 600000 })
  const first = store.append([{ sid: 's1', seq: 1, t: T0, role: 'user', kind: 'msg', text: '重复的一句话' }])
  assert.equal(first.added, 1)
  const dup = store.append([{ sid: 's1', seq: 2, t: T0 + 1000, role: 'user', kind: 'msg', text: '重复的一句话' }])
  assert.equal(dup.added, 0)
  assert.equal(dup.skipped, 1)
  const late = store.append([{ sid: 's1', seq: 3, t: T0 + 3600000, role: 'user', kind: 'msg', text: '重复的一句话' }])
  assert.equal(late.added, 1)
  fs.writeFileSync(path.join(dir, 'events', '2020-01.jsonl'), '{"id":"old:1","sid":"z","t":0,"text":"很久以前","v":2}\n', 'utf8')
  const pruned = store.prune({ keepMonths: 12, now: new Date(2026, 11, 15).getTime() })
  assert.deepEqual(pruned, ['2020-01.jsonl'])
  assert.equal(fs.existsSync(path.join(dir, 'events', '2020-01.jsonl')), false)
})

test('inject flat：事实 + 引用号，预算裁剪', () => {
  const cfg = loadConfig({ injection: { totalChars: 1800 } }).config.injection
  const facts = [
    { fact: { id: 'f_id', tag: 'identity', text: '用户叫小林', clarity: 'vivid', lastSeenAt: T0, createdAt: T0 - 86400000 }, weight: 3.2 },
    { fact: { id: 'f_ag', tag: 'agreement', text: '周五交报告', clarity: 'clear', createdAt: T0 }, weight: 2.8 },
    { fact: { id: 'f_pf', tag: 'preference', text: '喜欢黑色显卡', clarity: 'clear' }, weight: 2.6 }
  ]
  const recalls = [{ id: 's1:1', t: T0, role: 'user', text: '上次说的显卡' }]
  const block = buildBlock({ facts, recalls, config: cfg })
  assert.ok(block.text.length <= cfg.totalChars)
  assert.ok(block.factIds.includes('f_id'))
  assert.equal(block.factIds.length, 3)
  assert.deepEqual(block.docIds, ['s1:1'])
  assert.match(block.text, /w=/)
  // 仲裁句：原文 > 摘要/事实，前后说法不一就问用户（不按时间新旧取舍）
  assert.match(block.text, /同一件事前后说法不一/)
  assert.match(block.text, /其次以相关原文为准/)
  // 有时间的卡标 t=MM-DD（优先 lastSeenAt，其次 createdAt）；没时间的旧卡不标（不能回退成今天）
  assert.match(block.text, /f_id w=3\.20 t=02-01/)
  assert.match(block.text, /f_ag w=2\.80 t=02-01/)
  assert.doesNotMatch(block.text, /f_pf w=2\.60 t=/)
  // 摘要标题带时间（压缩检查点）；滚动 digest 的 ts 每轮 now()，不标时间
  const withSummary = buildBlock({ summary: { source: 'compaction', text: '## 摘要\n- 做事', ts: T0 }, facts, config: cfg })
  assert.match(withSummary.text, /会话摘要（压缩检查点 · 2026-02-01 10:00）/)
  const withDigest = buildBlock({ digest: { source: 'digest', text: '- 滚动', ts: T0 }, facts, config: cfg })
  assert.match(withDigest.text, /会话摘要（滚动 digest）/)
  assert.doesNotMatch(withDigest.text, /滚动 digest ·/)
  const tiny = buildBlock({ facts, config: { ...cfg, totalChars: 200 } })
  assert.ok(tiny.text.length <= 200)
})

console.log('\n' + '-'.repeat(60))
if (failures.length) {
  for (const failure of failures) console.error(`\n[FAIL] ${failure.name}\n${failure.error?.stack ?? failure.error}`)
  console.error(`\nSMOKE-CARDS FAIL ${passed} passed, ${failures.length} failed`)
  process.exit(1)
}
console.log(`SMOKE-CARDS PASS ${passed} tests`)

