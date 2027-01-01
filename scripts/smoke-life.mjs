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

await test('CRLF 的日记摘要也能读进 today 层', async () => {
  const dir = makeLife('crlf-days')
  const today = new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10)
  fs.writeFileSync(
    path.join(dir, 'days', today + '.md'),
    '# 一天\r\n\r\n## 可注入摘要\r\n\r\n- 今天学到 CRLF 要换行归一\r\n'
  )
  const life = readLife({ dir, person: 'people' })
  const todayL = life.layers.find((l) => l.key === 'today')
  assert.ok(todayL, 'today 层应该在')
  assert.match(todayL.body, /CRLF 要换行归一/)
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

await test('layer 预算：open 2000，11 层合计不挤爆总闸 7000', async () => {
  assert.equal(LAYER_BUDGET.open, 2000)
  const sum = Object.values(LAYER_BUDGET).reduce((a, b) => a + b, 0)
  assert.ok(sum + 155 <= 7000, `层预算合计 ${sum} + 155 应 ≤ 7000`)
})

await test('大事记 timeline：读入、排在 hint 后 recent 前、超 420 截断', async () => {
  const dir = makeLife('timeline')
  const md = (n) => new Date(Date.now() + 8 * 3600e3 - n * 86400000).toISOString().slice(5, 10)
  fs.writeFileSync(path.join(dir, 'timeline.md'), `# 大事记\n\n- ${md(0)} 拿到卡\n- ${md(1)} 开源\n`)
  const yday = new Date(Date.now() + 8 * 3600e3 - 86400000).toISOString().slice(0, 10)
  fs.writeFileSync(path.join(dir, 'days', yday + '.md'), `# ${yday}\n\n## 可注入摘要\n- 今天\n`)
  const life = readLife({ dir, person: 'owner' })
  const keys = life.layers.map((l) => l.key)
  const ti = keys.indexOf('timeline')
  assert.ok(ti >= 0, '应该有 timeline 层')
  assert.ok(keys.indexOf('recent') > ti, 'timeline 应在 recent 前')
  if (keys.includes('hint')) assert.ok(keys.indexOf('hint') < ti, 'timeline 应在 hint 后')
  const layer = life.layers.find((l) => l.key === 'timeline')
  assert.match(layer.body, /拿到卡/)
  const big = Array.from({ length: 30 }, (_, i) => `- 第 ${i} 行 ` + '字'.repeat(20)).join('\n')
  fs.writeFileSync(path.join(dir, 'timeline.md'), '# 大事记\n\n' + big)
  const life2 = readLife({ dir, person: 'owner' })
  const t2 = life2.layers.find((l) => l.key === 'timeline')
  assert.equal(t2.truncated, true)
  assert.ok(t2.body.length <= 420)
})

await test('近日分档：近 2 天全量、前 2 天模糊、再往前不注入', async () => {
  const dir = makeLife('recent-tier')
  const DAY = 86400000
  const nowCST = Date.now() + 8 * 3600e3
  const d = (n) => new Date(nowCST - n * DAY).toISOString().slice(0, 10)
  for (const n of [0, 1, 2, 3, 4, 5]) {
    fs.writeFileSync(
      path.join(dir, 'days', d(n) + '.md'),
      `# ${d(n)}\n\n## 可注入摘要\n\n- 第${n}天要说的话，说得特别长特别长特别长特别长特别长\n`
    )
  }
  const life = readLife({ dir, person: 'people' })
  const todayL = life.layers.find((l) => l.key === 'today')
  assert.ok(todayL)
  assert.match(todayL.body, /第0天要说的话/)
  const recent = life.layers.find((l) => l.key === 'recent')
  assert.ok(recent)
  assert.match(recent.body, /第1天要说的话/)
  assert.match(recent.body, /第2天要说的话/)
  assert.match(recent.body, /第3天[^\n]*（模糊）/)
  assert.match(recent.body, /第4天[^\n]*（模糊）/)
  assert.doesNotMatch(recent.body, /第5天/)
})

await test('大事记衰减：普通条目超 30 天不注入，★ 的特殊事件永久', async () => {
  const dir = makeLife('timeline-decay')
  const DAY = 86400000
  const nowCST = Date.now() + 8 * 3600e3
  const md = (n) => new Date(nowCST - n * DAY).toISOString().slice(5, 10)
  fs.writeFileSync(
    path.join(dir, 'timeline.md'),
    ['# 大事记', '', `- ${md(0)} 今天的事`, `- ${md(40)} 很久以前的普通事`, `- ★ ${md(40)} 很久以前的重要事`].join('\n') + '\n'
  )
  const life = readLife({ dir, person: 'people' })
  const ti = life.layers.find((l) => l.key === 'timeline')
  assert.ok(ti)
  assert.match(ti.body, /今天的事/)
  assert.doesNotMatch(ti.body, /很久以前的普通事/)
  assert.match(ti.body, /很久以前的重要事/)
})

await test('进行中 7 天 / 决定 30 天：过期不注入，没日期的留着', async () => {
  const dir = makeLife('open-aged')
  const iso = (n) => new Date(Date.now() + 8 * 3600e3 - n * 86400000).toISOString().slice(0, 10)
  fs.writeFileSync(path.join(dir, 'open.md'), [
    '# 进行中', '## 决定',
    `- 决定新的 状态=待办（${iso(10)}）`,
    `- 决定旧的 状态=待办（${iso(31)}）`,
    '## 进行中',
    `- 新活（${iso(3)}）`,
    `- 老活（${iso(8)}）`,
    `- 没日期的老活`,
  ].join('\n') + '\n')
  const life = readLife({ dir, person: 'people' })
  const dec = life.layers.find((l) => l.key === 'decisions')
  const open = life.layers.find((l) => l.key === 'open')
  assert.match(dec.body, /决定新的/)
  assert.doesNotMatch(dec.body, /决定旧的/)
  assert.match(open.body, /新活/)
  assert.doesNotMatch(open.body, /老活（/)
  assert.match(open.body, /没日期的老活/)
})

await test('拒绝账：只注入标了 special 的', async () => {
  const dir = makeLife('reject-special')
  fs.writeFileSync(path.join(dir, 'rejections.jsonl'), [
    JSON.stringify({ time: '2026-12-09', object: '特别的一条', reason: '因为', importance: '重要', special: true }),
    JSON.stringify({ time: '2026-12-10', object: '普通的一条', reason: '因为', importance: '重要' }),
  ].join('\n') + '\n')
  const life = readLife({ dir, person: 'people' })
  const rej = life.layers.find((l) => l.key === 'rejections')
  assert.ok(rej)
  assert.match(rej.body, /特别的一条/)
  assert.doesNotMatch(rej.body, /普通的一条/)
})

await test('人物按档位衰减：陌生人 1 天、认识 30 天、熟人 90 天，朋友/根不衰', async () => {
  const dir = makeLife('people-age')
  const md = (n) => new Date(Date.now() + 8 * 3600e3 - n * 86400000).toISOString().slice(5, 10)
  fs.writeFileSync(path.join(dir, 'people', 'people.md'), [
    '# 某群',
    `- 陌生甲 · 陌生人 · 最近 ${md(2)}`,
    `- 认识乙 · 认识 · 最近 ${md(31)}`,
    `- 熟人丙 · 熟人 · 最近 ${md(91)}`,
    `- 熟人丁 · 熟人 · 最近 ${md(10)}`,
    `- 朋友戊 · 朋友 · 最近 ${md(400)}`,
    `- 主人（owner）· 根 · 最近 ${md(400)}`,
    `- 没写日期的 · 认识`,
  ].join('\n') + '\n')
  const life = readLife({ dir, person: 'people' })
  const p = life.layers.find((l) => l.key === 'person')
  assert.doesNotMatch(p.body, /陌生甲/)
  assert.doesNotMatch(p.body, /认识乙/)
  assert.doesNotMatch(p.body, /熟人丙/)
  assert.match(p.body, /熟人丁/)
  assert.match(p.body, /朋友戊/)
  assert.match(p.body, /主人|owner/)
  assert.match(p.body, /没写日期的/)
})

await test('行尾日期才算条目日期：行文里的旧日期不误删（回归）', async () => {
  const dir = makeLife('tail-date')
  const iso = (n) => new Date(Date.now() + 8 * 3600e3 - n * 86400000).toISOString().slice(0, 10)
  fs.writeFileSync(path.join(dir, 'open.md'), [
    '# 进行中',
    '## 进行中',
    `- 今天建的事，提到 ${iso(30)} 的旧事（${iso(0)}）`,
    `- 备份快照 E:\\01-备份\\起点-${iso(30)}。（${iso(0)}）`,
    `- 没标记行尾日期但文中有 ${iso(30)} 的事`,
  ].join('\n') + '\n')
  const life = readLife({ dir, person: 'people' })
  const open = life.layers.find((l) => l.key === 'open')
  assert.match(open.body, /今天建的事/)
  assert.match(open.body, /备份快照/)
  assert.match(open.body, /没标记行尾日期/)
})

await test('open 只对进行中节做 7 天；指路不过滤；空了不注入光标题', async () => {
  const dir = makeLife('open-sections')
  const iso = (n) => new Date(Date.now() + 8 * 3600e3 - n * 86400000).toISOString().slice(0, 10)
  fs.writeFileSync(path.join(dir, 'open.md'), [
    '# 进行中',
    '## 指路',
    `- 某说明（${iso(100)}）`,
    '## 进行中',
    `- 老活（${iso(9)}）`,
  ].join('\n') + '\n')
  const life = readLife({ dir, person: 'people' })
  const open = life.layers.find((l) => l.key === 'open')
  assert.match(open.body, /某说明/)
  assert.doesNotMatch(open.body, /## 进行中/)
  assert.doesNotMatch(open.body, /老活/)
})

await test('人物档位只认字段：描述里的「朋友」不算；无年份日期按最近一次过去', async () => {
  const dir = makeLife('people-field')
  const md = (n) => new Date(Date.now() + 8 * 3600e3 - n * 86400000).toISOString().slice(5, 10)
  const fut = new Date(Date.now() + 8 * 3600e3 + 5 * 86400000).toISOString().slice(5, 10)
  fs.writeFileSync(path.join(dir, 'people', 'people.md'), [
    '# 某群',
    `- 丙 · **熟人**（朋友介绍） · 最近 ${md(100)}`,
    `- 乙 · 认识（我朋友） · 最近 ${md(31)}`,
    `- 甲 · 陌生人 · 最近 ${fut}`,
  ].join('\n') + '\n')
  const life = readLife({ dir, person: 'people' })
  const p = life.layers.find((l) => l.key === 'person')
  assert.doesNotMatch(p.body, /丙/)
  assert.doesNotMatch(p.body, /乙/)
  // 无年份的 MM-DD 落在今天之后 → 按去年算（跨年规则），陌生人 1 天 → 不注入
  assert.doesNotMatch(p.body, /甲/)
})

await test('大事记：注入新→旧、YYYY-MM-DD 也衰减、行内 ★ 不算永久', async () => {
  const dir = makeLife('timeline-forms')
  const iso = (n) => new Date(Date.now() + 8 * 3600e3 - n * 86400000).toISOString().slice(0, 10)
  fs.writeFileSync(path.join(dir, 'timeline.md'), [
    '# 大事记',
    '- 2026-01-01 很久以前的事',
    `- ${iso(40)} 普通打分 ★ 好评（行内星不算）`,
    `- ${iso(2)} 新一点的事`,
    `- ${iso(0)} 最新的事`,
  ].join('\n') + '\n')
  const life = readLife({ dir, person: 'people' })
  const ti = life.layers.find((l) => l.key === 'timeline')
  assert.doesNotMatch(ti.body, /很久以前的事/)
  assert.doesNotMatch(ti.body, /行内星不算/)
  const iNew = ti.body.indexOf('最新的事')
  const iOld = ti.body.indexOf('新一点的事')
  assert.ok(iNew >= 0 && iOld >= 0 && iNew < iOld, '新的排前面')
})

await test('跨年：无年份 MM-DD 按最近一次过去算，不会整年不衰', async () => {
  const orig = Date.now
  try {
    Date.now = () => Date.parse('2027-01-03T12:00:00+08:00')
    const dir = makeLife('newyear')
    fs.writeFileSync(path.join(dir, 'people', 'people.md'), '- 甲 · 陌生人 · 最近 12-31\n- 乙 · 认识 · 最近 12-31\n')
    fs.writeFileSync(path.join(dir, 'timeline.md'), '- 11-01 旧事\n- 12-31 近期事\n')
    const life = readLife({ dir, person: 'people' })
    const p = life.layers.find((l) => l.key === 'person')
    assert.doesNotMatch(p.body, /甲/) // 12-31 距 1-03 已 3 天 > 陌生人 1 天
    assert.match(p.body, /乙/)
    const ti = life.layers.find((l) => l.key === 'timeline')
    assert.doesNotMatch(ti.body, /旧事/) // 11-01 距 1-03 63 天 > 30
    assert.match(ti.body, /近期事/)
  } finally {
    Date.now = orig
  }
})

await test('决定认 * 列表；父行超期被滤时缩进子行跟着走', async () => {
  const dir = makeLife('dec2')
  const iso = (n) => new Date(Date.now() + 8 * 3600e3 - n * 86400000).toISOString().slice(0, 10)
  fs.writeFileSync(path.join(dir, 'open.md'), [
    '# 进行中', '## 决定',
    '* 决定乙 状态=已完成',
    '* 决定甲 状态=待办',
    '## 进行中',
    `- 老活（${iso(9)}）`,
    '  - 老活的子行',
    `- 新活（${iso(2)}）`,
    '  - 新活的子行',
  ].join('\n') + '\n')
  const life = readLife({ dir, person: 'people' })
  const dec = life.layers.find((l) => l.key === 'decisions')
  const open = life.layers.find((l) => l.key === 'open')
  assert.doesNotMatch(dec.body, /决定乙/)
  assert.match(dec.body, /决定甲/)
  assert.doesNotMatch(open.body, /老活的子行/)
  assert.match(open.body, /新活的子行/)
})

await test('拒绝账遇到坏 JSON 行只跳过那一行', async () => {
  const dir = makeLife('badjson')
  fs.writeFileSync(path.join(dir, 'rejections.jsonl'), [
    JSON.stringify({ time: '2026-12-09', object: '好的一条', reason: '因为', special: true }),
    '{坏行',
    JSON.stringify(null),
  ].join('\n') + '\n')
  const life = readLife({ dir, person: 'people' })
  const rej = life.layers.find((l) => l.key === 'rejections')
  assert.ok(rej)
  assert.match(rej.body, /好的一条/)
})

await test('open 旧格式兜底：有 ## 节就不回退整篇', async () => {
  const dir = makeLife('legacy-fallback')
  const iso = (n) => new Date(Date.now() + 8 * 3600e3 - n * 86400000).toISOString().slice(0, 10)
  fs.writeFileSync(path.join(dir, 'open.md'), `# 进行中\n## 进行中\n- 老活（${iso(9)}）\n`)
  const life = readLife({ dir, person: 'people' })
  assert.ok(!life || !life.layers.some((l) => l.key === 'open'), '滤空后不该把整篇塞回 open')
})

await test('两位年份 26-MM-DD：行尾日期 / 最近 / 大事记都认', async () => {
  const dir = makeLife('yy')
  const iso = (n) => new Date(Date.now() + 8 * 3600e3 - n * 86400000).toISOString().slice(2, 10)
  const md = (n) => iso(n).slice(3)
  fs.writeFileSync(path.join(dir, 'open.md'), ['# 进行中', '## 进行中', `- 新活（${iso(3)}）`, `- 老活（${iso(9)}）`].join('\n') + '\n')
  fs.writeFileSync(path.join(dir, 'people', 'people.md'), `- 熟人甲 · 熟人 · 最近 ${iso(10)}\n- 陌生乙 · 陌生人 · 最近 ${iso(2)}\n`)
  fs.writeFileSync(path.join(dir, 'timeline.md'), `- ${md(2)} 近期事\n- ${md(40)} 旧事\n`)
  const life = readLife({ dir, person: 'people' })
  const open = life.layers.find((l) => l.key === 'open')
  assert.match(open.body, /新活/)
  assert.doesNotMatch(open.body, /老活/)
  const p = life.layers.find((l) => l.key === 'person')
  assert.match(p.body, /熟人甲/)
  assert.doesNotMatch(p.body, /陌生乙/)
  const ti = life.layers.find((l) => l.key === 'timeline')
  assert.match(ti.body, /近期事/)
  assert.doesNotMatch(ti.body, /旧事/)
})

await test('行尾日期无年份也认；人物缩进子行跟父行走', async () => {
  const dir = makeLife('noyear-tail')
  const md = (n) => new Date(Date.now() + 8 * 3600e3 - n * 86400000).toISOString().slice(5, 10)
  fs.writeFileSync(path.join(dir, 'open.md'), ['# 进行中', '## 进行中', `- 老活（${md(9)}）`, '  - 老活的子行'].join('\n') + '\n')
  fs.writeFileSync(
    path.join(dir, 'people', 'people.md'),
    [`- 甲 · 陌生人 · 最近 ${md(3)}`, '  - 甲的私事', `- 乙 · 熟人 · 最近 ${md(1)}`, '  - 乙的私事'].join('\n') + '\n'
  )
  const life = readLife({ dir, person: 'people' })
  const open = life.layers.find((l) => l.key === 'open')
  assert.ok(!open || !/老活/.test(open.body))
  assert.ok(!open || !/老活的子行/.test(open.body))
  const p = life.layers.find((l) => l.key === 'person')
  assert.doesNotMatch(p.body, /甲的私事/)
  assert.match(p.body, /乙的私事/)
})

await test('大事记：★ 也新→旧；全过期时不注入空标题', async () => {
  const dir = makeLife('stars-order')
  const d = (n) => new Date(Date.now() + 8 * 3600e3 - n * 86400000).toISOString().slice(2, 10)
  fs.writeFileSync(path.join(dir, 'timeline.md'), [`- ★ ${d(5)} 旧的星`, `- ★ ${d(0)} 新的星`].join('\n') + '\n')
  const life = readLife({ dir, person: 'people' })
  const ti = life.layers.find((l) => l.key === 'timeline')
  assert.ok(ti.body.indexOf('新的星') < ti.body.indexOf('旧的星'), '★ 也要新的在前')
  const d2 = makeLife('timeline-empty')
  const old = new Date(Date.now() + 8 * 3600e3 - 60 * 86400000).toISOString().slice(2, 10)
  fs.writeFileSync(path.join(d2, 'timeline.md'), `- ${old} 老事\n`)
  fs.writeFileSync(path.join(d2, 'self.md'), '# 我\n')
  const life2 = readLife({ dir: d2, person: 'people' })
  assert.ok(!life2.layers.some((l) => l.key === 'timeline'), '没有条目就不该注入空大事记')
})

await test('state.json 是 null 时回落到 state.json.bak', async () => {
  const dir = makeLife('state-null')
  fs.writeFileSync(path.join(dir, 'state.json'), 'null')
  fs.writeFileSync(path.join(dir, 'state.json.bak'), JSON.stringify({ flags: { lifeInjection: true } }))
  fs.writeFileSync(path.join(dir, 'self.md'), '# 我\n')
  const life = readLife({ dir, person: 'people' })
  assert.ok(life && life.layers.length)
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
    '- id: dsh-memory-chain',
    "  name: '@local/dsh-memory-chain'",
    '  config:',
    "    dataDir: 'D:\\dsh-data\\memory-chain' # 行内注释",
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
  assert.equal(cfg.dataDir, 'D:\\dsh-data\\memory-chain')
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
    '- id: dsh-memory-chain # 带注释',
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
  assert.deepEqual(parseMemoryChainConfig('- id: dsh-memory-chain\n  config: {life: {totalChars: 1}, recallScope: all}\n'), {
    life: { totalChars: 1 },
    recallScope: 'all'
  })
  // flow map 引号里的 # / 转义引号；列表块里的 mapping 不泄漏到上层
  const c3 = parseMemoryChainConfig([
    '- id: dsh-memory-chain',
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
  assert.equal(placeOf('[群「测试群A」 111111] 你好', { groups: { '111111': '群A' } }), '群A')
  assert.equal(placeOf('[群「测试群B」 222222] 在吗', { groups: { '222222': '群B' } }), '群B')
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
