/**
 * 引用台账（L3 的审计面）：每次把记忆注入系统提示词，都记下引用了哪些事实/原文。
 * 只追加；自审查读取最近窗口做悬空引用检查。
 */

import fs from 'node:fs'
import path from 'node:path'

import { appendJsonl, monthKey, readJsonl } from './util.js'

export function createCitations({ dir } = {}) {
  if (!dir) throw new Error('createCitations: dir is required')
  const root = path.join(dir, 'citations')

  function record({ sid, factIds = [], docIds = [], pressure, t } = {}) {
    if (factIds.length === 0 && docIds.length === 0) return null
    const row = {
      t: Number.isFinite(t) ? t : Date.now(),
      sid: String(sid ?? ''),
      factIds: factIds.slice(0, 100),
      docIds: docIds.slice(0, 100),
      ...(pressure === undefined ? {} : { pressure })
    }
    appendJsonl(path.join(root, `${monthKey(row.t)}.jsonl`), [row])
    return row
  }

  /** 最近 N 天引用（默认 30 天）。 */
  function recent({ days = 30, now = Date.now(), sid } = {}) {
    const out = []
    const from = now - days * 86400000
    let files = []
    try {
      files = fs.readdirSync(root).filter((name) => name.endsWith('.jsonl')).sort()
    } catch {
      return out
    }
    for (const name of files) {
      for (const row of readJsonl(path.join(root, name))) {
        if (!Number.isFinite(row.t) || row.t < from) continue
        if (sid !== undefined && row.sid !== String(sid)) continue
        out.push(row)
      }
    }
    return out
  }

  return { record, recent, root }
}
