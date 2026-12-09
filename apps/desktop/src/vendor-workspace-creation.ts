import { createHash } from 'node:crypto'
import { constants, copyFileSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, relative } from 'node:path'
import { updateProjectResourceGrant } from '@mcustudio/workspace-fs'
import { runGitInit } from './project-git.js'
import { isVendorWorkspaceId, type VendorWorkspaceReceipt } from './vendor-workspace-contract.js'
import { bundledVendorWorkspacePin, readVendorWorkspaceSnapshot, vendorWorkspaceSkills, vendorWorkspaceSkillReferences, vendorWorkspaceManifest, type VendorWorkspaceSnapshotPin } from './vendor-workspace-snapshot.js'

export function vendorWorkspaceParent(path: string) {
  if (!isAbsolute(path)) throw new Error('请选择绝对路径作为父目录。')
  const canonical = realpathSync.native(path)
  const info = lstatSync(path, { bigint: true })
  if (!info.isDirectory() || info.isSymbolicLink()) throw new Error('父目录必须是普通目录。')
  return { path: canonical, dev: info.dev, ino: info.ino }
}

type DirectoryIdentity = ReturnType<typeof vendorWorkspaceParent>

function stillSameDirectory(expected: DirectoryIdentity): boolean {
  try {
    const current = vendorWorkspaceParent(expected.path)
    return current.path === expected.path && current.dev === expected.dev && current.ino === expected.ino
  } catch { return false }
}

