import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import {
  commandKey,
  ContractLoadError,
  contractPathEscapes,
  loadWorkspaceContract,
} from '../src/contract.ts'
import { createHostService, type HostService } from '../src/service.ts'

const here = dirname(fileURLToPath(import.meta.url))
const FIXTURE_ROOT = resolve(here, '../../../tests/fixtures/mcu-blink')

const roots: string[] = []
const services: HostService[] = []

const temp = (prefix: string): string => {
  const root = mkdtempSync(join(tmpdir(), prefix))
  roots.push(root)
  return root
}

const base = () => ({
  id: 'contract.fixture',
  version: 1,
  items: [
    { id: 'changed', description: '有改动', required: true, tier: 'gate', check: { kind: 'workspace-change', minChangedFiles: 1 } },
    { id: 'build', description: '构建', required: true, tier: 'gate', check: { kind: 'command', commandId: 'node build.mjs', exitCode: 0 } },
  ],
})

function writeContract(root: string, value: unknown, name = 'harness.contract.json'): string {
  const path = join(root, name)
  writeFileSync(path, typeof value === 'string' ? value : JSON.stringify(value), 'utf8')
  return path
}

/** 无模型配置的桌面：契约校验必须先于任何模型/MCP 装配。 */
async function startWith(root: string, contractPath: string): Promise<HostService> {
  const service = createHostService({
    workspaceRoot: root,
    contractPath,
    sessionId: 's-contract',
    runId: 'run-contract',
  }, { MCU_STATE_ROOT: join(root, '.mcu-desktop') })
  services.push(service)
  await service.start()
  return service
}

