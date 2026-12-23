/**
 * 自动并本子（12-23 定）：
 *  - 把各窗口本子（config.life.windows 指向的文件）的新增流水，按日期 + 来源
 *    追加进当天日记的「## 窗口流水（自动并）」节——只搬运、不判断、不删改原文。
 *  - 不依赖主窗口说话、不依赖闲时醒：插件 tick 自己做。
 *  - 游标存 <dataDir>/ledger-merge.json（{ files: { 文件名: { pos, sig } } }，pos=已读到的字符数，
 *    sig=前缀指纹）。本子被清空/变短/重写（前缀指纹对不上）→ 从头读，只跳过「窗口流水」节里已有过的同文行。
 *    本子正常追加 → 不去重（同一天里 legit 的重复行照样并）。
 *  - 没配 life.windows（单窗口）→ 没有本子可并，直接跳过。
 */
import fs from 'node:fs'
import path from 'node:path'

export const LEDGER_SECTION = '窗口流水（自动并）'

function dayOfCST(ms) {
  return new Date(ms + 8 * 3600000).toISOString().slice(0, 10)
}

function writeAtomic(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const tmp = file + '.tmp-' + process.pid
  fs.writeFileSync(tmp, text)
  fs.renameSync(tmp, file)
}

function readText(file) {
  try {
    return fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n')
  } catch {
    return ''
  }
}

/** 前缀指纹（两个 fnv1a 拼起来，够防普通重写碰撞）。 */
function sigOf(str) {
  let h1 = 0x811c9dc5
  let h2 = 0x01000193
  for (let i = 0; i < str.length; i++) {
    const c = str.charCodeAt(i)
    h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0
    h2 = Math.imul(h2 ^ (c + 0x9e3779b9), 0x85ebca6b) >>> 0
  }
  return h1.toString(16).padStart(8, '0') + h2.toString(16).padStart(8, '0')
}

