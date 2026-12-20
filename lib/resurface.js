/**
 * 「想起」（浮现）：把 life/浮现.md 里最后一条带日期的旧话，在它还新鲜时注入一行。
 * 文件里一行一条：`2026-12-20 一句话`（日期后面空白或冒号都行；取最后一条非空行）。
 * 超过 freshDays 天没换就不显示——免得「想起」变成背景音。
 */

import fs from 'node:fs'

export const RESURFACE_PREFIX = '想起：'

/** 北京时间（UTC+8）的 YYYY-MM-DD。 */
function cstDay(ts) {
  return new Date(ts + 8 * 3600 * 1000).toISOString().slice(0, 10)
}

/**
 * @param {{file?:string, now?:number, freshDays?:number, maxChars?:number}} args
 * @returns {string|null} 形如 `想起：……`；没有/过期/格式不对 → null
 */
export function readResurface({ file, now = Date.now(), freshDays = 2, maxChars = 120 } = {}) {
  if (!file) return null
  let raw = ''
  try {
    raw = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')
  } catch {
    return null
  }
  const line = raw.split(/\r?\n/).map((s) => s.trim()).filter(Boolean).pop()
  if (!line) return null
  const m = /^(\d{4}-\d{2}-\d{2})[\s:：]*([\s\S]+)$/.exec(line)
  if (!m) return null
  const day = m[1]
  const text = m[2].trim()
  if (!text) return null
  const today = cstDay(now)
  const diff = Math.round((Date.parse(today) - Date.parse(day)) / 86400000)
  if (!Number.isFinite(diff) || diff < 0 || diff > freshDays) return null
  const cut = text.length > maxChars ? text.slice(0, maxChars - 1) + '…' : text
  return RESURFACE_PREFIX + cut
}
