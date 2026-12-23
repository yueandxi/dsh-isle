/**
 * 提醒层单测：主窗口（临时主窗口）、到点提醒、done 标记、可关。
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

test('第一个会话成临时主窗口；非主窗口不提醒', () => {
  const dir = path.join(TMP, 'a')
  const { config } = loadConfig({})
  const now = () => Date.UTC(2026, 11, 23, 15, 30) // CST 23:30
  const r = createReminders({ dataDir: dir, config, now })
  r.bindSession('s1')
  assert.equal(r.mainSid(), 's1')
  assert.equal(r.isMain('s1'), true)
  assert.equal(r.isMain('s2'), false)
  assert.equal(r.notice('s2'), '')
  assert.match(r.notice('s1'), /每日提醒已开启/) // 第一次：告诉用户可开关/改时间
  const later = r.notice('s1')
  assert.match(later, /校对/)
  assert.match(later, /流水审核/)
  assert.match(later, /先问用户/)
})

test('未到点不提醒；done 之后当天不再提；可关', () => {
  const dir = path.join(TMP, 'b')
  const { config } = loadConfig({})
  let t = Date.UTC(2026, 11, 23, 2, 0) // CST 10:00，没到 22 点
  const r = createReminders({ dataDir: dir, config, now: () => t })
  r.bindSession('s1')
  r.notice('s1') // 吃掉欢迎语
  assert.equal(r.notice('s1'), '')
  t = Date.UTC(2026, 11, 23, 15, 30)
  assert.match(r.notice('s1'), /校对/)
  const m = r.markDone('proofread', 's1')
  assert.equal(m.ok, true)
  const n = r.notice('s1')
  assert.doesNotMatch(n, /- 校对：/)
  // 关掉某一项
  const off = loadConfig({ reminders: { items: { open: { enabled: false } } } }).config
  const r2 = createReminders({ dataDir: dir, config: off, now: () => t })
  assert.doesNotMatch(r2.notice('s1'), /- 进行中核对：/)
})

test('life.windows 配了 main.md 就用它当主窗口', () => {
  const dir = path.join(TMP, 'c')
  const { config } = loadConfig({ life: { windows: { 's-main': 'windows/main.md', 's-qq': 'windows/qq.md' } } })
  const r = createReminders({ dataDir: dir, config, now: () => Date.UTC(2026, 11, 23, 15, 30) })
  r.bindSession('s-first')
  assert.equal(r.mainSid(), 's-main')
  assert.equal(r.isMain('s-main'), true)
  assert.equal(r.isMain('s-first'), false)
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
