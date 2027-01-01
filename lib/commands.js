/**
 * /memory 人工命令：状态、检索、事实、卡片、增删、自审、导入、导出、清理。
 * 命令直接作用于 agent，不产生模型消息。
 */

import fs from 'node:fs'
import path from 'node:path'

import { explainDecision } from './scheduler.js'
import { targetClarity } from './cards.js'
import { makeFrom, makeTo } from './identity.js'
import { redactText } from './redact.js'
import { weightOf } from './weights.js'
import { hash36, isoTime, textOfBlocks, writeJsonAtomic } from './util.js'
import { loadMoods } from './moods.js'
import { ITEM_KEYS } from './reminders.js'
import { readExperienceDocs, EXPERIENCE_SEARCH_FILES } from './experience-search.js'
import { searchLifeDocs } from './life-search.js'

const HELP = [
  '用法：/memory <子命令>',
  '  status                     统计、路径、清晰度分布、容量、最近摘要',
  '  cards [--clarity=x]        按记忆卡视图列出事实（默认清晰度 >= fuzzy）',
  '  search <关键词>             检索经验条目 + 外文库原文 + 日子原文（先经验后原文后日子）',
  '  exp <id>                   看一条经验的全文（例：/memory exp tools:T45）',
  '  archive [关键词]            回看已忘/已归档的事实',
  '  facts                      列出当前会话活跃事实与权重',
  '  add [tag:x] [--sensitive] <文本>   新建事实',
  '  decay [--dry-run]          立即跑一次日衰减（预览或落盘）',
  '  review                     立即执行一次自我审查',
  '  import                     把当前会话已发生的消息导入外文库',
  '  forget <factId>            归档一条事实（不删除记录）',
  '  promote <docId> [--text <一句话>]   把一条原文晋升为常驻事实（默认截前 120 字）',
  '  demote <factId>            让一条常驻事实退回按需检索',
  '  top-docs [--days=N]        最近被引用最多的原文（晋升候选）',
  '  prune [--dry-run]          清理超出保留期的外文库分片',
  '  export [--cards]           导出记忆库（或仅卡片）为 JSON 文件',
  '  done <项>                  标今天这条每日提醒做过了（ledger/diary/qingxing/proofread/experience/open）',
  '  remind                     列出每日提醒的开关/时间/频率/上次',
  '  remind <项> hour=<0-23>    改提醒时间（如 remind diary hour=21）',
  '  remind <项> every=<N>      每 N 天提醒一次（上次做完起算）',
  '  remind <项> on|off         开/关这一项',
  '  remind <项> reset          恢复默认'
].join('\n')

function formatPercent(value) {
  return Number.isFinite(value) ? `${(value * 100).toFixed(1)}%` : '未知'
}

function clarityLine(histogram) {
  const order = ['vivid', 'clear', 'fuzzy', 'trace', 'forgotten']
  return order.map((key) => `${key} ${histogram?.[key] ?? 0}`).join(' / ')
}

function parseFlags(text) {
  const flags = new Set()
  const words = []
  for (const token of String(text ?? '').split(/\s+/)) {
    if (!token) continue
    if (token.startsWith('--')) flags.add(token.slice(2).toLowerCase())
    else words.push(token)
  }
  return { flags, rest: words.join(' ') }
}

