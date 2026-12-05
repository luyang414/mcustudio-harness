/**
 * T4c 真实 USART1 构建归属验收。
 *
 * 准备隔离样本 → Keil rebuild 通过 → 改 115200 为 9600 → 再 rebuild。
 * 断言：两次 source_manifest_sha256 不同、artifact_sha256 不同、实际源码 Diff 含 115200→9600。
 * 不烧录、不跑真实模型。
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const repo = dirname(dirname(fileURLToPath(import.meta.url)))
const requestedParent = process.env.MCU_T4_SAMPLE_DIR?.trim()
const parent = requestedParent || tmpdir()
mkdirSync(parent, { recursive: true })
// 只在指定父目录下创建本轮独占目录，绝不把外部已有工程当作可删除输出根。
const output = mkdtempSync(join(parent, 'mcu-t4-usart-acceptance-'))
const prepare = join(repo, 'scripts', 'prepare-usart1-sample.mjs')
const buildScript = join(repo, 'apps', 'agent-host', 'resources', 'embeddedskills', 'keil', 'scripts', 'keil_build.py')
const uv4 = process.env.MCU_UV4?.trim() || join(process.env.LOCALAPPDATA ?? '', 'Keil_v5', 'UV4', 'UV4.exe')
const projectRoot = join(output, 'Projects', 'PY32F072E-STK', 'Example', 'USART', 'USART_HyperTerminal_IT')
const projectFile = join(projectRoot, 'MDK-ARM', 'Project.uvprojx')

function run(command, args, cwd) {
  const result = spawnSync(command, args, { cwd, encoding: 'utf8', timeout: 30 * 60 * 1000 })
  if (result.error) throw result.error
  return result
}

function build(label) {
  const result = run('python', [
    buildScript, 'rebuild', '--uv4', uv4, '--project', projectFile,
    '--target', 'Project', '--workspace', projectRoot, '--log-dir', join(projectRoot, '.mcustudio', 'embeddedskills', 'build'), '--json',
  ], projectRoot)
  const text = (result.stdout ?? '').trim()
  if (result.status !== 0) throw new Error(`${label} build failed (${result.status}):\n${text}\n${result.stderr ?? ''}`)
  const payload = JSON.parse(text)
  if (payload.status !== 'ok') throw new Error(`${label} build status: ${payload.status}`)
  return payload
}

try {
  const prepared = run(process.execPath, [prepare, '--out', output], repo)
  if (prepared.status !== 0) throw new Error(`prepare failed:\n${prepared.stdout ?? ''}\n${prepared.stderr ?? ''}`)
  if (!existsSync(projectFile)) throw new Error(`prepared project missing: ${projectFile}`)
  const first = build('baseline')
  const sourceFile = join(projectRoot, 'Src', 'main.c')
  const before = readFileSync(sourceFile, 'utf8')
  if (!before.includes('BaudRate     = 115200')) throw new Error('baseline baud rate 115200 not found')
  const after = before.replace('BaudRate     = 115200', 'BaudRate     = 9600')
  if (after === before) throw new Error('baud rate change did not produce a diff')
  writeFileSync(sourceFile, after, 'utf8')
  const second = build('post-edit')
  const firstManifest = first.details?.source_manifest_sha256
  const secondManifest = second.details?.source_manifest_sha256
  const firstArtifact = first.details?.artifact_sha256?.hex_file
  const secondArtifact = second.details?.artifact_sha256?.hex_file
  if (!firstManifest || !secondManifest || firstManifest === secondManifest) throw new Error('source manifest did not change')
  if (first.details?.source_manifest_after !== firstManifest || second.details?.source_manifest_after !== secondManifest) throw new Error('source manifest changed during build')
  if (!firstArtifact || !secondArtifact || firstArtifact === secondArtifact) throw new Error('artifact hash did not change')
  if (!first.details?.command || first.details?.target !== 'Project') throw new Error('build receipt lacks command/target')
  const report = {
    status: 'passed',
    projectRoot,
    baseline: { sourceManifest: firstManifest, artifact: firstArtifact, errors: first.metrics?.errors },
    edited: { sourceManifest: secondManifest, artifact: secondArtifact, errors: second.metrics?.errors },
    diff: '- BaudRate = 115200\n+ BaudRate = 9600',
  }
  const reportDir = join(repo, 'reports', 'hardware-ui')
  mkdirSync(reportDir, { recursive: true })
  writeFileSync(join(reportDir, '08-t4-build-acceptance.json'), `${JSON.stringify(report, null, 2)}\n`, 'utf8')
  console.log(JSON.stringify(report, null, 2))
  console.log('T4 USART1 build ownership acceptance passed')
} finally {
  if (!process.env.MCU_T4_KEEP) rmSync(output, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
}
