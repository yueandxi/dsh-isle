/**
 * 日子原文检索（2027-01-01）：给 /memory search 的「原文·日子」组。
 *
 * 只在命令侧直扫 life/days + life/days-raw：不进 search.js 的索引、不碰自动召回、
 * 不改 IDF / maxDocs / links。只读这两个白名单目录（不读 windows、pool、备份、快照）。
 * 手动查才出；日子原文是三窗合底的跨窗原文，所以不受 recallScope 限制。
 */
import fs from 'node:fs'
import path from 'node:path'

/** 只扫文件名日期最近这么多天（防止一年后越扫越慢）。 */
export const DAYS_WINDOW = 180

const HOUR = 3600 * 1000
const TZ = 8 * HOUR // 项目统一按 UTC+8

function norm(s) {
  return String(s ?? '').normalize('NFKC').toLowerCase()
}

function xdigits(v) {
  return String(v).replace(/[xX]/g, '0')
}

/** 本地（UTC+8）某天某时某分的 epoch ms。 */
function localMs(y, mo, d, hh, mm) {
  return Date.UTC(y, mo - 1, d, hh, mm) - TZ
}

/** 文件名 → 文件日期 { y, m, d, date }；不是 YYYY-MM-DD.md 返回 null。 */
export function fileDateOf(name) {
  const m = /^(\d{4})-(\d{2})-(\d{2})\.md$/.exec(name)
  if (!m) return null
  return { y: Number(m[1]), m: Number(m[2]), d: Number(m[3]), date: `${m[1]}-${m[2]}-${m[3]}` }
}

/** 剥掉行首 `- [xxx] - ` 或 `- `；只用于识别行首时间。 */
function stripLead(line) {
  let s = String(line).replace(/^\s*[-*]\s+/, '')
  s = s.replace(/^\[[^\]]+\]\s*(?:[-·:：]\s*)?/, '')
  return s
}

/** 无年份的 MM-DD：先取离文件日最近的年份（含当天稍晚的 now → 仍算今年），再钳到 now。 */
function resolveYear(f, mm, dd, hh, mi, now) {
  const fileMid = localMs(f.y, f.m, f.d, 12, 0)
  let best = null
  for (const y of [f.y - 1, f.y, f.y + 1]) {
    const t = localMs(y, mm, dd, hh, mi)
    if (!Number.isFinite(t)) continue
    const dist = Math.abs(t - fileMid)
    if (best === null || dist < best.dist) best = { t, dist }
  }
  return best ? Math.min(best.t, now) : now
}

/**
 * 行首时间解析（只认前缀，不在正文里找时间）→ { t, hasTime }：
 *   MM-DD HH:MM / HH:MM（MM-DD） / HH:MM 开头 / 无时间（文件日 12:00）。
 * 分钟末位可能是 x（0x、3x），当 0。
 */
export function parseLineInfo(line, f, now = Date.now()) {
  const s = stripLead(line)
  let m
  // 1) MM-DD HH:MM（如 `12-31 21:3x [QQ窗]`）
  m = /^(\d{1,2})-(\d{1,2})\s+(\d{1,2}):([0-9xX]{2})/.exec(s)
  if (m) {
    const [mm, dd, hh, mi] = [Number(m[1]), Number(m[2]), Number(m[3]), Number(xdigits(m[4]))]
    if (mm >= 1 && mm <= 12 && dd >= 1 && dd <= 31 && hh <= 23 && mi <= 59) {
      return { t: resolveYear(f, mm, dd, hh, mi, now), hasTime: true }
    }
  }
  // 2) HH:MM（MM-DD）（窗口流水 `00:0x（12-31）`）
  m = /^(\d{1,2}):([0-9xX]{2})\s*[（(]\s*(\d{1,2})-(\d{1,2})\s*[)）]/.exec(s)
  if (m) {
    const [hh, mi, mm, dd] = [Number(m[1]), Number(xdigits(m[2])), Number(m[3]), Number(m[4])]
    if (mm >= 1 && mm <= 12 && dd >= 1 && dd <= 31 && hh <= 23 && mi <= 59) {
      return { t: resolveYear(f, mm, dd, hh, mi, now), hasTime: true }
    }
  }
  // 3) 只有 HH:MM（用文件日期；`07:40 · 定下…`）
  m = /^(\d{1,2}):([0-9xX]{2})(?![0-9xX])/.exec(s)
  if (m) {
    const hh = Number(m[1])
    const mi = Number(xdigits(m[2]))
    if (hh <= 23 && mi <= 59) return { t: Math.min(now, localMs(f.y, f.m, f.d, hh, mi)), hasTime: true }
  }
  // 4) 没时间 → 文件日 12:00（+8）
  return { t: Math.min(now, localMs(f.y, f.m, f.d, 12, 0)), hasTime: false }
}

