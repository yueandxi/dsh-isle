/**
 * mock 运行时集成测试 v2：敏感事实、每日衰减、写租约只读、卡片命令。
 * 运行：node scripts/mock-v2.mjs
 */

import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { createRuntime } from '../lib/runtime.js'

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-memory-mock-v2-'))
const SID = 'sess-1'
const T0 = new Date(2026, 1, 1, 10, 0, 0).getTime()
const DAY = 86400000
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

function createHarness() {
  const listeners = new Map()
  const sections = []
  const commands = []
  const agent = {
    id: SID,
    status: 'idle',
    session: { id: SID },
    ctx: {
      inject(services, callback) {
        return callback({
          systemPrompt: {
            section(definition) {
              sections.push(definition)
              return { dispose() {} }
            }
          }
        })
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
      fn()
    },
    get(name) {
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
  return { ctx, agent, sections, commands }
}

/** 12-27 拆段后：把所有 section 的文本拼起来当整块注入看。 */
function promptText(h) {
  return h.sections.map((s) => (typeof s.text === 'function' ? s.text() : '')).filter(Boolean).join('\n\n')
}

function userEvent(seq, time, text) {
  return { type: 'user/message', seq, time, data: { content: [{ type: 'text', text }] } }
}

const baseConfig = (dataDir) => ({
  dataDir,
  idle: { enabled: false },
  decay: { enabled: true, dailyHour: 0, recentDays: 7, fuzzyAfterDays: 7, forgetAfterDays: 60, catchUpDays: 30, minOwnerImportance: 65 },
  facts: { autoExtract: true }
})

await test('敏感事实写入记忆但不进系统提示词', async () => {
  let clock = T0
  const h = createHarness()
  const runtime = createRuntime(h.ctx, baseConfig(path.join(TMP, 'sensitive')), { now: () => clock })
  h.ctx.emit('agent/created', { agent: h.agent })
  h.ctx.emit('session/event', h.agent.session, userEvent(1, clock, '我叫小林，记住了'))
  const added = await h.commands[0].handler({ agent: h.agent, rawInput: 'add --sensitive 这是我的私密口令' })
  assert.equal(added.kind, 'success')
  const block = promptText(h)
  assert.match(block, /小林/)
  assert.equal(block.includes('私密口令'), false)
  const rows = runtime.facts.list(SID)
  assert.ok(rows.some((row) => row.to?.sensitive === true))
  runtime.dispose()
})

await test('tick 执行每日衰减并刷新注入块', async () => {
  let clock = T0
  const h = createHarness()
  const runtime = createRuntime(h.ctx, baseConfig(path.join(TMP, 'decay')), { now: () => clock })
  h.ctx.emit('agent/created', { agent: h.agent })
  h.ctx.emit('session/event', h.agent.session, userEvent(1, clock, '我喜欢黑色显卡'))
  assert.equal(runtime.facts.list(SID)[0].clarity, 'clear')
  clock += 40 * DAY
  await runtime.tick()
  const row = runtime.facts.list(SID)[0]
  assert.notEqual(row.clarity, 'clear')
  assert.ok(runtime.statusOf(SID).lastDecay)
  runtime.dispose()
})

await test('同一数据目录的第二个实例进入只读，不写原文', async () => {
  let clock = T0
  const dir = path.join(TMP, 'lease')
  const h1 = createHarness()
  const r1 = createRuntime(h1.ctx, baseConfig(dir), { now: () => clock })
  const h2 = createHarness()
  const r2 = createRuntime(h2.ctx, baseConfig(dir), { now: () => clock })
  assert.equal(r1.readOnly, false)
  assert.equal(r2.readOnly, true)
  h2.ctx.emit('agent/created', { agent: h2.agent })
  h2.ctx.emit('session/event', h2.agent.session, userEvent(1, clock, '只读实例不应该写入'))
  assert.equal(r2.store.stats().docs, 0)
  // 12-28 修：租约过期后，只读实例下一次 tick 自动接管；旧实例失租停写
  clock += 185000 // leaseMs 12-28 提到 180000
  await r2.tick()
  assert.equal(r2.readOnly, false, '租约过期后只读实例接管')
  await r1.tick()
  assert.equal(r1.leaseLost, true, '旧实例心跳失败→失租停止写')
  h2.ctx.emit('session/event', h2.agent.session, userEvent(2, clock, '接管之后能写了'))
  assert.equal(r2.store.stats().docs, 1)
  // 12-28 小鱼 M1：失租的旧实例（readOnly=false 但 leaseLost=true）也不能再写 events/facts
  h1.ctx.emit('session/event', h1.agent.session, userEvent(3, clock, '失租的旧实例也不该写了'))
  assert.equal(r2.store.stats().docs, 1, '失租后旧实例不写')
  r2.dispose()
  r1.dispose()
})

await test('命令：cards / decay --dry-run / archive / prune', async () => {
  const clock = T0
  const h = createHarness()
  const runtime = createRuntime(h.ctx, baseConfig(path.join(TMP, 'commands')), { now: () => clock })
  h.ctx.emit('agent/created', { agent: h.agent })
  h.ctx.emit('session/event', h.agent.session, userEvent(1, clock, '我喜欢黑色显卡'))
  const cards = await h.commands[0].handler({ agent: h.agent, rawInput: 'cards' })
  assert.match(cards.text, /记忆卡/)
  assert.match(cards.text, /c=clear/)
  const dry = await h.commands[0].handler({ agent: h.agent, rawInput: 'decay --dry-run' })
  assert.equal(dry.kind, 'success')
  const prune = await h.commands[0].handler({ agent: h.agent, rawInput: 'prune --dry-run' })
  assert.equal(prune.kind, 'success')
  const forget = await h.commands[0].handler({ agent: h.agent, rawInput: `forget ${runtime.facts.list(SID)[0].id}` })
  assert.equal(forget.kind, 'success')
  const archived = await h.commands[0].handler({ agent: h.agent, rawInput: 'archive' })
  assert.match(archived.text, /归档记忆/)
  const exported = await h.commands[0].handler({ agent: h.agent, rawInput: 'export --cards' })
  assert.equal(exported.kind, 'success')
  runtime.dispose()
})

await test('入口 apply 与卸载清理', async () => {
  const h = createHarness()
  let disposed = false
  const ctx = { ...h.ctx, effect(fn) { const cleanup = fn(); return () => { disposed = true; cleanup?.() } } }
  const { apply } = await import('../index.js')
  apply(ctx, baseConfig(path.join(TMP, 'entry')))
  assert.ok(h.sections.length >= 1)
  h.ctx.emit('agent/created', { agent: h.agent })
  assert.ok(disposed === false)
})

console.log('\n' + '-'.repeat(60))
if (failures.length) {
  for (const failure of failures) console.error(`\n[FAIL] ${failure.name}\n${failure.error?.stack ?? failure.error}`)
  console.error(`\nMOCK-V2 FAIL ${passed} passed, ${failures.length} failed`)
  process.exit(1)
}
console.log(`MOCK-V2 PASS ${passed} tests`)