export function createCommandHandler(deps) {
  const {
    config, dataDir, store, search, facts, summaries,
    reviewSession, now, stateOf, refreshBlock, statusOf, runDailyDecay, readOnly, reminders
  } = deps

  const isReadOnly = () => (typeof readOnly === 'function' ? readOnly() : false)

  async function status(agent) {
    const sid = String(agent.id)
    const state = stateOf(sid)
    const data = statusOf(sid)
    const latest = summaries.latest(sid)
    const lines = [
      `记忆链状态（会话 ${sid}）`,
      `数据目录：${dataDir}`,
      `外文库：${data.stats.docs} 条 / ${data.stats.sessions} 个会话 / ${data.stats.shards} 个分片 / ${data.stats.bytes} 字节`,
      `事实：活跃 ${data.activeFacts} 条，归档 ${data.archivedFacts} 条`,
      `清晰度：${clarityLine(data.factStats?.clarity)}`,
      `容量：活跃 ${data.capacity?.active ?? 0}/${data.capacity?.maxActive ?? 0}（${data.capacity?.level ?? 'ok'}）`,
      `注入布局：${data.layout}${data.readOnly ? '（只读模式）' : ''}`,
      `摘要：${latest ? `${latest.source} @ ${isoTime(latest.ts)}` : '暂无'}`,
      `上下文压力：${formatPercent(data.pressureRatio)}`,
      `注入块：${data.blockChars} 字符`,
      `上次衰减：${data.lastDecay ? JSON.stringify({ changed: data.lastDecay.changed, days: data.lastDecay.days, forgotten: data.lastDecay.forgotten?.length ?? 0 }) : (data.factStats?.lastDecayDay ?? '尚未执行')}`,
      ...(data.lastGlobalDecayError ? [`global 衰减失败：${data.lastGlobalDecayError}`] : []),
      `闲置判定：${data.decision ? explainDecision(data.decision) : '尚未判定'}`,
      `上次压缩：${data.lastCompactionResult ?? '无'}`,
      `上次整理：${data.lastReview ? JSON.stringify(data.lastReview) : '无'}`,
      `活动时间：${state.lastActivityAt ? isoTime(state.lastActivityAt) : '未知'}`
    ]
    if (data.facts.length) {
      lines.push('前 5 条事实：')
      for (const row of data.facts) lines.push(`  [m:${row.id}] w=${row.weight.toFixed(2)} ${row.text}`)
    }
    return { kind: 'success', text: lines.join('\n') }
  }

  function cardsCommand(agent, tail) {
    const { flags, rest } = parseFlags(tail)
    let clarity = null
    for (const flag of flags) if (flag.startsWith('clarity=')) clarity = flag.slice('clarity='.length)
    const sid = String(agent.id)
    const rows = facts
      .top(sid, { max: 30, minClarity: 'trace' })
      .filter((row) => (clarity ? row.fact.clarity === clarity : true))
    if (rows.length === 0) return { kind: 'success', text: '没有符合条件的记忆卡。' }
    const lines = rows.map((row) => {
      const fact = row.fact
      return `[m:${fact.id}] c=${fact.clarity} w=${row.weight.toFixed(2)} i=${fact.importance} tag=${fact.tag} ${fact.initial ? '★initial ' : ''}${fact.pinned ? '📌 ' : ''}${fact.text}`
    })
    return { kind: 'success', text: [`记忆卡（${rows.length} 张）`, ...lines].join('\n') }
  }

  function searchCommand(agent, query) {
    if (!query) return { kind: 'error', text: '用法：/memory search <关键词>' }
    const sid = String(agent.id)
    const scope = config.recallScope === 'all' ? 'all' : 'session'
    const nowMs = now()
    // 2027-01-01：做法经验、错误教训各自取数（limit 不互相挤），再给原文。多一层，不藏。
    const practiceCats = EXPERIENCE_SEARCH_FILES.filter((c) => c !== 'errors')
    const practices = search.search(query, {
      sid, scope, limit: 4, now: nowMs, includeExperience: true, experienceOnly: true, experienceCategories: practiceCats
    })
    const lessons = search.search(query, {
      sid, scope, limit: 3, now: nowMs, includeExperience: true, experienceOnly: true, experienceCategories: ['errors']
    })
    const results = search.search(query, {
      sid, scope, limit: 5, now: nowMs
    })
    // 2027-01-01：日子原文（days / days-raw，含活页想法）——命令侧直扫，不进索引、不受 recallScope 限制
    const lifeDir = config.life?.dir || path.join(config.dataDir, 'life')
    const life = searchLifeDocs({ lifeDir, query, limit: 3, now: nowMs }).results
    if (practices.length === 0 && lessons.length === 0 && results.length === 0 && life.length === 0) return { kind: 'success', text: '没有命中的经验或原文。' }
    const lines = []
    const expLine = (doc) => `[${doc.id}] ${isoTime(doc.t)} score=${doc.score}\n  ${doc.text.replace(/\s+/g, ' ').slice(0, 300)}`
    if (practices.length > 0) {
      lines.push(`经验·做法（${practices.length}）`)
      for (const doc of practices) lines.push(expLine(doc))
    }
    if (lessons.length > 0) {
      lines.push(`经验·错误教训（${lessons.length}）`)
      for (const doc of lessons) lines.push(expLine(doc))
    }
    if (results.length > 0) {
      // 手动查原文也带情绪书签（关掉自动捞原文后，moods 不跟自动召回了，手动查要看得到）
      const moodMap = loadMoods(path.join(config.dataDir, 'moods.jsonl'))
      lines.push(`原文（${results.length}）`)
      for (const doc of results) {
        const mood = moodMap.get(String(doc.id ?? '').replace(/^m:/, ''))
        const m = mood ? ` · 情绪：${mood}` : ''
        lines.push(`[m:${doc.id}] ${isoTime(doc.t)} ${doc.role ?? '?'} score=${doc.score}${m}\n  ${doc.text.replace(/\s+/g, ' ').slice(0, 160)}`)
      }
    }
    if (life.length > 0) {
      lines.push(`原文·日子（days / days-raw）（${life.length}）`)
      for (const doc of life) {
        const flag = doc.idea && doc.guess ? ' · 想法·猜' : doc.idea ? ' · 想法' : doc.guess ? ' · 猜·未证实' : ''
        lines.push(`[${doc.id}] ${isoTime(doc.t)}${flag}\n  ${doc.text.replace(/\s+/g, ' ').slice(0, 160)}`)
      }
    }
    if (practices.length > 0 || lessons.length > 0) lines.push('（经验摘要有截断；看全文：/memory exp <id>）')
    return { kind: 'success', text: lines.join('\n') }
  }

  function expCommand(agent, arg) {
    const want = String(arg ?? '').trim()
    if (!want) return { kind: 'error', text: '用法：/memory exp <id>（例：/memory exp tools:T45 或 T45）' }
    const dir = path.join(config.life?.dir || path.join(config.dataDir, 'life'), 'experience')
    const { docs } = readExperienceDocs(dir)
    const norm = want.replace(/^exp:/, '')
    const hit = docs.find((d) => d.id === want || d.id === 'exp:' + want || d.id.endsWith(':' + norm))
    if (!hit) return { kind: 'success', text: `没有找到经验条目：${want}。id 形如 exp:tools:T45` }
    return { kind: 'success', text: `[${hit.id}] ${hit.category}\n${hit.text}` }
  }

  function archiveCommand(agent, query) {
    const sid = String(agent.id)
    const rows = facts.archived(sid, { query, max: 20 })
    if (rows.length === 0) return { kind: 'success', text: '没有归档或已忘的事实。' }
    const lines = rows.map((row) => `[m:${row.fact.id}] c=${row.fact.clarity ?? 'clear'} reason=${row.fact.archivedReason ?? '-'} w=${row.weight.toFixed(2)} ${row.fact.text}`)
    return { kind: 'success', text: [`归档记忆（${rows.length} 条）`, ...lines].join('\n') }
  }

  function factsCommand(agent) {
    const sid = String(agent.id)
    const rows = facts.top(sid, { max: 15 })
    if (rows.length === 0) return { kind: 'success', text: '当前会话还没有事实。可用 /memory add 或直接对话触发自动抽取。' }
    const lines = rows.map((row) => `[m:${row.fact.id}] w=${row.weight.toFixed(2)} c=${row.fact.clarity ?? 'clear'} tag=${row.fact.tag} hits=${row.fact.hits} ${row.fact.text}`)
    return { kind: 'success', text: lines.join('\n') }
  }

  function addCommand(agent, tail) {
    const { flags, rest } = parseFlags(tail)
    if (!rest) return { kind: 'error', text: '用法：/memory add [tag:x] [--sensitive] <文本>' }
    if (isReadOnly()) return { kind: 'error', text: '当前实例处于只读模式（另一个实例持有写租约）。' }
    let text = rest
    let tag = 'misc'
    const match = /^tag:([a-z]+)\s+([\s\S]+)$/i.exec(text)
    if (match) {
      tag = match[1].toLowerCase()
      text = match[2]
    }
    const redacted = config.visibility.redact ? redactText(text) : { text, redactions: 0 }
    const sid = String(agent.id)
    const at = now()
    try {
      const result = facts.addFact(sid, {
        text: redacted.text,
        tag,
        source: 'manual',
        from: makeFrom({ sessionId: sid, kind: 'private', actor: 'user', at }),
        to: makeTo({ owner: true, sensitive: flags.has('sensitive'), circle: [sid] })
      })
      refreshBlock(stateOf(sid))
      const note = flags.has('sensitive') ? '（敏感：不会进入提示词）' : ''
      return {
        kind: 'success',
        text: result.duplicate
          ? `已存在，命中 +1：[m:${result.fact.id}] ${result.fact.text}`
          : `已记录：[m:${result.fact.id}] tag=${result.fact.tag} ${result.fact.text}${note}`
      }
    } catch (error) {
      return { kind: 'error', text: `记录失败：${String(error?.message ?? error)}` }
    }
  }

  function decayCommand(agent, tail) {
    const sid = String(agent.id)
    const dryRun = parseFlags(tail).flags.has('dry-run')
    if (dryRun) {
      const rows = facts.list(sid).filter((fact) => !fact.archived)
      const changes = rows
        .map((fact) => ({ id: fact.id, from: fact.clarity ?? 'clear', to: targetClarity(fact, config.decay, now()), text: fact.text }))
        .filter((row) => row.from !== row.to)
      if (changes.length === 0) return { kind: 'success', text: '今天没有需要变动的记忆卡。' }
      const lines = changes.map((row) => `[m:${row.id}] ${row.from} → ${row.to}  ${row.text}`)
      return { kind: 'success', text: [`预览（不落盘）：${changes.length} 张卡会变动`, ...lines].join('\n') }
    }
    if (isReadOnly()) return { kind: 'error', text: '当前实例处于只读模式，无法执行衰减。' }
    try {
      const result = facts.decay(sid, { at: now(), cfg: config.decay, force: true })
      refreshBlock(stateOf(sid))
      return {
        kind: 'success',
        text: result.changed
          ? `衰减完成：补跑 ${result.days} 天，忘记 ${result.forgotten.length} 条（已移出注入卡，仍可 /memory archive 查回）。`
          : '衰减完成：今天没有变化。'
      }
    } catch (error) {
      return { kind: 'error', text: `衰减失败：${String(error?.message ?? error)}` }
    }
  }

  function reviewCommand(agent) {
    const sid = String(agent.id)
    if (isReadOnly()) return { kind: 'error', text: '当前实例处于只读模式，无法执行审查。' }
    try {
      const report = reviewSession({ facts, citations: deps.citations, config, sid, dataDir, now: now() })
      refreshBlock(stateOf(sid))
      return {
        kind: 'success',
        text: `审查完成：活跃 ${report.before} → ${report.after}，合并 ${report.merged}，归档 ${report.archived}，悬空引用 ${report.dangling}，冲突提示 ${report.conflicts.length}`
      }
    } catch (error) {
      return { kind: 'error', text: `审查失败：${String(error?.message ?? error)}` }
    }
  }

  function importCommand(agent) {
    const sid = String(agent.id)
    if (isReadOnly()) return { kind: 'error', text: '当前实例处于只读模式，无法导入。' }
    let messages = []
    try {
      messages = typeof agent.session?.deriveMessages === 'function' ? agent.session.deriveMessages() : []
    } catch (error) {
      return { kind: 'error', text: `读取会话失败：${String(error?.message ?? error)}` }
    }
    const docs = []
    for (const message of messages) {
      const role = message?.role
      if (role !== 'user' && role !== 'assistant') continue
      const rawText = textOfBlocks(message.content)
      if (!rawText || rawText.length < config.capture.minChars) continue
      const body = config.visibility.redact ? redactText(rawText).text : rawText
      docs.push({
        id: `${sid}:import:${hash36(`${role}|${rawText}`)}`,
        sid,
        seq: null,
        t: now(),
        role,
        kind: role === 'user' ? 'msg' : 'ai',
        text: body,
        meta: { source: 'import' }
      })
    }
    const result = store.append(docs)
    refreshBlock(stateOf(sid))
    return {
      kind: 'success',
      text: `导入完成：新增 ${result.added} 条，跳过 ${result.skipped} 条（已存在、重复或过短）。`
    }
  }

  function forgetCommand(agent, id) {
    if (!id) return { kind: 'error', text: '用法：/memory forget <factId>' }
    if (isReadOnly()) return { kind: 'error', text: '当前实例处于只读模式，无法归档。' }
    const clean = id.replace(/^m:/, '')
    const ok = facts.archive(String(agent.id), clean, 'manual')
    refreshBlock(stateOf(String(agent.id)))
    return ok
      ? { kind: 'success', text: `已归档 ${clean}（记录仍在，只是不再注入）。` }
      : { kind: 'error', text: `没有找到事实：${clean}` }
  }

  function findDoc(docId) {
    const clean = String(docId ?? '').replace(/^m:/, '')
    if (!clean) return null
    return store.docs().find((doc) => doc.id === clean) ?? null
  }

  function promoteCommand(agent, tail) {
    const raw = String(tail ?? '').trim()
    if (!raw) return { kind: 'error', text: '用法：/memory promote <docId> [--text <一句话>]' }
    const parsed = /^(\S+)(?:\s+--text\s+([\s\S]+))?$/.exec(raw)
    if (!parsed) return { kind: 'error', text: '用法：/memory promote <docId> [--text <一句话>]' }
    const docId = parsed[1].replace(/^m:/, '')
    const customText = parsed[2] ? parsed[2].trim() : ''
    if (isReadOnly()) return { kind: 'error', text: '当前实例处于只读模式（另一个实例持有写租约）。' }
    const doc = findDoc(docId)
    if (!doc) return { kind: 'error', text: '外文库没有这条：' + docId + '，可先用 /memory search 找。' }
    const sid = String(agent.id)
    const at = now()
    const text = (customText || String(doc.text ?? '')).trim().slice(0, 120)
    if (!text) return { kind: 'error', text: '这条原文是空的，无法晋升。' }
    const result = facts.addFact(sid, {
      text,
      tag: 'misc',
      source: 'promote',
      baseWeight: 2.5,
      importance: 60,
      from: makeFrom({ sessionId: doc.sid || sid, kind: 'private', actor: 'user', at: Number.isFinite(doc.t) ? doc.t : at }),
      to: makeTo({ owner: true, sensitive: false, circle: [sid] })
    })
    if (result.duplicate) {
      return { kind: 'success', text: '已在事实里，命中 +1：[m:' + result.fact.id + '] ' + result.fact.text }
    }
    const limit = config.facts.maxPromoted
    const active = facts.list(sid).filter((fact) => !fact.archived && fact.source === 'promote')
    let evicted = []
    if (active.length > limit) {
      const ranked = active.slice().sort((a, b) => weightOf(a, config.weights, at) - weightOf(b, config.weights, at))
      evicted = ranked.slice(0, active.length - limit)
      for (const fact of evicted) facts.archive(sid, fact.id, 'capacity')
    }
    refreshBlock(stateOf(sid))
    const note = evicted.length ? '\n超出上限 ' + limit + '，淘汰最弱 ' + evicted.length + ' 条：' + evicted.map((fact) => fact.id).join(', ') : ''
    return { kind: 'success', text: '已晋升 [m:' + result.fact.id + '] w≈2.50 ' + result.fact.text + note }
  }

  function demoteCommand(agent, id) {
    if (!id) return { kind: 'error', text: '用法：/memory demote <factId>' }
    if (isReadOnly()) return { kind: 'error', text: '当前实例处于只读模式，无法归档。' }
    const clean = String(id).replace(/^m:/, '')
    const sid = String(agent.id)
    const target = facts.list(sid).find((fact) => fact.id === clean)
    if (!target) return { kind: 'error', text: '没有找到事实：' + clean }
    const wasPromoted = target.source === 'promote'
    const ok = facts.archive(sid, clean, wasPromoted ? 'demote' : 'manual')
    refreshBlock(stateOf(sid))
    return ok
      ? { kind: 'success', text: '已退回按需：' + clean + (wasPromoted ? '' : '（这条本来不是晋升来的，按普通归档处理）') }
      : { kind: 'error', text: '归档失败：' + clean }
  }

  function topDocsCommand(agent, tail) {
    const { flags } = parseFlags(tail)
    let days = config.review.citationTtlDays
    for (const flag of flags) {
      if (flag.startsWith('days=')) days = Number(flag.slice('days='.length))
    }
    if (!Number.isFinite(days) || days <= 0) days = config.review.citationTtlDays
    const rows = deps.citations.recent({ days, now: now() })
    const counts = new Map()
    for (const row of rows) {
      for (const id of row.docIds ?? []) counts.set(id, (counts.get(id) ?? 0) + 1)
    }
    if (counts.size === 0) return { kind: 'success', text: '最近 ' + days + ' 天没有引用记录，先聊几轮再看。' }
    const docById = new Map(store.docs().map((doc) => [doc.id, doc]))
    const top = [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 15)
    const lines = top.map(([id, hits]) => {
      const doc = docById.get(id)
      const head = doc
        ? isoTime(doc.t) + ' ' + (doc.role ?? '?') + ' ' + String(doc.text ?? '').replace(/\s+/g, ' ').slice(0, 100)
        : '（原文已不在外文库）'
      return '[m:' + id + '] ×' + hits + '  ' + head
    })
    return { kind: 'success', text: ['被引用最多的原文（最近 ' + days + ' 天，共 ' + counts.size + ' 条）', ...lines].join('\n') }
  }

  function pruneCommand(tail) {
    if (isReadOnly()) return { kind: 'error', text: '当前实例处于只读模式，无法清理分片。' }
    const keep = config.capacity.eventsRetentionMonths
    if (!(Number(keep) > 0)) return { kind: 'success', text: 'eventsRetentionMonths 为 0：原文全部保留、不清理（想要按月清理就设一个大于 0 的月数）。' }
    const dryRun = parseFlags(tail).flags.has('dry-run')
    const victims = store.prune({ keepMonths: keep, now: now(), dryRun })
    if (victims.length === 0) return { kind: 'success', text: `没有超出 ${keep} 个月保留期的分片。` }
    return {
      kind: 'success',
      text: `${dryRun ? '将删除' : '已删除'} ${victims.length} 个分片：${victims.join(', ')}`
    }
  }

  function exportCommand(agent, tail) {
    const sid = String(agent.id)
    const cardsOnly = parseFlags(tail).flags.has('cards')
    const payload = cardsOnly
      ? {
          exportedAt: now(),
          plugin: 'dsh-isle',
          kind: 'cards',
          cards: facts.list(sid).map((fact) => ({
            id: fact.id,
            text: fact.text,
            tag: fact.tag,
            clarity: fact.clarity,
            importance: fact.importance,
            initial: fact.initial === true,
            pinned: fact.pinned === true,
            archived: fact.archived === true,
            archivedReason: fact.archivedReason ?? null,
            hits: fact.hits,
            recallCount: fact.recallCount,
            createdAt: fact.createdAt,
            lastSeenAt: fact.lastSeenAt,
            from: fact.from,
            to: fact.to
          }))
        }
      : (() => {
          const sids = new Set(store.docs().map((doc) => doc.sid).filter(Boolean))
          sids.add(sid)
          const factRows = []
          for (const sessionId of sids) factRows.push(...facts.list(sessionId))
          return {
            exportedAt: now(),
            plugin: 'dsh-isle',
            dataDir,
            stats: store.stats(),
            docs: store.docs(),
            facts: factRows,
            summaries: [...sids].flatMap((sessionId) => summaries.list(sessionId))
          }
        })()
    const file = path.join(dataDir, 'exports', `memory-${Date.now()}.json`)
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true })
      writeJsonAtomic(file, payload)
      return { kind: 'success', text: `已导出：${file}` }
    } catch (error) {
      return { kind: 'error', text: `导出失败：${String(error?.message ?? error)}` }
    }
  }

  return async function handle(invocation) {
    const agent = invocation?.agent
    if (!agent || agent.id === undefined || agent.id === null) {
      return { kind: 'error', text: '该命令只能由会话内的 agent 执行。' }
    }
    const raw = String(invocation.rawInput ?? '').trim()
    if (!raw) return status(agent)
    const [sub, ...rest] = raw.split(/\s+/)
    const tail = raw.slice(sub.length).trim()
    switch (sub.toLowerCase()) {
      case 'status': return status(agent)
      case 'cards': return cardsCommand(agent, tail)
      case 'search': return searchCommand(agent, tail)
      case 'exp': return expCommand(agent, tail)
      case 'archive': return archiveCommand(agent, tail)
      case 'facts': return factsCommand(agent)
      case 'add': return addCommand(agent, tail)
      case 'decay': return decayCommand(agent, tail)
      case 'review': return reviewCommand(agent)
      case 'import': return importCommand(agent)
      case 'forget': return forgetCommand(agent, rest[0])
      case 'promote': return promoteCommand(agent, tail)
      case 'demote': return demoteCommand(agent, rest[0])
      case 'top-docs': return topDocsCommand(agent, tail)
      case 'prune': return pruneCommand(tail)
      case 'export': return exportCommand(agent, tail)
      case 'remind': {
        if (!reminders || typeof reminders.describe !== 'function') return { kind: 'error', text: '提醒模块不可用' }
        const parts = tail.split(/\s+/).filter(Boolean)
        if (!parts.length) return { kind: 'success', text: reminders.describe().join('\n') }
        const item = parts[0].toLowerCase()
        if (!ITEM_KEYS.includes(item)) return { kind: 'error', text: `没有这一项：${parts[0]}（可选：${ITEM_KEYS.join(' / ')}）` }
        const patch = {}
        for (const tok of parts.slice(1)) {
          if (tok === 'on') patch.enabled = true
          else if (tok === 'off') patch.enabled = false
          else if (/^hour=\d+$/.test(tok)) patch.hour = Number(tok.slice(5))
          else if (/^every=\d+$/.test(tok)) patch.everyDays = Number(tok.slice(6))
          else if (tok === 'reset') patch.reset = true
          else return { kind: 'error', text: `看不懂：${tok}。用法：/memory remind <项> hour=N | every=N | on | off | reset` }
        }
        if (patch.reset && Object.keys(patch).length > 1) return { kind: 'error', text: 'reset 不能和别的参数一起写。' }
        if (!Object.keys(patch).length) return { kind: 'success', text: reminders.describe().filter((l) => l.trim().startsWith(item + '（')).join('\n') }
        const r = reminders.setRemind(item, patch)
        return { kind: r.ok ? 'success' : 'error', text: r.text }
      }
      case 'done': {
        if (!reminders || typeof reminders.markDone !== 'function') return { kind: 'error', text: '提醒模块不可用' }
        const r = reminders.markDone(rest[0], String(agent.id))
        return { kind: r.ok ? 'success' : 'error', text: r.text }
      }
      case 'help': return { kind: 'success', text: HELP }
      default:
        return { kind: 'error', text: `未知子命令：${sub}\n\n${HELP}` }
    }
  }
}
