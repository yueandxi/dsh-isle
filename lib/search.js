/**
 * 索引机制（L4）：中文 bigram + 拉丁词倒排索引。
 *
 * 规模设计：默认上限 5 万条，内存索引按 store.version 懒重建；
 * 按会话过滤；排序 = IDF 加权覆盖率 + 时间近因 + 角色权重。
 * v6：加 IDF（稀有词权重高）和别名扩展（可配置 search.aliases）。
 */

import { hasCJK } from './util.js'
import { readExperienceDocs } from './experience-search.js'

const SEP = /[\s\p{P}\p{S}]+/gu

/** 默认别名组为空：调用方可通过 config.search.aliases 配置（如 [['主人', 'owner']]）。 */
const DEFAULT_ALIAS_GROUPS = []

/** 经验分层：做法经验 1、errors 2、原文 3（只在 includeExperience 时参与排序）。 */
function tierOf(result) {
  return result.kind === 'experience' ? (result.category === 'errors' ? 2 : 1) : 3
}

/** 把一段文本打成检索 gram：CJK 按 2 字滑窗，其他按整词。 */
export function gramsOf(text) {
  const out = new Set()
  const source = String(text ?? '').toLowerCase()
  if (!source) return out
  for (const segment of source.split(SEP)) {
    if (!segment) continue
    if (hasCJK(segment)) {
      const chars = [...segment]
      if (chars.length === 1) out.add(chars[0])
      for (let i = 0; i + 1 < chars.length; i += 1) out.add(chars[i] + chars[i + 1])
    } else {
      out.add(segment)
    }
  }
  return out
}

/** 查询扩展：原文 + 别名替换后的变体。 */
function expandQuery(query, aliasGroups = DEFAULT_ALIAS_GROUPS) {
  const variants = [query]
  for (const group of aliasGroups) {
    for (const term of group) {
      if (!String(query).includes(term)) continue
      for (const other of group) {
        if (other === term) continue
        const variant = String(query).replace(term, other)
        if (!variants.includes(variant)) variants.push(variant)
      }
    }
  }
  return variants
}

