/**
 * 闲置压缩判定（纯函数，便于单测）。
 *
 * 触发条件：agent 空闲、闲置 ≥ idleMinutes、上下文压力 ≥ pressureRatio、
 * 距上次压缩的用户轮次 ≥ minTurns、不在冷却/失败退避中、没有进行中的压缩。
 */

export const MINUTE_MS = 60000
export const FAILURE_BACKOFF_MS = 10 * MINUTE_MS

export function shouldCompress(state = {}, config = {}, now = Date.now()) {
  const all = config.idle ?? {}
  if (!all.enabled) return { ok: false, reason: 'disabled' }
  // 按会话覆盖阈值（12-21 定）：QQ 窗口这类消息不重要的窗口可以压得更勤。
  const over = state.sid && all.bySession && typeof all.bySession === 'object' ? all.bySession[state.sid] : undefined
  const idle = over && typeof over === 'object' ? { ...all, ...over } : all
  if (state.status !== 'idle') return { ok: false, reason: 'agent-not-idle' }
  if (state.inFlight || state.compacting) return { ok: false, reason: 'already-compacting' }

  const pressure = Number(state.pressureRatio)
  if (!Number.isFinite(pressure)) return { ok: false, reason: 'pressure-unknown' }
  if (pressure < idle.pressureRatio) return { ok: false, reason: 'pressure-below-threshold' }

  // 高压兜底：压力到 highPressureRatio 就不等 idleMinutes / minTurns，
  // 否则每 2 分钟就有 wake 的窗口（QQ 窗）永远等不到 30 分钟空闲。
  const high = Number(idle.highPressureRatio)
  const overHigh = Number.isFinite(high) && high > 0 && pressure >= high

  const lastActivityAt = Number(state.lastActivityAt)
  if (!Number.isFinite(lastActivityAt)) return { ok: false, reason: 'no-activity-yet' }
  if (!overHigh && now - lastActivityAt < idle.idleMinutes * MINUTE_MS) return { ok: false, reason: 'not-idle-long-enough' }

  const turns = Number(state.turnsSinceCompact) || 0
  if (!overHigh && turns < idle.minTurns) return { ok: false, reason: 'too-few-turns' }

  const lastCompactAt = Number(state.lastCompactAt) || 0
  if (lastCompactAt > 0 && now - lastCompactAt < idle.cooldownMinutes * MINUTE_MS) {
    return { ok: false, reason: 'cooldown' }
  }

  const lastFailureAt = Number(state.lastFailureAt) || 0
  if (lastFailureAt > 0 && now - lastFailureAt < FAILURE_BACKOFF_MS) {
    return { ok: false, reason: 'failure-backoff' }
  }

  return { ok: true, reason: 'ready' }
}

/** 人类可读的判定说明，供 /memory status 使用。 */
export function explainDecision(decision) {
  return decision.ok ? '可压缩（等待后台执行）' : `暂不压缩：${decision.reason}`
}

/**
 * 12-27 雪月定「按事压」：一件事/话题收尾时本窗在活页「今天的事」新写了一行（state.topicPending），
 * 等 agent 空闲就压一次——不看压力、不用等 idleMinutes。
 * 护栏：至少隔 cooldownMinutes、距上次压缩至少 minTurns 个用户回合、失败退避。
 */
export function shouldTopicCompact(state = {}, config = {}, now = Date.now()) {
  const all = config.idle ?? {}
  // 按会话覆盖（12-27 小鱼 M1）：idle.bySession[sid].topicEnd 可单独调（夜游 1 个唤醒回合就够）
  const over = state.sid && all.bySession && typeof all.bySession === 'object' ? all.bySession[state.sid] : undefined
  const te = over && typeof over === 'object' && over.topicEnd
    ? { ...(all.topicEnd ?? {}), ...over.topicEnd }
    : (all.topicEnd ?? {})
  if (!all.enabled || !te.enabled) return { ok: false, reason: 'disabled' }
  if (state.status !== 'idle') return { ok: false, reason: 'agent-not-idle' }
  if (state.inFlight || state.compacting) return { ok: false, reason: 'already-compacting' }
  if (!state.topicPending) return { ok: false, reason: 'no-topic-end' }
  const turns = Number(state.turnsSinceCompact) || 0
  const minTurns = Number(te.minTurns ?? 1)
  if (turns < minTurns) return { ok: false, reason: 'too-few-turns' }
  const cd = Number(te.cooldownMinutes ?? 10)
  const lastCompactAt = Number(state.lastCompactAt) || 0
  if (lastCompactAt > 0 && now - lastCompactAt < cd * MINUTE_MS) return { ok: false, reason: 'cooldown' }
  const lastFailureAt = Number(state.lastFailureAt) || 0
  if (lastFailureAt > 0 && now - lastFailureAt < FAILURE_BACKOFF_MS) return { ok: false, reason: 'failure-backoff' }
  return { ok: true, reason: 'topic-ended' }
}
