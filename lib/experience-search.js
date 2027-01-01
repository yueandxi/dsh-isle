/**
 * 经验条目检索来源（2027-01-01）：把 experience/<分类>.md 按 `### ` 标题切块，
 * 供 /memory search 把「经验」排在原文前面。
 *
 * 只读白名单分类原文；不读 pages/（摘要）、_archive/、.bak、experience-snapshots/、
 * journal（备份和旧稿不该进检索）。
 */
import fs from 'node:fs'
import path from 'node:path'

/** 进检索的经验分类文件（不含 pages/ 摘要、旧稿、快照）。 */
export const EXPERIENCE_SEARCH_FILES = ['talk', 'work', 'video', 'social', 'tools', 'memory', 'errors']

/** 从条目文字里取最近一个日期（YYYY-MM-DD 或 MM-DD）；没有返回 null。 */
function parseBlockDate(text) {
  let best = null
  const re = /(?<![0-9])(?:(20\d{2})-)?(\d{1,2})-(\d{1,2})(?![0-9])/g
  let m
  while ((m = re.exec(text)) !== null) {
    const mm = Number(m[2])
    const dd = Number(m[3])
    if (mm < 1 || mm > 12 || dd < 1 || dd > 31) continue
    const now = new Date()
    const year = m[1] ? Number(m[1]) : (mm > now.getMonth() + 1 ? now.getFullYear() - 1 : now.getFullYear())
    const t = new Date(year, mm - 1, dd).getTime()
    if (best === null || t > best) best = t
  }
  return best
}

/** 同一分类里按 `### ` 切块；每块一个 doc，t 取条目里最近日期（没有用文件 mtime）。 */
export function readExperienceDocs(dir) {
  const docs = []
  const sig = []
  if (!dir) return { docs, signature: '' }
  for (const name of EXPERIENCE_SEARCH_FILES) {
    const file = path.join(dir, `${name}.md`)
    let stat
    let text
    try {
      stat = fs.statSync(file)
      text = fs.readFileSync(file, 'utf8')
    } catch {
      continue
    }
    sig.push(`${name}:${stat.size}:${Math.floor(stat.mtimeMs)}`)
    const blocks = []
    let cur = null
    for (const line of text.replace(/^\uFEFF/, '').split(/\r?\n/)) {
      if (/^###\s+/.test(line)) {
        if (cur) blocks.push(cur)
        cur = { title: line.replace(/^###\s+/, '').trim(), lines: [line] }
      } else if (cur) {
        cur.lines.push(line)
      }
    }
    if (cur) blocks.push(cur)
    for (let i = 0; i < blocks.length; i += 1) {
      const b = blocks[i]
      const body = b.lines.join('\n').trim()
      if (!body) continue
      const code = /^([A-Za-z]+\d+)/.exec(b.title)?.[1] ?? String(i + 1)
      const parsed = parseBlockDate(body)
      docs.push({
        id: `exp:${name}:${code}`,
        sid: null,
        role: 'experience',
        kind: 'experience',
        category: name,
        t: parsed === null ? stat.mtimeMs : parsed + 86400000 - 1,
        sortT: parsed === null ? 0 : parsed + 86400000 - 1,
        order: i,
        text: body
      })
    }
  }
  return { docs, signature: sig.join('|') }
}
