/**
 * 配置：默认值、深合并、范围校验。
 * 校验失败在插件加载时直接抛错（fail fast）；未知字段只告警，不阻断。
 *
 * v2 新增：decay（清晰度阶梯）、admission（写入准入/租约）、
 * visibility（脱敏）、capacity（容量上限）、injection.layout（注入块布局）。
 */

import os from 'node:os'
import path from 'node:path'

export const DEFAULTS = Object.freeze({
  dataDir: '',
  recallScope: 'session',
  capture: {
    user: true,
    assistant: true,
    toolResults: false,
    maxTextChars: 4000,
    minChars: 2,
    dedupeWindowMs: 600000
  },
  injection: {
    enabled: true,
    order: 110,
    layout: 'flat',
    minClarity: 'fuzzy',
    maxFacts: 20,
    maxFactChars: 900,
    maxRecall: 3,
    maxRecallChars: 600,
    totalChars: 1800,
    recallEnabled: true
  },
  life: {
    enabled: true,
    dir: '',
    person: 'owner',
    totalChars: 7000,
    windows: {}, // 2027-01-01：11 层预算合计 6410 + 标题/空行等 ~155 ≤ 7000
    experience: { enabled: true, totalChars: 2500, pageChars: 0 }, // 经验层：常驻池（core+INDEX）；pages 摘要页默认不注入（0=靠自觉 read；>0 才常驻，全部 pages 合计预算）
    live: { enabled: true, maxChars: 800, hours: 24, days: 1, file: 'live.md', byWindow: {} }, // 活页·今天的事：三窗共享、独立预算；hours=看最近几小时（12-28 雪月定，滚动窗），days 旧配置兼容；byWindow=按窗口覆盖 { maxChars, hours }
    // 人物按内容来源分页：QQ 群号 → 地方页名（places/<页>.md）；b站评论触发词。
    places: { groups: {}, biliTriggers: [] }
  },
  weights: {
    decayPerDay: 0.1,
    decayIntervalDays: 3,
    hitBonus: 0.5,
    hitBonusCap: 1.5,
    clarityWeight: true,
    archiveThreshold: 1.0
  },
  facts: {
    maxPerSession: 200,
    autoExtract: true,
    maxPromoted: 10
  },
  decay: {
    enabled: true,
    recentDays: 7,
    fuzzyAfterDays: 7,
    forgetAfterDays: 60,
    dailyHour: 4,
    catchUpDays: 30,
    minOwnerImportance: 65
  },
  admission: {
    enabled: true,
    leaseMs: 180000
  },
  visibility: {
    redact: true,
    ownerOnlySensitive: true
  },
  capacity: {
    maxActiveFacts: 400,
    maxTotalFacts: 2000,
    eventsRetentionMonths: 0,
    warnRatio: 0.8
  },
  review: {
    onIdle: true,
    mergeSimilarity: 0.85,
    citationTtlDays: 30
  },
  idle: {
    enabled: true,
    idleMinutes: 30,
    pressureRatio: 0.6,
    highPressureRatio: 0.8,
    cooldownMinutes: 30,
    minTurns: 8,
    tickSeconds: 60,
    maxRecallDocs: 50000,
    // 12-27 雪月定「按事压」：本窗在活页「今天的事」新写一条（一件事/话题收尾）→ 空闲后压一次（不看压力/闲置时长）
    // 开源默认关（配了 life.windows + 用活页的人自己开）；本地 profile 显式开。minTurns=1：夜游一次唤醒/QQ 短话题也算
    topicEnd: { enabled: false, cooldownMinutes: 10, minTurns: 1 },
    bySession: {}
  },
  commands: { enabled: true },
  search: { aliases: [] },
  ledger: { auto: true }, // 自动把窗口本子新增流水并进当天日记（只搬运不判断）
  reminders: {
    enabled: true,
    window: 'main',
    ask: true,
    items: {
      ledger: { enabled: true, hour: 22, everyDays: 1 },
      diary: { enabled: true, hour: 22, everyDays: 1 },
      qingxing: { enabled: true, hour: 22, everyDays: 1 },
      proofread: { enabled: true, hour: 22, everyDays: 1 },
      experience: { enabled: true, hour: 22, everyDays: 7 }, // 经验核对不用天天做
      open: { enabled: true, hour: 22, everyDays: 1 }
    },
    auto: { enabled: false } // 机器自动（插件自己补写/审）默认关
  }
})

