/**
 * 记忆的「身份」：从哪来 + 能给谁看。
 *
 * 替代原来只靠 recallScope 一个开关的做法：每条事实都带 from/to，
 * 注入、检索、导出统一走 allowed() 判定。
 *
 * 原则：
 *   · 敏感记忆永不进提示词（只有显式管理视图能看到）；
 *   · 跨会话召回必须过 allowed()；
 *   · 判断里不出现具体渠道名，只认 sessionId / kind / owner / circle。
 */

export function makeFrom({ sessionId = '', kind = 'private', actor = null, at = Date.now(), scene } = {}) {
  const safeKind = kind === 'group' ? 'group' : 'private'
  return {
    sessionId: String(sessionId ?? ''),
    kind: safeKind,
    actor: actor ? String(actor) : null,
    at: Number(at) || Date.now(),
    scene: scene === 'public' || scene === 'private' ? scene : (safeKind === 'group' ? 'public' : 'private')
  }
}

export function makeTo({ owner = true, sensitive = false, circle = [] } = {}) {
  return {
    owner: owner === true,
    sensitive: sensitive === true,
    circle: Array.isArray(circle) ? [...new Set(circle.map(String))] : []
  }
}

/** 组装一条 v2 记忆记录（事实层的字段来源）。 */
export function makeRecord(input = {}) {
  const from = makeFrom(input.from ?? { sessionId: input.sid })
  const to = makeTo(input.to ?? {})
  if (from.sessionId && !to.circle.includes(from.sessionId)) to.circle.push(from.sessionId)
  return {
    text: String(input.text ?? ''),
    source: input.source === 'manual' ? 'manual' : (input.source === 'system' ? 'system' : 'user'),
    from,
    to
  }
}

/** 查询者：{ sessionId, kind, isAdmin, scope } */
export function viewerOf({ sessionId = '', kind = 'private', isAdmin = false, scope = 'session' } = {}) {
  return { sessionId: String(sessionId ?? ''), kind: kind === 'group' ? 'group' : 'private', isAdmin: isAdmin === true, scope }
}

/** 这条记录能不能给这个查询者看？ */
export function allowed(record, viewer = {}) {
  if (!record || !record.from || !record.to) return true
  // ① 敏感：只有管理视图；注入与跨会话一律不可见。
  if (record.to.sensitive === true) return viewer.isAdmin === true
  const vSession = String(viewer.sessionId ?? '')
  const rSession = String(record.from.sessionId ?? '')
  if (!vSession || !rSession) return true
  if (record.from.kind === 'private' && viewer.kind === 'group') return false
  // ② 同会话永远可见。
  if (rSession === vSession) return true
  // ③ 跨会话：显式登记在 circle 里，或查询者显式开了全量检索（单机单用户）。
  if (Array.isArray(record.to.circle) && record.to.circle.includes(vSession)) return true
  if (viewer.scope === 'all') return true
  // ④ 主人的记忆给主人自己看：仅当查询者是 owner 视图。
  if (record.to.owner === true && viewer.isAdmin === true) return true
  return false
}

/** 注入视图：敏感记录在任何情况下都不进提示词。 */
export function allowedForPrompt(record, viewer = {}) {
  if (record?.to?.sensitive === true) return false
  return allowed(record, viewer)
}
