/**
 * 经验层（lib/experience.js）回归：读 core+INDEX、预算先保 INDEX、顺序 core 在前、注入不挤 facts/life。
 * 运行：node scripts/smoke-experience.mjs
 */

import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { readExperience, EXPERIENCE_HEADER, EXPERIENCE_DEFAULT_CHARS, EXPERIENCE_PAGE_DEFAULT_CHARS } from '../lib/experience.js'
import { buildBlock } from '../lib/inject.js'
import { readResurface } from '../lib/resurface.js'
import { loadMoods } from '../lib/moods.js'
import { loadConfig } from '../lib/config.js'

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-memory-exp-'))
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

function makeExp(name, core, index) {
  const dir = path.join(TMP, name)
  fs.mkdirSync(dir, { recursive: true })
  if (core != null) fs.writeFileSync(path.join(dir, 'core.md'), core)
  if (index != null) fs.writeFileSync(path.join(dir, 'INDEX.md'), index)
  return dir
}

await test('readExperience：读 core + INDEX，core 在前、INDEX 在后，段头计入字数', async () => {
  const dir = makeExp('basic', '# 核心\n- 一条经验（E001）\n', '# 目录\n这不是规矩集——经验会过时。\n')
  const r = readExperience({ dir, totalChars: 500 })
  assert.ok(r && r.text.startsWith(EXPERIENCE_HEADER))
  assert.ok(r.text.indexOf('# 核心') < r.text.indexOf('# 目录'))
  assert.ok(r.chars <= 500)
  assert.equal(r.chars, r.text.length)
  // 没有目录/核心的目录返回 null
  assert.equal(readExperience({ dir: path.join(TMP, 'nope') }), null)
})

await test('readExperience：预算含段头 13 + 与 life 间 2 字；totalChars=0 关掉', async () => {
  const dir = makeExp('tight', '# 核心\n' + 'x'.repeat(200), '# 目录\n- 目录')
  const budget = EXPERIENCE_HEADER.length + 2 + 20
  const r = readExperience({ dir, totalChars: budget })
  assert.ok(r && r.chars <= budget, `chars ${r?.chars} > ${budget}`)
  assert.equal(readExperience({ dir, totalChars: 0 }), null, '配 0 应关闭')
  assert.ok(readExperience({ dir, totalChars: 'abc' }).chars > 0, '非数字走默认')
})

await test('readExperience：超预算先保 INDEX（砍 core 尾巴）', async () => {
  const core = '# 核心\n' + Array.from({ length: 60 }, (_, i) => `- 核心条目 ${i} 内容大概几十个字的样子不要超太多`).join('\n')
  const index = '# 目录\n- INDEX 必须留完整：这不是规矩集，经验会过时。\n'
  const dir = makeExp('budget', core, index)
  const r = readExperience({ dir, totalChars: 300 })
  assert.ok(r.text.includes('INDEX 必须留完整'), 'INDEX 必须保留')
  assert.ok(r.text.includes('# 核心'), 'core 开头仍在')
  assert.ok(r.chars <= 300, `总字数 ${r.chars} > 300`)
  assert.ok(r.coreChars < core.length, 'core 应被截断')
})

await test('readExperience：摘要页全部常驻（不按 topic），core 后、INDEX 前', async () => {
  const dir = makeExp('topic', '# 核心\n- 核心条目\n', '# 目录\n- 目录条目\n')
  fs.mkdirSync(path.join(dir, 'pages'), { recursive: true })
  fs.writeFileSync(path.join(dir, 'pages', 'video.md'), '# 视频页\n- 豆包先关水印（E233）\n')
  fs.writeFileSync(path.join(dir, 'pages', 'tools.md'), '# 工具页\n- 工具条目\n')
  const r = readExperience({ dir, totalChars: 800, pageChars: 4000 })
  assert.ok(r.text.includes('豆包先关水印'))
  assert.ok(r.text.includes('工具条目'), '多类页都注入，不按 topic 挑')
  const ci = r.text.indexOf('# 核心')
  const vi = r.text.indexOf('# 视频页')
  const ii = r.text.indexOf('# 目录')
  assert.ok(ci >= 0 && vi > ci && ii > vi, '顺序 core → 摘要页 → INDEX')
  assert.ok(r.pageChars > 0 && r.pageTopics.includes('video') && r.pageTopics.includes('tools'))
  assert.ok(r.chars <= 800, `chars ${r.chars} > 800`)
  // 不再按话题切：传不传 topic 都一样带全部页
  const r2 = readExperience({ dir, totalChars: 800, pageChars: 4000, topic: 'video' })
  assert.ok(r2.text.includes('工具条目'), '不再按 topic 只注入一类')
})

