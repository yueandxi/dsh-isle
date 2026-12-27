/**
 * 运行时装配：把五层记忆链挂到 DSH 的 agent 生命周期与会话事件上。
 *
 * 数据流：
 *   session/event ──► 准入日志 ──► 外文库 + 摘要 + 事实抽取（脱敏后入库）
 *   agent/created ──► systemPrompt.section（同步读内存缓存）
 *   定时 tick ─────► 每日衰减 + 容量驱逐 + 闲置判定 ──► 整理 + compactNow()
 *
 * 纪律：不追加自定义 session 事件；一切记忆都在 sidecar 文件里，
 * session log 仍是唯一真相源。
 */

import fs from 'node:fs'
import path from 'node:path'

import { loadConfig, resolveDataDir } from './config.js'
import { createStore } from './store.js'
import { createSearch } from './search.js'
import { createFacts, autoExtract } from './facts.js'
import { createSummaries } from './summary.js'
import { createCitations } from './citations.js'
import { reviewSession } from './review.js'
import { buildBlock } from './inject.js'
import { readResurface } from './resurface.js'
import { loadMoods } from './moods.js'
import { readLife, placeOf, readWindowSummary, LIFE_LAYER_KEYS } from './life.js'
import { readExperience, experienceTopic } from './experience.js'
import { shouldCompress } from './scheduler.js'
import { createReminders } from './reminders.js'
import { createLedger } from './ledger.js'
import { createCommandHandler } from './commands.js'
import { createAdmissionJournal, createWriterLease } from './admission.js'
import { dailyFallback, todayMissingNotice } from './fallback.js'
import { allowedForPrompt, makeFrom, makeTo, viewerOf } from './identity.js'
import { redactText } from './redact.js'
import { factsCapacity, planEviction } from './capacity.js'
import { weightOf } from './weights.js'
import { textOfBlocks } from './util.js'

const DEFAULT_BLOCK_NAME = 'memory:chain'
// 0.4 的 systemPromptUpdate 只有 in-history：按段名逐个比较变化，变了的段整段追加进历史。
// 12-27 拆段：整块 8K 字一段时，任何小改动（今天事件/本窗本子/经验页）都要重发 8K；
// 拆成按层的小段后，只有变化的那个小段进历史。顺序=原来的拼接顺序（order 递增 0.001）。
export const SECTION_KEYS = [
  'main', 'notice', 'resurface', 'life:head',
  ...LIFE_LAYER_KEYS.map((k) => 'life:' + k),
  'experience:core', 'experience:page', 'experience:index', 'summary', 'previous', 'window', 'facts', 'recalls'
]

// 每段的 order 偏移固定（不随 SECTION_KEYS 下标走）：增删/拆段只影响自己，后面的段不跟着重发。
export const SECTION_ORDER_OFFSETS = {
  main: 0, notice: 1, resurface: 2,
  'life:head': 4, 'life:cover': 5, 'life:self': 6, 'life:index': 7, 'life:person': 8,
  'life:decisions': 9, 'life:open': 10, 'life:rejections': 11, 'life:hint': 12,
  'life:timeline': 13, 'life:today': 14, 'life:recent': 15,
  'experience:core': 16, 'experience:page': 16.001, 'experience:index': 16.002,
  summary: 17, previous: 18, window: 19, facts: 20, recalls: 21
}

// 上下文压力提醒线：比自动压缩阈值（cordis: compaction-basic thresholdRatio 0.70）低一档，
// 留出几步的余量让模型先落盘，免得被压缩时把还没写下的结论吞掉。
const PRESSURE_NOTICE_RATIO = 0.60

function pressureNotice(ratio, lifeDir) {
  if (!Number.isFinite(ratio) || ratio < PRESSURE_NOTICE_RATIO) return ''
  const pct = Math.max(1, Math.min(99, Math.round(ratio * 100)))
  const where = lifeDir ? String(lifeDir).replace(/\\/g, '/') : 'life'
  return `> （插件提示·非历史内容）⚠ 上下文已到 ${pct}%：先把这一段要留的结论写进 ${where}（open.md / 当天日记 / experience/），别等自动压缩。`
}

