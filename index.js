/**
 * dsh-isle：五层记忆链 + 闲置压缩。
 *
 * Host-only bundle：没有客户端代码，没有第三方依赖。
 * 记忆全部落在 dataDir（默认 ~/.dsh/memory-chain），不联网。
 */

import { createRuntime } from './lib/runtime.js'

export const name = 'dsh-isle'
export const inject = ['agents']

export function apply(ctx, config) {
  const runtime = createRuntime(ctx, config ?? {})
  console.log(`[dsh-isle] loaded; dataDir=${runtime.dataDir}`)
}
