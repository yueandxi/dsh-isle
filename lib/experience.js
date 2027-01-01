/**
 * 经验层长期注入：读 life/experience/core.md + INDEX.md + pages/<类>.md（全部）。
 * 12-27 雪月定：注入层只留真正核心、长期不变的 core；其余细节在 pages/<类>.md（摘要）和分类原文，默认不注入，
 * 靠自觉 read（INDEX 指路）。按 lastUserText 的 topic 按需切页也废了（常判 null + 换话题重发/撤回）。
 * 可选：pageChars > 0 时把全部 pages/<类>.md 常驻注入（每类一个 experience:page:<类> 段，改哪页只重发那页）。
 * 预算分两池：
 *  - 常驻池 totalChars：段头 + INDEX（先保）+ core（用剩下的）；整行截断（同 life）。
 *  - 页池 pageChars：全部 pages 合计的总预算（默认 0 = 不注入页 靠自觉 read；>0 常驻注入），不跟 core/INDEX 抢。
 * 展示顺序：core 在前、各页、INDEX 在后；总上限 ≈ totalChars + pageChars。
 */

import fs from 'node:fs'
import path from 'node:path'

export const EXPERIENCE_HEADER = '### 经验（长期注入）\n'
export const EXPERIENCE_DEFAULT_CHARS = 2500
export const EXPERIENCE_PAGE_DEFAULT_CHARS = 0
// 常驻摘要页的类（固定 section 名，拆段用）；其他文件名归 experience:page:other
export const EXPERIENCE_PAGE_TOPICS = ['video', 'talk', 'work', 'memory', 'social', 'errors', 'tools']
export const EXPERIENCE_PAGE_KEYS = [...EXPERIENCE_PAGE_TOPICS.map((t) => 'experience:page:' + t), 'experience:page:other']
// 约定：场景页页头写「最后核对：YYYY-MM-DD」；超这么多天没核对，注入时标「旧·待核」（只提醒，不删）。
export const EXPERIENCE_PAGE_STALE_DAYS = 30

/** 场景页的「最后核对」天数；没写或写错返回 null。 */
function pageAgeDays(page) {
  const m = /最后核对[：:]\s*(\d{4})-(\d{2})-(\d{2})/.exec(page)
  if (!m) return null
  const now = new Date(Date.now() + 8 * 3600e3)
  const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())
  return {
    age: Math.floor((today - Date.UTC(+m[1], +m[2] - 1, +m[3])) / 86400e3),
    date: m[0].replace(/^最后核对[：:]\s*/, '')
  }
}

function readText(file) {
  try {
    return fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').trim()
  } catch {
    return ''
  }
}

/** 整行截断：优先在行边界切（保底一半预算），不行才硬切。 */
function clipLines(body, max) {
  if (body.length <= max) return body
  if (max <= 1) return ''
  const nl = body.lastIndexOf('\n', max - 2)
  return nl >= Math.floor(max * 0.5) ? body.slice(0, nl) + '\n…' : body.slice(0, max - 1) + '…'
}

/**
 * @param {{dir?:string, totalChars?:number, pageChars?:number}} args
 * @returns {{text:string, chars:number, coreChars:number, indexChars:number, pageChars:number, staleTipChars:number, pageTopics:string[], blocks:{core:string, pages:Array<{key:string,text:string}>, index:string}}|null}
 */
