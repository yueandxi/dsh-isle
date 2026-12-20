/**
 * 情绪书签：给原文（事件）挂一个情绪词，回放「相关原文」时跟着一起回来。
 * 文件：<dataDir>/moods.jsonl，一行一条 {"id":"m:…","mood":"开心"}（id 带不带 m: 都行）。
 * 坏行/没文件 → 跳过，不影响其它功能。谁写：夜游/自己（挑当天重要原话 1–3 条）。
 */

import fs from 'node:fs'

/**
 * @param {string} file
 * @returns {Map<string, string>} 去掉 m: 前缀的 id → mood（≤12 字）
 */
export function loadMoods(file) {
  const map = new Map()
  if (!file) return map
  let raw = ''
  try {
    raw = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')
  } catch {
    return map
  }
  for (const line of raw.split(/\r?\n/)) {
    const s = line.trim()
    if (!s) continue
    try {
      const r = JSON.parse(s)
      const id = String(r?.id ?? '').replace(/^m:/, '')
      const mood = String(r?.mood ?? '').trim().slice(0, 12)
      if (id && mood) map.set(id, mood)
    } catch {
      // 坏行跳过
    }
  }
  return map
}
