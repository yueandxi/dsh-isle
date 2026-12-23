/**
 * 每日提醒（12-23 定）：
 *  - 给「主窗口」在注入块里提醒该做的核对/浮现（流水审核、写日记、浮现、校对、经验核对、进行中核对），
 *    每种事单独开关、各自时间（hour，CST 小时）、各自频率（everyDays，默认 1；上次做完起算），默认开、22 点。
 *  - 主窗口：life.windows 配了 main.md 的那个会话；没配就把本进程第一个连上来的会话当临时主窗口
 *    （持久化在 <dataDir>/reminders.json；进程级只认一次，热重载不重认；真重启/新进程会重新认）。
 *  - 有文件才提醒：open.md / experience/ / 浮现.md / days/ / 窗口本子 不存在时，对应项不提醒
 *    （ledger 只看是否配了 life.windows）；diary 总是提醒。
 *  - 「今天做了」用 /memory done <项> 记当天（按会话分开记；window:'all' 时各窗口互不影响）。
 *  - 提醒的开关/时间/频率可用 /memory remind <项> [hour=N] [every=N] [on|off] 改（存 reminders.json 的 overrides，不改配置）。
 *  - 机器自动（插件自己补第一层等）默认关：reminders.auto.enabled。
 */
import fs from 'node:fs'
import path from 'node:path'

export const ITEMS = {
  ledger: { label: '流水审核', hint: '窗口流水已自动并进当天日记「窗口流水（自动并）」——看一眼：把重要的补进今天事件/细节，看到错漏标一下' },
  diary: { label: '写日记', hint: '当天日记（days/YYYY-MM-DD.md）写了没有：第一层「今天事件」+ 细节' },
  qingxing: { label: '浮现', hint: '挑一句旧话写进 life/浮现.md' },
  proofread: { label: '校对', hint: '本子 ↔ 日记对一遍：有没有记错、互相矛盾、漏汇总' },
  experience: { label: '经验核对', hint: 'life/experience/ 每条还成不成立（删 / 合 / 过时、升降级）' },
  open: { label: '进行中核对', hint: 'life/open.md 的进行中是否还成立' }
}
export const ITEM_KEYS = Object.keys(ITEMS)

const DAY_MS = 86400000
const BOUND = Symbol.for('dsh-isle.reminders.bound')

function dayOfCST(ms) {
  return new Date(ms + 8 * 3600000).toISOString().slice(0, 10)
}

function hourOfCST(ms) {
  return new Date(ms + 8 * 3600000).getUTCHours()
}

function daysBetween(fromDay, toDay) {
  const a = Date.parse(fromDay + 'T00:00:00Z')
  const b = Date.parse(toDay + 'T00:00:00Z')
  if (!Number.isFinite(a) || !Number.isFinite(b)) return Infinity
  return Math.round((b - a) / DAY_MS)
}

function writeJson(file, value) {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    const tmp = file + '.tmp-' + process.pid
    fs.writeFileSync(tmp, JSON.stringify(value, null, 2))
    fs.renameSync(tmp, file)
  } catch { /* 写不了就算了，不拖累注入 */ }
}

