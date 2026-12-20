/**
 * 外文库（L1）：append-only 原文库。
 *
 * 设计：
 *  - 按月分片 events/YYYY-MM.jsonl，只追加、不修改（保留期清理需要显式调用 prune）；
 *  - id 取 `<sessionId>:<seq>`，同一事件重复采集会被静默跳过；
 *  - v2：同会话短窗口内相同文本也跳过（重复粘贴、流式回声）；
 *  - 启动时扫描分片重建去重集合，坏行跳过；
 *  - 单进程单写者：同步 append，避免并发交错。
 */

import fs from 'node:fs'
import path from 'node:path'

import { appendJsonl, clampText, monthKey, normalizeText, readJsonl, uid } from './util.js'
import { planPruneShards } from './capacity.js'

export const STORE_VERSION = 2

export function createStore({ dir, maxTextChars = 4000, dedupeWindowMs = 0 } = {}) {
  if (!dir) throw new Error('createStore: dir is required')
  const root = path.join(dir, 'events')
  fs.mkdirSync(root, { recursive: true })

  const seen = new Set()
  const recent = []
  let docsCache = null
  let version = 0

  function shardFiles() {
    try {
      return fs
        .readdirSync(root)
        .filter((name) => name.endsWith('.jsonl'))
        .sort()
        .map((name) => path.join(root, name))
    } catch {
      return []
    }
  }

  function normalize(record) {
    const sid = record.sid === undefined || record.sid === null ? null : String(record.sid)
    const seq = Number.isFinite(record.seq) ? record.seq : null
    const t = Number.isFinite(record.t) ? record.t : Date.now()
    const { text, trunc } = clampText(record.text, maxTextChars)
    const id = typeof record.id === 'string' && record.id
      ? record.id
      : sid !== null && seq !== null
        ? `${sid}:${seq}`
        : uid('ev')
    const meta = record.meta && typeof record.meta === 'object' ? record.meta : undefined
    return {
      id,
      v: STORE_VERSION,
      sid,
      seq,
      t,
      role: record.role === undefined || record.role === null ? null : String(record.role),
      kind: typeof record.kind === 'string' && record.kind ? record.kind : 'msg',
      text,
      ...(meta === undefined ? {} : { meta }),
      ...(trunc || record.trunc ? { trunc: true } : {})
    }
  }

  function loadAll() {
    if (docsCache) return docsCache
    const docs = []
    for (const file of shardFiles()) {
      for (const record of readJsonl(file)) {
        if (record && typeof record.id === 'string' && record.id) seen.add(record.id)
        docs.push(record)
      }
    }
    docsCache = docs
    return docs
  }

  loadAll()

  /** 短窗口重复文本：同会话、规范化后相同、时间差在窗口内。 */
  function isRecentDuplicate(doc) {
    if (!dedupeWindowMs || dedupeWindowMs <= 0 || !doc.sid) return false
    const norm = normalizeText(doc.text)
    if (!norm) return false
    for (let i = recent.length - 1; i >= 0; i -= 1) {
      const row = recent[i]
      if (Math.abs(Number(doc.t) - Number(row.t)) > dedupeWindowMs) break
      if (row.sid === doc.sid && row.norm === norm) return true
    }
    return false
  }

  /**
   * 批量追加；已存在的 id 或窗口内重复文本跳过。
   * @returns {{ added: number, skipped: number, byShard: Record<string, number> }}
   */
  function append(records) {
    loadAll()
    const fresh = []
    let skipped = 0
    for (const record of records ?? []) {
      if (!record) continue
      if (typeof record.text !== 'string' || record.text.trim().length === 0) {
        skipped += 1
        continue
      }
      const normalized = normalize(record)
      if (seen.has(normalized.id) || isRecentDuplicate(normalized)) {
        skipped += 1
        continue
      }
      seen.add(normalized.id)
      recent.push({ sid: normalized.sid, t: normalized.t, norm: normalizeText(normalized.text) })
      if (recent.length > 400) recent.splice(0, recent.length - 400)
      fresh.push(normalized)
    }
    if (fresh.length === 0) return { added: 0, skipped, byShard: {} }

    const byShard = new Map()
    for (const record of fresh) {
      const shard = monthKey(record.t)
      if (!byShard.has(shard)) byShard.set(shard, [])
      byShard.get(shard).push(record)
    }

    const counts = {}
    for (const [shard, recordsInShard] of byShard) {
      appendJsonl(path.join(root, `${shard}.jsonl`), recordsInShard)
      counts[shard] = recordsInShard.length
      docsCache.push(...recordsInShard)
    }
    version += 1
    return { added: fresh.length, skipped, byShard: counts }
  }

  function docs() {
    return loadAll()
  }

  function docsFor(sid) {
    const key = String(sid ?? '')
    if (!key) return []
    return loadAll().filter((doc) => doc.sid === key)
  }

  /** 保留期清理：删除最旧分片（当前月与上月永不删除）。 */
  function prune({ keepMonths = 12, now = Date.now(), dryRun = false } = {}) {
    let names = []
    try {
      names = fs.readdirSync(root).filter((name) => name.endsWith('.jsonl'))
    } catch {
      return []
    }
    const victims = planPruneShards(names, { keepMonths, now })
    if (victims.length === 0) return []
    if (!dryRun) {
      for (const name of victims) {
        try {
          fs.rmSync(path.join(root, name), { force: true })
        } catch {
          // 删不掉的分片下次再试，不影响主流程。
        }
      }
      reload()
    }
    return victims
  }

  function stats() {
    const all = loadAll()
    const sessions = new Set()
    let bytes = 0
    for (const doc of all) {
      if (doc.sid) sessions.add(doc.sid)
      bytes += Buffer.byteLength(String(doc.text ?? ''), 'utf8')
    }
    return {
      docs: all.length,
      sessions: sessions.size,
      shards: shardFiles().length,
      bytes,
      version
    }
  }

  function reload() {
    seen.clear()
    recent.length = 0
    docsCache = null
    loadAll()
    version += 1
  }

  return {
    root,
    append,
    docs,
    docsFor,
    prune,
    stats,
    get version() {
      return version
    },
    reload
  }
}
