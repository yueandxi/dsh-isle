/**
 * 引用动态权重：基础权重 + 命中加成 − 时间衰减，再乘清晰度系数。
 * 权重只影响「注不注入、排多前」，不删除记录（对应「AI 不该主动遗忘」）。
 */

import { clarityFactor } from './cards.js'

export const DAY_MS = 86400000

/** tag → 基础权重。分值越大越该被记住。 */
export const TAG_BASE = Object.freeze({
  identity: 3.0,
  agreement: 3.0,
  emotion: 3.0,
  preference: 2.5,
  meme: 1.6,
  misc: 1.3
})

export const TAG_NAMES = Object.freeze(Object.keys(TAG_BASE))

/** 当前有效权重（v2：叠加清晰度系数；缺省 clarity 视为 clear，系数 1）。 */
export function weightOf(fact, weights = {}, now = Date.now()) {
  const cfg = {
    decayPerDay: 0.1,
    decayIntervalDays: 3,
    hitBonus: 0.5,
    hitBonusCap: 1.5,
    clarityWeight: true,
    ...weights
  }
  const base = Number.isFinite(fact?.baseWeight) ? fact.baseWeight : (TAG_BASE[fact?.tag] ?? TAG_BASE.misc)
  const hits = Math.max(0, Number(fact?.hits) || 0)
  const bonus = Math.min(cfg.hitBonusCap, hits * cfg.hitBonus)
  const from = Number.isFinite(fact?.lastHit) ? fact.lastHit : Number(fact?.createdAt) || now
  const days = Math.max(0, (now - from) / DAY_MS)
  const decay = cfg.decayPerDay * Math.floor(days / Math.max(1, cfg.decayIntervalDays))
  const raw = base + bonus - decay
  const factor = cfg.clarityWeight === false ? 1 : clarityFactor(fact)
  return raw * factor
}

/** 供 /memory facts 排序的权重包装。 */
export function rankFacts(facts, weights, now) {
  return (facts ?? [])
    .map((fact) => ({ fact, weight: weightOf(fact, weights, now) }))
    .sort((a, b) => b.weight - a.weight)
}
