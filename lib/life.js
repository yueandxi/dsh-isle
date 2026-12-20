/**
 * 「生活记录」的读取层：封面 / 自己 / 目录 / 人物页 / 决定 / 拒绝账 / 进行中 / 运行提示 / 大事记 / 近日（4 天）。
 * 只读不写；文件缺失或损坏一律返回空，不抛错。
 * 开关在 life/state.json 的 flags.lifeInjection；为 false 或读不到时返回 null。
 *
 * v7（2026-12-13）：决定/候选从 open.md 拆出独立层；notes/candidates 删；recent 读最近 4 天「可注入摘要」。
 * v8（2026-12-14）：层预算重分（单层保护上限，9 层合计 4860），总闸在 inject.lifeBlock（5500）；
 *   决定子行随父行过滤；拒绝账截断加省略号；state 解析失败回落 .bak。
 * v9（2026-12-20）：加「大事记」timeline 层（400 字，读 life/timeline.md，排在本轮顺序 hint 之后、recent 之前）；总闸 5900。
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
  timeline: '大事记',
  recent: '近日（4 天）',
  hint: '运行提示'
}

// v9（2026-12-20）：总预算 5900 后，层预算是「单层保护上限」，总闸在 inject.lifeBlock。
// 10 层预算合计 5710 + 标题/空行 ~109 ≤ 5900（加「大事记」timeline 400）。
export const LAYER_BUDGET = {
  cover: 400,
  self: 1000,
  index: 450,
  person: 850,
  decisions: 450,
  rejections: 200,
  open: 1200,
  hint: 60,
  timeline: 400,
  recent: 700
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
    if (t.startsWith('- ')) {
      keepIndented = /状态=(待办|待确认)/.test(t)
      if (keepIndented) out.push(line)
    } else {
      keepIndented = true
      out.push(line)
    }
  }
  return out.join('\n')
}

/** 近日日记：最近 4 个日历日（不是最后 4 个文件）的「可注入摘要」；没有摘要的天写日期 + 路径。 */
function latestDayText(dir) {
  try {
    const cutoff = new Date(Date.now() + 8 * 3600000 - 3 * 86400000).toISOString().slice(0, 10)
    const files = fs
      .readdirSync(path.join(dir, 'days'))
      .filter((name) => name.endsWith('.md') && name.slice(0, 10) >= cutoff)
      .sort()
    const out = []
    for (const name of files) {
      const date = name.slice(0, 10)
      const raw = readText(path.join(dir, 'days', name))
      // 日记可能是 CRLF（不同窗口/编辑器写的），正则要同时吃 LF 和 CRLF
      const m = raw.match(/## 可注入摘要\r?\n([\s\S]*?)(?=\r?\n## |$)/)
      if (m && m[1].trim()) out.push('- ' + date + '：' + m[1].trim())
      else out.push('- ' + date + '：见 days/' + name)
    }
    return out.join('\n')
  } catch {
    return ''
  }
}

/** 拒绝账：重要的、未随人归档的，最近 2 条理由。 */
function importantRejections(dir) {
  try {
    const rows = fs
      .readFileSync(path.join(dir, 'rejections.jsonl'), 'utf8')
      .split('\n')
      .filter((line) => line.trim())
      .map((line) => JSON.parse(line))
    return rows
      .filter((r) => r.importance === '重要' && !r.archivedWith && !r.superseded && !r.emptyMark)
      .sort((a, b) => String(a.time || '').localeCompare(String(b.time || '')))
      .slice(-2)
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
    // P3：解析失败先回落 state.json.bak（lifecheck 会写），还不行才放弃
    try {
      const bak = readText(path.join(dir, 'state.json.bak'))
      state = bak ? JSON.parse(bak) : null
    } catch {
      return null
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
  const ownerPage = readText(path.join(dir, 'people', 'places', '我.md'))
  const placePage = readText(path.join(dir, 'people', who + '.md'))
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
    if (decisions) push('decisions', filterDecisionLines(decisions.replace(/^##[^\n]*\n?/, '')))
    const rest = titles
      .filter((k) => k !== decisionKey && k !== candidateKey)
      .map((k) => sections[k])
      .join('\n\n')
    if (rest) push('open', rest)
    // 旧格式：没有任何 ## 节时整篇当 open
    if (!rest && !decisions && !candidates) push('open', openRaw)
  }

  push('rejections', importantRejections(dir))

  const hint = String(state.runHint ?? '').trim()
  if (hint) push('hint', hint.split('\n').slice(0, 2).join('\n'))
  push('timeline', readText(path.join(dir, 'timeline.md')))
  push('recent', latestDayText(dir))

  if (!layers.length) return null
  return { layers, bytes: layers.reduce((sum, layer) => sum + layer.body.length, 0) }
}
