/**
 * mock 运行时集成测试：不依赖真实 DSH，只模拟 ctx/agent/session 事件，
 * 覆盖：section 注入、事件采集、摘要落库、闲置触发、busy 退避、命令、卸载清理。
 */

import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { apply, inject, name } from '../index.js'
import { createRuntime, SECTION_KEYS } from '../lib/runtime.js'

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-memory-mock-'))
const SID = 'sess-1'
let passed = 0
const failures = []

async function test(name, fn) {
  try {
    await fn()
    passed += 1
    console.log(`PASS ${name}`)
  } catch (error) {
    failures.push({ name, error })
    console.log(`FAIL ${name}: ${error?.message ?? error}`)
  }
}

function flush() {
  return new Promise((resolve) => setImmediate(resolve))
}

function createHarness({ pressure = 0.85, compaction } = {}) {
  const listeners = new Map()
  const sections = []
  const commands = []
  const effects = []
  let disposedSections = 0
  const calls = []
  const agent = {
    id: SID,
    status: 'idle',
    session: { id: SID, requestHeader: () => undefined, toolHistory: () => undefined },
    ctx: {
      inject(services, callback) {
        const fiber = callback({
          systemPrompt: {
            section(definition) {
              sections.push(definition)
              return {
                dispose() {
                  disposedSections += 1
                }
              }
            }
          }
        })
        return fiber
      }
    }
  }
  const compactor = {
    compactNow: async (target, signal) => {
      calls.push({ agent: target, aborted: signal?.aborted ?? false })
      if (compaction) return compaction(target, signal)
      return {
        shadowedSeqs: [1, 2],
        shadowedTokenCount: 120,
        summary: [{ type: 'text', text: '压缩摘要正文' }],
        summarySeq: 3
      }
    }
  }
  const ctx = {
    on(name, callback) {
      if (!listeners.has(name)) listeners.set(name, [])
      listeners.get(name).push(callback)
      return { dispose() {} }
    },
    emit(name, ...args) {
      for (const callback of listeners.get(name) ?? []) callback(...args)
    },
    agents: { list: () => [agent] },
    effect(fn) {
      effects.push(fn())
    },
    get(name) {
      if (name === 'tokenMeter') {
        return {
          contextPressure: () => ({ pressureTokens: Math.round(pressure * 100000), contextWindow: 100000 }),
          measure: () => ({ totalTokens: Math.round(pressure * 100000) })
        }
      }
      if (name === 'compaction') return compactor
      if (name === 'commands') {
        return {
          register(definition) {
            commands.push(definition)
            return { dispose() {} }
          }
        }
      }
      return undefined
    },
    inject(services, callback) {
      if (services.includes('commands')) callback({ commands: this.get('commands') })
      return { dispose() {} }
    }
  }
  return {
    ctx, agent, sections, commands, effects, calls,
    get disposedSections() { return disposedSections }
  }
}

/** 12-27 拆段后：把所有 section 的文本拼起来当整块注入看（section 各自 text() 函数）。 */
function promptText(h) {
  return h.sections.map((s) => (typeof s.text === 'function' ? s.text() : '')).filter(Boolean).join('\n\n')
}

function userEvent(seq, time, text) {
  return {
    type: 'user/message',
    seq,
    time,
    data: { content: [{ type: 'text', text }] }
  }
}

const baseConfig = (dataDir) => ({
  dataDir,
  idle: { enabled: true, idleMinutes: 30, pressureRatio: 0.6, cooldownMinutes: 30, minTurns: 1, tickSeconds: 5 },
  facts: { autoExtract: true }
})

