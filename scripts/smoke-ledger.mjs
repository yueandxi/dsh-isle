/**
 * 自动并本子单测：基线（不并历史）、游标增量、按天、幂等、没窗口不并、auto 关、空节位置、变短记基线。
 * 运行：node scripts/smoke-ledger.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { loadConfig } from '../lib/config.js'
import { createLedger, LEDGER_SECTION } from '../lib/ledger.js'

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-isle-ledger-'))
let passed = 0
const failures = []
function test(name, fn) {
  try { fn(); passed += 1; console.log('PASS ' + name) } catch (e) { failures.push({ name, error: e }); console.log('FAIL ' + name + ': ' + (e?.message ?? e)) }
}

function setup(name, extra = {}) {
  const dataDir = path.join(TMP, name)
  fs.mkdirSync(path.join(dataDir, 'life', 'windows'), { recursive: true })
  fs.mkdirSync(path.join(dataDir, 'life', 'days-raw'), { recursive: true })
  const cfg = loadConfig({ dataDir, life: { dir: path.join(dataDir, 'life'), windows: { 's-main': 'main.md', 's-qq': 'qq.md' } }, ...extra }).config
  return { dataDir, cfg, now: () => Date.UTC(2026, 11, 23, 10, 30), diary: path.join(dataDir, 'life', 'days-raw', '2026-12-23.md') }
}

test('首次见到已有本子只记基线（不并历史）；之后增量并进当天日记，带来源；重复 merge 不重复', () => {
  const { dataDir, cfg, now, diary } = setup('a')
  const wf = path.join(dataDir, 'life', 'windows', 'qq.md')
  fs.writeFileSync(wf, '# qq 本子\n- 历史旧行\n')
  const l = createLedger({ dataDir, config: cfg, now })
  assert.equal(l.merge().merged, 0) // 基线：历史不灌进当天日记
  fs.appendFileSync(wf, '- 15:0x 群里问了模型\n')
  assert.equal(l.merge().merged, 1)
  let txt = fs.readFileSync(diary, 'utf8')
  assert.ok(txt.includes('## ' + LEDGER_SECTION))
  assert.ok(txt.includes('- [qq.md] - 15:0x 群里问了模型'))
  assert.ok(!txt.includes('历史旧行'))
  assert.equal(l.merge().merged, 0) // 幂等
  fs.appendFileSync(wf, '- 16:0x 又一条\n')
  assert.equal(l.merge().merged, 1)
  txt = fs.readFileSync(diary, 'utf8')
  assert.ok(txt.includes('- [qq.md] - 16:0x 又一条'))
  assert.equal(txt.split('15:0x 群里问了模型').length - 1, 1)
})

test('写到一半的行不并，等下一行写完', () => {
  const { dataDir, cfg, now } = setup('b')
  const wf = path.join(dataDir, 'life', 'windows', 'qq.md')
  fs.writeFileSync(wf, '')
  const l = createLedger({ dataDir, config: cfg, now })
  l.merge() // 基线（空文件）
  fs.appendFileSync(wf, '- 半行没有换行')
  assert.equal(l.merge().merged, 0)
  fs.appendFileSync(wf, '\n')
  assert.equal(l.merge().merged, 1)
})

test('已有日记（含第一层）时插入到窗口流水节，不动别的节', () => {
  const { dataDir, cfg, now, diary } = setup('c')
  fs.writeFileSync(diary, '# 2026-12-23\n\n## 今天事件（第一层）\n\n- 正事\n\n## 细节\n\n- 别的\n')
  const wf = path.join(dataDir, 'life', 'windows', 'qq.md')
  fs.writeFileSync(wf, '')
  createLedger({ dataDir, config: cfg, now }).merge()
  fs.appendFileSync(wf, '- 群里一句\n')
  createLedger({ dataDir, config: cfg, now }).merge()
  const txt = fs.readFileSync(diary, 'utf8')
  assert.ok(txt.includes('## 今天事件（第一层）\n\n- 正事'))
  assert.ok(txt.includes('## 细节\n\n- 别的'))
  assert.ok(txt.includes('## ' + LEDGER_SECTION))
  assert.ok(txt.includes('- [qq.md] - 群里一句'))
})

test('空节（节后紧跟下一节）时新行插在该节里，不跑到文件末尾', () => {
  const { dataDir, cfg, now, diary } = setup('c2')
  fs.writeFileSync(diary, '# 2026-12-23\n\n## ' + LEDGER_SECTION + '\n## 细节\n\n- 别的\n')
  const wf = path.join(dataDir, 'life', 'windows', 'qq.md')
  fs.writeFileSync(wf, '')
  createLedger({ dataDir, config: cfg, now }).merge()
  fs.appendFileSync(wf, '- 新行\n')
  createLedger({ dataDir, config: cfg, now }).merge()
  const txt = fs.readFileSync(diary, 'utf8')
  const a = txt.indexOf('- [qq.md] - 新行')
  const b = txt.indexOf('## 细节')
  assert.ok(a >= 0 && b >= 0 && a < b, '应插在窗口流水节内、细节节之前')
})

test('单窗口（没配 windows）不并；ledger.auto=false 不并', () => {
  const d1 = path.join(TMP, 'd1'); fs.mkdirSync(d1, { recursive: true })
  const c1 = loadConfig({}).config
  assert.equal(createLedger({ dataDir: d1, config: c1, now: () => Date.now() }).merge().merged, 0)
  const { dataDir, diary } = setup('d2')
  const wf = path.join(dataDir, 'life', 'windows', 'qq.md')
  fs.writeFileSync(wf, '')
  const c2 = loadConfig({ dataDir, life: { dir: path.join(dataDir, 'life'), windows: { 's-qq': 'qq.md' } }, ledger: { auto: false } }).config
  const l = createLedger({ dataDir, config: c2, now: () => Date.UTC(2026, 11, 23, 10, 30) })
  l.merge()
  fs.appendFileSync(wf, '- 一条\n')
  assert.equal(l.merge().merged, 0)
  assert.ok(!fs.existsSync(diary))
})

test('文件变短/被重写：从头读但按行去重——旧行不重复、新行不丢', () => {
  const { dataDir, cfg, now, diary } = setup('e')
  const wf = path.join(dataDir, 'life', 'windows', 'qq.md')
  fs.writeFileSync(wf, '')
  const l = createLedger({ dataDir, config: cfg, now })
  l.merge()
  fs.appendFileSync(wf, '- 第一段\n')
  assert.equal(l.merge().merged, 1)
  fs.writeFileSync(wf, '- 新\n') // 变短重写
  assert.equal(l.merge().merged, 1) // 新行并进来
  let txt = fs.readFileSync(diary, 'utf8')
  assert.ok(txt.includes('- [qq.md] - 新'))
  assert.equal(txt.split('- [qq.md] - 第一段').length - 1, 1, '旧行不重复')
  fs.appendFileSync(wf, '- 新后面\n')
  assert.equal(l.merge().merged, 1)
  assert.ok(fs.readFileSync(diary, 'utf8').includes('- [qq.md] - 新后面'))
  // 被清空：清掉基线；再写新行照并
  fs.writeFileSync(wf, '')
  l.merge()
  fs.appendFileSync(wf, '- 清空后\n')
  assert.equal(l.merge().merged, 1)
  txt = fs.readFileSync(diary, 'utf8')
  assert.ok(txt.includes('- [qq.md] - 清空后'))
})

test('标题在文件末尾且没有换行时也能正着插进去', () => {
  const { dataDir, cfg, now, diary } = setup('f')
  fs.writeFileSync(diary, '# 2026-12-23\n\n## ' + LEDGER_SECTION)
  const wf = path.join(dataDir, 'life', 'windows', 'qq.md')
  fs.writeFileSync(wf, '')
  createLedger({ dataDir, config: cfg, now }).merge()
  fs.appendFileSync(wf, '- 一行\n')
  createLedger({ dataDir, config: cfg, now }).merge()
  const txt = fs.readFileSync(diary, 'utf8')
  const h = txt.indexOf('## ' + LEDGER_SECTION)
  const a = txt.indexOf('- [qq.md] - 一行')
  assert.ok(h >= 0 && a > h, '行应在标题之后')
})

test('空文件后写长行：从 0 读，不截断', () => {
  const { dataDir, cfg, now, diary } = setup('g')
  const wf = path.join(dataDir, 'life', 'windows', 'qq.md')
  fs.writeFileSync(wf, '- 旧的\n')
  const l = createLedger({ dataDir, config: cfg, now })
  l.merge() // 基线
  fs.appendFileSync(wf, '- 先并一行\n')
  assert.equal(l.merge().merged, 1)
  fs.writeFileSync(wf, '') // 清空
  assert.equal(l.merge().merged, 0)
  fs.appendFileSync(wf, '- 清空后这一行很长很长\n')
  assert.equal(l.merge().merged, 1)
  const txt = fs.readFileSync(diary, 'utf8')
  assert.ok(txt.includes('- [qq.md] - 清空后这一行很长很长'), '长行应完整并出')
})

test('等长/更长重写（前缀指纹对不上）→ 从头读，不截断新内容', () => {
  const { dataDir, cfg, now, diary } = setup('h')
  const wf = path.join(dataDir, 'life', 'windows', 'qq.md')
  fs.writeFileSync(wf, '- 第一段\n')
  const l = createLedger({ dataDir, config: cfg, now })
  l.merge() // 基线
  fs.appendFileSync(wf, '- 旧行\n')
  assert.equal(l.merge().merged, 1)
  fs.writeFileSync(wf, '- 完全不同的新内容\n') // 更长（不短）
  assert.equal(l.merge().merged, 1)
  const txt = fs.readFileSync(diary, 'utf8')
  assert.ok(txt.includes('- [qq.md] - 完全不同的新内容'), '整行应在，不能从中间截')
  assert.equal(txt.split('- [qq.md] - 旧行').length - 1, 1, '旧行不重复')
})

test('正常追加里的重复行照并（不去重）', () => {
  const { dataDir, cfg, now, diary } = setup('i')
  const wf = path.join(dataDir, 'life', 'windows', 'qq.md')
  fs.writeFileSync(wf, '')
  const l = createLedger({ dataDir, config: cfg, now })
  l.merge()
  fs.appendFileSync(wf, '- 嗯\n- 嗯\n')
  assert.equal(l.merge().merged, 2)
  const txt = fs.readFileSync(diary, 'utf8')
  assert.equal(txt.split('- [qq.md] - 嗯').length - 1, 2)
})

test('跨天重写：昨天 days-raw 已并过的旧行，今天重读不再重复灌进今天原文', () => {
  const { dataDir, cfg } = setup('j')
  // 第一天（12-23）并进 yesterday 原文
  const wf = path.join(dataDir, 'life', 'windows', 'qq.md')
  fs.writeFileSync(wf, '')
  const l1 = createLedger({ dataDir, config: cfg, now: () => Date.UTC(2026, 11, 23, 10, 30) })
  l1.merge()
  fs.appendFileSync(wf, '- 昨天的一条\n')
  assert.equal(l1.merge().merged, 1)
  const d1 = path.join(dataDir, 'life', 'days-raw', '2026-12-23.md')
  assert.ok(fs.readFileSync(d1, 'utf8').includes('- [qq.md] - 昨天的一条'))
  // 第二天（12-24）本子被重写：变短 + 顺序变（前缀对不上 → 真 reread）
  const l2 = createLedger({ dataDir, config: cfg, now: () => Date.UTC(2026, 11, 24, 10, 30) })
  fs.writeFileSync(wf, '- 今天的新行\n- 昨天的一条\n')
  const r = l2.merge()
  const d2 = path.join(dataDir, 'life', 'days-raw', '2026-12-24.md')
  const txt = fs.readFileSync(d2, 'utf8')
  assert.equal(r.merged, 1)
  assert.ok(txt.includes('- [qq.md] - 今天的新行'))
  assert.ok(!txt.includes('- [qq.md] - 昨天的一条'), '昨天的旧行不能再灌进今天的原文（跨天去重）')
})

test('重读时过滤本子头注行（来源/规则/汇总/格式不并）', () => {
  const { dataDir, cfg, diary } = setup('k')
  const wf = path.join(dataDir, 'life', 'windows', 'qq.md')
  fs.writeFileSync(wf, '- 旧一条\n')
  const l = createLedger({ dataDir, config: cfg, now: () => Date.UTC(2026, 11, 23, 10, 30) })
  l.merge()
  fs.appendFileSync(wf, '# 本子\n- 来源：主窗口\n- 规则：只写这一本\n- 汇总：主窗口并进日记\n- 格式：`- MM-DD HH:MM`\n- 正文一条\n')
  assert.equal(l.merge().merged, 1)
  const txt = fs.readFileSync(diary, 'utf8')
  assert.ok(txt.includes('- [qq.md] - 正文一条'))
  assert.ok(!txt.includes('来源：主窗口') && !txt.includes('规则：只写这一本') && !txt.includes('汇总：主窗口'))
})

console.log('-'.repeat(60))
if (failures.length) {
  for (const f of failures) console.error('[FAIL] ' + f.name + '\n' + (f.error?.stack ?? f.error))
  process.exit(1)
}
console.log(`SMOKE-LEDGER PASS ${passed} tests`)