export function createReminders({ dataDir, config, now, canWrite = () => true }) {
  const file = path.join(dataDir, 'reminders.json')
  if (!globalThis[BOUND]) globalThis[BOUND] = new Set()
  const bound = globalThis[BOUND] // 进程级：同一 dataDir 只认一次临时主窗口（热重载不重认）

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

  /** 主窗口：配了就用配的；否则用临时主窗口（本进程第一个连上来的会话）。 */
  function mainSid() {
    return configuredMain() || String(read().main || '')
  }

  /** 新会话连上来时调用：没配主窗口时，把本进程第一个连上来的会话当临时主窗口。 */
  function bindSession(sid) {
    if (configuredMain()) return
    if (bound.has(dataDir)) return
    if (!canWrite()) return
    bound.add(dataDir)
    const r = read()
    r.main = String(sid)
    writeJson(file, r)
  }

  function isMain(sid) {
    return !!sid && String(sid) === mainSid()
  }

  function lifeDir() {
    return config.life?.dir || path.join(config.dataDir, 'life')
  }

  function exists(rel) {
    try {
      return fs.existsSync(path.join(lifeDir(), rel))
    } catch {
      return false
    }
  }

  /** 该项在当前数据里有没有活可干（「有文件才提醒」；读不到就是不适用）。 */
  function applicable(k) {
    if (k === 'diary') return true
    if (k === 'ledger') return Object.keys(config.life?.windows || {}).length > 0
    if (k === 'proofread') return exists('days') || exists('windows')
    if (k === 'experience') return exists('experience/core.md') || exists('experience/INDEX.md')
    if (k === 'open') return exists('open.md')
    if (k === 'qingxing') return exists('浮现.md')
    return false
  }

  /** 某项的有效设置：配置里的默认 + reminders.json overrides（命令改的）。 */
  function itemConf(k, r = read()) {
    const base = config.reminders?.items?.[k] || {}
    const ov = (r.overrides && typeof r.overrides === 'object' && r.overrides[k]) || {}
    const enabled = ov.enabled !== undefined ? ov.enabled !== false : base.enabled !== false
    const hour = Number.isFinite(Number(ov.hour)) ? Number(ov.hour)
      : (Number.isFinite(Number(base.hour)) ? Number(base.hour) : 22)
    const everyDays = Number.isFinite(Number(ov.everyDays)) ? Math.max(1, Math.floor(Number(ov.everyDays)))
      : (Number.isFinite(Number(base.everyDays)) ? Math.max(1, Math.floor(Number(base.everyDays))) : 1)
    return { enabled, hour, everyDays }
  }

  function doneKey(sid, k) {
    return `${sid}:${k}`
  }

  /** 最近一次「做完」的日期（按会话；兼容旧的全局 key）。 */
  function lastDone(r, sid, k) {
    const done = r.done || {}
    const own = done[doneKey(sid, k)]
    if (own) return String(own)
    if (sid === mainSid() && done[k]) return String(done[k]) // 旧格式兼容（按天全局）
    return ''
  }

  function markDone(item, sid) {
    const key = String(item || '').toLowerCase()
    if (!ITEM_KEYS.includes(key)) return { ok: false, text: `没有这一项：${item}（可选：${ITEM_KEYS.join(' / ')}）` }
    if (!canWrite()) return { ok: false, text: '当前是只读模式（没有写租约），不能记。' }
    const r = read()
    if (!r.done || typeof r.done !== 'object') r.done = {}
    // window:'all' → 按当前窗口分开记；默认 window:'main' → 记在主窗口名下（谁标都让主窗口不再提醒）
    const who = config.reminders?.window === 'all' ? String(sid || mainSid()) : String(mainSid() || sid || '')
    r.done[doneKey(who, key)] = dayOfCST(now())
    writeJson(file, r)
    return { ok: true, text: `已记：${ITEMS[key].label} 今天做过了（${r.done[doneKey(who, key)]}），今天不再提醒。` }
  }

  /** 注入块里的提醒文字（只在主窗口有内容；不需要提醒就返回 ''）。 */
  function notice(sid) {
    const cfg = config.reminders || {}
    if (cfg.enabled === false) return ''
    const allWindows = cfg.window === 'all'
    if (!allWindows && !isMain(sid)) return ''
    const r = read()
    const today = dayOfCST(now())
    const hour = hourOfCST(now())
    const on = ITEM_KEYS.filter((k) => applicable(k) && itemConf(k, r).enabled)

    // 装好后第一次见主窗口：说一句提醒已开、每种事都能关/改时间，让当前窗口去问用户。
    if (cfg.ask !== false && r.greeted !== mainSid()) {
      if (!canWrite()) return ''
      r.greeted = mainSid()
      writeJson(file, r)
      const list = on.map((k) => {
        const c = itemConf(k, r)
        return `${ITEMS[k].label}（${c.hour} 点${c.everyDays > 1 ? '，每 ' + c.everyDays + ' 天' : ''}）`
      }).join('、')
      const scope = allWindows ? '每个窗口' : '这个主窗口'
      return `【每日提醒已开启】每天会在${scope}提醒：${list || '（暂时没有适用的项）'}。` +
        `每种事都能关、能改时间（/memory remind <项> hour=N | every=N | on | off，或插件配置 reminders.items），` +
        `/memory done <项> 标今天做过。先问用户要不要这些提醒、想几点提醒。`
    }

    const due = []
    for (const k of on) {
      const c = itemConf(k, r)
      if (hour < c.hour) continue
      const last = lastDone(r, sid, k)
      if (last) {
        if (last === today) continue
        if (c.everyDays > 1 && daysBetween(last, today) < c.everyDays) continue
      }
      due.push(`- ${ITEMS[k].label}：${ITEMS[k].hint}${c.everyDays > 1 ? `（每 ${c.everyDays} 天）` : ''}`)
    }
    if (!due.length) return ''
    return `【每日提醒】今天还有没做的（每项有文件才提醒；都能关、能改时间：/memory remind <项> hour=N | every=N | on | off；先问用户要不要、几点提醒）：\n` +
      due.join('\n') +
      `\n（做了用 /memory done <项> 记一下，今天就不提：${on.join(' / ')}）`
  }

  /** /memory remind 的列表文本。 */
  function describe() {
    const r = read()
    const today = dayOfCST(now())
    const lines = [`每日提醒：${config.reminders?.enabled === false ? '总开关关' : '总开关开'}（window: ${config.reminders?.window || 'main'}）`]
    for (const k of ITEM_KEYS) {
      const c = itemConf(k, r)
      const last = mainSid() ? lastDone(r, mainSid(), k) : ''
      let state = ''
      if (!applicable(k)) state = '（没文件，暂不提醒）'
      else if (!c.enabled) state = '（关）'
      else if (last) state = last === today ? '（今天做过了）' : `（上次 ${last}，${daysBetween(last, today)} 天前）`
      else state = '（还没做过）'
      lines.push(`  ${k}（${ITEMS[k].label}）：${c.enabled ? '开' : '关'}，${c.hour} 点，每 ${c.everyDays} 天${state}`)
    }
    lines.push('用法：/memory remind <项> hour=<0-23> | every=<N> | on | off | reset')
    return lines
  }

  /** 改某一项的提醒设置（存 overrides，不动配置）。patch: { enabled?, hour?, everyDays? } 或 reset:true。 */
  function setRemind(item, patch = {}) {
    const key = String(item || '').toLowerCase()
    if (!ITEM_KEYS.includes(key)) return { ok: false, text: `没有这一项：${item}（可选：${ITEM_KEYS.join(' / ')}）` }
    if (!canWrite()) return { ok: false, text: '当前是只读模式（没有写租约），不能改。' }
    const r = read()
    if (!r.overrides || typeof r.overrides !== 'object') r.overrides = {}
    if (patch.reset === true) {
      delete r.overrides[key]
      writeJson(file, r)
      return { ok: true, text: `已恢复 ${key}（${ITEMS[key].label}）的默认提醒设置。` }
    }
    const cur = { ...(r.overrides[key] || {}) }
    if (patch.enabled !== undefined) cur.enabled = !!patch.enabled
    if (patch.hour !== undefined) {
      const h = Number(patch.hour)
      if (!Number.isInteger(h) || h < 0 || h > 23) return { ok: false, text: 'hour 要 0–23 的整数。' }
      cur.hour = h
    }
    if (patch.everyDays !== undefined) {
      const n = Number(patch.everyDays)
      if (!Number.isInteger(n) || n < 1 || n > 365) return { ok: false, text: 'every 要 1–365 的整数。' }
      cur.everyDays = n
    }
    r.overrides[key] = cur
    writeJson(file, r)
    const c = itemConf(key, r)
    return { ok: true, text: `已改 ${key}（${ITEMS[key].label}）：${c.enabled ? '开' : '关'}，${c.hour} 点，每 ${c.everyDays} 天。` }
  }

  return { mainSid, bindSession, isMain, markDone, notice, describe, setRemind }
}