const KNOWN = {
  '': ['dataDir', 'recallScope', 'capture', 'injection', 'life', 'weights', 'facts', 'decay', 'admission', 'visibility', 'capacity', 'review', 'idle', 'commands', 'search', 'reminders', 'ledger'],
  capture: ['user', 'assistant', 'toolResults', 'maxTextChars', 'minChars', 'dedupeWindowMs'],
  injection: ['enabled', 'order', 'layout', 'minClarity', 'maxFacts', 'maxFactChars', 'maxRecall', 'maxRecallChars', 'totalChars', 'recallEnabled'],
  life: ['enabled', 'dir', 'person', 'totalChars', 'experience', 'live', 'places', 'windows'],
  weights: ['decayPerDay', 'decayIntervalDays', 'hitBonus', 'hitBonusCap', 'clarityWeight', 'archiveThreshold'],
  facts: ['maxPerSession', 'autoExtract', 'maxPromoted'],
  decay: ['enabled', 'recentDays', 'fuzzyAfterDays', 'forgetAfterDays', 'dailyHour', 'catchUpDays', 'minOwnerImportance'],
  admission: ['enabled', 'leaseMs'],
  visibility: ['redact', 'ownerOnlySensitive'],
  capacity: ['maxActiveFacts', 'maxTotalFacts', 'eventsRetentionMonths', 'warnRatio'],
  review: ['onIdle', 'mergeSimilarity', 'citationTtlDays'],
  idle: ['enabled', 'idleMinutes', 'pressureRatio', 'highPressureRatio', 'cooldownMinutes', 'minTurns', 'tickSeconds', 'maxRecallDocs', 'topicEnd', 'bySession'],
  commands: ['enabled'],
  search: ['aliases'],
  reminders: ['enabled', 'window', 'ask', 'items', 'auto'],
  ledger: ['auto']
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function deepMerge(target, source) {
  if (!isPlainObject(source)) return target
  const out = Array.isArray(target) ? [...target] : { ...target }
  for (const [key, value] of Object.entries(source)) {
    out[key] = isPlainObject(value) && isPlainObject(out[key]) ? deepMerge(out[key], value) : value
  }
  return out
}

function collectWarnings(raw) {
  const warnings = []
  if (!isPlainObject(raw)) return warnings
  for (const key of Object.keys(raw)) {
    if (!KNOWN[''].includes(key)) warnings.push(`unknown config key: ${key}`)
  }
  for (const group of Object.keys(KNOWN)) {
    if (group === '') continue
    const section = raw[group]
    if (!isPlainObject(section)) continue
    for (const key of Object.keys(section)) {
      if (!KNOWN[group].includes(key)) warnings.push(`unknown config key: ${group}.${key}`)
    }
  }
  return warnings
}

function assertNumber(value, label, min, max) {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new TypeError(`dsh-memory-chain config: ${label} must be a finite number`)
  }
  if (value < min || value > max) {
    throw new RangeError(`dsh-memory-chain config: ${label} must be within [${min}, ${max}], got ${value}`)
  }
}

function assertBoolean(value, label) {
  if (typeof value !== 'boolean') throw new TypeError(`dsh-memory-chain config: ${label} must be a boolean`)
}

function assertEnum(value, label, allowed) {
  if (!allowed.includes(value)) {
    throw new RangeError(`dsh-memory-chain config: ${label} must be one of ${allowed.join('|')}, got ${value}`)
  }
}

/** 解析 dataDir：显式配置 > DSH_HOME > ~/.dsh，统一落到 memory-chain 子目录。 */
export function resolveDataDir(configured) {
  const explicit = String(configured ?? '').trim()
  if (explicit) return explicit
  const home = String(process.env.DSH_HOME ?? '').trim()
  const root = home || path.join(os.homedir(), '.dsh')
  return path.join(root, 'memory-chain')
}

/**
 * 合并 + 校验配置。
 * @returns {{ config: object, warnings: string[] }}
 */
