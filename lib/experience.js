/**
 * 经验层长期注入：读 life/experience/core.md + INDEX.md（全文）。
 * 可选「按需摘要页」：pages/<topic>.md（一行一条短号+摘要；按最近一条用户消息的主题关键词只注入那一类：
 *   video / talk / work / memory / social / errors / tools），与常驻池分两池。
 * 预算分两池（12-21 定）：
 *  - 常驻池 totalChars：段头 + INDEX（先保）+ core（用剩下的）；整行截断（同 life）。
 *  - 按需池 pageChars：场景页单独一份小预算（默认 1000；0 = 不注入场景页），不跟 core/INDEX 抢。
 * 展示顺序：core 在前、场景页、INDEX 在后；总上限 ≈ totalChars + pageChars。
 */

import fs from 'node:fs'
import path from 'node:path'

export const EXPERIENCE_HEADER = '### 经验（长期注入）\n'
export const EXPERIENCE_DEFAULT_CHARS = 2500
export const EXPERIENCE_PAGE_DEFAULT_CHARS = 1000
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

/** 从最近一条用户消息判断「现在在做什么/聊什么」，对应 pages/<topic>.md；认不出返回 null。 */
export function experienceTopic(text) {
  const s = String(text ?? '')
  if (!s) return null
  if (/(视频|剪辑|分镜|配音|字幕|封面|录屏|口播|豆包|豆姐|剪映|ffmpeg|抽帧|ep\d|TTS|bgm|BGM)/.test(s)) return 'video'
  if (/说话|称呼|语气|回消息|聊天|群里|QQ那套|怎么说话/.test(s)) return 'talk'
  if (/评审|小鱼|子智能体|卡住|返工|交付|改卡|经验集|做事/.test(s)) return 'work'
  if (/记忆链|日记|本子|事实卡|回忆|浮现|衰减|open\.md/.test(s)) return 'memory'
  if (/B站|b站|bilibili|评论|私信|收藏夹|凭据|账号|头像/.test(s)) return 'social'
  if (/踩坑|错误|以为|复发|失败|教训/.test(s)) return 'errors'
  if (/DSH|沙箱|备份|脚本|插件|端口|profile|Windows|pwsh|bash|python|node|代理|WSL|zip|命令|工具/i.test(s)) return 'tools'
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
  let pageStaleTip = ''
  if (page) {
    const pa = pageAgeDays(page)
    if (pa && pa.age > EXPERIENCE_PAGE_STALE_DAYS) {
      // 只提醒，不删：提示前缀不计入 pageChars 池（先截正文，再把提示放前面）
      pageStaleTip = `>（旧·待核：${pa.date} 核对，已 ${pa.age} 天；用前重核）\n`
    }
  }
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
  let pageBody = ''
  if (page && pageBudget > 0) {
    pageBody = clipLines(page, pageBudget)
    pageBlock = pageStaleTip + pageBody
  }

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
    pageChars: pageBody.length, // 只算正文（旧·待核提示不占 pageChars 池）
    staleTipChars: pageStaleTip.length,
    topic: pageBody ? topic : null,
    // 拆段用（12-27）：常驻 core / 按需场景页 / 目录各一段，换话题只重发场景页那 ~1K，不重发 core+INDEX
    blocks: {
      core: coreBlock || indexBlock ? EXPERIENCE_HEADER + coreBlock : '',
      page: pageBlock,
      index: indexBlock
    }
  }
}
