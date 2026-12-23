/**
 * 提醒层单测：临时主窗口（进程级只认一次）、有文件才提醒、到点提醒、done（按会话）、
 * everyDays、/memory remind 改设置（overrides）、可关、只读。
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

test('config：reminders 默认全开、22 点、auto 关、经验每 7 天', () => {
  const c = loadConfig({}).config
  assert.equal(c.reminders.enabled, true)
  assert.equal(c.reminders.auto.enabled, false)
  for (const k of ITEM_KEYS) {
    assert.equal(c.reminders.items[k].enabled, true, k + ' 默认开')
    assert.equal(c.reminders.items[k].hour, 22, k + ' 默认 22 点')
    assert.equal(c.reminders.items[k].everyDays, k === 'experience' ? 7 : 1, k + ' everyDays')
  }
  assert.throws(() => loadConfig({ reminders: { items: { proofread: { hour: 25 } } } }), /hour/)
  assert.throws(() => loadConfig({ reminders: { items: { proofread: { everyDays: 0 } } } }), /everyDays/)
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

  const life = path.join(dir, 'life')
  fs.mkdirSync(path.join(life, 'days'), { recursive: true })
  fs.mkdirSync(path.join(life, 'windows'), { recursive: true })
  fs.mkdirSync(path.join(life, 'experience'), { recursive: true })
  fs.writeFileSync(path.join(life, 'experience', 'core.md'), '# core\n- 一条经验\n')
  fs.writeFileSync(path.join(life, 'open.md'), '# open\n')
  fs.writeFileSync(path.join(life, '浮现.md'), '2026-12-23 旧话\n')
  const n2 = createReminders({ dataDir: dir, config, now: NIGHT_2330 })
  const once = n2.notice('s1')
  assert.doesNotMatch(once, /每日提醒已开启/)
  assert.match(once, /- 校对：/)
  assert.match(once, /- 经验核对：/)
  assert.match(once, /- 进行中核对：/)
  assert.match(once, /- 浮现：/)
})

test('未到点不提醒；done 之后当天不再提；可关', () => {
  const dir = path.join(TMP, 'b')
  const { config } = loadConfig({ dataDir: dir })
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
  const off = loadConfig({ dataDir: dir, reminders: { items: { diary: { enabled: false } } } }).config
  const r2 = createReminders({ dataDir: dir, config: off, now: () => t })
  assert.doesNotMatch(r2.notice('s1'), /写日记/)
})

test('life.windows 配了 main.md 就用它当主窗口；没配则进程内第一个会话当临时主窗口（热重载不重认）', () => {
  const dir = path.join(TMP, 'c')
  const { config } = loadConfig({ life: { windows: { 's-main': 'main.md', 's-qq': 'qq.md' } } })
  const r = createReminders({ dataDir: dir, config, now: NIGHT_2330 })
  r.bindSession('s-first')
  assert.equal(r.mainSid(), 's-main')
  assert.equal(r.isMain('s-main'), true)
  assert.equal(r.isMain('s-first'), false)

  const d2 = path.join(TMP, 'c2')
  const { config: c2 } = loadConfig({ dataDir: d2 })
  const p1 = createReminders({ dataDir: d2, config: c2, now: NIGHT_2330 })
  p1.bindSession('s-old')
  assert.equal(p1.mainSid(), 's-old')
  // 同进程新实例（模拟热重载）：不重认，主窗口不变
  const p2 = createReminders({ dataDir: d2, config: c2, now: NIGHT_2330 })
  p2.bindSession('s-new')
  assert.equal(p2.mainSid(), 's-old')
  assert.equal(p2.isMain('s-old'), true)
  assert.equal(p2.isMain('s-new'), false)
})

test('window=all：每个窗口都提醒、done 按会话分开、欢迎语不说「这个窗口是主窗口」', () => {
  const dir = path.join(TMP, 'all')
  const { config } = loadConfig({ dataDir: dir, reminders: { window: 'all' } })
  const r = createReminders({ dataDir: dir, config, now: NIGHT_2330 })
  const w = r.notice('s2')
  assert.match(w, /每日提醒已开启/)
  assert.doesNotMatch(w, /这个窗口是主窗口/)
  assert.match(w, /每个窗口/)
  r.notice('s2')
  assert.equal(r.markDone('diary', 's2').ok, true)
  assert.doesNotMatch(r.notice('s2'), /- 写日记：/) // s2 自己的 done
  assert.match(r.notice('s3'), /- 写日记：/) // 别的窗口不受影响
})

test('everyDays：刚做完的几天内不提醒，过了再提醒', () => {
  const dir = path.join(TMP, 'every')
  const { config } = loadConfig({ dataDir: dir })
  const life = path.join(dir, 'life')
  fs.mkdirSync(path.join(life, 'experience'), { recursive: true })
  fs.writeFileSync(path.join(life, 'experience', 'core.md'), '# core\n')
  let t = Date.UTC(2026, 11, 23, 15, 30) // 12-23 23:30
  const r = createReminders({ dataDir: dir, config, now: () => t })
  r.bindSession('s1')
  r.notice('s1')
  assert.match(r.notice('s1'), /- 经验核对：/)
  r.markDone('experience', 's1')
  assert.doesNotMatch(r.notice('s1'), /- 经验核对：/)
  // 过 6 天（12-29）还不提醒
  t = Date.UTC(2026, 11, 29, 15, 30)
  assert.doesNotMatch(r.notice('s1'), /- 经验核对：/)
  // 过 7 天（12-30）提醒
  t = Date.UTC(2026, 11, 30, 15, 30)
  assert.match(r.notice('s1'), /- 经验核对：/)
})

test('/memory remind 改设置：overrides 生效（时间/开关/频率/恢复默认）', () => {
  const dir = path.join(TMP, 'cfg')
  const { config } = loadConfig({ dataDir: dir })
  const r = createReminders({ dataDir: dir, config, now: NIGHT_2330 })
  r.bindSession('s1')
  assert.ok(r.describe().some((l) => /diary（写日记）：开，22 点，每 1 天/.test(l)))
  assert.equal(r.setRemind('diary', { hour: 21 }).ok, true)
  assert.equal(r.setRemind('diary', { enabled: false }).ok, true)
  r.notice('s1') // 欢迎语
  assert.doesNotMatch(r.notice('s1'), /- 写日记：/) // 关了
  assert.equal(r.setRemind('diary', { enabled: true, hour: 23 }).ok, true)
  // 23:30 ≥ 23 点 → 应提醒
  assert.match(r.notice('s1'), /- 写日记：/)
  assert.equal(r.setRemind('diary', { hour: 24 }).ok, false)
  assert.equal(r.setRemind('diary', { everyDays: 0 }).ok, false)
  assert.equal(r.setRemind('diary', { reset: true }).ok, true)
  assert.equal(r.setRemind('nope', { hour: 1 }).ok, false)
})

test('默认 main 模式下：非主窗口 /memory done 也记在主窗口名下（主窗口不再提醒）', () => {
  const dir = path.join(TMP, 'maindone')
  const { config } = loadConfig({ dataDir: dir })
  const r = createReminders({ dataDir: dir, config, now: NIGHT_2330 })
  r.bindSession('s-main')
  r.notice('s-main')
  assert.match(r.notice('s-main'), /- 写日记：/)
  const m = r.markDone('diary', 's-other')
  assert.equal(m.ok, true)
  assert.doesNotMatch(r.notice('s-main'), /- 写日记：/)
})

test('canWrite=false（只读）时不写、不欢迎、不改', () => {
  const dir = path.join(TMP, 'ro')
  const { config } = loadConfig({ dataDir: dir })
  const r = createReminders({ dataDir: dir, config, now: NIGHT_2330, canWrite: () => false })
  r.bindSession('s1')
  assert.equal(r.notice('s1'), '')
  assert.equal(r.markDone('diary', 's1').ok, false)
  assert.equal(r.setRemind('diary', { hour: 21 }).ok, false)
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