/** 行首时间解析的简写：只要 epoch ms。 */
export function parseLineTime(line, f, now = Date.now()) {
  return parseLineInfo(line, f, now).t
}

function skippedLine(line) {
  const t = line.trim()
  if (!t) return true
  if (/^#{1,6}\s/.test(t)) return true
  if (/^([-*_])\1{2,}$/.test(t)) return true
  return false
}

/**
 * 扫 days + days-raw，找和 query 匹配的行（最多 limit 条）。
 * 返回 { results, scanned: { files, lines } }。
 *
 * @param {{ lifeDir?: string, query?: string, limit?: number, now?: number }} opts
 */
export function searchLifeDocs({ lifeDir, query, limit = 3, now = Date.now() } = {}) {
  const out = []
  const scanned = { files: 0, lines: 0 }
  const q = norm(query).trim()
  if (!lifeDir || !q) return { results: out, scanned }
  const tokens = q.split(/\s+/).filter(Boolean)
  const cutoff = new Date(now + TZ - DAYS_WINDOW * 86400000).toISOString().slice(0, 10)

  for (const source of ['days', 'days-raw']) {
    let names
    try {
      names = fs.readdirSync(path.join(lifeDir, source))
    } catch {
      continue
    }
    const dated = names
      .map((name) => ({ name, f: fileDateOf(name) }))
      .filter((x) => x.f && x.f.date >= cutoff)
      .sort((a, b) => (a.f.date < b.f.date ? 1 : -1))
    for (const { name, f } of dated) {
      let text
      try {
        text = fs.readFileSync(path.join(lifeDir, source, name), 'utf8')
      } catch {
        continue
      }
      scanned.files += 1
      const lines = text.split(/\r?\n/)
      for (let i = 0; i < lines.length; i += 1) {
        const line = lines[i]
        if (skippedLine(line)) continue
        scanned.lines += 1
        const nt = norm(line)
        const full = nt.includes(q)
        const matched = full ? tokens.length : tokens.filter((tk) => nt.includes(tk)).length
        if (!full && matched === 0) continue
        const { t, hasTime } = parseLineInfo(line, f, now)
        out.push({
          id: `day:${source}:${f.date}:L${i + 1}`,
          source,
          date: f.date,
          line: i + 1,
          t,
          hasTime,
          text: line.trim(),
          idea: /\[live\.md·想法\]/.test(line),
          guess: /猜[:：]/.test(line) || /[（(]未证实[)）]/.test(line),
          rank: full ? tokens.length + 1 : matched
        })
      }
    }
  }
  const localDay = (t) => new Date(t + TZ).toISOString().slice(0, 10)
  out.sort((a, b) => {
    if (b.rank !== a.rank) return b.rank - a.rank
    // 同一天：有精确时间的排在「无时间→文件日 12:00」估计出来的前面
    if (localDay(a.t) === localDay(b.t) && a.hasTime !== b.hasTime) return a.hasTime ? -1 : 1
    return b.t - a.t || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
  })
  const results = out.slice(0, Math.max(0, limit)).map(({ rank, ...rest }) => rest)
  return { results, scanned }
}
