/** Main-owned editable settings: fixed path, explicit apply, and optimistic revision checks. */
import { createHash, randomUUID } from 'node:crypto'
import { closeSync, existsSync, fstatSync, mkdirSync, openSync, readFileSync, readSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { preferencesFileFor, readPreferences, validatePreferencesPatch, writePreferences } from './preferences.js'

export type SettingsDocumentRequest = { op: 'open' | 'apply' | 'refresh' }
export type SettingsDocumentResult = { opened: true; backupFileName?: string } | { applied: true; restartHostRequired: boolean; warning?: string }
const FIELDS = ['developerToolsEnabled', 'defaultPermissionMode', 'defaultCommandApproval', 'locale', 'uiTheme', 'uiConversation', 'uiModels', 'uiTerminal', 'uiChat', 'uiEnvironment', 'uiNotifications'] as const
const UNSUPPORTED = 'Credentials, provider endpoints, MCP environments, Pi raw configuration and unknown settings are excluded. Edit them through their dedicated settings pages.'
const MAX_DOCUMENT_BYTES = 1024 * 1024

function readDocument(file: string): Buffer {
  let fd: number
  try { fd = openSync(file, 'r') }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw new Error('请先打开设置文档，然后保存编辑并应用。')
    throw error
  }
  try {
    const stat = fstatSync(fd)
    if (!stat.isFile()) throw new Error('Settings document must be a regular file')
    if (stat.size > MAX_DOCUMENT_BYTES) throw new Error('Settings document exceeds 1 MiB')
    const bytes = Buffer.allocUnsafe(MAX_DOCUMENT_BYTES + 1)
    let offset = 0
    while (offset < bytes.length) {
      const count = readSync(fd, bytes, offset, bytes.length - offset, offset)
      if (count === 0) break
      offset += count
    }
    if (offset > MAX_DOCUMENT_BYTES) throw new Error('Settings document exceeds 1 MiB')
    return bytes.subarray(0, offset)
  } finally { closeSync(fd) }
}

export class SettingsDocument {
  private readonly file: string
  constructor(
    private readonly userDataPath: string,
    private readonly openPath: (file: string) => Promise<string>,
    private readonly confirmFullAccess: () => Promise<boolean>,
    private readonly readOnly: boolean,
  ) { this.file = join(userDataPath, 'settings-document.json') }

  private revision(): string {
    const file = preferencesFileFor(this.userDataPath)
    return createHash('sha256').update(existsSync(file) ? readFileSync(file) : 'missing').digest('hex')
  }

