/**
 * 生活记录层（life.js）回归：CRLF 日记摘要、## 决定 节、open 预算。
 * 运行：node scripts/smoke-life.mjs
 */

import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { readLife, LAYER_BUDGET, placeOf } from '../lib/life.js'
import { parseMemoryChainConfig } from '../lib/profile-patch.js'
import { buildBlock, LIFE_HEADER } from '../lib/inject.js'

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-memory-life-'))
let passed = 0
const failures = []

async function test(name, fn) {
  try {
    await fn()
    passed += 1
    console.log(`PASS ${name}`)
  } catch (error) {
    failures.push({ name, error })
    console.log(`FAIL ${name}: ${error?.message ?? error}`)
  }
}

function makeLife(name) {
  const dir = path.join(TMP, name)
  fs.mkdirSync(path.join(dir, 'people'), { recursive: true })
  fs.mkdirSync(path.join(dir, 'days'), { recursive: true })
  fs.writeFileSync(path.join(dir, 'state.json'), JSON.stringify({ flags: { lifeInjection: true } }))
  return dir
}

await test('CRLF 的日记摘要也能读进 recent 层', async () => {
  const dir = makeLife('crlf-days')
  const today = new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10)
  fs.writeFileSync(
    path.join(dir, 'days', today + '.md'),
    '# 一天\r\n\r\n## 可注入摘要\r\n\r\n- 今天学到 CRLF 要换行归一\r\n'
  )
  const life = readLife({ dir, person: 'people' })
  const recent = life.layers.find((l) => l.key === 'recent')
  assert.ok(recent, 'recent 层应该在')
  assert.match(recent.body, /CRLF 要换行归一/)
  assert.doesNotMatch(recent.body, /见 days\//)
})