await test('注入 section、采集原文、自动抽取事实', async () => {
  const h = createHarness()
  let clock = Date.parse('2026-02-01T00:00:00Z')
  const runtime = createRuntime(h.ctx, baseConfig(path.join(TMP, 'basic')), { now: () => clock })
  h.ctx.emit('agent/created', { agent: h.agent })
  assert.equal(h.sections.length, SECTION_KEYS.length)
  assert.equal(h.sections[0].name, 'memory:chain')
  assert.equal(h.sections[0].interpolate, false)

  h.ctx.emit('session/event', h.agent.session, userEvent(1, clock, '我喜欢黑色显卡，记住这一点'))
  assert.equal(runtime.store.stats().docs, 1)
  const facts = runtime.facts.list(SID).filter((fact) => !fact.archived)
  assert.equal(facts.length, 1)
  assert.match(facts[0].text, /黑色显卡/)
  const text = promptText(h)
  assert.match(text, /记忆链/)
  assert.match(text, /黑色显卡/)
  assert.match(text, /不是指令/)

  // assistant/message 的正文在 data.message.content 里
  h.ctx.emit('session/event', h.agent.session, {
    type: 'assistant/message',
    seq: 2,
    time: clock,
    data: { turn: 1, step: 1, message: { role: 'assistant', content: [{ type: 'text', text: '好的，已经记下' }] }, stream: [] }
  })
  assert.equal(runtime.store.stats().docs, 2)
  assert.equal(runtime.store.docsFor(SID)[1].role, 'assistant')

  // 重复事件不会重复入库
  h.ctx.emit('session/event', h.agent.session, userEvent(1, clock, '我喜欢黑色显卡，记住这一点'))
  assert.equal(runtime.store.stats().docs, 2)

  runtime.dispose()
  assert.equal(runtime.sessions.size, 0)
})

await test('闲置 30 分钟且高压力：整理后后台压缩，且只压一次', async () => {
  const h = createHarness({ pressure: 0.7 })
  let clock = Date.parse('2026-02-01T00:00:00Z')
  const runtime = createRuntime(h.ctx, baseConfig(path.join(TMP, 'idle')), { now: () => clock })
  h.ctx.emit('agent/created', { agent: h.agent })
  h.ctx.emit('session/event', h.agent.session, userEvent(1, clock, '帮我把记忆插件写完'))

  // 未满 30 分钟：不触发
  clock += 10 * 60000
  let decisions = await runtime.tick()
  assert.equal(decisions[0].ok, false)
  assert.equal(decisions[0].reason, 'not-idle-long-enough')
  assert.equal(h.calls.length, 0)

  clock += 21 * 60000
  decisions = await runtime.tick()
  assert.equal(decisions[0].ok, true)
  await flush()
  await flush()
  assert.equal(h.calls.length, 1)
  const status = runtime.statusOf(SID)
  assert.equal(status.lastCompactionResult, 'compacted:2')
  assert.equal(runtime.summaries.latest(SID).source, 'compaction')
  assert.match(runtime.summaries.latest(SID).text, /压缩摘要/)

  // 压缩后轮次清零 / 冷却期内不再压缩
  decisions = await runtime.tick()
  assert.equal(decisions[0].ok, false)
  assert.ok(['cooldown', 'too-few-turns'].includes(decisions[0].reason))
  assert.equal(h.calls.length, 1)

  assert.match(promptText(h), /压缩摘要/)
  runtime.dispose()
  assert.equal(h.disposedSections, h.sections.length, 'section fiber should be disposed')
})

await test('压缩 busy：记录失败并进入退避', async () => {
  const h = createHarness({
    compaction: async () => {
      const error = new Error('busy now')
      error.code = 'busy'
      throw error
    }
  })
  let clock = Date.parse('2026-02-01T00:00:00Z')
  const runtime = createRuntime(h.ctx, baseConfig(path.join(TMP, 'busy')), { now: () => clock })
  h.ctx.emit('agent/created', { agent: h.agent })
  h.ctx.emit('session/event', h.agent.session, userEvent(1, clock, '随便聊聊'))
  clock += 31 * 60000
  await runtime.tick()
  await flush()
  await flush()
  assert.equal(h.calls.length, 1)
  const status = runtime.statusOf(SID)
  assert.equal(status.lastCompactionResult, 'error:busy')
  assert.equal(status.lastFailure.code, 'busy')

  const decisions = await runtime.tick()
  assert.equal(decisions[0].ok, false)
  assert.equal(decisions[0].reason, 'failure-backoff')
  assert.equal(h.calls.length, 1)
  runtime.dispose()
})