export function createSearch({ store, facts = [], links = new Map(), maxDocs = 50000, aliases = DEFAULT_ALIAS_GROUPS, experienceDir = null } = {}) {
  let cache = null
  let factsSig = ''
  const aliasGroups = Array.isArray(aliases)
    ? aliases.filter((g) => Array.isArray(g) && g.every((t) => typeof t === 'string' && t.length > 0))
    : DEFAULT_ALIAS_GROUPS

  function build() {
    const version = store.version
    const experience = experienceDir ? readExperienceDocs(experienceDir) : { docs: [], signature: '' }
    if (cache && cache.version === version && cache.expSig === experience.signature) return cache
    const docs = []
    const index = new Map()
    const addDoc = (doc) => {
      if (!doc || typeof doc.text !== 'string' || !doc.text) return
      const id = docs.length
      docs.push(doc)
      for (const gram of gramsOf(doc.text)) {
        let bucket = index.get(gram)
        if (!bucket) {
          bucket = new Set()
          index.set(gram, bucket)
        }
        bucket.add(id)
      }
    }
    // 经验条目单独计数：不吃 maxDocs 的原文配额（最小配置 maxRecallDocs=100 < 现有经验 157 条）
    for (const doc of experience.docs) addDoc(doc)
    const all = [...store.docs()] // 拷贝：绝不往 store 的缓存数组里 push
    // facts 也进检索（低权重；archived 的也收，标 archived 供结果区分）
    for (const f of facts) {
      if (!f || typeof f.text !== 'string' || !f.text) continue
      all.push({
        id: 'fact:' + f.id,
        sid: f.sid,
        t: f.createdAt,
        role: 'assistant',
        kind: 'fact',
        text: f.text,
        archived: f.archived === true,
        sensitive: f.to?.sensitive === true
      })
    }
    let added = 0
    for (const doc of all) {
      if (added >= maxDocs) break
      if (!doc || typeof doc.text !== 'string' || !doc.text) continue
      addDoc(doc)
      added += 1
    }
    cache = { version, expSig: experience.signature, docs, index }
    return cache
  }

  /** IDF：log((N+1)/(df+1))+1，稀有 gram 权重高。 */
  function idfOf(gram, total) {
    const df = cache?.index.get(gram)?.size ?? 0
    return Math.log((total + 1) / (df + 1)) + 1
  }

  function search(query, { sid = '', scope = 'session', limit = 3, now = Date.now(), includeExperience = false, experienceOnly = false, experienceCategories = null } = {}) {
    if (experienceOnly) includeExperience = true
    const built = build()
    const variants = expandQuery(String(query ?? ''), aliasGroups)
    const grams = new Set()
    for (const variant of variants) for (const gram of gramsOf(variant)) grams.add(gram)
    if (grams.size === 0) return []

    const { docs, index } = built
    const total = docs.length
    const weight = new Map()
    for (const gram of grams) weight.set(gram, idfOf(gram, total))
    const maxWeight = [...weight.values()].reduce((a, b) => a + b, 0) || 1

    const hits = new Map()
    for (const gram of grams) {
      const bucket = index.get(gram)
      if (!bucket) continue
      for (const id of bucket) hits.set(id, (hits.get(id) ?? 0) + (weight.get(gram) ?? 1))
    }
    if (hits.size === 0) return []

    const results = []
    for (const [id, matched] of hits) {
      const doc = docs[id]
      if (!doc) continue
      if (doc.sensitive) continue // 敏感事实不进检索结果
      if (doc.kind === 'experience') {
        if (!includeExperience) continue
        if (Array.isArray(experienceCategories) && !experienceCategories.includes(doc.category)) continue
      } else {
        if (experienceOnly) continue
        if (scope === 'session' && (!sid || doc.sid !== sid)) continue
      }
      const coverage = matched / maxWeight
      const ageDays = Math.max(0, (now - (Number(doc.t) || now)) / 86400000)
      const recency = Math.exp(-ageDays / 30)
      const role = doc.role === 'assistant' ? 0.6 : 1
      results.push({
        id: doc.id,
        sid: doc.sid,
        t: doc.t,
        role: doc.role,
        kind: doc.kind,
        ...(doc.category === undefined ? {} : { category: doc.category }),
        ...(doc.order === undefined ? {} : { order: doc.order }),
        ...(doc.sortT === undefined ? {} : { sortT: doc.sortT }),
        archived: doc.archived === true,
        text: doc.text,
        score: Number((coverage + recency * 0.3).toFixed(4)) * role
      })
    }
    if (includeExperience) {
      // 同层：经验按条目日期（新）→ 分数；原文仍按旧分数
      results.sort((a, b) => {
        const tier = tierOf(a) - tierOf(b)
        if (tier !== 0) return tier
        if (tierOf(a) < 3) return b.score - a.score || (b.sortT ?? 0) - (a.sortT ?? 0) || (b.order ?? 0) - (a.order ?? 0)
        return b.score - a.score
      })
    } else results.sort((a, b) => b.score - a.score)
    // 关联扩展（关联索引）：命中的 doc 在 links 里的邻居也带出来，分数打折
    if (!includeExperience && links && links.size) {
      const byId = new Map(docs.map((d, i) => [d.id, i]))
      const seen = new Set(results.map((r) => r.id))
      const extra = []
      for (const r of results) {
        const nbrs = links.get(r.id) ?? links.get(String(r.id).replace(/^fact:/, ''))
        if (!nbrs) continue
        for (const b of nbrs) {
          const idx = byId.get(b) ?? byId.get('fact:' + b)
          if (idx === undefined) continue
          const nb = docs[idx]
          if (!nb || nb.sensitive || nb.archived || nb.supersededBy || seen.has(b)) continue // 归档/被取代的事实不因关联复活
          if (scope === 'session' && (!sid || nb.sid !== sid)) continue
          seen.add(b)
          extra.push({
            id: b,
            sid: nb.sid,
            t: nb.t,
            role: nb.role,
            kind: nb.kind,
            archived: nb.archived === true,
            text: nb.text,
            score: Number((r.score * 0.6).toFixed(4)),
            linkedFrom: r.id
          })
        }
      }
      for (const e of extra) results.push(e)
      results.sort((a, b) => b.score - a.score)
    }
    return results.slice(0, limit)
  }

  return {
    search,
    /** 更新 facts 快照（id+归档+敏感 变了才清缓存，没变不动）。 */
    setFacts(next) {
      const arr = Array.isArray(next) ? next : []
      const sig = arr
        .map((f) => f.id + (f.archived ? 'a' : '') + (f.to?.sensitive ? 's' : '') + (f.text || '').length + ':' + (f.text || '').slice(0, 8))
        .join(',')
      if (sig === factsSig) return
      factsSig = sig
      facts = arr
      cache = null
    },
    rebuild() {
      cache = null
    },
    stats() {
      const built = build()
      return { docs: built.docs.length, grams: built.index.size }
    }
  }
}
