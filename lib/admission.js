/**
 * 写入准入 + 单写者租约。
 *
 * 目标：同一份 event 重复写入只产生一条数据；进程在写一半时崩溃，下次启动能识别并收尾；
 * 多个 DSH 实例指向同一个 dataDir 时，第二个实例拿不到租约，返回 busy 而不是互相覆盖。
 *
 * 文件（都在 dataDir 下）：
 *   memory-admission.json  { key, state:'pending'|'done', checksum, at }
 *   writer-lease.json      { pid, startedAt, heartbeatAt, token }
 */

import { createHash, randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

export const ADMISSION_FILE = 'memory-admission.json'
export const LEASE_FILE = 'writer-lease.json'
export const DEFAULT_LEASE_MS = 90000

export function digestOf(value) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex')
}

function readJson(file) {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'))
    return parsed && typeof parsed === 'object' ? parsed : null
  } catch {
    return null
  }
}

function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const tmp = `${file}.${process.pid}.${Date.now().toString(36)}.tmp`
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2) + '\n', 'utf8')
  fs.renameSync(tmp, file)
}

/**
 * 写入准入日志：prepare → 写数据 → commit。
 * 进程崩溃在 prepare 之后、commit 之前时，state 停在 pending，下次启动按 key 续写或丢弃。
 */
export function createAdmissionJournal({ dir, now = () => Date.now() } = {}) {
  if (!dir) throw new Error('createAdmissionJournal: dir is required')
  const file = path.join(dir, ADMISSION_FILE)

  function read() {
    const value = readJson(file)
    if (!value || typeof value.key !== 'string' || !/^[A-Za-z0-9_:-]{1,200}$/.test(value.key)) return null
    if (value.state !== 'pending' && value.state !== 'done') return null
    return value
  }

  function write(value) {
    writeJson(file, { ...value, at: now(), checksum: digestOf({ key: value.key, state: value.state }) })
    return value
  }

  return {
    file,
    read,
    /** 开始一次写入；已有同 key 的 done 记录时返回 already:true（幂等）。 */
    prepare(key, payload) {
      const current = read()
      if (current && current.key === key && current.state === 'done') {
        return { ok: true, already: true, key }
      }
      if (current && current.state === 'pending' && current.key !== key) {
        write({ key, state: 'pending' })
        return { ok: true, recovered: current.key, key }
      }
      write({ key, state: 'pending', size: Buffer.byteLength(JSON.stringify(payload ?? null)) })
      return { ok: true, already: false, key }
    },
    commit(key) {
      return write({ key, state: 'done' })
    },
    /** 异常路径：把 pending 清掉，避免下次误判。 */
    abort(key) {
      const current = read()
      if (current && current.key === key && current.state === 'pending') write({ key, state: 'done' })
    },
    reset() {
      try {
        fs.rmSync(file, { force: true })
      } catch {
        // 忽略
      }
    }
  }
}

/**
 * 单写者租约：心跳过期（默认 90 秒）后允许抢占。
 */
export function createWriterLease({ dir, leaseMs = DEFAULT_LEASE_MS, now = () => Date.now(), pid = process.pid } = {}) {
  if (!dir) throw new Error('createWriterLease: dir is required')
  const file = path.join(dir, LEASE_FILE)
  // 同一进程里可能同时存在多个实例（热重载、多 profile），只比 pid 区分不出来，
  // 所以用 token 认"是不是我持有的租约"。
  let ownToken = null

  function inspect() {
    const value = readJson(file)
    if (!value || !Number.isFinite(Number(value.heartbeatAt))) return null
    const age = now() - Number(value.heartbeatAt)
    return { ...value, age, expired: age > leaseMs }
  }

  function write(token) {
    writeJson(file, { pid, token, startedAt: now(), heartbeatAt: now() })
  }

  return {
    file,
    inspect,
    /** @returns {{ok:true, token}|{ok:false, reason:'busy', holder:object}} */
    acquire() {
      const current = inspect()
      if (current && !current.expired && current.token !== ownToken) {
        return { ok: false, reason: 'busy', holder: current }
      }
      const token = randomUUID()
      ownToken = token
      write(token)
      return { ok: true, token }
    },
    heartbeat(token) {
      if (!ownToken || token !== ownToken) return false
      const current = inspect()
      if (!current || current.token !== ownToken) return false
      write(token)
      return true
    },
    release(token) {
      const current = inspect()
      if (current && token && current.token !== token) return false
      try {
        fs.rmSync(file, { force: true })
      } catch {
        // 忽略
      }
      return true
    }
  }
}
