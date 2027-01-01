/**
 * 日子原文检索（lib/life-search.js）回归：
 * 只扫 days/days-raw、时间只认行首、跨年/只有 HH:MM/无时间、未来时间钳 now、
 * 想法与猜分开标、同日精确时间优先、窗口边界、不缓存、缺目录不崩。
 * 运行：node scripts/smoke-life-search.mjs
 */

import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { searchLifeDocs, parseLineTime, DAYS_WINDOW, fileDateOf } from '../lib/life-search.js'

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-memory-life-search-'))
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

const HOUR = 3600 * 1000
const TZ = 8 * HOUR
const localMs = (y, mo, d, hh, mm) => Date.UTC(y, mo - 1, d, hh, mm) - TZ
const NOW = localMs(2027, 1, 1, 13, 0)

const life = path.join(TMP, 'life')
fs.mkdirSync(path.join(life, 'days'), { recursive: true })
fs.mkdirSync(path.join(life, 'days-raw'), { recursive: true })

fs.writeFileSync(
  path.join(life, 'days-raw', '2026-12-31.md'),
  [
    '# 2026-12-31',
    '',
    '## 窗口流水（自动并）',
    '- [main.md] - 00:0x（12-31）雪月定标题；前几期 12-13 23:10 播 31',
    '- [live.md·想法] - 12-31 23:1x [主窗] 今天有点想不通 猜：他是不是累了',
    '- [live.md·今天的事] - 12-31 22:0x [主窗] 只是一条普通事实',
    ''
  ].join('\n')
)
fs.writeFileSync(
  path.join(life, 'days-raw', '2027-01-01.md'),
  [
    '# 2027-01-01',
    '',
    '- [live.md·今天的事] - 12-31 21:3x [QQ窗] 雪月说我第一次主动找他还挺高兴',
    '- [live.md·今天的事] - 01-01 00:1x [QQ窗] 跨年后的复盘',
    '- [live.md·想法] - 01-01 00:1x [主窗] 第一个跨年：零点两个群说了新年快乐',
    '- 07:40 · 只有时间的行 早饭',
    '- [main.md] - 07:50 · 窗口前缀只有时间 晨间二号',
    '- 没有时间的一条流水，随便写点烤地瓜',
    '- 01-01 10:00 [主窗] 一个没证实的猜测（未证实）',
    '- 01-01 09:00 [主窗] 只是流水',
    '- 01-01 14:30 [主窗] 未来的时间 这条晚于现在的时刻',
    '- 01-01 08:00 [主窗] 同日排序 精确时间那条',
    '- 没有时间的 同日排序 估计中午那条',
    '- 苹果和香蕉 分着写 分词',
    '- 水果 苹果 香蕉 整句',
    '- 01-01 09:00 [主窗] 全角ＡＢＣ大小写',
    ''
  ].join('\n')
)
fs.writeFileSync(
  path.join(life, 'days', '2026-12-31.md'),
  ['# 2026-12-31', '', '- 12-31 22:30 日记里写的：今天学到了记住', ''].join('\n')
)
// 超出 180 天窗口的旧文件：不该被扫到
fs.writeFileSync(path.join(life, 'days-raw', '2025-06-01.md'), '- 超窗词 这条不该被搜到\n')
// 窗口边界：NOW 的 180 天前是 2026-07-05（含），07-04 不扫
fs.writeFileSync(path.join(life, 'days-raw', '2026-07-05.md'), '- 边界词 刚好在窗口内\n')
fs.writeFileSync(path.join(life, 'days-raw', '2026-07-04.md'), '- 边界外词 刚出窗口\n')
// 非日期文件名：不扫
fs.writeFileSync(path.join(life, 'days-raw', 'notes.md'), '- 非日期名 记号\n')
// 未来日期的文件：行也扫，时间钳到 now
fs.writeFileSync(path.join(life, 'days-raw', '2027-01-02.md'), '- 01-02 10:00 [主窗] 未来文件记号\n')

const search = (query, opts = {}) => searchLifeDocs({ lifeDir: life, query, now: NOW, ...opts })
const one = (query, opts = {}) => {
  const { results } = search(query, opts)
  assert.ok(results.length >= 1, `应有命中: ${query}`)
  return results[0]
}

await test('窗口：只扫最近 180 天（边界含等号），非日期文件名忽略；旧/未来文件不炸', async () => {
  assert.equal(DAYS_WINDOW, 180)
  const { results, scanned } = search('超窗词')
  assert.equal(results.length, 0)
  assert.equal(scanned.files, 5, '含 2027-01-02 未来文件；排除 07-04、2025-06 和 notes.md')
  assert.equal(search('边界外词').results.length, 0)
  assert.equal(search('边界词').results.length, 1)
  assert.equal(search('非日期名').results.length, 0)
})