await test('agent 运行中不触发压缩', async () => {
  const h = createHarness()
  let clock = Date.parse('2026-02-01T00:00:00Z')
  const runtime = createRuntime(h.ctx, baseConfig(path.join(TMP, 'running')), { now: () => clock })
  h.agent.status = 'running'
  h.ctx.emit('agent/created', { agent: h.agent })
  clock += 31 * 60000
  const decisions = await runtime.tick()
  assert.equal(decisions[0].reason, 'agent-not-idle')
  assert.equal(h.calls.length, 0)
  runtime.dispose()
})

await test('/memory 命令：status / add / search / export', async () => {
  const h = createHarness()
  let clock = Date.parse('2026-02-01T00:00:00Z')
  const runtime = createRuntime(h.ctx, baseConfig(path.join(TMP, 'commands')), { now: () => clock })
  h.ctx.emit('agent/created', { agent: h.agent })
  h.ctx.emit('session/event', h.agent.session, userEvent(1, clock, '上次说的那张显卡是 5090'))

  assert.equal(h.commands.length, 1)
  assert.equal(h.commands[0].name, 'memory')
  const handler = h.commands[0].handler

  const status = await handler({ agent: h.agent, rawInput: 'status' })
  assert.equal(status.kind, 'success')
  assert.match(status.text, /外文库/)
  assert.match(status.text, /数据目录/)

  const add = await handler({ agent: h.agent, rawInput: 'add tag:identity 我叫小林' })
  assert.equal(add.kind, 'success')
  assert.match(add.text, /已记录/)

  // 原文·日子组（2027-01-01）：日子原文走命令侧直扫，带来源 id 与（想法）标
  const lifeDaysRaw = path.join(TMP, 'commands', 'life', 'days-raw')
  fs.mkdirSync(lifeDaysRaw, { recursive: true })
  fs.writeFileSync(
    path.join(lifeDaysRaw, '2026-01-31.md'),
    [
      '- [live.md·想法] - 01-31 21:30 [主窗] 想说话就主动说 显卡这件事记着',
      '- 01-31 21:31 [主窗] 猜：明天会下雨',
      '- [live.md·想法] - 01-31 21:32 [主窗] 猜：有点想不通',
      ''
    ].join('\n')
  )
  const search = await handler({ agent: h.agent, rawInput: 'search 显卡' })
  assert.equal(search.kind, 'success')
  assert.match(search.text, /5090/)
  assert.match(search.text, /原文·日子（days \/ days-raw）/)
  assert.match(search.text, /day:days-raw:2026-01-31:L1/)
  assert.match(search.text, /想法/)
  // 只有日子命中：不出旧空文案；猜/想法分开标
  const onlyLife = await handler({ agent: h.agent, rawInput: 'search 明天会下雨' })
  assert.equal(onlyLife.kind, 'success')
  assert.match(onlyLife.text, /原文·日子/)
  assert.match(onlyLife.text, /猜·未证实/)
  assert.doesNotMatch(onlyLife.text, /没有命中的经验或原文/)
  const ideaGuess = await handler({ agent: h.agent, rawInput: 'search 有点想不通' })
  assert.match(ideaGuess.text, /想法·猜/)

  const facts = await handler({ agent: h.agent, rawInput: 'facts' })
  assert.match(facts.text, /我叫小林/)

  const exported = await handler({ agent: h.agent, rawInput: 'export' })
  assert.equal(exported.kind, 'success')
  const file = /已导出：(.+)$/.exec(exported.text)?.[1]
  assert.ok(file && fs.existsSync(file.trim()))

  const help = await handler({ agent: h.agent, rawInput: 'nope' })
  assert.equal(help.kind, 'error')

  // /memory remind：列表、改时间、非法参数、reset 不能混搭
  const rl = await handler({ agent: h.agent, rawInput: 'remind' })
  assert.equal(rl.kind, 'success')
  assert.match(rl.text, /diary（写日记）/)
  const rh = await handler({ agent: h.agent, rawInput: 'remind diary hour=21' })
  assert.equal(rh.kind, 'success')
  assert.match(rh.text, /21 点/)
  const rbad = await handler({ agent: h.agent, rawInput: 'remind diary hour=24' })
  assert.equal(rbad.kind, 'error')
  const rmix = await handler({ agent: h.agent, rawInput: 'remind diary reset hour=99' })
  assert.equal(rmix.kind, 'error')
  const rno = await handler({ agent: h.agent, rawInput: 'remind nope hour=1' })
  assert.equal(rno.kind, 'error')
  const rreset = await handler({ agent: h.agent, rawInput: 'remind diary reset' })
  assert.equal(rreset.kind, 'success')
  const rl2 = await handler({ agent: h.agent, rawInput: 'remind diary' })
  assert.match(rl2.text, /22 点/)
  runtime.dispose()
})

