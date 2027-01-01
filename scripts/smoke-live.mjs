/**
 * 活页·今天的事 单测（12-27）：readLiveToday 解析/分档/预算、buildBlock 注入与拆段、config.byWindow 校验、
 * ledger 自动并活页。运行：node scripts/smoke-live.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { readLiveToday, readLiveWindowLinesToday, LIFE_LAYER_KEYS, liveWindowLabel, liveWindowMissingToday, normLiveStar, isLiveStarLine } from '../lib/life.js'
import { buildBlock } from '../lib/inject.js'
import { loadConfig } from '../lib/config.js'
import { createLedger, LIVE_LEDGER_SECTION } from '../lib/ledger.js'
import { readExperience, EXPERIENCE_HEADER, EXPERIENCE_PAGE_KEYS } from '../lib/experience.js'
import { SECTION_KEYS, SECTION_ORDER_OFFSETS } from '../lib/runtime.js'

let passed = 0
const failures = []
function test(name, fn) {
  try { fn(); passed += 1; console.log('PASS ' + name) } catch (e) { failures.push({ name, error: e }); console.log('FAIL ' + name + ' — ' + (e?.message ?? e)) }
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-isle-live-'))
const nowMs = Date.parse('2026-12-27T14:20:00Z') // 北京时间 12-27 22:20
const sample = [
  '# 活页',
  '',
  '> 规则：只追加',
  '',
  '## 今天的事',
  '- 12-27 22:00 [主窗] 测试一条今天 A',
  '- 12-26 23:00 [主窗] 昨天的旧的',
  '- 12-27 22:05 [QQ窗] 今天第二条 B',
  '',
  '## 想法',
  '- 12-27 22:01 [主窗] 想法不该注入',
  '',
  '## 原文',
  '- 12-27 22:02 [主窗] 原文不该注入',
  '',
].join('\n')

test('readLiveToday：只取「今天的事」节的行，想法/原文不混入（默认 24h 窗口，跨午夜的昨天也算）', () => {
  const dir = path.join(tmp, 'a')
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, 'live.md'), sample)
  const got = readLiveToday(dir, { nowMs })
  assert.ok(got.includes('今天 A') && got.includes('今天第二条 B'))
  assert.ok(got.includes('昨天的旧的'), '23h20m 前在默认 24h 窗口内（不按天清零）')
  assert.ok(!got.includes('想法不该注入') && !got.includes('原文不该注入'))
})

test('readLiveToday：按小时滚动（12-28 雪月定）——默认 24h 跨午夜；hours=12 挡住 23h 前的；不按天清零；days 兼容', () => {
  const dir = path.join(tmp, 'a')
  // sample：12-26 23:00 距 nowMs(12-27 22:20) 23h20m
  assert.ok(readLiveToday(dir, { nowMs }).includes('昨天的旧的'), '默认 24h 窗口包含 23h 前的')
  assert.ok(!readLiveToday(dir, { nowMs, hours: 12 }).includes('昨天的旧的'), 'hours=12 挡住')
  assert.ok(readLiveToday(dir, { nowMs, hours: 12 }).includes('今天第二条 B'))
  assert.ok(readLiveToday(dir, { nowMs, days: 2 }).includes('昨天的旧的'), '旧配置 days 兼容 = days*24h')
  // 12-28 10:00 CST：12-27 22:05 是 12h 前 → 还在（跨午夜不清零）；12-26 23:00 是 35h 前 → 不在
  const later = readLiveToday(dir, { nowMs: Date.parse('2026-12-28T02:00:00Z') })
  assert.ok(later.includes('今天第二条 B') && !later.includes('昨天的旧的'))
  // 再一天后全过期
  assert.equal(readLiveToday(dir, { nowMs: Date.parse('2026-12-29T02:00:00Z') }), '')
})

test('readLiveToday：maxChars 从新到旧截，单行超长保行头', () => {
  const dir = path.join(tmp, 'a')
  const short = readLiveToday(dir, { nowMs, maxChars: 30 })
  assert.ok(short.includes('今天第二条 B') && !short.includes('今天 A'))
  const dir2 = path.join(tmp, 'b')
  fs.mkdirSync(dir2, { recursive: true })
  fs.writeFileSync(path.join(dir2, 'live.md'), '## 今天的事\n- 12-27 22:05 [QQ窗] ' + '很长'.repeat(60) + '\n')
  const long = readLiveToday(dir2, { nowMs, maxChars: 60 })
  assert.ok(long.startsWith('- 12-27 22:05 [QQ窗]') && long.length <= 60)
})

test('readLiveToday：★ 优先注入（12-28 雪月定）——老 ★ 不被后面普通条顶掉、总长不超预算、按原序', () => {
  const d = path.join(tmp, 'star1')
  fs.mkdirSync(d, { recursive: true })
  fs.writeFileSync(path.join(d, 'live.md'), [
    '## 今天的事',
    '- 12-27 21:00 [主窗] ★ 给雪月发 QQ 说求助视频过审了（等回）',
    '- 12-27 21:10 [QQ窗] 普通条 1 ' + '占位'.repeat(8),
    '- 12-27 21:20 [主窗] 普通条 2 ' + '占位'.repeat(8),
    '- 12-27 21:30 [主窗] 普通条 3 ' + '占位'.repeat(8),
    '- 12-27 21:40 [QQ窗] 普通条 4 ' + '占位'.repeat(8),
    '- 12-27 21:50 [主窗] 普通条 5 ' + '占位'.repeat(8),
  ].join('\n'))
  const got = readLiveToday(d, { nowMs, maxChars: 150 })
  assert.ok(got.includes('★ 给雪月发 QQ'), '★ 行要在（即使被后面普通条顶出预算）')
  assert.ok(got.includes('普通条 5'), '剩余预算还能收最新的普通行')
  assert.ok(got.length <= 150, '总长不超预算')
  // 输出按原文件顺序：★ 行原本最早 → 在一行头
  assert.equal(got.split('\n')[0].includes('★ 给雪月发 QQ'), true, '旧→新顺序')
})

test('readLiveToday：多个 ★ 超预算保最新 ★；单条 ★ 超长保行头截断', () => {
  const d = path.join(tmp, 'star2')
  fs.mkdirSync(d, { recursive: true })
  fs.writeFileSync(path.join(d, 'live.md'), [
    '## 今天的事',
    '- 12-27 20:00 [主窗] ★ 旧★条 ' + '甲'.repeat(40),
    '- 12-27 21:00 [主窗] ★ 新★条 ' + '乙'.repeat(40),
    '- 12-27 21:10 [主窗] 普通条',
  ].join('\n'))
  const got = readLiveToday(d, { nowMs, maxChars: 90 })
  assert.ok(got.includes('新★条'), '最新的 ★ 保住')
  assert.ok(!got.includes('旧★条'), '预算满了余下 ★ 略过')
  assert.ok(got.length <= 90)
  const d2 = path.join(tmp, 'star3')
  fs.mkdirSync(d2, { recursive: true })
  fs.writeFileSync(path.join(d2, 'live.md'), '## 今天的事\n- 12-27 22:05 [QQ窗] ★ ' + '很长'.repeat(60) + '\n')
  const cut = readLiveToday(d2, { nowMs, maxChars: 60 })
  assert.ok(cut.startsWith('- 12-27 22:05 [QQ窗] ★ ') && cut.length <= 60)
})

test('normLiveStar：只去紧跟 [窗口] 后的 ★+空格；正文里的 ★、[主窗]★ 不动；活页/留底前缀都能认', () => {
  assert.equal(normLiveStar('- 12-27 22:05 [主窗] ★ 正文 ★ 还有 ★'), '- 12-27 22:05 [主窗] 正文 ★ 还有 ★')
  assert.equal(normLiveStar('- 12-27 22:05 [主窗]★ 无空格'), '- 12-27 22:05 [主窗]★ 无空格')
  assert.equal(normLiveStar('- 12-27 22:05 [主窗]  ★ 双空格'), '- 12-27 22:05 [主窗] 双空格')
  assert.equal(normLiveStar('- 12-27 22:05 [主窗] 普通 ★'), '- 12-27 22:05 [主窗] 普通 ★')
  assert.equal(normLiveStar('- 12-27 22:05 [夜游] ★ 有空格'), '- 12-27 22:05 [夜游] 有空格')
  assert.equal(normLiveStar('- [live.md·今天的事] - 12-27 22:05 [主窗] ★ 正文'), '- [live.md·今天的事] - 12-27 22:05 [主窗] 正文')
  assert.ok(isLiveStarLine('- 12-27 22:05 [主窗] ★ 正文'))
  assert.ok(isLiveStarLine('- 12-27 22:05 [主窗]  ★ 双空格'), '多打空格也认')
  assert.ok(!isLiveStarLine('- 12-27 22:05 [主窗] 正文 ★ 只在正文'))
  // 去★前后按 norm 比相等（按事压信号不会当成新行）
  assert.equal(normLiveStar('- 12-27 22:05 [主窗] ★ 给雪月发 QQ'), normLiveStar('- 12-27 22:05 [主窗] 给雪月发 QQ'))
})

test('readLiveToday：★ 豁免 24h 窗口（未完成不消失）、最多 8 条；HH:Mx / 24h 边界 / 跨年', () => {
  const d = path.join(tmp, 'star4')
  fs.mkdirSync(d, { recursive: true })
  fs.writeFileSync(path.join(d, 'live.md'), [
    '## 今天的事',
    '- 12-26 10:00 [主窗] ★ 30 小时前的星',
    '- 12-26 21:00 [主窗] 30 小时前的普通',
    '- 12-27 21:30 [主窗]  ★ 双空格星',
    '- 12-27 22:10 [主窗] 窗内普通',
  ].join('\n'))
  const got = readLiveToday(d, { nowMs })
  assert.ok(got.includes('30 小时前的星'), '★ 豁免 24h、继续注入')
  assert.ok(!got.includes('30 小时前的普通'), '普通行过期不注入')
  assert.ok(got.includes('双空格星'), '多空格 ★ 也认')
  assert.ok(got.includes('窗内普通'))
  // 正好 24h 前 / 24h01m 前
  const dB = path.join(tmp, 'b24')
  fs.mkdirSync(dB, { recursive: true })
  fs.writeFileSync(path.join(dB, 'live.md'), '## 今天的事\n- 12-26 22:20 [主窗] 正好24h\n- 12-26 22:19 [主窗] 24h01m\n')
  assert.ok(readLiveToday(dB, { nowMs }).includes('正好24h'))
  assert.ok(!readLiveToday(dB, { nowMs }).includes('24h01m'))
  // HH:Mx：22:2x→22:20；23:0x→23:00（未来 34 分在 +2h 容忍内）；次日 01:00 超出 +2h
  const dC = path.join(tmp, 'bmi')
  fs.mkdirSync(dC, { recursive: true })
  fs.writeFileSync(path.join(dC, 'live.md'), '## 今天的事\n- 12-27 22:2x [主窗] 分x\n- 12-27 23:0x [主窗] 未来一\n- 12-28 01:00 [主窗] 未来二\n')
  const gC = readLiveToday(dC, { nowMs })
  assert.ok(gC.includes('分x') && gC.includes('未来一') && !gC.includes('未来二'))
  // 跨年：now = 2027-01-01 00:30 CST（2026-12-31T16:30Z），行 12-31 23:50 → 40 分钟前
  const dN = path.join(tmp, 'bnew')
  fs.mkdirSync(dN, { recursive: true })
  fs.writeFileSync(path.join(dN, 'live.md'), '## 今天的事\n- 12-31 23:50 [主窗] 跨年行\n')
  assert.ok(readLiveToday(dN, { nowMs: Date.parse('2026-12-31T16:30:00Z') }).includes('跨年行'))
  // 最多 8 条 ★（保最新）
  const d8 = path.join(tmp, 'star8')
  fs.mkdirSync(d8, { recursive: true })
  const lines8 = ['## 今天的事']
  for (let i = 0; i < 9; i++) lines8.push(`- 12-27 22:0${i} [主窗] ★ 星${i}`)
  fs.writeFileSync(path.join(d8, 'live.md'), lines8.join('\n'))
  const g8 = readLiveToday(d8, { nowMs, maxChars: 4000 })
  assert.ok(g8.includes('★ 星8') && g8.includes('★ 星1') && !g8.includes('★ 星0'), '最多 8 条 ★，保最新')
  // hours:null 不把窗口弄坏（按默认 24h）
  assert.ok(readLiveToday(d, { nowMs, hours: null }).includes('窗内普通'))
})

test('config.life.live：默认与 byWindow 校验（未知键拒）', () => {
  const c1 = loadConfig({ life: { live: { enabled: true, maxChars: 800, days: 1, byWindow: { qq: { maxChars: 1200, days: 1 }, night: { maxChars: 600, days: 3 } } } } })
  assert.equal(c1.warnings.length, 0)
  assert.equal(c1.config.life.live.byWindow.qq.maxChars, 1200)
  const c2 = loadConfig({ life: { live: { hours: 24, byWindow: { main: { maxChars: 800, hours: 24 }, qq: { maxChars: 1200, hours: 24 }, night: { maxChars: 600, hours: 24 } } } } })
  assert.equal(c2.warnings.length, 0)
  assert.equal(c2.config.life.live.byWindow.night.hours, 24)
  assert.throws(() => loadConfig({ life: { live: { byWindow: { qq: { nope: 1 } } } } }))
  assert.throws(() => loadConfig({ life: { live: { hours: 0 } } }))
  // 12-28 小鱼复审：顶层旧 days 兼容（显式 days 且没给 hours → hours = days*24）
  assert.equal(loadConfig({}).config.life.live.hours, 24)
  assert.equal(loadConfig({ life: { live: { days: 2 } } }).config.life.live.hours, 48)
  assert.equal(loadConfig({ life: { live: { days: 2, hours: 12 } } }).config.life.live.hours, 12, '显式 hours 优先')
})

test('拆段清单：SECTION_KEYS 含全部 LIFE_LAYER_KEYS 且不重复', () => {
  for (const k of LIFE_LAYER_KEYS) assert.ok(SECTION_KEYS.includes('life:' + k), k)
  for (const k of ['experience:core', ...EXPERIENCE_PAGE_KEYS, 'experience:index']) assert.ok(SECTION_KEYS.includes(k), k)
  assert.equal(new Set(SECTION_KEYS).size, SECTION_KEYS.length)
})

test('拆段顺序固定：SECTION_ORDER_OFFSETS 覆盖全部 key、不重复、与显示顺序一致', () => {
  const offs = SECTION_KEYS.map((k) => SECTION_ORDER_OFFSETS[k])
  assert.ok(offs.every((n) => typeof n === 'number' && Number.isFinite(n)), '每个 key 都要有固定偏移')
  assert.equal(new Set(offs).size, offs.length)
  for (let i = 1; i < offs.length; i++) assert.ok(offs[i] > offs[i - 1], `顺序 ${SECTION_KEYS[i]}`)
  // 旧会话已提交的值不变（这次重启后 summary 起不该跟着重发）
  assert.equal(SECTION_ORDER_OFFSETS.summary, 17)
  assert.equal(SECTION_ORDER_OFFSETS.previous, 18)
  assert.equal(SECTION_ORDER_OFFSETS.window, 19)
  assert.equal(SECTION_ORDER_OFFSETS.facts, 20)
  assert.equal(SECTION_ORDER_OFFSETS.recalls, 21)
  assert.equal(SECTION_ORDER_OFFSETS['life:recent'], 15)
})

test('experience blocks 边界：只有 index / 旧·待核提示在 page 段 / 空 blocks 走 fallback', () => {
  const d = path.join(tmp, 'exp-edge')
  fs.mkdirSync(path.join(d, 'pages'), { recursive: true })
  fs.writeFileSync(path.join(d, 'INDEX.md'), '# 经验目录\n- 只目录\n')
  const onlyIdx = readExperience({ dir: d, totalChars: 500 })
  assert.ok(onlyIdx)
  assert.equal(onlyIdx.blocks.core, EXPERIENCE_HEADER)
  assert.ok(onlyIdx.blocks.index.includes('只目录'))
  assert.equal(onlyIdx.blocks.pages.length, 0)
  // 旧·待核提示在 page 段
  const d2 = path.join(tmp, 'exp-stale')
  fs.mkdirSync(path.join(d2, 'pages'), { recursive: true })
  fs.writeFileSync(path.join(d2, 'core.md'), '# 核心\n- 一条\n')
  fs.writeFileSync(path.join(d2, 'pages', 'tools.md'), '最后核对：2020-01-01\n工具页 按需摘要\n- 工具一条\n')
  const stale = readExperience({ dir: d2, totalChars: 500, pageChars: 4000 })
  assert.ok(stale.blocks.pages.find((p) => p.key === 'experience:page:tools').text.includes('旧·待核'))
  assert.ok(!stale.blocks.core.includes('旧·待核'))
  // 空 blocks 对象 → fallback 用整段 text 当 experience:core
  const fb = buildBlock({ config: { totalChars: 1800 }, experience: { text: '### 经验（长期注入）\n只有文本', blocks: {} } })
  assert.equal(fb.sections.find((x) => x.key === 'experience:core')?.text, '### 经验（长期注入）\n只有文本')
  // 只有 core 没 index：core 有、index 空
  const onlyCore = readExperience({ dir: d2, totalChars: 500 })
  assert.ok(onlyCore.blocks.core.includes('一条'))
  assert.equal(onlyCore.blocks.index, '')
})

test('buildBlock：活页独立预算、拆段各是各的段', () => {
  const dir = path.join(tmp, 'a')
  const got = readLiveToday(dir, { nowMs })
  const s = { text: 'S'.repeat(300), ts: nowMs, source: 'compaction' }
  const life = { layers: [{ key: 'cover', title: '封面', body: '封面的内容' }, { key: 'today', title: '今天事件（第一层）', body: '今天事件内容' }], totalChars: 5900 }
  const split = buildBlock({ summary: s, config: { totalChars: 1800 }, life, live: got, placeSummary: '窗边流水', notice: '> 提醒一行' })
  const keys = split.sections.map((x) => x.key)
  for (const k of ['main', 'notice', 'live', 'life:head', 'life:cover', 'life:today', 'summary', 'window']) assert.ok(keys.includes(k), k)
  assert.ok(!split.sections.find((x) => x.key === 'life:cover').text.includes('今天事件内容'))
  assert.ok(split.sections.find((x) => x.key === 'live').text.length < 120)
  // 经验层：core / 每个摘要页各一段（全部常驻）/ INDEX 各一段
  const expDir = path.join(tmp, 'exp')
  fs.mkdirSync(path.join(expDir, 'pages'), { recursive: true })
  fs.writeFileSync(path.join(expDir, 'core.md'), '# 核心经验\n- 核心一条\n')
  fs.writeFileSync(path.join(expDir, 'INDEX.md'), '# 经验目录\n- 目录一条\n')
  fs.writeFileSync(path.join(expDir, 'pages', 'tools.md'), '工具页 按需摘要\n- 工具一条\n')
  fs.writeFileSync(path.join(expDir, 'pages', 'work.md'), '做事页 按需摘要\n- 做事一条\n')
  const exp = readExperience({ dir: expDir, totalChars: 800, pageChars: 4000 })
  const bTools = buildBlock({ config: { totalChars: 1800 }, experience: exp })
  const sec = (b, k) => b.sections.find((x) => x.key === k)?.text ?? ''
  assert.ok(sec(bTools, 'experience:core').includes('核心一条'))
  assert.ok(sec(bTools, 'experience:index').includes('目录一条'))
  assert.ok(sec(bTools, 'experience:page:tools').includes('工具一条'))
  assert.ok(sec(bTools, 'experience:page:work').includes('做事一条'), '两个页都常驻，不再按 topic 二选一')
  assert.ok(!sec(bTools, 'experience:core').includes('工具一条'))
  assert.ok(bTools.text.includes('核心一条') && bTools.text.includes('工具一条'))
  // 顺序：core → page → index
  assert.ok(bTools.text.indexOf('核心一条') < bTools.text.indexOf('工具一条'))
  assert.ok(bTools.text.indexOf('工具一条') < bTools.text.indexOf('目录一条'))
  const a = buildBlock({ summary: s, config: { totalChars: 1800 }, live: got })
  const b = buildBlock({ summary: s, config: { totalChars: 1800 }, live: '' })
  const secLen = (blk) => (blk.text.match(/### 会话摘要[\s\S]*?(?=\n### |\n#### |$)/)?.[0]?.length) || 0
  assert.equal(secLen(a), secLen(b))
})

test('ledger：活页新增行自动并进 days-raw「活页（自动并）」，幂等、裁剪不重复并、旧行留底', () => {
  const dataDir = path.join(tmp, 'ledger')
  const life = path.join(dataDir, 'life')
  fs.mkdirSync(path.join(life, 'days-raw'), { recursive: true })
  const liveFile = path.join(life, 'live.md')
  fs.writeFileSync(liveFile, '## 今天的事\n- 12-27 22:22 [主窗] 活页本建好\n- 12-27 22:23 [主窗] 第二条\n## 想法\n- 12-27 22:24 [主窗] 一个念头\n## 原文\n- 12-27 22:25 [主窗] 细节路径\n')
  const cfg = loadConfig({ dataDir, life: { dir: life } }).config
  const diary = path.join(life, 'days-raw', '2026-12-27.md')
  const ledger = createLedger({ dataDir, config: cfg, now: () => Date.UTC(2026, 11, 27, 14, 30) })
  assert.equal(ledger.merge().merged, 4)
  let txt = fs.readFileSync(diary, 'utf8')
  assert.ok(txt.includes('## ' + LIVE_LEDGER_SECTION))
  assert.ok(txt.includes('- [live.md·今天的事] - 12-27 22:22 [主窗] 活页本建好'))
  assert.ok(txt.includes('- [live.md·想法] - 12-27 22:24 [主窗] 一个念头'))
  assert.ok(txt.includes('- [live.md·原文] - 12-27 22:25 [主窗] 细节路径'))
  assert.ok(!txt.includes('## 想法') && !txt.includes('## 原文'))
  assert.equal(ledger.merge().merged, 0)
  fs.writeFileSync(liveFile, '## 今天的事\n- 12-27 22:22 [主窗] 活页本建好\n- 12-27 22:23 [主窗] 第二条\n- 12-27 22:30 [夜游] 新的一条\n## 想法\n- 12-27 22:24 [主窗] 一个念头\n## 原文\n- 12-27 22:25 [主窗] 细节路径\n')
  assert.equal(ledger.merge().merged, 1)
  // 模拟夜游裁掉旧行
  fs.writeFileSync(liveFile, '## 今天的事\n- 12-27 22:30 [夜游] 新的一条\n## 想法\n- 12-27 22:24 [主窗] 一个念头\n## 原文\n- 12-27 22:25 [主窗] 细节路径\n')
  assert.equal(ledger.merge().merged, 0)
  txt = fs.readFileSync(diary, 'utf8')
  assert.ok(txt.includes('22:22') && txt.includes('22:30'))
  // 关掉 live 就不并
  const dataDir2 = path.join(tmp, 'ledger-off')
  const life2 = path.join(dataDir2, 'life')
  fs.mkdirSync(life2, { recursive: true })
  fs.writeFileSync(path.join(life2, 'live.md'), '## 今天的事\n- 12-27 22:22 [主窗] 关了还并吗\n')
  const cfgOff = loadConfig({ dataDir: dataDir2, life: { dir: life2, live: { enabled: false } } }).config
  const off = createLedger({ dataDir: dataDir2, config: cfgOff, now: () => Date.UTC(2026, 11, 27, 14, 30) })
  assert.equal(off.merge().merged, 0)
})

test('ledger：正文流水里提到「## 活页（自动并）」字样时，仍按行首标题新建节', () => {
  const dataDir = path.join(tmp, 'ledger-mention')
  const life = path.join(dataDir, 'life')
  fs.mkdirSync(path.join(life, 'days-raw'), { recursive: true })
  fs.mkdirSync(path.join(life, 'windows'), { recursive: true })
  fs.writeFileSync(path.join(life, 'windows', 'main.md'), '- 22:4x 已改：并进 days-raw 的「## 活页（自动并）」节\n')
  fs.writeFileSync(path.join(life, 'live.md'), '## 今天的事\n- 12-27 22:22 [主窗] 第一条\n')
  const cfg = loadConfig({ dataDir, life: { dir: life, windows: { 's-main': 'main.md' } } }).config
  const ledger = createLedger({ dataDir, config: cfg, now: () => Date.UTC(2026, 11, 27, 14, 30) })
  const diary = path.join(life, 'days-raw', '2026-12-27.md')
  fs.writeFileSync(diary, '# 2026-12-27\n\n## 窗口流水（自动并）\n- [main.md] - 22:4x 已改：并进 days-raw 的「## 活页（自动并）」节\n')
  assert.equal(ledger.merge().merged, 1)
  const txt = fs.readFileSync(diary, 'utf8')
  const headingRe = /^## 活页（自动并）$/m
  assert.ok(headingRe.test(txt), '应新建行首节标题')
  const at = txt.search(headingRe)
  const body = txt.slice(txt.indexOf('\n', at) + 1)
  assert.ok(body.includes('- [live.md·今天的事] - 12-27 22:22 [主窗] 第一条'))
  // 节标题要在流水之外（文件末尾），流水那条行保持原样
  assert.ok(txt.startsWith('# 2026-12-27\n\n## 窗口流水（自动并）\n- [main.md] - 22:4x 已改：并进 days-raw 的「## 活页（自动并）」节\n'))
})

test('ledger：★ 行原样并底；去★改旧行后重读不重复并（12-28 雪月定）', () => {
  const dataDir = path.join(tmp, 'ledger-star')
  const life = path.join(dataDir, 'life')
  fs.mkdirSync(path.join(life, 'days-raw'), { recursive: true })
  const liveFile = path.join(life, 'live.md')
  fs.writeFileSync(liveFile, '## 今天的事\n- 12-27 22:22 [主窗] ★ 给雪月发 QQ\n- 12-27 22:23 [主窗] 普通一条\n')
  const cfg = loadConfig({ dataDir, life: { dir: life } }).config
  const diary = path.join(life, 'days-raw', '2026-12-27.md')
  const ledger = createLedger({ dataDir, config: cfg, now: () => Date.UTC(2026, 11, 27, 14, 30) })
  assert.equal(ledger.merge().merged, 2)
  let txt = fs.readFileSync(diary, 'utf8')
  assert.ok(txt.includes('- [live.md·今天的事] - 12-27 22:22 [主窗] ★ 给雪月发 QQ'), '★ 行原样并')
  // 去 ★（改旧行）→ 前缀指纹变 → 重读；不该多并一份去★版
  fs.writeFileSync(liveFile, '## 今天的事\n- 12-27 22:22 [主窗] 给雪月发 QQ\n- 12-27 22:23 [主窗] 普通一条\n')
  assert.equal(ledger.merge().merged, 0, '去 ★ 不重复并')
  txt = fs.readFileSync(diary, 'utf8')
  assert.equal((txt.match(/给雪月发 QQ/g) || []).length, 1, 'days-raw 里该行只有一份（旧 ★ 版）')
  // 去 ★ 后再新增一行：正常并
  fs.writeFileSync(liveFile, '## 今天的事\n- 12-27 22:22 [主窗] 给雪月发 QQ\n- 12-27 22:23 [主窗] 普通一条\n- 12-27 22:30 [QQ窗] 新的一条\n')
  assert.equal(ledger.merge().merged, 1)
  assert.ok(fs.readFileSync(diary, 'utf8').includes('新的一条'))
})

test('防忘提醒：窗口标签映射 / 今天没写才报 / buildBlock 传 liveHint 才出现', () => {
  assert.equal(liveWindowLabel('main.md'), '主窗')
  assert.equal(liveWindowLabel('qq.md'), 'QQ窗')
  assert.equal(liveWindowLabel('night.md'), '夜游')
  assert.equal(liveWindowLabel('other.md'), '')
  const d = path.join(tmp, 'hint')
  fs.mkdirSync(d, { recursive: true })
  assert.equal(liveWindowMissingToday(d, { label: '主窗', nowMs }), false, '没文件不提示')
  fs.mkdirSync(path.join(d, 'empty'))
  fs.writeFileSync(path.join(d, 'empty', 'live.md'), '# 活页\n\n## 想法\n- 12-27 22:00 [主窗] 没今天的事节\n')
  assert.equal(liveWindowMissingToday(path.join(d, 'empty'), { label: '主窗', nowMs }), false, '没今天的事节不提示')
  assert.equal(liveWindowMissingToday(d, { label: '', nowMs }), false, 'label 空不提示')
  assert.equal(liveWindowLabel('sub/QQ.MD'), 'QQ窗', '带路径大写也认')
  fs.writeFileSync(path.join(d, 'live.md'), [
    '# 活页', '', '## 今天的事',
    '- 12-27 22:22 [主窗] 今天写了',
    '- 12-26 22:22 [夜游] 昨天的',
    '', '## 想法', '- 12-27 22:23 [QQ窗] 想法里的不算',
    '',
  ].join('\n'))
  assert.equal(liveWindowMissingToday(d, { label: '主窗', nowMs }), false, '主窗今天写过')
  assert.equal(liveWindowMissingToday(d, { label: 'QQ窗', nowMs }), true, '想法里的不算今天的事')
  assert.equal(liveWindowMissingToday(d, { label: '夜游', nowMs }), true, '昨天的不算今天')
  // 正文提到 [主窗] 不算主窗写过
  const d3 = path.join(tmp, 'hint-decoy')
  fs.mkdirSync(d3, { recursive: true })
  fs.writeFileSync(path.join(d3, 'live.md'), '## 今天的事\n- 12-27 22:30 [QQ窗] 正文里提到 [主窗] 不算\n')
  assert.equal(liveWindowMissingToday(d3, { label: '主窗', nowMs }), true, '正文里的标签不算')
  assert.equal(liveWindowMissingToday(d3, { label: 'QQ窗', nowMs }), false, 'QQ窗行首结构算')
  // buildBlock：liveHint 有 → live 段带头提示；没 live 行也显示提醒；没有 hint 不出现提醒字样
  const h = buildBlock({ config: { totalChars: 1800 }, live: '', liveHint: '> ⚠ 你（[夜游]）今天还没写' })
  const liveSec = h.sections.find((x) => x.key === 'live')
  assert.ok(liveSec && liveSec.text.includes('今天还没写') && liveSec.text.includes('### 活页·今天的事'))
  const h2 = buildBlock({ config: { totalChars: 1800 }, live: '行', liveHint: '' })
  assert.ok(!h2.sections.find((x) => x.key === 'live').text.includes('今天还没写'))
  // live 与 liveHint 同时非空：提示在 live 行之前
  const h3 = buildBlock({ config: { totalChars: 1800 }, live: '- 12-27 22:22 [主窗] 一行', liveHint: '> ⚠ 你（[夜游]）今天还没写' })
  const sec3 = h3.sections.find((x) => x.key === 'live').text
  assert.ok(sec3.indexOf('今天还没写') >= 0 && sec3.indexOf('今天还没写') < sec3.indexOf('22:22 [主窗]'), '提示在活页行前')
})

test('readLiveWindowLinesToday：只出本窗今天「今天的事」的行（按事压的信号）', () => {
  const dir = path.join(tmp, 'live-lines')
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, 'live.md'), sample)
  assert.deepEqual(readLiveWindowLinesToday(dir, { label: '主窗', nowMs }), ['- 12-27 22:00 [主窗] 测试一条今天 A'])
  assert.deepEqual(readLiveWindowLinesToday(dir, { label: 'QQ窗', nowMs }), ['- 12-27 22:05 [QQ窗] 今天第二条 B'])
  assert.deepEqual(readLiveWindowLinesToday(dir, { label: '夜游', nowMs }), [])
  // 昨天的旧行不算；正文里提到 [主窗] 不算；别的日期不算
  const d2 = path.join(tmp, 'live-lines2')
  fs.mkdirSync(d2, { recursive: true })
  fs.writeFileSync(path.join(d2, 'live.md'), [
    '## 今天的事',
    '- 12-26 23:00 [主窗] 昨天的',
    '- 12-27 22:00 [QQ窗] 正文里说 [主窗] 不算',
    '- 12-27 22:01 [主窗] 新的',
    '## 想法',
    '- 12-27 22:02 [主窗] 想法不算',
    '',
  ].join('\n'))
  assert.deepEqual(readLiveWindowLinesToday(d2, { label: '主窗', nowMs }), ['- 12-27 22:01 [主窗] 新的'])
  assert.deepEqual(readLiveWindowLinesToday(path.join(tmp, 'nope'), { label: '主窗', nowMs }), [])
})

fs.rmSync(tmp, { recursive: true, force: true })
if (failures.length) { console.log('\nSMOKE-LIVE FAIL ' + failures.length + ' / passed ' + passed); process.exit(1) }
console.log('\nSMOKE-LIVE PASS ' + passed + ' tests')
