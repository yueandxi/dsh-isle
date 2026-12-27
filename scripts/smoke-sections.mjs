/**
 * 系统提示按层拆段（DSH 0.4 in-history）单测：SECTION_KEYS / SECTION_ORDER_OFFSETS、buildBlock.sections、
 * 经验层 core/page/index 拆、ledger 节标题行首匹配。
 * 运行：node scripts/smoke-sections.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { LIFE_LAYER_KEYS } from '../lib/life.js'
import { buildBlock } from '../lib/inject.js'
import { loadConfig } from '../lib/config.js'
import { readExperience, EXPERIENCE_HEADER } from '../lib/experience.js'
import { createLedger } from '../lib/ledger.js'
import { SECTION_KEYS, SECTION_ORDER_OFFSETS } from '../lib/runtime.js'

let passed = 0
const failures = []
function test(name, fn) {
  try { fn(); passed += 1; console.log('PASS ' + name) } catch (e) { failures.push({ name, error: e }); console.log('FAIL ' + name + ' — ' + (e?.message ?? e)) }
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-isle-sections-'))
const nowMs = Date.parse('2026-12-27T14:20:00Z') // 北京时间 12-27 22:20

test('拆段清单：SECTION_KEYS 含全部生活层 + 经验三段、不含 live、不重复', () => {
  for (const k of LIFE_LAYER_KEYS) assert.ok(SECTION_KEYS.includes('life:' + k), k)
  for (const k of ['experience:core', 'experience:page', 'experience:index']) assert.ok(SECTION_KEYS.includes(k), k)
  assert.ok(!SECTION_KEYS.includes('live'))
  assert.equal(new Set(SECTION_KEYS).size, SECTION_KEYS.length)
})

test('拆段顺序固定：SECTION_ORDER_OFFSETS 覆盖全部 key、不重复、与显示顺序一致', () => {
  const offs = SECTION_KEYS.map((k) => SECTION_ORDER_OFFSETS[k])
  assert.ok(offs.every((n) => typeof n === 'number' && Number.isFinite(n)), '每个 key 都要有固定偏移')
  assert.equal(new Set(offs).size, offs.length)
  for (let i = 1; i < offs.length; i++) assert.ok(offs[i] > offs[i - 1], `顺序 ${SECTION_KEYS[i]}`)
})

test('experience blocks：core/page/index 拆段 + 换话题只换 page 段', () => {
  const dir = path.join(tmp, 'exp')
  fs.mkdirSync(path.join(dir, 'pages'), { recursive: true })
  fs.writeFileSync(path.join(dir, 'core.md'), '# 核心经验\n- 核心一条\n')
  fs.writeFileSync(path.join(dir, 'INDEX.md'), '# 经验目录\n- 目录一条\n')
  fs.writeFileSync(path.join(dir, 'pages', 'tools.md'), '工具页 按需摘要\n- 工具一条\n')
  fs.writeFileSync(path.join(dir, 'pages', 'work.md'), '做事页 按需摘要\n- 做事一条\n')
  const expTools = readExperience({ dir, totalChars: 800, topic: 'tools' })
  const expWork = readExperience({ dir, totalChars: 800, topic: 'work' })
  const expNone = readExperience({ dir, totalChars: 800 })
  const bTools = buildBlock({ config: { totalChars: 1800 }, experience: expTools })
  const bWork = buildBlock({ config: { totalChars: 1800 }, experience: expWork })
  const bNone = buildBlock({ config: { totalChars: 1800 }, experience: expNone })
  const sec = (b, k) => b.sections.find((x) => x.key === k)?.text ?? ''
  assert.ok(sec(bTools, 'experience:core').includes('核心一条'))
  assert.ok(sec(bTools, 'experience:index').includes('目录一条'))
  assert.ok(sec(bTools, 'experience:page').includes('工具一条'))
  assert.ok(!sec(bTools, 'experience:core').includes('工具一条'))
  assert.equal(sec(bWork, 'experience:core'), sec(bTools, 'experience:core'), '换话题不动 core')
  assert.equal(sec(bWork, 'experience:index'), sec(bTools, 'experience:index'), '换话题不动 index')
  assert.ok(sec(bWork, 'experience:page').includes('做事一条'))
  assert.equal(sec(bNone, 'experience:page'), '', '没 topic 就没有按需页段')
  assert.ok(bTools.text.includes('核心一条') && bTools.text.includes('工具一条'))
  assert.ok(bTools.text.indexOf('核心一条') < bTools.text.indexOf('工具一条'))
  assert.ok(bTools.text.indexOf('工具一条') < bTools.text.indexOf('目录一条'))
})

test('experience blocks 边界：只有 index / 旧·待核提示在 page 段 / 空 blocks 走 fallback', () => {
  const d = path.join(tmp, 'exp-edge')
  fs.mkdirSync(path.join(d, 'pages'), { recursive: true })
  fs.writeFileSync(path.join(d, 'INDEX.md'), '# 经验目录\n- 只目录\n')
  const onlyIdx = readExperience({ dir: d, totalChars: 500 })
  assert.ok(onlyIdx)
  assert.equal(onlyIdx.blocks.core, EXPERIENCE_HEADER)
  assert.ok(onlyIdx.blocks.index.includes('只目录'))
  assert.equal(onlyIdx.blocks.page, '')
  const d2 = path.join(tmp, 'exp-stale')
  fs.mkdirSync(path.join(d2, 'pages'), { recursive: true })
  fs.writeFileSync(path.join(d2, 'core.md'), '# 核心\n- 一条\n')
  fs.writeFileSync(path.join(d2, 'pages', 'tools.md'), '最后核对：2020-01-01\n工具页 按需摘要\n- 工具一条\n')
  const stale = readExperience({ dir: d2, totalChars: 500, topic: 'tools' })
  assert.ok(stale.blocks.page.includes('旧·待核'))
  assert.ok(!stale.blocks.core.includes('旧·待核'))
  const fb = buildBlock({ config: { totalChars: 1800 }, experience: { text: '### 经验（长期注入）\n只有文本', blocks: {} } })
  assert.equal(fb.sections.find((x) => x.key === 'experience:core')?.text, '### 经验（长期注入）\n只有文本')
  const onlyCore = readExperience({ dir: d2, totalChars: 500 })
  assert.ok(onlyCore.blocks.core.includes('一条'))
  assert.equal(onlyCore.blocks.index, '')
})

test('buildBlock：生活层按层拆段、摘要/本窗/提醒各自一段，text 仍是完整拼接', () => {
  const life = { layers: [{ key: 'cover', title: '封面', body: '封面的内容' }, { key: 'today', title: '今天事件（第一层）', body: '今天事件内容' }], totalChars: 5900 }
  const s = { text: 'S'.repeat(300), ts: nowMs, source: 'compaction' }
  const b = buildBlock({ summary: s, config: { totalChars: 1800 }, life, placeSummary: '窗边流水', notice: '> 提醒一行', resurface: '想起：旧话' })
  const keys = b.sections.map((x) => x.key)
  for (const k of ['main', 'notice', 'resurface', 'life:head', 'life:cover', 'life:today', 'summary', 'window']) assert.ok(keys.includes(k), k)
  assert.ok(!keys.includes('live'))
  assert.ok(!b.sections.find((x) => x.key === 'life:cover').text.includes('今天事件内容'))
  assert.ok(b.text.includes('封面的内容') && b.text.includes('今天事件内容') && b.text.includes('> 提醒一行'))
  for (const k of keys) assert.ok(SECTION_KEYS.includes(k), '未知段 ' + k)
  const empty = buildBlock({ config: { totalChars: 1800 } })
  assert.deepEqual(empty.sections.map((x) => x.key), ['main'])
  const noticeOnly = buildBlock({ config: { totalChars: 1800 }, notice: '> 提醒' })
  assert.deepEqual(noticeOnly.sections.map((x) => x.key), ['main', 'notice'])
})

test('ledger：标题只认行首整行（正文提到 ## 窗口流水（自动并）不算节标题）', () => {
  const dataDir = path.join(tmp, 'ledger')
  const life = path.join(dataDir, 'life')
  fs.mkdirSync(path.join(life, 'windows'), { recursive: true })
  fs.mkdirSync(path.join(life, 'days-raw'), { recursive: true })
  const mainFile = path.join(life, 'windows', 'main.md')
  fs.writeFileSync(mainFile, '- 10:00 第一条\n')
  const cfg = loadConfig({ dataDir, life: { dir: life, windows: { 's-main': 'main.md' } } }).config
  const ledger = createLedger({ dataDir, config: cfg, now: () => Date.UTC(2026, 11, 27, 14, 30) })
  assert.equal(ledger.merge().merged, 0) // 首次只记基线
  const diary = path.join(life, 'days-raw', '2026-12-27.md')
  fs.writeFileSync(diary, '# 2026-12-27\n\n## 笔记\n这句正文里提到 `## 窗口流水（自动并）` 这串字\n')
  fs.appendFileSync(mainFile, '- 10:05 第二条\n')
  assert.equal(ledger.merge().merged, 1)
  const txt = fs.readFileSync(diary, 'utf8')
  const headingRe = /^## 窗口流水（自动并）$/m
  assert.ok(headingRe.test(txt), '应新建行首节标题')
  const at = txt.search(headingRe)
  assert.ok(txt.indexOf('- [main.md] - 10:05 第二条') > at, '新行应在新节里')
  assert.ok(txt.includes('## 笔记\n这句正文里提到'), '原文里的引用保持原样')
  // 第二次 merge 追加到已有的行首节里（不新建第二个节）
  fs.appendFileSync(mainFile, '- 10:10 第三条\n')
  assert.equal(ledger.merge().merged, 1)
  const txt2 = fs.readFileSync(diary, 'utf8')
  assert.equal(txt2.split('\n').filter((l) => l === '## 窗口流水（自动并）').length, 1)
  assert.ok(txt2.includes('- [main.md] - 10:10 第三条'))
})

fs.rmSync(tmp, { recursive: true, force: true })
if (failures.length) { console.log('\nSMOKE-SECTIONS FAIL ' + failures.length + ' / passed ' + passed); process.exit(1) }
console.log('\nSMOKE-SECTIONS PASS ' + passed + ' tests')