await test('场景页「最后核对」超 30 天 → 注入时标（旧·待核），没日期不标', async () => {
  const dir = makeExp('stale', '# 核心\n- 核心条目\n', '# 目录\n- 目录条目\n')
  fs.mkdirSync(path.join(dir, 'pages'), { recursive: true })
  const iso = (n) => new Date(Date.now() + 8 * 3600e3 - n * 86400000).toISOString().slice(0, 10)
  fs.writeFileSync(path.join(dir, 'pages', 'video.md'), `# 视频页\n最后核对：${iso(40)}\n- 旧视频经验\n`)
  const r = readExperience({ dir, totalChars: 800, pageChars: 4000 })
  assert.match(r.text, /旧·待核/)
  fs.writeFileSync(path.join(dir, 'pages', 'video.md'), `# 视频页\n最后核对：${iso(3)}\n- 新视频经验\n`)
  const r2 = readExperience({ dir, totalChars: 800, pageChars: 4000 })
  assert.doesNotMatch(r2.text, /旧·待核/)
  fs.writeFileSync(path.join(dir, 'pages', 'video.md'), '# 视频页\n- 没写核对日期\n')
  const r3 = readExperience({ dir, totalChars: 800, pageChars: 4000 })
  assert.doesNotMatch(r3.text, /旧·待核/)
})

await test('旧·待核提示不计入 pageChars；staleTipChars 单独算', async () => {
  const dir = makeExp('stale-budget', '# 核心\n- 核心条目\n', '# 目录\n- 目录条目\n')
  fs.mkdirSync(path.join(dir, 'pages'), { recursive: true })
  fs.writeFileSync(path.join(dir, 'pages', 'video.md'), '# 视频页\n最后核对：2026-01-01\n' + '- 内容'.repeat(200) + '\n')
  const r = readExperience({ dir, totalChars: 800, pageChars: 100 })
  assert.match(r.text, /旧·待核/)
  assert.ok(r.pageChars <= 100, 'pageChars 不含提示: ' + r.pageChars)
  assert.ok(r.staleTipChars > 0, 'staleTipChars 应 > 0')
})

await test('readResurface：当天/隔一天保留，过期或格式不对返回 null', async () => {
  const f = path.join(TMP, 'fuxian.md')
  const now = Date.parse('2026-12-20T12:00:00+08:00')
  fs.writeFileSync(f, '2026-12-19 昨天的那句话\n2026-12-20 今天该想起的旧话\n')
  const r = readResurface({ file: f, now })
  assert.ok(r && r.startsWith('想起：') && r.includes('今天该想起的旧话'), String(r))
  assert.equal(readResurface({ file: f, now: Date.parse('2026-12-24T12:00:00+08:00') }), null)
  fs.writeFileSync(f, '2026-12-20 旧话\n')
  assert.ok(readResurface({ file: f, now: Date.parse('2026-12-21T09:00:00+08:00') }))
  assert.equal(readResurface({ file: f, now: Date.parse('2026-12-23T09:00:00+08:00') }), null)
  fs.writeFileSync(f, '没有日期的一行\n')
  assert.equal(readResurface({ file: f, now }), null)
  assert.equal(readResurface({ file: path.join(TMP, 'nope.md'), now }), null)
})

await test('moods：mood 跟着相关原文回到注入里', async () => {
  const mf = path.join(TMP, 'moods.jsonl')
  fs.writeFileSync(mf, JSON.stringify({ id: 'm:ev1', mood: '开心' }) + '\n' + '坏行\n')
  const m = loadMoods(mf)
  assert.equal(m.get('ev1'), '开心')
  const dir = makeExp('mood', '# 核心\n- 条目\n', '# 目录\n- 目录\n')
  const experience = readExperience({ dir, totalChars: 500 })
  const cfg = loadConfig({ injection: { totalChars: 800, maxRecallChars: 100 } }).config.injection
  const b = buildBlock({ experience, recalls: [{ id: 'ev1', t: Date.parse('2026-12-20T12:00:00+08:00'), role: 'user', text: '豆姐这次做的不错', mood: '开心' }], config: cfg })
  assert.match(b.text, /相关原文/)
  assert.match(b.text, /情绪：开心/)
  assert.match(b.text, /豆姐这次做的不错/)
})

