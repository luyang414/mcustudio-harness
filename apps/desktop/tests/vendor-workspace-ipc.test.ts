import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { IpcMainInvokeEvent, WebFrameMain } from 'electron'
import { expect, it, vi } from 'vitest'
import { readProjectResourceGrants } from '@mcustudio/workspace-fs'
import { registerVendorWorkspaceIpc } from '../src/vendor-workspace-ipc.js'
import { vendorWorkspaceResource, vendorWorkspaceSkills, vendorWorkspaceSkillReferences } from '../src/vendor-workspace-snapshot.js'

it('binds parent selection and the published directory to the authorized main frame', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'vendor-workspace-ipc-'))
  try {
    const handlers = new Map<string, (event: IpcMainInvokeEvent, raw?: unknown) => unknown>()
    const first = {} as WebFrameMain
    const second = {} as WebFrameMain
    const firstEvent = { senderFrame: first } as IpcMainInvokeEvent
    const secondEvent = { senderFrame: second } as IpcMainInvokeEvent
    const onCreated = vi.fn()
    const requireFrame = vi.fn()
    const assertRootAllowed = vi.fn()
    const preferenceRoot = join(directory, 'preferences')
    registerVendorWorkspaceIpc({ handle: (channel, listener) => { handlers.set(channel, listener) } }, {
      snapshotRoot: fileURLToPath(new URL(`../resources/${vendorWorkspaceResource}/`, import.meta.url)),
      preferenceRoot,
      requireFrame, pickDirectory: async () => directory, onCreated, assertRootAllowed,
    })
    const pick = handlers.get('desktop:vendor-workspace-pick-parent')!
    const create = handlers.get('desktop:vendor-workspace-create')!
    const parentDirectory = await pick(firstEvent)
    expect(parentDirectory).toEqual(expect.any(String))
    const request = { parentDirectory, vendorId: 'sample', name: '样例厂商' }
    await expect(create(secondEvent, request)).rejects.toThrow('目录选择器')
    await expect(create(firstEvent, { ...request, parentDirectory: tmpdir() })).rejects.toThrow('目录选择器')
    requireFrame.mockImplementationOnce(() => { throw new Error('窗口不可用') })
    await expect(create(firstEvent, request)).rejects.toThrow('窗口不可用')
    expect(onCreated).not.toHaveBeenCalled()

    const target = join(parentDirectory as string, 'sample')
    await expect(create(firstEvent, request)).resolves.toMatchObject({ projectRoot: target })
    expect(onCreated).toHaveBeenCalledExactlyOnceWith(first, target)
    const grants = readProjectResourceGrants(target, preferenceRoot)
    expect(grants).toEqual([{ path: 'AGENTS.md' }, ...[...vendorWorkspaceSkills, ...vendorWorkspaceSkillReferences].map(path => ({
      path, sha256: createHash('sha256').update(readFileSync(join(target, path))).digest('hex'),
    }))])
    expect(assertRootAllowed.mock.calls).toEqual([[target], [target]])
  } finally { rmSync(directory, { recursive: true, force: true }) }
})
