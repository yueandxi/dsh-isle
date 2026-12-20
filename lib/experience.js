/**
 * 经验层长期注入：读 life/experience/core.md + INDEX.md（全文）。
 * 可选「场景页」：pages/<topic>.md（如做视频 → pages/video.md），按最近消息判断。
 * 预算分两池（12-21 定）：
 *  - 常驻池 totalChars：段头 + INDEX（先保）+ core（用剩下的）；整行截断（同 life）。
 *  - 按需池 pageChars：场景页单独一份小预算（默认 800；0 = 不注入场景页），不跟 core/INDEX 抢。
 * 展示顺序：core 在前、场景页、INDEX 在后；总上限 ≈ totalChars + pageChars。
 */

import fs from 'node:fs'
import path from 'node:path'

export const EXPERIENCE_HEADER = '### 经验（长期注入）\n'
export const EXPERIENCE_DEFAULT_CHARS = 2500
export const EXPERIENCE_PAGE_DEFAULT_CHARS = 800

/** 从最近一条用户消息判断「现在在做什么」；目前只认视频，认不出返回 null。 */
export function experienceTopic(text) {
  const s = String(text ?? '')
  if (!s) return null
  if (/(视频|剪辑|分镜|配音|字幕|封面|录屏|口播|豆包|豆姐|剪映|ffmpeg|抽帧|夜屿汐语|ep\d|TTS|bgm|BGM)/.test(s)) return 'video'
  return null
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
 * @param {{dir?:string, totalChars?:number, pageChars?:number, topic?:string|null}} args
 * @returns {{text:string, chars:number, coreChars:number, indexChars:number, pageChars:number, topic:string|null}|null}
 */
export function readExperience({
  dir,
  totalChars = EXPERIENCE_DEFAULT_CHARS,
  pageChars = EXPERIENCE_PAGE_DEFAULT_CHARS,
  topic = null
} = {}) {
  if (!dir) return null
  const core = readText(path.join(dir, 'core.md'))
  const index = readText(path.join(dir, 'INDEX.md'))
  const page = topic ? readText(path.join(dir, 'pages', `${topic}.md`)) : ''
  if (!core && !index) return null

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
  // 按需池：场景页单独预算，不跟常驻池抢
  let pageBlock = ''
  if (page && pageBudget > 0) pageBlock = clipLines(page, pageBudget)

  const parts = []
  if (coreBlock) parts.push(coreBlock)
  if (pageBlock) parts.push(pageBlock)
  if (indexBlock) parts.push(indexBlock)
  const body = parts.join('\n\n')
  if (!body) return null
  const text = EXPERIENCE_HEADER + body
  return {
    text,
    chars: text.length,
    coreChars: coreBlock.length,
    indexChars: indexBlock.length,
    pageChars: pageBlock.length,
    topic: pageBlock ? topic : null
  }
}
