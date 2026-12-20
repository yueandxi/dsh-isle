/**
 * 长期事实（L3 的载体）：按会话分区，v2 起带清晰度、来源身份与重要度。
 *
 * 与原文库分离：它是一小组每轮都在的高价值事实，不靠现查。
 * v2 变化：
 *   - clarity（vivid/clear/fuzzy/trace/forgotten）+ importance + initial + pinned；
 *   - from/to 身份（谁说的、能给谁看），见 identity.js；
 *   - 每日衰减：忘记 = 移出注入卡但保留事实行，archivedReason 记录原因；
 *   - 迁移：读到 v1 行自动补默认值，首次改写前留 facts/<sid>.jsonl.bak-v1。
 */

import fs from 'node:fs'
import path from 'node:path'

import { normalizeText, readJsonl, sidSafe, uid, writeJsonAtomic } from './util.js'
import { TAG_BASE, weightOf } from './weights.js'
import { CLARITY_ORDER, clarityHistogram, needsDailyDecay, restoredDay, runDecay, touchRecord } from './cards.js'
import { makeFrom, makeTo } from './identity.js'
import { gramsOf } from './search.js'

export const FACTS_VERSION = 2

/** 跨会话共享的事实作用域：任何会话注入时都会带上这里的卡。 */
export const GLOBAL_SCOPE = '_global'

/** 自动抽取规则：只认明确的自我陈述，宁缺毋滥。v7：删 agreement（约定进 open 承诺小节，不自动抽）。 */
const AUTO_RULES = [
  { tag: 'identity', re: /(?:我(?:叫|的名字(?:是|叫))|我的昵称|my name is|call me)/i },
  { tag: 'preference', re: /(?:我(?:更|最)?(?:喜欢|爱|讨厌|不喜欢|偏好)|i (?:like|love|hate|prefer))/i }
]

/** 外部/转述来源词：出现就不当“我自己的陈述”抽（宁缺毋滥；只放强外部词，别放“说/朋友”这类会误杀的单字）。 */
const EXTERNAL_WORDS = /(他|她|它|他们|她们|它们|某人|别人|视频|博主|UP|文章|B站|听说|转述|链接|https?:\/\/)/

/** 第三人称转述句式：“我 + 别人（1-3 字）+ 以为/觉得/认为/说/讲”；“我觉得/我认为”不拦。 */
const THIRD_PARTY = /^我(?!觉得|认为)(.{1,3})(以为|觉得|认为|说|讲)/

/** 从一条用户消息里抽取候选事实（保守：必须以“我/我的”开头、且无外部来源词）。 */
export function autoExtract(text) {
  const source = String(text ?? '').replace(/\s+/g, ' ').trim()
  if (source.length < 4 || source.length > 240) return null
  if (!/^我/.test(source)) return null // 必须“我/我的”作主语开头（防“小明说我喜欢猫”）
  if (EXTERNAL_WORDS.test(source)) return null
  if (THIRD_PARTY.test(source)) return null // 防“我妈说/我室友以为我喜欢猫”
  for (const rule of AUTO_RULES) {
    if (rule.re.test(source)) {
      return { text: source.slice(0, 120), tag: rule.tag }
    }
  }
  return null
}

/** bigram Jaccard：新旧事实「同主题」的判据（同 tag + 相似度 ≥0.5 视为取代）。 */
function similarity(a, b) {
  const ga = gramsOf(normalizeText(a))
  const gb = gramsOf(normalizeText(b))
  if (ga.size === 0 || gb.size === 0) return 0
  let inter = 0
  for (const gram of ga) if (gb.has(gram)) inter += 1
  const union = ga.size + gb.size - inter
  return union === 0 ? 0 : inter / union
}