afterEach(async () => {
  for (const service of services.splice(0)) await service.dispose()
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

describe('契约路径与结构校验', () => {
  it('加载真实夹具契约，commandId 与完整命令键一致', () => {
    const contract = loadWorkspaceContract(FIXTURE_ROOT, join(FIXTURE_ROOT, 'harness.contract.json'))
    expect(contract.id).toBe('mcu-blink-batch1')
    expect(contract.items).toHaveLength(3)
    const command = contract.items.find((item) => item.check.kind === 'command')
    expect(command?.check.kind === 'command' ? command.check.commandId : '').toBe(commandKey('node', ['build.mjs']))
  })

  it('commandKey 与 WorkspaceObservation 的完整键同构', () => {
    expect(commandKey('node', ['build.mjs'])).toBe('node build.mjs')
    expect(commandKey('node', ['build.mjs', '--verbose'])).toBe('node build.mjs --verbose')
    expect(commandKey(' node ', [])).toBe('node')
  })

  it('contractPathEscapes：词法在内而 realpath 在外即拒绝，显式外部配置不受约束', () => {
    expect(contractPathEscapes('/ws', '/ws/harness.contract.json', '/ws', '/ws/harness.contract.json')).toBe(false)
    expect(contractPathEscapes('/ws', '/ws/link/c.json', '/ws', '/outside/c.json')).toBe(true)
    expect(contractPathEscapes('/ws', '/outside/c.json', '/ws', '/outside/c.json')).toBe(false)
  })

  it('拒绝越界目录链接（junction）指向的契约', () => {
    const outer = temp('mcu-contract-out-')
    writeContract(outer, base())
    const root = temp('mcu-contract-ws-')
    symlinkSync(outer, join(root, 'link'), 'junction')
    expect(() => loadWorkspaceContract(root, join(root, 'link', 'harness.contract.json')))
      .toThrow(/escapes the workspace root/)
  })

  it('词法路径就在工作区外的显式配置仍可加载（本地开发）', () => {
    const outer = temp('mcu-contract-explicit-')
    const path = writeContract(outer, base(), 'contract.json')
    const root = temp('mcu-contract-ws-')
    expect(loadWorkspaceContract(root, path).id).toBe('contract.fixture')
  })

  it.each([
    ['缺失契约', undefined, /missing or unreadable/],
    ['非 JSON', '{oops', /not valid JSON/],
    ['顶层数组', '[]', /must be a JSON object/],
    ['items 为空', { ...base(), items: [] }, /contract.items must not be empty/],
    ['重复 item id', { ...base(), items: [...base().items, base().items[0]] }, /duplicate item id/],
    ['缺 check', { ...base(), items: [{ id: 'x', description: 'x', required: true }] }, /check must be an object/],
    ['两条 command', { ...base(), items: [...base().items, { id: 'other', description: 'o', required: true, check: { kind: 'command', commandId: 'node other.mjs' } }] }, /more than one command check/],
    ['JSON custom check', { ...base(), items: [{ id: 'bad', description: 'b', required: true, check: { kind: 'custom', id: 'x' } }] }, /cannot be loaded from JSON/],
    ['file 路径越界', { ...base(), items: [{ id: 'bad', description: 'b', required: true, check: { kind: 'file', path: '../secret' } }] }, /must be relative/],
    ['commandId 未规范化', { ...base(), items: [{ id: 'bad', description: 'b', required: true, check: { kind: 'command', commandId: ' node build.mjs ' } }] }, /normalized full command key/],
    ['未知 check kind', { ...base(), items: [{ id: 'bad', description: 'b', required: true, check: { kind: 'mystery' } }] }, /unsupported check kind/],
  ])('%s 抛可读错误', (_name, value, pattern) => {
    const root = temp('mcu-contract-bad-')
    const exists = value !== undefined
    const path = join(root, 'harness.contract.json')
    if (exists) writeContract(root, value)
    expect(() => loadWorkspaceContract(root, path)).toThrow(pattern as RegExp)
  })

  it('契约文件不可读时错误类型为 ContractLoadError', () => {
    const root = temp('mcu-contract-missing-')
    try {
      loadWorkspaceContract(root, join(root, 'nope.json'))
      throw new Error('expected a rejection')
    } catch (error) {
      expect(error).toBeInstanceOf(ContractLoadError)
    }
  })

  it('夹具契约文本与 README 约定的三条约束一致', () => {
    const text = readFileSync(join(FIXTURE_ROOT, 'harness.contract.json'), 'utf8')
    expect(text).toContain('"commandId": "node build.mjs"')
    expect(text).toContain('"kind": "workspace-change"')
    expect(text).toContain('"maxElapsedMs": 120000')
  })
})

describe('A9：契约无效时 Host 不允许创建 Run 或派发', () => {
  it('结构无效收敛为 session.status=failed 且提交被拒', async () => {
    const root = temp('mcu-a9-invalid-')
    const path = writeContract(root, { ...base(), items: [] })
    const service = await startWith(root, path)
    const snapshot = service.snapshot()
    expect(snapshot.session.status).toBe('failed')
    expect(snapshot.session.error).toContain('contract.items must not be empty')
    expect(snapshot.pending).toHaveLength(0)
    expect(snapshot.recovery.orphanRuns).toHaveLength(0)
    expect(await service.submit('go')).toEqual({ accepted: false })
  })

  it('契约缺失时给出可操作错误', async () => {
    const root = temp('mcu-a9-missing-')
    const service = await startWith(root, join(root, 'harness.contract.json'))
    expect(service.snapshot().session.status).toBe('failed')
    expect(service.snapshot().session.error).toContain('missing or unreadable')
  })

  it('越界链接契约不产生会话', async () => {
    const outer = temp('mcu-a9-out-')
    writeContract(outer, base())
    const root = temp('mcu-a9-ws-')
    symlinkSync(outer, join(root, 'link'), 'junction')
    const service = await startWith(root, join(root, 'link', 'harness.contract.json'))
    expect(service.snapshot().session.status).toBe('failed')
    expect(service.snapshot().session.error).toContain('escapes')
  })

  it('合法契约且未配模型时仍保持 idle，不伪装运行中', async () => {
    const root = temp('mcu-a9-valid-')
    mkdirSync(join(root, 'src'), { recursive: true })
    const path = writeContract(root, base())
    const service = await startWith(root, path)
    expect(service.snapshot().session).toMatchObject({ status: 'idle', reason: 'model-not-configured' })
    expect(service.activeTasks()).toEqual([])
  })
})
