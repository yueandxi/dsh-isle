/**
 * 清单/资源校验：不启动 DSH，只检查 bundle 能否被插件管理器正确识别。
 * 运行：node scripts/check-manifest.mjs
 */

import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8')
let checks = 0

function ok(condition, message) {
  assert.ok(condition, message)
  checks += 1
}

const pkg = JSON.parse(read('package.json'))
ok(pkg.name === '@local/dsh-memory-chain', 'package name')
ok(pkg.version === '2.0.0', 'package version')
ok(pkg.type === 'module', 'package type must be module')
ok(pkg.main === 'index.js', 'main entry')
ok(pkg.dsh?.bundle?.patch === './cordis.patch.yml', 'dsh.bundle.patch')
ok(pkg.exports?.['.'] === './index.js', 'exports["."]')
ok(pkg.exports?.['./icon'] === './icon.svg', 'exports["./icon"]')
ok(typeof pkg.exports?.['./locale/*.json'] === 'string', 'exports["./locale/*.json"]')
for (const entry of ['index.js', 'lib', 'cordis.patch.yml', 'locale/*.json', 'docs', 'icon.svg', 'README.md']) {
  ok(Array.isArray(pkg.files) && pkg.files.includes(entry), `files must include ${entry}`)
}

const patch = read('cordis.patch.yml')
ok(patch.includes('dsh-memory-chain'), 'patch mentions plugin id')
ok(patch.includes("@local/dsh-memory-chain"), 'patch mentions package name')
ok(/insert:/.test(patch), 'patch has insert list')

for (const locale of ['zh', 'en']) {
  const data = JSON.parse(read(`locale/${locale}.json`))
  ok(typeof data.meta?.title === 'string' && data.meta.title.length > 0, `locale/${locale} title`)
  ok(typeof data.meta?.description === 'string' && data.meta.description.length > 0, `locale/${locale} description`)
  ok(data.meta?.detail === 'docs/DETAIL.md', `locale/${locale} detail path`)
}

const detail = read('docs/DETAIL.md')
ok(detail.length > 100, 'detail document has content')

const icon = fs.statSync(path.join(root, 'icon.svg'))
ok(icon.size > 0 && icon.size < 256 * 1024, 'icon size within 256 KiB')
ok(read('icon.svg').trimStart().startsWith('<svg'), 'icon is SVG')

const libFiles = fs.readdirSync(path.join(root, 'lib')).filter((name) => name.endsWith('.js'))
ok(libFiles.length >= 10, 'lib modules present')
for (const file of ['index.js', ...libFiles.map((name) => `lib/${name}`)]) {
  const full = path.join(root, file)
  ok(fs.existsSync(full), `${file} exists`)
  const result = spawnSync(process.execPath, ['--check', full], { encoding: 'utf8' })
  ok(result.status === 0, `${file} syntax: ${result.stderr.trim()}`)
}

ok(read('README.md').length > 200, 'README has content')

console.log(`MANIFEST PASS ${checks} checks`)
