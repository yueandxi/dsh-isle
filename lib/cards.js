/**
 * 记忆卡（叙事视图）：清晰度阶梯。
 *
 * 行为规则借鉴 SurfCore 的衰减卡（同日的「记忆」概念），独立实现：
 *   ① 五档清晰度 vivid → clear → fuzzy → trace → forgotten，每次最多移动一格；
 *   ② 被提到（注入命中）升一档，复习效应；
 *   ③ 「最初」独立于「重要」：initial 标记不会被彻底遗忘；
 *   ④ 主人相关且重要度够高 → 保底，永不忘；
 *   ⑤ 最近 N 天保底 clear；
 *   ⑥ 关机会漏跑，补跑最多 catchUpDays 天；
 *   ⑦ 每天 dailyHour 点之后才做日衰减（不是过零点就做）。
 *
 * 只处理「会忘的那一份」；忘记 = 移出注入卡，事实文件里仍然保留，可被 archive 检索。
 */

export const CLARITY_ORDER = Object.freeze(['vivid', 'clear', 'fuzzy', 'trace', 'forgotten'])

/** 清晰度对权重的放大/衰减系数（clear = 1，基线不变）。 */
export const CLARITY_FACTOR = Object.freeze({
  vivid: 1.15,
  clear: 1.0,
  fuzzy: 0.8,
  trace: 0.55,
  forgotten: 0
})

export const DEFAULT_DECAY = Object.freeze({
  enabled: true,
  recentDays: 7,
  fuzzyAfterDays: 7,
  forgetAfterDays: 60,
  dailyHour: 4,
  catchUpDays: 30,
  minOwnerImportance: 65
})

const DAY = 86400000

export function clarityFactor(record) {
  const clarity = CLARITY_ORDER.includes(record?.clarity) ? record.clarity : 'clear'
  return CLARITY_FACTOR[clarity] ?? 1
}

export function dayKey(ms) {
  const d = new Date(Number.isFinite(ms) ? ms : Date.now())
  const p = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
}

/** 存档日期只有合法且在现在之前才采信，否则视为没有记录。 */
export function restoredDay(value, now = Date.now()) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null
  const stamp = Date.parse(`${value}T00:00:00Z`)
  if (!Number.isFinite(stamp) || new Date(stamp).toISOString().slice(0, 10) !== value) return null
  return value <= dayKey(now) ? value : null
}

/** 这条记忆「按人类规律」现在该有多清楚。 */
export function targetClarity(record, cfg = DEFAULT_DECAY, now = Date.now()) {
  if (!record) return 'forgotten'
  if (record.pinned === true) return 'vivid'

  const at = Number(record.from?.at ?? record.createdAt) || now
  const seen = Number(record.lastSeenAt ?? record.lastHit ?? at) || at
  const ageDays = Math.max(0, (now - at) / DAY)
  const seenDays = Math.max(0, (now - seen) / DAY)

  const protectedInitial = record.initial === true
  const ownerVital = record.to?.owner === true && Number(record.importance) >= (cfg.minOwnerImportance ?? 65)

  if (!protectedInitial && !ownerVital && ageDays > (cfg.forgetAfterDays ?? 60) && Number(record.importance) < 50) {
    return 'forgotten'
  }

  let retention = Number(record.importance) || 0
  retention += Math.min(12, (Number(record.recallCount) || 0) * 2)
  if (ageDays <= (cfg.recentDays ?? 7)) retention += 18
  if (seenDays <= 2) retention += 8
  const penalty = ownerVital || protectedInitial ? 0.12 : 0.35
  retention -= Math.min(80, Math.max(0, ageDays - (cfg.fuzzyAfterDays ?? 7)) * penalty)
  if (ownerVital || protectedInitial) retention = Math.max(retention, 55)
  if (ageDays <= (cfg.recentDays ?? 7)) retention = Math.max(retention, 50)

  if (retention >= 68) return 'vivid'
  if (retention >= 46) return 'clear'
  if (retention >= 24) return 'fuzzy'
  if (retention >= 12) return 'trace'
  return 'forgotten'
}

/**
 * 单日衰减：每条最多移动一格。
 * @returns {{ changed:boolean, rows:Array, forgotten:Array }}
 */
export function applyDailyDecay(rows = [], cfg = DEFAULT_DECAY, now = Date.now()) {
  const keep = []
  const forgotten = []
  let changed = false
  for (const record of rows) {
    if (!record || typeof record !== 'object') continue
    const cur = CLARITY_ORDER.includes(record.clarity) ? record.clarity : 'clear'
    const curIdx = CLARITY_ORDER.indexOf(cur)
    const tgtIdx = CLARITY_ORDER.indexOf(targetClarity(record, cfg, now))
    if (tgtIdx > curIdx) {
      const next = CLARITY_ORDER[curIdx + 1]
      if (next === 'forgotten') {
        record.clarity = 'forgotten'
        forgotten.push(record)
        changed = true
        // 忘记 = 移出注入卡，事实行仍然保留（保留在 facts 文件里）。
        continue
      }
      record.clarity = next
      record.decaySteps = (Number(record.decaySteps) || 0) + 1
      changed = true
    } else if (tgtIdx < curIdx) {
      record.clarity = CLARITY_ORDER[curIdx - 1]
      changed = true
    }
    keep.push(record)
  }
  return { changed, rows: keep, forgotten }
}

/** 今天该不该做日衰减（到 dailyHour 之后才做）。 */
export function needsDailyDecay(lastDecayDay, cfg = DEFAULT_DECAY, now = Date.now()) {
  if (!cfg.enabled) return false
  if (lastDecayDay === dayKey(now)) return false
  return new Date(now).getHours() >= (cfg.dailyHour ?? 4)
}

/** 两次维护之间隔了几天（关机一周要补跑，最多补 catchUpDays 天）。 */
export function decayDaysBetween(lastDay, now = Date.now(), maxDays = 30) {
  if (!lastDay) return 1
  const from = Date.parse(`${lastDay}T00:00:00`)
  if (!Number.isFinite(from)) return 1
  return Math.max(1, Math.min(maxDays, Math.floor((now - from) / DAY)))
}

/** 补跑：最多 catchUpDays 天，每天每条最多一格，遇到 forgotten 停止。 */
export function runDecay(rows = [], lastDecayDay = null, cfg = DEFAULT_DECAY, now = Date.now()) {
  const days = decayDaysBetween(lastDecayDay, now, cfg.catchUpDays ?? 30)
  let current = rows
  const forgotten = []
  let changed = false
  for (let i = 0; i < days; i += 1) {
    const result = applyDailyDecay(current, cfg, now)
    current = result.rows
    forgotten.push(...result.forgotten)
    changed = changed || result.changed
  }
  return { changed, rows: current, forgotten, days }
}

/** 被提到 = 复习。 */
export function touchRecord(record, now = Date.now()) {
  if (!record) return record
  record.lastSeenAt = now
  record.recallCount = (Number(record.recallCount) || 0) + 1
  return record
}

/** 清晰度直方图，供 /memory status。 */
export function clarityHistogram(rows = []) {
  const out = { vivid: 0, clear: 0, fuzzy: 0, trace: 0, forgotten: 0 }
  for (const record of rows) {
    const key = CLARITY_ORDER.includes(record?.clarity) ? record.clarity : 'clear'
    out[key] += 1
  }
  return out
}
