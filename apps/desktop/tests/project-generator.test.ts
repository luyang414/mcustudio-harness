import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { ProjectSkillManifest } from '@agent-desktop/desktop-host/knowledge'
import { createProjectGenerator, generatorEntry } from '../src/project-generator.ts'

const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function temporarySkill(script = `const command = process.argv[2]
const index = process.argv.indexOf('--request')
const request = JSON.parse(process.argv[index + 1])
if (request.contractVersion !== 'project-generate/1') { console.error('missing contractVersion'); process.exit(2) }
if (typeof request.sdkVersion !== 'string' || request.sdkVersion === '') { console.error('missing sdkVersion'); process.exit(2) }
console.log(JSON.stringify({ status: 'ok', command, contractVersion: request.contractVersion, sdkVersion: request.sdkVersion, planHash: 'sha256:${'a'.repeat(64)}', projectRoot: '/tmp/project' }))
`) {
  const directory = mkdtempSync(join(tmpdir(), 'project-generator-'))
  roots.push(directory)
  const entry = join(directory, 'project-generate.mjs')
  writeFileSync(entry, script, 'utf8')
  const sha = createHash('sha256').update(script).digest('hex')
  const manifest = {
    content_fingerprint: `sha256:${'b'.repeat(64)}`,
    generator: {
      runtime: 'node',
      entry: 'project-generate.mjs',
      protocol: 'project-generate/1',
      engineVersion: '0.1.0',
      entrySha256: `sha256:${sha}`,
      profiles: ['DEMO'],
      data: 'references/knowledge',
    },
  } as unknown as ProjectSkillManifest
  return { directory, manifest }
}

function request(projectRoot: string) {
  return {
    projectRoot,
    sdkRoot: '/tmp/sdk',
    sdkVersion: '1.1.2',
    part: 'PY32F072C1BT7-E',
    package: 'LQFP48',
    library: 'HAL' as const,
    toolchain: 'MDK-ARM' as const,
    projectName: 'demo',
  }
}

describe('project generator desktop service', () => {
  it('verifies the generator entry hash', () => {
    const { directory, manifest } = temporarySkill()
    expect(generatorEntry(directory, manifest).sha256).toBe(manifest.generator?.entrySha256)
    writeFileSync(join(directory, 'project-generate.mjs'), 'changed\n', 'utf8')
    expect(() => generatorEntry(directory, manifest)).toThrow(/hash/)
  })

  it('plans and requires a matching confirmation before create', async () => {
    const { directory, manifest } = temporarySkill()
    const generator = createProjectGenerator()
    const plan = await generator.plan(directory, manifest, request('/tmp/project'))
    expect(plan['contractVersion']).toBe('project-generate/1')
    expect(plan['sdkVersion']).toBe('1.1.2')
    const planHash = plan['planHash'] as string
    await expect(generator.create(directory, manifest, { request: request('/tmp/project') }))
      .rejects.toThrow(/confirmation/)
    await expect(generator.create(directory, manifest, {
      request: request('/tmp/project'),
      confirmation: {
        packFingerprint: manifest.content_fingerprint,
        entrySha256: manifest.generator!.entrySha256,
        planHash,
        projectRoot: '/tmp/project',
        sdkRoot: '/tmp/sdk',
        toolchain: 'MDK-ARM',
      },
    })).resolves.toMatchObject({ status: 'ok', command: 'create' })
  })

  it('forces import dry-run for desktop callers', async () => {
    const { directory, manifest } = temporarySkill(`const command = process.argv[2]
const index = process.argv.indexOf('--request')
const request = JSON.parse(process.argv[index + 1])
console.log(JSON.stringify({ status: 'ok', command, contractVersion: request.contractVersion, write: request.write }))
`)
    const generator = createProjectGenerator()
    await expect(generator.import(directory, manifest, { projectRoot: '/tmp/project', write: true }))
      .resolves.toMatchObject({ status: 'ok', command: 'import', contractVersion: 'project-generate/1', write: false })
  })

  it('copies optional middleware for an all-drivers plan and binds its files to confirmation', async () => {
    const { directory, manifest } = temporarySkill(`import { mkdirSync } from 'node:fs'
const command = process.argv[2]
const request = JSON.parse(process.argv[process.argv.indexOf('--request') + 1])
if (command === 'create') mkdirSync(request.projectRoot)
console.log(JSON.stringify({ status: 'ok', command, projectRoot: request.projectRoot,
  planHash: 'sha256:${'a'.repeat(64)}', driverCopy: request.driverCopy, files: [] }))
`)
    const sdkRoot = join(directory, 'sdk')
    const middlewareFile = join(sdkRoot, 'Middlewares', 'Vendor', 'LICENSE.txt')
    mkdirSync(join(sdkRoot, 'Middlewares', 'Vendor'), { recursive: true })
    writeFileSync(middlewareFile, 'original license')
    const projectRoot = join(directory, 'project')
    const spec = { ...request(projectRoot), sdkRoot, driverCopy: 'all' as const }
    const generator = createProjectGenerator()
    const plan = await generator.plan(directory, manifest, spec)
    expect(plan['files']).toEqual([expect.objectContaining({ target: 'Middlewares', includeInProject: false })])
    const create = (planHash: unknown) => generator.create(directory, manifest, {
      request: spec,
      confirmation: {
        packFingerprint: manifest.content_fingerprint, entrySha256: manifest.generator!.entrySha256,
        planHash: String(planHash), projectRoot, sdkRoot, toolchain: spec.toolchain,
      },
    })
    writeFileSync(middlewareFile, 'updated license')
    await expect(create(plan['planHash'])).rejects.toThrow(/confirmation/)
    expect(existsSync(projectRoot)).toBe(false)
    const updated = await generator.plan(directory, manifest, spec)
    await expect(create(updated['planHash'])).resolves.toMatchObject({ status: 'ok', planHash: updated['planHash'] })
    const copied = join(projectRoot, 'Middlewares', 'Vendor', 'LICENSE.txt')
    expect(readFileSync(copied, 'utf8')).toBe('updated license')
    await expect(generator.verify(directory, manifest, spec, String(updated['planHash']))).resolves.toMatchObject({ status: 'ok' })
    writeFileSync(copied, 'tampered')
    await expect(generator.verify(directory, manifest, spec, String(updated['planHash']))).resolves.toMatchObject({ status: 'failed' })
  })
})