await test('buildBlock：resurface 作为一行想起出现在块头后', async () => {
  const dir = makeExp('res', '# 核心\n- 条目\n', '# 目录\n- 目录\n')
  const experience = readExperience({ dir, totalChars: 500 })
  const cfg = loadConfig({ injection: { totalChars: 800 } }).config.injection
  const b = buildBlock({ experience, resurface: '想起：今天该想起的旧话', config: cfg })
  assert.match(b.text, /想起：今天该想起的旧话/)
  assert.ok(b.text.indexOf('想起：') < b.text.indexOf('经验（长期注入）'))
})

await test('buildBlock：experience 独立预算，不挤 facts/life', async () => {
  const dir = makeExp('block', '# 核心\n- 经验条目\n', '# 目录\n- 目录条目\n')
  const experience = readExperience({ dir, totalChars: 500 })
  const life = { layers: [{ key: 'cover', title: '封面', body: '封面内容' }], totalChars: 300 }
  const facts = [{ fact: { id: 'f_1', text: '用户喜欢黑色显卡', clarity: 'vivid', lastSeenAt: Date.now() }, weight: 3 }]
  const cfg = loadConfig({ injection: { totalChars: 800 } }).config.injection
  const b = buildBlock({ life, experience, facts, config: cfg })
  assert.match(b.text, /经验（长期注入）/)
  assert.match(b.text, /经验条目/)
  assert.match(b.text, /目录条目/)
  assert.match(b.text, /用户喜欢黑色显卡/, 'facts 不应被 experience 挤掉')
  assert.match(b.text, /封面内容/, 'life 不应被 experience 挤掉')
  assert.ok(b.text.indexOf('封面内容') < b.text.indexOf('经验（长期注入）'), '经验段应在 life 之后')
  // 独立预算：injection 预算极小（facts 被裁）时，life 与经验段仍在
  const tiny = buildBlock({ life, experience, facts, config: { ...cfg, totalChars: 100 } })
  assert.doesNotMatch(tiny.text, /用户喜欢黑色显卡/)
  assert.match(tiny.text, /经验条目/)
  assert.match(tiny.text, /封面内容/)
})

await test('config：life.experience 默认 + 覆盖 + 非法被拒', async () => {
  const d = loadConfig({}).config
  assert.deepEqual(d.life.experience, { enabled: true, totalChars: 2500, pageChars: 0 })
  const c = loadConfig({ life: { experience: { totalChars: 1800, pageChars: 600 } } }).config
  assert.equal(c.life.experience.totalChars, 1800)
  assert.equal(c.life.experience.pageChars, 600)
  assert.equal(c.life.experience.enabled, true)
  assert.throws(() => loadConfig({ life: { experience: { totalChars: -1 } } }), /life\.experience\.totalChars/)
  assert.throws(() => loadConfig({ life: { experience: { pageChars: -1 } } }), /life\.experience\.pageChars/)
})

await test('readExperience：页池独立——core 占满常驻池时摘要页仍按 pageChars 注入；全部页合计不超池', async () => {
  const dir = makeExp('pool', '# 核心\n' + '- 行'.repeat(200) + '\n', '# 目录\n- 列\n')
  fs.mkdirSync(path.join(dir, 'pages'), { recursive: true })
  fs.writeFileSync(path.join(dir, 'pages', 'video.md'), '# 视频页\n' + '- 条'.repeat(120) + '\n')
  fs.writeFileSync(path.join(dir, 'pages', 'tools.md'), '# 工具页\n' + '- 条'.repeat(120) + '\n')
  const r = readExperience({ dir, totalChars: 300, pageChars: 200 })
  assert.ok(r, '应返回')
  assert.ok(r.pageChars > 0, '摘要页应有内容（不吃常驻池剩下的）')
  assert.ok(r.pageChars <= 200 + 3, '全部页合计不超过页池 + 省略号: ' + r.pageChars)
  assert.ok(r.coreChars > 0 && r.indexChars > 0, '常驻两件照旧')
  const zero = readExperience({ dir, totalChars: 300, pageChars: 0 })
  assert.ok(!zero.text.includes('# 视频页') && !zero.text.includes('# 工具页'), 'pageChars=0 不注入摘要页')
  const noPages = readExperience({ dir: makeExp('nopages', '# 核心\n- 只有核心\n', '# 目录\n- 只有目录\n'), totalChars: 300 })
  assert.equal(noPages.pageChars, 0)
})