/** v1 → v2：补齐清晰度、重要度与身份字段（幂等）。 */
export function migrateFactRow(row) {
  if (!row || typeof row !== 'object' || Array.isArray(row)) return row
  if (Number(row.v) >= FACTS_VERSION) return row
  const createdAt = Number(row.createdAt) || 0
  const baseWeight = Number(row.baseWeight)
  const importance = Number.isFinite(row.importance)
    ? Math.round(row.importance)
    : Math.max(1, Math.min(100, Math.round((Number.isFinite(baseWeight) ? baseWeight : 1.5) * 20)))
  return {
    ...row,
    v: FACTS_VERSION,
    clarity: CLARITY_ORDER.includes(row.clarity) ? row.clarity : 'clear',
    importance,
    initial: row.initial === true,
    pinned: row.pinned === true,
    recallCount: Number(row.recallCount) || Number(row.hits) || 0,
    lastSeenAt: Number(row.lastSeenAt) || Number(row.lastHit) || createdAt,
    archivedReason: row.archivedReason ?? (row.archived === true ? 'legacy' : null),
    from: row.from ?? makeFrom({ sessionId: row.sid, at: createdAt }),
    to: row.to ?? makeTo({ owner: true, sensitive: false, circle: row.sid ? [String(row.sid)] : [] })
  }
}

function writeJsonl(file, rows) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const tmp = `${file}.${process.pid}.${Date.now().toString(36)}.tmp`
  fs.writeFileSync(tmp, rows.map((row) => JSON.stringify(row)).join('\n') + '\n', 'utf8')
  fs.renameSync(tmp, file)
}

/** 首次改写前留一份 v1 原件，迁移失败可人工回滚。 */
function backupOnce(file) {
  const backup = file + '.bak-v1'
  if (fs.existsSync(backup) || !fs.existsSync(file)) return
  try {
    fs.copyFileSync(file, backup)
  } catch {
    // 备份失败不阻断迁移。
  }
}

