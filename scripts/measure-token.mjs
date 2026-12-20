import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const dataDir = process.argv[2] || path.join(process.env.DSH_HOME || path.join(os.homedir(), '.dsh'), 'memory-chain')
const queries = process.argv.slice(3).length ? process.argv.slice(3) : ['记忆', '备份', '人格']

function readJsonl(p) {
  if (!fs.existsSync(p)) return []
  return fs.readFileSync(p, 'utf8').trim().split('\n').map((l) => { try { return JSON.parse(l) } catch { return null } }).filter(Boolean)
}

const eventsDir = path.join(dataDir, 'events')
const events = fs.existsSync(eventsDir)
  ? fs.readdirSync(eventsDir).filter((f) => f.endsWith('.jsonl')).sort().flatMap((f) => readJsonl(path.join(eventsDir, f)))
  : []
const sumDir = path.join(dataDir, 'summaries')
const summaries = []
if (fs.existsSync(sumDir)) {
  for (const f of fs.readdirSync(sumDir)) {
    if (!f.endsWith('.jsonl')) continue
    for (const r of readJsonl(path.join(sumDir, f))) summaries.push(r)
  }
}
summaries.sort((a, b) => (b.ts || 0) - (a.ts || 0))
const latest = summaries[0]
const digestFull = latest ? latest.text : ''
const digest12 = latest ? latest.text.split('\n').slice(0, 12).join('\n') : ''

const MAX_RECALL = 3
const MAX_CHARS = 600
const perQuery = queries.map((q) => {
  const hits = events.filter((r) => typeof r.text === 'string' && r.text.includes(q))
  const picked = hits.slice(-MAX_RECALL)
  const singleChars = picked.reduce((s, r) => s + Math.min(r.text.length, MAX_CHARS), 0)
  const oneChars = hits.length ? Math.min(hits[hits.length - 1].text.length, MAX_CHARS) : 0
  return { q, hits: hits.length, picked: picked.length, singleChars, oneChars }
})

console.log(JSON.stringify({
  dataDir,
  events: events.length,
  summaries: summaries.length,
  latestSource: latest ? latest.source : null,
  digestFullChars: digestFull.length,
  digest12Chars: digest12.length,
  perQuery
}, null, 1))
