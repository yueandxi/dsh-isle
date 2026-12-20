/**
 * 自我审查（L5）：衰减归档、精确去重、近似合并、悬空引用检查、冲突报告。
 * 只改事实库（sidecar）与审查报告，从不删除 session log。
 */

import path from 'node:path'

import { appendJsonl, monthKey, normalizeText } from './util.js'
import { gramsOf } from './search.js'
import { weightOf } from './weights.js'

/** 两段文本的 bigram/词 Jaccard 相似度。 */
export function similarity(a, b) {
  const ga = gramsOf(normalizeText(a))
  const gb = gramsOf(normalizeText(b))
  if (ga.size === 0 || gb.size === 0) return 0
  let intersection = 0
  for (const gram of ga) if (gb.has(gram)) intersection += 1
  const union = ga.size + gb.size - intersection
  return union === 0 ? 0 : intersection / union
}

/**
 * 审查一个会话的事实库并写报告。
 * @returns {{ before:number, after:number, merged:number, archived:number, dangling:number, conflicts:Array }}
 */
export function reviewSession({ facts, citations, config, sid, dataDir, now = Date.now() } = {}) {
  if (!facts) throw new Error('reviewSession: facts is required')
  if (!config) throw new Error('reviewSession: config is required')
  const key = String(sid ?? '')
  const rows = facts.list(key).map((row) => ({ ...row }))
  const before = rows.filter((row) => !row.archived).length
  let archived = 0
  let merged = 0
  const conflicts = []

  const active = () => rows.filter((row) => !row.archived)

  // 1) 衰减归档：权重跌破阈值只是不再注入，记录仍在。
  for (const row of active()) {
    if (weightOf(row, config.weights, now) < config.weights.archiveThreshold) {
      row.archived = true
      archived += 1
    }
  }

  // 2) 精确去重（规范化后相同）：保留命中更多的一条，累加 hits。
  const exact = new Map()
  for (const row of active()) {
    const norm = normalizeText(row.text)
    if (!norm) continue
    const kept = exact.get(norm)
    if (!kept) {
      exact.set(norm, row)
      continue
    }
    const winner = weightOf(kept, config.weights, now) >= weightOf(row, config.weights, now) ? kept : row
    const loser = winner === kept ? row : kept
    winner.hits = (Number(winner.hits) || 0) + (Number(loser.hits) || 0)
    winner.lastHit = Math.max(Number(winner.lastHit) || 0, Number(loser.lastHit) || 0) || winner.lastHit
    loser.archived = true
    archived += 1
    exact.set(norm, winner)
  }

  // 3) 近似合并：同 tag 且相似度达到阈值。
  const stillActive = active()
  for (let i = 0; i < stillActive.length; i += 1) {
    const left = stillActive[i]
    if (left.archived) continue
    for (let j = i + 1; j < stillActive.length; j += 1) {
      const right = stillActive[j]
      if (right.archived) continue
      if (left.tag !== right.tag) continue
      if (similarity(left.text, right.text) < config.review.mergeSimilarity) continue
      const winner = weightOf(left, config.weights, now) >= weightOf(right, config.weights, now) ? left : right
      const loser = winner === left ? right : left
      winner.hits = (Number(winner.hits) || 0) + (Number(loser.hits) || 0)
      winner.lastHit = Math.max(Number(winner.lastHit) || 0, Number(loser.lastHit) || 0) || winner.lastHit
      loser.archived = true
      merged += 1
      archived += 1
    }
  }

  // 4) 冲突提示：同 tag、相似但不合并的“像是同一件事的不同说法”。
  const remaining = active()
  for (let i = 0; i < remaining.length; i += 1) {
    for (let j = i + 1; j < remaining.length; j += 1) {
      if (remaining[i].tag !== remaining[j].tag) continue
      const sim = similarity(remaining[i].text, remaining[j].text)
      if (sim > 0.5 && sim < config.review.mergeSimilarity) {
        conflicts.push({ a: remaining[i].id, b: remaining[j].id, similarity: Number(sim.toFixed(3)) })
      }
    }
  }

  // 5) 单会话上限：归档权重最低的，直到回到上限内。
  let overflow = active().length - config.facts.maxPerSession
  if (overflow > 0) {
    const ordered = active().sort((a, b) => weightOf(a, config.weights, now) - weightOf(b, config.weights, now))
    for (const row of ordered) {
      if (overflow <= 0) break
      row.archived = true
      overflow -= 1
      archived += 1
    }
  }

  // 6) 悬空引用：引用里出现了事实库已经没有的 id。
  let dangling = 0
  if (citations) {
    const known = new Set(rows.map((row) => row.id))
    const recent = citations.recent({ days: config.review.citationTtlDays, now, sid: key })
    const seen = new Set()
    for (const row of recent) {
      for (const id of row.factIds ?? []) {
        if (!known.has(id)) seen.add(id)
      }
    }
    dangling = seen.size
  }

  facts.replaceAll(key, rows)
  const after = rows.filter((row) => !row.archived).length

  const report = {
    t: now,
    sid: key,
    before,
    after,
    merged,
    archived,
    dangling,
    conflicts
  }
  if (dataDir) {
    try {
      appendJsonl(path.join(dataDir, 'reviews', `${monthKey(now)}.jsonl`), [report])
    } catch {
      // 报告写失败不影响事实库整理；上层仍能拿到返回值。
    }
  }
  return report
}
