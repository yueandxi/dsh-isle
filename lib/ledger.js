/**
 * 自动并本子（12-23 定）：
 *  - 把各窗口本子（config.life.windows 指向的文件）的新增流水，按日期 + 来源
 *    追加进当天日记的「## 窗口流水（自动并）」节——只搬运、不判断、不删改原文。
 *  - 不依赖主窗口说话、不依赖闲时醒：插件 tick 自己做。
 *  - 游标存 <dataDir>/ledger-merge.json（{ files: { 文件名: 已读到的字符数 } }）；文件变短/被重写就从头读（append 时按行去重）。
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

  function appendToDiary(diaryFile, lines) {
    let text = readText(diaryFile)
    // 去重：已经在这个日记文件里的行不再重复写（文件被重写后重读时防重复）
    const existing = new Set(text.split('\n').map((l) => l.trim()))
    const fresh = []
    for (const l of lines) {
      if (existing.has(l)) continue
      existing.add(l)
      fresh.push(l)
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
        st.files[name] = raw.length
        touched += 1
        continue
      }
      let prev = Number(st.files[name] || 0)
      if (!Number.isFinite(prev) || prev < 0) prev = 0
      // 文件变短/被清空/重写过：从头读，appendToDiary 会跳过已在日记里的行（不重复）
      if (raw.length < prev) prev = 0
      if (raw.length === prev) continue
      if (raw.length === 0) { st.files[name] = 0; touched += 1; continue }
      let chunk = raw.slice(prev)
      const nl = chunk.lastIndexOf('\n')
      if (nl < 0) continue // 还没写完一行，等下次
      chunk = chunk.slice(0, nl + 1)
      const lines = chunk
        .split('\n')
        .map((l) => l.trim())
        .filter((l) => l && !l.startsWith('#') && !l.startsWith('>'))
        .map((l) => `- [${name}] ${l}`)
      const added = appendToDiary(diaryFile, lines)
      if (added) { total += added; touched += 1 }
      st.files[name] = prev + nl + 1
    }
    if (touched) writeAtomic(stateFile, JSON.stringify(st, null, 2))
    return { merged: total, files: touched }
  }

  return { merge }
}