/** 读取一个可选服务；缺失时返回 undefined 而不是抛错。 */
function getService(ctx, name) {
  try {
    if (typeof ctx.get === 'function') {
      const found = ctx.get(name)
      if (found !== undefined && found !== null) return found
    }
  } catch {
    // 服务作用域还没就绪：视为不可用。
  }
  try {
    return ctx[name]
  } catch {
    return undefined
  }
}

/** 把一条 Message 的内容块拼成纯文本。 */
function textOfMessage(message) {
  if (!message) return ''
  const content = message.content
  if (typeof content === 'string') return content.trim()
  if (Array.isArray(content)) return textOfBlocks(content)
  return ''
}

/** 准入日志的 key 只允许安全字符。 */
function journalKeyOf(sid, seq) {
  return `${String(sid).replace(/[^A-Za-z0-9_-]/g, '_')}:${String(seq).replace(/[^A-Za-z0-9_-]/g, '_')}`
}

/** 读关联索引（links.jsonl）成双向邻接表；没有就空 Map。 */
function loadLinks(dataDir) {
  const out = new Map()
  try {
    const file = path.join(dataDir, 'links.jsonl')
    for (const line of fs.readFileSync(file, 'utf8').split('\n').filter(Boolean)) {
      const r = JSON.parse(line)
      if (!r.a || !r.b) continue
      if (!out.has(r.a)) out.set(r.a, [])
      out.get(r.a).push(r.b)
      if (!out.has(r.b)) out.set(r.b, [])
      out.get(r.b).push(r.a)
    }
  } catch {}
  return out
}

