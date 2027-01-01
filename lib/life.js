/**
 * 「生活记录」的读取层：封面 / 自己 / 目录 / 人物页 / 决定 / 拒绝账 / 进行中 / 运行提示 / 大事记 / 近日（4 天）。
 * 只读不写；文件缺失或损坏一律返回空，不抛错。
 * 开关在 life/state.json 的 flags.lifeInjection；为 false 或读不到时返回 null。
 *
 * v7（2026-12-13）：决定/候选从 open.md 拆出独立层；notes/candidates 删；recent 读最近 4 天「可注入摘要」。
 * v8（2026-12-14）：层预算重分（单层保护上限，9 层合计 4860），总闸在 inject.lifeBlock（5500）；
 *   决定子行随父行过滤；拒绝账截断加省略号；state 解析失败回落 .bak。
 * v9（2026-12-20）：加「大事记」timeline 层（400 字，读 life/timeline.md，排在本轮顺序 hint 之后、recent 之前）；总闸 5900（2027-01-01 改 7000）。
 */

import fs from 'node:fs'
import path from 'node:path'

export const LAYER_TITLES = {
  cover: '封面',
  self: '我',
  index: '目录',
  person: '当前人物',
  decisions: '决定',
  rejections: '拒绝账',
  open: '进行中',
  timeline: '回忆（★ 特别想记住的）',
  today: '今天事件（第一层）',
  recent: '近日（前 4 天 · 每天摘要）',
  hint: '运行提示'
}

// 生活记录层的固定顺序（readLife 的 push 顺序）；runtime 拆段按它拼 SECTION_KEYS，别两处各写一份。
export const LIFE_LAYER_KEYS = ['cover', 'self', 'index', 'person', 'decisions', 'open', 'rejections', 'hint', 'timeline', 'today', 'recent']

// 约定：近日 = 最近 2 天全量（可注入摘要全文）+ 前 2 天压成一行（模糊），再往前不注入。
export const RECENT_FULL_DAYS = 2
export const RECENT_FUZZY_DAYS = 2
// 约定：大事记也有衰减——普通条目超过这么多天不再注入（原文留在文件里）；带 ★ 的特殊事件永久保留。
export const TIMELINE_TTL_DAYS = 30
// 约定：进行中 7 天衰减（衰减后由我判断要不要继续）；决定 30 天。
export const OPEN_TTL_DAYS = 7
export const DECISION_TTL_DAYS = 30
// 约定：人物按档位衰减——陌生人 1 天、认识 30 天、熟人 90 天；朋友/家人/根（主人）不衰。
export const PERSON_TTL = { 陌生人: 1, 认识: 30, 熟人: 90 }

function todayUTCMs() {
  const d = new Date(Date.now() + 8 * 3600000)
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate())
}

/**
 * 去掉超过 ttlDays 的条目行。条目日期只认「行尾」的 （YYYY-MM-DD）标记——
 * 行文里提到的旧日期（路径、引用）不算，免得当天条目被当成旧的丢掉。
 * 没有行尾日期的行原样留着（不衰）。
 */
function filterAged(text, ttlDays) {
  if (!text) return text
  try {
    const today = todayUTCMs()
    const out = []
    let keepChild = true
    for (const line of text.split('\n')) {
      // 缩进的子行跟着父行走：父行被删，子行也不留
      if (/^[ \t]/.test(line)) { if (keepChild) out.push(line); continue }
      const t = line.trim()
      if (!t.startsWith('-') && !t.startsWith('*')) { keepChild = true; out.push(line); continue }
      const m = /[（(](?:(\d{2,4})-)?(\d{1,2})-(\d{1,2})[）)]\s*$/.exec(t)
      if (!m) { keepChild = true; out.push(line); continue }
      // 有年份（26-12-21 / 2026-12-21）照写；没年份的按最近一次过去的 MM-DD 算
      let when
      if (m[1]) {
        const yy = m[1].length === 2 ? 2000 + Number(m[1]) : Number(m[1])
        when = Date.UTC(yy, +m[2] - 1, +m[3])
      } else {
        const y = new Date(today).getUTCFullYear()
        when = Date.UTC(y, +m[2] - 1, +m[3])
        if (when > today) when = Date.UTC(y - 1, +m[2] - 1, +m[3])
      }
      const age = when > today ? 0 : Math.floor((today - when) / 86400000)
      keepChild = age <= ttlDays
      if (keepChild) out.push(line)
    }
    return out.join('\n').trimEnd()
  } catch {
    return text
  }
}