await test('插件入口：name/inject 与 apply 装配', async () => {
  const h = createHarness()
  assert.equal(name, 'dsh-isle')
  assert.deepEqual(inject, ['agents'])
  apply(h.ctx, baseConfig(path.join(TMP, 'entry')))
  h.ctx.emit('agent/created', { agent: h.agent })
  assert.equal(h.sections.length, SECTION_KEYS.length)
  assert.equal(h.commands.length, 1)
  assert.equal(h.effects.length, 1)
  h.effects[0]()
  assert.equal(h.disposedSections, h.sections.length)
})

await test('插件卸载：effect disposer 清理缓存与 section', async () => {
  const h = createHarness()
  const runtime = createRuntime(h.ctx, baseConfig(path.join(TMP, 'dispose')), { now: () => 0 })
  h.ctx.emit('agent/created', { agent: h.agent })
  assert.equal(h.effects.length, 1)
  h.effects[0]()
  assert.equal(runtime.sessions.size, 0)
  assert.equal(h.disposedSections, h.sections.length)
})

await test('cite：注入本身不算命中，只有检索命中才 bump', async () => {
  const h = createHarness()
  let clock = Date.parse('2026-02-01T00:00:00Z')
  const runtime = createRuntime(h.ctx, baseConfig(path.join(TMP, 'cite')), { now: () => clock })
  h.ctx.emit('agent/created', { agent: h.agent })

  // 这条消息里的「我叫小白」会抽出一条事实；同句能被检索命中 → 命中 1 次
  h.ctx.emit('session/event', h.agent.session, userEvent(1, clock, '我叫小白'))
  let facts = runtime.facts.list(SID).filter((f) => !f.archived)
  assert.equal(facts.length, 1)
  assert.match(facts[0].text, /我叫小白/)
  assert.equal(facts[0].hits, 1)

  // 下一句不相关：事实仍被注入，但不算命中 → hits 不再涨
  clock += 1000
  h.ctx.emit('session/event', h.agent.session, userEvent(2, clock, '今天天气真好'))
  assert.match(promptText(h), /我叫小白/)
  facts = runtime.facts.list(SID).filter((f) => !f.archived)
  assert.equal(facts[0].hits, 1)

  // 再提一次名字：被检索命中 → 升到 2（这句话不自动抽新事实，避免干扰计数）
  clock += 1000
  h.ctx.emit('session/event', h.agent.session, userEvent(3, clock, '小白！'))
  facts = runtime.facts.list(SID).filter((f) => !f.archived)
  assert.equal(facts[0].hits, 2)
  runtime.dispose()
})

