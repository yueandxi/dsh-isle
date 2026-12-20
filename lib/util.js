/**
 * 通用小工具：id、路径安全、截断、文本抽取、JSONL 读写。
 * 只依赖 node 内置模块，便于在无 DSH 环境下单测。
 */

import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

/** 稳定短哈希（base64url，8 字符）。 */
export function hash36(input) {
  return createHash('sha1').update(String(input)).digest('base64url').slice(0, 8)
}

/** 会话 id → 安全文件名：保留可见字符 + 短哈希防碰撞。 */
export function sidSafe(sid) {
  const raw = String(sid ?? 'unknown')
  const base = raw
    .replace(/[^A-Za-z0-9_-]+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 48) || 's'
  return `${base}_${hash36(raw)}`
}

/** 生成带前缀的唯一 id。 */
export function uid(prefix) {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`
}

/** 截断一条正文，返回是否发生截断。 */
export function clampText(text, max) {
  const s = String(text ?? '')
  if (s.length <= max) return { text: s, trunc: false }
  return { text: s.slice(0, max), trunc: true }
}

/** 从 ContentBlock[] 里提取纯文本。 */
export function textOfBlocks(blocks) {
  if (!Array.isArray(blocks)) return ''
  return blocks
    .filter((b) => b && b.type === 'text' && typeof b.text === 'string')
    .map((b) => b.text)
    .join('\n')
    .trim()
}

/** 取首行并限长，用于 digest。 */
export function firstLine(text, max = 80) {
  const line = String(text ?? '').replace(/\s+/g, ' ').trim()
  return line.length <= max ? line : line.slice(0, max) + '…'
}

/** 去空白/标点/大小写，用于去重与近似比较。 */
export function normalizeText(text) {
  return String(text ?? '')
    .toLowerCase()
    .replace(/[\s\p{P}\p{S}]+/gu, '')
}

/** 月份分片键。 */
export function monthKey(ts) {
  const d = new Date(Number.isFinite(ts) ? ts : Date.now())
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
}

/** 本地时间字符串（记忆注入里给人看）。 */
export function isoTime(ts) {
  const d = new Date(Number.isFinite(ts) ? ts : Date.now())
  const p = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`
}

/** 读 JSONL；坏行跳过，不中断。 */
export function readJsonl(file) {
  let raw
  try {
    raw = fs.readFileSync(file, 'utf8')
  } catch {
    return []
  }
  const out = []
  for (const line of raw.split('\n')) {
    if (!line.trim()) continue
    try {
      const value = JSON.parse(line)
      if (value && typeof value === 'object') out.push(value)
    } catch {
      // 坏行跳过：外文库是只追加的，个别损坏不该让整库不可用。
    }
  }
  return out
}

/** 追加一批 JSON 行（单写者；同步写，避免并发交错）。 */
export function appendJsonl(file, records) {
  if (!records || records.length === 0) return
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const body = records.map((r) => JSON.stringify(r)).join('\n') + '\n'
  fs.appendFileSync(file, body, 'utf8')
}

/** 原子写 JSON：先写临时文件再 rename。 */
export function writeJsonAtomic(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const tmp = `${file}.${process.pid}.${Date.now().toString(36)}.tmp`
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2) + '\n', 'utf8')
  fs.renameSync(tmp, file)
}

/** 判断字符串是否含 CJK。 */
export function hasCJK(text) {
  return /[\u3400-\u9fff\u3040-\u30ff\uac00-\ud7af]/.test(String(text ?? ''))
}
