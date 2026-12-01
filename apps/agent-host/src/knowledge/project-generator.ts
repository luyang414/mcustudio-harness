import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { isAbsolute, relative, resolve } from 'node:path'
import type { ProjectSkillManifest } from './project-skills.js'
import type {
  ProjectGeneratorConfirmation,
  ProjectGeneratorImportRequest,
  ProjectGeneratorRequest,
} from './project-generator-contract.js'

const SHA = /^sha256:[a-f0-9]{64}$/u

function inside(root: string, target: string): boolean {
  const rel = relative(resolve(root), resolve(target))
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))
}

export type ProjectGeneratorManifest = Pick<ProjectSkillManifest, 'generator' | 'content_fingerprint'>

export function generatorEntry(directory: string, manifest: ProjectGeneratorManifest): { readonly path: string; readonly sha256: string } {
  const generator = manifest.generator
  if (generator === undefined) throw new Error('knowledge package has no generator metadata')
  const path = resolve(directory, generator.entry)
  if (!inside(directory, path)) throw new Error('generator entry escapes the skill directory')
  if (!existsSync(path) || !statSync(path).isFile()) throw new Error('generator entry is missing')
  const bytes = readFileSync(path)
  const digest = `sha256:${createHash('sha256').update(bytes).digest('hex')}`
  if (digest !== generator.entrySha256) throw new Error('generator entry hash does not match manifest')
  return { path, sha256: digest }
}

function runGenerator(path: string, directory: string, command: string,
  request: (ProjectGeneratorRequest & { readonly expectedPlanHash?: string }) | ProjectGeneratorImportRequest, manifest: ProjectGeneratorManifest): Promise<Record<string, unknown>> {
  return new Promise((resolvePromise, reject) => {
    const { knowledgeDirectory, ...parameters } = request as ProjectGeneratorRequest
    const payload = { ...parameters, contractVersion: 'project-generate/1' }
    const args = [path, command, '--request', JSON.stringify(payload), '--pack', directory]
    if (command !== 'import' && manifest.generator?.dataSource === 'knowledge') {
      if (knowledgeDirectory === undefined || !isAbsolute(knowledgeDirectory)) {
        throw new Error('工程模板需要绑定的系列知识包资料。')
      }
      const dataRoot = resolve(knowledgeDirectory, manifest.generator.data)
      if (!inside(knowledgeDirectory, dataRoot)) throw new Error('生成资料路径超出知识包目录。')
      args.push('--data', dataRoot)
    }
    const env: NodeJS.ProcessEnv = {
      SystemRoot: process.env.SystemRoot,
      WINDIR: process.env.WINDIR,
      TEMP: process.env.TEMP,
      TMP: process.env.TMP,
      PATH: process.env.PATH,
      ...(process.versions.electron === undefined ? {} : { ELECTRON_RUN_AS_NODE: '1' }),
    }
    const child = spawn(process.execPath, args, {
      cwd: directory,
      shell: false,
      windowsHide: true,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let stdout = ''
    let stderr = ''
    const timer = setTimeout(() => {
      child.kill()
      reject(new Error(`project generator ${command} timed out`))
    }, 120_000)
    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stdout.on('data', (chunk: string) => { stdout += chunk })
    child.stderr.on('data', (chunk: string) => { stderr += chunk })
    child.on('error', error => {
      clearTimeout(timer)
      reject(error)
    })
    child.on('close', code => {
      clearTimeout(timer)
      if (code !== 0) {
        reject(new Error(`project generator ${command} failed (${code}): ${stderr.trim() || stdout.trim()}`))
        return
      }
      try {
        const parsed = JSON.parse(stdout) as unknown
        if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
          reject(new Error('project generator returned a non-object receipt'))
          return
        }
        resolvePromise(parsed as Record<string, unknown>)
      } catch {
        reject(new Error('project generator returned invalid JSON'))
      }
    })
  })
}

function requireConfirmation(
  input: { readonly confirmation?: ProjectGeneratorConfirmation },
  manifest: ProjectGeneratorManifest,
  entrySha256: string,
  planHash: string,
  request: ProjectGeneratorRequest,
): void {
  const confirmation = input.confirmation
  if (confirmation === undefined) throw new Error('create requires a confirmation')
  if (confirmation.packFingerprint !== manifest.content_fingerprint
    || confirmation.entrySha256 !== entrySha256
    || confirmation.planHash !== planHash
    || confirmation.projectRoot !== request.projectRoot
    || confirmation.sdkRoot !== request.sdkRoot
    || confirmation.knowledgeDirectory !== request.knowledgeDirectory
    || confirmation.toolchain !== request.toolchain) {
    throw new Error('generator confirmation does not match the current pack, entry, plan or target')
  }
  if (!SHA.test(planHash)) throw new Error('planHash is invalid')
}

export function createProjectGenerator() {
  return {
    async plan(directory: string, manifest: ProjectGeneratorManifest, request: ProjectGeneratorRequest): Promise<Record<string, unknown>> {
      const entry = generatorEntry(directory, manifest)
      return runGenerator(entry.path, directory, 'plan', request, manifest)
    },
    async verify(directory: string, manifest: ProjectGeneratorManifest, request: ProjectGeneratorRequest, planHash: string): Promise<Record<string, unknown>> {
      const entry = generatorEntry(directory, manifest)
      return runGenerator(entry.path, directory, 'verify', { ...request, expectedPlanHash: planHash }, manifest)
    },
    async create(directory: string, manifest: ProjectGeneratorManifest, input: {
      readonly request: ProjectGeneratorRequest
      readonly confirmation?: ProjectGeneratorConfirmation
      readonly beforeCreate?: () => void
    }): Promise<Record<string, unknown>> {
      const entry = generatorEntry(directory, manifest)
      const planned = await runGenerator(entry.path, directory, 'plan', input.request, manifest)
      const planHash = planned['planHash']
      if (typeof planHash !== 'string') throw new Error('plan receipt is missing planHash')
      requireConfirmation(input, manifest, entry.sha256, planHash, input.request)
      input.beforeCreate?.()
      const freshEntry = generatorEntry(directory, manifest)
      return runGenerator(freshEntry.path, directory, 'create', { ...input.request, expectedPlanHash: planHash }, manifest)
    },
    async import(directory: string, manifest: ProjectGeneratorManifest, request: ProjectGeneratorImportRequest): Promise<Record<string, unknown>> {
      const entry = generatorEntry(directory, manifest)
      // Desktop writes mcustudio.json only through the explicit apply-import path.
      return runGenerator(entry.path, directory, 'import', { ...request, write: false }, manifest)
    },
  }
}
