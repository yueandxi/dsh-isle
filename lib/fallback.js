/**
 * 第一层兜底（12-22 定，方案 §7）：
 *  - 主窗口连续 2 天没写「今天事件（第一层）」→ 插件从当天主窗口会话原文抽 ≤200 字，
 *    标「[插件摘要·未审]」写进那天第一层（只写第一层，不碰回忆/大事记）。
 *  - 平时没写 → 只提醒（runtime 的 notice 里一句），插件不自己写。
 */
import fs from 'node:fs'
import path from 'node:path'

const DAY = 86400000

export function dayOfCST(ms) {
  return new Date(ms + 8 * 3600000).toISOString().slice(0, 10)
}

/** 取日记里的第一层（今天事件）；旧节名兼容。 */
export function firstLayerOf(raw) {
  const m = String(raw ?? '').match(/## (?:今天事件（第一层）|可注入摘要)\r?\n([\s\S]*?)(?=\r?\n## |$)/)
  const body = m ? m[1].replace(/<!--[\s\S]*?-->/g, '').trim() : ''
  return body
}

export function readDayFile(lifeDir, date) {
  try {
    return fs.readFileSync(path.join(lifeDir, 'days', date + '.md'), 'utf8')
  } catch {
    return ''
  }
}

/** 原子写（tmp + rename）。 */
function writeAtomic(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const tmp = file + '.tmp-' + process.pid
  fs.writeFileSync(tmp, text)
  fs.renameSync(tmp, file)
}

/** 把第一层写进那天日记的「## 今天事件（第一层）」节；没有文件就建（带来源头）。 */
export function writeFirstLayer(lifeDir, date, text) {
  const file = path.join(lifeDir, 'days', date + '.md')
  let raw0 = ''
  try { raw0 = fs.readFileSync(file, 'utf8') } catch { /* 新文件 */ }
  const crlf = raw0.includes('\r\n')
  const raw = raw0.replace(/\r\n?/g, '\n')
  const sec = '## 今天事件（第一层）\n' + text.trim()
  if (!raw) {
    // 新建：来源注释放标题下、节前面（不进第一层）
    writeAtomic(file, '# ' + date + '\n<!-- source: date=' + date + ' sid=plugin-fallback -->\n\n' + sec + '\n')
    return true
  }
  let out
  const re = /## (?:今天事件（第一层）|可注入摘要)\r?\n[\s\S]*?(?=\r?\n## |$)/
  if (re.test(raw)) out = raw.replace(re, () => sec + '\n')
  else if (/^# [^\n]*(?:\n|$)/.test(raw)) out = raw.replace(/^(# [^\n]*)\n*/, (_m, h) => h + '\n\n' + sec + '\n\n')
  else out = sec + '\n\n' + raw
  writeAtomic(file, crlf ? out.replace(/\n/g, '\r\n') : out)
  return false
}

/** 去掉注入噪声（system-reminder / 压缩检查点 / 时间采样 / 定时提醒 / QQ 灌入 / 记忆链块）。 */
function cleanText(t) {
  let s = String(t ?? '')
  s = s.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, ' ')
  s = s.replace(/<compacted-summary>[\s\S]*?<\/compacted-summary>/g, ' ')
  s = s.replace(/<environment>[\s\S]*?<\/environment>/g, ' ')
  s = s.replace(/^Browser time zone for this request:.*$/gm, ' ')
  s = s.replace(/^Elapsed since the preceding model-visible message:.*$/gm, ' ')
  s = s.replace(/^Background subagent [\s\S]*?will do no further work unless you send it more\.$/gm, ' ')
  s = s.replace(/^Time sampled while preparing[\s\S]*?$/gm, ' ')
  s = s.replace(/^\[SCHEDULE[\s\S]*$/gm, ' ')
  s = s.replace(/^## 记忆链（本地插件维护）[\s\S]*$/m, ' ')
  s = s.replace(/^### 我自己的记录[\s\S]*$/m, ' ')
  return s.replace(/\s+/g, ' ').trim()
}

function isNoise(r) {
  const t = String(r.text ?? '')
  return (
    r.kind === 'tool' ||
    /<compacted-summary>|automatically generated checkpoint/i.test(t) ||
    /^\[SCHEDULE/i.test(t.trim()) ||
    /【QQ 新消息】/.test(t) ||
    /^【AiTerra 事件/.test(t.trim()) ||
    /^Time sampled while preparing/.test(t.trim()) ||
    /^Background subagent /.test(t.trim()) ||
    /will do no further work unless you send it more/.test(t)
  )
}

/** 从 events/<YYYY-MM>.jsonl 里抽那天主窗口（sid）的用户/助手消息，≤200 字。 */
export function fallbackSummary(dataDir, date, { sid = '', maxChars = 200 } = {}) {
  const month = date.slice(0, 7)
  let raw = ''
  try {
    raw = fs.readFileSync(path.join(dataDir, 'events', month + '.jsonl'), 'utf8')
  } catch {
    return ''
  }
  const parts = []
  for (const line of raw.split('\n')) {
    if (!line.trim()) continue
    let r = null
    try { r = JSON.parse(line) } catch { continue }
    if (!r || (r.role !== 'user' && r.role !== 'assistant')) continue
    if (typeof r.t !== 'number' || !Number.isFinite(r.t)) continue // 坏时间戳跳过，别让整次兜底抛错
    if (sid && r.sid !== sid) continue
    if (isNoise(r)) continue
    if (dayOfCST(r.t) !== date) continue
    const t = cleanText(r.text)
    if (!t || t.length < 6) continue
    parts.push(t)
  }
  if (!parts.length) return ''
  const tail = parts.slice(-6)
  let s = tail.map((x) => x.slice(0, 60)).join('；')
  if (s.length > maxChars - 12) s = s.slice(0, maxChars - 13) + '…'
  return s
}

/**
 * 每日检查（tick 里调，一天一次）：
 * 昨天、前天两天都缺第一层（连文件都没有也算缺）→ 为缺的那天写 [插件摘要·未审]。
 * @returns {string[]} 写入的日期
 */
export function dailyFallback({ dataDir, lifeDir, mainSid = '', nowMs = Date.now() } = {}) {
  const written = []
  if (!mainSid) return written // 找不到主窗口 sid → 不写（否则会混进别的窗口消息）
  if (!lifeDir || !fs.existsSync(path.join(lifeDir, 'days'))) return written
  const yesterday = dayOfCST(nowMs - DAY)
  const before = dayOfCST(nowMs - 2 * DAY)
  const missing = [yesterday, before].filter((d) => !firstLayerOf(readDayFile(lifeDir, d)))
  if (missing.length < 2) return written // 没连续 2 天 → 不写，只提醒
  for (const date of missing) {
    const sum = fallbackSummary(dataDir, date, { sid: mainSid, maxChars: 200 - '[插件摘要·未审] '.length })
    if (!sum) continue
    writeFirstLayer(lifeDir, date, '[插件摘要·未审] ' + sum)
    written.push(date)
  }
  return written
}

/** 提醒句（主窗口的 notice 里用）：今天第一层还没写 / 昨天有 [插件摘要·未审] 待核对。 */
export function todayMissingNotice(lifeDir, nowMs = Date.now()) {
  const today = dayOfCST(nowMs)
  const notes = []
  if (!firstLayerOf(readDayFile(lifeDir, today))) {
    notes.push('⚠ 今天的「今天事件（第一层）」还没写，记得补（≤200 字）。')
  }
  const y = firstLayerOf(readDayFile(lifeDir, dayOfCST(nowMs - DAY)))
  if (y && y.startsWith('[插件摘要·未审]')) {
    notes.push('⚠ 昨天（' + dayOfCST(nowMs - DAY) + '）的第一层是 [插件摘要·未审]，核对/改写一下。')
  }
  return notes.join('\n')
}