export function createFacts({ dir, config, now = () => Date.now() } = {}) {
  if (!dir) throw new Error('createFacts: dir is required')
  if (!config) throw new Error('createFacts: config is required')
  const root = path.join(dir, 'facts')
  const stateFile = path.join(root, '_state.json')
  const caches = new Map()

  const fileOf = (sid) => path.join(root, `${sidSafe(sid)}.jsonl`)

  function readState() {
    try {
      const parsed = JSON.parse(fs.readFileSync(stateFile, 'utf8'))
      return parsed && typeof parsed === 'object' ? parsed : {}
    } catch {
      return {}
    }
  }

  function writeState(state) {
    try {
      writeJsonAtomic(stateFile, state)
    } catch {
      // 状态写失败只影响补跑天数，不影响事实本身。
    }
  }

  /** 身份类事实的最低重要度（保底不衰减）。agreement 已废止，不再保底。 */
  function minImportance(tagName) {
    if (tagName === 'identity') {
      return Math.max(65, Number(config.decay?.minOwnerImportance ?? 65))
    }
    return 1
  }

  function load(sid) {
    const key = String(sid ?? '')
    const cached = caches.get(key)
    const file = fileOf(key)
    let mtime = 0
    try {
      mtime = fs.statSync(file).mtimeMs
    } catch {
      mtime = 0
    }
    if (cached && cached.mtime === mtime) return cached.facts

    const raw = readJsonl(file).filter((fact) => fact && typeof fact.text === 'string')
    let dirty = false
    const facts = raw.map((row) => {
      const next = migrateFactRow(row)
      if (next !== row) dirty = true
      // 身份/约定类保底：旧记录低于阈值时抬一次（幂等，不反复写盘）
      const minImp = minImportance(next.tag)
      if (!next.importanceRaised && Number(next.importance) < minImp) {
        next.importance = minImp
        next.importanceRaised = true
        dirty = true
      }
      return next
    })
    if (dirty) {
      backupOnce(file)
      writeJsonl(file, facts)
      try {
        mtime = fs.statSync(file).mtimeMs
      } catch {
        mtime = 0
      }
    }
    caches.set(key, { mtime, facts })
    return facts
  }

  function save(sid, facts) {
    const key = String(sid ?? '')
    const file = fileOf(key)
    writeJsonl(file, facts)
    let mtime = 0
    try {
      mtime = fs.statSync(file).mtimeMs
    } catch {
      mtime = 0
    }
    caches.set(key, { mtime, facts })
  }

  function addFact(sid, { text, tag = 'misc', source = 'manual', baseWeight, importance, from, to, pinned, initial } = {}) {
    const key = String(sid ?? '')
    const clean = String(text ?? '').trim().slice(0, 200)
    if (!clean) throw new Error('addFact: text must not be empty')
    const facts = load(key)
    const normalized = normalizeText(clean)
    const existing = facts.find((fact) => !fact.archived && normalizeText(fact.text) === normalized)
    if (existing) {
      return { fact: bump(key, existing.id), duplicate: true }
    }
    const tagName = TAG_BASE[tag] ? tag : 'misc'
    const ts = now()
    const baseWeightValue = Number.isFinite(baseWeight) ? baseWeight : TAG_BASE[tagName]
    const fact = {
      id: uid('f'),
      v: FACTS_VERSION,
      sid: key,
      tag: tagName,
      text: clean,
      baseWeight: baseWeightValue,
      importance: Math.max(
        minImportance(tagName),
        Math.min(100, Number.isFinite(importance) ? Math.round(importance) : Math.round(baseWeightValue * 20))
      ),
      clarity: 'clear',
      initial: initial === true,
      pinned: pinned === true,
      hits: 0,
      recallCount: 0,
      lastHit: ts,
      lastSeenAt: ts,
      createdAt: ts,
      archived: false,
      archivedReason: null,
      from: from ?? makeFrom({ sessionId: key, at: ts }),
      to: to ?? makeTo({ owner: true, sensitive: false, circle: key ? [key] : [] }),
      source
    }
    facts.push(fact)
    // 取代链：同 tag、内容相似的新事实，把旧事实标 supersededBy（不删、不归档，留疤）。
    const superseded = []
    for (const old of facts) {
      if (old === fact || old.archived || old.supersededBy || old.tag !== tagName) continue
      // 取代：identity 单独高阈值（≥0.8）且不走包含；其他 0.5 相似度或“长文本包含”（≥10 字）
      const contains =
        old.tag !== 'identity' &&
        old.text.length >= 10 &&
        (clean.includes(old.text) || old.text.includes(clean)) &&
        Math.abs(clean.length - old.text.length) <= Math.min(6, old.text.length * 0.3)
      const threshold = old.tag === 'identity' ? 0.8 : 0.5
      if (similarity(old.text, clean) >= threshold || contains) {
        old.supersededBy = fact.id
        superseded.push(old.id)
      }
    }
    capSession(key, facts, tagName)
    save(key, facts)
    return { fact, duplicate: false, superseded }
  }

  /** 超过单会话上限时归档权重最低的一条（不动新写入的）。 */
  function capSession(sid, facts, keepTag) {
    const active = facts.filter((fact) => !fact.archived)
    const limit = config.facts.maxPerSession
    if (active.length <= limit) return
    let victim = null
    let victimWeight = Infinity
    for (const fact of active) {
      if (fact.tag === keepTag && fact.id === active[active.length - 1]?.id) continue
      const weight = weightOf(fact, config.weights, now())
      if (weight < victimWeight) {
        victim = fact
        victimWeight = weight
      }
    }
    if (victim) {
      victim.archived = true
      victim.archivedReason = 'capacity'
    }
  }

  function bump(sid, id) {
    const key = String(sid ?? '')
    const facts = load(key)
    const fact = facts.find((item) => item.id === id)
    if (!fact) return null
    fact.hits = (Number(fact.hits) || 0) + 1
    fact.lastHit = now()
    touchRecord(fact, now())
    save(key, facts)
    return fact
  }

  function bumpMany(sid, ids) {
    const key = String(sid ?? '')
    const wanted = new Set((ids ?? []).map(String))
    if (wanted.size === 0) return
    const facts = load(key)
    const ts = now()
    let changed = false
    for (const fact of facts) {
      if (!wanted.has(fact.id)) continue
      fact.hits = (Number(fact.hits) || 0) + 1
      fact.lastHit = ts
      touchRecord(fact, ts)
      changed = true
    }
    if (changed) save(key, facts)
  }

  function archive(sid, id, reason = 'manual') {
    const key = String(sid ?? '')
    const facts = load(key)
    const fact = facts.find((item) => item.id === id)
    if (!fact) return false
    fact.archived = true
    fact.archivedReason = reason
    save(key, facts)
    return true
  }

  function list(sid) {
    return load(String(sid ?? ''))
  }

  /** 清晰度排名：vivid 最低（最好），forgotten 最高。 */
  function clarityRank(record) {
    const key = CLARITY_ORDER.includes(record?.clarity) ? record.clarity : 'clear'
    return CLARITY_ORDER.indexOf(key)
  }

  /**
   * 活跃事实按权重排序（注入与 /memory facts 共用）。
   * @param {{ max?:number, minWeight?:number, minClarity?:string }} options
   */
  function top(sid, { max = 20, minWeight = -Infinity, minClarity = 'fuzzy' } = {}) {
    const allowedRank = CLARITY_ORDER.indexOf(minClarity)
    const key = String(sid ?? '')
    const scopes = key === GLOBAL_SCOPE ? [GLOBAL_SCOPE] : [key, GLOBAL_SCOPE]
    const rows = []
    for (const scope of scopes) {
      for (const fact of load(scope)) {
        if (fact.archived || fact.supersededBy || clarityRank(fact) > allowedRank) continue
        rows.push({ fact, weight: weightOf(fact, config.weights, now()) })
      }
    }
    return rows
      .filter((row) => row.weight >= minWeight)
      .sort((a, b) => b.weight - a.weight)
      .slice(0, max)
  }

  /** 已忘/已归档的事实（/memory archive 用）。 */
  function archived(sid, { query = '', max = 20, at = now() } = {}) {
    const q = String(query ?? '').trim()
    return load(String(sid ?? ''))
      .filter((fact) => fact.archived === true || fact.supersededBy || clarityRank(fact) >= CLARITY_ORDER.indexOf('trace'))
      .filter((fact) => (q ? String(fact.text).includes(q) : true))
      .map((fact) => ({ fact, weight: weightOf(fact, config.weights, at) }))
      .sort((a, b) => Number(b.fact.createdAt) - Number(a.fact.createdAt))
      .slice(0, max)
  }

  /**
   * 每日衰减：每条最多退一档，忘记的移出注入卡但保留事实行。
   * @returns {{ changed:boolean, days:number, forgotten:string[] }}
   */
  function decay(sid, { at = now(), cfg = config.decay ?? {}, force = false } = {}) {
    const key = String(sid ?? '')
    const facts = load(key)
    const state = readState()
    const lastDay = restoredDay(state.decay?.[key], at)
    if (!force && !needsDailyDecay(lastDay, cfg, at)) {
      return { changed: false, days: 0, forgotten: [] }
    }
    const result = runDecay(facts.filter((fact) => !fact.archived), lastDay, cfg, at)
    const forgottenIds = result.forgotten.map((row) => row.id)
    const forgottenSet = new Set(forgottenIds)
    const kept = facts
      .filter((fact) => !forgottenSet.has(fact.id))
      .concat(result.forgotten.map((row) => ({ ...row, archived: true, archivedReason: 'decay' })))
    save(key, kept)
    state.decay = { ...(state.decay ?? {}), [key]: dayKeyOf(at) }
    writeState(state)
    return { changed: result.changed || forgottenIds.length > 0, days: result.days, forgotten: forgottenIds }
  }

  /** 单会话统计：供 /memory status 与容量告警。 */
  function stats(sid) {
    const facts = load(String(sid ?? ''))
    const active = facts.filter((fact) => !fact.archived)
    return {
      total: facts.length,
      active: active.length,
      archived: facts.length - active.length,
      clarity: clarityHistogram(active),
      initial: active.filter((fact) => fact.initial === true).length,
      pinned: active.filter((fact) => fact.pinned === true).length,
      lastDecayDay: restoredDay(readState().decay?.[String(sid ?? '')], now())
    }
  }

  function replaceAll(sid, rows) {
    save(String(sid ?? ''), rows.map((row) => migrateFactRow(row)))
  }

  return { addFact, bump, bumpMany, archive, list, top, archived, decay, stats, replaceAll, load, save }
}

function dayKeyOf(ms) {
  const d = new Date(Number.isFinite(ms) ? ms : Date.now())
  const p = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
}
