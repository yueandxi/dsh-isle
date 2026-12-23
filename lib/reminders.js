/**
 * 每日提醒（12-23 定）：
 *  - 给「主窗口」在注入块里提醒该做的核对/浮现（校对、经验核对、进行中核对、浮现），
 *    每种事单独开关、各自时间（hour，当地时间），默认开。
 *  - 主窗口：life.windows 配了 main.md 的那个会话；没配就把第一个连上来的会话当临时主窗口。
 *  - 「今天做了」用 /memory done <项> 记当天，记了就不再提；提醒里说明可关可改时间、先问用户。
 *  - 机器自动（插件自己补第一层等）默认关：reminders.auto.enabled。
 */
import fs from 'node:fs'
import path from 'node:path'

export const ITEMS = {
  ledger: { label: '并本子', hint: '把各窗口本子（如 qq.md / night.md）的新流水按来源并进当天日记（没有窗口本子就跳过）；自己的记录写各自的窗口本子' },
  diary: { label: '写日记', hint: '当天日记（days/YYYY-MM-DD.md）写了没有：第一层「今天事件」+ 细节' },
  qingxing: { label: '浮现', hint: '挑一句旧话写进 life/浮现.md' },
  proofread: { label: '校对', hint: '本子 ↔ 日记对一遍：有没有记错、互相矛盾、漏汇总' },
  experience: { label: '经验核对', hint: 'life/experience/ 每条还成不成立（删 / 合 / 过时、升降级）' },
  open: { label: '进行中核对', hint: 'life/open.md 的进行中是否还成立' }
}
export const ITEM_KEYS = Object.keys(ITEMS)

const DAY = 86400000

export function dayOfCST(ms) {
  return new Date(ms + 8 * 3600000).toISOString().slice(0, 10)
}

export function hourOfCST(ms) {
  return new Date(ms + 8 * 3600000).getUTCHours()
}

function writeJson(file, value) {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    const tmp = file + '.tmp-' + process.pid
    fs.writeFileSync(tmp, JSON.stringify(value, null, 2))
    fs.renameSync(tmp, file)
  } catch { /* 写不了就算了，不拖累注入 */ }
}

export function createReminders({ dataDir, config, now }) {
  const file = path.join(dataDir, 'reminders.json')

  function read() {
    try {
      const d = JSON.parse(fs.readFileSync(file, 'utf8'))
      return d && typeof d === 'object' ? d : {}
    } catch {
      return {}
    }
  }

  /** 配置里 life.windows 指向 main*.md 的会话（= 正式主窗口）；没有返回 ''。 */
  function configuredMain() {
    const wins = config.life?.windows || {}
    for (const [sid, f] of Object.entries(wins)) {
      const base = String(f || '').replace(/\\/g, '/').split('/').pop()
      if (base === 'main.md') return sid
    }
    return ''
  }

  /** 主窗口：配了就用配的；否则用临时主窗口（第一个连上来的会话）。 */
  function mainSid() {
    return configuredMain() || String(read().main || '')
  }

  /** 新会话连上来时调用：没有主窗口就把这个当临时主窗口。 */
  function bindSession(sid) {
    const r = read()
    if (configuredMain()) return
    if (r.main) return
    r.main = String(sid)
    writeJson(file, r)
  }

  function isMain(sid) {
    return !!sid && String(sid) === mainSid()
  }

  function markDone(item, sid) {
    const key = String(item || '').toLowerCase()
    if (!ITEM_KEYS.includes(key)) return { ok: false, text: `没有这一项：${item}（可选：${ITEM_KEYS.join(' / ')}）` }
    const r = read()
    if (!r.done || typeof r.done !== 'object') r.done = {}
    r.done[key] = dayOfCST(now())
    writeJson(file, r)
    return { ok: true, text: `已记：${ITEMS[key].label} 今天做过了（${r.done[key]}），今天不再提醒。` }
  }

  /** 注入块里的提醒文字（只在主窗口有内容；不需要提醒就返回 ''）。 */
  function notice(sid) {
    const cfg = config.reminders || {}
    if (cfg.enabled === false) return ''
    if (cfg.window !== 'all' && !isMain(sid)) return ''
    const items = cfg.items || {}
    const r = read()
    const today = dayOfCST(now())
    const hour = hourOfCST(now())

    // 装好后第一次见主窗口：说一句提醒已开、每种事都能关/改时间，让当前窗口去问用户。
    if (cfg.ask !== false && r.greeted !== mainSid()) {
      r.greeted = mainSid()
      writeJson(file, r)
      const on = ITEM_KEYS.filter((k) => items[k]?.enabled !== false)
      const list = on.map((k) => `${ITEMS[k].label}（${items[k]?.hour ?? 22} 点）`).join('、')
      return `【每日提醒已开启】这个窗口是主窗口。每天会在这提醒：${list}。` +
        `每种事都能关、能改提醒时间（插件配置 reminders.items，或 /memory done <项> 标今天做过）。` +
        `先问用户要不要这些提醒、想几点提醒。`
    }

    const due = []
    for (const k of ITEM_KEYS) {
      const it = items[k] || {}
      if (it.enabled === false) continue
      const h = Number.isFinite(Number(it.hour)) ? Number(it.hour) : 22
      if (hour < h) continue
      if (r.done && r.done[k] === today) continue
      due.push(`- ${ITEMS[k].label}：${ITEMS[k].hint}`)
    }
    if (!due.length) return ''
    return `【每日提醒】今天还有没做的（每种都能关、能改时间：插件配置 reminders.items；先问用户要不要、几点提醒）：\n` +
      due.join('\n') +
      `\n（做了用 /memory done <项> 记一下，今天就不提：${ITEM_KEYS.join(' / ')}）`
  }

  return { mainSid, bindSession, isMain, markDone, notice }
}