await test('## 决定 节：只留 状态=待办/待确认 的行，不带标题行', async () => {
  const dir = makeLife('decisions')
  fs.writeFileSync(
    path.join(dir, 'open.md'),
    ['# 进行中', '## 决定', '- 决定甲 状态=待办', '- 决定乙 状态=已完成', '- 决定丙 状态=待确认', '## 其他', '- 杂项'].join('\n') + '\n'
  )
  const life = readLife({ dir, person: 'people' })
  const dec = life.layers.find((l) => l.key === 'decisions')
  assert.ok(dec, 'decisions 层应该在')
  assert.match(dec.body, /决定甲/)
  assert.match(dec.body, /决定丙/)
  assert.doesNotMatch(dec.body, /决定乙/)
  assert.doesNotMatch(dec.body, /^## 决定/m)
  const open = life.layers.find((l) => l.key === 'open')
  assert.ok(open && /杂项/.test(open.body))
  assert.doesNotMatch(open.body, /决定甲/)
})

await test('layer 预算：open 1200，10 层合计不挤爆总闸 5900', async () => {
  assert.equal(LAYER_BUDGET.open, 1200)
  const sum = Object.values(LAYER_BUDGET).reduce((a, b) => a + b, 0)
  assert.ok(sum + 109 <= 5900, `层预算合计 ${sum} + 109 应 ≤ 5900`)
})

await test('大事记 timeline：读入、排在 hint 后 recent 前、超 400 截断', async () => {
  const dir = makeLife('timeline')
  fs.writeFileSync(path.join(dir, 'timeline.md'), '# 大事记\n\n- 12-09 拿到卡\n- 12-20 开源\n')
  fs.writeFileSync(path.join(dir, 'days', '2026-12-20.md'), '# 2026-12-20\n\n## 可注入摘要\n- 今天\n')
  const life = readLife({ dir, person: 'owner' })
  const keys = life.layers.map((l) => l.key)
  const ti = keys.indexOf('timeline')
  assert.ok(ti >= 0, '应该有 timeline 层')
  assert.ok(keys.indexOf('recent') > ti, 'timeline 应在 recent 前')
  if (keys.includes('hint')) assert.ok(keys.indexOf('hint') < ti, 'timeline 应在 hint 后')
  const layer = life.layers.find((l) => l.key === 'timeline')
  assert.match(layer.body, /12-09 拿到卡/)
  const big = Array.from({ length: 30 }, (_, i) => `- 第 ${i} 行 ` + '字'.repeat(20)).join('\n')
  fs.writeFileSync(path.join(dir, 'timeline.md'), '# 大事记\n\n' + big)
  const life2 = readLife({ dir, person: 'owner' })
  const t2 = life2.layers.find((l) => l.key === 'timeline')
  assert.equal(t2.truncated, true)
  assert.ok(t2.body.length <= 400)
})

await test('层截断落在整行边界，不切半句', async () => {
  const dir = makeLife('cutline')
  const lines = []
  for (let i = 0; i < 40; i += 1) lines.push(`- 第 ${i} 行：` + '内容'.repeat(20))
  fs.writeFileSync(path.join(dir, 'self.md'), lines.join('\n') + '\n')
  const life = readLife({ dir, person: 'people' })
  const self = life.layers.find((l) => l.key === 'self')
  assert.ok(self && self.truncated, 'self 层应该被截断')
  assert.ok(self.body.length <= LAYER_BUDGET.self)
  assert.ok(self.body.endsWith('\n…'), '截断应以整行 + 换行省略号结尾')
  assert.doesNotMatch(self.body, /内…$/, '不能把一行截成半句')
})

await test('profile-patch 解析：注释/引号/null/嵌套/多插件段', async () => {
  const text = [
    '# 文件头注释',
    '- id: other',
    '  config:',
    '    person: wrong',
    '- id: dsh-isle',
    "  name: 'dsh-isle'",
    '  config:',
    "    dataDir: 'D:\\dsh-home\\memory-chain' # 行内注释",
    '    recallScope: "all" # quote + comment',
    '    life:',
    '      totalChars: 5500',
    '      person: people',
    '      empty: null',
    '      flag: true',
    '    idle:',
    '      pressureRatio: 0.70',
    "      note: 'it''s fine'",
    '- id: next',
    '  config:',
    '    x: 1'
  ].join('\n')
  const cfg = parseMemoryChainConfig(text)
  assert.equal(cfg.dataDir, 'D:\\dsh-home\\memory-chain')
  assert.equal(cfg.recallScope, 'all')
  assert.equal(cfg.life.totalChars, 5500)
  assert.equal(cfg.life.person, 'people')
  assert.equal(cfg.life.empty, null)
  assert.equal(cfg.life.flag, true)
  assert.equal(cfg.idle.pressureRatio, 0.7)
  assert.equal(cfg.idle.note, "it's fine")
  assert.equal(parseMemoryChainConfig('- id: nope\n  config:\n    x: 1\n'), null)

  // 更多边界：列表、~ / false / 负数 / 内联 map / 引号内 # 与转义 / 撇号不算引号 / 同级空值→null
  const more = [
    '- id: dsh-isle # 带注释',
    '  config:',
    '    list:',
    '      - a',
    '    tilde: ~',
    '    no: false',
    '    neg: -3',
    "    flow: {x: 1, y: '#'}",
    '    quoted: "a\\"b" # c',
    "    hashInPlain: it's # x",
    '    sameLevelEmpty:',
    '    nextKey: 1'
  ].join('\n')
  const c2 = parseMemoryChainConfig(more)
  assert.deepEqual(c2.list, [])
  assert.equal(c2.tilde, null)
  assert.equal(c2.no, false)
  assert.equal(c2.neg, -3)
  assert.deepEqual(c2.flow, { x: 1, y: '#' })
  assert.equal(c2.quoted, 'a"b')
  assert.equal(c2.hashInPlain, "it's")
  assert.equal(c2.sameLevelEmpty, null)
  assert.equal(c2.nextKey, 1)
  // 内联 config: {…} 也能解析出一层
  assert.deepEqual(parseMemoryChainConfig('- id: dsh-isle\n  config: {life: {totalChars: 1}, recallScope: all}\n'), {
    life: { totalChars: 1 },
    recallScope: 'all'
  })
  // flow map 引号里的 # / 转义引号；列表块里的 mapping 不泄漏到上层
  const c3 = parseMemoryChainConfig([
    '- id: dsh-isle',
    '  config:',
    "    flow1: {x: 'a # b', y: 2}",
    '    flow2: {x: "a\\"b, c", y: 2}',
    '    list:',
    '      - name: leak',
    '    tail: ok'
  ].join('\n'))
  assert.deepEqual(c3.flow1, { x: 'a # b', y: 2 })
  assert.deepEqual(c3.flow2, { x: 'a"b, c', y: 2 })
  assert.deepEqual(c3.list, [])
  assert.equal(c3.name, undefined)
  assert.equal(c3.tail, 'ok')
})

await test('lifeBlock 标题计入总闸，不超 life.totalChars', async () => {
  assert.equal(LIFE_HEADER.length, 11)
  const life = {
    layers: [
      { key: 'a', title: '封面', body: 'x'.repeat(32) },
      { key: 'b', title: '封面', body: 'x'.repeat(32) }
    ],
    totalChars: 82
  }
  const b = buildBlock({ life, config: { totalChars: 0 } })
  const idx = b.text.indexOf(LIFE_HEADER)
  assert.ok(idx >= 0)
  const lifePart = b.text.slice(idx)
  assert.ok(lifePart.length <= 82, `life 部分 ${lifePart.length} > 82`)
  assert.equal(lifePart.split('\n').filter((l) => l.startsWith('#### ')).length, 1, '第二层放不下，应只留一层')
})

await test('placeOf：群号→地方页 和 b站触发词 都从配置来（默认空）', async () => {
  assert.equal(placeOf('【QQ 新消息】[群「x」 123] hi', {}), null)
  assert.equal(placeOf('[群「重开部」 956298039] 你好', { groups: { '956298039': 'qq-重开部' } }), 'qq-重开部')
  assert.equal(placeOf('[群「十咫群」 527124347] 在吗', { groups: { '527124347': 'qq-十咫群' } }), 'qq-十咫群')
  assert.equal(placeOf('bili-watch.cjs 跑一下', { biliTriggers: ['bili-watch.cjs'] }), 'b站评论区')
  assert.equal(placeOf('普通消息'), null)
})

console.log('\n' + '-'.repeat(60))
if (failures.length) {
  for (const failure of failures) console.error(`\n[FAIL] ${failure.name}\n${failure.error?.stack ?? failure.error}`)
  console.error(`\nSMOKE-LIFE FAIL ${passed} passed, ${failures.length} failed`)
  process.exit(1)
}
console.log(`SMOKE-LIFE PASS ${passed} tests`)