// 人物档位只认「· 」后面的那个字段（可带 ** 加粗）；描述文字里出现的「朋友/熟人」不算。
const PERSON_LEVEL_RE = /·\s*(?:\*\*)?(陌生人|认识|熟人|朋友|家人|根)(?:\*\*)?\s*(?=[（(]|·|$)/
const PERSON_LEVELS = ['根', '家人', '朋友', '熟人', '陌生人', '认识']

/** 人物按档位衰减：顶层列表行、字段里有档位 + 「最近 [YYYY-]MM-DD」；过寿命不注入，没日期/不衰档位照旧。 */
function filterPeople(text) {
  if (!text) return text
  try {
    const today = todayUTCMs()
    const year = new Date(today).getUTCFullYear()
    const out = []
    let keepChild = true
    for (const line of text.split('\n')) {
      // 缩进子行跟着父行走：父行被删，子行也不留
      if (/^[ \t]/.test(line)) { if (keepChild) out.push(line); continue }
      if (!/^[-*]\s/.test(line)) { keepChild = true; out.push(line); continue }
      const lv = PERSON_LEVEL_RE.exec(line)
      const ttl = lv ? PERSON_TTL[lv[1]] : undefined
      if (ttl === undefined) { keepChild = true; out.push(line); continue }
      const dm = /最近\s*(?:(\d{2,4})-)?(\d{1,2})-(\d{1,2})/.exec(line)
      if (!dm) { keepChild = true; out.push(line); continue }
      // 有年份（26-12-21 或 2026-12-21）照写；没年份的按「最近一次过去的 MM-DD」算
      let when
      if (dm[1]) {
        const yy = dm[1].length === 2 ? 2000 + Number(dm[1]) : Number(dm[1])
        when = Date.UTC(yy, Number(dm[2]) - 1, Number(dm[3]))
      } else {
        when = Date.UTC(year, Number(dm[2]) - 1, Number(dm[3]))
        if (when > today) when = Date.UTC(year - 1, Number(dm[2]) - 1, Number(dm[3]))
      }
      const age = when > today ? 0 : Math.floor((today - when) / 86400000)
      keepChild = age <= ttl
      if (keepChild) out.push(line)
    }
    return out.join('\n')
  } catch {
    return text
  }
}

// v9（2026-12-20）：总预算是「单层保护上限」，总闸在 inject.lifeBlock。
// 2027-01-01：open 860→2000，11 层预算合计 6410 + 标题/空行等 ~155 = 6565 ≤ 7000。
export const LAYER_BUDGET = {
  cover: 300,
  self: 720,
  index: 500,
  person: 850,
  decisions: 200,
  rejections: 200,
  open: 2000,
  hint: 60,
  timeline: 420,
  recent: 960,
  today: 200
}

/**
 * 从最近一条用户消息判断「现在在哪」（按内容来源）；判断不出返回 null → 注入 people.md 目录。
 * 群号→地方页 和 触发词 都从配置 life.places 来（默认空；个人群号不写进代码）。
 * @param {string} text
 * @param {{groups?:Record<string,string>, biliTriggers?:string[]}} [places]
 */
export function placeOf(text, places = {}) {
  const s = String(text ?? '')
  if (!s) return null
  const groups = places && typeof places.groups === 'object' && places.groups ? places.groups : {}
  if (/【QQ 新消息】/.test(s) || /\[群「[^」]*」\s*\d+\]/.test(s)) {
    for (const [id, page] of Object.entries(groups)) {
      if (id && page && s.includes(String(id))) return String(page)
    }
  }
  const trig = Array.isArray(places?.biliTriggers) ? places.biliTriggers : []
  if (trig.some((t) => t && s.includes(String(t)))) return 'b站评论区'
  return null
}

function readText(file) {
  try {
    return fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').trim()
  } catch {
    return ''
  }
}

/** 只有标题、没有正文的层整节跳过。 */
function hasBody(markdown) {
  return markdown.split('\n').some((line) => {
    const text = line.trim()
    return text.length > 0 && !text.startsWith('#')
  })
}

function clip(text, max) {
  const s = String(text ?? '')
  return s.length > max ? s.slice(0, max - 1) + '…' : s
}

/** 把 markdown 按 `## ` 切成节：{ 标题: 该节文本 }。 */
export function splitSections(markdown) {
  const out = {}
  let current = ''
  for (const line of markdown.split('\n')) {
    if (line.startsWith('## ')) {
      current = line.slice(3).trim()
      out[current] = out[current] ? out[current] + '\n' + line : line
    } else if (current) {
      out[current] = out[current] + '\n' + line
    }
  }
  return out
}

/** 决定行只保留 状态=待办 / 状态=待确认；缩进的子行跟着父行走（父行被滤掉，子行也不留）。 */
function filterDecisionLines(text) {
  const out = []
  let keepIndented = true
  for (const line of text.split('\n')) {
    if (/^[ \t]/.test(line)) {
      if (keepIndented) out.push(line)
      continue
    }
    const t = line.trim()
    if (/^[-*]\s/.test(t)) {
      keepIndented = /状态=(待办|待确认)/.test(t)
      if (keepIndented) out.push(line)
    } else {
      keepIndented = true
      out.push(line)
    }
  }
  return out.join('\n')
}

/**
 * 近日日记：最近 4 个日历日（不是最后 4 个文件）。
 * 近 2 天读全文（可注入摘要），前 2 天只留一行（模糊）；没有摘要的天写日期 + 路径。
 */
/** 今天的第一层（今天事件）：读今天日记里的「## 今天事件（第一层）」节（旧名兼容），≤200 字。 */
function todayFirstLayer(dir) {
  try {
    const DAY = 86400000
    const nowCST = Date.now() + 8 * 3600000
    const today = new Date(nowCST).toISOString().slice(0, 10)
    const raw = readText(path.join(dir, 'days', today + '.md'))
    if (!raw) return ''
    const m = raw.match(/## (?:今天事件（第一层）|可注入摘要)\r?\n([\s\S]*?)(?=\r?\n## |$)/)
    const body = m && m[1].trim() ? m[1].trim().replace(/^[-*]\s+/gm, '') : ''
    return body ? clip(body, 200) : ''
  } catch {
    return ''
  }
}

function latestDayText(dir) {
  try {
    const DAY = 86400000
    const nowCST = Date.now() + 8 * 3600000
    const dayStr = (ms) => new Date(ms).toISOString().slice(0, 10)
    const today = dayStr(nowCST)
    const total = RECENT_FULL_DAYS + RECENT_FUZZY_DAYS
    const cutoff = dayStr(nowCST - total * DAY) // 不含今天（今天走 today 层）；往前 total 天
    const dayRe = /^\d{4}-\d{2}-\d{2}\.md$/
    const files = fs
      .readdirSync(path.join(dir, 'days'))
      .filter((name) => dayRe.test(name) && name.slice(0, 10) >= cutoff && name.slice(0, 10) < today)
      .sort()
    const out = []
    for (const name of files) {
      const date = name.slice(0, 10)
      const age = Math.round((Date.parse(today) - Date.parse(date)) / DAY) // 1 = 昨天
      const raw = readText(path.join(dir, 'days', name))
      // 第一层（今天事件）新节名，旧日记「可注入摘要」兼容
      const m = raw.match(/## (?:今天事件（第一层）|可注入摘要)\r?\n([\s\S]*?)(?=\r?\n## |$)/)
      const body = m && m[1].trim() ? m[1].trim().replace(/^[-*]\s+/gm, '') : ''
      if (!body) { out.push('- ' + date + '：见 days/' + name); continue }
      if (age <= RECENT_FULL_DAYS) out.push('- ' + date + '：' + body) // 近 2 天全量
      else out.push('- ' + date + '：' + clip(body.replace(/\n+/g, ' '), 200) + '（模糊）') // 前 2 天压一行
    }
    return out.reverse().join('\n')
  } catch {
    return ''
  }
}

/**
 * 大事记衰减：普通条目过 TIMELINE_TTL_DAYS 天不再注入（原文留在 timeline.md，可挪归档层）；
 * ★ 只是改地基的标记，不是永久——由人判断去留（不参与 30 天自动过期）。
 */
function recentTimeline(text) {
  if (!text) return ''
  try {
    const DAY = 86400000
    const today = todayUTCMs()
    const year = new Date(today).getUTCFullYear()
    const head = []
    const stars = []
    const normals = []
    for (const line of text.split('\n')) {
      const t = line.trim()
      if (!/^[-*]\s/.test(t)) { head.push(line); continue }
      // ★ 只认行首（紧跟列表符）的，描述里写个 ★ 不算
      if (/^[-*]\s*★/.test(t)) { stars.push(line); continue }
      const dm = /^[-*]\s*(?:(\d{2,4})-)?(\d{1,2})-(\d{1,2})\b/.exec(t)
      if (!dm) { normals.push(line); continue }
      const mo = Number(dm[2])
      const da = Number(dm[3])
      // 没年份的 MM-DD：超过今天就当去年（跨年不失效）；有年份的照写
      let when
      if (dm[1]) {
        const yy = dm[1].length === 2 ? 2000 + Number(dm[1]) : Number(dm[1])
        when = Date.UTC(yy, mo - 1, da)
      } else {
        when = Date.UTC(year, mo - 1, da)
        if (when > today) when = Date.UTC(year - 1, mo - 1, da)
      }
      const age = when > today ? 0 : Math.floor((today - when) / DAY)
      if (age <= TIMELINE_TTL_DAYS) normals.push(line)
    }
    // 注入顺序：★ 在最前（也不永久，由人判断），★ 与普通都 新→旧——超预算时 push 从尾巴切，先丢最旧的
    const ordered = [...stars.reverse(), ...normals.reverse()]
    if (!ordered.length) return ''
    return [...head, ...ordered].join('\n').trim()
  } catch {
    return text
  }
}

/** 拒绝账：12-21 定——只注入标了 special 的特殊拒绝；其余不常驻，按需要去 rejections.jsonl 里翻。 */
function specialRejections(dir) {
  try {
    const rows = []
    for (const line of fs.readFileSync(path.join(dir, 'rejections.jsonl'), 'utf8').split('\n')) {
      if (!line.trim()) continue
      try {
        const r = JSON.parse(line)
        if (r && typeof r === 'object') rows.push(r)
      } catch {
        // 坏行跳过，别让整层消失
      }
    }
    return rows
      .filter((r) => r.special === true && !r.archivedWith && !r.superseded && !r.emptyMark)
      .sort((a, b) => String(a.time || '').localeCompare(String(b.time || '')))
      .slice(-2) // 最多 2 条（rejections 层预算 200 字）
      .map((r) => '- ' + clip(String(r.object || r.request || ''), 24) + '：' + clip(String(r.reason || ''), 70))
      .join('\n')
  } catch {
    return ''
  }
}

/**
 * @param {object} options
 * @param {string} options.dir   书目录
 * @param {string} [options.person] 当前人物页文件名
 * @returns {{layers:{key:string,title:string,body:string}[],bytes:number}|null}
 */
export function readLife({ dir, person = 'owner' } = {}) {
  if (!dir) return null
  let state = null
  try {
    const raw = readText(path.join(dir, 'state.json'))
    state = raw ? JSON.parse(raw) : null
  } catch {
    state = null
  }
  // P3：解析失败（或 parse 成 null / 缺 flags）先回落 state.json.bak（lifecheck 会写），还不行才放弃
  if (!state || typeof state !== 'object' || !state.flags) {
    try {
      const bak = readText(path.join(dir, 'state.json.bak'))
      if (bak) state = JSON.parse(bak)
    } catch {
      /* 留原样，下面统一判 */
    }
  }
  if (!state?.flags?.lifeInjection) return null

  const who = person || state.defaultPerson || 'owner'
  const layers = []
  const push = (key, body) => {
    if (!body) return
    const max = LAYER_BUDGET[key] ?? 300
    const cut = body.length > max
    let shown = body
    if (cut) {
      // 优先截在整行边界（别切半句）；但整行边界太靠前时（留不住 60% 预算）再硬切
      const nl = body.lastIndexOf('\n', max - 2)
      shown = nl >= Math.floor(max * 0.6) ? body.slice(0, nl) + '\n…' : body.slice(0, max - 1) + '…'
    }
    layers.push({
      key,
      title: LAYER_TITLES[key] ?? key,
      body: shown,
      truncated: cut
    })
  }

  push('cover', readText(path.join(dir, 'cover.md')))
  push('self', readText(path.join(dir, 'self.md')))
  push('index', readText(path.join(dir, 'index.md')))
  // 主人（我/主人）页在任何地方都常驻；后面再接当前地方的人物页（群/B站；认不出就是目录页）
  const ownerPage = filterPeople(readText(path.join(dir, 'people', 'places', '我.md')))
  const placePage = filterPeople(readText(path.join(dir, 'people', who + '.md')))
  push('person', [ownerPage, placePage].filter(Boolean).join('\n\n'))

  // open.md 拆节：决定 / 候选 / 其余（标题可能带括号说明，按前缀匹配）
  const openRaw = readText(path.join(dir, 'open.md'))
  if (openRaw) {
    const sections = splitSections(openRaw)
    const titles = Object.keys(sections)
    const decisionKey = titles.find((k) => k.startsWith('决定'))
    const candidateKey = titles.find((k) => k.startsWith('候选'))
    const decisions = decisionKey ? sections[decisionKey] : ''
    const candidates = candidateKey ? sections[candidateKey] : ''
    if (decisions) push('decisions', filterAged(filterDecisionLines(decisions.replace(/^##[^\n]*\n?/, '')), DECISION_TTL_DAYS))
    const restParts = []
    for (const k of titles) {
      if (k === decisionKey || k === candidateKey) continue
      let body = sections[k]
      // 只对「进行中」节做 7 天衰减；指路等其它节都是常驻说明，不过滤
      if (k.startsWith('进行中')) body = filterAged(body, OPEN_TTL_DAYS)
      // 过滤后只剩标题/空行的节不要（别注入光秃秃的「## 进行中」）
      if (!body.split('\n').some((l) => l.trim() && !l.trim().startsWith('#'))) continue
      restParts.push(body.trimEnd())
    }
    const rest = restParts.join('\n\n')
    if (rest) push('open', rest)
    // 旧格式：根本没有 ## 节时整篇当 open（有节但被滤空就不回退，免得把整篇又塞回来）
    if (titles.length === 0) {
      const legacy = filterAged(openRaw, OPEN_TTL_DAYS)
      if (legacy.split('\n').some((l) => l.trim() && !l.trim().startsWith('#'))) push('open', legacy)
    }
  }

  push('rejections', specialRejections(dir))

  const hint = String(state.runHint ?? '').trim()
  if (hint) push('hint', hint.split('\n').slice(0, 2).join('\n'))
  push('timeline', recentTimeline(readText(path.join(dir, 'timeline.md'))))
  push('today', todayFirstLayer(dir))
  push('recent', latestDayText(dir))

  if (!layers.length) return null
  return { layers, bytes: layers.reduce((sum, layer) => sum + layer.body.length, 0) }
}


/**
 * 第二层·按地方：读本窗口本子（windows/<file>.md）的末尾，最多 maxChars 字（按行截，从旧的一端砍）。
 */
export function readWindowSummary(windowsDir, file, maxChars = 600) {
  try {
    const raw = readText(path.join(windowsDir, file))
    if (!raw) return ''
    const lines = raw.split('\n')
    const out = []
    // 新→旧：从最后一行（最新）往前收，凑满 maxChars 为止
    let total = 0
    for (let i = lines.length - 1; i >= 0; i--) {
      const add = lines[i].length + (out.length ? 1 : 0)
      if (total + add > maxChars) break
      out.push(lines[i]); total += add
    }
    if (out.length) return out.join('\n')
    return raw.slice(-maxChars) // 单行超长时兜底取尾部
  } catch {
    return ''
  }
}

/**
 * 活页·今天的事（12-27 雪月定）：读 life/live.md 的「## 今天的事」节里
 * 今天日期（MM-DD，CST）的行，从新到旧凑满 maxChars 字返回。
 * 独立预算（不占 life.totalChars / injection.totalChars）；读不到或没今天的行就返回 ''。
 * 只注入第一层（事实）；想法/原文留在文件里供自读。
 */
// 12-28 雪月定（活页轻重 ★）：★ 紧跟 [窗口标签] 后（规范写单空格；多打空格也算，小鱼复审）才算（`- MM-DD HH:MM [主窗] ★ 正文`）；
// 正文里的 ★ / [主窗]★（无空格）不算。normLiveStar 拿去★文本：ledger 去重、按事压信号比对用。
const LIVE_STAR_RE = /(-\s*\d{1,2}-\d{1,2}\s+\S+\s+\[[^\]]+\])\s+★[ \t]+/
export function normLiveStar(line) {
  return String(line).replace(LIVE_STAR_RE, '$1 ')
}
export function isLiveStarLine(line) {
  return LIVE_STAR_RE.test(String(line))
}
const MAX_LIVE_STARS = 8 // ★ 豁免 24h 窗口（未完成不消失），但最多注入 8 条
// 活页行时间戳（CST；行里没年份 → 取 now 那年，跨年回退一年）。HH:Mx 的 x 当 0（3x→30、0x→00）
function liveLineTs(line, nowMs) {
  const m = /^-\s*(\d{1,2})-(\d{1,2})\s+(\d{1,2})[:：](\d{1,2})(x?)/.exec(line)
  if (!m) return NaN
  const mo = Number(m[1]), d = Number(m[2]), hh = Number(m[3])
  const minRaw = Number(m[4])
  const min = m[5] === 'x' ? minRaw * 10 : minRaw
  const y = new Date(nowMs + 8 * 3600000).getUTCFullYear()
  let ts = Date.UTC(y, mo - 1, d, hh - 8, min)
  if (ts > nowMs + 2 * 3600000) ts = Date.UTC(y - 1, mo - 1, d, hh - 8, min)
  return ts
}
function clipLiveLine(line, maxChars) {
  if (line.length <= maxChars) return line
  if (maxChars <= 40) return line.slice(0, maxChars)
  return line.slice(0, 32) + '…' + line.slice(-(maxChars - 33))
}

export function readLiveToday(dir, { file = 'live.md', maxChars = 800, hours, days, nowMs = Date.now() } = {}) {
  try {
    if (!dir || !(maxChars > 0)) return ''
    const raw = readText(path.join(dir, file))
    if (!raw) return ''
    const m = raw.match(/(?:^|\n)##\s*今天的事[^\n]*\n([\s\S]*?)(?=\n##\s|$)/)
    if (!m) return ''
    // 12-28 雪月定：不按天，按最近 N 小时滚动（hours 优先；旧配置 days 兼容 = days*24）
    const winHours = hours != null && Number.isFinite(Number(hours)) ? Number(hours) : days != null && Number.isFinite(Number(days)) ? Number(days) * 24 : 24
    const from = nowMs - winHours * 3600000
    const to = nowMs + 2 * 3600000 // 容忍「HH:0x」当整点写带来的小幅未来时间
    const cst = new Date(nowMs + 8 * 3600000)
    const today = cst.toISOString().slice(5, 10)
    const yest = new Date(cst.getTime() - 86400000).toISOString().slice(5, 10)
    const rows = [] // { i, line, ts, inWin }
    for (const line of m[1].split('\n')) {
      const t = line.trimEnd()
      if (!/^-\s*\d{1,2}-\d{1,2}\s/.test(t)) continue
      let ts = liveLineTs(t, nowMs)
      if (!Number.isFinite(ts)) {
        // 老行没写 HH:MM 的兜底：只收今天/昨天（今天算 now、昨天算昨天 23:59 CST）
        const mm = /^-\s*(\d{1,2})-(\d{1,2})\s/.exec(t)
        const md = `${mm[1].padStart(2, '0')}-${mm[2].padStart(2, '0')}`
        if (md === today) ts = nowMs
        else if (md === yest) ts = Date.UTC(cst.getUTCFullYear(), cst.getUTCMonth(), cst.getUTCDate() - 1, 15, 59)
        else continue
      }
      rows.push({ i: rows.length, line: t, ts, inWin: ts >= from && ts <= to })
    }
    if (!rows.length) return ''
    const windowRows = rows.filter((r) => r.inWin)
    if (!windowRows.length) return ''
    // ★ 优先（12-28 雪月定）：先收 ★（新→旧；豁免 24h 窗口、最多 8 条）再收窗口内普通行（新→旧、用剩余预算）；输出按原顺序（旧→新）
    const picked = []
    let total = 0
    const tryAdd = (r) => {
      const add = r.line.length + (picked.length ? 1 : 0)
      if (total + add > maxChars) return false
      picked.push(r); total += add; return true
    }
    let starCount = 0
    for (let i = rows.length - 1; i >= 0 && starCount < MAX_LIVE_STARS; i--) {
      const r = rows[i]
      if (!isLiveStarLine(r.line)) continue
      if (!tryAdd(r)) {
        // 第一条 ★ 就超长：保行头截断；否则预算满了、余下 ★ 略过
        if (!picked.length) {
          picked.push({ i: r.i, line: clipLiveLine(r.line, maxChars) })
          total = maxChars
        }
        break
      }
      starCount += 1
    }
    for (let i = windowRows.length - 1; i >= 0; i--) {
      const r = windowRows[i]
      if (isLiveStarLine(r.line)) continue
      if (!tryAdd(r)) break
    }
    if (!picked.length) return clipLiveLine(windowRows[windowRows.length - 1].line, maxChars)
    picked.sort((a, b) => a.i - b.i)
    return picked.map((x) => x.line).join('\n')
  } catch {
    return ''
  }
}

// 12-27 防忘：窗口文件名 → 活页里的窗口标签（life.windows 的值 main.md/qq.md/night.md）。认不出返回 ''。
const LIVE_WINDOW_LABELS = { main: '主窗', qq: 'QQ窗', night: '夜游' }
export function liveWindowLabel(winFile) {
  const stem = String(winFile || '').replace(/\\/g, '/').split('/').pop().replace(/\.md$/i, '').toLowerCase()
  return LIVE_WINDOW_LABELS[stem] || ''
}

/** 今天（CST）的「## 今天的事」里有没有这个窗口标签的行；没有（或没有活页/文件）→ true。 */
export function liveWindowMissingToday(dir, { file = 'live.md', label = '', nowMs = Date.now() } = {}) {
  if (!dir || !label) return false
  try {
    const raw = readText(path.join(dir, file))
    // 没活页 / 没「今天的事」节 → 不提示（活页存在才防忘；开源默认没建 live.md 的窗口不会每轮被催）
    if (!raw) return false
    const m = raw.match(/(?:^|\n)##\s*今天的事[^\n]*\n([\s\S]*?)(?=\n##\s|$)/)
    if (!m) return false
    // 只认行首结构 `- MM-DD [HH:MM] [窗口标签]`：正文里提到 [主窗] 不算这个窗口写过
    const head = new RegExp('^-\\s*\\d{1,2}-\\d{1,2}\\s+(?:\\S+\\s+)?\\[' + label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\]')
    const md = new Date(nowMs + 8 * 3600000).toISOString().slice(5, 10)
    for (const line of m[1].split('\n')) {
      const t = line.trim()
      const mm = /^-\s*(\d{1,2})-(\d{1,2})\s/.exec(t)
      if (!mm) continue
      const d = `${mm[1].padStart(2, '0')}-${mm[2].padStart(2, '0')}`
      if (d === md && head.test(t)) return false
    }
    return true
  } catch {
    return false
  }
}

/**
 * 12-27 按事压：今天（CST）活页「## 今天的事」里属于这个窗口标签的行（原样、trim 后）。
 * 只认行首结构 `- MM-DD [HH:MM] [窗口标签]`。
 */
export function readLiveWindowLinesToday(dir, { file = 'live.md', label = '', nowMs = Date.now() } = {}) {
  if (!dir || !label) return []
  try {
    const raw = readText(path.join(dir, file))
    if (!raw) return []
    const m = raw.match(/(?:^|\n)##\s*今天的事[^\n]*\n([\s\S]*?)(?=\n##\s|$)/)
    if (!m) return []
    const head = new RegExp('^-\\s*\\d{1,2}-\\d{1,2}\\s+(?:\\S+\\s+)?\\[' + label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\]')
    const md = new Date(nowMs + 8 * 3600000).toISOString().slice(5, 10)
    const out = []
    for (const line of m[1].split('\n')) {
      const t = line.trim()
      if (!head.test(t)) continue
      const mm = /^-\s*(\d{1,2})-(\d{1,2})\s/.exec(t)
      if (!mm) continue
      if (`${mm[1].padStart(2, '0')}-${mm[2].padStart(2, '0')}` === md) out.push(t)
    }
    return out
  } catch {
    return []
  }
}