await test('默认预算：2500（EXPERIENCE_DEFAULT_CHARS）', async () => {
  assert.equal(EXPERIENCE_DEFAULT_CHARS, 2500)
  assert.equal(EXPERIENCE_PAGE_DEFAULT_CHARS, 0, '摘要页默认不注入（靠自觉 read）')
})

await test('常驻摘要页：固定顺序、未知类进 other、只有 pages 也能返回、pageChars 截断先到先得', async () => {
  const dir = makeExp('other', '# 核心\n- 核心\n', '# 目录\n- 目录\n')
  fs.mkdirSync(path.join(dir, 'pages'), { recursive: true })
  fs.writeFileSync(path.join(dir, 'pages', 'video.md'), '# 视频页\n- v 一条\n')
  fs.writeFileSync(path.join(dir, 'pages', 'tools.md'), '# 工具页\n- t 一条\n')
  fs.writeFileSync(path.join(dir, 'pages', 'Foo.md'), '# 大写F页\n- 未知一\n')
  fs.writeFileSync(path.join(dir, 'pages', 'bar.md'), '# 其他页\n- 其他一条\n')
  const r = readExperience({ dir, totalChars: 800, pageChars: 4000 })
  assert.deepEqual(r.pageTopics, ['video', 'tools', 'other'], '顺序按固定表，未知进 other 放最后')
  const pos = (s) => r.text.indexOf(s)
  assert.ok(pos('# 视频页') < pos('# 工具页') && pos('# 工具页') < pos('# 大写F页') && pos('# 大写F页') < pos('# 目录'))
  const other = r.blocks.pages.find((p) => p.key === 'experience:page:other')
  assert.ok(other && other.text.includes('其他一条') && other.text.includes('未知一'))
  // 只有 pages 没 core/index：能返回，blocks.core 只有段头
  const dir2 = makeExp('onlypages', null, null)
  fs.mkdirSync(path.join(dir2, 'pages'), { recursive: true })
  fs.writeFileSync(path.join(dir2, 'pages', 'tools.md'), '# 工具页\n- 只有页\n')
  const r2 = readExperience({ dir: dir2, totalChars: 500, pageChars: 4000 })
  assert.ok(r2 && r2.text.includes('只有页'))
  assert.equal(r2.blocks.core, EXPERIENCE_HEADER)
  // pageChars 截断：按固定顺序先到先得，预算用完后面的页整页丢
  const r3 = readExperience({ dir, totalChars: 800, pageChars: 12 })
  assert.ok(r3.pageChars <= 15)
  assert.deepEqual(r3.pageTopics, ['video'])
  // 默认 pageChars=0：摘要页不注入（靠自觉 read）
  const noPages = readExperience({ dir, totalChars: 800 })
  assert.equal(noPages.pageChars, 0)
  assert.ok(!noPages.text.includes('# 视频页') && !noPages.text.includes('# 工具页'))
  assert.ok(noPages.text.includes('# 核心'))
  // pageChars=0 时 buildBlock 不会冒出任何 experience:page:* 段
  const b0 = buildBlock({ config: { totalChars: 1800 }, experience: noPages })
  assert.ok(!b0.sections.some((x) => x.key.startsWith('experience:page:')), 'pageChars=0 不出 page 段')
  // core/index 空 + pageChars=0 + 有 pages → 返回 null
  assert.equal(readExperience({ dir: dir2, totalChars: 500 }), null, '只有 pages 且 pageChars=0 → null')
})

console.log('\n' + '-'.repeat(60))
if (failures.length) {
  for (const failure of failures) console.error(`\n[FAIL] ${failure.name}\n${failure.error?.stack ?? failure.error}`)
  console.error(`\nSMOKE-EXPERIENCE FAIL ${passed} passed, ${failures.length} failed`)
  process.exit(1)
}
console.log(`SMOKE-EXPERIENCE PASS ${passed} tests`)