export function readExperience({
  dir,
  totalChars = EXPERIENCE_DEFAULT_CHARS,
  pageChars = EXPERIENCE_PAGE_DEFAULT_CHARS
} = {}) {
  if (!dir) return null
  const core = readText(path.join(dir, 'core.md'))
  const index = readText(path.join(dir, 'INDEX.md'))
  // 常驻摘要页：pages/ 下全部（12-27 雪月：经常用的不按需；以后真不常用的不放 pages 就行）
  const pagesDir = path.join(dir, 'pages')
  let pageFiles = []
  try {
    pageFiles = fs.readdirSync(pagesDir).filter((n) => n.endsWith('.md'))
  } catch { /* 没 pages/ 目录就不带页 */ }
  if (!core && !index && !pageFiles.length) return null
  // 固定顺序：先按 EXPERIENCE_PAGE_TOPICS（与 SECTION_ORDER_OFFSETS 一致），剩下的按文件名进 other 放最后
  // —— 这样 text 的页顺序、拆段渲染顺序、pageChars 预算分配顺序全一致
  const byName = new Set(pageFiles)
  const orderedFiles = []
  for (const t of EXPERIENCE_PAGE_TOPICS) {
    if (byName.has(t + '.md')) { orderedFiles.push(t + '.md'); byName.delete(t + '.md') }
  }
  for (const n of [...byName].sort()) orderedFiles.push(n)

  const raw = Number(totalChars)
  const budget = Number.isFinite(raw) ? raw : EXPERIENCE_DEFAULT_CHARS
  if (budget <= 0) return null // 配 0 = 关；非数字走默认
  const rawPage = Number(pageChars)
  const pageBudget = Number.isFinite(rawPage) ? rawPage : EXPERIENCE_PAGE_DEFAULT_CHARS
  // 15 = 段头 13 + 与 life 段之间的空行 2
  let rest = Math.max(0, budget - EXPERIENCE_HEADER.length - 2)

  // 常驻池：先保 INDEX，core 用剩下的
  let indexBlock = ''
  if (index) {
    indexBlock = clipLines(index, rest)
    rest -= indexBlock.length + (core && rest > 0 ? 2 : 0)
  }
  let coreBlock = ''
  if (core && rest > 0) {
    coreBlock = clipLines(core, rest)
  }
  // 页池：全部 pages 合计 ≤ pageChars（0 = 不注入页）；按固定顺序，一页一块；旧·待核提示不占预算
  const pageItems = []
  const known = new Set(EXPERIENCE_PAGE_TOPICS)
  const others = []
  let pageBodyTotal = 0
  let staleTipChars = 0
  let left = pageBudget
  for (const name of orderedFiles) {
    if (left <= 0) break
    const topic = name.slice(0, -3)
    const body = readText(path.join(pagesDir, name))
    if (!body) continue
    let tip = ''
    const pa = pageAgeDays(body)
    if (pa && pa.age > EXPERIENCE_PAGE_STALE_DAYS) {
      // 只提醒，不删：提示前缀不计入 pageChars 池（先截正文，再把提示放前面）
      tip = `>（旧·待核：${pa.date} 核对，已 ${pa.age} 天；用前重核）\n`
    }
    const clipped = clipLines(body, left)
    if (!clipped) continue
    left -= clipped.length
    pageBodyTotal += clipped.length
    staleTipChars += tip.length
    if (known.has(topic)) pageItems.push({ topic, key: 'experience:page:' + topic, text: tip + clipped })
    else others.push(tip + clipped)
  }
  if (others.length) pageItems.push({ topic: 'other', key: 'experience:page:other', text: others.join('\n\n') })

  const parts = []
  if (coreBlock) parts.push(coreBlock)
  for (const p of pageItems) parts.push(p.text)
  if (indexBlock) parts.push(indexBlock)
  const body = parts.join('\n\n')
  if (!body) return null
  const text = EXPERIENCE_HEADER + body
  return {
    text,
    chars: text.length,
    coreChars: coreBlock.length,
    indexChars: indexBlock.length,
    pageChars: pageBodyTotal, // 只算正文（旧·待核提示不占 pageChars 池）
    staleTipChars,
    pageTopics: pageItems.map((p) => p.topic),
    // 拆段用：常驻 core / 每类摘要页各一块 / 目录
    blocks: {
      core: coreBlock || indexBlock || pageItems.length ? EXPERIENCE_HEADER + coreBlock : '',
      pages: pageItems.map((p) => ({ key: p.key, text: p.text })),
      index: indexBlock
    }
  }
}
