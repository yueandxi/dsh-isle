/**
 * 从 DSH 的 cordis.patch.yml 里取 dsh-memory-chain 的 config 段。
 * 只解析普通 mapping 子集（嵌套 mapping、单/双引号、行内注释、null/~、true/false、数字、{}、[]）：
 * 不支持 !!js 标签、多行字符串——遇到就原样留字符串。
 */

/** 去掉引号外、且前面是空白的行内注释。引号在值的开头，或紧跟在 { [ , : 之后时起保护作用。 */
function stripComment(raw) {
  let quote = null
  let escaped = false
  let started = false
  let prevSignificant = ''
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i]
    if (quote) {
      if (escaped) escaped = false
      else if (ch === '\\' && quote === '"') escaped = true
      else if (ch === quote) quote = null
      continue
    }
    if (!started) {
      if (/\s/.test(ch)) continue
      started = true
    }
    if (ch === '"' || ch === "'") {
      if (prevSignificant === '' || '{[,:'.includes(prevSignificant)) {
        quote = ch
        continue
      }
    }
    if (ch === '#' && (i === 0 || /\s/.test(raw[i - 1]))) return raw.slice(0, i).trimEnd()
    if (!/\s/.test(ch)) prevSignificant = ch
  }
  return raw.trimEnd()
}

/** 解析一层内联 flow map：{a: 1, b: 'x'}。 */
function parseFlowMap(s) {
  const inner = s.slice(1, -1).trim()
  if (!inner) return {}
  const parts = []
  let cur = ''
  let quote = null
  let escaped = false
  let depth = 0
  for (const ch of inner) {
    if (quote) {
      cur += ch
      if (escaped) escaped = false
      else if (quote === '"' && ch === '\\') escaped = true
      else if (ch === quote) quote = null
      continue
    }
    if (ch === '"' || ch === "'") {
      quote = ch
      cur += ch
      continue
    }
    if (ch === '{' || ch === '[') depth += 1
    else if (ch === '}' || ch === ']') depth -= 1
    if (ch === ',' && depth === 0) {
      parts.push(cur)
      cur = ''
      continue
    }
    cur += ch
  }
  if (cur.trim()) parts.push(cur)
  const out = {}
  for (const part of parts) {
    const idx = part.indexOf(':')
    if (idx < 0) continue
    const k = part.slice(0, idx).trim().replace(/^['"]|['"]$/g, '')
    if (!k) continue
    out[k] = parseYamlScalar(stripComment(part.slice(idx + 1)).trim())
  }
  return out
}

/** 解析 YAML 标量（已去掉注释）。 */
export function parseYamlScalar(raw) {
  const s = raw.trim()
  if (s === '') return null
  if (s === '{}') return {}
  if (s === '[]') return []
  if (s.length >= 2 && s[0] === '{' && s[s.length - 1] === '}') return parseFlowMap(s)
  if (s === 'null' || s === '~' || s === 'Null' || s === 'NULL') return null
  if (s === 'true' || s === 'True' || s === 'TRUE') return true
  if (s === 'false' || s === 'False' || s === 'FALSE') return false
  if (s === "''" || s === '""') return ''
  if (s.length >= 2 && s[0] === '"' && s[s.length - 1] === '"') {
    try {
      return JSON.parse(s)
    } catch {
      return s.slice(1, -1)
    }
  }
  if (s.length >= 2 && s[0] === "'" && s[s.length - 1] === "'") {
    return s.slice(1, -1).replace(/''/g, "'")
  }
  if (/^[-+]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][-+]?\d+)?$/.test(s)) return Number(s)
  return s
}

/**
 * @param {string} text cordis.patch.yml 全文
 * @returns {object|null} dsh-memory-chain 的 config（没有该段 / 没有 config 时 null）
 */
export function parseMemoryChainConfig(text) {
  const lines = String(text ?? '').replace(/\r\n?/g, '\n').split('\n')
  const start = lines.findIndex((l) => {
    const m = /^(\s*)-\s*id:\s*(.+)$/.exec(l)
    const id = m && parseYamlScalar(stripComment(m[2]))
    return id === 'dsh-isle' || id === 'dsh-memory-chain'
  })
  if (start < 0) return null
  const baseIndent = lines[start].search(/\S/)
  let i = start + 1
  let cfgIndent = -1
  for (; i < lines.length; i += 1) {
    const t = lines[i].trim()
    if (!t || t.startsWith('#')) continue
    const ind = lines[i].search(/\S/)
    if (ind <= baseIndent) return null
    const m = /^config:\s*(.*)$/.exec(t)
    if (m) {
      const inline = stripComment(m[1]).trim()
      if (inline) {
        const val = parseYamlScalar(inline)
        return val && typeof val === 'object' && !Array.isArray(val) ? val : null
      }
      cfgIndent = ind
      i += 1
      break
    }
  }
  if (cfgIndent < 0) return null

  const out = {}
  const stack = [{ indent: cfgIndent, obj: out }]
  for (; i < lines.length; i += 1) {
    const line = lines[i]
    const t = line.trim()
    if (!t || t.startsWith('#')) continue
    const ind = line.search(/\S/)
    if (ind <= cfgIndent) break
    const m = /^([A-Za-z0-9_.-]+):\s*(.*)$/.exec(t)
    if (!m) continue
    while (stack.length > 1 && ind <= stack[stack.length - 1].indent) stack.pop()
    const parent = stack[stack.length - 1].obj
    const key = m[1]
    const rawVal = stripComment(m[2]).trim()
    if (rawVal === '') {
      // 下一行更深缩进 → 子 mapping/列表；否则当空值 null
      let j = i + 1
      while (j < lines.length && (!lines[j].trim() || lines[j].trim().startsWith('#'))) j += 1
      const next = lines[j]
      const nextIndent = next ? next.search(/\S/) : -1
      if (next && nextIndent > ind) {
        if (next.trim().startsWith('- ')) {
          parent[key] = [] // 列表：本解析器只认它是列表，不展开项；把整个列表区块跳过，别让里面的键泄漏到上层
          let k = j
          while (k < lines.length) {
            const lt = lines[k].trim()
            if (!lt || lt.startsWith('#')) {
              k += 1
              continue
            }
            if (lines[k].search(/\S/) <= ind) break
            k += 1
          }
          i = k - 1
        } else {
          const child = {}
          parent[key] = child
          stack.push({ indent: ind, obj: child })
        }
      } else {
        parent[key] = null
      }
      continue
    }
    parent[key] = parseYamlScalar(rawVal)
  }
  return out
}