export function loadConfig(raw = {}) {
  if (raw !== undefined && raw !== null && !isPlainObject(raw)) {
    throw new TypeError('dsh-memory-chain config: row config must be an object')
  }
  const merged = deepMerge(DEFAULTS, raw ?? {})
  const warnings = collectWarnings(raw ?? {})
  // 12-28 小鱼复审：顶层旧配置显式给了 days、没给 hours → hours = days*24（否则默认 hours:24 会把 days 压掉）
  const rawLive = isPlainObject(raw) && isPlainObject(raw.life) && isPlainObject(raw.life.live) ? raw.life.live : null
  if (rawLive && rawLive.hours === undefined && rawLive.days !== undefined && merged.life && merged.life.live) {
    merged.life.live.hours = merged.life.live.days * 24
  }

  if (typeof merged.dataDir !== 'string') throw new TypeError('dsh-memory-chain config: dataDir must be a string')
  if (merged.recallScope !== 'session' && merged.recallScope !== 'all') {
    throw new RangeError("dsh-memory-chain config: recallScope must be 'session' or 'all'")
  }

  assertBoolean(merged.capture.user, 'capture.user')
  assertBoolean(merged.capture.assistant, 'capture.assistant')
  assertBoolean(merged.capture.toolResults, 'capture.toolResults')
  assertNumber(merged.capture.maxTextChars, 'capture.maxTextChars', 200, 200000)
  assertNumber(merged.capture.minChars, 'capture.minChars', 1, 1000)
  assertNumber(merged.capture.dedupeWindowMs, 'capture.dedupeWindowMs', 0, 86400000)

  assertBoolean(merged.injection.enabled, 'injection.enabled')
  assertNumber(merged.injection.order, 'injection.order', -1000, 10000)
  assertEnum(merged.injection.layout, 'injection.layout', ['flat'])
  assertEnum(merged.injection.minClarity, 'injection.minClarity', ['vivid', 'clear', 'fuzzy', 'trace'])
  assertNumber(merged.injection.maxFacts, 'injection.maxFacts', 1, 100)
  assertNumber(merged.injection.maxFactChars, 'injection.maxFactChars', 40, 4000)
  assertNumber(merged.injection.maxRecall, 'injection.maxRecall', 0, 20)
  assertNumber(merged.injection.maxRecallChars, 'injection.maxRecallChars', 0, 4000)
  assertNumber(merged.injection.totalChars, 'injection.totalChars', 200, 8000)
  assertBoolean(merged.injection.recallEnabled, 'injection.recallEnabled')

  assertBoolean(merged.life.enabled, 'life.enabled')
  if (typeof merged.life.dir !== 'string') throw new TypeError('dsh-memory-chain config: life.dir must be a string')
  if (typeof merged.life.person !== 'string' || !merged.life.person) throw new TypeError('dsh-memory-chain config: life.person must be a non-empty string')
  assertNumber(merged.life.totalChars, 'life.totalChars', 0, 8000)
  assertBoolean(merged.life.experience.enabled, 'life.experience.enabled')
  assertNumber(merged.life.experience.totalChars, 'life.experience.totalChars', 0, 8000)
  assertNumber(merged.life.experience.pageChars, 'life.experience.pageChars', 0, 8000)
  if (!isPlainObject(merged.life.live)) throw new TypeError('dsh-memory-chain config: life.live must be an object')
  assertBoolean(merged.life.live.enabled, 'life.live.enabled')
  if (typeof merged.life.live.file !== 'string' || !merged.life.live.file) throw new TypeError('dsh-memory-chain config: life.live.file must be a non-empty string')
  assertNumber(merged.life.live.maxChars, 'life.live.maxChars', 0, 4000)
  assertNumber(merged.life.live.days, 'life.live.days', 1, 30)
  if (merged.life.live.hours !== undefined) assertNumber(merged.life.live.hours, 'life.live.hours', 1, 720)
  if (!isPlainObject(merged.life.live.byWindow)) throw new TypeError('dsh-memory-chain config: life.live.byWindow must be an object')
  for (const [k, v] of Object.entries(merged.life.live.byWindow)) {
    if (!isPlainObject(v)) throw new TypeError(`dsh-memory-chain config: life.live.byWindow.${k} must be an object`)
    for (const key of Object.keys(v)) {
      if (!['maxChars', 'days', 'hours'].includes(key)) throw new TypeError(`dsh-memory-chain config: life.live.byWindow.${k}.${key} is not allowed`)
    }
    if (v.maxChars !== undefined) assertNumber(v.maxChars, `life.live.byWindow.${k}.maxChars`, 0, 4000)
    if (v.days !== undefined) assertNumber(v.days, `life.live.byWindow.${k}.days`, 1, 30)
    if (v.hours !== undefined) assertNumber(v.hours, `life.live.byWindow.${k}.hours`, 1, 720)
  }
  if (!isPlainObject(merged.life.places)) throw new TypeError('dsh-memory-chain config: life.places must be an object')
  if (!isPlainObject(merged.life.places.groups)) throw new TypeError('dsh-memory-chain config: life.places.groups must be an object')
  for (const [k, v] of Object.entries(merged.life.places.groups)) {
    if (typeof v !== 'string' || !v) throw new TypeError(`dsh-memory-chain config: life.places.groups.${k} must be a non-empty string`)
  }
  if (!Array.isArray(merged.life.places.biliTriggers)) throw new TypeError('dsh-memory-chain config: life.places.biliTriggers must be an array')
  for (const t of merged.life.places.biliTriggers) {
    if (typeof t !== 'string' || !t) throw new TypeError('dsh-memory-chain config: life.places.biliTriggers items must be non-empty strings')
  }

  assertNumber(merged.weights.decayPerDay, 'weights.decayPerDay', 0, 10)
  assertNumber(merged.weights.decayIntervalDays, 'weights.decayIntervalDays', 1, 365)
  assertNumber(merged.weights.hitBonus, 'weights.hitBonus', 0, 10)
  assertNumber(merged.weights.hitBonusCap, 'weights.hitBonusCap', 0, 100)
  assertBoolean(merged.weights.clarityWeight, 'weights.clarityWeight')
  assertNumber(merged.weights.archiveThreshold, 'weights.archiveThreshold', 0, 100)

  assertNumber(merged.facts.maxPerSession, 'facts.maxPerSession', 1, 5000)
  assertBoolean(merged.facts.autoExtract, 'facts.autoExtract')
  assertNumber(merged.facts.maxPromoted, 'facts.maxPromoted', 0, 200)

  assertBoolean(merged.decay.enabled, 'decay.enabled')
  assertNumber(merged.decay.recentDays, 'decay.recentDays', 0, 3650)
  assertNumber(merged.decay.fuzzyAfterDays, 'decay.fuzzyAfterDays', 0, 3650)
  assertNumber(merged.decay.forgetAfterDays, 'decay.forgetAfterDays', 1, 36500)
  assertNumber(merged.decay.dailyHour, 'decay.dailyHour', 0, 23)
  assertNumber(merged.decay.catchUpDays, 'decay.catchUpDays', 1, 365)
  assertNumber(merged.decay.minOwnerImportance, 'decay.minOwnerImportance', 0, 100)

  assertBoolean(merged.admission.enabled, 'admission.enabled')
  assertNumber(merged.admission.leaseMs, 'admission.leaseMs', 5000, 600000)

  assertBoolean(merged.visibility.redact, 'visibility.redact')
  assertBoolean(merged.visibility.ownerOnlySensitive, 'visibility.ownerOnlySensitive')

  assertNumber(merged.capacity.maxActiveFacts, 'capacity.maxActiveFacts', 10, 100000)
  assertNumber(merged.capacity.maxTotalFacts, 'capacity.maxTotalFacts', 10, 1000000)
  assertNumber(merged.capacity.eventsRetentionMonths, 'capacity.eventsRetentionMonths', 0, 240)
  assertNumber(merged.capacity.warnRatio, 'capacity.warnRatio', 0.1, 1)

  assertBoolean(merged.review.onIdle, 'review.onIdle')
  assertNumber(merged.review.mergeSimilarity, 'review.mergeSimilarity', 0.5, 1)
  assertNumber(merged.review.citationTtlDays, 'review.citationTtlDays', 1, 3650)

  assertBoolean(merged.idle.enabled, 'idle.enabled')
  assertNumber(merged.idle.idleMinutes, 'idle.idleMinutes', 1, 10080)
  assertNumber(merged.idle.pressureRatio, 'idle.pressureRatio', 0.05, 0.99)
  assertNumber(merged.idle.highPressureRatio, 'idle.highPressureRatio', 0.05, 1)
  if (!isPlainObject(merged.idle.bySession)) throw new TypeError('dsh-memory-chain config: idle.bySession must be an object')
  for (const [sid, ov] of Object.entries(merged.idle.bySession)) {
    if (!isPlainObject(ov)) throw new TypeError(`dsh-memory-chain config: idle.bySession.${sid} must be an object`)
    for (const key of Object.keys(ov)) {
      if (!['pressureRatio', 'highPressureRatio', 'idleMinutes', 'cooldownMinutes', 'minTurns', 'topicEnd'].includes(key)) {
        throw new TypeError(`dsh-memory-chain config: idle.bySession.${sid}.${key} is not allowed`)
      }
    }
    if (ov.pressureRatio !== undefined) assertNumber(ov.pressureRatio, `idle.bySession.${sid}.pressureRatio`, 0.05, 0.99)
    if (ov.highPressureRatio !== undefined) assertNumber(ov.highPressureRatio, `idle.bySession.${sid}.highPressureRatio`, 0.05, 1)
    if (ov.idleMinutes !== undefined) assertNumber(ov.idleMinutes, `idle.bySession.${sid}.idleMinutes`, 0, 1440)
    if (ov.topicEnd !== undefined) {
      if (!isPlainObject(ov.topicEnd)) throw new TypeError(`dsh-memory-chain config: idle.bySession.${sid}.topicEnd must be an object`)
      for (const key of Object.keys(ov.topicEnd)) {
        if (!['enabled', 'cooldownMinutes', 'minTurns'].includes(key)) {
          throw new TypeError(`dsh-memory-chain config: idle.bySession.${sid}.topicEnd.${key} is not allowed`)
        }
      }
      if (ov.topicEnd.enabled !== undefined) assertBoolean(ov.topicEnd.enabled, `idle.bySession.${sid}.topicEnd.enabled`)
      if (ov.topicEnd.cooldownMinutes !== undefined) assertNumber(ov.topicEnd.cooldownMinutes, `idle.bySession.${sid}.topicEnd.cooldownMinutes`, 0, 10080)
      if (ov.topicEnd.minTurns !== undefined) assertNumber(ov.topicEnd.minTurns, `idle.bySession.${sid}.topicEnd.minTurns`, 0, 1000)
    }
  }
  assertNumber(merged.idle.cooldownMinutes, 'idle.cooldownMinutes', 0, 10080)
  assertNumber(merged.idle.minTurns, 'idle.minTurns', 1, 1000)
  assertNumber(merged.idle.tickSeconds, 'idle.tickSeconds', 5, 3600)
  assertNumber(merged.idle.maxRecallDocs, 'idle.maxRecallDocs', 100, 500000)
  if (!isPlainObject(merged.idle.topicEnd)) throw new TypeError('dsh-memory-chain config: idle.topicEnd must be an object')
  for (const key of Object.keys(merged.idle.topicEnd)) {
    if (!['enabled', 'cooldownMinutes', 'minTurns'].includes(key)) {
      throw new TypeError(`dsh-memory-chain config: idle.topicEnd.${key} is not allowed`)
    }
  }
  assertBoolean(merged.idle.topicEnd.enabled, 'idle.topicEnd.enabled')
  assertNumber(merged.idle.topicEnd.cooldownMinutes, 'idle.topicEnd.cooldownMinutes', 0, 10080)
  assertNumber(merged.idle.topicEnd.minTurns, 'idle.topicEnd.minTurns', 0, 1000)
  assertBoolean(merged.commands.enabled, 'commands.enabled')
  if (!isPlainObject(merged.ledger)) throw new TypeError('dsh-memory-chain config: ledger must be an object')
  assertBoolean(merged.ledger.auto, 'ledger.auto')
  if (!Array.isArray(merged.search.aliases)) throw new TypeError('dsh-memory-chain config: search.aliases must be an array')
  assertBoolean(merged.reminders.enabled, 'reminders.enabled')
  assertBoolean(merged.reminders.ask, 'reminders.ask')
  if (!['main', 'all'].includes(merged.reminders.window)) throw new TypeError("dsh-memory-chain config: reminders.window must be 'main' or 'all'")
  if (!isPlainObject(merged.reminders.items)) throw new TypeError('dsh-memory-chain config: reminders.items must be an object')
  for (const [k, it] of Object.entries(merged.reminders.items)) {
    if (!isPlainObject(it)) throw new TypeError(`dsh-memory-chain config: reminders.items.${k} must be an object`)
    if (it.enabled !== undefined) assertBoolean(it.enabled, `reminders.items.${k}.enabled`)
    if (it.hour !== undefined) assertNumber(it.hour, `reminders.items.${k}.hour`, 0, 23)
    if (it.everyDays !== undefined) {
      assertNumber(it.everyDays, `reminders.items.${k}.everyDays`, 1, 365)
      if (!Number.isInteger(it.everyDays)) throw new TypeError(`dsh-memory-chain config: reminders.items.${k}.everyDays must be an integer`)
    }
  }
  if (!isPlainObject(merged.reminders.auto)) throw new TypeError('dsh-memory-chain config: reminders.auto must be an object')
  assertBoolean(merged.reminders.auto.enabled, 'reminders.auto.enabled')

  return { config: merged, warnings }
}
