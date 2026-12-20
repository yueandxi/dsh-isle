/**
 * 会话摘要（L2）：复用 DSH 压缩写下的检查点，并在闲置整理时补滚动 digest。
 * 摘要只存 sidecar，不写 session log。
 */

import fs from 'node:fs'
import path from 'node:path'

import { appendJsonl, firstLine, readJsonl, sidSafe, textOfBlocks, uid } from './util.js'

export function createSummaries({ dir } = {}) {
  if (!dir) throw new Error('createSummaries: dir is required')
  const root = path.join(dir, 'summaries')

  const fileOf = (sid) => path.join(root, `${sidSafe(sid)}.jsonl`)

  function list(sid) {
    return readJsonl(fileOf(String(sid ?? '')))
  }

  function latest(sid) {
    const rows = list(sid)
    return rows.length ? rows[rows.length - 1] : null
  }

  /** 最近一个「别的会话」的摘要，用于新会话开头接上上次。 */
  function latestOther(sid, { source = 'digest' } = {}) {
    const key = String(sid ?? '')
    let names = []
    try {
      names = fs.readdirSync(root)
    } catch {
      return null
    }
    let best = null
    for (const name of names) {
      if (!name.endsWith('.jsonl')) continue
      const rows = readJsonl(path.join(root, name))
      const row = rows.length ? rows[rows.length - 1] : null
      if (!row || row.sid === key || row.source !== source) continue
      if (!best || (row.ts ?? 0) > (best.ts ?? 0)) best = row
    }
    return best
  }

  function appendRecord(sid, record) {
    const key = String(sid ?? '')
    const row = {
      id: uid('sum'),
      v: 1,
      sid: key,
      ts: Number.isFinite(record.ts) ? record.ts : Date.now(),
      source: record.source === 'compaction' ? 'compaction' : 'digest',
      text: String(record.text ?? '').slice(0, 8000),
      ...(record.shadowedSeqRange === undefined ? {} : { shadowedSeqRange: record.shadowedSeqRange }),
      ...(record.provider === undefined ? {} : { provider: record.provider }),
      ...(record.model === undefined ? {} : { model: record.model })
    }
    appendJsonl(fileOf(key), [row])
    return row
  }

  /** 从 session/event 的 compaction/summary 事件里提取摘要文本。 */
  function captureCompaction(sid, event) {
    const data = event?.data
    if (!data || !Array.isArray(data.summary)) return null
    const text = textOfBlocks(data.summary)
    if (!text.trim()) return null
    return appendRecord(sid, {
      ts: Number.isFinite(event.time) ? event.time : Date.now(),
      source: 'compaction',
      text,
      shadowedSeqRange: {
        start: data.shadowedRange?.start ?? null,
        end: data.shadowedRange?.end ?? null
      },
      provider: typeof data.provider === 'string' ? data.provider : undefined,
      model: typeof data.model === 'string' ? data.model : undefined
    })
  }

  /**
   * 滚动 digest：最近若干条用户诉求 + 最后一条助手回复。
   * 没有模型摘要时的回退，标注为 digest，不与模型摘要混淆。
   */
  function buildDigest({ docs = [], sid = '', maxTurns = 8 } = {}) {
    const scoped = docs.filter((doc) => doc.sid === sid && (doc.role === 'user' || doc.role === 'assistant'))
    if (scoped.length === 0) return null
    const users = scoped.filter((doc) => doc.role === 'user').slice(-maxTurns)
    const lastAssistant = [...scoped].reverse().find((doc) => doc.role === 'assistant')
    const lines = []
    if (users.length) {
      lines.push('用户诉求（最近）:')
      for (const doc of users) lines.push(`- ${firstLine(doc.text, 70)}`)
    }
    if (lastAssistant) {
      lines.push('最近回复:')
      lines.push(`- ${firstLine(lastAssistant.text, 100)}`)
    }
    return lines.join('\n')
  }

  return { list, latest, latestOther, appendRecord, captureCompaction, buildDigest }
}
