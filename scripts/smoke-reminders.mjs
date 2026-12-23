/**
 * 提醒层单测：临时主窗口（每进程重认）、有文件才提醒、到点提醒、done 标记、可关。
 * 运行：node scripts/smoke-reminders.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { loadConfig } from '../lib/config.js'
import { createReminders, ITEM_KEYS } from '../lib/reminders.js'

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-isle-remind-'))
let passed = 0
const failures = []
function test(name, fn) {
  try { fn(); passed += 1; console.log('PASS ' + name) } catch (e) { failures.push({ name, error: e }); console.log('FAIL ' + name + ': ' + (e?.message ?? e)) }
}

const NIGHT_2330 = () => Date.UTC(2026, 11, 23, 15, 30) // CST 23:30
const MORNING_0900 = () => Date.UTC(2026, 11, 23, 1, 0) // CST 09:00

test('config：reminders 默认全开、22 点、auto 关', () => {
  const c = loadConfig({}).config
  assert.equal(c.reminders.enabled, true)
  assert.equal(c.reminders.auto.enabled, false)
  for (const k of ['ledger', 'diary', 'qingxing', 'proofread', 'experience', 'open']) {
    assert.equal(c.reminders.items[k].enabled, true, k + ' 默认开')
    assert.equal(c.reminders.items[k].hour, 22, k + ' 默认 22 点')
  }
  assert.throws(() => loadConfig({ reminders: { items: { proofread: { hour: 25 } } } }), /hour/)
})

test('没生活记录文件时只提醒「写日记」；有文件才提醒对应项', () => {
  const dir = path.join(TMP, 'a')
  const { config } = loadConfig({ dataDir: dir })
  const r = createReminders({ dataDir: dir, config, now: NIGHT_2330 })
  r.bindSession('s1')
  assert.equal(r.mainSid(), 's1')
  assert.equal(r.notice('s2'), '')
  const welcome = r.notice('s1')
  assert.match(welcome, /每日提醒已开启/)
  assert.match(welcome, /写日记/)
  assert.doesNotMatch(welcome, /校对/)
  const later = r.notice('s1')
  assert.match(later, /- 写日记：/)
  assert.doesNotMatch(later, /- 校对：/)
  assert.doesNotMatch(later, /- 流水审核：/)
  assert.doesNotMatch(later, /- 经验核对：/)
  assert.doesNotMatch(later, /- 进行中核对：/)
  assert.doesNotMatch(later, /- 浮现：/)

  // 建好文件后对应项才出现
  const life = path.join(dir, 'life')
  fs.mkdirSync(path.join(life, 'days'), { recursive: true })
  fs.mkdirSync(path.join(life, 'windows'), { recursive: true })
  fs.mkdirSync(path.join(life, 'experience'), { recursive: true })
  fs.writeFileSync(path.join(life, 'experience', 'core.md'), '# core\n- 一条经验\n')
  fs.writeFileSync(path.join(life, 'open.md'), '# open\n')
  fs.writeFileSync(path.join(life, '浮现.md'), '2026-12-23 旧话\n')
  const n2 = createReminders({ dataDir: dir, config, now: NIGHT_2330 })
  const once = n2.notice('s1')
  assert.doesNotMatch(once, /每日提醒已开启/) // 欢迎语已经出过
  assert.match(once, /- 校对：/)
  assert.match(once, /- 经验核对：/)
  assert.match(once, /- 进行中核对：/)
  assert.match(once, /- 浮现：/)
})

test('未到点不提醒；done 之后当天不再提；可关', () => {
  const dir = path.join(TMP, 'b')
  const { config } = loadConfig({})
  let t = MORNING_0900()
  const r = createReminders({ dataDir: dir, config, now: () => t })
  r.bindSession('s1')
  r.notice('s1') // 吃掉欢迎语
  assert.equal(r.notice('s1'), '')
  t = NIGHT_2330()
  assert.match(r.notice('s1'), /写日记/)
  const m = r.markDone('diary', 's1')
  assert.equal(m.ok, true)
  assert.doesNotMatch(r.notice('s1'), /写日记/)
  // 关掉某一项
  const off = loadConfig({ reminders: { items: { diary: { enabled: false } } } }).config
  const r2 = createReminders({ dataDir: dir, config: off, now: () => t })
  assert.doesNotMatch(r2.notice('s1'), /写日记/)
})

test('life.windows 配了 main.md 就用它当主窗口；没配则新进程第一个会话当临时主窗口', () => {
  const dir = path.join(TMP, 'c')
  const { config } = loadConfig({ life: { windows: { 's-main': 'main.md', 's-qq': 'qq.md' } } })
  const r = createReminders({ dataDir: dir, config, now: NIGHT_2330 })
  r.bindSession('s-first')
  assert.equal(r.mainSid(), 's-main')
  assert.equal(r.isMain('s-main'), true)
  assert.equal(r.isMain('s-first'), false)
  // 没配 windows：新进程（新的 reminders 实例）会把第一个 attach 的会话认成临时主窗口
  const d2 = path.join(TMP, 'c2')
  const { config: c2 } = loadConfig({})
  const p1 = createReminders({ dataDir: d2, config: c2, now: NIGHT_2330 })
  p1.bindSession('s-old')
  assert.equal(p1.mainSid(), 's-old')
  const p2 = createReminders({ dataDir: d2, config: c2, now: NIGHT_2330 })
  p2.bindSession('s-new')
  assert.equal(p2.mainSid(), 's-new')
  assert.equal(p2.isMain('s-new'), true)
  assert.equal(p2.isMain('s-old'), false)
})

test('window=all：每个窗口都提醒，欢迎语不说「这个窗口是主窗口」', () => {
  const dir = path.join(TMP, 'all')
  const { config } = loadConfig({ reminders: { window: 'all' } })
  const r = createReminders({ dataDir: dir, config, now: NIGHT_2330 })
  r.bindSession('s1')
  const w = r.notice('s2')
  assert.match(w, /每日提醒已开启/)
  assert.doesNotMatch(w, /这个窗口是主窗口/)
  assert.match(w, /每个窗口/)
})

test('canWrite=false（只读）时不写、不欢迎', () => {
  const dir = path.join(TMP, 'ro')
  const { config } = loadConfig({})
  const r = createReminders({ dataDir: dir, config, now: NIGHT_2330, canWrite: () => false })
  r.bindSession('s1')
  assert.equal(r.notice('s1'), '')
  assert.equal(r.markDone('diary', 's1').ok, false)
})

test('ITEMS 六项', () => {
  assert.deepEqual([...ITEM_KEYS].sort(), ['diary', 'experience', 'ledger', 'open', 'proofread', 'qingxing'])
})

console.log('-'.repeat(60))
if (failures.length) {
  for (const f of failures) console.error('[FAIL] ' + f.name + '\n' + (f.error?.stack ?? f.error))
  process.exit(1)
}
console.log(`SMOKE-REMINDERS PASS ${passed} tests`)
