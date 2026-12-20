/**
 * 容量与驱逐：事实有上限、外文库有保留期，超限只「搬走」不删除。
 *
 * 纯函数，便于单测；真实落盘由 runtime / commands 调用。
 */

export const DEFAULT_CAPACITY = Object.freeze({
  maxActiveFacts: 400,
  maxTotalFacts: 2000,
  eventsRetentionMonths: 12,
  warnRatio: 0.8
})

/** 容量等级：ok / warn / full，供 status 与告警。 */
export function capacityLevel(count, max, warnRatio = 0.8) {
  const limit = Number(max) || 0
  if (limit <= 0) return 'ok'
  const used = Number(count) || 0
  if (used >= limit) return 'full'
  if (used >= limit * warnRatio) return 'warn'
  return 'ok'
}

/**
 * 选出要驱逐的事实（按权重从低到高）。
 * 只返回 id，调用方负责标记 archived + archivedReason='capacity'。
 * @param {Array} rows  事实行（含 archived / weight）
 * @param {{ maxActive?:number, maxTotal?:number }} limits
 * @param {(row:any)=>number} weightOf
 */
export function planEviction(rows = [], limits = {}, weightOf = () => 0) {
  const maxActive = Number(limits.maxActive ?? DEFAULT_CAPACITY.maxActiveFacts)
  const maxTotal = Number(limits.maxTotal ?? DEFAULT_CAPACITY.maxTotalFacts)
  const active = rows.filter((row) => row && row.archived !== true)
  const victims = []

  // ① 活跃数超限：先驱逐权重最低的。
  if (active.length > maxActive) {
    const ordered = [...active].sort((a, b) => weightOf(a) - weightOf(b))
    const overflow = active.length - maxActive
    for (const row of ordered.slice(0, overflow)) victims.push(row.id)
  }
  // ② 总行数超限：最老且清晰的先走（forgotten 本来就要归档，跳过）。
  if (rows.length > maxTotal) {
    const candidates = rows
      .filter((row) => row && row.archived !== true && row.clarity !== 'forgotten' && !victims.includes(row.id))
      .sort((a, b) => Number(a.createdAt ?? a.from?.at ?? 0) - Number(b.createdAt ?? b.from?.at ?? 0))
    const overflow = rows.length - maxTotal
    for (const row of candidates.slice(0, Math.max(0, overflow))) victims.push(row.id)
  }
  return victims
}

/**
 * 外文库保留期：返回应该删除的分片文件名（最旧的、超出保留月的）。
 * 当前月与上月永不删除。
 */
export function planPruneShards(shardNames = [], { keepMonths = 0, now = Date.now() } = {}) {
  if (!Number.isFinite(Number(keepMonths)) || Number(keepMonths) <= 0) return [] // 0 = 永不清理（原文只留本地、不注入）
  const cutoff = new Date(now)
  cutoff.setDate(1)
  cutoff.setMonth(cutoff.getMonth() - Math.max(2, keepMonths))
  const cutoffKey = `${cutoff.getFullYear()}-${String(cutoff.getMonth() + 1).padStart(2, '0')}`
  return shardNames
    .filter((name) => /^\d{4}-\d{2}\.jsonl$/.test(name))
    .filter((name) => name.slice(0, 7) < cutoffKey)
}

/** 事实库容量统计（status 用）。 */
export function factsCapacity(rows = [], limits = {}) {
  const active = rows.filter((row) => row && row.archived !== true).length
  return {
    active,
    total: rows.length,
    maxActive: Number(limits.maxActiveFacts ?? DEFAULT_CAPACITY.maxActiveFacts),
    maxTotal: Number(limits.maxTotalFacts ?? DEFAULT_CAPACITY.maxTotalFacts),
    level: capacityLevel(active, limits.maxActiveFacts ?? DEFAULT_CAPACITY.maxActiveFacts, limits.warnRatio ?? 0.8)
  }
}
