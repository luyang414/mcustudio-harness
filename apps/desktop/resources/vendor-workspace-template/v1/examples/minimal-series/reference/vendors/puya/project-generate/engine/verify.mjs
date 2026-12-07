import { existsSync, readFileSync, statSync } from 'node:fs'
import { resolve } from 'node:path'
import { fail } from './errors.mjs'
import { plan } from './plan.mjs'
import { sha256File } from './util/hash.mjs'
import { matchesMemorySizes } from './util/memory-sizes.mjs'

function readTarget(file) {
  return readFileSync(file, 'utf8')
}

function generatedCheck(file, target) {
  const content = readTarget(target)
  const path = file.target.replaceAll('\\', '/')
  if (path.endsWith('.uvprojx')) return /<Project[\s>]/.test(content) && content.includes('<TargetName>')
  if (path.endsWith('.uvoptx')) return /<ProjectOpt[\s>]/.test(content)
  if (path.endsWith('.sct')) return content.includes('LR_IROM1')
  if (path.endsWith('Makefile')) return content.includes('TARGET =')
  if (path.endsWith('CMakeLists.txt')) return content.includes('project(')
  if (path.endsWith('.code-workspace') || path.endsWith('.eide/eide.json') || path.endsWith('CMakePresets.json')) {
    JSON.parse(content)
    return true
  }
  if (path.endsWith('.ewp')) return content.includes('<project>')
  if (path.endsWith('.eww')) return content.includes('<workspace>')
  return true
}

export function verify({ request, packRoot, dataRoot }) {
  const planned = plan({ request, packRoot, dataRoot, allowNonEmpty: true })
  if (request?.expectedPlanHash !== undefined && request.expectedPlanHash !== planned.planHash) {
    fail('plan_mismatch', 'expectedPlanHash does not match the current plan', { field: 'expectedPlanHash' })
  }
  const approvedMdk = request?.expectedPlanHash !== undefined && planned.ide.id === 'MDK-ARM'
  const plannedHashes = new Map(planned.inputs.map((input) => [input.target, input.sha256]))
  const checks = []
  const gaps = []
  for (const file of planned.files) {
    const target = resolve(planned.projectRoot, file.target)
    if (!existsSync(target)) {
      checks.push({ path: file.target, status: 'failed', reason: 'missing' })
      gaps.push(`${file.target}: missing`)
      continue
    }
    const info = statSync(target)
    if (file.kind === 'tree' ? !info.isDirectory() : !info.isFile()) {
      checks.push({ path: file.target, status: 'failed', reason: 'wrong-type' })
      gaps.push(`${file.target}: wrong type`)
      continue
    }
    try {
      if (file.kind === 'file' && file.render?.mode === 'placeholders') {
        const content = readTarget(target)
        if (content.includes('{{')) throw new Error('unresolved template placeholder')
      }
      if (request?.expectedPlanHash !== undefined && file.role === 'project-auxiliary'
        && sha256File(target) !== plannedHashes.get(file.target)) {
        throw new Error('generated project auxiliary file differs from the approved plan')
      }
      if (approvedMdk && file.kind === 'generated' && /\.(?:uvprojx|uvoptx|sct)$/i.test(file.target)
        && sha256File(target) !== plannedHashes.get(file.target)) {
        throw new Error('generated MDK file differs from the approved plan')
      }
      if (file.kind === 'generated' && !generatedCheck(file, target)) throw new Error('invalid generated file')
      if (file.patch !== undefined && !matchesMemorySizes(file, readTarget(target))) {
        throw new Error('stack/heap patch mismatch')
      }
      checks.push({ path: file.target, status: 'ok' })
    } catch (error) {
      checks.push({ path: file.target, status: 'failed', reason: error instanceof Error ? error.message : String(error) })
      gaps.push(`${file.target}: ${error instanceof Error ? error.message : String(error)}`)
    }
  }
  const failed = checks.some((check) => check.status !== 'ok')
  return {
    status: failed ? 'verify_failed' : 'ok',
    command: 'verify',
    contractVersion: planned.contractVersion,
    planHash: planned.planHash,
    projectRoot: planned.projectRoot,
    checks,
    warnings: planned.warnings,
    gaps,
  }
}