await test('时间只认行首：正文里的 12-13 23:10 不会盖过行首 00:0x（12-31）', async () => {
  const r = one('前几期')
  assert.equal(r.t, localMs(2026, 12, 31, 0, 0))
  assert.equal(r.id.startsWith('day:days-raw:2026-12-31:L4'), true)
  assert.equal(r.hasTime, true)
})

await test('跨年：01-01 文件里的 12-31 21:3x 是 2026 年，不是 2027', async () => {
  const r = one('第一次主动找他')
  assert.equal(r.t, localMs(2026, 12, 31, 21, 30))
  assert.ok(r.t <= NOW)
})

await test('只有 HH:MM 的行用文件日期 + 该时间（裸行与 [main.md] 前缀都认）', async () => {
  assert.equal(one('早饭').t, localMs(2027, 1, 1, 7, 40))
  const win = one('窗口前缀')
  assert.equal(win.t, localMs(2027, 1, 1, 7, 50))
  assert.equal(win.hasTime, true)
})

await test('没时间的行用文件日 12:00（+8）；hasTime=false', async () => {
  const r = one('烤地瓜')
  assert.equal(r.t, localMs(2027, 1, 1, 12, 0))
  assert.equal(r.hasTime, false)
  assert.equal(parseLineTime('- 随便一条没时间', fileDateOf('2027-01-01.md'), NOW), localMs(2027, 1, 1, 12, 0))
})

await test('未来时间钳到 now，不跳回上一年；未来日期文件同样钳 now', async () => {
  const r = one('未来的时间')
  assert.equal(r.t, NOW)
  assert.equal(new Date(r.t + TZ).toISOString().slice(0, 10), '2027-01-01')
  assert.equal(parseLineTime('- 01-01 14:30 什么的', fileDateOf('2027-01-01.md'), NOW), NOW)
  const fut = one('未来文件记号')
  assert.equal(fut.t, NOW)
})

await test('标记：[live.md·想法] 是 idea；猜：/（未证实）是 guess；不混', async () => {
  const both = one('想不通')
  assert.equal(both.idea, true)
  assert.equal(both.guess, true)
  const ideaOnly = one('第一个跨年')
  assert.equal(ideaOnly.idea, true)
  assert.equal(ideaOnly.guess, false)
  const guessOnly = one('没证实')
  assert.equal(guessOnly.idea, false)
  assert.equal(guessOnly.guess, true)
  const plain = one('普通事实')
  assert.equal(plain.idea, false)
  assert.equal(plain.guess, false)
})

await test('同日排序：有精确时间的排在无时间（估计 12:00）的前面', async () => {
  const { results } = search('同日排序', { limit: 2 })
  assert.equal(results.length, 2)
  assert.ok(results[0].text.includes('精确时间那条'), '08:00 的精确行应排在估计 12:00 的行前')
  assert.equal(results[0].hasTime, true)
  assert.equal(results[1].hasTime, false)
})

await test('匹配与排序：整句 > 分词命中数；同分按新→旧；limit 生效；NFKC/大小写', async () => {
  const multi = search('苹果 香蕉', { limit: 2 })
  assert.equal(multi.results.length, 2)
  assert.ok(multi.results[0].text.includes('水果 苹果 香蕉'), '整句应排第一')
  assert.ok(multi.results[1].text.includes('苹果和香蕉'))
  assert.equal(one('abc').text.includes('ＡＢＣ'), true)
  assert.deepEqual(search('').results, [])
  assert.deepEqual(search('   ').results, [])
  assert.deepEqual(search('流水', { limit: 0 }).results, [])
  assert.equal(search('苹果 香蕉', { limit: 1 }).results.length, 1)
})

await test('不缓存：文件新加一行，下一次搜索立刻能看到', async () => {
  const file = path.join(life, 'days-raw', '2027-01-01.md')
  fs.appendFileSync(file, '- 01-01 11:11 [主窗] 新加的记号\n')
  const { results } = search('新加的记号')
  assert.equal(results.length, 1)
})

await test('缺目录不崩；days 也扫（按来源标 days）', async () => {
  const missing = searchLifeDocs({ lifeDir: path.join(TMP, 'nope'), query: '什么', now: NOW })
  assert.deepEqual(missing.results, [])
  const diary = one('学到了记住')
  assert.equal(diary.source, 'days')
  assert.equal(diary.id.startsWith('day:days:2026-12-31:L'), true)
})

console.log('\n' + '-'.repeat(60))
if (failures.length) {
  for (const failure of failures) console.error(`\n[FAIL] ${failure.name}\n${failure.error?.stack ?? failure.error}`)
  console.error(`\nSMOKE-LIFE-SEARCH FAIL ${passed} passed, ${failures.length} failed`)
  process.exit(1)
}
console.log(`SMOKE-LIFE-SEARCH PASS ${passed} tests`)
