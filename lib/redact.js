/**
 * 入库前脱敏：密钥、邮箱、手机号、身份证式串。
 *
 * 只做「确定高置信」的替换，避免把正常文本改坏；
 * 返回被替换的次数，便于 /memory status 与审查报告统计。
 */

const RULES = [
  { name: 'sk', re: /sk-[A-Za-z0-9_-]{16,}/g, to: 'sk-***' },
  { name: 'bearer', re: /(Bearer\s+)[A-Za-z0-9._-]{16,}/gi, to: '$1***' },
  { name: 'token', re: /\b(?:ghp|gho|ghs|xox[abp])_[A-Za-z0-9]{16,}\b/g, to: '***' },
  { name: 'email', re: /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, to: '***@***' },
  { name: 'phone', re: /(?<!\d)1[3-9]\d{9}(?!\d)/g, to: '1**********' },
  { name: 'idcard', re: /(?<!\d)\d{17}[\dXx](?!\d)/g, to: '******************' }
]

/**
 * @returns {{ text:string, redactions:number, kinds:string[] }}
 */
export function redactText(text) {
  let out = String(text ?? '')
  let redactions = 0
  const kinds = []
  for (const rule of RULES) {
    let hit = 0
    out = out.replace(rule.re, (...args) => {
      hit += 1
      return typeof rule.to === 'function' ? rule.to(...args) : rule.to
    })
    if (hit > 0) {
      redactions += hit
      kinds.push(rule.name)
    }
  }
  return { text: out, redactions, kinds }
}