export function createRuntime(ctx, rawConfig = {}, options = {}) {
  const { config, warnings } = loadConfig(rawConfig)
  for (const warning of warnings) console.warn(`[dsh-memory-chain] ${warning}`)
  const dataDir = resolveDataDir(config.dataDir)
  config.dataDir = dataDir
  fs.mkdirSync(dataDir, { recursive: true })

  const now = options.now ?? (() => Date.now())
  const reminders = createReminders({ dataDir, config, now, canWrite: () => !readOnly && !leaseLost })
  const ledger = createLedger({ dataDir, config, now })
  const store = createStore({
    dir: dataDir,
    maxTextChars: config.capture.maxTextChars,
    dedupeWindowMs: config.capture.dedupeWindowMs
  })
  const search = createSearch({ store, links: loadLinks(dataDir), maxDocs: config.idle.maxRecallDocs, aliases: config.search?.aliases })
  const facts = createFacts({ dir: dataDir, config, now })
  const summaries = createSummaries({ dir: dataDir })
  const citations = createCitations({ dir: dataDir })

  // 写入准入 + 单写者租约：拿不到租约就退化为只读，避免覆盖别人的库。
  const journal = config.admission.enabled ? createAdmissionJournal({ dir: dataDir, now }) : null
  const lease = config.admission.enabled
    ? createWriterLease({ dir: dataDir, leaseMs: config.admission.leaseMs, now })
    : null
  const leaseResult = lease ? lease.acquire() : { ok: true, token: null }
  const readOnly = lease ? leaseResult.ok !== true : false
  if (readOnly) {
    console.warn('[dsh-memory-chain] 另一个实例正在写同一数据目录，本实例进入只读模式')
  }

  // 外文库保留期：默认 0 = 永不删除（原文只留本地、不注入）；显式设了月数才在启动时清理最旧分片（当前月与上月永不删除）。
  if (Number(config.capacity.eventsRetentionMonths) > 0) {
    try {
      store.prune({ keepMonths: config.capacity.eventsRetentionMonths, now: now() })
    } catch (error) {
      console.warn(`[dsh-memory-chain] prune failed: ${String(error?.message ?? error)}`)
    }
  }

  const sessions = new Map()
  const agents = new Map()
  const disposers = []
  let timer = null
  let disposed = false
  let leaseLost = false

  function stateOf(sid) {
    const key = String(sid ?? '')
    let state = sessions.get(key)
    if (!state) {
      state = {
        sid: key,
        agent: null,
        status: 'idle',
        lastActivityAt: 0,
        lastUserText: '',
        turnsSinceCompact: 0,
        lastCompactAt: 0,
        lastFailureAt: 0,
        lastFailure: null,
        lastReview: null,
        lastCompactionResult: null,
        lastDecay: null,
        inFlight: false,
        compacting: false,
        controller: null,
        pressureRatio: undefined,
        decision: null,
        block: '',
        citedFactIds: [],
        citedDocIds: [],
        sectionFibers: null,
        sections: null
      }
      sessions.set(key, state)
    }
    return state
  }

  function viewerOfSession(sid) {
    const scope = config.recallScope === 'all' ? 'all' : 'session'
    return viewerOf({ sessionId: sid, kind: 'private', isAdmin: scope === 'all', scope })
  }

  /** 只在有新用户输入时记引用，避免每个事件都把权重顶满。 */
  function refreshBlock(state, { cite = false } = {}) {
    const sid = state.sid
    const viewer = viewerOfSession(sid)
    const top = facts
      .top(sid, {
        max: config.injection.maxFacts,
        minWeight: config.weights.archiveThreshold,
        minClarity: config.injection.minClarity
      })
      .filter((row) => allowedForPrompt(row.fact, viewer))
    const latest = summaries.latest(sid)
    const summary = latest && latest.source === 'compaction' ? latest : null
    let digest = latest && latest.source === 'digest' ? latest : null
    if (!summary && !digest) {
      const built = summaries.buildDigest({ docs: store.docsFor(sid), sid, maxTurns: 8 })
      if (built) digest = { source: 'digest', text: built, ts: now() }
    }
    let recalls = []
    if (config.injection.recallEnabled && state.lastUserText) {
      try {
        search.setFacts([...facts.list(sid), ...facts.list('_global')]) // facts 也进检索（P1），含全局
      } catch (e) {}
      recalls = search.search(state.lastUserText, {
        sid,
        scope: config.recallScope === 'all' ? 'all' : 'session',
        limit: config.injection.maxRecall,
        now: now()
      })
      // 情绪书签：给了 mood 的原文，回放时把情绪带回来
      const moodMap = loadMoods(path.join(config.dataDir, 'moods.jsonl'))
      if (moodMap.size) {
        recalls = recalls.map((doc) => {
          if (!doc || doc.mood != null) return doc
          const mood = moodMap.get(String(doc.id ?? '').replace(/^m:/, ''))
          return mood ? { ...doc, mood } : doc
        })
      }
    }
    const previous = summary ? null : summaries.latestOther(sid)
    let life = null
    if (config.life?.enabled) {
      const place = placeOf(state.lastUserText, config.life?.places) // 先判断「现在在哪」（按内容来源），再看对应地方的人物页
      life = readLife({
        dir: config.life.dir || path.join(config.dataDir, 'life'),
        person: place ? `places/${place}` : config.life.person
      })
      if (life) life.totalChars = config.life.totalChars
    }
    // 经验层长期注入（独立预算，不占 life.totalChars / injection.totalChars）
    let experience = null
    if (config.life?.enabled !== false && config.life?.experience?.enabled !== false) {
      // 场景页：先判断「现在在做什么」（QQ群/B站评论里的消息不触发，避免误判）
      const topic = placeOf(state.lastUserText, config.life?.places) ? null : experienceTopic(state.lastUserText)
      experience = readExperience({
        dir: path.join(config.life?.dir || path.join(config.dataDir, 'life'), 'experience'),
        totalChars: config.life?.experience?.totalChars ?? 2500,
        pageChars: config.life?.experience?.pageChars ?? 1000,
        topic
      })
    }
    // 拿不到新鲜压力就不显示提醒（不回退旧缓存）；state.pressureRatio 留给调度器用。
    const freshPressure = state.agent ? pressureRatioOf(state.agent) : undefined
    if (Number.isFinite(freshPressure)) state.pressureRatio = freshPressure
    // 想起：life/浮现.md 里最后一条（超过 2 天不注入；文件不存在就不显示）
    const resurface = config.life?.enabled !== false
      ? readResurface({ file: path.join(config.life?.dir || path.join(config.dataDir, 'life'), '浮现.md'), now: now() })
      : null
    let placeSummary = ''
    try {
      // 今天的窗口本子（main/qq/night）照旧注入：本窗口地方摘要末尾 ≤600（12-24 雪月：流水"今天是要注入的"）
      const winFile = config.life?.windows?.[sid]
      if (winFile) placeSummary = readWindowSummary(path.join(config.life?.dir || path.join(config.dataDir, 'life'), 'windows'), winFile, 600)
    } catch { /* 地方本子读不到就不带 */ }
    const block = buildBlock({
      summary, digest, previous, facts: top, recalls, config: config.injection, life, experience, resurface: resurface || '',
      notice: (() => {
        const ld = config.life?.dir || path.join(config.dataDir, 'life')
        let n = pressureNotice(freshPressure, ld)
        // 兜底提醒：只对主窗口（life.windows 映射到 main*.md）说今天第一层还没写
        try {
          const wf = String(config.life?.windows?.[sid] || '').replace(/\\/g, '/').split('/').pop()
          if (wf === 'main.md') {
            const t = todayMissingNotice(ld, now())
            if (t) n = n ? n + '\n' + t : t
          }
        } catch { /* 提醒失败不影响注入 */ }
        try {
          const rn = reminders.notice(sid)
          if (rn) n = n ? n + '\n' + rn : rn
        } catch { /* 提醒失败不影响注入 */ }
        return n
      })(),
      placeSummary
    })
    state.block = block.text
    state.sections = block.sections || []
    state.citedFactIds = block.factIds
    state.citedDocIds = block.docIds
    if (cite) {
      // 只有被检索命中的事实卡才算「被提到」；注入本身不再加命中。
      // 旧逻辑把每轮注入的全部 factIds 都 bump，hitBonus 很快顶格、lastHit 每轮刷新，时间衰减就失效了。
      const recalledFactIds = recalls
        .filter((doc) => doc && doc.kind === 'fact' && !doc.archived && !doc.linkedFrom)
        .map((doc) => String(doc.id ?? '').replace(/^fact:/, ''))
        .filter(Boolean)
      if (recalledFactIds.length) facts.bumpMany(sid, recalledFactIds)
      if (block.factIds.length || block.docIds.length) {
        citations.record({
          sid,
          factIds: block.factIds,
          docIds: block.docIds,
          pressure: state.pressureRatio,
          t: now()
        })
      }
    }
    return block
  }

  function captureDocument(state, event, role) {
    // user/message 的 data 就是 UserMessage；assistant/message 的 data 是
    // { turn, step, message, stream }，正文在 data.message.content。
    const raw = role === 'assistant' ? event?.data?.message?.content : event?.data?.content
    const rawText = typeof raw === 'string' ? raw.trim() : textOfBlocks(raw)
    if (!rawText || rawText.length < config.capture.minChars) return false
    // 压缩检查点是摘要层的素材，不混进外文库。
    if (role === 'user' && /<compacted-summary>|automatically generated checkpoint/i.test(rawText)) return false
    if (readOnly) return false

    const redacted = config.visibility.redact ? redactText(rawText) : { text: rawText, redactions: 0 }
    const key = journalKeyOf(state.sid, event.seq)
    if (journal) {
      const prepared = journal.prepare(key, { sid: state.sid, seq: event.seq, role })
      if (prepared.already) {
        state.lastAdmission = 'already'
        return false
      }
    }
    try {
      const added = store.append([{
        id: `${state.sid}:${event.seq}`,
        sid: state.sid,
        seq: event.seq,
        t: Number.isFinite(event.time) ? event.time : now(),
        role,
        kind: role === 'user' ? 'msg' : 'ai',
        text: redacted.text,
        ...(redacted.redactions > 0 ? { meta: { redactions: redacted.redactions, kinds: redacted.kinds } } : {})
      }])
      if (journal) journal.commit(key)
      return added.added > 0
    } catch (error) {
      if (journal) journal.abort(key)
      throw error
    }
  }

  function rememberFact(state, candidate, { source = 'auto', sensitive = false } = {}) {
    if (readOnly) return null
    const redacted = config.visibility.redact ? redactText(candidate.text) : { text: candidate.text, redactions: 0 }
    const at = now()
    return facts.addFact(state.sid, {
      text: redacted.text,
      tag: candidate.tag,
      source,
      from: makeFrom({ sessionId: state.sid, kind: 'private', actor: 'user', at }),
      to: makeTo({ owner: true, sensitive, circle: [state.sid] })
    })
  }

  function handleSessionEvent(session, event) {
    if (disposed || !session || !event) return
    const sid = String(session.id ?? '')
    if (!sid) return
    const state = stateOf(sid)

    if (event.type === 'user/message') {
      if (!config.capture.user) return
      const text = textOfBlocks(event.data?.content)
      state.lastActivityAt = Number.isFinite(event.time) ? event.time : now()
      state.lastUserText = text
      state.turnsSinceCompact += 1
      captureDocument(state, event, 'user')
      if (config.facts.autoExtract && text) {
        const candidate = autoExtract(text)
        if (candidate) {
          try {
            rememberFact(state, candidate)
          } catch (error) {
            console.warn(`[dsh-memory-chain] auto fact failed: ${String(error?.message ?? error)}`)
          }
        }
      }
      refreshBlock(state, { cite: true })
      return
    }

    if (event.type === 'assistant/message') {
      if (!config.capture.assistant) return
      state.lastActivityAt = Number.isFinite(event.time) ? event.time : now()
      captureDocument(state, event, 'assistant')
      return
    }

    if (event.type === 'compaction/summary') {
      try {
        const record = summaries.captureCompaction(sid, event)
        if (record) {
          state.lastCompactAt = Number.isFinite(event.time) ? event.time : now()
          state.turnsSinceCompact = 0
          refreshBlock(state)
        }
      } catch (error) {
        console.warn(`[dsh-memory-chain] capture compaction summary failed: ${String(error?.message ?? error)}`)
      }
    }
  }

  function attachAgent(agent) {
    if (!agent || agent.id === undefined || agent.id === null) return
    const sid = String(agent.id)
    agents.set(sid, agent)
    try { reminders.bindSession(sid) } catch { /* 记主窗口失败不影响 */ }
    const state = stateOf(sid)
    state.agent = agent
    state.status = agent.status ?? 'idle'
    try {
      refreshBlock(state)
    } catch (error) {
      console.warn(`[dsh-memory-chain] prime memory block failed: ${String(error?.message ?? error)}`)
    }
    if (!config.injection.enabled) return
    if (state.sectionFibers) return
    if (typeof agent.ctx?.inject !== 'function') return
    const orderNum = Number(config.injection.order)
    const baseOrder = Number.isFinite(orderNum) ? orderNum : 110
    state.sectionFibers = SECTION_KEYS.map((key, i) => agent.ctx.inject(['systemPrompt'], (scope) => scope.systemPrompt.section({
      name: i === 0 ? DEFAULT_BLOCK_NAME : `${DEFAULT_BLOCK_NAME}:${key}`,
      order: baseOrder + (SECTION_ORDER_OFFSETS[key] ?? 100 + i) * 0.001,
      interpolate: false,
      text: () => {
        const secs = stateOf(sid).sections
        if (!secs) return ''
        for (const s of secs) if (s.key === key) return s.text
        return ''
      }
    })))
  }

  function detachAgent(agent) {
    if (!agent || agent.id === undefined || agent.id === null) return
    const sid = String(agent.id)
    agents.delete(sid)
    const state = sessions.get(sid)
    if (!state) return
    if (state.controller) {
      try {
        state.controller.abort()
      } catch {
        // 已结束。
      }
      state.controller = null
    }
    const fibers = state.sectionFibers
    state.sectionFibers = null
    if (Array.isArray(fibers)) {
      for (const fiber of fibers) {
        if (fiber && typeof fiber.dispose === 'function') Promise.resolve(fiber.dispose()).catch(() => {})
      }
    }
    sessions.delete(sid)
  }

  function pressureRatioOf(agent) {
    const meter = getService(ctx, 'tokenMeter')
    if (!meter) return undefined
    try {
      // 与 compaction-basic 同源：判的是 measure().totalTokens / contextWindow（当前 surface 压力）。
      // contextPressure().pressureTokens 只是上次 provider 回报的 prompt 用量，看不到压缩后的下降。
      const pressure = typeof meter.contextPressure === 'function'
        ? meter.contextPressure(agent.session)
        : undefined
      const window = Number(pressure?.contextWindow)
      if (!(Number.isFinite(window) && window > 0)) return undefined
      const measurement = typeof meter.measure === 'function' ? meter.measure(agent.session) : undefined
      if (measurement) {
        const total = Number(measurement.totalTokens ?? measurement.surfaceTokens)
        if (Number.isFinite(total) && total >= 0) return total / window
      }
      // 只有 measure 不可用时才退回 pressureTokens 兜底（口径可能偏旧）。
      const tokens = Number(pressure?.pressureTokens)
      if (Number.isFinite(tokens) && tokens >= 0) return tokens / window
    } catch {
      // 用量拿不到就跳过本轮压缩，不影响注入。
    }
    return undefined
  }

  /** 容量驱逐：活跃事实超限时归档权重最低的（不物理删除）。 */
  function enforceCapacity(sid) {
    const rows = facts.list(sid)
    const victims = planEviction(
      rows,
      { maxActive: config.capacity.maxActiveFacts, maxTotal: config.capacity.maxTotalFacts },
      (row) => weightOf(row, config.weights, now())
    )
    if (victims.length === 0) return []
    for (const id of victims) facts.archive(sid, id, 'capacity')
    return victims
  }

  /** 每日衰减：每条最多退一档，忘记的移出注入卡但仍保留事实行。 */
  function runDailyDecay(state) {
    if (!config.decay.enabled) return { changed: false }
    try {
      const result = facts.decay(state.sid, { at: now(), cfg: config.decay })
      // P3：global 也每天衰减一次（dayKey 自带每日一次；identity 有 65 保底，不会衰没）
      try {
        const g = facts.decay('_global', { at: now(), cfg: config.decay })
        if (g.changed) result.changed = true // global 有变化也要刷新注入块
      } catch (e) {
        state.lastGlobalDecayError = String(e?.message ?? e)
      }
      state.lastDecay = { ...result, at: now() }
      if (result.changed) refreshBlock(state)
      return result
    } catch (error) {
      state.lastDecay = { changed: false, error: String(error?.message ?? error) }
      return { changed: false }
    }
  }

  async function runCompression(agent, state) {
    if (state.inFlight) return
    state.inFlight = true
    state.compacting = true
    const controller = new AbortController()
    state.controller = controller
    const sid = state.sid
    try {
      // 1) 内容整理：自审 + 摘要 digest。
      if (config.review.onIdle) {
        try {
          state.lastReview = reviewSession({
            facts,
            citations,
            config,
            sid,
            dataDir,
            now: now()
          })
        } catch (error) {
          state.lastReview = { error: String(error?.message ?? error) }
        }
      }
      enforceCapacity(sid)
      const digest = summaries.buildDigest({ docs: store.docsFor(sid), sid, maxTurns: 8 })
      const latest = summaries.latest(sid)
      if (digest && (!latest || latest.text !== digest)) {
        summaries.appendRecord(sid, { source: 'digest', text: digest, ts: now() })
      }
      refreshBlock(state)

      // 2) 后台压缩：compactNow 内部会占用 idle 任务，不能再套 runMaintenance。
      const compaction = getService(ctx, 'compaction')
      if (!compaction || typeof compaction.compactNow !== 'function') {
        state.lastCompactionResult = 'unavailable'
        return
      }
      const result = await compaction.compactNow(agent, controller.signal)
      if (result) {
        state.lastCompactionResult = `compacted:${result.shadowedSeqs?.length ?? 0}`
        state.lastCompactAt = now()
        state.turnsSinceCompact = 0
        const summaryText = textOfBlocks(result.summary)
        if (summaryText) {
          const latestSummary = summaries.latest(sid)
          if (!latestSummary || latestSummary.source !== 'compaction' || latestSummary.text !== summaryText) {
            summaries.appendRecord(sid, { source: 'compaction', text: summaryText, ts: now() })
          }
        }
      } else {
        state.lastCompactionResult = 'nothing-to-compact'
      }
    } catch (error) {
      state.lastFailureAt = now()
      state.lastFailure = {
        code: typeof error?.code === 'string' ? error.code : 'error',
        message: String(error?.message ?? error)
      }
      state.lastCompactionResult = `error:${state.lastFailure.code}`
    } finally {
      state.inFlight = false
      state.compacting = false
      state.controller = null
      try {
        refreshBlock(state)
      } catch {
        // 收尾失败不影响下一次。
      }
    }
  }

  let lastFallbackDay = ''
  async function tick() {
    if (disposed) return []
    // 心跳：租约被抢占后停止写入，避免两个实例互相覆盖。
    if (lease && leaseResult.ok && !leaseLost) {
      const alive = lease.heartbeat(leaseResult.token)
      if (!alive) {
        leaseLost = true
        console.warn('[dsh-memory-chain] 写租约已丢失，本次运行停止写入记忆')
      }
    }
    let list = []
    try {
      list = typeof ctx.agents?.list === 'function' ? ctx.agents.list() : []
    } catch {
      list = []
    }
    const decisions = []
    for (const agent of list) {
      if (!agent || agent.id === undefined || agent.id === null) continue
      const state = stateOf(String(agent.id))
      state.status = agent.status ?? 'idle'
      state.pressureRatio = pressureRatioOf(agent)
      runDailyDecay(state)
      const decision = shouldCompress(state, config, now())
      state.decision = decision
      decisions.push({ sid: state.sid, ...decision })
      if (decision.ok) void runCompression(agent, state)
    }
    // 兜底：每天一次，主窗口连续 2 天没写第一层 → 插件补 [插件摘要·未审]（只写第一层）
    try {
      const dk = new Date(now() + 8 * 3600000).toISOString().slice(0, 10)
      if (!readOnly && !leaseLost && config.life?.enabled !== false && config.reminders?.auto?.enabled === true && lastFallbackDay !== dk) {
        const wins = config.life?.windows || {}
        const mainSid = Object.keys(wins).find((k) => String(wins[k] || '').replace(/\\/g, '/').split('/').pop() === 'main.md') || ''
        dailyFallback({ dataDir, lifeDir: config.life?.dir || path.join(config.dataDir, 'life'), mainSid, nowMs: now() })
        lastFallbackDay = dk // 抛错不记，下一个 tick 会重试
      }
    } catch (e) { console.warn('[dsh-memory-chain] fallback failed: ' + String(e?.message ?? e)) }
    // 自动并本子：各窗口本子新增流水 → 当天日记「窗口流水（自动并）」（只搬运）
    try {
      if (!readOnly && !leaseLost) ledger.merge()
    } catch (e) { console.warn('[dsh-memory-chain] ledger merge failed: ' + String(e?.message ?? e)) }
    return decisions
  }

  function statusOf(sid) {
    const state = stateOf(sid)
    const rows = facts.list(sid)
    return {
      sid,
      dataDir,
      stats: store.stats(),
      facts: facts.top(sid, { max: 5, minClarity: config.injection.minClarity }).map((row) => ({ id: row.fact.id, text: row.fact.text, weight: row.weight })),
      activeFacts: rows.filter((fact) => !fact.archived).length,
      archivedFacts: rows.filter((fact) => fact.archived).length,
      factStats: facts.stats(sid),
      capacity: factsCapacity(rows, config.capacity),
      summary: summaries.latest(sid),
      pressureRatio: state.pressureRatio,
      lastActivityAt: state.lastActivityAt,
      turnsSinceCompact: state.turnsSinceCompact,
      lastCompactAt: state.lastCompactAt,
      lastCompactionResult: state.lastCompactionResult,
      lastFailure: state.lastFailure,
      lastReview: state.lastReview,
      lastDecay: state.lastDecay,
      lastGlobalDecayError: state.lastGlobalDecayError ?? null,
      decision: state.decision,
      blockChars: state.block.length,
      readOnly,
      lease: lease ? lease.inspect() : null,
      layout: config.injection.layout
    }
  }

  // ---- /memory 命令 ----
  const commandHandler = createCommandHandler({
    config,
    dataDir,
    store,
    search,
    facts,
    summaries,
    citations,
    reviewSession,
    now,
    stateOf,
    refreshBlock,
    statusOf,
    enforceCapacity,
    runDailyDecay,
    readOnly: () => readOnly,
    reminders
  })

  // ---- 生命周期 ----
  if (typeof ctx.on === 'function') {
    ctx.on('agent/created', ({ agent }) => {
      try {
        attachAgent(agent)
      } catch (error) {
        console.warn(`[dsh-memory-chain] attach failed: ${String(error?.message ?? error)}`)
      }
    })
    ctx.on('agent/disposed', ({ agent }) => detachAgent(agent))
    ctx.on('session/event', (session, event) => {
      try {
        handleSessionEvent(session, event)
      } catch (error) {
        console.warn(`[dsh-memory-chain] session event failed: ${String(error?.message ?? error)}`)
      }
    })
  }

  // 热重载/后加载：补上已经在跑的会话。
  try {
    for (const agent of typeof ctx.agents?.list === 'function' ? ctx.agents.list() : []) attachAgent(agent)
  } catch {
    // agents 服务尚未就绪时忽略。
  }

  if (config.commands.enabled) {
    const register = (commands) => {
      if (!commands || typeof commands.register !== 'function') return
      const handle = (invocation) => commandHandler(invocation)
      const registration = commands.register({
        name: 'memory',
        description: '查看与维护记忆链（外文库/摘要/事实/卡片/自审）',
        input: { hint: 'status|search <q>|facts|cards|archive <q>|add <text>|decay|review|import|forget <id>|prune|export' },
        handler: handle
      })
      if (registration && typeof registration.dispose === 'function') disposers.push(() => registration.dispose())
    }
    try {
      if (typeof ctx.inject === 'function') ctx.inject(['commands'], (scope) => register(scope.commands))
      else register(getService(ctx, 'commands'))
    } catch (error) {
      console.warn(`[dsh-memory-chain] command registration skipped: ${String(error?.message ?? error)}`)
    }
  }

  if (config.idle.enabled) {
    const period = Math.max(5, config.idle.tickSeconds) * 1000
    timer = setInterval(() => {
      tick().catch((error) => console.warn(`[dsh-memory-chain] tick failed: ${String(error?.message ?? error)}`))
    }, period)
    if (typeof timer.unref === 'function') timer.unref()
  }

  function dispose() {
    if (disposed) return
    disposed = true
    if (timer) clearInterval(timer)
    timer = null
    for (const state of sessions.values()) {
      if (state.controller) {
        try {
          state.controller.abort()
        } catch {
          // 已结束。
        }
      }
      const fibers = state.sectionFibers
      state.sectionFibers = null
      if (Array.isArray(fibers)) {
        for (const fiber of fibers) {
          if (fiber && typeof fiber.dispose === 'function') Promise.resolve(fiber.dispose()).catch(() => {})
        }
      }
    }
    sessions.clear()
    if (lease && leaseResult.ok) {
      try {
        lease.release(leaseResult.token)
      } catch {
        // 忽略释放失败。
      }
    }
    for (const disposeRegistration of disposers.splice(0)) {
      try {
        disposeRegistration()
      } catch {
        // 忽略卸载期错误。
      }
    }
  }

  if (typeof ctx.effect === 'function') {
    ctx.effect(() => () => dispose(), 'dsh-memory-chain: timers, listeners and caches')
  } else {
    disposers.push(dispose)
  }

  return {
    config,
    dataDir,
    store,
    facts,
    summaries,
    search,
    sessions,
    tick,
    dispose,
    statusOf,
    attachAgent,
    handleSessionEvent,
    get readOnly() {
      return readOnly
    },
    get leaseLost() {
      return leaseLost
    }
  }
}
