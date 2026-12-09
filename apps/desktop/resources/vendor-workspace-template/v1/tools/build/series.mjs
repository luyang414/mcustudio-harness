import assert from 'node:assert/strict'
import { existsSync, readFileSync, realpathSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'

export const buildTools = dirname(fileURLToPath(import.meta.url))
export const repoRoot = resolve(buildTools, '..', '..')
export const skillsRoot = join(repoRoot, 'build', 'knowledge-skills')
export const readJson = file => JSON.parse(readFileSync(file, 'utf8'))

export function seriesArgs(options = {}) {
  const { values } = parseArgs({ options: { series: { type: 'string' }, ...options } })
  assert.ok(values.series, '--series is required (domain/vendor/series)')
  return values
}

export function loadSeries(series, scope) {
  assert.ok(scope === undefined || ['series', 'peripheral'].includes(scope), '--scope only accepts series or peripheral')
  assert.match(series, /^[a-z0-9-]+\/[a-z0-9-]+\/[a-z0-9-]+$/, 'invalid --series (domain/vendor/series)')
  const knowledge = realpathSync(join(repoRoot, 'knowledge'))
  const registered = join(knowledge, series, 'module.json')
  assert.ok(existsSync(registered), 'series is not registered: ' + series)
  const modulePath = realpathSync(registered)
  assert.equal(relative(knowledge, modulePath).replaceAll('\\', '/'), series + '/module.json', 'series registration must be in the selected directory')
  const module = readJson(modulePath)
  assert.equal([module.domain, module.vendor, module.subject].join('/'), series, 'module identity does not match --series')
  assert.equal(module.skill?.skill_id, 'kb-' + series.replaceAll('/', '-'), 'invalid series skill_id')
  const { seriesBuild, peripheralBuild, ...base } = module
  const override = scope === 'series' ? seriesBuild : scope === 'peripheral' ? peripheralBuild : undefined
  assert.ok(scope !== 'peripheral' || override, '--scope peripheral requires a registered peripheral build')
  if (override) {
    const { build, parts = base.parts, skill, inputs, production = base.production } = override
    return { module: { ...base, build, parts, production, skill: { ...base.skill, ...skill }, inputs }, moduleRoot: dirname(modulePath) }
  }
  return { module, moduleRoot: dirname(modulePath) }
}