type Options = {
  readonly parent: DirectoryIdentity | undefined
  readonly snapshotRoot: string
  readonly preferenceRoot?: string
  readonly pin?: VendorWorkspaceSnapshotPin
  readonly assertAllowed: (target: string) => void
  readonly init?: typeof runGitInit
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function assertVacant(target: string): void {
  const name = basename(target).toLowerCase()
  if (readdirSync(dirname(target)).some(entry => entry.toLowerCase() === name)) {
    throw new Error('目标已存在，请选择其他厂商 ID 或父目录。')
  }
}

export function grantVendorWorkspaceGuidance(root: string, preferenceRoot: string, files: ReadonlyMap<string, Buffer>): void {
  for (const path of ['AGENTS.md', ...vendorWorkspaceSkills, ...vendorWorkspaceSkillReferences]) {
    const expected = files.get(path)
    if (expected === undefined) throw new Error(`厂商仓模板缺少 ${path}`)
    const grant = path === 'AGENTS.md' ? { path } : { path, sha256: createHash('sha256').update(expected).digest('hex') }
    updateProjectResourceGrant(root, preferenceRoot, path, grant, () => {
      const target = join(root, path)
      const stat = lstatSync(target)
      if (!stat.isFile() || stat.nlink !== 1 || stat.size !== expected.length
        || relative(target, realpathSync.native(target)) !== '' || !readFileSync(target).equals(expected)) {
        throw new Error(`${path} 与建仓模板不一致`)
      }
    })
  }
}

/** An exclusive mkdir claims the destination on both Windows and POSIX. */
function publishWorkspace(stage: string, target: string): void {
  const cleanup: (() => void)[] = []
  function copyDirectory(source: string, destination: string): void {
    mkdirSync(destination)
    cleanup.push(() => rmdirSync(destination))
    for (const entry of readdirSync(source, { withFileTypes: true })) {
      const from = join(source, entry.name)
      const to = join(destination, entry.name)
      if (entry.isDirectory()) copyDirectory(from, to)
      else if (entry.isFile()) {
        copyFileSync(from, to, constants.COPYFILE_EXCL)
        cleanup.push(() => unlinkSync(to))
      } else throw new Error(`暂存中包含不支持的文件 ${entry.name}`)
    }
  }
  try {
    copyDirectory(stage, target)
  } catch (error) {
    const failures: string[] = []
    for (const remove of cleanup.reverse()) {
      try { remove() } catch (cause) { failures.push(describe(cause)) }
    }
    if (failures.length > 0) throw new Error(`${describe(error)}，清理未完成：${failures[0]}`, { cause: error })
    throw error
  }
}

export async function createVendorWorkspace(raw: unknown, options: Options): Promise<VendorWorkspaceReceipt> {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('厂商仓创建请求无效。')
  const { vendorId, name: rawName, parentDirectory } = raw as Record<string, unknown>
  if (typeof vendorId !== 'string' || !isVendorWorkspaceId(vendorId)) throw new Error('厂商 ID 无效，请使用小写字母、数字和连字符，并以字母开头。')
  const name = typeof rawName === 'string' ? rawName.trim() : ''
  // oxlint-disable-next-line no-control-regex -- Display names are persisted in JSON and shown in the UI.
  if (name === '' || name.length > 80 || /[\u0000-\u001f\u007f]/u.test(name)) throw new Error('厂商显示名无效。')
  if (options.parent === undefined || parentDirectory !== options.parent.path) throw new Error('请先通过目录选择器选择父目录。')
  const parent = options.parent
  const target = join(parent.path, vendorId)
  function verifyTarget(): void {
    if (!stillSameDirectory(parent)) throw new Error('父目录已变化，请重新选择。')
    options.assertAllowed(target)
    assertVacant(target)
  }
  let step = '校验目标'
  let staging: DirectoryIdentity | undefined
  function cleanStage(): string | undefined {
    if (staging === undefined) return undefined
    if (!stillSameDirectory(staging)) return `暂存目录已变化，请检查 ${staging.path}`
    try { rmSync(staging.path, { recursive: true, force: true }); return undefined }
    catch (error) { return `暂存目录清理失败（${staging.path}）：${describe(error)}` }
  }
  try {
    verifyTarget()
    step = '校验模板'
    const { files, manifest, pin } = readVendorWorkspaceSnapshot(options.snapshotRoot, options.pin ?? bundledVendorWorkspacePin)
    step = '写入暂存目录'
    const stage = mkdtempSync(join(parent.path, '.mcu-vendor-'))
    staging = vendorWorkspaceParent(stage)
    for (const [path, contents] of files) {
      const outputPath = path.replace(/^vendors\/vendor\/project-generate\//u, `vendors/${vendorId}/project-generate/`)
      const destination = join(stage, outputPath)
      mkdirSync(dirname(destination), { recursive: true })
      let bytes = contents
      if (path === 'vendor.json' || path === 'vendors/vendor/project-generate/template.json') {
        const seed = JSON.parse(contents.toString('utf8')) as Record<string, unknown>
        const personalized = path === 'vendor.json'
          ? { ...seed, vendor: vendorId, name }
          : { ...seed, vendor: vendorId, templateId: vendorId, title: `${name}固件工程模板` }
        bytes = Buffer.from(JSON.stringify(personalized, null, 2) + '\n')
      }
      writeFileSync(destination, bytes, { flag: 'wx' })
    }
    writeFileSync(join(stage, vendorWorkspaceManifest), manifest, { flag: 'wx' })
    let git: VendorWorkspaceReceipt['git'] = { status: 'initialized' }
    try {
      await (options.init ?? runGitInit)(stage)
    } catch (error) {
      const missing = error instanceof Error && 'code' in error && error.code === 'ENOENT'
      git = missing
        ? { status: 'unavailable', message: '未检测到 Git，厂商仓目录已创建。' }
        : { status: 'failed', message: `Git 初始化失败：${describe(error)}` }
      step = '清理未完成的 Git 初始化'
      if (!stillSameDirectory(staging)) throw new Error('暂存目录已变化。')
      rmSync(join(stage, '.git'), { recursive: true, force: true })
    }
    step = '发布厂商仓'
    verifyTarget()
    if (!stillSameDirectory(staging)) throw new Error('暂存目录已变化。')
    publishWorkspace(stage, target)
    const cleanupWarning = cleanStage()
    let guidanceWarning: string | undefined
    if (options.preferenceRoot !== undefined) {
      try { grantVendorWorkspaceGuidance(target, options.preferenceRoot, files) }
      catch (error) { guidanceWarning = `厂商仓指导文件已生成，Studio 授权失败：${describe(error)}` }
    }
    return {
      projectRoot: target, source: pin, git,
      ...(cleanupWarning === undefined ? {} : { cleanupWarning }),
      ...(guidanceWarning === undefined ? {} : { guidanceWarning }),
    }
  } catch (error) {
    const cleanupWarning = cleanStage()
    throw new Error(`${step}失败（${target}）：${describe(error)}${cleanupWarning === undefined ? '' : `。 ${cleanupWarning}`}`, { cause: error })
  }
}