  async handle(request: unknown, stillTrusted: () => boolean = () => true, stillWritable: () => boolean = () => true): Promise<SettingsDocumentResult> {
    if (!stillTrusted()) throw new Error('Inactive settings frame')
    if (typeof request !== 'object' || request === null || Array.isArray(request)
      || Object.keys(request).length !== 1 || !('op' in request)
      || (request.op !== 'open' && request.op !== 'apply' && request.op !== 'refresh')) throw new Error('Invalid settings document request')
    if (request.op !== 'apply') {
      let backupFileName: string | undefined
      if (request.op === 'refresh' || !existsSync(this.file)) {
        const revision = this.revision()
        const current = readPreferences(this.userDataPath)
        const preferences = Object.fromEntries(FIELDS.filter(field => current[field] !== undefined).map(field => [field, current[field]]))
        const document = { schemaVersion: 1, baseRevision: revision, unsupported: UNSUPPORTED, preferences }
        if (this.revision() !== revision) throw new Error('Preferences changed during refresh; retry')
        const next = `${JSON.stringify(document, null, 2)}\n`
        mkdirSync(this.userDataPath, { recursive: true })
        if (request.op === 'refresh' && existsSync(this.file)) {
          const previous = readDocument(this.file)
          backupFileName = `settings-document.${randomUUID()}.backup.json`
          writeFileSync(join(this.userDataPath, backupFileName), previous, { flag: 'wx' })
          const temporary = `${this.file}.tmp`
          try {
            writeFileSync(temporary, next, 'utf8')
            if (!readDocument(this.file).equals(previous) || this.revision() !== revision) throw new Error('Settings changed during refresh; saved edits were preserved, retry')
            renameSync(temporary, this.file)
          } finally {
            if (existsSync(temporary)) rmSync(temporary, { force: true })
          }
        } else {
          try { writeFileSync(this.file, next, { encoding: 'utf8', flag: 'wx' }) }
          catch (error) {
            if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
          }
        }
      }
      const error = await this.openPath(this.file)
      if (error !== '') throw new Error(`Cannot open settings document: ${error}`)
      return { opened: true, ...(backupFileName === undefined ? {} : { backupFileName }) }
    }
    const original = readDocument(this.file)
    const document: unknown = JSON.parse(original.toString('utf8'))
    if (!isRecord(document) || !Object.keys(document).every(key => ['schemaVersion', 'baseRevision', 'unsupported', 'preferences'].includes(key))
      || document['schemaVersion'] !== 1 || typeof document['baseRevision'] !== 'string'
      || (document['unsupported'] !== undefined && typeof document['unsupported'] !== 'string')
      || !isRecord(document['preferences'])) throw new Error('Invalid settings document schema or field')
    const patch = document['preferences']
    if (!Object.keys(patch).every(key => FIELDS.some(field => field === key))) throw new Error('Unsupported settings field')
    if ('developerToolsEnabled' in patch && typeof patch['developerToolsEnabled'] !== 'boolean') throw new Error('Invalid developer tools field')
    const mode = patch['defaultPermissionMode']
    if ('defaultPermissionMode' in patch && mode !== 'read-only' && mode !== 'workspace-write' && mode !== 'danger-full-access') throw new Error('Invalid permission field')
    const commandApproval = patch['defaultCommandApproval']
    if ('defaultCommandApproval' in patch && commandApproval !== 'auto' && commandApproval !== 'ask') throw new Error('Invalid command approval field')
    const revision = document['baseRevision']
    const assertCurrent = (): void => {
      if (this.revision() !== revision) throw new Error('Preferences changed; use “备份编辑并读取当前设置”, then merge edits from the backup')
      if (!readDocument(this.file).equals(original)) throw new Error('Settings document changed during apply; retry')
    }
    assertCurrent()
    const current = readPreferences(this.userDataPath)
    const { developerToolsEnabled: _developer, defaultPermissionMode: _mode, defaultCommandApproval: _approval, ...uiPatch } = patch
    const next = validatePreferencesPatch(current, uiPatch)
    if (next === undefined) throw new Error('Invalid settings field')
    if (typeof patch['developerToolsEnabled'] === 'boolean') next.developerToolsEnabled = patch['developerToolsEnabled']
    if (mode === 'read-only' || mode === 'workspace-write' || mode === 'danger-full-access') {
      if (this.readOnly && mode !== 'read-only') throw new Error('A read-only launch cannot raise default permissions')
      if (mode === 'danger-full-access' && current.defaultPermissionMode !== mode && !await this.confirmFullAccess()) throw new Error('Full access confirmation cancelled')
      next.defaultPermissionMode = mode
    }
    if (commandApproval === 'auto' || commandApproval === 'ask') next.defaultCommandApproval = commandApproval
    if (!stillTrusted() || !stillWritable()) throw new Error('Inactive settings frame')
    assertCurrent()
    const restartHostRequired = JSON.stringify(next.uiEnvironment) !== JSON.stringify(current.uiEnvironment)
    writePreferences(this.userDataPath, next)
    const appliedRevision = this.revision()
    let warning: string | undefined
    try {
      if (!readDocument(this.file).equals(original)) throw new Error('concurrent document edit')
      const updated = `${JSON.stringify({ ...document, baseRevision: appliedRevision }, null, 2)}\n`
      const temporary = `${this.file}.tmp`
      try {
        writeFileSync(temporary, updated, 'utf8')
        if (!readDocument(this.file).equals(original)) throw new Error('concurrent document edit')
        renameSync(temporary, this.file)
      } finally {
        if (existsSync(temporary)) rmSync(temporary, { force: true })
      }
    } catch {
      warning = '设置已应用，但文档基准修订未能更新。请先保存编辑器内容，再用“备份编辑并读取当前设置”生成新基准并合并备份。'
    }
    return { applied: true, restartHostRequired, ...(warning === undefined ? {} : { warning }) }
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