export function createLedger({ dataDir, config, now }) {
  const stateFile = path.join(dataDir, 'ledger-merge.json')

  function readState() {
    try {
      const d = JSON.parse(fs.readFileSync(stateFile, 'utf8'))
      return d && typeof d === 'object' ? d : {}
    } catch {
      return {}
    }
  }

  /** 日记里「窗口流水（自动并）」节已有的行（trim 后）。 */
  function ledgerSectionLines(text) {
    const heading = '## ' + LEDGER_SECTION
    const at = text.indexOf(heading)
    if (at < 0) return new Set()
    const bodyStart = text.indexOf('\n', at)
    if (bodyStart < 0) return new Set()
    const rest = text.slice(bodyStart + 1)
    const m = /^## /m.exec(rest)
    const body = m ? rest.slice(0, m.index) : rest
    return new Set(body.split('\n').map((l) => l.trim()).filter(Boolean))
  }

  /**
   * 往当天日记追加行。默认不去重（正常增量里重复行照并）；
   * options.skip = 只在重读（本子被清空/重写）时传：跳过该节里已有过的同文行。
   */
  function appendToDiary(diaryFile, lines, options = {}) {
    let text = readText(diaryFile)
    let fresh = lines
    if (options.skip instanceof Set) {
      fresh = lines.filter((l) => !options.skip.has(l))
    }
    if (!fresh.length) return 0
    const heading = '## ' + LEDGER_SECTION
    if (!text.trim()) text = '# ' + path.basename(diaryFile, '.md') + '\n'
    const at = text.indexOf(heading)
    const block = fresh.join('\n') + '\n'
    if (at < 0) {
      text = text.replace(/\n*$/, '\n') + '\n' + heading + '\n' + block
    } else {
      const bodyStart = text.indexOf('\n', at)
      if (bodyStart < 0) {
        // 标题在文件末尾且没有换行
        text = text + '\n' + block
      } else {
        const rest = text.slice(bodyStart + 1)
        const m = /^## /m.exec(rest) // 下一个同级标题（行首）
        if (!m) {
          text = text.replace(/\n*$/, '\n') + block
        } else {
          const insertAt = bodyStart + 1 + m.index
          text = text.slice(0, insertAt) + block + text.slice(insertAt)
        }
      }
    }
    writeAtomic(diaryFile, text)
    return fresh.length
  }

  /**
   * 并一次。返回 { merged }（新增行数）。
   * @returns {{merged:number, files:number}}
   */
  function merge() {
    if (config.ledger?.auto === false) return { merged: 0, files: 0 }
    const wins = config.life?.windows || {}
    const names = [...new Set(Object.values(wins).map((x) => String(x || '')))]
      .filter(Boolean)
    if (!names.length) return { merged: 0, files: 0 }
    const lifeDir = config.life?.dir || path.join(config.dataDir, 'life')
    const wdir = path.join(lifeDir, 'windows')
    const st = readState()
    if (!st.files || typeof st.files !== 'object') st.files = {}
    const diaryFile = path.join(lifeDir, 'days', dayOfCST(now()) + '.md')
    let total = 0
    let touched = 0
    for (const name of names) {
      const raw = readText(path.join(wdir, name))
      // 第一次见到这个本子：只记基线（从当前末尾往后才并），不把历史全灌进当天日记
      if (!Object.prototype.hasOwnProperty.call(st.files, name)) {
        st.files[name] = { pos: raw.length, sig: sigOf(raw) }
        touched += 1
        continue
      }
      const entry = st.files[name]
      const legacyPos = typeof entry === 'number' && Number.isFinite(entry) && entry >= 0 ? entry : null
      const pos = legacyPos !== null ? legacyPos
        : (entry && Number.isFinite(Number(entry.pos)) && Number(entry.pos) >= 0 ? Number(entry.pos) : 0)
      const sig = entry && typeof entry === 'object' && typeof entry.sig === 'string' ? entry.sig : null

      // 被清空：游标归零（sig 记空串）
      if (raw.length === 0) {
        const curSig = sigOf('')
        if (pos !== 0 || sig !== curSig) {
          st.files[name] = { pos: 0, sig: curSig }
          touched += 1
        }
        continue
      }

      // 重写判定：变短、或前缀指纹对不上（等长/更长的重写也能认出来）
      let prev = pos
      let reread = false
      if (raw.length < prev) reread = true
      else if (sig !== null) {
        if (raw.length !== prev || sig !== sigOf(raw.slice(0, prev))) {
          // 前缀是否对得上（同长度也校验）
          if (sigOf(raw.slice(0, prev)) !== sig) reread = true
        }
      }
      if (reread) prev = 0

      if (!reread && raw.length === prev) {
        // 没有新内容；顺手把旧格式（纯数字游标）升级成带指纹的
        if (legacyPos !== null) {
          st.files[name] = { pos: raw.length, sig: sigOf(raw) }
          touched += 1
        }
        continue
      }
      let chunk = raw.slice(prev)
      const nl = chunk.lastIndexOf('\n')
      if (nl < 0) continue // 还没写完一行，等下次
      chunk = chunk.slice(0, nl + 1)
      const lines = chunk
        .split('\n')
        .map((l) => l.trim())
        .filter((l) => l && !l.startsWith('#') && !l.startsWith('>'))
        .map((l) => `- [${name}] ${l}`)
      let added = 0
      if (lines.length) {
        if (reread) {
          // 重读：只跳过「窗口流水」节里已有过的同文行（同批里的重复行保留）
          const text = readText(diaryFile)
          const skip = ledgerSectionLines(text)
          added = appendToDiary(diaryFile, lines, { skip })
        } else {
          added = appendToDiary(diaryFile, lines)
        }
      }
      if (added) { total += added; touched += 1 }
      const nextPos = prev + nl + 1
      st.files[name] = { pos: nextPos, sig: sigOf(raw.slice(0, nextPos)) }
      touched += 1
    }
    if (touched) writeAtomic(stateFile, JSON.stringify(st, null, 2))
    return { merged: total, files: touched }
  }

  return { merge }
}
