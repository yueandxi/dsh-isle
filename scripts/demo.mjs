#!/usr/bin/env node
/**
 * 不装 DSH 也能看一遍屿长什么样：
 * 在临时目录建一个 dataDir，写几条示例消息/事实，打印检索结果和注入块。
 * 运行：npm run demo（或 node scripts/demo.mjs）
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createStore } from '../lib/store.js'
import { createFacts } from '../lib/facts.js'
import { createSearch } from '../lib/search.js'
import { loadConfig } from '../lib/config.js'
import { readLife } from '../lib/life.js'
import { readExperience } from '../lib/experience.js'
import { buildBlock } from '../lib/inject.js'

const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(here, '..')
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-isle-demo-'))
const SID = 'session-demo'
const dataDir = path.join(tmp, 'data')
const lifeDir = path.join(dataDir, 'life')
const NOW = Date.UTC(2026, 0, 4, 10, 0, 0)

try {
  fs.cpSync(path.join(root, 'examples', 'life-template'), lifeDir, { recursive: true })
  const cfg = loadConfig({ dataDir }).config
  const now = () => NOW
  const store = createStore({ dir: dataDir })
  store.append([
    { sid: SID, seq: 1, t: NOW - 3600000, role: 'user', kind: 'msg', text: '以后周末早上别吵我，我想睡懒觉；平时泡点茶就行。' },
    { sid: SID, seq: 2, t: NOW - 3500000, role: 'assistant', kind: 'msg', text: '好，我记下了：主人爱喝茶，尤其铁观音。' },
    { sid: SID, seq: 3, t: NOW - 60000, role: 'user', kind: 'msg', text: '你还记得我喜欢喝什么茶吗？' }
  ])
  const facts = createFacts({ dir: dataDir, config: cfg, now })
  facts.addFact(SID, { text: '主人喜欢喝茶，尤其铁观音', tag: 'preference', importance: 60 })
  facts.addFact(SID, { text: '我叫小鲸', tag: 'identity', importance: 80, initial: true })
  facts.addFact(SID, { text: '周末早上别吵主人', tag: 'event', importance: 40 })
  const rows = facts.top(SID, { max: 10, minClarity: cfg.injection.minClarity })
  const search = createSearch({ store, aliases: [['茶', '铁观音']] })
  search.setFacts(rows.map((r) => ({
    id: r.fact.id,
    sid: SID,
    t: r.fact.createdAt,
    text: r.fact.text,
    archived: r.fact.archived,
    to: r.fact.to
  })))
  const hits = search.search('茶', { sid: SID, scope: 'session', limit: 3, now: now() })
  const life = readLife({ dir: lifeDir, person: 'owner' })
  const experience = readExperience({ dir: path.join(lifeDir, 'experience'), totalChars: cfg.life.experience.totalChars })
  const block = buildBlock({
    summary: {
      source: 'compaction',
      ts: NOW - 1800000,
      text: '## 会话摘要\n- 主人让我记着：他喜欢喝茶，周末早上别吵他。'
    },
    facts: rows,
    recalls: hits,
    config: cfg.injection,
    life,
    experience
  })

  console.log('屿演示（临时目录：' + tmp + '）\n')
  console.log('— 外文库：' + store.stats().docs + ' 条（' + store.stats().sessions + ' 个会话）')
  console.log('— 长期事实：' + rows.length + ' 条')
  for (const r of rows) console.log('  [m:' + r.fact.id + '] w=' + r.weight.toFixed(2) + ' ' + r.fact.text)
  console.log('\n— /memory search 茶 命中：' + hits.length + ' 条')
  for (const h of hits) console.log('  [m:' + h.id + '] ' + h.text)
  console.log('\n— 注入系统提示词的记忆段（' + block.text.length + ' 字符）：\n')
  console.log(block.text)
} finally {
  fs.rmSync(tmp, { recursive: true, force: true })
}