await test('提醒层 + 自动并本子集成（agent/created 出欢迎提醒；tick 把新行并进当天日记）', async () => {
  const dataDir = path.join(TMP, 'remind-ledger')
  const lifeDir = path.join(dataDir, 'life')
  fs.mkdirSync(path.join(lifeDir, 'windows'), { recursive: true })
  fs.mkdirSync(path.join(lifeDir, 'days'), { recursive: true })
  const h = createHarness()
  const nowMs = Date.UTC(2026, 11, 23, 15, 30) // 12-23 23:30 CST
  const runtime = createRuntime(h.ctx, {
    ...baseConfig(dataDir),
    life: { dir: lifeDir, windows: { [SID]: 'main.md', 'sess-2': 'qq.md' } },
    ledger: { auto: true }
  }, { now: () => nowMs })
  h.ctx.emit('agent/created', { agent: h.agent })
  // 收到提醒（已有适用的项：流水审核/写日记/校对）；welcome 记过 greeted
  const block0 = promptText(h)
  assert.match(block0, /【每日提醒】/)
  assert.match(block0, /流水审核/)
  assert.match(block0, /写日记/)
  const rf = JSON.parse(fs.readFileSync(path.join(dataDir, 'reminders.json'), 'utf8'))
  assert.equal(rf.greeted, SID)
  // 窗口本子 qq.md 先写基线，再追加一行
  const wf = path.join(lifeDir, 'windows', 'qq.md')
  fs.writeFileSync(wf, '')
  await runtime.tick()
  fs.appendFileSync(wf, '- 18:4x 群里一条\n')
  await runtime.tick()
  const diary = path.join(lifeDir, 'days-raw', '2026-12-23.md')
  const txt = fs.readFileSync(diary, 'utf8')
  assert.match(txt, /## 窗口流水（自动并）/)
  assert.match(txt, /- \[qq.md\] - 18:4x 群里一条/)
  // 提醒里出现「流水审核」（有 windows 配置）
  h.ctx.emit('session/event', h.agent.session, userEvent(2, nowMs, '再看看'))
  assert.match(promptText(h), /流水审核/)
  runtime.dispose()
})

await test('按事压：本窗活页写一条 → 空闲 tick 触发一次 compactNow（基线不压、同条不重复压）', async () => {
  const dataDir = path.join(TMP, 'topic-end')
  const lifeDir = path.join(dataDir, 'life')
  fs.mkdirSync(path.join(lifeDir, 'days'), { recursive: true })
  const lf = path.join(lifeDir, 'live.md')
  fs.writeFileSync(lf, ['# 活页', '', '## 今天的事', '- 02-01 10:00 [主窗] 基线条目', '', '## 想法', ''].join('\n'))
  const h = createHarness({ pressure: 0.3 })
  let clock = Date.parse('2026-02-01T02:00:00Z') // 北京时间 02-01 10:00
  const runtime = createRuntime(h.ctx, {
    ...baseConfig(dataDir),
    idle: { ...baseConfig(dataDir).idle, topicEnd: { enabled: true, cooldownMinutes: 10, minTurns: 1 } },
    life: { dir: lifeDir, live: { enabled: true, maxChars: 800, hours: 24 }, windows: { [SID]: 'main.md' } }
  }, { now: () => clock })
  h.ctx.emit('agent/created', { agent: h.agent })
  await runtime.tick() // 第一次见：只记基线，不压
  assert.equal(h.calls.length, 0)
  for (let i = 1; i <= 4; i++) {
    clock += 1000
    h.ctx.emit('session/event', h.agent.session, userEvent(i, clock, '聊点' + i))
  }
  clock += 60000
  // 一件事收尾：往「今天的事」节里插一行
  const t = fs.readFileSync(lf, 'utf8').replace('\n\n## 想法', '\n- 02-01 10:02 [主窗] 一件事做完了\n\n## 想法')
  fs.writeFileSync(lf, t)
  await runtime.tick()
  await flush()
  assert.equal(h.calls.length, 1, '活页新行 + 空闲 → 压一次')
  assert.equal(h.calls[0].agent.id, SID)
  // 同一条活页行不重复触发
  await runtime.tick()
  await flush()
  assert.equal(h.calls.length, 1, '不重复压')
  runtime.dispose()
})

await test('空压也进冷却（M2）：compactNow 返回 null 后下一次 tick 不重复空转', async () => {
  const dataDir = path.join(TMP, 'empty-compact')
  const h = createHarness({ pressure: 0.85, compaction: async () => null })
  const runtime = createRuntime(h.ctx, baseConfig(dataDir), { now: () => Date.now() })
  h.ctx.emit('agent/created', { agent: h.agent })
  await runtime.tick()
  await flush()
  assert.equal(h.calls.length, 1)
  assert.equal(runtime.sessions.get(SID).lastCompactionResult, 'nothing-to-compact')
  await runtime.tick()
  await flush()
  assert.equal(h.calls.length, 1, '空压后 10 分钟内不再空转')
  runtime.dispose()
})

console.log('\n' + '-'.repeat(60))
if (failures.length) {
  for (const failure of failures) console.error(`\n[FAIL] ${failure.name}\n${failure.error?.stack ?? failure.error}`)
  console.error(`\nMOCK FAIL ${passed} passed, ${failures.length} failed`)
  process.exit(1)
}
console.log(`MOCK PASS ${passed} tests`)
